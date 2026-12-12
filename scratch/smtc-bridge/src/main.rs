mod cloud_bar;
mod cloud_start;
mod kugou;
mod netease;
mod player_time;

use std::sync::mpsc::sync_channel;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;

fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Default)]
struct Timeline {
    qq_paused_stamp: i64,
    qq_resumed_at: Option<i64>,
}

impl Timeline {
    fn position(&mut self, app: &str, status: i32, pos: i64, stamp: i64, now: i64) -> i64 {
        if stamp <= 0 {
            return pos;
        }
        let mut anchor = stamp;
        if app.contains("qqmusic") || app.contains("qq音乐") {
            // QQ can publish Playing before replacing the paused timeline.
            // Advance only from resume, keeping the raw stamp for track changes.
            if status == 5 {
                self.qq_paused_stamp = stamp;
                self.qq_resumed_at = None;
            } else if status == 4 && stamp == self.qq_paused_stamp {
                anchor = *self.qq_resumed_at.get_or_insert(now);
            }
        }
        if status == 4 && now > anchor { pos + (now - anchor) } else { pos }
    }
}

#[test]
fn qq_resume_does_not_extrapolate_the_pause() {
    let mut clock = Timeline::default();
    let stamp = 10_000;
    let resume = stamp + 3_224_340;
    assert_eq!(clock.position("qqmusic.exe", 5, 49_941, stamp, resume - 100), 49_941);
    assert_eq!(clock.position("qqmusic.exe", 4, 49_941, stamp, resume), 49_941);
    assert_eq!(clock.position("qqmusic.exe", 4, 49_941, stamp, resume + 500), 50_441);
    assert_eq!(clock.position("qqmusic.exe", 4, 51_054, resume + 1_017, resume + 1_117), 51_154);
}

#[test]
fn qq_pause_does_not_change_other_timelines() {
    let mut clock = Timeline::default();
    assert_eq!(clock.position("qqmusic", 4, 10_000, 100, 3_100), 13_000);
    clock.position("qqmusic", 5, 13_000, 3_100, 3_100);
    assert_eq!(clock.position("kugou", 4, 12_000, 3_100, 8_100), 17_000);
    assert_eq!(clock.position("qqmusic", 4, 0, 8_000, 8_100), 100);
    assert_eq!(clock.position("qqmusic", 4, 0, 0, 8_100), 0);
}

// Never block SMTC on window rendering or OCR. A busy worker drops requests rather than queuing
// them across a pause or song change. Only numeric times leave the worker.
fn display_reader<T: Send + 'static>(read: fn(&str, &str) -> Option<(u64, T)>, delay: u64) -> impl Fn(&str, &str) -> Option<(u64, T, i64)> {
    let (request, jobs) = sync_channel::<(String, String)>(0);
    let (reply, readings) = sync_channel(1);
    thread::spawn(move || unsafe {
        if RoInitialize(RO_INIT_MULTITHREADED).is_err() {
            return;
        }
        while let Ok(track) = jobs.recv() {
            let at = now_ms();
            if let Some((pos, end)) = read(&track.0, &track.1) {
                let _ = reply.try_send((track, (pos, end, at)));
            }
            thread::sleep(Duration::from_millis(delay));
        }
    });
    move |artist, title| {
        let _ = request.try_send((artist.to_owned(), title.to_owned()));
        let ((a, t), sample) = readings.try_recv().ok()?;
        (artist == a && title == t && now_ms() - sample.2 <= 2000).then_some(sample)
    }
}

fn main() {
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
        let manager = match GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .and_then(|op| op.get())
        {
            Ok(m) => m,
            Err(e) => {
                println!("{{\"error\":\"manager:{}\"}}", esc(&e.message()));
                return;
            }
        };

        let mut last = String::new();
        let mut timeline = Timeline::default();
        let mut kugou = kugou::Reader::default();
        let mut netease = netease::Reader::default();
        let mut display = None;
        let mut cloud_display = None;
        let mut cloud_timing = |line: &mut String, reader: &netease::Reader| {
            let Some((title, artist, playing)) = &reader.current else { return };
            line.push_str(",\"windowSession\":true");
            if let Some((start, duration)) = reader.start {
                line.push_str(&format!(",\"playStartMs\":{start},\"trackLengthMs\":{duration}"));
                if *playing {
                    let read = cloud_display.get_or_insert_with(|| display_reader(cloud_bar::read, 650));
                    if let Some((x, width, at)) = read(artist, title) {
                        let pos = (x * duration as u64 + width / 2) / width;
                        line.push_str(&format!(",\"barPosMs\":{pos},\"barAtMs\":{at}"));
                    }
                }
            }
        };
        loop {
            let mut line = String::from("{\"sessions\":[");
            let mut first = true;
            let mut cloud_session = false;
            match manager.GetSessions() {
                Ok(sessions) => {
                    for i in 0..sessions.Size().unwrap_or(0) {
                        let s = match sessions.GetAt(i) {
                            Ok(s) => s,
                            Err(_) => continue,
                        };
                        let app = s
                            .SourceAppUserModelId()
                            .map(|h| h.to_string())
                            .unwrap_or_default();
                        let (title, artist, album) = match s.TryGetMediaPropertiesAsync().and_then(|op| op.get()) {
                            Ok(p) => (
                                p.Title().map(|h| h.to_string()).unwrap_or_default(),
                                p.Artist().map(|h| h.to_string()).unwrap_or_default(),
                                p.AlbumTitle().map(|h| h.to_string()).unwrap_or_default(),
                            ),
                            Err(_) => (String::new(), String::new(), String::new()),
                        };
                        if title.is_empty() {
                            continue;
                        }
                        let id = app.to_ascii_lowercase();
                        let cloud = id.contains("cloudmusic") || id.contains("netease") || id.contains("网易云");
                        cloud_session |= cloud;
                        let status = s
                            .GetPlaybackInfo()
                            .and_then(|p| p.PlaybackStatus())
                            .map(|v| v.0)
                            .unwrap_or(0);
                        let playing = status == 4;
                        let now_ms = now_ms();
                        let (pos_ticks, end_ticks, updated_ms) = s
                            .GetTimelineProperties()
                            .map(|t| {
                                let updated = t
                                    .LastUpdatedTime()
                                    .map(|d| d.UniversalTime)
                                    .unwrap_or(0);
                                (
                                    t.Position().map(|v| v.Duration).unwrap_or(0),
                                    t.EndTime().map(|v| v.Duration).unwrap_or(0),
                                    if updated > 0 { updated / 10_000 - 11_644_473_600_000 } else { 0 },
                                )
                            })
                            .unwrap_or((0, 0, 0));
                        let base_pos = pos_ticks / 10_000;
                        let missing = base_pos == 0 && (end_ticks <= 0 || updated_ms <= 0);
                        let mut current = if missing {
                            base_pos
                        } else {
                            timeline.position(&id, status, base_pos, updated_ms, now_ms)
                        };
                        let end = end_ticks / 10_000;
                        if end > 0 && current > end {
                            current = end;
                        }
                        if !first {
                            line.push(',');
                        }
                        first = false;
                        line.push_str(&format!(
                            "{{\"app\":\"{}\",\"title\":\"{}\",\"artist\":\"{}\",\"album\":\"{}\",\"playing\":{},\"posMs\":{},\"endMs\":{},\"updatedMs\":{}",
                            esc(&app),
                            esc(&title),
                            esc(&artist),
                            esc(&album),
                            playing,
                            current,
                            end,
                            updated_ms
                        ));
                        if missing && playing && cloud {
                            netease.poll();
                            if matches!(&netease.current, Some((t, a, true)) if t == &title && a == &artist) {
                                cloud_timing(&mut line, &netease);
                            }
                        }
                        if missing && playing && (app.eq_ignore_ascii_case("kugou") || app.eq_ignore_ascii_case("kugou.exe")) {
                            if let Some((pos, at)) = kugou.sample(&artist, &title) {
                                line.push_str(&format!(",\"resumePosMs\":{pos},\"resumeAtMs\":{at}"));
                            }
                            let read = display.get_or_insert_with(|| display_reader(|_, _| player_time::read("kugou"), 900));
                            if let Some((pos, end, at)) = read(&artist, &title) {
                                let (field, value) = match end {
                                    player_time::DurationRead::Full(ms) => ("playerEndMs", ms),
                                    player_time::DurationRead::Minutes(m) => ("playerEndMinutes", m),
                                };
                                line.push_str(&format!(",\"playerPosMs\":{pos},\"{field}\":{value},\"playerAtMs\":{at}"));
                            }
                        }
                        line.push('}');
                    }
                }
                Err(_) => {}
            }
            if !cloud_session {
                netease.poll();
                if let Some((title, artist, playing)) = &netease.current {
                    if !first {
                        line.push(',');
                    }
                    line.push_str(&format!(
                        "{{\"app\":\"cloudmusic.exe\",\"title\":\"{}\",\"artist\":\"{}\",\"playing\":{playing},\"posMs\":0,\"endMs\":0,\"updatedMs\":0",
                        esc(title), esc(artist)
                    ));
                    if netease.silent {
                        line.push_str(",\"windowSilent\":true");
                    }
                    cloud_timing(&mut line, &netease);
                    line.push('}');
                }
            }
            line.push_str("]}");
            if line != last {
                println!("{}", line);
                last = line;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
}

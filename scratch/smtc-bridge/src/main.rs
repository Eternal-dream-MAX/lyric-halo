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
        loop {
            let mut line = String::from("{\"sessions\":[");
            let mut first = true;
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
                        let status = s
                            .GetPlaybackInfo()
                            .and_then(|p| p.PlaybackStatus())
                            .map(|v| v.0)
                            .unwrap_or(0);
                        let playing = status == 4;
                        let now_ms = SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .map(|d| d.as_millis() as i64)
                            .unwrap_or(0);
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
                        let mut current = if playing && updated_ms > 0 && now_ms > updated_ms {
                            base_pos + (now_ms - updated_ms)
                        } else {
                            base_pos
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
                            "{{\"app\":\"{}\",\"title\":\"{}\",\"artist\":\"{}\",\"album\":\"{}\",\"playing\":{},\"posMs\":{},\"endMs\":{},\"updatedMs\":{}}}",
                            esc(&app),
                            esc(&title),
                            esc(&artist),
                            esc(&album),
                            playing,
                            current,
                            end,
                            updated_ms
                        ));
                    }
                }
                Err(_) => {}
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

//! Local fallback for CloudMusic builds which omit their entire SMTC session.
use crate::player_time::verified_pid;
use std::time::{Duration, Instant};
use windows::{
    core::{w, Interface},
    Win32::{
        Foundation::HWND,
        Media::Audio::{
            eRender, AudioSessionStateActive, Endpoints::IAudioMeterInformation,
            IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator,
            DEVICE_STATE_ACTIVE,
        },
        System::Com::{CoCreateInstance, CLSCTX_ALL},
        UI::WindowsAndMessaging::{FindWindowExW, GetWindowTextW},
    },
};

// CloudMusic can keep its stream open after pausing. Query the session meter
// for a zero peak only. No audio samples are captured.
unsafe fn playback(pid: u32) -> (bool, bool) {
    let Ok(enumerator): windows::core::Result<IMMDeviceEnumerator> =
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
    else {
        return (false, false);
    };
    let Ok(devices) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
        return (false, false);
    };
    let mut active = false;
    for i in 0..devices.GetCount().unwrap_or(0) {
        let Ok(device) = devices.Item(i) else {
            continue;
        };
        let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
            continue;
        };
        let Ok(sessions) = manager.GetSessionEnumerator() else {
            continue;
        };
        for j in 0..sessions.GetCount().unwrap_or(0) {
            let Ok(s) = sessions.GetSession(j) else {
                continue;
            };
            if s.GetState().ok() == Some(AudioSessionStateActive)
                && s.cast::<IAudioSessionControl2>()
                    .and_then(|c| c.GetProcessId())
                    .ok()
                    == Some(pid)
            {
                active = true;
                if s.cast::<IAudioMeterInformation>()
                    .and_then(|m| m.GetPeakValue())
                    .ok()
                    != Some(0.0)
                {
                    return (true, false);
                }
            }
        }
    }
    (active, active)
}

fn song(caption: &str) -> Option<(&str, &str)> {
    let (title, artist) = caption.rsplit_once(" - ")?;
    let (title, artist) = (title.trim(), artist.trim());
    if title.is_empty() || artist.is_empty() || title == "网易云音乐" || artist == "网易云音乐"
    {
        return None;
    }
    Some((title, artist))
}

pub(super) unsafe fn window() -> Option<(HWND, u32, String, String)> {
    let mut hwnd = HWND::default();
    loop {
        hwnd = FindWindowExW(None, hwnd, w!("OrpheusBrowserHost"), None).ok()?;
        let Some(pid) = verified_pid(hwnd, "cloudmusic.exe") else {
            continue;
        };
        let mut buf = [0; 512];
        let n = GetWindowTextW(hwnd, &mut buf) as usize;
        if n == 0 || n >= buf.len() - 1 {
            continue;
        }
        let caption = String::from_utf16(&buf[..n]).ok()?;
        if let Some((title, artist)) = song(&caption) {
            return Some((hwnd, pid, title.to_owned(), artist.to_owned()));
        }
    }
}

#[derive(Default)]
pub struct Reader {
    last_poll: Option<Instant>,
    pub current: Option<(String, String, bool)>,
    pub start: Option<(i64, i64)>,
    pub silent: bool,
    visible: bool,
    attempts: u8,
    gaps: u8,
}

impl Reader {
    fn visibility(&mut self, visible: bool) {
        // CloudMusic can defer the play event until the window is restored.
        if visible && !self.visible && self.start.is_none() {
            self.attempts = 0;
        }
        self.visible = visible;
    }

    fn update(&mut self, next: Option<(String, String, bool)>) {
        // CloudMusic may drop the caption for a poll while switching tracks.
        // Keep the previous session paused so that the host observes the change.
        if next.as_ref().is_some_and(|(title, artist, playing)| {
            *playing
                || self
                    .current
                    .as_ref()
                    .is_some_and(|(t, a, _)| title == t && artist == a)
        }) {
            if self.current.as_ref().map(|t| (&t.0, &t.1)) != next.as_ref().map(|t| (&t.0, &t.1)) {
                self.start = None;
                self.attempts = 0;
            }
            self.current = next;
            self.gaps = 0;
        } else if let Some((_, _, playing)) = &mut self.current {
            *playing = false;
            self.gaps += 1;
            if self.gaps >= 4 {
                self.current = None;
            }
        }
    }

    pub fn poll(&mut self) {
        if self
            .last_poll
            .is_none_or(|t| t.elapsed() >= Duration::from_millis(400))
        {
            self.last_poll = Some(Instant::now());
            let player = unsafe { window() };
            self.visibility(
                player
                    .as_ref()
                    .is_some_and(|p| unsafe { crate::cloud_bar::visible(p.0) }),
            );
            let state = player
                .as_ref()
                .map(|p| unsafe { playback(p.1) })
                .unwrap_or_default();
            self.silent = state.1;
            self.update(player.map(|(_, _, t, a)| (t, a, state.0)));
            if let Some((title, artist, true)) = &self.current {
                // The local event can follow the caption by a few hundred ms.
                if self.start.is_none() && self.attempts < 4 {
                    self.attempts += 1;
                    // A backward seek can outlive the estimated end. Keep the
                    // matched duration for the bar; the host rejects expired clocks.
                    self.start =
                        crate::cloud_start::lookup(title, artist).filter(|&(at, duration)| {
                            (1..=86_400_000).contains(&duration)
                                && (1..=crate::now_ms()).contains(&at)
                        });
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignore_idle_and_bridge_a_short_title_gap() {
        let mut r = Reader::default();
        let track = |s: &str, play| Some((s.to_string(), "歌手".to_string(), play));
        r.update(track("甲", false));
        assert!(r.current.is_none());
        r.update(track("甲", true));
        r.update(None);
        assert_eq!(r.current, track("甲", false));
        r.update(track("乙", true));
        assert_eq!(r.current, track("乙", true));
        for _ in 0..4 {
            r.update(None);
        }
        assert!(r.current.is_none());
    }

    #[test]
    fn restore_retries_a_missing_play_event_once() {
        let mut r = Reader {
            attempts: 4,
            ..Default::default()
        };
        r.visibility(false);
        assert_eq!(r.attempts, 4);
        r.visibility(true);
        assert_eq!(r.attempts, 0);
        r.attempts = 4;
        r.visibility(true);
        assert_eq!(r.attempts, 4);
    }

    #[test]
    fn parse_song_caption_only() {
        assert_eq!(song("原曲 - Live - 歌手"), Some(("原曲 - Live", "歌手")));
        for invalid in ["网易云音乐", "发现 - 网易云音乐", " - 演唱者", "曲目 - "]
        {
            assert!(song(invalid).is_none());
        }
    }
}

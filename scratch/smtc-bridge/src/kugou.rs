use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::System::WindowsProgramming::GetPrivateProfileStringW;

struct Record {
    name: String,
    pos: u64,
    at: u64,
}

fn modified(path: &Path) -> Option<u64> {
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > 1024 * 1024 {
        return None;
    }
    Some(
        meta.modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_millis() as u64,
    )
}

fn read(path: &Path, at: u64) -> Option<Record> {
    let file = HSTRING::from(path.as_os_str());
    let field = |key: PCWSTR| {
        let mut buf = [0u16; 512];
        let n = unsafe {
            GetPrivateProfileStringW(w!("PlaybackState"), key, None, Some(&mut buf), &file)
        } as usize;
        if n == 0 || n >= buf.len() - 1 {
            return None;
        }
        String::from_utf16(&buf[..n]).ok()
    };
    let name = field(w!("LastPlayingTitleName"))?;
    let pos = field(w!("LastPlayingSongPos"))?.trim().parse().ok()?;
    // The player may rewrite the profile between the two field reads.
    if pos > 86_400_000 || modified(path)? != at {
        return None;
    }
    Some(Record { name, pos, at })
}

#[derive(Default)]
pub struct Reader {
    last_poll: Option<Instant>,
    record: Option<Record>,
}

impl Reader {
    pub fn sample(&mut self, artist: &str, title: &str) -> Option<(u64, u64)> {
        let path = PathBuf::from(std::env::var_os("APPDATA")?).join(r"KuGou8\KuGou.ini");
        if !path.is_absolute() {
            return None;
        }
        self.sample_file(&path, artist, title)
    }

    fn sample_file(&mut self, path: &Path, artist: &str, title: &str) -> Option<(u64, u64)> {
        if self
            .last_poll
            .is_none_or(|t| t.elapsed() >= Duration::from_millis(500))
        {
            self.last_poll = Some(Instant::now());
            let at = modified(path);
            if at != self.record.as_ref().map(|r| r.at) {
                self.record = at.and_then(|stamp| read(path, stamp));
            }
        }
        let r = self.record.as_ref()?;
        let artist = artist.trim();
        let title = title.trim();
        let artists = r.name.trim().strip_suffix(title)?.strip_suffix(" - ")?;
        // SMTC may expose just the lead artist on a collaboration.
        if artist.is_empty()
            || title.is_empty()
            || (artists != artist && artists.split_once('、').map(|p| p.0) != Some(artist))
        {
            return None;
        }
        Some((r.pos, r.at))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_current_track_from_stable_profile() {
        let path = std::env::temp_dir().join(format!("lyric-halo-test-{}.ini", std::process::id()));
        let write = |pos: &str| {
            let ini = format!("\u{feff}[PlaybackState]\r\nLastPlayingSongPos={pos}\r\nLastPlayingTitleName=歌手 - 原曲 (Live)\r\n");
            std::fs::write(
                &path,
                ini.encode_utf16()
                    .flat_map(u16::to_le_bytes)
                    .collect::<Vec<_>>(),
            )
            .unwrap();
        };
        write("90123");
        let stamp = modified(&path).unwrap();
        let mut reader = Reader::default();
        assert_eq!(
            reader.sample_file(&path, "歌手", "原曲 (Live)"),
            Some((90123, stamp))
        );
        assert!(reader.sample_file(&path, "其他", "原曲 (Live)").is_none());
        assert!(reader.sample_file(&path, "歌手", "原曲").is_none());
        reader.record.as_mut().unwrap().name = "歌手、嘉宾 - 原曲 (Live)".into();
        assert!(reader.sample_file(&path, "歌手", "原曲 (Live)").is_some());
        assert!(reader.sample_file(&path, "歌", "原曲 (Live)").is_none());
        assert!(read(&path, stamp - 1).is_none());
        for pos in ["", "-10", "ab", "9999999999"] {
            write(pos);
            assert!(read(&path, modified(&path).unwrap()).is_none());
        }
        std::fs::remove_file(&path).unwrap();
        assert!(modified(&path).is_none());
    }
}

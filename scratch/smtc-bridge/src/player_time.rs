//! Read the MM:SS / MM:SS text from KuGou's standard playback bar.
//! The calling worker initializes WinRT and verifies continuity across samples.

use windows::{
    core::{w, HSTRING, PWSTR},
    Globalization::Language,
    Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
    Media::Ocr::OcrEngine,
    Storage::Streams::DataWriter,
    Win32::{
        Foundation::{CloseHandle, HWND, RECT},
        Graphics::Gdi::*,
        System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
        UI::{
            HiDpi::{
                GetDpiForWindow, SetThreadDpiAwarenessContext,
                DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
            },
            WindowsAndMessaging::{
                FindWindowExW, GetClientRect, GetWindowLongW, GetWindowThreadProcessId, IsIconic,
                IsWindowVisible, GWL_EXSTYLE, WS_EX_LAYERED,
            },
        },
    },
};

// Logical pixels at 96 DPI. Only the time label is copied, scaled for local OCR.
const WIDTH: i32 = 94 * 4;
const HEIGHT: i32 = 23 * 4;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum DurationRead {
    Full(u64),
    Minutes(u64),
}

fn parse(text: &str) -> Option<(u64, DurationRead)> {
    fn millis(s: &str) -> Option<u64> {
        let (minutes, seconds) = match s.split_once(':') {
            Some((m, s)) if (1..=2).contains(&m.len()) && s.len() == 2 => (m, s),
            // On small text the engine can drop a colon.
            None if s.len() == 4 && s.is_ascii() => s.split_at(2),
            _ => return None,
        };
        if !minutes
            .bytes()
            .chain(seconds.bytes())
            .all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let seconds = seconds.parse::<u64>().ok()?;
        (seconds < 60).then_some((minutes.parse::<u64>().ok()? * 60 + seconds) * 1000)
    }
    let compact = text
        .split_whitespace()
        .collect::<String>()
        .replace(['：', '.'], ":")
        .replace(['O', 'o', '〇'], "0")
        .replace('／', "/");
    let (pos, end) = compact.split_once('/')?;
    let elapsed = millis(pos)?;
    // The right-hand seconds can be missing. Keep a strict elapsed field and
    // let the host compare the remaining minutes with a confirmed duration.
    let prefix = end.strip_suffix(':').unwrap_or(end);
    if pos.len() == 5 && prefix.len() == 2 && prefix.bytes().all(|b| b.is_ascii_digit()) {
        let minutes = prefix.parse().ok()?;
        return (elapsed / 60000 <= minutes).then_some((elapsed, DurationRead::Minutes(minutes)));
    }
    let end = millis(end)?;
    (end > 0 && elapsed <= end).then_some((elapsed, DurationRead::Full(end)))
}

unsafe fn player() -> Option<HWND> {
    let mut hwnd = HWND::default();
    loop {
        hwnd = FindWindowExW(None, hwnd, w!("kugou_ui"), None).ok()?;
        let mut rect = RECT::default();
        if !hwnd.is_invalid()
            && IsWindowVisible(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
            && GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_LAYERED.0 == 0
            && GetClientRect(hwnd, &mut rect).is_ok()
            && rect.right >= 700
            && rect.bottom >= 350
        {
            break;
        }
    }
    verified_pid(hwnd, "kugou.exe")?;
    Some(hwnd)
}

pub unsafe fn verified_pid(hwnd: HWND, exe: &str) -> Option<u32> {
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
    let mut path = [0; 1024];
    let mut len = path.len() as u32;
    let result = QueryFullProcessImageNameW(
        process,
        PROCESS_NAME_WIN32,
        PWSTR(path.as_mut_ptr()),
        &mut len,
    );
    let _ = CloseHandle(process);
    result.ok()?;
    let path = String::from_utf16(&path[..len as usize]).ok()?;
    path.rsplit('\\')
        .next()?
        .eq_ignore_ascii_case(exe)
        .then_some(pid)
}

unsafe fn time_pixels(hwnd: HWND) -> Option<Vec<u8>> {
    let dpi = GetDpiForWindow(hwnd) as i32;
    let scale = |px: i32| (px * dpi + 48) / 96;
    let (width, height) = (scale(94), scale(23));
    let mut rect = RECT::default();
    GetClientRect(hwnd, &mut rect).ok()?;
    let y = rect.bottom - scale(47);
    if dpi == 0 || rect.right < scale(700) || rect.bottom < scale(350) {
        return None;
    }

    // GetDCEx is scoped to a verified, non-null window. Never request a desktop
    // DC, layered windows (CAPTUREBLT), or a whole-window bitmap.
    let source = GetDCEx(hwnd, None, DCX_CACHE | DCX_CLIPSIBLINGS);
    if source.is_invalid() {
        return None;
    }
    let right = rect.right / 2 - scale(100);
    let mut clip = RECT::default();
    if WindowFromDC(source) != hwnd
        || GetClipBox(source, &mut clip) != SIMPLEREGION
        || clip.left > 0
        || clip.top > y
        || clip.right < right + width
        || clip.bottom < y + height
    {
        ReleaseDC(hwnd, source);
        return None;
    }
    // The label shifts horizontally with the track. Locate its right edge
    // using a single scan line, stopping at the first high-contrast stroke.
    let mut previous = None;
    let mut edge = None;
    for col in (scale(160)..right).rev() {
        let color = GetPixel(source, col, rect.bottom - scale(40)).0;
        if color == u32::MAX {
            break;
        }
        let gray = ((color & 255) + ((color >> 8) & 255) + ((color >> 16) & 255)) as i32;
        if previous.is_some_and(|last| i32::abs(gray - last) > 90) {
            edge = Some(col);
            break;
        }
        previous = Some(gray);
    }
    let Some(x) = edge.map(|e| e - scale(82)) else {
        ReleaseDC(hwnd, source);
        return None;
    };
    let target = CreateCompatibleDC(source);
    let bitmap = CreateCompatibleBitmap(source, WIDTH, HEIGHT);
    let mut pixels = vec![0u8; (WIDTH * HEIGHT * 4) as usize];
    let mut ok = false;
    if !target.is_invalid() && !bitmap.is_invalid() {
        let previous = SelectObject(target, bitmap);
        if !previous.is_invalid() {
            SetStretchBltMode(target, HALFTONE);
            let copied = StretchBlt(
                target, 0, 0, WIDTH, HEIGHT, source, x, y, width, height, SRCCOPY,
            );
            SelectObject(target, previous);
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: WIDTH,
                    biHeight: -HEIGHT,
                    biPlanes: 1,
                    biBitCount: 32,
                    ..Default::default()
                },
                ..Default::default()
            };
            ok = copied.as_bool()
                && GetDIBits(
                    target,
                    bitmap,
                    0,
                    HEIGHT as u32,
                    Some(pixels.as_mut_ptr().cast()),
                    &mut info,
                    DIB_RGB_COLORS,
                ) == HEIGHT;
        }
    }
    if !target.is_invalid() {
        let _ = DeleteDC(target);
    }
    if !bitmap.is_invalid() {
        let _ = DeleteObject(bitmap);
    }
    ReleaseDC(hwnd, source);
    ok.then_some(pixels)
}

pub fn read(app: &str) -> Option<(u64, DurationRead)> {
    if app != "kugou" {
        return None;
    }
    let mut pixels = unsafe {
        let previous = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        // -1 is a valid DPI_AWARENESS_CONTEXT_UNAWARE. Only NULL signals failure.
        if previous.0.is_null() {
            return None;
        }
        let pixels = player().and_then(|hwnd| time_pixels(hwnd));
        SetThreadDpiAwarenessContext(previous);
        pixels?
    };
    // Normalize against the local background for both dark and light skins.
    let gray = |p: &[u8]| (p[0] as i32 + p[1] as i32 + p[2] as i32) / 3;
    let background = gray(&pixels);
    for p in pixels.as_chunks_mut::<4>().0 {
        let ink = ((gray(p) - background).abs() * 2).min(255) as u8;
        p[..3].fill(255 - ink);
        p[3] = 255;
    }
    let writer = DataWriter::new().ok()?;
    writer.WriteBytes(&pixels).ok()?;
    // A shorter aspect ratio helps separate the two leading zeros in 00:ss.
    // Use the same pixels for all variants, with one local OCR call per language.
    const ROW: usize = WIDTH as usize * 4;
    for block in pixels.as_chunks::<{ ROW * 4 }>().0 {
        writer.WriteBytes(&block[..ROW * 3]).ok()?;
    }
    // Thresholding helps when the antialiased "02" merges into a single glyph.
    for p in pixels.as_chunks_mut::<4>().0 {
        let binary = if p[0] < 128 { 0 } else { 255 };
        p[..3].fill(binary);
    }
    writer.WriteBytes(&pixels).ok()?;
    let image = SoftwareBitmap::CreateCopyFromBuffer(
        &writer.DetachBuffer().ok()?,
        BitmapPixelFormat::Bgra8,
        WIDTH,
        HEIGHT * 2 + HEIGHT * 3 / 4,
    )
    .ok()?;
    let mut partial = None;
    let mut conflict = false;
    let complete = ["zh-Hans-CN", "en-US"].into_iter().find_map(|tag| {
        let language = Language::CreateLanguage(&HSTRING::from(tag)).ok()?;
        let engine = OcrEngine::TryCreateFromLanguage(&language).ok()?;
        let result = engine.RecognizeAsync(&image).ok()?.get().ok()?;
        let lines = result.Lines().ok()?;
        let mut sample = None;
        for idx in 0..lines.Size().ok()? {
            let line = lines.GetAt(idx).ok()?.Text().ok()?;
            if let Some(value) = parse(&line.to_string()) {
                if matches!(value.1, DurationRead::Minutes(_)) {
                    conflict |= partial.is_some_and(|other| other != value);
                    partial = Some(value);
                    continue;
                }
                if sample.is_some_and(|other| other != value) {
                    conflict = true;
                    return None;
                }
                sample = Some(value);
            }
        }
        sample
    });
    complete.or(if conflict { None } else { partial })
}

#[cfg(test)]
mod tests {
    use super::*;
    use DurationRead::{Full, Minutes};

    #[test]
    fn accepts_localized_clock_labels_and_dropped_colons() {
        assert_eq!(parse("00 ： 00 ／ 03 ： 52"), Some((0, Full(232_000))));
        assert_eq!(parse("0237/03:30"), Some((157_000, Full(210_000))));
        assert_eq!(parse("OO.14/03:37"), Some((14_000, Full(217_000))));
        assert_eq!(parse("1:02 / 01:02"), Some((62_000, Full(62_000))));
    }

    #[test]
    fn cropped_duration_requires_complete_elapsed_and_minutes() {
        assert_eq!(parse("OO ： 5 3 / 04"), Some((53_000, Minutes(4))));
        assert_eq!(parse("00:32/03:"), Some((32_000, Minutes(3))));
        for s in [
            "32/03",
            "00:60/03",
            "00:32/3",
            "00:32/03:5",
            "04:32/03",
            "00:32/",
        ] {
            assert_eq!(parse(s), None);
        }
    }

    #[test]
    fn rejects_incomplete_or_impossible_labels() {
        for text in [
            "00:00/00:00",
            "1:60/2:30",
            "02:01/02:00",
            "1:20",
            "a01:01/3:45",
            "01:00/2:30/4:00",
            "+1:00/3:00",
        ] {
            assert_eq!(parse(text), None, "{text}");
        }
        assert_eq!(read("qq"), None);
    }
}

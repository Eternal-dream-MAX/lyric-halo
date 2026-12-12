//! Infer CloudMusic's progress from the horizontal fill in the standard player.
//! The window is rendered to a temporary GDI bitmap. Only one scanline is read
//! into the process. No desktop DC, file, image encoder or network is involved.
use windows::Win32::{
    Foundation::{BOOL, HWND, RECT},
    Graphics::Gdi::*,
    UI::{
        HiDpi::{
            GetDpiForWindow, SetThreadDpiAwarenessContext,
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        },
        WindowsAndMessaging::{GetClientRect, IsIconic, IsWindowVisible, PW_RENDERFULLCONTENT},
    },
};
#[link(name = "user32")]
extern "system" {
    fn PrintWindow(hwnd: HWND, dest: HDC, flags: u32) -> BOOL;
}

// Use channel differences rather than brightness: both saturated red and
// light grey fills occur with different album themes.
fn distance(a: u32, b: u32) -> u32 {
    (a & 255)
        .abs_diff(b & 255)
        .max(((a >> 8) & 255).abs_diff((b >> 8) & 255))
        .max(((a >> 16) & 255).abs_diff((b >> 16) & 255))
}

fn edge(row: &[u32], radius: usize) -> Option<usize> {
    let bg = *row.get(row.len().checked_sub(3)?)?;
    // Ignore isolated song markers (up to one radius across). Require both
    // an abrupt boundary and a sustained fill on its left.
    for x in (radius * 3..row.len() - 2).rev() {
        if distance(row[x], bg) > 10
            || distance(row[x - 1], row[x]) < 24
            || !row[x - radius * 3..x].iter().all(|&c| distance(c, bg) > 20)
        {
            continue;
        }
        // Hovering adds a 16px thumb. Its centre, not the outer edge, is time.
        let thumb = row[..x]
            .iter()
            .rev()
            .take(radius * 3)
            .take_while(|&&c| distance(c, row[x - 2]) < 60)
            .count();
        if (radius * 3 / 2..=radius * 5 / 2).contains(&thumb)
            && distance(row[x - thumb - 1], row[x - 2]) > 64
        {
            return Some(x - thumb / 2);
        }
        return Some(x);
    }
    None
}

pub fn read(artist: &str, title: &str) -> Option<(u64, u64)> {
    unsafe {
        // This is a dedicated worker. Keep geometry and pixels at the same DPI.
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let (hwnd, _, current, performer) = crate::netease::window()?;
        if current != title || performer != artist {
            return None;
        }
        bar(hwnd)
    }
}

pub(super) unsafe fn visible(hwnd: HWND) -> bool {
    !IsIconic(hwnd).as_bool() && IsWindowVisible(hwnd).as_bool()
}

unsafe fn bar(hwnd: HWND) -> Option<(u64, u64)> {
    if !visible(hwnd) {
        return None;
    }
    let dpi = GetDpiForWindow(hwnd) as i32;
    let scale = |px: i32| (px * dpi + 48) / 96;
    let mut rect = RECT::default();
    GetClientRect(hwnd, &mut rect).ok()?;
    let width = rect.right;
    if dpi < 72
        || width < scale(700)
        || width.saturating_mul(rect.bottom) > 10_000_000
        || rect.bottom < scale(350)
    {
        return None;
    }
    // GetDIBits indexes rows from the bottom of the client area.
    let scan = (scale(82) - 1) as u32;
    let src = GetDC(hwnd);
    if src.is_invalid() {
        return None;
    }
    let dest = CreateCompatibleDC(src);
    let bmp = CreateCompatibleBitmap(src, width, rect.bottom);
    ReleaseDC(hwnd, src);
    let mut answer = None;
    if !dest.is_invalid() && !bmp.is_invalid() {
        let prev = SelectObject(dest, bmp);
        if !prev.is_invalid() {
            let ok = PrintWindow(hwnd, dest, PW_RENDERFULLCONTENT | 1).as_bool();
            SelectObject(dest, prev);
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: rect.bottom,
                    biPlanes: 1,
                    biBitCount: 32,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut row = vec![0u32; width as usize];
            if ok
                && GetDIBits(
                    dest,
                    bmp,
                    scan,
                    1,
                    Some(row.as_mut_ptr().cast()),
                    &mut info,
                    DIB_RGB_COLORS,
                ) == 1
            {
                answer = edge(&row, scale(8) as usize).map(|x| (x as u64, width as u64));
            }
        }
    }
    let _ = DeleteObject(bmp);
    let _ = DeleteDC(dest);
    answer
}

#[test]
fn follows_progress_and_ignores_isolated_markers() {
    let mut row = vec![0x40080b; 1057];
    row[344..352].fill(0xeeeeee);
    assert_eq!(edge(&row, 8), None);
    row[..136].fill(0xd30210);
    assert_eq!(edge(&row, 8), Some(136));
    row[..813].fill(0x898989);
    row[797..813].fill(0xffffff);
    assert_eq!(edge(&row, 8), Some(805));
    row.fill(0);
    assert_eq!(edge(&row, 8), None);
}

//! Return two numbers only when the latest play event matches the public
//! CloudMusic window. Open read-only, bind the caption, never export song JSON.
use std::ffi::{c_char, c_void, CString};
use std::path::PathBuf;
use std::ptr::{null, null_mut};

type Handle = *mut c_void;
#[link(name = "winsqlite3")]
extern "C" {
    fn sqlite3_open_v2(path: *const c_char, db: *mut Handle, flags: i32, vfs: *const c_char)
        -> i32;
    fn sqlite3_close(db: Handle) -> i32;
    fn sqlite3_prepare_v2(
        db: Handle,
        sql: *const c_char,
        len: i32,
        stmt: *mut Handle,
        tail: *mut *const c_char,
    ) -> i32;
    fn sqlite3_bind_text(
        stmt: Handle,
        index: i32,
        text: *const c_char,
        len: i32,
        destructor: *const c_void,
    ) -> i32;
    fn sqlite3_step(stmt: Handle) -> i32;
    fn sqlite3_column_int64(stmt: Handle, index: i32) -> i64;
    fn sqlite3_finalize(stmt: Handle) -> i32;
}

const READ_ONLY: i32 = 1;
const ROW: i32 = 100;
const QUERY: &std::ffi::CStr = c"
    SELECT playtime, coalesce(json_extract(jsonStr,'$.duration'), json_extract(jsonStr,'$.dt'))
    FROM historyTracks
    WHERE rowid = (SELECT rowid FROM historyTracks ORDER BY playtime DESC LIMIT 1)
      AND json_valid(jsonStr)
      AND json_extract(jsonStr,'$.name') = ?1
      AND coalesce(json_extract(jsonStr,'$.artists[0].name'), json_extract(jsonStr,'$.ar[0].name')) = ?2";

pub fn lookup(title: &str, artist: &str) -> Option<(i64, i64)> {
    let file = PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
        .join(r"NetEase\CloudMusic\Library\webdb.dat");
    if !file.is_absolute() || !file.is_file() {
        return None;
    }
    let path = CString::new(file.to_str()?).ok()?;
    let mut db = null_mut();
    let mut stmt = null_mut();
    let mut result = None;
    // The borrowed UTF-8 strings outlive the statement (SQLITE_STATIC).
    unsafe {
        if sqlite3_open_v2(path.as_ptr(), &mut db, READ_ONLY, null()) == 0
            && sqlite3_prepare_v2(db, QUERY.as_ptr(), -1, &mut stmt, null_mut()) == 0
            && sqlite3_bind_text(stmt, 1, title.as_ptr().cast(), title.len() as i32, null()) == 0
            && sqlite3_bind_text(stmt, 2, artist.as_ptr().cast(), artist.len() as i32, null()) == 0
            && sqlite3_step(stmt) == ROW
        {
            result = Some((sqlite3_column_int64(stmt, 0), sqlite3_column_int64(stmt, 1)));
        }
        sqlite3_finalize(stmt);
        sqlite3_close(db);
    }
    result
}

//! Thin adapter for OpenCode's SQLite database path.
//!
//! Session2md's `opencode` directory override points at the OpenCode data
//! directory (the one holding `opencode.db`), matching the existing UI.

use std::path::PathBuf;

pub fn get_opencode_dir() -> PathBuf {
    crate::session_manager::paths::opencode_dir()
}

pub fn get_opencode_db_path() -> PathBuf {
    if let Ok(custom_path) = std::env::var("OPENCODE_DB") {
        if !custom_path.is_empty() {
            let path = PathBuf::from(&custom_path);
            if path.is_absolute() {
                return path;
            }
            return get_opencode_dir().join(path);
        }
    }
    get_opencode_dir().join("opencode.db")
}

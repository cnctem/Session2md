//! Thin adapter for Gemini CLI's data directory.

use std::path::PathBuf;

pub fn get_gemini_dir() -> PathBuf {
    crate::session_manager::paths::gemini_dir()
}

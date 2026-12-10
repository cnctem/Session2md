//! Thin adapter for Hermes's data directory.

use std::path::PathBuf;

pub fn get_hermes_dir() -> PathBuf {
    crate::session_manager::paths::hermes_dir()
}

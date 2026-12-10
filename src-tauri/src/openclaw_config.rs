//! Thin adapter for OpenClaw's data directory.

use std::path::PathBuf;

pub fn get_openclaw_dir() -> PathBuf {
    crate::session_manager::paths::openclaw_dir()
}

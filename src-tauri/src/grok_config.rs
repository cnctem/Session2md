//! Thin adapter for Grok Build's config directory.

use std::path::PathBuf;

pub fn get_grok_config_dir() -> PathBuf {
    crate::session_manager::paths::grok_dir()
}

//! Thin adapter for Codex's config directory.

use std::path::PathBuf;

use crate::error::AppError;

pub fn get_codex_config_dir() -> PathBuf {
    crate::session_manager::paths::codex_dir()
}

pub fn get_codex_config_path() -> PathBuf {
    get_codex_config_dir().join("config.toml")
}

/// Raw `config.toml` text; missing files read as empty.
pub fn read_codex_config_text() -> Result<String, AppError> {
    let path = get_codex_config_path();
    if path.exists() {
        std::fs::read_to_string(&path).map_err(|error| AppError::io(&path, error))
    } else {
        Ok(String::new())
    }
}

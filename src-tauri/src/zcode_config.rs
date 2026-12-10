//! Thin adapter for ZCode's config directory and usage database.

use std::path::PathBuf;

use crate::settings::get_override_dir;

pub fn get_zcode_dir() -> PathBuf {
    if let Some(override_dir) = get_override_dir(&crate::app_config::AppType::ZCode) {
        return override_dir;
    }
    crate::config::get_home_dir().join(".zcode")
}

/// `~/.zcode/cli/db/db.sqlite`, shared by sessions and usage records.
pub fn get_zcode_usage_db_path() -> PathBuf {
    get_zcode_dir().join("cli").join("db").join("db.sqlite")
}

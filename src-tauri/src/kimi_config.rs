//! Thin adapter for Kimi CLI/Code's data directory.

use std::path::PathBuf;

use crate::config::get_home_dir;
use crate::settings::get_override_dir;

pub(crate) fn data_dir() -> PathBuf {
    if let Some(dir) = get_override_dir(&crate::app_config::AppType::Kimi) {
        return dir;
    }
    std::env::var_os("KIMI_CODE_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| get_home_dir().join(".kimi-code"))
}

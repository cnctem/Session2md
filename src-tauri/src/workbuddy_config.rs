//! Thin adapter for WorkBuddy's data directory.

use std::path::PathBuf;

use crate::config::get_home_dir;
use crate::settings::get_override_dir;

pub(crate) fn data_dir() -> PathBuf {
    if let Some(dir) = get_override_dir(&crate::app_config::AppType::WorkBuddy) {
        return dir;
    }
    explicit_data_dir(std::env::var("WORKBUDDY_CONFIG_DIR").ok().as_deref())
        .unwrap_or_else(|| get_home_dir().join(".workbuddy"))
}

fn explicit_data_dir(value: Option<&str>) -> Option<PathBuf> {
    value
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::explicit_data_dir;
    use std::path::PathBuf;

    #[test]
    fn blank_env_values_are_ignored() {
        assert_eq!(explicit_data_dir(Some(" /wb ")), Some(PathBuf::from("/wb")));
        assert_eq!(explicit_data_dir(Some(" \t")), None);
        assert_eq!(explicit_data_dir(None), None);
    }
}

//! Thin adapter for WorkBuddy's data directory.

use std::path::PathBuf;

use crate::config::get_home_dir;
use crate::settings::get_override_dir;

pub(crate) fn data_dirs() -> Vec<PathBuf> {
    if let Some(dir) = get_override_dir(&crate::app_config::AppType::WorkBuddy) {
        return vec![dir];
    }
    let common = explicit_data_dir(std::env::var("WORKBUDDY_CONFIG_DIR").ok().as_deref());
    let (cn, global) = match common {
        Some(dir)
            if dir
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case(".workbuddy-ai")) =>
        {
            (None, Some(dir))
        }
        other => (other, None),
    };
    let global =
        explicit_data_dir(std::env::var("WORKBUDDY_AI_CONFIG_DIR").ok().as_deref()).or(global);
    let home = get_home_dir();
    let mut dirs = vec![
        cn.unwrap_or_else(|| home.join(".workbuddy")),
        global.unwrap_or_else(|| home.join(".workbuddy-ai")),
    ];
    dirs.dedup();
    dirs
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
    #[serial_test::serial]
    fn resolves_both_editions_without_scanning_the_same_path_twice() {
        use crate::test_support::{EnvVars, TestHome};
        let home = TestHome::new();
        let global = home.path().join("custom/.workbuddy-ai");
        let _env = EnvVars::new()
            .set("WORKBUDDY_CONFIG_DIR", &global)
            .remove("WORKBUDDY_AI_CONFIG_DIR");
        assert_eq!(
            super::data_dirs(),
            vec![home.path().join(".workbuddy"), global]
        );
        let common = home.path().join("shared");
        let _env = EnvVars::new()
            .set("WORKBUDDY_CONFIG_DIR", &common)
            .set("WORKBUDDY_AI_CONFIG_DIR", &common);
        assert_eq!(super::data_dirs(), vec![common]);
    }

    #[test]
    fn blank_env_values_are_ignored() {
        assert_eq!(explicit_data_dir(Some(" /wb ")), Some(PathBuf::from("/wb")));
        assert_eq!(explicit_data_dir(Some(" \t")), None);
        assert_eq!(explicit_data_dir(None), None);
    }
}

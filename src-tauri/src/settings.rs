//! Thin bridge between the ported session providers and Session2md's settings.
//!
//! Upstream providers read a handful of values from CC Switch's global settings.
//! Session2md keeps its settings in `session2md_settings`, so this module maps
//! just those values and exposes the same function names the ported code uses.

use std::path::PathBuf;

use crate::app_config::AppType;

/// The settings values the session subsystem reads.
#[derive(Debug, Clone, Default)]
pub struct AppSettings {
    /// Raw configured directory for Antigravity/Agy, if any.
    pub agy_config_dir: Option<String>,
    /// Raw configured directory for CodeBuddy, if any.
    pub codebuddy_config_dir: Option<String>,
    /// Whether message-body search should keep its FTS5 index up to date.
    pub session_content_search_enabled: bool,
}

#[cfg(test)]
static TEST_SETTINGS: std::sync::Mutex<Option<AppSettings>> = std::sync::Mutex::new(None);

fn load_app_settings() -> AppSettings {
    let settings = crate::session2md_settings::load_settings().unwrap_or_default();
    AppSettings {
        agy_config_dir: crate::session2md_settings::directory_override("agy")
            .map(|path| path.to_string_lossy().into_owned()),
        codebuddy_config_dir: crate::session2md_settings::directory_override("codebuddy")
            .map(|path| path.to_string_lossy().into_owned()),
        session_content_search_enabled: settings.session_content_search_enabled,
    }
}

pub fn get_settings() -> AppSettings {
    #[cfg(test)]
    if let Some(settings) = TEST_SETTINGS
        .lock()
        .expect("lock Session2md test settings")
        .clone()
    {
        return settings;
    }
    load_app_settings()
}

/// Test-only in-memory update so override tests never touch the real settings
/// file. The application writes settings through the `save_session2md_settings`
/// command instead.
#[cfg(test)]
pub fn update_settings(settings: AppSettings) -> Result<(), crate::error::AppError> {
    *TEST_SETTINGS.lock().expect("lock Session2md test settings") = Some(settings);
    Ok(())
}

/// Test-only: drop the in-memory override and read the real settings again.
#[cfg(test)]
pub fn reload_settings() -> Result<(), crate::error::AppError> {
    *TEST_SETTINGS.lock().expect("lock Session2md test settings") = None;
    Ok(())
}

/// Directory override for `app`, falling back to the provider's native default.
pub fn get_override_dir(app: &AppType) -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(settings) = TEST_SETTINGS
        .lock()
        .expect("lock Session2md test settings")
        .as_ref()
    {
        let raw = match app {
            AppType::Agy => settings.agy_config_dir.as_deref(),
            AppType::Codebuddy => settings.codebuddy_config_dir.as_deref(),
            _ => None,
        };
        if let Some(raw) = raw.filter(|raw| !raw.trim().is_empty()) {
            return Some(resolve_user_path(raw));
        }
    }

    crate::session2md_settings::directory_override(app.id())
}

fn resolve_user_path(value: &str) -> PathBuf {
    if value == "~" {
        crate::config::get_home_dir()
    } else if let Some(rest) = value
        .strip_prefix("~/")
        .or_else(|| value.strip_prefix("~\\"))
    {
        crate::config::get_home_dir().join(rest)
    } else {
        PathBuf::from(value)
    }
}

/// Resolve a settings/env path value (kept for the Pi provider adapter).
pub(crate) fn resolve_override_path(value: &str) -> PathBuf {
    resolve_user_path(value)
}

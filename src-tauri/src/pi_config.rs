//! Thin adapter for Pi's native files.
//!
//! Pi owns account login and the active provider/model in `settings.json`.
//! Session2md only reads `settings.json` to discover a custom `sessionDir`; it
//! never writes Pi's files.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::get_home_dir;
use crate::error::AppError;
use crate::settings::{get_override_dir, resolve_override_path};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PiNativeDefaults {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_dir: Option<String>,
}

pub(crate) fn get_pi_agent_dir() -> Result<PathBuf, AppError> {
    resolve_pi_agent_dir(
        get_override_dir(&crate::app_config::AppType::Pi).map(|root| root.join("agent")),
        std::env::var_os("PI_CODING_AGENT_DIR"),
        get_home_dir().join(".pi").join("agent"),
    )
}

fn resolve_pi_agent_dir(
    settings_override: Option<PathBuf>,
    env_override: Option<std::ffi::OsString>,
    default_path: PathBuf,
) -> Result<PathBuf, AppError> {
    let (path, source) = match settings_override {
        Some(path) => (path, "Pi settings override"),
        None => match env_override {
            Some(value) if !value.is_empty() => (
                resolve_override_path(value.to_string_lossy().as_ref()),
                "PI_CODING_AGENT_DIR",
            ),
            _ => (default_path, "Pi default"),
        },
    };
    if !path.is_absolute() {
        return Err(AppError::InvalidInput(format!(
            "{source} must resolve to an absolute directory: {}",
            path.display()
        )));
    }
    Ok(path)
}

pub(crate) fn get_pi_settings_path() -> Result<PathBuf, AppError> {
    Ok(get_pi_agent_dir()?.join("settings.json"))
}

pub(crate) fn read_pi_native_defaults() -> Result<PiNativeDefaults, AppError> {
    let path = get_pi_settings_path()?;
    read_defaults_from(&path)
}

fn read_defaults_from(path: &Path) -> Result<PiNativeDefaults, AppError> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(PiNativeDefaults::default())
        }
        Err(error) => return Err(AppError::io(path, error)),
    };
    if text.trim().is_empty() {
        return Ok(PiNativeDefaults::default());
    }
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|error| {
        AppError::Config(format!("Invalid Pi settings {}: {error}", path.display()))
    })?;
    let object = value.as_object().ok_or_else(|| {
        AppError::Config(format!(
            "Pi settings root must be an object: {}",
            path.display()
        ))
    })?;
    let optional_string = |key: &str| {
        object
            .get(key)
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    Ok(PiNativeDefaults {
        default_provider: optional_string("defaultProvider"),
        default_model: optional_string("defaultModel"),
        session_dir: optional_string("sessionDir"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_session_dir_from_settings() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("settings.json");
        std::fs::write(
            &path,
            r#"{"defaultProvider":"p","defaultModel":"m","sessionDir":"/tmp/sessions"}"#,
        )
        .expect("write settings");

        let defaults = read_defaults_from(&path).expect("read defaults");
        assert_eq!(defaults.default_provider.as_deref(), Some("p"));
        assert_eq!(defaults.default_model.as_deref(), Some("m"));
        assert_eq!(defaults.session_dir.as_deref(), Some("/tmp/sessions"));
    }

    #[test]
    fn missing_settings_are_default_and_broken_settings_fail() {
        let dir = tempfile::tempdir().expect("temp dir");
        let missing = dir.path().join("missing.json");
        assert_eq!(
            read_defaults_from(&missing).expect("missing is default"),
            PiNativeDefaults::default()
        );

        let broken = dir.path().join("broken.json");
        std::fs::write(&broken, "{").expect("write broken");
        assert!(read_defaults_from(&broken).is_err());
    }
}

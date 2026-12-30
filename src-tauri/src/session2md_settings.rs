use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;

#[cfg(test)]
static TEST_DIRECTORY_OVERRIDES: std::sync::LazyLock<std::sync::Mutex<BTreeMap<String, PathBuf>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(BTreeMap::new()));

pub const SESSION_PROVIDER_IDS: [&str; 31] = [
    "codex",
    "claude",
    "gemini",
    "grokbuild",
    "opencode",
    "openclaw",
    "hermes",
    "pi",
    "mcode",
    "dsh",
    "kimi",
    "zcode",
    "qoder",
    "qwen",
    "workbuddy",
    "agy",
    "codebuddy",
    "copilot",
    "omp",
    "stepcode",
    "cursor",
    "kilocode",
    "cline",
    "goose",
    "zed",
    "mimocode",
    "deveco",
    "reasonix",
    "continue",
    "crush",
    "teleagent",
];

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session2mdSettings {
    #[serde(default)]
    pub directory_overrides: BTreeMap<String, String>,
    #[serde(default)]
    pub hidden_providers: BTreeSet<String>,
    #[serde(default)]
    pub auto_check_updates: Option<bool>,
    /// Index message bodies with SQLite FTS5 so content search works across
    /// sessions. Stored under the Session2md config directory.
    #[serde(default = "default_true")]
    pub session_content_search_enabled: bool,
}

impl Default for Session2mdSettings {
    fn default() -> Self {
        Self {
            directory_overrides: BTreeMap::new(),
            hidden_providers: BTreeSet::new(),
            auto_check_updates: None,
            session_content_search_enabled: true,
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session2mdSettingsSnapshot {
    pub directory_overrides: BTreeMap<String, String>,
    pub hidden_providers: BTreeSet<String>,
    pub auto_check_updates: Option<bool>,
    pub session_content_search_enabled: bool,
    pub resolved_directories: BTreeMap<String, String>,
}

pub fn load_settings() -> Result<Session2mdSettings, String> {
    let path = settings_path();
    if !path.exists() {
        return Ok(Session2mdSettings::default());
    }

    let content = fs::read_to_string(&path)
        .map_err(|error| format!("Failed to read Session2md settings: {error}"))?;
    let mut settings = serde_json::from_str::<Session2mdSettings>(&content)
        .map_err(|error| format!("Failed to parse Session2md settings: {error}"))?;
    normalize_settings(&mut settings);
    Ok(settings)
}

pub fn save_settings(
    mut settings: Session2mdSettings,
) -> Result<Session2mdSettingsSnapshot, String> {
    normalize_settings(&mut settings);

    let path = settings_path();
    let parent = path
        .parent()
        .ok_or_else(|| "Failed to resolve Session2md settings directory".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Failed to create Session2md settings directory: {error}"))?;

    let serialized = serde_json::to_vec_pretty(&settings)
        .map_err(|error| format!("Failed to serialize Session2md settings: {error}"))?;
    let temporary_path = path.with_extension("json.tmp");
    fs::write(&temporary_path, serialized)
        .map_err(|error| format!("Failed to write Session2md settings: {error}"))?;
    fs::rename(&temporary_path, &path)
        .map_err(|error| format!("Failed to save Session2md settings: {error}"))?;

    Ok(snapshot_from(settings))
}

pub fn get_settings_snapshot() -> Result<Session2mdSettingsSnapshot, String> {
    load_settings().map(snapshot_from)
}

pub fn directory_override(directory_id: &str) -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(path) = TEST_DIRECTORY_OVERRIDES
        .lock()
        .expect("lock test directory overrides")
        .get(directory_id)
        .cloned()
    {
        return Some(path);
    }
    load_settings()
        .ok()?
        .directory_overrides
        .get(directory_id)
        .map(|value| resolve_user_path(value))
}

/// Test-only directory override. Keeps provider roots inside a temp directory
/// without writing the user's settings file; callers must clear it afterwards
/// (tests using it are `#[serial]`).
#[cfg(test)]
pub(crate) fn set_test_directory_override(directory_id: &str, path: Option<PathBuf>) {
    let mut overrides = TEST_DIRECTORY_OVERRIDES
        .lock()
        .expect("lock test directory overrides");
    match path {
        Some(path) => {
            overrides.insert(directory_id.to_string(), path);
        }
        None => {
            overrides.remove(directory_id);
        }
    }
}

fn snapshot_from(settings: Session2mdSettings) -> Session2mdSettingsSnapshot {
    Session2mdSettingsSnapshot {
        directory_overrides: settings.directory_overrides,
        hidden_providers: settings.hidden_providers,
        auto_check_updates: settings.auto_check_updates,
        session_content_search_enabled: settings.session_content_search_enabled,
        resolved_directories: crate::session_manager::paths::resolved_directories(),
    }
}

fn normalize_settings(settings: &mut Session2mdSettings) {
    settings.directory_overrides.retain(|directory_id, value| {
        if !SESSION_PROVIDER_IDS.contains(&directory_id.as_str()) {
            return false;
        }

        let trimmed = value.trim();
        if trimmed.is_empty() {
            return false;
        }

        *value = trimmed.to_string();
        true
    });
    settings
        .hidden_providers
        .retain(|provider_id| SESSION_PROVIDER_IDS.contains(&provider_id.as_str()));
}

fn settings_path() -> PathBuf {
    settings_dir().join("settings.json")
}

/// Session2md's own config directory (`~/Library/Application Support/session2md`
/// on macOS, `%APPDATA%/session2md` on Windows, `~/.config/session2md` on Linux).
pub(crate) fn settings_dir() -> PathBuf {
    if let Some(home) = crate::config::test_home_override() {
        return home.join(".config/session2md");
    }
    dirs::config_dir()
        .unwrap_or_else(|| home_dir().join(".config"))
        .join("session2md")
}

fn home_dir() -> PathBuf {
    crate::config::get_home_dir()
}

fn resolve_user_path(value: &str) -> PathBuf {
    if value == "~" {
        home_dir()
    } else if let Some(rest) = value
        .strip_prefix("~/")
        .or_else(|| value.strip_prefix("~\\"))
    {
        home_dir().join(rest)
    } else {
        PathBuf::from(value)
    }
}

#[cfg(test)]
mod tests {
    use super::{normalize_settings, Session2mdSettings};
    use std::collections::{BTreeMap, BTreeSet};

    #[test]
    fn normalization_keeps_only_known_non_empty_directory_overrides() {
        let mut settings = Session2mdSettings {
            directory_overrides: BTreeMap::from([
                ("codex".to_string(), "  /tmp/codex  ".to_string()),
                ("unknown".to_string(), "/tmp/unknown".to_string()),
                ("claude".to_string(), "   ".to_string()),
            ]),
            hidden_providers: BTreeSet::new(),
            ..Session2mdSettings::default()
        };

        normalize_settings(&mut settings);

        assert_eq!(
            settings.directory_overrides,
            BTreeMap::from([("codex".to_string(), "/tmp/codex".to_string())])
        );
    }

    #[test]
    fn normalization_keeps_only_known_hidden_providers() {
        let mut settings = Session2mdSettings {
            directory_overrides: BTreeMap::new(),
            hidden_providers: BTreeSet::from([
                "codex".to_string(),
                "unknown".to_string(),
                "dsh".to_string(),
            ]),
            ..Session2mdSettings::default()
        };

        normalize_settings(&mut settings);

        assert_eq!(
            settings.hidden_providers,
            BTreeSet::from(["codex".to_string(), "dsh".to_string()])
        );
    }

    #[test]
    fn missing_hidden_providers_defaults_to_empty() {
        let settings: Session2mdSettings =
            serde_json::from_str(r#"{"directoryOverrides":{}}"#).expect("settings");

        assert!(settings.hidden_providers.is_empty());
        assert_eq!(settings.auto_check_updates, None);
        assert!(settings.session_content_search_enabled);
    }

    #[test]
    fn explicit_search_setting_is_preserved() {
        let settings: Session2mdSettings =
            serde_json::from_str(r#"{"sessionContentSearchEnabled":false}"#).expect("settings");

        assert!(!settings.session_content_search_enabled);
    }

    #[test]
    fn legacy_export_settings_are_ignored() {
        let settings: Session2mdSettings = serde_json::from_str(
            r#"{"promptBeforeExport":false,"exportFormat":"reader","exportThinking":true}"#,
        )
        .expect("settings");

        assert!(settings.session_content_search_enabled);
    }

    #[test]
    fn auto_check_updates_tristate_is_preserved() {
        let unset: Session2mdSettings =
            serde_json::from_str(r#"{"autoCheckUpdates":null}"#).expect("settings");
        let enabled: Session2mdSettings =
            serde_json::from_str(r#"{"autoCheckUpdates":true}"#).expect("settings");
        let disabled: Session2mdSettings =
            serde_json::from_str(r#"{"autoCheckUpdates":false}"#).expect("settings");

        assert_eq!(unset.auto_check_updates, None);
        assert_eq!(enabled.auto_check_updates, Some(true));
        assert_eq!(disabled.auto_check_updates, Some(false));
    }
}

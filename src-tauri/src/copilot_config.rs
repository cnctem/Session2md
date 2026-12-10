//! Thin adapter for GitHub Copilot CLI's local session directory.

use std::path::PathBuf;

use crate::config::get_home_dir;
use crate::settings::get_override_dir;

/// Copilot config directory: Session2md override, then `COPILOT_HOME`, then
/// `~/.copilot`.
pub fn copilot_dir() -> PathBuf {
    if let Some(dir) = get_override_dir(&crate::app_config::AppType::Copilot) {
        return dir;
    }
    std::env::var_os("COPILOT_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| get_home_dir().join(".copilot"))
}

pub fn session_state_dir() -> PathBuf {
    copilot_dir().join("session-state")
}

/// `copilot --resume=<id>`, pinned to the configured home when there is one.
pub fn resume_command(session_id: &str) -> String {
    if let Some(dir) = copilot_dir_override() {
        #[cfg(windows)]
        return format!(
            "$env:COPILOT_HOME = '{}'; copilot --resume={session_id}",
            dir.to_string_lossy().replace('\'', "''")
        );
        #[cfg(not(windows))]
        return format!(
            "env COPILOT_HOME={} copilot --resume={session_id}",
            crate::session_manager::terminal::shell_escape(&dir.to_string_lossy())
        );
    }
    format!("copilot --resume={session_id}")
}

fn copilot_dir_override() -> Option<PathBuf> {
    get_override_dir(&crate::app_config::AppType::Copilot)
}

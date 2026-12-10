//! Thin adapter for Antigravity (`agy`) paths and resume commands.
//!
//! The session reader only needs the Antigravity root, the CLI directory, the
//! provider key-profile root, and a resume command. Provider management lives
//! outside Session2md, so this delegates to `session_manager::paths` and the
//! Session2md directory override for `agy`.

use std::path::{Path, PathBuf};

use crate::config::get_home_dir;
use crate::settings::get_override_dir;

/// Configured Antigravity root, normalized away from a `antigravity-cli` /
/// `antigravity` / `config` subdirectory. `None` means the native `~/.gemini`.
pub(crate) fn override_root_dir() -> Option<PathBuf> {
    get_override_dir(&crate::app_config::AppType::Agy).map(|dir| root_from_override(&dir))
}

/// Antigravity home root (`~/.gemini` by default).
pub(crate) fn agy_root_dir() -> PathBuf {
    override_root_dir().unwrap_or_else(|| get_home_dir().join(".gemini"))
}

fn root_from_override(dir: &Path) -> PathBuf {
    let is_subdir = dir
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| matches!(name, "antigravity-cli" | "antigravity" | "config"));
    if is_subdir {
        if let Some(parent) = dir.parent().filter(|parent| !parent.as_os_str().is_empty()) {
            return parent.to_path_buf();
        }
    }
    dir.to_path_buf()
}

/// `~/.gemini/antigravity-cli`.
pub fn agy_dir() -> PathBuf {
    agy_root_dir().join("antigravity-cli")
}

/// Where per-provider private `--gemini_dir` profiles live. Session2md does not
/// manage providers, so this is normally empty; it is still scanned because the
/// upstream reader supports it on CC Switch installs.
pub fn key_profiles_root() -> PathBuf {
    crate::config::get_app_config_dir().join("agy")
}

/// `agy --conversation=<id>` (optionally pinned to a private `--gemini_dir`).
pub fn resume_command(gemini_dir: Option<&Path>, conversation: &str) -> String {
    match gemini_dir {
        Some(dir) => format!(
            "agy {} --conversation={conversation}",
            shell_word(&format!("--gemini_dir={}", dir.to_string_lossy()))
        ),
        None => format!("agy --conversation={conversation}"),
    }
}

fn shell_word(value: &str) -> String {
    let plain = !value.is_empty()
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '='));
    if plain {
        value.to_string()
    } else {
        format!("'{}'", value.replace('\'', r"'\''"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resume_command_is_shell_safe() {
        assert_eq!(resume_command(None, "conv-1"), "agy --conversation=conv-1");
        assert_eq!(
            resume_command(Some(Path::new("/tmp/a b")), "conv-1"),
            "agy '--gemini_dir=/tmp/a b' --conversation=conv-1"
        );
    }

    #[test]
    fn override_normalizes_nested_directories() {
        assert_eq!(
            root_from_override(Path::new("/tmp/home/.gemini/antigravity-cli")),
            PathBuf::from("/tmp/home/.gemini")
        );
        assert_eq!(
            root_from_override(Path::new("/tmp/home/custom")),
            PathBuf::from("/tmp/home/custom")
        );
    }
}

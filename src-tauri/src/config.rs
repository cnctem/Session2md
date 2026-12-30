//! Session2md-local replacements for the CC Switch config helpers that the
//! ported session subsystem needs.
//!
//! The upstream session code reached into CC Switch's global config for the
//! home directory, the app config directory and atomic writes. Session2md has no
//! provider/account layer, so this module keeps only those path and file
//! primitives and routes provider directories through `session_manager::paths`.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::error::AppError;

/// User home directory.
///
/// Tests and dev bridge runs may redirect session stores and settings to a temporary home.
pub fn get_home_dir() -> PathBuf {
    if let Some(home) = test_home_override() {
        return home;
    }

    dirs::home_dir().unwrap_or_else(|| {
        log::warn!(
            "Failed to resolve the user home directory; falling back to the current directory"
        );
        PathBuf::from(".")
    })
}

/// Explicit home override for tests and debugging (`SESSION2MD_TEST_HOME`).
pub(crate) fn test_home_override() -> Option<PathBuf> {
    let raw = std::env::var_os("SESSION2MD_TEST_HOME")?;
    let lossy = raw.to_string_lossy();
    let trimmed = lossy.trim();
    (!trimmed.is_empty()).then(|| PathBuf::from(trimmed))
}

/// Whether a path lives on a Windows WSL network share, where SQLite cannot
/// take byte-range locks.
pub(crate) fn is_wsl_path(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if let Some(Component::Prefix(prefix)) = path.components().next() {
            match prefix.kind() {
                Prefix::UNC(server, _) | Prefix::VerbatimUNC(server, _) => {
                    let server = server.to_string_lossy();
                    return server.eq_ignore_ascii_case("wsl$")
                        || server.eq_ignore_ascii_case("wsl.localhost");
                }
                _ => {}
            }
        }
        false
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

#[cfg(windows)]
pub(crate) fn derive_wsl_home_dir(dir: &Path) -> Option<PathBuf> {
    use std::path::Component;

    if !is_wsl_path(dir) {
        return None;
    }
    // Keep the UNC prefix and share, accepting only /root or /home/<user>.
    let mut components = dir.components();
    let mut home: PathBuf = components.by_ref().take(2).collect();
    let Component::Normal(first) = components.next()? else {
        return None;
    };
    home.push(first);
    if first == "home" {
        let Component::Normal(user) = components.next()? else {
            return None;
        };
        home.push(user);
    } else if first != "root" {
        return None;
    }
    if components.any(|part| part == Component::ParentDir) {
        return None;
    }
    Some(home)
}

/// SQLite fixtures cannot run when the temporary directory is a WSL share.
#[cfg(test)]
pub(crate) fn sqlite_unsupported_in_temp_dir() -> bool {
    let temp = std::env::temp_dir();
    let unsupported = is_wsl_path(&temp);
    if unsupported {
        eprintln!(
            "temp dir {} is a WSL share where SQLite cannot lock; skipping",
            temp.display()
        );
    }
    unsupported
}

/// Claude Code config directory, honouring the Session2md directory override.
pub fn get_claude_config_dir() -> PathBuf {
    crate::session_manager::paths::claude_dir()
}

/// Session2md's own config directory. Used for Session2md-owned state such as
/// the content-search index; never for provider data.
pub fn get_app_config_dir() -> PathBuf {
    crate::session2md_settings::settings_dir()
}

fn temporary_sibling(path: &Path) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let nonce = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut name = path
        .file_name()
        .map(|name| name.to_os_string())
        .unwrap_or_default();
    name.push(format!(".tmp-{}-{nonce}", std::process::id()));
    path.with_file_name(name)
}

/// Atomically replace `path` with `data` (write a sibling then rename).
pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), AppError> {
    atomic_write_with_mode(path, data, None)
}

/// Write UTF-8 text atomically, creating parent directories as needed.
pub fn write_text_file(path: &Path, data: &str) -> Result<(), AppError> {
    atomic_write(path, data.as_bytes())
}

/// Same as [`atomic_write`], but the new file is private (0600) on Unix. Used
/// for files that may carry credentials.
pub fn atomic_write_private(path: &Path, data: &[u8]) -> Result<(), AppError> {
    atomic_write_with_mode(path, data, Some(0o600))
}

fn atomic_write_with_mode(
    path: &Path,
    data: &[u8],
    unix_mode: Option<u32>,
) -> Result<(), AppError> {
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent).map_err(|error| AppError::io(parent, error))?;
    }

    let temporary = temporary_sibling(path);
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        if let Some(mode) = unix_mode {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(mode);
        }
        let mut file = options
            .open(&temporary)
            .map_err(|error| AppError::io(&temporary, error))?;
        file.write_all(data)
            .map_err(|error| AppError::io(&temporary, error))?;
        file.sync_all()
            .map_err(|error| AppError::io(&temporary, error))?;
        drop(file);

        #[cfg(windows)]
        if path.exists() {
            // Windows rename does not replace an existing file.
            fs::remove_file(path).map_err(|error| AppError::io(path, error))?;
        }
        fs::rename(&temporary, path).map_err(|error| AppError::io(path, error))
    })();

    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

/// Serialize `data` as pretty JSON and write it atomically.
pub fn write_json_file<T: serde::Serialize>(path: &Path, data: &T) -> Result<(), AppError> {
    let bytes = serde_json::to_vec_pretty(data)
        .map_err(|error| AppError::Message(format!("Failed to serialize JSON: {error}")))?;
    atomic_write(path, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_existing_contents() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("nested").join("file.bin");

        atomic_write(&path, b"first").expect("first write");
        atomic_write_private(&path, b"second").expect("second write");

        assert_eq!(fs::read(&path).expect("read back"), b"second");
        assert_eq!(
            fs::read_dir(path.parent().unwrap())
                .expect("list parent")
                .count(),
            1,
            "temporary sibling should be renamed, not left behind"
        );
    }

    #[test]
    fn test_home_override_ignores_blank_values() {
        let key = "SESSION2MD_TEST_HOME";
        let previous = std::env::var_os(key);
        std::env::set_var(key, "   ");
        assert!(test_home_override().is_none());
        std::env::set_var(key, "/tmp/example-home");
        assert_eq!(
            test_home_override(),
            Some(PathBuf::from("/tmp/example-home"))
        );
        match previous {
            Some(value) => std::env::set_var(key, value),
            None => std::env::remove_var(key),
        }
    }
}

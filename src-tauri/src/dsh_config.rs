//! Thin adapter for DeepSeek Harness's data directory.

use std::path::PathBuf;

pub(crate) fn data_dir() -> PathBuf {
    crate::session_manager::paths::dsh_dir()
}

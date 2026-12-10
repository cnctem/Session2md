//! Thin adapter for MCode's data directory.

use std::path::PathBuf;

pub(crate) fn data_dir() -> PathBuf {
    crate::session_manager::paths::mcode_dir()
}

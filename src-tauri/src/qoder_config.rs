//! Thin adapter for Qoder CLI's two editions (global and CN).

use std::path::PathBuf;

use crate::config::get_home_dir;
use crate::settings::get_override_dir;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QoderEdition {
    Global,
    Cn,
}

impl QoderEdition {
    pub const ALL: [QoderEdition; 2] = [QoderEdition::Global, QoderEdition::Cn];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::Cn => "cn",
        }
    }
}

/// Global edition honours the Session2md `qoder` directory override; the CN
/// edition keeps its own `QODERCN_CONFIG_DIR` / `~/.qoder-cn` location.
pub fn data_dir(edition: QoderEdition) -> PathBuf {
    match edition {
        QoderEdition::Global => {
            if let Some(dir) = get_override_dir(&crate::app_config::AppType::Qoder) {
                return dir;
            }
            std::env::var_os("QODER_CONFIG_DIR")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| get_home_dir().join(".qoder"))
        }
        QoderEdition::Cn => std::env::var_os("QODERCN_CONFIG_DIR")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| get_home_dir().join(".qoder-cn")),
    }
}

/// The CLI binary name used in resume commands.
pub fn cli_executable(edition: QoderEdition) -> &'static str {
    match edition {
        QoderEdition::Cn => "qoderclicn",
        QoderEdition::Global => "qodercli",
    }
}

//! The subset of CC Switch's `AppType` that the ported session subsystem uses.
//!
//! Session2md has no provider/account management; this enum only keys directory
//! overrides and keeps the upstream call sites readable.

use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppType {
    Claude,
    Codex,
    Gemini,
    GrokBuild,
    OpenCode,
    OpenClaw,
    Hermes,
    Pi,
    Mcode,
    Kimi,
    Dsh,
    Agy,
    Omp,
    StepCode,
    Copilot,
    WorkBuddy,
    Codebuddy,
    ZCode,
    Qoder,
}

impl AppType {
    /// Stable id used by Session2md settings (`directoryOverrides`, hidden list).
    pub const fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::GrokBuild => "grokbuild",
            Self::OpenCode => "opencode",
            Self::OpenClaw => "openclaw",
            Self::Hermes => "hermes",
            Self::Pi => "pi",
            Self::Mcode => "mcode",
            Self::Kimi => "kimi",
            Self::Dsh => "dsh",
            Self::Agy => "agy",
            Self::Omp => "omp",
            Self::StepCode => "stepcode",
            Self::Copilot => "copilot",
            Self::WorkBuddy => "workbuddy",
            Self::Codebuddy => "codebuddy",
            Self::ZCode => "zcode",
            Self::Qoder => "qoder",
        }
    }

    /// Upstream call sites use `as_str`; keep the same name.
    pub const fn as_str(self) -> &'static str {
        self.id()
    }
}

impl fmt::Display for AppType {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.id())
    }
}

#[cfg(test)]
mod tests {
    use super::AppType;

    #[test]
    fn every_provider_has_a_stable_settings_id() {
        assert_eq!(AppType::GrokBuild.id(), "grokbuild");
        assert_eq!(AppType::WorkBuddy.id(), "workbuddy");
        assert_eq!(AppType::Codebuddy.id(), "codebuddy");
        assert_eq!(AppType::ZCode.id(), "zcode");
        assert_eq!(AppType::Agy.id(), "agy");
    }
}

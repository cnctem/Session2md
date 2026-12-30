//! Read-only Step Code path and session configuration.
use crate::{app_config::AppType, config::get_home_dir, error::AppError};
use std::{
    fs::File,
    io::{ErrorKind, Read},
    path::{Component, Path, PathBuf},
};

fn paths_from_agent_dir(path: &Path) -> (PathBuf, PathBuf) {
    let a = normalize_lexical(path);
    (a.parent().map_or_else(|| a.clone(), Path::to_path_buf), a)
}

fn normalize_lexical(path: &Path) -> PathBuf {
    path.components().fold(PathBuf::new(), |mut out, part| {
        match part {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir | Component::Normal(_) => out.push(part.as_os_str()),
            Component::ParentDir => _ = out.pop(),
            Component::CurDir => {}
        }
        out
    })
}

fn resolve_override_path(raw: &str, home: &Path) -> Result<PathBuf, AppError> {
    let exp = if raw == "~" {
        home.to_path_buf()
    } else if let Some(r) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        let mut p = home.to_path_buf();
        r.split(['/', '\\'])
            .filter(|s| !s.is_empty())
            .for_each(|s| p.push(s));
        p
    } else {
        PathBuf::from(raw)
    };
    let abs = if exp.is_absolute() {
        exp
    } else {
        std::env::current_dir()
            .map_err(|e| AppError::Config(format!("Cannot resolve Step Code path: {e}")))?
            .join(exp)
    };
    Ok(normalize_lexical(&abs))
}

fn resolve_paths(
    home: &Path,
    cfg: Option<&str>,
    agent: Option<&str>,
) -> Result<(PathBuf, PathBuf), AppError> {
    if let Some(raw) = agent.map(str::trim).filter(|s| !s.is_empty()) {
        return Ok(paths_from_agent_dir(&resolve_override_path(raw, home)?));
    }
    let dir = cfg
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(".stepcode");
    let root = normalize_lexical(&home.join(dir.trim_start_matches(['/', '\\'])));
    Ok((root.clone(), root.join("agent")))
}

fn current_paths() -> Result<(PathBuf, PathBuf), AppError> {
    if let Some(root) = crate::settings::get_override_dir(&AppType::StepCode) {
        let agent = root.join("agent");
        return Ok((root, agent));
    }
    let cfg = std::env::var("STEPCODE_CONFIG_DIR").ok();
    let agent = std::env::var("STEP_CODING_AGENT_DIR").ok();
    resolve_paths(&get_home_dir(), cfg.as_deref(), agent.as_deref())
}

pub(crate) fn get_stepcode_config_root() -> Result<PathBuf, AppError> {
    Ok(current_paths()?.0)
}

pub(crate) fn get_stepcode_agent_dir() -> Result<PathBuf, AppError> {
    Ok(current_paths()?.1)
}

pub(crate) fn get_stepcode_config_path() -> Result<PathBuf, AppError> {
    Ok(get_stepcode_config_root()?.join("config.toml"))
}

/// Ignore unrelated settings and keep TOML source lines out of diagnostics.
pub(crate) fn read_stepcode_session_dir() -> Result<Option<String>, AppError> {
    const MAX_BYTES: u64 = 1024 * 1024;
    let path = get_stepcode_config_path()?;
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(AppError::io(&path, e)),
    };
    let mut text = String::new();
    file.take(MAX_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|e| AppError::io(&path, e))?;
    if text.len() as u64 > MAX_BYTES {
        return Err(AppError::Config("Step Code config exceeds 1 MiB".into()));
    }
    let config = text
        .parse::<toml::Table>()
        .map_err(|_| AppError::Config("Invalid Step Code config.toml".into()))?;
    let Some(value) = config.get("sessionDir") else {
        return Ok(None);
    };
    let dir = value
        .as_str()
        .ok_or_else(|| AppError::Config("Step Code sessionDir must be a string".into()))?
        .trim();
    Ok((!dir.is_empty()).then(|| dir.to_string()))
}

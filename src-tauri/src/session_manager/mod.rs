pub mod cache;
pub mod content;
#[cfg(windows)]
pub(crate) mod hermes_wsl;
pub mod model;
pub mod paths;
pub mod providers;
pub mod search;
mod search_revision;
pub mod terminal;

use crate::sync_utils::MutexExt;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

// 其余模型类型从 `session_manager::model` 引用
pub use model::SessionMessage;
use providers::{
    agy, claude, cline, codebuddy, codex, continue_session, copilot, crush, cursor, deveco, dsh,
    gemini, goose, grokbuild, hermes, kilocode, kimi, mcode, mimocode, omp, openclaw, opencode, pi,
    qoder, qwen, reasonix, stepcode, teleagent, workbuddy, zcode, zed,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMeta {
    /// Whether Session2md may physically delete this session.
    pub can_delete: bool,
    pub provider_id: String,
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_active_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_command: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteSessionRequest {
    pub provider_id: String,
    pub session_id: String,
    pub source_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteSessionOutcome {
    pub provider_id: String,
    pub session_id: String,
    pub source_path: String,
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan_sessions_excluding(&BTreeSet::new())
}

/// Scan only the providers the user can see. Hidden providers are skipped
/// before threads are spawned, so hiding a large source also speeds up startup
/// and removes the need to scan it just to throw the results away.
pub fn scan_sessions_excluding(hidden: &BTreeSet<String>) -> Vec<SessionMeta> {
    let scan = scan_sessions_with_status(hidden);
    let sessions = scan.sessions.clone();
    *RECENT_SCAN.lock_recover() = Some((Instant::now(), scan));
    sessions
}

/// Scan just these providers, leaving the other sources alone. Used when the
/// visible Agent set grows or one provider's configured directory changes, so
/// the browser can merge the missing part instead of rescanning every source.
pub fn scan_sessions_for_providers(
    providers: &[String],
    hidden: &BTreeSet<String>,
) -> Vec<SessionMeta> {
    let only: HashSet<String> = providers.iter().cloned().collect();
    scan_sessions_selected(hidden, Some(&only)).sessions
}

fn hidden_provider_ids() -> BTreeSet<String> {
    crate::session2md_settings::load_settings()
        .map(|settings| settings.hidden_providers)
        .unwrap_or_default()
}

// The index request follows list_sessions. Reuse that scan once, including its
// completeness flags; enabling from a cached page or a queued rerun scans afresh.
static RECENT_SCAN: LazyLock<Mutex<Option<(Instant, SessionScan)>>> =
    LazyLock::new(|| Mutex::new(None));
const SCAN_REUSE_WINDOW: Duration = Duration::from_secs(5);

/// Scan for the index. `only` restricts the run to the providers whose scope
/// changed; the full-scan reuse slot is deliberately bypassed then, because a
/// cached full scan cannot contain a provider that was hidden at scan time.
pub(crate) fn scan_for_index(only: Option<&HashSet<String>>) -> SessionScan {
    let hidden = hidden_provider_ids();
    match only {
        Some(only) => scan_sessions_selected(&hidden, Some(only)),
        None => {
            let mut scan = take_recent_scan(&RECENT_SCAN, Instant::now())
                .unwrap_or_else(|| scan_sessions_with_status(&hidden));
            // Hidden providers are not scanned on a full pass. Treat them as
            // complete so the index drops their previously indexed rows instead
            // of keeping a growing cache of sessions the browser would filter
            // out anyway. Scoped runs skip this on purpose: hiding an Agent
            // must not trigger any index work, and its rows stay reusable for
            // when it is shown again.
            scan.complete_providers.extend(hidden);
            scan
        }
    }
}

fn take_recent_scan(
    slot: &Mutex<Option<(Instant, SessionScan)>>,
    now: Instant,
) -> Option<SessionScan> {
    slot.lock_recover()
        .take()
        .filter(|(created, _)| now.saturating_duration_since(*created) <= SCAN_REUSE_WINDOW)
        .map(|(_, scan)| scan)
}

pub(crate) struct SessionScan {
    pub sessions: Vec<SessionMeta>,
    pub complete_providers: HashSet<String>,
}

pub(crate) fn scan_sessions_with_status(hidden: &BTreeSet<String>) -> SessionScan {
    scan_sessions_selected(hidden, None)
}

fn scan_sessions_selected(
    hidden: &BTreeSet<String>,
    only: Option<&HashSet<String>>,
) -> SessionScan {
    use providers::utils::ScanStatus;
    type Scanner = fn(&mut ScanStatus) -> Vec<SessionMeta>;
    let scanners: [(&str, Scanner); 31] = [
        ("codex", codex::scan_sessions_with_status),
        ("claude", claude::scan_sessions_with_status),
        ("opencode", opencode::scan_sessions_with_status),
        ("openclaw", openclaw::scan_sessions_with_status),
        ("gemini", gemini::scan_sessions_with_status),
        ("hermes", hermes::scan_sessions_with_status),
        ("grokbuild", grokbuild::scan_sessions_with_status),
        ("pi", pi::scan_sessions_with_status),
        ("omp", omp::scan_sessions_with_status),
        ("stepcode", stepcode::scan_sessions_with_status),
        ("mcode", mcode::scan_sessions_with_status),
        ("copilot", copilot::scan_sessions_with_status),
        // 国际版和国内版的会话都归在 qoder 下
        ("qoder", qoder::scan_sessions_with_status),
        // 以下来源的扫描还不报告读取失败，按完整处理
        ("kimi", |_| kimi::scan_sessions()),
        ("dsh", dsh::scan_sessions_with_status),
        ("agy", |_| agy::scan_sessions()),
        ("workbuddy", |_| workbuddy::scan_sessions()),
        ("codebuddy", |_| codebuddy::scan_sessions()),
        ("zcode", |_| zcode::scan_sessions()),
        // Session2md-only providers (migrated from the pre-upstream model).
        ("cline", |_| cline::scan_sessions()),
        ("continue", |_| continue_session::scan_sessions()),
        ("crush", |_| crush::scan_sessions()),
        ("cursor", |_| cursor::scan_sessions()),
        ("deveco", |_| deveco::scan_sessions()),
        ("goose", |_| goose::scan_sessions()),
        ("kilocode", |_| kilocode::scan_sessions()),
        ("mimocode", |_| mimocode::scan_sessions()),
        ("qwen", |_| qwen::scan_sessions()),
        ("reasonix", |_| reasonix::scan_sessions()),
        ("teleagent", |_| teleagent::scan_sessions()),
        ("zed", |_| zed::scan_sessions()),
    ];
    let mut scan = SessionScan {
        sessions: Vec::new(),
        complete_providers: HashSet::new(),
    };
    std::thread::scope(|scope| {
        let handles: Vec<_> = scanners
            .into_iter()
            .filter(|(provider, _)| !hidden.contains(*provider))
            .filter(|(provider, _)| only.is_none_or(|only| only.contains(*provider)))
            .map(|(provider, scanner)| {
                (
                    provider,
                    scope.spawn(move || {
                        let mut status = ScanStatus::default();
                        let sessions = scanner(&mut status);
                        (sessions, status)
                    }),
                )
            })
            .collect();
        for (provider, handle) in handles {
            // A failed worker is not evidence that all its sessions were deleted.
            if let Ok((sessions, status)) = handle.join() {
                scan.sessions.extend(sessions);
                if !status.incomplete {
                    scan.complete_providers.insert(provider.to_string());
                }
            }
        }
    });
    for session in &mut scan.sessions {
        if session.provider_id != "dsh" {
            session.can_delete =
                provider_can_delete(&session.provider_id, session.source_path.as_deref());
        }
    }
    scan.sessions.sort_by(|a, b| {
        let a_ts = a.last_active_at.or(a.created_at).unwrap_or(0);
        let b_ts = b.last_active_at.or(b.created_at).unwrap_or(0);
        b_ts.cmp(&a_ts)
    });
    scan
}

/// Whether Session2md may physically delete a session.
///
/// Follows upstream's refusal list, plus two local rules:
/// - DeepSeek Harness sessions are deletable offline (the scanner derives this
///   from the session header and layout), because DSH has no delete API.
/// - Antigravity sessions are only deletable through the CLI root; desktop,
///   IDE, ACP, T3 Code and Orca copies are left to their owner.
fn provider_can_delete(provider_id: &str, source_path: Option<&str>) -> bool {
    match provider_id {
        "copilot" | "mcode" | "workbuddy" | "codebuddy" | "qoder" | "zcode" => false,
        "cline" | "continue" | "crush" | "cursor" | "goose" | "kilocode" | "qwen" | "reasonix"
        | "teleagent" | "zed" => false,
        "agy" => source_path.is_some_and(is_agy_cli_source),
        "openclaw" => !source_path.is_some_and(openclaw::is_sqlite_source),
        _ => true,
    }
}

fn is_agy_cli_source(path: &str) -> bool {
    // .../<brain>/<conversation>/.system_generated/logs/transcript_full.jsonl
    Path::new(path)
        .ancestors()
        .nth(4)
        .and_then(Path::parent)
        .and_then(Path::file_name)
        .is_some_and(|name| name == "antigravity-cli")
}

pub fn load_messages(provider_id: &str, source_path: &str) -> Result<Vec<SessionMessage>, String> {
    if provider_id == "mcode" {
        return mcode::load_messages(source_path);
    }
    // SQLite sessions use a "sqlite:" prefixed source_path
    if provider_id == "opencode" && source_path.starts_with("sqlite:") {
        return opencode::load_messages_sqlite(source_path);
    }
    if provider_id == "hermes" && source_path.starts_with("sqlite:") {
        return hermes::load_messages_sqlite(source_path);
    }
    if provider_id == "openclaw" && openclaw::is_sqlite_source(source_path) {
        return openclaw::load_messages_sqlite(source_path);
    }
    // ZCode 的会话源形如 `zcode:<sessionId>`，读的是自己的 SQLite
    if provider_id == "zcode" {
        return zcode::load_messages(source_path);
    }
    // Session2md-only providers.
    if provider_id == "deveco" {
        return deveco::load_messages(source_path);
    }
    if provider_id == "crush" {
        return crush::load_messages(source_path);
    }
    if provider_id == "goose" {
        return goose::load_messages(source_path);
    }
    if provider_id == "kilocode" {
        return kilocode::load_messages(source_path);
    }
    if provider_id == "mimocode" {
        return mimocode::load_messages(source_path);
    }
    if provider_id == "teleagent" {
        return teleagent::load_messages(source_path);
    }
    if provider_id == "zed" {
        return zed::load_messages(source_path);
    }

    let path = Path::new(source_path);
    match provider_id {
        "codex" => codex::load_messages(path),
        "claude" => claude::load_messages(path),
        "opencode" => opencode::load_messages(path),
        "openclaw" => openclaw::load_messages(path),
        "gemini" => gemini::load_messages(path),
        "agy" => agy::load_messages(path),
        "grokbuild" => grokbuild::load_messages(path),
        "hermes" => hermes::load_messages(path),
        "pi" => pi::load_messages(path),
        "kimi" => kimi::load_messages(path),
        "omp" => omp::load_messages(path),
        "stepcode" => stepcode::load_messages(path),
        "copilot" => copilot::load_messages(path),
        "codebuddy" => codebuddy::load_messages(path),
        "dsh" => dsh::load_messages(path),
        "workbuddy" => workbuddy::load_messages(path),
        "qoder" => qoder::load_messages(path),
        "cline" => cline::load_messages(path),
        "continue" => continue_session::load_messages(path),
        "cursor" => cursor::load_messages(path),
        "qwen" => qwen::load_messages(path),
        "reasonix" => reasonix::load_messages(path),
        _ => Err(format!("Unsupported provider: {provider_id}")),
    }
}

/// 一次读取的结果：解析结果、是否命中缓存、耗时（含校验与指纹）
pub struct LoadedTranscript {
    pub transcript: Arc<cache::Transcript>,
    pub cached: bool,
    pub parse_ms: u64,
}

/// 校验 `source_path` 归属后读取会话，未变化的源直接用 [`cache::TranscriptCache`]。
/// 解析仍走上面的 [`load_messages`] 分发。
pub fn load_transcript(provider_id: &str, source_path: &str) -> Result<LoadedTranscript, String> {
    let started = Instant::now();
    let source = content::validate_source(provider_id, source_path)?;
    let fingerprint = cache::source_fingerprint(&source)
        .map_err(|e| format!("Failed to read session source: {e}"))?;
    let key = (source.provider_id.clone(), source.raw.clone());
    let (transcript, cached) = cache::global().get_or_load(key, fingerprint, || {
        load_messages(&source.provider_id, &source.load_path()).map(cache::Transcript::new)
    })?;
    Ok(LoadedTranscript {
        transcript,
        cached,
        parse_ms: started.elapsed().as_millis() as u64,
    })
}

/// 删除成功后同时移除该会话的解析缓存（§5.2）
pub fn delete_session(
    provider_id: &str,
    session_id: &str,
    source_path: &str,
) -> Result<bool, String> {
    // The provider may have been hidden since the confirmation dialog opened.
    if hidden_provider_ids().contains(provider_id) {
        return Err(format!("Session provider is hidden: {provider_id}"));
    }
    let deleted = delete_session_source(provider_id, session_id, source_path)?;
    if deleted {
        cache::global().remove(provider_id, source_path);
        search::forget_source(provider_id, source_path);
    }
    Ok(deleted)
}

fn delete_session_source(
    provider_id: &str,
    session_id: &str,
    source_path: &str,
) -> Result<bool, String> {
    if provider_id == "copilot" {
        return Err(
            "Delete this session in GitHub Copilot CLI to keep its session store and history consistent"
                .into(),
        );
    }
    if provider_id == "workbuddy" {
        // WorkBuddy 自己的会话列表在 workbuddy.db 和 sessions/ 里，只删 jsonl 会让它的索引失效。
        return Err(
            "Delete this session in WorkBuddy to keep its session list and history consistent"
                .into(),
        );
    }
    if provider_id == "codebuddy" {
        return Err(
            "Manage this session in CodeBuddy: background jobs, teammates and file history refer to its transcript"
                .into(),
        );
    }
    if provider_id == "mcode" {
        return Err(
            "Delete this session in MCode so its runtime state and history are removed together"
                .into(),
        );
    }
    if provider_id == "qoder" {
        return Err(
            "Delete this session in Qoder CLI so its session state and history stay consistent"
                .into(),
        );
    }
    if provider_id == "zcode" {
        return Err(
            "Delete this session in ZCode so its history and usage records stay consistent".into(),
        );
    }
    if provider_id == "openclaw" && openclaw::is_sqlite_source(source_path) {
        return Err(
            "Delete this session in OpenClaw so its database and archives stay consistent".into(),
        );
    }
    // SQLite sessions bypass the file-based deletion path
    if provider_id == "opencode" && source_path.starts_with("sqlite:") {
        return opencode::delete_session_sqlite(session_id, source_path);
    }
    if provider_id == "hermes" && source_path.starts_with("sqlite:") {
        return hermes::delete_session_sqlite(session_id, source_path);
    }
    if provider_id == "deveco" {
        return deveco::delete_session(session_id, source_path);
    }
    if provider_id == "mimocode" {
        return mimocode::delete_session(session_id, source_path);
    }

    let roots = provider_roots(provider_id)?;
    delete_session_with_roots(provider_id, session_id, Path::new(source_path), &roots)
}

pub fn delete_sessions(requests: &[DeleteSessionRequest]) -> Vec<DeleteSessionOutcome> {
    collect_delete_session_outcomes(requests, |request| {
        delete_session(
            &request.provider_id,
            &request.session_id,
            &request.source_path,
        )
    })
}

fn delete_session_with_roots(
    provider_id: &str,
    session_id: &str,
    source_path: &Path,
    roots: &[PathBuf],
) -> Result<bool, String> {
    let source_path = content::codex_source_or_sibling(provider_id, source_path);
    let (validated_root, validated_source) =
        content::resolve_under_roots(provider_id, &source_path, roots)?;
    match provider_id {
        "codex" => codex::delete_session(&validated_root, &validated_source, session_id),
        "claude" => claude::delete_session(&validated_root, &validated_source, session_id),
        "opencode" => opencode::delete_session(&validated_root, &validated_source, session_id),
        "openclaw" => openclaw::delete_session(&validated_root, &validated_source, session_id),
        "gemini" => gemini::delete_session(&validated_root, &validated_source, session_id),
        "grokbuild" => grokbuild::delete_session(&validated_root, &validated_source, session_id),
        "hermes" => hermes::delete_session(&validated_root, &validated_source, session_id),
        "pi" => pi::delete_session(&validated_root, &validated_source, session_id),
        "omp" => omp::delete_session(&validated_root, &validated_source, session_id),
        "stepcode" => stepcode::delete_session(&validated_root, &validated_source, session_id),
        "kimi" => kimi::delete_session(&validated_root, &validated_source, session_id),
        "agy" => agy::delete_session(&validated_root, &validated_source, session_id),
        "dsh" => dsh::delete_session(&validated_root, &validated_source, session_id),
        _ => Err(format!("Unsupported provider: {provider_id}")),
    }
}

fn provider_roots(provider_id: &str) -> Result<Vec<PathBuf>, String> {
    let roots = match provider_id {
        "codex" => codex::session_roots(),
        "claude" => vec![crate::config::get_claude_config_dir().join("projects")],
        "opencode" => vec![opencode::get_opencode_data_dir()],
        "openclaw" => vec![crate::openclaw_config::get_openclaw_dir().join("agents")],
        "gemini" => vec![crate::gemini_config::get_gemini_dir().join("tmp")],
        "grokbuild" => grokbuild::session_roots(),
        "hermes" => vec![crate::hermes_config::get_hermes_dir().join("sessions")],
        "pi" => pi::session_roots(),
        "kimi" => kimi::session_roots(),
        "codebuddy" => codebuddy::session_roots(),
        "dsh" => dsh::session_roots(),
        "workbuddy" => workbuddy::session_roots(),
        "agy" => agy::session_roots(),
        "omp" => omp::session_roots(),
        "stepcode" => stepcode::session_roots(),
        "copilot" => copilot::session_roots(),
        "qoder" => qoder::session_roots(),
        "cline" => cline::session_roots(),
        "continue" => continue_session::session_roots(),
        "cursor" => cursor::session_roots(),
        "qwen" => qwen::session_roots(),
        "reasonix" => reasonix::session_roots(),
        _ => return Err(format!("Unsupported provider: {provider_id}")),
    };

    Ok(roots)
}

fn canonicalize_existing_path(path: &Path, label: &str) -> Result<PathBuf, String> {
    if !path.exists() {
        return Err(format!("{label} not found: {}", path.display()));
    }

    path.canonicalize()
        .map_err(|e| format!("Failed to resolve {label} {}: {e}", path.display()))
}

fn collect_delete_session_outcomes<F>(
    requests: &[DeleteSessionRequest],
    mut deleter: F,
) -> Vec<DeleteSessionOutcome>
where
    F: FnMut(&DeleteSessionRequest) -> Result<bool, String>,
{
    requests
        .iter()
        .map(|request| match deleter(request) {
            Ok(true) => DeleteSessionOutcome {
                provider_id: request.provider_id.clone(),
                session_id: request.session_id.clone(),
                source_path: request.source_path.clone(),
                success: true,
                error: None,
            },
            Ok(false) => DeleteSessionOutcome {
                provider_id: request.provider_id.clone(),
                session_id: request.session_id.clone(),
                source_path: request.source_path.clone(),
                success: false,
                error: Some("Session was not deleted".to_string()),
            },
            Err(error) => DeleteSessionOutcome {
                provider_id: request.provider_id.clone(),
                session_id: request.session_id.clone(),
                source_path: request.source_path.clone(),
                success: false,
                error: Some(error),
            },
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn index_reuses_a_fresh_scan_once_and_preserves_incomplete_providers() {
        let now = Instant::now();
        let slot = Mutex::new(Some((
            now,
            SessionScan {
                sessions: Vec::new(),
                // Claude failed; Codex really has no sessions. These flags must
                // survive reuse so only Codex's old index is eligible for pruning.
                complete_providers: HashSet::from(["codex".into()]),
            },
        )));
        let scan = take_recent_scan(&slot, now).unwrap();
        assert!(scan.sessions.is_empty());
        assert_eq!(scan.complete_providers, HashSet::from(["codex".into()]));
        assert!(take_recent_scan(&slot, now).is_none());

        *slot.lock().unwrap() = Some((now, scan));
        assert!(
            take_recent_scan(&slot, now + SCAN_REUSE_WINDOW + Duration::from_secs(1)).is_none()
        );
        assert!(slot.lock().unwrap().is_none());
    }

    #[test]
    fn hidden_providers_are_filtered_before_scanners_run() {
        let hidden: BTreeSet<String> = crate::session2md_settings::SESSION_PROVIDER_IDS
            .iter()
            .map(|provider| (*provider).to_string())
            .collect();
        let scan = scan_sessions_with_status(&hidden);
        assert!(scan.sessions.is_empty());
        assert!(scan.complete_providers.is_empty());
    }

    #[test]
    #[serial_test::serial]
    fn provider_scoped_scan_only_walks_the_requested_provider() {
        let _home = crate::test_support::TestHome::new();
        let codex_root = codex::session_roots()[0].clone();
        std::fs::create_dir_all(&codex_root).unwrap();
        write_codex_session(&codex_root.join("rollout-scoped.jsonl"), "scoped-session");

        let only: HashSet<String> = HashSet::from(["codex".to_string()]);
        let scan = scan_sessions_selected(&BTreeSet::new(), Some(&only));
        // Only the requested scanner ran: no other provider may claim a
        // complete scan, otherwise the index would prune their rows.
        assert_eq!(
            scan.complete_providers,
            HashSet::from(["codex".to_string()])
        );
        assert_eq!(scan.sessions.len(), 1);
        assert_eq!(scan.sessions[0].provider_id, "codex");
        assert_eq!(scan.sessions[0].session_id, "scoped-session");

        let hidden = BTreeSet::from(["codex".to_string()]);
        let scan = scan_sessions_selected(&hidden, Some(&only));
        assert!(scan.sessions.is_empty());
        assert!(scan.complete_providers.is_empty());
    }

    #[test]
    #[serial_test::serial]
    fn hidden_provider_rejects_stale_delete_requests() {
        let home = crate::test_support::TestHome::new();
        let dir = home.path().join(".config/session2md");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("settings.json"),
            r#"{"hiddenProviders":["stepcode"]}"#,
        )
        .unwrap();
        let error = delete_session("stepcode", "s1", "missing.jsonl").unwrap_err();
        assert!(error.contains("hidden"), "{error}");
    }

    fn write_codex_session(path: &Path, session_id: &str) {
        std::fs::write(
            path,
            format!(
                "{{\"timestamp\":\"2026-03-06T21:50:12Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{session_id}\",\"cwd\":\"/tmp/project\"}}}}\n\
                 {{\"timestamp\":\"2026-03-06T21:50:13Z\",\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"role\":\"user\",\"content\":\"hello\"}}}}\n",
            ),
        )
        .expect("write source");
    }

    #[test]
    fn accepts_source_path_under_any_allowed_provider_root() {
        let active_root = tempdir().expect("active root");
        let archived_root = tempdir().expect("archived root");
        let source = archived_root.path().join("session.jsonl");
        write_codex_session(&source, "archived-session");

        let deleted = delete_session_with_roots(
            "codex",
            "archived-session",
            &source,
            &[
                active_root.path().to_path_buf(),
                archived_root.path().to_path_buf(),
            ],
        )
        .expect("delete archived session");

        assert!(deleted);
        assert!(!source.exists());
    }

    #[test]
    fn rejects_source_path_outside_provider_root() {
        let root = tempdir().expect("tempdir");
        let outside = tempdir().expect("tempdir");
        let source = outside.path().join("session.jsonl");
        std::fs::write(&source, "{}").expect("write source");

        let err =
            delete_session_with_roots("codex", "session-1", &source, &[root.path().to_path_buf()])
                .expect_err("expected outside-root path to be rejected");

        assert!(err.contains("outside provider roots"));
    }

    #[test]
    fn rejects_missing_source_path() {
        let root = tempdir().expect("tempdir");
        let missing = root.path().join("missing.jsonl");

        let err =
            delete_session_with_roots("codex", "session-1", &missing, &[root.path().to_path_buf()])
                .expect_err("expected missing source path to fail");

        assert!(err.contains("session source not found"));
    }

    #[test]
    fn batch_delete_collects_successes_and_failures_in_order() {
        let requests = vec![
            DeleteSessionRequest {
                provider_id: "codex".to_string(),
                session_id: "s1".to_string(),
                source_path: "/tmp/s1".to_string(),
            },
            DeleteSessionRequest {
                provider_id: "claude".to_string(),
                session_id: "s2".to_string(),
                source_path: "/tmp/s2".to_string(),
            },
            DeleteSessionRequest {
                provider_id: "gemini".to_string(),
                session_id: "s3".to_string(),
                source_path: "/tmp/s3".to_string(),
            },
        ];

        let outcomes = collect_delete_session_outcomes(&requests, |request| {
            match request.session_id.as_str() {
                "s1" => Ok(true),
                "s2" => Err("boom".to_string()),
                _ => Ok(false),
            }
        });

        assert_eq!(outcomes.len(), 3);
        assert!(outcomes[0].success);
        assert_eq!(outcomes[0].error, None);
        assert!(!outcomes[1].success);
        assert_eq!(outcomes[1].error.as_deref(), Some("boom"));
        assert!(!outcomes[2].success);
        assert_eq!(
            outcomes[2].error.as_deref(),
            Some("Session was not deleted")
        );
    }
    #[test]
    fn can_delete_follows_refusals_and_agy_cli_roots() {
        for provider in [
            "copilot",
            "mcode",
            "workbuddy",
            "codebuddy",
            "qoder",
            "zcode",
        ] {
            assert!(!provider_can_delete(provider, None), "{provider}");
        }
        assert!(provider_can_delete("claude", None));
        assert!(provider_can_delete("dsh", None));

        let cli =
            "/home/u/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl";
        let desktop =
            "/home/u/.gemini/antigravity/brain/c1/.system_generated/logs/transcript_full.jsonl";
        assert!(provider_can_delete("agy", Some(cli)));
        assert!(!provider_can_delete("agy", Some(desktop)));
    }
    struct TestDirectoryOverride(&'static str);

    impl Drop for TestDirectoryOverride {
        fn drop(&mut self) {
            crate::session2md_settings::set_test_directory_override(self.0, None);
        }
    }

    #[test]
    #[serial_test::serial]
    fn dsh_images_load_only_verified_attachments_from_the_current_session() {
        use super::model::{ImageSource, SessionBlock};
        use serde_json::json;
        use sha2::{Digest, Sha256};
        use std::fs;

        let temp = tempfile::tempdir().unwrap();
        crate::session2md_settings::set_test_directory_override(
            "dsh",
            Some(temp.path().to_owned()),
        );
        let _guard = TestDirectoryOverride("dsh");
        let dir = temp.path().join("sessions/project/test");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session.v4.jsonl.zstd");
        let bytes = include_bytes!("../../icons/32x32.png");
        let hash = format!("{:x}", Sha256::digest(bytes));
        let id = format!("sha256:{hash}");
        let header = json!({"type":"session","version":4,"id":"test"});
        let question = json!({"type":"user/message","data":{"source":{"kind":"user"},"content":[
            {"type":"image","attachment":{"attachmentId":id,"mediaType":"image/png","bytes":bytes.len(),"name":"test.png"}},
            {"type":"text","text":"Describe this"}
        ]}});
        let log = format!("{header}\n{question}\n");
        fs::write(&path, zstd::encode_all(log.as_bytes(), 1).unwrap()).unwrap();
        assert_eq!(
            dsh::scan_sessions()[0].title.as_deref(),
            Some("Describe this")
        );
        let source = content::validate_source("dsh", &path.to_string_lossy()).unwrap();
        let loaded = load_transcript("dsh", &source.raw).unwrap();
        let SessionBlock::Image { image } = &loaded.transcript.messages[0].blocks[0] else {
            panic!("missing DSH image");
        };
        assert_eq!(
            serde_json::to_value(&image.source).unwrap(),
            json!({"kind":"dsh_attachment","attachmentId":id})
        );
        assert_eq!(image.alt.as_deref(), Some("test.png"));
        assert_eq!(image.size as usize, bytes.len());
        assert!(content::load_image(&source, image).is_err());

        let objects = temp.path().join("attachments/v1/objects");
        let object = objects.join(&hash[..2]).join(&hash);
        fs::create_dir_all(object.parent().unwrap()).unwrap();
        fs::write(&object, bytes).unwrap();
        assert_eq!(content::load_image(&source, image).unwrap(), bytes);
        fs::write(&object, b"corrupt").unwrap();
        assert!(content::load_image(&source, image).is_err());

        let other = format!("{:x}", Sha256::digest(b"other"));
        let other_object = objects.join(&other[..2]).join(&other);
        fs::create_dir_all(other_object.parent().unwrap()).unwrap();
        fs::write(other_object, b"other").unwrap();
        let mut forged = image.clone();
        forged.source = ImageSource::DshAttachment {
            attachment_id: format!("sha256:{other}"),
        };
        assert!(content::load_image(&source, &forged).is_err());
    }

    #[test]
    #[serial_test::serial]
    fn cline_sessions_flow_through_validate_and_load_transcript() {
        let temp = tempfile::tempdir().unwrap();
        crate::session2md_settings::set_test_directory_override(
            "cline",
            Some(temp.path().to_path_buf()),
        );
        let _guard = TestDirectoryOverride("cline");

        let root = temp.path().join("data/sessions");
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("ses-cline.messages.json");
        std::fs::write(
            &path,
            serde_json::json!({
                "agent": "lead",
                "messages": [
                    {"role": "user", "content": "hello", "ts": 1000},
                    {"role": "assistant", "content": [{"type": "text", "text": "world"}]}
                ]
            })
            .to_string(),
        )
        .unwrap();

        let loaded = load_transcript("cline", &path.to_string_lossy()).expect("load cline");
        assert_eq!(loaded.transcript.messages.len(), 2);
        assert_eq!(loaded.transcript.messages[0].role, "user");
        assert_eq!(loaded.transcript.messages[1].content, "world");
    }

    #[test]
    #[serial_test::serial]
    fn local_sqlite_sources_are_validated_and_loaded() {
        use rusqlite::Connection;

        let temp = tempfile::tempdir().unwrap();
        crate::session2md_settings::set_test_directory_override(
            "mimocode",
            Some(temp.path().to_path_buf()),
        );
        let _guard = TestDirectoryOverride("mimocode");

        let db_path = temp.path().join("mimocode.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE session (id TEXT, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER);
             CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
             CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO session VALUES ('ses-1','Demo','/tmp/project',1000,2000)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO message VALUES ('m1','ses-1',1000,'{\"role\":\"user\"}')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO part VALUES ('p1','m1','ses-1',1000,'{\"type\":\"text\",\"text\":\"hello\"}')",
            [],
        )
        .unwrap();
        drop(conn);

        let source = format!("sqlite:{}#ses-1", db_path.display());
        let messages = load_messages("mimocode", &source).expect("load mimocode");
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].content, "hello");

        let loaded = load_transcript("mimocode", &source).expect("load transcript");
        assert_eq!(loaded.transcript.messages.len(), 1);
    }

    #[test]
    fn local_sqlite_sources_outside_provider_databases_are_rejected() {
        let temp = tempfile::tempdir().unwrap();
        let db_path = temp.path().join("unowned.db");
        rusqlite::Connection::open(&db_path).unwrap();
        let source = format!("sqlite:{}#ses-1", db_path.display());
        let error = content::validate_source("mimocode", &source).unwrap_err();
        assert!(
            error.contains("not one of the provider's databases"),
            "{error}"
        );
    }
}

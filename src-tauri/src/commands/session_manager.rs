#![allow(non_snake_case)]

use std::collections::BTreeSet;

use tauri::ipc::{Channel, InvokeResponseBody, IpcResponse, Response};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

use crate::session_manager;
use crate::session_manager::cache::chunk_ranges;
use crate::session_manager::content::{self, BlockContent};
use crate::session_manager::model::{ContentRef, ImageRef, TranscriptChunk};

/// `list_sessions` returns providers the user has not hidden. The scanner
/// already skips hidden providers; this post-filter stays as a defensive
/// contract for callers that pass an unfiltered scan.
fn filter_hidden(
    sessions: Vec<session_manager::SessionMeta>,
    hidden: &BTreeSet<String>,
) -> Vec<session_manager::SessionMeta> {
    if hidden.is_empty() {
        return sessions;
    }
    sessions
        .into_iter()
        .filter(|session| !hidden.contains(&session.provider_id))
        .collect()
}

#[tauri::command]
pub async fn list_sessions(
    provider_ids: Option<Vec<String>>,
) -> Result<Vec<session_manager::SessionMeta>, String> {
    // Load visibility first so hidden providers never start a scanner thread.
    let hidden = crate::session2md_settings::load_settings()
        .map(|settings| settings.hidden_providers)
        .unwrap_or_default();
    let scan_hidden = hidden.clone();
    let sessions = tauri::async_runtime::spawn_blocking(move || match provider_ids {
        // Only rescan the Agent(s) whose scope changed (e.g. an Agent was just
        // unhidden, or one provider's session directory was edited).
        Some(provider_ids) => {
            session_manager::scan_sessions_for_providers(&provider_ids, &scan_hidden)
        }
        None => session_manager::scan_sessions_excluding(&scan_hidden),
    })
    .await
    .map_err(|e| format!("Failed to scan sessions: {e}"))?;
    // Keep the post-scan filter as a defensive contract for older callers.
    Ok(filter_hidden(sessions, &hidden))
}

/// Build the message-body index in the background, emitting
/// `session-index-status` progress events. An optional `providerIds` scope
/// restricts the sync to Agents whose visibility or directory just changed; a
/// sync already in flight queues one rerun and returns the current status
/// immediately.
#[tauri::command]
pub async fn sync_session_index<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    provider_ids: Option<Vec<String>>,
) -> Result<session_manager::search::IndexStatus, String> {
    Ok(session_manager::search::start_sync(
        session_manager::search::SyncScope::from_provider_ids(provider_ids),
        move |status| {
            let _ = app.emit("session-index-status", status);
        },
    ))
}

#[tauri::command]
pub fn cancel_session_content_search(requestId: String) {
    session_manager::search::cancel_search(&requestId);
}

/// Search message bodies, grouped by session. Empty `providerIds` means no
/// provider filter.
#[tauri::command]
pub async fn search_session_content(
    query: String,
    providerIds: Option<Vec<String>>,
    limit: Option<usize>,
    requestId: Option<String>,
) -> Result<session_manager::search::ContentSearchResult, String> {
    let request = session_manager::search::begin_search(
        requestId.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
    );
    tauri::async_runtime::spawn_blocking(move || {
        session_manager::search::search(
            &query,
            providerIds,
            limit.unwrap_or(session_manager::search::DEFAULT_LIMIT),
            request,
        )
    })
    .await
    .map_err(|e| format!("Failed to search session content: {e}"))?
}

/// Delete the message-body index (called when the user turns body search off).
#[tauri::command]
pub async fn clear_session_index() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(session_manager::search::clear)
        .await
        .map_err(|e| format!("Failed to clear session index: {e}"))??;
    Ok(true)
}

/// One-shot full transcript (also used for "copy whole conversation"). Goes
/// through the parse cache.
#[tauri::command]
pub async fn get_session_messages(
    providerId: String,
    sourcePath: String,
) -> Result<InvokeResponseBody, String> {
    tauri::async_runtime::spawn_blocking(move || {
        session_manager::load_transcript(&providerId, &sourcePath).and_then(|loaded| {
            (&loaded.transcript.messages)
                .body()
                .map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|e| format!("Failed to load session messages: {e}"))?
}

/// Stream a transcript in chunks: `Header` → `Messages`… → `Done`. On failure
/// an `Error` packet is sent first and the same message is returned as `Err`.
#[tauri::command]
pub async fn stream_session_messages(
    providerId: String,
    sourcePath: String,
    onChunk: Channel,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Channel owns the serialized body; the cached messages only need to be
        // borrowed until serialization completes, not cloned for each IPC chunk.
        let send = |chunk: TranscriptChunk<'_>| {
            let body = chunk
                .body()
                .map_err(|e| format!("Failed to serialize session chunk: {e}"))?;
            onChunk
                .send(body)
                .map_err(|e| format!("Failed to send session chunk: {e}"))
        };
        let loaded = match session_manager::load_transcript(&providerId, &sourcePath) {
            Ok(loaded) => loaded,
            Err(message) => {
                let _ = send(TranscriptChunk::Error { message: &message });
                return Err(message);
            }
        };
        let transcript = loaded.transcript;

        send(TranscriptChunk::Header {
            total: transcript.messages.len(),
            turns: &transcript.turns,
            cached: loaded.cached,
            parse_ms: loaded.parse_ms,
        })?;
        for (start, end) in chunk_ranges(&transcript.message_bytes) {
            send(TranscriptChunk::Messages {
                start,
                messages: &transcript.messages[start..end],
            })?;
        }
        send(TranscriptChunk::Done {
            payload_bytes: transcript.approx_bytes as u64,
        })
    })
    .await
    .map_err(|e| format!("Failed to stream session messages: {e}"))?
}

/// Fetch a tool output / input / thinking / diff in 512K-character pages.
#[tauri::command]
pub async fn get_session_block_content(
    providerId: String,
    sourcePath: String,
    contentRef: ContentRef,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<BlockContent, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = content::validate_source(&providerId, &sourcePath)?;
        let full = content::resolve_content_ref(&source, &contentRef)?;
        Ok(content::paginate(&full, offset, limit))
    })
    .await
    .map_err(|e| format!("Failed to load block content: {e}"))?
}

/// Raw image bytes; the frontend turns them into a Blob URL using
/// `ImageRef.mediaType`.
#[tauri::command]
pub async fn get_session_image(
    providerId: String,
    sourcePath: String,
    image: ImageRef,
) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = content::validate_source(&providerId, &sourcePath)?;
        content::load_image(&source, &image).map(Response::new)
    })
    .await
    .map_err(|e| format!("Failed to load session image: {e}"))?
}

/// Reveal an existing file or directory in the platform file manager. This is
/// the only path-opening command the reader needs.
#[tauri::command]
pub async fn reveal_session_path(handle: tauri::AppHandle, path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = content::resolve_reveal_path(&path)?;
        crate::host_open::reveal_path(&handle, &path)
            .map_err(|_| "无法在文件管理器中显示该路径".to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| format!("Failed to reveal path: {e}"))?
}

#[tauri::command]
pub async fn delete_session(
    providerId: String,
    sessionId: String,
    sourcePath: String,
) -> Result<bool, String> {
    let provider_id = providerId.clone();
    let session_id = sessionId.clone();
    let source_path = sourcePath.clone();

    tauri::async_runtime::spawn_blocking(move || {
        session_manager::delete_session(&provider_id, &session_id, &source_path)
    })
    .await
    .map_err(|e| format!("Failed to delete session: {e}"))?
}

#[tauri::command]
pub async fn delete_sessions(
    items: Vec<session_manager::DeleteSessionRequest>,
) -> Result<Vec<session_manager::DeleteSessionOutcome>, String> {
    tauri::async_runtime::spawn_blocking(move || session_manager::delete_sessions(&items))
        .await
        .map_err(|e| format!("Failed to delete sessions: {e}"))
}

/// Export a session as Markdown through the native save dialog. The backend
/// picks the path, so the frontend cannot choose an arbitrary target. Returns
/// `None` when the user cancels.
#[tauri::command]
pub async fn export_session_markdown<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    #[allow(non_snake_case)] defaultName: String,
    content: String,
) -> Result<Option<String>, String> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Markdown", &["md"])
            .set_file_name(&defaultName)
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("打开保存对话框失败: {e}"))?;

    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|e| format!("无效的保存路径: {e}"))?;
    crate::config::write_text_file(&path, &content)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session_manager::SessionMeta;
    use serde_json::{json, Value};
    use std::collections::BTreeSet;
    use std::sync::{Arc, Mutex};

    fn meta(provider_id: &str) -> SessionMeta {
        SessionMeta {
            can_delete: true,
            provider_id: provider_id.to_string(),
            session_id: "s".to_string(),
            title: None,
            summary: None,
            project_dir: None,
            created_at: None,
            last_active_at: None,
            source_path: None,
            resume_command: None,
        }
    }

    #[test]
    fn hidden_providers_are_removed_after_scanning() {
        let sessions = vec![meta("claude"), meta("dsh"), meta("codex")];
        let hidden = BTreeSet::from(["dsh".to_string()]);
        let visible = filter_hidden(sessions, &hidden);
        assert_eq!(
            visible
                .iter()
                .map(|session| session.provider_id.as_str())
                .collect::<Vec<_>>(),
            ["claude", "codex"]
        );
    }

    #[test]
    fn no_hidden_providers_keeps_every_session() {
        let sessions = vec![meta("claude")];
        assert_eq!(filter_hidden(sessions, &BTreeSet::new()).len(), 1);
    }

    #[test]
    #[serial_test::serial]
    fn streams_and_loads_a_fixture_session() {
        let _home = crate::test_support::TestHome::new();
        let root = crate::session_manager::paths::claude_dir()
            .join("projects")
            .join("runtime");
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("runtime.jsonl");
        let record = json!({"type":"user", "uuid":"u1", "sessionId":"runtime",
            "message":{"role":"user", "content":"你好\n\"quoted\" 😀"}});
        std::fs::write(&path, format!("{record}\n")).unwrap();
        let source = path.to_string_lossy().into_owned();
        let expected =
            serde_json::to_value(crate::session_manager::load_messages("claude", &source).unwrap())
                .unwrap();
        assert_eq!(expected.as_array().unwrap().len(), 1);

        let response =
            tauri::async_runtime::block_on(get_session_messages("claude".into(), source.clone()))
                .unwrap();
        assert_eq!(response.deserialize::<Value>().unwrap(), expected);

        let chunks = Arc::new(Mutex::new(Vec::<Value>::new()));
        let received = Arc::clone(&chunks);
        let channel = Channel::new(move |body| {
            received
                .lock()
                .unwrap()
                .push(body.deserialize::<Value>().unwrap());
            Ok(())
        });
        tauri::async_runtime::block_on(stream_session_messages("claude".into(), source, channel))
            .unwrap();
        let chunks = chunks.lock().unwrap();
        assert_eq!(chunks.len(), 3);
        assert_eq!(chunks[0]["type"], "header");
        assert_eq!(chunks[0]["total"], 1);
        assert_eq!(
            chunks[1],
            json!({"type":"messages", "start":0, "messages":expected})
        );
        assert_eq!(chunks[2]["type"], "done");
        assert!(chunks[2]["payloadBytes"].as_u64().unwrap() > 0);
    }

    #[test]
    fn failed_stream_still_sends_an_error_packet() {
        let chunks = Arc::new(Mutex::new(Vec::<Value>::new()));
        let received = Arc::clone(&chunks);
        let channel = Channel::new(move |body| {
            received
                .lock()
                .unwrap()
                .push(body.deserialize::<Value>().unwrap());
            Ok(())
        });
        let error = tauri::async_runtime::block_on(stream_session_messages(
            "unknown".into(),
            "missing".into(),
            channel,
        ))
        .unwrap_err();
        assert_eq!(
            *chunks.lock().unwrap(),
            [json!({"type":"error", "message":error})]
        );
    }
}

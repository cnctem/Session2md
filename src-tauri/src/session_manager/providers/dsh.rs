//! Read-only DeepSeek Harness session browser; native Web UI owns resume/delete.
use super::{blocks, utils};
use crate::session_manager::{
    model::{ContentRef, ImageRef, ImageSource, MessageMeta, SessionBlock, ToolStatus},
    SessionMessage, SessionMeta,
};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::LazyLock,
};

const MAX_BYTES: u64 = 128 * 1024 * 1024;
/// 列表元数据只读会话开头；首个真人提问通常在开头几百 KB 内。
const METADATA_PREFIX_BYTES: usize = 1024 * 1024;

/// 列表页只需要元数据；正文只用于首次解析，缓存后按 `(mtime, len)` 复用。
static PARSE_CACHE: LazyLock<utils::FileParseCache> =
    LazyLock::new(|| utils::persistent_scan_cache("dsh"));

pub fn session_roots() -> Vec<PathBuf> {
    vec![crate::dsh_config::data_dir().join("sessions")]
}

fn generation(path: &Path) -> Option<u64> {
    let name = path.file_name()?.to_str()?;
    name.strip_prefix("session.v")?
        .strip_suffix(".jsonl.zstd")
        .or_else(|| name.strip_prefix("session.v")?.strip_suffix(".jsonl"))?
        .parse()
        .ok()
}

/// Decompress complete independent frames; a partially appended final frame waits for the next scan.
pub(crate) fn read_session(path: &Path) -> Result<Vec<u8>, String> {
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_BYTES {
        return Err("DeepSeek Harness session is too large".into());
    }
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    if path.extension().is_none_or(|ext| ext != "zstd") {
        return Ok(bytes);
    }
    let mut output = vec![];
    let mut offset = 0;
    while offset < bytes.len() {
        let frame = &bytes[offset..];
        let size = match zstd::zstd_safe::find_frame_compressed_size(frame) {
            Ok(size) => size,
            Err(_) if frame.len() < 4 || frame.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) => break,
            Err(_) => return Err("Invalid DeepSeek Harness zstd session".into()),
        };
        let decoder =
            zstd::stream::read::Decoder::new(&frame[..size]).map_err(|error| error.to_string())?;
        decoder
            .take(MAX_BYTES + 1 - output.len() as u64)
            .read_to_end(&mut output)
            .map_err(|error| error.to_string())?;
        if output.len() as u64 > MAX_BYTES {
            return Err("DeepSeek Harness session is too large".into());
        }
        offset += size;
    }
    Ok(output)
}

/// 只解压/读取开头一段，供列表元数据使用；`last_active_at` 取文件 mtime。
fn read_session_prefix(path: &Path, limit: usize) -> Result<(Vec<u8>, Option<i64>), String> {
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_BYTES {
        return Err("DeepSeek Harness session is too large".into());
    }
    let last_active_at = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|duration| i64::try_from(duration.as_millis()).ok());

    if path.extension().is_none_or(|ext| ext != "zstd") {
        let file = fs::File::open(path).map_err(|error| error.to_string())?;
        let mut output = Vec::with_capacity(limit.min(metadata.len() as usize));
        file.take(limit as u64)
            .read_to_end(&mut output)
            .map_err(|error| error.to_string())?;
        return Ok((output, last_active_at));
    }

    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    let mut output = Vec::new();
    let mut offset = 0;
    while offset < bytes.len() && output.len() < limit {
        let frame = &bytes[offset..];
        let size = match zstd::zstd_safe::find_frame_compressed_size(frame) {
            Ok(size) => size,
            Err(_) if frame.len() < 4 || frame.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) => break,
            Err(_) => return Err("Invalid DeepSeek Harness zstd session".into()),
        };
        let decoder =
            zstd::stream::read::Decoder::new(&frame[..size]).map_err(|error| error.to_string())?;
        decoder
            .take((limit - output.len()) as u64)
            .read_to_end(&mut output)
            .map_err(|error| error.to_string())?;
        offset += size;
    }
    Ok((output, last_active_at))
}

fn files(root: &Path) -> Vec<PathBuf> {
    let mut result = vec![];
    // Native layout is <project>/<session>/session.vN.jsonl[.zstd]. Do not follow directory links.
    for project in fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .take(100_000)
    {
        if !project.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        for session in fs::read_dir(project.path())
            .into_iter()
            .flatten()
            .flatten()
            .take(100_000)
        {
            if !session.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            let selected = fs::read_dir(session.path())
                .into_iter()
                .flatten()
                .flatten()
                .filter(|file| file.file_type().is_ok_and(|kind| kind.is_file()))
                .map(|file| file.path())
                .filter_map(|path| generation(&path).map(|version| (version, path)))
                .max_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            if let Some((_, path)) = selected {
                result.push(path);
            }
        }
    }
    result
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan_sessions_with_status(&mut utils::ScanStatus::default())
}

pub(crate) fn scan_sessions_with_status(status: &mut utils::ScanStatus) -> Vec<SessionMeta> {
    let Some(root) = session_roots().into_iter().next() else {
        return Vec::new();
    };
    scan_with_status(&root, status)
}

fn scan_with_status(root: &Path, status: &mut utils::ScanStatus) -> Vec<SessionMeta> {
    PARSE_CACHE.scan_with_status(files(root), |path| scan_session_file(root, path), status)
}

fn session_title(messages: &[SessionMessage]) -> Option<String> {
    let question = messages.iter().find(|m| m.role == "user" && !m.injected)?;
    // 图片常排在文字之前，标题优先保留提问正文。
    let text = question
        .blocks
        .iter()
        .filter_map(|block| match block {
            SessionBlock::Text { text, .. } if !text.trim().is_empty() => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    let title = if text.is_empty() {
        &question.content
    } else {
        &text
    };
    Some(utils::truncate_summary(title, utils::TITLE_MAX_CHARS))
}

// A parent alone also marks rewind and side conversations that DSH lists independently.
fn is_subagent(header: &Value) -> bool {
    header["origin"] == "subagent"
        || header["delegationDepth"]
            .as_u64()
            .is_some_and(|depth| depth > 0)
}

fn scan_session_file(root: &Path, path: &Path) -> std::io::Result<Option<SessionMeta>> {
    let (data, file_modified_at) = read_session_prefix(path, METADATA_PREFIX_BYTES)
        .map_err(|message| std::io::Error::new(std::io::ErrorKind::InvalidData, message))?;
    let mut lines = data.split(|byte| *byte == b'\n');
    let Some(header_line) = lines.next() else {
        return Ok(None);
    };
    let header: Value = match serde_json::from_slice(header_line) {
        Ok(header) => header,
        Err(_) => return Ok(None),
    };
    if !matches!(header["type"].as_str(), Some("session" | "header")) {
        return Ok(None);
    }
    if is_subagent(&header) {
        return Ok(None);
    }
    let Some(id) = header["id"].as_str().filter(|id| !id.is_empty()) else {
        return Ok(None);
    };
    let messages = match parse_messages(&data) {
        Ok(messages) => Some(messages),
        Err(_) => return Ok(None),
    };
    let mut title = messages.as_deref().and_then(session_title);
    // 极少数会话把首条提问埋在很长前缀之后；只有确实截断时才回退整份解析。
    if title.is_none() && data.len() >= METADATA_PREFIX_BYTES {
        title =
            parse_messages(&read_session(path).map_err(|message| {
                std::io::Error::new(std::io::ErrorKind::InvalidData, message)
            })?)
            .ok()
            .as_deref()
            .and_then(session_title);
    }
    let deletable = path
        .strip_prefix(root)
        .is_ok_and(|relative| relative.components().count() == 3);
    Ok(Some(SessionMeta {
        can_delete: deletable,
        provider_id: "dsh".into(),
        session_id: id.to_string(),
        title,
        summary: None,
        project_dir: header["cwd"].as_str().map(str::to_string),
        created_at: header["createdAt"].as_i64(),
        last_active_at: file_modified_at
            .or_else(|| messages.and_then(|messages| messages.iter().filter_map(|m| m.ts).max())),
        source_path: Some(path.to_string_lossy().into_owned()),
        resume_command: None,
    }))
}

#[cfg(test)]
fn scan(root: &Path) -> Vec<SessionMeta> {
    scan_with_status(root, &mut utils::ScanStatus::default())
}

pub fn load_messages(path: &Path) -> Result<Vec<SessionMessage>, String> {
    parse_messages(&read_session(path)?)
}

/// File names DeepSeek Harness uses for a session's JSONL log.
fn session_file_rank(path: &Path) -> Option<(u32, bool)> {
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    let compressed = name.ends_with(".zstd");
    let stem = name.strip_suffix(".zstd").unwrap_or(&name);
    let generation = if stem == "session.jsonl" {
        0
    } else if let Some(digits) = stem
        .strip_prefix("session.v")
        .and_then(|rest| rest.strip_suffix(".jsonl"))
    {
        if digits.is_empty() || !digits.chars().all(|ch| ch.is_ascii_digit()) {
            return None;
        }
        digits.parse::<u32>().ok()?
    } else {
        return None;
    };
    Some((generation, compressed))
}

fn is_session_file(path: &Path) -> bool {
    session_file_rank(path).is_some()
}

/// Delete a session's own directory.
///
/// DeepSeek Harness has no persistence-level delete API; this is the "offline
/// delete" path documented upstream. It refuses subagent sessions, unexpected
/// layouts and symlinked directories, and only removes the session directory
/// (never `workspace.json` or the projection cache).
pub fn delete_session(root: &Path, path: &Path, session_id: &str) -> Result<bool, String> {
    if !is_session_file(path) {
        return Err(format!(
            "Invalid DeepSeek Harness session file: {}",
            path.display()
        ));
    }

    let relative = path.strip_prefix(root).map_err(|_| {
        format!(
            "DeepSeek Harness session is outside its root: {}",
            path.display()
        )
    })?;
    if relative.components().count() != 3 {
        return Err(format!(
            "Refusing to delete unexpected DeepSeek Harness session layout: {}",
            path.display()
        ));
    }

    let data = read_session(path)?;
    let header: Value =
        serde_json::from_slice(data.split(|byte| *byte == b'\n').next().unwrap_or_default())
            .map_err(|_| "Invalid DeepSeek Harness session header".to_string())?;
    if !matches!(header["type"].as_str(), Some("session" | "header")) {
        return Err("Invalid DeepSeek Harness session header".to_string());
    }
    if is_subagent(&header) {
        return Err("DeepSeek Harness subagent sessions cannot be deleted".to_string());
    }
    let found = header["id"].as_str().unwrap_or_default();
    if found != session_id {
        return Err(format!(
            "DeepSeek Harness session ID mismatch: expected {session_id}, found {found}"
        ));
    }

    let session_dir = path
        .parent()
        .ok_or_else(|| format!("DeepSeek Harness session has no parent: {}", path.display()))?;
    let metadata = fs::symlink_metadata(session_dir).map_err(|error| {
        format!(
            "Failed to inspect DeepSeek Harness session directory {}: {error}",
            session_dir.display()
        )
    })?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(format!(
            "DeepSeek Harness session directory is not a real directory: {}",
            session_dir.display()
        ));
    }

    fs::remove_dir_all(session_dir).map_err(|error| {
        format!(
            "Failed to delete DeepSeek Harness session directory {}: {error}",
            session_dir.display()
        )
    })?;
    Ok(true)
}

pub(crate) fn attachment_hash(id: &str) -> Option<&str> {
    let hash = id.strip_prefix("sha256:")?;
    (hash.len() == 64 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .then_some(hash)
}

fn image_ref(part: &Value) -> Option<ImageRef> {
    if part["type"] != "image" {
        return None;
    }
    let attachment = &part["attachment"];
    let id = attachment["attachmentId"].as_str()?;
    attachment_hash(id)?;
    let media_type = attachment["mediaType"].as_str()?;
    if !matches!(
        media_type,
        "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/bmp" | "image/avif"
    ) {
        return None;
    }
    Some(ImageRef {
        source: ImageSource::DshAttachment {
            attachment_id: id.to_owned(),
        },
        media_type: media_type.to_owned(),
        size: attachment["bytes"]
            .as_u64()
            .and_then(|n| n.try_into().ok())
            .unwrap_or(0),
        alt: attachment["name"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned),
    })
}

fn parse_messages(data: &[u8]) -> Result<Vec<SessionMessage>, String> {
    let mut messages = vec![];
    let mut seen = HashSet::new();
    let mut offset = 0;
    for line in data.split_inclusive(|byte| *byte == b'\n') {
        let start = offset;
        offset += line.len();
        // An incomplete JSONL tail is still being written.
        if !line.ends_with(b"\n") {
            break;
        }
        let record: Value =
            serde_json::from_slice(line).map_err(|_| "Invalid DeepSeek Harness session JSONL")?;
        // Replacement copies only alter the model-visible surface. The human
        // transcript retains append-origin messages and full tool outputs.
        if record["surfaceOp"]["op"] == "replace" {
            continue;
        }
        let kind = record["type"].as_str().unwrap_or_default();
        let (raw, pointer, role) = match kind {
            "user/message" => (&record["data"], "/data", "user"),
            "assistant/message" => (&record["data"]["message"], "/data/message", "assistant"),
            "tool/result" => (&record["data"]["message"], "/data/message", "tool"),
            _ => continue,
        };
        if let Some(id) = raw["id"].as_str() {
            if !seen.insert(id.to_string()) {
                continue;
            }
        }
        let mut message_blocks = vec![];
        let reference = |pointer: String| {
            Some(ContentRef::Jsonl {
                offset: start as u64,
                len: line.len() as u32,
                pointer,
            })
        };
        if role == "tool" {
            let text = utils::extract_text(&raw["content"]);
            let mut result = blocks::tool_result_block(
                raw["toolCallId"].as_str().unwrap_or_default(),
                if raw["isError"] == true {
                    ToolStatus::Error
                } else {
                    ToolStatus::Success
                },
                &text,
                || reference(format!("{pointer}/content")),
            );
            if let SessionBlock::ToolResult { images, .. } = &mut result {
                images.extend(
                    raw["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(image_ref),
                );
            }
            message_blocks.push(result);
        } else {
            for (index, part) in raw["content"].as_array().into_iter().flatten().enumerate() {
                match part["type"].as_str() {
                    Some("image") => {
                        if let Some(image) = image_ref(part) {
                            message_blocks.push(SessionBlock::Image { image });
                        }
                    }
                    Some("text") => {
                        if let Some(text) = part["text"].as_str() {
                            message_blocks.push(SessionBlock::text(text));
                        }
                    }
                    Some("thinking" | "reasoning") => {
                        let field = if part.get("text").is_some() {
                            "text"
                        } else {
                            "thinking"
                        };
                        message_blocks.push(blocks::thinking_block(
                            part[field].as_str().unwrap_or_default(),
                            None,
                            None,
                            || reference(format!("{pointer}/content/{index}/{field}")),
                        ));
                    }
                    Some("tool-call") => {
                        let arguments = blocks::parse_arguments(&part["arguments"]);
                        message_blocks.push(blocks::tool_call_block(
                            blocks::ToolSource::Generic,
                            part["id"].as_str().unwrap_or_default(),
                            part["name"].as_str().unwrap_or_default(),
                            &arguments,
                            || reference(format!("{pointer}/content/{index}/arguments")),
                        ));
                    }
                    _ => {}
                }
            }
        }
        if message_blocks.is_empty() {
            continue;
        }
        let mut message =
            SessionMessage::from_blocks(role, record["time"].as_i64(), message_blocks);
        message.injected = role == "user"
            && raw["source"]["kind"]
                .as_str()
                .is_some_and(|kind| kind != "user");
        let usage = &record["data"]["usage"];
        if role == "assistant" {
            message.meta = Some(MessageMeta {
                model: raw["source"]["model"].as_str().map(str::to_string),
                input_tokens: usage["inputTokens"].as_u64(),
                output_tokens: usage["outputTokens"].as_u64(),
                cache_read_tokens: usage["cacheReadTokens"].as_u64(),
                cache_write_tokens: usage["cacheWriteTokens"].as_u64(),
                ..Default::default()
            });
        }
        messages.push(message);
    }
    blocks::assign_turn_ids(&mut messages);
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Vec<u8> {
        [json!({"type":"session","version":4,"id":"test","cwd":"/project","createdAt":1000}),
         json!({"type":"user/message","seq":1,"surfaceOp":"append","time":1001,"data":{"id":"u","role":"user","source":{"kind":"user"},"content":[{"type":"text","text":"Fix this"}]}}),
         json!({"type":"assistant/message","seq":2,"surfaceOp":"append","time":2000,"data":{"message":{"id":"a","source":{"model":"route:model"},"content":[{"type":"text","text":"Fixed"},{"type":"tool-call","id":"call","name":"read","arguments":"{\"path\":\"test.rs\"}"}]},"usage":{"inputTokens":10,"outputTokens":20,"cacheReadTokens":30}}}),
         json!({"type":"tool/result","seq":3,"surfaceOp":"append","time":2001,"data":{"message":{"id":"result","role":"tool","toolCallId":"call","isError":false,"content":[{"type":"text","text":"contents"}]}}})]
            .iter().map(|line| format!("{line}\n")).collect::<String>().into_bytes()
    }

    #[test]
    fn browser_reads_concatenated_frames_and_ignores_incomplete_tail() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project/test");
        fs::create_dir_all(&root).unwrap();
        let bytes = fixture();
        let boundary = bytes.iter().position(|byte| *byte == b'\n').unwrap() + 1;
        let mut compressed = zstd::encode_all(&bytes[..boundary], 1).unwrap();
        compressed.extend(zstd::encode_all(&bytes[boundary..], 1).unwrap());
        let tail = zstd::encode_all(b"{\"pending\":true}\n".as_slice(), 1).unwrap();
        compressed.extend(&tail[..tail.len() / 2]);
        let path = root.join("session.v4.jsonl.zstd");
        fs::write(&path, compressed).unwrap();
        assert_eq!(read_session(&path).unwrap(), bytes);
        let sessions = scan(temp.path());
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].title.as_deref(), Some("Fix this"));
        let messages = load_messages(&path).unwrap();
        assert_eq!(messages.len(), 3);
        assert_eq!(
            messages[1].meta.as_ref().unwrap().cache_read_tokens,
            Some(30)
        );
        assert!(matches!(
            messages[1].blocks[1],
            SessionBlock::ToolCall { .. }
        ));
        assert!(matches!(
            messages[2].blocks[0],
            SessionBlock::ToolResult { ref call_id, status: ToolStatus::Success, ref preview, .. }
                if call_id == "call" && preview == "contents"
        ));
    }

    #[test]
    fn image_only_questions_and_tool_results_keep_valid_attachments() {
        let image = json!({"type":"image","attachment":{
            "attachmentId":format!("sha256:{}", "a".repeat(64)), "mediaType":"image/png"
        }});
        let bad = json!({"type":"image","attachment":{
            "attachmentId":"sha256:../../private", "mediaType":"image/png"
        }});
        let question = json!({"type":"user/message","data":{"content":[bad,image]}});
        let result = json!({"type":"tool/result","data":{"message":{"content":[image,{"type":"text","text":"done"}]}}});
        let messages = parse_messages(format!("{question}\n{result}\n").as_bytes()).unwrap();
        assert_eq!(messages.len(), 2);
        assert!(matches!(
            messages[0].blocks.as_slice(),
            [SessionBlock::Image { .. }]
        ));
        assert!(
            matches!(&messages[1].blocks[0], SessionBlock::ToolResult { images, preview, .. }
            if images.len() == 1 && preview == "done")
        );
    }

    #[test]
    fn duplicate_messages_and_model_only_summaries_are_not_shown() {
        let mut bytes = fixture();
        let original = parse_messages(&bytes).unwrap();
        bytes.extend(format!("{}\n",json!({"type":"assistant/message","seq":4,"data":{"message":{"id":"a","content":[{"type":"text","text":"Duplicate"}]}}})).as_bytes());
        bytes.extend(format!("{}\n",json!({"type":"user/message","seq":5,"surfaceOp":{"op":"replace","startSeq":1,"endSeq":3},"data":{"id":"summary","content":[{"type":"text","text":"Summary"}]}})).as_bytes());
        let parsed = parse_messages(&bytes).unwrap();
        assert_eq!(parsed.len(), 3);
        assert_eq!(
            parsed
                .iter()
                .map(|message| &message.content)
                .collect::<Vec<_>>(),
            original
                .iter()
                .map(|message| &message.content)
                .collect::<Vec<_>>()
        );
        bytes.extend(b"{partial");
        assert_eq!(parse_messages(&bytes).unwrap().len(), 3);
    }

    #[test]
    fn native_tool_results_preserve_errors_empty_results_and_full_content() {
        let output = "failed output\n".repeat(20);
        for content in [json!([]), json!([{"type":"text","text":output}])] {
            let mut bytes = fixture();
            bytes.extend(format!("{}\n", json!({"type":"tool/result","seq":4,"data":{"message":{"id":"failure","role":"tool","toolCallId":"failed-call","isError":true,"content":content}}})).as_bytes());
            let messages = parse_messages(&bytes).unwrap();
            assert_eq!(messages.len(), 4);
            assert_eq!(messages[3].blocks.len(), 1);
            let SessionBlock::ToolResult {
                call_id,
                status: ToolStatus::Error,
                total_len,
                full,
                ..
            } = &messages[3].blocks[0]
            else {
                panic!("expected a native tool error result");
            };
            assert_eq!(call_id, "failed-call");
            let expected = utils::extract_text(&content);
            assert_eq!(*total_len as usize, expected.chars().count());
            if !expected.is_empty() {
                let ContentRef::Jsonl {
                    offset,
                    len,
                    pointer,
                } = full.as_ref().unwrap()
                else {
                    panic!("expected a JSONL content reference");
                };
                let record: Value = serde_json::from_slice(
                    &bytes[*offset as usize..*offset as usize + *len as usize],
                )
                .unwrap();
                assert_eq!(pointer, "/data/message/content");
                assert_eq!(
                    utils::extract_text(record.pointer(pointer).unwrap()),
                    expected
                );
            }
        }
    }

    #[test]
    fn surface_replacements_preserve_original_transcript_and_do_not_claim_message_ids() {
        let mut bytes = fixture();
        let original = parse_messages(&bytes).unwrap();
        let mut expected: Vec<_> = original
            .iter()
            .map(|message| message.content.as_str())
            .collect();
        expected.extend(["Keep this", "After compaction"]);
        for record in [
            json!({"type":"user/message","seq":4,"surfaceOp":"append","data":{"id":"later","content":[{"type":"text","text":"Keep this"}]}}),
            json!({"type":"user/message","seq":5,"surfaceOp":{"op":"replace","startSeq":1,"endSeq":2},"data":{"id":"summary","content":[{"type":"text","text":"Summary"}]}}),
            json!({"type":"user/message","seq":6,"surfaceOp":{"op":"replace","startSeq":5,"endSeq":3},"data":{"id":"summary-2","content":[{"type":"text","text":"New summary"}]}}),
            json!({"type":"tool/result","seq":7,"surfaceOp":{"op":"replace","startSeq":3,"endSeq":3},"data":{"message":{"id":"result","toolCallId":"call","content":[{"type":"text","text":"Trimmed output"}]}}}),
            json!({"type":"assistant/message","seq":8,"surfaceOp":{"op":"replace","startSeq":2,"endSeq":2},"data":{"message":{"id":"after","content":[{"type":"text","text":"Model-only copy"}]}}}),
            json!({"type":"assistant/message","seq":9,"surfaceOp":"append","data":{"message":{"id":"after","content":[{"type":"text","text":"After compaction"}]}}}),
        ] {
            bytes.extend(format!("{record}\n").as_bytes());
        }
        let messages = parse_messages(&bytes).unwrap();
        assert_eq!(
            messages
                .iter()
                .map(|message| message.content.as_str())
                .collect::<Vec<_>>(),
            expected
        );
        assert!(matches!(
            messages[2].blocks[0],
            SessionBlock::ToolResult { ref call_id, ref preview, .. }
                if call_id == "call" && preview == "contents"
        ));
    }
    fn write_session_file(root: &Path, project: &str, session: &str, origin: &str) {
        let dir = root.join(project).join(session);
        fs::create_dir_all(&dir).unwrap();
        let lines = [
            json!({"type":"session","id":session,"cwd":"/project","createdAt":1000,"origin":origin}),
            json!({"type":"user/message","seq":1,"time":1001,"data":{"id":"u","role":"user","source":{"kind":"user"},"content":[{"type":"text","text":"Fix this"}]}}),
        ];
        let text = lines
            .iter()
            .map(|line| format!("{line}\n"))
            .collect::<String>();
        fs::write(dir.join("session.v1.jsonl"), text).unwrap();
    }

    #[test]
    fn deletes_the_session_directory_and_its_log() {
        let temp = tempfile::tempdir().unwrap();
        write_session_file(temp.path(), "project", "dsh-1", "user");
        let path = temp.path().join("project/dsh-1/session.v1.jsonl");
        assert!(delete_session(temp.path(), &path, "dsh-1").unwrap());
        assert!(!path.parent().unwrap().exists());
    }

    #[test]
    fn refuses_subagent_mismatched_and_flat_sessions() {
        let temp = tempfile::tempdir().unwrap();
        write_session_file(temp.path(), "project", "dsh-sub", "subagent");
        let subagent = temp.path().join("project/dsh-sub/session.v1.jsonl");
        let error = delete_session(temp.path(), &subagent, "dsh-sub").unwrap_err();
        assert!(error.contains("subagent"), "{error}");
        assert!(subagent.exists());

        write_session_file(temp.path(), "project", "dsh-1", "user");
        let path = temp.path().join("project/dsh-1/session.v1.jsonl");
        let error = delete_session(temp.path(), &path, "different").unwrap_err();
        assert!(error.contains("mismatch"), "{error}");
        assert!(path.exists());

        fs::create_dir_all(temp.path().join("flat")).unwrap();
        let flat = temp.path().join("flat/session.v1.jsonl");
        fs::write(&flat, fs::read(&path).unwrap()).unwrap();
        let error = delete_session(temp.path(), &flat, "dsh-1").unwrap_err();
        assert!(error.contains("layout"), "{error}");
        assert!(flat.exists());
    }

    #[test]
    fn subagent_children_are_not_listed_but_rewind_children_are() {
        let temp = tempfile::tempdir().unwrap();
        let body = fixture()
            .splitn(2, |byte| *byte == b'\n')
            .nth(1)
            .unwrap()
            .to_vec();
        for (id, header) in [
            (
                "top",
                json!({"type":"session","version":4,"id":"top","cwd":"/project","createdAt":1000,"delegationDepth":0}),
            ),
            (
                "child",
                json!({"type":"session","version":4,"id":"child","cwd":"/project","createdAt":1000,"parentSession":"top","origin":"subagent","delegationDepth":1}),
            ),
            (
                "depth-only",
                json!({"type":"session","version":4,"id":"depth-only","cwd":"/project","createdAt":1000,"parentSession":"top","delegationDepth":2}),
            ),
            (
                "rewind",
                json!({"type":"session","version":4,"id":"rewind","cwd":"/project","createdAt":1000,"parentSession":"top","origin":"rewind"}),
            ),
        ] {
            let dir = temp.path().join("project").join(id);
            fs::create_dir_all(&dir).unwrap();
            let mut bytes = format!("{header}\n").into_bytes();
            bytes.extend(&body);
            fs::write(dir.join("session.v4.jsonl"), bytes).unwrap();
        }
        let sessions = scan(temp.path());
        assert!(sessions.iter().all(|session| session.can_delete));
        let mut ids: Vec<_> = sessions
            .into_iter()
            .map(|session| session.session_id)
            .collect();
        ids.sort();
        assert_eq!(ids, ["rewind", "top"]);
    }
}

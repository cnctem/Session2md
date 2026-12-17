//! Read Kimi Code's session metadata and wire history.
//!
//! Kimi has two wire dialects. Newer builds project committed messages as
//! `agent.message.appended` / `human.agent.message.appended`; older builds write
//! user turns as `turn.prompt` + `context.append_message` and stream model output
//! as `context.append_loop_event`. The legacy dialect must keep both sources: the
//! context messages only carry prompts/tool results, while reasoning, replies and
//! tool calls live in loop events.
use super::common::{self, ContentPart, ContentPartKind};
use super::{blocks, utils};
use crate::kimi_session::RequestIndex;
use crate::session_manager::model::{
    ContentRef, ImageRef, ImageSource, MessageMeta, SessionBlock, ToolStatus,
};
use crate::session_manager::{SessionMessage, SessionMeta};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

pub(crate) fn session_roots() -> Vec<PathBuf> {
    vec![crate::kimi_config::data_dir().join("sessions")]
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan(&crate::kimi_config::data_dir())
}

fn scan(home: &Path) -> Vec<SessionMeta> {
    let mut sessions = Vec::new();
    let Ok(workspaces) = fs::read_dir(home.join("sessions")) else {
        return sessions;
    };
    for workspace in workspaces.flatten() {
        let Ok(entries) = fs::read_dir(workspace.path()) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir = entry.path();
            let state = [dir.join("state.json"), dir.join("session-meta/state.json")]
                .into_iter()
                .find_map(|path| {
                    fs::read(path)
                        .ok()
                        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                });
            let Some(state) = state else {
                continue;
            };
            if state.get("archived").and_then(Value::as_bool) == Some(true)
                || state
                    .pointer("/custom/session_kind")
                    .and_then(Value::as_str)
                    == Some("child")
            {
                continue;
            }
            let wire = dir.join("agents/main/wire.jsonl");
            if !wire.is_file() || !has_conversation(&wire) {
                continue;
            }
            let id = entry.file_name().to_string_lossy().into_owned();
            let command = resume_command(home, &id);
            sessions.push(SessionMeta {
                can_delete: true,
                provider_id: "kimi".into(),
                session_id: id,
                title: state
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                summary: state
                    .get("lastPrompt")
                    .and_then(Value::as_str)
                    .map(|text| text.chars().take(200).collect()),
                project_dir: state
                    .get("cwd")
                    .or_else(|| state.get("workDir"))
                    .or_else(|| state.pointer("/custom/cwd"))
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                created_at: state
                    .get("createdAt")
                    .and_then(utils::parse_timestamp_to_ms),
                last_active_at: state
                    .get("updatedAt")
                    .and_then(utils::parse_timestamp_to_ms),
                source_path: Some(wire.to_string_lossy().into_owned()),
                resume_command: command,
            });
        }
    }
    sessions
}

fn resume_command(home: &Path, id: &str) -> Option<String> {
    if !is_valid_session_id(id) {
        return None;
    }
    #[cfg(windows)]
    let command = format!(
        "$env:KIMI_CODE_HOME = '{}'; kimi --session {id}",
        home.to_string_lossy().replace('\'', "''")
    );
    #[cfg(not(windows))]
    let command = format!(
        "env KIMI_CODE_HOME={} kimi --session {id}",
        crate::session_manager::terminal::shell_escape(&home.to_string_lossy())
    );
    Some(command)
}

/// Resolve branch switches before projecting messages, so undone/forked turns stay hidden.
struct BranchSegment {
    start: usize,
    end: usize,
    base: Option<(String, usize)>,
}

/// Indices that are visible on the active branch. Malformed switch records fall back to
/// the whole wire so a damaged branch marker can never hide real conversation.
fn active_records(records: &[(utils::JsonlSpan, Value)]) -> Vec<usize> {
    let all = || (0..records.len()).collect::<Vec<_>>();
    let mut switches = Vec::new();
    for (index, (_, record)) in records.iter().enumerate() {
        if record["type"].as_str() != Some("agent.switched") {
            continue;
        }
        let Some(branch) = record["branch"]
            .as_str()
            .filter(|branch| !branch.is_empty())
        else {
            return all();
        };
        let Some(base_branch) = record.pointer("/base/branch").and_then(Value::as_str) else {
            return all();
        };
        let Some(base_line) = record.pointer("/base/line").and_then(Value::as_u64) else {
            return all();
        };
        switches.push((
            index,
            branch.to_string(),
            base_branch.to_string(),
            base_line as usize,
        ));
    }
    if switches.is_empty() {
        return all();
    }

    let mut segments = HashMap::new();
    let mut branch = "main".to_string();
    let mut start = 0;
    let mut base = None;
    for (index, next, parent, line) in switches {
        segments.insert(
            branch,
            BranchSegment {
                start,
                end: index,
                base,
            },
        );
        branch = next;
        base = Some((parent, line));
        start = index + 1;
    }
    segments.insert(
        branch.clone(),
        BranchSegment {
            start,
            end: records.len(),
            base,
        },
    );

    let mut chain = Vec::new();
    let mut limit = records.len();
    let mut visited = HashSet::new();
    loop {
        if !visited.insert(branch.clone()) {
            return all();
        }
        let Some(segment) = segments.get(&branch) else {
            return all();
        };
        chain.push((segment.start, segment.end.min(limit)));
        if let Some((parent, line)) = &segment.base {
            branch = parent.clone();
            limit = *line;
        } else {
            break;
        }
    }
    let mut active = Vec::new();
    for (start, end) in chain.into_iter().rev() {
        active.extend(start..end.min(records.len()));
    }
    active
}

struct OrderedMessage {
    record: usize,
    part: usize,
    message: SessionMessage,
}

// Kimi stores kimi-file://<id> as media/<id>.<ext> next to agents/.
// Index regular files only. Never interpret a wire URL as a filesystem path.
type SessionImages = HashMap<String, ImageRef>;

fn session_images(wire: &Path) -> SessionImages {
    let mut images = SessionImages::new();
    let Some(session) = wire
        .ancestors()
        .nth(3)
        .filter(|_| wire.ends_with("agents/main/wire.jsonl"))
    else {
        return images;
    };
    let media = session.join("media");
    if !media.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return images;
    }
    let Ok(entries) = fs::read_dir(media) else {
        return images;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let media_type = match ext.to_ascii_lowercase().as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "bmp" => "image/bmp",
            _ => continue,
        };
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        images.insert(
            id.to_owned(),
            ImageRef {
                source: ImageSource::LocalFile {
                    path: path.to_string_lossy().into_owned(),
                },
                media_type: media_type.to_owned(),
                size: u32::try_from(meta.len()).unwrap_or(u32::MAX),
                alt: None,
            },
        );
    }
    images
}

fn image_ref(part: &Value, images: &SessionImages) -> Option<ImageRef> {
    if part["type"] != "image_url" {
        return None;
    }
    let data = part.get("data").filter(|v| v.is_object()).unwrap_or(part);
    let url = data
        .pointer("/imageUrl/url")
        .or_else(|| data.pointer("/image_url/url"))?
        .as_str()?;
    images.get(url.strip_prefix("kimi-file://")?).cloned()
}

pub fn load_messages(path: &Path) -> Result<Vec<SessionMessage>, String> {
    let records = read_records(path)?;
    let active = active_records(&records);
    let mut requests = RequestIndex::default();
    for index in &active {
        requests.observe(&records[*index].1);
    }
    // A wire written by a newer Kimi build carries the committed projection; otherwise the
    // older context/loop stream is the only source of assistant output.
    let has_projection = active.iter().any(|index| is_projection(&records[*index].1));
    let images = session_images(path);
    let mut ordered = if has_projection {
        projection_messages(&records, &active, &requests, &images)
    } else {
        legacy_messages(&records, &active, &requests, &images)
    };
    ordered.sort_by_key(|entry| (entry.record, entry.part));
    let mut messages: Vec<_> = ordered.into_iter().map(|entry| entry.message).collect();
    blocks::assign_turn_ids(&mut messages);
    Ok(messages)
}

fn read_records(path: &Path) -> Result<Vec<(utils::JsonlSpan, Value)>, String> {
    let file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut lines = utils::LineSpans::new(std::io::BufReader::new(file));
    let mut records = Vec::new();
    while let Some(line) = lines.next_line().map_err(|error| error.to_string())? {
        // Keep physical line positions for agent.switched base.line, including malformed tails.
        records.push((
            line.span,
            serde_json::from_slice::<Value>(line.bytes).unwrap_or(Value::Null),
        ));
    }
    Ok(records)
}

fn is_projection(record: &Value) -> bool {
    matches!(
        record["type"].as_str(),
        Some("agent.message.appended" | "human.agent.message.appended")
    )
}

/// Newer wires: one committed message per record, already carrying role/content/tool calls.
fn projection_messages(
    records: &[(utils::JsonlSpan, Value)],
    active: &[usize],
    requests: &RequestIndex,
    images: &SessionImages,
) -> Vec<OrderedMessage> {
    let mut out = Vec::new();
    for &index in active {
        let (span, record) = &records[index];
        if !is_projection(record) {
            continue;
        }
        let entry = &record["message"];
        let Some(raw) = record.pointer("/message/message") else {
            continue;
        };
        let Some(role) = raw["role"].as_str().filter(|role| !role.is_empty()) else {
            continue;
        };
        let message_blocks = if role == "tool" {
            tool_result_blocks(images, raw, &raw["content"], || {
                content_ref(*span, "/message/message/content")
            })
        } else {
            let mut blocks =
                content_blocks(images, &raw["content"], "/message/message/content", *span);
            blocks.extend(tool_call_blocks(
                &raw["toolCalls"],
                "/message/message/toolCalls",
                *span,
            ));
            blocks
        };
        if message_blocks.is_empty() {
            continue;
        }
        let mut message = SessionMessage::from_blocks(role, record_time(record), message_blocks);
        message.id = field_str(raw, &["id"])
            .or_else(|| entry.pointer("/meta/messageId").and_then(Value::as_str))
            .map(str::to_owned);
        message.injected = role == "system"
            || origin_is_injected(
                role,
                raw.get("origin").or_else(|| entry.pointer("/meta/origin")),
            );
        let meta = &entry["meta"];
        let model = requests.model(meta).map(str::to_owned);
        if let Some(usage) = meta.get("usage").filter(|usage| usage.is_object()) {
            message.meta = Some(MessageMeta {
                model,
                input_tokens: usage["inputOther"].as_u64(),
                output_tokens: usage["output"].as_u64(),
                cache_read_tokens: usage["inputCacheRead"].as_u64(),
                cache_write_tokens: usage["inputCacheCreation"].as_u64(),
                duration_ms: requests
                    .get(meta)
                    .and_then(|info| (info.latency_ms > 0).then_some(info.latency_ms as u64)),
                ..Default::default()
            });
        } else if model.is_some() {
            message.meta = Some(MessageMeta {
                model,
                ..Default::default()
            });
        }
        out.push(OrderedMessage {
            record: index,
            part: 0,
            message,
        });
    }
    out
}

/// Older wires: `turn.prompt` / `context.append_message` hold prompts and tool results;
/// `context.append_loop_event` holds reasoning, replies and tool calls. Merge both in file
/// order and drop the context copy of a prompt already emitted from `turn.prompt`.
fn legacy_messages(
    records: &[(utils::JsonlSpan, Value)],
    active: &[usize],
    requests: &RequestIndex,
    images: &SessionImages,
) -> Vec<OrderedMessage> {
    let mut prompt_ids = HashSet::new();
    for &index in active {
        let record = &records[index].1;
        if record["type"].as_str() == Some("turn.prompt") {
            if let Some(id) = record["promptId"].as_str() {
                prompt_ids.insert(id.to_string());
            }
        }
    }

    let mut out = Vec::new();
    let mut current_model = None;
    let mut pending_prompt = None;
    for &index in active {
        let (span, record) = &records[index];
        if let Some(model) = kimi_model_from_record(record) {
            current_model = Some(model);
        }
        let ts = record_time(record);
        let record_type = record["type"].as_str();
        match record_type {
            Some("turn.prompt") => {
                let message_blocks = content_blocks(images, &record["input"], "/input", *span);
                if message_blocks.is_empty() {
                    continue;
                }
                let mut message = SessionMessage::from_blocks("user", ts, message_blocks);
                message.id = record["promptId"].as_str().map(str::to_owned);
                message.injected = origin_is_injected("user", record.get("origin"));
                pending_prompt = Some(message.content.clone());
                out.push(OrderedMessage {
                    record: index,
                    part: 0,
                    message,
                });
            }
            Some("context.append_message") => {
                let raw = &record["message"];
                let role = common::normalize_role(raw["role"].as_str().unwrap_or_default());
                if !matches!(role, "user" | "assistant" | "tool" | "system") {
                    continue;
                }
                let message_blocks = context_message_blocks(images, raw, *span);
                if message_blocks.is_empty() {
                    continue;
                }
                let mut message = SessionMessage::from_blocks(role, ts, message_blocks);
                message.id = field_str(raw, &["id"]).map(str::to_owned);
                message.injected = role == "system" || origin_is_injected(role, raw.get("origin"));
                if role == "user" {
                    // `turn.prompt` and the following context message are the same user input.
                    if message
                        .id
                        .as_ref()
                        .is_some_and(|id| prompt_ids.contains(id))
                    {
                        pending_prompt = None;
                        continue;
                    }
                    if !message.injected
                        && pending_prompt
                            .as_deref()
                            .is_some_and(|content| content == message.content)
                    {
                        pending_prompt = None;
                        continue;
                    }
                }
                if role == "assistant" {
                    message.meta = model_meta(current_model.as_deref());
                }
                out.push(OrderedMessage {
                    record: index,
                    part: 0,
                    message,
                });
            }
            Some("context.append_loop_event") => {
                let event = &record["event"];
                let step_uuid = event["stepUuid"]
                    .as_str()
                    .or_else(|| event["uuid"].as_str());
                match event["type"].as_str() {
                    Some("content.part") => {
                        let message_blocks =
                            content_blocks(images, &event["part"], "/event/part", *span);
                        if message_blocks.is_empty() {
                            continue;
                        }
                        let mut message =
                            SessionMessage::from_blocks("assistant", ts, message_blocks);
                        message.meta =
                            legacy_step_meta(requests, step_uuid, current_model.as_deref());
                        out.push(OrderedMessage {
                            record: index,
                            part: 0,
                            message,
                        });
                    }
                    Some("tool.call") => {
                        let mut message = SessionMessage::from_blocks(
                            "tool",
                            ts,
                            vec![loop_tool_call_block(event, *span)],
                        );
                        message.meta =
                            legacy_step_meta(requests, step_uuid, current_model.as_deref());
                        out.push(OrderedMessage {
                            record: index,
                            part: 0,
                            message,
                        });
                    }
                    Some("tool.result") => {
                        let message = SessionMessage::from_blocks(
                            "tool",
                            ts,
                            vec![loop_tool_result_block(images, event, *span)],
                        );
                        out.push(OrderedMessage {
                            record: index,
                            part: 0,
                            message,
                        });
                    }
                    _ => {}
                }
            }
            _ => {
                // Kimi CLI (pre-Code) wrote `message.type` records instead of a top-level type.
                if !matches!(
                    record_type,
                    Some("turn.prompt" | "context.append_message" | "context.append_loop_event")
                ) {
                    for (part, mut message) in typed_messages(images, record, *span, ts)
                        .into_iter()
                        .enumerate()
                    {
                        if message.role == "assistant" {
                            message.meta = model_meta(current_model.as_deref());
                        }
                        out.push(OrderedMessage {
                            record: index,
                            part,
                            message,
                        });
                    }
                }
            }
        }
    }
    out
}

fn typed_messages(
    images: &SessionImages,
    record: &Value,
    span: utils::JsonlSpan,
    ts: Option<i64>,
) -> Vec<SessionMessage> {
    let Some(message) = record.get("message") else {
        return Vec::new();
    };
    let Some(kind) = message.get("type").and_then(Value::as_str) else {
        return Vec::new();
    };
    let payload = message.get("payload").unwrap_or(&Value::Null);
    let (role, blocks) = match kind {
        "TurnBegin" | "SteerInput" => (
            "user",
            content_blocks(
                images,
                payload.get("user_input").unwrap_or(&Value::Null),
                "/message/payload/user_input",
                span,
            ),
        ),
        "TextPart" | "ThinkPart" => (
            "assistant",
            content_blocks(images, payload, "/message/payload", span),
        ),
        "ToolCall" => (
            "tool",
            common::normalize_content_parts(payload)
                .iter()
                .filter_map(generic_block)
                .collect(),
        ),
        "ToolResult" => (
            "tool",
            tool_result_blocks(
                images,
                payload,
                payload.get("content").unwrap_or(payload),
                || None,
            ),
        ),
        _ => return Vec::new(),
    };
    if blocks.is_empty() {
        return Vec::new();
    }
    vec![SessionMessage::from_blocks(role, ts, blocks)]
}

fn context_message_blocks(
    images: &SessionImages,
    raw: &Value,
    span: utils::JsonlSpan,
) -> Vec<SessionBlock> {
    let role = common::normalize_role(raw["role"].as_str().unwrap_or_default());
    if role == "tool" {
        return tool_result_blocks(images, raw, &raw["content"], || {
            content_ref(span, "/message/content")
        });
    }
    let mut blocks = content_blocks(images, &raw["content"], "/message/content", span);
    blocks.extend(tool_call_blocks(
        &raw["toolCalls"],
        "/message/toolCalls",
        span,
    ));
    blocks
}

fn content_blocks(
    images: &SessionImages,
    content: &Value,
    base: &str,
    span: utils::JsonlSpan,
) -> Vec<SessionBlock> {
    match content {
        Value::String(text) => {
            if text.trim().is_empty() {
                Vec::new()
            } else {
                vec![SessionBlock::text(text.clone())]
            }
        }
        Value::Array(items) => items
            .iter()
            .enumerate()
            .flat_map(|(index, item)| part_blocks(images, item, &format!("{base}/{index}"), span))
            .collect(),
        Value::Object(_) => part_blocks(images, content, base, span),
        _ => Vec::new(),
    }
}

fn part_blocks(
    images: &SessionImages,
    part: &Value,
    pointer: &str,
    span: utils::JsonlSpan,
) -> Vec<SessionBlock> {
    if let Some(image) = image_ref(part, images) {
        return vec![SessionBlock::Image { image }];
    }
    let part_type = part["type"].as_str().unwrap_or_default();
    let data = part
        .get("data")
        .filter(|value| value.is_object())
        .unwrap_or(part);
    if is_thinking_type(part_type) {
        if let Some((text, field)) = think_text(data) {
            if text.trim().is_empty() {
                return Vec::new();
            }
            return vec![blocks::thinking_block(text, None, None, || {
                content_ref(span, format!("{pointer}/{field}"))
            })];
        }
    }
    common::normalize_content_parts(part)
        .iter()
        .filter_map(|part| generic_block(part))
        .collect()
}

fn is_thinking_type(part_type: &str) -> bool {
    matches!(
        part_type,
        "thinking"
            | "Thinking"
            | "reasoning"
            | "think"
            | "reasoning_text"
            | "redacted_thinking"
            | "redactedThinking"
            | "RedactedThinking"
    )
}

fn think_text(data: &Value) -> Option<(&str, &'static str)> {
    for field in [
        "think",
        "thinking",
        "reasoning",
        "reasoning_content",
        "text",
        "content",
        "summary",
    ] {
        if let Some(text) = data.get(field).and_then(Value::as_str) {
            return Some((text, field));
        }
    }
    None
}

fn generic_block(part: &ContentPart) -> Option<SessionBlock> {
    match part.kind {
        ContentPartKind::Text | ContentPartKind::Attachment => {
            (!part.content.trim().is_empty()).then(|| SessionBlock::text(part.content.trim()))
        }
        ContentPartKind::Reasoning => {
            Some(blocks::thinking_block(&part.content, None, None, || None))
        }
        ContentPartKind::ToolCall => {
            let input = blocks::parse_arguments(&Value::String(part.content.clone()));
            Some(blocks::tool_call_block(
                blocks::ToolSource::Generic,
                part.tool_call_id.clone().unwrap_or_default(),
                part.tool_name.as_deref().unwrap_or("tool"),
                &input,
                || None,
            ))
        }
        ContentPartKind::ToolResult => Some(blocks::tool_result_block(
            part.tool_call_id.clone().unwrap_or_default(),
            ToolStatus::Success,
            part.content.trim(),
            || None,
        )),
        ContentPartKind::System => Some(SessionBlock::text(part.content.trim())),
    }
}

/// Tool calls have two shapes in Kimi wires: flat (`name`/`arguments`) and OpenAI
/// (`function.name`/`function.arguments`). Read either.
fn tool_call_blocks(calls: &Value, base: &str, span: utils::JsonlSpan) -> Vec<SessionBlock> {
    let Some(calls) = calls.as_array() else {
        return Vec::new();
    };
    calls
        .iter()
        .enumerate()
        .filter_map(|(index, call)| {
            let function = call.get("function");
            let name = function
                .and_then(|function| function.get("name"))
                .or_else(|| call.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let id = field_str(call, &["id", "toolCallId", "tool_call_id"]).unwrap_or_default();
            let (arguments, pointer) =
                if let Some(arguments) = function.and_then(|function| function.get("arguments")) {
                    (
                        Some(arguments),
                        format!("{base}/{index}/function/arguments"),
                    )
                } else if let Some(arguments) = call.get("arguments") {
                    (Some(arguments), format!("{base}/{index}/arguments"))
                } else {
                    (call.get("args"), format!("{base}/{index}/args"))
                };
            let input = arguments
                .map(blocks::parse_arguments)
                .unwrap_or(Value::Null);
            Some(blocks::tool_call_block(
                blocks::ToolSource::Generic,
                id,
                name,
                &input,
                || content_ref(span, pointer),
            ))
        })
        .collect()
}

fn loop_tool_call_block(event: &Value, span: utils::JsonlSpan) -> SessionBlock {
    let id = field_str(event, &["toolCallId", "tool_call_id"]).unwrap_or_default();
    let name = event["name"].as_str().unwrap_or("tool");
    let (input, pointer) = if let Some(args) = event.get("args").filter(|args| !args.is_null()) {
        (blocks::parse_arguments(args), Some("/event/args"))
    } else if let Some(raw) = event["argsRaw"].as_str() {
        (
            blocks::parse_arguments(&Value::String(raw.to_string())),
            Some("/event/argsRaw"),
        )
    } else if let Some(command) = event.pointer("/display/command").and_then(Value::as_str) {
        (
            Value::String(command.to_string()),
            Some("/event/display/command"),
        )
    } else {
        (Value::Null, None)
    };
    let full = pointer
        .map(|pointer| content_ref(span, pointer))
        .unwrap_or_default();
    blocks::tool_call_block(blocks::ToolSource::Generic, id, name, &input, || {
        full.clone()
    })
}

fn result_images(content: &Value, images: &SessionImages) -> Vec<ImageRef> {
    let parts = content
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(content));
    parts
        .iter()
        .filter_map(|part| image_ref(part, images))
        .collect()
}

fn tool_result_blocks(
    images: &SessionImages,
    raw: &Value,
    content: &Value,
    full: impl FnOnce() -> Option<ContentRef>,
) -> Vec<SessionBlock> {
    let text = utils::extract_text(content);
    let attachments = result_images(content, images);
    if text.trim().is_empty() && attachments.is_empty() {
        return Vec::new();
    }
    let mut block = blocks::tool_result_block(
        tool_call_id(raw).unwrap_or_default(),
        ToolStatus::Success,
        &text,
        full,
    );
    if let SessionBlock::ToolResult { images, .. } = &mut block {
        *images = attachments;
    }
    vec![block]
}

fn loop_tool_result_block(
    images: &SessionImages,
    event: &Value,
    span: utils::JsonlSpan,
) -> SessionBlock {
    let result = event.get("result").unwrap_or(&Value::Null);
    let output = result.get("output").unwrap_or(result);
    let text = utils::extract_text(output);
    let status = if result["isError"].as_bool() == Some(true) {
        ToolStatus::Error
    } else {
        ToolStatus::Success
    };
    let pointer = if result.get("output").is_some() {
        "/event/result/output"
    } else {
        "/event/result"
    };
    let mut block = blocks::tool_result_block(
        field_str(event, &["toolCallId", "tool_call_id"]).unwrap_or_default(),
        status,
        &text,
        || content_ref(span, pointer),
    );
    if let SessionBlock::ToolResult {
        duration_ms,
        images: attachments,
        ..
    } = &mut block
    {
        *attachments = result_images(output, images);
        *duration_ms = result["durationMs"]
            .as_u64()
            .or_else(|| event["durationMs"].as_u64());
    }
    block
}

fn step_meta(requests: &RequestIndex, step_uuid: Option<&str>) -> Option<MessageMeta> {
    let info = requests.for_step(step_uuid?)?;
    (info.model.is_some() || info.latency_ms > 0).then(|| MessageMeta {
        model: info.model.clone(),
        duration_ms: (info.latency_ms > 0).then_some(info.latency_ms as u64),
        ..Default::default()
    })
}

/// Legacy wires often omit `llm.request`, so the step knows timing but not the model.
/// Fill the gap from the last model/profile binding instead of dropping both fields.
fn legacy_step_meta(
    requests: &RequestIndex,
    step_uuid: Option<&str>,
    current_model: Option<&str>,
) -> Option<MessageMeta> {
    let mut meta = step_meta(requests, step_uuid).unwrap_or_default();
    if meta.model.is_none() {
        meta.model = current_model.map(str::to_owned);
    }
    (meta.model.is_some() || meta.duration_ms.is_some()).then_some(meta)
}

fn model_meta(model: Option<&str>) -> Option<MessageMeta> {
    model.map(|model| MessageMeta {
        model: Some(model.to_string()),
        ..Default::default()
    })
}

fn kimi_model_from_record(record: &Value) -> Option<String> {
    record
        .get("model")
        .or_else(|| record.get("modelAlias"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|model| !model.is_empty() && *model != "agent-loop")
        .map(str::to_owned)
}

fn tool_call_id(value: &Value) -> Option<&str> {
    field_str(value, &["toolCallId", "tool_call_id", "callId", "call_id"])
}

fn field_str<'a>(value: &'a Value, fields: &[&str]) -> Option<&'a str> {
    fields
        .iter()
        .find_map(|field| value.get(*field).and_then(Value::as_str))
}

fn origin_is_injected(role: &str, origin: Option<&Value>) -> bool {
    if role == "system" {
        return true;
    }
    let kind = origin
        .and_then(|origin| origin.get("kind"))
        .and_then(Value::as_str);
    matches!(kind, Some(kind) if !matches!(kind, "user" | "assistant" | "tool"))
}

fn record_time(record: &Value) -> Option<i64> {
    ["timestamp", "time", "created_at"]
        .iter()
        .find_map(|field| record.get(*field))
        .and_then(utils::parse_timestamp_to_ms)
}

fn content_ref(span: utils::JsonlSpan, pointer: impl Into<String>) -> Option<ContentRef> {
    Some(ContentRef::Jsonl {
        offset: span.offset,
        len: span.len,
        pointer: pointer.into(),
    })
}

/// Skip empty sessions (`New Session` placeholders Kimi creates before the first prompt).
/// Matches the pre-port scanner, which only exposed sessions with conversational records.
fn has_conversation(path: &Path) -> bool {
    // A read failure must not hide the session (and let the index prune it); only a
    // successfully read file with no conversational record is empty.
    let Ok(file) = fs::File::open(path) else {
        return true;
    };
    let mut lines = utils::LineSpans::new(std::io::BufReader::new(file));
    loop {
        let line = match lines.next_line() {
            Ok(Some(line)) => line,
            Ok(None) => return false,
            Err(_) => return true,
        };
        let Ok(record) = serde_json::from_slice::<Value>(line.bytes) else {
            continue;
        };
        if record_starts_conversation(&record) {
            return true;
        }
    }
}

fn record_starts_conversation(record: &Value) -> bool {
    match record["type"].as_str() {
        Some("turn.prompt" | "agent.message.appended" | "human.agent.message.appended") => true,
        Some("context.append_message") => true,
        Some("context.append_loop_event") => matches!(
            record.pointer("/event/type").and_then(Value::as_str),
            Some("content.part" | "tool.call" | "tool.result")
        ),
        _ => matches!(
            record.pointer("/message/type").and_then(Value::as_str),
            Some("TurnBegin" | "SteerInput" | "TextPart" | "ThinkPart" | "ToolCall" | "ToolResult")
        ),
    }
}

fn is_valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

/// Mirror Kimi Code's native delete: remove `sessions/<workspace>/<id>/`, then append the
/// `{sessionId, deleted}` tombstone to `session_index.jsonl` and drop an `.index-dirty` mark
/// so a running Kimi reconciles its index. Kimi also compacts stale index entries on its own,
/// so the index updates are best-effort once the directory is gone.
pub fn delete_session(root: &Path, path: &Path, session_id: &str) -> Result<bool, String> {
    if !is_valid_session_id(session_id) {
        return Err("Invalid Kimi session ID".into());
    }
    let session_dir = path
        .strip_prefix(root)
        .ok()
        .filter(|rel| {
            let parts: Vec<_> = rel.components().map(|c| c.as_os_str()).collect();
            parts.len() == 5 && parts[2..] == ["agents", "main", "wire.jsonl"]
        })
        .and_then(|_| path.ancestors().nth(3))
        .ok_or_else(|| format!("Unexpected Kimi session source: {}", path.display()))?;
    if session_dir.file_name().and_then(|name| name.to_str()) != Some(session_id) {
        return Err(format!(
            "Kimi session directory does not match session ID: {}",
            session_dir.display()
        ));
    }
    fs::remove_dir_all(session_dir).map_err(|e| {
        format!(
            "Failed to delete Kimi session directory {}: {e}",
            session_dir.display()
        )
    })?;

    if let Err(e) = append_index_tombstone(root, session_id) {
        log::warn!("Failed to record Kimi session deletion in session_index.jsonl: {e}");
    }
    let mark = root.join(".index-dirty").join(format!(
        "{session_id}.{}",
        chrono::Utc::now().timestamp_millis()
    ));
    if let Err(e) =
        fs::create_dir_all(root.join(".index-dirty")).and_then(|_| fs::write(&mark, b""))
    {
        log::warn!("Failed to mark Kimi session index dirty: {e}");
    }
    Ok(true)
}

fn append_index_tombstone(root: &Path, session_id: &str) -> std::io::Result<()> {
    use std::io::Write;
    let Some(home) = root.parent() else {
        return Ok(());
    };
    let line = serde_json::json!({ "sessionId": session_id, "deleted": true });
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(home.join("session_index.jsonl"))?;
    writeln!(file, "{line}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn kimi_file_prompt_renders_once_and_loads_the_session_image() {
        use crate::session_manager::content::{load_image, SourceLocation, ValidatedSource};

        let home = tempfile::tempdir().unwrap();
        let root = home.path().canonicalize().unwrap().join("sessions");
        let dir = root.join("workspace/session");
        fs::create_dir_all(dir.join("agents/main")).unwrap();
        fs::create_dir_all(dir.join("media")).unwrap();
        let bytes = include_bytes!("../../../icons/32x32.png");
        fs::write(dir.join("media/f_test.png"), bytes).unwrap();
        let wire = dir.join("agents/main/wire.jsonl");
        let parts = json!([
            {"type":"image_url","imageUrl":{"url":"kimi-file://f_test"}},
            {"type":"text","text":"Describe this"}
        ]);
        let prompt = json!({"type":"turn.prompt","promptId":"p","input":parts});
        let context = json!({"type":"context.append_message","message":{"id":"p","role":"user","content":parts}});
        fs::write(&wire, format!("{prompt}\n{context}\n")).unwrap();
        let messages = load_messages(&wire).unwrap();
        assert_eq!(messages.len(), 1);
        let [SessionBlock::Image { image }, SessionBlock::Text { text, .. }] =
            messages[0].blocks.as_slice()
        else {
            panic!("expected one image followed by the prompt");
        };
        assert_eq!(text, "Describe this");
        assert_eq!(image.media_type, "image/png");
        assert_eq!(image.size as usize, bytes.len());
        let source = ValidatedSource {
            provider_id: "kimi".into(),
            raw: wire.to_string_lossy().into_owned(),
            location: SourceLocation::Path { path: wire, root },
        };
        assert_eq!(load_image(&source, image).unwrap(), bytes);
    }

    #[test]
    fn kimi_projected_images_are_scoped_to_the_session_media_directory() {
        let dir = tempfile::tempdir().unwrap();
        let wire = dir.path().join("agents/main/wire.jsonl");
        fs::create_dir_all(wire.parent().unwrap()).unwrap();
        let media = dir.path().join("media");
        fs::create_dir(&media).unwrap();
        fs::write(media.join("f_test.jpg"), b"jpeg").unwrap();
        fs::write(dir.path().join("outside.png"), b"outside").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("../outside.png", media.join("link.png")).unwrap();
        let part =
            |id: &str| json!({"type":"image_url","imageUrl":{"url":format!("kimi-file://{id}")}});
        let user = json!({"type":"human.agent.message.appended","message":{"message":{"role":"user","content":[
            part("../outside"), part("missing"), part("link"), part("f_test"), {"type":"text","text":"Still here"}
        ]}}});
        let tool = json!({"type":"agent.message.appended","message":{"message":{"role":"tool","content":[part("f_test")]}}});
        fs::write(&wire, format!("{user}\n{tool}\n")).unwrap();
        let messages = load_messages(&wire).unwrap();
        assert_eq!(messages.len(), 2);
        assert!(messages[0].content.contains("Still here"));
        let images: Vec<_> = messages[0]
            .blocks
            .iter()
            .filter_map(|block| match block {
                SessionBlock::Image { image } => Some(image),
                _ => None,
            })
            .collect();
        assert_eq!(images.len(), 1);
        assert_eq!(images[0].media_type, "image/jpeg");
        assert!(
            matches!(&messages[1].blocks[0], SessionBlock::ToolResult { images, .. } if images.len() == 1)
        );
    }

    #[test]
    fn kimi_sessions_use_native_state_and_committed_messages_once() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("sessions/wd_project_123/session-1");
        fs::create_dir_all(dir.join("agents/main")).unwrap();
        fs::write(dir.join("state.json"), json!({"title":"Project","cwd":"/project","createdAt":1700000000000i64,"updatedAt":1700000001000i64}).to_string()).unwrap();
        let wire = dir.join("agents/main/wire.jsonl");
        let lines = [
            json!({"type":"metadata","protocol_version":"1.5"}),
            json!({"type":"context.append_message","message":{"role":"user","content":[{"type":"text","text":"duplicate"}]}}),
            json!({"type":"agent.message.appended","message":{"message":{"role":"user","content":[{"type":"text","text":"Fix this"}]}}}),
            json!({"type":"agent.message.appended","message":{"message":{"role":"assistant","content":[{"type":"text","text":"Fixed"}],"toolCalls":[]},"meta":{"model":{"provider":"custom","model":"vendor/model"},"usage":{"inputOther":10,"output":20,"inputCacheRead":30,"inputCacheCreation":0}}}}),
        ];
        fs::write(
            &wire,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let sessions = scan(home.path());
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].project_dir.as_deref(), Some("/project"));
        let messages = load_messages(&wire).unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].content, "Fix this");
        assert_eq!(
            messages[1].meta.as_ref().unwrap().model.as_deref(),
            Some("vendor/model")
        );
    }

    #[test]
    fn kimi_scan_skips_sessions_without_conversation() {
        let home = tempfile::tempdir().unwrap();
        let write = |id: &str, wire: &str| {
            let dir = home.path().join("sessions/wd_project_123").join(id);
            fs::create_dir_all(dir.join("agents/main")).unwrap();
            fs::write(
                dir.join("state.json"),
                json!({"title":"New Session"}).to_string(),
            )
            .unwrap();
            fs::write(dir.join("agents/main/wire.jsonl"), wire).unwrap();
        };
        write(
            "session_empty",
            &json!({"type":"metadata","protocol_version":"1.5"}).to_string(),
        );
        write(
            "session_real",
            &[
                json!({"type":"metadata","protocol_version":"1.5"}),
                json!({"type":"turn.prompt","input":[{"type":"text","text":"hello"}]}),
            ]
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n"),
        );

        let sessions = scan(home.path());

        assert_eq!(sessions.len(), 1, "{sessions:#?}");
        assert_eq!(sessions[0].session_id, "session_real");
    }

    #[test]
    fn kimi_branch_switch_omits_abandoned_messages() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wire.jsonl");
        let message = |text| json!({"type":"context.append_message","message":{"role":"user","content":[{"type":"text","text":text}]}});
        let lines = [
            message("keep"),
            message("undone"),
            json!({"type":"agent.switched","branch":"fork","base":{"branch":"main","line":1}}),
            message("replacement"),
        ];
        fs::write(
            &path,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let messages = load_messages(&path).unwrap();
        assert_eq!(
            messages
                .iter()
                .map(|m| m.content.as_str())
                .collect::<Vec<_>>(),
            vec!["keep", "replacement"]
        );
    }

    #[test]
    fn kimi_session_reader_resolves_model_from_matching_historical_request() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wire.jsonl");
        let lines = [
            json!({"type":"context.append_loop_event","event":{"type":"step.begin","uuid":"step","turnId":"0","step":1}}),
            json!({"type":"llm.request","agentId":"main","kind":"loop","turnStep":"0.1","model":"actual-model"}),
            json!({"type":"llm.request","kind":"compaction","model":"summary-model"}),
            json!({"type":"agent.message.appended","message":{"message":{"role":"assistant","content":[{"type":"text","text":"Result"}]},"meta":{"messageId":"response","model":{"model":"agent-loop","provider":"agent-loop"},"usage":{"inputOther":10,"output":900}}}}),
            json!({"type":"context.append_loop_event","event":{"type":"step.end","uuid":"step","messageId":"response","llmFirstTokenLatencyMs":1000,"llmStreamDurationMs":9000}}),
        ];
        fs::write(
            &path,
            lines
                .iter()
                .map(|line| format!("{line}\n"))
                .collect::<String>(),
        )
        .unwrap();
        let messages = load_messages(&path).unwrap();
        assert_eq!(messages.len(), 1);
        let meta = messages[0].meta.as_ref().unwrap();
        assert_eq!(meta.model.as_deref(), Some("actual-model"));
        assert_eq!(meta.duration_ms, Some(10_000));
        assert_eq!(meta.output_tokens, Some(900));
    }

    #[test]
    fn kimi_legacy_wire_merges_prompts_and_loop_events_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wire.jsonl");
        let lines = [
            json!({"type":"turn.prompt","promptId":"p1","origin":{"kind":"user"},"time":1700000000000i64,"input":[{"type":"text","text":"Fix this"}]}),
            json!({"type":"context.append_message","time":1700000000001i64,"message":{"role":"user","id":"p1","origin":{"kind":"user"},"content":[{"type":"text","text":"Fix this"}],"toolCalls":[]}}),
            json!({"type":"context.append_message","time":1700000000002i64,"message":{"role":"user","origin":{"kind":"injection"},"content":[{"type":"text","text":"<system-reminder>hint</system-reminder>"}],"toolCalls":[]}}),
            json!({"type":"context.append_loop_event","time":1700000000003i64,"event":{"type":"step.begin","uuid":"step","turnId":"0","step":1}}),
            json!({"type":"llm.request","kind":"loop","turnStep":"0.1","model":"kimi-model","time":1700000000004i64}),
            json!({"type":"context.append_loop_event","time":1700000000005i64,"event":{"type":"content.part","stepUuid":"step","turnId":"0","step":1,"part":{"type":"think","think":"look"}}}),
            json!({"type":"context.append_loop_event","time":1700000000006i64,"event":{"type":"content.part","stepUuid":"step","part":{"type":"text","text":"Fixed"}}}),
            json!({"type":"context.append_loop_event","time":1700000000007i64,"event":{"type":"tool.call","stepUuid":"step","toolCallId":"call-1","name":"Bash","args":{"command":"pwd"}}}),
            json!({"type":"context.append_loop_event","time":1700000000008i64,"event":{"type":"tool.result","toolCallId":"call-1","result":{"output":"/tmp","isError":false,"durationMs":12}}}),
            json!({"type":"context.append_loop_event","time":1700000000010i64,"event":{"type":"step.end","uuid":"step","messageId":"m1","llmFirstTokenLatencyMs":100,"llmStreamDurationMs":1000}}),
        ];
        fs::write(
            &path,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();

        let messages = load_messages(&path).unwrap();

        assert_eq!(messages.len(), 6, "{messages:#?}");
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].content, "Fix this");
        assert!(!messages[0].injected);
        assert_eq!(messages[1].role, "user");
        assert!(messages[1].injected);
        assert!(matches!(
            messages[2].blocks.as_slice(),
            [SessionBlock::Thinking { text, .. }] if text == "look"
        ));
        assert_eq!(
            messages[2]
                .meta
                .as_ref()
                .and_then(|meta| meta.model.as_deref()),
            Some("kimi-model")
        );
        assert_eq!(messages[3].content, "Fixed");
        assert_eq!(
            messages[3]
                .meta
                .as_ref()
                .and_then(|meta| meta.model.as_deref()),
            Some("kimi-model")
        );
        assert!(matches!(
            messages[4].blocks.as_slice(),
            [SessionBlock::ToolCall { id, raw_name, title, .. }]
                if id == "call-1" && raw_name == "Bash" && title == "pwd"
        ));
        assert!(matches!(
            messages[5].blocks.as_slice(),
            [SessionBlock::ToolResult { call_id, preview, duration_ms, .. }]
                if call_id == "call-1" && preview == "/tmp" && *duration_ms == Some(12)
        ));
        assert_eq!(messages[0].turn_id.as_deref(), Some("t1"));
        assert_eq!(messages[1].turn_id.as_deref(), Some("t1"));
    }

    #[test]
    fn kimi_legacy_context_tool_calls_use_nested_function_shape() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wire.jsonl");
        let lines = [
            json!({"type":"context.append_message","time":1,"message":{"role":"user","content":[{"type":"text","text":"List deps"}],"toolCalls":[]}}),
            json!({"type":"context.append_message","time":2,"message":{"role":"assistant","content":[{"type":"think","think":"run shell"},{"type":"text","text":"Checking"}],"toolCalls":[{"type":"function","id":"call-1","function":{"name":"Shell","arguments":"{\"command\":\"cat package.json\"}"}}]}}),
            json!({"type":"context.append_message","time":3,"message":{"role":"tool","toolCallId":"call-1","content":[{"type":"text","text":"{\"name\":\"x\"}"}],"toolCalls":[]}}),
        ];
        fs::write(
            &path,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();

        let messages = load_messages(&path).unwrap();

        assert_eq!(messages.len(), 3, "{messages:#?}");
        let blocks = &messages[1].blocks;
        assert_eq!(blocks.len(), 3, "{blocks:#?}");
        assert!(matches!(
            &blocks[2],
            SessionBlock::ToolCall { id, raw_name, title, input_preview, .. }
                if id == "call-1"
                    && raw_name == "Shell"
                    && title == "cat package.json"
                    && input_preview.contains("cat package.json")
        ));
        assert!(matches!(
            messages[2].blocks.as_slice(),
            [SessionBlock::ToolResult { call_id, preview, .. }]
                if call_id == "call-1" && preview.contains("\"name\":\"x\"")
        ));
    }

    #[test]
    fn kimi_legacy_typed_message_records_are_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wire.jsonl");
        let lines = [
            json!({"type":"message","message":{"type":"TurnBegin","payload":{"user_input":[{"type":"text","text":"hi"}]}}}),
            json!({"type":"message","message":{"type":"ThinkPart","payload":{"think":"why"}}}),
            json!({"type":"message","message":{"type":"TextPart","payload":{"text":"hello"}}}),
            json!({"type":"message","message":{"type":"ToolCall","payload":{"name":"Bash","arguments":"{\"command\":\"pwd\"}","toolCallId":"c1"}}}),
            json!({"type":"message","message":{"type":"ToolResult","payload":{"content":"/tmp","toolCallId":"c1"}}}),
        ];
        fs::write(
            &path,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();

        let messages = load_messages(&path).unwrap();

        assert_eq!(messages.len(), 5, "{messages:#?}");
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].content, "hi");
        assert!(matches!(
            messages[1].blocks.as_slice(),
            [SessionBlock::Thinking { text, .. }] if text == "why"
        ));
        assert_eq!(messages[2].content, "hello");
        assert!(matches!(
            messages[3].blocks.as_slice(),
            [SessionBlock::ToolCall { id, title, .. }] if id == "c1" && title == "pwd"
        ));
        assert!(matches!(
            messages[4].blocks.as_slice(),
            [SessionBlock::ToolResult { call_id, preview, .. }]
                if call_id == "c1" && preview == "/tmp"
        ));
    }

    #[test]
    fn kimi_legacy_injected_turn_prompt_is_not_a_question() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wire.jsonl");
        let notification = "<notification id=\"task:1\" category=\"task\">done</notification>";
        let lines = [
            json!({"type":"turn.prompt","promptId":"p1","origin":{"kind":"system_trigger"},"input":[{"type":"text","text":notification}]}),
            json!({"type":"context.append_message","message":{"role":"user","id":"p1","origin":{"kind":"system_trigger"},"content":[{"type":"text","text":notification}],"toolCalls":[]}}),
        ];
        fs::write(
            &path,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();

        let messages = load_messages(&path).unwrap();

        assert_eq!(messages.len(), 1);
        assert!(messages[0].injected);
        assert_eq!(messages[0].content, notification);
    }

    #[test]
    fn kimi_malformed_branch_marker_keeps_all_messages() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wire.jsonl");
        let message = |text| json!({"type":"context.append_message","message":{"role":"user","content":[{"type":"text","text":text}]}});
        let lines = [
            message("first"),
            json!({"type":"agent.switched"}),
            message("second"),
        ];
        fs::write(
            &path,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();

        let messages = load_messages(&path).unwrap();
        assert_eq!(
            messages
                .iter()
                .map(|message| message.content.as_str())
                .collect::<Vec<_>>(),
            vec!["first", "second"]
        );
    }

    #[test]
    fn kimi_delete_removes_session_dir_and_records_tombstone() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("sessions");
        let dir = root.join("wd_project_123/session_abc-1");
        let sibling = root.join("wd_project_123/session_keep");
        fs::create_dir_all(dir.join("agents/main")).unwrap();
        fs::create_dir_all(sibling.join("agents/main")).unwrap();
        let wire = dir.join("agents/main/wire.jsonl");
        fs::write(
            &wire, "{}
",
        )
        .unwrap();
        fs::write(
            sibling.join("agents/main/wire.jsonl"),
            "{}
",
        )
        .unwrap();
        fs::write(
            home.path().join("session_index.jsonl"),
            "{\"sessionId\":\"session_abc-1\",\"sessionDir\":\"x\",\"workDir\":\"/p\"}
",
        )
        .unwrap();

        assert!(delete_session(&root, &wire, "session_abc-1").unwrap());

        assert!(!dir.exists());
        assert!(sibling.exists());
        let index = fs::read_to_string(home.path().join("session_index.jsonl")).unwrap();
        let last: Value = serde_json::from_str(index.lines().last().unwrap()).unwrap();
        assert_eq!(last, json!({"sessionId":"session_abc-1","deleted":true}));
        let marks: Vec<_> = fs::read_dir(root.join(".index-dirty"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(marks.len(), 1);
        assert!(marks[0].starts_with("session_abc-1."));
    }

    #[test]
    fn kimi_delete_rejects_unexpected_layout_or_mismatched_id() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("sessions");
        let dir = root.join("wd_project_123/session_abc");
        fs::create_dir_all(dir.join("agents/sub")).unwrap();
        let sub_wire = dir.join("agents/sub/wire.jsonl");
        fs::write(
            &sub_wire, "{}
",
        )
        .unwrap();
        fs::create_dir_all(dir.join("agents/main")).unwrap();
        let wire = dir.join("agents/main/wire.jsonl");
        fs::write(
            &wire, "{}
",
        )
        .unwrap();

        assert!(delete_session(&root, &sub_wire, "session_abc").is_err());
        assert!(delete_session(&root, &wire, "session_other").is_err());
        assert!(delete_session(&root, &wire, "../session_abc").is_err());
        assert!(delete_session(&root.join("wd_project_123"), &wire, "session_abc").is_err());
        assert!(dir.exists());
        assert!(!home.path().join("session_index.jsonl").exists());
    }
}

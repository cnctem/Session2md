//! Development-only IPC bridge.
//!
//! Tauri commands normally only exist inside the webview: the renderer talks to
//! Rust through `window.__TAURI_INTERNALS__`, which the webview injects. When the
//! renderer runs in a regular browser (`pnpm dev:web`) that bridge is missing, so
//! this module exposes the same commands over a loopback HTTP endpoint and
//! forwards app events over server-sent events.
//!
//! The bridge is compiled in only with `--features dev-bridge`, binds to
//! `127.0.0.1` (port from `SESSION2MD_BRIDGE_PORT`, default 32123) and never
//! ships in release builds. It is a development convenience: every command it
//! exposes can read and (for the delete/export commands) write local session
//! data, so keep the listener on loopback.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeResponseBody, IpcResponse};
use tauri::{AppHandle, Listener, Manager};

use crate::commands;
use crate::session2md_settings::Session2mdSettings;
use crate::session_manager::model::{ContentRef, ImageRef};

/// Default loopback port for the bridge; the renderer defaults to the same one.
const DEFAULT_PORT: u16 = 32_123;

/// Events the browser renderer can subscribe to.
///
/// `listen_any` is per event name, so every name the app emits has to be listed
/// here to reach browser clients. Keep this in sync with `emit(` calls in Rust.
const FORWARDED_EVENTS: &[&str] = &[
    "session-index-status",
    "usage-log-recorded",
    "usage-cache-updated",
    "provider-switched",
    "profile-applied",
    "proxy-flags-changed",
    "s3-sync-status-updated",
    "webdav-sync-status-updated",
];

/// Connected SSE clients, keyed by an opaque id.
type Clients = Arc<Mutex<HashMap<u64, mpsc::Sender<String>>>>;

/// Start the bridge on its own thread. Failures are reported and swallowed: a
/// dev bridge that cannot bind must not take the app down.
pub fn start(app: AppHandle) {
    let port = std::env::var("SESSION2MD_BRIDGE_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(DEFAULT_PORT);

    let clients: Clients = Arc::new(Mutex::new(HashMap::new()));
    forward_events(&app, clients.clone());

    let spawned = std::thread::Builder::new()
        .name("session2md-dev-bridge".into())
        .spawn(move || serve(app, clients, port));

    if let Err(error) = spawned {
        eprintln!("[dev-bridge] failed to start bridge thread: {error}");
    }
}

fn serve(app: AppHandle, clients: Clients, port: u16) {
    let listener = match TcpListener::bind(("127.0.0.1", port)) {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("[dev-bridge] cannot bind 127.0.0.1:{port}: {error}");
            return;
        }
    };

    eprintln!("[dev-bridge] listening on http://127.0.0.1:{port}");

    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let app = app.clone();
        let clients = clients.clone();
        std::thread::spawn(move || {
            if let Err(error) = handle_connection(stream, app, clients) {
                eprintln!("[dev-bridge] connection error: {error}");
            }
        });
    }
}

fn forward_events(app: &AppHandle, clients: Clients) {
    for name in FORWARDED_EVENTS {
        let clients = clients.clone();
        app.listen_any(*name, move |event| {
            broadcast(&clients, event_frame(name, event.payload()));
        });
    }
}

fn event_frame(name: &str, payload: &str) -> String {
    let payload: Value = serde_json::from_str(payload).unwrap_or_else(|_| Value::from(payload));
    format!(
        "data: {}\n\n",
        json!({ "kind": "event", "event": name, "payload": payload })
    )
}

fn broadcast(clients: &Clients, frame: String) {
    let Ok(mut clients) = clients.lock() else {
        return;
    };
    clients.retain(|_, sender| sender.send(frame.clone()).is_ok());
}

fn handle_connection(stream: TcpStream, app: AppHandle, clients: Clients) -> std::io::Result<()> {
    stream.set_nodelay(true).ok();

    let mut reader = BufReader::new(stream.try_clone()?);
    let Some(head) = read_request_head(&mut reader)? else {
        return Ok(());
    };

    let mut stream = stream;
    let route = head.target.split('?').next().unwrap_or_default();

    match (head.method.as_str(), route) {
        ("OPTIONS", _) => write_response(&mut stream, 204, "text/plain", &[]),
        ("GET", "/health") => write_json(
            &mut stream,
            json!({ "ok": true, "version": env!("CARGO_PKG_VERSION") }),
        ),
        ("GET", "/events") => serve_events(stream, clients),
        ("POST", "/rpc") => {
            let body = read_body(&mut reader, &head)?;
            let response = match parse_rpc(&body) {
                Ok((cmd, args)) => match dispatch(&app, &cmd, &args) {
                    Ok(data) => json!({ "ok": true, "data": data }),
                    Err(error) => json!({ "ok": false, "error": error }),
                },
                Err(error) => json!({ "ok": false, "error": error }),
            };
            write_json(&mut stream, response)
        }
        ("POST", "/stream") => {
            let body = read_body(&mut reader, &head)?;
            serve_stream(stream, &body)
        }
        _ => write_response(&mut stream, 404, "application/json", b"{\"ok\":false}"),
    }
}

fn serve_events(mut stream: TcpStream, clients: Clients) -> std::io::Result<()> {
    let (sender, receiver) = mpsc::channel::<String>();
    let client_id = next_client_id();

    if let Ok(mut clients) = clients.lock() {
        clients.insert(client_id, sender);
    }

    stream.write_all(
        b"HTTP/1.1 200 OK\r\n\
          Content-Type: text/event-stream\r\n\
          Cache-Control: no-cache\r\n\
          Connection: keep-alive\r\n\
          Access-Control-Allow-Origin: *\r\n\
          Access-Control-Allow-Headers: *\r\n\
          Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
          \r\n",
    )?;
    stream.flush()?;

    loop {
        match receiver.recv_timeout(Duration::from_secs(15)) {
            Ok(frame) => {
                stream.write_all(frame.as_bytes())?;
                stream.flush()?;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                stream.write_all(b": ping\n\n")?;
                stream.flush()?;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    if let Ok(mut clients) = clients.lock() {
        clients.remove(&client_id);
    }

    Ok(())
}

/// Streaming RPC: the only streaming command sends `onChunk` messages as they are
/// produced. Writing them on the same connection as the final status keeps
/// channel messages ordered before the `invoke` promise settles.
fn serve_stream(mut stream: TcpStream, body: &[u8]) -> std::io::Result<()> {
    let session = parse_rpc(body);
    let writer = Arc::new(Mutex::new(stream.try_clone()?));

    stream.write_all(
        b"HTTP/1.1 200 OK\r\n\
          Content-Type: application/x-ndjson\r\n\
          Cache-Control: no-store\r\n\
          Connection: close\r\n\
          Access-Control-Allow-Origin: *\r\n\
          Access-Control-Allow-Headers: *\r\n\
          Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
          \r\n",
    )?;
    stream.flush()?;

    let result = match session {
        Ok((cmd, args)) if cmd == "stream_session_messages" => {
            stream_session_messages(&writer, &args).map(|_| Value::Null)
        }
        Ok((cmd, _)) => Err(format!(
            "command `{cmd}` is not a streaming command; use /rpc"
        )),
        Err(error) => Err(error),
    };

    let trailer = match result {
        Ok(data) => json!({ "ok": true, "data": data }),
        Err(error) => json!({ "ok": false, "error": error }),
    };
    stream.write_all(format!("{trailer}\n").as_bytes())?;
    stream.flush()
}

fn stream_session_messages(writer: &Arc<Mutex<TcpStream>>, args: &Value) -> Result<(), String> {
    let provider_id = arg::<String>(args, "providerId")?;
    let source_path = arg::<String>(args, "sourcePath")?;
    let channel_id = channel_id_from_arg(args, "onChunk")
        .ok_or_else(|| "missing channel argument `onChunk`".to_string())?;
    let channel = channel_writer(writer.clone(), channel_id);

    run(commands::stream_session_messages(
        provider_id,
        source_path,
        channel,
    ))?;
    Ok(())
}

fn channel_writer(writer: Arc<Mutex<TcpStream>>, channel_id: u32) -> Channel {
    Channel::new(move |body: InvokeResponseBody| {
        let message = match body {
            InvokeResponseBody::Json(json) => {
                serde_json::from_str::<Value>(&json).unwrap_or_else(|_| Value::String(json))
            }
            InvokeResponseBody::Raw(bytes) => Value::String(BASE64.encode(bytes)),
        };
        let frame = format!(
            "{}\n",
            json!({ "kind": "channel", "channel": channel_id, "message": message })
        );
        if let Ok(mut writer) = writer.lock() {
            let _ = writer.write_all(frame.as_bytes());
            let _ = writer.flush();
        }
        Ok(())
    })
}

fn parse_rpc(body: &[u8]) -> Result<(String, Value), String> {
    let request: Value =
        serde_json::from_slice(body).map_err(|error| format!("invalid bridge request: {error}"))?;
    let cmd = request
        .get("cmd")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing command name".to_string())?
        .to_string();
    let args = request.get("args").cloned().unwrap_or(Value::Null);
    let args = if args.is_null() { json!({}) } else { args };
    Ok((cmd, args))
}

fn read_body(reader: &mut impl BufRead, head: &RequestHead) -> std::io::Result<Vec<u8>> {
    let length = head
        .headers
        .get("content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0);

    let mut body = vec![0; length];
    if length > 0 {
        reader.read_exact(&mut body)?;
    }
    Ok(body)
}

struct RequestHead {
    method: String,
    target: String,
    headers: HashMap<String, String>,
}

fn read_request_head(reader: &mut impl BufRead) -> std::io::Result<Option<RequestHead>> {
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Ok(None);
        }
        if !line.trim().is_empty() {
            break;
        }
    }

    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let target = parts.next().unwrap_or_default().to_string();

    let mut headers = HashMap::new();
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 {
            break;
        }
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }

    Ok(Some(RequestHead {
        method,
        target,
        headers,
    }))
}

fn write_json(stream: &mut TcpStream, body: Value) -> std::io::Result<()> {
    write_response(stream, 200, "application/json", body.to_string().as_bytes())
}

fn write_response(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "OK",
    };

    write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Headers: *\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         \r\n",
        body.len()
    )?;
    stream.write_all(body)?;
    stream.flush()
}

fn next_client_id() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn arg<T: DeserializeOwned>(args: &Value, key: &str) -> Result<T, String> {
    let value = args
        .get(key)
        .ok_or_else(|| format!("missing argument `{key}`"))?;
    serde_json::from_value(value.clone())
        .map_err(|error| format!("invalid argument `{key}`: {error}"))
}

fn opt_arg<T: DeserializeOwned>(args: &Value, key: &str) -> Result<Option<T>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => serde_json::from_value(value.clone())
            .map(Some)
            .map_err(|error| format!("invalid argument `{key}`: {error}")),
    }
}

fn channel_id_from_arg(args: &Value, key: &str) -> Option<u32> {
    args.get(key)?
        .as_str()?
        .strip_prefix("__CHANNEL__:")?
        .parse()
        .ok()
}

fn run<T, E>(future: impl std::future::Future<Output = Result<T, E>>) -> Result<T, E> {
    tauri::async_runtime::block_on(future)
}

fn to_value<T: Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

fn bytes_value(bytes: Vec<u8>) -> Value {
    json!({ "__bytes__": BASE64.encode(bytes) })
}

fn invoke_response_value(body: InvokeResponseBody) -> Result<Value, String> {
    match body {
        InvokeResponseBody::Json(json) => {
            serde_json::from_str(&json).map_err(|error| format!("invalid JSON response: {error}"))
        }
        InvokeResponseBody::Raw(bytes) => Ok(bytes_value(bytes)),
    }
}

fn dispatch(app: &AppHandle, cmd: &str, args: &Value) -> Result<Value, String> {
    match cmd {
        "list_sessions" => to_value(run(commands::list_sessions(opt_arg(args, "providerIds")?))?),
        "sync_session_index" => to_value(run(commands::sync_session_index(
            app.clone(),
            opt_arg(args, "providerIds")?,
        ))?),
        "cancel_session_content_search" => {
            commands::cancel_session_content_search(arg::<String>(args, "requestId")?);
            Ok(Value::Null)
        }
        "search_session_content" => to_value(run(commands::search_session_content(
            arg(args, "query")?,
            opt_arg(args, "providerIds")?,
            opt_arg(args, "limit")?,
            opt_arg(args, "requestId")?,
        ))?),
        "clear_session_index" => to_value(run(commands::clear_session_index())?),
        "get_session_messages" => {
            let body = run(commands::get_session_messages(
                arg(args, "providerId")?,
                arg(args, "sourcePath")?,
            ))?;
            invoke_response_value(body)
        }
        "get_session_block_content" => to_value(run(commands::get_session_block_content(
            arg(args, "providerId")?,
            arg(args, "sourcePath")?,
            arg::<ContentRef>(args, "contentRef")?,
            opt_arg(args, "offset")?,
            opt_arg(args, "limit")?,
        ))?),
        "get_session_image" => {
            let response = run(commands::get_session_image(
                arg(args, "providerId")?,
                arg(args, "sourcePath")?,
                arg::<ImageRef>(args, "image")?,
            ))?;
            invoke_response_value(response.body().map_err(|error| error.to_string())?)
        }
        "reveal_session_path" => to_value(run(commands::reveal_session_path(
            app.clone(),
            arg(args, "path")?,
        ))?),
        "delete_session" => to_value(run(commands::delete_session(
            arg(args, "providerId")?,
            arg(args, "sessionId")?,
            arg(args, "sourcePath")?,
        ))?),
        "delete_sessions" => to_value(run(commands::delete_sessions(arg(args, "items")?))?),
        "export_session_markdown" => to_value(run(commands::export_session_markdown(
            app.clone(),
            arg(args, "defaultName")?,
            arg(args, "content")?,
        ))?),
        "begin_session_export" => to_value(run(commands::begin_session_export(
            app.clone(),
            arg(args, "defaultName")?,
            arg(args, "title")?,
        ))?),
        "write_session_export" => to_value(run(commands::write_session_export(
            app.clone(),
            arg(args, "id")?,
            arg(args, "fileName")?,
            arg(args, "content")?,
        ))?),
        "finish_session_export" => to_value(commands::finish_session_export(
            app.clone(),
            arg(args, "id")?,
        )?),
        "open_external_url" => to_value(run(commands::open_external_url(
            app.clone(),
            arg(args, "url")?,
        ))?),
        "open_local_path" => {
            match run(commands::open_local_path(
                app.clone(),
                arg(args, "path")?,
                opt_arg(args, "baseDir")?,
            )) {
                Ok(path) => Ok(json!(path)),
                Err(error) => Err(serde_json::to_string(&error).unwrap_or_default()),
            }
        }
        "read_local_image" => {
            match run(commands::read_local_image(
                arg(args, "path")?,
                opt_arg(args, "baseDir")?,
            )) {
                Ok(payload) => to_value(payload),
                Err(error) => Err(serde_json::to_string(&error).unwrap_or_default()),
            }
        }
        "get_session2md_settings" => to_value(commands::get_session2md_settings()?),
        "save_session2md_settings" => to_value(commands::save_session2md_settings(arg::<
            Session2mdSettings,
        >(
            args, "settings",
        )?)?),
        "check_app_update" => to_value(run(commands::check_app_update(app.clone()))?),
        // The bridge is used from a browser tab; there is no native window to reveal.
        "show_main_window" => Ok(Value::Null),

        "plugin:app|version" => Ok(json!(env!("CARGO_PKG_VERSION"))),
        "plugin:path|join" => {
            let paths = arg::<Vec<String>>(args, "paths")?;
            let mut joined = std::path::PathBuf::new();
            for path in paths {
                joined.push(path);
            }
            Ok(json!(joined.to_string_lossy()))
        }
        "plugin:path|resolve_directory" => {
            let directory = arg::<u32>(args, "directory")?;
            Ok(json!(resolve_directory(app, directory)?))
        }
        "plugin:dialog|open" => {
            let options = args.get("options").cloned().unwrap_or_else(|| json!({}));
            open_dialog(app, &options)
        }
        "plugin:log|log" => Ok(Value::Null),
        "plugin:event|listen" | "plugin:event|unlisten" | "plugin:event|emit" => Ok(Value::Null),

        other => Err(format!(
            "command `{other}` is not available in the browser dev bridge"
        )),
    }
}

/// Subset of `tauri::path::BaseDirectory` the renderer may ask for.
fn resolve_directory(app: &AppHandle, directory: u32) -> Result<String, String> {
    let path = match directory {
        10 => app.path().home_dir(),
        3 => app.path().config_dir(),
        4 => app.path().data_dir(),
        18 => app.path().app_data_dir(),
        20 => app.path().app_cache_dir(),
        21 => app.path().app_log_dir(),
        other => return Err(format!("unsupported base directory {other}")),
    };
    path.map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| error.to_string())
}

fn open_dialog(app: &AppHandle, options: &Value) -> Result<Value, String> {
    use tauri_plugin_dialog::DialogExt;

    let directory = options
        .get("directory")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let multiple = options
        .get("multiple")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let mut builder = app.dialog().file();
    if let Some(title) = options.get("title").and_then(Value::as_str) {
        builder = builder.set_title(title);
    }
    if let Some(path) = options.get("defaultPath").and_then(Value::as_str) {
        builder = builder.set_directory(path);
    }
    if let Some(filters) = options.get("filters").and_then(Value::as_array) {
        for filter in filters {
            let name = filter
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Files")
                .to_string();
            let extensions = filter
                .get("extensions")
                .and_then(Value::as_array)
                .map(|values| {
                    values
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let refs = extensions.iter().map(String::as_str).collect::<Vec<_>>();
            builder = builder.add_filter(name, &refs);
        }
    }

    let picked = if directory {
        if multiple {
            builder.blocking_pick_folders()
        } else {
            builder.blocking_pick_folder().map(|path| vec![path])
        }
    } else if multiple {
        builder.blocking_pick_files()
    } else {
        builder.blocking_pick_file().map(|path| vec![path])
    };

    let Some(picked) = picked else {
        return Ok(Value::Null);
    };

    let mut paths = Vec::with_capacity(picked.len());
    for path in picked {
        paths.push(path.into_path().map_err(|error| error.to_string())?);
    }

    if multiple {
        Ok(json!(paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect::<Vec<_>>()))
    } else {
        Ok(paths
            .first()
            .map(|path| json!(path.to_string_lossy()))
            .unwrap_or(Value::Null))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_request_head_with_headers() {
        let raw = b"POST /rpc HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}";
        let mut reader = BufReader::new(std::io::Cursor::new(raw.as_slice()));
        let head = read_request_head(&mut reader).unwrap().unwrap();
        assert_eq!(head.method, "POST");
        assert_eq!(head.target, "/rpc");
        assert_eq!(
            head.headers.get("content-length").map(String::as_str),
            Some("2")
        );
        assert_eq!(read_body(&mut reader, &head).unwrap(), b"{}");
    }

    #[test]
    fn reads_channel_id_from_ipc_payload() {
        let args = json!({ "onChunk": "__CHANNEL__:42" });
        assert_eq!(channel_id_from_arg(&args, "onChunk"), Some(42));
        assert_eq!(channel_id_from_arg(&json!({}), "onChunk"), None);
        assert_eq!(
            channel_id_from_arg(&json!({ "onChunk": "nope" }), "onChunk"),
            None
        );
    }

    #[test]
    fn optional_arguments_tolerate_missing_and_null() {
        let args = json!({ "query": "hi", "limit": null });
        assert_eq!(arg::<String>(&args, "query").unwrap(), "hi");
        assert_eq!(opt_arg::<usize>(&args, "limit").unwrap(), None);
        assert_eq!(opt_arg::<usize>(&args, "offset").unwrap(), None);
    }

    #[test]
    fn builds_event_frames_for_json_and_text_payloads() {
        let json_frame = event_frame("session-index-status", r#"{"running":true}"#);
        assert!(json_frame.starts_with("data: {\"kind\":\"event\""));
        assert!(json_frame.ends_with("\n\n"));

        let text_frame = event_frame("x", "plain");
        assert!(text_frame.contains("\"payload\":\"plain\""));
    }

    #[test]
    fn rejects_unknown_rpc_commands() {
        let request = json!({ "cmd": "nope" });
        let bytes = serde_json::to_vec(&request).unwrap();
        let (cmd, args) = parse_rpc(&bytes).unwrap();
        assert_eq!(cmd, "nope");
        assert_eq!(args, json!({}));
        assert!(parse_rpc(b"not-json").is_err());
    }
}

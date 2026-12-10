/**
 * Browser-side Tauri IPC shim for the development bridge.
 *
 * `pnpm dev:web` runs the renderer in a regular browser, where Tauri's injected
 * `window.__TAURI_INTERNALS__` does not exist. This module installs a compatible
 * internals object backed by the Rust dev bridge (`cargo run --features
 * dev-bridge`), so the app code (`invoke`, `listen`, `Channel`) works unmodified.
 *
 * Only imported from `main.tsx` when `__TAURI_BRIDGE__` is true, which
 * `vite.config.ts` sets for `--mode bridge` (i.e. `pnpm dev:web`) and never for
 * production builds or the Tauri webview.
 */

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

const BRIDGE_URL =
  (import.meta.env.VITE_TAURI_BRIDGE_URL as string | undefined) ??
  "http://127.0.0.1:32123";

interface TauriInternals {
  unregisterCallback: (id: number) => void;
  runCallback?: (id: number, data: unknown) => void;
}

interface BridgeEventFrame {
  kind: "event";
  event: string;
  payload: unknown;
}

interface BridgeChannelFrame {
  kind: "channel";
  channel: number;
  message: unknown;
}

interface RpcSuccess {
  ok: true;
  data: unknown;
}

interface RpcFailure {
  ok: false;
  error: unknown;
}

type RpcResponse = RpcSuccess | RpcFailure;
type BridgeFrame = BridgeEventFrame | BridgeChannelFrame;

interface EventListener {
  event: string;
  handlerId: number;
}

/** Event listeners registered by the renderer, keyed by the id we hand back. */
const listeners = new Map<number, EventListener>();
/** Next channel message index per JS channel callback id. */
const channelIndexes = new Map<number, number>();
let nextEventId = 1;

function internals(): TauriInternals {
  return (window as unknown as { __TAURI_INTERNALS__: TauriInternals })
    .__TAURI_INTERNALS__;
}

function runCallback(id: number, data: unknown): void {
  internals().runCallback?.(id, data);
}

function toError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (typeof error === "string") return new Error(error);
  try {
    return new Error(JSON.stringify(error));
  } catch {
    return new Error(String(error));
  }
}

function decodeBase64(value: string): ArrayBuffer {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

/** `get_session_image` answers with `{ __bytes__: base64 }`; everything else is JSON. */
function decodePayload(data: unknown): unknown {
  if (
    typeof data === "object" &&
    data !== null &&
    "__bytes__" in data &&
    typeof (data as { __bytes__: unknown }).__bytes__ === "string"
  ) {
    return decodeBase64((data as { __bytes__: string }).__bytes__);
  }
  return data;
}

function channelIdFromArg(
  args: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = args[key];
  if (typeof value !== "string") return undefined;
  const match = /^__CHANNEL__:(\d+)$/.exec(value);
  return match ? Number(match[1]) : undefined;
}

function deliverChannel(frame: BridgeChannelFrame): void {
  const index = channelIndexes.get(frame.channel) ?? 0;
  channelIndexes.set(frame.channel, index + 1);
  runCallback(frame.channel, { index, message: frame.message });
}

/** Mirror Tauri's end-of-channel packet so `Channel` cleans up its callback. */
function endChannel(channelId: number): void {
  const index = channelIndexes.get(channelId) ?? 0;
  channelIndexes.delete(channelId);
  runCallback(channelId, { index, end: true });
}

function deliverEvent(frame: BridgeEventFrame): void {
  for (const [eventId, listener] of listeners) {
    if (listener.event !== frame.event) continue;
    runCallback(listener.handlerId, {
      event: frame.event,
      id: eventId,
      payload: frame.payload,
    });
  }
}

async function rpc(
  cmd: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetch(`${BRIDGE_URL}/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cmd, args }),
  });

  const payload = (await response.json()) as RpcResponse;
  if (!payload.ok) throw toError(payload.error);
  return decodePayload(payload.data);
}

/**
 * Streaming invokes read their channel messages from the same response body, so
 * the last chunk is always delivered before the promise settles.
 */
async function streamSessionMessages(
  args: Record<string, unknown>,
): Promise<void> {
  const channelId = channelIdFromArg(args, "onChunk");
  if (channelId === undefined) {
    throw new Error("stream_session_messages requires an onChunk channel");
  }

  const response = await fetch(`${BRIDGE_URL}/stream`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cmd: "stream_session_messages", args }),
  });
  if (!response.ok || !response.body) {
    throw new Error(`bridge stream failed with status ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let outcome: RpcResponse | null = null;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) continue;

      const frame = JSON.parse(line) as BridgeFrame | RpcResponse;
      if ("kind" in frame) {
        if (frame.kind === "channel") deliverChannel(frame);
      } else {
        outcome = frame;
      }
    }
  }

  endChannel(channelId);
  if (outcome && !outcome.ok) throw toError(outcome.error);
}

function handleInvoke(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<unknown> | unknown {
  switch (cmd) {
    // Event plumbing is renderer-local: Rust publishes every app event over SSE
    // and the listener registry below routes it to the right callback.
    case "plugin:event|listen": {
      const handlerId = Number(args?.handler);
      const event = String(args?.event ?? "");
      const eventId = nextEventId++;
      listeners.set(eventId, { event, handlerId });
      return eventId;
    }
    case "plugin:event|unlisten": {
      const eventId = Number(args?.eventId);
      const listener = listeners.get(eventId);
      if (listener) {
        listeners.delete(eventId);
        internals().unregisterCallback(listener.handlerId);
      }
      return null;
    }
    case "stream_session_messages":
      return streamSessionMessages(args ?? {});
    default:
      return rpc(cmd, args ?? {});
  }
}

export function installDevBridge(): void {
  if ("__TAURI_INTERNALS__" in window) return;

  mockWindows("main");
  // `isTauri()` reads this flag; the app uses it to gate desktop-only behavior.
  (globalThis as { isTauri?: boolean }).isTauri = true;
  mockIPC((cmd, args) =>
    handleInvoke(cmd, args as Record<string, unknown> | undefined),
  );

  const events = new EventSource(`${BRIDGE_URL}/events`);
  events.onmessage = (message) => {
    try {
      const frame = JSON.parse(message.data) as BridgeFrame;
      if (frame.kind === "event") deliverEvent(frame);
      else deliverChannel(frame);
    } catch (error) {
      console.warn("[dev-bridge] discarded an unreadable event frame", error);
    }
  };

  console.info(`[dev-bridge] renderer connected to ${BRIDGE_URL}`);
}

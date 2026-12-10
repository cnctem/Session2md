import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { installDevBridge } from "@/dev/bridge";

interface FakeFrame {
  data: string;
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((message: FakeFrame) => void) | null = null;
  readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  emit(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

type Internals = {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback: (callback: (data: unknown) => void) => number;
};

const internals = () =>
  (window as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;

const rpcBodies: unknown[] = [];
let rpcPayload: unknown = { ok: true, data: [] };
let streamLines: unknown[] = [];

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.endsWith("/stream")) {
    rpcBodies.push(JSON.parse(String(init?.body)));
    const encoder = new TextEncoder();
    const chunks = streamLines.map((line) =>
      encoder.encode(`${JSON.stringify(line)}\n`),
    );
    let index = 0;
    return {
      ok: true,
      body: {
        getReader: () => ({
          read: async () => {
            if (index >= chunks.length) return { done: true, value: undefined };
            const value = chunks[index];
            index += 1;
            return { done: false, value };
          },
        }),
      },
    } as unknown as Response;
  }

  rpcBodies.push(JSON.parse(String(init?.body)));
  return {
    ok: true,
    json: async () => rpcPayload,
  } as unknown as Response;
});

beforeAll(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
  installDevBridge();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  fetchMock.mockClear();
  rpcBodies.length = 0;
  streamLines = [];
  rpcPayload = { ok: true, data: [] };
});

describe("dev bridge shim", () => {
  it("forwards invokes to /rpc and unwraps the payload", async () => {
    rpcPayload = { ok: true, data: [{ providerId: "codex" }] };

    const result = await internals().invoke("list_sessions", {});

    expect(result).toEqual([{ providerId: "codex" }]);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:32123/rpc",
      expect.objectContaining({ method: "POST" }),
    );
    expect(rpcBodies[0]).toEqual({ cmd: "list_sessions", args: {} });
  });

  it("decodes image bytes into an ArrayBuffer", async () => {
    rpcPayload = { ok: true, data: { __bytes__: btoa("abc") } };

    const result = await internals().invoke("get_session_image", {
      providerId: "codex",
      sourcePath: "/tmp/session.jsonl",
      image: {},
    });

    expect(result).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(result as ArrayBuffer)).toBe("abc");
  });

  it("surfaces bridge errors as rejected invokes", async () => {
    rpcPayload = { ok: false, error: "boom" };

    await expect(internals().invoke("delete_session", {})).rejects.toThrow(
      "boom",
    );
  });

  it("delivers SSE events to registered listeners", async () => {
    const received: unknown[] = [];
    const handlerId = internals().transformCallback((data) =>
      received.push(data),
    );
    const eventId = await internals().invoke("plugin:event|listen", {
      event: "session-index-status",
      handler: handlerId,
      target: { kind: "Any" },
    });

    FakeEventSource.instances[0].emit({
      kind: "event",
      event: "session-index-status",
      payload: { running: true, processed: 2, total: 4 },
    });

    expect(received).toEqual([
      {
        event: "session-index-status",
        id: eventId,
        payload: { running: true, processed: 2, total: 4 },
      },
    ]);
  });

  it("streams channel messages in order and ends the channel", async () => {
    const messages: unknown[] = [];
    const handlerId = internals().transformCallback((data) =>
      messages.push(data),
    );
    streamLines = [
      {
        kind: "channel",
        channel: handlerId,
        message: { type: "header", total: 2 },
      },
      {
        kind: "channel",
        channel: handlerId,
        message: { type: "messages", start: 0 },
      },
      { ok: true, data: null },
    ];

    await internals().invoke("stream_session_messages", {
      providerId: "codex",
      sourcePath: "/tmp/session.jsonl",
      onChunk: `__CHANNEL__:${handlerId}`,
    });

    expect(messages).toEqual([
      { index: 0, message: { type: "header", total: 2 } },
      { index: 1, message: { type: "messages", start: 0 } },
      { index: 2, end: true },
    ]);
    expect(rpcBodies[0]).toMatchObject({ cmd: "stream_session_messages" });
  });
});

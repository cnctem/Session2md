import { http, HttpResponse } from "msw";
import {
  deleteSession,
  getSession2mdSettings,
  getSessionMessages,
  listSessions,
  saveSession2mdSettings,
  searchSessionContent,
  sessionIndexStatus,
} from "./state";

const TAURI_ENDPOINT = "http://tauri.local";

const withJson = async <T>(request: Request): Promise<T> => {
  try {
    const body = await request.text();
    if (!body) return {} as T;
    return JSON.parse(body) as T;
  } catch {
    return {} as T;
  }
};

const success = <T>(payload: T) => HttpResponse.json(payload as any);

export const handlers = [
  http.post(`${TAURI_ENDPOINT}/list_sessions`, async ({ request }) => {
    const { providerIds } = await withJson<{ providerIds?: string[] }>(
      request,
    );
    return success(listSessions(providerIds));
  }),

  http.post(`${TAURI_ENDPOINT}/get_session2md_settings`, () =>
    success(getSession2mdSettings()),
  ),

  http.post(
    `${TAURI_ENDPOINT}/save_session2md_settings`,
    async ({ request }) => {
      const { settings } = await withJson<{
        settings: Parameters<typeof saveSession2mdSettings>[0];
      }>(request);
      return success(saveSession2mdSettings(settings));
    },
  ),

  http.post(`${TAURI_ENDPOINT}/get_session_messages`, async ({ request }) => {
    const { providerId, sourcePath } = await withJson<{
      providerId: string;
      sourcePath: string;
    }>(request);
    return success(getSessionMessages(providerId, sourcePath));
  }),

  http.post(`${TAURI_ENDPOINT}/stream_session_messages`, () => success(null)),

  http.post(`${TAURI_ENDPOINT}/sync_session_index`, () =>
    success(sessionIndexStatus()),
  ),

  http.post(`${TAURI_ENDPOINT}/cancel_session_content_search`, () =>
    success(null),
  ),

  http.post(
    `${TAURI_ENDPOINT}/search_session_content`,
    async ({ request }) => {
      const { query, providerIds } = await withJson<{
        query?: string;
        providerIds?: string[];
      }>(request);
      return success(searchSessionContent(query ?? "", providerIds));
    },
  ),

  http.post(`${TAURI_ENDPOINT}/clear_session_index`, () => success(true)),

  http.post(`${TAURI_ENDPOINT}/get_session_block_content`, () =>
    success({ text: "", totalLen: 0, truncated: false }),
  ),

  http.post(`${TAURI_ENDPOINT}/get_session_image`, () =>
    new HttpResponse(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
      headers: { "Content-Type": "application/octet-stream" },
    }),
  ),

  http.post(`${TAURI_ENDPOINT}/export_session_markdown`, () =>
    success("/tmp/session.md"),
  ),

  http.post(`${TAURI_ENDPOINT}/reveal_session_path`, () => success(true)),

  http.post(`${TAURI_ENDPOINT}/open_external_url`, () => success(true)),

  http.post(`${TAURI_ENDPOINT}/open_local_path`, async ({ request }) => {
    const { path } = await withJson<{ path: string }>(request);
    return success(path);
  }),

  http.post(`${TAURI_ENDPOINT}/read_local_image`, async ({ request }) => {
    const { path } = await withJson<{ path: string }>(request);
    return success({
      path,
      mime: "image/png",
      dataUrl:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    });
  }),

  http.post(`${TAURI_ENDPOINT}/delete_session`, async ({ request }) => {
    const { providerId, sessionId, sourcePath } = await withJson<{
      providerId: string;
      sessionId: string;
      sourcePath: string;
    }>(request);
    return success(deleteSession(providerId, sessionId, sourcePath));
  }),

  http.post(`${TAURI_ENDPOINT}/delete_sessions`, async ({ request }) => {
    const { items = [] } = await withJson<{
      items?: { providerId: string; sessionId: string; sourcePath: string }[];
    }>(request);
    return success(
      items.map((item) => ({
        ...item,
        success: deleteSession(
          item.providerId,
          item.sessionId,
          item.sourcePath,
        ),
      })),
    );
  }),
];
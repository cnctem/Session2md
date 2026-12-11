import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initReactI18next } from "react-i18next";
import i18n from "i18next";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import zh from "@/i18n/locales/zh.json";
import { SessionManagerPage } from "@/components/sessions/SessionManagerPage";
import { sessionsApi } from "@/lib/api";
import { session2mdSettingsApi } from "@/lib/api/session2mdSettings";
import {
  SESSION_DIRECTORY_IDS,
  type SessionProviderId,
} from "@/lib/sessionProviders";
import { SESSION_APP_IDS } from "@/components/sessions/utils";
import type { SessionMessage, SessionMeta } from "@/types";

// jsdom has no layout; render every virtual row.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 40,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 40,
      })),
    measureElement: () => undefined,
    scrollToIndex: () => undefined,
  }),
}));

const SESSION: SessionMeta = {
  providerId: "claude",
  sessionId: "session-1",
  title: "Runtime contract",
  projectDir: "/Users/me/project",
  createdAt: 1_700_000_000_000,
  lastActiveAt: 1_700_000_100_000,
  sourcePath: "/tmp/project/session-1.jsonl",
  canDelete: true,
};

const CODEX_SESSION: SessionMeta = {
  ...SESSION,
  providerId: "codex",
  sessionId: "session-2",
  title: "Codex contract",
  sourcePath: "/tmp/project/session-2.jsonl",
};

const OTHER_PROJECT_SESSION: SessionMeta = {
  ...SESSION,
  sessionId: "session-3",
  title: "Other project session",
  projectDir: "/Users/me/other",
  sourcePath: "/tmp/other/session-3.jsonl",
};

const settingsSnapshot = (hiddenProviders: SessionProviderId[]) => ({
  directoryOverrides: {},
  hiddenProviders,
  autoCheckUpdates: null,
  sessionContentSearchEnabled: false,
  resolvedDirectories: Object.fromEntries(
    SESSION_DIRECTORY_IDS.map((id) => [id, `/home/mock/${id}`]),
  ) as Record<(typeof SESSION_DIRECTORY_IDS)[number], string>,
});

const MESSAGES: SessionMessage[] = [
  {
    role: "user",
    id: "u1",
    turnId: "t1",
    ts: 1_700_000_000_000,
    blocks: [{ type: "text", text: "hello from the session" }],
  },
  {
    role: "assistant",
    id: "a1",
    turnId: "t1",
    ts: 1_700_000_001_000,
    blocks: [{ type: "text", text: "hello back" }],
  },
];

const CODEX_MESSAGES: SessionMessage[] = [
  {
    role: "user",
    id: "cu1",
    turnId: "t1",
    ts: 1_700_000_000_000,
    blocks: [{ type: "text", text: "codex question" }],
  },
  {
    role: "assistant",
    id: "ca1",
    turnId: "t1",
    ts: 1_700_000_001_000,
    blocks: [{ type: "text", text: "codex answer" }],
  },
];

const renderPage = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SessionManagerPage />
    </QueryClientProvider>,
  );
};

/** 模拟视口是否窄于阅读器隐藏「对话目录」的 lg 断点。 */
const stubViewport = (compact: boolean) => {
  const query = {
    matches: compact,
    media: "(max-width: 1023.98px)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
    onchange: null,
  } as unknown as MediaQueryList;
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => query),
  );
  return query;
};

/** 用顶栏的分组方式下拉切到「按项目」/「按时间」。 */
const switchGroupMode = async (
  user: ReturnType<typeof userEvent.setup>,
  label: string,
) => {
  await user.click(screen.getByRole("combobox", { name: "会话分组" }));
  await user.click(await screen.findByRole("option", { name: label }));
};

describe("SessionManagerPage", () => {
  beforeAll(async () => {
    if (!i18n.isInitialized) {
      await i18n.use(initReactI18next).init({
        lng: "zh",
        fallbackLng: "zh",
        resources: { zh: { translation: zh } },
        interpolation: { escapeValue: false },
      });
    } else {
      i18n.addResourceBundle("zh", "translation", zh, true, true);
      await i18n.changeLanguage("zh");
    }
  });

  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(sessionsApi, "list").mockResolvedValue([SESSION]);
    vi.spyOn(session2mdSettingsApi, "get").mockResolvedValue(
      settingsSnapshot([]),
    );
    vi.spyOn(sessionsApi, "syncContentIndex").mockResolvedValue({
      running: false,
      processed: 1,
      total: 1,
    });
    vi.spyOn(sessionsApi, "streamMessages").mockImplementation(
      async (_providerId, _sourcePath, onChunk) => {
        onChunk({
          type: "header",
          total: MESSAGES.length,
          turns: [],
          cached: false,
          parseMs: 0,
        });
        onChunk({ type: "messages", start: 0, messages: MESSAGES });
        onChunk({ type: "done", payloadBytes: 128 });
      },
    );
    vi.spyOn(sessionsApi, "exportMarkdown").mockResolvedValue(
      "/tmp/Runtime contract.md",
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens a session, renders its transcript, and exports Markdown", async () => {
    const user = userEvent.setup();
    renderPage();

    const row = await screen.findByText("Runtime contract");
    await user.click(row);

    expect(
      (await screen.findAllByText("hello from the session")).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("hello back").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: /Markdown/ }));
    expect(await screen.findByText("导出会话")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "导出" }));

    await waitFor(() => expect(sessionsApi.exportMarkdown).toHaveBeenCalled());
    const [name, markdown] = vi.mocked(sessionsApi.exportMarkdown).mock
      .calls[0];
    expect(name).toBe("Runtime contract.md");
    expect(markdown).toContain("## User");
    expect(markdown).toContain("hello from the session");
    expect(markdown).toContain("## Assistant");
  });

  it("starts every newly opened session at the top of its transcript", async () => {
    vi.mocked(sessionsApi.list).mockResolvedValue([SESSION, CODEX_SESSION]);
    vi.mocked(sessionsApi.streamMessages).mockImplementation(
      async (_providerId, sourcePath, onChunk) => {
        const messages = sourcePath.includes("session-2")
          ? CODEX_MESSAGES
          : MESSAGES;
        onChunk({
          type: "header",
          total: messages.length,
          turns: [],
          cached: false,
          parseMs: 0,
        });
        onChunk({ type: "messages", start: 0, messages });
        onChunk({ type: "done", payloadBytes: 128 });
      },
    );

    const user = userEvent.setup();
    renderPage();

    // 两个会话都先读一遍：之后切换时正文直接来自查询缓存
    await user.click(await screen.findByText("Runtime contract"));
    await screen.findAllByText("hello from the session");
    await user.click(screen.getAllByText("Codex contract")[0]);
    await screen.findAllByText("codex question");

    // 回到已读会话，把正文滚到中间
    await user.click(screen.getAllByText("Runtime contract")[0]);
    await screen.findAllByText("hello from the session");
    const scrolled = screen.getByRole("region", { name: "对话内容" });
    scrolled.scrollTop = 480;

    // 再打开另一个会话：正文应从顶部开始，而不是继承上一个会话的滚动位置
    await user.click(screen.getAllByText("Codex contract")[0]);
    await screen.findAllByText("codex answer");
    const fresh = screen.getByRole("region", { name: "对话内容" });
    expect(fresh).not.toBe(scrolled);
    expect(fresh.scrollTop).toBe(0);
  });

  it("warms the content index only after the session list resolves", async () => {
    vi.mocked(session2mdSettingsApi.get).mockResolvedValue({
      ...settingsSnapshot([]),
      sessionContentSearchEnabled: true,
    });
    let resolveList!: (sessions: SessionMeta[]) => void;
    vi.mocked(sessionsApi.list).mockReturnValue(
      new Promise<SessionMeta[]>((resolve) => {
        resolveList = resolve;
      }),
    );

    renderPage();
    await waitFor(() => expect(sessionsApi.list).toHaveBeenCalled());
    expect(sessionsApi.syncContentIndex).not.toHaveBeenCalled();

    resolveList([SESSION]);
    await screen.findByText("Runtime contract");
    await waitFor(() =>
      expect(sessionsApi.syncContentIndex).toHaveBeenCalledTimes(1),
    );
  });

  it("removes deleted sessions from the list immediately", async () => {
    const listSpy = vi.mocked(sessionsApi.list);
    listSpy.mockResolvedValueOnce([SESSION, CODEX_SESSION]);
    listSpy.mockResolvedValue([CODEX_SESSION]);
    vi.spyOn(sessionsApi, "deleteMany").mockResolvedValue([
      {
        providerId: SESSION.providerId,
        sessionId: SESSION.sessionId,
        sourcePath: SESSION.sourcePath!,
        success: true,
      },
    ]);

    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Runtime contract");
    await user.click(screen.getByRole("button", { name: "选择会话" }));
    await user.click(screen.getByText("Runtime contract"));
    expect(await screen.findByText("已选 1 个")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() =>
      expect(sessionsApi.deleteMany).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(screen.queryByText("Runtime contract")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Codex contract")).toBeInTheDocument();
  });

  it("filters the list by metadata search", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Runtime contract");
    await user.type(screen.getByRole("textbox", { name: "搜索会话" }), "nope");
    await waitFor(() =>
      expect(screen.queryByText("Runtime contract")).not.toBeInTheDocument(),
    );
  });

  it("collapses project groups by default and expands them on click", async () => {
    vi.spyOn(sessionsApi, "list").mockResolvedValue([
      SESSION,
      OTHER_PROJECT_SESSION,
    ]);
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Runtime contract");
    await switchGroupMode(user, "按项目");

    const header = screen.getByRole("button", { name: /^project/ });
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Runtime contract")).not.toBeInTheDocument();
    expect(screen.queryByText("Other project session")).not.toBeInTheDocument();

    await user.click(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("Runtime contract")).toBeInTheDocument();
    expect(screen.queryByText("Other project session")).not.toBeInTheDocument();

    await user.click(header);
    await waitFor(() =>
      expect(screen.queryByText("Runtime contract")).not.toBeInTheDocument(),
    );
  });

  it("expands matching project groups while searching", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Runtime contract");
    await switchGroupMode(user, "按项目");
    expect(screen.queryByText("Runtime contract")).not.toBeInTheDocument();

    const search = screen.getByRole("textbox", { name: "搜索会话" });
    await user.type(search, "Runtime");
    expect(await screen.findByText("Runtime contract")).toBeInTheDocument();

    await user.clear(search);
    await waitFor(() =>
      expect(screen.queryByText("Runtime contract")).not.toBeInTheDocument(),
    );
  });

  it("reveals the selected session's project when switching grouping", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByText("Runtime contract"));
    await switchGroupMode(user, "按项目");

    const header = screen.getByRole("button", { name: /^project/ });
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByText("Runtime contract").length).toBeGreaterThan(0);
  });

  it("uses the compact panel below the outline breakpoint", async () => {
    stubViewport(true);
    renderPage();

    await screen.findByText("Runtime contract");
    expect(document.querySelector("[data-compact]")).toHaveAttribute(
      "data-compact",
      "true",
    );
  });

  it("keeps the comfortable panel on wide viewports", async () => {
    stubViewport(false);
    renderPage();

    await screen.findByText("Runtime contract");
    expect(document.querySelector("[data-compact]")).toBeNull();
  });

  it("lists every visible agent with its icon and session count", async () => {
    vi.spyOn(sessionsApi, "list").mockResolvedValue([
      SESSION,
      {
        ...SESSION,
        sessionId: "session-1b",
        title: "Second claude session",
        sourcePath: "/tmp/project/session-1b.jsonl",
      },
      CODEX_SESSION,
    ]);
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Runtime contract");
    const trigger = screen.getByRole("combobox", { name: "供应商筛选" });
    expect(trigger).toHaveTextContent("全部应用");
    expect(trigger).toHaveTextContent("3");

    await user.click(trigger);
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(SESSION_APP_IDS.length + 1);
    for (const option of options) {
      expect(
        option.querySelector("svg, img"),
        option.textContent ?? "",
      ).not.toBeNull();
    }
    expect(options[0]).toHaveTextContent("全部应用");
    expect(options[0]).toHaveTextContent("3");
    expect(screen.getByRole("option", { name: /^Claude/ })).toHaveTextContent(
      "2",
    );
    expect(screen.getByRole("option", { name: /^Codex/ })).toHaveTextContent(
      "1",
    );
  });

  it("honours the agent display setting for the filter and the list", async () => {
    vi.mocked(session2mdSettingsApi.get).mockResolvedValue(
      settingsSnapshot(["claude"]),
    );
    vi.spyOn(sessionsApi, "list").mockResolvedValue([SESSION, CODEX_SESSION]);
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Codex contract");
    expect(screen.queryByText("Runtime contract")).not.toBeInTheDocument();

    const trigger = screen.getByRole("combobox", { name: "供应商筛选" });
    expect(trigger).toHaveTextContent("1");
    await user.click(trigger);

    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(SESSION_APP_IDS.length);
    expect(screen.getByRole("option", { name: /^Codex/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /^Claude/ }),
    ).not.toBeInTheDocument();
  });
});

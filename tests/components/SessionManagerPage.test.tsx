import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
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

import { fixtures } from "./sessions/reader/helpers";
import zh from "@/i18n/locales/zh.json";
import { SessionManagerPage } from "@/components/sessions/SessionManagerPage";
import { sessionsApi } from "@/lib/api";
import { session2mdSettingsApi } from "@/lib/api/session2mdSettings";
import { session2mdSettingsKey } from "@/lib/query/session2mdSettings";
import {
  SESSION_DIRECTORY_IDS,
  type SessionProviderId,
} from "@/lib/sessionProviders";
import { SESSION_APP_IDS, getSessionKey } from "@/components/sessions/utils";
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

const renderPage = (
  props: React.ComponentProps<typeof SessionManagerPage> = {},
) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <SessionManagerPage {...props} />
    </QueryClientProvider>,
  );
  return { ...view, client };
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

  it("opens a session, renders its transcript, and exports flat Markdown", async () => {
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
    await user.click(
      screen.getByRole("button", { name: "Session2md（扁平对话）" }),
    );
    await user.click(screen.getByRole("button", { name: "导出" }));

    await waitFor(() => expect(sessionsApi.exportMarkdown).toHaveBeenCalled());
    const [name, markdown] = vi.mocked(sessionsApi.exportMarkdown).mock
      .calls[0];
    expect(name).toBe("Runtime contract.md");
    expect(markdown).toBe(
      "## User\n\nhello from the session\n\n" + "## Assistant\n\nhello back\n",
    );
  });

  it("applies the active view to reader exports from the format dialog", async () => {
    const user = userEvent.setup();
    vi.mocked(sessionsApi.streamMessages).mockImplementation(
      async (_id, _source, onChunk) => {
        const messages = fixtures.claude;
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
    renderPage({ filter: "conversation" });
    await screen.findAllByText(/cargo build 一直报 tokio_util 找不到/);
    await user.click(screen.getByRole("button", { name: /Markdown/ }));
    await user.click(await screen.findByRole("button", { name: "导出" }));
    await waitFor(() =>
      expect(sessionsApi.exportMarkdown).toHaveBeenCalledTimes(1),
    );
    const markdown = vi.mocked(sessionsApi.exportMarkdown).mock.calls[0][1];
    expect(markdown).toContain("cargo build 一直报 tokio_util 找不到");
    expect(markdown).not.toContain("Update(Cargo.toml)");
  });

  it("opens the most recent session when nothing is selected", async () => {
    vi.mocked(sessionsApi.list).mockResolvedValue([
      { ...SESSION, lastActiveAt: 1_700_000_000_000 },
      { ...CODEX_SESSION, lastActiveAt: 1_700_000_900_000 },
    ]);
    renderPage();

    // 不用点列表：最近会话的正文直接打开
    expect(
      await screen.findByRole("button", {
        name: "Codex contract 的更多操作",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText("从左侧选择一个会话")).not.toBeInTheDocument();
  });

  it("falls back to the most recent session when the restored one is gone", async () => {
    vi.mocked(sessionsApi.list).mockResolvedValue([
      { ...SESSION, lastActiveAt: 1_700_000_000_000 },
      { ...CODEX_SESSION, lastActiveAt: 1_700_000_900_000 },
    ]);
    renderPage({
      initialSelectedKey: getSessionKey({
        ...SESSION,
        sessionId: "deleted-session",
      }),
    });

    expect(
      await screen.findByRole("button", {
        name: "Codex contract 的更多操作",
      }),
    ).toBeInTheDocument();
  });

  it("keeps the requested session when it is still in the list", async () => {
    vi.mocked(sessionsApi.list).mockResolvedValue([
      { ...SESSION, lastActiveAt: 1_700_000_000_000 },
      { ...CODEX_SESSION, lastActiveAt: 1_700_000_900_000 },
    ]);
    // 从设置页返回时外层把上次选中的会话传回来：仍选它，而不是最近的 Codex
    renderPage({ initialSelectedKey: getSessionKey(SESSION) });

    expect(
      await screen.findByRole("button", {
        name: "Runtime contract 的更多操作",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Codex contract 的更多操作" }),
    ).not.toBeInTheDocument();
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

  it("rebuilds the content index after body search is turned off and on", async () => {
    const enabledSettings = {
      ...settingsSnapshot([]),
      sessionContentSearchEnabled: true,
    };
    vi.mocked(session2mdSettingsApi.get).mockResolvedValue(enabledSettings);
    const user = userEvent.setup();
    const { client } = renderPage();

    await screen.findByText("Runtime contract");
    await waitFor(() =>
      expect(sessionsApi.syncContentIndex).toHaveBeenCalledTimes(1),
    );

    // 打开「搜索消息正文」，作为页面已经看到设置切换的观察点
    await user.click(screen.getByRole("button", { name: "显示选项" }));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "搜索消息正文" }),
    );
    expect(
      await screen.findByText("输入至少 2 个字符搜索消息正文"),
    ).toBeInTheDocument();

    // 关闭会删除索引：页面要忘掉「已经预热过」，并退出正文搜索
    act(() =>
      client.setQueryData(session2mdSettingsKey, {
        ...enabledSettings,
        sessionContentSearchEnabled: false,
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("输入至少 2 个字符搜索消息正文"),
      ).not.toBeInTheDocument(),
    );

    act(() => client.setQueryData(session2mdSettingsKey, enabledSettings));
    await waitFor(() =>
      expect(sessionsApi.syncContentIndex).toHaveBeenCalledTimes(2),
    );
  });

  it("keeps temporary search state when an agent is hidden", async () => {
    vi.mocked(sessionsApi.list).mockResolvedValue([SESSION, CODEX_SESSION]);
    const user = userEvent.setup();
    const { client } = renderPage();

    await screen.findByText("Runtime contract");
    const search = screen.getByRole("textbox", { name: "搜索会话" });
    await user.type(search, "contract");

    // 隐藏一个 Agent 只影响它的会话，不重置搜索等其他临时状态
    act(() =>
      client.setQueryData(session2mdSettingsKey, settingsSnapshot(["codex"])),
    );
    await waitFor(() =>
      expect(screen.queryByText("Codex contract")).not.toBeInTheDocument(),
    );
    expect(search).toHaveValue("contract");
    expect(screen.getByText("Runtime contract")).toBeInTheDocument();
  });

  it("resets the provider filter when that agent is hidden", async () => {
    vi.mocked(sessionsApi.list).mockResolvedValue([SESSION, CODEX_SESSION]);
    const user = userEvent.setup();
    const { client } = renderPage();

    await screen.findByText("Runtime contract");
    await user.click(screen.getByRole("combobox", { name: "供应商筛选" }));
    await user.click(await screen.findByRole("option", { name: /^Claude/ }));
    const trigger = screen.getByRole("combobox", { name: "供应商筛选" });
    expect(trigger).toHaveTextContent("Claude");

    act(() =>
      client.setQueryData(session2mdSettingsKey, settingsSnapshot(["claude"])),
    );
    await waitFor(() => expect(trigger).toHaveTextContent("全部应用"));
  });

  it("narrows body search to the visible agents", async () => {
    vi.mocked(session2mdSettingsApi.get).mockResolvedValue({
      ...settingsSnapshot(["codex"]),
      sessionContentSearchEnabled: true,
    });
    vi.mocked(sessionsApi.list).mockResolvedValue([SESSION, CODEX_SESSION]);
    const search = vi.spyOn(sessionsApi, "searchContent").mockResolvedValue({
      hits: [],
      status: { running: false, processed: 0, total: 0 },
    });
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Runtime contract");
    await user.click(screen.getByRole("button", { name: "显示选项" }));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "搜索消息正文" }),
    );
    // 勾选后菜单保持打开（方便连点），先关掉再输入搜索词
    await user.keyboard("{Escape}");
    await user.type(screen.getByRole("textbox", { name: "搜索会话" }), "hello");

    await waitFor(() => expect(search).toHaveBeenCalled());
    const providerIds = search.mock.calls[0][1];
    expect(providerIds).toContain("claude");
    // 隐藏的 Agent 不参与正文搜索，避免它的命中挤掉可见会话
    expect(providerIds).not.toContain("codex");
  });

  const selectForExport = async (sessions: SessionMeta[]) => {
    const user = userEvent.setup();
    vi.mocked(sessionsApi.list).mockResolvedValue(sessions);
    vi.spyOn(sessionsApi, "getMessages").mockImplementation(async (provider) =>
      provider === "codex" ? CODEX_MESSAGES : MESSAGES,
    );
    vi.spyOn(sessionsApi, "beginExport").mockResolvedValue({
      id: 42,
      path: "/tmp/test-export",
    });
    vi.spyOn(sessionsApi, "writeExport").mockResolvedValue(undefined);
    vi.spyOn(sessionsApi, "finishExport").mockResolvedValue(undefined);
    renderPage();
    await screen.findByText("Runtime contract");
    await user.click(screen.getByRole("button", { name: "选择会话" }));
    return user;
  };

  it("exports the only checked session in the single-file dialog even when another is open", async () => {
    const user = await selectForExport([
      SESSION,
      { ...CODEX_SESSION, canDelete: false },
    ]);
    await user.click(screen.getByText("Codex contract"));
    await user.click(screen.getByRole("button", { name: "导出" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("导出会话")).toBeInTheDocument();
    expect(dialog.queryByText("文件名前缀")).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "导出" }));
    await waitFor(() =>
      expect(sessionsApi.exportMarkdown).toHaveBeenCalledWith(
        "Codex contract.md",
        expect.stringContaining("codex answer"),
      ),
    );
    expect(sessionsApi.beginExport).not.toHaveBeenCalled();
  });

  it("selects folded projects and filtered results independently, preserving checks on cancel", async () => {
    const user = await selectForExport([
      SESSION,
      CODEX_SESSION,
      OTHER_PROJECT_SESSION,
    ]);
    await switchGroupMode(user, "按项目");
    const project = screen.getByRole("checkbox", {
      name: "选择 project 目录分组内会话",
    });
    const all = screen.getByRole("checkbox", { name: "全选当前" });
    await user.click(project);
    expect(all).toBePartiallyChecked();
    await user.click(all);
    expect(screen.getByText("已选 3 个")).toBeInTheDocument();
    const search = screen.getByRole("textbox", { name: "搜索会话" });
    await user.type(search, "Codex");
    await user.click(all);
    await user.clear(search);
    expect(
      screen.getByRole("checkbox", { name: "选择 project 目录分组内会话" }),
    ).toBePartiallyChecked();
    expect(screen.getByText("已选 2 个")).toBeInTheDocument();
    vi.mocked(sessionsApi.beginExport).mockResolvedValueOnce(null);
    await user.click(screen.getByRole("button", { name: "导出" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "导出" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("已选 2 个")).toBeInTheDocument();
    expect(sessionsApi.getMessages).not.toHaveBeenCalled();
    expect(sessionsApi.writeExport).not.toHaveBeenCalled();
  });

  it("previews the prefix and retries just the failed file in the same directory with its original number", async () => {
    const user = await selectForExport([
      SESSION,
      { ...CODEX_SESSION, canDelete: false, lastActiveAt: 1_710_000_000_000 },
      OTHER_PROJECT_SESSION,
    ]);
    const write = vi.mocked(sessionsApi.writeExport);
    write
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("test failure"));
    await user.click(screen.getByRole("checkbox", { name: "全选当前" }));
    await user.click(screen.getByRole("button", { name: "导出" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("1 Codex contract.md")).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "无" }));
    expect(dialog.getByText("Codex contract.md")).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "序号" }));
    await user.click(
      dialog.getByRole("button", { name: "Session2md（扁平对话）" }),
    );
    await user.click(dialog.getByRole("button", { name: "导出" }));
    await screen.findByText("test failure");
    expect(write.mock.calls.map((call) => call[1])).toEqual([
      "1 Codex contract.md",
      "2 Runtime contract.md",
      "3 Other project session.md",
    ]);
    expect(write.mock.calls[0][2]).toContain("## User\n\ncodex question");
    await user.click(screen.getByRole("button", { name: "重试失败项" }));
    await waitFor(() =>
      expect(sessionsApi.finishExport).toHaveBeenCalledWith(42),
    );
    expect(sessionsApi.beginExport).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(4);
    expect(write).toHaveBeenLastCalledWith(
      42,
      "2 Runtime contract.md",
      expect.stringContaining("hello back"),
    );
    expect(screen.queryByText("全选当前")).not.toBeInTheDocument();
  });

  it("keeps completed files when stopped during a read and resumes with the pending item", async () => {
    const user = await selectForExport([SESSION, CODEX_SESSION]);
    let finishRead!: (messages: SessionMessage[]) => void;
    vi.mocked(sessionsApi.getMessages)
      .mockResolvedValueOnce(MESSAGES)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRead = resolve;
          }),
      );
    await user.click(screen.getByRole("checkbox", { name: "全选当前" }));
    await user.click(screen.getByRole("button", { name: "导出" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "导出" }),
    );
    await screen.findByText(/2 \/ 2 ·/);
    await user.click(screen.getByRole("button", { name: "停止导出" }));
    finishRead(CODEX_MESSAGES);
    await screen.findByText("已停止导出");
    expect(sessionsApi.writeExport).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "继续导出" }));
    await waitFor(() =>
      expect(sessionsApi.finishExport).toHaveBeenCalledWith(42),
    );
    expect(sessionsApi.writeExport).toHaveBeenCalledTimes(2);
    expect(sessionsApi.writeExport).toHaveBeenLastCalledWith(
      42,
      "2 Codex contract.md",
      expect.stringContaining("codex answer"),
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

  it("expands the selected project group and toggles the others", async () => {
    vi.spyOn(sessionsApi, "list").mockResolvedValue([
      SESSION,
      OTHER_PROJECT_SESSION,
    ]);
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("Runtime contract");
    await switchGroupMode(user, "按项目");

    // 自动选中的会话所在项目默认展开，其余项目收起
    const header = screen.getByRole("button", { name: /^project/ });
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("Runtime contract")).toBeInTheDocument();
    const other = screen.getByRole("button", { name: /^other/ });
    expect(other).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Other project session")).not.toBeInTheDocument();

    await user.click(header);
    await waitFor(() =>
      expect(screen.queryByText("Runtime contract")).not.toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: /^project/ }));
    expect(await screen.findByText("Runtime contract")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^other/ }));
    expect(
      await screen.findByText("Other project session"),
    ).toBeInTheDocument();
  });

  it("expands matching project groups while searching", async () => {
    vi.spyOn(sessionsApi, "list").mockResolvedValue([
      { ...SESSION, lastActiveAt: 1_700_000_000_000 },
      { ...OTHER_PROJECT_SESSION, lastActiveAt: 1_700_000_900_000 },
    ]);
    const user = userEvent.setup();
    renderPage();

    // 自动选中的是最近的那个（other 项目），project 项目仍然收起
    await screen.findByText("Other project session");
    await switchGroupMode(user, "按项目");
    const projectGroup = screen.getByRole("button", { name: /^project/ });
    expect(projectGroup).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Runtime contract")).not.toBeInTheDocument();

    const search = screen.getByRole("textbox", { name: "搜索会话" });
    await user.type(search, "Runtime");
    expect(await screen.findByText("Runtime contract")).toBeInTheDocument();
    expect(projectGroup).toHaveAttribute("aria-expanded", "true");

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

  it("switches to the previous and next session with the arrow keys", async () => {
    vi.mocked(sessionsApi.list).mockResolvedValue([
      { ...SESSION, lastActiveAt: 1_700_000_000_000 },
      { ...CODEX_SESSION, lastActiveAt: 1_700_000_900_000 },
    ]);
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

    // 自动选中的是最新的 Codex；先点回较早的 Claude 会话，焦点落在列表行上
    await user.click(await screen.findByText("Runtime contract"));
    await screen.findAllByText("hello from the session");

    await user.keyboard("{ArrowUp}");
    expect(
      (await screen.findAllByText("codex question")).length,
    ).toBeGreaterThan(0);
    await waitFor(() =>
      expect(document.activeElement).toHaveTextContent("Codex contract"),
    );

    await user.keyboard("{ArrowDown}");
    expect(
      (await screen.findAllByText("hello from the session")).length,
    ).toBeGreaterThan(0);
    await waitFor(() =>
      expect(document.activeElement).toHaveTextContent("Runtime contract"),
    );
  });
});

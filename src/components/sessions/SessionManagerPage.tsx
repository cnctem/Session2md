import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import {
  CheckSquare,
  FolderOpen,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSession2mdSettingsQuery } from "@/lib/query/session2mdSettings";
import { SESSION_QUERY_KEY } from "@/lib/query/sessionBrowser";
import { sessionsApi } from "@/lib/api";
import { useSessionsQuery } from "@/lib/query/queries";
import { useSessionTranscript } from "@/lib/query/sessions";
import { copyText } from "@/lib/clipboard";
import { useCompactLayout } from "@/hooks/useCompactLayout";
import { cn } from "@/lib/utils";
import type { SessionContentHit, SessionMessage, SessionMeta } from "@/types";

import { SessionList } from "./SessionList";
import { SessionProviderIcon } from "./SessionProviderIcon";
import type { ReaderFilter } from "./reader/turns";
import { useReaderT } from "./reader/i18n";
import { SessionExportDialog } from "./SessionExportDialog";
import {
  SESSION_APP_IDS,
  canDeleteSession,
  formatSessionTitle,
  getProviderLabel,
  getSessionKey,
  groupSessionsByProject,
  groupSessionsByTime,
} from "./utils";

const SessionReader = lazy(() =>
  import("./reader/SessionReader").then((module) => ({
    default: module.SessionReader,
  })),
);

const EMPTY_SESSIONS: SessionMeta[] = [];
const GROUP_MODE_KEY = "session2md.sessionManager.groupMode";

type GroupMode = "time" | "project";
type DeleteTarget = Pick<
  SessionMeta,
  "providerId" | "sessionId" | "sourcePath" | "title"
>;

const readGroupMode = (): GroupMode => {
  try {
    return localStorage.getItem(GROUP_MODE_KEY) === "project"
      ? "project"
      : "time";
  } catch {
    return "time";
  }
};

/** Start index warmup once the first list scan and its first paint are done. */
const scheduleWhenIdle = (callback: () => void) => {
  if (typeof window === "undefined") return () => undefined;
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(callback, { timeout: 2000 });
    return () => window.cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(callback, 0);
  return () => window.clearTimeout(handle);
};

const matchesQuery = (session: SessionMeta, query: string) => {
  if (!query) return true;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [
    session.title,
    session.summary,
    session.sessionId,
    session.projectDir,
    session.sourcePath,
    session.providerId,
  ]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(needle));
};

interface SessionManagerPageProps {
  /** 顶栏的全局视图筛选：全部 / 对话 / 改动 */
  filter?: ReaderFilter;
  /** 顶栏的全局「展开全部过程」 */
  expandAll?: boolean;
  /** 顶栏的全局「显示注入的上下文」 */
  showInjected?: boolean;
  /**
   * 打开页面时想选中的会话 key。会话页在进出设置页时保持挂载，正常使用中只有
   * 首次挂载会用到它；保留这个入口是为了页面重建后还能恢复现场（该会话在当前
   * 筛选下不存在时仍会回退到最近的）。
   */
  initialSelectedKey?: string | null;
  /** 选中的会话变化时通知外层，便于页面重建后恢复 */
  onSelectedKeyChange?: (key: string | null) => void;
}

export function SessionManagerPage({
  filter = "all",
  expandAll = false,
  showInjected = false,
  initialSelectedKey = null,
  onSelectedKeyChange,
}: SessionManagerPageProps = {}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const rt = useReaderT();
  const { data: settings } = useSession2mdSettingsQuery();
  const sessionsQuery = useSessionsQuery();
  const sessions = sessionsQuery.data ?? EMPTY_SESSIONS;

  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [searchMode, setSearchMode] = useState<"metadata" | "content">(
    "metadata",
  );
  const [contentHits, setContentHits] = useState<
    Record<string, SessionContentHit>
  >({});
  const [searchingContent, setSearchingContent] = useState(false);
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [groupMode, setGroupMode] = useState<GroupMode>(readGroupMode);
  const compact = useCompactLayout();
  // 「按项目」折叠状态：默认全部收起，展开的项目只记在本次运行里。
  const [expandedProjectGroups, setExpandedProjectGroups] = useState<
    Set<string>
  >(() => new Set());
  const [selectedKey, setSelectedKey] = useState<string | null>(
    initialSelectedKey,
  );
  // 把选择告诉外层：去设置页再回来时可以恢复同一个会话
  useEffect(() => {
    onSelectedKeyChange?.(selectedKey);
  }, [onSelectedKeyChange, selectedKey]);
  const [selectionMode, setSelectionMode] = useState(false);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [deleteTargets, setDeleteTargets] = useState<DeleteTarget[] | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [indexStatus, setIndexStatus] = useState<{
    running: boolean;
    processed: number;
    total: number;
  } | null>(null);
  const indexSyncStarted = useRef(false);
  const lastIndexStatusAt = useRef(0);

  useEffect(() => {
    try {
      localStorage.setItem(GROUP_MODE_KEY, groupMode);
    } catch {
      // ignore storage failures
    }
  }, [groupMode]);

  // Warm the content index once so switching to body search is fast. Wait for
  // the list scan to finish: sync_session_index reuses RECENT_SCAN, otherwise
  // startup scans every provider twice. Turning body search off drops the index,
  // so remember to rebuild it when the setting is turned back on.
  useEffect(() => {
    if (!settings) return;
    if (!settings.sessionContentSearchEnabled) {
      indexSyncStarted.current = false;
      setIndexStatus(null);
      setSearchMode("metadata");
      return;
    }
    if (indexSyncStarted.current) return;
    if (!sessionsQuery.isSuccess || sessionsQuery.isFetching) return;

    let cancelled = false;
    const cancel = scheduleWhenIdle(() => {
      if (cancelled || indexSyncStarted.current) return;
      indexSyncStarted.current = true;
      void sessionsApi
        .syncContentIndex()
        .then((status) => {
          if (!cancelled) setIndexStatus(status);
        })
        .catch(() => undefined);
    });
    return () => {
      cancelled = true;
      cancel();
    };
  }, [settings, sessionsQuery.isFetching, sessionsQuery.isSuccess]);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    void listen<{ running: boolean; processed: number; total: number }>(
      "session-index-status",
      (event) => {
        const now = Date.now();
        // 索引进度每 25 个会话发一次；节流，避免索引期间整页持续重渲染。
        if (event.payload.running && now - lastIndexStatusAt.current < 500) {
          return;
        }
        lastIndexStatusAt.current = now;
        setIndexStatus(event.payload);
      },
    ).then((unlisten) => {
      dispose = unlisten;
    });
    return () => dispose?.();
  }, []);

  // 设置里的「Agent 显示」：隐藏的 Agent 既不列在来源筛选里，也不显示其会话。
  const hiddenProviderIds = useMemo(
    () => new Set<string>(settings?.hiddenProviders ?? []),
    [settings?.hiddenProviders],
  );
  const shownProviderIds = useMemo(
    () => SESSION_APP_IDS.filter((id) => !hiddenProviderIds.has(id)),
    [hiddenProviderIds],
  );

  useEffect(() => {
    if (searchMode !== "content" || deferredQuery.trim().length < 2) {
      setContentHits({});
      setSearchingContent(false);
      return;
    }
    const controller = new AbortController();
    setSearchingContent(true);
    // 隐藏的 Agent 不参与正文搜索：直接收窄搜索范围，隐藏来源的命中不会占掉
    // 可见会话的结果名额（索引行本身不必为此重扫或删除）。
    const contentProviderIds =
      providerFilter !== "all"
        ? [providerFilter]
        : hiddenProviderIds.size > 0
          ? shownProviderIds
          : undefined;
    const timer = window.setTimeout(() => {
      void sessionsApi
        .searchContent(
          deferredQuery.trim(),
          contentProviderIds,
          controller.signal,
        )
        .then((result) => {
          const bySource: Record<string, SessionContentHit> = {};
          for (const hit of result.hits) {
            bySource[`${hit.providerId}:${hit.sourcePath}`] = hit;
          }
          setContentHits(bySource);
          setIndexStatus(result.status);
        })
        .catch((error: unknown) => {
          if (!(error instanceof DOMException && error.name === "AbortError")) {
            toast.error(
              t("sessionManager.searchFailed", { defaultValue: "搜索失败" }),
            );
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearchingContent(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    deferredQuery,
    hiddenProviderIds,
    providerFilter,
    searchMode,
    shownProviderIds,
    t,
  ]);

  useEffect(() => {
    if (providerFilter !== "all" && hiddenProviderIds.has(providerFilter)) {
      setProviderFilter("all");
    }
  }, [hiddenProviderIds, providerFilter]);

  // 隐藏的 Agent 的会话不能再留在多选里（否则删除对话框会带上看不见的行）；
  // 其他 Agent 的勾选保持不动。
  useEffect(() => {
    if (hiddenProviderIds.size === 0) return;
    setCheckedKeys((current) => {
      if (current.size === 0) return current;
      const next = new Set(
        [...current].filter(
          (key) => !hiddenProviderIds.has(key.split(":", 1)[0]),
        ),
      );
      return next.size === current.size ? current : next;
    });
  }, [hiddenProviderIds]);

  const visibleSessions = useMemo(() => {
    const filtered = sessions.filter(
      (session) =>
        !hiddenProviderIds.has(session.providerId) &&
        (providerFilter === "all" || session.providerId === providerFilter) &&
        (searchMode === "metadata"
          ? matchesQuery(session, deferredQuery)
          : contentHits[`${session.providerId}:${session.sourcePath ?? ""}`] !==
            undefined),
    );
    return filtered.sort(
      (a, b) =>
        (b.lastActiveAt ?? b.createdAt ?? 0) -
        (a.lastActiveAt ?? a.createdAt ?? 0),
    );
  }, [
    contentHits,
    deferredQuery,
    hiddenProviderIds,
    providerFilter,
    searchMode,
    sessions,
  ]);

  const selected = useMemo(
    () =>
      visibleSessions.find(
        (session) => getSessionKey(session) === selectedKey,
      ) ?? null,
    [selectedKey, visibleSessions],
  );
  // 没有选中的会话时（首次打开、筛选后当前会话不在列表里、删除了当前会话）
  // 默认打开最近的一个，进来就有内容可看，不必先点一下列表。
  useEffect(() => {
    if (selected || visibleSessions.length === 0) return;
    setSelectedKey(getSessionKey(visibleSessions[0]));
  }, [selected, visibleSessions]);
  const transcript = useSessionTranscript(
    selected?.providerId,
    selected?.sourcePath,
  );

  // 来源列表里的会话数：按「Agent 显示」统计，不受搜索和当前筛选影响。
  const providerCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const session of sessions) {
      if (hiddenProviderIds.has(session.providerId)) continue;
      counts.set(session.providerId, (counts.get(session.providerId) ?? 0) + 1);
    }
    return counts;
  }, [hiddenProviderIds, sessions]);
  const totalSessionCount = useMemo(
    () =>
      Array.from(providerCounts.values()).reduce(
        (total, count) => total + count,
        0,
      ),
    [providerCounts],
  );

  const providerOptions = useMemo(
    () =>
      ["all", ...shownProviderIds].map((id) => ({
        id,
        label:
          id === "all"
            ? t("sessionManager.allProviders", { defaultValue: "全部应用" })
            : getProviderLabel(id, t),
        count: id === "all" ? totalSessionCount : (providerCounts.get(id) ?? 0),
      })),
    [providerCounts, shownProviderIds, t, totalSessionCount],
  );
  const selectedProvider =
    providerOptions.find((option) => option.id === providerFilter) ??
    providerOptions[0];

  const groups = useMemo(() => {
    if (groupMode === "time") {
      return groupSessionsByTime(visibleSessions).map((group) => ({
        key: group.bucket,
        label: t(`sessionManager.timeBucket.${group.bucket}`, {
          defaultValue: group.bucket,
        }),
        path: null,
        sessions: group.sessions,
      }));
    }
    return groupSessionsByProject(
      visibleSessions,
      t("sessionManager.unknownDirectory", { defaultValue: "未知目录" }),
      t("sessionManager.codexChats", { defaultValue: "Codex 聊天" }),
    ).map((group) => ({
      key: group.key,
      label: group.label,
      path: group.projectDir,
      sessions: group.sessions,
    }));
  }, [groupMode, t, visibleSessions]);

  // 搜索时把命中的项目展开，否则结果都藏在收起的分组里。
  const searching = deferredQuery.trim().length > 0;

  // 切到「按项目」时展开当前选中会话所在的项目；之后允许手动收起。
  useEffect(() => {
    if (groupMode !== "project" || !selectedKey) return;
    const group = groups.find((entry) =>
      entry.sessions.some((session) => getSessionKey(session) === selectedKey),
    );
    if (!group) return;
    setExpandedProjectGroups((current) => {
      if (current.has(group.key)) return current;
      const next = new Set(current);
      next.add(group.key);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupMode]);

  const toggleProjectGroup = useCallback((key: string, open: boolean) => {
    setExpandedProjectGroups((current) => {
      const next = new Set(current);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const toggleChecked = useCallback((key: string) => {
    setCheckedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const selectSession = useCallback((session: SessionMeta) => {
    setSelectedKey(getSessionKey(session));
  }, []);

  const toggleSessionChecked = useCallback(
    (session: SessionMeta) => toggleChecked(getSessionKey(session)),
    [toggleChecked],
  );

  const handleDelete = useCallback(
    async (targets: DeleteTarget[]) => {
      setDeleting(true);
      try {
        const results = await sessionsApi.deleteMany(
          targets.map((target) => ({
            providerId: target.providerId,
            sessionId: target.sessionId,
            sourcePath: target.sourcePath ?? "",
          })),
        );
        const failed = results.filter((result) => !result.success);
        if (failed.length) {
          toast.error(
            t("sessionManager.deleteFailed", {
              defaultValue: "{{count}} 个会话删除失败",
              count: failed.length,
            }),
          );
        } else {
          toast.success(
            t("sessionManager.deleted", {
              defaultValue: "已删除 {{count}} 个会话",
              count: targets.length,
            }),
          );
        }
        const deletedKeys = new Set(
          results
            .filter((result) => result.success)
            .map((result) => getSessionKey(result)),
        );
        if (deletedKeys.size > 0) {
          // Drop the deleted rows immediately; the refetch below reconciles
          // with the filesystem in the background.
          queryClient.setQueryData<SessionMeta[]>(
            SESSION_QUERY_KEY,
            (current) =>
              current?.filter(
                (session) => !deletedKeys.has(getSessionKey(session)),
              ),
          );
        }
        if (selectedKey && deletedKeys.has(selectedKey)) {
          setSelectedKey(null);
        }
        setCheckedKeys(new Set());
        setSelectionMode(false);
        void queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
      } catch (error) {
        toast.error(
          t("sessionManager.deleteFailed", { defaultValue: "删除失败" }) +
            (error instanceof Error ? `: ${error.message}` : ""),
        );
      } finally {
        setDeleting(false);
        setDeleteTargets(null);
      }
    },
    [queryClient, selectedKey, t],
  );

  const copy = useCallback(async (text: string, message: string) => {
    try {
      await copyText(text);
      toast.success(message);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const buildExport = useCallback(
    async (
      format: "session2md" | "reader",
      options: {
        includeThinking: boolean;
        includeToolInputs: boolean;
        includeToolOutputs: boolean;
        includeSystem: boolean;
        includeModel: boolean;
      },
    ) => {
      if (!selected) return "";
      if (format === "reader") {
        const [
          { buildTurns },
          { transcriptToMarkdown },
          { getAgentReaderStyle },
        ] = await Promise.all([
          import("./reader/turns"),
          import("./reader/exportMarkdown"),
          import("./reader/agentStyles"),
        ]);
        const turns = buildTurns(transcript.messages);
        return transcriptToMarkdown(formatSessionTitle(selected), turns, {
          style: getAgentReaderStyle(selected.providerId),
          appName: getProviderLabel(selected.providerId, t),
          youLabel: t("sessionManager.you", { defaultValue: "你" }),
          projectDir: selected.projectDir ?? undefined,
          t: rt,
          formatCost: (usd) => `$${usd.toFixed(2)}`,
          includeThinking: options.includeThinking,
        });
      }
      return buildSession2mdMarkdown(selected, transcript.messages, options, t);
    },
    [rt, selected, t, transcript.messages],
  );

  const checkedSessions = useMemo(
    () => sessions.filter((session) => checkedKeys.has(getSessionKey(session))),
    [checkedKeys, sessions],
  );
  const deletable = selected ? canDeleteSession(selected) : false;
  const dshDelete = (deleteTargets ?? []).some(
    (target) => target.providerId === "dsh",
  );

  return (
    <div className="flex h-full min-h-0">
      <aside
        className={cn(
          "flex shrink-0 flex-col border-e border-border",
          compact ? "w-[240px]" : "w-[288px]",
        )}
      >
        <div className="flex shrink-0 flex-col gap-2 border-b border-border p-3">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-3" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("sessionManager.searchPlaceholder", {
                  defaultValue: "搜索会话",
                })}
                className="h-8 ps-8 text-body"
                aria-label={t("sessionManager.searchLabel", {
                  defaultValue: "搜索会话",
                })}
              />
              {query && (
                <button
                  type="button"
                  aria-label={t("common.clear", { defaultValue: "清除" })}
                  onClick={() => setQuery("")}
                  className="absolute end-2 top-1/2 -translate-y-1/2 text-fg-3 hover:text-fg-1"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("sessionManager.refresh", { defaultValue: "刷新" })}
              onClick={() => void sessionsQuery.refetch()}
              disabled={sessionsQuery.isFetching}
            >
              <RefreshCw
                className={cn(
                  "h-4 w-4",
                  sessionsQuery.isFetching && "animate-spin",
                )}
              />
            </Button>
            <Button
              variant={selectionMode ? "secondary" : "ghost"}
              size="icon"
              aria-label={t("sessionManager.selectSessions", {
                defaultValue: "选择会话",
              })}
              aria-pressed={selectionMode}
              onClick={() => {
                setSelectionMode((active) => !active);
                setCheckedKeys(new Set());
              }}
            >
              <CheckSquare className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex items-center gap-1.5">
            <Select value={providerFilter} onValueChange={setProviderFilter}>
              <SelectTrigger
                className="h-8 min-w-0 flex-1 overflow-hidden px-2 text-caption"
                aria-label={t("sessionManager.providerFilterTooltip", {
                  defaultValue: "按来源筛选",
                })}
                title={selectedProvider?.label}
              >
                <span className="flex min-w-0 flex-1 items-center gap-1">
                  <span
                    aria-hidden="true"
                    className="hidden shrink-0 items-center lg:flex"
                  >
                    <SessionProviderIcon
                      providerId={providerFilter}
                      size={14}
                    />
                  </span>
                  <span className="min-w-0 truncate">
                    {selectedProvider?.label}
                  </span>
                  <span className="ms-auto shrink-0 text-badge text-fg-3 max-lg:hidden">
                    {selectedProvider?.count}
                  </span>
                </span>
              </SelectTrigger>
              <SelectContent className="min-w-[248px]">
                {providerOptions.map((option) => (
                  <Fragment key={option.id}>
                    <SelectItem value={option.id}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="flex shrink-0 items-center"
                        >
                          <SessionProviderIcon
                            providerId={option.id}
                            size={14}
                          />
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          {option.label}
                        </span>
                        <span className="shrink-0 text-badge tabular-nums text-fg-3">
                          {option.count}
                        </span>
                      </span>
                    </SelectItem>
                    {option.id === "all" && (
                      <SelectSeparator className="bg-border" />
                    )}
                  </Fragment>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={groupMode}
              onValueChange={(value) => setGroupMode(value as GroupMode)}
            >
              <SelectTrigger
                className="h-8 w-[76px] text-caption"
                aria-label={t("sessionManager.groupMode", {
                  defaultValue: "分组方式",
                })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="time">
                  {t("sessionManager.groupByTime", { defaultValue: "按时间" })}
                </SelectItem>
                <SelectItem value="project">
                  {t("sessionManager.groupByProject", {
                    defaultValue: "按项目",
                  })}
                </SelectItem>
              </SelectContent>
            </Select>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("sessionManager.viewOptions", {
                    defaultValue: "显示选项",
                  })}
                >
                  <Settings2 className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuCheckboxItem
                  className="ps-8"
                  checked={searchMode === "content"}
                  onCheckedChange={(checked) =>
                    setSearchMode(checked === true ? "content" : "metadata")
                  }
                  onSelect={(event) => event.preventDefault()}
                >
                  {t("sessionManager.searchMessageBody", {
                    defaultValue: "搜索消息正文",
                  })}
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {indexStatus?.running && (
            <div className="text-badge text-fg-3">
              {t("sessionManager.indexing", {
                defaultValue: "索引中 {{processed}}/{{total}}",
                processed: indexStatus.processed,
                total: indexStatus.total,
              })}
            </div>
          )}

          {searchMode === "content" && (
            <div className="text-badge text-fg-3">
              {searchingContent
                ? t("sessionManager.searching", { defaultValue: "正在搜索…" })
                : indexStatus?.running
                  ? t("sessionManager.indexing", {
                      defaultValue: "索引中 {{processed}}/{{total}}",
                      processed: indexStatus.processed,
                      total: indexStatus.total,
                    })
                  : t("sessionManager.contentSearchHint", {
                      defaultValue: "输入至少 2 个字符搜索消息正文",
                    })}
            </div>
          )}
        </div>

        <SessionList
          groups={groups}
          groupMode={groupMode}
          searching={searching}
          expandedProjectGroups={expandedProjectGroups}
          onToggleProjectGroup={toggleProjectGroup}
          selectedKey={selectedKey}
          selectionMode={selectionMode}
          checkedKeys={checkedKeys}
          compact={compact}
          contentHits={contentHits}
          searchMode={searchMode}
          onSelect={selectSession}
          onToggleChecked={toggleSessionChecked}
          loading={sessionsQuery.isLoading}
          loadingLabel={t("common.loading", { defaultValue: "加载中…" })}
          emptyLabel={t("sessionManager.empty", {
            defaultValue: "没有匹配的会话",
          })}
        />
        {selectionMode && (
          <div className="flex shrink-0 items-center gap-2 border-t border-border p-2">
            <span className="text-caption text-fg-2">
              {t("sessionManager.selectedCount", {
                defaultValue: "已选 {{count}} 个",
                count: checkedKeys.size,
              })}
            </span>
            <Button
              variant="destructive"
              size="sm"
              className="ms-auto"
              disabled={checkedKeys.size === 0 || deleting}
              onClick={() =>
                setDeleteTargets(
                  checkedSessions.map((session) => ({
                    providerId: session.providerId,
                    sessionId: session.sessionId,
                    sourcePath: session.sourcePath,
                    title: session.title,
                  })),
                )
              }
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t("sessionManager.delete", { defaultValue: "删除" })}
            </Button>
          </div>
        )}
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        {selected ? (
          <Suspense
            fallback={
              <div
                role="status"
                className="flex flex-1 items-center justify-center text-body text-fg-2"
              >
                {t("common.loading", { defaultValue: "加载中…" })}
              </div>
            }
          >
            <SessionReader
              // 阅读页的状态都是「这个会话的」：切换会话时按会话重挂载，
              // 正文回到顶部，查找、折叠和当前轮也不会串到另一个会话。
              key={getSessionKey(selected)}
              session={selected}
              appName={getProviderLabel(selected.providerId, t)}
              transcript={transcript}
              listQuery={searchMode === "metadata" ? deferredQuery : ""}
              initialFind={
                searchMode === "content" && deferredQuery.trim()
                  ? { query: deferredQuery.trim() }
                  : undefined
              }
              filter={filter}
              expandAll={expandAll}
              showInjected={showInjected}
              onCopy={copy}
              onReload={() => void transcript.refetch()}
              onDelete={() => {
                if (!deletable) return;
                setDeleteTargets([
                  {
                    providerId: selected.providerId,
                    sessionId: selected.sessionId,
                    sourcePath: selected.sourcePath,
                    title: selected.title,
                  },
                ]);
              }}
              onExportMarkdown={() => setExportOpen(true)}
            />
          </Suspense>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-fg-3">
            <FolderOpen className="h-8 w-8" strokeWidth={1.25} />
            <p className="text-body">
              {t("sessionManager.selectSession", {
                defaultValue: "从左侧选择一个会话",
              })}
            </p>
          </div>
        )}
      </main>

      <SessionExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        session={selected}
        onExport={async (format, options) => {
          if (!selected) return;
          const markdown = await buildExport(format, options);
          const name = `${formatSessionTitle(selected).replace(/[\\/:*?"<>|]/g, "_")}.md`;
          const saved = await sessionsApi.exportMarkdown(name, markdown);
          if (saved) {
            toast.success(
              t("sessionManager.exported", {
                defaultValue: "已导出到 {{path}}",
                path: saved,
              }),
            );
          }
        }}
      />

      <Dialog
        open={deleteTargets !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTargets(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t("sessionManager.confirmDeleteTitle", {
                defaultValue: "删除会话？",
              })}
            </DialogTitle>
            <DialogDescription>
              {dshDelete
                ? t("sessionManager.dshOfflineWarning", {
                    defaultValue:
                      "DeepSeek Harness 没有删除接口。此操作直接删除会话目录，请先退出正在写入该会话的 DSH 进程；workspace.json 的账目可能暂时残留，DSH 会自行修复投影缓存。",
                  })
                : t("sessionManager.confirmDeleteBody", {
                    defaultValue: "此操作不可撤销，会话文件会从本机删除。",
                  })}
            </DialogDescription>
          </DialogHeader>
          {deleteTargets && deleteTargets.length > 1 && (
            <p className="text-caption text-fg-2">
              {t("sessionManager.deleteCount", {
                defaultValue: "共 {{count}} 个会话",
                count: deleteTargets.length,
              })}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setDeleteTargets(null)}
              disabled={deleting}
            >
              {t("common.cancel", { defaultValue: "取消" })}
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteTargets && void handleDelete(deleteTargets)}
              disabled={deleting}
            >
              {t("sessionManager.delete", { defaultValue: "删除" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface Session2mdExportOptions {
  includeThinking: boolean;
  includeToolInputs: boolean;
  includeToolOutputs: boolean;
  includeSystem: boolean;
  includeModel: boolean;
}

/**
 * Session2md's original flat Markdown export: one `## User/Assistant/Tool/System`
 * section per message. Tool call/result bodies come from the block text; when a
 * block is truncated the full body is fetched through `get_session_block_content`.
 */
async function buildSession2mdMarkdown(
  session: SessionMeta,
  messages: SessionMessage[],
  options: Session2mdExportOptions,
  t: (key: string, options?: Record<string, unknown>) => string,
): Promise<string> {
  const lines: string[] = [
    `# ${formatSessionTitle(session)}`,
    "",
    `- ${t("sessionManager.source", { defaultValue: "来源" })}: ${session.providerId}`,
  ];
  if (session.projectDir) {
    lines.push(
      `- ${t("sessionManager.projectDir", { defaultValue: "项目目录" })}: ${session.projectDir}`,
    );
  }
  if (session.sessionId) {
    lines.push(
      `- ${t("sessionManager.sessionId", { defaultValue: "会话 ID" })}: ${session.sessionId}`,
    );
  }
  lines.push("");

  const fullText = async (
    ref: NonNullable<
      NonNullable<SessionMessage["blocks"]>[number] extends infer Block
        ? Block extends { full?: infer Full }
          ? Full
          : never
        : never
    >,
  ): Promise<string | undefined> => {
    if (!session.sourcePath) return undefined;
    try {
      let offset: number | undefined;
      let text = "";
      for (let page = 0; page < 8; page += 1) {
        const content = await sessionsApi.getBlockContent(
          session.providerId,
          session.sourcePath,
          ref,
          { offset },
        );
        text += content.text;
        if (!content.truncated || content.nextOffset === undefined) break;
        offset = content.nextOffset;
      }
      return text;
    } catch {
      return undefined;
    }
  };

  for (const message of messages) {
    const role = message.role === "tool" ? "Tool" : message.role;
    if (role.toLowerCase() === "system" && !options.includeSystem) continue;
    const roleLabel =
      role === "user"
        ? "User"
        : role === "assistant"
          ? "Assistant"
          : role === "tool"
            ? "Tool"
            : "System";
    const parts: string[] = [];
    for (const block of message.blocks ?? []) {
      switch (block.type) {
        case "text":
          parts.push(block.text);
          break;
        case "thinking":
          if (!options.includeThinking) break;
          parts.push(
            `> ${(block.text || block.summary || "").replace(/\n/g, "\n> ")}`,
          );
          break;
        case "tool_call":
          if (!options.includeToolInputs) break;
          parts.push(`\`\`\`\n${block.rawName}\n${block.inputPreview}\n\`\`\``);
          break;
        case "tool_result":
          if (!options.includeToolOutputs) break;
          parts.push(
            block.truncated && block.full
              ? ((await fullText(block.full)) ?? block.preview)
              : block.preview,
          );
          break;
        case "image":
          parts.push(
            `![${block.image.alt ?? "image"}](${block.image.source.kind === "local_file" ? block.image.source.path : ""})`,
          );
          break;
        case "event":
          if (block.text) parts.push(block.text);
          break;
        case "step":
          break;
      }
    }
    const body = parts.filter((part) => part.trim()).join("\n\n");
    if (!body) continue;
    lines.push(`## ${roleLabel}`, "", body, "");
    if (options.includeModel && message.meta?.model) {
      lines.push(`_${message.meta.model}_`, "");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

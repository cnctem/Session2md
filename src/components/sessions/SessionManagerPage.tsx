import {
  Fragment,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import {
  CheckSquare,
  ChevronRight,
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
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
import { sessionsApi } from "@/lib/api";
import { useSessionTranscript } from "@/lib/query/sessions";
import { copyText } from "@/lib/clipboard";
import { useCompactLayout } from "@/hooks/useCompactLayout";
import { cn } from "@/lib/utils";
import type { SessionContentHit, SessionMessage, SessionMeta } from "@/types";

import { SessionItem } from "./SessionItem";
import { SessionProviderIcon } from "./SessionProviderIcon";
import { SessionReader } from "./reader/SessionReader";
import {
  buildTurns,
  type ReaderFilter,
  type SessionTurn,
} from "./reader/turns";
import { transcriptToMarkdown } from "./reader/exportMarkdown";
import { getAgentReaderStyle } from "./reader/agentStyles";
import { useReaderT } from "./reader/i18n";
import { SessionExportDialog } from "./SessionExportDialog";
import {
  SESSION_APP_IDS,
  canDeleteSession,
  formatSessionTitle,
  getProviderLabel,
  groupSessionsByProject,
  groupSessionsByTime,
  shortenHomePath,
} from "./utils";

const SESSION_QUERY_KEY = ["sessions"] as const;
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

const sessionKey = (session: SessionMeta) =>
  `${session.providerId}:${session.sourcePath ?? session.sessionId}`;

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
}

export function SessionManagerPage({
  filter = "all",
  expandAll = false,
  showInjected = false,
}: SessionManagerPageProps = {}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const rt = useReaderT();
  const { data: settings } = useSession2mdSettingsQuery();
  const sessionsQuery = useQuery({
    queryKey: SESSION_QUERY_KEY,
    queryFn: sessionsApi.list,
  });
  const sessions = sessionsQuery.data ?? [];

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
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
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

  useEffect(() => {
    try {
      localStorage.setItem(GROUP_MODE_KEY, groupMode);
    } catch {
      // ignore storage failures
    }
  }, [groupMode]);

  // Warm the content index once so switching to body search is fast.
  useEffect(() => {
    if (indexSyncStarted.current || !settings) return;
    if (settings.sessionContentSearchEnabled === false) return;
    indexSyncStarted.current = true;
    void sessionsApi
      .syncContentIndex()
      .then(setIndexStatus)
      .catch(() => undefined);
  }, [settings]);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    void listen<{ running: boolean; processed: number; total: number }>(
      "session-index-status",
      (event) => setIndexStatus(event.payload),
    ).then((unlisten) => {
      dispose = unlisten;
    });
    return () => dispose?.();
  }, []);

  useEffect(() => {
    if (searchMode !== "content" || deferredQuery.trim().length < 2) {
      setContentHits({});
      setSearchingContent(false);
      return;
    }
    const controller = new AbortController();
    setSearchingContent(true);
    const timer = window.setTimeout(() => {
      void sessionsApi
        .searchContent(
          deferredQuery.trim(),
          providerFilter === "all" ? undefined : [providerFilter],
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
  }, [deferredQuery, providerFilter, searchMode, t]);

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
    if (providerFilter !== "all" && hiddenProviderIds.has(providerFilter)) {
      setProviderFilter("all");
    }
  }, [hiddenProviderIds, providerFilter]);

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
      visibleSessions.find((session) => sessionKey(session) === selectedKey) ??
      null,
    [selectedKey, visibleSessions],
  );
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
      entry.sessions.some((session) => sessionKey(session) === selectedKey),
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
        if (
          selected &&
          targets.some((target) => sessionKey(target) === selectedKey)
        ) {
          setSelectedKey(null);
        }
        setCheckedKeys(new Set());
        setSelectionMode(false);
        await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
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
    [queryClient, selected, selectedKey, t],
  );

  const copy = useCallback(async (text: string, message: string) => {
    try {
      await copyText(text);
      toast.success(message);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const turns = useMemo<SessionTurn[]>(
    () => buildTurns(transcript.messages as SessionMessage[]),
    [transcript.messages],
  );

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
      return buildSession2mdMarkdown(
        selected,
        transcript.messages as SessionMessage[],
        options,
        t,
      );
    },
    [rt, selected, t, transcript.messages, turns],
  );

  const checkedSessions = sessions.filter((session) =>
    checkedKeys.has(sessionKey(session)),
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

        <div
          className="min-h-0 flex-1 overflow-y-auto p-2"
          data-compact={compact ? "true" : undefined}
        >
          {sessionsQuery.isLoading ? (
            <p className="p-4 text-caption text-fg-3">
              {t("common.loading", { defaultValue: "加载中…" })}
            </p>
          ) : groups.length === 0 ? (
            <p className="p-4 text-caption text-fg-3">
              {t("sessionManager.empty", { defaultValue: "没有匹配的会话" })}
            </p>
          ) : (
            groups.map((group) => {
              const rows = group.sessions.map((session) => {
                const key = sessionKey(session);
                const hit =
                  contentHits[
                    `${session.providerId}:${session.sourcePath ?? ""}`
                  ];
                return (
                  <div key={key} className="flex flex-col">
                    <SessionItem
                      session={session}
                      active={key === selectedKey}
                      selectionMode={selectionMode}
                      checked={checkedKeys.has(key)}
                      compact={compact}
                      onSelect={() => setSelectedKey(key)}
                      onToggleChecked={() => toggleChecked(key)}
                    />
                    {hit && searchMode === "content" && (
                      <p className="px-3 pb-1 text-badge text-fg-3">
                        {t("sessionManager.matchCount", {
                          defaultValue: "{{count}} 处命中",
                          count: hit.matchCount,
                        })}
                      </p>
                    )}
                  </div>
                );
              });

              if (groupMode === "time") {
                return (
                  <section key={group.key} className="mb-3">
                    <h2 className="px-2 pb-1 text-badge font-medium text-fg-3">
                      {group.label}
                      <span className="ms-1.5 text-fg-3/70">
                        {group.sessions.length}
                      </span>
                    </h2>
                    <div className="flex flex-col gap-0.5">{rows}</div>
                  </section>
                );
              }

              const open = searching || expandedProjectGroups.has(group.key);
              return (
                <section key={group.key} className="mb-0.5">
                  <Collapsible
                    open={open}
                    onOpenChange={(next) => toggleProjectGroup(group.key, next)}
                  >
                    <CollapsibleTrigger asChild>
                      <button
                        type="button"
                        className="flex w-full items-center gap-1.5 rounded-control px-2 py-1.5 text-start transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        title={group.path ?? undefined}
                      >
                        <ChevronRight
                          aria-hidden="true"
                          className={cn(
                            "h-3 w-3 shrink-0 text-fg-3 transition-transform",
                            open && "rotate-90",
                          )}
                        />
                        <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
                          <span className="min-w-0 truncate text-body font-medium text-fg-1">
                            {group.label}
                          </span>
                          {group.path && (
                            <span
                              className="min-w-0 truncate text-badge text-fg-3 max-lg:hidden"
                              title={group.path}
                            >
                              {shortenHomePath(group.path)}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 text-badge text-fg-3">
                          {group.sessions.length}
                        </span>
                      </button>
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <div className="flex flex-col gap-0.5 pb-1 pt-0.5">
                        {rows}
                      </div>
                    </CollapsibleContent>
                  </Collapsible>
                </section>
              );
            })
          )}
        </div>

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
          <SessionReader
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
        building={false}
        includeThinkingDefault={settings?.exportThinking ?? false}
        includeToolInputsDefault={settings?.exportToolInputs ?? false}
        includeToolOutputsDefault={settings?.exportToolOutputs ?? false}
        includeSystemDefault={settings?.exportSystem ?? false}
        includeModelDefault={settings?.exportModel ?? false}
        preferredFormat={settings?.exportFormat ?? "session2md"}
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

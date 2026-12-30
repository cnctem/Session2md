import {
  memo,
  useCallback,
  useMemo,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Checkbox, type CheckedState } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { SessionContentHit, SessionMeta } from "@/types";

import { SessionItem } from "./SessionItem";
import { getSessionKey, shortenHomePath } from "./utils";

export type SessionGroupMode = "time" | "project";

export interface SessionListGroup {
  key: string;
  label: string;
  path: string | null;
  sessions: SessionMeta[];
}

interface SessionListProps {
  groups: SessionListGroup[];
  groupMode: SessionGroupMode;
  /** 搜索时所有项目分组都展开，否则按用户手动折叠状态。 */
  searching: boolean;
  expandedProjectGroups: Set<string>;
  onToggleProjectGroup: (key: string, open: boolean) => void;
  selectedKey: string | null;
  selectionMode: boolean;
  checkedKeys: Set<string>;
  compact: boolean;
  contentHits: Record<string, SessionContentHit>;
  searchMode: "metadata" | "content";
  onSelect: (session: SessionMeta) => void;
  onToggleChecked: (session: SessionMeta) => void;
  onSetChecked: (sessions: SessionMeta[], checked: boolean) => void;
  loading: boolean;
  loadingLabel: string;
  emptyLabel: string;
}

type SessionListRow =
  | { kind: "time"; key: string; label: string; count: number }
  | { kind: "project"; key: string; group: SessionListGroup; open: boolean }
  | {
      kind: "session";
      key: string;
      session: SessionMeta;
      hit?: SessionContentHit;
    };

export function selectionState(
  sessions: SessionMeta[],
  checkedKeys: Set<string>,
): CheckedState {
  let count = 0;
  for (const session of sessions) {
    if (checkedKeys.has(getSessionKey(session))) count++;
  }
  if (!count) return false;
  return count === sessions.length ? true : "indeterminate";
}

/** 分组标题固定高度，便于虚拟列表估算。 */
const TIME_HEADER_HEIGHT = 36;
const PROJECT_HEADER_HEIGHT = 36;
/** 会话行高度会由 ResizeObserver 实测修正；命中摘录会额外多一行。 */
const SESSION_ROW_HEIGHT = 64;
const SESSION_HIT_ROW_HEIGHT = 84;

/** 正文搜索命中按会话文件聚合，同一会话文件只有一个命中。 */
const contentHitKey = (providerId: string, sourcePath?: string | null) =>
  `${providerId}:${sourcePath ?? ""}`;

const hitOf = (
  session: SessionMeta,
  contentHits: Record<string, SessionContentHit>,
) => contentHits[contentHitKey(session.providerId, session.sourcePath)];

/**
 * 会话列表：把分组和会话拍平成一列交给虚拟列表，只渲染可视区域。
 *
 * 这样选中/勾选/流式消息更新时不必 reconcile 全部会话行；`SessionItem`
 * 仍然由 memo 兜底，配合页面传入的稳定回调，只有属性真正变化的行会重渲染。
 *
 * ↑/↓ 在会话行之间移动（跳过分组标题和折叠分组里的会话），仅当焦点在列表
 * 内时生效：不注册全局监听，阅读区里的 ↑/↓ 仍然是原生滚动。
 */
export const SessionList = memo(function SessionList({
  groups,
  groupMode,
  searching,
  expandedProjectGroups,
  onToggleProjectGroup,
  selectedKey,
  selectionMode,
  checkedKeys,
  compact,
  contentHits,
  searchMode,
  onSelect,
  onToggleChecked,
  onSetChecked,
  loading,
  loadingLabel,
  emptyLabel,
}: SessionListProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const rows = useMemo<SessionListRow[]>(() => {
    const next: SessionListRow[] = [];
    for (const group of groups) {
      if (groupMode === "time") {
        next.push({
          kind: "time",
          key: `time:${group.key}`,
          label: group.label,
          count: group.sessions.length,
        });
        for (const session of group.sessions) {
          next.push({
            kind: "session",
            key: getSessionKey(session),
            session,
            hit:
              searchMode === "content"
                ? hitOf(session, contentHits)
                : undefined,
          });
        }
        continue;
      }

      const open = searching || expandedProjectGroups.has(group.key);
      next.push({
        kind: "project",
        key: `project:${group.key}`,
        group,
        open,
      });
      if (!open) continue;
      for (const session of group.sessions) {
        next.push({
          kind: "session",
          key: getSessionKey(session),
          session,
          hit:
            searchMode === "content" ? hitOf(session, contentHits) : undefined,
        });
      }
    }
    return next;
  }, [
    contentHits,
    expandedProjectGroups,
    groupMode,
    groups,
    searchMode,
    searching,
  ]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const row = rows[index];
      if (row?.kind === "time") return TIME_HEADER_HEIGHT;
      if (row?.kind === "project") return PROJECT_HEADER_HEIGHT;
      return row?.kind === "session" && row.hit
        ? SESSION_HIT_ROW_HEIGHT
        : SESSION_ROW_HEIGHT;
    },
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 8,
    paddingStart: 8,
    paddingEnd: 8,
  });

  /** 拍平列表里的会话行：↑/↓ 只在这些行之间移动，分组标题不算一步。 */
  const sessionRows = useMemo(
    () =>
      rows.flatMap((row, rowIndex) =>
        row.kind === "session" ? [{ rowIndex, session: row.session }] : [],
      ),
    [rows],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.defaultPrevented ||
        selectionMode ||
        sessionRows.length === 0
      ) {
        return;
      }

      const delta = event.key === "ArrowDown" ? 1 : -1;
      const current = sessionRows.findIndex(
        (entry) => getSessionKey(entry.session) === selectedKey,
      );
      let targetIndex: number;
      if (current >= 0) {
        // 到顶/到底时保持 index 越界，下面直接放行原生滚动
        targetIndex = current + delta;
      } else {
        // 当前会话被折叠在收起的分组里：以可视区锚点继续，按键不至于没反应
        const anchor = virtualizer.range?.startIndex ?? 0;
        if (delta > 0) {
          targetIndex = sessionRows.findIndex(
            (entry) => entry.rowIndex >= anchor,
          );
          if (targetIndex < 0) targetIndex = 0;
        } else {
          targetIndex = -1;
          for (let index = sessionRows.length - 1; index >= 0; index -= 1) {
            if (sessionRows[index].rowIndex <= anchor) {
              targetIndex = index;
              break;
            }
          }
          if (targetIndex < 0) targetIndex = sessionRows.length - 1;
        }
      }

      const target = sessionRows[targetIndex];
      if (!target) return;

      event.preventDefault();
      onSelect(target.session);
      virtualizer.scrollToIndex(target.rowIndex, { align: "auto" });
      // 选择由父组件异步落地；等虚拟列表把目标行滚进来后再交给它焦点，
      // 否则接着按 Enter/Space 还会作用在旧行上。
      window.requestAnimationFrame(() => {
        scrollRef.current
          ?.querySelector<HTMLElement>(
            `[data-index="${target.rowIndex}"] [role="button"]`,
          )
          ?.focus();
      });
    },
    [onSelect, selectedKey, selectionMode, sessionRows, virtualizer],
  );

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto px-2"
      data-compact={compact ? "true" : undefined}
      onKeyDown={handleKeyDown}
    >
      {loading ? (
        <p
          role="status"
          className="flex items-center gap-2 p-4 text-caption text-fg-3"
        >
          <Loader2
            aria-hidden
            className="h-4 w-4 animate-spin motion-reduce:animate-none"
          />
          {loadingLabel}
        </p>
      ) : rows.length === 0 ? (
        <p className="p-4 text-caption text-fg-3">{emptyLabel}</p>
      ) : (
        <div
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const row = rows[virtualRow.index];
            if (!row) return null;

            let content: ReactNode;
            if (row.kind === "time") {
              content = (
                <h2 className="flex h-9 items-end px-2 pb-1 text-badge font-medium text-fg-3">
                  {row.label}
                  <span className="ms-1.5 text-fg-3/70">{row.count}</span>
                </h2>
              );
            } else if (row.kind === "project") {
              content = (
                <div className="flex h-9 items-center">
                  {selectionMode && (
                    <Checkbox
                      className="ms-3 shrink-0"
                      aria-label={t(
                        "sessionManager.selectDirectoryGroupForBatch",
                        { directory: row.group.label },
                      )}
                      checked={selectionState(row.group.sessions, checkedKeys)}
                      onCheckedChange={(checked) =>
                        onSetChecked(row.group.sessions, checked)
                      }
                    />
                  )}
                  <button
                    type="button"
                    aria-expanded={row.open}
                    onClick={() =>
                      onToggleProjectGroup(row.group.key, !row.open)
                    }
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-control px-2 py-1.5 text-start transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    title={row.group.path ?? undefined}
                  >
                    <ChevronRight
                      aria-hidden="true"
                      className={cn(
                        "h-3 w-3 shrink-0 text-fg-3 transition-transform",
                        row.open && "rotate-90",
                      )}
                    />
                    <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
                      <span className="min-w-0 truncate text-body font-medium text-fg-1">
                        {row.group.label}
                      </span>
                      {row.group.path && (
                        <span
                          className="min-w-0 truncate text-badge text-fg-3 max-lg:hidden"
                          title={row.group.path}
                        >
                          {shortenHomePath(row.group.path)}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-badge text-fg-3">
                      {row.group.sessions.length}
                    </span>
                  </button>
                </div>
              );
            } else {
              const key = getSessionKey(row.session);
              const hit = row.hit;
              content = (
                <div className="pb-0.5">
                  <SessionItem
                    session={row.session}
                    active={key === selectedKey}
                    selectionMode={selectionMode}
                    checked={checkedKeys.has(key)}
                    compact={compact}
                    onSelect={onSelect}
                    onToggleChecked={onToggleChecked}
                  />
                  {hit && (
                    <p className="px-3 pb-1 text-badge text-fg-3">
                      {t("sessionManager.matchCount", {
                        defaultValue: "{{count}} 处命中",
                        count: hit.matchCount,
                      })}
                    </p>
                  )}
                </div>
              );
            }

            return (
              <div
                key={virtualRow.key}
                data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                className="absolute inset-x-0 top-0"
                style={{ transform: `translateY(${virtualRow.start}px)` }}
              >
                {content}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

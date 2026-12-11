import { memo, type CSSProperties, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  Menu,
  MoreHorizontal,
  PanelRight,
  Search,
  X,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HoverTip } from "@/components/ui/hover-tip";
import { fieldClass } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { SessionMeta, TurnIndex } from "@/types";
import { sessionMenuItemClass } from "../sessionMenu";
import {
  canDeleteSession,
  nativeDeleteHintKey,
  formatClock,
  formatShortDateTime,
} from "../utils";
import { useReaderContext } from "./context";
import { useReaderT } from "./i18n";
import { PathChip } from "./PathChip";
import { SessionOutlinePanel } from "./SessionOutlinePanel";
import { formatDuration } from "./toolSummary";
import type { SessionTurn } from "./turns";

export const readerIconButton =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-fg-2 transition-colors hover:bg-subtle hover:text-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";

// ─── 信息栏 + 阅读工具 ────────────────────────────────────────────────────

/** 「10月2日 15:25 → 17:33」+ 时长 */
const formatRange = (created?: number, last?: number) => {
  if (!created && !last) return { range: "", duration: null };
  if (!created || !last || created === last) {
    return { range: formatShortDateTime(last ?? created), duration: null };
  }
  const sameDay =
    new Date(created).toDateString() === new Date(last).toDateString();
  return {
    range: `${formatShortDateTime(created)} → ${
      sameDay ? formatClock(last) : formatShortDateTime(last)
    }`,
    duration: last > created ? formatDuration(last - created) : null,
  };
};

export interface FindState {
  open: boolean;
  query: string;
  current: number;
  total: number;
}

export interface SessionReaderToolbarProps {
  session: SessionMeta;
  /** 会话标题（更多菜单的无障碍名称用） */
  title: string;
  failed: boolean;
  /** 轮次索引（提问目录、次数统计） */
  turnIndex: TurnIndex[];
  messageCount: number;
  model?: string;
  progress: { loaded: number; total: number | null } | null;
  /** 窄于 lg 断点的紧凑布局：目录入口改用悬浮面板 */
  compact: boolean;
  /** 悬浮目录面板里展示的轮次（用户和 Agent 双方都要） */
  turns: SessionTurn[];
  activeTurn: number;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  outlinePanelOpen: boolean;
  onOutlinePanelOpenChange: (open: boolean) => void;
  onJumpQuestion: (turn: SessionTurn) => void;
  onJumpReply: (turn: SessionTurn) => void;
  find: FindState;
  findInputRef: RefObject<HTMLInputElement>;
  findButtonRef: RefObject<HTMLButtonElement>;
  onOpenFind: () => void;
  onCloseFind: () => void;
  onFindQueryChange: (query: string) => void;
  onStepFind: (delta: number) => void;
  /** 导出为 Markdown 文件（和查找、更多放在同一行） */
  onExportMarkdown: () => void;
  /** 更多菜单：复制整段、导出、含思考、复制 ID / 路径、重读、删除 */
  includeThinking: boolean;
  onIncludeThinkingChange: (value: boolean) => void;
  canCopyMarkdown: boolean;
  onCopy: (text: string, message: string) => void;
  onCopyMarkdown: () => void;
  onReload: () => void;
  onDelete: () => void;
}

export const SessionReaderToolbar = memo(function SessionReaderToolbar({
  session,
  title,
  failed,
  turnIndex,
  messageCount,
  model,
  progress,
  compact,
  turns,
  activeTurn,
  outlineOpen,
  onToggleOutline,
  outlinePanelOpen,
  onOutlinePanelOpenChange,
  onJumpQuestion,
  onJumpReply,
  find,
  findInputRef,
  findButtonRef,
  onOpenFind,
  onCloseFind,
  onFindQueryChange,
  onStepFind,
  onExportMarkdown,
  includeThinking,
  onIncludeThinkingChange,
  canCopyMarkdown,
  onCopy,
  onCopyMarkdown,
  onReload,
  onDelete,
}: SessionReaderToolbarProps) {
  const { t } = useTranslation();
  const rt = useReaderT();
  const { style } = useReaderContext();
  const { range, duration } = formatRange(
    session.createdAt,
    session.lastActiveAt,
  );
  const toolCount = turnIndex.reduce((sum, item) => sum + item.stepCount, 0);
  const command = session.resumeCommand;
  const deletable = canDeleteSession(session);
  // 只能在原软件里删的会话：说明去哪里删（与列表项的提示同一来源）
  const deleteHintKey = nativeDeleteHintKey(session);

  const moreMenu = (
    <DropdownMenu>
      <HoverTip content={t("common.more", { defaultValue: "更多" })}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            id="session-reader-more"
            aria-label={t("sessionManager.moreFor", {
              defaultValue: "{{title}} 的更多操作",
              title,
            })}
            className={cn(readerIconButton, "h-8 w-8")}
          >
            <MoreHorizontal className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </DropdownMenuTrigger>
      </HoverTip>
      <DropdownMenuContent
        align="end"
        className="w-[230px] rounded-panel p-1 shadow-v7-md"
      >
        <DropdownMenuItem
          className={sessionMenuItemClass}
          disabled={!canCopyMarkdown}
          onSelect={onCopyMarkdown}
        >
          {t("sessionManager.copyAsMarkdown", {
            defaultValue: "复制整段为 Markdown",
          })}
        </DropdownMenuItem>
        <DropdownMenuItem
          className={sessionMenuItemClass}
          disabled={!canCopyMarkdown}
          onSelect={onExportMarkdown}
        >
          {rt("exportMarkdown")}
        </DropdownMenuItem>
        <DropdownMenuCheckboxItem
          // 左边留出勾选标记的位置，避免和文字重叠
          className={cn(sessionMenuItemClass, "ps-8")}
          checked={includeThinking}
          onCheckedChange={(value) => onIncludeThinkingChange(value === true)}
          onSelect={(event) => event.preventDefault()}
        >
          {rt("copyWithThinking")}
        </DropdownMenuCheckboxItem>
        <DropdownMenuItem
          className={sessionMenuItemClass}
          onSelect={() =>
            onCopy(
              session.sessionId,
              t("sessionManager.sessionIdCopied", {
                defaultValue: "已复制会话 ID",
              }),
            )
          }
        >
          {t("sessionManager.copySessionId", { defaultValue: "复制会话 ID" })}
        </DropdownMenuItem>
        <DropdownMenuItem
          className={sessionMenuItemClass}
          disabled={!session.sourcePath}
          onSelect={() =>
            session.sourcePath &&
            onCopy(
              session.sourcePath,
              t("sessionManager.sourcePathCopied", {
                defaultValue: "已复制源文件路径",
              }),
            )
          }
        >
          {t("sessionManager.copySourcePath", {
            defaultValue: "复制源文件路径",
          })}
        </DropdownMenuItem>
        <DropdownMenuItem className={sessionMenuItemClass} onSelect={onReload}>
          {t("sessionManager.reload", { defaultValue: "重新读取" })}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className={cn(
            sessionMenuItemClass,
            deletable ? "text-danger-text" : "text-fg-3",
          )}
          disabled={!deletable}
          onSelect={onDelete}
        >
          {t("sessionManager.deleteEllipsis", { defaultValue: "删除…" })}
        </DropdownMenuItem>
        {!deletable && deleteHintKey && (
          <p className="px-2.5 pb-1.5 text-caption text-fg-2">
            {t(deleteHintKey)}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-b border-border py-2 pe-4 ps-6">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-72 items-center gap-2">
          {session.projectDir ? (
            <PathChip
              path={session.projectDir}
              className="min-w-0 max-w-full"
            />
          ) : (
            <span className="shrink-0 text-caption text-fg-2">
              {t("sessionManager.unknownDirectory", {
                defaultValue: "未知目录",
              })}
            </span>
          )}
          {/* 复制恢复命令：紧跟在路径胶囊右边，有命令才显示 */}
          {command && (
            <span className="inline-flex max-w-full shrink-0 items-center rounded-control border border-border bg-subtle align-baseline text-caption text-fg-1">
              <button
                type="button"
                title={command}
                aria-label={t("sessionManager.copyResumeCommand", {
                  defaultValue: "复制恢复命令",
                })}
                onClick={() =>
                  onCopy(
                    command,
                    t("sessionManager.resumeCopiedNoLaunch", {
                      defaultValue: "已复制恢复命令, 请粘贴到终端运行",
                    }),
                  )
                }
                className="inline-flex min-w-0 items-center gap-1 rounded-control py-px pe-1.5 ps-1.5 transition-colors hover:bg-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Copy aria-hidden className="size-3 shrink-0 text-fg-3" />
                <span className="truncate">
                  {t("sessionManager.copyResumeCommand", {
                    defaultValue: "复制恢复命令",
                  })}
                </span>
              </button>
            </span>
          )}
        </div>

        {/* 查找放在这一组最左侧：查找栏展开时向左长，右边的图标不动 */}
        <div className="flex min-w-0 shrink-0 items-center gap-0.5">
          {!failed && (
            <>
              {find.open ? (
                <div
                  role="search"
                  aria-label={t("sessionManager.findInSession", {
                    defaultValue: "在会话中查找",
                  })}
                  className="flex shrink-0 items-center gap-0.5"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      onCloseFind();
                    } else if (event.key === "Enter") {
                      event.preventDefault();
                      onStepFind(event.shiftKey ? -1 : 1);
                    }
                  }}
                >
                  <div className="relative w-[148px]">
                    <Search
                      aria-hidden="true"
                      className="pointer-events-none absolute start-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-3"
                      strokeWidth={1.5}
                    />
                    <input
                      ref={findInputRef}
                      type="text"
                      value={find.query}
                      onChange={(event) =>
                        onFindQueryChange(event.target.value)
                      }
                      aria-label={t("sessionManager.findLabel", {
                        defaultValue: "查找内容",
                      })}
                      placeholder={t("sessionManager.findShort", {
                        defaultValue: "查找",
                      })}
                      autoComplete="off"
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      className={cn(fieldClass, "h-7 pe-2 ps-7 text-caption")}
                    />
                  </div>
                  <span
                    role="status"
                    className="min-w-12 text-center text-caption tabular-nums text-fg-2"
                  >
                    {find.query.trim() ? `${find.current} / ${find.total}` : ""}
                  </span>
                  <button
                    type="button"
                    aria-label={t("sessionManager.findPrev", {
                      defaultValue: "上一个匹配",
                    })}
                    disabled={!find.total}
                    onClick={() => onStepFind(-1)}
                    className={readerIconButton}
                  >
                    <ArrowUp className="h-[15px] w-[15px]" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("sessionManager.findNext", {
                      defaultValue: "下一个匹配",
                    })}
                    disabled={!find.total}
                    onClick={() => onStepFind(1)}
                    className={readerIconButton}
                  >
                    <ArrowDown
                      className="h-[15px] w-[15px]"
                      strokeWidth={1.5}
                    />
                  </button>
                  <button
                    type="button"
                    aria-label={t("sessionManager.findClose", {
                      defaultValue: "关闭查找",
                    })}
                    onClick={onCloseFind}
                    className={readerIconButton}
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                </div>
              ) : (
                <HoverTip
                  content={t("sessionManager.findShort", {
                    defaultValue: "查找",
                  })}
                >
                  <button
                    ref={findButtonRef}
                    type="button"
                    aria-label={t("sessionManager.findInSession", {
                      defaultValue: "在会话中查找",
                    })}
                    aria-expanded={false}
                    onClick={onOpenFind}
                    className={cn(readerIconButton, "h-8 w-8")}
                  >
                    <Search className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                </HoverTip>
              )}
              {compact ? (
                <Popover
                  open={outlinePanelOpen}
                  onOpenChange={onOutlinePanelOpenChange}
                >
                  <HoverTip content={rt("outlineToggle")}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        aria-label={rt("outlineToggle")}
                        aria-haspopup="dialog"
                        aria-expanded={outlinePanelOpen}
                        className={cn(
                          readerIconButton,
                          "h-8 w-8",
                          outlinePanelOpen && "bg-selected text-fg-1",
                        )}
                      >
                        <Menu className="h-4 w-4" strokeWidth={1.5} />
                      </button>
                    </PopoverTrigger>
                  </HoverTip>
                  <PopoverContent
                    align="end"
                    sideOffset={6}
                    collisionPadding={12}
                    aria-label={rt("outlineTitle")}
                    data-session-outline-panel
                    className="flex max-h-[min(70vh,560px)] w-[300px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-panel border-border bg-surface p-0 shadow-v7-md"
                    style={
                      {
                        "--reader-accent": `var(${style.accentVar})`,
                      } as CSSProperties
                    }
                  >
                    <SessionOutlinePanel
                      turns={turns}
                      activeTurn={activeTurn}
                      onJumpQuestion={(turn) => {
                        onOutlinePanelOpenChange(false);
                        onJumpQuestion(turn);
                      }}
                      onJumpReply={(turn) => {
                        onOutlinePanelOpenChange(false);
                        onJumpReply(turn);
                      }}
                      onClose={() => onOutlinePanelOpenChange(false)}
                    />
                  </PopoverContent>
                </Popover>
              ) : (
                <HoverTip content={rt("outlineToggle")}>
                  <button
                    type="button"
                    aria-label={rt("outlineToggle")}
                    aria-pressed={outlineOpen}
                    onClick={onToggleOutline}
                    className={cn(
                      readerIconButton,
                      "h-8 w-8 max-lg:hidden",
                      outlineOpen && "bg-selected text-fg-1",
                    )}
                  >
                    <PanelRight className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                </HoverTip>
              )}
              <HoverTip content={rt("exportMarkdown")}>
                <button
                  type="button"
                  aria-label={rt("exportMarkdown")}
                  disabled={turnIndex.length === 0}
                  onClick={onExportMarkdown}
                  className={cn(readerIconButton, "h-8 w-8")}
                >
                  <Download className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </HoverTip>
            </>
          )}
          {moreMenu}
        </div>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-caption tabular-nums text-fg-2">
        {range && (
          <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
            <span className="[overflow-wrap:anywhere]">{range}</span>
            {duration && (
              <span className="whitespace-nowrap">({duration})</span>
            )}
          </span>
        )}
        {!failed && progress && (
          <span role="status">
            {progress.total !== null
              ? rt("loadingProgress", {
                  loaded: progress.loaded,
                  total: progress.total,
                })
              : t("sessionManager.loadingMessages", {
                  defaultValue: "加载会话内容中...",
                })}
          </span>
        )}
        {!failed && !progress && messageCount > 0 && (
          <span
            className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1"
            title={rt("turnsCount", {
              turns: turnIndex.length,
              messages: messageCount,
            })}
          >
            <span className="whitespace-nowrap">
              {rt("questionsCount", { count: turnIndex.length })}
            </span>
            {toolCount > 0 && (
              <span className="whitespace-nowrap">
                {rt("toolsCount", { count: toolCount })}
              </span>
            )}
          </span>
        )}
        {model && (
          <span className="min-w-0 [overflow-wrap:anywhere]">{model}</span>
        )}
      </div>
    </div>
  );
});

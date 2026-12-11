import { memo, useEffect, useMemo, useRef } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { useReaderT } from "./i18n";
import { SessionOutlineQuestion, SessionOutlineReply } from "./SessionOutline";
import type { SessionTurn } from "./turns";

export interface SessionOutlinePanelProps {
  turns: SessionTurn[];
  /** 正文当前停在哪一轮（turns 下标），高亮并滚到可见 */
  activeTurn: number;
  onJumpQuestion: (turn: SessionTurn) => void;
  onJumpReply: (turn: SessionTurn) => void;
  onClose: () => void;
}

/**
 * 紧凑布局（视口窄于 lg 断点）下的迷你对话目录：入口收进顶栏，点开后以
 * 悬浮面板展示。和右侧目录一样把一轮拆成「你」和 Agent 两条，但省略
 * 「你 · 时间」「N 步」这类小字元信息行，也不显示 Agent 头像和空回复。
 */
export const SessionOutlinePanel = memo(function SessionOutlinePanel({
  turns,
  activeTurn,
  onJumpQuestion,
  onJumpReply,
  onClose,
}: SessionOutlinePanelProps) {
  const { t } = useTranslation();
  const rt = useReaderT();
  const listRef = useRef<HTMLElement>(null);

  const entries = useMemo(
    () =>
      turns.filter(
        (turn) => Boolean(turn.question) || Boolean(turn.final?.text.trim()),
      ),
    [turns],
  );

  // 打开面板或正文换轮时，把当前条目滚进面板视野
  useEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>(
      `[data-outline-turn="${activeTurn}"]`,
    );
    if (!list || !item) return;
    const top = item.offsetTop - list.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < list.scrollTop) {
      list.scrollTop = top;
    } else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  }, [activeTurn]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center border-b border-border px-3">
        <h2 className="m-0 flex min-w-0 flex-1 items-center gap-1.5 text-caption font-semibold text-fg-2">
          <span className="truncate">{rt("outlineTitle")}</span>
          <span className="font-normal tabular-nums text-fg-3">
            {entries.length}
          </span>
        </h2>
        <button
          type="button"
          aria-label={t("common.close", { defaultValue: "关闭" })}
          onClick={onClose}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-fg-3 transition-colors hover:bg-subtle hover:text-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.5} />
        </button>
      </div>

      <nav
        ref={listRef}
        aria-label={rt("outlineTitle")}
        className="min-h-0 flex-1 overflow-y-auto scroll-stable overscroll-contain px-2 py-2"
      >
        {entries.length === 0 ? (
          <p className="m-0 px-2 py-3 text-caption text-fg-3">
            {t("sessionManager.emptySession", {
              defaultValue: "这个会话没有可显示的消息",
            })}
          </p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-1 p-0">
            {entries.map((turn) => {
              const active = turn.index === activeTurn;
              return (
                <li
                  key={turn.key}
                  data-outline-turn={turn.index}
                  className={cn(
                    "relative flex flex-col gap-1 rounded-panel px-1.5 py-1.5 transition-colors",
                    active && "bg-subtle",
                  )}
                >
                  {active && (
                    <span
                      aria-hidden
                      className="absolute inset-y-2 start-0 w-[2px] rounded-full bg-[var(--reader-accent)]"
                    />
                  )}
                  <SessionOutlineQuestion
                    turn={turn}
                    active={active}
                    onJump={onJumpQuestion}
                    wide
                    hideMeta
                  />
                  <SessionOutlineReply
                    turn={turn}
                    onJump={onJumpReply}
                    hideMeta
                    hideAvatar
                    hideEmpty
                  />
                </li>
              );
            })}
          </ol>
        )}
      </nav>
    </div>
  );
});

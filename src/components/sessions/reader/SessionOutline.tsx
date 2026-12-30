import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Bookmark } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { formatMessageTime } from "../utils";
import { useReaderT } from "./i18n";
import { SessionAgentAvatar } from "./SessionAgentAvatar";
import { isFailureStep } from "./toolSummary";
import type { SessionTurn, TurnChapter } from "./turns";

/** 目录里每条最多显示的字数：再多也只是两行截断，没必要整段传给 DOM */
const SNIPPET_CHARS = 160;

/** 去掉 Markdown 记号，只留可读文字作目录摘要 */
const toSnippet = (text: string) =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // 只去掉 Markdown 记号；_ 和 - 常在标识符里（tokio_util、foo-bar），保留
    .replace(/[#>*`~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SNIPPET_CHARS);

export interface SessionOutlineQuestionProps {
  turn: SessionTurn;
  active: boolean;
  onJump: (turn: SessionTurn) => void;
  /** 悬浮面板里空间更宽，气泡也可以放宽一些 */
  wide?: boolean;
  /** 悬浮面板里省略「你 · 时间」小字行 */
  hideMeta?: boolean;
}

/**
 * 「你的提问」条目：靠右的小气泡，和正文提问同色。
 * 侧栏目录和紧凑布局的悬浮面板共用，保证两处视觉一致。
 */
export const SessionOutlineQuestion = memo(function SessionOutlineQuestion({
  turn,
  active,
  onJump,
  wide = false,
  hideMeta = false,
}: SessionOutlineQuestionProps) {
  const { t } = useTranslation();
  const rt = useReaderT();
  const question = turn.question;
  if (!question) return null;
  const text = toSnippet(question.text);

  return (
    <button
      type="button"
      onClick={() => onJump(turn)}
      aria-current={active ? "true" : undefined}
      className="group/outline flex min-w-0 flex-col items-end gap-0.5 self-end rounded-control text-end focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {!hideMeta && (
        <span className="text-[11px] tabular-nums text-fg-3">
          {t("sessionManager.you", { defaultValue: "你" })}
          {question.ts ? ` · ${formatMessageTime(question.ts)}` : ""}
        </span>
      )}
      {/* 人的输入：靠右的小气泡，和正文提问同色 */}
      <span
        className={cn(
          "line-clamp-2 break-words rounded-[10px] rounded-se-[3px] px-2 py-1 text-start text-caption text-fg-1 transition-[filter] group-hover/outline:brightness-110",
          wide ? "max-w-[240px]" : "max-w-[200px]",
        )}
        style={{
          background:
            "color-mix(in srgb, var(--reader-accent) 14%, var(--bg-subtle))",
        }}
      >
        {text || rt("outlineEmptyQuestion")}
      </span>
    </button>
  );
});

export interface SessionOutlineReplyProps {
  turn: SessionTurn;
  onJump: (turn: SessionTurn) => void;
  /** 悬浮面板里省略「N 步 / 失败」小字行 */
  hideMeta?: boolean;
  /** 悬浮面板里不显示 Agent 头像 */
  hideAvatar?: boolean;
  /** 没有可显示的回复时整条不渲染 */
  hideEmpty?: boolean;
}

/**
 * 「Agent 的回复」条目：靠左，带 Agent 头像，正文不加底色。
 * 侧栏目录和紧凑布局的悬浮面板共用，保证两处视觉一致。
 */
export const SessionOutlineReply = memo(function SessionOutlineReply({
  turn,
  onJump,
  hideMeta = false,
  hideAvatar = false,
  hideEmpty = false,
}: SessionOutlineReplyProps) {
  const rt = useReaderT();
  const reply = turn.final ? toSnippet(turn.final.text) : undefined;
  const steps = turn.steps.length;
  const failed = turn.aborted || turn.steps.some(isFailureStep);

  // 悬浮面板只展示真实回复；没有回复（含只有过程/中断）就整条不显示
  if (hideEmpty && !reply) return null;

  return (
    <button
      type="button"
      onClick={() => onJump(turn)}
      className="group/outline flex min-w-0 items-start gap-1.5 rounded-control text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {!hideAvatar && (
        <span className="mt-0.5 origin-top-left scale-[0.72]">
          <SessionAgentAvatar />
        </span>
      )}
      <span
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-0.5",
          !hideAvatar && "-ms-1.5",
        )}
      >
        {!hideMeta && (
          <span className="flex items-center gap-1 text-[11px] tabular-nums text-fg-3">
            {steps > 0 && rt("outlineSteps", { count: steps })}
            {failed && (
              <span
                aria-label={rt("outlineFailed")}
                className="h-1.5 w-1.5 rounded-full bg-danger"
              />
            )}
          </span>
        )}
        <span
          className={cn(
            "line-clamp-2 break-words text-caption transition-colors group-hover/outline:text-fg-1",
            reply ? "text-fg-2" : "italic text-fg-3",
          )}
        >
          {reply ||
            (turn.aborted ? rt("outlineAborted") : rt("outlineNoReply"))}
        </span>
      </span>
    </button>
  );
});

export interface SessionOutlineProps {
  turns: SessionTurn[];
  /** 正文当前停在哪一轮（turns 下标），高亮并滚到可见 */
  activeTurn: number;
  onJumpQuestion: (turn: SessionTurn) => void;
  onJumpReply: (turn: SessionTurn) => void;
  onJumpChapter: (turn: SessionTurn, chapter: TurnChapter) => void;
}

/**
 * 右侧对话目录：每轮拆成「你」和 Agent 两条，和正文一样人靠右、Agent 靠左，
 * 一眼分清谁说了什么；点哪条跳到正文对应位置，滚动正文时跟着高亮当前轮。
 * 有章节标记的轮，章节标题列在这一轮最前面，点了跳到正文里的章节行。
 */
export const SessionOutline = memo(function SessionOutline({
  turns,
  activeTurn,
  onJumpQuestion,
  onJumpReply,
  onJumpChapter,
}: SessionOutlineProps) {
  const rt = useReaderT();
  const listRef = useRef<HTMLOListElement>(null);
  // 长会话里章节散在几百轮中间：可以只留章节，当成一份章节列表用
  const [chaptersOnly, setChaptersOnly] = useState(false);

  const entries = useMemo<SessionTurn[]>(
    () =>
      turns.filter(
        // 只有事件（模型切换、压缩等）、没有提问也没有 Agent 输出的轮不进目录
        (turn) =>
          turn.question ||
          turn.final ||
          turn.steps.length > 0 ||
          turn.chapters.length > 0 ||
          turn.aborted,
      ),
    [turns],
  );
  const chapterCount = useMemo(
    () => turns.reduce((count, turn) => count + turn.chapters.length, 0),
    [turns],
  );
  const onlyChapters = chaptersOnly && chapterCount > 0;
  const shown = useMemo(
    () =>
      onlyChapters
        ? entries.filter((turn) => turn.chapters.length > 0)
        : entries,
    [entries, onlyChapters],
  );

  // 正文滚到别的轮时，把目录里对应的条目滚进视野；只滚目录自己，不带动外层容器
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
  }, [activeTurn, onlyChapters]);

  return (
    <nav
      aria-label={rt("outlineTitle")}
      className="flex min-h-0 w-[260px] shrink-0 flex-col border-s border-border max-lg:hidden"
    >
      <div className="flex h-9 shrink-0 items-center px-4 text-caption font-semibold text-fg-2">
        {rt("outlineTitle")}
        <span className="ms-1.5 font-normal tabular-nums text-fg-3">
          {entries.length}
        </span>
        {chapterCount > 0 && (
          <button
            type="button"
            aria-pressed={onlyChapters}
            onClick={() => setChaptersOnly((only) => !only)}
            title={rt("outlineChaptersOnly")}
            className={cn(
              "ms-auto flex items-center gap-1 rounded-control px-1.5 py-0.5 text-[11px] font-normal tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              onlyChapters
                ? "bg-subtle text-fg-1"
                : "text-fg-3 hover:bg-subtle hover:text-fg-1",
            )}
          >
            <Bookmark aria-hidden className="h-3 w-3" strokeWidth={2} />
            <span className="sr-only">{rt("outlineChaptersOnly")}</span>
            {chapterCount}
          </button>
        )}
      </div>
      <ol
        ref={listRef}
        className="m-0 min-h-0 flex-1 list-none overflow-y-auto scroll-stable overscroll-contain px-2 pb-4"
      >
        {shown.map((turn) => {
          const active = turn.index === activeTurn;
          return (
            <li
              key={turn.key}
              data-outline-turn={turn.index}
              className={cn(
                "relative mb-1 flex flex-col gap-1 rounded-panel px-1.5 py-1.5 transition-colors",
                active && "bg-subtle",
              )}
            >
              {active && (
                <span
                  aria-hidden
                  className="absolute inset-y-2 start-0 w-[2px] rounded-full bg-[var(--reader-accent)]"
                />
              )}

              {turn.chapters.map((chapter) => (
                <button
                  key={chapter.id}
                  type="button"
                  onClick={() => onJumpChapter(turn, chapter)}
                  title={chapter.summary}
                  className="group/outline flex min-w-0 items-center gap-1.5 rounded-control py-0.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Bookmark
                    aria-hidden
                    className="h-3 w-3 shrink-0 text-[var(--reader-accent)]"
                    strokeWidth={2}
                  />
                  <span className="sr-only">{rt("chapter")}：</span>
                  <span className="min-w-0 truncate text-caption font-semibold text-fg-1 group-hover/outline:underline">
                    {chapter.title}
                  </span>
                </button>
              ))}

              {!onlyChapters && (
                <>
                  <SessionOutlineQuestion
                    turn={turn}
                    active={active}
                    onJump={onJumpQuestion}
                  />

                  <SessionOutlineReply turn={turn} onJump={onJumpReply} />
                </>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
});

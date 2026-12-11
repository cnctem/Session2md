import { useEffect, useState } from "react";

/**
 * 与阅读器收起「对话目录」侧栏（`max-lg:hidden`）相同的条件：视口窄于 Tailwind
 * 的 lg 断点（1024px）。会话列表在这个状态下进入紧凑布局，阅读器的目录入口
 * 同时改为悬浮面板。
 */
const COMPACT_QUERY = "(max-width: 1023.98px)";

const matchesCompact = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(COMPACT_QUERY).matches;

/** 视口是否处于收起「对话目录」侧栏的窄屏状态。 */
export function useCompactLayout(): boolean {
  const [compact, setCompact] = useState(matchesCompact);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const query = window.matchMedia(COMPACT_QUERY);
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  return compact;
}

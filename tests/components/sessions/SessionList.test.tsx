import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SessionList } from "@/components/sessions/SessionList";
import type { SessionMeta } from "@/types";

// 只返回前三个虚拟项，用来确认列表不会把全部会话都挂载出来。
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => {
    const visible = Math.min(count, 3);
    return {
      getTotalSize: () => count * 64,
      getVirtualItems: () =>
        Array.from({ length: visible }, (_, index) => ({
          index,
          key: index,
          start: index * 64,
        })),
      measureElement: () => undefined,
    };
  },
}));

const sessions: SessionMeta[] = Array.from({ length: 100 }, (_, index) => ({
  providerId: "claude",
  sessionId: `session-${index}`,
  title: `Session ${index}`,
  projectDir: "/Users/dev/project",
  createdAt: 1_700_000_000_000 - index * 1000,
  lastActiveAt: 1_700_000_000_000 - index * 1000,
  sourcePath: `/tmp/session-${index}.jsonl`,
  canDelete: true,
}));

const renderList = () =>
  render(
    <SessionList
      groups={[{ key: "today", label: "今天", path: null, sessions }]}
      groupMode="time"
      searching={false}
      expandedProjectGroups={new Set()}
      onToggleProjectGroup={() => undefined}
      selectedKey={null}
      selectionMode={false}
      checkedKeys={new Set()}
      compact={false}
      contentHits={{}}
      searchMode="metadata"
      onSelect={() => undefined}
      onToggleChecked={() => undefined}
      loading={false}
      loadingLabel="加载中…"
      emptyLabel="没有匹配的会话"
    />,
  );

describe("SessionList", () => {
  it("only mounts the rows the virtualizer reports", () => {
    renderList();

    expect(screen.getByText("今天")).toBeInTheDocument();
    expect(screen.getByText("Session 0")).toBeInTheDocument();
    expect(screen.getByText("Session 1")).toBeInTheDocument();
    expect(screen.queryByText("Session 2")).not.toBeInTheDocument();
  });
});

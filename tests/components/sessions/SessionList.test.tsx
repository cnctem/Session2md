import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  SessionList,
  type SessionGroupMode,
  type SessionListGroup,
} from "@/components/sessions/SessionList";
import { getSessionKey } from "@/components/sessions/utils";
import type { SessionMeta } from "@/types";

// 虚拟列表在 jsdom 里没有布局：默认只“挂载”前三条，导航用例再把上限调大。
const virtualizerMock = vi.hoisted(() => ({
  limit: 3,
  rangeStart: 0,
  scrollToIndex: vi.fn(),
}));

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => {
    const visible = Math.min(count, virtualizerMock.limit);
    return {
      getTotalSize: () => count * 64,
      getVirtualItems: () =>
        Array.from({ length: visible }, (_, index) => ({
          index,
          key: index,
          start: index * 64,
        })),
      measureElement: () => undefined,
      scrollToIndex: virtualizerMock.scrollToIndex,
      range: { startIndex: virtualizerMock.rangeStart, endIndex: visible - 1 },
    };
  },
}));

beforeEach(() => {
  virtualizerMock.limit = 3;
  virtualizerMock.rangeStart = 0;
});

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

const timeGroup = (items: SessionMeta[]): SessionListGroup[] => [
  { key: "today", label: "今天", path: null, sessions: items },
];

const projectGroups = (): SessionListGroup[] => [
  { key: "/a", label: "项目 A", path: "/a", sessions: [sessions[0]] },
  { key: "/b", label: "项目 B", path: "/b", sessions: [sessions[1]] },
];

const rowFor = (title: string) =>
  screen.getByText(title).closest('[role="button"]') as HTMLElement;

interface HarnessProps {
  groups: SessionListGroup[];
  initialSelected: SessionMeta;
  groupMode?: SessionGroupMode;
  expandedProjectGroups?: Set<string>;
  selectionMode?: boolean;
  onSelect?: (session: SessionMeta) => void;
}

/** 带选中状态的壳：让键盘导航真的改变 selectedKey，才能验证焦点跟随。 */
function Harness({
  groups,
  initialSelected,
  groupMode = "time",
  expandedProjectGroups = new Set(),
  selectionMode = false,
  onSelect,
}: HarnessProps) {
  const [selectedKey, setSelectedKey] = useState(
    getSessionKey(initialSelected),
  );
  return (
    <SessionList
      groups={groups}
      groupMode={groupMode}
      searching={false}
      expandedProjectGroups={expandedProjectGroups}
      onToggleProjectGroup={() => undefined}
      selectedKey={selectedKey}
      selectionMode={selectionMode}
      checkedKeys={new Set()}
      compact={false}
      contentHits={{}}
      searchMode="metadata"
      onSelect={(session) => {
        onSelect?.(session);
        setSelectedKey(getSessionKey(session));
      }}
      onToggleChecked={() => undefined}
      onSetChecked={() => undefined}
      loading={false}
      loadingLabel="加载中…"
      emptyLabel="没有匹配的会话"
    />
  );
}

const renderList = () =>
  render(
    <SessionList
      groups={timeGroup(sessions)}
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
      onSetChecked={() => undefined}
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

  it("moves selection between sessions with ArrowDown and ArrowUp", async () => {
    virtualizerMock.limit = 10;
    const onSelect = vi.fn();
    render(
      <Harness
        groups={timeGroup(sessions.slice(0, 3))}
        initialSelected={sessions[0]}
        onSelect={onSelect}
      />,
    );

    fireEvent.keyDown(rowFor("Session 0"), { key: "ArrowDown" });

    await waitFor(() => expect(rowFor("Session 1")).toHaveFocus());
    expect(onSelect).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Session 1" }),
    );
    expect(virtualizerMock.scrollToIndex).toHaveBeenCalledWith(2, {
      align: "auto",
    });
    expect(rowFor("Session 1")).toHaveAttribute("aria-current", "true");
    // 选中行已经有高亮，键盘切换时不再叠一圈蓝色 focus ring
    expect(rowFor("Session 1")).toHaveClass("focus-visible:outline-none");
    expect(rowFor("Session 0")).not.toHaveClass("focus-visible:outline-none");
    expect(rowFor("Session 0")).not.toHaveAttribute("aria-current");

    fireEvent.keyDown(rowFor("Session 1"), { key: "ArrowUp" });

    await waitFor(() => expect(rowFor("Session 0")).toHaveFocus());
    expect(rowFor("Session 0")).toHaveAttribute("aria-current", "true");
    expect(rowFor("Session 1")).not.toHaveAttribute("aria-current");
  });

  it("skips group headers and continues into the next group", async () => {
    virtualizerMock.limit = 10;
    render(
      <Harness
        groups={[
          { key: "today", label: "今天", path: null, sessions: [sessions[0]] },
          {
            key: "yesterday",
            label: "昨天",
            path: null,
            sessions: [sessions[1]],
          },
        ]}
        initialSelected={sessions[0]}
      />,
    );

    fireEvent.keyDown(rowFor("Session 0"), { key: "ArrowDown" });

    await waitFor(() => expect(rowFor("Session 1")).toHaveFocus());
    expect(rowFor("Session 1")).toHaveAttribute("aria-current", "true");
  });

  it("ignores sessions hidden in collapsed project groups", () => {
    virtualizerMock.limit = 10;
    const onSelect = vi.fn();
    render(
      <Harness
        groups={projectGroups()}
        initialSelected={sessions[0]}
        groupMode="project"
        expandedProjectGroups={new Set(["/a"])}
        onSelect={onSelect}
      />,
    );

    expect(screen.queryByText("Session 1")).not.toBeInTheDocument();
    // 列表末尾：不拦截按键，让容器自己滚动，也不改动选择
    expect(fireEvent.keyDown(rowFor("Session 0"), { key: "ArrowDown" })).toBe(
      true,
    );
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("stops at the list edges without swallowing the key", () => {
    virtualizerMock.limit = 10;
    const onSelect = vi.fn();
    render(
      <Harness
        groups={timeGroup(sessions.slice(0, 2))}
        initialSelected={sessions[0]}
        onSelect={onSelect}
      />,
    );

    expect(fireEvent.keyDown(rowFor("Session 0"), { key: "ArrowUp" })).toBe(
      true,
    );
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("does not navigate in selection mode", () => {
    virtualizerMock.limit = 10;
    const onSelect = vi.fn();
    render(
      <Harness
        groups={timeGroup(sessions.slice(0, 2))}
        initialSelected={sessions[0]}
        selectionMode
        onSelect={onSelect}
      />,
    );

    fireEvent.keyDown(rowFor("Session 0"), { key: "ArrowDown" });
    expect(onSelect).not.toHaveBeenCalled();
    expect(rowFor("Session 0")).toHaveAttribute("aria-current", "true");
  });

  it("does not navigate with modifier keys", () => {
    virtualizerMock.limit = 10;
    const onSelect = vi.fn();
    render(
      <Harness
        groups={timeGroup(sessions.slice(0, 2))}
        initialSelected={sessions[0]}
        onSelect={onSelect}
      />,
    );

    for (const modifier of ["metaKey", "ctrlKey", "altKey"] as const) {
      fireEvent.keyDown(rowFor("Session 0"), {
        key: "ArrowDown",
        [modifier]: true,
      });
    }
    expect(onSelect).not.toHaveBeenCalled();
    expect(rowFor("Session 0")).toHaveAttribute("aria-current", "true");
  });

  it("navigates from the closest visible row when the selection is collapsed", async () => {
    virtualizerMock.limit = 10;
    const onSelect = vi.fn();
    render(
      <Harness
        groups={projectGroups()}
        initialSelected={sessions[0]}
        groupMode="project"
        // 选中会话所在的 A 组被收起，B 组可见
        expandedProjectGroups={new Set(["/b"])}
        onSelect={onSelect}
      />,
    );

    expect(screen.queryByText("Session 0")).not.toBeInTheDocument();
    fireEvent.keyDown(rowFor("Session 1"), { key: "ArrowDown" });

    await waitFor(() => expect(rowFor("Session 1")).toHaveFocus());
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Session 1" }),
    );
  });
});

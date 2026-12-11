import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { sessionsApi } from "@/lib/api/sessions";
import {
  SESSION_QUERY_KEY,
  refreshSessionsForProviders,
} from "@/lib/query/sessionBrowser";
import type { SessionMeta } from "@/types";

const session = (
  providerId: string,
  sessionId: string,
  lastActiveAt: number,
): SessionMeta => ({
  canDelete: true,
  providerId,
  sessionId,
  title: sessionId,
  sourcePath: `/tmp/${sessionId}.jsonl`,
  lastActiveAt,
});

describe("refreshSessionsForProviders", () => {
  it("replaces only the rescanned providers and keeps the rest", async () => {
    const claude = session("claude", "claude-1", 1_700_000_000_000);
    const codexOld = session("codex", "codex-old", 1_700_000_100_000);
    const codexNew = session("codex", "codex-new", 1_700_000_300_000);
    const client = new QueryClient();
    client.setQueryData(SESSION_QUERY_KEY, [codexOld, claude]);
    const list = vi.spyOn(sessionsApi, "list").mockResolvedValue([codexNew]);

    await refreshSessionsForProviders(client, ["codex", "codex"]);

    expect(list).toHaveBeenCalledWith(["codex"]);
    expect(client.getQueryData(SESSION_QUERY_KEY)).toEqual([codexNew, claude]);
  });

  it("does not let a partial scan stand in for an unloaded list", async () => {
    const client = new QueryClient();
    vi.spyOn(sessionsApi, "list").mockResolvedValue([
      session("codex", "codex-new", 1),
    ]);

    await refreshSessionsForProviders(client, ["codex"]);

    expect(client.getQueryData(SESSION_QUERY_KEY)).toBeUndefined();
  });

  it("does nothing without providers", async () => {
    const client = new QueryClient();
    const list = vi.spyOn(sessionsApi, "list");

    await refreshSessionsForProviders(client, []);

    expect(list).not.toHaveBeenCalled();
  });
});

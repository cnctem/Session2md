import type { QueryClient } from "@tanstack/react-query";
import { sessionsApi } from "@/lib/api/sessions";
import type { SessionMeta } from "@/types";

/** 会话列表（侧栏）的查询键。 */
export const SESSION_QUERY_KEY = ["sessions"] as const;

const byRecency = (a: SessionMeta, b: SessionMeta) =>
  (b.lastActiveAt ?? b.createdAt ?? 0) - (a.lastActiveAt ?? a.createdAt ?? 0);

/**
 * Rescan only the given Agents and merge the result back into the session
 * list. Used when the visible Agent scope grows or one provider's configured
 * directory changes: the other sources stay cached, so filters, search, and
 * grouping keep working without a full rescan.
 */
export const refreshSessionsForProviders = async (
  queryClient: QueryClient,
  providerIds: readonly string[],
): Promise<void> => {
  const ids = [...new Set(providerIds)];
  if (!ids.length) return;
  const scope = new Set(ids);
  const fresh = await sessionsApi.list(ids);
  const current = queryClient.getQueryData<SessionMeta[]>(SESSION_QUERY_KEY);
  if (current === undefined) {
    // The list has not loaded yet. Never let a partial refresh pass for the
    // full list: refetch it when it is observed (or fetch it on first mount).
    await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
    return;
  }
  queryClient.setQueryData<SessionMeta[]>(
    SESSION_QUERY_KEY,
    [
      ...current.filter((session) => !scope.has(session.providerId)),
      ...fresh,
    ].sort(byRecency),
  );
};

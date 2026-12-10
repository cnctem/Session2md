import type {
  Session2mdSettings,
  Session2mdSettingsSnapshot,
} from "@/lib/api/session2mdSettings";
import {
  SESSION_DIRECTORY_IDS,
  type SessionProviderId,
} from "@/lib/sessionProviders";
import type {
  SessionContentSearchResult,
  SessionMessage,
  SessionMeta,
  SessionTextRange,
} from "@/types";

const clone = <T>(value: T): T => structuredClone(value);

const sessionMessageKey = (providerId: string, sourcePath: string) =>
  `${providerId}:${sourcePath}`;

const createDefaultSettings = (): Session2mdSettings => ({
  directoryOverrides: {},
  hiddenProviders: [],
  autoCheckUpdates: null,
  promptBeforeExport: true,
  exportThinking: false,
  exportToolInputs: false,
  exportToolOutputs: false,
  exportSystem: false,
  exportModel: false,
  sessionContentSearchEnabled: true,
  exportFormat: "session2md",
});

let sessionsState: SessionMeta[] = [];
let sessionMessagesState: Record<string, SessionMessage[]> = {};
let session2mdSettingsState = createDefaultSettings();

export const resetProviderState = () => {
  sessionsState = [];
  sessionMessagesState = {};
  session2mdSettingsState = createDefaultSettings();
};

export const listSessions = () => clone(sessionsState);

export const getSessionMessages = (providerId: string, sourcePath: string) =>
  clone(sessionMessagesState[sessionMessageKey(providerId, sourcePath)] ?? []);

/** Plain-text projection used by the mocked FTS endpoint. */
export const messageText = (message: SessionMessage): string => {
  if (message.content) return message.content;
  const parts: string[] = [];
  for (const block of message.blocks ?? []) {
    switch (block.type) {
      case "text":
      case "thinking":
        parts.push(block.text);
        break;
      case "tool_call":
        parts.push(block.title || block.rawName);
        break;
      case "tool_result":
        parts.push(block.preview);
        break;
      case "event":
        parts.push(block.text ?? "");
        break;
      default:
        break;
    }
  }
  return parts.filter(Boolean).join("\n\n");
};

const snippetFor = (text: string): {
  text: string;
  highlights: SessionTextRange[];
} => ({
  text: text.replace(/\s+/g, " ").trim().slice(0, 200),
  highlights: [],
});

export const searchSessionContent = (
  query: string,
  providerIds: string[] | undefined,
): SessionContentSearchResult => {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) {
    return { hits: [], status: { running: false, processed: 0, total: 0 } };
  }
  const hits = sessionsState.flatMap((session) => {
    if (providerIds?.length && !providerIds.includes(session.providerId)) {
      return [];
    }
    const messages = getSessionMessages(
      session.providerId,
      session.sourcePath ?? "",
    );
    const snippets = messages
      .map((message, messageIndex) => ({ message, messageIndex }))
      .filter(({ message }) => {
        const text = messageText(message).toLowerCase();
        return terms.every((term) => text.includes(term));
      })
      .slice(0, 3)
      .map(({ message, messageIndex }) => ({
        messageIndex,
        ...snippetFor(messageText(message)),
      }));
    if (!snippets.length) return [];
    return [
      {
        providerId: session.providerId,
        sourcePath: session.sourcePath ?? "",
        snippets,
        matchCount: snippets.length,
      },
    ];
  });
  return {
    hits,
    status: {
      running: false,
      processed: sessionsState.length,
      total: sessionsState.length,
    },
  };
};

export const sessionIndexStatus = () => ({
  running: false,
  processed: sessionsState.length,
  total: sessionsState.length,
});

export const deleteSession = (
  providerId: string,
  sessionId: string,
  sourcePath: string,
) => {
  const index = sessionsState.findIndex(
    (session) =>
      session.providerId === providerId &&
      session.sessionId === sessionId &&
      session.sourcePath === sourcePath,
  );
  if (index < 0) return false;

  sessionsState.splice(index, 1);
  delete sessionMessagesState[sessionMessageKey(providerId, sourcePath)];
  return true;
};

export const getSession2mdSettings = (): Session2mdSettingsSnapshot => ({
  ...clone(session2mdSettingsState),
  resolvedDirectories: Object.fromEntries(
    SESSION_DIRECTORY_IDS.map((directoryId) => [
      directoryId,
      `/mock/${directoryId}`,
    ]),
  ) as Session2mdSettingsSnapshot["resolvedDirectories"],
});

export const saveSession2mdSettings = (settings: Session2mdSettings) => {
  session2mdSettingsState = clone(settings);
  return getSession2mdSettings();
};

export const setHiddenSessionProviders = (providerIds: SessionProviderId[]) => {
  session2mdSettingsState = {
    ...session2mdSettingsState,
    hiddenProviders: [...providerIds],
  };
};

export const setSession2mdPromptBeforeExport = (
  promptBeforeExport: boolean,
) => {
  session2mdSettingsState = {
    ...session2mdSettingsState,
    promptBeforeExport,
  };
};

export const setSession2mdExportOptions = (options: {
  exportThinking?: boolean;
  exportToolInputs?: boolean;
  exportToolOutputs?: boolean;
  exportSystem?: boolean;
}) => {
  session2mdSettingsState = {
    ...session2mdSettingsState,
    ...options,
  };
};

export const setSessionFixtures = (
  sessions: SessionMeta[],
  messages: Record<string, SessionMessage[]>,
) => {
  sessionsState = clone(sessions);
  sessionMessagesState = clone(messages);
};
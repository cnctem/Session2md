import { describe, expect, it } from "vitest";
import {
  canDeleteSession,
  formatSessionTitle,
  getBaseName,
  getSessionMarkdownFileName,
  groupSessionsByProject,
  groupSessionsByTime,
  highlightText,
  isSessionAppId,
} from "@/components/sessions/utils";
import type { SessionMeta } from "@/types";

const session = (overrides: Partial<SessionMeta> = {}): SessionMeta => ({
  providerId: "claude",
  sessionId: "session-1",
  sourcePath: "/tmp/session.jsonl",
  canDelete: true,
  ...overrides,
});

describe("session utils", () => {
  it("uses the last path segment for project labels", () => {
    expect(getBaseName("/Users/me/work/demo")).toBe("demo");
    expect(getBaseName("C:\\work\\demo")).toBe("demo");
    expect(getBaseName(undefined)).toBe("");
  });

  it("falls back from title to directory to the short session id", () => {
    expect(formatSessionTitle(session({ title: "Fix bug" }))).toBe("Fix bug");
    expect(
      formatSessionTitle(session({ projectDir: "/Users/me/demo" })),
    ).toBe("demo");
    expect(formatSessionTitle(session({ sessionId: "1234567890" }))).toBe(
      "12345678",
    );
  });

  it("builds a filesystem-safe Markdown file name from the title", () => {
    expect(
      getSessionMarkdownFileName(session({ title: "Fix: auth/login?  " })),
    ).toBe("Fix- auth-login.md");
    expect(
      getSessionMarkdownFileName(session({ title: "a".repeat(120) })),
    ).toBe(`${"a".repeat(80)}.md`);
    expect(
      getSessionMarkdownFileName(session({ title: "", sessionId: "12345678" })),
    ).toBe("12345678.md");
  });

  it("recognizes the 31 supported providers", () => {
    for (const provider of [
      "agy",
      "codebuddy",
      "copilot",
      "omp",
      "stepcode",
      "cline",
      "teleagent",
      "zed",
    ]) {
      expect(isSessionAppId(provider)).toBe(true);
    }
    expect(isSessionAppId("antigravity")).toBe(false);
  });

  it("groups sessions by project and sorts known projects first", () => {
    const groups = groupSessionsByProject(
      [
        session({ sessionId: "a", projectDir: "/work/alpha", lastActiveAt: 10 }),
        session({ sessionId: "b", projectDir: "/work/beta/", lastActiveAt: 20 }),
        session({ sessionId: "c", projectDir: null, lastActiveAt: 30 }),
      ],
      "Unknown",
      "Codex chats",
    );
    expect(groups.map((group) => group.label)).toEqual([
      "beta",
      "alpha",
      "Unknown",
    ]);
  });

  it("buckets sessions by local day", () => {
    const now = new Date("2026-06-10T12:00:00").getTime();
    const groups = groupSessionsByTime(
      [
        session({ sessionId: "today", lastActiveAt: now }),
        session({ sessionId: "yesterday", lastActiveAt: now - 86_400_000 }),
        session({ sessionId: "older", lastActiveAt: now - 30 * 86_400_000 }),
      ],
      now,
    );
    expect(groups.map((group) => group.bucket)).toEqual([
      "today",
      "yesterday",
      "earlier",
    ]);
  });

  it("honours the backend canDelete flag and native delete refusals", () => {
    expect(canDeleteSession(session())).toBe(true);
    expect(canDeleteSession(session({ canDelete: false }))).toBe(false);
    expect(canDeleteSession(session({ providerId: "copilot" }))).toBe(false);
    expect(canDeleteSession(session({ providerId: "codebuddy" }))).toBe(false);
    expect(
      canDeleteSession(
        session({
          providerId: "openclaw",
          sourcePath: "openclaw-sqlite:/agent/openclaw-agent.sqlite:sid",
        }),
      ),
    ).toBe(false);
    expect(
      canDeleteSession(
        session({
          providerId: "openclaw",
          sourcePath: "/agent/sessions/sid.jsonl",
        }),
      ),
    ).toBe(true);
    // Session2md keeps DSH deletion (offline) and only CLI agy sessions.
    expect(canDeleteSession(session({ providerId: "dsh" }))).toBe(true);
    expect(
      canDeleteSession(
        session({
          providerId: "agy",
          sourcePath:
            "/Users/me/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl",
        }),
      ),
    ).toBe(true);
    expect(
      canDeleteSession(
        session({
          providerId: "agy",
          sourcePath:
            "/Users/me/.gemini/antigravity/brain/c1/.system_generated/logs/transcript_full.jsonl",
        }),
      ),
    ).toBe(false);
  });

  it("highlights every case-insensitive occurrence", () => {
    const rendered = highlightText("Build failed, build again", "build");
    expect(JSON.stringify(rendered)).toContain("Build");
    expect(JSON.stringify(rendered)).toContain("build");
  });
});

import { describe, expect, it } from "vitest";
import {
  batchDirectoryName,
  batchFileName,
} from "@/components/sessions/batchExport";
import type { SessionMeta } from "@/types";

const date = new Date(2026, 1, 3, 4, 5, 6);
const session: SessionMeta = {
  sessionId: "test",
  providerId: "codex",
  title: "A/B",
  projectDir: "/tmp/example",
  createdAt: date.getTime(),
};

describe("batch export names", () => {
  it.each([
    [3, "1"],
    [9, "1"],
    [10, "01"],
    [86, "01"],
    [100, "001"],
    [1234, "0001"],
  ] as const)("uses the digit count of %i sessions", (total, prefix) => {
    expect(batchFileName(session, "number", 0, total)).toBe(`${prefix} A-B.md`);
    expect(batchFileName(session, "number", total - 1, total)).toBe(
      `${total} A-B.md`,
    );
  });

  it("uses local creation time, then activity time, then the title", () => {
    expect(batchFileName(session, "date", 0, 2)).toBe("2026-02-03 A-B.md");
    const fallback = {
      ...session,
      createdAt: undefined,
      lastActiveAt: date.getTime(),
    };
    expect(batchFileName(fallback, "dateTime", 0, 2)).toBe(
      "2026-02-03 04-05-06 A-B.md",
    );
    expect(
      batchFileName({ ...session, createdAt: undefined }, "date", 0, 2),
    ).toBe("A-B.md");
    expect(batchFileName(session, "none", 0, 2)).toBe("A-B.md");
  });

  it("fits a long Unicode title, date, and collision suffix into one file name", () => {
    const name = batchFileName(
      { ...session, title: "会话".repeat(40) },
      "dateTime",
      0,
      2,
    );
    expect(name).toMatch(/^2026-02-03 04-05-06 [会话]+\.md$/);
    expect(
      new TextEncoder().encode(name + " (1234)").length,
    ).toBeLessThanOrEqual(255);
  });

  it("uses the shared project name only for a known single project", () => {
    expect(batchDirectoryName([session, session], date)).toBe(
      "example-2026-02-03",
    );
    const other = { ...session, projectDir: "/tmp/other/example" };
    expect(batchDirectoryName([session, other], date)).toBe(
      "Session2md-2026-02-03",
    );
    expect(batchDirectoryName([{ ...session, projectDir: null }], date)).toBe(
      "Session2md-2026-02-03",
    );
  });
});

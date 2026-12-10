import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionExportDialog } from "@/components/sessions/SessionExportDialog";
import type { SessionMeta } from "@/types";

const SESSION: SessionMeta = {
  providerId: "claude",
  sessionId: "session-1",
  title: "Runtime contract",
  projectDir: "/tmp/project",
  createdAt: 0,
  lastActiveAt: 0,
  sourcePath: "/tmp/project/session-1.jsonl",
  canDelete: true,
};

const OPTIONS_STORAGE_KEY = "session2md.export.options";

const renderDialog = (onExport = vi.fn().mockResolvedValue(undefined)) =>
  render(
    <SessionExportDialog
      open
      onOpenChange={() => undefined}
      session={SESSION}
      building={false}
      onExport={onExport}
    />,
  );

describe("SessionExportDialog", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("remembers the export options for the next export", async () => {
    const onExport = vi.fn().mockResolvedValue(undefined);
    const view = renderDialog(onExport);

    fireEvent.click(screen.getByRole("checkbox", { name: "包含思考内容" }));
    fireEvent.click(screen.getByRole("button", { name: "导出" }));

    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(
        "session2md",
        expect.objectContaining({ includeThinking: true }),
      ),
    );
    expect(
      JSON.parse(window.localStorage.getItem(OPTIONS_STORAGE_KEY) ?? "{}"),
    ).toMatchObject({ format: "session2md", includeThinking: true });

    view.unmount();
    renderDialog();

    expect(
      screen.getByRole("checkbox", { name: "包含思考内容" }),
    ).toBeChecked();
  });
});
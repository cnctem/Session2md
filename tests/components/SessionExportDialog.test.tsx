import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SessionExportDialog,
  type SessionExportFormat,
  type SessionExportOptions,
} from "@/components/sessions/SessionExportDialog";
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

type ExportHandler = (
  format: SessionExportFormat,
  options: SessionExportOptions,
) => Promise<void>;

const readStoredOptions = () =>
  JSON.parse(window.localStorage.getItem(OPTIONS_STORAGE_KEY) ?? "{}");

const renderDialog = (
  onExport: ExportHandler = vi.fn().mockResolvedValue(undefined),
  onOpenChange: (open: boolean) => void = vi.fn(),
) =>
  render(
    <SessionExportDialog
      open
      onOpenChange={onOpenChange}
      session={SESSION}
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

    expect(screen.getByText("markdown 文档布局契约")).toBeInTheDocument();
    expect(screen.getByText("Runtime contract")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Session2md（扁平对话）" }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "包含思考内容" }));
    await waitFor(() =>
      expect(readStoredOptions()).toMatchObject({
        format: "session2md",
        includeThinking: true,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "导出" }));

    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(
        "session2md",
        expect.objectContaining({ includeThinking: true }),
      ),
    );

    view.unmount();
    renderDialog();

    expect(
      screen.getByRole("checkbox", { name: "包含工具参数" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "包含思考内容" }),
    ).toBeChecked();
  });

  it("keeps initial focus outside the dialog", () => {
    renderDialog();

    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(false);
  });

  it("defaults to CC Switch and only offers thinking for that format", async () => {
    const onExport = vi.fn().mockResolvedValue(undefined);
    renderDialog(onExport);

    expect(
      screen.queryByRole("checkbox", { name: "包含工具参数" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/CC Switch 格式不展开工具参数和输出/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "包含思考内容" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "包含思考内容" }));
    fireEvent.click(screen.getByRole("button", { name: "导出" }));

    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(
        "reader",
        expect.objectContaining({ includeThinking: true }),
      ),
    );
  });

  it("resets the content options to their defaults", async () => {
    renderDialog();

    fireEvent.click(
      screen.getByRole("button", { name: "Session2md（扁平对话）" }),
    );
    const toolInputs = screen.getByRole("checkbox", { name: "包含工具参数" });
    const reset = screen.getByRole("button", { name: "恢复默认" });

    expect(reset).toBeDisabled();
    fireEvent.click(toolInputs);
    expect(toolInputs).toBeChecked();
    expect(reset).toBeEnabled();

    fireEvent.click(reset);

    expect(toolInputs).not.toBeChecked();
    expect(reset).toBeDisabled();
    await waitFor(() =>
      expect(readStoredOptions()).toMatchObject({ includeToolInputs: false }),
    );
  });

  it("locks the dialog while the export is in flight", async () => {
    let resolveExport: () => void = () => undefined;
    const onExport = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveExport = resolve;
        }),
    );
    const onOpenChange = vi.fn();
    renderDialog(onExport, onOpenChange);

    fireEvent.click(screen.getByRole("button", { name: "导出" }));

    expect(
      await screen.findByRole("button", { name: /导出中/ }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    resolveExport();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "导出" })).toBeEnabled(),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("stays open when the export fails", async () => {
    const onExport = vi.fn().mockRejectedValue(new Error("save failed"));
    const onOpenChange = vi.fn();
    renderDialog(onExport, onOpenChange);

    fireEvent.click(screen.getByRole("button", { name: "导出" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "导出" })).toBeEnabled(),
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByText("Runtime contract")).toBeInTheDocument();
  });
});

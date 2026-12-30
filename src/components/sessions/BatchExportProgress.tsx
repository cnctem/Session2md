import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { localFilesApi } from "@/lib/api/localFiles";
import { sessionsApi, type SessionExportDirectory } from "@/lib/api/sessions";
import type { SessionMeta } from "@/types";
import { extractErrorMessage } from "@/utils/errorUtils";
import {
  batchDirectoryName,
  batchFileName,
  type FilePrefix,
} from "./batchExport";
import type {
  SessionExportFormat,
  SessionExportOptions,
} from "./SessionExportDialog";

export interface BatchExport {
  sessions: SessionMeta[];
  buildMarkdown: (
    session: SessionMeta,
    format: SessionExportFormat,
    options: SessionExportOptions,
    signal: AbortSignal,
  ) => Promise<string>;
  onRemaining: (sessions: SessionMeta[]) => void;
}

interface ExportItem {
  session: SessionMeta;
  fileName: string;
  error?: string;
}

type Progress =
  | { type: "running"; current: number; total: number; fileName: string }
  | {
      type: "result";
      stopped: boolean;
      remaining: ExportItem[];
      total: number;
      path: string;
    };

export function useBatchExport(open: boolean) {
  const { t } = useTranslation();
  const [progress, setProgress] = useState<Progress | null>(null);
  const directory = useRef<SessionExportDirectory | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) {
      setProgress(null);
      return;
    }
    return () => {
      controller.current?.abort();
      controller.current = null;
      if (directory.current) {
        void sessionsApi
          .finishExport(directory.current.id)
          .catch((error) => toast.error(extractErrorMessage(error)));
        directory.current = null;
      }
    };
  }, [open]);

  const run = async (
    batch: BatchExport,
    prefix: FilePrefix,
    format: SessionExportFormat,
    options: SessionExportOptions,
  ) => {
    const { sessions, buildMarkdown, onRemaining } = batch;
    const total = sessions.length;
    const abort = new AbortController();
    controller.current = abort;
    const target =
      directory.current ??
      (await sessionsApi.beginExport(
        batchDirectoryName(sessions),
        t("sessionManager.batchExport.chooseDirectory"),
      ));
    if (!target) return true;
    if (abort.signal.aborted) {
      await sessionsApi.finishExport(target.id);
      return true;
    }
    directory.current = target;
    // Retry in the same folder with the original names, including their numbers.
    const items =
      progress?.type === "result"
        ? progress.remaining
        : sessions.map((session, index) => ({
            session,
            fileName: batchFileName(session, prefix, index, total),
          }));
    const failed: ExportItem[] = [];
    let processed = 0;
    for (const [index, item] of items.entries()) {
      setProgress({
        type: "running",
        current: index + 1,
        total: items.length,
        fileName: item.fileName,
      });
      try {
        const markdown = await buildMarkdown(
          item.session,
          format,
          options,
          abort.signal,
        );
        if (abort.signal.aborted) break;
        if (!markdown) throw new Error(t("sessionManager.exportEmpty"));
        await sessionsApi.writeExport(target.id, item.fileName, markdown);
      } catch (error) {
        failed.push({
          ...item,
          error: extractErrorMessage(error) || String(error),
        });
      }
      processed++;
      if (abort.signal.aborted) break;
    }
    if (!directory.current) return true;
    const remaining = failed.concat(items.slice(processed));
    onRemaining(remaining.map((item) => item.session));
    if (remaining.length) {
      setProgress({
        type: "result",
        stopped: abort.signal.aborted,
        remaining,
        total,
        path: target.path,
      });
      return false;
    }
    toast.success(t("sessionManager.batchExport.success", { count: total }), {
      duration: 5000,
      action: {
        label: t("sessionManager.openProjectDir"),
        onClick: () => openDirectory(target.path),
      },
    });
    return true;
  };

  const openDirectory = (path: string) => {
    void localFilesApi.openPath(path).catch((error) => {
      toast.error(
        t("sessionManager.openProjectDirFailed", {
          error: extractErrorMessage(error),
        }),
      );
    });
  };

  return {
    progress,
    run,
    openDirectory,
    stop: () => controller.current?.abort(),
  };
}

export function BatchExportProgress({
  progress,
  onStop,
  onClose,
  onRetry,
  onOpenDirectory,
}: {
  progress: Progress;
  onStop: () => void;
  onClose: () => void;
  onRetry: () => void;
  onOpenDirectory: (path: string) => void;
}) {
  const { t } = useTranslation();
  const [stopping, setStopping] = useState(false);
  if (progress.type === "running") {
    const { current, total, fileName } = progress;
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t("sessionManager.exporting")}</DialogTitle>
          <DialogDescription aria-live="polite" className="truncate">
            {current} / {total} · {fileName}
          </DialogDescription>
        </DialogHeader>
        <div className="px-6 pt-5">
          <progress
            aria-label={t("sessionManager.exporting")}
            className="h-2 w-full accent-blue-500"
            value={current - 1}
            max={total}
          />
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              onStop();
            }}
          >
            {t(
              stopping
                ? "sessionManager.batchExport.stopping"
                : "sessionManager.batchExport.stop",
            )}
          </Button>
        </DialogFooter>
      </>
    );
  }
  const { stopped, remaining, total, path } = progress;
  const failed = remaining.filter((item) => item.error);
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t(
            stopped
              ? "sessionManager.batchExport.stopped"
              : "sessionManager.batchExport.incomplete",
          )}
        </DialogTitle>
        <DialogDescription>
          {t("sessionManager.batchExport.summary", {
            success: total - remaining.length,
            failed: failed.length,
            pending: remaining.length - failed.length,
          })}
        </DialogDescription>
      </DialogHeader>
      {failed.length > 0 && (
        <ul className="min-h-0 space-y-3 overflow-y-auto px-6 py-4 text-caption">
          {failed.map((item, index) => (
            <li key={index} className="break-words">
              <p className="font-medium text-fg-1">{item.fileName}</p>
              <p className="text-fg-2">{item.error}</p>
            </li>
          ))}
        </ul>
      )}
      <DialogFooter>
        <Button
          variant="ghost"
          className="sm:me-auto"
          onClick={() => onOpenDirectory(path)}
        >
          {t("sessionManager.openProjectDir")}
        </Button>
        <Button variant="outline" onClick={onClose}>
          {t("common.done")}
        </Button>
        <Button
          onClick={() => {
            setStopping(false);
            onRetry();
          }}
        >
          {t(
            stopped
              ? "sessionManager.batchExport.resume"
              : "sessionManager.batchExport.retry",
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

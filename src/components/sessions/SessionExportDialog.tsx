import { useEffect, useState } from "react";
import { Info, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { SessionMeta } from "@/types";
import { extractErrorMessage } from "@/utils/errorUtils";
import { batchFileName, filePrefixes, type FilePrefix } from "./batchExport";
import {
  BatchExportProgress,
  useBatchExport,
  type BatchExport,
} from "./BatchExportProgress";

export type SessionExportFormat = "session2md" | "reader";

export interface SessionExportOptions {
  includeThinking: boolean;
  includeToolInputs: boolean;
  includeToolOutputs: boolean;
  includeSystem: boolean;
  includeModel: boolean;
}

interface StoredExportOptions extends SessionExportOptions {
  format: SessionExportFormat;
  prefix: FilePrefix;
}

interface ContentOption {
  key: keyof SessionExportOptions;
  labelKey: string;
  label: string;
  descriptionKey: string;
  description: string;
  /** 只有 Session2md 扁平格式会导出工具和系统内容 */
  session2mdOnly?: boolean;
}

const CONTENT_OPTIONS: ContentOption[] = [
  {
    key: "includeThinking",
    labelKey: "sessionManager.exportThinking",
    label: "包含思考内容",
    descriptionKey: "sessionManager.exportThinkingHint",
    description: "包含模型的思考与推理内容。",
  },
  {
    key: "includeToolInputs",
    labelKey: "sessionManager.exportToolInputs",
    label: "包含工具参数",
    descriptionKey: "sessionManager.exportToolInputsHint",
    description: "包含工具调用的命令和参数。",
    session2mdOnly: true,
  },
  {
    key: "includeToolOutputs",
    labelKey: "sessionManager.exportToolOutputs",
    label: "包含工具输出",
    descriptionKey: "sessionManager.exportToolOutputsHint",
    description: "包含工具执行结果，超长内容会读取全文。",
    session2mdOnly: true,
  },
  {
    key: "includeSystem",
    labelKey: "sessionManager.exportSystem",
    label: "包含系统消息",
    descriptionKey: "sessionManager.exportSystemHint",
    description: "包含系统提示和注入的上下文。",
    session2mdOnly: true,
  },
  {
    key: "includeModel",
    labelKey: "sessionManager.exportModel",
    label: "包含模型标签",
    descriptionKey: "sessionManager.exportModelHint",
    description: "在回复末尾标注所用的模型。",
    session2mdOnly: true,
  },
];

const EXPORT_OPTIONS_STORAGE_KEY = "session2md.export.options";

const DEFAULT_EXPORT_OPTIONS: StoredExportOptions = {
  format: "reader",
  prefix: "number",
  includeThinking: false,
  includeToolInputs: false,
  includeToolOutputs: false,
  includeSystem: false,
  includeModel: false,
};

/** 导出选项没有设置页，随对话框记住上次选择，跨重启生效。 */
const readStoredExportOptions = (): StoredExportOptions => {
  if (typeof window === "undefined") return DEFAULT_EXPORT_OPTIONS;
  try {
    const raw = window.localStorage.getItem(EXPORT_OPTIONS_STORAGE_KEY);
    if (!raw) return DEFAULT_EXPORT_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<StoredExportOptions>;
    return {
      format: parsed.format === "session2md" ? "session2md" : "reader",
      prefix: filePrefixes.find((value) => value === parsed.prefix) ?? "number",
      includeThinking: parsed.includeThinking === true,
      includeToolInputs: parsed.includeToolInputs === true,
      includeToolOutputs: parsed.includeToolOutputs === true,
      includeSystem: parsed.includeSystem === true,
      includeModel: parsed.includeModel === true,
    };
  } catch {
    return DEFAULT_EXPORT_OPTIONS;
  }
};

const storeExportOptions = (options: StoredExportOptions) => {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      EXPORT_OPTIONS_STORAGE_KEY,
      JSON.stringify(options),
    );
  } catch {
    // 隐私模式等写不了 localStorage：本次选择只在本次生效
  }
};

interface SessionExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: SessionMeta | null;
  batch?: BatchExport;
  onExport: (
    format: SessionExportFormat,
    options: SessionExportOptions,
  ) => Promise<void>;
}

export function SessionExportDialog({
  open,
  onOpenChange,
  session,
  batch,
  onExport,
}: SessionExportDialogProps) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<StoredExportOptions>(
    readStoredExportOptions,
  );
  const [exporting, setExporting] = useState(false);
  const batchExport = useBatchExport(open);

  useEffect(() => {
    if (!open) return;
    setOptions(readStoredExportOptions());
  }, [open]);

  // 对话框内改动立即记住；没有设置页，下一次打开沿用这里的选择。
  useEffect(() => {
    if (!open) return;
    storeExportOptions(options);
  }, [open, options]);

  const updateOption = <K extends keyof StoredExportOptions>(
    key: K,
    value: StoredExportOptions[K],
  ) => {
    setOptions((current) => ({ ...current, [key]: value }));
  };

  const contentIsDefault = CONTENT_OPTIONS.every(
    (option) => options[option.key] === DEFAULT_EXPORT_OPTIONS[option.key],
  );

  const resetContentOptions = () => {
    setOptions((current) => ({
      ...current,
      includeThinking: DEFAULT_EXPORT_OPTIONS.includeThinking,
      includeToolInputs: DEFAULT_EXPORT_OPTIONS.includeToolInputs,
      includeToolOutputs: DEFAULT_EXPORT_OPTIONS.includeToolOutputs,
      includeSystem: DEFAULT_EXPORT_OPTIONS.includeSystem,
      includeModel: DEFAULT_EXPORT_OPTIONS.includeModel,
    }));
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && exporting) return;
    onOpenChange(nextOpen);
  };

  const runExport = async () => {
    if (!session || exporting) return;
    setExporting(true);
    try {
      const { format, prefix, ...content } = options;
      if (batch) {
        const close = await batchExport.run(batch, prefix, format, content);
        if (!close) return;
      } else {
        await onExport(format, content);
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(
        t("sessionManager.exportFailed", {
          defaultValue: "导出会话失败: {{error}}",
          error: extractErrorMessage(error) || String(error),
        }),
      );
    } finally {
      setExporting(false);
    }
  };

  if (batch && batchExport.progress) {
    return (
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-w-lg">
          <BatchExportProgress
            progress={batchExport.progress}
            onStop={batchExport.stop}
            onClose={() => handleOpenChange(false)}
            onRetry={() => void runExport()}
            onOpenDirectory={batchExport.openDirectory}
          />
        </DialogContent>
      </Dialog>
    );
  }
  const sessionLabel = batch
    ? t("sessionManager.batchExport.description", {
        count: batch.sessions.length,
      })
    : session?.title?.trim() || session?.sessionId || "";
  const formatHint =
    options.format === "reader"
      ? t("sessionManager.exportFormatReaderHint", {
          defaultValue: "按轮次导出阅读器当前视图中的内容。",
        })
      : t("sessionManager.exportFormatSession2mdHint", {
          defaultValue: "按消息顺序导出，每个角色一个章节。",
        });
  const visibleContentOptions = CONTENT_OPTIONS.filter(
    (option) => !option.session2mdOnly || options.format === "session2md",
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-lg"
        onOpenAutoFocus={(event) => {
          // 打开时不抢焦点：WKWebView 会给被聚焦的容器画一圈系统色
          // focus ring，闪一下才消失。焦点留在触发按钮上，Tab 再进入表单。
          event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {batch
              ? t("sessionManager.batchExport.title")
              : t("sessionManager.exportTitle", { defaultValue: "导出会话" })}
          </DialogTitle>
          <DialogDescription
            className="line-clamp-2 [overflow-wrap:anywhere]"
            title={sessionLabel || undefined}
          >
            {sessionLabel}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
          {batch && session && (
            <div className="flex flex-col gap-1.5">
              <span className="text-body font-medium text-fg-1">
                {t("sessionManager.batchExport.prefix")}
              </span>
              <SegmentedControl<FilePrefix>
                aria-label={t("sessionManager.batchExport.prefix")}
                className="w-full"
                value={options.prefix}
                onValueChange={(value) => updateOption("prefix", value)}
                items={filePrefixes.map((value) => ({
                  value,
                  label: t(`sessionManager.batchExport.${value}`),
                }))}
              />
              <p aria-live="polite" className="truncate text-caption text-fg-2">
                {batchFileName(
                  session,
                  options.prefix,
                  0,
                  batch.sessions.length,
                )}
              </p>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <span className="text-body font-medium text-fg-1">
              {t("sessionManager.exportFormat", {
                defaultValue: "markdown 文档布局契约",
              })}
            </span>
            <SegmentedControl<SessionExportFormat>
              aria-label={t("sessionManager.exportFormat", {
                defaultValue: "markdown 文档布局契约",
              })}
              className="w-full"
              value={options.format}
              onValueChange={(value) => updateOption("format", value)}
              items={[
                {
                  value: "session2md",
                  label: t("sessionManager.exportFormatSession2md", {
                    defaultValue: "Session2md（扁平对话）",
                  }),
                },
                {
                  value: "reader",
                  label: t("sessionManager.exportFormatReader", {
                    defaultValue: "CC Switch（按轮次）",
                  }),
                },
              ]}
            />
            <p className="text-caption text-fg-2">{formatHint}</p>
          </div>

          {options.format === "reader" && (
            <p className="flex items-start gap-2 rounded-panel bg-subtle px-3 py-2 text-caption text-fg-2">
              <Info
                aria-hidden="true"
                className="mt-0.5 size-3.5 shrink-0"
                strokeWidth={1.5}
              />
              <span>
                {t("sessionManager.exportReaderNotice", {
                  defaultValue:
                    "CC Switch 格式不展开工具参数和输出，也不写入系统消息和模型标签；工具步骤只保留摘要。",
                })}
              </span>
            </p>
          )}

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-body font-medium text-fg-1">
                {t("sessionManager.exportContentHeading", {
                  defaultValue: "内容",
                })}
              </span>
              <button
                type="button"
                onClick={resetContentOptions}
                disabled={contentIsDefault}
                className="rounded-[2px] text-caption text-fg-2 underline decoration-border-strong underline-offset-[3px] transition-colors hover:text-fg-1 hover:decoration-fg-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 disabled:no-underline"
              >
                {t("sessionManager.exportOptionsReset", {
                  defaultValue: "恢复默认",
                })}
              </button>
            </div>
            <div className="overflow-hidden rounded-panel border border-border bg-surface">
              {visibleContentOptions.map((option) => (
                <OptionRow
                  key={option.key}
                  id={`session-export-option-${option.key}`}
                  label={t(option.labelKey, { defaultValue: option.label })}
                  description={t(option.descriptionKey, {
                    defaultValue: option.description,
                  })}
                  checked={options[option.key]}
                  onCheckedChange={(checked) =>
                    updateOption(option.key, checked)
                  }
                />
              ))}
            </div>
            <p className="text-caption text-fg-3">
              {t("sessionManager.exportRememberedHint", {
                defaultValue: "选择会沿用到下次导出。",
              })}
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={exporting}
          >
            {t("common.cancel", { defaultValue: "取消" })}
          </Button>
          <Button
            variant="default"
            onClick={() => void runExport()}
            disabled={exporting || !session}
            aria-busy={exporting}
          >
            {exporting && (
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            )}
            {exporting
              ? t("sessionManager.exporting", { defaultValue: "导出中..." })
              : t("sessionManager.export", { defaultValue: "导出" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OptionRow({
  id,
  label,
  description,
  checked,
  onCheckedChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 border-t border-border px-3 py-2 first:border-t-0 hover:bg-subtle">
      <Checkbox
        className="mt-0.5"
        checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <span className="min-w-0">
        <span id={`${id}-label`} className="block text-body text-fg-1">
          {label}
        </span>
        <span
          id={`${id}-description`}
          className="mt-0.5 block text-caption text-fg-2"
        >
          {description}
        </span>
      </span>
    </label>
  );
}

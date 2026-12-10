import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { SessionMeta } from "@/types";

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
}

const EXPORT_OPTIONS_STORAGE_KEY = "session2md.export.options";

const DEFAULT_EXPORT_OPTIONS: StoredExportOptions = {
  format: "session2md",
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
      format: parsed.format === "reader" ? "reader" : "session2md",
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
  building: boolean;
  onExport: (
    format: SessionExportFormat,
    options: SessionExportOptions,
  ) => Promise<void>;
}

export function SessionExportDialog({
  open,
  onOpenChange,
  session,
  building,
  onExport,
}: SessionExportDialogProps) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<StoredExportOptions>(
    readStoredExportOptions,
  );
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setOptions(readStoredExportOptions());
  }, [open]);

  const updateOption = <K extends keyof StoredExportOptions>(
    key: K,
    value: StoredExportOptions[K],
  ) => {
    setOptions((current) => ({ ...current, [key]: value }));
  };

  const runExport = async () => {
    storeExportOptions(options);
    setExporting(true);
    try {
      await onExport(options.format, {
        includeThinking: options.includeThinking,
        includeToolInputs: options.includeToolInputs,
        includeToolOutputs: options.includeToolOutputs,
        includeSystem: options.includeSystem,
        includeModel: options.includeModel,
      });
      onOpenChange(false);
    } finally {
      setExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("sessionManager.exportTitle", { defaultValue: "导出会话" })}
          </DialogTitle>
          <DialogDescription>
            {session?.title ?? session?.sessionId ?? ""}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="session-export-format">
              {t("sessionManager.exportFormat", { defaultValue: "导出格式" })}
            </Label>
            <Select
              value={options.format}
              onValueChange={(value) =>
                updateOption("format", value as SessionExportFormat)
              }
            >
              <SelectTrigger id="session-export-format">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="session2md">
                  {t("sessionManager.exportFormatSession2md", {
                    defaultValue: "Session2md（扁平对话）",
                  })}
                </SelectItem>
                <SelectItem value="reader">
                  {t("sessionManager.exportFormatReader", {
                    defaultValue: "阅读器（按轮次）",
                  })}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-2">
            <Option
              label={t("sessionManager.exportThinking", {
                defaultValue: "包含思考内容",
              })}
              checked={options.includeThinking}
              onCheckedChange={(checked) =>
                updateOption("includeThinking", checked)
              }
            />
            {options.format === "session2md" && (
              <>
                <Option
                  label={t("sessionManager.exportToolInputs", {
                    defaultValue: "包含工具参数",
                  })}
                  checked={options.includeToolInputs}
                  onCheckedChange={(checked) =>
                    updateOption("includeToolInputs", checked)
                  }
                />
                <Option
                  label={t("sessionManager.exportToolOutputs", {
                    defaultValue: "包含工具输出",
                  })}
                  checked={options.includeToolOutputs}
                  onCheckedChange={(checked) =>
                    updateOption("includeToolOutputs", checked)
                  }
                />
                <Option
                  label={t("sessionManager.exportSystem", {
                    defaultValue: "包含系统消息",
                  })}
                  checked={options.includeSystem}
                  onCheckedChange={(checked) =>
                    updateOption("includeSystem", checked)
                  }
                />
                <Option
                  label={t("sessionManager.exportModel", {
                    defaultValue: "包含模型标签",
                  })}
                  checked={options.includeModel}
                  onCheckedChange={(checked) =>
                    updateOption("includeModel", checked)
                  }
                />
              </>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={exporting || building}
          >
            {t("common.cancel", { defaultValue: "取消" })}
          </Button>
          <Button
            variant="default"
            onClick={() => void runExport()}
            disabled={exporting || building || !session}
          >
            {t("sessionManager.export", { defaultValue: "导出" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Option({
  label,
  checked,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-body text-fg-1">
      <Checkbox
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      {label}
    </label>
  );
}

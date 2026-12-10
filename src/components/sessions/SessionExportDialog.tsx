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

interface SessionExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: SessionMeta | null;
  building: boolean;
  preferredFormat: SessionExportFormat;
  includeThinkingDefault: boolean;
  includeToolInputsDefault: boolean;
  includeToolOutputsDefault: boolean;
  includeSystemDefault: boolean;
  includeModelDefault: boolean;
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
  preferredFormat,
  includeThinkingDefault,
  includeToolInputsDefault,
  includeToolOutputsDefault,
  includeSystemDefault,
  includeModelDefault,
  onExport,
}: SessionExportDialogProps) {
  const { t } = useTranslation();
  const [format, setFormat] = useState<SessionExportFormat>(preferredFormat);
  const [includeThinking, setIncludeThinking] = useState(
    includeThinkingDefault,
  );
  const [includeToolInputs, setIncludeToolInputs] = useState(
    includeToolInputsDefault,
  );
  const [includeToolOutputs, setIncludeToolOutputs] = useState(
    includeToolOutputsDefault,
  );
  const [includeSystem, setIncludeSystem] = useState(includeSystemDefault);
  const [includeModel, setIncludeModel] = useState(includeModelDefault);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFormat(preferredFormat);
    setIncludeThinking(includeThinkingDefault);
    setIncludeToolInputs(includeToolInputsDefault);
    setIncludeToolOutputs(includeToolOutputsDefault);
    setIncludeSystem(includeSystemDefault);
    setIncludeModel(includeModelDefault);
  }, [
    includeModelDefault,
    includeSystemDefault,
    includeThinkingDefault,
    includeToolInputsDefault,
    includeToolOutputsDefault,
    open,
    preferredFormat,
  ]);

  const runExport = async () => {
    setExporting(true);
    try {
      await onExport(format, {
        includeThinking,
        includeToolInputs,
        includeToolOutputs,
        includeSystem,
        includeModel,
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
              value={format}
              onValueChange={(value) => setFormat(value as SessionExportFormat)}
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
              checked={includeThinking}
              onCheckedChange={setIncludeThinking}
            />
            {format === "session2md" && (
              <>
                <Option
                  label={t("sessionManager.exportToolInputs", {
                    defaultValue: "包含工具参数",
                  })}
                  checked={includeToolInputs}
                  onCheckedChange={setIncludeToolInputs}
                />
                <Option
                  label={t("sessionManager.exportToolOutputs", {
                    defaultValue: "包含工具输出",
                  })}
                  checked={includeToolOutputs}
                  onCheckedChange={setIncludeToolOutputs}
                />
                <Option
                  label={t("sessionManager.exportSystem", {
                    defaultValue: "包含系统消息",
                  })}
                  checked={includeSystem}
                  onCheckedChange={setIncludeSystem}
                />
                <Option
                  label={t("sessionManager.exportModel", {
                    defaultValue: "包含模型标签",
                  })}
                  checked={includeModel}
                  onCheckedChange={setIncludeModel}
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

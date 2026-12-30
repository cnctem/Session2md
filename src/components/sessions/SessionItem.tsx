import { memo } from "react";
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { SessionMeta } from "@/types";

import { SessionProviderIcon } from "./SessionProviderIcon";
import { sessionMenuItemClass } from "./sessionMenu";
import {
  formatRelativeTime,
  formatSessionTitle,
  getBaseName,
  getProviderLabel,
} from "./utils";

export { sessionMenuItemClass };

interface SessionItemProps {
  session: SessionMeta;
  active: boolean;
  selectionMode: boolean;
  checked: boolean;
  /** 紧凑模式：面板收窄时让标题独占整行，Agent 图标缩到第二排。 */
  compact?: boolean;
  onSelect: (session: SessionMeta) => void;
  onToggleChecked: (session: SessionMeta) => void;
}

export const SessionItem = memo(function SessionItem({
  session,
  active,
  selectionMode,
  checked,
  compact = false,
  onSelect,
  onToggleChecked,
}: SessionItemProps) {
  const { t } = useTranslation();
  const title = formatSessionTitle(session);
  const provider = getProviderLabel(session.providerId, t);
  const directory = session.projectDir
    ? getBaseName(session.projectDir)
    : t("sessionManager.unknownDirectory", {
        defaultValue: "Unknown directory",
      });

  const stopPropagation = (event: React.MouseEvent) => event.stopPropagation();

  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={active ? "true" : undefined}
      onClick={() =>
        selectionMode ? onToggleChecked(session) : onSelect(session)
      }
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (selectionMode) onToggleChecked(session);
          else onSelect(session);
        }
      }}
      className={cn(
        "group flex cursor-pointer items-start gap-2.5 rounded-panel border px-3 py-2.5 text-start transition-colors",
        // 当前会话已经有选中高亮，键盘切换时不再叠一圈蓝色 focus ring；
        // 非选中行仍保留全局 focus-visible 样式，Tab 聚焦时能看见位置。
        active
          ? "border-border-strong bg-selected focus-visible:outline-none"
          : "border-transparent hover:bg-subtle",
      )}
    >
      {!compact &&
        (selectionMode ? (
          <span
            className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center"
            onClick={stopPropagation}
          >
            <Checkbox
              aria-label={title}
              checked={checked}
              onCheckedChange={() => onToggleChecked(session)}
            />
          </span>
        ) : (
          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
            <SessionProviderIcon providerId={session.providerId} size={18} />
          </span>
        ))}

      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-fg-1">
          {title}
        </span>
        <span
          className={`mt-0.5 flex items-center text-caption text-fg-3 ${
            compact ? "gap-0.5" : "gap-1.5"
          }`}
        >
          {compact ? (
            <span className="flex shrink-0 items-center gap-1">
              {selectionMode ? (
                <span
                  className="flex shrink-0 items-center"
                  onClick={stopPropagation}
                >
                  <Checkbox
                    aria-label={title}
                    checked={checked}
                    onCheckedChange={() => onToggleChecked(session)}
                  />
                </span>
              ) : (
                <SessionProviderIcon
                  providerId={session.providerId}
                  size={14}
                />
              )}
              <span className="shrink-0">{provider}</span>
            </span>
          ) : (
            <span className="shrink-0">{provider}</span>
          )}
          <span aria-hidden="true">·</span>
          <span className="min-w-0 truncate">{directory}</span>
          <span className="ms-auto shrink-0 text-badge text-fg-3">
            {formatRelativeTime(session.lastActiveAt ?? session.createdAt, t)}
          </span>
        </span>
      </span>

      {active && !selectionMode && (
        <Check
          className="mt-1 h-3.5 w-3.5 shrink-0 text-action-text"
          strokeWidth={2}
        />
      )}
    </div>
  );
});

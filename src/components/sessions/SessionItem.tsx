import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { SessionMeta } from "@/types";

import { SessionProviderIcon } from "./SessionProviderIcon";
import {
  formatRelativeTime,
  formatSessionTitle,
  getBaseName,
  getProviderLabel,
} from "./utils";

export const sessionMenuItemClass = "h-8 rounded-control px-2.5 text-body";

interface SessionItemProps {
  session: SessionMeta;
  active: boolean;
  selectionMode: boolean;
  checked: boolean;
  onSelect: () => void;
  onToggleChecked: () => void;
}

export function SessionItem({
  session,
  active,
  selectionMode,
  checked,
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

  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={active ? "true" : undefined}
      onClick={() => (selectionMode ? onToggleChecked() : onSelect())}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (selectionMode) onToggleChecked();
          else onSelect();
        }
      }}
      className={cn(
        "group flex cursor-pointer items-start gap-2.5 rounded-panel border px-3 py-2.5 text-start transition-colors",
        active
          ? "border-border-strong bg-selected"
          : "border-transparent hover:bg-subtle",
      )}
    >
      {selectionMode ? (
        <span
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center"
          onClick={(event) => event.stopPropagation()}
        >
          <Checkbox checked={checked} onCheckedChange={onToggleChecked} />
        </span>
      ) : (
        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
          <SessionProviderIcon providerId={session.providerId} size={18} />
        </span>
      )}

      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-body font-medium text-fg-1">
            {title}
          </span>
          <span className="ms-auto shrink-0 text-badge text-fg-3">
            {formatRelativeTime(session.lastActiveAt ?? session.createdAt, t)}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-caption text-fg-3">
          <span className="shrink-0">{provider}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate">{directory}</span>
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
}

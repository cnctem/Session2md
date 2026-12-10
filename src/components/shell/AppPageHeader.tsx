import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

interface AppPageHeaderProps {
  leading?: ReactNode;
  icon?: ReactNode;
  title: ReactNode;
  variant?: "app" | "page";
  subtitle?: ReactNode;
  titleExtra?: ReactNode;
  actions?: ReactNode;
  truncateTitle?: boolean;
  className?: string;
}

/** Content-area page header: icon/leading + title on the left, actions right. */
export function AppPageHeader({
  leading,
  icon,
  title,
  variant = "page",
  subtitle,
  titleExtra,
  actions,
  truncateTitle = false,
  className,
}: AppPageHeaderProps) {
  return (
    <header
      className={cn(
        "flex h-[52px] shrink-0 items-center gap-4 border-b border-border ps-6 pe-4",
        className,
      )}
    >
      {leading && (
        <span className="-ms-2 flex shrink-0 items-center">{leading}</span>
      )}
      {icon && <span className="flex shrink-0 items-center">{icon}</span>}
      <div
        className={cn(
          "flex min-w-0 items-baseline gap-2",
          truncateTitle ? "flex-1" : "shrink-0",
        )}
      >
        <h1
          className={cn(
            "m-0 truncate",
            variant === "app" ? "text-title text-fg-1" : "text-page text-fg-1",
          )}
        >
          {title}
        </h1>
        {subtitle && (
          <span className="truncate text-caption text-fg-3">{subtitle}</span>
        )}
        {titleExtra}
      </div>
      {actions && (
        <div className="ms-auto flex shrink-0 items-center gap-2">
          {actions}
        </div>
      )}
    </header>
  );
}

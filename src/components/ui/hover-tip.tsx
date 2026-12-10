import type { ReactElement, ReactNode } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export interface HoverTipProps {
  content?: ReactNode;
  children: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  disableHoverableContent?: boolean;
}

/** Instant tooltip for icon-only buttons. */
export function HoverTip({
  content,
  children,
  side = "bottom",
  align = "center",
  disableHoverableContent,
}: HoverTipProps) {
  if (content === undefined || content === null || content === "") {
    return children;
  }
  return (
    <TooltipProvider delayDuration={0} skipDelayDuration={0}>
      <Tooltip disableHoverableContent={disableHoverableContent}>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side} align={align}>
          {content}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

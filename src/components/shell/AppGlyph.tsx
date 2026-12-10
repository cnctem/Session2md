import { SessionProviderIcon } from "@/components/sessions/SessionProviderIcon";
import { cn } from "@/lib/utils";

interface AppGlyphProps {
  app: string;
  size?: number;
  badge?: "terminal" | "desktop";
  badgeClassName?: string;
  className?: string;
}

/** Provider glyph used by the session reader header and agent avatars. */
export function AppGlyph({
  app,
  size = 16,
  className,
  badgeClassName,
}: AppGlyphProps) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex shrink-0", className)}
      style={{ width: size, height: size }}
    >
      <SessionProviderIcon
        providerId={app}
        className={cn("h-full w-full", badgeClassName)}
      />
    </span>
  );
}

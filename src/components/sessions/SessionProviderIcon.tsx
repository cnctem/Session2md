import { Code2 } from "lucide-react";
import {
  SESSION_PROVIDER_ICON_ASSETS,
  type SessionProviderIconAsset,
} from "./sessionProviderIcons";
import { cn } from "@/lib/utils";

/**
 * 「全部来源」用的中性网格图标。品牌图标都按墨迹归一化到了 92% 的画布
 * （见 `sessionProviderIcons`），Lucide 的网格图标只有约 83%，这里用同尺寸
 * 的自绘网格，图标列才不会显得一大一小。
 */
const ALL_SOURCES_GLYPH =
  '<svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="8.5" height="8.5" rx="1.5"></rect><rect x="13.5" y="2" width="8.5" height="8.5" rx="1.5"></rect><rect x="2" y="13.5" width="8.5" height="8.5" rx="1.5"></rect><rect x="13.5" y="13.5" width="8.5" height="8.5" rx="1.5"></rect></svg>';

const getProviderAsset = (
  providerId: string,
): SessionProviderIconAsset | undefined =>
  Object.prototype.hasOwnProperty.call(SESSION_PROVIDER_ICON_ASSETS, providerId)
    ? SESSION_PROVIDER_ICON_ASSETS[
        providerId as keyof typeof SESSION_PROVIDER_ICON_ASSETS
      ]
    : undefined;

interface SessionProviderIconProps {
  providerId: string;
  size?: number;
  className?: string;
}

/**
 * 会话来源图标。所有分支都渲染成同一个定尺方框，行内才不会因行盒基线
 * 或图标自带留白而错位。
 */
export function SessionProviderIcon({
  providerId,
  size = 16,
  className,
}: SessionProviderIconProps) {
  const asset = getProviderAsset(providerId);
  const sizeValue = `${size}px`;
  const boxClassName = cn(
    "inline-flex shrink-0 items-center justify-center leading-none",
    className,
  );
  const boxStyle = {
    width: sizeValue,
    height: sizeValue,
    fontSize: sizeValue,
    lineHeight: 1,
  };

  if (!asset) {
    if (providerId === "all") {
      return (
        <span
          className={cn("text-muted-foreground", boxClassName)}
          style={boxStyle}
          dangerouslySetInnerHTML={{ __html: ALL_SOURCES_GLYPH }}
        />
      );
    }
    // 未知来源沿用中性线性图标
    return (
      <span
        aria-hidden="true"
        className={cn("text-muted-foreground", boxClassName)}
        style={boxStyle}
      >
        <Code2 size={size} />
      </span>
    );
  }

  if (asset.kind === "image") {
    return (
      <img
        src={asset.url}
        alt={asset.name}
        title={asset.name}
        className={cn("shrink-0 object-contain", className)}
        style={boxStyle}
        loading="lazy"
      />
    );
  }

  return (
    <span
      className={boxClassName}
      style={boxStyle}
      title={asset.name}
      dangerouslySetInnerHTML={{ __html: asset.content }}
    />
  );
}

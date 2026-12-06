import React from "react";
import { useLayout, useScene, useTheme } from "../engine/context";
import { resolveSurface } from "../../../shared/theme.mjs";

export function useCardSurface() {
  const { colors } = useTheme();
  const onMedia = Boolean(useScene().backdrop);
  return { ...resolveSurface(colors, onMedia ? "mediaCard" : "card"), onMedia };
}

// Entrance-aware surface: `o` is the reveal progress 0→1; `anchor` names it for pinned overlays.
export const Card: React.FC<{ o: number; children: React.ReactNode; style?: React.CSSProperties; accent?: string; anchor?: string }> = ({ o, children, style, accent, anchor }) => {
  const theme = useTheme();
  const { u } = useLayout();
  const { background, color, onMedia } = useCardSurface();
  return (
    <div
      data-anchor={anchor}
      style={{
        opacity: o,
        transform: `translateY(${(1 - o) * 30 * u}px)`,
        background,
        color,
        backdropFilter: onMedia ? `blur(${18 * u}px)` : undefined,
        boxShadow: onMedia ? `0 ${12 * u}px ${40 * u}px rgba(0,0,0,0.35)` : undefined,
        border: `1px solid ${theme.colors.border}`,
        borderTop: accent ? `${4 * u}px solid ${accent}` : undefined,
        borderRadius: theme.radius * u,
        padding: `${28 * u}px ${32 * u}px`,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

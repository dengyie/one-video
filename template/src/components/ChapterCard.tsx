import React from "react";
import { AbsoluteFill } from "remotion";
import type { Scene } from "../engine/types";
import { fitFont, useLayout, useTheme } from "../engine/context";
import { clamp01, easeInOut } from "../engine/motion";

export const ChapterCard: React.FC<{ card: NonNullable<Scene["chapterCard"]>; frame: number }> = ({ card, frame }) => {
  const { width, height, pad, u } = useLayout();
  const { colors, fonts } = useTheme();
  if (frame >= card.frames) return null;
  const progress = clamp01(frame / Math.max(1, card.frames - 1));
  const leave = easeInOut(clamp01((progress - 0.72) / 0.28));
  const titleSize = fitFont(card.title, width - 2 * pad - 40 * u, 100 * u);
  return <AbsoluteFill data-chapter-card={card.number} style={{
    overflow: "hidden", background: colors.bg, opacity: 1 - leave, color: colors.text,
    fontFamily: fonts.display ?? fonts.body, padding: pad, justifyContent: "center",
  }}>
    <AbsoluteFill style={{ background: `radial-gradient(ellipse at 80% 25%, ${colors.bgAlt} 10%, ${colors.bg} 70%)` }} />
    <div style={{ position: "absolute", width: 0.65 * height, height: 0.65 * height, right: -0.2 * height, top: -0.22 * height,
      borderRadius: "50%", border: `${24 * u}px solid ${colors.accent}`, opacity: 0.22, transform: `translateX(${progress * 30 * u}px)` }} />
    <div style={{ position: "relative", transform: `translateY(${-(36 + 20 * leave) * u}px)` }}>
      <div style={{ fontSize: 36 * u, fontWeight: 700, letterSpacing: 6 * u }}>{String(card.number).padStart(2, "0")}</div>
      <div style={{ height: 6 * u, width: (100 + 160 * easeInOut(clamp01(progress / 0.3))) * u,
        background: colors.accent, margin: `${18 * u}px 0 ${26 * u}px` }} />
      <div style={{ fontSize: Math.max(30 * u, titleSize), fontWeight: 800, lineHeight: 1.18, overflowWrap: "anywhere" }}>{card.title}</div>
    </div>
  </AbsoluteFill>;
};

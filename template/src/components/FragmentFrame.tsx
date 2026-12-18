import React from "react";
import { AbsoluteFill } from "remotion";
import { fitFont, useLayout, useScene, useTheme, useTime } from "../engine/context";

export const FragmentFrame: React.FC<{ title: string; tag: string; children: React.ReactNode }> = ({ title, tag, children }) => {
  const { pad, top, bottom, width, u } = useLayout();
  const { colors } = useTheme();
  const { header } = useScene();
  return <AbsoluteFill style={{ padding: `${header ? top : 54 * u}px ${pad}px ${bottom}px`, gap: 32 * u }}>
    <div>
      <div style={{ display: "inline-block", padding: `${8 * u}px ${18 * u}px`, border: `1px solid ${colors.border}`, borderRadius: 30 * u,
        background: colors.surface, color: colors.accent, fontSize: 24 * u, fontWeight: 750 }}>{tag}</div>
      <div style={{ fontSize: fitFont(title, width - 2 * pad, 82 * u), lineHeight: 1.18, fontWeight: 850, marginTop: 14 * u }}>{title}</div>
    </div>
    <div style={{ position: "relative", flex: 1, minHeight: 0 }}>{children}</div>
  </AbsoluteFill>;
};

export const FragmentGrid: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { narrow, u } = useLayout();
  return <AbsoluteFill style={{ display: "grid", gridAutoFlow: narrow ? "row" : "column", gridAutoRows: "1fr", gridAutoColumns: "1fr",
    gap: 26 * u, padding: `${12 * u}px ${12 * u}px ${22 * u}px` }}>{children}</AbsoluteFill>;
};

export const FragmentTexture: React.FC<{ grid?: boolean; craft?: boolean }> = ({ grid, craft }) => {
  const { colors, palette } = useTheme();
  const { u } = useLayout();
  const t = useTime();
  const rule = `${Math.max(1, u)}px`;
  return <><AbsoluteFill style={{ backgroundImage: grid
    ? `linear-gradient(to bottom, ${colors.border} ${rule}, transparent ${rule}), linear-gradient(to right, ${colors.border} ${rule}, transparent ${rule})`
    : `radial-gradient(circle at center, ${colors.border} ${rule}, transparent ${rule}), linear-gradient(120deg, ${colors.bg}, ${colors.bgAlt})`,
    backgroundSize: grid ? `${42 * u}px ${42 * u}px` : `${13 * u}px ${13 * u}px, cover`, opacity: 0.66 }} />
    {craft && <svg width="100%" height="100%" viewBox="0 0 1000 560" preserveAspectRatio="none" style={{ position: "absolute", inset: 0 }}>
      <path d="M24 52V24h28m896 0h28v28M24 508v28h28m896 0h28v-28" fill="none" stroke={colors.accent} opacity=".29" strokeWidth="2" />
      <g opacity=".19" transform={`translate(${3 * Math.sin(t * .55)} ${5 * Math.sin(t * .75)})`}>
        <path d="M895 53l5 15 15 5-15 5-5 15-5-15-15-5 15-5Z M77 460l4 9 9 4-9 4-4 9-4-9-9-4 9-4Z" fill={palette[0]} />
        <path d="M932 98l18 7-7 18-18-7Z M105 507l14-6 7 14-14 6Z" fill={palette[1]} />
        <circle cx="856" cy="99" r="9" fill="none" stroke={colors.accent2} strokeWidth="3" />
        <circle cx="55" cy="493" r="5" fill={colors.accent2} />
      </g>
    </svg>}
  </>;
};

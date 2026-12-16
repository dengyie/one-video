import React from "react";
import { useLayout, useReveal, useTheme } from "../engine/context";
import { resolveLabelFont, resolveSurface } from "../../../shared/theme.mjs";

export const Header: React.FC<{ title: string; subtitle?: string; variant?: "field-note" }> = ({ title, subtitle, variant }) => {
  const theme = useTheme();
  const { background, color, muted } = resolveSurface(theme.colors, "header");
  const { u, pad, portrait } = useLayout();
  const o = useReveal(0.05, 0.5);
  if (variant === "field-note") return (
    <div style={{
      position: "absolute", left: pad, top: (portrait ? 105 : 50) * u, maxWidth: portrait ? "76%" : "52%",
      padding: `${13 * u}px ${22 * u}px`, background: "#fff8e7", color: "#392523",
      borderInlineStart: `${7 * u}px solid #c65a32`, borderRadius: 5 * u,
      fontFamily: resolveLabelFont(theme.fonts), textShadow: "none", boxShadow: "0 4px 18px #39252338",
      opacity: o, transform: `translateX(${(o - 1) * 12 * u}px)`,
    }}>
      <div style={{ fontSize: 32 * u, lineHeight: 1.2, fontWeight: 800 }}>{title}</div>
      {subtitle && <div style={{ marginTop: 4 * u, fontSize: 21 * u, color: "#694d40" }}>{subtitle}</div>}
    </div>
  );
  return (
    <div style={{ position: "absolute", left: pad, right: pad, top: (portrait ? 120 : 56) * u, opacity: o, transform: `translateY(${(1 - o) * 16 * u}px)`, background }}>
      <div style={{ fontFamily: theme.fonts.display, fontSize: (portrait ? 60 : 48) * u, fontWeight: 700, letterSpacing: 1 * u, color, textWrap: "balance" }}>{title}</div>
      {subtitle && <div style={{ fontFamily: resolveLabelFont(theme.fonts), fontSize: (portrait ? 32 : 25) * u, color: muted, marginTop: 8 * u, textWrap: "balance" }}>{subtitle}</div>}
      <div style={{ width: 72 * u * o, height: 4 * u, marginTop: 16 * u, borderRadius: 2 * u, background: theme.colors.accent }} />
    </div>
  );
};

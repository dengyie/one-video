import React from "react";
import { AbsoluteFill } from "remotion";
import { useLayout, useScene, useTheme, useTime, useTimeline } from "../engine/context";
import { clamp01 } from "../engine/motion";
import type { GradeSpec } from "../engine/types";
import { MediaFill, type Motion } from "./Media";

const patterns = [
  ["#FFE698", "radial-gradient(#AD64274D 1.5px, transparent 2px)", "23px 23px"],
  ["#D9F4BE", "linear-gradient(#46845440 1px, transparent 1px), linear-gradient(90deg, #46845440 1px, transparent 1px)", "30px 30px"],
  ["#FFE0EB", "repeating-conic-gradient(from 8deg at 70% 20%, #F59ABB55 0deg 10deg, transparent 10deg 20deg)", "100% 100%"],
  ["#DDE9FF", "repeating-linear-gradient(0deg, transparent 0px 33px, #526AAA35 33px 35px)", "100% 100%"],
  ["#F1DDFF", "repeating-linear-gradient(135deg, #BB8CDC45 0px 8px, transparent 8px 28px)", "100% 100%"],
];

export function CollageBackdrop() {
  const { scenes } = useTimeline();
  const scene = useScene();
  const [backgroundColor, backgroundImage, backgroundSize] = patterns[Math.max(0, scenes.indexOf(scene)) % patterns.length];
  return <AbsoluteFill style={{ backgroundColor, backgroundImage, backgroundSize }} />;
}

const stickers = [
  [7, 9, -17, 17, "#FFBFD8", 5],
  [89, 14, 15, 13, "#FFE283", 9],
  [12, 72, 14, 15, "#BEECAC", -7],
  [86, 75, -13, 18, "#CCBEFF", -5],
];

export function CollageMedia({ asset, fit, dim, motion, startFrom, muted, grade }: {
  asset: string; fit: "cover" | "contain"; dim: number; motion?: Motion; startFrom?: number; muted?: boolean; grade?: GradeSpec | false;
}) {
  const theme = useTheme();
  const scene = useScene();
  const { portrait, u, top, height } = useLayout();
  const { beats, fps } = useTimeline();
  const t = Math.max(0, useTime());
  const intro = 1 - Math.exp(-9 * t) * Math.cos(17 * t);
  const start = scene.from / fps;
  const now = start + t;
  let beat: number | undefined;
  for (let i = (beats?.length ?? 0) - 1; beats && i >= 0; i--) {
    if (beats[i] > now) continue;
    if (beats[i] >= start) beat = beats[i];
    break;
  }
  const punch = beat === undefined ? 0 : Math.sin((now - beat) * 43) * clamp01(1 - (now - beat) * 7) * 5 * u;
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      {stickers.map(([x, y, angle, size, color, drift], i) => (
        <div key={i} aria-hidden style={{
          position: "absolute", left: `${x}%`, top: `${y}%`, width: `${size}%`, aspectRatio: i % 2 ? 1.45 : 1,
          background: String(color), border: `${3 * u}px solid ${theme.colors.text}`, borderRadius: i % 2 ? "16%" : "40%",
          boxShadow: `${6 * u}px ${7 * u}px 0 #241830`, opacity: clamp01(t * 14 - i * 0.35 + 0.55),
          transform: `translate(-50%, -32%) translate(${Math.sin(t * 1.1 + i) * Number(drift) * u}px, ${Math.sin(t * 1.4 + i) * 8 * u}px) rotate(${angle}deg)`,
        }} />
      ))}
      <div style={{
        position: "absolute", left: portrait ? "5%" : "9%", right: portrait ? "5%" : "9%",
        top: Math.max(height * (portrait ? 0.105 : 0.095), scene.header ? top : 0),
        bottom: portrait ? "13%" : "12%", overflow: "hidden",
        border: `${4 * u}px solid ${theme.colors.text}`, borderRadius: 22 * u,
        boxShadow: `${9 * u}px ${11 * u}px 0 #241830`,
        transform: `translateX(${punch}px) scale(${0.97 + 0.03 * intro})`,
      }}>
        <MediaFill asset={asset} fit={fit} dim={dim} motion={motion ?? (fit === "contain" ? "none" : "in")} startFrom={startFrom} muted={muted} grade={grade} />
      </div>
    </AbsoluteFill>
  );
}

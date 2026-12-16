import React from "react";
import { AbsoluteFill, useVideoConfig } from "remotion";
import { FragmentFrame, FragmentTexture } from "../components/FragmentFrame";
import { fitFont, useLayout, useScene, useTheme, useTime } from "../engine/context";
import { dataReveal } from "./data-reveal.mjs";

type Point = { label: string; value: number; t: number };
const numberText = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 15 });
const countingText = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 3 });

export const DataBackdrop = () => <FragmentTexture grid />;

export const DataAnimationScene: React.FC<{ title: string; unit: string; series: Point[] }> = ({ title, unit, series }) => {
  const { colors, palette, fonts } = useTheme();
  const { u, narrow, width, pad } = useLayout();
  const time = useTime();
  const { durationInFrames, transitionOut } = useScene();
  const { fps } = useVideoConfig();
  const lastFrameTime = (durationInFrames + (transitionOut?.tail ?? 0) - 1) / fps;
  const max = Math.max(...series.map(({ value }) => value));
  const room = width - 2 * pad;
  const labelWidth = room * (narrow ? 0.29 : 0.21);
  const numberWidth = room * (narrow ? 0.27 : 0.18);
  return <FragmentFrame title={title} tag={`单位：${unit}`}>
    <AbsoluteFill style={{ background: colors.surface, border: `2px solid ${colors.border}`, borderRadius: 24 * u,
      padding: 28 * u, display: "grid", gridTemplateRows: `repeat(${series.length}, minmax(0, 1fr))`, gap: 10 * u }}>
      {series.map(({ label, value, t }, i) => {
        const p = dataReveal(time, t, lastFrameTime);
        const maxText = numberText.format(value);
        const text = p === 1 ? maxText : countingText.format(value * p);
        return <div key={i} style={{ display: "grid", gridTemplateColumns: `${labelWidth}px minmax(0, 1fr) ${numberWidth}px`,
          alignItems: "center", gap: 10 * u }}>
          <div style={{ fontSize: fitFont(label, labelWidth - 8 * u, 40 * u), fontWeight: 800, opacity: Math.min(1, 4 * p) }}>{label}</div>
          <div style={{ height: "56%", maxHeight: 77 * u, borderLeft: `2px solid ${colors.text}`,
            background: `repeating-linear-gradient(90deg,${colors.bgAlt} 0 24.7%, ${colors.border} 24.7% 25%)` }}>
            <div style={{ width: `${max > 0 ? 100 * p * (value / max) : 0}%`, height: "100%", background: palette[i % palette.length],
              borderRadius: `0 ${8 * u}px ${8 * u}px 0` }} />
          </div>
          <div style={{ fontFamily: fonts.number, fontSize: fitFont(maxText.length >= text.length ? maxText : text, numberWidth, 49 * u), fontWeight: 850,
            fontVariantNumeric: "tabular-nums", textAlign: "right", opacity: Math.min(1, 4 * p) }}>{text}</div>
        </div>;
      })}
    </AbsoluteFill>
  </FragmentFrame>;
};

import React from "react";
import { AbsoluteFill } from "remotion";
import { FragmentFrame, FragmentGrid, FragmentTexture } from "../components/FragmentFrame";
import { fitFont, useLayout, useTheme, useTime } from "../engine/context";
import { progress } from "../engine/motion";

const paperPaths = {
  drop: "M50 5C43 22 19 47 19 65a31 31 0 0 0 62 0C81 47 57 22 50 5Z",
  leaf: "M12 79C5 36 39 11 90 10 91 60 61 91 21 84L7 97l-5-6Z",
  sun: "M50 4 59 22 76 12 77 34 97 38 84 52 95 71 74 72 70 93 53 82 37 96 30 77 10 79 19 59 3 45 24 38 24 17 42 26Z",
  cloud: "M22 78a20 20 0 1 1 4-39 25 25 0 0 1 48 4 18 18 0 1 1 5 35Z",
  spark: "M50 4 63 35 97 50 63 63 50 97 37 63 4 50 37 35Z",
};
type Piece = { label: string; shape: keyof typeof paperPaths; t: number };

export const PaperBackdrop = () => <FragmentTexture />;

export const PaperExplainerScene: React.FC<{ title: string; pieces: Piece[] }> = ({ title, pieces }) => {
  const time = useTime();
  const { colors, palette } = useTheme();
  const { u, narrow, width, pad } = useLayout();
  const room = narrow ? (width - 2 * pad) * 0.54 : (width - 2 * pad) / pieces.length - 62 * u;
  return <FragmentFrame title={title} tag="纸片图解">
    <FragmentGrid>{pieces.map(({ label, shape, t }, i) => {
      const p = progress(time, t, 0.72);
      const pivot = i % 2 ? 1 : -1;
      const color = palette[i % palette.length];
      return <div key={i} style={{ position: "relative", minHeight: 0, minWidth: 0, opacity: p,
        transform: `translateY(${(1 - p) * -62 * u}px) rotate(${pivot * (2 + (1 - p) * 13)}deg)`,
        filter: `drop-shadow(${5 * u}px ${10 * u}px ${5 * u}px #74451944)` }}>
        <AbsoluteFill style={{ backgroundColor: colors.surface,
          clipPath: "polygon(1% 2%, 16% 0, 26% 2%, 47% 1%, 66% 2%, 99% 0, 98% 31%, 100% 68%, 99% 97%, 75% 100%, 57% 98%, 29% 100%, 0 97%, 2% 65%, 0 34%)",
          backgroundImage: `repeating-linear-gradient(0deg, transparent 0 ${23 * u}px,${colors.bg} ${23 * u}px ${24 * u}px)` }} />
        <AbsoluteFill style={{ padding: 22 * u, display: "flex", flexDirection: narrow ? "row" : "column", alignItems: "center", justifyContent: "space-evenly", gap: 14 * u }}>
          <svg viewBox="0 0 112 112" style={{ width: narrow ? "30%" : "68%", height: narrow ? "92%" : "66%", overflow: "visible",
            transform: `rotate(${Math.sin(time * 2.5 + i * 2) * 4 + (1 - p) * 20}deg) scale(${0.7 + p * 0.3})` }}>
            <g transform="translate(5 5)">
              <path d={paperPaths[shape]} fill={colors.border} transform="translate(4 6)" />
              <path d={paperPaths[shape]} fill={color} stroke={color} strokeWidth="2" strokeLinejoin="round" />
              <path d="M28 65Q31 42 47 33" fill="none" stroke="#fff" strokeOpacity=".44" strokeWidth="4" strokeLinecap="round" />
            </g>
          </svg>
          <div style={{ fontSize: fitFont(label, room, 48 * u), fontWeight: 800, whiteSpace: "nowrap" }}>{label}</div>
        </AbsoluteFill>
      </div>;
    })}</FragmentGrid>
  </FragmentFrame>;
};

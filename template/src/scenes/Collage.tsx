import React from "react";
import { AbsoluteFill } from "remotion";
import { MediaAsset, mediaGrade, mediaStyle } from "../components/Media";
import { FragmentFrame, FragmentGrid } from "../components/FragmentFrame";
import { fitFont, useLayout, useTheme, useTime, useTimeline } from "../engine/context";
import { progress } from "../engine/motion";

type Piece = { asset: string; label?: string; t: number };

export const CollageScene: React.FC<{ title: string; pieces: Piece[] }> = ({ title, pieces }) => {
  const time = useTime();
  const timeline = useTimeline();
  const { colors, palette } = useTheme();
  const { u, narrow, width, pad } = useLayout();
  const room = (width - 2 * pad) / (narrow ? 1 : pieces.length) - 72 * u;
  return <FragmentFrame title={title} tag="素材拼贴">
    <FragmentGrid>{pieces.map(({ asset, label, t }, i) => {
      const a = timeline.assets[asset];
      if (!a) throw new Error(`asset "${asset}" not in timeline.assets`);
      const p = progress(time, t, 0.65);
      const direction = i % 2 ? 1 : -1;
      return <div key={i} style={{ position: "relative", opacity: p, minHeight: 0, minWidth: 0, background: colors.surface,
        padding: 16 * u, display: "flex", flexDirection: "column", gap: 10 * u,
        boxShadow: `${8 * u}px ${14 * u}px ${14 * u}px #35203336`,
        transform: `translate(${direction * (1 - p) * 70 * u}px,${(1 - p) * 66 * u}px) rotate(${direction * (3 + (1 - p) * 13) + Math.sin(time * 1.8 + i) * 0.65}deg)` }}>
        <div style={{ position: "relative", flex: 1, minHeight: 0, overflow: "hidden", background: colors.bgAlt }}>
          {time >= t && <AbsoluteFill>
            <MediaAsset a={a} style={mediaStyle({ width: "100%", height: "100%", objectFit: "cover",
              transform: `scale(${1.02 + p * 0.06})` }, mediaGrade(timeline.grade, a))}
              time={a.kind === "video" ? Math.max(0, time - t) : undefined} />
          </AbsoluteFill>}
        </div>
        {label && <div style={{ fontSize: fitFont(label, room, 40 * u), textAlign: "center", fontWeight: 800 }}>{label}</div>}
        <div aria-hidden style={{ position: "absolute", width: "32%", height: 22 * u, left: "34%", top: -10 * u, opacity: 0.75,
          background: `repeating-linear-gradient(105deg, ${palette[i % palette.length]} 0 6px, ${colors.surface} 7px 9px)`,
          clipPath: "polygon(0 2%,100% 0,94% 47%,100% 100%,0 99%,5% 59%)", transform: `rotate(${direction * -7}deg)` }} />
      </div>;
    })}</FragmentGrid>
  </FragmentFrame>;
};

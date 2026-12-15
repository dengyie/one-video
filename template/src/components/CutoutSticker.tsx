import React, { useId } from "react";
import { Img, spring, staticFile, useVideoConfig } from "remotion";
import type { Overlay } from "../engine/types";
import { useLayout } from "../engine/context";
import { clamp01 } from "../engine/motion";
import { STICKER_ENTRY_SECONDS, stampFontSize, stickerGeometry, stickerMotionScale, stickerStampDelay } from "../../../shared/sticker.mjs";

export const CutoutSticker: React.FC<{ o: Overlay; x: number; y: number; local: number; out: number }> = ({ o, x, y, local, out }) => {
  const filterId = useId();
  const { fps } = useVideoConfig();
  const { u } = useLayout();
  if (!o.cutout || local < 0) return null;

  const { w, h, outlineWidth, labelWidth, tagGap, tagHeight } = stickerGeometry(o.cutout, o.size, o.outlineWidth);
  const edge = outlineWidth * u;
  const entry = o.entry ?? "pop";
  const slap = entry === "slap";
  const motionTime = local / stickerMotionScale(o.end - o.t);
  const k = entry === "none" ? 1 : spring({
    frame: motionTime * fps, fps, durationInFrames: Math.round(STICKER_ENTRY_SECONDS * fps),
    config: { damping: slap ? 13 : 12, stiffness: slap ? 220 : 150 },
  });
  const scale = slap ? 1 + 0.29 * (1 - k) : 0.58 + 0.42 * k;
  const shake = entry === "wobble" || slap ? Math.sin(motionTime * 33) * (1 - clamp01(motionTime / 0.54)) ** 2 : 0;
  const rotation = (o.rotate ?? 0) + (slap ? -9 * (1 - k) + 4 * shake : 11 * shake);

  const stampTime = motionTime - stickerStampDelay(entry);
  const hit = clamp01(stampTime / 0.14);
  const bounce = stampTime > 0.14 ? Math.sin((stampTime - 0.14) * 58) * (1 - clamp01((stampTime - 0.14) / 0.19)) ** 2 : 0;
  const stampFont = o.stamp ? stampFontSize(o.stamp.text, labelWidth) * u : 0;
  const shadow = o.shadow || {};
  const shadowFilter = o.shadow === false ? undefined : `drop-shadow(${(shadow.x ?? 5) * u}px ${(shadow.y ?? 11) * u}px ${(shadow.blur ?? 11) * u}px ${shadow.color ?? "#53256955"})`;
  return (
    <div style={{
      position: "absolute", left: x, top: y, width: w * u, height: h * u,
      opacity: out * (entry === "none" ? 1 : clamp01(motionTime / 0.09)),
      transform: `translate(-50%, -50%) translateY(${(slap ? -28 : 14) * (1 - k) * u}px) rotate(${rotation}deg) scale(${scale})`,
    }}>
      {edge > 0 && <svg width={0} height={0} style={{ position: "absolute" }} aria-hidden>
        <defs>
          <filter id={filterId} filterUnits="userSpaceOnUse" x={-edge - 2} y={-edge - 2} width={w * u + 2 * edge + 4} height={h * u + 2 * edge + 4}>
            <feMorphology in="SourceAlpha" operator="dilate" radius={edge * 0.83} result="rim" />
            <feGaussianBlur in="rim" stdDeviation={edge * 0.22} result="softRim" />
            <feComponentTransfer in="softRim" result="edge">
              <feFuncA type="linear" slope={5} intercept={-1} />
            </feComponentTransfer>
            <feFlood floodColor={o.outlineColor ?? "#fff"} result="ink" />
            <feComposite in="ink" in2="edge" operator="in" result="outline" />
            <feMerge><feMergeNode in="outline" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>
      </svg>}
      <div style={{ width: "100%", height: "100%", filter: shadowFilter }}>
        <Img src={staticFile(o.cutout.src)} style={{ display: "block", width: "100%", height: "100%", filter: edge > 0 ? `url(#${filterId})` : undefined }} />
      </div>
      {o.stamp && stampTime >= 0 && <div style={{
        position: "absolute", left: "50%", top: "75%", maxWidth: labelWidth * u, boxSizing: "border-box",
        transform: `translate(-50%, -50%) translate(${3 * bounce * u}px, ${-22 * (1 - hit) * u}px) rotate(${(o.stamp.angle ?? -9) + 2 * bounce}deg) scale(${1 + 0.5 * (1 - hit) ** 2 - 0.035 * bounce})`,
        opacity: clamp01(hit * 2.5), background: "#fff8df", color: o.stamp.color ?? "#a02657",
        padding: `${4 * u}px ${10 * u}px`, border: `${4 * u}px double currentColor`, borderRadius: 7 * u,
        fontSize: stampFont, fontWeight: 900, lineHeight: 1.12, whiteSpace: "nowrap", boxShadow: `0 ${2 * u}px ${4 * u}px #52204a38`,
      }}>{o.stamp.text}</div>}
      {!!o.tags?.length && <div style={{
        position: "absolute", left: "50%", top: h * u + tagGap * u, width: labelWidth * u, height: tagHeight * u,
        transform: "translateX(-50%)", display: "flex", justifyContent: "center", gap: 6 * u,
      }}>
        {o.tags.map((tag, i) => {
          const settle = entry === "none" ? 1 : clamp01((motionTime - 0.12 - 0.045 * i) / 0.15);
          return <span key={i} style={{
            alignSelf: "center", minWidth: 0, padding: `0 ${12 * u}px`, borderRadius: tagHeight * u,
            background: ["#ffe16b", "#c9f7ed", "#ffe1ec"][i], color: "#43274f",
            fontSize: 20 * u, lineHeight: `${tagHeight * u}px`, fontWeight: 850,
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            opacity: settle, transform: `translateY(${8 * (1 - settle) * u}px)`,
          }}>{tag}</span>;
        })}
      </div>}
    </div>
  );
};

import React from "react";
import { useLayout, useScene, useTime } from "../engine/context";
import { effectAt } from "../../../shared/effects.mjs";

export const SceneEffects: React.FC = () => {
  const scene = useScene();
  const t = useTime();
  const { width, height } = useLayout();
  return <svg width={width} height={height} aria-hidden style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "visible" }}>
    {scene.layers?.fx?.effects?.map((effect) => {
      const sample = effectAt(effect, t);
      if (!sample) return null;
      const { p, travel, opacity, particles } = sample;
      const scale = effect.size * Math.min(width, height);
      const id = `fx-${scene.id}-${effect.id}`;
      return <g key={effect.id} transform={`translate(${effect.x * width} ${effect.y * height}) scale(${scale})`} opacity={opacity}>
        {effect.kind === "glow" ? <>
          <defs><radialGradient id={id}>
            <stop stopColor="#fff8dc" stopOpacity={0.9} />
            <stop offset={0.22} stopColor={effect.color} stopOpacity={0.56} />
            <stop offset={1} stopColor={effect.color} stopOpacity={0} />
          </radialGradient></defs>
          <circle r={0.28 + travel * 0.72} fill={`url(#${id})`} />
        </> : <>
          {effect.kind === "burst" && <>
            <circle r={0.12 + travel * 0.63} fill="none" stroke="#fff8dc" strokeWidth={0.025 * (1 - p)} />
            <circle r={0.07 + travel * 0.45} fill="none" stroke={effect.color} strokeWidth={0.014} strokeDasharray="0.018 0.034" />
          </>}
          {particles.map(({ angle, distance, width, spin, spark }, i) => {
            const x = Math.cos(angle) * distance, y = Math.sin(angle) * distance + (effect.kind === "burst" ? 0.16 * p * p : 0);
            const color = spark ? "#fff8dc" : effect.color;
            return effect.kind === "streak"
              ? <path key={i} d={`M${x * 0.55} ${y * 0.55} L${x} ${y}`} fill="none" stroke={color} strokeWidth={width * 0.48 * (1 - p)} strokeLinecap="round" />
              : <path key={i} d="M0 -1 L0.28 -0.28 L1 0 L0.28 0.28 L0 1 L-0.28 0.28 L-1 0 L-0.28 -0.28Z"
                transform={`translate(${x} ${y}) rotate(${(angle + p * spin) * 180 / Math.PI}) scale(${width * (1.4 - p)} ${width * (2.1 - p)})`} fill={color} />;
          })}
        </>}
      </g>;
    })}
  </svg>;
};

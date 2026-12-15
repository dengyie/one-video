import React from "react";
import { crowdRow, hash } from "../../../shared/tableau.mjs";

type PropState = { x: number; y: number; spread: number; size: number; h: number; speed: number; count: number; seed: number; opacity: number; enter: number; side?: string };
type Props = { s: PropState; W: number; H: number };

const CITY_COLORS = ["#f5ad73", "#84cfd6", "#eb9db1", "#a3a4e4", "#f3ca72", "#94c6ae"];
export const City: React.FC<Props> = ({ s, W, H }) => {
  const count = Math.round(s.count), width = s.spread * W, slot = width / count;
  const left = s.x * W - width / 2, base = s.y * H, tallest = s.size * Math.min(W, H);
  return <g opacity={s.opacity * s.enter}>
    {Array.from({ length: count }, (_, i) => {
      const x = left + (i + 0.08) * slot, w = slot * 0.85;
      const h = tallest * (0.37 + 0.55 * hash(i, s.seed));
      const color = CITY_COLORS[(i + Math.floor(hash(i, s.seed + 1) * 4)) % CITY_COLORS.length];
      const rows = Math.min(10, 3 + Math.floor(h / Math.max(1, slot)));
      return <g key={i} transform={`translate(${x} ${base - h})`}>
        <path d={`M -${w * 0.05} 0 L ${w * 0.19} -${h * 0.08} H ${w * 0.8} L ${w * 1.05} 0 Z`} fill={color} />
        <rect width={w} height={h} rx={w * 0.05} fill={color} />
        <rect x={w * 0.76} width={w * 0.24} height={h} fill="#665492" opacity="0.16" />
        {Array.from({ length: rows * 3 }, (_, j) => <rect key={j} x={w * (0.13 + (j % 3) * 0.26)} y={h * (0.13 + Math.floor(j / 3) * 0.67 / rows)} width={w * 0.13} height={h * 0.39 / rows} rx={w * 0.024} fill={hash(j, s.seed + i) < 0.4 ? "#fff4bc" : "#fff9ed"} opacity="0.9" />)}
        <rect x={w * 0.32} y={h * 0.84} width={w * 0.27} height={h * 0.16} rx={w * 0.03} fill="#725b88" opacity="0.55" />
      </g>;
    })}
    <rect x={left} y={base} width={width} height={H * 0.008} rx={H * 0.003} fill="#f2d09d" />
  </g>;
};

export const SteppedCliff: React.FC<Props> = ({ s, W, H }) => {
  const width = s.spread * W, height = s.h * H;
  const n = Math.max(2, Math.min(8, Math.round(s.count))), step = height / n;
  const edge = Array.from({ length: n }, (_, i) => [
    [i * width / n, i * step], [(i + 1) * width / n, i * step],
  ]).flat();
  const crest = edge.map(([x, y]) => `${x},${y}`).join(" ");
  return <g transform={`translate(${s.x * W} ${s.y * H - height}) scale(${s.side === "right" ? -1 : 1} 1) translate(${-width / 2} 0)`} opacity={s.opacity * s.enter}>
    <polygon points={`${crest} ${width},${height} 0,${height}`} fill="#e9ac73" />
    {edge.filter((_, i) => i % 2 === 0).map(([x, y], i) => <g key={i}>
      <path d={`M ${x} ${y + step * 0.32} l ${width / n * 0.88} ${step * 0.37} v ${step * 0.24} l ${-width / n * 0.88} ${-step * 0.24}Z`} fill={i % 2 ? "#f2c67f" : "#cf845f"} opacity="0.66" />
      <path d={`M ${x + width / n * (0.2 + hash(i, s.seed) * 0.25)} ${y + step * 0.67} l ${width / n * 0.12} ${step * 0.29}`} stroke="#b87665" strokeWidth={H * 0.003} strokeLinecap="round" />
    </g>)}
    <polyline points={crest} stroke="#fce4a9" strokeWidth={H * 0.013} strokeLinejoin="round" fill="none" />
    <polyline points={crest} stroke="#88c88e" strokeWidth={H * 0.007} strokeLinejoin="round" fill="none" />
  </g>;
};

const SHIRTS = ["#e45c79", "#7b71c4", "#349b9d", "#e88443", "#417cc0", "#b95d9e"];
const SKIN = ["#ffdcaf", "#d89870", "#a7614a", "#f5b58d"];
const HAIR = ["#533745", "#553d62", "#8e4b36"];
export const Crowd: React.FC<Props & { t: number }> = ({ s, W, H, t }) => (
  <g opacity={s.opacity * s.enter}>
    {crowdRow(s).map((member) => {
      const { i, x, y, size, phase, shirt, hair, skin } = member;
      const z = size * Math.min(W, H) / 100;
      const swing = Math.sin(t * 4.8 * s.speed + phase);
      const nod = Math.sin(t * 3.1 * s.speed + phase);
      const blink = Math.cos(t * 1.7 * s.speed + phase) > 0.992;
      const tone = SKIN[skin], jacket = SHIRTS[shirt], hairColor = HAIR[hair];
      return <g key={i} transform={`translate(${x * W} ${y * H}) scale(${z})`}>
        <ellipse cy="-1" rx="29" ry="5" fill="#ac7665" opacity="0.23" />
        <g transform={`translate(${swing * 2.8} ${nod * 2.4})`}>
          <path d={`M-10 -26L${-12 + swing * 4} -5 M10 -26L${12 - swing * 4} -5`} fill="none" stroke="#5b4a75" strokeWidth="10" strokeLinecap="round" />
          <path d={`M-16 -45L-26 ${-30 + swing * 5} M16 -45L26 ${-30 - swing * 5}`} fill="none" stroke={tone} strokeWidth="8" strokeLinecap="round" />
          <rect x="-20" y="-52" width="40" height="30" rx="12" fill={jacket} />
          <path d="M-10 -46L1 -40L11 -46" fill="none" stroke="#fff8dd" strokeWidth="3" strokeLinecap="round" />
          <circle cy="-71" r="25" fill={tone} />
          {hair === 0 ? <path d="M-25 -69Q-29 -103 0 -99Q27 -100 25 -74Q7 -73 -5 -84Q-12 -73 -25 -69Z" fill={hairColor} />
            : hair === 1 ? <path d="M-26 -69Q-31 -86 -14 -96Q-5 -104 8 -96Q27 -99 26 -71L15 -81L6 -76L-7 -84Z" fill={hairColor} />
              : <><path d="M-22 -78Q-17 -107 16 -95Q27 -90 25 -73Q0 -71 -22 -78Z" fill={jacket} /><path d="M-21 -76H28" stroke={hairColor} strokeWidth="5" strokeLinecap="round" /></>}
          <ellipse cx="-8" cy="-69" rx="2.2" ry={blink ? 0.7 : 3} fill="#403044" />
          <ellipse cx="9" cy="-69" rx="2.2" ry={blink ? 0.7 : 3} fill="#403044" />
          <path d={i % 3 ? "M-3 -61Q1 -56 6 -61" : "M-4 -60H5"} stroke="#8a4d55" strokeWidth="2" fill="none" strokeLinecap="round" />
        </g>
      </g>;
    })}
  </g>
);

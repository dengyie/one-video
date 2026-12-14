import React from "react";
import { useLayout, useScene, useTheme, useTime } from "../engine/context";
import { actorsAt } from "../../../shared/actors.mjs";
import type { Actor } from "../../../shared/actors.mjs";

type Pose = ReturnType<typeof actorsAt>[number]["pose"];
const INK = "#272341";
const PAPER = "#fffaf0";
const STICKERS = ["#ffd567", "#8fe1cc", "#ff9fb8", "#b5ccfe", "#e1b5ff"];
const PATHS = {
  bolt: "M5 -44 L-25 4 H-5 L-10 43 L27 -10 H7 Z",
  heart: "M0 31 C-17 18 -41 2 -36 -16 C-33 -30 -13 -34 0 -19 C13 -34 33 -30 36 -16 C41 2 17 18 0 31 Z",
  star: "M0 -39 L11 -12 L39 -10 L18 9 L24 36 L0 21 L-24 36 L-18 9 L-39 -10 L-11 -12 Z",
  check: "M-29 1 L-9 22 L31 -22",
};

function Character({ actor, pose, color }: { actor: Actor; pose: Pose; color: string }) {
  const side = actor.shape === "spark";
  const faceX = Math.max(-1, Math.min(1, pose.look)) * 7;
  const arm = Math.max(-1, Math.min(1, pose.point)) * 33;
  return (
    <g stroke={INK} strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M-14 23 Q-18 38 -28 39" fill="none" transform={`rotate(${pose.gait * 42} -14 23)`} />
      <path d="M14 23 Q18 38 28 39" fill="none" transform={`rotate(${-pose.gait * 42} 14 23)`} />
      <path d="M-27 4 Q-39 4 -43 17" fill="none" transform={`rotate(${pose.gait * 25 + Math.max(0, -arm) * 1.7} -27 4)`} />
      <path d="M27 4 Q39 4 43 17" fill="none" transform={`rotate(${-pose.gait * 25 - Math.max(0, arm) * 1.7} 27 4)`} />
      {side
        ? <path d="M-23 -13 Q-43 -27 -37 -46 Q-19 -48 -12 -24 M19 -16 Q40 -28 37 -46 Q19 -48 10 -23" fill={color} />
        : <path d="M0 -26 Q-25 -23 -25 -43 Q-8 -47 0 -30 Q6 -49 25 -48 Q26 -29 0 -26Z" fill="#9ede78" />}
      <path d="M-34 4 Q-34 -29 0 -29 Q34 -29 34 4 Q33 31 0 32 Q-33 31 -34 4Z" fill={color} />
      <path d="M-19 -16 Q-13 -21 -7 -21" fill="none" stroke={PAPER} strokeWidth={4} opacity={0.8} />
      <g transform={`translate(${faceX} 0)`} stroke="none">
        <ellipse cx={-12} cy={0} rx={3.9} ry={5.1 * pose.eyes} fill={INK} />
        <ellipse cx={12} cy={0} rx={3.9} ry={5.1 * pose.eyes} fill={INK} />
        <ellipse cx={-20} cy={9} rx={5} ry={2.7} fill="#fd8087" />
        <ellipse cx={20} cy={9} rx={5} ry={2.7} fill="#fd8087" />
        {pose.react > 0.22
          ? <ellipse cy={11} rx={3.8} ry={2.7 + 3 * pose.react} fill={INK} />
          : <path d="M-4 10 Q0 15 4 10" fill="none" stroke={INK} strokeWidth={2.5} />}
      </g>
    </g>
  );
}

function Sticker({ actor, pose, color }: { actor: Actor; pose: Pose; color: string }) {
  if (actor.kind === "character") return <Character actor={actor} pose={pose} color={color} />;
  if (actor.kind === "word" || actor.kind === "badge") {
    const word = actor.kind === "word";
    const text = word ? actor.text ?? "" : `${pose.count}`;
    const width = word ? Math.min(520, Math.max(84, Array.from(text).length * 29 + 36)) : 90;
    return (
      <g>
        <rect x={-width / 2} y={-27} width={width} height={58} rx={21} fill={INK} />
        <rect x={-width / 2} y={-32} width={width} height={58} rx={21} fill={color} stroke={INK} strokeWidth={3} />
        <text x={0} y={-2} textAnchor="middle" dominantBaseline="central" fill={INK} fontWeight={900}
          fontSize={Math.min(30, (width - 24) / Math.max(1, Array.from(text).length))}>{text}</text>
      </g>
    );
  }
  if (actor.kind === "prop" && (!actor.shape || actor.shape === "orb")) {
    return (
      <g stroke={INK} strokeWidth={3.5}>
        <circle cy={4} r={34} fill={INK} />
        <circle r={34} fill={PAPER} />
        <path d="M-34 0 A34 34 0 0 1 34 0 Z" fill={color} />
        <path d="M-25 -12 Q-20 -23 -10 -24" stroke={PAPER} strokeWidth={4.5} strokeLinecap="round" fill="none" />
        <circle r={10} fill={PAPER} /><circle r={4} fill={color} stroke="none" />
      </g>
    );
  }
  const key = actor.shape ?? "bolt";
  const path = key in PATHS ? PATHS[key as keyof typeof PATHS] : PATHS.bolt;
  return (
    <path d={path} pathLength={1} fill={key === "check" ? "none" : color} fillOpacity={Math.max(0, (pose.draw - 0.82) / 0.18)}
      stroke={INK} strokeWidth={key === "check" ? 7 : 3.6} strokeLinecap="round" strokeLinejoin="round"
      strokeDasharray={pose.draw < 1 ? `${pose.draw} 1` : undefined} />
  );
}

export const Actors: React.FC<{ space: "world" | "screen" }> = ({ space }) => {
  const { actors } = useScene();
  const theme = useTheme();
  const t = useTime();
  const { width, height } = useLayout();
  const states = actorsAt(actors ?? [], t, width, height).filter((state) => state.space === space);
  if (!states.length) return null;
  const colors = theme.name === "playful-collage" ? STICKERS : theme.palette;
  return (
    <svg width={width} height={height} aria-hidden style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: space === "world" ? "visible" : undefined }}>
      {states.map(({ actor, pose, matrix, opacity }, i) => (
        <g key={actor.id} transform={`matrix(${matrix.join(" ")}) scale(${actor.size * Math.min(width, height) / 100})`} opacity={opacity}>
          <Sticker actor={actor} pose={pose} color={actor.color ?? colors[i % colors.length] ?? STICKERS[0]} />
        </g>
      ))}
    </svg>
  );
};

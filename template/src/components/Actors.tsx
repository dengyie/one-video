import React from "react";
import { useVideoConfig } from "remotion";
import { useLayout, useScene, useTheme, useTime } from "../engine/context";
import { actorsAt, eyeOpacity, mouthAt } from "../../../shared/actors.mjs";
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

function ExpressiveMouth({ pose, openness }: { pose: Pose; openness: number }) {
  const round = Math.max(pose.surprise, pose.react);
  const center = 11 + 2 * pose.sad;
  const corner = center - 3.5 * pose.delight + 3.5 * pose.sad + 2 * pose.angry;
  const half = 6 + 2.8 * pose.delight - 2.4 * round - 1.5 * openness;
  return (
    <g strokeWidth={1.8}>
      <path d={`M${-half} ${corner} Q0 ${center - 4 * openness} ${half} ${corner} Q0 ${center + 20 * openness} ${-half} ${corner}Z`} fill={INK} />
      <path d={`M${-half * 0.53} ${center + 6 * openness} Q0 ${center + 2 * openness} ${half * 0.53} ${center + 6 * openness} Q0 ${center + 10 * openness} ${-half * 0.53} ${center + 6 * openness}Z`}
        fill="#fa8791" stroke="none" opacity={Math.max(0, (openness - 0.4) / 0.6)} />
    </g>
  );
}

function RiggedCharacter({ actor, pose, color, mouth }: { actor: Actor; pose: Pose; color: string; mouth?: number }) {
  const spark = actor.shape === "spark";
  const tilt = 9 * pose.follow + 4 * pose.look + 5 * pose.focus * pose.look + 12 * pose.thinking;
  const eyes = pose.eyes * (1 - 0.42 * pose.focus) + 0.36 * pose.surprise;
  const smile = pose.delight * (1 - Math.max(pose.sad, pose.angry));
  const leaf = spark ? "#ffb56b" : "#8fe2a3";
  const cheek = spark ? "#f27286" : "#ffb29f";
  const step = (side: number) => side * pose.gait;
  const aim = (side: number) => Math.max(0, side * pose.point);
  const arm = (side: number) => side < 0 ? pose.waveLeft : pose.waveRight;
  const lift = (side: number) => Math.min(1, arm(side).lift);
  const wink = (side: number) => side < 0 ? pose.winkLeft : pose.winkRight;
  const eye = (side: number) => eyeOpacity(smile, wink(side), wink(-side));
  const eyeHeight = (side: number) => eyes * (1 - 0.8 * wink(side)) * (1 - 0.38 * pose.angry - 0.18 * pose.sad);
  const expressive = Math.max(pose.thinking, pose.sad, pose.angry, pose.wink);
  return (
    <g stroke={INK} strokeWidth={3.1} strokeLinejoin="round" strokeLinecap="round">
      <ellipse cx={0} cy={47} rx={29 + 6 * pose.landing} ry={5} fill={INK} stroke="none" opacity={0.17} />
      {[-1, 1].map((side) => <g key={side} transform={`translate(${side * 13} 18) rotate(${32 * step(side)})`}>
        <path d="M-5 1 Q-5 11 -4 16 L5 16 L8 1Z" fill={color} />
        <g transform={`translate(0 15) rotate(${Math.max(0, side * pose.stride) * 38 + 17 * pose.landing})`}>
          <path d={`M-4 -1 L5 -1 Q7 5 ${side * 9} 7 Q${side * 15} 8 ${side * 14} 13 L${-side * 7} 13 Q${-side * 9} 9 -4 -1Z`} fill={PAPER} />
        </g>
      </g>)}
      {[-1, 1].map((side) => <g key={side} transform={`translate(${side * 25} ${4 - 7 * pose.shrug}) rotate(${side * (23 - 53 * aim(side) - 114 * lift(side) - 46 * pose.shrug) - 29 * step(side)})`}>
        <path d={`M0 -5 Q${side * 10} -4 ${side * 14} 4 L${side * 13} 9 L${side * 6} 7 0 4Z`} fill={color} />
        <g transform={`translate(${side * 12} 6) rotate(${side * (23 - 60 * aim(side) + 19 * pose.follow - 28 * lift(side) + 31 * arm(side).wrist - 22 * pose.shrug)})`}>
          <path d={`M0 -3 Q${side * 7} -4 ${side * 9} -2 Q${side * (aim(side) > 0.5 ? 20 : 13)} -7 ${side * (aim(side) > 0.5 ? 19 : 12)} 1 Q${side * 13} 8 ${side * 4} 6 L0 4Z`} fill={PAPER} />
        </g>
      </g>)}
      <g transform={`rotate(${tilt + 6 * pose.nod} 0 13) translate(0 ${-3 * Math.abs(pose.gait) + 6 * pose.nod - 3 * pose.shrug})`}>
        {[-1, 1].map((side) => <g key={side} transform={`translate(${side * (spark ? 19 : 7)} -24) rotate(${side * (spark ? 18 : 36) + 22 * pose.follow})`}>
          <path d={spark ? "M-6 3 Q-17 -20 -7 -34 Q9 -32 10 -5 L5 4Z" : "M-4 3 Q-13 -15 2 -30 Q17 -18 7 1Z"} fill={leaf} />
          <path d={spark ? "M-4 -6 Q-9 -21 -5 -26 Q3 -26 4 -9Z" : "M0 -2 Q3 -14 3 -23"} stroke={spark ? "#f77990" : "#3b7862"} fill={spark ? "#f77990" : "none"} strokeWidth={1.5} />
        </g>)}
        <path d="M-34 4 Q-33 -27 0 -30 Q34 -27 34 4 Q32 32 0 33 Q-33 31 -34 4Z" fill={color} />
        <path d="M-31 11 Q-15 30 8 25 Q25 21 32 7 Q29 31 0 32 Q-26 31 -31 11Z" fill={INK} opacity={0.12} stroke="none" />
        <path d="M-24 -11 Q-19 -19 -10 -22" stroke={PAPER} fill="none" opacity={0.92} />
        <g transform={`translate(${Math.max(-1, Math.min(1, pose.look + 0.48 * pose.thinking)) * 7} ${-2 * pose.react - 2 * pose.thinking + 2 * pose.nod})`}>
          {[-1, 1].map((side) => <g key={side} transform={`translate(${side * 12} -1)`}>
            <g opacity={eye(side).open}>
              <ellipse rx={5.5} ry={7.2 * eyeHeight(side)} fill={INK} stroke="none" />
              <ellipse cx={1.25 + 0.7 * pose.look} cy={-2 * eyeHeight(side)} rx={1.7} ry={1.7 * eyeHeight(side)} fill={PAPER} stroke="none" />
            </g>
            <path d="M-6 2 Q0 -8 6 2" opacity={eye(side).arc} fill="none" strokeWidth={3} />
            <path d="M-5 -10 Q0 -13 4 -11" transform={`translate(0 ${-3 * pose.react - 4 * pose.surprise + 2 * pose.focus - 3 * side * pose.thinking + 2 * pose.angry}) rotate(${side * (pose.focus * 23 + 29 * pose.sad - 33 * pose.angry)})`} fill="none" strokeWidth={1.8} />
            <ellipse cx={side * 8} cy={9} rx={5.6} ry={3} fill={cheek} stroke="none" />
          </g>)}
          {(mouth !== undefined || expressive > 0) && <g opacity={mouth !== undefined ? 1 : expressive}>
            <ExpressiveMouth pose={pose} openness={mouth ?? Math.max(pose.react, pose.surprise) * 0.5} />
          </g>}
          {mouth === undefined && <g opacity={1 - expressive}>
            {pose.react + pose.surprise > 0.21 ? <ellipse cy={12} rx={4 + pose.react + 2 * pose.surprise} ry={2 + 5 * pose.react + 4 * pose.surprise} fill={INK} />
              : <path d={`M${-6 - 3 * smile} 10 Q0 ${18 + 8 * smile} ${6 + 3 * smile} 9 Q0 ${13 + 2 * pose.focus} ${-6 - 3 * smile} 10Z`} fill={INK} strokeWidth={1.6} />}
          </g>}
        </g>
      </g>
    </g>
  );
}

function Sticker({ actor, pose, color, rigged, mouth }: { actor: Actor; pose: Pose; color: string; rigged: boolean; mouth: number }) {
  if (actor.kind === "character") return rigged || actor.lipSync ? <RiggedCharacter actor={actor} pose={pose} color={color} mouth={actor.lipSync ? mouth : undefined} /> : <Character actor={actor} pose={pose} color={color} />;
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
  const { actors, layers, mouthTrack } = useScene();
  const theme = useTheme();
  const t = useTime();
  const { fps } = useVideoConfig();
  const mouth = mouthAt(mouthTrack, Math.round(t * fps));
  const { width, height } = useLayout();
  const states = actorsAt(actors ?? [], t, width, height).filter((state) => state.space === space);
  if (!states.length) return null;
  const colors = theme.name === "playful-collage" ? STICKERS : theme.palette;
  return (
    <svg width={width} height={height} aria-hidden style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: space === "world" ? "visible" : undefined }}>
      {states.map(({ actor, pose, matrix, opacity }, i) => (
        <g key={actor.id} transform={`matrix(${matrix.join(" ")}) scale(${actor.size * Math.min(width, height) / 100})`} opacity={opacity}>
          <Sticker actor={actor} pose={pose} mouth={mouth} color={actor.color ?? colors[i % colors.length] ?? STICKERS[0]} rigged={layers !== undefined ||
            actor.actions.some(({ type }) => type === "emote" || type === "wave" || type === "nod" || type === "shrug")} />
        </g>
      ))}
    </svg>
  );
};

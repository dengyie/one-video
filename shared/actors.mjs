// @ts-check
import { clamp01, easeInOut, easeOut } from "./ease.mjs";

/** @typedef {"walk" | "hop" | "look" | "point" | "react" | "emote" | "wave" | "nod" | "shrug" | "drop" | "throw" | "spin" | "wobble" | "pop" | "draw" | "pulse" | "orbit" | "count"} ActionType */
/** @typedef {{type: ActionType, t: number, expression?: "focus" | "surprise" | "delight" | "thinking" | "sad" | "angry" | "wink", duration?: number, dx?: number, dy?: number, height?: number, turns?: number, direction?: "left" | "right"}} Action */
/** @typedef {{id: string, kind: "character" | "prop" | "icon" | "word" | "badge", shape?: "sprout" | "spark" | "orb" | "bolt" | "heart" | "star" | "check", x: number, y: number, size: number, parent?: string, space?: "world" | "screen", color?: string, text?: string, value?: number, idle?: boolean, lipSync?: boolean, actions: Action[]}} Actor */
/** @typedef {[number, number, number, number, number, number]} Matrix */
/** @typedef {{matrix: Matrix, opacity: number, space: "world" | "screen"}} Placement */

const TAU = 2 * Math.PI;
/** @type {Record<ActionType, number>} */
const duration = { walk: 1.1, hop: 0.65, look: 0.7, point: 0.9, react: 0.55, emote: 0.9, wave: 1.2, nod: 0.65, shrug: 1, drop: 0.8, throw: 0.85, spin: 0.7, wobble: 0.6, pop: 0.45, draw: 0.6, pulse: 0.5, orbit: 1.2, count: 0.9 };

/** @param {number[] | undefined} track @param {number} frame */
export function mouthAt(track, frame) {
  return track?.[frame] ?? 0;
}

/** @param {number} smile @param {number} wink @param {number} otherWink */
export function eyeOpacity(smile, wink, otherWink) {
  const smilingEye = smile * (1 - otherWink);
  const open = (1 - smilingEye) * (1 - wink);
  return { open, arc: 1 - open };
}

/** @param {number} p */
export function bounce(p) {
  const x = clamp01(p), d = 2.75, n = d * d;
  if (x < 1 / d) return n * x * x;
  if (x < 2 / d) return n * (x - 1.5 / d) ** 2 + 0.75;
  if (x < 2.5 / d) return n * (x - 2.25 / d) ** 2 + 0.9375;
  return n * (x - 2.625 / d) ** 2 + 0.984375;
}

/** @param {Actor} actor @param {number} t */
export function actorPose(actor, t) {
  const clock = Math.max(0, t);
  const idle = actor.kind === "character" && actor.idle !== false;
  const breath = idle ? Math.sin(TAU * clock / 2.4) : 0;
  const blinkClock = (clock + (actor.id.length % 7) * 0.23) % 3.2;
  const pose = {
    x: actor.x, y: actor.y - 0.013 * actor.size * breath, rotation: 0,
    sx: 1 - 0.018 * breath, sy: 1 + 0.026 * breath, opacity: 1,
    eyes: idle ? 1 - 0.91 * Math.max(0, 1 - Math.abs(blinkClock - 2.75) / 0.095) : 1,
    gait: 0, stride: 0, follow: idle ? 0.12 * Math.sin(TAU * clock / 2.4 - 0.75) : 0,
    landing: 0, look: 0, point: 0, react: 0, draw: 1, count: actor.value ?? 0,
    focus: 0, surprise: 0, delight: 0, thinking: 0, sad: 0, angry: 0, wink: 0,
    winkLeft: 0, winkRight: 0, nod: 0, shrug: 0,
    waveLeft: { lift: 0, wrist: 0 }, waveRight: { lift: 0, wrist: 0 },
  };
  const entrance = new Set();
  for (const a of actor.actions) {
    const p = clamp01((t - a.t) / (a.duration ?? duration[a.type]));
    const active = t >= a.t && p < 1;
    const wave = 4 * p * (1 - p);
    const dir = a.direction === "left" ? -1 : 1;
    const dx = a.dx ?? -0.18 * dir, dy = a.dy ?? 0;
    switch (a.type) {
      case "walk":
        pose.x += dx * (1 - p);
        pose.y += dy * (1 - p) - Math.abs(Math.sin(TAU * 2 * p)) * wave * 0.028 * actor.size;
        pose.gait += Math.sin(TAU * 2 * p) * wave * dir;
        pose.stride += Math.cos(TAU * 2 * p) * wave;
        pose.follow += 0.46 * Math.sin(TAU * 2 * p - 0.65) * wave * dir;
        pose.look += active ? dir * 0.6 * Math.min(1, 8 * (1 - p)) : 0;
        break;
      case "hop":
      case "throw":
        pose.x += dx * (1 - p);
        pose.y += (a.dy ?? 0) * (1 - p) - wave * (a.height ?? (a.type === "hop" ? 0.11 : 0.25));
        if (a.type === "hop") {
          const impact = Math.sin(Math.PI * clamp01((p - 0.8) / 0.2)) * 0.16;
          pose.sx *= 1 + impact;
          pose.sy *= 1 - impact;
          pose.landing += impact * 6;
          pose.follow += Math.sin(2 * Math.PI * p - 0.32) * wave * 0.65 * dir;
        }
        break;
      case "look":
      case "point": {
        const hold = easeOut(p * 5) * easeOut((1 - p) * 5);
        pose.look += dir * hold;
        if (a.type === "point") pose.point += dir * hold;
        break;
      }
      case "react": {
        const squash = Math.sin(TAU * p) * wave * 0.23;
        pose.sx *= 1 - squash;
        pose.sy *= 1 + squash;
        pose.y -= 0.07 * wave;
        pose.react = Math.max(pose.react, wave);
        pose.follow += Math.sin(TAU * p - 0.5) * wave * 0.8;
        break;
      }
      case "emote": {
        if (!a.expression) break;
        const attack = a.expression === "surprise" ? 0.12 : a.expression === "focus" || a.expression === "thinking" ? 0.33 : 0.21;
        const hold = easeOut(clamp01(p / attack)) * easeInOut(clamp01((1 - p) / 0.36));
        pose[a.expression] = Math.max(pose[a.expression], hold);
        if (a.expression === "wink") {
          const eye = dir < 0 ? "winkLeft" : "winkRight";
          pose[eye] = Math.max(pose[eye], hold);
        }
        pose.look += a.direction ? dir * hold * (a.expression === "focus" ? 0.8 : 0.34) : 0;
        pose.follow += Math.sin(Math.PI * 2 * p - 0.6) * hold * (a.expression === "delight" ? 0.55 : 0.25);
        break;
      }
      case "wave": {
        const lift = easeInOut(clamp01(p * 4)) * easeInOut(clamp01((1 - p) * 4));
        const arm = dir < 0 ? pose.waveLeft : pose.waveRight;
        arm.lift += lift;
        arm.wrist += lift * Math.sin(TAU * 3 * p);
        break;
      }
      case "nod":
        pose.nod += Math.sin(TAU * 1.5 * p) * wave;
        break;
      case "shrug":
        pose.shrug = Math.max(pose.shrug, easeInOut(clamp01(p * 4)) * easeInOut(clamp01((1 - p) * 4)));
        break;
      case "drop":
        pose.y -= (a.height ?? 0.35) * (1 - bounce(p));
        break;
      case "spin":
        pose.rotation += TAU * (a.turns ?? dir) * easeInOut(p);
        break;
      case "wobble":
        pose.rotation += 0.45 * Math.sin(TAU * 2 * p) * wave * dir;
        break;
      case "pop": {
        if (!entrance.has("pop") || active) {
          const k = p - 1;
          const s = Math.max(0.001, 1 + 2.45 * k ** 3 + 1.45 * k ** 2);
          pose.sx *= s;
          pose.sy *= s;
          pose.opacity *= clamp01(5 * p);
        }
        entrance.add("pop");
        break;
      }
      case "draw":
        if (!entrance.has("draw") || active) pose.draw = easeInOut(p);
        entrance.add("draw");
        break;
      case "pulse":
        pose.sx *= 1 + 0.25 * wave;
        pose.sy *= 1 + 0.25 * wave;
        break;
      case "orbit": {
        const theta = TAU * (a.turns ?? dir) * p;
        pose.x += (a.dx ?? 0.08) * (Math.cos(theta) - 1);
        pose.y += (a.dy ?? 0.08) * Math.sin(theta);
        break;
      }
      case "count":
        if (!entrance.has("count") || active) pose.count = Math.round((actor.value ?? 0) * easeOut(p));
        entrance.add("count");
        break;
    }
  }
  if (actor.kind === "icon" && pose.draw === 0) pose.opacity = 0;
  return pose;
}

/** @param {Matrix} a @param {Matrix} b @returns {Matrix} */
export function compose(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/** @param {Actor[]} actors @param {number} t @param {number} width @param {number} height */
export function actorsAt(actors, t, width, height) {
  const states = actors.map((actor) => ({ actor, pose: actorPose(actor, t) }));
  const byId = new Map(states.map((state) => [state.actor.id, state]));
  /** @type {Map<string, Placement>} */
  const placed = new Map();
  /** @param {typeof states[number]} state @param {Set<string>} ancestors @returns {Placement} */
  const place = (state, ancestors) => {
    const { actor, pose } = state;
    const cached = placed.get(actor.id);
    if (cached) return cached;
    const { sx, sy, rotation, x, y, opacity } = pose;
    const c = Math.cos(rotation), s = Math.sin(rotation);
    /** @type {Matrix} */
    const local = [sx * c, sx * s, -sy * s, sy * c, x * width, y * height];
    const parent = actor.parent ? byId.get(actor.parent) : undefined;
    ancestors.add(actor.id);
    const next = parent && !ancestors.has(parent.actor.id) ? place(parent, ancestors) : undefined;
    ancestors.delete(actor.id);
    /** @type {Placement} */
    const result = next
      ? { matrix: compose(next.matrix, local), opacity: next.opacity * opacity, space: next.space }
      : { matrix: local, opacity, space: actor.space ?? "world" };
    placed.set(actor.id, result);
    return result;
  };
  return states.map((state) => ({ ...state, ...place(state, new Set()) }));
}

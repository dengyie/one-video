// @ts-check
import { easeOut } from "./ease.mjs";

/** @typedef {{id: string, kind: "burst" | "streak" | "glow", heading?: number, x: number, y: number, size: number, color: string, t: number, duration: number}} Effect */
/** @param {Effect} effect @param {number} t */
export function effectAt(effect, t) {
  const p = (t - effect.t) / effect.duration;
  if (p < 0 || p >= 1) return null;
  let seed = 1;
  for (const ch of effect.id) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) >>> 0;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const travel = easeOut(p);
  const particles = effect.kind === "glow" ? [] : Array.from({ length: effect.kind === "burst" ? 18 : 12 }, (_, i) => {
    const angle = effect.kind === "streak" && effect.heading !== undefined
      ? (effect.heading + ((i + next() * 0.65) / 12 - 0.5) * 62) * Math.PI / 180
      : 2 * Math.PI * (i + next() * 0.65) / (effect.kind === "burst" ? 18 : 12);
    const distance = 0.3 + next() * 0.64;
    return { angle, distance: distance * (0.16 + travel * 0.96), width: 0.017 + next() * 0.026, spin: 1.6 + 3 * next(), spark: i % 3 === 0 };
  });
  return { p, travel, opacity: Math.min(1, p * 28) * (1 - p) ** 1.5, particles };
}

// @ts-check
import { clamp01, easeInOut } from "./ease.mjs";

export const BACKGROUND_DEPTH = 0.08;
export const MAX_BACKGROUND_DEPTH = 0.15;

/** @template {string | undefined} T @param {T} motion @param {boolean} layered @returns {T | "none"} */
export const backdropMediaMotion = (motion, layered) => layered ? "none" : motion;

/** @param {number} [depth] */
export function backgroundDepth(depth = BACKGROUND_DEPTH) {
  return Number.isFinite(depth) ? Math.min(MAX_BACKGROUND_DEPTH, Math.max(0, depth)) : BACKGROUND_DEPTH;
}

/** @param {number | undefined} depth @param {number} t @param {number} duration */
export function backgroundMotion(depth, t, duration) {
  const d = backgroundDepth(depth);
  return {
    zoom: 1 + d * 0.04,
    x: d * 0.03 * (easeInOut(clamp01(t / Math.max(8, duration))) - 0.5),
  };
}

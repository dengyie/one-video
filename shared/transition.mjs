// @ts-check
import { clamp01, easeInOut, easeOut } from "./ease.mjs";

/** @typedef {"ease-in-out" | "linear" | "ease-out"} TransitionEasing */

/** @param {number} frame @param {number} frames @param {TransitionEasing} [easing] */
export function transitionProgress(frame, frames, easing) {
  const p = frame / Math.max(1, frames);
  if (easing === "linear") return clamp01(p);
  if (easing === "ease-out") return easeOut(p);
  return easeInOut(p);
}

/** @param {"in" | "out"} side @param {number} frame @param {number} frames @param {number} split @param {TransitionEasing} [easing] */
export function dipOpacity(side, frame, frames, split, easing) {
  return side === "out"
    ? 1 - transitionProgress(frame, split, easing)
    : transitionProgress(frame - split, frames - split, easing);
}

/** @param {"in" | "out"} side @param {number} p */
export const zoomScale = (side, p) => side === "in" ? 0.975 + 0.025 * p : 1 + 0.02 * p;

/** @param {number} p @param {number} length */
export const whipBlur = (p, length) => Math.sin(Math.PI * p) * 0.009 * length;

/** @param {number} frame @param {number} frames */
export const closingFade = (frame, frames) => frames <= 1 ? 1 : easeInOut(frame / (frames - 1));

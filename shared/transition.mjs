// @ts-check
import { clamp01, easeInOut, easeOut } from "./ease.mjs";

/** @typedef {"ease-in-out" | "linear" | "ease-out"} TransitionEasing */

export const INTENT_TRANSITION = /** @type {const} */ ({
  "same-space": "fade",
  "evidence-drill": "through",
  "chapter-break": "wipe",
  "time-jump": "dip",
});

/** @typedef {keyof typeof INTENT_TRANSITION} TransitionIntent */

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

/** @param {"in" | "out"} side @param {number} p @param {number} [strength] */
export function throughScale(side, p, strength = 1) {
  const scale = side === "in" ? 1.35 - 0.35 * easeOut(p) : 1 + 3 * p ** 1.5;
  return strength === 1 ? scale : 1 + (scale - 1) * strength;
}

/** @param {"in" | "out"} side @param {number} p @param {number} dx @param {number} dy @param {number} [length] */
export function wipeMask(side, p, dx, dy, length) {
  const unit = length === undefined ? "%" : "px";
  const edge = length === undefined ? p * 100 : Math.round(p * length);
  const covered = `${edge}${unit}`;
  const remaining = `${(length ?? 100) - edge}${unit}`;
  if (side === "in") {
    return dy === 0 ? (dx > 0 ? `inset(0 0 0 ${remaining})` : `inset(0 ${remaining} 0 0)`) : dy > 0 ? `inset(${remaining} 0 0 0)` : `inset(0 0 ${remaining} 0)`;
  }
  return dy === 0 ? (dx > 0 ? `inset(0 ${covered} 0 0)` : `inset(0 0 0 ${covered})`) : dy > 0 ? `inset(0 0 ${covered} 0)` : `inset(${covered} 0 0 0)`;
}

/** @param {number} p @param {number} length */
export const whipBlur = (p, length) => Math.sin(Math.PI * p) * 0.009 * length;

/** @param {number} frame @param {number} frames */
export const closingFade = (frame, frames) => frames <= 1 ? 1 : easeInOut(frame / (frames - 1));

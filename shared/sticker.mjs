// @ts-check

import { textEms } from "./labels.mjs";

/** @param {{width: number, height: number}} art @param {number} [size] @param {number} [outlineWidth] */
export function stickerGeometry(art, size = 360, outlineWidth = 8) {
  const scale = size / Math.max(art.width, art.height);
  const w = art.width * scale;
  const h = art.height * scale;
  return { w, h, outlineWidth, labelWidth: Math.max(w, size * 0.84), tagGap: outlineWidth + 10, tagHeight: 32 };
}

/** @param {string} text @param {number} labelWidth */
export const stampFontSize = (text, labelWidth) => Math.min(40, Math.max(1, labelWidth - 28) / Math.max(1, textEms(text)));

export const STICKER_ENTRY_SECONDS = 0.58;

/** @param {string} [entry] */
export const stickerStampDelay = (entry) => entry === "none" ? 0 : 0.24;

/** @param {number} duration */
export const stickerMotionScale = (duration) => Math.min(1, Math.max(0.001, duration) / STICKER_ENTRY_SECONDS);

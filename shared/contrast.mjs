// @ts-check

/** @param {number} channel An sRGB channel from 0 to 255. */
function linear(channel) {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** @param {number} r @param {number} g @param {number} b */
export function rgbLuminance(r, g, b) {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** @param {string} color An opaque sRGB color in #RGB or #RRGGBB form. */
export function relativeLuminance(color) {
  const match = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color.trim());
  if (!match) return null;
  const hex = match[1].length === 3 ? [...match[1]].map((c) => c + c).join("") : match[1];
  return rgbLuminance(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16));
}

/** @param {string} first @param {string} second */
export function contrastRatio(first, second) {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return a === null || b === null ? null : (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** @param {string} fill */
export function highlightInk(fill) {
  const darkInk = "#0b0f19";
  const original = contrastRatio(fill, darkInk);
  if (original === null || original >= 4.5) return darkInk;
  return (contrastRatio(fill, "#fff") ?? 0) >= (contrastRatio(fill, "#000") ?? 0) ? "#fff" : "#000";
}

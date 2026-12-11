// @ts-check

/** @param {number} [dim] @returns {[number, number][]} Normalized frame height and black opacity. */
function mediaDimStops(dim = 0.35) {
  return [[0, dim * 0.6], [0.6, dim], [1, Math.min(0.9, dim + 0.3)]];
}

/** @param {number} [dim] */
export function mediaDimGradient(dim) {
  return `linear-gradient(180deg, ${mediaDimStops(dim).map(([y, alpha]) => `rgba(0,0,0,${alpha}) ${y * 100}%`).join(", ")})`;
}

/** Mean sRGB channel transmission across the visible part of a frame-space box.
 * @param {number | undefined} dim
 * @param {number} top
 * @param {number} bottom
 */
export function mediaDimTransmission(dim, top, bottom) {
  const clamp = (/** @type {number} */ y) => Math.max(0, Math.min(1, y));
  const from = clamp(top), to = clamp(bottom);
  const stops = mediaDimStops(dim);
  let sum = 0;
  for (let i = 1; i < stops.length; i++) {
    const [y0, a0] = stops[i - 1], [y1, a1] = stops[i];
    const lo = Math.max(from, y0), hi = Math.min(to, y1);
    if (hi < lo) continue;
    const alpha = a0 + (a1 - a0) * ((lo + hi) / 2 - y0) / (y1 - y0);
    if (from === to) return 1 - alpha;
    sum += (1 - alpha) * (hi - lo);
  }
  return sum / (to - from);
}

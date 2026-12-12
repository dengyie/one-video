// @ts-check

/** @param {string} motion @param {number} t @param {number} duration */
export function mediaFillFraming(motion = "in", t, duration) {
  const p = Math.max(0, Math.min(1, t / Math.max(1, duration)));
  const z = 0.05;
  const shift = (0.5 - p) * z * 50;
  switch (motion) {
    case "in": return { scale: 1 + z * p, xPercent: 0, yPercent: 0 };
    case "out": return { scale: 1 + z * (1 - p), xPercent: 0, yPercent: 0 };
    case "left": return { scale: 1 + z, xPercent: shift, yPercent: 0 };
    case "right": return { scale: 1 + z, xPercent: (p - 0.5) * z * 50, yPercent: 0 };
    case "up": return { scale: 1 + z, xPercent: 0, yPercent: shift };
    default: return { scale: 1, xPercent: 0, yPercent: 0 };
  }
}

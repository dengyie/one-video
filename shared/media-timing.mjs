// @ts-check
/** @typedef {{ t?: number, speed: number }[]} Ramp */

// Integrate the blended speed at the midpoint of each project frame.
/** @param {number} t @param {Ramp | undefined} ramp @param {number} fps */
export function rampTime(t, ramp, fps) {
  if (!ramp?.length) return t;
  /** @param {number} x */
  const speedAt = (x) => {
    let v = 1;
    for (const k of ramp) {
      const at = k.t ?? 0;
      if (x < at) break;
      const p = Math.min(1, (x - at) / 0.3);
      v += (k.speed - v) * (p * p * (3 - 2 * p));
    }
    return v;
  };
  let s = 0;
  for (let i = 0, n = Math.round(t * fps); i < n; i++) s += speedAt((i + 0.5) / fps) / fps;
  return s;
}

/** @param {number} t @param {number} startFrom @param {Ramp | undefined} ramp @param {number} fps */
export const footageTime = (t, startFrom, ramp, fps) => startFrom + rampTime(Math.max(0, t), ramp, fps);

/** @param {{ frame: number, asset: string }[] | undefined} track @param {number} frame */
export function sourceShotAt(track, frame) {
  for (let i = (track?.length ?? 0) - 1; i >= 0; i--) {
    const shot = track?.[i];
    if (shot && shot.frame <= Math.max(0, frame)) return shot;
  }
}

// One-based sequence index, holding on either end of the source.
/** @param {number} time @param {number} fps @param {number} [frames] */
export function mediaFrame(time, fps, frames = Infinity) {
  const frame = time * fps;
  const nearest = Math.round(frame);
  const tolerance = 2 * Number.EPSILON * Math.max(1, Math.abs(frame));
  const index = Math.abs(frame - nearest) <= tolerance ? nearest : Math.floor(frame);
  return Math.min(frames, Math.max(1, index + 1));
}

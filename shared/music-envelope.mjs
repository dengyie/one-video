// @ts-check
import { clamp01 } from "./ease.mjs";

export const LEGACY_DUCK_RAMP_SECONDS = 0.35;

/**
 * @param {number} fps
 * @param {number} duration
 * @param {{volume: number, duckTo: number, fade: number}} music
 * @param {[number, number][]} narration
 * @param {number} [ramp]
 */
export function musicVolumeProps(fps, duration, music, narration, ramp = LEGACY_DUCK_RAMP_SECONDS) {
  const duckTo = Math.min(music.volume, music.duckTo);
  return {
    loopVolumeCurveBehavior: /** @type {const} */ ("extend"),
    volume: (/** @type {number} */ frame) => {
      const t = frame / fps;
      let distance = Infinity;
      for (const [a, b] of narration) {
        if (t >= a && t <= b) { distance = 0; break; }
        distance = Math.min(distance, t < a ? a - t : t - b);
      }
      const duck = duckTo + (music.volume - duckTo) * clamp01(distance / ramp);
      const fade = Math.min(clamp01(t / music.fade), clamp01((duration - t) / music.fade));
      return duck * fade;
    },
  };
}

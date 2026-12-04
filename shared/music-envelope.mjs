// @ts-check
import { clamp01 } from "./ease.mjs";

export const LEGACY_DUCK_RAMP_SECONDS = 0.35;

/** @typedef {{fromFrame: number, toFrame: number, mode: "play" | "duck" | "silent", gain: number}} MusicWindow */

/**
 * @param {{ scenes: { music: MusicWindow[] }[] }} direction
 * @param {{volume: number, duckTo: number}} music
 * @param {number} rampFrames
 */
function directedGain(direction, music, rampFrames) {
  const windows = direction.scenes.flatMap(({ music: windows }) => windows.map(({ fromFrame, toFrame, mode, gain }) => ({
    fromFrame, toFrame, gain: gain * (mode === "duck" ? music.duckTo : music.volume),
  })));
  return (/** @type {number} */ frame) => {
    let lo = 0, hi = windows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (windows[mid].toFrame <= frame) lo = mid + 1;
      else hi = mid;
    }
    const window = windows[lo];
    if (!window || frame < window.fromFrame) return 0;
    const base = window.gain;
    let gain = base;
    for (let i = lo - 1; i >= 0 && frame - windows[i].toFrame < rampFrames; i--) {
      const other = windows[i];
      gain = Math.min(gain, other.gain + (base - other.gain) * clamp01((frame - other.toFrame) / rampFrames));
    }
    for (let i = lo + 1; i < windows.length && windows[i].fromFrame - frame < rampFrames; i++) {
      const other = windows[i];
      gain = Math.min(gain, other.gain + (base - other.gain) * clamp01((other.fromFrame - frame) / rampFrames));
    }
    return gain;
  };
}

/**
 * @param {number} fps
 * @param {number} duration
 * @param {{volume: number, duckTo: number, fade: number}} music
 * @param {[number, number][]} narration
 * @param {number} [ramp]
 * @param {{ scenes: { music: MusicWindow[] }[] }} [direction]
 */
export function musicVolumeProps(fps, duration, music, narration, ramp = LEGACY_DUCK_RAMP_SECONDS, direction) {
  const planned = direction && directedGain(direction, music, ramp * fps);
  return {
    loopVolumeCurveBehavior: /** @type {const} */ ("extend"),
    volume: (/** @type {number} */ frame) => {
      const t = frame / fps;
      const fade = Math.min(clamp01(t / music.fade), clamp01((duration - t) / music.fade));
      if (planned) return planned(frame) * fade;
      let distance = Infinity;
      for (const [a, b] of narration) {
        if (t >= a && t <= b) { distance = 0; break; }
        distance = Math.min(distance, t < a ? a - t : t - b);
      }
      const duck = music.duckTo + (music.volume - music.duckTo) * clamp01(distance / ramp);
      return duck * fade;
    },
  };
}

import { easeOut } from "../../../shared/ease.mjs";

/** @param {number} time @param {number} start @param {number} lastFrameTime */
export const dataReveal = (time, start, lastFrameTime) => {
  const cue = Math.min(start, lastFrameTime);
  if (time < cue) return 0;
  const end = Math.min(cue + 1, lastFrameTime);
  if (time >= end) return 1;
  return easeOut((time - cue) / (end - cue));
};

import { easeOut } from "../../../shared/ease.mjs";

/** @param {number} time @param {number} start @param {number} lastFrameTime */
export const dataReveal = (time, start, lastFrameTime) => {
  const end = Math.min(start + 1, lastFrameTime);
  if (time >= end) return 1;
  return easeOut((time - start) / (end - start));
};

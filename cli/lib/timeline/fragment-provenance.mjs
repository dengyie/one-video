import { mixInputHashes, sha256 } from "../audio/mix-inputs.mjs";
import { effectiveMusicConfig, loadMusicGrid } from "../audio/music.mjs";
import { hasFragments } from "../core/fragment-inputs.mjs";

const rangeSourceHash = (project) => {
  const music = effectiveMusicConfig(project.root, project.config);
  return sha256(JSON.stringify([mixInputHashes(project), music, loadMusicGrid(project.root, music)]));
};

export function withFragmentRangeProvenance(project, timeline) {
  return timeline.fragments?.length && hasFragments(project)
    ? { ...timeline, fragmentRangeSource: rangeSourceHash(project) }
    : timeline;
}

export function fragmentRangeStatus(project, timeline) {
  if (!timeline) return "missing";
  if (!timeline.fragmentRangeSource || !Array.isArray(timeline.fragments)) return "unverified";
  try {
    return timeline.fragmentRangeSource === rangeSourceHash(project) ? "current" : "stale";
  } catch {
    return "stale";
  }
}

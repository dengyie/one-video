import { mixInputHashes, sha256 } from "../audio/mix-inputs.mjs";
import { effectiveMusicConfig, loadMusicGrid } from "../audio/music.mjs";
import { hasFragments } from "../core/fragment-inputs.mjs";
import { selectedMusicEntry } from "../library/music.mjs";

const rangeSourceHash = (project) => {
  const music = effectiveMusicConfig(project.root, project.config);
  let entry;
  try {
    entry = selectedMusicEntry(music);
  } catch {
    return null;
  }
  return sha256(JSON.stringify([2, mixInputHashes(project, entry), music, loadMusicGrid(project.root, music)]));
};

export function withFragmentRangeProvenance(project, timeline) {
  if (timeline.fragments?.length && hasFragments(project)) {
    const source = rangeSourceHash(project);
    if (source) timeline.fragmentRangeSource = source;
  }
  return timeline;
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

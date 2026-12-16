export const MAX_BAR_SECONDS = 4 * 60 / 30;

export function beatFrame(time, { beats, downbeats, fps, preferBar = false, min = 0, max = Infinity }) {
  const nearest = (grid, window) => {
    let frame, distance = window + 1e-9;
    for (const beat of grid) {
      if (beat > time + window + 1e-9) break;
      const candidate = Math.round(beat * fps);
      const delta = Math.abs(beat - time);
      if (candidate >= min && candidate <= max && delta < distance) {
        frame = candidate;
        distance = delta;
      }
    }
    return frame;
  };
  return (preferBar ? nearest(downbeats, 0.25) : undefined) ?? nearest(beats, 0.12);
}

export function alignFragmentBoundaries(cut, fragmentStarts, { fps, subdivision, gridAt }) {
  const starts = new Map();
  const beatLengths = new Map();
  const missed = [];
  let padding = 0;
  for (const [i, scene] of cut.entries()) {
    scene.from += padding;
    scene.start = Math.round(scene.from * 1000 / fps) / 1000;
    const next = cut[i + 1];
    if (next && !fragmentStarts.has(next.id)) continue;
    const end = scene.from + scene.durationInFrames;
    const { beats, downbeats } = gridAt(scene, end / fps);
    const pulse = subdivision === "bar" && downbeats.length ? downbeats : beats;
    const beat = pulse.find((time) => Math.round(time * fps) >= end);
    if (beat === undefined) {
      missed.push(scene.id);
      continue;
    }
    const frame = Math.round(beat * fps);
    padding += frame - end;
    scene.durationInFrames += frame - end;
    scene.duration = scene.durationInFrames / fps;
    if (next) {
      starts.set(next.id, frame);
      const earlier = beats.findLast((time) => time < beat - 0.001);
      const later = beats.find((time) => time > beat + 0.001);
      const distances = [beat - earlier, later - beat].filter(Number.isFinite);
      if (distances.length) beatLengths.set(next.id, Math.min(...distances));
    }
  }
  return { starts, beatLengths, missed };
}

export function alignSceneBoundaries(cut, grid, sceneGrid, locked = new Set()) {
  const { fps } = grid;
  const minimum = ({ sb, tm, lines }) => Math.ceil(Math.max(
    1 / fps, tm?.duration ?? 0, lines.at(-1)?.end ?? 0, sb.duration ?? 0, sb.minDuration ?? 0,
  ) * fps - 1e-9);
  const starts = new Map();
  for (let i = 1; i < cut.length; i++) {
    const prev = cut[i - 1], next = cut[i];
    if (next.sb.snap === false || locked.has(next.id)) continue;
    const end = next.from + next.durationInFrames;
    const frame = beatFrame(next.from / fps, {
      ...grid, ...sceneGrid?.(next, prev), preferBar: true, min: prev.from + minimum(prev), max: end - minimum(next),
    });
    if (frame === undefined) continue;
    prev.durationInFrames = frame - prev.from;
    prev.duration = prev.durationInFrames / fps;
    next.from = frame;
    next.start = frame / fps;
    next.durationInFrames = end - frame;
    next.duration = next.durationInFrames / fps;
    starts.set(next.id, frame);
  }
  return starts;
}

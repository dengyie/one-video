const BEAT_ANCHORS = {
  hook: ["hook", "reveal"], turn: ["turn", "reveal"], climax: ["climax", "reveal"], landing: ["landing", "resolve"],
};
const DATA_SCENES = new Set(["stat-cards", "bar-compare", "bar-race", "line-chart", "share", "compare", "unit-grid", "scale-compare", "price-chart"]);

const isCredits = (type, beat) => type === "sources" || beat === "credits";

export function soundDirectionCue(type, beat, cues = {}) {
  if (!isCredits(type, beat)) return (BEAT_ANCHORS[beat] ?? ["reveal"]).find((name) => Object.hasOwn(cues, name));
}

function intensitySteps(cut, fps, { beats = [], downbeats = [] }) {
  if (!cut.some(({ sb }) => sb.music?.energy != null)) return [];
  const nearest = (grid, frame, radius, after, before) => grid.reduce((best, beat) => {
    const at = Math.round(beat * fps);
    return at > after && at < before && Math.abs(at - frame) <= radius &&
      (best == null || Math.abs(at - frame) < Math.abs(best - frame)) ? at : best;
  }, undefined);
  const steps = [];
  for (const { sb, from, durationInFrames } of cut) {
    const gain = 0.5 + 0.1 * (sb.music?.energy ?? 5);
    if (steps.at(-1)?.gain === gain) continue;
    const after = steps.at(-1)?.frame ?? -1;
    const before = from + durationInFrames;
    const frame = from === 0 ? 0 : nearest(downbeats, from, fps / 2, after, before) ??
      nearest(beats, from, fps / 4, after, before) ?? from;
    steps.push({ frame, gain });
  }
  return steps;
}

function shapeMusic(windows, steps) {
  if (!steps.length) return windows;
  return windows.flatMap((window) => {
    const points = [window.fromFrame, ...steps.map(({ frame }) => frame)
      .filter((frame) => window.fromFrame < frame && frame < window.toFrame), window.toFrame];
    return points.slice(0, -1).map((fromFrame, i) => ({
      ...window, fromFrame, toFrame: points[i + 1],
      gain: window.gain * steps.findLast(({ frame }) => frame <= fromFrame).gain,
    }));
  });
}

function gainWindows(from, end, speech, silent, duckGain) {
  const points = [...new Set([from, end, ...silent.flat(), ...speech.flat()])].sort((a, b) => a - b);
  const windows = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const start = points[i];
    const covers = ([a, b]) => a <= start && start < b;
    const mode = silent.some(covers) ? "silent" : speech.some(covers) ? "duck" : "play";
    const gain = mode === "silent" ? 0 : mode === "duck" ? duckGain : 1;
    if (windows.at(-1)?.mode === mode) windows.at(-1).toFrame = points[i + 1];
    else windows.push({ fromFrame: start, toFrame: points[i + 1], mode, gain });
  }
  return windows;
}

export function compileSoundDirection(cut, scenes, fps, grid = {}) {
  const intensity = intensitySteps(cut, fps, grid);
  return {
    version: 1,
    listening: "not_checked",
    scenes: cut.map(({ sb, sc, tm, lines, from, durationInFrames }, i) => {
      const end = from + durationInFrames;
      const bounds = (frame) => Math.max(from, Math.min(end, frame));
      const at = (seconds) => from + seconds * fps;
      const frameFor = (seconds) => bounds(Math.round(at(seconds)));
      const speech = (lines.length ? lines : tm?.duration ? [{ start: 0, end: tm.duration }] : []).flatMap((line) => {
        const fromFrame = bounds(Math.floor(at(line.start)));
        const toFrame = bounds(Math.ceil(at(line.end)));
        return toFrame > fromFrame ? [[fromFrame, toFrame]] : [];
      });
      const cues = scenes[i].cues;
      const cue = soundDirectionCue(sb.type, sc.beat, cues);
      const chapter = sb.chapter || sc.chapter || sb.type === "chapter";
      const anchor = cue
        ? { kind: cue, frame: Math.min(end - 1, frameFor(cues[cue])) }
        : BEAT_ANCHORS[sc.beat] || chapter
          ? { kind: BEAT_ANCHORS[sc.beat] ? sc.beat : "chapter", frame: speech[0]?.[0] ?? from }
          : null;
      const evidence = Boolean(sc.claims?.length || sb.shots?.some((shot) => shot.evidence?.length) || DATA_SCENES.has(sb.type));
      const credits = isCredits(sb.type, sc.beat);
      const tail = sc.beat === "landing"
        ? (cue ? anchor.frame : Math.max(from, (speech.at(-1)?.[1] ?? end) - Math.round(0.45 * fps)))
        : end;
      const silent = credits ? [[from, end]]
        : sc.beat === "hook" ? [[from, frameFor(0.45)]]
          : sc.beat === "turn" ? [[bounds(anchor.frame - Math.round(0.18 * fps)), bounds(anchor.frame + Math.ceil(0.22 * fps))]]
            : tail < end ? [[tail, end]] : [];
      return {
        sceneId: sb.id, fromFrame: from, toFrame: end,
        reason: credits ? "source-reading" : sc.beat ?? (evidence ? "evidence" : chapter ? "chapter" : "scene"),
        ...(anchor && { anchor }),
        music: shapeMusic(gainWindows(from, end, speech, silent, evidence ? 0.5 : 1), intensity),
        sfx: {
          maxAutomatic: !credits && anchor && sc.beat !== "landing" ? 1 : 0,
          windows: gainWindows(from, end, speech, credits ? [[from, end]] : [[tail, end]], evidence ? 0.25 : 0.4),
        },
      };
    }),
  };
}

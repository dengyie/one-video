import { sameWorld } from "../timeline/transitions.mjs";
import { OVERLAY_EFFECTS } from "../timeline/events.mjs";
import { fragmentDef } from "../timeline/fragments.mjs";
import { paceOf, revealAt, TITLE_DETAIL, TITLE_KICKER, TITLE_MAIN } from "../../../shared/reveal.mjs";
import { issue } from "./issue.mjs";

const BAND = [1.2, 1.6];
const MAX_GAP = 3;

function entryFrames(scene, prev, timeline) {
  const { fps } = timeline;
  const p = scene.props ?? {};
  const theme = scene.theme ?? timeline.theme;
  const pace = paceOf(theme?.motion?.pace);
  const times = [];
  if (!prev || !sameWorld(prev, scene)) times.push(0);
  for (const o of scene.overlays ?? []) if (!OVERLAY_EFFECTS.has(o.type)) times.push(o.t);
  const list = (items) => (items ?? []).forEach((x, i) => times.push(revealAt(scene, pace, i, items.length, x?.cue)));
  const fragment = fragmentDef(scene.type);
  if (fragment) for (const item of p[fragment.group] ?? []) times.push(item.t);
  switch (scene.type) {
    case "canvas": for (const item of p.items ?? []) if (!item.settled) times.push(item.t ?? 0); break;
    case "tableau": for (const item of p.elements ?? []) if (!item.settled) times.push(item.t ?? 0); break;
    case "title": {
      const editorial = theme?.titleLayout === "editorial";
      if (p.kicker || (p.date && editorial)) times.push(TITLE_KICKER[0]);
      if (p.title) times.push(TITLE_MAIN[0]);
      if (p.subtitle || (p.date && !editorial)) times.push(TITLE_DETAIL[0]);
      break;
    }
    case "stat-cards": list(p.cards); break;
    case "bar-compare":
      list(p.items); break;
    case "scale-compare": list([...(p.items ?? [])].sort((a, b) => a.value - b.value)); break;
    case "timeline": list(p.events); break;
    case "unit-grid": list(p.groups); break;
    case "parallax":
    case "footage": if (p.title) times.push(p.title.t ?? 0.2); break;
  }
  return times.filter(Number.isFinite).map((t) => Math.ceil(t * fps - 1e-8))
    .filter((f) => f >= 0 && f < scene.durationInFrames).map((f) => scene.from + f);
}

export function fragmentPacingGate(timeline) {
  if (!(timeline.fragments?.length > 1)) return [];
  const { fps, scenes } = timeline;
  const frames = new Map();
  scenes.forEach((scene, i) => {
    if (!frames.has(scene.fragmentId)) frames.set(scene.fragmentId, new Set());
    for (const frame of entryFrames(scene, scenes[i - 1], timeline)) frames.get(scene.fragmentId).add(frame);
  });
  const pacing = timeline.fragments.filter((f) => f.durationInFrames > 0 && f.beat !== "credits").map((f) => ({
    ...f, rate: (frames.get(f.id)?.size ?? 0) * fps / f.durationInFrames,
  }));
  const out = [];
  const warn = (f, msg) => {
    const finding = issue("warn", "fragment-rhythm", msg, { from: f.from / fps, to: (f.to + 1) / fps });
    out.push({ ...finding, at: { ...finding.at, fragment: f.id } });
  };
  pacing.forEach((f, i) => {
    const prev = pacing[i - 1];
    if (prev && f.energy > prev.energy && f.rate <= prev.rate) {
      warn(f, `energy rises E${prev.energy}→E${f.energy} after "${prev.id}", but visible entries fall or stay flat (${prev.rate.toFixed(2)}→${f.rate.toFixed(2)}/s)`);
    }
    if (f.beat === "climax") {
      const setup = pacing.slice(0, i).find((p) => p.beat === "setup");
      if (setup && f.rate <= setup.rate) warn(f, `climax entry rate ${f.rate.toFixed(2)}/s does not exceed setup "${setup.id}" (${setup.rate.toFixed(2)}/s)`);
    }
  });
  if (pacing.length >= 3 && pacing.every((f) => f.rate === pacing[0].rate)) {
    warn(pacing.at(-1), `visual entry rate is flat across all ${pacing.length} fragments (${pacing[0].rate.toFixed(2)}/s)`);
  }
  return out;
}

export function elementDensityGate(timeline, config, { fragment, band = BAND, maxGap = MAX_GAP } = {}) {
  if (config.gates?.elementDensity !== true) return [];
  const { scenes, fps } = timeline;
  const issues = [];
  const sorted = (frames) => [...new Set(frames)].sort((a, b) => a - b);
  const gaps = (frames) => frames.slice(1).map((f, i) => f - frames[i]);
  const report = (frames, from, to, scene) => {
    const name = scene ? `scene "${scene}"` : fragment ? "slice" : "film";
    const intervals = gaps(frames).sort((a, b) => a - b);
    const mid = Math.floor(intervals.length / 2);
    const median = intervals.length ? (intervals[mid] + intervals[Math.floor((intervals.length - 1) / 2)]) / (2 * fps) : null;
    const outside = median !== null && (median < band[0] || median > band[1]);
    const window = sorted([from, ...frames, to]);
    const lengths = gaps(window);
    const longest = Math.max(0, ...lengths) / fps;
    issues.push(issue(outside ? "warn" : "info", "element-density",
      `${name}: ${frames.length} entry moment(s), median ${median === null ? "n/a" : median.toFixed(2) + "s"} (target ${band.join("–")}s), longest gap ${longest.toFixed(2)}s`,
      scene ? { scene, from: from / fps, to: to / fps } : undefined));
    lengths.forEach((length, i) => {
      if (length <= maxGap * fps) return;
      const owner = scene ?? scenes.findLast((s) => s.from <= window[i])?.id;
      issues.push(issue("warn", "element-density",
        `${name}: no new element for ${(length / fps).toFixed(2)}s (target ≤${maxGap}s; ${(window[i] / fps).toFixed(2)}–${(window[i + 1] / fps).toFixed(2)}s on timeline)`,
        { scene: owner, from: window[i] / fps, to: window[i + 1] / fps }));
    });
  };
  const all = scenes.map((s, i) => sorted(entryFrames(s, scenes[i - 1], timeline)));
  scenes.forEach((s, i) => report(all[i], s.from, s.from + s.durationInFrames, s.id));
  if (!fragment) report(sorted(all.flat()), 0, timeline.totalFrames);
  else if (scenes.length) {
    const last = scenes.at(-1);
    report(sorted(all.flat()), scenes[0].from, last.from + last.durationInFrames);
  }
  return issues;
}

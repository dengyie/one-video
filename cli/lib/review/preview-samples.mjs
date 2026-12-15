import { captionAt, captionWindows, hardCaptionVisible, translationCaptionVisible } from "../../../shared/caption-timing.mjs";
import { FOCUS_MARK_DELAY, FOCUS_MARK_VISIBLE, focusMarkProgress } from "../../../shared/portrait.mjs";
import { paceOf, revealAt } from "../../../shared/reveal.mjs";
import { screenEvents } from "../timeline/index.mjs";

export function sceneHardCutFrames(scene, fps) {
  const cuts = [...(scene.shots ?? []), ...(scene.type === "tableau" ? scene.props.camera ?? [] : [])];
  if (scene.type === "canvas") {
    let reachedAt = 0;
    for (const stop of scene.props.path?.slice(1) ?? []) {
      reachedAt = Math.max(reachedAt, stop.t ?? 0);
      if (stop.cut) cuts.push({ cut: true, t: reachedAt });
    }
  }
  return cuts.filter((shot) => shot.cut && shot.t > 0).map((shot) => scene.from + Math.ceil(shot.t * fps - 1e-6));
}

export function portraitStillsSamples(timeline, base, only) {
  const { scenes, fps } = timeline;
  const samples = [...base];
  const focusEvents = [];
  for (const sc of scenes) {
    const add = (frame, reason) => {
      if (frame >= sc.from && frame < sc.from + sc.durationInFrames) samples.push({ frame, scene: sc.id, reason });
    };
    add(sc.from, "scene-start");
    add(sc.from + sc.durationInFrames - 1, "scene-end");
    for (const f of sceneHardCutFrames(sc, fps)) {
      add(f - 1, "before-cut");
      add(f, "after-cut");
    }
    if (sc.type === "focus") {
      const regions = sc.props.regions ?? [];
      const starts = regions.map((r, i) => revealAt(sc, paceOf((sc.theme ?? timeline.theme)?.motion?.pace), i, regions.length, r.cue));
      const origin = sc.from / fps;
      const sceneEnd = (sc.from + sc.durationInFrames) / fps;
      let reachable = -Infinity;
      for (const [i, start] of starts.entries()) {
        const activeAfter = reachable = Math.max(reachable, start);
        const t = Math.min(origin + Math.max(activeAfter, start + FOCUS_MARK_DELAY), sceneEnd);
        const next = Math.max(activeAfter, starts[i + 1] ?? Infinity);
        focusEvents.push({ what: "focus-mark", scene: sc.id, t, end: Math.max(t, origin + next + 1 / fps), delay: 0,
          matches: (f) => {
            const local = (f - sc.from) / fps;
            return local > activeAfter && local <= next && focusMarkProgress(local - start) >= FOCUS_MARK_VISIBLE;
          } });
      }
    }
  }
  const plan = previewSamples(timeline, samples, { budget: Infinity, extraEvents: focusEvents, eventKinds: ["cue", "prop", "shot"] });
  return {
    frames: plan.frames.filter((f) => !only || only.includes(f.scene)),
    coverage: plan.coverage.filter((c) => !only || only.includes(c.scene)),
  };
}

export function previewSamples(timeline, base, { budget = 4, extraEvents = [], eventKinds = ["cue", "prop"] } = {}) {
  const { fps, scenes, captions } = timeline;
  const visible = new Map(scenes.filter((s) => s.captions).map((s) =>
    [s.id, { start: s.from / fps, end: (s.from + s.durationInFrames) / fps }]));
  const windows = captions?.enabled && captions.style !== "none"
    ? captionWindows(captions.items.filter((c) => visible.has(c.scene)), visible) : [];
  const events = [...screenEvents(timeline).filter((e) => !e.weak && eventKinds.includes(e.what)), ...extraEvents];
  const frames = new Map();
  for (const sample of base) {
    if (!frames.has(sample.frame)) frames.set(sample.frame, { ...sample, reasons: [] });
    const reasons = frames.get(sample.frame).reasons;
    if (!reasons.includes(sample.reason)) reasons.push(sample.reason);
  }
  const coverage = [];
  for (const [index, scene] of scenes.entries()) {
    const { id, from, durationInFrames } = scene;
    const end = from + durationInFrames;
    const enter = scene.transitionIn;
    const next = scenes[index + 1]?.transitionIn;
    const stableStart = from + (enter?.frames ?? 0) - (enter?.lead ?? 0);
    const stableEnd = end - (next?.lead ?? (index === scenes.length - 1 ? scene.transitionOut?.frames ?? 0 : 0));
    const candidates = [];
    const add = (kind, start, stop, matches = () => true, key = kind) => {
      const valid = [];
      for (let f = Math.max(stableStart, Math.ceil(start * fps - 1e-6)); f < Math.min(stableEnd, Math.ceil(stop * fps - 1e-6)); f++) {
        if (matches(f)) valid.push(f);
      }
      const frame = valid.find((f) => frames.has(f));
      candidates.push({ scene: id, kind, key, start, end: stop, frame, valid });
    };
    for (const { item, start, end: stop } of windows) {
      if (item.scene !== id || !hardCaptionVisible(captions, item)) continue;
      const key = JSON.stringify(["caption", item.style ?? captions.style, item.preset ?? captions.preset, translationCaptionVisible(captions, item)]);
      add("caption", start, stop, (f) => {
        const visible = captionAt(windows, f / fps);
        return visible?.item === item && visible.opacity >= 0.99;
      }, key);
    }
    const sceneEvents = [
      ...events.filter((e) => e.scene === id),
      ...(scene.overlays ?? []).filter((o) => o.t >= 0 && o.t <= scene.duration)
        .map((o) => ({ what: "overlay", t: scene.start + o.t, end: scene.start + o.end })),
      ...((scene.layers?.fx?.opacity ?? 1) === 0 ? [] : (scene.layers?.fx?.effects ?? []).map((fx) => ({
        what: "fx", t: from / fps + fx.t, end: from / fps + fx.t + fx.duration, delay: 0,
        matches: (f) => {
          const elapsed = (f - from) / fps - fx.t;
          return elapsed > 0 && elapsed < fx.duration;
        },
      }))),
    ].sort((a, b) => a.t - b.t);
    for (const event of sceneEvents) {
      const stop = Math.min(event.t + 0.8, event.end ?? Infinity, end / fps);
      add(event.what, Math.min(event.t + (event.delay ?? 0.25), stop), stop, event.matches);
    }
    const kinds = new Set(candidates.filter((c) => c.frame !== undefined).map((c) => c.key));
    let added = 0;
    while (added < budget) {
      const possible = candidates.filter((c) => c.frame === undefined && c.valid.length);
      const pick = possible.find((c) => !kinds.has(c.key)) ?? possible[0];
      if (!pick) break;
      const frame = pick.valid[Math.floor(pick.valid.length / 2)];
      frames.set(frame, { frame, scene: id, reasons: [] });
      for (const c of possible) {
        if (!c.valid.includes(frame)) continue;
        c.frame = frame;
        kinds.add(c.key);
      }
      added++;
    }
    for (const { frame, valid, key, ...candidate } of candidates) {
      const sample = frames.get(frame);
      if (sample && !sample.reasons.includes(candidate.kind)) sample.reasons.push(candidate.kind);
      coverage.push({ ...candidate, ...(sample && { frame }), status: sample ? "sampled" : valid.length ? "budget" : "no_stable_frame" });
    }
  }
  return { frames: [...frames.values()].sort((a, b) => a.frame - b.frame), coverage };
}

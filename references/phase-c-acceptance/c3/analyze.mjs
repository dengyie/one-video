// node analyze.mjs: C3 timeline evidence (transitions, overlap cap, shared progress, audio/caption invariance, recipe pacing) → stdout JSON + frame lists.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
const V = join(homedir(), "work/c3/v"), P0 = join(homedir(), "work/p0");
const tl = (d) => JSON.parse(readFileSync(join(d, "plan/timeline.json"), "utf8"));
const base = tl(P0), T = Object.fromEntries(["noenter", "intents", "precedence", "split"].map((v) => [v, tl(join(V, v))]));
const boundaries = (t) => t.scenes.slice(1).map((n, i) => {
  const p = t.scenes[i], a = p.transitionOut, b = n.transitionIn;
  return {
    boundary: `${p.id}→${n.id}`, at: n.from, type: b.type, frames: b.frames, intent: b.intent ?? null,
    authored: { prevExit: p.exit ?? null, nextEnter: n.enter ?? null, transitionIntent: n.transitionIntent ?? null },
    sharedProgress: a.type === b.type && a.frames === b.frames && a.tail + b.lead === b.frames && (a.intent ?? null) === (b.intent ?? null),
    cap: Math.min(Math.floor(p.durationInFrames * 0.4), Math.floor(n.durationInFrames * 0.4)),
    withinCap: b.frames <= Math.min(Math.floor(p.durationInFrames * 0.4), Math.floor(n.durationInFrames * 0.4)),
    mid: n.from - b.lead + Math.floor(b.frames / 2),
  };
});
const timing = (t) => ({ totalFrames: t.totalFrames, narration: t.narration, captions: t.captions, music: t.music, sfx: t.sfx, voice: t.voice,
  scenes: t.scenes.map((s) => ({ id: s.id, from: s.from, durationInFrames: s.durationInFrames, start: s.start, audio: s.audio, captions: s.captions, lines: s.lines, cues: s.cues })) });
const diff = (a, b) => Object.keys(timing(a)).filter((k) => !same(timing(a)[k], timing(b)[k]));
const out = {
  transitions: Object.fromEntries(["p0", "noenter", "intents", "precedence"].map((v) => [v, boundaries(v === "p0" ? base : T[v])])),
  invariance: { "p0 vs noenter": diff(base, T.noenter), "noenter vs intents": diff(T.noenter, T.intents), "noenter vs precedence": diff(T.noenter, T.precedence) },
};
const pace = (t, ids) => t.scenes.filter((s) => ids.includes(s.id)).map((s) => {
  const marks = [...new Set([0, ...Object.values(s.cues ?? {}), ...(s.shots ?? []).map((x) => x.t), ...(s.overlays ?? []).map((o) => o.t)])].filter((x) => x != null).sort((a, b) => a - b);
  const gaps = marks.map((m, i) => +((marks[i + 1] ?? s.duration) - m).toFixed(3));
  return { id: s.id, type: s.type, start: s.start, duration: s.duration, lines: s.lines.map((l) => [l.text, l.start, l.end]), cues: s.cues,
    sourceBar: (s.overlays ?? []).filter((o) => /来源/.test(o.text ?? "")).map((o) => ({ text: o.text, subtitle: o.subtitle, t: o.t })),
    longestStaticGap: Math.max(...gaps) };
});
out.pacing = { p0: pace(base, ["dates"]), split: pace(T.split, ["dates", "dates-verify"]),
  splitOutsideDates: diff({ ...base, scenes: base.scenes.slice(0, 4), totalFrames: 0, narration: 0, captions: 0, music: 0, sfx: 0, voice: 0 }, { ...T.split, scenes: T.split.scenes.slice(0, 4), totalFrames: 0, narration: 0, captions: 0, music: 0, sfx: 0, voice: 0 }) };
mkdirSync(join(homedir(), "work/c3/frames"), { recursive: true });
for (const v of ["intents", "precedence"]) writeFileSync(join(homedir(), "work/c3/frames", `${v}.json`), JSON.stringify(out.transitions[v].filter((b) => b.frames).map((b) => ({ frame: b.mid, name: `mid-${b.boundary.replace("→", "-")}` }))));
const fps = T.split.fps, at = (s, t) => Math.round((s.start + t) * fps);
const [rv, vf] = ["dates", "dates-verify"].map((id) => T.split.scenes.find((s) => s.id === id));
writeFileSync(join(homedir(), "work/c3/frames", "split.json"), JSON.stringify([
  { frame: at(rv, 1.0), name: "1-reveal-position" }, { frame: at(rv, rv.cues.first + 0.9), name: "2-reveal-first" }, { frame: at(rv, rv.cues.second + 0.9), name: "3-reveal-second" },
  { frame: at(vf, 0.9), name: "4-verify-measure" }, { frame: at(vf, vf.cues.caveat + 0.9), name: "5-verify-caveat" }, { frame: at(vf, vf.duration - 0.2), name: "6-verify-end" }]));
console.log(JSON.stringify(out, null, 1));

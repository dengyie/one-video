import assert from "node:assert/strict";
import { test } from "node:test";
import { narrationLineKey } from "../cli/lib/audio/narration.mjs";
import { checkProject } from "../cli/lib/review/check.mjs";
import { elementDensityGate } from "../cli/lib/review/gates-entries.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { narrationEntries } from "../cli/lib/timeline/narration-entries.mjs";

const config = { name: "entry-test", title: "Entry test", pipeline: "documentary", style: "midnight-data", aspect: "16:9", music: { enabled: false } };

test("verified narration onsets drive canvas, tableau and overlay entrances only when enabled", () => {
  const lines = [{ text: "gamepad，掌机，游戏，再说掌机", start: 0, end: 5 }];
  const words = [["gamepad", 0.3], ["掌", 1.4], ["机", 1.65], ["游戏", 2.8], ["掌机", 4]]
    .map(([text, start]) => ({ text, start, end: start + 0.15, timingSource: text === "游戏" ? "estimated" : "measured-asr" }));
  const take = { file: "audio/test.wav", lines, duration: 5,
    wordTiming: { wavSha256: "fixture", linesKey: narrationLineKey(lines), lines: [{ status: "partial", words }] } };
  const script = { scenes: [{ id: "canvas", narration: lines[0].text }, { id: "tableau", narration: lines[0].text }] };
  const canvas = { id: "canvas", type: "canvas", cues: { manual: 0.8 }, props: { items: [
    { id: "auto", type: "text", narrationTerm: "掌机" },
    { id: "manual", type: "text", narrationTerm: "掌机", cue: "manual" },
    { id: "estimated", type: "text", narrationTerm: "游戏" },
    { id: "substring", type: "text", narrationTerm: "game" },
  ] }, overlays: [{ type: "word", text: "Gamepad", narrationTerm: "ＧＡＭＥＰＡＤ", snap: true }, { type: "word", text: "manual", narrationTerm: "掌机", at: 2 }] };
  const tableau = { id: "tableau", type: "tableau", props: { elements: [{ id: "auto", type: "title", text: "掌机", narrationTerm: "掌机" }] } };
  const storyboard = { scenes: [canvas, tableau] };
  const compile = (enabled, sceneTake = take, beats) => compileTimeline({ config: { ...config, narrationEntries: enabled, beats }, script, storyboard,
    timings: { scenes: { canvas: sceneTake, tableau: sceneTake } } });
  const enabled = compile(true);
  assert.deepEqual(enabled.errors, []);
  assert.deepEqual(enabled.timeline.scenes[0].props.items.map(i => i.t), [1.4, 0.8, undefined, undefined]);
  assert.deepEqual(enabled.timeline.scenes[0].overlays.map(o => o.t), [0.3, 2]);
  assert.equal(enabled.timeline.scenes[1].props.elements[0].t, 1.4);
  assert.equal(enabled.warnings.filter(s => s.includes("no measured narration match")).length, 2);
  assert.equal(compile(false).timeline.scenes[0].props.items[0].t, undefined);
  const beats = { bpm: 120, phase: 0.05 };
  assert.equal(compile(false, take, beats).timeline.scenes[0].overlays[0].t, 0.067);
  assert.equal(compile(true, take, beats).timeline.scenes[0].overlays[0].t, 0.3);
  assert.equal(compile(true, { ...take, wordTiming: { ...take.wordTiming, linesKey: "outdated" } }).timeline.scenes[0].overlays[0].t, 0);
});

test("entry density deduplicates frames and ignores motion, inherited objects and overlay effects", () => {
  const tl = { fps: 30, totalFrames: 300, scenes: [
    { id: "a", type: "canvas", from: 0, durationInFrames: 150, overlays: [{ type: "burst", t: 4 }],
      props: { items: [{ t: 0 }, { t: 1.4, morph: [{ t: 3.9 }] }, { t: 1.399 }, { t: 2.9 }], path: [{ t: 4 }] } },
    { id: "b", type: "canvas", from: 150, durationInFrames: 150, overlays: [{ type: "word", t: 1.4, end: 4 }],
      props: { inherit: true, items: [{ t: 0, settled: true }] }, shots: [{ t: 3 }] },
  ] };
  assert.deepEqual(elementDensityGate(tl, {}), []);
  const findings = elementDensityGate(tl, { gates: { elementDensity: true } });
  assert.match(findings[0].msg, /3 entry moment\(s\), median 1.45s/);
  assert.match(findings[1].msg, /1 entry moment\(s\), median n\/a/);
  assert.deepEqual(findings[2].at, { scene: "b", from: 6.4, to: 10 });
  assert.match(findings.find(i => i.msg.startsWith("film: 4")).msg, /median 1.50s/);
});

test("narration terms distinguish Latin words and still join Chinese tokens", () => {
  const words = [["a", 0.3], ["part", 0.6], ["apart", 1.3], ["掌", 2], ["机", 2.3]]
    .map(([text, start]) => ({ text, start, end: start + 0.1, timingSource: "measured-asr" }));
  const entry = narrationEntries({ enabled: true, lines: [{ start: 0, end: 3 }],
    timing: () => ({ words }), duration: 3, scene: "test", warnings: [] });
  assert.equal(entry({ narrationTerm: "apart" }, "word"), 1.3);
  assert.equal(entry({ narrationTerm: "a part" }, "phrase"), 0.3);
  assert.equal(entry({ narrationTerm: "掌机" }, "word"), 2);
});

test("punctuation marks Latin word boundaries in terms and measured tokens", () => {
  for (const mark of ["、", "，", "。"]) {
    for (const tokens of [["AI", "VR"], [`AI${mark}`, "VR"], [`AI${mark}VR`]]) {
      const words = tokens.map((text, i) => ({ text, start: 1 + i, end: 1.5 + i, timingSource: "measured-asr" }));
      const entry = narrationEntries({ enabled: true, lines: [{ start: 0, end: 3 }],
        timing: () => ({ words }), duration: 3, scene: "test", warnings: [] });
      const at = (narrationTerm) => entry({ narrationTerm }, "word");
      for (const term of ["AI", "AI VR", `AI${mark}VR`]) assert.equal(at(term), 1);
      assert.equal(at("AIVR"), undefined);
      assert.equal(at("VR"), tokens.length === 2 ? 2 : undefined);
    }
  }
});

test("narration cues distinguish decimals, thousands separators, and list punctuation", () => {
  const words = [["3.5", 1], ["3, 5", 2], ["3", 3], ["3,5", 4], ["4, 5", 5], ["4.5", 6],
    ["倒数", 7], ["3，2，1", 8], ["1,000", 9], ["1，000", 10], ["1、000", 11], ["1,0000", 12]]
    .map(([text, start]) => ({ text, start, end: start + 0.5, timingSource: "measured-asr" }));
  const at = (narrationTerm, measured = words) => narrationEntries({ enabled: true, lines: [{ start: 0, end: 13 }],
    timing: () => ({ words: measured }), duration: 13, scene: "test", warnings: [] })({ narrationTerm }, "word");
  assert.equal(at("3"), 2);
  assert.equal(at("3.5"), 1);
  assert.equal(at("3,5"), 2);
  assert.equal(at("3 5"), 2);
  assert.equal(at("4.5"), 6);
  assert.equal(at("倒数3，2，1", words.slice(6, 8)), 7);
  assert.equal(at("3", words.slice(6, 8)), 8);
  assert.equal(at("1,000"), 9);
  assert.equal(at("1 000"), 10);
  assert.equal(at("1", words.slice(8, 9)), undefined);
  assert.equal(at("1", words.slice(10, 11)), 11);
  assert.equal(at("1", words.slice(11)), 12);
});

test("title animation completion cannot hide a long element-entry gap", () => {
  const tl = { fps: 30, totalFrames: 120, scenes: [
    { id: "title", type: "title", from: 0, durationInFrames: 120, props: { title: "Title" } },
  ] };
  const config = { gates: { elementDensity: true } };
  const findings = elementDensityGate(tl, config);
  assert.match(findings[0].msg, /2 entry moment\(s\).*longest gap 3\.70s/);
  assert.ok(findings.some(i => i.level === "warn" && i.at.from === 0.3 && i.at.to === 4));
  tl.scenes[0].props.date = "2026";
  assert.match(elementDensityGate(tl, config)[0].msg, /3 entry moment\(s\).*longest gap 3\.10s/);
  tl.scenes[0].theme = { titleLayout: "editorial", motion: { pace: "slow" } };
  assert.match(elementDensityGate(tl, config)[0].msg, /3 entry moment\(s\).*longest gap 3\.70s/);
});

test("pre-compose applies a bright chapter style until the next chapter and emits density findings", () => {
  const make = (id, extra) => ({ id, type: "title", props: { title: id }, duration: 4, ...extra });
  const storyboard = { scenes: [make("base"), make("paper", { chapterStyle: "bright-paper" }), make("continues"), make("reset", { chapter: "Default" })] };
  const script = { title: "Entry test", scenes: storyboard.scenes.map(({ id }) => ({ id, ...(id === "paper" && { chapter: "Paper" }) })) };
  const plan = { script, storyboard, timings: { scenes: {} } };
  const result = checkProject({ config: { ...config, gates: { elementDensity: true } } }, { plan });
  assert.deepEqual(result.issues.filter(i => i.gate.startsWith("schema:")), []);
  const { scenes, theme } = result.timeline;
  assert.equal(theme.name, "midnight-data");
  assert.deepEqual(scenes.map(s => s.theme?.name), [undefined, "bright-paper", "bright-paper", undefined]);
  assert.equal(scenes[1].transitionIn.type, "wipe");
  assert.equal(scenes[2].camera.move, "static");
  assert.ok(result.issues.some(i => i.gate === "element-density"));
  storyboard.scenes[0].chapterStyle = "midnight-data";
  const bad = checkProject({ config }, { plan });
  assert.ok(bad.errors.some(i => i.gate === "schema:storyboard"));
});

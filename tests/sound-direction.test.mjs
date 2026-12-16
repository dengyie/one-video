import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildShadowMix } from "../cli/lib/audio/mix.mjs";
import { readFloatPcm } from "../cli/lib/audio/mix-compare.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { collectAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { musicVolumeProps } from "../shared/music-envelope.mjs";
import { example } from "./helpers.mjs";

const json = (value) => JSON.stringify(value);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const projectAt = (root, config) => ({ p: (...parts) => join(root, ...parts), paths: { timeline: "plan/timeline.json" }, config });

test("automatic shots compile with sound direction without changing evidence ducking", () => {
  const config = { soundDirection: true, fps: 30 };
  const script = { scenes: [{ id: "auto" }, { id: "annotated" }] };
  const timings = { scenes: Object.fromEntries(script.scenes.map(({ id }) => [id, {
    duration: 2, file: `${id}.wav`, lines: [{ start: 0, end: 2, text: "Narration." }],
  }])) };
  const storyboard = { scenes: [
    { id: "auto", type: "canvas", shots: "auto", props: { items: [] } },
    { id: "annotated", type: "canvas", shots: [{ at: 0, zoom: 1, evidence: [{ claim: "fact", shows: "Comparison" }] }], props: { items: [] } },
  ] };
  const { timeline, errors } = compileTimeline({ config, script, storyboard, timings });
  assert.deepEqual(errors, []);
  assert.deepEqual(timeline.soundDirection.scenes.map(({ reason, music }) =>
    [reason, music.find(({ mode }) => mode === "duck").gain]), [["scene", 1], ["evidence", 0.5]]);
});

test("fragment intensity follows the beat grid while chart and counter cues use the final motion timing", () => {
  const config = { soundDirection: true, fps: 30, beats: { bpm: 120, phase: 0.2, scenes: false } };
  const script = { scenes: [{ id: "cards", narration: "Count the cards." }, { id: "race" }] };
  const timings = { scenes: { cards: { duration: 2, file: "voice.wav", lines: [{ start: 0, end: 2, text: "Count the cards." }] } } };
  const storyboard = { scenes: [
    { id: "cards", type: "stat-cards", duration: 4, music: { mood: "calm", energy: 1 },
      cues: { a: 0.5, b: 1.5, c: 2.5, d: 3.5 },
      sfx: [{ sound: "synth:pop", at: 1.55 }],
      overlays: [{ type: "word", text: "Muted", at: 3, sfx: null }],
      props: { cards: ["a", "b", "c", "d"].map((cue, i) => ({ label: cue, value: i + 1, cue })) } },
    { id: "race", type: "bar-race", duration: 5, music: { mood: "bright", energy: 5 },
      cues: { move: 1.25, finish: 3 },
      props: { periods: ["one", "two", "three"], periodCues: ["opening", "move", "finish"],
        series: [{ label: "a", values: [1, 3, 2] }] } },
  ] };
  const { timeline } = compileTimeline({ config, script, storyboard, timings });
  const [cards, race] = timeline.soundDirection.scenes;
  assert.ok(Math.abs(cards.music[0].gain - 0.3) < 1e-9);
  assert.equal(cards.music[0].mode, "duck");
  assert.deepEqual(race.music.map(({ fromFrame }) => fromFrame), [120, 126]);
  assert.ok(race.music[1].gain > race.music[0].gain);
  assert.equal(race.music[1].gain, 1);
  assert.deepEqual(timeline.sfx.filter(({ motion }) => motion === "counter").map(({ at }) => at), [0.5, 2.5]);
  assert.deepEqual(timeline.sfx.filter(({ motion }) => motion === "chart").map(({ at }) => at), [5.25, 7]);
  assert.ok(timeline.sfx.find(({ at }) => at === 0.5).volume < timeline.sfx.find(({ at }) => at === 2.5).volume);
  assert.equal(timeline.sfx.find(({ at }) => at === 1.55).sound, "synth:pop");
  assert.match(timeline.sfx.find(({ at }) => at === 5.25).sound, /^tick-\d+/u);
  const muted = compileTimeline({ config: { ...config, soundDirection: false, sfx: { motion: "auto" } }, script, storyboard, timings });
  assert.ok(!muted.timeline.sfx.some(({ motion }) => motion === "slam"));
});

test("a legacy project without director intent or sound direction keeps its timeline and audio manifest bytes", async (t) => {
  const fixture = example();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  assert.equal(Object.hasOwn(fixture.config, "directorIntent"), false);
  assert.equal(Object.hasOwn(fixture.config, "soundDirection"), false);
  const compile = async (config) => {
    const { timeline } = compileTimeline({ ...fixture, config, assets: fixture.fetchedAssets });
    const manifest = await collectAudioManifest(projectAt(fixture.root, config), timeline);
    return [json(timeline), json(manifest)];
  };
  const baseline = await compile(fixture.config);
  assert.deepEqual(baseline.map(hash), [
    "5e77ed52dec62ea7b7c6c0de139234f72c4135548b981d717d5072524e6a948a",
    "ece4de55518fcbbb1bfe81552f1755c6db9e78afce6ad3438f20adf65ea8f058",
  ]);
  assert.deepEqual(await compile({ ...fixture.config, soundDirection: false }), baseline);
});

test("sound direction plans frame windows, budgets effects before lookup, and drives both music and SFX in the mix", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-sound-direction-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = {
    name: "sound-direction", title: "Sound direction", pipeline: "data-explainer", style: "midnight-data", aspect: "16:9",
    soundDirection: true, music: { volume: 0.3, duckTo: 0.1 }, sfx: { overlays: "auto" },
  };
  const script = { scenes: [
    { id: "hook", beat: "hook" },
    { id: "turn", beat: "turn", narration: "证据在这里。", claims: ["evidence"] },
    { id: "landing", beat: "landing" },
    { id: "sources" },
  ] };
  const title = (id, extra) => ({ id, type: "title", props: { title: id }, duration: 3, ...extra });
  const storyboard = { scenes: [
    title("hook", {}),
    title("turn", { cues: { reveal: 1.6 }, sfx: [{ sound: "chime", at: 0.5 }], overlays: [
      { type: "flash", at: 1.6 }, { type: "flash", at: 1.92 }, { type: "word", text: "远离锚点", at: 2.8 },
    ] }),
    title("landing", { cues: { resolve: 1.5 }, sfx: [{ sound: "tail", at: 0.5 }, { sound: "not-installed", at: 2 }] }),
    { id: "sources", type: "sources", duration: 3, props: { auto: false }, sfx: [{ sound: "not-installed", at: 1 }] },
  ] };
  const timings = { scenes: { turn: { file: "audio/turn.wav", duration: 2, lines: [{ text: "证据在这里。", start: 0.4, end: 1.8 }] } } };
  const project = projectAt(root, config);
  const rate = 48000;
  const wave = (src, duration, amp) => writeWav(project.p("public", src), {
    sampleRate: rate, channels: 1, samples: Int16Array.from({ length: duration * rate }, (_, i) => Math.round(amp * Math.sin(i * 0.1))),
  });
  wave("music/bgm.wav", 2, 6000);
  wave("audio/turn.wav", 2, 1200);
  wave("sfx/chime.wav", 1, 3000);
  wave("sfx/boom.wav", 1, 3000);
  wave("sfx/tail.wav", 3, 3000);

  const compile = () => compileTimeline({ root, config, script, storyboard, timings });
  const { timeline, errors } = compile();
  assert.deepEqual(errors, []);
  assert.deepEqual(validateNamed("project", config), []);
  assert.equal(json(compile().timeline), json(timeline));
  const plan = timeline.soundDirection;
  assert.equal(plan.listening, "not_checked");
  const [hook, turn, landing, sources] = plan.scenes;
  assert.deepEqual(plan.scenes.map((s) => [s.sceneId, s.reason]), [
    ["hook", "hook"], ["turn", "turn"], ["landing", "landing"], ["sources", "source-reading"],
  ]);
  assert.deepEqual(turn.anchor, { kind: "reveal", frame: 138 });
  for (const { fromFrame, toFrame, music, sfx } of plan.scenes) for (const windows of [music, sfx.windows]) {
    assert.equal(windows[0].fromFrame, fromFrame);
    assert.equal(windows.at(-1).toFrame, toFrame);
    for (const [i, w] of windows.entries()) {
      assert.ok(w.toFrame > w.fromFrame);
      if (i) assert.equal(w.fromFrame, windows[i - 1].toFrame);
    }
  }
  assert.equal(hook.music[0].mode, "silent");
  assert.equal(turn.music.find((w) => w.mode === "duck").gain, 0.5);
  assert.equal(turn.sfx.maxAutomatic, 1);
  assert.equal(landing.sfx.windows.at(-1).mode, "silent");
  assert.deepEqual(sources.music, [{ fromFrame: 270, toFrame: 360, mode: "silent", gain: 0 }]);
  assert.deepEqual(timeline.sfx.map(({ sound, at, volume }) => [sound, at, volume]), [
    ["chime", 3.5, 0.125], ["boom", 4.6, 0.125], ["tail", 6.5, 0.5],
  ]);
  assert.equal(timeline.sfx.at(-1).endFrame, 225);
  const legacy = compileTimeline({ root, config: { ...config, soundDirection: false }, script, storyboard, timings });
  assert.ok(legacy.errors.some((error) => /not-installed/.test(error)));
  const { sfx, soundDirection, ...unchanged } = timeline;
  const { sfx: _legacySfx, ...legacyUnchanged } = legacy.timeline;
  assert.deepEqual(unchanged, legacyUnchanged, "voice, caption, beats, visuals and base music stay unchanged");

  const manifest = await collectAudioManifest(project, timeline);
  assert.deepEqual(manifest.soundDirection, soundDirection);
  assert.deepEqual(validateNamed("audio-manifest", JSON.parse(json(manifest))), []);
  assert.equal(manifest.tracks.find((track) => track.role === "sfx").placements.at(-1).endSample, 7.5 * rate);
  const { volume } = musicVolumeProps(30, timeline.duration, timeline.music, timeline.narration, undefined, plan);
  assert.equal(volume(75), 0.3);
  assert.equal(volume(115), 0.05);
  assert.equal(volume(138), 0);
  assert.equal(volume(240), 0);
  const output = project.p("mix");
  const report = await buildShadowMix({ root, output, manifest, digest: hash(json(manifest)) });
  assert.equal(report.listening, "not_checked");
  const music = readFloatPcm(join(output, "music.wav"));
  const effects = readFloatPcm(join(output, "sfx.wav"));
  const segment = (track, start, end) => track.subarray(Math.round(start * rate) * 2, Math.round(end * rate) * 2);
  const rms = (data) => Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length);
  const musicBed = rms(segment(music, 2.4, 2.6));
  const ducked = rms(segment(music, 3.7, 4));
  assert.ok(ducked > 0 && ducked < musicBed / 4);
  assert.equal(rms(segment(music, 4.55, 4.65)), 0, "turn gap is silent in the PCM music stem");
  assert.ok(rms(segment(effects, 7.1, 7.4)) > 0);
  for (const track of [music, effects]) assert.equal(rms(segment(track, 7.55, 12)), 0);
});

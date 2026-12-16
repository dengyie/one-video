import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { applyFragmentRedos, fragmentQualityConfig, fragmentRedo, fragmentSampleFrames, fragmentVisualMetrics, noQualityRegression, retryPasses, scoreFragment } from "../cli/lib/review/fragment-quality.mjs";
import { musicVolumeProps } from "../shared/music-envelope.mjs";
import { ROOT } from "./helpers.mjs";

const scene = { id: "paper", from: 24, durationInFrames: 96, type: "canvas", camera: { move: "static" } };
const settings = fragmentQualityConfig("pure-code");

test("fragment quality CLI help does not start rendering", () => {
  const output = execFileSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), "fragment-quality", "--help"], { cwd: ROOT });
  assert.match(String(output), /fragment-quality --profile pure-code\|code-plus-footage/);
});

test("fragment profiles stay separate and reject invalid overrides and retry counts", () => {
  assert.notDeepEqual(settings.profiles["pure-code"], settings.profiles["code-plus-footage"]);
  assert.throws(() => fragmentQualityConfig("mixed"), /--profile/);
  assert.throws(() => fragmentQualityConfig("pure-code", { sceneProfiles: { typo: "pure-code" } }, ["paper"]), /sceneProfiles.typo/);
  assert.throws(() => fragmentQualityConfig("pure-code", { maxRetries: 4 }), /maxRetries/);
  assert.throws(() => fragmentQualityConfig("pure-code", { profiles: { "pure-code": { maxMusicVsVoiceLu: -25 } } }), /maxMusicVsVoiceLu/);
  const config = fragmentQualityConfig("pure-code", { sceneProfiles: { paper: "code-plus-footage" } }, ["paper"]);
  const result = scoreFragment({ scene, visual: { staticRatio: 0.5, maxNoveltyGapSeconds: 3 }, audio: { voice: -16, music: -37 },
    expectVoice: true, expectMusic: true }, config);
  assert.equal(result.profile, "code-plus-footage");
  assert.deepEqual(result.checks, { novelty: "pass", static: "fail", voice: "pass", music: "pass", balance: "pass" });
});

test("visual measurements ignore transition spans, and include a static tail", () => {
  const { frames, end } = fragmentSampleFrames({ ...scene, transitionIn: { frames: 12, lead: 4 }, transitionOut: { frames: 16, tail: 7 } }, 24, 4);
  assert.equal(frames[0], 32);
  assert.equal(frames.at(-1), 110);
  assert.equal(end, 111);
  const frame = (luma) => Uint8Array.of(luma, luma, 32, 32);
  const samples = [frame(90), frame(91), frame(92), frame(135), frame(136), frame(137)];
  const results = fragmentVisualMetrics(samples, [32, 38, 44, 50, 56, 62], 111, 24, settings);
  assert.deepEqual(results.noveltyEvents, [50]);
  assert.equal(results.staticRatio, 0.8);
  assert.equal(results.maxNoveltyGapSeconds, 61 / 24);
  assert.equal(fragmentVisualMetrics([samples[0]], [32], 33, 24, settings).staticRatio, null);
  const blank = new Uint8Array(100);
  const graphic = Uint8Array.from(blank, (_, i) => i < 3 ? 80 : 0);
  assert.deepEqual(fragmentVisualMetrics([blank, graphic], [0, 6], 12, 24, settings).noveltyEvents, [6]);
  const mixed = fragmentQualityConfig("pure-code", { sceneProfiles: { paper: "code-plus-footage" } });
  assert.deepEqual(fragmentVisualMetrics([blank, graphic], [0, 6], 12, 24, mixed, "paper").noveltyEvents, []);
});

test("bounded retry only selects results that heal a failure without losing good or measured checks", () => {
  const evalScore = (music, visual = { staticRatio: 0.4, maxNoveltyGapSeconds: 2 }, expectMusic = true) => scoreFragment({
    scene, visual, audio: { voice: -16, music }, expectVoice: true, expectMusic,
  }, settings);
  const low = evalScore(-45), fixed = evalScore(-31);
  assert.equal(low.score, 80);
  assert.equal(low.verdict, "low");
  assert.equal(fixed.score, 100);
  assert.equal(retryPasses(low, fixed), true);
  assert.equal(retryPasses(low, evalScore(-31, { staticRatio: 0.85, maxNoveltyGapSeconds: 2 })), false);
  assert.equal(retryPasses(low, evalScore(null)), false);
  assert.equal(noQualityRegression(fixed, low), false);
  assert.equal(evalScore(null, undefined, false).checks.music, "n/a");
  assert.equal(evalScore(null).checks.music, "fail");
  assert.equal(evalScore(-31, { staticRatio: null, maxNoveltyGapSeconds: null }).verdict, "incomplete");
});

test("redo uses local bounded gain and camera without changing the cut clock or intentional silence", () => {
  const music = { volume: 0.1, duckTo: 0.05, fade: 0.1, src: "music/bed.wav", offset: 1 };
  const other = { id: "edge", from: 120, durationInFrames: 96 };
  const direction = { sceneId: "paper", music: [
    { fromFrame: 24, toFrame: 110, gain: 1, mode: "duck" },
    { fromFrame: 110, toFrame: 120, gain: 0, mode: "silent" },
  ] };
  const soundDirection = { scenes: [direction, { sceneId: other.id, music: [{ fromFrame: 120, toFrame: 216, gain: 1, mode: "play" }] }] };
  const timeline = { fps: 24, music, soundDirection, scenes: [scene, other] };
  const low = scoreFragment({ scene, expectVoice: true, expectMusic: true, visual: { staticRatio: 0.95, maxNoveltyGapSeconds: 4 },
    audio: { voice: -16, music: -45 } }, settings);
  const actions = fragmentRedo(scene, music, direction, low, settings, 1);
  assert.deepEqual(actions, { camera: { move: "push", amount: 0.75 }, musicDb: 12 });
  const derived = applyFragmentRedos(timeline, new Map([[scene.id, actions]]));
  const at = (cut) => musicVolumeProps(24, 9, cut.music, [], undefined, cut.soundDirection).volume;
  assert.ok(Math.abs(at(derived)(60) / at(timeline)(60) - 10 ** (12 / 20)) < 1e-9);
  assert.equal(at(derived)(115), 0);
  assert.ok(Math.abs(at(derived)(160) - at(timeline)(160)) < 1e-9);
  assert.equal(derived.scenes[0].from, scene.from);
  assert.equal(derived.scenes[1], other);
  assert.equal(derived.music.offset, music.offset);
  assert.equal(scene.camera.move, "static");
  assert.deepEqual(fragmentRedo({ ...scene, shots: [{}] }, music, undefined, low, settings, 1), {});
});

test("pure-code kinetic redo moves the foreground without changing background, cues or authored shots", () => {
  const kinetic = { ...scene, type: "kinetic", camera: { move: "drift", amount: 0.35 },
    layers: { background: { depth: 0.06 }, content: { depth: 1 }, fx: { depth: 0 } },
    cues: { fold: 1.25 } };
  const result = { profile: "pure-code", checks: { static: "fail", novelty: "fail" } };
  const redo = (input, attempt, profile = "pure-code") => fragmentRedo(input, null, null, { ...result, profile }, settings, attempt);
  assert.deepEqual(redo(kinetic, 1), { camera: { move: "pan-right", amount: 1.5 } });
  const actions = redo(kinetic, 2);
  assert.deepEqual(actions, { camera: { move: "pan-right", amount: 3 } });
  const cut = applyFragmentRedos({ scenes: [kinetic] }, new Map([[kinetic.id, actions]]));
  assert.deepEqual(cut.scenes, [{ ...kinetic, ...actions }]);
  assert.deepEqual(redo(kinetic, 1, "code-plus-footage"), {});
  assert.deepEqual(redo({ ...kinetic, shots: [{}] }, 1), {});
  assert.deepEqual(redo({ ...kinetic, camera: { move: "push", amount: 1 } }, 1), {});
  assert.deepEqual(redo({ ...kinetic, layers: { content: { depth: 0 } } }, 1), {});
});

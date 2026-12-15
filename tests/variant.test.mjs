import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { lineHash, sceneSpeech, timingHashes, timingVoice, ttsConfig } from "../cli/lib/voice/tts.mjs";
import { prepareNarration } from "../cli/lib/voice/narration.mjs";
import { withAspect } from "../cli/lib/timeline/aspect.mjs";
import { ensureVariantTimings, respan, timingsFresh, variantTimings } from "../cli/lib/voice/variant.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { narrationLineKey, resolveNarration } from "../cli/lib/audio/narration.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { fileSha256 } from "../cli/lib/core/content-hash.mjs";

const scene = { id: "a", narration: "SpaceX这次上市计划募资超过七百五十亿美元，将成为有史以来规模最大的一次首次公开募股。它凭什么值这么多钱？" };
const silent = { id: "b" };
const script = { scenes: [scene, silent] };
const main = { aspect: "16:9" }, tall = { aspect: "9:16" };

test("cached aspect narration retains ASR only for identical WAV and line intervals", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-variant-asr-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = (...parts) => join(root, ...parts);
  const paths = { script: p("script.json"), linesDir: p("public", "audio", "lines"), audioDir: p("public", "audio"), timings: p("plan", "timings.json") };
  const config = { ...main, tts: { provider: "fish-s3", wordTiming: true } };
  const project = { config, paths, root, p };
  const script = { scenes: [{ id: "a", narration: "hello world" }] };
  writeFileSync(paths.script, JSON.stringify(script));
  const voice = ttsConfig(config);
  writeWav(join(paths.linesDir, `${lineHash(sceneSpeech(script.scenes[0], config, {}).speak, voice)}.wav`), {
    samples: Int16Array.from({ length: 2 * voice.sampleRate }, (_, i) => Math.round(3000 * Math.sin(i * 0.2))),
    sampleRate: voice.sampleRate, channels: 1,
  });
  const timing = await prepareNarration(project, script, { cachedAudioOnly: true, transcribeWords: async () => ({
    wordTimingSource: "measured-asr", words: [{ text: "hello", start: 0.3, end: 0.8 }, { text: "world", start: 1, end: 1.6 }], confidence: 0.95,
  }) });
  const report = timing.scenes.a.wordTiming;
  assert.equal(report.status, "complete");
  const variant = withAspect(project, "9:16");
  const cached = await ensureVariantTimings(variant, { reuseOnly: true });
  assert.notEqual(cached.scenes.a.file, timing.scenes.a.file);
  assert.deepEqual(cached.scenes.a.wordTiming, report);
  delete cached.scenes.a.wordTiming;
  writeFileSync(variant.paths.timings, JSON.stringify(cached));
  assert.deepEqual((await ensureVariantTimings(variant)).scenes.a.wordTiming, report);
  writeFileSync(p("public", cached.scenes.a.file), "changed audio");
  const stale = await ensureVariantTimings(variant);
  assert.equal(resolveNarration(stale, root).spokenWordTiming({ id: "a", audio: cached.scenes.a.file }, 0).reason, "stale-asr-analysis");
});

function restoredCloneProject(ctx, scene, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "ov-variant-restored-clone-"));
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = { script: join(root, "script.json"), timings: join(root, "timings.9x16.json"), linesDir: join(root, "lines") };
  const tts = { provider: "mango", ref: "voice.wav", fallbackVoice: "白桦", ...overrides };
  const mainProject = { config: { ...main, tts }, timings: join(root, "timings.json") };
  const config = { ...tall, tts };
  const project = { root, aspect: "9:16", config, paths, main: mainProject };
  const script = { scenes: [scene] };
  const clone = { model: "mimo-v2.5-tts-voiceclone", voice: "ref:voice.wav" };
  const fallback = { model: "mimo-v2.5-tts", voice: "白桦", fallbackFor: clone };
  const make = (voice, file, config) => {
    const hashes = timingHashes(scene, config, {}, timingVoice(config, voice));
    const lines = sceneSpeech(scene, config, {}).lines.map((l, i) => ({ ...l, hash: hashes[i], start: i, end: i + 1 }));
    writeWav(join(root, "public", file), { samples: new Int16Array(24000 * lines.length).fill(2000), sampleRate: 24000, channels: 1 });
    return { voice, scenes: { a: { file, duration: lines.length, lines } } };
  };
  const stock = make(fallback, "audio/9x16/a.wav", config);
  writeFileSync(paths.script, JSON.stringify(script));
  writeFileSync(paths.timings, JSON.stringify(stock));
  const restore = () => writeFileSync(mainProject.timings, JSON.stringify(make(clone, "audio/a.wav", mainProject.config)));
  return { project, script, stock, clone, restore };
}

test("ensureVariantTimings replaces stock fallback after main narration restores the clone", async (ctx) => {
  const { project, script, stock, clone, restore } = restoredCloneProject(ctx, { id: "a", narration: "甲乙丙丁。" });
  assert.deepEqual(await ensureVariantTimings(project), stock);
  restore();
  const out = await ensureVariantTimings(project);
  assert.deepEqual(out.voice, clone);
  assert.equal(out.scenes.a.file, "audio/a.wav");
  assert.notEqual(out.scenes.a.lines[0].hash, stock.scenes.a.lines[0].hash);
  assert.equal(timingsFresh(script, out, project.config), true);
});

test("an offline line-mode variant keeps valid stock narration when restored main clone has different cuts", async (ctx) => {
  const { project, stock, restore } = restoredCloneProject(ctx, scene, { unit: "line", baseUrl: "http://127.0.0.1:1", keyEnv: "OV_TEST_OFFLINE_VARIANT_KEY" });
  restore();
  const mainTimings = JSON.parse(readFileSync(project.main.timings, "utf8"));
  assert.notEqual(mainTimings.scenes.a.lines.length, stock.scenes.a.lines.length);
  assert.deepEqual(await ensureVariantTimings(project), stock);
  assert.deepEqual(JSON.parse(readFileSync(project.paths.timings, "utf8")), stock);
});

// The main timings as tts writes them: one scene audio, three lines on its pauses.
function mainTimings(spans = [[0, 3.1], [3.4, 6.6], [7, 8.5]]) {
  const { lines } = sceneSpeech(scene, main, {});
  const hashes = timingHashes(scene, main, {});
  return { scenes: {
    a: { file: "audio/x.wav", duration: 9, lines: lines.map((l, i) => ({ text: l.text, speak: l.speak, hash: hashes[i], start: spans[i][0], end: spans[i][1] })) },
    b: { file: null, duration: 0, lines: [] },
  } };
}

test("respan: boundaries on a main line boundary take its pause, inner ones its spoken share", () => {
  const m = [{ text: "一二三四", start: 0, end: 4 }, { text: "五六", start: 5, end: 7 }];
  assert.deepEqual(respan(m, [{ text: "一二" }, { text: "三四" }, { text: "五六" }]), [[0, 2], [2, 4], [5, 7]]);
  assert.deepEqual(respan(m, [{ text: "一二三四，五六。" }]), [[0, 7]]);
  assert.equal(respan(m, [{ text: "一二三" }]), null);
});

test("variantTimings re-spans the narrow cut on the same scene audio", () => {
  const tl = mainTimings();
  const out = variantTimings(script, tl, main, tall);
  assert.equal(out.derivedFrom, "plan/timings.json");
  const a = out.scenes.a;
  assert.equal(a.file, "audio/x.wav");
  assert.equal(a.duration, 9);
  assert.deepEqual(a.lines.map((l) => l.hash), timingHashes(scene, tall, {}));
  assert.equal(a.lines.length, 5);
  // The narrow lines split the main ones: their outer ends are the main pauses.
  assert.deepEqual([a.lines[0].start, a.lines[1].end, a.lines[2].start, a.lines[3].end, a.lines[4].start, a.lines[4].end], [0, 3.1, 3.4, 6.6, 7, 8.5]);
  assert.ok(a.lines[0].end > 0 && a.lines[0].end < 3.1 && a.lines[1].start === a.lines[0].end);
  for (const l of a.lines) assert.ok(l.end >= l.start);
  assert.ok(timingsFresh(script, out, tall));
  assert.equal(timingsFresh(script, tl, tall), false);
  assert.deepEqual(out.scenes.b, tl.scenes.b);
});

test("variantTimings gives up when the variant speaks other audio or the main misses a scene", () => {
  const tl = mainTimings();
  assert.equal(variantTimings(script, tl, main, { ...tall, tts: { unit: "line" } }), null);
  assert.equal(variantTimings(script, { scenes: {} }, main, tall), null);
  // Another lexicon changes what is spoken: the scene audio differs.
  assert.equal(variantTimings(script, tl, main, { ...tall, lexicon: { SpaceX: "太空探索" } }), null);
});

test("portrait reflow preserves verified visual cues without replacing its caption timing", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-variant-entry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const timings = mainTimings();
  const take = timings.scenes.a;
  const wav = join(root, "public", take.file);
  writeWav(wav, { samples: new Int16Array(24000 * 9), sampleRate: 24000, channels: 1 });
  take.wordTiming = { wavSha256: fileSha256(wav), linesKey: narrationLineKey(take.lines), lines: [
    { status: "partial", words: [{ text: "SpaceX", start: 2.8, end: 3, timingSource: "measured-asr" }] },
  ] };
  const config = { ...tall, narrationEntries: true, music: { enabled: false } };
  const compile = (timings, config) => compileTimeline({ root, timings, config, script, storyboard: { scenes: [
    { id: "a", type: "canvas", props: { items: [{ id: "x", type: "text", narrationTerm: "SpaceX" }] } },
  ] } }).timeline.scenes[0].props.items[0].t;
  const variant = variantTimings(script, timings, main, config, root);
  assert.equal(compile(timings, { ...config, ...main }), 2.8);
  assert.notDeepEqual(variant.scenes.a.lines, take.lines);
  assert.ok(variant.scenes.a.lines[0].end < 2.8);
  assert.equal(variant.scenes.a.wordTiming, undefined);
  assert.equal(compile(variant, config), 2.8);
  writeFileSync(wav, "changed audio");
  assert.equal(compile(variant, config), undefined);
});

test("updated caption boundaries cannot reuse stale text with the same scene audio hash and line count", () => {
  const s = { id: "c", narration: "这个数是国际单位制直接定义的。" };
  const config = { aspect: "9:16" };
  const hashes = timingHashes(s, config, {});
  const old = { scenes: { c: { file: "audio/c.wav", duration: 3, lines: [
    { text: "这个数是国际单位制直接定义", start: 0, end: 2, hash: hashes[0] },
    { text: "的", start: 2, end: 3, hash: hashes[1] },
  ] } } };
  const script = { scenes: [s] };
  assert.equal(timingsFresh(script, old, config), false);
  const updated = variantTimings(script, old, config, config);
  assert.ok(timingsFresh(script, updated, config));
  assert.equal(updated.scenes.c.file, "audio/c.wav");
  assert.equal(updated.scenes.c.lines[1].text, "直接定义的");
});

test("ensureVariantTimings derives the variant's timings from fresh main ones without audio or key", async () => {
  // No variant audio is cached under linesDir, so a key is never asked for on this path.
  const root = mkdtempSync(join(tmpdir(), "ov-variant-"));
  mkdirSync(join(root, "plan"));
  const paths = { script: join(root, "plan", "script.json"), timings: join(root, "plan", "timings.9x16.json"), linesDir: join(root, "public", "audio", "9x16", "lines") };
  writeFileSync(paths.script, JSON.stringify(script));
  writeFileSync(join(root, "plan", "timings.json"), JSON.stringify(mainTimings()));
  const project = { root, aspect: "9:16", config: tall, paths, main: { config: main, timings: join(root, "plan", "timings.json") } };
  const saved = process.env.MANGO_API_KEY;
  delete process.env.MANGO_API_KEY;
  try {
    const out = await ensureVariantTimings(project);
    assert.equal(out.derivedFrom, "plan/timings.json");
    assert.ok(existsSync(paths.timings));
    assert.deepEqual(JSON.parse(readFileSync(paths.timings, "utf8")), out);
    // Fresh derived timings are kept while the audio is still not cached.
    assert.deepEqual(await ensureVariantTimings(project), out);
  } finally {
    if (saved !== undefined) process.env.MANGO_API_KEY = saved;
  }
});

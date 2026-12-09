import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { compileCaptions } from "../cli/lib/captions/compile.mjs";
import { writeJson } from "../cli/lib/core/project.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { prepareNarration } from "../cli/lib/voice/narration.mjs";
import { fileSha256 } from "../cli/lib/voice/pronunciation.mjs";
import { transcribeAudio } from "../cli/lib/voice/transcribe.mjs";
import { lineHash, sceneSpeech, ttsConfig } from "../cli/lib/voice/tts.mjs";
import { alignWordTiming, prepareWordTiming, wordTimingConfig } from "../cli/lib/voice/word-timing.mjs";
import { captionPageAt } from "../shared/caption-timing.mjs";

const settings = wordTimingConfig({ tts: { wordTiming: true } });
const word = (text, start, end, confidence = 0.95) => ({ text, start, end, confidence });
const line = (text, start = 0, end = 3) => ({ text, start, end });
const transcript = (...words) => ({ text: words.map((w) => w.text).join(" "), wordTimingSource: "measured-asr", words });

test("G4 aligns Chinese, English, dates and quantities to complete ASR word boundaries", () => {
  const source = line("2024年7月16日，NASA-8 到达，增长 1,200%。");
  const result = alignWordTiming([source], transcript(
    word("二零二四年", 0.14, 0.45), word("七月", 0.46, 0.59), word("十六日", 0.61, 0.83),
    word("NASA-8", 1.05, 1.4), word("到达", 1.42, 1.61), word("增长", 1.68, 1.9),
    word("百分之", 2.05, 2.21), word("一千二百", 2.22, 2.55),
  ), settings)[0];
  assert.equal(result.status, "measured");
  assert.equal(result.coverage, 1);
  assert.equal(result.words.map((w) => w.text).join(""), source.text);
  assert.deepEqual(result.words.map(({ text, start, end, timingSource }) => [text.trim(), start, end, timingSource]), [
    ["2024年7月16日，", 0.14, 0.83, "measured-asr"], ["NASA-8", 1.05, 1.4, "measured-asr"],
    ["到达，", 1.42, 1.61, "measured-asr"], ["增长", 1.68, 1.9, "measured-asr"], ["1,200%。", 2.05, 2.55, "measured-asr"],
  ]);
  const report = alignWordTiming([line("2024年"), line("发射", 3, 4)], transcript(
    word("2025年", 0.2, 1), word("发射", 2.9, 3.5),
  ), settings);
  assert.deepEqual(report.map((item) => item.status), ["not-covered", "not-covered"]);
});

test("G4 does not mistake an ASR integer for a displayed fraction", () => {
  const lines = [line("1/2")];
  assert.equal(alignWordTiming(lines, transcript(word("12", 0.2, 1)), settings)[0].status, "not-covered");
  assert.equal(alignWordTiming(lines, transcript(word("1", 0.2, 0.3), word("2", 0.4, 1)), settings)[0].status, "not-covered");
  assert.deepEqual(alignWordTiming(lines, transcript(word("1", 0.2, 0.3), word("/", 0.31, 0.39), word("2", 0.4, 1)), settings)[0].words, [
    { text: "1/2", start: 0.2, end: 1, timingSource: "measured-asr", confidence: 0.95 },
  ]);
});

test("G4 preserves measured and interpolated anchors separately from imported line intervals and builds legal pages", () => {
  const source = line("NASA 到达 launch", 0, 2);
  const second = line("另一个场景", 2, 3);
  const imported = { ...source, lineTimingSource: "imported-line" };
  const heard = transcript(
    word("NASA", 0.2, 0.6), word("到达", 0.7, 0.8, 0.1), word("launch", 1.1, 1.6),
  );
  const results = alignWordTiming([source, second], heard, settings);
  assert.deepEqual(alignWordTiming([imported], heard, settings), [{ status: "not-covered", coverage: 0, reason: "imported-line" }]);
  assert.deepEqual(results.map((r) => [r.status, r.coverage]), [["partial", 2 / 3], ["not-covered", 0]]);
  for (const [width, height] of [[1920, 1080], [1080, 1920]]) {
    const scene = { id: "s", from: 45, lines: [source, second] };
    const [item, fallback] = compileCaptions([scene], { style: "word-cards" }, {
      width, height, fps: 30, place: () => {}, spokenWordTiming: (_, index) => results[index],
    }).items;
    assert.deepEqual([item.start, item.end, item.lineTimingSource], [1.5, 3.5, undefined]);
    assert.deepEqual(item.words.map(({ timingSource, startMs, endMs }) => [timingSource, startMs, endMs]), [
      ["measured-asr", 1700, 2100], ["estimated", 2100, 2600], ["measured-asr", 2600, 3100],
    ]);
    assert.equal(captionPageAt(item.pages, 3.2).active, -1);
    assert.equal(fallback.wordTiming.status, "not-covered");
    assert.ok(fallback.words.every((w) => w.timingSource === "estimated"));
    for (const caption of [item, fallback]) {
      assert.equal(caption.pages.map((p) => p.text).join(""), caption.text);
      assert.ok(caption.pages.every((p, i, pages) =>
        p.startMs < p.endMs && (!i || p.startMs >= pages[i - 1].endMs)
        && p.words.every((w) => w.startMs < w.endMs && w.startMs >= p.startMs && w.endMs <= p.endMs)));
    }
    const [importedItem] = compileCaptions([{ ...scene, lines: [imported] }], { style: "word-cards" }, {
      width, height, fps: 30, place: () => {},
      spokenWordTiming: () => assert.fail("imported intervals never request ASR words"),
      spokenWords: () => assert.fail("imported intervals never request legacy words"),
    }).items;
    assert.deepEqual(importedItem, {
      scene: "s", text: imported.text, start: item.start, end: item.end, style: "line", lineTimingSource: "imported-line",
    });
  }
});

test("G4 falls back for missing ASR, segment-only, low and unknown confidence, or illegal word intervals", () => {
  const source = [line("hello world")];
  const good = transcript(word("hello", 0.2, 0.8), word("world", 1, 2));
  const { confidence: _missing, ...unknown } = word("hello", 0.2, 0.8);
  const cases = [
    [null, "provider-unavailable"],
    [{ text: "hello world", segments: [word("hello world", 0, 2)] }, "no-word-timestamps"],
    [{ ...good, wordTimingSource: "imported-line" }, "unverified-word-source"],
    [{ ...good, confidence: 0.3 }, "low-transcript-confidence"],
    [transcript(unknown), "insufficient-confident-match"],
    [transcript(word("hello", 0.2, 1.3), word("world", 1, 2)), "invalid-word-intervals"],
    [transcript(word("hello", 0.2, 3)), "no-room-for-interpolation"],
  ];
  for (const [result, reason] of cases) {
    assert.deepEqual(alignWordTiming(source, result, settings)[0],
      { status: "not-covered", coverage: reason === "no-room-for-interpolation" ? 0.5 : 0, reason });
  }
});

test("G4 sidecar and remote provider contract requires explicit measured provenance, WAV binding and spend permission", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-word-sidecar-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const wav = join(root, "voice.wav");
  writeWav(wav, { samples: new Int16Array(8000), sampleRate: 8000, channels: 1 });
  const wavSha256 = fileSha256(wav);
  const options = { provider: "transcript", wordTiming: true, wavSha256 };
  const sidecar = join(root, "voice.wav.transcript.json");
  const data = { ...transcript(word("hello", 0.1, 0.4)), wavSha256 };
  writeJson(sidecar, { ...data, wordTimingSource: "imported-line" });
  assert.equal((await transcribeAudio(wav, options)).wordTimingSource, undefined);
  writeJson(sidecar, data);
  assert.equal((await transcribeAudio(wav, options)).wordTimingSource, "measured-asr");
  assert.equal((await transcribeAudio(wav, { ...options, wavSha256: undefined })).text, "");
  assert.equal((await transcribeAudio(wav, { ...options, wavSha256: "replaced" })).text, "");
  const free = await transcribeAudio(wav, { ...options, provider: "openai-api", context: { spendPolicy: "free-only" } });
  assert.match(free.reason, /blocked by free-only/);
});

test("G4 local Whisper requests word timestamps and caches the normalized provider result for that WAV", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-word-local-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const wav = join(root, "voice.wav");
  const cmd = join(root, "whisper-fixture");
  writeWav(wav, { samples: new Int16Array(8000), sampleRate: 8000, channels: 1 });
  writeFileSync(cmd, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[args.indexOf("--word_timestamps") + 1] !== "True") process.exit(1);
const dir = args[args.indexOf("--output_dir") + 1];
require("node:fs").writeFileSync(require("node:path").join(dir, "voice.json"), JSON.stringify({
  text: "hello", segments: [{ text: "hello", start: 0, end: 1, words: [{ word: "hello", start: 0.1, end: 0.6, probability: 0.9 }] }]
}));`, { mode: 0o755 });
  const old = process.env.ONEVIDEO_WHISPER_CMD;
  process.env.ONEVIDEO_WHISPER_CMD = cmd;
  t.after(() => {
    if (old === undefined) delete process.env.ONEVIDEO_WHISPER_CMD;
    else process.env.ONEVIDEO_WHISPER_CMD = old;
  });
  const options = { provider: "whisper-local", wordTiming: true, wavSha256: fileSha256(wav), cacheDir: root };
  const live = await transcribeAudio(wav, options);
  assert.equal(live.provider, "whisper-local");
  assert.equal(live.wordTimingSource, "measured-asr");
  assert.deepEqual(live.words, [word("hello", 0.1, 0.6, 0.9)]);
  rmSync(cmd);
  assert.deepEqual(await transcribeAudio(wav, { ...options, cachedOnly: true }), live);
  assert.equal((await transcribeAudio(wav, { ...options, wavSha256: "different", cachedOnly: true })).text, "");
});

test("G4 updates a complete alignment when its WAV-bound transcript sidecar is corrected", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-word-sidecar-edit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = (...parts) => join(root, ...parts);
  const wav = p("public", "voice.wav");
  const project = { root, p, config: { tts: { wordTiming: { provider: "transcript" } } }, paths: { timings: p("timings.json") } };
  const timings = () => ({ scenes: { s: { file: "voice.wav", lines: [line("hello")] } } });
  writeWav(wav, { samples: new Int16Array(8000), sampleRate: 8000, channels: 1 });
  const wavSha256 = fileSha256(wav);
  const write = (start) => writeJson(`${wav}.transcript.json`, { wavSha256, ...transcript(word("hello", start, 0.8)) });
  write(0.1);
  const first = timings();
  await prepareWordTiming(project, first);
  assert.equal(first.scenes.s.wordTiming.status, "complete");
  writeJson(project.paths.timings, first);
  write(0.2);
  const second = timings();
  await prepareWordTiming(project, second, { retryWordTiming: true });
  assert.equal(second.scenes.s.wordTiming.lines[0].words[0].start, 0.2);
});

test("G4 opt-in prepares once per WAV, not on style/layout changes, and opt-out keeps legacy timeline and audio", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-word-prepare-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = (...parts) => join(root, ...parts);
  const paths = { audioDir: p("public", "audio"), linesDir: p("public", "audio", "lines"), timings: p("plan", "timings.json") };
  mkdirSync(paths.linesDir, { recursive: true });
  const config = { tts: { provider: "fish-s3" }, music: { enabled: false }, captions: { style: "line" } };
  const script = { scenes: [{ id: "s", narration: "hello world" }] };
  const storyboard = { scenes: [{ id: "s", type: "title", props: { title: "G4" } }] };
  const voice = ttsConfig(config);
  const { speak } = sceneSpeech(script.scenes[0], config, {});
  writeWav(join(paths.linesDir, `${lineHash(speak, voice)}.wav`), {
    samples: Int16Array.from({ length: voice.sampleRate * 2 }, (_, i) => Math.round(3000 * Math.sin(i * 0.2))),
    sampleRate: voice.sampleRate, channels: 1,
  });
  const project = { root, config, p, paths };
  let calls = 0;
  const options = { cachedAudioOnly: true, transcribeWords: async () => {
    calls++;
    return transcript(word("hello", 0.3, 0.8), word("world", 1, 1.6));
  } };
  const compile = (timings, cfg = config) => compileTimeline({ config: cfg, root, script, storyboard, timings }).timeline;
  const legacy = await prepareNarration(project, script, options);
  assert.equal(calls, 0);
  const item = compile(legacy).captions.items[0];
  assert.equal(item.wordTiming, undefined);
  assert.ok(item.words.every((w) => w.timingSource === undefined));
  const wav = p("public", legacy.scenes.s.file);
  const bytes = readFileSync(wav);

  config.tts.wordTiming = true;
  const aligned = await prepareNarration(project, script, options);
  assert.equal(aligned.scenes.s.wordTiming.status, "complete");
  assert.deepEqual(aligned.scenes.s.lines, legacy.scenes.s.lines);
  assert.deepEqual(readFileSync(wav), bytes);
  assert.equal(calls, 1);
  assert.deepEqual(compile(aligned).captions.items[0].words.map((w) => w.endMs), [800, 1600]);

  config.captions = { style: "word-cards", preset: "clean-lower", wrap: "smart" };
  const tall = compile(aligned, { ...config, aspect: "9:16" });
  assert.equal(tall.captions.items[0].wordTiming.status, "measured");
  assert.deepEqual(tall.captions.items[0].words, compile(aligned).captions.items[0].words);
  writeFileSync(p("imported.vtt"), "WEBVTT\n\n00:00:00.300 --> 00:00:01.600\nhello world\n");
  for (const aspect of ["16:9", "9:16"]) {
    const imported = compile(aligned, { ...config, aspect, captions: { ...config.captions, external: { file: "imported.vtt" } } }).captions;
    assert.equal(imported.source.kind, "external");
    assert.equal(imported.items.length, 1);
    const [cue] = imported.items;
    assert.deepEqual([cue.externalCue, cue.text, cue.start, cue.end, cue.style], [1, "hello world", 0.3, 1.6, "line"]);
    assert.ok(["words", "wordTiming", "pages", "cardSilences"].every((key) => !Object.hasOwn(cue, key)));
  }
  assert.deepEqual(readFileSync(wav), bytes);
  await prepareNarration(project, script, options);
  assert.equal(calls, 1);

  writeFileSync(wav, Buffer.concat([bytes, Buffer.from([0])]));
  assert.equal(compile(aligned).captions.items[0].wordTiming.reason, "stale-asr-analysis");
  await prepareWordTiming(project, aligned, { ...options, transcribeWords: async () => {
    calls++;
    throw new Error("provider failure");
  } });
  assert.equal(compile(aligned).captions.items[0].wordTiming.reason, "provider-unavailable");
  assert.ok(compile(aligned).captions.items[0].words.every((w) => w.timingSource === "estimated"));
  assert.equal(calls, 2);
  config.tts.wordTiming = false;
  const disabled = await prepareNarration(project, script, options);
  assert.deepEqual(disabled, legacy);
  assert.equal(calls, 2);
});

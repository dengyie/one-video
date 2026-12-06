import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveNarration } from "../cli/lib/audio/narration.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { compileCaptions } from "../cli/lib/captions/compile.mjs";
import { productionProfile } from "../cli/lib/core/production.mjs";
import { loadSchema, validate } from "../cli/lib/core/schema.mjs";
import { spokenPronunciation } from "../cli/lib/review/benchmark-checks.mjs";
import { mergeBenchmarkEvidence } from "../cli/lib/review/benchmark-evidence.mjs";
import { sha256 } from "../cli/lib/review/benchmark-ballots.mjs";
import { pronunciationGate } from "../cli/lib/review/gates-plan.mjs";
import { prepareNarration } from "../cli/lib/voice/narration.mjs";
import {
  acceptanceConfig,
  alignCaptionsToTranscript,
  extractQuantities,
  fileSha256,
  normalizeChineseNumerals,
  notCoveredAspects,
  verifyNarrationTake,
  verifyScenePronunciation,
} from "../cli/lib/voice/pronunciation.mjs";
import { transcribeAudio } from "../cli/lib/voice/transcribe.mjs";
import { lineHash, sceneSpeech, ttsConfig } from "../cli/lib/voice/tts.mjs";

function makeWav(file, durationSec = 2, sampleRate = 16000) {
  const n = Math.round(durationSec * sampleRate);
  const samples = new Int16Array(n);
  for (let i = 0; i < n; i++) samples[i] = Math.round(6000 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
  writeWav(file, { samples, sampleRate, channels: 1 });
  return file;
}

async function transcriptionFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-transcription-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "public", "audio"), { recursive: true });
  const wav = makeWav(join(root, "public", "audio", "s1.wav"));
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, body });
    res.end(JSON.stringify({ text: "价格是一百二十美元。", confidence: 1 }));
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  t.after(() => server.close());
  const keyEnv = "ONEVIDEO_TEST_TRANSCRIPTION_KEY";
  const oldHosts = process.env.ONEVIDEO_KEY_HOSTS;
  process.env[keyEnv] = "fake-transcription-key";
  process.env.ONEVIDEO_KEY_HOSTS = [oldHosts, "127.0.0.1"].filter(Boolean).join(",");
  t.after(() => {
    delete process.env[keyEnv];
    if (oldHosts === undefined) delete process.env.ONEVIDEO_KEY_HOSTS;
    else process.env.ONEVIDEO_KEY_HOSTS = oldHosts;
  });
  const acceptance = { provider: "openai-api", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, keyEnv };
  const script = { scenes: [{ id: "s1", narration: "价格是120美元。" }] };
  const makeTimings = () => ({
    scenes: { s1: { file: "audio/s1.wav", duration: 2, lines: [{ text: "价格是120美元。", start: 0, end: 2 }] } },
  });
  return { root, wav, requests, acceptance, script, makeTimings, server };
}

test("paid pronunciation transcription reserves and charges the project budget before another request", async (t) => {
  const { root, requests, acceptance, script, makeTimings } = await transcriptionFixture(t);
  const cost = { budgetUsd: 0, ratesUsd: { "transcription/whisper-1": 0.01 } };
  const project = { root, config: { cost, tts: { acceptance } } };
  const blocked = await verifyNarrationTake(project, script, makeTimings());
  assert.equal(blocked.acceptance.status, "not_covered");
  assert.match(blocked.scenes.s1.acceptance.reason, /exceeds the remaining project budget/);
  assert.equal(requests.length, 0);

  cost.budgetUsd = 0.01;
  const accepted = await verifyNarrationTake(project, script, makeTimings());
  assert.equal(accepted.acceptance.status, "pass");
  assert.deepEqual(requests.map(({ url }) => url), ["/v1/audio/transcriptions"]);
  const { operations } = JSON.parse(readFileSync(join(root, "plan", "costs.json"), "utf8"));
  assert.deepEqual(Object.values(operations).map(({ key, status, chargedUsd }) => ({ key, status, chargedUsd })), [
    { key: "transcription/whisper-1", status: "completed", chargedUsd: 0.01 },
  ]);
  const exhausted = await verifyNarrationTake(project, script, makeTimings());
  assert.equal(exhausted.acceptance.status, "not_covered");
  assert.equal(requests.length, 1);
});

test("transcription failures before curl sends a request leave the budget available", async (t) => {
  const { root, requests, acceptance, script, makeTimings } = await transcriptionFixture(t);
  const cost = { budgetUsd: 0.01, ratesUsd: { "transcription/whisper-1": 0.01 } };
  const project = { root, config: { cost, tts: { acceptance } } };
  const baseUrl = acceptance.baseUrl;
  acceptance.baseUrl += "[";
  await assert.rejects(verifyNarrationTake(project, script, makeTimings()), { code: 3 });
  acceptance.baseUrl = baseUrl;

  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "curl"), "", { mode: 0o600 });
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    await assert.rejects(verifyNarrationTake(project, script, makeTimings()), { code: "EACCES" });
  } finally {
    process.env.PATH = path;
  }
  assert.equal(requests.length, 0);

  const accepted = await verifyNarrationTake(project, script, makeTimings());
  assert.equal(accepted.acceptance.status, "pass");
  assert.equal(requests.length, 1);
  const { operations } = JSON.parse(readFileSync(join(root, "plan", "costs.json"), "utf8"));
  assert.deepEqual(Object.values(operations).map(({ status, chargedUsd }) => ({ status, chargedUsd })), [
    { status: "released", chargedUsd: 0 },
    { status: "released", chargedUsd: 0 },
    { status: "completed", chargedUsd: 0.01 },
  ]);
});

test("release verifies an unchanged take that a free-only preview could not check", async (t) => {
  const { root, requests, acceptance, script, makeTimings } = await transcriptionFixture(t);
  const project = { root, config: { tts: { acceptance } } };
  const preview = productionProfile(project.config, { mode: "preview" });
  const release = productionProfile(project.config, { mode: "release" });
  const prevTimings = await verifyNarrationTake(project, script, makeTimings(), { cachedOnly: true, context: preview });
  assert.equal(prevTimings.acceptance.status, "not_covered");
  assert.equal(requests.length, 0);

  const verified = await verifyNarrationTake(project, script, makeTimings(), { cachedOnly: true, context: release, prevTimings });
  assert.equal(verified.acceptance.status, "pass");
  assert.equal(verified.scenes.s1.acceptance.wavSha256, prevTimings.scenes.s1.acceptance.wavSha256);
  assert.equal(requests.length, 1);
  const reused = await verifyNarrationTake(project, script, makeTimings(), {
    cachedOnly: true, context: release, prevTimings: verified,
  });
  assert.equal(reused.acceptance.status, "pass");
  assert.equal(requests.length, 1);
});

test("release keeps cached narration when the transcription relay is unreachable", async (t) => {
  const { root, acceptance, script, server } = await transcriptionFixture(t);
  const audioDir = join(root, "public", "audio");
  const paths = { audioDir, linesDir: join(audioDir, "lines"), timings: join(root, "plan", "timings.json") };
  const cost = { budgetUsd: 0.01, ratesUsd: { "transcription/whisper-1": 0.01 } };
  const config = { cost, tts: { provider: "fish-s3", acceptance } };
  const project = { root, paths, config };
  const voice = ttsConfig(config);
  mkdirSync(paths.linesDir);
  const { speak } = sceneSpeech(script.scenes[0], config, {});
  makeWav(join(paths.linesDir, `${lineHash(speak, voice)}.wav`), 2, voice.sampleRate);

  const preview = await prepareNarration(project, script, { context: productionProfile(config, { mode: "preview" }) });
  assert.equal(preview.acceptance.status, "not_covered");
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));

  const release = await prepareNarration(project, script, { context: productionProfile(config, { mode: "release" }) });
  assert.equal(release.acceptance.status, "not_covered");
  assert.match(release.scenes.s1.acceptance.reason, /transcription curl failed/);
  assert.equal(release.scenes.s1.acceptance.wavSha256, preview.scenes.s1.acceptance.wavSha256);
  const timings = JSON.parse(readFileSync(paths.timings, "utf8"));
  assert.equal(timings.acceptance.status, "not_covered");
  const { operations } = JSON.parse(readFileSync(join(root, "plan", "costs.json"), "utf8"));
  assert.deepEqual(Object.values(operations).map(({ status, chargedUsd }) => ({ status, chargedUsd })), [
    { status: "released", chargedUsd: 0 },
  ]);
});

test("a relay timeout skips later requests and releases only a reservation that was not sent", async (t) => {
  const { root, acceptance, script, wav, makeTimings } = await transcriptionFixture(t);
  let connections = 0;
  const relay = createTcpServer(() => { connections++; });
  await new Promise((ready) => relay.listen(0, "127.0.0.1", ready));
  t.after(() => relay.close());
  acceptance.baseUrl = `https://127.0.0.1:${relay.address().port}/v1`;

  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "curl"), '#!/bin/sh\nPATH="$ONEVIDEO_TEST_CURL_PATH" exec curl "$@" --max-time 1 --noproxy "*"\n', { mode: 0o700 });
  const path = process.env.PATH;
  process.env.ONEVIDEO_TEST_CURL_PATH = path;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => {
    process.env.PATH = path;
    delete process.env.ONEVIDEO_TEST_CURL_PATH;
  });

  const cost = { budgetUsd: 0.02, ratesUsd: { "transcription/whisper-1": 0.01 } };
  const project = { root, config: { cost, tts: { acceptance } } };
  const timings = makeTimings();
  for (const id of ["s2", "s3"]) {
    script.scenes.push({ ...script.scenes[0], id });
    timings.scenes[id] = { ...timings.scenes.s1 };
  }
  writeFileSync(join(root, "public", "audio", "s3.wav"), readFileSync(wav));
  timings.scenes.s3.file = "audio/s3.wav";
  writeFileSync(join(root, "public", "audio", "s3.wav.transcript.json"),
    JSON.stringify({ text: "价格是一百二十美元。", wavSha256: fileSha256(wav), confidence: 1 }));

  await verifyNarrationTake(project, script, timings);
  assert.equal(timings.scenes.s1.acceptance.status, "not_covered");
  assert.match(timings.scenes.s1.acceptance.reason, /curl: \(28\)/);
  assert.equal(timings.scenes.s2.acceptance.status, "not_covered");
  assert.equal(timings.scenes.s3.acceptance.status, "pass");
  const { operations } = JSON.parse(readFileSync(join(root, "plan", "costs.json"), "utf8"));
  assert.deepEqual(Object.values(operations).map(({ status, chargedUsd }) => ({ status, chargedUsd })), [
    { status: "released", chargedUsd: 0 },
  ]);
  assert.equal(connections, 1);

  let uploads = 0;
  const stalledResponse = createServer((req) => req.on("end", () => { uploads++; }).resume());
  await new Promise((ready) => stalledResponse.listen(0, "127.0.0.1", ready));
  t.after(() => stalledResponse.close());
  acceptance.baseUrl = `http://127.0.0.1:${stalledResponse.address().port}/v1`;
  await verifyNarrationTake(project, script, timings);
  assert.equal(uploads, 1);
  const ledger = JSON.parse(readFileSync(join(root, "plan", "costs.json"), "utf8"));
  assert.deepEqual(Object.values(ledger.operations).map(({ status, chargedUsd }) => ({ status, chargedUsd })), [
    { status: "released", chargedUsd: 0 },
    { status: "uncertain", chargedUsd: 0.01 },
  ]);
});

test("transcripts and recorded verdicts are reused only for matching transcription settings", async (t) => {
  const { root, wav, requests, acceptance, script, makeTimings } = await transcriptionFixture(t);
  const linesDir = join(root, "public", "audio", "lines");
  const project = { root, paths: { linesDir }, config: { tts: { acceptance } } };
  const release = productionProfile(project.config, { mode: "release" });
  const original = await verifyNarrationTake(project, script, makeTimings(), { context: release });
  assert.equal(original.acceptance.status, "pass");
  assert.equal(requests.length, 1);

  const opts = { ...acceptance, cacheDir: linesDir, wavSha256: fileSha256(wav) };
  assert.ok((await transcribeAudio(wav, { ...opts, cachedOnly: true })).text);
  assert.equal((await transcribeAudio(wav, { ...opts, provider: "transcript" })).text, "");
  assert.equal(requests.length, 1);

  acceptance.language = "en";
  const updated = await verifyNarrationTake(project, script, makeTimings(), {
    cachedOnly: true, context: release, prevTimings: original,
  });
  assert.equal(updated.acceptance.status, "pass");
  assert.equal(requests.length, 2);
  assert.match(requests[1].body, /name="language"\r\n\r\nen\r\n/);
  assert.ok((await transcribeAudio(wav, { ...opts, language: "en", cachedOnly: true })).text);
  assert.equal(requests.length, 2);

  await transcribeAudio(wav, { ...opts, model: "other-model" });
  assert.equal(requests.length, 3);
  assert.match(requests[2].body, /name="model"\r\n\r\nother-model\r\n/);
  await transcribeAudio(wav, { ...opts, baseUrl: `${opts.baseUrl}/other` });
  assert.equal(requests.length, 4);
  assert.equal(requests[3].url, "/v1/other/audio/transcriptions");
});

test("normalizeChineseNumerals converts spoken Chinese years, percentages, decimals and compounds", () => {
  assert.equal(normalizeChineseNumerals("二零二四年营收增长百分之六十一"), "2024年营收增长61%");
  assert.equal(normalizeChineseNumerals("价格是一百二十美元"), "价格是120美元");
  assert.equal(normalizeChineseNumerals("估值一点八五万亿美元"), "估值1.85万亿美元");
  assert.equal(normalizeChineseNumerals("超过五十万人"), "超过50万人");
  assert.equal(normalizeChineseNumerals("二十八天完成"), "28天完成");
});

test("extractQuantities captures magnitude, unit and year cleanly", () => {
  const qs = extractQuantities("2024年SpaceX估值1.85万亿美元，增长61%");
  assert.equal(qs.length, 3);
  assert.equal(qs[0].value, 2024);
  assert.equal(qs[0].unit, "年");
  assert.equal(qs[1].unit, "美元");
  assert.ok(Math.abs(qs[1].amount - 1.85e12) < 1e6);
  assert.equal(qs[2].value, 61);
  assert.equal(qs[2].unit, "%");
});

test("verifyScenePronunciation passes accurate spoken delivery and reports naturalness/emotion as not_covered", () => {
  const res = verifyScenePronunciation({
    sceneId: "claim",
    text: "2024年价格是120美元，SpaceX估值1.85万亿美元，不是1.8万亿。",
    lexicon: { SpaceX: "太空探索技术公司" },
    transcript: {
      text: "二零二四年价格是一百二十美元，太空探索技术公司估值一点八五万亿美元，不是一点八万亿。",
      confidence: 0.94,
    },
  });
  assert.equal(res.status, "pass");
  assert.deepEqual(res.findings, []);
  const ids = Object.fromEntries(res.notCovered.map((a) => [a.id, a.status]));
  assert.equal(ids.naturalness, "not_covered");
  assert.equal(ids.emotion, "not_covered");
  assert.equal(ids["prosody-stress"], "not_covered");
  assert.equal(ids["timbre-consistency"], "not_covered");
});

test("verifyScenePronunciation catches wrong unit, wrong magnitude, wrong year, missing proper noun, lexicon mismatch and dropped negation", () => {
  const wrongUnit = verifyScenePronunciation({
    sceneId: "s1",
    text: "价格是120美元",
    transcript: { text: "价格是一百二十元" },
  });
  assert.equal(wrongUnit.status, "fail");
  assert.equal(wrongUnit.findings[0].category, "unit");

  const wrongNumber = verifyScenePronunciation({
    sceneId: "s2",
    text: "估值1.85万亿美元",
    transcript: { text: "估值一点八万亿美元" },
  });
  assert.equal(wrongNumber.status, "fail");
  assert.equal(wrongNumber.findings[0].category, "number");

  const wrongYear = verifyScenePronunciation({
    sceneId: "s3",
    text: "2024年发射成功",
    transcript: { text: "二零二五年发射成功" },
  });
  assert.equal(wrongYear.status, "fail");
  assert.equal(wrongYear.findings[0].category, "year");

  const missingProperNoun = verifyScenePronunciation({
    sceneId: "s4",
    text: "星舰首次入轨",
    properNouns: ["星舰"],
    transcript: { text: "火箭首次入轨" },
  });
  assert.equal(missingProperNoun.status, "fail");
  assert.equal(missingProperNoun.findings[0].category, "proper-noun");

  const wrongLexicon = verifyScenePronunciation({
    sceneId: "s5",
    text: "Qwen发布新模型",
    lexicon: { Qwen: "通义千问" },
    transcript: { text: "库文发布新模型" },
  });
  assert.equal(wrongLexicon.status, "fail");
  assert.equal(wrongLexicon.findings[0].category, "lexicon");

  const droppedNegation = verifyScenePronunciation({
    sceneId: "s6",
    text: "这并不是一次普通测试",
    transcript: { text: "这是一次普通测试" },
  });
  assert.equal(droppedNegation.status, "fail");
  assert.equal(droppedNegation.findings[0].category, "negation");
});

test("low confidence transcript escalates to needs_human and missing transcript reports not_covered", () => {
  const lowConf = verifyScenePronunciation({
    sceneId: "s1",
    text: "价格是120美元",
    transcript: { text: "价格是一百二十美元", confidence: 0.35 },
    minConfidence: 0.6,
  });
  assert.equal(lowConf.status, "needs_human");
  assert.match(lowConf.reason, /confidence/i);

  const lowConfMismatch = verifyScenePronunciation({
    sceneId: "s1b",
    text: "价格是120美元",
    transcript: { text: "价格是一百二十元", confidence: 0.35 },
    minConfidence: 0.6,
  });
  assert.equal(lowConfMismatch.status, "needs_human");
  assert.ok(lowConfMismatch.findings.length > 0);

  const missing = verifyScenePronunciation({
    sceneId: "s2",
    text: "价格是120美元",
    transcript: { text: "", reason: "no transcription backend available" },
  });
  assert.equal(missing.status, "not_covered");
  assert.match(missing.reason, /no transcription backend/);
});

test("alignCaptionsToTranscript aligns line and word timestamps to spoken audio and feeds compileCaptions", () => {
  const lines = [
    { text: "第一句", start: 0.1, end: 1.5 },
    { text: "第二句", start: 1.5, end: 3.0 },
  ];
  const transcript = {
    text: "第一句第二句",
    confidence: 0.92,
    words: [
      { text: "第一", start: 0.2, end: 0.6 },
      { text: "句", start: 0.6, end: 0.9 },
      { text: "第二", start: 1.9, end: 2.3 },
      { text: "句", start: 2.3, end: 2.7 },
    ],
  };
  const aligned = alignCaptionsToTranscript(lines, transcript, 3.0);
  assert.equal(aligned.applied, true);
  assert.equal(aligned.mode, "transcript");
  assert.ok(aligned.matchRatio >= 0.99);
  assert.equal(aligned.lines[0].start, 0.2);
  assert.equal(aligned.lines[0].end, 0.9);
  assert.equal(aligned.lines[1].start, 1.9);
  assert.equal(aligned.lines[1].end, 2.7);
  assert.equal(aligned.lines[0].words.map((w) => w.text).join(""), "第一句");
  assert.equal(aligned.lines[1].words.map((w) => w.text).join(""), "第二句");

  // Feed into resolveNarration -> compileCaptions
  const timings = {
    scenes: {
      s1: { file: "audio/s1.wav", duration: 3.0, lines: aligned.lines },
    },
  };
  const voiceTake = resolveNarration(timings);
  const compiled = compileCaptions(
    [{ id: "s1", from: 30, durationInFrames: 90, lines: aligned.lines }],
    { enabled: true, style: "line" },
    { fps: 30, width: 1920, height: 1080, spokenWords: voiceTake.spokenWords, speechPauses: voiceTake.speechPauses },
  );
  // Scene starts at 1.0s (frame 30 @ 30fps)
  assert.equal(compiled.items[0].start, 1.2);
  assert.equal(compiled.items[0].end, 1.9);
  assert.equal(compiled.items[1].start, 2.9);
  assert.equal(compiled.items[1].end, 3.7);
  assert.equal(compiled.items[0].words[0].startMs, 1200);
  assert.equal(compiled.items[0].words.at(-1).endMs, 1900);
  assert.equal(compiled.items[1].words[0].startMs, 2900);
  assert.equal(compiled.items[1].words.at(-1).endMs, 3700);
});

test("verifyNarrationTake respects opt-in isolation, sidecar transcripts, and pronunciationGate checks", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-pron-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "public", "audio"), { recursive: true });
  mkdirSync(join(dir, "plan", "transcripts"), { recursive: true });
  const wav = makeWav(join(dir, "public", "audio", "s1.wav"), 2.5);

  const script = {
    lexicon: { SpaceX: "太空探索" },
    scenes: [{ id: "s1", narration: "SpaceX价格是120美元。" }],
  };
  const makeTimings = () => ({
    scenes: {
      s1: {
        file: "audio/s1.wav",
        duration: 2.5,
        lines: [{ text: "SpaceX价格是120美元。", start: 0.1, end: 2.2 }],
      },
    },
  });

  // 1. Old project (no tts.acceptance): untouched, pronunciationGate returns [].
  const oldProject = { root: dir, config: {} };
  const oldTimings = makeTimings();
  await verifyNarrationTake(oldProject, script, oldTimings);
  assert.equal(oldTimings.acceptance, undefined);
  assert.equal(oldTimings.scenes.s1.acceptance, undefined);
  assert.deepEqual(pronunciationGate(script, oldTimings, oldProject.config, dir), []);

  // 2. Opted-in project with WAV-hash-bound transcript sidecar catching a spoken wrong unit:
  writeFileSync(
    join(dir, "plan", "transcripts", "s1.json"),
    JSON.stringify({
      wavSha256: fileSha256(wav),
      text: "太空探索价格是一百二十元",
      confidence: 0.91,
      words: [
        { text: "太空探索", start: 0.2, end: 0.8 },
        { text: "价格是", start: 0.8, end: 1.3 },
        { text: "一百二十元", start: 1.3, end: 2.0 },
      ],
    }),
  );
  const optInProject = {
    root: dir,
    config: { tts: { acceptance: { enabled: true, provider: "transcript", alignCaptions: true } } },
  };
  const badTimings = makeTimings();
  await verifyNarrationTake(optInProject, script, badTimings);
  assert.equal(badTimings.acceptance.status, "fail");
  assert.equal(badTimings.scenes.s1.acceptance.status, "fail");
  assert.equal(badTimings.scenes.s1.acceptance.wavSha256, fileSha256(wav));
  assert.deepEqual(badTimings.acceptance.notCovered, notCoveredAspects());

  const gateIssues = pronunciationGate(script, badTimings, optInProject.config, dir);
  assert.equal(gateIssues.length, 1);
  assert.equal(gateIssues[0].level, "error");
  assert.equal(gateIssues[0].gate, "pronunciation");
  assert.match(gateIssues[0].msg, /美元/);

  // 3. Changing the WAV invalidates the acceptance hash and raises a staleness warning.
  makeWav(wav, 2.8);
  const staleIssues = pronunciationGate(script, badTimings, optInProject.config, dir);
  assert.equal(staleIssues.length, 1);
  assert.equal(staleIssues[0].level, "warn");
  assert.match(staleIssues[0].msg, /WAV changed/);

  // 4. Sidecar provider with missing sidecar or unhashed sidecar reports not_covered without crashing.
  const noSidecar = await transcribeAudio(join(dir, "public", "audio", "missing.wav"), { provider: "transcript" });
  assert.equal(noSidecar.text, "");
  assert.match(noSidecar.reason, /no transcript sidecar/);

  // 5. cachedOnly preserves prior recorded pronunciation failure when WAV hash still matches.
  const prevTimings = structuredClone(badTimings);
  prevTimings.scenes.s1.acceptance.wavSha256 = fileSha256(wav);
  const cachedTimings = makeTimings();
  await verifyNarrationTake(optInProject, script, cachedTimings, { cachedOnly: true, prevTimings });
  assert.equal(cachedTimings.acceptance.status, "fail");
  assert.equal(cachedTimings.scenes.s1.acceptance.status, "fail");

  // 6. Unhashed sidecar cannot certify a WAV file.
  writeFileSync(join(dir, "plan", "transcripts", "s1.json"), JSON.stringify({ text: "太空探索价格是一百二十美元" }));
  const unhashed = await transcribeAudio(wav, { provider: "transcript", sceneId: "s1", wavSha256: fileSha256(wav), projectRoot: dir });
  assert.equal(unhashed.text, "");
});

test("swapped/extra quantities are caught, custom speak overrides are honored, and untrusted hosts are refused", async () => {
  const swapped = verifyScenePronunciation({
    sceneId: "swap",
    text: "2024年投入100美元，2025年投入200美元",
    transcript: { text: "2024年投入200美元，2025年投入100美元" },
  });
  assert.equal(swapped.status, "fail");

  const extra = verifyScenePronunciation({
    sceneId: "extra",
    text: "价格是120美元",
    transcript: { text: "价格是一百二十美元，另加五百元" },
  });
  assert.equal(extra.status, "fail");
  assert.ok(extra.findings.some((f) => f.id === "pronunciation-extra-number"));

  const customSpeak = verifyScenePronunciation({
    sceneId: "speak",
    text: "SpaceX 发射星舰",
    speak: "太空探索公司发射星舰",
    transcript: { text: "太空探索公司发射星舰" },
  });
  assert.equal(customSpeak.status, "pass");

  const untrusted = await transcribeAudio("/nonexistent.wav", {
    provider: "openai-api",
    baseUrl: "https://untrusted.example.invalid/v1",
    keyEnv: "PATH",
  });
  assert.equal(untrusted.text, "");
  assert.match(untrusted.reason, /untrusted host/i);

  // Spoken multiplier (×3 -> 三倍) and written ×3 both match, and grouped percentages (1,200%) stay intact
  const multiplier = verifyScenePronunciation({
    sceneId: "mult",
    text: "算力提升×3",
    transcript: { text: "算力提升三倍" },
  });
  assert.equal(multiplier.status, "pass");
  const multiplierLiteral = verifyScenePronunciation({
    sceneId: "mult2",
    text: "算力提升×3",
    transcript: { text: "算力提升×3" },
  });
  assert.equal(multiplierLiteral.status, "pass");
  const groupedPercent = verifyScenePronunciation({
    sceneId: "pct",
    text: "增长1,200%",
    transcript: { text: "增长百分之一千二百" },
  });
  assert.equal(groupedPercent.status, "pass");

  // Lexicon mapping to a Latin reading still accepts the original spelling in transcript
  const latinLexicon = verifyScenePronunciation({
    sceneId: "lex",
    text: "太空探索发射成功",
    lexicon: { 太空探索: "SpaceX" },
    transcript: { text: "太空探索发射成功" },
  });
  assert.equal(latinLexicon.status, "pass");
});

test("project schema accepts tts.acceptance boolean and object forms and rejects unknown fields", () => {
  const schema = loadSchema("project");
  const base = { name: "demo", title: "Demo", pipeline: "data-explainer", style: "midnight-data", aspect: "16:9" };
  assert.deepEqual(validate(schema, { ...base, tts: { acceptance: true } }), []);
  assert.deepEqual(validate(schema, { ...base, tts: { acceptance: false } }), []);
  assert.deepEqual(validate(schema, {
    ...base,
    tts: { acceptance: { enabled: true, provider: "whisper-local", alignCaptions: true, minConfidence: 0.7, properNouns: ["SpaceX"] } },
  }), []);
  assert.ok(validate(schema, { ...base, tts: { acceptance: { bogusField: 1 } } }).length > 0);
  assert.equal(acceptanceConfig({}), null);
  assert.equal(acceptanceConfig({ tts: { acceptance: false } }), null);
  assert.equal(acceptanceConfig({ tts: { acceptance: true } }).enabled, true);
});

test("mergeBenchmarkEvidence includes spokenPronunciation checks and reports naturalness/emotion as not_covered", () => {
  const timeline = { duration: 3, fps: 30, width: 1920, height: 1080, scenes: [{ id: "claim", start: 0, duration: 3 }] };
  const timelineSha256 = sha256(JSON.stringify(timeline));
  const videoSha256 = sha256("video");
  const review = {
    subject: { timeline: timelineSha256, sha256: videoSha256 },
    probe: { fps: 30, audioCodec: "aac" },
    loudness: { integrated: -16, truePeak: -1.5 },
    checks: [{ id: "fps", status: "pass", detail: "30 fps" }],
    evidence: { timelineMatches: true, findings: [] },
  };
  const merged = mergeBenchmarkEvidence({
    timeline,
    timelineSha256,
    videoSha256,
    review,
    spokenPronunciations: [{
      scope: { scene: "claim" },
      expectedText: "价格是120美元",
      transcript: "价格是一百二十元",
      source: "synthetic delivered narration transcript",
    }],
  });
  const byId = (id) => merged.technical.find((e) => e.id === id);
  assert.equal(byId("spoken-pronunciation").status, "fail");
  assert.equal(byId("narration-naturalness").status, "not_covered");
  assert.equal(byId("narration-emotion").status, "not_covered");
  assert.equal(spokenPronunciation({ scope: { scene: "claim" } }).status, "not_covered");
});

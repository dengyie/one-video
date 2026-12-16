import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../cli/lib/audio/mix-inputs.mjs";
import { encodeWav, findPauses, readWav } from "../cli/lib/audio/wav.mjs";
import { loadProject, readJson, writeJson } from "../cli/lib/core/project.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { speakable } from "../cli/lib/core/text.mjs";
import { withAspect } from "../cli/lib/timeline/aspect.mjs";
import { recordAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { FISH_PROVIDER, FISH_RELAY_PROVIDER, synthesizeFish, synthesizeFishRelay } from "../cli/lib/voice/fish.mjs";
import { prepareNarration } from "../cli/lib/voice/narration.mjs";
import { extractQuantities, verifyScenePronunciation } from "../cli/lib/voice/pronunciation.mjs";
import { VOICE_PROVIDERS } from "../cli/lib/voice/providers.mjs";
import { QWEN3_MODEL, QWEN3_PROVIDER, QWEN3_REVISION } from "../cli/lib/voice/qwen3.mjs";
import { lineHash, runTts, sceneSpeech, ttsConfig } from "../cli/lib/voice/tts.mjs";
import { ensureVariantTimings } from "../cli/lib/voice/variant.mjs";

const female = "048222d36be842f199ec8ac71993dce4";
const rate = 24000;
const hashFile = (path) => sha256(readFileSync(path));
const clip = (segments) => encodeWav({ sampleRate: rate, channels: 1, samples: Int16Array.from(
  segments.flatMap(([ms, amplitude]) => Array.from({ length: ms * (rate / 1000) }, (_, i) => i % 24 < 12 ? amplitude : -amplitude)),
) });
const defaultScript = { scenes: [{ id: "first", narration: "开始。" }, { id: "second", narration: "继续。" }] };

function fixture(t, { script = defaultScript, tts = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "onevideo-audio-a1-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = {
    name: "audio-a1", title: "A1 narration", aspect: "16:9", fps: 30, pipeline: "data-explainer", style: "midnight-data",
    tts: { provider: FISH_PROVIDER, model: "relay/s3-pro", voice: "female", concurrency: 1,
      loudness: false, leadIn: 0, tail: 0, ...tts },
  };
  assert.deepEqual(validateNamed("project", config), []);
  writeJson(join(root, "onevideo.json"), config);
  const project = loadProject(root);
  writeJson(project.paths.script, script);
  return project;
}

function offlineVoices(t, { fish, qwen } = {}) {
  const fishCalls = [], qwenCalls = [];
  const forbidden = (detail) => {
    assert.fail(`A1 fixture attempted ${detail}`);
  };
  const socket = t.mock.method(Socket.prototype, "connect", () => forbidden("a network connection"));
  t.after(() => assert.equal(socket.mock.callCount(), 0));
  for (const env of ["MANGO_API_KEY", "FISH_AUDIO_API_KEY"]) {
    const saved = process.env[env];
    process.env[env] = "offline-fixture";
    t.after(() => { if (saved === undefined) delete process.env[env]; else process.env[env] = saved; });
  }
  const sender = (provider) => async (url, { json, headers, method, retries, followRedirects }) => {
    const call = { provider, url, json, headers, method, retries, followRedirects };
    fishCalls.push(call);
    assert.ok(fish, "Fish synthesis was not expected");
    return { body: fish(json.input ?? json.text) };
  };
  t.mock.method(VOICE_PROVIDERS, FISH_RELAY_PROVIDER, (texts, config, _ref, _cost, onClip) =>
    synthesizeFishRelay(texts, config, sender(FISH_RELAY_PROVIDER), onClip));
  t.mock.method(VOICE_PROVIDERS, FISH_PROVIDER, (texts, config, _ref, _cost, onClip) =>
    synthesizeFish(texts, config, sender(FISH_PROVIDER), onClip));
  t.mock.method(VOICE_PROVIDERS, QWEN3_PROVIDER, (texts, config) => {
    qwenCalls.push({ texts, model: config.model, revision: config.revision, device: config.device,
      referenceSha256: sha256(config.referenceWav), refText: config.refText });
    assert.ok(qwen, "Qwen3 synthesis was not expected");
    return texts.map(qwen);
  });
  t.mock.method(VOICE_PROVIDERS, "mango", () => forbidden("a legacy Mango provider call"));
  return { fishCalls, qwenCalls };
}

test("A1 explicit Fish S3 Pro uses the relay adapter and independent provider/model/voice caches", async (t) => {
  const project = fixture(t);
  const script = { scenes: [defaultScript.scenes[0]] };
  const speak = script.scenes[0].narration;
  const { fishCalls } = offlineVoices(t, { fish: () => clip([[1000, 2400]]) });
  const cases = [
    ["relay/s3-pro", "female", FISH_RELAY_PROVIDER, "s3-pro", female],
    ["relay", "female", FISH_RELAY_PROVIDER, "s3-pro-free", female],
    ["relay/s3-pro", "female-backup", FISH_RELAY_PROVIDER, "s3-pro", "a6919549875543e5ad584e9860a63623"],
    ["s3-pro", "female", FISH_PROVIDER, "s3-pro", female],
  ];
  const cacheKeys = [];
  for (const [i, [selection, voice, provider, model, referenceId]] of cases.entries()) {
    Object.assign(project.config.tts, { model: selection, voice });
    const resolved = ttsConfig(project.config);
    assert.deepEqual([resolved.provider, resolved.model, resolved.referenceId], [provider, model, referenceId]);
    const cacheKey = lineHash(speak, resolved);
    cacheKeys.push(cacheKey);
    assert.equal(await runTts(project, script, { cachedOnly: true }), null);
    const timings = await prepareNarration(project, script);
    assert.deepEqual(timings.voice, { provider, model, voice: referenceId, referenceId, protocol: resolved.protocol, unit: "scene" });
    assert.equal(timings.scenes.first.lines[0].hash, `${cacheKey}.0`);
    assert.ok(existsSync(join(project.paths.linesDir, `${cacheKey}.wav`)));
    assert.equal(fishCalls.length, i + 1);
    const call = fishCalls[i];
    assert.equal(call.provider, provider);
    assert.equal(call.method, "POST");
    assert.equal(call.followRedirects, false);
    if (provider === FISH_RELAY_PROVIDER) {
      assert.equal(call.url, "https://api.mangoqwq.com/v1/audio/speech");
      assert.deepEqual(call.json, { model, input: speak, voice: referenceId, response_format: "wav" });
      assert.equal(call.retries, 0);
    } else {
      assert.notEqual(call.url, "https://api.mangoqwq.com/v1/audio/speech");
      assert.equal(call.headers.model, model);
      assert.equal(call.json.reference_id, referenceId);
    }
    const wav = project.p("public", timings.scenes.first.file);
    const digest = hashFile(wav);
    assert.deepEqual(await prepareNarration(project, script, { cachedOnly: true }), timings);
    assert.equal(hashFile(wav), digest);
    assert.equal(fishCalls.length, i + 1);
  }
  assert.equal(new Set(cacheKeys).size, cases.length);
  assert.deepEqual(readdirSync(project.paths.linesDir).sort(), cacheKeys.map((key) => `${key}.wav`).sort());
});

test("A1 relay failure attributes both blockers, commits only a whole-film Qwen3 take, and pins --only to it", async (t) => {
  const ref = "voice-reference.wav", refText = "这是一段参考。";
  const project = fixture(t, { tts: { fallbacks: [{ provider: QWEN3_PROVIDER, ref, refText, device: "cuda:0" }] } });
  const signal = (status) => Object.assign(new Error("relay response body must not surface"), { status });
  let fishFails = true;
  const fishWav = clip([[1100, 1600]]);
  const qwenWavs = { "开始。": clip([[1400, 2400]]), "继续。": clip([[1600, 2600]]) };
  const { fishCalls, qwenCalls } = offlineVoices(t, {
    fish: (input) => { if (fishFails && input === "继续。") throw signal(429); return fishWav; },
    qwen: (input) => qwenWavs[input],
  });
  const script = defaultScript;
  await assert.rejects(prepareNarration(project, script), {
    message: /no usable narration provider: fish-s3-relay: Fish relay TTS failed \(HTTP 429\); qwen3-tts-local: tts\.ref: no file voice-reference\.wav/,
  });
  assert.equal(existsSync(project.paths.timings), false);
  assert.equal(existsSync(project.p("public", "audio/first.wav")), false);
  assert.deepEqual(qwenCalls, []);
  const reference = clip([[800, 2000]]);
  writeFileSync(project.p(ref), reference);

  await assert.rejects(prepareNarration(project, script, { only: ["second"], force: true }), {
    message: /Fish relay TTS failed \(HTTP 429\); rerun without --only to use a fallback for all narration/,
  });
  assert.deepEqual(qwenCalls, []);
  const timings = await prepareNarration(project, script, { force: true });
  assert.deepEqual(fishCalls.map(({ json }) => json.input), ["开始。", "继续。", "继续。", "开始。", "继续。"]);
  assert.deepEqual(qwenCalls, [{ texts: ["开始。", "继续。"], model: QWEN3_MODEL, revision: QWEN3_REVISION,
    device: "cuda:0", referenceSha256: sha256(reference), refText }]);
  assert.deepEqual(readJson(project.paths.timings), JSON.parse(JSON.stringify(timings)));
  const { voice, scenes } = timings;
  assert.deepEqual(voice.fallbackFor, { provider: FISH_RELAY_PROVIDER, model: "s3-pro", voice: female, revision: undefined, referenceId: female });
  assert.equal(voice.provider, QWEN3_PROVIDER);
  assert.equal(voice.model, QWEN3_MODEL);
  assert.deepEqual(voice.reference, { file: ref, sha256: sha256(reference), transcriptSha256: sha256(refText) });
  for (const { id, narration } of script.scenes) {
    const digest = hashFile(project.p("public", scenes[id].file));
    assert.equal(digest, sha256(qwenWavs[narration]));
    assert.notEqual(digest, sha256(fishWav));
  }

  const storyboard = { scenes: script.scenes.map(({ id }) => ({ id, type: "title", props: { title: id } })) };
  writeJson(project.paths.storyboard, storyboard);
  const { timeline, errors } = compileTimeline({ root: project.root, config: project.config, script, storyboard, timings });
  assert.deepEqual(errors, []);
  writeJson(project.paths.timeline, timeline);
  const snapshot = await recordAudioManifest(project, timeline, { snapshot: true });
  assert.ok(snapshot);
  const manifest = readJson(project.p(snapshot.path));
  const [track] = manifest.tracks;
  assert.equal(track.role, "voice");
  assert.equal(track.assets.length, 2);
  for (const [i, asset] of track.assets.entries()) {
    const scene = scenes[script.scenes[i].id];
    assert.equal(asset.sha256, hashFile(project.p("public", scene.file)));
    assert.equal(asset.provenance.provider, QWEN3_PROVIDER);
    assert.equal(asset.provenance.model, QWEN3_MODEL);
    assert.equal(asset.provenance.referenceSha256, sha256(reference));
    assert.equal(asset.requestFingerprint, sha256(JSON.stringify([scene.lines[0].hash.split(".")[0]])));
  }
  assert.deepEqual(manifest.fallbacks, [{ role: "voice",
    requested: { kind: "recorded", provider: FISH_RELAY_PROVIDER, model: "s3-pro", referenceId: female, voiceId: female },
    actual: track.assets[0].provenance, reason: "recorded-voice-fallback", scope: "whole-cut" }]);

  assert.deepEqual(await runTts(project, script, { cachedOnly: true }), timings);
  assert.deepEqual(await runTts(project, script), timings);
  assert.equal(fishCalls.length, 5);
  assert.equal(qwenCalls.length, 1);
  fishFails = false;
  const firstHash = hashFile(project.p("public", scenes.first.file));
  const partial = await prepareNarration(project, script, { only: ["second"], force: true });
  assert.deepEqual(qwenCalls.map(({ texts }) => texts), [["开始。", "继续。"], ["继续。"]]);
  assert.deepEqual(partial.voice, JSON.parse(JSON.stringify(voice)));
  assert.equal(fishCalls.length, 5);
  assert.equal(hashFile(project.p("public", scenes.first.file)), firstHash);
  assert.deepEqual(readJson(project.paths.timings).voice, JSON.parse(JSON.stringify(voice)));
});

test("A1 keeps proper nouns, date, and pause anchors on the same WAV across caption cuts", async (t) => {
  const lexicon = { NASA: "美国宇航局" };
  const narration = "1969年7月20日，NASA记录着陆！此后任务团队核对全部测量记录。";
  const scene = { id: "claim", narration }, script = { scenes: [scene], lexicon };
  const project = fixture(t, { script });
  project.config.captions = { maxChars: 30 };
  const spoken = "1969年7月20日，美国宇航局记录着陆！此后任务团队核对全部测量记录。";
  assert.equal(speakable(narration, lexicon), spoken);
  assert.deepEqual(extractQuantities(narration).map(({ value, unit }) => [value, unit]), [[1969, "年"], [7, "月"], [20, "日"]]);
  const verdict = (text) => verifyScenePronunciation({
    text: narration, lexicon, properNouns: ["NASA"], transcript: { text, confidence: 0.98 },
  });
  const read = verdict("一九六九年七月二十日，美国宇航局记录着陆！此后任务团队核对全部测量记录。");
  assert.equal(read.status, "pass");
  assert.equal(read.notCovered.find(({ id }) => id === "naturalness").status, "not_covered");
  const wrong = verdict("一九六八年七月二十一日，任务团队记录着陆！此后任务团队核对全部测量记录。");
  assert.equal(wrong.status, "fail");
  assert.ok(wrong.findings.some(({ category }) => category === "year"));
  assert.ok(wrong.findings.some(({ category }) => category === "number"));
  assert.ok(wrong.findings.some(({ category }) => category === "proper-noun" || category === "lexicon"));
  assert.equal(verdict("").status, "not_covered");

  const wav = clip([[1140, 3000], [510, 2200], [650, 0], [970, 2700], [730, 2000]]);
  const { fishCalls } = offlineVoices(t, { fish: () => wav });
  const main = await prepareNarration(project, script);
  assert.equal(fishCalls[0].json.input, spoken);
  const variant = withAspect(project, "9:16");
  variant.config.captions = { maxChars: 10 };
  const path = project.p("public", main.scenes.claim.file);
  const before = hashFile(path);
  const timingsHash = hashFile(project.paths.timings);
  rmSync(project.paths.linesDir, { recursive: true });
  const portrait = await ensureVariantTimings(variant, { reuseOnly: true });
  assert.equal(portrait.derivedFrom, "plan/timings.json");
  assert.equal(fishCalls.length, 1);
  assert.equal(portrait.scenes.claim.file, main.scenes.claim.file);
  assert.equal(hashFile(variant.p("public", portrait.scenes.claim.file)), before);
  assert.equal(hashFile(project.paths.timings), timingsHash);
  assert.notEqual(hashFile(variant.paths.timings), timingsHash);
  assert.equal(existsSync(variant.paths.audioDir), false);
  assert.equal(sceneSpeech(scene, variant.config, lexicon).speak, spoken);
  const { samples, sampleRate } = readWav(path);
  const pauses = findPauses(samples, sampleRate);
  assert.deepEqual(pauses, [[1.65, 2.3]]);
  const toMs = (lines) => lines.map(({ start, end }) => [Math.round(start * 1000), Math.round(end * 1000)]);
  const wide = toMs(main.scenes.claim.lines), narrow = toMs(portrait.scenes.claim.lines);
  assert.deepEqual(wide, [[0, 1650], [2300, 4000]]);
  assert.deepEqual(portrait.scenes.claim.lines.map(({ text }) => text),
    ["1969年7月20日", "NASA记录着陆", "此后任务团队核对", "全部测量记录"]);
  assert.deepEqual([[narrow[0][0], narrow[1][1]], [narrow[2][0], narrow[3][1]]], wide);
  assert.equal(narrow[0][1], narrow[1][0]);
  assert.equal(narrow[2][1], narrow[3][0]);
  const deltas = [narrow[0][1] - 1140, narrow[2][1] - 3270];
  assert.ok(deltas.every((delta) => Math.abs(delta) <= 20), `synthetic anchor deltas: ${deltas} ms`);
  t.diagnostic(`A1 portrait minus synthetic anchors: ${deltas.join(", ")} ms; shared boundaries: 0 ms; WAV SHA-256: ${before}`);
});

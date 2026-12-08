import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tts } from "../cli/commands/media.mjs";
import { encodeWav } from "../cli/lib/audio/wav.mjs";
import { resolveApiKey } from "../cli/lib/core/http.mjs";
import { schemaGate, timingsGate } from "../cli/lib/review/gates.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { FISH_MODEL, FISH_PROVIDER, FISH_RELAY_PROVIDER, FISH_VOICE, synthesizeFish, synthesizeFishRelay } from "../cli/lib/voice/fish.mjs";
import { prepareNarration } from "../cli/lib/voice/narration.mjs";
import { fileSha256 } from "../cli/lib/voice/pronunciation.mjs";
import { synthesize, TtsUnavailable, VOICE_PROVIDERS } from "../cli/lib/voice/providers.mjs";
import { QWEN3_PROVIDER } from "../cli/lib/voice/qwen3.mjs";
import { lineHash, runTts, ttsConfig } from "../cli/lib/voice/tts.mjs";
import { ensureVariantTimings } from "../cli/lib/voice/variant.mjs";

const script = { scenes: [{ id: "a", narration: "开始。" }, { id: "b", narration: "继续。" }] };
const texts = script.scenes.map((s) => s.narration);
const clip = (seconds) => encodeWav({ samples: new Int16Array(seconds * 24000).fill(2000), sampleRate: 24000, channels: 1 });

function envKey(ctx, key, name = "FISH_AUDIO_API_KEY") {
  const saved = process.env[name];
  ctx.after(() => {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  });
  if (key === undefined) delete process.env[name];
  else process.env[name] = key;
}

function project(ctx, tts) {
  const root = mkdtempSync(join(tmpdir(), "ov-fish-"));
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root, config: { name: "demo", title: "Demo", aspect: "16:9", pipeline: "graphics", style: "vector-flow", tts },
    paths: { linesDir: join(root, "lines"), audioDir: join(root, "audio"), script: join(root, "script.json"), timings: join(root, "timings.json") },
  };
}

test("Fish is the default, paid mode is explicit, and defaults do not change a legacy Mango configuration", () => {
  const config = { tts: { design: "沉稳的讲述者", model: "custom-mango-clone", keyEnv: "LEGACY_KEY" } };
  const fish = ttsConfig(config);
  assert.equal(fish.provider, FISH_PROVIDER);
  assert.equal(fish.model, FISH_MODEL);
  assert.equal(fish.referenceId, FISH_VOICE);
  assert.equal(fish.legacy.model, "custom-mango-clone");
  assert.equal(fish.legacy.design, config.tts.design);
  assert.equal(fish.legacy.keyEnv, "LEGACY_KEY");
  const paid = ttsConfig({ tts: { ...config.tts, model: "s3-pro" } });
  assert.equal(paid.model, "s3-pro");
  assert.equal(paid.legacy.model, "mimo-v2.5-tts-voiceclone");
  assert.throws(() => ttsConfig({ tts: { provider: FISH_PROVIDER, model: "s1" } }), /Fish Audio tts.model/);
  assert.throws(() => ttsConfig({ tts: { referenceId: "unknown" } }), /tts.referenceId/);
  for (const changed of [{ model: "s3-pro" }, { referenceId: "1".repeat(32) }, { speed: 1.1 }, { sampleRate: 44100 }]) {
    assert.notEqual(lineHash(texts[0], fish), lineHash(texts[0], { ...fish, ...changed }));
  }
  assert.notEqual(lineHash(texts[0], fish), lineHash(texts[1], fish));
});

test("Fish defaults to 金 and named presets resolve to reference IDs without changing Mango or Qwen3 configuration", () => {
  const female = "048222d36be842f199ec8ac71993dce4";
  const previous = "6ce7ea8ada884bf3889fa7c7fb206691";
  assert.equal(ttsConfig({}).referenceId, female);
  for (const [voice, id] of Object.entries({
    female, "female-backup": "a6919549875543e5ad584e9860a63623",
    male: "09f2e5951ea543319af82e7d2219a92c", "male-backup": "830a0ce606794c01bfff33971aeab632",
  })) {
    assert.match(id, /^[a-f0-9]{32}$/);
    const stock = ttsConfig({ tts: { voice, ref: "voice.wav", refText: "参考音。" } });
    assert.equal(stock.model, "s3-pro-free");
    assert.equal(stock.referenceId, id);
    assert.equal(stock.voice, id);
    assert.equal(stock.legacy.voice, "ref:voice.wav");
    assert.deepEqual(stock.fallbacks, [{ provider: QWEN3_PROVIDER, device: undefined }]);
    assert.equal(ttsConfig({ tts: { voice } }).legacy.voice, "mimo_default");
    assert.equal(ttsConfig({ tts: { provider: FISH_PROVIDER, voice } }).referenceId, id);
  }
  const legacy = ttsConfig({ tts: { voice: "custom_mango_voice" } });
  assert.equal(legacy.referenceId, female);
  assert.equal(legacy.legacy.voice, "custom_mango_voice");
  assert.equal(ttsConfig({ tts: { provider: "mango", voice: "male" } }).voice, "male");
  const explicit = ttsConfig({ tts: { voice: "male", referenceId: previous } });
  assert.equal(explicit.referenceId, previous);
  assert.notEqual(lineHash(texts[0], explicit), lineHash(texts[0], legacy));
});

test("a budget-blocked paid Fish request can fall back to configured local Qwen3", async (ctx) => {
  envKey(ctx, "fixture-value");
  const p = project(ctx, { provider: FISH_PROVIDER, model: "s3-pro", ref: "voice.wav", refText: "参考音。", loudness: false });
  p.config.cost = { budgetUsd: 0, ratesUsd: { "tts/s3-pro": 0.1 } };
  writeFileSync(join(p.root, "voice.wav"), clip(1));
  const local = ctx.mock.method(VOICE_PROVIDERS, QWEN3_PROVIDER, async (lines) => lines.map(() => clip(1)));
  const result = await runTts(p, script);
  assert.equal(local.mock.callCount(), 1);
  assert.equal(result.voice.provider, QWEN3_PROVIDER);
  assert.equal(result.voice.fallbackFor.model, "s3-pro");
});

test("production narration blocks paid routes, honors budget with opt-in, and reuses a cached fallback", async (ctx) => {
  envKey(ctx, "fixture-value");
  const p = project(ctx, { provider: FISH_PROVIDER, model: "s3-pro", ref: "voice.wav", refText: "参考音。", loudness: false });
  const context = { mode: "draft", spendPolicy: "free-only" };
  p.config.cost = { budgetUsd: 0, ratesUsd: { "tts/s3-pro": 0.1 } };
  writeFileSync(join(p.root, "voice.wav"), clip(1));
  const fish = VOICE_PROVIDERS[FISH_PROVIDER];
  const paid = ctx.mock.method(VOICE_PROVIDERS, FISH_PROVIDER, (...args) => fish(...args));
  const local = ctx.mock.method(VOICE_PROVIDERS, QWEN3_PROVIDER, async (lines) => lines.map(() => clip(1)));
  const draft = await runTts(p, script, { context });
  assert.equal(draft.voice.provider, QWEN3_PROVIDER);
  assert.equal(paid.mock.callCount(), 0);
  const release = await runTts(p, script, { context: { mode: "release", spendPolicy: "standard" } });
  assert.deepEqual(release, draft);
  assert.equal(paid.mock.callCount(), 0);
  assert.equal(local.mock.callCount(), 1);
  const onlyPaid = { ...p, config: { ...p.config, tts: { provider: FISH_PROVIDER, model: "s3-pro" } } };
  await assert.rejects(runTts(onlyPaid, script, { context }), /paid cost is blocked/);
  await assert.rejects(runTts(onlyPaid, script, { context: { ...context, spendPolicy: "standard" } }), /remaining project budget/);
  assert.equal(paid.mock.callCount(), 1);
});

test("Fish sends the dedicated header and fixes only its streaming WAV without exposing errors", async (ctx) => {
  envKey(ctx, "fixture-value");
  const wav = clip(1);
  const streamed = Buffer.from(wav);
  streamed.writeUInt32LE(0xffffff24, 4);
  streamed.writeUInt32LE(0xffffff00, 40);
  const t = ttsConfig({ tts: { baseUrl: "https://other.example", keyEnv: "UNRELATED", speed: 1.1 } });
  assert.deepEqual(await synthesizeFish([texts[0]], t, async (url, opts) => {
    assert.equal(url, "https://api.fish.audio/v1/tts");
    assert.equal(opts.key, "fixture-value");
    assert.equal(opts.followRedirects, false);
    assert.deepEqual(opts.headers, { model: FISH_MODEL });
    assert.deepEqual(opts.json, {
      text: texts[0], reference_id: FISH_VOICE, format: "wav", sample_rate: 24000, latency: "normal", prosody: { speed: 1.1 },
    });
    return { body: streamed };
  }), [wav]);
  assert.equal(streamed.readUInt32LE(40), 0xffffff00);
  await assert.rejects(synthesizeFish(texts, t, async () => ({ body: wav.subarray(0, -4) })), /wav truncated/);
  await assert.rejects(synthesizeFish(texts, t, async () => ({ body: clip(0) })), /empty or incomplete/);
  await assert.rejects(synthesizeFish(texts, t, async () => {
    throw Object.assign(new Error("contains fixture-value"), { status: 402 });
  }), { message: "Fish Audio TTS failed (HTTP 402)" });
});

test("Fish relay is an explicit new-project route with an independent cache; existing routes remain direct or Mango", () => {
  const tts = { provider: FISH_PROVIDER, model: "relay" };
  const t = ttsConfig({ tts });
  assert.deepEqual(schemaGate("project", { name: "demo", title: "Demo", aspect: "16:9", pipeline: "graphics", style: "vector-flow", tts }), []);
  assert.equal(t.provider, FISH_RELAY_PROVIDER);
  assert.equal(t.model, FISH_MODEL);
  assert.equal(t.referenceId, FISH_VOICE);
  assert.equal(t.legacy, undefined);
  for (const config of [
    { provider: FISH_PROVIDER }, { provider: FISH_PROVIDER, model: FISH_MODEL, protocol: "speech",
      baseUrl: "https://api.mangoqwq.com/v1", keyEnv: "MANGO_API_KEY" },
  ]) {
    const direct = ttsConfig({ tts: config });
    assert.equal(direct.provider, FISH_PROVIDER);
    assert.equal(direct.protocol, "fish");
    assert.notEqual(lineHash(texts[0], t), lineHash(texts[0], direct));
  }
  const legacy = ttsConfig({ tts: { provider: "mango", protocol: "speech", model: "s3-pro", voice: FISH_VOICE } });
  assert.equal(legacy.provider, "mango");
  assert.equal(legacy.model, "s3-pro");
  assert.equal(legacy.voice, FISH_VOICE);
  assert.equal(legacy.protocol, "speech");
  assert.notEqual(lineHash(texts[0], t), lineHash(texts[0], legacy));
});

test("Fish relay requires MANGO_API_KEY and does not expose error bodies", async (ctx) => {
  envKey(ctx, "fish-fixture");
  envKey(ctx, "other-fixture", "ONEVIDEO_API_KEY");
  envKey(ctx, undefined, "MANGO_API_KEY");
  const t = ttsConfig({ tts: { provider: FISH_PROVIDER, model: "relay", speed: 1.1 } });
  await assert.rejects(synthesizeFishRelay(texts, t, () => assert.fail("missing key must block transport")), /set MANGO_API_KEY/);
  process.env.MANGO_API_KEY = "mango-fixture";
  const wav = clip(1);
  const streamed = Buffer.from(wav);
  streamed.writeUInt32LE(0xffffff24, 4);
  streamed.writeUInt32LE(0xffffff00, 40);
  assert.deepEqual(await synthesizeFishRelay([texts[0]], t, async (url, opts) => {
    assert.equal(url, "https://api.mangoqwq.com/v1/audio/speech");
    assert.equal(opts.key, "mango-fixture");
    assert.equal(opts.followRedirects, false);
    assert.deepEqual(opts.json, { model: FISH_MODEL, input: texts[0], voice: FISH_VOICE, response_format: "wav", speed: 1.1 });
    return { body: streamed };
  }), [wav]);
  assert.equal(streamed.readUInt32LE(40), 0xffffff00);
  await assert.rejects(synthesizeFishRelay(texts, t, async () => {
    throw Object.assign(new Error("contains mango-fixture"), { status: 429 });
  }), { message: "Fish relay TTS failed (HTTP 429)" });
});

test("standalone verification reads new transcripts even when all Fish audio is cached", async (ctx) => {
  const providers = [FISH_PROVIDER, FISH_RELAY_PROVIDER].map((id) =>
    ctx.mock.method(VOICE_PROVIDERS, id, () => assert.fail("verification must not resynthesize complete audio")));
  const oneScene = { scenes: [script.scenes[0]] };
  for (const model of [FISH_MODEL, "relay"]) {
    const p = project(ctx, { provider: FISH_PROVIDER, model, acceptance: { enabled: true, provider: "transcript" } });
    p.paths.audioDir = join(p.root, "public", "audio");
    mkdirSync(p.paths.linesDir);
    writeFileSync(join(p.paths.linesDir, `${lineHash(texts[0], ttsConfig(p.config))}.wav`), clip(1));
    const first = await prepareNarration(p, oneScene, { verify: true });
    assert.equal(first.acceptance.status, "not_covered");
    const transcripts = join(p.root, "plan", "transcripts");
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(join(transcripts, "a.json"), JSON.stringify({
      text: texts[0], confidence: 0.99, wavSha256: fileSha256(join(p.paths.audioDir, "a.wav")),
    }));
    assert.equal((await runTts(p, oneScene, { cachedOnly: true })).acceptance.status, "not_covered");
    const verified = await prepareNarration(p, oneScene, { verify: true });
    assert.equal(verified.acceptance.status, "pass", model);
  }
  assert.deepEqual(providers.map((provider) => provider.mock.callCount()), [0, 0]);
});

test("speech relay synthesis normalizes Fish streaming WAV headers without mutating caller buffer", async () => {
  const wav = clip(1);
  const streamed = Buffer.from(wav);
  streamed.writeUInt32LE(0xffffff24, 4);
  streamed.writeUInt32LE(0xffffff00, 40);
  const t = ttsConfig({ tts: { provider: "mango", protocol: "speech", model: "s3-pro", voice: FISH_VOICE } });
  const got = await synthesize(texts[0], t, "relay-key", async (url, opts) => {
    assert.equal(url, "https://api.mangoqwq.com/v1/audio/speech");
    assert.equal(opts.json.model, "s3-pro");
    assert.equal(opts.json.voice, FISH_VOICE);
    return { body: streamed };
  });
  assert.deepEqual(got, wav);
  assert.equal(streamed.readUInt32LE(40), 0xffffff00);
  await assert.rejects(synthesize(texts[0], t, "relay-key", async () => ({ body: wav.subarray(0, -4) })), /wav truncated/);
});

test("Fish credentials are never selected by the generic resolver for a legacy fallback", (ctx) => {
  envKey(ctx, "fish-fixture");
  for (const baseUrl of ["https://api.mangoqwq.com/v1", "https://relay.example/v1"]) {
    const { legacy } = ttsConfig({ tts: { baseUrl, keyEnv: "FISH_AUDIO_API_KEY" } });
    assert.notEqual(resolveApiKey(legacy.keyEnv, legacy.baseUrl)?.source, "env FISH_AUDIO_API_KEY");
  }
});

test("Fish primary provenance goes through the cache, timings gate and timeline", async (ctx) => {
  const p = project(ctx, { provider: FISH_PROVIDER, referenceId: FISH_VOICE });
  assert.deepEqual(schemaGate("project", p.config), []);
  const mocked = ctx.mock.method(VOICE_PROVIDERS, FISH_PROVIDER, async (lines) => lines.map(() => clip(1)));
  const out = await runTts(p, script);
  assert.deepEqual(mocked.mock.calls[0].arguments[0], texts);
  assert.equal(out.voice.provider, FISH_PROVIDER);
  assert.equal(out.voice.model, FISH_MODEL);
  assert.equal(out.voice.referenceId, FISH_VOICE);
  assert.equal(out.voice.fallbackFor, undefined);
  assert.deepEqual(timingsGate(script, out, p.config, p.root), []);
  const storyboard = { scenes: script.scenes.map(({ id }) => ({ id, type: "tableau", elements: [] })) };
  const { timeline } = compileTimeline({ config: p.config, script, storyboard, timings: out, root: p.root });
  assert.deepEqual(timeline.voice, out.voice);
  assert.ok(await runTts(p, script, { cachedOnly: true }));
  assert.equal(mocked.mock.callCount(), 1);
});

test("free-only builds reuse cached Mango stock narration only with the same implicit clone reference", async (ctx) => {
  const p = project(ctx, { ref: "voice.wav", fallbackVoice: "白桦", loudness: false });
  writeFileSync(join(p.root, "voice.wav"), clip(1));
  writeFileSync(join(p.root, "new-voice.wav"), clip(2));
  const fish = ctx.mock.method(VOICE_PROVIDERS, FISH_PROVIDER, async () => { throw new Error("Fish unavailable"); });
  const mango = ctx.mock.method(VOICE_PROVIDERS, "mango", async (lines, voice) => {
    if (voice.voiceTag) throw new TtsUnavailable(voice.model);
    return lines.map(() => clip(1));
  });
  const original = await runTts(p, script);
  assert.equal(original.voice.voice, "白桦");
  assert.equal(original.voice.fallbackFor.provider, FISH_PROVIDER);
  writeFileSync(p.paths.timings, JSON.stringify(original));

  const freeOnly = { context: { mode: "draft", spendPolicy: "free-only" } };
  assert.equal((await runTts(p, script, freeOnly)).voice.voice, "白桦");
  assert.equal(fish.mock.callCount(), 1);
  assert.equal(mango.mock.callCount(), 2);

  const changed = { ...p, config: { ...p.config, tts: { ...p.config.tts, ref: "new-voice.wav" } } };
  await assert.rejects(runTts(changed, script, freeOnly), /paid cost is blocked/);
  assert.equal(fish.mock.callCount(), 2);
  assert.equal(mango.mock.callCount(), 2);

  delete original.voice.fallbackFor.mangoClone;
  writeFileSync(p.paths.timings, JSON.stringify(original));
  assert.equal((await runTts(p, script, freeOnly)).voice.voice, "白桦");
  assert.equal(fish.mock.callCount(), 2);
  assert.equal(mango.mock.callCount(), 2);
});

test("existing legacy timings remain usable without presenting them as a Fish fallback", async (ctx) => {
  const p = project(ctx, { design: "沉稳的讲述者" });
  ctx.mock.method(VOICE_PROVIDERS, "mango", async (lines) => lines.map(() => clip(1)));
  const legacy = await runTts({ ...p, config: { ...p.config, tts: { ...p.config.tts, provider: "mango" } } }, script);
  assert.equal(legacy.voice.fallbackFor, undefined);
  assert.deepEqual(timingsGate(script, legacy, p.config, p.root), []);
  assert.equal(timingsGate(script, legacy, { ...p.config, tts: { ...p.config.tts, model: "s3-pro" } }, p.root).length, 2);
  assert.equal(await runTts(p, script, { cachedOnly: true }), null, "legacy audio is not a Fish cache hit");
});

test("the Fish default migration preserves existing Mango takes without accepting an explicit voice change", async (ctx) => {
  const previous = "6ce7ea8ada884bf3889fa7c7fb206691";
  const p = project(ctx, { referenceId: previous });
  ctx.mock.method(VOICE_PROVIDERS, FISH_PROVIDER, async () => { throw new Error("Fish unavailable"); });
  ctx.mock.method(VOICE_PROVIDERS, "mango", async (lines) => lines.map(() => clip(1)));
  const fallback = await runTts(p, script);
  const standalone = await runTts({ ...p, config: { ...p.config, tts: { provider: "mango" } } }, script);
  assert.equal(fallback.voice.provider, "mango");
  assert.equal(fallback.voice.fallbackFor.referenceId, previous);
  assert.equal(standalone.voice.fallbackFor, undefined);
  for (const take of [fallback, standalone]) {
    assert.deepEqual(timingsGate(script, take, { ...p.config, tts: {} }, p.root), []);
    assert.deepEqual(timingsGate(script, take, p.config, p.root), []);
    assert.equal(timingsGate(script, take, { ...p.config, tts: { voice: "female" } }, p.root).length, 2);
    assert.equal(timingsGate(script, take, { ...p.config, tts: { referenceId: FISH_VOICE } }, p.root).length, 2);
    assert.equal(timingsGate(script, take, { ...p.config, tts: { model: "s3-pro" } }, p.root).length, 2);
  }
});

test("one Fish scene failure discards the partial take and tries the old voice, then configured Qwen3", async (ctx) => {
  envKey(ctx, "fixture-value");
  const p = project(ctx, { design: "沉稳的讲述者", ref: "voice.wav", refText: "参考音。", concurrency: 1, loudness: false });
  assert.deepEqual(schemaGate("project", p.config), []);
  writeFileSync(join(p.root, "voice.wav"), clip(1));
  const calls = [];
  let mangoFails = false;
  ctx.mock.method(VOICE_PROVIDERS, FISH_PROVIDER, (lines, t, _reference, _costs, onClip) => synthesizeFish(lines, t, async (_url, { json }) => {
    calls.push(["fish", json.text]);
    if (json.text === texts[1]) throw Object.assign(new Error(), { status: 400 });
    return { body: clip(2) };
  }, onClip));
  ctx.mock.method(VOICE_PROVIDERS, "mango", async (lines, t) => {
    calls.push(["mango", ...lines]);
    assert.equal(t.design, p.config.tts.design);
    assert.equal(t.ref, undefined);
    if (mangoFails) throw new Error("legacy unavailable");
    return lines.map(() => clip(1));
  });
  ctx.mock.method(VOICE_PROVIDERS, QWEN3_PROVIDER, async (lines) => {
    calls.push(["qwen", ...lines]);
    return lines.map(() => clip(3));
  });
  await assert.rejects(runTts(p, script, { only: ["b"] }), /rerun without --only/);
  assert.deepEqual(calls.splice(0), [["fish", texts[1]]]);
  const mango = await runTts(p, script);
  assert.deepEqual(calls.splice(0), [["fish", texts[0]], ["fish", texts[1]], ["mango", ...texts]]);
  assert.equal(mango.voice.provider, "mango");
  assert.equal(mango.voice.design, p.config.tts.design);
  assert.equal(mango.voice.fallbackFor.referenceId, FISH_VOICE);
  assert.equal(mango.scenes.a.duration, mango.scenes.b.duration);
  assert.equal(readdirSync(p.paths.linesDir).length, 3, "partial Fish output was not cached");
  assert.deepEqual(timingsGate(script, mango, p.config, p.root), []);
  await runTts(p, script);
  assert.deepEqual(calls.splice(0), [["fish", texts[1]]], "a successful Fish clip is not bought again");
  mangoFails = true;
  const qwen = await runTts(p, script, { force: true });
  assert.deepEqual(calls, [["fish", texts[0]], ["fish", texts[1]], ["mango", ...texts], ["qwen", ...texts]]);
  assert.equal(qwen.voice.provider, QWEN3_PROVIDER);
  assert.equal(qwen.voice.referenceId, undefined);
  assert.equal(qwen.voice.reference.file, "voice.wav");
  assert.equal(qwen.scenes.a.duration, qwen.scenes.b.duration);
  assert.deepEqual(timingsGate(script, qwen, p.config, p.root), []);
});

test("a forced narration failure does not mix newly generated clips with the previous take", async (ctx) => {
  const p = project(ctx, { provider: "mango", ref: "voice.wav", refText: "参考音。", loudness: false });
  writeFileSync(join(p.root, "voice.wav"), clip(1));
  let fail = false;
  ctx.mock.method(VOICE_PROVIDERS, "mango", async (lines, _t, _reference, _costs, onClip) => {
    if (fail) {
      await onClip?.(clip(2), 0);
      throw new Error("forced batch failure");
    }
    return lines.map(() => clip(1));
  });
  await runTts(p, script);
  const files = texts.map((text) => join(p.paths.linesDir, `${lineHash(text, ttsConfig(p.config))}.wav`));
  const before = files.map((file) => readFileSync(file));
  fail = true;
  await assert.rejects(runTts(p, script, { force: true }), /no usable narration provider|forced batch failure/);
  assert.deepEqual(files.map((file) => readFileSync(file)), before);
});

test("a fresh main Fish take replaces still-valid legacy Mango variant timings", async (ctx) => {
  const p = project(ctx, { design: "沉稳的讲述者" });
  const mango = { ...p, config: { ...p.config, aspect: "9:16", tts: { ...p.config.tts, provider: "mango" } } };
  const variant = {
    ...p, aspect: "9:16", config: { ...p.config, aspect: "9:16" },
    main: { config: p.config, timings: p.paths.timings },
    paths: { ...p.paths, audioDir: join(p.root, "portrait"), timings: join(p.root, "timings.9x16.json") },
  };
  ctx.mock.method(VOICE_PROVIDERS, "mango", async (lines) => lines.map(() => clip(1)));
  const fish = ctx.mock.method(VOICE_PROVIDERS, FISH_PROVIDER, async (lines) => lines.map(() => clip(2)));
  const legacy = await runTts(mango, script);
  writeFileSync(p.paths.script, JSON.stringify(script));
  writeFileSync(variant.paths.timings, JSON.stringify(legacy));
  assert.deepEqual((await ensureVariantTimings(variant)).voice, legacy.voice, "offline legacy take still works");
  const current = await runTts(p, script);
  writeFileSync(p.paths.timings, JSON.stringify(current));
  assert.deepEqual((await ensureVariantTimings(variant)).voice, current.voice);
  assert.equal(fish.mock.callCount(), 1, "reuse the main Fish cache");
});

test("an offline line-mode variant keeps its finished Mango narration when Fish cannot be reused", async (ctx) => {
  const p = project(ctx, { unit: "line" });
  const script = { scenes: [{ id: "a", narration: "一条窄窄的山路穿过树林，通往遥远的小镇。" }] };
  const variant = {
    ...p, aspect: "9:16", config: { ...p.config, aspect: "9:16" },
    main: { config: p.config, timings: p.paths.timings },
    paths: { ...p.paths, audioDir: join(p.root, "public", "audio", "9x16"), audioRel: "audio/9x16", timings: join(p.root, "timings.9x16.json") },
  };
  const mango = ctx.mock.method(VOICE_PROVIDERS, "mango", async (lines) => lines.map(() => clip(1)));
  const fish = ctx.mock.method(VOICE_PROVIDERS, FISH_PROVIDER, async (lines) => lines.map(() => clip(2)));
  const legacy = await runTts({ ...variant, config: { ...variant.config, tts: { ...p.config.tts, provider: "mango" } } }, script);
  const current = await runTts(p, script);
  assert.notEqual(legacy.scenes.a.lines.length, current.scenes.a.lines.length);
  writeFileSync(p.paths.script, JSON.stringify(script));
  writeFileSync(p.paths.timings, JSON.stringify(current));
  const saved = JSON.stringify(legacy);
  writeFileSync(variant.paths.timings, saved);
  rmSync(p.paths.linesDir, { recursive: true });
  fish.mock.mockImplementation(async () => { throw new Error("offline"); });
  mango.mock.mockImplementation(async () => { throw new Error("offline"); });
  const warnings = ctx.mock.method(console, "error", () => {});
  assert.deepEqual(await ensureVariantTimings(variant), legacy);
  assert.equal(readFileSync(variant.paths.timings, "utf8"), saved);
  assert.match(warnings.mock.calls[0].arguments.join(" "), /keeping existing Mango narration.*no reusable Fish audio/);
  assert.equal(fish.mock.callCount(), 1, "offline render does not request fresh Fish audio");
});

test("a partial edit of a recorded Mango take uses only the Mango voice", async (ctx) => {
  const p = project(ctx, { design: "沉稳的讲述者" });
  const mango = ctx.mock.method(VOICE_PROVIDERS, "mango", async (lines) => lines.map(() => clip(1)));
  const fish = ctx.mock.method(VOICE_PROVIDERS, FISH_PROVIDER, async (lines) => lines.map(() => clip(2)));
  const recorded = await runTts({ ...p, config: { ...p.config, tts: { ...p.config.tts, provider: "mango" } } }, script);
  writeFileSync(p.paths.timings, JSON.stringify(recorded));
  const edited = { scenes: [{ ...script.scenes[0], narration: "重新开始。" }, script.scenes[1]] };
  const out = await runTts(p, edited, { only: ["a"] });
  assert.deepEqual(out.voice, recorded.voice);
  assert.deepEqual(mango.mock.calls[1].arguments[0], ["重新开始。"]);
  assert.equal(fish.mock.callCount(), 0);
  assert.deepEqual(out.scenes.b.lines, recorded.scenes.b.lines);
});

test("a Mango audition tells default Fish projects how to select the winner without a conflicting ref", async (ctx) => {
  const p = project(ctx, { model: "s3-pro-free", ref: "voice.wav", refText: "这是参考音。" });
  writeFileSync(join(p.root, "onevideo.json"), JSON.stringify(p.config));
  mkdirSync(join(p.root, "plan"));
  writeFileSync(join(p.root, "plan", "script.json"), JSON.stringify(script));
  const cwd = process.cwd();
  ctx.after(() => process.chdir(cwd));
  process.chdir(p.root);
  ctx.mock.method(VOICE_PROVIDERS, "mango", async (lines) => lines.map(() => clip(1)));
  const output = ctx.mock.method(console, "log", () => {});
  await tts({ audition: "沉稳的讲述者" });
  const messages = output.mock.calls.map((call) => call.arguments.join(" ")).join("\n");
  assert.match(messages, /set tts\.provider to "mango".*tts\.design/);
  assert.match(messages, /remove the Fish tts\.model override/);
  const chosen = { ...p.config.tts, provider: "mango", design: "沉稳的讲述者" };
  delete chosen.model;
  assert.throws(() => ttsConfig({ tts: chosen }), /either design .* or ref/);
  assert.match(messages, /remove tts\.ref and tts\.refText.*or move them to a qwen3-tts-local fallbacks entry/);
  const { ref, refText, ...design } = chosen;
  const switched = ttsConfig({ tts: { ...design, fallbacks: [{ provider: QWEN3_PROVIDER, ref, refText }] } });
  assert.equal(switched.design, chosen.design);
  assert.equal(switched.fallbacks[0].ref, ref);
});

test("a missing Fish key does not use another key and an unusable chain fails clearly", async (ctx) => {
  envKey(ctx);
  const p = project(ctx, { provider: FISH_PROVIDER, keyEnv: "OTHER_KEY" });
  await assert.rejects(runTts(p, script), /no usable narration provider: fish-s3: Fish Audio API key missing: set FISH_AUDIO_API_KEY/);
});

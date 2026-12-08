import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { schemaGate, timingsGate } from "../cli/lib/review/gates.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { FISH_MODEL, FISH_RELAY_PROVIDER } from "../cli/lib/voice/fish.mjs";
import { QWEN3_MODEL, QWEN3_PROVIDER, QWEN3_REVISION } from "../cli/lib/voice/qwen3.mjs";
import { lineHash, runTts, timingVoice, ttsConfig } from "../cli/lib/voice/tts.mjs";

const script = { scenes: [{ id: "a", narration: "开始。" }, { id: "b", narration: "继续。" }] };
const config = { name: "demo", title: "Demo", aspect: "16:9", pipeline: "graphics", style: "vector-flow",
  tts: { provider: QWEN3_PROVIDER, ref: "voice.wav", refText: "参考录音。", loudness: false } };
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const relay = { provider: "fish-s3", model: "relay", concurrency: 1, fallbacks: [{ provider: QWEN3_PROVIDER }] };

async function useRelayFixture(ctx, server) {
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  for (const [name, value] of Object.entries({
    ONEVIDEO_API_BASE: `http://127.0.0.1:${server.address().port}/v1`, MANGO_API_KEY: "test-relay",
  })) {
    const previous = process.env[name];
    ctx.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }
}

function makeProject(ctx, { malformed = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ov-qwen3-"));
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const old = process.env.ONEVIDEO_QWEN3_PYTHON;
  ctx.after(() => {
    if (old === undefined) delete process.env.ONEVIDEO_QWEN3_PYTHON;
    else process.env.ONEVIDEO_QWEN3_PYTHON = old;
  });
  const ref = join(root, config.tts.ref);
  const tone = (seconds) => writeWav(ref, {
    samples: Int16Array.from({ length: seconds * 24000 }, (_, i) => 2000 * Math.sin(i * 0.1)),
    sampleRate: 24000, channels: 1,
  });
  tone(1);
  const launcher = join(root, "fake-python");
  writeFileSync(launcher, `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const [, , runner, input] = process.argv;
if (!runner.endsWith("qwen3-runner.py")) process.exit(1);
const payload = JSON.parse(fs.readFileSync(input, "utf8"));
fs.appendFileSync(${JSON.stringify(join(root, "calls.jsonl"))}, JSON.stringify(payload) + "\\n");
payload.texts.forEach((text, i) => {
  const output = path.join(path.dirname(input), i + ".wav");
  if (${malformed} && text === "继续。") fs.writeFileSync(output, "invalid");
  else fs.copyFileSync(path.join(path.dirname(input), "reference.wav"), output);
});
`, { mode: 0o700 });
  process.env.ONEVIDEO_QWEN3_PYTHON = launcher;
  return { root, ref, tone, config, paths: { linesDir: join(root, "lines"), audioDir: join(root, "audio") },
    calls: () => readFileSync(join(root, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) };
}

test("registered Qwen3 provider pins the model, batches scenes without a key, and invalidates a changed reference", async (ctx) => {
  const p = makeProject(ctx);
  assert.deepEqual(schemaGate("project", config), []);
  const result = await runTts(p, script);
  assert.deepEqual(p.calls(), [{
    texts: ["开始。", "继续。"], model: QWEN3_MODEL, revision: QWEN3_REVISION, device: "cpu", refText: config.tts.refText,
  }]);
  assert.equal(result.voice.provider, QWEN3_PROVIDER);
  assert.equal(result.voice.revision, QWEN3_REVISION);
  assert.deepEqual(result.voice.reference, {
    file: "voice.wav", sha256: sha256(readFileSync(p.ref)), transcriptSha256: sha256(config.tts.refText),
  });
  assert.equal(result.voice.fallbackFor, undefined);
  assert.deepEqual(timingsGate(script, result, config, p.root), []);
  const actual = timingVoice(config, result.voice, p.root);
  assert.notEqual(lineHash("a", actual), lineHash("a", { ...actual, revision: "different" }));
  assert.notEqual(lineHash("a", actual), lineHash("a", { ...actual, model: "different" }));
  assert.notEqual(lineHash("a", actual), lineHash("a", { ...actual, refText: "另一段录音" }));
  assert.ok(await runTts(p, script, { cachedOnly: true }));
  assert.equal(p.calls().length, 1);
  p.tone(2);
  assert.equal(await runTts(p, script, { cachedOnly: true }), null);
  assert.equal(timingsGate(script, result, config, p.root).length, 2);
  assert.notEqual((await runTts(p, script)).voice.reference.sha256, result.voice.reference.sha256);
});

test("Mango failure after a successful scene selects the configured Qwen3 voice for all scenes", async (ctx) => {
  const p = makeProject(ctx);
  p.tone(2);
  const primary = readFileSync(p.ref).toString("base64");
  const calls = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(body).toString());
    const text = messages.at(-1).content;
    calls.push(text);
    if (text === "开始。") res.end(JSON.stringify({ choices: [{ message: { audio: { data: primary } } }] }));
    else res.writeHead(400).end("test rejection");
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  ctx.after(() => server.close());
  p.tone(1);
  const keyEnv = "OV_QWEN3_TEST_KEY";
  process.env[keyEnv] = "test";
  ctx.after(() => delete process.env[keyEnv]);
  writeFileSync(join(p.root, "invalid.wav"), "not a WAV");
  p.config = { ...config, tts: { ...config.tts,
    provider: "mango", keyEnv, baseUrl: `http://127.0.0.1:${server.address().port}`, concurrency: 1,
    fallbacks: [{ provider: QWEN3_PROVIDER, ref: "missing.wav" }, { provider: QWEN3_PROVIDER, ref: "invalid.wav" },
      { provider: QWEN3_PROVIDER, device: "cuda:0" }], fallbackVoice: "白桦",
  } };
  assert.deepEqual(schemaGate("project", p.config), []);
  await assert.rejects(runTts(p, script, { only: ["b"] }), /rerun without --only/);
  const result = await runTts(p, script);
  assert.deepEqual(calls, ["继续。", "开始。", "继续。"]);
  assert.deepEqual(p.calls().map(({ texts, device }) => [texts, device]), [[["开始。", "继续。"], "cuda:0"]]);
  assert.equal(result.voice.provider, QWEN3_PROVIDER);
  assert.equal(result.voice.fallbackFor.provider, "mango");
  assert.equal(result.scenes.a.duration, result.scenes.b.duration);
  assert.deepEqual(timingsGate(script, result, p.config, p.root), []);
  const storyboard = { scenes: script.scenes.map(({ id }) => ({ id, type: "tableau", elements: [] })) };
  const { timeline } = compileTimeline({ config: p.config, script, storyboard, timings: result, root: p.root });
  assert.deepEqual(timeline.voice, result.voice);
  assert.equal(await runTts(p, script, { cachedOnly: true }), null);
});

for (const failure of ["rate limit", "invalid WAV"]) {
  test(`Fish relay ${failure} selects a cached or fresh whole-film Qwen3 take, never on --only`, async (ctx) => {
    const p = makeProject(ctx);
    p.config = { ...config, tts: { ...config.tts, ...relay } };
    p.paths.timings = join(p.root, "timings.json");
    p.tone(2);
    const primaryWav = readFileSync(p.ref);
    p.tone(1);
    const calls = [];
    const server = createServer(async (req, res) => {
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const { input } = JSON.parse(Buffer.concat(body).toString());
      calls.push(input);
      if (input === "开始。") res.end(primaryWav);
      else if (failure === "rate limit") res.writeHead(429).end("rate limited");
      else res.end("not WAV");
    });
    await useRelayFixture(ctx, server);
    ctx.after(() => server.close());

    await assert.rejects(runTts(p, script, { only: ["b"] }), /rerun without --only/);
    assert.equal(existsSync(join(p.root, "calls.jsonl")), false);
    const result = await runTts(p, script);
    assert.deepEqual(calls, ["继续。", "开始。", "继续。"]);
    assert.deepEqual(p.calls().map(({ texts }) => texts), [["开始。", "继续。"]]);
    assert.equal(result.voice.provider, QWEN3_PROVIDER);
    assert.equal(result.voice.model, QWEN3_MODEL);
    assert.equal(result.voice.fallbackFor.provider, FISH_RELAY_PROVIDER);
    assert.equal(result.voice.fallbackFor.model, FISH_MODEL);
    assert.equal(result.scenes.a.duration, result.scenes.b.duration);
    assert.deepEqual(timingsGate(script, result, p.config, p.root), []);

    assert.deepEqual(await runTts(p, script, { cachedOnly: true }), result);
    assert.deepEqual(await runTts(p, script), result);
    assert.equal(calls.length, 3);
    assert.equal(p.calls().length, 1);

    const recorded = JSON.stringify(result);
    writeFileSync(p.paths.timings, recorded);
    const partial = await runTts(p, script, { only: ["b"], force: true });
    assert.deepEqual(partial.voice, JSON.parse(recorded).voice);
    assert.deepEqual(p.calls().at(-1).texts, ["继续。"]);
    assert.equal(calls.length, 3);
  });
}

test("unreachable Fish relay and missing local reference report both blockers", async (ctx) => {
  const p = makeProject(ctx);
  p.config = { ...config, tts: { ...config.tts, ...relay, ref: "missing.wav" } };
  const server = createServer();
  await useRelayFixture(ctx, server);
  await new Promise((done) => server.close(done));
  await assert.rejects(runTts(p, script), /no usable narration provider: fish-s3-relay: Fish relay TTS request failed; qwen3-tts-local: tts\.ref: no file missing\.wav/);
  assert.equal(existsSync(join(p.root, "calls.jsonl")), false);
});

test("a malformed Qwen3 WAV is not cached for the next run", async (ctx) => {
  const p = makeProject(ctx, { malformed: true });
  await assert.rejects(runTts(p, script), /TTS returned non-WAV data/);
  assert.equal(await runTts(p, script, { cachedOnly: true }), null);
  await assert.rejects(runTts(p, script), /TTS returned non-WAV data/);
  assert.deepEqual(p.calls().map(({ texts }) => texts), [["开始。", "继续。"], ["继续。"]]);
});

test("missing Qwen3 runtime reports how to install it instead of requiring a Mango key", async (ctx) => {
  const p = makeProject(ctx);
  process.env.ONEVIDEO_QWEN3_PYTHON = join(p.root, "missing-python");
  assert.equal(ttsConfig(config).device, "cpu");
  await assert.rejects(runTts(p, script), /Qwen3 TTS Python runtime unavailable; install .*qwen3-requirements.txt and set ONEVIDEO_QWEN3_PYTHON/);
});

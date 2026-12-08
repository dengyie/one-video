import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { readJson, writeJson } from "../cli/lib/core/project.mjs";
import { ttsConfig } from "../cli/lib/voice/tts.mjs";
import { estimatedTimings, example, ROOT } from "./helpers.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fixture(t, tts = { provider: "fish-s3", unit: "scene" }) {
  const ex = example({ media: [] });
  t.after(() => rmSync(ex.root, { recursive: true, force: true }));
  const path = (...parts) => join(ex.root, ...parts);
  const config = { ...ex.config, music: { enabled: false }, tts };
  for (const scene of ex.storyboard.scenes) delete scene.sfx;
  const save = () => {
    writeJson(path("onevideo.json"), config);
    writeJson(path("plan", "script.json"), ex.script);
    writeJson(path("plan", "storyboard.json"), ex.storyboard);
    writeJson(path("plan", "assets.json"), ex.fetchedAssets);
  };
  save();
  const { estimated: _estimated, ...timings } = await estimatedTimings(ex.script, config);
  const { provider, model, voice, referenceId, unit } = ttsConfig(config);
  timings.voice = { provider, model, voice, referenceId, unit };
  for (const take of Object.values(timings.scenes)) {
    if (take.file) writeWav(path("public", take.file), {
      samples: new Int16Array(Math.round(take.duration * 8000)).fill(2000), sampleRate: 8000, channels: 1,
    });
  }
  const timingsPath = path("plan", "timings.json");
  writeJson(timingsPath, timings);
  const run = (...args) => {
    const { status, stderr } = spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), "narration", ...args], {
      cwd: ex.root, encoding: "utf8", env: { ...process.env, FISH_AUDIO_API_KEY: "", MANGO_API_KEY: "" },
    });
    assert.equal(status, 0, stderr);
    return stderr;
  };
  return { path, config, script: ex.script, storyboard: ex.storyboard, save, timings, timingsPath, run };
}

test("narration records the same measured take and request in both cuts without writing timings or WAVs", async (t) => {
  const { path, timings, timingsPath, run } = await fixture(t);
  const bytes = readFileSync(timingsPath);
  const [id, take] = Object.entries(timings.scenes).find(([, scene]) => scene.file);
  const wav = path("public", take.file);
  const hash = sha(readFileSync(wav));
  run();
  const mainPath = path("plan", "audio", "main.json");
  const horizontal = readFileSync(mainPath, "utf8");
  run("--aspect", "9:16");
  const vertical = readJson(path("plan", "audio", "main-9x16.json"));
  const takeIn = (manifest) => {
    const voice = manifest.tracks.find(({ role }) => role === "voice");
    const placement = voice.placements.find(({ sceneId }) => sceneId === id);
    const asset = voice.assets.find(({ assetId }) => assetId === placement.sourceId);
    assert.equal(placement.startSample, 0);
    assert.equal(asset.sha256, hash);
    assert.equal(asset.samples, Math.round(take.duration * 48000));
    assert.equal(asset.provenance.model, "s3-pro-free");
    assert.equal(asset.provenance.provider, "fish-s3");
    assert.equal(asset.requestFingerprint, sha(JSON.stringify([take.lines[0].hash.slice(0, 16)])));
    return asset;
  };
  assert.deepEqual(takeIn(JSON.parse(horizontal)), takeIn(vertical));
  assert.deepEqual(readFileSync(timingsPath), bytes);
  assert.equal(readFileSync(mainPath, "utf8"), horizontal);
  assert.equal(sha(readFileSync(wav)), hash);
  assert.ok(!existsSync(path("plan", "timings.9x16.json")));
  assert.ok(!existsSync(path("public", "audio", "9x16")));
});

test("narration leaves the last manifest untouched on missing WAVs, stale edits and reference errors", async (t) => {
  const { path, config, script, save, timings, timingsPath, run } = await fixture(t);
  run();
  run("--aspect", "9:16");
  const manifests = ["main.json", "main-9x16.json"].map((name) => path("plan", "audio", name));
  const before = manifests.map((file) => readFileSync(file, "utf8"));
  const scene = script.scenes.find(({ id }) => timings.scenes[id]?.file);
  scene.narration += "一条新旁白。";
  save();
  assert.match(run(), /timings are stale/);
  assert.match(run("--aspect", "9:16"), /no measured narration timings/);
  config.tts = { provider: "qwen3-tts-local", ref: "missing.wav", refText: "Reference transcript." };
  save();
  assert.match(run("--aspect", "9:16"), /timings unavailable: .*tts\.ref: no file missing\.wav/);
  rmSync(path("public", timings.scenes[scene.id].file));
  assert.match(run(), /has no usable narration WAV/);
  assert.deepEqual(manifests.map((file) => readFileSync(file, "utf8")), before);
  assert.deepEqual(readJson(timingsPath), timings);
  assert.ok(!existsSync(path("plan", "timings.9x16.json")));
});

test("narration records the relay take offline without identifying it as direct Fish or Mango", async (t) => {
  const { path, run } = await fixture(t, { provider: "fish-s3", model: "relay" });
  run();
  run("--aspect", "9:16");
  for (const cut of ["main.json", "main-9x16.json"]) {
    const voice = readJson(path("plan", "audio", cut)).tracks.find(({ role }) => role === "voice");
    assert.ok(voice.assets.length);
    for (const { provenance } of voice.assets) {
      assert.equal(provenance.provider, "fish-s3-relay");
      assert.equal(provenance.model, "s3-pro-free");
    }
  }
});

test("narration does not replace a complete manifest with a partial storyboard cut", async (t) => {
  const { path, storyboard, save, run } = await fixture(t);
  run();
  run("--aspect", "9:16");
  const manifests = ["main.json", "main-9x16.json"].map((name) => path("plan", "audio", name));
  const before = manifests.map((file) => readFileSync(file, "utf8"));
  storyboard.scenes.shift();
  save();
  assert.match(run(), /script scene "hook" missing from storyboard; not recording placements/);
  assert.match(run("--aspect", "9:16"), /script scene "hook" missing from storyboard; not recording placements/);
  assert.deepEqual(manifests.map((file) => readFileSync(file, "utf8")), before);
});

test("narration records a complete cut before SFX and music assets are prepared", async (t) => {
  const { path, config, storyboard, save, timings, run } = await fixture(t);
  config.music = { file: "music/unprepared.wav" };
  storyboard.scenes[0].sfx = [{ sound: "whoosh", at: 0 }];
  save();
  assert.ok(!existsSync(path("public", "sfx", "whoosh.wav")));
  assert.ok(!existsSync(path("public", config.music.file)));
  assert.doesNotMatch(run(), /not recording placements/);
  const { tracks } = readJson(path("plan", "audio", "main.json"));
  const voice = tracks.find(({ role }) => role === "voice");
  assert.deepEqual(voice.placements.map(({ sceneId }) => sceneId),
    Object.keys(timings.scenes).filter((id) => timings.scenes[id].file));
  assert.ok(tracks.find(({ role }) => role === "sfx").assets.some(({ path, status }) =>
    path === "public/sfx/whoosh.wav" && status === "unavailable"));
  assert.ok(!tracks.some(({ role }) => role === "music"));
});

test("narration places untimed silent scenes but refuses untimed narration", async (t) => {
  const { path, script, storyboard, save, timings, run } = await fixture(t);
  const title = { id: "title" };
  const pause = { id: "pause", lines: [] };
  script.scenes.unshift(title, pause);
  const { type, props, cues } = storyboard.scenes[0];
  storyboard.scenes.unshift(
    { id: title.id, type, props, cues, duration: 1 },
    { id: pause.id, type, props, cues, duration: 2 },
  );
  save();
  assert.ok(!timings.scenes[title.id]);
  assert.ok(!timings.scenes[pause.id]);
  run();
  const manifestPath = path("plan", "audio", "main.json");
  const before = readFileSync(manifestPath, "utf8");
  const voice = JSON.parse(before).tracks.find(({ role }) => role === "voice");
  assert.equal(voice.placements[0].sceneId, "hook");
  assert.equal(voice.placements[0].startSample, 144000);
  pause.lines.push("一条新旁白。");
  save();
  assert.match(run(), /scene "pause" has incomplete measured narration timings/);
  assert.equal(readFileSync(manifestPath, "utf8"), before);
});

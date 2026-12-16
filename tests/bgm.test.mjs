import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gridBeats } from "../cli/lib/audio/beats.mjs";
import { readWav, writeWav } from "../cli/lib/audio/wav.mjs";
import { ffmpeg } from "../cli/lib/core/ffmpeg.mjs";
import { readJson, writeJson } from "../cli/lib/core/project.mjs";
import { estimatedTimings, example, ROOT } from "./helpers.mjs";

function fixture(t, { fragmentMusic } = {}) {
  const ex = example({ media: [] });
  t.after(() => rmSync(ex.root, { recursive: true, force: true }));
  const path = (...parts) => join(ex.root, ...parts);
  const config = { ...ex.config, music: { preset: "pulse", offset: "auto" }, sfx: {}, tts: { provider: "fish-s3", unit: "scene" } };
  for (const scene of ex.storyboard.scenes) delete scene.sfx;
  ex.storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: 0 }];
  if (fragmentMusic) ex.storyboard.scenes[0].music = fragmentMusic;
  const save = () => {
    writeJson(path("onevideo.json"), config);
    writeJson(path("plan", "script.json"), ex.script);
    writeJson(path("plan", "storyboard.json"), ex.storyboard);
    writeJson(path("plan", "assets.json"), ex.fetchedAssets);
  };
  const time = async () => writeJson(path("plan", "timings.json"), await estimatedTimings(ex.script, config));
  const run = (...args) => {
    const { status, stderr, stdout } = spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), ...args], {
      cwd: ex.root, encoding: "utf8", env: { ...process.env, ONEVIDEO_MUSIC_CACHE: path("music-cache") },
    });
    assert.equal(status, 0, stderr);
    return { stderr, stdout };
  };
  return { path, config, script: ex.script, save, time, run };
}

test("BGM prepares and records the first alternate cut without preparing SFX or replacing the main bed", async (t) => {
  const { path, save, time, run } = fixture(t);
  save();
  run("bgm", "--duration", "1");
  const bed = path("public", "music", "bgm.wav");
  const sha256 = createHash("sha256").update(readFileSync(bed)).digest("hex");
  assert.ok(!existsSync(path("plan", "audio", "main.json")));
  await time();
  run("bgm");
  const preparedHash = createHash("sha256").update(readFileSync(bed)).digest("hex");
  run("bgm", "--aspect", "9:16");
  assert.equal(readJson(path("plan", "timings.9x16.json")).derivedFrom, "plan/timings.json");
  const manifest = readJson(path("plan", "audio", "main-9x16.json"));
  const [{ assets }] = manifest.tracks.filter(({ role }) => role === "music");
  assert.notEqual(preparedHash, sha256);
  assert.equal(assets[0].sha256, preparedHash);
  assert.equal(assets[0].provenance.configuredProvider, "procedural");
  assert.ok(manifest.beatGrid.beatSamples.length > 0);
  assert.ok(!existsSync(path("public", "sfx", "synth-tick.wav")));
  assert.equal(readJson(path("plan", "audio", "main.json")).tracks.find(({ role }) => role === "music").assets[0].sha256, preparedHash);
});

test("portrait reuses a verified CC BY catalog bed and rejects a tampered playback copy", async (t) => {
  const { config, path, save, time, run } = fixture(t);
  const id = "incompetech-stoic-morning";
  config.music = { track: id };
  save();
  await time();
  run("bgm");
  const file = path("public", "music", "catalog", `${id}.wav`);
  const wav = readFileSync(file);
  const main = readFileSync(path("plan", "audio", "main.json"));
  const manifest = JSON.parse(main);
  const music = ({ tracks }) => tracks.find(({ role }) => role === "music");
  const [asset] = music(manifest).assets;
  assert.equal(asset.sha256, createHash("sha256").update(wav).digest("hex"));
  assert.equal(asset.provenance.catalogId, id);
  assert.equal(asset.license, "CC-BY-4.0");
  assert.equal(asset.provenance.commercialOk, true);
  assert.notEqual(asset.provenance.sourceSha256, asset.sha256);

  run("bgm", "--aspect", "9:16");
  const alternate = path("plan", "audio", "main-9x16.json");
  const portrait = readFileSync(alternate);
  assert.deepEqual(music(JSON.parse(portrait)).assets, music(manifest).assets);
  assert.deepEqual(readFileSync(file), wav);
  assert.deepEqual(readFileSync(path("plan", "audio", "main.json")), main);

  appendFileSync(file, "tampered");
  assert.match(run("bgm", "--aspect", "9:16").stderr, /prepared music failed verification/);
  assert.deepEqual(readFileSync(alternate), portrait);
  assert.ok(!existsSync(path("public", "music", "bgm.wav")));
});

test("BGM preserves the last manifest after a narration edit and can prepare with an explicit duration", async (t) => {
  const { path, save, time, script, run } = fixture(t);
  save();
  await time();
  run("bgm", "--duration", "1");
  const manifest = path("plan", "audio", "main.json");
  const before = readFileSync(manifest, "utf8");
  script.scenes[0].narration += "新旁白。";
  save();
  assert.match(run("bgm").stderr, /need fresh timings/);
  assert.match(run("bgm", "--duration", "2").stdout, /pulse, 2\.0s/);
  assert.equal(readFileSync(manifest, "utf8"), before);
});

test("alternate BGM reuses the last main selection even after configuration edits", async (t) => {
  const { path, config, save, time, run } = fixture(t);
  save();
  await time();
  run("bgm", "--preset", "bright", "--duration", "1");
  const assetHash = () => createHash("sha256").update(readFileSync(path("public", "music", "bgm.wav"))).digest("hex");
  const first = assetHash();
  const gridPath = path("public", "music", "bgm.wav.beats.json");
  const grid = readFileSync(gridPath, "utf8");
  assert.equal(readJson(gridPath).synthesis.preset, "bright");
  run("bgm", "--aspect", "9:16");
  assert.equal(assetHash(), first);
  config.music.preset = "ambient";
  config.music.seed = 22;
  save();
  run("bgm", "--aspect", "9:16");
  assert.match(run("bgm", "--aspect", "9:16", "--preset", "pulse", "--duration", "1", "--force").stderr, /alternate aspects reuse prepared music/);
  assert.equal(assetHash(), first);
  assert.equal(readFileSync(gridPath, "utf8"), grid);
  assert.match(run("bgm", "--duration", "1").stdout, /music: ambient,/);
  assert.notEqual(assetHash(), first);
  assert.equal(readJson(gridPath).synthesis.seed, 22);
});

test("alternate BGM warns when the main track has not been prepared", (t) => {
  const { path, save, run } = fixture(t);
  save();
  assert.match(run("bgm", "--aspect", "9:16").stderr, /no prepared music to reuse/);
  assert.ok(!existsSync(path("public", "music", "bgm.wav")));
  assert.ok(!existsSync(path("public", "music", "bgm.wav.beats.json")));
  assert.ok(!existsSync(path("plan", "audio", "main-9x16.json")));
});

test("BGM warns about a missing voice WAV but still prepares without timings", async (t) => {
  const { path, config, save, time, run } = fixture(t);
  await time();
  config.tts = { provider: "qwen3-tts-local", ref: "missing.wav", refText: "Reference transcript." };
  save();
  assert.match(run("bgm", "--duration", "1").stderr, /⚠ .*tts\.ref: no file missing\.wav/);
  assert.match(run("bgm", "--aspect", "9:16").stderr, /⚠ .*tts\.ref: no file missing\.wav/);
  assert.ok(existsSync(path("public", "music", "bgm.wav")));
  assert.ok(!existsSync(path("plan", "timings.9x16.json")));
  assert.ok(!existsSync(path("plan", "audio", "main-9x16.json")));
});

test("duration-only story BGM can use saved scene anchors without publishing a stale manifest", async (t) => {
  const { path, config, save, time, script, run } = fixture(t);
  save();
  await time();
  run("bgm", "--duration", "1");
  const manifest = path("plan", "audio", "main.json");
  const before = readFileSync(manifest, "utf8");
  config.music = { preset: "story", arc: [{ at: "hook", mood: "intro" }] };
  script.scenes[0].narration += "新旁白。";
  save();
  assert.match(run("bgm", "--duration", "2").stdout, /music: story, 2\.0s/);
  assert.match(run("bgm", "--duration", "2", "--aspect", "9:16").stderr, /alternate aspects reuse prepared music/);
  assert.equal(readFileSync(manifest, "utf8"), before);
  assert.ok(!existsSync(path("plan", "audio", "main-9x16.json")));
});

test("alternate BGM does not place music when a timed scene has no measured duration", async (t) => {
  const { path, save, time, run } = fixture(t);
  save();
  await time();
  run("bgm");
  run("bgm", "--aspect", "9:16");
  const manifest = path("plan", "audio", "main-9x16.json");
  const before = readFileSync(manifest, "utf8");
  const saved = path("plan", "timings.9x16.json");
  const incomplete = readJson(saved);
  delete incomplete.derivedFrom;
  delete incomplete.scenes.hook.duration;
  writeJson(saved, incomplete);
  assert.match(run("bgm", "--aspect", "9:16").stderr, /narration timings are incomplete; not placing music cues/);
  assert.equal(readFileSync(manifest, "utf8"), before);
});

test("alternate BGM uses the existing grid for a looping track and does not publish without a cache", async (t) => {
  const { path, config, save, time, run } = fixture(t);
  config.music = { file: "music/short.wav", credit: "Test tone" };
  save();
  await time();
  const manifest = path("plan", "audio", "main-9x16.json");
  const grid = path("public", "music", "short.wav.beats.json");
  writeWav(path("public", "music", "short.wav"), { samples: new Int16Array(16000), sampleRate: 8000, channels: 1 });
  writeJson(grid, { bpm: 120, beats: [0, 0.5, 1, 1.5], downbeats: [0], source: "detected" });
  run("bgm", "--aspect", "9:16");
  const before = readFileSync(manifest, "utf8");
  const cut = JSON.parse(before);
  const music = cut.tracks.find(({ role }) => role === "music");
  assert.ok(music.assets[0].samples < cut.totalSamples);
  assert.equal(music.placements[0].loop, true);
  assert.deepEqual(cut.beatGrid, {
    beatSamples: Array.from({ length: Math.floor(cut.totalSamples / 24000) + 1 }, (_, i) => i * 24000),
    downbeatSamples: Array.from({ length: Math.floor(cut.totalSamples / 96000) + 1 }, (_, i) => i * 96000),
  });
  rmSync(grid);
  assert.match(run("bgm", "--aspect", "9:16").stderr, /prepared track has no beat cache/);
  assert.equal(readFileSync(manifest, "utf8"), before);
  assert.ok(!existsSync(grid));
  config.music = { preset: "story" };
  save();
  run("music", "--duration", "1");
  assert.match(run("bgm", "--aspect", "9:16").stderr, /story score for this cut has not been rendered yet/);
  assert.equal(readFileSync(manifest, "utf8"), before);
});

test("directed BGM analyzes a provided file before compiling an alternate cut", async (t) => {
  const { path, config, save, time, run } = fixture(t, { fragmentMusic: { energy: 3 } });
  config.soundDirection = true;
  config.music = { file: "music/short.wav" };
  save();
  await time();
  writeWav(path("public", "music", "short.wav"), {
    samples: Int16Array.from({ length: 16000 }, (_, n) => Math.round(Math.sin(n * Math.PI * 0.11) * 8000)),
    sampleRate: 8000, channels: 1,
  });
  run("bgm");
  const { tracks } = readJson(path("plan", "audio", "main.json"));
  const [asset] = tracks.find(({ role }) => role === "music").assets;
  assert.ok(existsSync(path(`${asset.path}.beats.json`)));
  run("bgm", "--aspect", "9:16");
  const manifest = readJson(path("plan", "audio", "main-9x16.json"));
  assert.equal(manifest.tracks.find(({ role }) => role === "music").assets[0].sha256, asset.sha256);
});

test("directed BGM reports a missing explicit track or file instead of selecting another bed", async (t) => {
  const { path, config, save, time } = fixture(t, { fragmentMusic: { mood: "hopeful" } });
  config.soundDirection = true;
  for (const [music, error] of [
    [{ track: "missing-explicit-track" }, /unknown music track "missing-explicit-track"/],
    [{ file: "music/missing-explicit.wav" }, /music.file public\/music\/missing-explicit\.wav is missing/],
  ]) {
    config.music = music;
    save();
    await time();
    const result = spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), "bgm"], {
      cwd: path(), encoding: "utf8", env: { ...process.env, ONEVIDEO_MUSIC_CACHE: path("music-cache") },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, error);
    assert.equal(existsSync(path("plan", "music-selection.json")), false);
  }
});

test("alternate BGM accepts an AAC beat cache that reaches into decoded padding", async (t) => {
  const { path, config, save, time, run } = fixture(t);
  config.music = { file: "music/padded.m4a", credit: "Test tone" };
  save();
  await time();
  const source = path("public", "music", "source.wav");
  const file = path("public", "music", "padded.m4a");
  const decoded = path("decoded.wav");
  const duration = 120.01;
  writeWav(source, { samples: new Int16Array(Math.round(duration * 8000)), sampleRate: 8000, channels: 1 });
  await ffmpeg(["-i", source, "-ar", "44100", "-c:a", "aac", "-f", "mp4", file]);
  await ffmpeg(["-i", file, "-ar", "48000", "-c:a", "pcm_s16le", decoded]);
  const paddedEnd = readWav(decoded).samples.length / 48000;
  const lastBeat = (duration + paddedEnd) / 2;
  assert.ok(lastBeat > duration + 0.001);
  const beats = [...gridBeats(120, duration), lastBeat];
  writeJson(`${file}.beats.json`, { bpm: 120, beats, downbeats: [0], source: "detected" });
  run("bgm", "--aspect", "9:16");
  const cut = readJson(path("plan", "audio", "main-9x16.json"));
  const { samples } = cut.tracks.find(({ role }) => role === "music").assets[0];
  assert.ok(samples > cut.totalSamples);
  assert.ok(lastBeat * 48000 > samples + 48);
  assert.ok(cut.beatGrid.beatSamples.includes(48000));
});

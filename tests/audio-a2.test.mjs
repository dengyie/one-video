import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  statSync, utimesSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beatsFile } from "../cli/lib/audio/beats.mjs";
import { buildShadowMix } from "../cli/lib/audio/mix.mjs";
import { readFloatPcm } from "../cli/lib/audio/mix-compare.mjs";
import { readMixManifest, resolveMixTracks, sha256 } from "../cli/lib/audio/mix-inputs.mjs";
import { prepareMusic } from "../cli/lib/audio/music.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { loadProject, readJson, writeJson } from "../cli/lib/core/project.mjs";
import { entryPath, loadCatalog } from "../cli/lib/library/catalog.mjs";
import { fetchMusic, generateMusic, loadMusicCatalog, MUSIC_CATALOG, musicCacheStatus, musicReceipt,
  prepareCatalogMusic, validateMusicCatalog } from "../cli/lib/library/music.mjs";
import { recordAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { prepareSfx, sfxFile } from "../cli/lib/timeline/sfx.mjs";
import { musicVolumeProps } from "../shared/music-envelope.mjs";

const rate = 48000;
const voiceSrc = "audio/narration.wav";
const script = { scenes: [{ id: "narration", narration: "旁白不变。" }] };
const timings = { scenes: { narration: { file: voiceSrc, duration: 2,
  lines: [{ text: "旁白不变。", start: 0, end: 2 }] } } };
const hashFile = (path) => sha256(readFileSync(path));
const jsonHash = (data) => sha256(JSON.stringify(data));
const freeOnly = { mode: "draft", spendPolicy: "free-only" };
const deny = (operation) => () => assert.fail(`offline A2 attempted ${operation}`);

function offline(t) {
  const root = mkdtempSync(join(tmpdir(), "onevideo-audio-a2-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [key, dir] of Object.entries({ ONEVIDEO_MUSIC_CACHE: "cache", ONEVIDEO_LIBRARY_EXT: "external" })) {
    const previous = process.env[key];
    process.env[key] = join(root, dir);
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const socket = t.mock.method(Socket.prototype, "connect", deny("a socket connection"));
  t.after(() => assert.equal(socket.mock.callCount(), 0));
  return root;
}

function setup(root, source, { music = {}, sfx }) {
  writeJson(join(root, "onevideo.json"), {
    name: "audio-a2", title: "A2 fixed narration", pipeline: "data-explainer", style: "midnight-data",
    aspect: "16:9", fps: 30, soundDirection: false, beats: { snap: false },
    music: { volume: 0.24, duckTo: 0.08, ...music },
  });
  const project = loadProject(root);
  const storyboard = { scenes: [{ id: "narration", type: "title", props: { title: "Fixed cut" },
    duration: 4, sfx: [{ sound: sfx, at: 0.8, volume: 0.5 }] }] };
  writeJson(project.paths.script, script);
  writeJson(project.paths.storyboard, storyboard);
  writeJson(project.paths.timings, timings);
  mkdirSync(project.paths.audioDir, { recursive: true });
  copyFileSync(source, project.p("public", voiceSrc));
  const compile = (musicCatalog) => compileTimeline({ root, config: project.config, script, timings, storyboard, musicCatalog });
  return { project, storyboard, compile };
}

function expectCacheHit(files, prepare) {
  const old = new Date("2020-01-01T00:00:00Z");
  for (const file of files) utimesSync(file, old, old);
  const before = files.map(hashFile);
  return Promise.resolve(prepare()).then(() => {
    assert.deepEqual(files.map(hashFile), before);
    assert.deepEqual(files.map((file) => statSync(file).mtimeMs), files.map(() => +old));
  });
}

function proceduralMusic(project) {
  return prepareMusic(project, { duration: 4 }, {});
}

test("A2 compares bundled, AI-fixture and procedural beds and cues on one narration cut", async (t) => {
  const root = offline(t);
  const source = join(root, "narration.wav");
  writeWav(source, { sampleRate: rate, channels: 1, samples: Int16Array.from({ length: 2 * rate },
    (_, i) => i % 160 < 80 ? 3600 : -3600) });
  const rawAi = join(root, "musicgen-fixture.wav");
  writeWav(rawAi, { sampleRate: rate, channels: 1, samples: Int16Array.from({ length: 4 * rate },
    (_, i) => (i % 144 < 72 ? 1 : -1) * (4800 - Math.floor(i % 24000 / 5))) });

  const free = loadMusicCatalog().entries.find(({ id }) => id === "incompetech-stoic-morning");
  const { bundled_file: bundle, license_url: _licenseUrl, ...base } = free;
  const ai = { ...base, id: "a2-musicgen-fixture", title: "A2 generated fixture", artist: "A2 test",
    source: "MusicGen fixture", source_url: "https://example.invalid/a2-musicgen-fixture",
    attribution: "A2 MusicGen fixture · offline reuse only", license: "AI-GENERATED", commercial_ok: false,
    redistributable: false, sha256: hashFile(rawAi), bpm: 120, audio: { ...free.audio, duration: 4 },
    generation: { model: "facebook/musicgen-small", revision: "a".repeat(40), runtime: "cpu-fixture",
      weights_license: "CC-BY-NC-4.0", weights_license_url: "https://creativecommons.org/licenses/by-nc/4.0/",
      prompt: "Soft documentary underscore", seed: 42, params: { max_new_tokens: 100, do_sample: true,
        guidance_scale: 2.5, temperature: 1, top_k: 250, top_p: 1 } } };
  const catalog = validateMusicCatalog({ version: 1, entries: [free, ai] });
  assert.equal(hashFile(join(dirname(MUSIC_CATALOG), "bundled", bundle)), free.sha256);
  for (const flag of ["commercial_ok", "redistributable"]) {
    assert.throws(() => validateMusicCatalog({ ...catalog, entries: [free, { ...ai, [flag]: true }] }), /invalid music catalog/);
  }
  const nc = loadMusicCatalog().entries.find((entry) => entry.license === "CC-BY-NC-4.0" && entry.download_url);
  assert.throws(() => validateMusicCatalog({ ...catalog, entries: [{ ...nc, commercial_ok: true }] }), /commercial_ok contradicts/);
  await assert.rejects(fetchMusic(nc, { context: freeOnly, fetchBytes: deny("a catalog download") }), /unknown cost is blocked in draft/);
  await assert.rejects(fetchMusic(ai, { context: freeOnly }), /is not cached; run: onevideo lib generate a2-musicgen-fixture/);
  const cached = await generateMusic(ai, { source: rawAi, generate: deny("MusicGen inference") });
  assert.equal(hashFile(cached.source), ai.sha256);
  assert.equal(musicCacheStatus(ai), "ok");
  assert.equal((await fetchMusic(ai, { context: freeOnly })).file, cached.file);
  appendFileSync(cached.source, "changed");
  await assert.rejects(fetchMusic(ai, { context: freeOnly }), /MusicGen original SHA-256 mismatch/);
  copyFileSync(rawAi, cached.source);

  const sfxCatalog = loadCatalog();
  const effect = (id) => sfxCatalog.entries.find((entry) => entry.id === id);
  const reports = [];
  for (const [route, entry, cueId] of [["library", free, "click-01"], ["ai", ai, "shutter-09"], ["procedural", null, "synth:tick"]]) {
    const { project, storyboard, compile } = setup(join(root, route), source, {
      music: entry ? { track: entry.id } : { preset: "ambient", seed: 7 }, sfx: cueId,
    });
    const prepMusic = () => entry ? prepareCatalogMusic(project, { catalog, context: freeOnly,
      fetchBytes: deny("a catalog download") }) : proceduralMusic(project);
    const plan = { storyboard };
    await prepMusic();
    const pre = compile(catalog);
    assert.deepEqual(pre.errors, [`sfx "${cueId}" missing: public/${sfxFile(cueId)}; run: onevideo sfx`]);
    const prepSfx = () => prepareSfx(project, {}, { plan, timeline: pre.timeline });
    prepSfx();
    const { timeline, errors } = compile(catalog);
    assert.deepEqual(errors, []);

    const lockPath = project.p("plan", "sfx-lock.json");
    const lock = readJson(lockPath);
    const bgm = project.p("public", timeline.music.src);
    const cue = project.p("public", timeline.sfx[0].src);
    const beatSidecar = beatsFile(bgm);
    const sfx = effect(cueId);
    assert.deepEqual(lock.sounds[cueId], { kind: sfx ? "catalog" : "synth", id: cueId, sha256: hashFile(cue) });
    if (entry) {
      const receipt = readJson(musicReceipt(bgm));
      assert.equal(receipt.sourceSha256, entry.sha256);
      assert.equal(receipt.audioSha256, hashFile(bgm));
      assert.equal(receipt.beatsSha256, hashFile(beatSidecar));
      await expectCacheHit([bgm, beatSidecar, musicReceipt(bgm)], prepMusic);
      appendFileSync(bgm, "tampered");
      const failed = compile(catalog);
      assert.ok(failed.errors.some((error) => error.includes(`music track "${entry.id}" is not prepared or failed hash verification`)));
      assert.equal(failed.timeline?.music ?? null, null);
      await prepMusic();
      assert.equal(hashFile(bgm), receipt.audioSha256);
    } else {
      assert.deepEqual(readJson(beatSidecar).synthesis, { preset: "ambient", seed: 7 });
      assert.equal(readJson(beatSidecar).source, "synth:ambient");
      const before = [bgm, beatSidecar].map(hashFile);
      rmSync(bgm);
      await prepMusic();
      assert.deepEqual([bgm, beatSidecar].map(hashFile), before);
    }
    await expectCacheHit([cue, lockPath], prepSfx);
    appendFileSync(cue, "tampered");
    prepSfx();
    assert.equal(hashFile(cue), lock.sounds[cueId].sha256);

    const ref = await recordAudioManifest(project, timeline);
    assert.equal(ref?.path, "plan/audio/main.json");
    const { manifest, digest } = readMixManifest(project, project.p(ref.path), "main", null, { musicEntry: entry });
    assert.equal(digest, ref.sha256);
    const [voiceTrack, musicTrack, sfxTrack] = manifest.tracks;
    assert.deepEqual(manifest.tracks.map(({ role }) => role), ["voice", "music", "sfx"]);
    const voice = voiceTrack.assets[0], music = musicTrack.assets[0], fx = sfxTrack.assets[0];
    for (const asset of [voice, music, fx]) assert.equal(asset.sha256, hashFile(project.p(asset.path)));
    assert.equal(voice.sha256, hashFile(source));
    assert.deepEqual(manifest.fallbacks, []);
    assert.equal(manifest.beatGridHash, jsonHash({ beats: manifest.beatGrid.beatSamples, downbeats: manifest.beatGrid.downbeatSamples }));
    assert.equal(sfxTrack.placements[0].requestedSound, cueId);
    assert.equal(sfxTrack.placements[0].startSample, 38400);
    if (entry) {
      assert.equal(music.license, entry.license);
      assert.ok(music.credit.includes(entry.attribution));
      assert.deepEqual(music.provenance, {
        kind: "catalog-match", catalogId: entry.id, sourceUrl: entry.source_url, sourceSha256: entry.sha256,
        commercialOk: route === "library", redistributable: route === "library",
        ...(route === "library" ? { licenseUrl: free.license_url } : { provider: "musicgen", model: ai.generation.model,
          revision: ai.generation.revision, weightsLicense: ai.generation.weights_license,
          weightsLicenseUrl: ai.generation.weights_license_url }),
      });
    } else {
      assert.deepEqual(music.provenance, { kind: "unknown", configuredProvider: "procedural", configuredPreset: "ambient" });
      assert.equal(music.credit, "OneVideo 程序化合成");
      assert.equal(music.license, undefined);
    }
    if (sfx) {
      assert.deepEqual(fx.provenance, { kind: "catalog-match", catalogId: cueId });
      assert.equal(fx.sha256, sfx.sha256);
      assert.equal(fx.license, route === "library" ? "CC0" : "CC BY-NC-SA 4.0");
      assert.equal(fx.credit, sfx.provenance.attribution);
      assert.equal(sfx.provenance.commercial_ok, route === "library");
      if (route === "ai") assert.equal(sfx.provenance.generation.method, "ai");
    } else {
      assert.deepEqual(fx.provenance, { kind: "unknown" });
      assert.equal(fx.license, undefined);
    }

    const { volume } = musicVolumeProps(timeline.fps, timeline.duration, timeline.music, timeline.narration);
    const envelope = Array.from({ length: manifest.totalFrames }, (_, frame) => volume(frame));
    assert.equal(Math.max(...envelope), 0.24);
    assert.ok(envelope.includes(0.08));
    assert.equal(envelope[0], 0);

    const output = project.p("out", "mix");
    await buildShadowMix({ root: project.root, output, manifest, digest });
    const pcm = Object.fromEntries(["voice", "music", "sfx", "master"].map((name) => {
      const samples = readFloatPcm(join(output, `${name}.wav`));
      assert.equal(samples.length, 2 * manifest.totalSamples);
      assert.ok(samples.some((sample) => sample !== 0));
      return [name, sha256(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))];
    }));
    appendFileSync(cue, "tampered");
    assert.throws(() => resolveMixTracks(project.root, manifest), /SHA-256 changed/);
    rmSync(cue);
    assert.throws(() => resolveMixTracks(project.root, manifest), /missing or inaccessible source/);
    prepSfx();
    assert.equal(hashFile(cue), fx.sha256);
    reports.push({ route, narration: voice.sha256, speech: manifest.speechWindows, voicePlacements: voiceTrack.placements,
      frames: manifest.totalFrames, cut: digest, bgm: music.sha256, sfx: fx.sha256, beats: hashFile(beatSidecar),
      grid: manifest.beatGridHash, envelope: jsonHash(envelope), pcm });
  }
  const [first, ...rest] = reports;
  for (const row of rest) {
    for (const field of ["narration", "speech", "voicePlacements", "frames", "envelope"]) assert.deepEqual(row[field], first[field]);
    assert.equal(row.pcm.voice, first.pcm.voice);
  }
  for (const field of ["cut", "bgm", "sfx", "beats", "grid"]) assert.equal(new Set(reports.map((row) => row[field])).size, 3);
  for (const stem of ["music", "sfx", "master"]) assert.equal(new Set(reports.map(({ pcm }) => pcm[stem])).size, 3);
  for (const row of reports) t.diagnostic(JSON.stringify(row));
});

test("A2 missing or tampered exact external SFX does not silently switch source", (t) => {
  const root = offline(t);
  const source = join(root, "narration.wav");
  writeWav(source, { channels: 1, sampleRate: rate, samples: new Int16Array(rate * 2) });
  const external = loadCatalog().entries.find(({ id }) => id === "click-05");
  assert.equal(external.store, "ext");
  assert.equal(external.provenance.redistributable, false);
  const { project, storyboard, compile } = setup(join(root, "fixture"), source, {
    music: { enabled: false }, sfx: external.id,
  });
  const { timeline, errors } = compile();
  assert.deepEqual(errors, ["sfx \"click-05\" missing: public/sfx/click-05.wav; run: onevideo sfx"]);
  const prepare = () => prepareSfx(project, {}, { plan: { storyboard }, timeline });
  const lockPath = project.p("plan", "sfx-lock.json");
  const wav = project.p("public", timeline.sfx[0].src);
  assert.throws(prepare, /click-05.*external file.*missing/);
  const file = entryPath(external);
  mkdirSync(dirname(file), { recursive: true });
  copyFileSync(source, file);
  assert.throws(prepare, /click-05.*does not match its catalog hash/);
  assert.equal(existsSync(lockPath), false);
  assert.equal(existsSync(wav), false);
});

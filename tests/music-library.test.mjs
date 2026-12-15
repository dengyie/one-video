import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { musicBytesHash, musicHash } from "../cli/lib/audio/music-ingest.mjs";
import { readMixManifest, sha256 } from "../cli/lib/audio/mix-inputs.mjs";
import { beatsFile } from "../cli/lib/audio/beats.mjs";
import { encodeWav } from "../cli/lib/audio/wav.mjs";
import { ONEVIDEO_ROOT, readJson, writeJson } from "../cli/lib/core/project.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { fetchMusic, generateMusic, importMusic, loadMusicCatalog, mergeMusicCatalog, musicCacheStatus, prepareCatalogMusic, searchMusic, selectedMusicEntry, validateMusicCatalog, workerMusicEnv } from "../cli/lib/library/music.mjs";
import { collectAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { example } from "./helpers.mjs";

const listing = {
  id: "fixture-pulse", title: "Fixture Pulse", artist: "Fixture Artist", source: "Fixture",
  source_url: "https://example.invalid/pulse", download_url: "https://example.invalid/pulse.wav",
  license: "CC-BY-NC-4.0", license_url: "https://creativecommons.org/licenses/by-nc/4.0/",
  attribution: "Fixture Pulse · Fixture Artist · CC BY-NC 4.0",
  commercial_ok: false, redistributable: true, key: null, mood: ["tech", "focused"],
  energy: 3, genre: "Electronic", instrumentation: ["synth"], vocals: false,
  sections: [{ name: "intro", start: 0, end: 0.5 }], loop_points: null,
};

test("music catalog validates the checked-in inventory, NC flags and project source exclusivity", () => {
  const catalog = loadMusicCatalog();
  assert.ok(catalog.entries.some((e) => e.license.startsWith("CC-BY-NC")));
  assert.deepEqual(validateNamed("music-catalog", catalog), []);
  const bad = structuredClone(catalog.entries.find((e) => e.license.startsWith("CC-BY-NC")));
  bad.commercial_ok = true;
  assert.throws(() => validateMusicCatalog({ version: 1, entries: [bad] }), /commercial_ok contradicts/);
  const base = { name: "fixture", title: "Fixture", pipeline: "graphics", style: "vector-flow", aspect: "16:9" };
  assert.deepEqual(validateNamed("project", { ...base, music: { track: "fixture-pulse" } }), []);
  assert.match(validateNamed("project", { ...base, music: { file: "music/test.wav", track: "fixture-pulse" } }).join(), /music/);
  assert.match(validateNamed("project", { ...base, music: { track: "../test" } }).join(), /music\.track/);
});

test("late music catalog writes merge only their own entries", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-music-catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "catalog.json");
  const entry = loadMusicCatalog().entries.find((item) => item.generation);
  await mergeMusicCatalog([entry], { path });
  const first = { ...entry, id: "first-local" }, second = { ...entry, id: "second-local" };
  await Promise.all([mergeMusicCatalog([first], { path }), mergeMusicCatalog([second], { path })]);
  assert.deepEqual(readJson(path).entries.map(({ id }) => id).sort(), [entry.id, first.id, second.id].sort());
});

test("bundled library sources are hash-verified and bypass downloads", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-bundled-music-"));
  const oldCache = process.env.ONEVIDEO_MUSIC_CACHE;
  process.env.ONEVIDEO_MUSIC_CACHE = dir;
  t.after(() => {
    if (oldCache === undefined) delete process.env.ONEVIDEO_MUSIC_CACHE;
    else process.env.ONEVIDEO_MUSIC_CACHE = oldCache;
    rmSync(dir, { recursive: true, force: true });
  });
  const entry = loadMusicCatalog().entries.find((e) => e.id === "incompetech-stoic-morning");
  const opts = { fetchBytes: () => assert.fail("bundled source should not download") };
  await assert.rejects(fetchMusic({ ...entry, sha256: "0".repeat(64) }, opts), /bundled music SHA-256/);
  await assert.rejects(fetchMusic({ ...entry, bundled_file: "../stoic-morning.mp3" }, opts), /invalid bundled music source/);
  await assert.rejects(fetchMusic({ ...entry, bundled_file: "missing-fixture.mp3" }, opts), /bundled music file missing/);
  const prepared = await fetchMusic(entry, opts);
  assert.equal(prepared.sourceSha256, entry.sha256);
  assert.ok(Math.abs(prepared.audio.duration - entry.audio.duration) < 0.03);
});

test("MusicGen PCM16 keeps headroom in v2 and preserves byte-exact encoding in v1", {
  skip: !process.env.ONEVIDEO_MUSICGEN_PYTHON && "set ONEVIDEO_MUSICGEN_PYTHON to a Python interpreter with NumPy",
}, () => {
  execFileSync(process.env.ONEVIDEO_MUSICGEN_PYTHON, ["-B", "-c", [
    "import sys, numpy as np",
    "sys.path.insert(0, 'cli/py')",
    "from musicgen import LEGACY_RUNTIME, RUNTIME, encode_pcm16",
    "assert encode_pcm16(np.array([0, 0.25, -0.25], dtype=np.float32), RUNTIME).tolist() == [0, 8192, -8192]",
    "samples = np.array([-2, 1, 2], dtype=np.float32)",
    "hot = encode_pcm16(samples, RUNTIME)",
    "assert hot.tolist() == [-29205, 14602, 29205], hot",
    "assert encode_pcm16(samples, LEGACY_RUNTIME).tobytes().hex() == '0080ff7fff7f'",
  ].join("\n")], { cwd: ONEVIDEO_ROOT });
});

test("music import checks raw hashes, normalizes, detects beats, and records the selected catalog license", async (t) => {
  const parent = mkdtempSync(join(tmpdir(), "ov-music-cache-"));
  const env = process.env.ONEVIDEO_MUSIC_CACHE;
  process.env.ONEVIDEO_MUSIC_CACHE = relative(ONEVIDEO_ROOT, parent);
  t.after(() => {
    if (env === undefined) delete process.env.ONEVIDEO_MUSIC_CACHE;
    else process.env.ONEVIDEO_MUSIC_CACHE = env;
    rmSync(parent, { recursive: true, force: true });
  });
  const sampleRate = 8000;
  const samples = Int16Array.from({ length: 4 * sampleRate }, (_, i) =>
    Math.round(1000 * Math.sin(2 * Math.PI * 440 * i / sampleRate) * Math.exp(-12 * (i % (sampleRate / 2)) / sampleRate)));
  const bytes = encodeWav({ sampleRate, samples, channels: 1 });
  const fetchBytes = async (url, opts) => {
    assert.equal(url, listing.download_url);
    assert.equal(opts.httpsOnly, true);
    return bytes;
  };
  const { catalog, results } = await importMusic([listing, { ...listing, id: "bad-hash", sha256: "f".repeat(64) },
    { ...listing, id: "bad-url", download_url: "http://example.invalid/pulse.wav" }],
    { catalog: { version: 1, entries: [] }, fetchBytes });
  assert.match(results[1].error, /SHA-256/);
  assert.match(results[2].error, /must be HTTPS/);
  const unsupported = await importMusic([{ ...listing, id: "not-audio" }], {
    catalog: { version: 1, entries: [] },
    fetchBytes: async () => Buffer.from("1\n00:00:00,000 --> 00:00:01,000\nSubtitle\n"),
  });
  assert.match(unsupported.results[0].error, /not on whitelist/);
  const [entry] = catalog.entries;
  assert.equal(entry.sha256, musicBytesHash(bytes));
  assert.ok(Math.abs(entry.audio.lufs + 20) < 0.5, JSON.stringify(entry.audio));
  assert.ok(entry.audio.source_lufs < -30);
  assert.ok(entry.audio.true_peak_dbtp <= -1.5);
  assert.equal(musicCacheStatus(entry), "ok");
  assert.equal(execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { musicCacheStatus } from ${JSON.stringify(new URL("../cli/lib/library/music.mjs", import.meta.url).href)};
    console.log(musicCacheStatus(${JSON.stringify(entry)}));
  `], { cwd: join(ONEVIDEO_ROOT, "template"), encoding: "utf8" }).trim(), "ok");
  assert.deepEqual(searchMusic("tech synth", catalog), [entry]);
  const noNetwork = async () => { throw Error("unexpected download"); };
  const cached = await fetchMusic(entry, { fetchBytes: noNetwork });
  const grid = readJson(beatsFile(cached.file));
  assert.equal(grid.bpm, entry.bpm);
  assert.ok(grid.beats.length > 1);
  const caf = join(parent, "fixture.caf");
  execFileSync("ffmpeg", ["-v", "error", "-i", cached.file, caf]);
  const cafBytes = readFileSync(caf);
  const importedCaf = await importMusic([{ ...listing, id: "fixture-caf", download_url: "https://example.invalid/pulse.caf" }],
    { catalog, fetchBytes: async () => cafBytes });
  assert.equal(importedCaf.results[0].status, "added", importedCaf.results[0].error);
  assert.equal(importedCaf.results[0].entry.sha256, musicBytesHash(cafBytes));
  assert.equal(importedCaf.results[0].entry.audio.sample_rate, 48000);

  const fixture = example();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const p = (...parts) => join(fixture.root, ...parts);
  const config = { ...fixture.config, music: { track: entry.id, offset: "auto" } };
  const workerEnv = workerMusicEnv(config, catalog);
  assert.throws(() => selectedMusicEntry(config.music, undefined, workerEnv), /unknown music track/);
  assert.deepEqual(selectedMusicEntry(config.music, undefined, { ...workerEnv, ONEVIDEO_ON_WORKER: "1" }), entry);
  const second = importedCaf.results[0].entry;
  const workerProject = join(parent, "worker-project");
  writeJson(join(workerProject, "plan", "blueprint.json"), { musicArc: { mode: "sectioned", sections:
    [entry.id, "music/local.wav", second.id, entry.id].map((track) => ({ track })) } });
  const sectionEnv = { ONEVIDEO_ON_WORKER: "1", ...workerMusicEnv({ ...config, music: {} }, importedCaf.catalog, workerProject) };
  assert.throws(() => selectedMusicEntry({ track: second.id }), /unknown music track/);
  assert.deepEqual(selectedMusicEntry({ track: entry.id }, undefined, sectionEnv), entry);
  assert.deepEqual(selectedMusicEntry({ track: second.id }, undefined, sectionEnv), second);
  const project = { root: fixture.root, p, config, paths: { timeline: p("plan", "timeline.json") } };
  const compile = () => compileTimeline({ ...fixture, config, assets: fixture.fetchedAssets, musicCatalog: catalog });
  await assert.rejects(prepareCatalogMusic({ ...project, config: { ...config, music: { track: "unknown" } } }, { catalog }), /unknown music track/);
  const badCatalog = { ...catalog, entries: [{ ...entry, sha256: "f".repeat(64) }] };
  const procedural = p("public", "music", "bgm.wav");
  const fallbackBefore = readFileSync(procedural);
  await assert.rejects(prepareCatalogMusic(project, { catalog: badCatalog, fetchBytes }), /download SHA-256 does not match/);
  assert.ok(!existsSync(p("public", "music", "catalog", `${entry.id}.wav`)));
  assert.deepEqual(readFileSync(procedural), fallbackBefore);
  assert.ok(compile().errors.some((error) => /not prepared/.test(error)));
  await prepareCatalogMusic(project, { catalog, fetchBytes: noNetwork });
  const { timeline } = compile();
  assert.equal(timeline.music.src, "music/catalog/fixture-pulse.wav");
  assert.match(timeline.music.credit, /loudness adjusted/);
  assert.ok(timeline.music.credit.includes(entry.source_url));
  const atOffset = (offset, musicCatalog = catalog) => compileTimeline({ ...fixture, config: { ...config, music: { ...config.music, offset } },
    assets: fixture.fetchedAssets, musicCatalog });
  assert.ok(!atOffset(entry.audio.duration - 1 / config.fps).errors.some((error) => /music\.offset/.test(error)));
  assert.ok(atOffset(entry.audio.duration - 0.01).errors.some((error) => /music\.offset .* beyond the end/.test(error)));
  const loopCatalog = { ...catalog, entries: [{ ...entry, loop_points: { start: 1, end: 3 } }] };
  assert.equal(atOffset(3.5, loopCatalog).timeline.music.offset, 1);
  assert.ok(!atOffset(3.5, loopCatalog).errors.some((error) => /music\.offset/.test(error)));
  assert.ok(atOffset(entry.audio.duration - 0.01, loopCatalog).errors.some((error) => /music\.offset .* beyond the end/.test(error)));
  const manifest = await collectAudioManifest(project, timeline);
  assert.deepEqual(validateNamed("audio-manifest", manifest), []);
  const [asset] = manifest.tracks.find((track) => track.role === "music").assets;
  assert.equal(asset.sha256, musicHash(cached.file));
  assert.equal(asset.license, "CC-BY-NC-4.0");
  assert.deepEqual(asset.provenance, { kind: "catalog-match", catalogId: entry.id, sourceUrl: entry.source_url,
    sourceSha256: entry.sha256, licenseUrl: entry.license_url, commercialOk: false, redistributable: true });
  appendFileSync(p("public", timeline.music.src), "\n");
  assert.ok(compile().errors.some((error) => /failed hash verification/.test(error)));
  appendFileSync(beatsFile(cached.file), "\n");
  assert.equal(musicCacheStatus(entry), "mismatch");
  const bin = join(parent, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { normalizeMusicFile } from ${JSON.stringify(new URL("../cli/lib/audio/music-ingest.mjs", import.meta.url).href)};
    console.log(JSON.stringify(await normalizeMusicFile(...process.argv.slice(1))));
  `, cached.file, join(parent, "bundled.wav")], { env: { ...process.env, PATH: bin }, encoding: "utf8" });
  assert.equal(JSON.parse(stdout).sample_rate, 48000);
});

test("MusicGen verifies canonical bytes and only registers mismatches under a separate local ID", async (t) => {
  const parent = mkdtempSync(join(tmpdir(), "ov-musicgen-cache-"));
  const env = process.env.ONEVIDEO_MUSIC_CACHE;
  process.env.ONEVIDEO_MUSIC_CACHE = parent;
  t.after(() => {
    if (env === undefined) delete process.env.ONEVIDEO_MUSIC_CACHE;
    else process.env.ONEVIDEO_MUSIC_CACHE = env;
    rmSync(parent, { recursive: true, force: true });
  });
  const { download_url, license_url, ...metadata } = listing;
  const beat = (frequency) => encodeWav({ sampleRate: 8000, channels: 1, samples: Int16Array.from(
    { length: 16000 }, (_, i) => Math.round(2000 * Math.sin(i * frequency) * Math.exp(-i % 4000 / 500))) });
  const canonical = beat(0.3), alternate = beat(0.4);
  const entry = { ...metadata, id: "musicgen-fixture", license: "AI-GENERATED", redistributable: false,
    sha256: musicBytesHash(canonical), bpm: 120, audio: { duration: 2, sample_rate: 48000, channels: 2, lufs: -20,
      true_peak_dbtp: -2, source_lufs: -25, source_true_peak_dbtp: -7 },
    generation: { model: "facebook/musicgen-small", revision: "a".repeat(40),
      weights_license: "CC-BY-NC-4.0", weights_license_url: license_url, runtime: "cpu-fixture",
      prompt: "Soft documentary underscore", seed: 42, params: { max_new_tokens: 100, do_sample: true,
        guidance_scale: 2.5, temperature: 1, top_k: 250, top_p: 1 } } };
  const catalog = { version: 1, entries: [entry] };
  assert.deepEqual(validateMusicCatalog(catalog), catalog);
  assert.throws(() => validateMusicCatalog({ ...catalog, entries: [{ ...entry, download_url }] }), /invalid music catalog/);
  assert.throws(() => validateMusicCatalog({ ...catalog, entries: [{ ...entry, commercial_ok: true }] }), /invalid music catalog/);
  assert.deepEqual(searchMusic("musicgen documentary", catalog), [entry]);
  await assert.rejects(fetchMusic(entry), /onevideo lib generate musicgen-fixture/);
  const generate = ({ id }, dir) => writeFileSync(join(dir, `${id}.wav`), alternate);
  await assert.rejects(generateMusic(entry, { generate }), /SHA-256 mismatch/);
  assert.equal(musicCacheStatus(entry), "not fetched");
  const { variant } = await generateMusic(entry, { generate, acceptVariant: true });
  assert.match(variant.id, /^musicgen-fixture-local-/);
  assert.equal(variant.sha256, musicBytesHash(alternate));
  assert.equal(musicCacheStatus(variant), "ok");
  assert.equal(musicCacheStatus(entry), "not fetched");
  const source = join(parent, "original.wav");
  writeFileSync(source, canonical);
  await assert.rejects(generateMusic(entry, { source: join(parent, "missing.wav") }), /ENOENT/);
  const cached = await generateMusic(entry, { generate: ({ id }, dir) => writeFileSync(join(dir, `${id}.wav`), canonical) });
  assert.equal(cached.sourceSha256, entry.sha256);
  assert.equal(musicHash(cached.source), entry.sha256);
  assert.equal(musicCacheStatus(entry), "ok");
  assert.equal((await fetchMusic(entry)).file, cached.file);
  const freeOnly = { context: { mode: "draft", spendPolicy: "free-only" } };
  assert.equal((await fetchMusic(entry, { ...freeOnly, force: true })).file, cached.file);
  appendFileSync(cached.source, "changed");
  assert.equal(musicCacheStatus(entry), "mismatch");
  await assert.rejects(fetchMusic(entry), /MusicGen original SHA-256 mismatch/);
  await generateMusic(entry, { source });
  assert.equal(musicCacheStatus(entry), "ok");
  rmSync(cached.source);
  assert.equal(musicCacheStatus(entry), "ok (original missing)");
  assert.equal((await fetchMusic(entry)).file, cached.file);
  appendFileSync(beatsFile(cached.file), "\n");
  assert.equal(musicCacheStatus(entry), "mismatch");
  await assert.rejects(fetchMusic(entry), /onevideo lib generate musicgen-fixture/);
  await generateMusic(entry, { source });
  assert.equal(musicCacheStatus(entry), "ok");
  const fixture = example();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const config = { ...fixture.config, music: { track: entry.id } };
  const p = (...parts) => join(fixture.root, ...parts);
  const project = { root: fixture.root, p, config, paths: { timeline: p("plan", "timeline.json") } };
  await prepareCatalogMusic(project, { catalog });
  const { timeline } = compileTimeline({ ...fixture, config, assets: fixture.fetchedAssets, musicCatalog: catalog });
  const manifest = await collectAudioManifest(project, timeline);
  assert.deepEqual(validateNamed("audio-manifest", manifest), []);
  const [asset] = manifest.tracks.find((track) => track.role === "music").assets;
  assert.equal(asset.provenance.model, entry.generation.model);
  assert.equal(asset.provenance.weightsLicense, entry.generation.weights_license);
  assert.equal(asset.provenance.licenseUrl, undefined);

  const loopCatalog = { ...catalog, entries: [{ ...entry, loop_points: { start: 0.5, end: 1.5 } }] };
  const loopCut = compileTimeline({ root: fixture.root, config, musicCatalog: loopCatalog,
    script: { scenes: [{ id: "open" }, { id: "late" }] },
    storyboard: { scenes: [
      { id: "open", type: "title", duration: 3, props: { title: "Open" } },
      { id: "late", type: "title", duration: 2, props: { title: "Late" },
        shots: [{ at: 0 }, { at: { beat: 1 }, zoom: 1.1 }] },
    ] } });
  assert.deepEqual(loopCut.errors, []);
  assert.equal(loopCut.timeline.music.offset, 0.5);
  assert.equal(loopCut.timeline.music.trimAfter, 1.5);
  const firstPass = readJson(beatsFile(cached.file)).beats.filter((beat) => beat >= 0.5 && beat < 1.5);
  assert.ok(firstPass.length > 0);
  for (const beat of firstPass) assert.ok(loopCut.timeline.beats.includes(Math.round((3 + beat - 0.5) * 1000) / 1000));
  project.paths.config = p("onevideo.json");
  writeJson(project.paths.config, config);
  const loopManifest = await collectAudioManifest(project, loopCut.timeline);
  const [placement] = loopManifest.tracks.find((track) => track.role === "music").placements;
  assert.equal(placement.sourceInSample, 24000);
  assert.equal(placement.sourceOutSample, 72000);
  assert.deepEqual(loopManifest.beatGrid.beatSamples, loopCut.timeline.beats.map((beat) => Math.round(beat * 48000)));
  assert.deepEqual(validateNamed("audio-manifest", loopManifest), []);
  const file = p("plan", "audio", "main.json");
  writeJson(file, loopManifest);
  const [loopEntry] = loopCatalog.entries;
  assert.deepEqual(readMixManifest(project, file, "main", null, { musicEntry: loopEntry }).manifest, loopManifest);
  const reimported = { ...loopEntry, loop_points: { start: 0.5, end: 1.75 } };
  assert.throws(() => readMixManifest(project, file, "main", null, { musicEntry: reimported }), /audio manifest is stale/);
  for (const inputHashes of [loopManifest.inputHashes, { ...loopManifest.inputHashes, musicLoop: undefined }]) {
    writeJson(file, { ...loopManifest, inputHashes });
    const snapshot = { sha256: sha256(readFileSync(file)) };
    const { manifest: archived } = readMixManifest(project, file, "main", snapshot, { requireFresh: true, musicEntry: reimported });
    assert.equal(archived.tracks.find(({ role }) => role === "music").placements[0].sourceOutSample, 72000);
  }
});

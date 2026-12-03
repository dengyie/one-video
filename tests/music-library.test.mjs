import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { musicBytesHash, musicHash } from "../cli/lib/audio/music-ingest.mjs";
import { beatsFile } from "../cli/lib/audio/beats.mjs";
import { encodeWav } from "../cli/lib/audio/wav.mjs";
import { ONEVIDEO_ROOT, readJson } from "../cli/lib/core/project.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { fetchMusic, importMusic, loadMusicCatalog, musicCacheStatus, prepareCatalogMusic, searchMusic, selectedMusicEntry, validateMusicCatalog, workerMusicEnv } from "../cli/lib/library/music.mjs";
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
  const project = { root: fixture.root, p, config, paths: { timeline: p("plan", "timeline.json") } };
  const compile = () => compileTimeline({ ...fixture, config, assets: fixture.fetchedAssets, musicCatalog: catalog });
  await assert.rejects(prepareCatalogMusic({ ...project, config: { ...config, music: { track: "unknown" } } }, { catalog }), /unknown music track/);
  assert.ok(compile().errors.some((error) => /not prepared/.test(error)));
  await prepareCatalogMusic(project, { catalog, fetchBytes: noNetwork });
  const { timeline } = compile();
  assert.equal(timeline.music.src, "music/catalog/fixture-pulse.wav");
  assert.match(timeline.music.credit, /loudness adjusted/);
  assert.ok(timeline.music.credit.includes(entry.source_url));
  const atOffset = (offset) => compileTimeline({ ...fixture, config: { ...config, music: { ...config.music, offset } },
    assets: fixture.fetchedAssets, musicCatalog: catalog });
  assert.ok(!atOffset(entry.audio.duration - 1 / config.fps).errors.some((error) => /music\.offset/.test(error)));
  assert.ok(atOffset(entry.audio.duration - 0.01).errors.some((error) => /music\.offset .* beyond the end/.test(error)));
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

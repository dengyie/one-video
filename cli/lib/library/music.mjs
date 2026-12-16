import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { beatsFile, ensureBeats } from "../audio/beats.mjs";
import { MUSIC_INGEST_VERSION, catalogMusicSrc, musicBytesHash, musicHash, normalizeMusicFile } from "../audio/music-ingest.mjs";
import { run } from "../core/ffmpeg.mjs";
import { BLUEPRINT, sectionMusicConfig } from "../core/fragment-inputs.mjs";
import { download, pool } from "../core/http.mjs";
import { ONEVIDEO_ROOT, UserError, readJson, writeJson } from "../core/project.mjs";
import { requireFreeRoute } from "../core/production.mjs";
import { validateNamed } from "../core/schema.mjs";

export const MUSIC_CATALOG = join(ONEVIDEO_ROOT, "library", "music", "catalog.json");
const BUNDLED_MUSIC = join(dirname(MUSIC_CATALOG), "bundled");
const cacheRoot = () => resolve(ONEVIDEO_ROOT,
  process.env.ONEVIDEO_MUSIC_CACHE || join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "onevideo", "music"));
const empty = { version: 1, entries: [] };
export const musicReceipt = (file) => `${file}.music.json`;

export function validateMusicCatalog(catalog) {
  const [issue] = validateNamed("music-catalog", catalog);
  if (issue) throw new UserError(`invalid music catalog: ${issue}`);
  const ids = new Set();
  for (const entry of catalog.entries) {
    if (ids.has(entry.id)) throw new UserError(`duplicate music track id: ${entry.id}`);
    ids.add(entry.id);
    if (!entry.generation && entry.commercial_ok !== !entry.license.includes("-NC-")) {
      throw new UserError(`music track "${entry.id}": commercial_ok contradicts ${entry.license}`);
    }
    if ([...entry.sections, ...(entry.loop_points ? [entry.loop_points] : [])].some(({ start, end }) =>
      end <= start || end > entry.audio.duration)) throw new UserError(`music track "${entry.id}": invalid section or loop bounds`);
  }
  return catalog;
}

export const loadMusicCatalog = () => validateMusicCatalog(readJson(MUSIC_CATALOG, empty));
export const saveMusicCatalog = (catalog) => writeJson(MUSIC_CATALOG, validateMusicCatalog(catalog));

export async function mergeMusicCatalog(incoming, { force = false, path = MUSIC_CATALOG } = {}) {
  if (!incoming.length) return;
  const lock = `${path}.lock`;
  for (let attempt = 0; ; attempt++) {
    try { mkdirSync(lock); break; } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (attempt === 39) throw new UserError(`${lock} is busy; remove the stale lock only if no OneVideo process is using it`);
      await setTimeout(25);
    }
  }
  try {
    const catalog = validateMusicCatalog(readJson(path, empty));
    const entries = new Map(catalog.entries.map((entry) => [entry.id, entry]));
    for (const entry of incoming) if (force || !entries.has(entry.id)) entries.set(entry.id, entry);
    writeJson(path, validateMusicCatalog({ ...catalog, entries: [...entries.values()].sort((a, b) => a.id.localeCompare(b.id, "en")) }));
  } finally { rmdirSync(lock); }
}

export function searchMusic(query, catalog = loadMusicCatalog()) {
  const terms = String(query ?? "").toLowerCase().trim().split(/\s+/).filter(Boolean);
  return catalog.entries.filter((entry) => {
    const searchable = [entry.id, entry.title, entry.artist, entry.source, entry.license, entry.genre, entry.description,
      ...entry.mood, ...entry.instrumentation, entry.generation?.model, entry.generation?.prompt].join(" ").toLowerCase();
    return terms.every((term) => searchable.includes(term));
  });
}

const cachedPath = (sha) => join(cacheRoot(), `v${MUSIC_INGEST_VERSION}`, sha, "track.wav");
const cacheMetadata = (file, sourceSha256) => {
  try {
    const receipt = readJson(musicReceipt(file), null);
    return receipt?.sourceSha256 === sourceSha256 && receipt.version === MUSIC_INGEST_VERSION &&
      receipt.audioSha256 === musicHash(file) && receipt.beatsSha256 === musicHash(beatsFile(file)) ? receipt : null;
  } catch {
    return null;
  }
};

export function musicCacheStatus(entry) {
  const file = cachedPath(entry.sha256);
  if (!existsSync(dirname(file))) return "not fetched";
  if (!cacheMetadata(file, entry.sha256)) return "mismatch";
  if (entry.generation) {
    const original = generatedOriginalStatus(entry);
    if (original === "missing") return "ok (original missing)";
    if (original === "mismatch") return "mismatch";
  }
  return "ok";
}

async function prepareCachedMusic(bytes, sha, { force = false } = {}) {
  const file = cachedPath(sha);
  const previous = !force && cacheMetadata(file, sha);
  if (previous) return { file, ...previous };
  mkdirSync(dirname(dirname(file)), { recursive: true });
  const staging = mkdtempSync(join(dirname(dirname(file)), "ingest-"));
  try {
    const input = join(staging, "source"), wav = join(staging, "track.wav");
    writeFileSync(input, bytes);
    const audio = await normalizeMusicFile(input, wav);
    const { bpm } = await ensureBeats(staging, { src: "track.wav" }, { publicDir: staging });
    const receipt = { version: MUSIC_INGEST_VERSION, sourceSha256: sha, audioSha256: musicHash(wav),
      beatsSha256: musicHash(beatsFile(wav)), bpm, audio };
    mkdirSync(dirname(file), { recursive: true });
    renameSync(wav, file);
    renameSync(beatsFile(wav), beatsFile(file));
    writeJson(musicReceipt(file), receipt);
    return { file, ...receipt };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function verifiedDownload(url, expected, fetchBytes) {
  if (!/^https:\/\/[^\s]+$/u.test(url ?? "")) throw new UserError("music download_url must be HTTPS");
  if (expected !== undefined && !/^[a-f0-9]{64}$/u.test(expected)) throw new UserError("invalid music source SHA-256");
  const bytes = await fetchBytes(url, { timeoutSec: 120, retries: 1, httpsOnly: true });
  const sha = musicBytesHash(bytes);
  if (expected !== undefined && expected !== sha) throw new UserError("music download SHA-256 does not match catalog");
  return { bytes, sha };
}

async function musicSource(entry, fetchBytes) {
  if (entry.bundled_file === undefined) return verifiedDownload(entry.download_url, entry.sha256, fetchBytes);
  if (!/^[a-z0-9][a-z0-9-]*[.](mp3|wav|flac)$/u.test(entry.bundled_file)
    || entry.redistributable !== true || entry.download_url || entry.generation) {
    throw new UserError("invalid bundled music source");
  }
  const path = join(BUNDLED_MUSIC, entry.bundled_file);
  if (!existsSync(path)) throw new UserError(`bundled music file missing: ${entry.bundled_file}`);
  const bytes = readFileSync(path);
  const sha = musicBytesHash(bytes);
  if (entry.sha256 !== undefined && sha !== entry.sha256) throw new UserError("bundled music SHA-256 does not match catalog");
  return { bytes, sha };
}

export function isFreeMusicDownload(entry) {
  return /^https:\/\/(?:incompetech\.com\/music\/royalty-free\/mp3-royaltyfree\/|freemusicarchive\.org\/track\/)/u.test(entry.download_url ?? "");
}

export async function fetchMusic(entry, { force = false, fetchBytes = download, context, allowFreeDownload = false } = {}) {
  const file = cachedPath(entry.sha256);
  const receipt = !force && cacheMetadata(file, entry.sha256);
  if (receipt) {
    if (entry.generation && generatedOriginalStatus(entry) === "mismatch") {
      throw new UserError(`MusicGen original SHA-256 mismatch or unreadable for "${entry.id}"; run: onevideo lib generate ${entry.id}`);
    }
    return { file, ...receipt };
  }
  if (entry.generation) {
    const raw = generatedSourcePath(entry);
    if (existsSync(raw)) return cacheGeneratedSource(entry, raw, { force });
    throw new UserError(`AI-generated music "${entry.id}" is not cached; run: onevideo lib generate ${entry.id}`);
  }
  if (entry.bundled_file === undefined) requireFreeRoute(context,
    allowFreeDownload && isFreeMusicDownload(entry) ? "free" : "unknown", `music catalog ${entry.id} download`);
  const { bytes, sha } = await musicSource(entry, fetchBytes);
  return prepareCachedMusic(bytes, sha, { force });
}

const generatedSourcePath = (entry) => join(dirname(cachedPath(entry.sha256)), "source.wav");

function generatedOriginalStatus(entry) {
  try {
    return musicHash(generatedSourcePath(entry)) === entry.sha256 ? "ok" : "mismatch";
  } catch (error) {
    return error.code === "ENOENT" ? "missing" : "mismatch";
  }
}

async function cacheGeneratedSource(entry, source, { force } = {}) {
  const bytes = readFileSync(source);
  const sha = musicBytesHash(bytes);
  if (sha !== entry.sha256) {
    throw new UserError(`MusicGen output SHA-256 mismatch for "${entry.id}": expected ${entry.sha256}, got ${sha}. No cache updated; use --source with the original WAV.`);
  }
  const cached = await prepareCachedMusic(bytes, sha, { force });
  const dest = generatedSourcePath(entry);
  if (resolve(source) !== dest && (!existsSync(dest) || musicHash(dest) !== sha)) writeFileSync(dest, bytes);
  return { ...cached, source: dest };
}

export async function registerGeneratedMusic(candidate, source) {
  const sha256 = musicHash(source);
  const { bpm, audio } = await cacheGeneratedSource({ ...candidate, sha256 }, source);
  const entry = { ...candidate, sha256, bpm, audio };
  validateMusicCatalog({ version: 1, entries: [entry] });
  return entry;
}

async function runMusicGen(entry, staging) {
  const configured = process.env.ONEVIDEO_MUSICGEN_PYTHON;
  if (!configured) throw new UserError("set ONEVIDEO_MUSICGEN_PYTHON to the MusicGen environment's Python (see stages/compose.md)");
  const request = join(staging, "recipes.json");
  writeJson(request, [{ id: entry.id, generation: entry.generation }]);
  await run(resolve(configured), [join(ONEVIDEO_ROOT, "cli", "py", "musicgen.py"), request, staging], { stdio: "inherit" });
}

export async function generateMusic(entry, { force = false, source, acceptVariant = false, generate = runMusicGen } = {}) {
  if (!entry.generation) throw new UserError(`"${entry.id}" is not an AI-generated track; use onevideo lib fetch ${entry.id}`);
  if (source) return cacheGeneratedSource(entry, source, { force });
  const raw = generatedSourcePath(entry);
  if (!force && existsSync(raw) && musicHash(raw) === entry.sha256) return cacheGeneratedSource(entry, raw);
  const staging = mkdtempSync(join(tmpdir(), "onevideo-musicgen-"));
  try {
    await generate(entry, staging);
    const output = join(staging, `${entry.id}.wav`);
    const sha = musicHash(output);
    if (acceptVariant && sha !== entry.sha256) {
      const variant = await registerGeneratedMusic({ ...entry, id: `${entry.id}-local-${sha.slice(0, 12)}` }, output);
      return { ...await fetchMusic(variant), variant };
    }
    return await cacheGeneratedSource(entry, output, { force });
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export async function importMusic(candidates, { catalog = loadMusicCatalog(), force = false,
  fetchBytes = download, onEntry = () => {} } = {}) {
  if (!Array.isArray(candidates)) throw new UserError("music listing must be a JSON array");
  const entries = new Map(catalog.entries.map((entry) => [entry.id, entry]));
  const ids = new Set();
  for (const entry of candidates) {
    if (!entry?.id || ids.has(entry.id)) throw new UserError(`missing or duplicate id in music listing: ${entry?.id}`);
    ids.add(entry.id);
  }
  const results = await pool(candidates, 3, async (candidate) => {
    if (!force && entries.has(candidate.id)) return { id: candidate.id, status: "kept" };
    try {
      const { bytes, sha } = await musicSource(candidate, fetchBytes);
      const { bpm, audio } = await prepareCachedMusic(bytes, sha, { force });
      const entry = { ...candidate, sha256: sha, bpm, audio };
      validateMusicCatalog({ version: 1, entries: [entry] });
      return { id: entry.id, status: "added", entry };
    } catch (error) {
      return { id: candidate.id, status: "failed", error: error.message };
    }
  });
  for (const result of results) {
    if (result.entry) entries.set(result.id, result.entry);
    onEntry(result);
  }
  return { catalog: { version: 1, entries: [...entries.values()].sort((a, b) => a.id.localeCompare(b.id, "en")) }, results };
}

export function workerMusicEnv(config, catalog, root) {
  const music = config.music;
  if (music?.enabled === false) return {};
  const arc = root && readJson(join(root, BLUEPRINT), null)?.musicArc;
  const tracks = arc?.mode === "sectioned"
    ? new Set((arc.sections ?? []).map(({ track }) => typeof track === "string" && sectionMusicConfig(track).track).filter(Boolean))
    : new Set(music?.track ? [music.track] : []);
  if (!tracks.size) return {};
  const entries = (catalog ?? loadMusicCatalog()).entries.filter(({ id }) => tracks.has(id));
  if (!entries.length) return {};
  return { ONEVIDEO_WORKER_MUSIC_ENTRY: JSON.stringify(entries.length === 1 ? entries[0] : entries) };
}

export function selectedMusicEntry(config, catalog, env = process.env) {
  if (config?.enabled === false || !config?.track) return null;
  if (config.file !== undefined) throw new UserError("music.track and music.file cannot be combined");
  if (!catalog && env.ONEVIDEO_ON_WORKER && env.ONEVIDEO_WORKER_MUSIC_ENTRY) {
    const selection = JSON.parse(env.ONEVIDEO_WORKER_MUSIC_ENTRY);
    const entries = Array.isArray(selection) ? selection : [selection];
    validateMusicCatalog({ version: 1, entries });
    const entry = entries.find(({ id }) => id === config.track);
    if (entry) return entry;
  }
  const entry = (catalog ?? loadMusicCatalog()).entries.find(({ id }) => id === config.track);
  if (!entry) throw new UserError(`unknown music track "${config.track}"; run: onevideo lib list --kind music`);
  return entry;
}

export function preparedCatalogMusic(root, entry) {
  const src = catalogMusicSrc(entry.id);
  const receipt = cacheMetadata(join(root, "public", src), entry.sha256);
  return receipt ? { src, audioSha256: receipt.audioSha256, duration: receipt.audio?.duration ?? entry.audio.duration, entry } : null;
}

export function selectedSectionMusicEntry(config, usage, catalog) {
  const entry = selectedMusicEntry(config, catalog);
  if (entry && !entry.commercial_ok && usage !== "personal") {
    throw new UserError(`section track "${entry.id}" is limited to personal use`);
  }
  return entry;
}

export async function prepareCatalogMusic(project, { force = false, catalog, fetchBytes, context, allowFreeDownload } = {}) {
  const entry = selectedMusicEntry(project.config.music, catalog);
  if (!entry) return null;
  const dest = project.p("public", catalogMusicSrc(entry.id));
  if (!force && cacheMetadata(dest, entry.sha256)) return entry;
  const { file, ...receipt } = await fetchMusic(entry, { force, fetchBytes, context, allowFreeDownload });
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(file, dest);
  copyFileSync(beatsFile(file), beatsFile(dest));
  writeJson(musicReceipt(dest), receipt);
  return entry;
}

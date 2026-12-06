// Asset library: curated, normalized sound effects (and later scene recipes) shared by every
// project. library/catalog.json is the index; audio lives in one of two stores:
//   repo — library/<file>, committed (CC0 / MIT / Kenney / Remotion; CC BY too, credited via provenance)
//   ext  — $ONEVIDEO_LIBRARY_EXT/<file> (default /srv/onevideo/library), for licenses that forbid
//          redistribution (Sonniss GDC bundles); only the metadata is committed.
// Projects name a sound by entry id ("impact-02") or category ("impact" → catalog default).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { ONEVIDEO_ROOT, UserError } from "../core/project.mjs";
import { ffmpeg, run } from "../core/ffmpeg.mjs";
import { loadSchema, validate } from "../core/schema.mjs";
import { readWav, writeWav } from "../audio/wav.mjs";
import { integratedLoudness, normalizeLoudness } from "../audio/loudness.mjs";

export const LIB_ROOT = join(ONEVIDEO_ROOT, "library");
export const CATALOG = join(LIB_ROOT, "catalog.json");
export const extRoot = () => process.env.ONEVIDEO_LIBRARY_EXT || "/srv/onevideo/library";

// Loudness targets for ingest: effects sit under narration (-16 LUFS) by default.
export const SFX_TARGET = { lufs: -20, ceilingDb: -1.5, sampleRate: 48000 };
// Longest kept length per category (seconds); beds and loops get more room.
const MAX_DURATION = { crowd: 8, tick: 4, rocket: 7, impact: 4, boom: 4, swell: 5, riser: 5, typewriter: 3, keyboard: 3 };
const DEFAULT_MAX = 3;

// Licenses whose files may be committed; anything else goes to the ext store.
const REDISTRIBUTABLE = [/^kenney/i, /^remotion/i, /cc0/i, /lottie simple/i, /^mit\b/i, /^apache/i, /cc[- ]?by/i];
const SFX_REDISTRIBUTABLE = /^(?:cc0|cc[- ]by(?:[- ](?:nc[- ]sa|nc|sa))?|mit|apache|remotion sfx)(?:\b|$)/i;

// Kinds besides sfx namespace their ids and default keys ("lottie-check-01", "lottie:check"), so
// a category name may exist once per kind.
const idPrefix = (kind, cat) => (kind === "sfx" ? cat : `${kind}-${cat}`);
const defaultKey = (kind, cat) => (kind === "sfx" ? cat : `${kind}:${cat}`);
const kindOf = (c) => c.kind ?? (/\.json$/i.test(c.path ?? "") ? "lottie" : "sfx");

export function loadCatalog(file = CATALOG) {
  if (!existsSync(file)) return { version: 1, defaults: {}, entries: [] };
  const c = JSON.parse(readFileSync(file, "utf8"));
  return { version: 1, defaults: {}, entries: [], ...c };
}

export function saveCatalog(catalog, file = CATALOG) {
  const entries = [...catalog.entries].sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...catalog, entries }, null, 2) + "\n");
}

export const entryPath = (e) => join(e.store === "ext" ? extRoot() : LIB_ROOT, e.file);
export const entryAvailable = (e) => existsSync(entryPath(e));

// name → {entry, fallback} | null. A category resolves to catalog.defaults[category] when that
// file is on this host, otherwise to the first available entry of the category (fallback: true,
// so callers can warn that renders on another host may sound different).
export function resolveEntry(name, catalog = loadCatalog(), kind = "sfx") {
  const mine = catalog.entries.filter((e) => (e.kind ?? "sfx") === kind);
  const byId = mine.find((e) => e.id === name);
  if (byId) return entryAvailable(byId) ? { entry: byId, fallback: false } : null;
  const inCat = mine.filter((e) => e.category === name);
  if (!inCat.length) return null;
  const def = inCat.find((e) => e.id === catalog.defaults[defaultKey(kind, name)]);
  if (def && entryAvailable(def)) return { entry: def, fallback: false };
  const any = inCat.find(entryAvailable);
  return any ? { entry: any, fallback: true } : null;
}
export const resolveSfx = (name, catalog) => resolveEntry(name, catalog, "sfx");

export const categories = (catalog = loadCatalog(), kind = "sfx") => [...new Set(catalog.entries.filter((e) => (e.kind ?? "sfx") === kind).map((e) => e.category))].sort();

export function searchCatalog(query, catalog = loadCatalog()) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return catalog.entries.filter((e) => {
    const tags = Array.isArray(e.tags) ? e.tags : Object.values(e.tags ?? {}).flat();
    const hay = [e.id, e.category, e.note, e.provenance?.source, e.duration_class, ...tags].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

const licenseHas = (license, part) => new RegExp(`(?:^|[^a-z])${part}(?:[^a-z]|$)`, "i").test(license ?? "");
const canRedistribute = (license) => SFX_REDISTRIBUTABLE.test(license ?? "") && !licenseHas(license, "nd");

function sfxEntryIssues(entry, schema) {
  const errors = validate(schema, entry);
  const p = entry.provenance;
  if (entry.store === "repo" && (!p?.redistributable || !canRedistribute(p.license))) errors.push("repo audio needs a redistributable license");
  if (p?.commercial_ok && licenseHas(p.license, "nc")) errors.push("non-commercial license cannot set commercial_ok");
  if (/^cc[- ]by\b/i.test(p?.license ?? "") && !p.attribution) errors.push("CC BY license requires attribution");
  return errors;
}

// Leading silence trim, length cap with a fade-out, loudness to target with a soft peak ceiling.
// Works on interleaved 16-bit PCM; loudness is measured on the mono mix.
export function processSfx(wav, { maxDuration = DEFAULT_MAX, target = SFX_TARGET.lufs, ceilingDb = SFX_TARGET.ceilingDb } = {}) {
  const { channels: ch, sampleRate: sr } = wav;
  let s = wav.samples;
  const frames = s.length / ch;
  let first = 0;
  find: for (; first < frames; first++) for (let c = 0; c < ch; c++) if (Math.abs(s[first * ch + c]) > 160) break find;
  first = Math.max(0, first - Math.round(0.005 * sr));
  const keep = Math.min(frames - first, Math.round(maxDuration * sr));
  if (keep <= 0) throw new Error("clip is silent");
  s = s.slice(first * ch, (first + keep) * ch);
  if (frames - first > keep) {
    const fade = Math.min(keep, Math.max(Math.round(0.08 * sr), Math.round(keep * 0.15)));
    for (let i = 0; i < fade; i++) {
      const g = Math.cos(((i + 1) / fade) * Math.PI / 2) ** 2;
      for (let c = 0; c < ch; c++) s[(keep - fade + i) * ch + c] = Math.round(s[(keep - fade + i) * ch + c] * g);
    }
  }
  const mono = new Float32Array(keep);
  for (let i = 0; i < keep; i++) { let v = 0; for (let c = 0; c < ch; c++) v += s[i * ch + c]; mono[i] = v / ch; }
  const measured = integratedLoudness(mono, sr, { fullScale: 32768 });
  if (!Number.isFinite(measured)) throw new Error("clip is silent");
  const out = normalizeLoudness(s, sr, { target, ceilingDb, measuredOverride: measured, fullScale: 32768 });
  let peak = 0;
  for (const v of out.samples) if (Math.abs(v) > peak) peak = Math.abs(v);
  return {
    wav: { samples: out.samples, sampleRate: sr, channels: ch },
    duration: keep / sr,
    measured,
    peakDb: 20 * Math.log10(Math.max(1, peak) / 32768),
    limited: out.limited,
  };
}

// Keep quiet tails unless the caller explicitly opts in to removing excess padding.
export async function finalizeSfx(wav, { trimTail = false, ceilingDb = SFX_TARGET.ceilingDb } = {}) {
  const { channels, sampleRate } = wav;
  let { samples } = wav;
  const frames = samples.length / channels;
  if (trimTail) {
    const threshold = 32768 * 10 ** (-55 / 20);
    let last = frames;
    quiet: for (; last > 0; last--) {
      for (let c = 0; c < channels; c++) {
        if (Math.abs(samples[(last - 1) * channels + c]) > threshold) break quiet;
      }
    }
    if (last && (frames - last) / sampleRate >= 0.1) {
      const end = Math.min(frames, last + Math.round(0.025 * sampleRate));
      samples = samples.slice(0, end * channels);
      for (let i = last; i < end; i++) {
        const gain = (end - i - 1) / (end - last);
        for (let c = 0; c < channels; c++) samples[i * channels + c] = Math.round(samples[i * channels + c] * gain);
      }
    }
  }
  const dir = mkdtempSync(join(tmpdir(), "ov-sfx-peak-"));
  try {
    const path = join(dir, "clip.wav");
    writeWav(path, { samples, sampleRate, channels });
    const args = ["-i", path, "-map", "0:a:0", "-af", "ebur128=peak=true:framelog=verbose", "-f", "null", "-"];
    let report;
    try {
      report = await run("ffmpeg", ["-hide_banner", "-nostdin", ...args]);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      throw new UserError("SFX true-peak measurement needs a full FFmpeg install on PATH");
    }
    const truePeak = Number(report.stderr.match(/True peak:\s*Peak:\s*([-\d.]+|-inf) dBFS/)?.[1]?.replace("-inf", "-Infinity"));
    if (Number.isNaN(truePeak)) throw new Error("FFmpeg returned no SFX true-peak measurement");
    if (truePeak > ceilingDb) {
      const gain = 10 ** ((ceilingDb - truePeak - 0.1) / 20);
      samples = Int16Array.from(samples, (sample) => Math.round(sample * gain));
    }
    const mono = new Float32Array(samples.length / channels);
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
      mono[Math.floor(i / channels)] += samples[i] / channels;
      peak = Math.max(peak, Math.abs(samples[i]));
    }
    return {
      wav: { samples, sampleRate, channels },
      duration: mono.length / sampleRate,
      lufs: integratedLoudness(mono, sampleRate, { fullScale: 32768 }),
      peakDb: 20 * Math.log10(Math.max(1, peak) / 32768),
      limited: truePeak > ceilingDb,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Decode any format ffmpeg reads to 48 kHz stereo 16-bit (surround is downmixed), then process.
export async function ingestSfx(src, dest, opts = {}) {
  const tmp = join(tmpdir(), `ov-lib-${process.pid}-${Date.now()}.wav`);
  try {
    await ffmpeg(["-y", "-v", "error", "-i", src, "-vn", "-ac", "2", "-ar", String(SFX_TARGET.sampleRate), "-c:a", "pcm_s16le", tmp]);
    const res = processSfx(readWav(tmp), opts);
    const final = await finalizeSfx(res.wav, opts);
    writeWav(dest, final.wav);
    return { ...final, measured: res.measured, limited: res.limited || final.limited, sha256: sha256(dest) };
  } finally {
    rmSync(tmp, { force: true });
  }
}

// Lottie: must parse and carry the bodymovin header; stored minified. Embedded raster images
// (data: URIs or external files) are rejected so every animation stays vector and self-contained.
// Static fill/stroke colours of a Lottie (shape `fl`/`st`/gradient-free), as [r,g,b] 0..1 arrays.
function lottieColors(v, out = []) {
  if (Array.isArray(v)) v.forEach((x) => lottieColors(x, out));
  else if (v && typeof v === "object") {
    if ((v.ty === "fl" || v.ty === "st") && v.c && !v.c.a && Array.isArray(v.c.k)) out.push(v.c.k);
    for (const x of Object.values(v)) if (x && typeof x === "object") lottieColors(x, out);
  }
  return out;
}

// Line-icon packs ship pure black strokes; those are unreadable on dark themes and get tinted.
export function isMonoDark(data) {
  const cs = lottieColors(data);
  return cs.length > 0 && cs.every((c) => c[0] < 0.2 && c[1] < 0.2 && c[2] < 0.2);
}

// Copy of a Lottie with every static fill/stroke colour replaced by `hex` (alpha kept).
export function tintLottie(data, hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) throw new UserError(`tint must be a #rrggbb colour, got ${JSON.stringify(hex)}`);
  const rgb = [0, 2, 4].map((i) => +(parseInt(m[1].slice(i, i + 2), 16) / 255).toFixed(4));
  const out = structuredClone(data);
  for (const c of lottieColors(out)) c.splice(0, 3, ...rgb);
  return out;
}

export function ingestLottie(src, dest) {
  const data = JSON.parse(readFileSync(src, "utf8"));
  for (const k of ["v", "fr", "ip", "op", "w", "h", "layers"]) if (data[k] === undefined) throw new Error(`not a Lottie file (no "${k}")`);
  if ((data.assets ?? []).some((a) => a.p && !a.layers)) throw new Error("Lottie embeds raster images");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, JSON.stringify(data));
  return { sha256: sha256(dest), lottie: { fr: data.fr, frames: data.op - data.ip, duration: +((data.op - data.ip) / data.fr).toFixed(3), w: data.w, h: data.h, bytes: readFileSync(dest).length } };
}

// candidates: [{category, path, source, license, note, ...}] in preference order per category.
// Ids are <category>-<nn> by that order, so the same candidate file yields the same ids on
// every host; files not present on this host are skipped and their entries left untouched.
export async function importCandidates(candidates, { catalog = loadCatalog(), force = false, onEntry = () => {} } = {}) {
  const seen = {};
  let added = 0, skipped = 0, failed = 0;
  for (const c of candidates) {
    if (!/^[a-z0-9-]+$/.test(c.category ?? "") || !c.path) throw new UserError(`candidate needs a category slug and path: ${JSON.stringify(c).slice(0, 120)}`);
    const kind = kindOf(c);
    const pre = idPrefix(kind, c.category);
    seen[pre] = (seen[pre] ?? 0) + 1;
    const id = c.id ?? `${pre}-${String(seen[pre]).padStart(2, "0")}`;
    if (!id.startsWith(`${pre}-`) || !/^\d{2,}$/.test(id.slice(pre.length + 1))) throw new UserError(`invalid candidate id "${id}" for "${pre}"`);
    catalog.defaults[defaultKey(kind, c.category)] ??= id;
    const existing = catalog.entries.find((e) => e.id === id);
    if (existing && !force && entryAvailable(existing)) { skipped++; onEntry({ id, status: "kept" }); continue; }
    if (!existsSync(c.path)) { skipped++; onEntry({ id, status: "absent" }); continue; }
    const redistribution = kind === "sfx" ? canRedistribute(c.license) : REDISTRIBUTABLE.some((re) => re.test(c.source ?? "") || re.test(c.license ?? ""));
    const store = redistribution && (kind !== "sfx" || c.redistributable !== false) ? "repo" : "ext";
    const file = kind === "lottie" ? `lottie/${c.category}/${id}.json` : `sfx/${c.category}/${id}.wav`;
    const entry = { id, kind, category: c.category, store, file };
    try {
      if (kind === "lottie") {
        const res = ingestLottie(c.path, entryPath(entry));
        Object.assign(entry, { sha256: res.sha256, tags: c.tags ?? [], note: c.note ?? "", lottie: res.lottie, provenance: { source: c.source, license: c.license, author: c.author ?? null, original: c.path.split("/").pop(), url: c.url ?? null } });
        catalog.entries = catalog.entries.filter((e) => e.id !== id).concat(entry);
        added++;
        onEntry({ id, status: "added", entry });
        continue;
      }
      Object.assign(entry, {
        sha256: "0".repeat(64),
        tags: c.tags ?? { action: [c.category], material: ["unspecified"], mood: ["unspecified"] },
        intensity: c.intensity ?? 3,
        duration_class: c.duration_class ?? "hit",
        pair: c.pair ?? null,
        note: c.note ?? "",
        provenance: {
          source: c.source, license: c.license, original: c.original ?? basename(c.path), url: c.url ?? null,
          attribution: c.attribution ?? c.author ?? null,
          commercial_ok: c.commercial_ok ?? ((redistribution && !licenseHas(c.license, "nc")) || c.license === "Sonniss GDC Bundle License"),
          redistributable: store === "repo",
          ...(c.generation && { generation: c.generation }),
        },
      });
      const issues = sfxEntryIssues(entry, loadSchema("sfx-entry"));
      if (issues.length) throw new Error(issues.join("; "));
      const res = await ingestSfx(c.path, entryPath(entry), { maxDuration: MAX_DURATION[c.category] ?? DEFAULT_MAX });
      Object.assign(entry, {
        sha256: res.sha256,
        audio: { duration: +res.duration.toFixed(3), sampleRate: SFX_TARGET.sampleRate, channels: 2, lufs: +res.lufs.toFixed(1), sourceLufs: +res.measured.toFixed(1), peakDb: +res.peakDb.toFixed(1) },
      });
      catalog.entries = catalog.entries.filter((e) => e.id !== id).concat(entry);
      added++;
      onEntry({ id, status: "added", entry });
    } catch (e) {
      failed++;
      onEntry({ id, status: "failed", error: e.message });
    }
  }
  return { catalog, added, skipped, failed };
}

// Union by id; incoming entries replace local ones (the host that ingested a file owns its entry).
export function mergeCatalogs(base, incoming) {
  const byId = new Map(base.entries.map((e) => [e.id, e]));
  for (const e of incoming.entries ?? []) byId.set(e.id, e);
  return { ...base, defaults: { ...(incoming.defaults ?? {}), ...base.defaults }, entries: [...byId.values()] };
}

// → [{id, status: ok|missing|mismatch|unavailable}] ; ext files absent from this host are
// "unavailable" (expected off the render VM), repo files absent are "missing" (an error).
export function verifyCatalog(catalog = loadCatalog()) {
  const schema = loadSchema("sfx-entry");
  const sounds = new Set(catalog.entries.filter((e) => (e.kind ?? "sfx") === "sfx").map((e) => e.id));
  return catalog.entries.map((e) => {
    const errors = (e.kind ?? "sfx") === "sfx" ? sfxEntryIssues(e, schema) : [];
    if (e.pair && (e.pair === e.id || !sounds.has(e.pair))) errors.push(`invalid pair "${e.pair}"`);
    if (errors.length && e.kind === "sfx") return { id: e.id, status: "invalid", errors };
    const p = entryPath(e);
    if (!existsSync(p)) return { id: e.id, status: e.store === "ext" ? "unavailable" : "missing", ...(errors.length && { errors }) };
    return { id: e.id, status: errors.length ? "invalid" : e.sha256 && sha256(p) !== e.sha256 ? "mismatch" : "ok", ...(errors.length && { errors }) };
  });
}

// Scene recipes: reusable storyboard snippets (library/recipes/<name>.json) with {{slot}} strings.
export const RECIPES = join(LIB_ROOT, "recipes");

export function loadRecipes(dir = RECIPES) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
}

export const recipeSlots = (recipe) => [...new Set([...JSON.stringify(recipe.scenes).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))];

// Fill slots from `vars` and give each scene an id (`<id>`, or `<id>-2`… for multi-scene recipes).
// Returns the scenes and the slots still unfilled.
export function fillRecipe(recipe, { id = recipe.name, vars = {} } = {}) {
  const missing = new Set();
  const fill = (v) => {
    // A slot that is the whole value takes JSON as JSON (corners, rects): "{{corners}}" ← "[[0.4,0.2],…]".
    const whole = typeof v === "string" && /^\{\{(\w+)\}\}$/.exec(v);
    if (whole && whole[1] in vars && /^\s*[[{]/.test(String(vars[whole[1]]))) { try { return JSON.parse(vars[whole[1]]); } catch {} }
    if (typeof v === "string") return v.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : (missing.add(k), m)));
    if (Array.isArray(v)) return v.map(fill);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
    return v;
  };
  const scenes = recipe.scenes.map((sc, i) => ({ id: i ? `${id}-${i + 1}` : id, ...fill(sc) }));
  return { scenes, missing: [...missing] };
}

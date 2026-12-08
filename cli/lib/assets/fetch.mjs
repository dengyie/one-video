// Resolve one manifest item to a local file: a UI capture, an AI generation (../generate), a URL
// or the best-ranked stock search hit. Videos are cut to a short silent H.264 clip.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ffprobe } from "../core/ffmpeg.mjs";
import { download } from "../core/http.mjs";
import { normalizeLicense } from "../core/license.mjs";
import { requireFreeRoute } from "../core/production.mjs";
import { providerRegistry } from "../core/providers.mjs";
import { generateImage, generateVideo } from "../generate/index.mjs";
import { captureItem } from "./capture.mjs";
import { DEFAULT_PROVIDER_ORDER, DEFAULT_VIDEO_PROVIDERS, fullUrl, scoreCandidate, search } from "./sources.mjs";
import { clipFrames, cutClip, framesDir, pickClipWindow } from "./media.mjs";

const extOf = (url, fallback) => (String(url).match(/\.(jpe?g|png|webp|mp4|webm|mov|ogv|avi)(?:$|[?#])/i)?.[1].toLowerCase().replace("jpeg", "jpg") ?? fallback);

// A hit's download URL; null when its files are unreadable or the lookup fails.
const resolve = (c) => fullUrl(c).catch(() => null);

// The first of `hits` with a file we can read (its url resolved on the way), or null.
async function nextReadable(hits) {
  for (const h of hits) if ((h.url ??= await resolve(h))) return h;
  return null;
}

async function fetchGenerated(item, { dir, publicDir, gen }) {
  const opts = { dir, publicDir, aspect: gen.aspect, llm: gen.llm, costs: gen.costs, lookup: gen.lookup, onWarn: gen.onWarn ?? (() => {}) };
  const capability = item.kind === "video" ? "video" : "image";
  const [provider] = GENERATORS.candidates(capability, item);
  try {
    if (!provider) throw new Error(`no available ${capability} generator for "${item.id}"`);
    return await provider.run(item, { ...opts, defaults: gen[capability] });
  } catch (e) {
    const still = item.kind === "video" && stillFallback(item, { publicDir, lookup: gen.lookup, reason: e.message });
    if (still) {
      opts.onWarn(`${item.id}: ${e.message.split("\n")[0].slice(0, 200)}; using still "${still.fallback.from}" (camera moves it; the next assets fetch tries the clip again)`);
      return still;
    }
    if (!item.query && !item.url) throw e;
    opts.onWarn(`${item.id}: ${e.message}; falling back to ${item.url ? "url" : `search "${item.query}"`}`);
    return null;
  }
}

const GENERATORS = providerRegistry([
  { id: "relay-image", capability: "image", supports: (item) => Boolean(item.generate), run: generateImage },
  { id: "relay-video", capability: "video", supports: () => true, run: generateVideo },
]);

const VISUAL_SOURCES = providerRegistry([
  { id: "capture", capability: "asset", supports: (item) => Boolean(item.capture?.url), run: (item, { publicDir, gen }) => captureItem(item, { publicDir, onWarn: gen.onWarn }) },
  { id: "generate", capability: "asset", supports: (item) => Boolean(item.generate), run: fetchGenerated },
  { id: "existing", capability: "asset", supports: () => true, run: fetchExisting },
]);

// Resolve one manifest item to a local file; returns the updated item.
// `gen` carries generation settings and the project cost ledger (`ask` also picks where a long
// film is cut). Failed generation can fall back to stock search when the item also has a query.
export async function fetchAsset(item, { publicDir, aspect = 16 / 9, gen = {}, context }) {
  const dir = join(publicDir, "assets");
  mkdirSync(dir, { recursive: true });

  // A still standing in for a failed clip goes back to being the clip it was meant to be.
  if (item.fallback) { const { fallback: _f, file: _file, ...rest } = item; item = { ...rest, kind: "video" }; }

  for (const source of VISUAL_SOURCES.candidates("asset", item, { preferred: ["capture", "generate"], fallback: ["existing"] })) {
    if (context?.spendPolicy === "free-only" && source.id !== "existing") {
      if (item.query || item.url) continue;
      requireFreeRoute(context, source.id === "generate" ? "paid" : "unknown", `asset ${item.id} ${source.id}`);
    }
    const resolved = await source.run(item, { dir, publicDir, aspect, gen, context });
    if (resolved) return withImageSize(resolved, publicDir);
  }
}

// Stills keep their pixel size, so their orientation and short side can be checked like footage.
async function withImageSize(item, publicDir) {
  if (item.kind !== "image" || !item.file || (item.width && item.height)) return item;
  try {
    const s = (await ffprobe(join(publicDir, item.file))).streams?.find((x) => x.codec_type === "video");
    return s?.width && s?.height ? { ...item, width: s.width, height: s.height } : item;
  } catch { return item; }
}

async function fetchExisting(item, { dir, publicDir, aspect, gen, context }) {
  let chosen = null;
  let ranked = [];
  if (item.url) {
    const license = normalizeLicense(item.license);
    requireFreeRoute(context, license && license !== "generated" ? "free" : "unknown", `asset ${item.id} URL`);
    chosen = { url: item.url, license: item.license, author: item.author, title: item.title, source: item.source ?? item.url, provider: "url", kind: item.kind ?? "image" };
  }
  else {
    if (!item.query) throw new Error(`asset "${item.id}" needs one of: url, query, generate`);
    const providers = item.provider ? [].concat(item.provider) : item.kind === "video" ? DEFAULT_VIDEO_PROVIDERS() : DEFAULT_PROVIDER_ORDER;
    requireFreeRoute(context, providers.every((p) => ["nasa", "wikimedia", "openverse", "archive", "pexels"].includes(p)) ? "free" : "unknown", `asset ${item.id} stock search`);
    const { results, errors } = await search(item.query, { providers, kind: item.kind ?? "image" });
    ranked = results.filter((c) => c.kind === (item.kind ?? "image")).sort((a, b) => scoreCandidate(a, aspect) - scoreCandidate(b, aspect));
    chosen = ranked[item.pick ?? 0];
    if (!chosen) throw new Error(`no ${item.kind ?? "image"} results for "${item.query}"${errors.length ? ` (${errors.join("; ")})` : ""}`);
  }
  // Unless pinned (url, pick), the next few hits stand in for one with no file we can read (an
  // archive item holding only .mpeg) and, for films, one where no frame fits the query.
  const tries = item.url || item.pick != null ? [chosen] : ranked.slice(0, 5);
  let films = 0;
  let file;
  for (const [n, c] of tries.entries()) {
    if (!item.url && context?.spendPolicy === "free-only" && !normalizeLicense(c.license)) continue;
    c.url ??= await resolve(c);
    if (!c.url) continue;
    chosen = c;
    const buf = await download(c.url, c.kind === "video" ? { timeoutSec: 900 } : undefined);
    if (c.kind !== "video") {
      file = `assets/${item.id}.${extOf(c.url, "jpg")}`;
      writeFileSync(join(publicDir, file), buf);
      break;
    }
    file = `assets/${item.id}.mp4`;
    const raw = join(dir, `${item.id}.src.${extOf(c.url, "mp4")}`);
    writeFileSync(raw, buf);
    let cut = item;
    try {
      // No window given: one is picked once and kept with the film's url, so a refetch cuts the same.
      if (!item.clip) {
        const w = await pickClipWindow(raw, { brief: item.query, llm: gen.llm, askFn: context?.spendPolicy === "free-only" ? undefined : gen.ask, onWarn: (m) => (gen.onWarn ?? (() => {}))(`${item.id}: ${m}`) });
        if (w) cut = { ...item, clip: w.clip, ...(w.pick ? { clipPick: w.pick } : {}), ...(c.provider !== "url" ? { url: c.url } : {}) };
        if (w?.pick?.fits === false && ++films < 3 && (await nextReadable(tries.slice(n + 1)))) { (gen.onWarn ?? (() => {}))(`${item.id}: trying the next hit`); continue; }
      }
      Object.assign(chosen, await cutClip(raw, join(publicDir, file), cut.clip));
      item = cut;
    } finally { rmSync(raw, { force: true }); }
    await clipFrames(join(publicDir, file), join(publicDir, framesDir(file)));
    break;
  }
  if (!file) throw new Error(`asset "${item.id}": candidate has no downloadable URL`);
  return {
    ...item,
    file,
    kind: chosen.kind,
    via: chosen.provider,
    title: item.title ?? chosen.title,
    author: item.author ?? chosen.author,
    license: item.license ?? chosen.license,
    source: item.source ?? chosen.source,
    width: chosen.width ?? item.width,
    height: chosen.height ?? item.height,
    ...(chosen.kind === "video" ? { duration: chosen.duration ?? null } : {}),
    fetchedAt: new Date().toISOString(),
  };
}

// A clip animated from a still (generate.from) whose generation failed — the video relay is often
// rate-limited — stands in as that still: footage scenes move an image with the same camera, so the
// cut still plays. Marked `fallback`, it is generated again on the next assets fetch.
// generate.still: false turns this off.
export function stillFallback(item, { publicDir, lookup = () => null, reason = "" }) {
  const from = typeof item.generate === "object" && item.generate.still !== false ? item.generate.from : null;
  const src = from ? lookup(from) : null;
  if (!src?.file || src.kind === "video" || src.fallback || !existsSync(join(publicDir, src.file))) return null;
  const { duration: _d, inspect: _i, ...rest } = item;
  return {
    ...rest, file: src.file, kind: "image", via: "still", license: src.license, author: src.author, source: src.source, title: item.title ?? src.title ?? String(item.generate.prompt ?? from).slice(0, 80),
    width: src.width, height: src.height, fallback: { from, reason: reason.split("\n")[0].slice(0, 200) }, fetchedAt: new Date().toISOString(),
  };
}

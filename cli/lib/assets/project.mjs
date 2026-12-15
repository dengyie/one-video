import { existsSync } from "node:fs";
import { join } from "node:path";
import { isWorkingSpace } from "../../../shared/colorspace.mjs";
import { projectCosts } from "../core/costs.mjs";
import { run } from "../core/ffmpeg.mjs";
import { pool } from "../core/http.mjs";
import { ONEVIDEO_ROOT, UserError, readJson, writeJson } from "../core/project.mjs";
import { ask } from "../llm/client.mjs";
import { fetchAsset } from "./fetch.mjs";
import { readAssetLut } from "./lut.mjs";
import { assetFileExists, clipFrames, countFrames, depthPath, depthStep, framesDir, lumaPath } from "./media.mjs";

export function requireProjectMedia({ config }) {
  if (config.drawn) throw new UserError(`this project is drawn by code (pipeline ${config.pipeline}): it takes no photos, footage or generated media — draw the scene instead (references/scene-catalog.md), or set "drawn": false in onevideo.json to leave the pipeline's rule`);
}

export async function fetchProjectAssets(project, { aspect, only = [], force, jobs = 3, context }, { log, warn }) {
  requireProjectMedia(project);
  const { paths, config } = project;
  const manifestPaths = [];
  if (existsSync(paths.assets)) manifestPaths.push(paths.assets);
  if (paths.blueprint && existsSync(paths.blueprint)) {
    const bp = readJson(paths.blueprint, null);
    for (const f of bp?.fragments ?? []) {
      const fp = join(paths.fragmentsDir, f.id, "assets.json");
      if (existsSync(fp)) manifestPaths.push(fp);
    }
  }
  if (!manifestPaths.length) manifestPaths.push(paths.assets);
  const entries = [];
  const manifests = new Map();
  for (const mp of manifestPaths) {
    const m = readJson(mp, { items: [] });
    manifests.set(mp, m);
    (m.items ?? []).forEach((item, idx) => entries.push({ mp, idx, item }));
  }
  const publicDir = project.p("public");
  let changed = 0, failed = 0;
  const costs = projectCosts(project);
  const gen = { aspect: config.aspect ?? "16:9", image: config.image, video: config.video, llm: config.llm, costs,
    ask: (opts) => ask({ ...opts, costs }), onWarn: warn, lookup: (id) => entries.find((e) => e.item.id === id)?.item };
  // Clips animated from generated stills are fetched in a second round, after the stills.
  const itemSpec = (it) => {
    const { file: _f, license: _l, author: _a, fallback: _fb, ...rest } = it;
    return JSON.stringify(rest);
  };
  const byId = new Map();
  for (const e of entries) {
    if (!byId.has(e.item.id)) byId.set(e.item.id, []);
    byId.get(e.item.id).push(e);
  }
  const uniqueIds = [...byId.keys()];
  const todo = uniqueIds.filter((id) => {
    const copies = byId.get(id);
    if (only.length && !only.includes(id)) return false;
    return copies.some((c) => !assetFileExists(publicDir, c.item) || force || (!context && c.item.fallback));
  });
  const one = async (id) => {
    const copies = byId.get(id);
    const baseSpec = itemSpec(copies[0].item);
    if (copies.some((c) => itemSpec(c.item) !== baseSpec)) {
      failed++;
      warn(`${id}: conflicting declarations across manifests; give each distinct asset/clip its own id`);
      return;
    }
    const ready = !force && copies.find((c) => assetFileExists(publicDir, c.item) && (context || !c.item.fallback));
    if (ready) {
      for (const c of copies) {
        if (c === ready || assetFileExists(publicDir, c.item)) continue;
        const m = manifests.get(c.mp);
        m.items[c.idx] = structuredClone(ready.item);
        c.item = m.items[c.idx];
        writeJson(c.mp, m);
      }
      return;
    }
    const item = copies[0].item;
    try {
      const updated = await fetchAsset(item, { publicDir, aspect, gen, context });
      changed++;
      log(`✓ ${item.id}: ${updated.file} · ${updated.license}${updated.author ? ` · ${updated.author.slice(0, 40)}` : ""}`);
      for (const c of copies) {
        const m = manifests.get(c.mp);
        m.items[c.idx] = structuredClone(updated);
        c.item = m.items[c.idx];
        writeJson(c.mp, m);
      }
    } catch (e) {
      failed++;
      warn(`${item.id}: ${e.message}`);
    }
  };
  for (const round of [false, true]) await pool(todo.filter((id) => Boolean(byId.get(id)[0].item.generate?.from) === round), jobs, one);
  log(`${changed} fetched, ${failed} failed`);
  if (failed && context) throw new UserError(`${failed} required asset(s) could not be prepared; see asset messages above`);
  return { failed };
}

// Projects fetched before frame sequences existed get them on first render.
export async function ensureClipFrames(project, { log }) {
  if (!existsSync(project.paths.assets)) return;
  for (const a of readJson(project.paths.assets).items ?? []) {
    if (a.kind !== "video" || !a.file) continue;
    const mp4 = project.p("public", a.file), dir = project.p("public", framesDir(a.file));
    if (!existsSync(mp4) || countFrames(dir)) continue;
    log(`extracting frames: ${a.id} → public/${framesDir(a.file)}/`);
    await clipFrames(mp4, dir);
  }
}

// Python + ONNX model behind depth maps for parallax and text-behind-subject.
export function depthTools() {
  const py = process.env.ONEVIDEO_PY ?? "/opt/onevideo-py/bin/python";
  const model = process.env.ONEVIDEO_DEPTH_MODEL ?? "/srv/onevideo/library/models/depth-anything-v2-small.onnx";
  const missing = !existsSync(py) ? `python not found at ${py} (set ONEVIDEO_PY; needs numpy, pillow, onnxruntime)`
    : !existsSync(model) ? `depth model not found at ${model} (set ONEVIDEO_DEPTH_MODEL)` : null;
  return { py, model, missing };
}

function needsRgbGrid(root, asset) {
  if (!isWorkingSpace(asset.colorSpace)) return true;
  if (!asset.lut) return false;
  try { return Boolean(readAssetLut(root, asset.lut).cube); }
  catch { return false; } // Only scene compilation requires the LUT for assets used in the cut.
}

export async function prepareDepth(project, { ids, step, force }, { log }) {
  const items = existsSync(project.paths.assets) ? readJson(project.paths.assets).items ?? [] : [];
  const { py, model, missing } = depthTools();
  if (missing) throw new UserError(missing);
  const todo = items.filter((a) => a.file && (a.kind === "image" || a.kind === "video") && (!ids || ids.includes(a.id)));
  for (const id of ids ?? []) if (!items.some((a) => a.id === id)) throw new UserError(`unknown asset "${id}"`);
  if (!todo.length) return log("no image/video assets to process");
  const script = join(ONEVIDEO_ROOT, "cli", "py", "depth.py");
  const storyboard = existsSync(project.paths.storyboard) ? readJson(project.paths.storyboard) : null;
  for (const a of todo) {
    const out = project.p("public", depthPath(a));
    let src = project.p("public", a.file);
    const extra = [];
    if (a.kind === "video") {
      src = project.p("public", framesDir(a.file));
      if (!countFrames(src)) throw new UserError(`asset "${a.id}" has no frame sequence yet; run: onevideo stills (or render) once to extract it`);
      extra.push("--step", String(step ?? depthStep(storyboard, a.id)));
    }
    // Graded assets need RGB as well as luma; upgrade their old grids independently of depth.
    const luma = project.p("public", lumaPath(a));
    const withRgb = needsRgbGrid(project.root, a);
    if (force || !existsSync(luma) || (withRgb && !readJson(luma).rgbFrames)) {
      await run(py, [join(ONEVIDEO_ROOT, "cli", "py", "luma.py"), src, luma, ...extra, ...(withRgb ? ["--rgb"] : [])], { cwd: project.root });
      log(`✓ ${a.id}: public/${lumaPath(a)}`);
    }
    // A sparse clip map is redone once a title behind its subject needs it denser.
    const meta = join(out, "meta.json"), have = a.kind === "video" && existsSync(meta) ? readJson(meta).step : 0;
    if (existsSync(out) && !force && !(have > Number(extra[1]))) { log(`✓ ${a.id}: public/${depthPath(a)} (exists; --force to redo)`); continue; }
    log(`depth: ${a.id} → public/${depthPath(a)}`);
    const t0 = Date.now();
    await run(py, [script, model, src, out, ...extra], { cwd: project.root, stdio: "inherit" });
    log(`✓ ${a.id} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
}

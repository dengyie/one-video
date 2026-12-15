import { existsSync } from "node:fs";
import { join } from "node:path";
import { isWorkingSpace } from "../../../shared/colorspace.mjs";
import { readJson } from "../core/project.mjs";
import { assetSourceHash } from "./cutout.mjs";
import { readAssetLut } from "./lut.mjs";
import { clipClock, countFrames, depthPath, framesDir, lumaPath } from "./media.mjs";

const OPAQUE_TYPES = new Set(["media", "focus", "split", "footage", "parallax", "match-cut"]);

const canExposeTableauEdge = (shot) => shot.zoom < 1 || shot.rotate !== 0
  || (shot.zoom === 1 && (shot.x !== 0.5 || shot.y !== 0.5));

export const opaqueSceneContent = (type, shots) => OPAQUE_TYPES.has(type)
  || (type === "tableau" && !shots.some(canExposeTableauEdge));

export function collectAssetRefs(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => collectAssetRefs(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if ((k === "asset" || k === "avatar" || k === "logo") && typeof x === "string") out.add(x);
      else collectAssetRefs(x, out);
    }
  }
  return out;
}

export function credit(a) {
  if (a.license === "generated") return null;
  return [a.title, a.author, a.license].filter(Boolean).join(" · ");
}

export function compileSceneVisuals(scene, props, overlays, { assetById, usedAssets, root, errors, warnings, shots = [], playful, offscreenCredits }) {
  const publicDir = root && join(root, "public");
  for (const o of overlays) {
    if (o.type !== "sticker") continue;
    const asset = assetById.get(o.asset);
    const cutout = asset?.cutout;
    const missing = !asset?.file || asset.kind !== "image" || !cutout
      || !/^assets\/cutouts\/[0-9a-f]{64}\.png$/.test(cutout.file)
      || !(cutout.width > 0 && cutout.height > 0);
    if (missing) {
      errors.push(`scene "${scene.id}" sticker needs a prepared image cutout: onevideo assets cutout ${o.asset ?? "<asset-id>"}`);
      continue;
    }
    if (publicDir) {
      try {
        if (!existsSync(join(publicDir, cutout.file)) || assetSourceHash(publicDir, asset.file) !== cutout.sourceHash) {
          throw new Error("missing or stale cutout");
        }
      } catch (e) {
        errors.push(`scene "${scene.id}" sticker "${o.asset}": ${e.message}; rerun: onevideo assets cutout ${o.asset}`);
        continue;
      }
    }
    o.cutout = { src: cutout.file, width: cutout.width, height: cutout.height };
  }
  const refs = collectAssetRefs([props, overlays]);
  if (scene.backdrop) refs.add(scene.backdrop.asset);
  for (const id of refs) {
    const a = assetById.get(id);
    if (!a) { errors.push(`scene "${scene.id}" references unknown asset "${id}"`); continue; }
    if (!a.file) { errors.push(`asset "${id}" not fetched yet; run: onevideo assets fetch`); continue; }
    if (Object.hasOwn(usedAssets, id)) continue;
    const file = root && join(root, "public", a.file);
    if (file && !existsSync(file)) errors.push(`asset "${id}" file missing: public/${a.file}; run: onevideo assets fetch`);
    let lut;
    if (a.lut) {
      try { lut = readAssetLut(root, a.lut); }
      catch (e) { errors.push(`asset "${id}": ${e.message}`); }
    }
    usedAssets[id] = { src: a.file, kind: a.kind, credit: credit(a), ...(a.license === "generated" && { generated: true }), ...(a.grade !== undefined && { grade: a.grade }), ...(lut && { lut }), ...(!isWorkingSpace(a.colorSpace) && { colorSpace: a.colorSpace }) };
    if (offscreenCredits || (playful && ["own", "third-party-personal-use"].includes(a.license?.trim().toLowerCase()))) usedAssets[id].hideCredit = true;
    // A full-page capture is this many of its viewport tall (what a scrolling screen slides over).
    const vp = a.capture?.full && a.capture.viewport;
    if (vp && a.width && a.height) usedAssets[id].pages = Math.round(a.height / a.width / (vp[1] / vp[0]) * 1000) / 1000;
    if (root && existsSync(join(root, "public", depthPath(a)))) {
      usedAssets[id].depth = depthPath(a);
      const meta = join(root, "public", depthPath(a), "meta.json");
      if (a.kind === "video" && existsSync(meta)) { const m = readJson(meta); Object.assign(usedAssets[id], { depthStep: m.step, depthFrames: m.frames }); }
    }
    if (root && existsSync(join(root, "public", lumaPath(a)))) usedAssets[id].luma = lumaPath(a);
    if (a.kind === "video" && root) {
      const seq = framesDir(a.file);
      const frames = countFrames(join(root, "public", seq));
      if (existsSync(file)) {
        try { Object.assign(usedAssets[id], clipClock(file, { sequence: Boolean(frames), sequenceFrames: frames })); }
        catch { /* Older projects can still use an extracted sequence without a probe. */ }
      }
      if (frames) Object.assign(usedAssets[id], { seq, frames, fps: usedAssets[id].fps ?? 30 });
      else warnings.push(`asset "${id}": no frame sequence, falls back to <OffthreadVideo> (needs memory); run: onevideo render (extracts it)`);
    }
  }
  return {
    opaque: Boolean(scene.backdrop) || opaqueSceneContent(scene.type, shots),
    header: scene.header ?? null,
    background: scene.background ?? null,
    backdrop: scene.backdrop ? { dim: 0.62, blur: 0, motion: "in", startFrom: 0, ...scene.backdrop } : null,
  };
}

// Every render is kept as out/versions/v<N>[-draft][-part].mp4 and logged in out/renders.json, so
// the director can compare a new cut with the last one instead of judging it from memory. The
// usual names (out/<name>.mp4, .draft.mp4, .part.mp4) point at the newest of each kind.
import { copyFileSync, existsSync, linkSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, resolve, sep } from "node:path";
import { UserError, readJson, writeJson } from "../core/project.mjs";
import { qcBoundsPath, readQcBounds, writeQcBounds } from "../core/qc-bounds.mjs";
import { moveDeliveryStems, removeDeliveryStems } from "../core/render-stems.mjs";

export const KEEP_VERSIONS = 8;
export const videoPath = (project) => join(project.paths.out, `${project.config.name}.mp4`);
export const fragmentVideoPath = (project, id, { draft, aspect } = {}) => join(project.paths.out, `${project.config.name}.fragment-${id}${aspect ? `.${aspect}` : ""}${draft ? ".draft" : ""}.mp4`);
const logPath = (project) => join(project.paths.out, "renders.json");
const renderPath = (project, file) => relative(project.root, file).split(sep).join("/");
export const readRenders = (project) => (readJson(logPath(project), { renders: [] }).renders ?? []).map((entry) => {
  // Only the generated version path can distinguish an old Windows log from a literal POSIX alias.
  if (!/^out\\versions\\v\d+(?:-draft)?(?:-part)?\.mp4$/.test(entry.file)) return entry;
  const portablePath = (path) => path.replaceAll("\\", "/");
  return { ...entry, file: portablePath(entry.file), ...(entry.alias && { alias: portablePath(entry.alias) }) };
});

// --frames a-b, --fragment id, --scenes a,b (first to last named scene) or --from/--to seconds → an inclusive frame range.
export function frameRange(timeline, { scenes, from, to, frames, fragment } = {}) {
  const fps = timeline.fps, last = Math.round(timeline.duration * fps) - 1;
  if (frames !== undefined) {
    const m = /^(\d+)-(\d+)$/.exec(String(frames).trim());
    if (!m) throw new UserError(`--frames takes an inclusive range like 0-90, got ${frames === true ? "no value" : `"${frames}"`}`);
    // An end past the cut renders to its last frame.
    const a = Number(m[1]), b = Math.min(last, Number(m[2]));
    if (a > b) throw new UserError(`empty range: --frames ${frames} (the cut has frames 0-${last})`);
    return [a, b];
  }
  if (fragment !== undefined) {
    if (typeof fragment === "boolean" || String(fragment).trim() === "") throw new UserError("--fragment takes a fragment id");
    const id = String(fragment).trim();
    const list = timeline.fragments ?? [];
    const hit = list.find((f) => f.id === id);
    if (!hit) {
      const known = list.map((f) => f.id).join(", ");
      throw new UserError(`unknown fragment "${id}"${known ? ` (have: ${known})` : " (this project has no fragments)"}`);
    }
    const end = Math.min(hit.to, last);
    if (!Number.isSafeInteger(hit.from) || !Number.isSafeInteger(end) || hit.from < 0 || end < hit.from) {
      throw new UserError(`fragment "${id}" has no valid frame range`);
    }
    return [hit.from, end];
  }
  if (scenes) {
    const ids = String(scenes).split(",").map((x) => x.trim()).filter(Boolean);
    const hit = timeline.scenes.filter((s) => ids.includes(s.id));
    const unknown = ids.filter((id) => !timeline.scenes.some((s) => s.id === id));
    if (unknown.length) throw new UserError(`unknown scene(s): ${unknown.join(", ")} (have: ${timeline.scenes.map((s) => s.id).join(", ")})`);
    const a = Math.min(...hit.map((s) => s.from)), b = Math.max(...hit.map((s) => s.from + s.durationInFrames - 1));
    return [a, Math.min(b, last)];
  }
  if (from === undefined && to === undefined) return null;
  // A flag without its value parses as true, which Number() would turn into 1 second.
  for (const [k, x] of [["from", from], ["to", to]]) {
    if (x !== undefined && (typeof x === "boolean" || String(x).trim() === "" || !Number.isFinite(Number(x)))) throw new UserError(`--${k} takes seconds, got ${x === true ? "no value" : `"${x}"`}`);
  }
  const a = Math.max(0, Math.round(Number(from ?? 0) * fps)), b = Math.min(last, Math.round(Number(to ?? timeline.duration) * fps) - 1);
  if (!(b > a)) throw new UserError(`empty range: --from ${from ?? 0} --to ${to ?? timeline.duration}`);
  return [a, b];
}

// Local wall-clock time ("2026-11-07 09:30") for logs people read.
export const localStamp = (at) => { const d = new Date(at); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace("T", " "); };

export const timelineHash = (timeline) => createHash("sha256").update(JSON.stringify(timeline)).digest("hex").slice(0, 12);

export function versionFile(project, { draft, part }) {
  const n = readRenders(project).reduce((m, r) => Math.max(m, r.v), 0) + 1;
  return { v: n, file: join(project.paths.out, "versions", `v${n}${draft ? "-draft" : ""}${part ? "-part" : ""}.mp4`) };
}

// Point `alias` at the version (hard link, copy where links are not possible). The alias is
// removed first so the next render never writes through a shared inode into an old version.
function point(alias, file) {
  rmSync(alias, { force: true });
  removeDeliveryStems(alias);
  try { linkSync(file, alias); } catch { copyFileSync(file, alias); }
}

function moveRender(from, to) {
  renameSync(from, to);
  if (existsSync(qcBoundsPath(from))) renameSync(qcBoundsPath(from), qcBoundsPath(to));
  moveDeliveryStems(from, to);
}

export function recordRender(project, entry, { alias, keep = project.config.render?.keepVersions ?? KEEP_VERSIONS } = {}) {
  if (alias) {
    point(alias, entry.file);
    const bounds = readQcBounds(entry.file);
    if (bounds) writeQcBounds(alias, bounds);
    else rmSync(qcBoundsPath(alias), { force: true });
  }
  const rel = (f) => renderPath(project, f);
  const renders = [...readRenders(project), { ...entry, file: rel(entry.file), ...(entry.overlays && { overlays: rel(entry.overlays) }),
    ...(alias ? { alias: rel(alias) } : {}), bytes: statSync(entry.file).size }];
  // Keep the current full cut even if the recent versions are all drafts or partial renders.
  const live = renders.filter((r) => !r.pruned);
  const main = live.findLast((r) => !r.draft && !r.part && r.alias === `out/${project.config.name}.mp4`);
  for (const r of live.slice(0, Math.max(0, live.length - keep))) {
    if (r === main) continue;
    for (const name of [r.file, r.overlays].filter(Boolean)) {
      const file = join(project.root, name);
      rmSync(file, { force: true });
      rmSync(qcBoundsPath(file), { force: true });
      removeDeliveryStems(file);
    }
    r.pruned = true;
  }
  mkdirSync(project.paths.out, { recursive: true });
  writeJson(logPath(project), { renders });
  return renders.at(-1);
}

// A render made before versioning (out/<name>.mp4 that no logged version points at) becomes the
// first version instead of being overwritten by the next render, so it can still be compared.
// An alias the log already wrote is never legacy, even when it is a copy (no hard links) or its
// version was pruned since.
export function adoptLegacy(project, alias, { draft = false, part = false } = {}) {
  if (!alias || !existsSync(alias)) return null;
  const renders = readRenders(project), rel = renderPath(project, alias);
  if (renders.some((r) => r.alias === rel || (!r.pruned && sameFile(alias, join(project.root, r.file))))) return null;
  const { v, file } = versionFile(project, { draft, part });
  mkdirSync(join(project.paths.out, "versions"), { recursive: true });
  moveRender(alias, file);
  const at = statSync(file).mtime.toISOString();
  return recordRender(project, { v, file, at, draft, part, offset: 0, timeline: null, legacy: true, note: "imported: rendered before versioning" }, { alias: null });
}

// A video argument for sheet / look / qc: nothing (the newest render), "v3", "3", "prev" (the one
// before the newest), or a path. `offset` is where the file starts on the timeline (part renders).
export function resolveVideo(project, arg, fallback) {
  const renders = readRenders(project).filter((r) => !r.pruned && existsSync(join(project.root, r.file)));
  const hit = (r) => ({ file: join(project.root, r.file), offset: r.offset ?? 0, entry: r });
  if (arg === undefined || arg === true) {
    if (renders.length) return hit(renders.at(-1));
    return { file: fallback, offset: 0, entry: null };
  }
  const s = String(arg);
  if (s === "prev") {
    if (renders.length < 2) throw new UserError("no earlier render to compare with");
    return hit(renders.at(-2));
  }
  const m = /^v?(\d+)$/.exec(s);
  if (m) {
    const r = readRenders(project).find((x) => x.v === Number(m[1]));
    if (!r) throw new UserError(`no render v${m[1]} (see: onevideo versions)`);
    if (r.pruned || !existsSync(join(project.root, r.file))) {
      const archived = readJson(join(project.root, "plan", "archive.json"), { files: {} }).files?.[r.file];
      throw new UserError(archived ? `render v${m[1]} is on the drive only: onevideo restore ${r.file}` : `render v${m[1]} was pruned (render.keepVersions keeps ${project.config.render?.keepVersions ?? KEEP_VERSIONS})`);
    }
    return hit(r);
  }
  const file = resolve(s);
  const r = renders.find((x) => resolve(project.root, x.file) === file || (x.alias && resolve(project.root, x.alias) === file && sameFile(file, join(project.root, x.file))));
  if (r) return hit(r);
  const companion = readRenders(project).find((x) => !x.pruned && x.overlays && resolve(project.root, x.overlays) === file);
  if (companion) return hit({ ...companion, file: companion.overlays, overlay: true });
  const bounds = readQcBounds(file);
  const cut = bounds?.aspectCut;
  return cut ? hit({ file: renderPath(project, file), aspect: cut.aspect, part: cut.part, frames: cut.frames,
    offset: cut.frames[0] / cut.fps, timeline: bounds.timeline, usage: bounds.usage }) : { file, offset: 0, entry: null };
}

// The version file the main cut is (out/<name>.mp4 is a hard link to it, or a copy of it where
// links are not possible), relative to the project: what the archive holds the published cut as.
export function mainVersion(project, main) {
  if (!existsSync(main)) return null;
  const rel = renderPath(project, main), size = statSync(main).size;
  const live = readRenders(project).filter((r) => !r.pruned && existsSync(join(project.root, r.file))).reverse();
  const r = live.find((x) => sameFile(main, join(project.root, x.file)))
    ?? live.find((x) => x.alias === rel && statSync(join(project.root, x.file)).size === size);
  return r?.file ?? null;
}

// mainVersion for publishing: a cut rendered before versioning (no log line has ever named it) is
// adopted as the next version first, and main points back at it, so the archive holds the published
// cut under out/versions/ like any other.
export function publishedVersion(project, main) {
  const known = mainVersion(project, main);
  if (known || !existsSync(main)) return known;
  const rel = renderPath(project, main);
  if (readRenders(project).some((r) => r.alias === rel)) return null; // rendered since, or its version pruned
  const { v, file } = versionFile(project, {});
  mkdirSync(join(project.paths.out, "versions"), { recursive: true });
  moveRender(main, file);
  const at = statSync(file).mtime.toISOString();
  const r = recordRender(project, { v, file, at, draft: false, part: false, offset: 0, timeline: null, legacy: true, note: "imported at publish: rendered before versioning" }, { alias: main });
  return r.file;
}

export function sameFile(a, b) {
  try { const x = statSync(a), y = statSync(b); return x.ino === y.ino && x.dev === y.dev; } catch { return false; }
}

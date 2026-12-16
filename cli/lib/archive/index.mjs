// Archive domain: a project's lasting files go to MangoDrive, each one read back and checked against
// its sha256 before it counts; plan/archive.json records what is up there. Old renders can then be
// dropped here (--prune) and brought back with restore.
import { closeSync, constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, createWriteStream } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { hostname } from "node:os";
import { costLedgerPath } from "../core/costs.mjs";
import { UserError, readJson, writeJson } from "../core/project.mjs";
import { deliveryStemsPath, legacyAspectStemsPath, removeDeliveryStems } from "../core/render-stems.mjs";
import { isCubePath } from "../../../shared/cube.mjs";
import { Drive, driveConfig, joinRemote, sha256File } from "./drive.mjs";

export { Drive, driveConfig, joinRemote, sha256File };
export const ARCHIVE = "plan/archive.json";

// What goes up: renders and their log, the publish kit, the plan, the recorded voice, source media
// and the config. What stays: anything derived again in minutes (frame sequences, stills, QC
// sheets, previews) and the sound library's files (public/sfx, public/music: licensed copies or
// synthesized), except the exact generated story scores referenced by compiled cuts.
const DIRS = ["out/versions", "out/publish", "plan", "public/assets", "public/audio"];
const FILES = ["onevideo.json", "state.json", "out/renders.json"];

const legacyStemAspect = (dir) => dirname(dir) === "out" ? /^stems\.(\d+x\d+)$/.exec(basename(dir))?.[1] : undefined;
const isStemDir = (dir) => dir === join("out", "publish", "stems") || (dir.startsWith(`out${sep}`) && dir.endsWith(".mp4.stems")) || legacyStemAspect(dir);
const stemBundle = (path) => {
  const dir = dirname(normalize(path));
  return isStemDir(dir) ? dir : null;
};

const includesLegacyStem = (report, file) => file === "stems.json" ||
  (Array.isArray(report?.tracks) && report.tracks.some((track) => track?.file === file));

function legacyStemReport(file) {
  try { return readJson(file, null); }
  catch (e) { if (e instanceof UserError) return null; throw e; }
}

const within = (path) => path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
const transient = (name) => name.startsWith(".") || name.endsWith(".frames") || name.endsWith(".part");
const localSound = (path) => ["music", "sfx"].some((dir) => path.startsWith(join("public", dir) + sep));
const excludedReference = (path) => localSound(path) || path.split(sep).some(transient) ||
  ["stills", "qc", "preview"].some((dir) => path.startsWith(join("out", dir) + sep));

function voiceReferences(root, project, lib) {
  const tts = readJson(join(root, "onevideo.json"), {})?.tts;
  const refs = [tts?.ref, ...(Array.isArray(tts?.fallbacks) ? tts.fallbacks.map((f) => f?.ref) : [])];
  return refs.flatMap((ref) => {
    if (typeof ref !== "string" || isAbsolute(ref)) return [];
    const file = resolve(root, ref);
    const rel = relative(root, file);
    if (!within(rel) || excludedReference(rel) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return [];
    const target = realpathSync(file);
    const targetRel = relative(project, target);
    if (!within(targetRel) || excludedReference(targetRel) || (lib && target.startsWith(lib))) return [];
    const head = Buffer.alloc(12);
    const fd = openSync(file, "r");
    try {
      return readSync(fd, head) === head.length && head.toString("ascii", 0, 4) === "RIFF" &&
        head.toString("ascii", 8, 12) === "WAVE" ? [rel] : [];
    } finally { closeSync(fd); }
  });
}

function lutReferences(root, project, lib) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(root, "plan/assets.json"), "utf8")); }
  catch (e) { if (e.code === "ENOENT" || e instanceof SyntaxError) return []; throw e; }
  const refs = new Set();
  for (const a of Array.isArray(manifest?.items) ? manifest.items : []) {
    const src = a?.lut?.file;
    if (!isCubePath(src)) continue;
    const rel = join("public", src);
    const file = join(root, rel);
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const target = realpathSync(file);
    const targetRel = relative(project, target);
    if (!within(targetRel) || localSound(targetRel) || (lib && target.startsWith(lib))) continue;
    refs.add(rel);
  }
  return refs;
}

function externalCaptionReference(root, project, lib, ref) {
  if (typeof ref !== "string" || isAbsolute(ref) || !/\.(srt|vtt)$/i.test(ref)) return;
  const file = resolve(root, ref);
  const rel = relative(root, file);
  if (!within(rel) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const target = realpathSync(file);
  if (within(relative(project, target)) && !(lib && target.startsWith(lib))) return rel;
}

export function archiveFiles(root, { name, stems = false, library = process.env.ONEVIDEO_LIBRARY_EXT || "/srv/onevideo/library" } = {}) {
  const lib = existsSync(library) ? realpathSync(library) + sep : null;
  const project = existsSync(root) ? realpathSync(root) : root;
  const out = [];
  const add = (rel) => {
    if (dirname(rel) === join("public", "audio", "lines") && /^transcript-[a-f0-9]{64}\.json$/.test(basename(rel))) return;
    const abs = join(root, rel);
    // A symlink to local-only sound stays local as well.
    if (lstatSync(abs).isSymbolicLink() && existsSync(abs)) {
      const target = realpathSync(abs);
      if ((lib && target.startsWith(lib)) || localSound(relative(project, target))) return;
    }
    if (rel !== ARCHIVE) out.push(rel.split(sep).join("/"));
  };
  const walk = (rel) => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      if (transient(e.name)) continue;
      const r = join(rel, e.name);
      if (!stems && e.isDirectory() && isStemDir(r)) continue;
      if (e.isDirectory()) walk(r);
      else if (e.isFile() || e.isSymbolicLink()) add(r);
    }
  };
  for (const d of DIRS) if (existsSync(join(root, d))) walk(d);
  for (const f of FILES) if (existsSync(join(root, f))) add(f);
  for (const ref of voiceReferences(root, project, lib)) if (!out.includes(ref.split(sep).join("/"))) add(ref);
  const captionFile = readJson(join(root, "onevideo.json"), {})?.captions?.external?.file;
  const captionRef = externalCaptionReference(root, project, lib, captionFile);
  if (captionRef && !out.includes(captionRef.split(sep).join("/"))) add(captionRef);
  for (const ref of lutReferences(root, project, lib)) add(ref);
  const scores = new Set();
  for (const path of out) {
    if (!/^plan\/timeline(?:\.\d+x\d+)?\.json$/.test(path)) continue;
    let src;
    try { src = JSON.parse(readFileSync(join(root, path), "utf8"))?.music?.src; }
    catch (e) { if (e.code === "ENOENT" || e instanceof SyntaxError) continue; throw e; }
    if (typeof src === "string" && /^music\/(?:story-[a-f0-9]{16}|fragment-score-[a-f0-9]{24})\.wav$/.test(src)) scores.add(`public/${src}`);
  }
  for (const score of scores) {
    if (lstatSync(join(root, score), { throwIfNoEntry: false })?.isFile()) add(score);
  }
  // Other frame sizes of the cut (out/<name>.9x16.mp4); the main out/<name>.mp4 is a link to its version.
  if (name && existsSync(join(root, "out"))) for (const f of readdirSync(join(root, "out"))) {
    const aspect = /\.(\d+x\d+)(?:\.with-overlays)?\.mp4$/.exec(f)?.[1];
    if (!f.startsWith(`${name}.`) || !aspect) continue;
    add(join("out", f));
    const bounds = join("out", `${f}.qc-bounds.json`);
    if (existsSync(join(root, bounds))) add(bounds);
    const bundle = deliveryStemsPath(join("out", f));
    if (stems && existsSync(join(root, bundle, "stems.json"))) walk(bundle);
    const legacy = legacyAspectStemsPath("out", aspect);
    if (stems && !f.endsWith(".with-overlays.mp4") && existsSync(join(root, legacy))) walk(legacy);
  }
  return out.sort();
}

export const loadArchive = (root) => readJson(join(root, ARCHIVE), { remote: null, files: {} });

export function forgetArchivedFiles(root, files) {
  if (!files.length) return;
  const record = loadArchive(root);
  const recorded = files.filter((file) => Object.hasOwn(record.files, file));
  if (!recorded.length) return;
  for (const file of recorded) delete record.files[file];
  writeJson(join(root, ARCHIVE), record);
}

// Files new or changed since they were last uploaded (size + mtime unchanged = same file, not rehashed).
export function changedFiles(root, files, record) {
  return files.filter((rel) => {
    const r = record.files[rel];
    if (!r) return true;
    const st = statSync(join(root, rel));
    return r.size !== st.size || r.mtimeMs !== Math.round(st.mtimeMs);
  });
}

// Keep the latest full, draft and partial renders separately, along with their composites.
export function prunable(files, keep = 2) {
  const kinds = new Map();
  for (const f of files) {
    const m = /^out\/versions\/v(\d+)(-draft-part|-draft|-part)?\.mp4$/.exec(f);
    if (m) kinds.set(m[2] ?? "", [...(kinds.get(m[2] ?? "") ?? []), [f, Number(m[1])]]);
  }
  const present = new Set(files);
  return [...kinds.values()].flatMap((vs) => vs.sort((a, b) => b[1] - a[1]).slice(keep).flatMap(([f]) => {
    const overlays = f.replace(/\.mp4$/, ".with-overlays.mp4");
    return present.has(overlays) ? [f, overlays] : [f];
  })).sort();
}

// Upload what changed, verify each by reading it back, record it; then optionally prune old renders.
// `settle` (seconds): files written more recently than this are left for the next run, so a render
// or sync still in flight is not uploaded half-written (the nightly run uses it).
// One machine owns a project's folder on the drive (`host` in the remote record): a copy of the
// project elsewhere (synced for publishing, restored to look at) is not uploaded over it, since its
// record would replace the owner's. `takeover` moves ownership to this machine.
export async function archiveProject(project, { dry = false, prune = false, keep = 2, settle = 0, takeover = false, stems = false, host = hostname(), drive, log = () => {}, warn = () => {} } = {}) {
  const cfg = drive?.cfg ?? driveConfig();
  if (!cfg) throw new Error("no archive configured: set ONEVIDEO_DRIVE_URL, ONEVIDEO_DRIVE_USER, ONEVIDEO_DRIVE_PASS (in /etc/onevideo/env)");
  const d = drive ?? new Drive(cfg);
  const { root } = project;
  const remote = joinRemote(cfg.root, project.config.name);
  const record = loadArchive(root);
  if (record.remote && record.remote !== remote) warn(`plan/archive.json was written for ${record.remote}; now archiving to ${remote}`);
  const there = d.readJson ? await d.readJson(joinRemote(remote, ARCHIVE)) : null;
  if (there?.host && there.host !== host) {
    if (!takeover) throw Object.assign(new UserError(`${remote} is archived from ${there.host}, not this machine (${host}); this copy is not uploaded over it (archive --takeover moves the project here)`), { owner: there.host });
    warn(`${remote}: taking over from ${there.host}`);
  }
  record.remote = remote;
  record.host = host;
  const stemReports = new Map();
  const files = [];
  for (const rel of archiveFiles(root, { name: project.config.name, stems })) {
    const bundle = stemBundle(rel);
    const aspect = bundle && legacyStemAspect(bundle);
    if (aspect) {
      if (!stemReports.has(bundle)) {
        const report = legacyStemReport(join(root, bundle, "stems.json"));
        const video = join(root, "out", `${project.config.name}.${aspect}.mp4`);
        const matches = report?.videoSha256 && existsSync(video) && report.videoSha256 === (await sha256File(video)).sha256;
        stemReports.set(bundle, matches ? report : null);
        if (!matches) warn(`${bundle}: stems do not match the local MP4 or cannot be verified; bundle skipped`);
      }
      const report = stemReports.get(bundle);
      if (!report || !includesLegacyStem(report, basename(rel))) continue;
    }
    files.push(rel);
  }
  const fresh = settle > 0 ? files.filter((f) => Date.now() - statSync(join(root, f)).mtimeMs < settle * 1000) : [];
  if (fresh.length) warn(`${fresh.length} file(s) written in the last ${settle}s left for the next run (${fresh.slice(0, 3).join(", ")}${fresh.length > 3 ? ", …" : ""})`);
  const todo = changedFiles(root, files, record).filter((f) => !fresh.includes(f));
  const bytes = todo.reduce((s, f) => s + statSync(join(root, f)).size, 0);
  log(`${todo.length} of ${files.length} file(s) to upload (${(bytes / 1e6).toFixed(1)} MB) → ${remote}`);
  if (dry) {
    for (const f of todo) log(`  ${f}`);
    if (prune) for (const f of prunable(files, keep)) log(`  prune ${f}`);
    return { uploaded: [], pruned: [], todo };
  }
  const uploaded = [];
  const stemManifest = (rel) => stemBundle(rel) && rel.endsWith("/stems.json");
  const incomplete = new Set(fresh.map(stemBundle).filter(Boolean));
  for (const rel of [...todo.filter((f) => !stemManifest(f)), ...todo.filter(stemManifest)]) {
    const bundle = stemBundle(rel);
    if (stemManifest(rel) && incomplete.has(bundle)) continue;
    const abs = join(root, rel);
    const st = statSync(abs);
    const local = await sha256File(abs);
    try { await d.put(joinRemote(remote, rel), abs); }
    catch (e) {
      if (!bundle || !rel.endsWith(".wav") || e.code !== 413) throw e;
      incomplete.add(bundle);
      warn(`archive: ${e.message}; kept stem locally`);
      continue;
    }
    const back = await d.download(joinRemote(remote, rel));
    if (back.sha256 !== local.sha256) throw new Error(`${rel}: read-back sha256 does not match (${back.size} vs ${local.size} bytes); not recorded, run archive again`);
    record.files[rel] = { sha256: local.sha256, size: local.size, mtimeMs: Math.round(st.mtimeMs), at: new Date().toISOString() };
    record.at = new Date().toISOString();
    writeJson(join(root, ARCHIVE), record);
    uploaded.push(rel);
    log(`✓ ${rel} (${(local.size / 1e6).toFixed(1)} MB, sha256 ${local.sha256.slice(0, 12)} verified)`);
  }
  const pruned = [];
  if (prune) {
    for (const rel of prunable(files, keep)) {
      const r = record.files[rel];
      if (!r || changedFiles(root, [rel], record).length) { warn(`${rel}: not archived as it is now; kept`); continue; }
      if (incomplete.has(deliveryStemsPath(normalize(rel)))) { warn(`${rel}: stem bundle not fully archived; kept`); continue; }
      rmSync(join(root, rel));
      removeDeliveryStems(join(root, rel));
      record.files[rel] = { ...r, pruned: true };
      pruned.push(rel);
      log(`- ${rel} removed here (on the drive; onevideo restore brings it back)`);
    }
  }
  record.at = new Date().toISOString();
  writeJson(join(root, ARCHIVE), record);
  // The record itself goes up last, so a fresh machine can restore from the drive alone.
  await d.put(joinRemote(remote, ARCHIVE), join(root, ARCHIVE));
  return { uploaded, pruned, todo, remote };
}

// Download one remote file to a local path through a .part file, checking its sha256 when known.
async function fetchTo(d, remotePath, abs, sha256, { keepExisting = false } = {}) {
  mkdirSync(dirname(abs), { recursive: true });
  const staging = keepExisting ? mkdtempSync(join(dirname(abs), ".restore-")) : null;
  const part = staging ? join(staging, "ledger.part") : `${abs}.part`;
  try {
    const got = await d.download(remotePath, createWriteStream(part));
    if (sha256 && got.sha256 !== sha256) { rmSync(part, { force: true }); throw new Error(`${relative(process.cwd(), abs)}: sha256 does not match the archive record`); }
    if (keepExisting) {
      try { linkSync(part, abs); } catch (error) {
        if (error.code === "EEXIST") return null;
        if (!["EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"].includes(error.code)) throw error;
        try { copyFileSync(part, abs, constants.COPYFILE_EXCL); } catch (copyError) {
          if (copyError.code === "EEXIST") return null;
          throw copyError;
        }
      }
    } else renameSync(part, abs);
    return got;
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}

async function restorableStemBundle(root, name, remote, d, bundle, files, replaceManifest) {
  const manifest = join(bundle, "stems.json").split(sep).join("/");
  if (!files[manifest]) return false;
  const aspect = legacyStemAspect(bundle);
  const video = aspect ? join("out", `${name}.${aspect}.mp4`) : bundle === join("out", "publish", "stems")
    ? readJson(join(root, "plan", "publish.json"), null)?.video : bundle.slice(0, -".stems".length);
  if (typeof video !== "string" || isAbsolute(video) || !within(relative(root, resolve(root, video))) || !existsSync(join(root, video))) return false;
  const dir = mkdtempSync(join(root, ".restore-stems-"));
  try {
    const file = join(dir, "stems.json");
    await fetchTo(d, joinRemote(remote, manifest), file, files[manifest].sha256);
    const { sha256 } = await sha256File(join(root, video));
    const readReport = aspect ? legacyStemReport : (path) => readJson(path, null);
    const local = !replaceManifest && readReport(join(root, manifest));
    const report = readReport(file);
    return report?.videoSha256 === sha256 && (!local || local.videoSha256 === sha256) ? report : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Bring archived files back: into a project (what plan/archive.json lists and is missing here, or
// `only` paths/prefixes), or a whole project from the drive into `into` when there is none here.
export async function restoreProject({ root, name, only = [], force = false, drive, log = () => {}, warn = () => {} }) {
  const cfg = drive?.cfg ?? driveConfig();
  if (!cfg) throw new Error("no archive configured: set ONEVIDEO_DRIVE_URL, ONEVIDEO_DRIVE_USER, ONEVIDEO_DRIVE_PASS");
  const d = drive ?? new Drive(cfg);
  const wanted = (rel) => !only.length || only.some((o) => rel === o || rel.startsWith(o.replace(/\/?$/, "/")));
  let record = existsSync(join(root, ARCHIVE)) ? loadArchive(root) : null;
  const remote = record?.remote ?? joinRemote(cfg.root, name);
  if (!record) {
    log(`no ${ARCHIVE} here; reading ${remote}`);
    mkdirSync(join(root, "plan"), { recursive: true });
    await fetchTo(d, joinRemote(remote, ARCHIVE), join(root, ARCHIVE));
    record = loadArchive(root);
  }
  const restored = [];
  const restoreFile = async (rel, r) => {
    const abs = join(root, rel);
    const keepExisting = abs === costLedgerPath(root);
    if ((keepExisting && existsSync(abs)) || !(await fetchTo(d, joinRemote(remote, rel), abs, r.sha256, { keepExisting }))) {
      log(`keeping live ${rel}`);
      return;
    }
    const { pruned: _p, ...kept } = r;
    record.files[rel] = { ...kept, mtimeMs: Math.round(statSync(abs).mtimeMs) };
    restored.push(rel);
    log(`✓ ${rel}`);
  };
  const bundles = new Map();
  for (const [rel, r] of Object.entries(record.files)) {
    if (!wanted(rel) || (existsSync(join(root, rel)) && !force)) continue;
    const bundle = stemBundle(rel);
    if (!bundle) await restoreFile(rel, r);
    else {
      if (!bundles.has(bundle)) bundles.set(bundle, []);
      bundles.get(bundle).push([rel, r]);
    }
  }
  for (const [bundle, entries] of bundles) {
    const report = await restorableStemBundle(root, name, remote, d, bundle, record.files, entries.some(([rel]) => rel.endsWith("/stems.json")));
    if (!report) {
      warn(`${bundle}: stems do not match the local MP4 or cannot be verified; bundle skipped`);
      continue;
    }
    for (const [rel, r] of entries) {
      if (!legacyStemAspect(bundle) || includesLegacyStem(report, basename(rel))) await restoreFile(rel, r);
    }
  }
  writeJson(join(root, ARCHIVE), record);
  return { restored, remote };
}

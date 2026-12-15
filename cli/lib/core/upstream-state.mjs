import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileSha256 } from "./content-hash.mjs";
import { MATERIALS, parseMaterials } from "./materials.mjs";
import { UserError } from "./project.mjs";
import { validateNamed } from "./schema.mjs";

const PLAN = "plan/upstream/";
const CACHE = ".onevideo/upstream/";
const PENDING = PLAN + "pending.json";
const LOCK = CACHE + "write.lock";
const STAGES = {
  topic: { products: [PLAN + "topic.json"], dependencies: [] },
  research: { products: ["plan/research.json"], dependencies: ["topic"], inputs: [MATERIALS] },
  proposal: { products: ["plan/proposal.md", "plan/intent.json"], dependencies: ["research"] },
  script: { products: ["plan/script.json"], dependencies: ["proposal"],
    inputs: [MATERIALS, "onevideo.json", "plan/research.json", PLAN + "research.inputs.json"] },
  shots: { products: [PLAN + "shots.json"], dependencies: ["script"] },
  storyboard: { products: ["plan/storyboard.json"], dependencies: ["shots"], inputs: ["plan/assets.json"] },
};

export const upstreamManifestPath = (stage) => PLAN + stage + ".inputs.json";
export const upstreamResearchEvidencePath = (runId) => PLAN + "evidence/" + runId + ".json";
export const upstreamStage = (stage) => Object.hasOwn(STAGES, stage);
export const upstreamStages = Object.keys(STAGES);
export const upstreamAppliedDependencies = (stage) => STAGES[stage].dependencies;
export const upstreamDirectInputs = (stage) => STAGES[stage].inputs ?? [];
const REQUIRED_APPROVALS = {
  proposal: ["research"], script: ["proposal"], shots: ["script"], storyboard: ["script", "assets"],
  voice: ["storyboard"], compose: ["storyboard"], preview: ["storyboard"],
  render: ["storyboard"], review: ["storyboard"], publish: ["storyboard"],
};
export const upstreamRequiredApprovals = (stage) => Object.hasOwn(REQUIRED_APPROVALS, stage) ? REQUIRED_APPROVALS[stage] : [];

const issue = (code, path) => ({ code, path });
export const upstreamIssueText = ({ code, path, detail }) => `upstream ${code}: ${path}${detail ? " — " + detail : ""}`;
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return JSON.stringify(value);
  throw new TypeError("expected JSON data");
}

const hashJson = (value) => sha256(canonicalJson(value));
const safePath = (path) => path.split("/").every((part) => /^[\p{L}\p{N}_.-]+$/u.test(part) && part !== "." && part !== "..");
const trackedPath = (path) => safePath(path) && !path.startsWith(".") && !path.startsWith("out/") &&
  ![PENDING, "state.json"].includes(path);
const researchSnapshot = (path, stage) => stage === "research" &&
  /^\.onevideo\/upstream\/sources\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(path);
const keysMatch = (record, paths) => Object.keys(record).length === paths.length && paths.every((path) => Object.hasOwn(record, path));

export function upstreamConfigIssue(config, root) {
  if (!Object.hasOwn(config, "upstream")) return null;
  if (config.mode === "fragmented" || (root && existsSync(join(root, "plan", "blueprint.json")))) {
    return issue("unsupported-project", "fragmented projects cannot use upstream");
  }
  if (config.upstream?.version !== 1) return issue("unsupported-version", "onevideo.json upstream");
  if (validateNamed("project", config).length) return issue("invalid-config", "onevideo.json");
  if (!["documentary", "data-explainer", "code-footage"].includes(config.pipeline) || config.directorIntent !== true || config.fiction === true) {
    return issue("unsupported-project", "upstream requires a nonfiction documentary, data-explainer or code-footage project with directorIntent");
  }
  return null;
}

function manifestIssue(manifest, { projectId, stage, runId, replacing = false }) {
  if (manifest?.version !== 1) return issue("unsupported-version", "input manifest");
  if (validateNamed("upstream-inputs", manifest).length) return issue("invalid-manifest", "input manifest");
  if (manifest.projectId !== projectId) return issue("wrong-project", manifest.projectId);
  if (manifest.stage !== stage || (runId !== undefined && manifest.runId !== runId)) return issue("wrong-candidate", manifest.runId);
  if (manifest.media && (stage !== "storyboard" || Object.keys(manifest.media).some((path) =>
    !path.startsWith("public/") || upstreamAssetPath(path.slice(7)) !== path))) return issue("invalid-media-path", stage);
  const { products, dependencies, inputs = [] } = STAGES[stage];
  const sidecar = upstreamManifestPath(stage);
  if (!keysMatch(manifest.products, products) || !keysMatch(manifest.base, [...products, sidecar])) {
    return issue("unexpected-products", stage);
  }
  const required = [...inputs, ...dependencies.flatMap((dep) => [...STAGES[dep].products, upstreamManifestPath(dep)])];
  for (const path of Object.keys(manifest.inputs)) {
    if ((!trackedPath(path) && !researchSnapshot(path, stage)) || products.includes(path) || (path.startsWith(PLAN) && !path.startsWith(PLAN + "evidence/") && !required.includes(path))) {
      return issue("invalid-input-path", path);
    }
  }
  for (const path of required) {
    if (!Object.hasOwn(manifest.inputs, path) && !(replacing && path === MATERIALS)) return issue("missing-dependency", path);
  }
  return null;
}

function matches(read, path, expected) {
  let bytes;
  try { bytes = read(path); } catch { return issue("unreadable-file", path); }
  if (bytes === null) return issue("missing-file", path);
  if (sha256(bytes) !== expected) return issue("hash-mismatch", path);
  return null;
}

function checkHashes(read, hashes) {
  for (const [path, hash] of Object.entries(hashes)) {
    const problem = matches(read, path, hash);
    if (problem) return problem;
  }
  return null;
}

function fileIssueResult(read, path) {
  try {
    const bytes = read(path);
    return bytes === null ? { problem: issue("missing-file", path) } : { value: JSON.parse(bytes.toString()) };
  } catch { return { problem: issue("unreadable-manifest", path) }; }
}

// readFrozen reads logical project-relative paths from an authorized, frozen bundle, not the live project.
export function replayUpstreamRun({ run, expected, readFrozen, projectResponse }) {
  const fail = (problem) => ({ status: "blocked", ...problem });
  if (run?.version !== 1) return fail(issue("unsupported-version", "run"));
  if (validateNamed("upstream-run", run).length) return fail(issue("invalid-run", "run"));
  if (run.projectId !== expected.projectId) return fail(issue("wrong-project", run.projectId));
  if (run.stage !== expected.stage || run.runId !== expected.runId) return fail(issue("wrong-candidate", run.runId));
  if (hashJson(run.versions) !== hashJson(expected.versions)) return fail(issue("revision-mismatch", "schema/rules/prompt"));
  if (run.requestSha256 !== expected.requestSha256) return fail(issue("request-mismatch", "request"));
  if (run.replay.status === "incomplete") return { status: "incomplete", code: "replay-incomplete", reason: run.replay.reason };

  const runHome = CACHE + "runs/" + run.runId + "/";
  const inputsPath = PLAN + "candidates/" + run.runId + "/inputs.json";
  const { response, projectionSha256 } = run.replay;
  if (run.inputs.path !== inputsPath) return fail(issue("invalid-input-path", run.inputs.path));
  if (!safePath(response.path) || !response.path.startsWith(runHome)) return fail(issue("invalid-cache-path", response.path));
  const frozen = new Map();
  const read = (path) => {
    if (!frozen.has(path)) frozen.set(path, readFrozen(path));
    return frozen.get(path);
  };
  for (const { path, sha256: hash } of [run.inputs, response]) {
    const problem = matches(read, path, hash);
    if (problem) return fail(problem);
  }
  const { value: manifest, problem: decode } = fileIssueResult(read, run.inputs.path);
  const problem = decode ?? manifestIssue(manifest, run) ?? checkHashes(read, manifest.inputs);
  if (problem) return fail(problem);
  try {
    const projection = projectResponse({ response: read(response.path), inputs: Object.fromEntries(Object.keys(manifest.inputs).map((path) => [path, read(path)])) });
    if (hashJson(projection) !== projectionSha256) return fail(issue("projection-mismatch", "projection"));
    return { status: "replayed", projection, manifest };
  } catch { return fail(issue("projection-failed", "projection")); }
}

export function upstreamCacheStatus(args, readCurrent) {
  const replay = replayUpstreamRun(args);
  if (replay.status !== "replayed") return { ...replay, status: "miss" };
  if (args.run.outcome.status !== "awaiting-selection") return { status: "miss", code: "no-candidate" };
  const problem = checkHashes(readCurrent, replay.manifest.inputs) ??
    checkHashes(readCurrent, replay.manifest.media ?? {}) ?? baseIssue(readCurrent, replay.manifest.base);
  return problem ? { status: "miss", ...problem } : { ...replay, status: "hit" };
}

export function upstreamCandidateIssue(root, manifest) {
  const read = upstreamFileReader(root);
  const problem = checkHashes(read, manifest.inputs) ?? mediaIssue(root, manifest.media) ?? baseIssue(read, manifest.base);
  if (problem) return problem;
  const old = fileIssueResult(read, upstreamManifestPath(manifest.stage)).value;
  for (const [path, hash] of Object.entries(manifest.base)) {
    if (Object.hasOwn(manifest.products, path) && hash !== null && hash !== manifest.products[path] && old?.products?.[path] !== hash) {
      return issue("edited-product", path);
    }
  }
  return null;
}

export function upstreamCandidateIds(root) {
  const path = PLAN + "candidates";
  if (!pathStat(root, path)) return [];
  return readdirSync(join(root, path), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(entry.name))
    .map(({ name }) => name).sort();
}

export function upstreamStageFiles(stage) {
  return [...STAGES[stage].products, upstreamManifestPath(stage)];
}

export function inspectUpstreamSelection(project, stage) {
  const read = upstreamFileReader(project.root);
  const path = upstreamManifestPath(stage);
  const { value, problem: decode } = fileIssueResult(read, path);
  const invalid = decode ?? manifestIssue(value, { stage, projectId: project.config.upstream.projectId });
  const hash = (file, media = false) => {
    try {
      if (media) return upstreamMediaHash(project.root, file);
      const bytes = read(file);
      return bytes === null ? null : sha256(bytes);
    } catch { return null; }
  };
  const paths = Object.entries({ ...value?.inputs, ...value?.products, [path]: null });
  const files = (invalid ? upstreamStageFiles(stage).map((file) => [file, null]) : paths)
    .map(([file, expected]) => ({ path: file, expected, current: hash(file) }));
  if (!invalid) for (const [file, expected] of Object.entries(value.media ?? {})) {
    files.push({ path: file, expected, current: hash(file, true) });
  }
  return { runId: invalid ? null : value.runId, files, problem: invalid ?? upstreamSelectionIssue(project, stage) };
}

export function upstreamRequiresLocalInputs(project) {
  const read = upstreamFileReader(project.root);
  return upstreamStages.some((stage) => Object.keys(fileIssueResult(read, upstreamManifestPath(stage)).value?.inputs ?? {})
    .some((path) => path.startsWith(CACHE)));
}

function pathStat(root, path) {
  if (!safePath(path)) throw new UserError(`invalid upstream path: ${path}`);
  let current = root, stat;
  for (const part of path.split("/")) {
    current = join(current, part);
    stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink()) throw new UserError(`upstream path cannot be a symlink: ${path}`);
  }
  return stat;
}

export function upstreamFileReader(root) {
  return (path) => {
    const stat = pathStat(root, path);
    if (!stat) return null;
    if (!stat.isFile()) throw new UserError(`not an upstream file: ${path}`);
    return readFileSync(join(root, path));
  };
}

export function upstreamAssetPath(file) {
  return typeof file === "string" && file && safePath(file) ? "public/" + file : null;
}

export function upstreamMediaHash(root, path) {
  const stat = pathStat(root, path);
  return stat?.isFile() && stat.size > 0 ? fileSha256(join(root, path)) : null;
}

export function validateMaterialFiles(root, manifest, { allowMissing = false } = {}) {
  for (const { localPath } of manifest.sources) {
    if (!localPath) continue;
    const stat = pathStat(root, localPath);
    if (!stat && allowMissing) continue;
    if (!stat?.isFile() || !stat.size) throw new UserError(`missing material file: ${localPath}`);
  }
}

export function upstreamMaterialsIssue(project) {
  try {
    const bytes = upstreamFileReader(project.root)(MATERIALS);
    if (!bytes) return issue("material-collection-required", MATERIALS);
    validateMaterialFiles(project.root, parseMaterials(bytes), { allowMissing: true });
    return null;
  } catch (error) {
    return { ...issue("invalid-materials", MATERIALS), detail: error.message };
  }
}

function mediaIssue(root, media) {
  for (const [path, hash] of Object.entries(media ?? {})) {
    let current;
    try { current = upstreamMediaHash(root, path); } catch { return issue("unreadable-file", path); }
    if (current === null) return issue("missing-file", path);
    if (current !== hash) return issue("hash-mismatch", path);
  }
  return null;
}

function pendingIssue(root) {
  try {
    return pathStat(root, PENDING) ? issue("apply-interrupted", PENDING) : null;
  } catch { return issue("unreadable-journal", PENDING); }
}

export function upstreamBusyIssue(root) {
  try {
    return pendingIssue(root) ?? (pathStat(root, LOCK) ? issue("write-locked", LOCK) : null);
  } catch { return issue("unreadable-lock", LOCK); }
}

function selectedIssue(root, read, stage, projectId, seen = new Set()) {
  if (seen.has(stage)) return null;
  seen.add(stage);
  const path = upstreamManifestPath(stage);
  const { value: manifest, problem: decode } = fileIssueResult(read, path);
  const problem = decode ?? manifestIssue(manifest, { projectId, stage }) ??
    checkHashes(read, manifest.products) ?? checkHashes(read, manifest.inputs) ?? mediaIssue(root, manifest.media);
  if (problem) return problem;
  for (const dep of upstreamAppliedDependencies(stage)) {
    const failed = selectedIssue(root, read, dep, projectId, seen);
    if (failed) return failed;
  }
  return null;
}

export function upstreamSelectionIssue(project, stage, { writing = false } = {}) {
  if (!Object.hasOwn(project.config, "upstream")) return null;
  const busy = () => writing ? pendingIssue(project.root) : upstreamBusyIssue(project.root);
  return upstreamConfigIssue(project.config, project.root) ?? busy() ??
    selectedIssue(project.root, upstreamFileReader(project.root), stage, project.config.upstream.projectId) ?? busy();
}

export function withUpstreamWriteLock(root, write) {
  const path = join(root, LOCK);
  pathStat(root, CACHE.slice(0, -1));
  mkdirSync(dirname(path), { recursive: true });
  try { mkdirSync(path); }
  catch (e) {
    if (e.code === "EEXIST") throw new UserError(upstreamIssueText(issue("write-locked", LOCK)));
    throw e;
  }
  try {
    const problem = pendingIssue(root);
    if (problem) throw new UserError(upstreamIssueText(problem));
    return write();
  } finally { rmdirSync(path); }
}

const must = (problem) => { if (problem) throw new UserError(upstreamIssueText(problem)); };

function baseIssue(read, base) {
  for (const [path, expected] of Object.entries(base)) {
    let bytes;
    try { bytes = read(path); } catch { return issue("unreadable-file", path); }
    if ((bytes === null ? null : sha256(bytes)) !== expected) return issue("base-changed", path);
  }
  return null;
}

function replace(root, path, bytes) {
  const dest = join(root, path);
  const temp = join(dirname(dest), "." + path.split("/").at(-1) + ".part");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(temp, bytes, { flag: "wx" });
  renameSync(temp, dest);
}

// The lock covers both comparison and publication. A failure after journaling leaves a visible stop.
export function applyUpstreamSelection(project, manifest, files, { write = replace, checkApproval }) {
  const { root, config } = project;
  if (!Object.hasOwn(config, "upstream")) must(issue("disabled", "onevideo.json"));
  must(upstreamConfigIssue(config));
  if (!upstreamStage(manifest?.stage)) must(issue("invalid-manifest", "stage"));
  const { stage } = manifest;
  const sidecar = upstreamManifestPath(stage);
  must(manifestIssue(manifest, { projectId: config.upstream.projectId, stage }));
  const read = upstreamFileReader(root);
  return withUpstreamWriteLock(root, () => {
    must(checkHashes(read, manifest.inputs));
    must(mediaIssue(root, manifest.media));
    for (const dep of upstreamAppliedDependencies(stage)) must(selectedIssue(root, read, dep, config.upstream.projectId));
    must(checkApproval(stage, manifest.media));
    if (!keysMatch(files, STAGES[stage].products)) must(issue("unexpected-products", stage));
    must(checkHashes((path) => files[path], manifest.products));
    must(baseIssue(read, manifest.base));
    const previous = read(sidecar);
    const old = previous === null ? null : fileIssueResult(read, sidecar).value;
    if (previous !== null) must(manifestIssue(old, { projectId: config.upstream.projectId, stage, replacing: true }));
    for (const [path, next] of Object.entries(manifest.products)) {
      const current = manifest.base[path];
      if (current !== null && current !== next && old?.products[path] !== current) must(issue("edited-product", path));
    }
    replace(root, PENDING, canonicalJson({ version: 1, projectId: config.upstream.projectId, stage, runId: manifest.runId, base: manifest.base }));
    for (const [path, bytes] of Object.entries(files)) write(root, path, bytes);
    must(checkHashes(read, manifest.products));
    replace(root, sidecar, canonicalJson(manifest));
    unlinkSync(join(root, PENDING));
  });
}

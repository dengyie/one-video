import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { loadProject, pipelineDef, readJson, writeJson } from "../cli/lib/core/project.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { applyUpstreamStage, approveStage, directorIntentApprovalIssue, productsHash, stageStatus } from "../cli/lib/core/state.mjs";
import {
  canonicalJson, replayUpstreamRun, sha256, upstreamCacheStatus, upstreamFileReader,
  upstreamManifestPath, withUpstreamWriteLock,
} from "../cli/lib/core/upstream-state.mjs";
import { fixtureMaterials, ROOT, scriptApprovalArgs } from "./helpers.mjs";

const example = (...path) => join(ROOT, "examples", "leap-year-intent", ...path);
const topic = "plan/upstream/topic.json";
const research = "plan/research.json";
const proposal = "plan/proposal.md";
const intent = "plan/intent.json";
const script = "plan/script.json";
const shots = "plan/upstream/shots.json";
const assets = "plan/assets.json";
const storyboard = "plan/storyboard.json";
const selected = upstreamManifestPath;
const pending = "plan/upstream/pending.json";

function workspace(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "ov-upstream-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeJson(join(root, "onevideo.json"), {
    ...readJson(example("onevideo.json")), upstream: { version: 1, projectId: "test-project" }, ...overrides,
  });
  writeJson(join(root, "plan/materials.json"), fixtureMaterials());
  return loadProject(root);
}

function put(project, path, bytes) {
  const file = join(project.root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

function candidate(project, stage, files, inputs = [], runId = "candidate-" + stage) {
  const read = upstreamFileReader(project.root);
  const digest = (path) => {
    const bytes = read(path);
    return bytes === null ? null : sha256(bytes);
  };
  const manifest = {
    version: 1, projectId: project.config.upstream.projectId, stage, runId,
    inputs: Object.fromEntries(inputs.map((path) => [path, digest(path)])),
    products: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, sha256(bytes)])),
    base: Object.fromEntries([...Object.keys(files), selected(stage)].map((path) => [path, digest(path)])),
  };
  return { manifest, files };
}

const apply = (project, cand, options) => applyUpstreamStage(project, cand.manifest, cand.files, options);
const pipeline = (project) => pipelineDef(project.config.pipeline, project.config);
const row = (project, stage) => stageStatus(project, pipeline(project)).find(({ id }) => stage === id);
const approve = (project, stage) => approveStage(project, pipeline(project), stage, undefined,
  stage === "script" ? { reviewed: scriptApprovalArgs(project.root)[1] } : undefined);
const planFile = (path) => readFileSync(example(path));
const ov = (project, ...args) => spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), ...args], {
  cwd: project.root, encoding: "utf8", env: { ...process.env, ONEVIDEO_WORKERS: "" },
});

function throughResearch(project) {
  apply(project, candidate(project, "topic", { [topic]: "{}" }));
  apply(project, candidate(project, "research", { [research]: planFile(research) }, [topic, selected("topic"), "plan/materials.json"]));
  approve(project, "research");
}

function proposalCandidate(project, runId, proposalBytes = planFile(proposal)) {
  return candidate(project, "proposal", { [proposal]: proposalBytes, [intent]: planFile(intent) }, [research, selected("research")], runId);
}

function fixture(name) {
  const folder = join(ROOT, "tests", "fixtures", "upstream");
  const run = readJson(join(folder, name, "run.json"));
  const map = new Map([
    [run.inputs.path, readFileSync(join(folder, name, "inputs.json"))],
    [run.replay.response.path, readFileSync(join(folder, name, "response.json"))],
    ["plan/upstream/evidence/evidence.json", readFileSync(join(folder, name, "evidence.json"))],
    ["plan/upstream/evidence/image.svg", readFileSync(join(folder, "image.svg"))],
  ]);
  const { projectId, stage, runId, versions, requestSha256 } = run;
  return {
    run, expected: { projectId, stage, runId, versions, requestSha256 }, map,
    readFrozen: (path) => map.get(path) ?? null,
    projectResponse: ({ response }) => JSON.parse(response.toString()),
  };
}

test("normal and conflicting bundles replay offline, but only the normal one is reusable", () => {
  for (const [name, count] of [["normal", 1], ["conflict", 0]]) {
    const args = fixture(name);
    const result = replayUpstreamRun(args);
    assert.equal(result.status, "replayed", JSON.stringify(result));
    assert.equal(result.projection.confirmedClaims.length, count);
    assert.equal(result.projection.openQuestions.length, 1 - count);
    const evidence = JSON.parse(args.readFrozen("plan/upstream/evidence/evidence.json"));
    assert.deepEqual([...new Set(evidence.sources.map(({ period }) => period))], ["2023", "2024"]);
    assert.equal(evidence.imageCandidate.usableAsEvidence, false);
    assert.equal(evidence.imageCandidate.authenticity, "unverified");
    assert.equal(upstreamCacheStatus(args, args.readFrozen).status, count ? "hit" : "miss");
    assert.equal(args.run.replay.response.sha256, result.manifest.products[topic]);
  }
});

test("replay compares identity, revisions, request, frozen hashes and semantic projection", () => {
  const args = fixture("normal");
  assert.equal(canonicalJson({ z: [4, 3], 2: "中文", 10: 0 }), '{"10":0,"2":"中文","z":[4,3]}');
  assert.equal(replayUpstreamRun({ ...args, run: { ...args.run, version: 2 } }).code, "unsupported-version");
  assert.equal(replayUpstreamRun({ ...args, expected: { ...args.expected, projectId: "another" } }).code, "wrong-project");
  assert.equal(replayUpstreamRun({ ...args, expected: { ...args.expected, runId: "another" } }).code, "wrong-candidate");
  assert.equal(replayUpstreamRun({ ...args, expected: { ...args.expected, versions: {} } }).code, "revision-mismatch");
  assert.equal(replayUpstreamRun({ ...args, expected: { ...args.expected, requestSha256: "not-this-request" } }).code, "request-mismatch");
  assert.equal(replayUpstreamRun({ ...args, projectResponse: () => ({}) }).code, "projection-mismatch");
  assert.equal(upstreamCacheStatus(args, (path) => path === topic ? Buffer.from("existing file") : args.readFrozen(path)).code, "base-changed");
  assert.equal(upstreamCacheStatus(args, () => null).code, "missing-file");
  const responsePath = args.run.replay.response.path;
  args.map.set(responsePath, Buffer.from("{}"));
  assert.equal(replayUpstreamRun(args).code, "hash-mismatch");
  args.map.delete(responsePath);
  assert.equal(replayUpstreamRun(args).code, "missing-file");
  const run = { ...args.run, replay: { status: "incomplete", reason: "licence forbids snapshot" } };
  assert.deepEqual(replayUpstreamRun({ ...args, run, readFrozen: assert.fail }), {
    status: "incomplete", code: "replay-incomplete", reason: "licence forbids snapshot",
  });
});

test("unknown versions, missing indexes, wrong projects and changed bytes cannot pass", (t) => {
  const project = workspace(t);
  throughResearch(project);
  const planned = proposalCandidate(project);
  apply(project, planned);
  const accepted = ov(project, "approve", "proposal");
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(directorIntentApprovalIssue(project), null);
  const state = readFileSync(project.paths.state);
  const sidecar = upstreamFileReader(project.root)(selected("proposal"));
  for (const [replacement, code] of [
    [null, "missing-file"],
    [{ ...planned.manifest, version: 2 }, "unsupported-version"],
    [{ ...planned.manifest, projectId: "foreign" }, "wrong-project"],
    [{ ...planned.manifest, products: { ...planned.manifest.products, [proposal]: "a".repeat(64) } }, "hash-mismatch"],
  ]) {
    if (replacement === null) rmSync(join(project.root, selected("proposal")));
    else put(project, selected("proposal"), canonicalJson(replacement));
    assert.equal(row(project, "proposal").status, "stale");
    assert.match(directorIntentApprovalIssue(project), new RegExp(code));
    assert.throws(() => approve(project, "proposal"), new RegExp(code));
    assert.deepEqual(readFileSync(project.paths.state), state);
  }
  put(project, selected("proposal"), sidecar);
  put(project, topic, '{ "new": true }');
  assert.match(directorIntentApprovalIssue(project), /hash-mismatch: plan\/upstream\/topic.json/);
  assert.match(row({ ...project, config: { ...project.config, upstream: { version: 17 } } }, "research").reason, /unsupported-version/);
  assert.equal(directorIntentApprovalIssue({ ...project, config: { ...project.config, fiction: true } }).includes("unsupported-project"), true);
});

test("replacing old research requires a material manifest and material changes stale research approval", (t) => {
  const project = workspace(t);
  throughResearch(project);
  const manifestPath = selected("research");
  const previous = readJson(join(project.root, manifestPath));
  delete previous.inputs["plan/materials.json"];
  writeJson(join(project.root, manifestPath), previous);
  assert.match(row(project, "research").reason, /missing-dependency: plan\/materials\.json/);
  const replacement = candidate(project, "research", { [research]: planFile(research) },
    [topic, selected("topic"), "plan/materials.json"], "replacement-research");
  apply(project, replacement);
  approve(project, "research");
  assert.equal(row(project, "research").status, "approved");
  const changed = fixtureMaterials();
  changed.sources[0].notes = "A revised interpretation.";
  writeJson(join(project.root, "plan/materials.json"), changed);
  assert.match(row(project, "research").reason, /hash-mismatch: plan\/materials\.json/);
  assert.equal(row(project, "research").status, "stale");
});

test("only selected dependencies stale approvals; an assets lock edit stops storyboard, not script", (t) => {
  const project = workspace(t);
  assert.throws(() => apply(project, candidate(project, "research", { [research]: "{}" })), /missing-dependency/);
  apply(project, candidate(project, "topic", { [topic]: "{}" }));
  apply(project, candidate(project, "research", { [research]: planFile(research) }, [topic, selected("topic"), "plan/materials.json"]));
  assert.throws(() => apply(project, proposalCandidate(project)), /approval-required: research/);
  approve(project, "research");
  apply(project, proposalCandidate(project));
  approve(project, "proposal");
  apply(project, candidate(project, "script", { [script]: planFile(script) },
    [proposal, intent, selected("proposal"), "onevideo.json", research, selected("research"), "plan/materials.json"]));
  approve(project, "script");
  apply(project, candidate(project, "shots", { [shots]: "{}" }, [script, selected("script")]));
  put(project, assets, '{"items":[]}');
  const board = candidate(project, "storyboard", { [storyboard]: planFile(storyboard) }, [shots, selected("shots"), assets]);
  assert.throws(() => apply(project, board), /approval-required: assets/);
  approve(project, "assets");
  apply(project, board);
  approve(project, "storyboard");
  put(project, ".onevideo/upstream/runs/unselected/response.json", "revised draft");
  assert.equal(row(project, "storyboard").status, "approved");
  put(project, assets, '{"items": []}');
  assert.equal(row(project, "research").status, "approved");
  assert.equal(row(project, "script").status, "approved");
  assert.equal(row(project, "storyboard").status, "stale");
  assert.equal(row(project, "preview").blocked, true);
});

test("same-path candidates, manual edits, contention and interrupted writes fail closed", (t) => {
  const project = workspace(t);
  throughResearch(project);
  const first = proposalCandidate(project, "first");
  const competing = proposalCandidate(project, "competing", "competing");
  apply(project, first);
  approve(project, "proposal");
  const state = readFileSync(project.paths.state);
  assert.throws(() => apply(project, competing), /base-changed/);
  const updated = proposalCandidate(project, "updated", "updated");
  assert.throws(() => apply(project, { ...updated, files: { ...updated.files, [proposal]: "wrong bytes" } }), /hash-mismatch/);
  put(project, proposal, "editor's draft");
  assert.throws(() => apply(project, proposalCandidate(project, "overwrite")), /edited-product/);
  put(project, proposal, first.files[proposal]);
  assert.throws(() => apply(project, { ...updated, manifest: { ...updated.manifest, projectId: "another" } }), /wrong-project/);
  withUpstreamWriteLock(project.root, () => {
    assert.match(row(project, "proposal").reason, /write-locked/);
    assert.throws(() => apply(project, updated), /write-locked/);
    const result = ov(project, "approve", "proposal");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /write-locked/);
  });
  const originalSidecar = readFileSync(join(project.root, selected("proposal")));
  assert.throws(() => apply(project, updated, {
    write(root, path, bytes) {
      if (path === intent) throw new Error("simulated rename failure");
      writeFileSync(join(root, path), bytes);
      assert.match(directorIntentApprovalIssue(project), /apply-interrupted/);
    },
  }), /simulated rename failure/);
  assert.equal(readFileSync(join(project.root, proposal), "utf8"), "updated");
  assert.deepEqual(readFileSync(join(project.root, selected("proposal"))), originalSidecar);
  assert.equal(existsSync(join(project.root, pending)), true);
  assert.equal(row(project, "proposal").status, "stale");
  assert.throws(() => approve(project, "proposal"), /apply-interrupted/);
  assert.throws(() => apply(project, updated), /apply-interrupted/);
  assert.deepEqual(readFileSync(project.paths.state), state);
});

for (const config of [
  { pipeline: "documentary", directorIntent: true },
  { pipeline: "data-explainer", directorIntent: true },
  { pipeline: "shorts", aspect: "9:16", directorIntent: false, fiction: true },
]) {
  test(`legacy ${config.pipeline} config, saved approvals, status and build plan are unchanged`, (t) => {
    const project = workspace(t, { ...config, upstream: undefined });
    assert.deepEqual(validateNamed("project", project.config), []);
    const isFiction = config.fiction === true;
    const id = isFiction ? "script" : "proposal";
    const files = isFiction ? [script] : [proposal, intent, research];
    for (const path of files) put(project, path, planFile(path));
    const legacyHash = createHash("sha1");
    for (const path of files) legacyHash.update(path).update(planFile(path));
    const hash = legacyHash.digest("hex").slice(0, 16);
    const stageRecord = { hash, at: "2025-02-01T00:00:00Z" };
    writeJson(project.paths.state, { stages: { [id]: stageRecord } });
    assert.equal(productsHash(project.root, files), hash);
    const state = readFileSync(project.paths.state);
    const status = ov(project, "status");
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, new RegExp(`${id} +approved`));
    if (isFiction) assert.match(status.stdout, /research +optional/);
    const plan = ov(project, "build", "--plan", "--json");
    assert.equal(plan.status, 0, plan.stderr);
    const steps = JSON.parse(plan.stdout).stages;
    assert.equal(steps.find((s) => s.id === (isFiction ? "voice" : "proposal")).action, isFiction ? "run" : "reuse");
    assert.deepEqual(readFileSync(project.paths.state), state);
    assert.deepEqual(readdirSync(project.root).sort(), ["onevideo.json", "plan", "state.json"]);
    const approved = ov(project, "approve", id);
    assert.equal(approved.status, 0, approved.stderr);
    assert.match(approved.stdout, new RegExp(hash));
    assert.deepEqual(Object.keys(readJson(project.paths.state)), ["stages"]);
    assert.equal(readJson(project.paths.state).stages[id].hash, hash);
    assert.match(ov(project, "--help").stdout, /^\s+upstream topic /m);
    const upstream = ov(project, "upstream", "topic", "--brief", "brief.json", "--plan");
    assert.equal(upstream.status, 1);
    assert.match(upstream.stderr, /upstream is not enabled/);
  });
}

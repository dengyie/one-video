import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { archiveFiles } from "../cli/lib/archive/index.mjs";
import { searchMaterials } from "../cli/lib/core/materials.mjs";
import { sha256 } from "../cli/lib/core/upstream-state.mjs";
import { estimatedTimings, fixtureMaterials, ROOT } from "./helpers.mjs";

const fixture = (path) => readFileSync(join(ROOT, "tests/fixtures/upstream", path));
const sourcePath = "plan/upstream/evidence/sources.json";
const mediaPath = "public/assets/illustration.svg";
const scriptPath = "plan/script.json";
const shotPath = "plan/upstream/shots.json";
const assetsPath = "plan/assets.json";
const manifestPath = (stage) => `plan/upstream/${stage}.inputs.json`;
const pendingPath = "plan/upstream/pending.json";

function workspace(t, type = "normal") {
  const root = mkdtempSync(join(tmpdir(), "ov-flow-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, value) => {
    const dest = join(root, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  };
  const get = (path) => readFileSync(join(root, path));
  const remove = (path) => rmSync(join(root, path));
  const json = (path) => JSON.parse(get(path));
  const snapshot = () => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map(({ parentPath, name }) => {
      const path = join(parentPath, name).slice(root.length + 1);
      return [path, sha256(get(path))];
    }));
  const ov = (exit, ...args) => {
    const res = spawnSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), ...args], {
      cwd: root, encoding: "utf8", timeout: 15_000, env: {
        ...process.env, ONEVIDEO_WORKERS: "forbidden-worker", ONEVIDEO_ON_WORKER: "",
        ONEVIDEO_API_BASE: "", UPSTREAM_FIXTURE_KEY: "fixture-only", PATH: join(root, "bin") + delimiter + process.env.PATH,
        NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${join(root, "no-fetch.mjs")}`].filter(Boolean).join(" "),
      },
    });
    assert.equal(res.status, exit, res.error?.message ?? (res.stderr || res.stdout));
    return res;
  };
  const up = (exit, ...args) => JSON.parse(ov(exit, "upstream", ...args, "--json").stdout);
  const plan = () => up(0, "plan");
  const next = (exit, ...args) => up(exit, "next", ...args);
  const execute = (stage, ...args) => next(0, "--execute", stage, ...args);
  const apply = (stage, runId, ...args) => up(0, stage, "--apply", runId, ...args);
  const review = (stage) => {
    const hash = stage === "script" ? /--reviewed ([a-f0-9]{16})/.exec(ov(0, "upstream", "script", "--review").stdout)[1] : null;
    return ov(0, "approve", stage, "--reviewer", "独立审阅员", ...(hash ? ["--reviewed", hash] : []));
  };
  const config = {
    ...JSON.parse(readFileSync(join(ROOT, "examples/leap-year-intent/onevideo.json"))),
    targetSeconds: 44, upstream: { version: 1, projectId: "offline-flow" },
    llm: { baseUrl: "https://relay.example/v1", keyEnv: "UPSTREAM_FIXTURE_KEY", models: ["flow-fixture"] },
    cost: { budgetUsd: 1, ratesUsd: { "llm/flow-fixture": 0.01 } },
  };
  put("onevideo.json", config);
  const sample = JSON.parse(fixture(`${type}/evidence.json`));
  put("brief.json", {
    version: 1, scope: "纸本借阅统计", audience: "中文观众", durationMinutes: 1,
    timeWindow: { start: "2022-01-01", end: "2025-12-31" }, exclusions: [], seedLeads: [],
  });
  put("topic-response.json", { candidates: [{
    question: sample.topic, angle: "按年对照", difficulty: "核对馆藏统计口径", minimumSources: ["官方年报"],
    conflictRisk: "不同口径", evidenceGaps: [], sourceLeads: ["图书馆年报"], scopeFit: true, referenceDate: sample.asOf,
    ratings: Object.fromEntries(["answerability", "audienceValue", "evidenceAvailability", "timeliness", "visualFeasibility"]
      .map((key) => [key, { score: 4, reason: "有候选资料待复核" }])),
  }] });
  mkdirSync(join(root, "bin"));
  const script = `#!${process.execPath}
const fs = require("node:fs");
const request = fs.readFileSync(0, "utf8");
fs.appendFileSync("model-calls", "fixture\\n");
if (!request.includes('url = "https://relay.example/v1/chat/completions"') || fs.existsSync("model-error")) process.exit(22);
process.stdout.write(JSON.stringify({ choices: [{ message: { content: fs.readFileSync("topic-response.json", "utf8") } }] }) + "\\n200");
`;
  writeFileSync(join(root, "bin/curl"), script, { mode: 0o755 });
  writeFileSync(join(root, "bin/ssh"), `#!${process.execPath}\nrequire("node:fs").appendFileSync("worker-called", "unexpected"); process.exit(1);\n`, { mode: 0o755 });
  put("no-fetch.mjs", `import { appendFileSync } from "node:fs";
globalThis.fetch = () => {
  appendFileSync("network-called", "unexpected");
  throw new Error("Unexpected network fetch in the offline fixture");
};
`);
  const observations = new Map();
  const sources = sample.sources.map((row) => {
    const snapshot = `.onevideo/upstream/sources/${row.id}.txt`;
    const body = `${row.locator}：纸本外借 ${row.value}${sample.unit}；${row.quote}`;
    put(snapshot, body);
    const group = observations.get(row.period) ?? [];
    group.push({ source: row.id, raw: String(row.value), locator: { kind: "table", label: row.locator, start: 0, end: body.length },
      basis: { unit: sample.unit, denominator: "全馆纸本外借", basePeriod: "不适用" }, observedOn: `${row.period}-12-31`, relation: "support" });
    observations.set(row.period, group);
    return {
      id: row.id, url: `https://data.example.org/${row.id}.txt`, title: row.locator, publisher: row.publisher,
      author: "unknown", publishedOn: row.published, kind: "official", origin: null, snapshot,
      license: { terms: "synthetic", excerpt: true, snapshot: true },
    };
  });
  const worksheet = { version: 1, asOf: sample.asOf, sources, facts: [...observations].map(([period, entries]) => ({
    id: `loans-${period}`, key: true, scope: { entity: "青鹭港市立图书馆", metric: "纸本外借", region: "青鹭港", period },
    observations: entries,
  })) };
  put(sourcePath, worksheet);
  put("plan/materials.json", fixtureMaterials(worksheet.sources));
  const draft = JSON.parse(fixture("normal/script-response.json"));
  draft.scenes = draft.scenes.filter(({ id }) => id !== "compare");
  put("script-draft.json", draft);
  const shots = JSON.parse(fixture("normal/shot-response.json"));
  shots.scenes[0].shots[0].cue = "到底能从证据里看出什么";
  for (const scene of shots.scenes.slice(1)) scene.shots[0].cue = "纸本外借为";
  shots.scenes.push({ ...shots.scenes[0], id: "wrap", sceneType: "title",
    shots: [{ ...shots.scenes[0].shots[0], id: "limits", cue: "又有哪些边界", assetNeed: null }] });
  put("shot-plan.json", shots);
  const topic = () => execute("topic", "--brief", "brief.json", "--allow-network");
  const selectTopic = ({ runId, candidates }) => apply("topic", runId, "--select", candidates[0].id);
  return { root, put, get, remove, json, snapshot, ov, up, plan, next, execute, apply, review, config, worksheet, topic, selectTopic };
}

const candidateGates = {
  topic: { input: "brief.json", product: "plan/upstream/topic.json" },
  research: { input: "plan/upstream/topic.json", product: "plan/research.json" },
  proposal: { input: "plan/research.json", product: "plan/intent.json", prerequisite: "research" },
  script: { input: "plan/intent.json", product: scriptPath, prerequisite: "proposal" },
  shots: { input: scriptPath, product: shotPath, prerequisite: "script" },
  storyboard: { input: shotPath, product: "plan/storyboard.json", prerequisite: "assets" },
};

function withChangedBytes(w, path, check) {
  const bytes = w.get(path);
  w.put(path, Buffer.concat([bytes, Buffer.from("\n")]));
  const faulted = w.snapshot();
  try {
    check();
    assert.deepEqual(w.snapshot(), faulted, path);
  } finally { w.put(path, bytes); }
}

function withoutApproval(w, stage, check) {
  const bytes = w.get("state.json");
  const state = JSON.parse(bytes);
  assert.ok(state.stages[stage], stage);
  delete state.stages[stage];
  w.put("state.json", state);
  const faulted = w.snapshot();
  try {
    check();
    assert.deepEqual(w.snapshot(), faulted, stage);
  } finally { w.put("state.json", bytes); }
}

function checkReviewStop(w, stage, following) {
  const before = w.snapshot();
  const report = w.plan();
  assert.equal(report.next.stage, stage);
  assert.equal(report.next.action, "approve");
  assert.equal(report.stages.find((row) => row.stage === stage).approval.current, false);
  assert.match(w.next(1, "--execute", following).reason, /current stop is approve/);
  assert.deepEqual(w.snapshot(), before);
}

function checkCandidateFaults(w, stage, run, { consume, consumeWithChangedInput } = {}) {
  const { input, product, prerequisite } = candidateGates[stage];
  const base = w.snapshot();
  const args = ["upstream", stage, "--apply", run.runId,
    ...(stage === "topic" ? ["--select", run.candidates[0].id] : [])];
  const applyError = (pattern) => {
    const { stdout, stderr } = w.ov(1, ...args, "--json");
    assert.match(stdout ? JSON.parse(stdout).reason : stderr, pattern);
  };
  const reportedCandidate = (exit = 0) => w.up(exit, "plan").candidates.find(({ runId }) => runId === run.runId);
  const runRecord = w.json(run.runPath);
  withChangedBytes(w, input, () => {
    const candidate = reportedCandidate(stage === "research" ? 1 : 0);
    assert.equal(candidate.status, "stale");
    assert.match(candidate.reason, /hash-mismatch/);
    applyError(/hash-mismatch/);
    consumeWithChangedInput?.();
  });
  withChangedBytes(w, runRecord.replay.response.path, () => {
    assert.equal(reportedCandidate().code, "hash-mismatch");
    assert.equal(w.up(1, stage, "--replay", run.runId).status, "blocked");
    applyError(/hash-mismatch/);
  });
  if (prerequisite) withoutApproval(w, prerequisite, () => {
    applyError(new RegExp(`approval-required: ${prerequisite}`));
  });

  const part = join(dirname(product), `.${basename(product)}.part`);
  w.put(part, "interrupted output");
  assert.match(w.ov(1, ...args).stderr, /EEXIST/);
  const journal = w.json(pendingPath);
  assert.equal(journal.stage, stage);
  assert.equal(journal.runId, run.runId);
  const interrupted = w.snapshot();
  assert.equal(w.next(1).next.code, "apply-interrupted");
  applyError(/apply-interrupted/);
  const build = JSON.parse(w.ov(0, "build", "--plan", "--json").stdout);
  assert.match(build.stages.find(({ id }) => id === "upstream").reason, /apply-interrupted/);
  consume?.();
  assert.deepEqual(w.snapshot(), interrupted);
  for (const [path, hash] of Object.entries(journal.base)) {
    if (hash === null && Object.hasOwn(interrupted, path)) w.remove(path);
    else if (hash !== null) assert.equal(sha256(w.get(path)), hash, path);
  }
  w.remove(part);
  w.remove(pendingPath);
  assert.deepEqual(w.snapshot(), base);
}

test("materials are the first stop and research can only use collected URLs", (t) => {
  const w = workspace(t);
  const path = "plan/materials.json";
  const initial = w.json(path);
  w.remove(path);
  assert.equal(w.plan().stages[0].stage, "materials");
  assert.equal(w.plan().next.action, "collect-materials");
  assert.match(w.ov(1, "upstream", "topic", "--brief", "brief.json", "--plan").stderr, /material-collection-required/);
  assert.match(w.ov(1, "tts", "--sample").stderr, /material-collection-required/);
  assert.match(w.ov(1, "upstream", "materials", "run", "--query", "Pokémon").stderr, /--allow-network/);
  w.put("materials.json", initial);
  w.ov(0, "upstream", "materials", "run", "--import", "materials.json");
  const source = { id: "art", type: "official-art", title: "Key art", url: "https://example.org/art",
    localPath: "materials/art.png", license: "Permission pending", attribution: "Illustrator", notes: "Visual reference only." };
  w.put("material.json", source);
  assert.match(w.ov(1, "upstream", "materials", "add", "--import", "material.json").stderr, /missing material file/);
  assert.deepEqual(w.json(path), initial);
  w.put(source.localPath, "offline fixture bytes");
  w.ov(0, "upstream", "materials", "add", "--import", "material.json");
  assert.deepEqual(JSON.parse(w.ov(0, "upstream", "materials", "list").stdout).sources.at(-1), source);
  assert.match(w.ov(1, "upstream", "materials", "add", "--import", "material.json").stderr, /IDs must be unique/);
  w.selectTopic(w.topic());
  const worksheet = structuredClone(w.worksheet);
  worksheet.sources[0].url = "https://example.org/not-collected";
  w.put(sourcePath, worksheet);
  assert.match(w.next(1, "--execute", "research").reason, /not in plan\/materials\.json/);
  assert.equal(w.snapshot()["network-called"], undefined);
});

test("material import rejects a manifest that would exceed the on-disk limit", (t) => {
  const w = workspace(t);
  const manifest = { version: 1, sources: Array.from({ length: 100 }, (_, i) => ({
    id: `source-${i}`, url: `https://example.org/${i}`, type: "webpage", title: "图".repeat(820),
    attribution: "人".repeat(820), notes: "字".repeat(1750), license: "Reference only",
  })) };
  const limit = 1024 * 1024;
  const fill = Math.floor((limit - 1 - Buffer.byteLength(JSON.stringify(manifest))) / manifest.sources.length);
  for (const source of manifest.sources) source.notes += "x".repeat(fill);
  const compact = JSON.stringify(manifest);
  assert.ok(Buffer.byteLength(compact) < limit);
  assert.ok(Buffer.byteLength(JSON.stringify(manifest, null, 2) + "\n") > limit);
  w.put("oversized-materials.json", compact);
  const original = w.get("plan/materials.json");
  assert.match(w.ov(1, "upstream", "materials", "run", "--import", "oversized-materials.json").stderr, /exceeds 1 MiB/);
  assert.deepEqual(w.get("plan/materials.json"), original);
});

test("image discovery adapts a licensing-aware provider without downloading candidates", async () => {
  const { sources, errors } = await searchMaterials("Pokémon", async (query, options) => {
    assert.equal(query, "Pokémon");
    assert.deepEqual(options, { kind: "image", providers: ["wikimedia", "openverse"], limit: 8 });
    return { results: [{ source: "https://example.org/image", url: "https://example.org/image.png",
      title: "Illustration", author: "Artist", license: "CC BY 4.0" }], errors: [] };
  });
  assert.deepEqual(errors, []);
  assert.equal(sources[0].mediaUrl, "https://example.org/image.png");
  assert.equal(sources[0].license, "CC BY 4.0");
  assert.equal(sources[0].attribution, "Artist");
  assert.equal(sources[0].localPath, undefined);
});

test("U5 resumes at each human stop and hands the reviewed offline branch to existing commands", async (t) => {
  const w = workspace(t);
  const initial = w.snapshot();
  const first = w.plan();
  assert.deepEqual(w.next(0), first);
  assert.equal(first.next.stage, "topic");
  assert.equal(first.cost.topic.status, "authorized");
  assert.match(w.next(1, "--execute", "topic", "--brief", "brief.json").reason, /--allow-network/);
  assert.match(w.ov(1, "build", "--mode", "release", "--force").stderr, /upstream.*storyboard/);
  assert.match(w.ov(1, "assets", "fetch").stderr, /upstream.*script/);
  const blockedBuild = JSON.parse(w.ov(0, "build", "--plan", "--json").stdout);
  assert.equal(blockedBuild.stages.find(({ id }) => id === "upstream").action, "blocked");
  assert.deepEqual(w.snapshot(), initial);
  const failed = w.topic();
  const candidate = w.plan();
  assert.equal(candidate.next.runId, failed.runId);
  assert.equal(candidate.next.action, "select");
  assert.match(w.next(1, "--execute", "topic", "--brief", "brief.json", "--allow-network").reason, /current stop is select/);
  const cached = `.onevideo/upstream/runs/${failed.runId}/response.txt`;
  const original = w.get(cached);
  w.put(cached, "tampered");
  assert.equal(w.plan().candidates.find(({ runId }) => runId === failed.runId).code, "hash-mismatch");
  w.put(cached, original);
  await t.test("topic selection gate", () => checkCandidateFaults(w, "topic", failed));
  w.selectTopic(failed);
  assert.equal(w.plan().next.stage, "research");
  for (const stage of ["research", "proposal", "script", "shots"]) {
    const args = stage === "script" ? ["--import", "script-draft.json"] : stage === "shots" ? ["--import", "shot-plan.json"] : [];
    const before = w.snapshot()["state.json"];
    const run = w.execute(stage, ...args);
    assert.equal(run.status, "awaiting-selection");
    assert.equal(w.plan().next.action, "select");
    assert.match(w.next(1, "--execute", stage).reason, /current stop is select/);
    await t.test(`${stage} selection and prerequisite gate`, () => checkCandidateFaults(w, stage, run));
    w.apply(stage, run.runId);
    assert.equal(w.snapshot()["state.json"], before);
    if (stage === "shots") continue;
    assert.equal(w.plan().next.action, "approve");
    assert.match(w.next(1, "--execute", stage).reason, /current stop is approve/);
    checkReviewStop(w, stage, { research: "proposal", proposal: "script", script: "shots" }[stage]);
    if (stage === "script") assert.match(w.ov(1, "assets", "fetch").stderr, /approval-required: script/);
    w.review(stage);
  }
  assert.equal(w.plan().next.action, "prepare-assets");
  w.put(assetsPath, { items: [
    { id: "illustration", kind: "image", file: "assets/illustration.svg", license: "own" },
    { id: "unused", kind: "image", file: "assets/unused.svg", license: "own" },
  ] });
  const unusedMedia = "public/assets/unused.svg";
  w.put(mediaPath, fixture("image.svg"));
  w.put(unusedMedia, fixture("image.svg"));
  w.ov(0, "assets", "fetch");
  checkReviewStop(w, "assets", "storyboard");
  await t.test("asset preparation and review gate", () => {
    const shots = w.up(0, "shots", "--import", "shot-plan.json");
    checkCandidateFaults(w, "shots", shots, {
      consume: () => assert.match(w.ov(1, "depth", "--force").stderr, /apply-interrupted/),
      consumeWithChangedInput: () => assert.match(w.ov(1, "assets", "fetch").stderr, /hash-mismatch: plan\/script\.json/),
    });
    withoutApproval(w, "script", () => assert.match(w.ov(1, "assets", "fetch").stderr, /approval-required: script/));
  });
  w.review("assets");
  w.put("selection.json", { version: 1, shotPlanSha256: sha256(w.get(shotPath)), scenes: [
    { id: "hook", type: "media", assetId: "illustration", fit: "cover", portraitFit: "contain" },
    { id: "first-year", type: "stat-cards" }, { id: "next-year", type: "stat-cards" }, { id: "wrap", type: "title" },
  ] });
  await t.test("changed media requires renewed asset approval before the first storyboard", () => {
    const original = w.get(mediaPath);
    w.put(mediaPath, Buffer.concat([original, Buffer.from("\n")]));
    const changed = w.snapshot();
    const plan = w.plan();
    assert.equal(plan.next.stage, "storyboard");
    assert.match(w.next(1, "--execute", "storyboard", "--import", "selection.json").reason, /onevideo approve assets/);
    assert.deepEqual(w.snapshot(), changed);
    w.review("assets");
    assert.equal(w.plan().next.stage, "storyboard");
    w.put(mediaPath, original);
    w.review("assets");
  });
  const board = w.execute("storyboard", "--import", "selection.json");
  await t.test("changed and restored storyboard media require review against the latest asset approval", () => {
    const original = w.get(mediaPath);
    const approve = () => {
      const plan = w.plan();
      assert.deepEqual(plan.next.command, ["approve", "assets"]);
      assert.equal(plan.stages.find(({ stage }) => stage === "assets").approval.current, false);
      w.ov(0, ...plan.next.command, "--reviewer", "独立审阅员");
    };
    w.put(mediaPath, Buffer.concat([original, Buffer.from("\n")]));
    approve();
    assert.equal(w.plan().next.action, "generate");
    w.put(mediaPath, original);
    approve();
    const { next } = w.plan();
    assert.deepEqual(next.command, ["upstream", "storyboard", "--apply", board.runId]);
    w.ov(0, ...next.command);
    w.remove("plan/storyboard.json");
    w.remove(manifestPath("storyboard"));
  });
  await t.test("unused missing catalog media does not block the first storyboard candidate", () => {
    const original = w.get(unusedMedia);
    w.remove(unusedMedia);
    const missing = w.snapshot();
    try {
      assert.match(w.ov(1, "approve", "assets").stderr, /"unused" needs an available local media file/);
      const plan = w.plan();
      assert.equal(plan.next.stage, "storyboard");
      assert.equal(plan.next.action, "select");
      assert.equal(plan.next.runId, board.runId);
      assert.deepEqual(w.snapshot(), missing);
      assert.equal(JSON.parse(w.ov(0, ...plan.next.command, "--json").stdout).approved, false);
      w.remove("plan/storyboard.json");
      w.remove(manifestPath("storyboard"));
      assert.deepEqual(w.snapshot(), missing);
    } finally { w.put(unusedMedia, original); }
  });
  await t.test("missing selected media allows a replacement storyboard using available approved media", () => {
    const original = w.get(mediaPath);
    const selection = w.json("selection.json");
    selection.scenes[0].assetId = "unused";
    w.put("alternate-selection.json", selection);
    w.remove(mediaPath);
    try {
      const { next } = w.plan();
      assert.deepEqual(next.command, ["upstream", "next", "--execute", "storyboard", "--import", "<selection.json>"]);
      const alternate = JSON.parse(w.ov(0, ...next.command.slice(0, -1), "alternate-selection.json", "--json").stdout);
      assert.equal(alternate.status, "awaiting-selection");
      const apply = w.plan().next.command;
      assert.deepEqual(apply, ["upstream", "storyboard", "--apply", alternate.runId]);
      assert.equal(JSON.parse(w.ov(0, ...apply, "--json").stdout).approved, false);
      w.remove("plan/storyboard.json");
      w.remove(manifestPath("storyboard"));
    } finally { w.put(mediaPath, original); }
  });
  await t.test("storyboard selection and prerequisite gate", () => checkCandidateFaults(w, "storyboard", board));
  w.apply("storyboard", board.runId);
  checkReviewStop(w, "storyboard", "storyboard");
  const draft = w.ov(0, "validate", "--json");
  assert.doesNotMatch(draft.stdout, /approval-required/);
  for (const args of [["render", "--force"], ["preview", "--force"], ["timeline", "--force"], ["publish", "--web-only"]]) {
    assert.match(w.ov(1, ...args).stderr, /approval-required: storyboard/);
  }
  w.review("storyboard");
  const ready = w.snapshot();
  const report = w.next(0);
  assert.deepEqual(w.plan(), report);
  assert.equal(report.status, "ready");
  assert.deepEqual(report.next.command, ["build", "--plan"]);
  assert.equal(report.handoff.approvals.length, 5);
  assert.ok(report.handoff.approvals.every(({ reviewer }) => reviewer === "独立审阅员"));
  assert.equal(report.handoff.revisions.find(({ stage }) => stage === "storyboard").runId, board.runId);
  assert.equal(report.handoff.evidence[0].license.terms, "synthetic");
  assert.equal(report.handoff.media[0].license, "own");
  assert.equal(report.handoff.files.find(({ path }) => path === mediaPath).sha256, sha256(w.get(mediaPath)));
  assert.ok(!archiveFiles(w.root).some((path) => path.startsWith(".onevideo/")));
  assert.ok(!JSON.parse(w.ov(0, "build", "--plan", "--json").stdout).stages.some(({ action }) => action === "blocked"));
  assert.deepEqual(w.snapshot(), ready);
  assert.ok(!Object.keys(ready).some((path) => /^(out\/|worker-called|plan\/timeline)/.test(path)));
  assert.equal(w.get("model-calls").toString(), "fixture\n");

  w.put("plan/timings.json", await estimatedTimings(w.json(scriptPath), w.config));
  w.ov(0, "timeline", "--force");
  const timeline = w.get("plan/timeline.json");
  assert.equal(JSON.parse(timeline).scenes.length, 4);
  await t.test("downstream handoff gate", () => {
    withoutApproval(w, "storyboard", () => {
      assert.equal(w.plan().next.action, "approve");
      assert.match(w.ov(1, "timeline", "--force").stderr, /approval-required: storyboard/);
      assert.match(w.ov(1, "publish", "--web-only").stderr, /approval-required: storyboard/);
    });
    const replacement = w.up(0, "storyboard", "--import", "selection.json");
    const cache = w.json(replacement.runPath).replay.response.path;
    withChangedBytes(w, cache, () => {
      const plan = w.plan();
      assert.equal(plan.candidates.find(({ runId }) => runId === replacement.runId).code, "hash-mismatch");
      assert.equal(plan.status, "ready");
      assert.ok(!JSON.parse(w.ov(0, "build", "--plan", "--json").stdout).stages.some(({ action }) => action === "blocked"));
    });
    withChangedBytes(w, "plan/storyboard.json", () => {
      assert.match(w.ov(1, "timeline", "--force").stderr, /hash-mismatch: plan\/storyboard\.json/);
    });
    checkCandidateFaults(w, "storyboard", replacement, {
      consume: () => assert.match(w.ov(1, "timeline", "--force").stderr, /apply-interrupted/),
      consumeWithChangedInput: () => assert.match(w.ov(1, "timeline", "--force").stderr, /hash-mismatch: plan\/upstream\/shots\.json/),
    });
    assert.equal(w.plan().status, "ready");
    assert.deepEqual(w.get("plan/timeline.json"), timeline);
  });
  const state = w.get("state.json");
  const script = w.get(scriptPath);
  w.put(scriptPath, Buffer.concat([script, Buffer.from(" ")]));
  assert.equal(w.plan().next.stage, "script");
  assert.match(w.ov(1, "timeline", "--force").stderr, /hash-mismatch: plan\/script.json/);
  assert.match(w.ov(1, "approve", "script").stderr, /hash-mismatch: plan\/script.json/);
  assert.deepEqual(w.get("plan/timeline.json"), timeline);
  assert.deepEqual(w.get("state.json"), state);
  w.put(scriptPath, script);
  w.put(mediaPath, "<svg/>");
  const mediaChanged = w.plan();
  assert.equal(mediaChanged.next.stage, "assets");
  assert.equal(mediaChanged.stages.find(({ stage }) => stage === "script").approval.current, true);
  w.review("assets");
  assert.equal(w.plan().next.stage, "storyboard");
  w.put(mediaPath, fixture("image.svg"));
  w.review("assets");
  assert.equal(w.plan().status, "ready");
  const oldResearch = w.get(manifestPath("research"));
  w.put(sourcePath, Buffer.concat([w.get(sourcePath), Buffer.from("\n")]));
  const stale = w.plan();
  assert.equal(stale.next.stage, "research");
  assert.equal(stale.stages.find(({ stage }) => stage === "topic").status, "reused");
  assert.match(w.ov(1, "build", "--mode", "release", "--force").stderr, /hash-mismatch: plan\/upstream\/evidence\/sources.json/);
  const revised = w.execute("research");
  const selected = w.plan();
  assert.equal(selected.next.runId, revised.runId);
  assert.ok(selected.candidates.some(({ stage, status }) => stage === "research" && status === "applied"));
  assert.deepEqual(w.get(manifestPath("research")), oldResearch);
  w.apply("research", revised.runId);
  assert.equal(w.plan().next.command.join(" "), "approve research");
  assert.deepEqual(w.get("plan/timeline.json"), timeline);
  w.put("plan/upstream/pending.json", { version: 1 });
  assert.equal(w.next(1).next.code, "apply-interrupted");
  assert.match(w.ov(1, "depth", "--force").stderr, /apply-interrupted/);
  assert.deepEqual(w.get("plan/timeline.json"), timeline);
  assert.equal(w.snapshot()["worker-called"], undefined);
  assert.equal(w.snapshot()["network-called"], undefined);
  assert.equal(w.get("model-calls").toString(), "fixture\n");
});

test("U5 distinguishes model failure, missing retrieval, permission, and conflicting evidence", (t) => {
  const w = workspace(t, "conflict");
  w.put("model-error", "fail offline provider fixture");
  w.next(1, "--execute", "topic", "--brief", "brief.json", "--allow-network");
  assert.equal(w.plan().next.code, "model-error");
  rmSync(join(w.root, "model-error"));
  w.selectTopic(w.topic());
  const { worksheet } = w;
  const one = worksheet.sources[0];
  const bytes = w.get(one.snapshot);
  const remote = structuredClone(worksheet);
  delete remote.sources[0].snapshot;
  remote.sources[0].access = "public-free";
  w.put(sourcePath, remote);
  const before = w.snapshot();
  assert.match(w.next(1, "--execute", "research").reason, /--allow-network/);
  assert.deepEqual(w.snapshot(), before);
  w.put(sourcePath, worksheet);
  rmSync(join(w.root, one.snapshot));
  w.next(1, "--execute", "research");
  assert.equal(w.plan().next.code, "retrieval-missing");
  w.put(one.snapshot, bytes);
  one.license = { ...one.license, excerpt: false, snapshot: false };
  w.put(sourcePath, worksheet);
  w.next(1, "--execute", "research");
  assert.equal(w.plan().next.code, "license-restricted");
  one.license = { ...one.license, excerpt: true, snapshot: true };
  w.put(sourcePath, worksheet);
  const conflict = w.next(1, "--execute", "research");
  assert.equal(conflict.projection.outcome.reason, "key-evidence-unresolved");
  assert.equal(w.plan().next.code, "evidence-unresolved");
  assert.match(w.ov(1, "approve", "research").stderr, /missing-file/);
  assert.ok(!Object.keys(w.snapshot()).some((path) => ["state.json", manifestPath("research")].includes(path)));
  assert.equal(w.snapshot()["network-called"], undefined);
});

test("U5 stops before paying to replace a manually edited topic selection", (t) => {
  const w = workspace(t);
  const topic = w.topic();
  w.selectTopic(topic);
  withChangedBytes(w, "plan/upstream/topic.json", () => {
    const plan = w.up(1, "plan");
    assert.equal(plan.next.stage, "topic");
    assert.equal(plan.next.action, "recover");
    assert.equal(plan.next.code, "edited-product");
    assert.match(plan.next.recovery, /restore/i);
    assert.match(w.next(1, "--execute", "topic", "--brief", "brief.json", "--allow-network").reason, /current stop is recover/);
    assert.equal(w.get("model-calls").toString(), "fixture\n");
  });
  assert.equal(w.plan().next.stage, "research");
});

test("legacy build planning stays read-only without any upstream stop", (t) => {
  const w = workspace(t);
  const { upstream: _upstream, ...legacy } = w.config;
  w.put("onevideo.json", legacy);
  w.put(scriptPath, { scenes: [] });
  w.put("plan/timeline.json", { sentinel: "unchanged" });
  const before = w.snapshot();
  const result = JSON.parse(w.ov(0, "build", "--plan", "--json").stdout);
  assert.ok(!result.stages.some(({ id }) => id === "upstream"));
  assert.deepEqual(w.snapshot(), before);
  assert.match(w.up(1, "plan").reason, /not enabled/);
});

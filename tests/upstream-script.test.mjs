import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { loadProject } from "../cli/lib/core/project.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { applyUpstreamStage } from "../cli/lib/core/state.mjs";
import { sha256 } from "../cli/lib/core/upstream-state.mjs";
import { scriptFacts } from "../cli/lib/script/index.mjs";
import { fixtureMaterials, ROOT, scriptApprovalArgs } from "./helpers.mjs";

const SCRIPT = "plan/script.json", TOPIC = "plan/upstream/topic.json", CONFIG = "onevideo.json";
const INTENT = "plan/intent.json", RESEARCH = "plan/research.json", STATE = "state.json";
const fixture = (name, file) => JSON.parse(readFileSync(join(ROOT, "tests/fixtures/upstream", name, file)));
const response = fixture("normal", "script-response.json");

function workspace(t, name = "normal", { cost = true, targetSeconds = 61 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ov-script-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = (file) => join(root, file);
  const put = (file, contents) => {
    mkdirSync(dirname(path(file)), { recursive: true });
    writeFileSync(path(file), typeof contents === "string" ? contents : JSON.stringify(contents));
  };
  const get = (file) => JSON.parse(readFileSync(path(file)));
  const exists = (file) => existsSync(path(file));
  const snapshot = () => readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile()).map(({ parentPath, name }) => {
      const full = join(parentPath, name);
      return [full.slice(root.length + 1), sha256(readFileSync(full))];
    }).sort();
  const ov = (status, ...args) => {
    const result = spawnSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), ...args], {
      cwd: root, encoding: "utf8", timeout: 15_000,
      env: { ...process.env, PATH: path("bin") + delimiter + process.env.PATH, SCRIPT_FIXTURE_KEY: "fixture-only", ONEVIDEO_WORKERS: "must-not-dispatch" },
    });
    assert.equal(result.status, status, result.error?.message ?? (result.stderr || result.stdout));
    return result;
  };
  const up = (status, ...args) => {
    const result = ov(status, "upstream", ...args, "--json");
    assert.equal(result.stderr, "");
    return JSON.parse(result.stdout);
  };
  const issue = (status, ...args) => up(status, "script", ...args);
  const config = {
    ...JSON.parse(readFileSync(join(ROOT, "examples/leap-year-intent", CONFIG))),
    title: "青鹭港公共图书馆借阅量", targetSeconds, upstream: { version: 1, projectId: "script-fixture" },
    llm: { baseUrl: "https://relay.example/v1", keyEnv: "SCRIPT_FIXTURE_KEY", models: ["script-fixture", "no-fallback"] },
    ...(cost && { cost: { budgetUsd: 0.05, ratesUsd: { "llm/script-fixture": 0.01, "llm/no-fallback": 0.01 } } }),
  };
  put(CONFIG, config);
  put("response.json", response);
  put("bin/curl", `#!/usr/bin/env node
const fs = require("node:fs");
const request = fs.readFileSync(0, "utf8");
if (!request.includes('url = "https://relay.example/v1/chat/completions"') || request.includes("\\nlocation") || !request.includes('proto = "=https"')) process.exit(79);
const file = /data-binary = "@([^"]+)"/.exec(request)?.[1];
const body = JSON.parse(file ? fs.readFileSync(file, "utf8") : JSON.parse(request.match(/data-binary = (.*)/)[1]));
fs.appendFileSync("calls.txt", body.model + "\\n");
if (body.model !== "script-fixture" || body.messages.length !== 2 || !body.messages[1].content.includes("纸本外借")) process.exit(78);
process.stdout.write(JSON.stringify({ choices: [{ message: { content: fs.readFileSync("response.json", "utf8") } }] }) + "\\n200");
`);
  chmodSync(path("bin/curl"), 0o755);
  const sample = fixture(name, "evidence.json");
  const selection = JSON.stringify({ version: 1, runId: "topic-fixture",
    selected: { id: `topic-${"a".repeat(64)}`, status: "eligible", reasons: [], score: 20, assessment: {
      question: sample.topic, angle: "按年比较原始合计", difficulty: "注意口径", minimumSources: ["年报"], conflictRisk: "口径有别",
      evidenceGaps: [], sourceLeads: ["不可自动访问"], scopeFit: true, referenceDate: sample.asOf,
      ratings: Object.fromEntries(["answerability", "audienceValue", "evidenceAvailability", "timeliness", "visualFeasibility"]
        .map((criterion) => [criterion, { score: 4, reason: "模拟选题" }])),
    } }, reason: "fixture", inputs: { "brief.json": "a".repeat(64) },
  });
  const observations = new Map(), sources = [];
  const basis = { unit: sample.unit, denominator: "全馆纸本外借", basePeriod: "不适用" };
  for (const row of sample.sources) {
    const body = `${row.locator}：纸本外借 ${row.value}${sample.unit}；${row.quote}`;
    const snapshot = `.onevideo/upstream/sources/${row.id}.txt`;
    put(snapshot, body);
    sources.push({
      id: row.id, url: `https://data.example.org/${row.id}.txt`, title: row.locator, publisher: row.publisher,
      author: "unknown", publishedOn: row.published, kind: "official", origin: null, snapshot,
      license: { terms: "synthetic", excerpt: true, snapshot: true },
    });
    const group = observations.get(row.period) ?? [];
    group.push({
      source: row.id, raw: String(row.value), locator: { kind: "table", label: row.locator, start: 0, end: body.length },
      basis, observedOn: `${row.period}-12-31`, relation: "support",
    });
    observations.set(row.period, group);
  }
  const scope = { entity: "青鹭港市立图书馆", metric: "纸本外借", region: "青鹭港", period: "2023–2024" };
  const facts = [...observations].map(([period, entries]) => ({
    id: `loans-${period}`, key: true, scope: { ...scope, period }, observations: entries,
  }));
  if (name === "normal") facts.push({
    id: "loan-change", key: true, scope: { ...scope, metric: "纸本外借增长率" },
    formula: { operation: "percent-change", inputs: ["loans-2023", "loans-2024"], basis: { ...basis, unit: "%", basePeriod: "2023" } },
  });
  put("plan/upstream/evidence/sources.json", { version: 1, asOf: sample.asOf, sources, facts });
  put("plan/materials.json", fixtureMaterials(sources));
  applyUpstreamStage(loadProject(root), {
    version: 1, stage: "topic", runId: "topic-fixture", projectId: config.upstream.projectId, inputs: {},
    products: { [TOPIC]: sha256(selection) }, base: { [TOPIC]: null, "plan/upstream/topic.inputs.json": null },
  }, { [TOPIC]: selection });
  function research(status = 0) {
    return up(status, "research");
  }
  function setup() {
    const found = research();
    up(0, "research", "--apply", found.runId);
    assert.match(issue(1, "--plan").reason, /missing-file: plan\/upstream\/proposal.inputs.json/);
    assert.match(up(1, "proposal", "--plan").reason, /approval-required: research/);
    ov(0, "approve", "research");
    const proposal = up(0, "proposal");
    up(0, "proposal", "--apply", proposal.runId);
    assert.match(issue(1, "--plan").reason, /approval-required: proposal/);
    ov(0, "approve", "proposal");
    return found;
  }
  return { root, path, put, get, exists, snapshot, ov, issue, research, setup, config };
}

test("U3 plans, generates, replays and applies an offline LLM fixture without touching downstream products", (t) => {
  const { path, put, get, exists, snapshot, ov, issue, setup } = workspace(t);
  const research = setup();
  const baseline = snapshot();
  const plan = issue(0, "--plan");
  assert.equal(plan.status, "planned");
  assert.equal(plan.costCapability, "llm/script-fixture");
  assert.deepEqual(snapshot(), baseline);
  const run = issue(0);
  assert.equal(run.status, "awaiting-selection");
  assert.deepEqual(validateNamed("upstream-run", get(run.runPath)), []);
  assert.equal(get(run.runPath).requestSha256, plan.requestSha256);
  assert.deepEqual(validateNamed("script", run.projection.script), []);
  assert.ok(run.projection.diff.scenes.every(({ before, after }) => before === null && after));
  assert.ok(run.projection.pacing.every(({ estimatedSeconds }) => estimatedSeconds > 0));
  assert.deepEqual(run.projection.script.scenes.flatMap(({ claims }) => claims), get(INTENT).keyClaims);
  const [inference] = run.projection.bindings.flatMap(({ sentences }) => sentences).filter(({ kind }) => kind === "inference");
  assert.match(inference.text, /约为33\.333333%/);
  assert.equal(inference.basis.basePeriod, "2023");
  assert.match(run.projection.script.scenes[1].narration, /2023年12月31日/);
  assert.doesNotMatch(run.projection.script.scenes[1].narration, /2023-12-31/);
  assert.deepEqual(inference.sources.map(({ factId }) => factId), ["loans-2023", "loans-2024"]);
  assert.equal(exists(SCRIPT), false);
  assert.equal(get(STATE).stages.script, undefined);
  assert.equal(readFileSync(path("calls.txt"), "utf8"), "script-fixture\n");
  const beforeReplay = snapshot();
  assert.deepEqual(issue(0, "--replay", run.runId).projection, run.projection);
  assert.deepEqual(snapshot(), beforeReplay);
  assert.equal(issue(0, "--apply", run.runId).approved, false);
  assert.deepEqual(get(SCRIPT), run.projection.script);
  assert.equal(get(STATE).stages.script, undefined);
  const applied = snapshot();
  assert.deepEqual(applied.filter(([file, hash]) => !beforeReplay.some(([old, oldHash]) => old === file && oldHash === hash))
    .map(([file]) => file).sort(), [SCRIPT, "plan/upstream/script.inputs.json"]);
  assert.match(ov(1, "approve", "script").stderr, /upstream script --review/);
  assert.match(ov(1, "approve", "script", "--reviewed", "0".repeat(16)).stderr, /current draft/);
  assert.equal(get(STATE).stages.script, undefined);
  const { stdout: review } = ov(0, "upstream", "script", "--review");
  assert.match(review, /文案审阅：青鹭港/);
  assert.match(review, /loan-change.*纸本外借增长率/);
  assert.match(review, /https:\/\/data\.example\.org\//);
  assert.match(review, /采集素材与署名/);
  assert.deepEqual(snapshot(), applied);
  const [, hash] = /approve script --reviewed ([a-f0-9]{16})/.exec(review);
  ov(0, "approve", "script", "--reviewed", hash);
  assert.equal(get(STATE).stages.script.hash, hash);
  assert.ok(get(STATE).stages.script);
  const evidence = `plan/upstream/evidence/${research.runId}.json`;
  const changed = get(evidence);
  changed.asOf = "2025-02-02";
  put(evidence, changed);
  assert.equal(issue(0, "--replay", run.runId).status, "replayed");
  assert.match(issue(1, "--apply", run.runId).reason, /hash-mismatch/);
  assert.match(issue(1, "--plan").reason, /hash-mismatch/);
  assert.match(ov(1, "approve", "script").stderr, /hash-mismatch/);
  put(`.onevideo/upstream/runs/${run.runId}/response.txt`, "tampered");
  assert.equal(issue(1, "--replay", run.runId).code, "hash-mismatch");
});

test("U3 rejects hallucinations, false bindings, stage misuse and unsafe baseline changes", (t) => {
  const { put, get, issue, setup, exists, snapshot, config } = workspace(t);
  const found = setup();
  const cases = [
    [/invalid-script-draft-json/, () => "{broken"],
    [/unknown or unverified fact/, (draft) => { draft.scenes[1].sentences[1].factId = "fake"; }],
    [/omits key claims/, (draft) => { draft.scenes.splice(3, 1); }],
    [/invalid script draft/, (draft) => { draft.scenes[1].id = "bad/ID"; }],
    [/duplicate scene ID/, (draft) => { draft.scenes[1].id = "hook"; }],
    [/invalid script draft/, (draft) => { draft.scenes[1].sentences[1].text = "实际借出99万册次"; }],
    [/invalid script draft/, (draft) => { draft.scenes[1].sentences[1].basis = "别的分母"; }],
    [/misclassifies/, (draft) => { draft.scenes[3].sentences[1].kind = "fact"; }],
    [/needs the reviewed inputs/, (draft) => { [draft.scenes[2], draft.scenes[3]] = [draft.scenes[3], draft.scenes[2]]; }],
    [/landing introduces new fact/, (draft) => { draft.scenes.at(-1).sentences.splice(1, 0, ...draft.scenes.splice(3, 1)[0].sentences.slice(1)); }],
  ];
  for (const [reason, mutate] of cases) {
    const draft = structuredClone(response);
    put("response.json", mutate(draft) ?? draft);
    const run = issue(1, "--import", "response.json");
    assert.equal(run.status, "rejected");
    assert.match(run.reason, reason);
    assert.equal(issue(0, "--replay", run.runId).projection.outcome.status, "rejected");
    assert.match(issue(1, "--apply", run.runId).reason, /cannot apply script/);
  }
  assert.equal(exists(SCRIPT), false);
  assert.equal(exists("calls.txt"), false);
  const evidence = get(`plan/upstream/evidence/${found.runId}.json`);
  const research = get(RESEARCH), intent = get(INTENT);
  research.facts[0].scope = research.facts[1].scope;
  assert.throws(() => scriptFacts(research, evidence, intent), /changes the U2 claim or its measurement scope/);
  put("response.json", response);
  const run = issue(0, "--import", "response.json");
  const slow = structuredClone(response);
  slow.scenes[0].sentences.push(...Array.from({ length: 2 }, () => ({ kind: "opinion", phrase: "perspective" })));
  put("slow.json", slow);
  const slowRun = issue(0, "--import", "slow.json");
  assert.ok(slowRun.projection.warnings.some(({ gate, msg }) => gate === "script-pacing" && /scene "hook"/.test(msg)));
  put(SCRIPT, { title: "手改稿", scenes: [{ id: "author" }] });
  assert.match(issue(1, "--apply", run.runId).reason, /base-changed/);
  const revised = issue(0, "--import", "response.json");
  assert.equal(revised.projection.diff.scenes.find(({ id }) => id === "author").after, null);
  assert.match(issue(1, "--apply", revised.runId).reason, /edited-product/);
  put(CONFIG, { ...config, targetSeconds: 600 });
  assert.match(issue(1, "--import", "response.json").reason, /estimated .* vs target 600s/);
  const { upstream, ...legacy } = config;
  put(CONFIG, legacy);
  const before = snapshot();
  assert.match(issue(1, "--plan").reason, /not enabled/);
  assert.deepEqual(snapshot(), before);
});

test("U3 does not call a provider without budget authorization, or with conflicting U2 evidence", (t) => {
  const normal = workspace(t, "normal", { cost: false });
  normal.setup();
  const run = normal.issue(1);
  assert.match(run.reason, /cost is unknown/);
  assert.equal(normal.issue(1, "--replay", run.runId).status, "incomplete");
  assert.equal(normal.exists("calls.txt"), false);
  const conflict = workspace(t, "conflict");
  assert.equal(conflict.research(1).projection.outcome.reason, "key-evidence-unresolved");
  assert.equal(conflict.issue(1).status, "blocked");
  assert.equal(conflict.exists("calls.txt"), false);
});

test("U3 states the reviewed denominator when the population is narrower than the fact scope", (t) => {
  const { get, put, setup, issue } = workspace(t, "normal", { targetSeconds: 65 });
  const path = "plan/upstream/evidence/sources.json";
  const worksheet = get(path);
  for (const fact of worksheet.facts) {
    for (const observation of fact.observations ?? []) observation.basis.denominator = "持学生证的读者";
    if (fact.formula) fact.formula.basis.denominator = "持学生证的读者";
  }
  put(path, worksheet);
  setup();
  const { projection } = issue(0, "--import", "response.json");
  for (const scene of projection.script.scenes.slice(1, -1)) assert.match(scene.narration, /持学生证的读者/);
});

test("U3 accepts a numeric denominator found only in the reviewed scope", (t) => {
  const { root, get, put, setup, issue, ov } = workspace(t, "normal", { targetSeconds: 65 });
  const path = "plan/upstream/evidence/sources.json";
  const worksheet = get(path);
  for (const fact of worksheet.facts) {
    for (const observation of fact.observations ?? []) observation.basis.denominator = "满18岁的读者";
    if (fact.formula) fact.formula.basis.denominator = "满18岁的读者";
  }
  put(path, worksheet);
  setup();
  const run = issue(0, "--import", "response.json");
  for (const scene of run.projection.script.scenes.slice(1, -1)) assert.match(scene.narration, /满18岁的读者/);
  issue(0, "--apply", run.runId);
  ov(0, "approve", "script", ...scriptApprovalArgs(root));
});

test("U3 plans and binds a U2 calculation that depends on two other calculations", (t) => {
  const { get, put, setup, issue } = workspace(t, "normal", { targetSeconds: 105 });
  const path = "plan/upstream/evidence/sources.json";
  const worksheet = get(path);
  worksheet.asOf = "2026-02-01";
  const recentBody = "2025 年年报，表一：纸本外借 18万册次";
  const snapshot = ".onevideo/upstream/sources/annual-2025.txt";
  put(snapshot, recentBody);
  const title = "2025 年年报，表一";
  worksheet.sources.push({ ...worksheet.sources[1], id: "annual-2025", title, publishedOn: "2026-01-15",
    url: "https://data.example.org/annual-2025.txt", snapshot });
  worksheet.facts.splice(2, 0, {
    id: "loans-2025", key: true, scope: { ...worksheet.facts[1].scope, period: "2025" },
    observations: [{ ...worksheet.facts[1].observations[0], source: "annual-2025", raw: "18",
      observedOn: "2025-12-31", locator: { kind: "table", label: title, start: 0, end: recentBody.length } }],
  });
  const first = worksheet.facts.at(-1);
  worksheet.facts.push({
    ...first, id: "later-change", scope: { ...first.scope, period: "2023–2025" },
    formula: { ...first.formula, inputs: ["loans-2023", "loans-2025"] },
  }, {
    ...first, id: "change-difference", scope: { ...first.scope, metric: "纸本外借增长率差" },
    formula: { operation: "difference", inputs: ["loan-change", "later-change"],
      basis: { ...first.formula.basis, unit: "pp", basePeriod: first.scope.period } },
  });
  put(path, worksheet);
  put("plan/materials.json", fixtureMaterials(worksheet.sources));
  setup();
  assert.equal(get(RESEARCH).facts.at(-1).id, "change-difference");
  assert.equal(issue(0, "--plan").status, "planned");
  const draft = structuredClone(response);
  draft.scenes[2].sentences.push({ kind: "fact", factId: "loans-2025" });
  draft.scenes[3].sentences.push({ kind: "inference", factId: "later-change" }, { kind: "inference", factId: "change-difference" });
  put("response.json", draft);
  const { projection } = issue(0, "--import", "response.json");
  const chained = projection.bindings[3].sentences.at(-1);
  assert.equal(chained.observedOn, "2025-12-31");
  assert.deepEqual(chained.formula.inputs, ["loan-change", "later-change"]);
  assert.deepEqual(chained.sources.map(({ factId }) => factId), ["loans-2023", "loans-2024", "loans-2025"]);
});

test("U3 keeps reported facts when the reviewed publisher's name contains digits", (t) => {
  const { root, get, put, setup, issue, ov } = workspace(t);
  const path = "plan/upstream/evidence/sources.json";
  const worksheet = get(path);
  Object.assign(worksheet.sources[0], { kind: "reporting", publisher: "36氪" });
  put(path, worksheet);
  setup();
  const run = issue(0, "--import", "response.json");
  const sentence = run.projection.bindings[1].sentences[1];
  assert.equal(sentence.confidence, "reported");
  assert.equal(sentence.sources[0].publisher, "36氪");
  assert.match(sentence.text, /据.+报道/);
  issue(0, "--apply", run.runId);
  ov(0, "approve", "script", ...scriptApprovalArgs(root));
});

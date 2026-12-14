import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { sha256, upstreamSelectionIssue } from "../cli/lib/core/upstream-state.mjs";
import { loadProject } from "../cli/lib/core/project.mjs";
import { rankTopics } from "../cli/lib/topic/rank.mjs";
import { fixtureMaterials, ROOT } from "./helpers.mjs";

const BRIEF = "brief.json";
const TOPIC = "plan/upstream/topic.json";
const brief = {
  version: 1, scope: "历法和闰年", audience: "中学生", timeWindow: { start: "2000-01-01", end: "2024-12-31" },
  durationMinutes: 3, exclusions: ["天气预报"], seedLeads: ["https://example.net/unverified"],
};
const ratings = Object.fromEntries(
  ["answerability", "audienceValue", "evidenceAvailability", "timeliness", "visualFeasibility"]
    .map((criterion) => [criterion, { score: 4, reason: "可在三分钟内配合图表说明，仍需检索。" }]),
);
const candidate = {
  question: "为什么某些世纪年不是闰年？", angle: "比较两个世纪年", difficulty: "解释例外", minimumSources: ["历法管理机构的一手规则"],
  conflictRisk: "注意比较不同历法", evidenceGaps: ["尚未确认来源"], sourceLeads: ["查找历法机构的规则页面"],
  scopeFit: true, referenceDate: "2024-02-29", ratings,
};
const response = { candidates: [
  { ...candidate, question: "未来一周会下雨吗？", scopeFit: false },
  { ...candidate, question: "为何有闰日但没有闰周？", sourceLeads: [] },
  candidate,
  { ...candidate, question: " 为什么某些世纪年不是闰年 ? ", angle: "另一角度" },
  { ...candidate, question: "1896 年有闰日吗？", referenceDate: "1896-02-29" },
  { ...candidate, question: "闰日对三年平均值有多大影响？", ratings: { ...ratings, answerability: { score: 2, reason: "需要额外统计" } } },
] };

function workspace(t, { cost = { budgetUsd: 1, ratesUsd: { "llm/topic-fixture": 0.01 } }, projectId = "topic-tests" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ov-topic-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = {
    ...JSON.parse(readFileSync(join(ROOT, "examples/leap-year-intent/onevideo.json"))),
    upstream: { version: 1, projectId }, cost,
    llm: { baseUrl: "https://relay.example/v1", keyEnv: "TOPIC_FIXTURE_KEY", models: ["topic-fixture", "must-not-fallback"] },
  };
  const put = (path, text) => writeFileSync(join(root, path), text);
  const get = (path) => JSON.parse(readFileSync(join(root, path)));
  const exists = (path) => existsSync(join(root, path));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "plan"));
  put("onevideo.json", JSON.stringify(config));
  put("plan/materials.json", JSON.stringify(fixtureMaterials()));
  put(BRIEF, JSON.stringify(brief));
  put("response.txt", JSON.stringify(response));
  writeFileSync(join(root, "bin/curl"), `#!/usr/bin/env node
const fs = require("node:fs");
const request = fs.readFileSync(0, "utf8");
if (!request.includes('url = "https://relay.example/v1/chat/completions"') || process.argv.includes("--location")) process.exit(79);
fs.appendFileSync("network.log", JSON.stringify(process.argv.slice(2)) + "\\n");
if (fs.existsSync("expected-budget.txt")) {
  const payload = request.split("\\n").find(line => line.startsWith("data-binary = ")).slice("data-binary = ".length);
  if (JSON.parse(JSON.parse(payload)).max_tokens !== Number(fs.readFileSync("expected-budget.txt", "utf8"))) process.exit(80);
}
process.stdout.write(JSON.stringify({ choices: [{ message: { content: fs.readFileSync("response.txt", "utf8") } }] }) + "\\n200");
`, { mode: 0o755 });
  const ov = (...args) => spawnSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), "upstream", "topic", ...args], {
    cwd: root, env: { ...process.env, ONEVIDEO_WORKERS: "should-not-dispatch", PATH: join(root, "bin") + delimiter + process.env.PATH,
      TOPIC_FIXTURE_KEY: "test-only-key" }, encoding: "utf8", timeout: 15_000,
  });
  const invoke = (status, ...args) => {
    const result = ov(...args, "--json");
    assert.equal(result.status, status, result.stderr || result.stdout || result.error?.message);
    assert.equal(result.stderr, "");
    return JSON.parse(result.stdout);
  };
  const snapshot = () => readdirSync(root, { recursive: true, withFileTypes: true }).map((entry) => {
    const path = join(entry.parentPath, entry.name);
    return [path, entry.isFile() ? sha256(readFileSync(path)) : null];
  }).sort();
  return { root, put, get, exists, ov, invoke, snapshot, config };
}

test("topic deduplication preserves punctuation that changes the question's meaning", () => {
  const questions = ["为什么是 1.5%？", "为什么是 15%？"];
  const candidates = rankTopics(questions.map((question) => ({ ...candidate, question })), brief);
  assert.ok(candidates.every(({ status }) => status === "eligible"));
  assert.notEqual(candidates[0].id, candidates[1].id);
});

test("topic plan validates a brief without files, network, or a budget", (t) => {
  const { invoke, snapshot, put, ov, config } = workspace(t, { cost: null });
  delete config.cost;
  put("onevideo.json", JSON.stringify(config));
  const before = snapshot();
  const result = invoke(0, "--brief", BRIEF, "--plan");
  assert.equal(result.status, "planned");
  assert.equal(result.costCapability, "llm/topic-fixture");
  assert.deepEqual(snapshot(), before);
  const baseUrl = config.llm.baseUrl;
  for (const delimiter of ["?", "#"]) {
    config.llm.baseUrl = baseUrl + delimiter;
    put("onevideo.json", JSON.stringify(config));
    const invalid = ov("--brief", BRIEF, "--plan");
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /without credentials, query or fragment/);
  }
  config.llm.baseUrl = baseUrl;
  put("onevideo.json", JSON.stringify(config));
  assert.match(ov("--brief", "../brief.json", "--plan").stderr, /inside the project/);
  put(BRIEF, JSON.stringify({ ...brief, timeWindow: { start: "2024-02-30", end: "2024-12-31" } }));
  assert.match(ov("--brief", BRIEF, "--plan").stderr, /timeWindow/);
  delete config.upstream;
  put("onevideo.json", JSON.stringify(config));
  assert.match(ov("--brief", BRIEF, "--plan").stderr, /not enabled/);
});

test("topic ranks all candidate dispositions with stable IDs and replays only frozen inputs", (t) => {
  const { invoke, get, put, snapshot, exists, ov, config } = workspace(t);
  const first = invoke(0, "--brief", BRIEF);
  assert.equal(first.status, "awaiting-selection");
  assert.equal(exists(TOPIC), false);
  const { candidates } = first;
  assert.deepEqual(candidates.map(({ status }) => status), ["eligible", "eligible", "deferred", "rejected", "rejected", "rejected"]);
  assert.equal(candidates[0].score, 20);
  assert.equal(candidates[1].score, 18);
  assert.equal(new Set(candidates.map(({ id }) => id)).size, 6);
  assert.deepEqual(candidates[2].reasons, ["no-source-leads"]);
  const rejected = candidates.slice(3).flatMap(({ reasons }) => reasons).sort();
  assert.deepEqual(rejected, ["duplicate-question", "outside-scope", "outside-time-window"]);
  assert.equal(candidates[0].assessment.referenceDate, "2024-02-29");
  assert.deepEqual(validateNamed("upstream-run", get(first.runPath)), []);
  assert.deepEqual(validateNamed("topic", get(`plan/upstream/candidates/${first.runId}/candidates.json`)), []);
  put("response.txt", JSON.stringify({ candidates: [...response.candidates].reverse() }));
  const second = invoke(0, "--brief", BRIEF);
  assert.deepEqual(second.candidates, candidates);
  put(BRIEF, "not the original");
  const before = snapshot();
  const replay = invoke(0, "--replay", first.runId);
  assert.equal(replay.status, "replayed");
  assert.deepEqual(replay.projection.candidates, candidates);
  assert.deepEqual(snapshot(), before);
  assert.match(ov("--apply", first.runId, "--select", candidates[0].id).stderr, /hash-mismatch: brief.json/);
  put("onevideo.json", JSON.stringify({ ...config, upstream: { version: 1, projectId: "different-project" } }));
  assert.equal(invoke(1, "--replay", first.runId).code, "wrong-project");
  put("onevideo.json", JSON.stringify(config));
  put(`.onevideo/upstream/runs/${first.runId}/response.txt`, "tampered");
  assert.equal(invoke(1, "--replay", first.runId).code, "hash-mismatch");
});

test("topic apply records an explicit non-top choice without writing proposal, intent, or approvals", (t) => {
  const { root, invoke, get, put, snapshot, ov } = workspace(t);
  const one = invoke(0, "--brief", BRIEF);
  const two = invoke(0, "--brief", BRIEF);
  const { candidates } = one;
  put("plan/proposal.md", "existing proposal");
  put("plan/intent.json", "{}");
  put("state.json", JSON.stringify({ version: 1, stages: {} }));
  const before = snapshot();
  assert.match(ov("--apply", one.runId, "--select", candidates[2].id).stderr, /select an eligible topic/);
  const applied = invoke(0, "--apply", one.runId, "--select", candidates[1].id, "--reason", "有原创统计角度");
  assert.equal(applied.path, TOPIC);
  const selection = get(TOPIC);
  assert.deepEqual(validateNamed("topic", selection), []);
  assert.equal(selection.selected.id, candidates[1].id);
  assert.equal(selection.reason, "有原创统计角度");
  assert.deepEqual(selection.inputs, { [BRIEF]: sha256(readFileSync(join(root, BRIEF))) });
  assert.deepEqual(snapshot().filter(([path]) => !path.endsWith(TOPIC) && !path.endsWith("plan/upstream/topic.inputs.json")), before);
  assert.equal(upstreamSelectionIssue(loadProject(root), "topic"), null);
  assert.match(ov("--apply", two.runId, "--select", two.candidates[0].id).stderr, /base-changed/);
  put(TOPIC, JSON.stringify({ ...selection, reason: "hand-edited" }));
  const three = invoke(0, "--brief", BRIEF);
  assert.match(ov("--apply", three.runId, "--select", three.candidates[0].id).stderr, /edited-product/);
  assert.equal(get(TOPIC).reason, "hand-edited");
});

test("topic replays and applies legacy runs recorded with the old request defaults", (t) => {
  const { invoke, get, put } = workspace(t);
  const generated = invoke(0, "--brief", BRIEF);
  const run = get(generated.runPath);
  assert.deepEqual(run.parameters, { maxTokens: 6000, temperature: 0.2 });
  const rules = { version: "1", sha256: "b0c650235af4b1f53eb73bafa3e1d2d738d8a60be67b06843dd0dc120a90ed9f" };
  const legacy = { ...run, versions: { ...run.versions, rules } };
  put(generated.runPath, JSON.stringify(legacy));
  assert.equal(invoke(0, "--replay", run.runId).status, "replayed");
  assert.equal(invoke(0, "--apply", run.runId, "--select", generated.candidates[0].id).status, "applied");
  put(generated.runPath, JSON.stringify({ ...legacy, requestSha256: "0".repeat(64) }));
  assert.equal(invoke(1, "--replay", run.runId).code, "request-mismatch");
  put(generated.runPath, JSON.stringify({ ...legacy, parameters: { ...legacy.parameters, timeoutSec: 120 } }));
  assert.equal(invoke(1, "--replay", run.runId).code, "revision-mismatch");
});

test("topic stops on bad or empty model output, and records replayable diagnostics", (t) => {
  const { invoke, put, exists } = workspace(t);
  for (const [raw, reason] of [
    ["{ broken", "invalid-model-json"], ['{"winner":"model-choice","candidates":[]}', "invalid-model-response"],
    ['{"candidates":[]}', "empty-candidates"],
    [JSON.stringify({ candidates: [{ ...candidate, sourceLeads: [] }] }), "no-eligible-candidates"],
  ]) {
    put("response.txt", raw);
    const result = invoke(1, "--brief", BRIEF);
    assert.equal(result.reason, reason);
    const { projection } = invoke(0, "--replay", result.runId);
    assert.equal(projection.outcome.reason, reason);
    assert.deepEqual(projection.candidates, result.candidates);
  }
  assert.equal(exists(TOPIC), false);
});

test("topic refuses unknown cost and an exhausted budget without a network request", (t) => {
  const { config, invoke, put, exists, get, snapshot } = workspace(t, { cost: { budgetUsd: 0, ratesUsd: { "llm/topic-fixture": 0.01 } } });
  const blocked = invoke(1, "--brief", BRIEF);
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.reason, /exceeds the remaining project budget/);
  assert.equal(get(blocked.runPath).providers[0].outcome, "skipped");
  const before = snapshot();
  assert.equal(invoke(1, "--replay", blocked.runId).code, "replay-incomplete");
  assert.deepEqual(snapshot(), before);
  delete config.cost;
  put("onevideo.json", JSON.stringify(config));
  const unknown = invoke(1, "--brief", BRIEF);
  assert.match(unknown.reason, /LLM cost is unknown/);
  assert.equal(exists("network.log"), false);
  assert.equal(exists(TOPIC), false);
});

test("topic caps the response and does not retry or switch models", (t) => {
  const { root, put, get, invoke, exists } = workspace(t);
  put("response.txt", "x".repeat(300 * 1024));
  const blocked = invoke(1, "--brief", BRIEF);
  assert.equal(blocked.status, "blocked");
  const run = get(blocked.runPath);
  assert.deepEqual(run.providers, [{ provider: "https://relay.example/v1", model: "topic-fixture", outcome: "failed" }]);
  const calls = readFileSync(join(root, "network.log"), "utf8").trim().split("\n");
  assert.equal(calls.length, 1);
  const args = JSON.parse(calls[0]);
  assert.equal(args[args.indexOf("-m") + 1], "60");
  assert.equal(exists(`.onevideo/upstream/runs/${run.runId}/response.txt`), false);
});

test("topic applies configured request limits and replays against the recorded limits", (t) => {
  const { root, config, put, get, invoke } = workspace(t);
  const initial = invoke(0, "--brief", BRIEF, "--plan");
  config.llm.topicTimeoutSec = 120;
  config.llm.topicMaxTokens = 12000;
  put("onevideo.json", JSON.stringify(config));
  put("expected-budget.txt", "12000");
  const updated = invoke(0, "--brief", BRIEF, "--plan");
  assert.notEqual(updated.requestSha256, initial.requestSha256);
  const generated = invoke(0, "--brief", BRIEF);
  const run = get(generated.runPath);
  assert.equal(run.parameters.timeoutSec, 120);
  assert.equal(run.parameters.maxTokens, 12000);
  assert.equal(run.requestSha256, updated.requestSha256);
  const args = JSON.parse(readFileSync(join(root, "network.log"), "utf8").trim());
  assert.equal(args[args.indexOf("-m") + 1], "120");

  config.llm.topicTimeoutSec = 90;
  config.llm.topicMaxTokens = 8192;
  put("onevideo.json", JSON.stringify(config));
  assert.equal(invoke(0, "--replay", run.runId).status, "replayed");
  put(generated.runPath, JSON.stringify({ ...run, parameters: { ...run.parameters, timeoutSec: 90 } }));
  assert.equal(invoke(1, "--replay", run.runId).code, "request-mismatch");
});

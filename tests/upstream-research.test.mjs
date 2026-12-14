import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { archiveFiles } from "../cli/lib/archive/index.mjs";
import { loadProject } from "../cli/lib/core/project.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";
import { applyUpstreamStage } from "../cli/lib/core/state.mjs";
import { canonicalJson, sha256 } from "../cli/lib/core/upstream-state.mjs";
import { fetchSource, sourceUrl, SOURCE_LIMITS } from "../cli/lib/research/sources.mjs";
import { fixtureMaterials, ROOT } from "./helpers.mjs";

const TOPIC = "plan/upstream/topic.json";
const RESEARCH = "plan/research.json";
const PROPOSAL = "plan/proposal.md";
const INTENT = "plan/intent.json";
const SOURCES = "plan/upstream/evidence/sources.json";
const rawPath = (id) => `.onevideo/upstream/sources/${id}.txt`;
const chosen = "plan/upstream/research.inputs.json";
const fixtures = (name, file) => JSON.parse(readFileSync(join(ROOT, "tests/fixtures/upstream", name, file)));

function workspace(t, name = "normal", modify = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "ov-research-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, value) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value));
  };
  const get = (path) => JSON.parse(readFileSync(join(root, path)));
  const exists = (path) => existsSync(join(root, path));
  const ov = (...args) => spawnSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), ...args], {
    cwd: root, encoding: "utf8", timeout: 15000, env: { ...process.env, ONEVIDEO_WORKERS: "must-not-dispatch" },
  });
  const command = (status, ...args) => {
    const result = ov(...args);
    assert.equal(result.status, status, result.error?.message ?? result.stderr ?? result.stdout);
    return result;
  };
  const up = (status, ...args) => {
    const result = command(status, "upstream", ...args, "--json");
    assert.equal(result.stderr, "");
    return JSON.parse(result.stdout);
  };
  const fixture = fixtures(name, "evidence.json");
  const projectId = `research-${name}`;
  const config = JSON.parse(readFileSync(join(ROOT, "examples/leap-year-intent/onevideo.json")));
  put("onevideo.json", { ...config, upstream: { version: 1, projectId } });
  const assessment = {
    question: `${fixture.topic}如何变化？`, angle: "按年比较原始合计", difficulty: "注意口径",
    minimumSources: ["年报"], conflictRisk: "口径有别", evidenceGaps: [], sourceLeads: ["不可自动访问的提示"],
    scopeFit: true, referenceDate: fixture.asOf,
    ratings: Object.fromEntries(["answerability", "audienceValue", "evidenceAvailability", "timeliness", "visualFeasibility"]
      .map((criterion) => [criterion, { score: 4, reason: "模拟选题" }])),
  };
  const selection = JSON.stringify({
    version: 1, runId: "topic-fixture", selected: { id: `topic-${"a".repeat(64)}`, status: "eligible", reasons: [], score: 20, assessment },
    reason: "offline fixture", inputs: { "brief.json": "a".repeat(64) },
  });
  const sources = [], byPeriod = new Map();
  for (const row of fixture.sources) {
    const body = `${row.locator}：纸本外借 ${row.value}${fixture.unit}；${row.quote}`;
    put(rawPath(row.id), `${body}\nARCHIVE-PRIVATE-${row.id}\n`);
    sources.push({
      id: row.id, url: `https://data.example.org/${row.id}.txt`, title: row.locator, publisher: row.publisher,
      author: "unknown", publishedOn: row.published, kind: "official", origin: null, snapshot: rawPath(row.id),
      license: { terms: "synthetic fixture; approved short quote and private snapshot", excerpt: true, snapshot: true },
    });
    const observedOn = `${row.period}-12-31`;
    const group = byPeriod.get(row.period) ?? [];
    group.push({
      source: row.id, raw: String(row.value), locator: { kind: "table", label: row.locator, start: 0, end: body.length },
      basis: { unit: fixture.unit, denominator: "全馆纸本外借", basePeriod: "不适用" }, observedOn, relation: "support",
    });
    byPeriod.set(row.period, group);
  }
  const scope = { entity: "青鹭港市立图书馆", metric: "纸本外借", region: "青鹭港", period: "2023–2024" };
  const facts = [...byPeriod].map(([period, observations]) => ({
    id: `loans-${period}`, key: true, scope: { ...scope, period }, observations,
  }));
  if (name === "normal") facts.push({
    id: "loan-change", key: true, scope: { ...scope, metric: "纸本外借增长率" },
    formula: { operation: "percent-change", inputs: ["loans-2023", "loans-2024"], basis: { unit: "%", denominator: "全馆纸本外借", basePeriod: "2023" } },
  });
  const worksheet = { version: 1, asOf: fixture.asOf, sources, facts };
  modify(worksheet, { root, put });
  put(SOURCES, worksheet);
  put("plan/materials.json", fixtureMaterials(worksheet.sources));
  applyUpstreamStage(loadProject(root), {
    version: 1, projectId, stage: "topic", runId: "topic-fixture", inputs: {},
    products: { [TOPIC]: sha256(selection) }, base: { [TOPIC]: null, "plan/upstream/topic.inputs.json": null },
  }, { [TOPIC]: selection });
  const contents = () => readdirSync(root, { recursive: true, withFileTypes: true }).filter((file) => file.isFile())
    .map((file) => [join(file.parentPath, file.name), sha256(readFileSync(join(file.parentPath, file.name)))]).sort();
  return { root, put, get, exists, up, command, contents, worksheet };
}

test("U2 plans, applies and replays the normal U0 fixture; approvals remain explicit and research stales proposal", (t) => {
  const { root, put, get, exists, up, command, contents } = workspace(t);
  const before = contents();
  assert.equal(up(0, "research", "--plan").status, "planned");
  assert.deepEqual(contents(), before);
  const run = up(0, "research");
  assert.equal(run.status, "awaiting-selection");
  assert.equal(exists(RESEARCH), false);
  assert.deepEqual(validateNamed("source-evidence", run.projection.evidence), []);
  assert.deepEqual(validateNamed("upstream-run", get(run.runPath)), []);
  assert.equal(run.projection.research.facts.at(-1).confidence, "estimate");
  assert.equal(run.projection.research.facts.at(-1).value, 33.333333);
  const beforeReplay = contents();
  assert.deepEqual(up(0, "research", "--replay", run.runId).projection, run.projection);
  assert.deepEqual(contents(), beforeReplay);
  assert.equal(up(0, "research", "--apply", run.runId).approved, false);
  assert.deepEqual(validateNamed("research", get(RESEARCH)), []);
  assert.ok(get(chosen).inputs[`plan/upstream/evidence/${run.runId}.json`]);
  assert.match(up(1, "proposal", "--plan").reason, /approval-required: research/);
  assert.match(command(1, "approve", "proposal").stderr, /missing plan\/intent/);
  assert.equal(exists("state.json"), false);
  command(0, "approve", "research", "--note", "fixture only");
  const approved = contents();
  assert.equal(up(0, "proposal", "--plan").status, "planned");
  assert.deepEqual(contents(), approved);
  const proposal = up(0, "proposal");
  assert.match(proposal.projection.proposal, /观众的逐段追问[\s\S]+明确不讲/);
  assert.equal(exists(PROPOSAL), false);
  assert.deepEqual(up(0, "proposal", "--replay", proposal.runId).projection, proposal.projection);
  assert.equal(up(0, "proposal", "--apply", proposal.runId).approved, false);
  assert.deepEqual(validateNamed("intent", get(INTENT)), []);
  assert.deepEqual(get(INTENT).keyClaims, ["loans-2023", "loans-2024", "loan-change"]);
  assert.equal(get("state.json").stages.proposal, undefined);
  command(0, "approve", "proposal");
  assert.equal(up(0, "research").status, "awaiting-selection");
  assert.match(command(0, "status").stdout, /proposal\s+approved/);
  assert.ok(archiveFiles(root, {}).every((path) => !path.startsWith(".onevideo/") &&
    !readFileSync(join(root, path), "utf8").includes("ARCHIVE-PRIVATE")));
  put(RESEARCH, { ...get(RESEARCH), asOf: "2025-02-02" });
  assert.match(up(1, "proposal").reason, /hash-mismatch: plan\/research.json/);
  assert.match(up(1, "proposal", "--apply", proposal.runId).reason, /hash-mismatch: plan\/research.json/);
  assert.match(command(1, "approve", "proposal").stderr, /hash-mismatch: plan\/research.json/);
  assert.equal(up(0, "proposal", "--replay", proposal.runId).status, "replayed");
});

test("research and proposal can replay the rules fingerprint issued by U2 before U3", (t) => {
  const { up, get, put, command } = workspace(t);
  const legacyCommand = "6f758712b476ce88e87cf2a0cee408fe51a5575dfb585f85ecfa24ea917c12aa";
  const legacy = (stage, run) => {
    const record = get(run.runPath);
    const modules = stage === "research" ? ["index", "sources", "verify"] : ["index", "proposal"];
    record.versions.rules.sha256 = sha256(canonicalJson([legacyCommand, ...modules.map((name) =>
      sha256(readFileSync(join(ROOT, "cli/lib/research", name + ".mjs"))))]));
    record.versions.rules.version = "1";
    put(run.runPath, record);
    assert.deepEqual(up(0, stage, "--replay", run.runId).projection, run.projection);
  };
  const research = up(0, "research");
  legacy("research", research);
  up(0, "research", "--apply", research.runId);
  command(0, "approve", "research");
  legacy("proposal", up(0, "proposal"));
});

test("rules-v2 research and proposal candidates recorded before the replay fix remain selectable", (t) => {
  const { up, get, put, command } = workspace(t);
  const previous = {
    research: ["3b29654e70c75baeffb9b0b40014c0f55bd1d305bae871393916be5d9ee78451",
      "40ec6d30865b059d90c8b1d0091f7f221d86c5aada264820a787deff5eaec2f1"],
    proposal: ["061899e8f656beb13ce61c6c9c8fc81fdf376a2bd638b51b20525f0c8c25ca5c",
      "84bbf855d7299519e983bfabe754c223a353fbd97ab856bc6f39a6f8b05c6f21"],
  };
  for (const stage of ["research", "proposal"]) {
    const runs = previous[stage].map((sha256) => {
      const run = up(0, stage);
      const record = get(run.runPath);
      put(run.runPath, { ...record, versions: { ...record.versions, rules: { version: "2", sha256 } } });
      assert.deepEqual(up(0, stage, "--replay", run.runId).projection, run.projection);
      return run;
    });
    const plan = up(0, "plan");
    assert.equal(plan.next.action, "select");
    for (const run of runs) assert.equal(plan.candidates.find(({ runId }) => runId === run.runId).status, "awaiting-selection");
    assert.equal(up(0, stage, "--apply", runs[0].runId).approved, false);
    command(0, "approve", stage);
  }
});

test("a proposal recorded before material collection still replays its frozen projection", (t) => {
  const { up, get, put, command } = workspace(t);
  const research = up(0, "research");
  up(0, "research", "--apply", research.runId);
  command(0, "approve", "research");
  const proposal = up(0, "proposal");
  const record = get(proposal.runPath);
  record.versions.rules = { version: "2", sha256: "7e945ea14cf56d493c9447509848fa7adb6b85cc84bd6adf9d25d9d157630396" };
  put(proposal.runPath, record);
  assert.deepEqual(up(0, "proposal", "--replay", proposal.runId).projection, proposal.projection);
});

test("conflicting U0 fixture evidence stays out of research facts and cannot be applied", (t) => {
  const { up, exists } = workspace(t, "conflict");
  const run = up(1, "research");
  assert.equal(run.projection.outcome.reason, "key-evidence-unresolved");
  assert.equal(fixtures("conflict", "response.json").openQuestions.length, run.projection.research.openQuestions.length);
  assert.match(run.projection.research.openQuestions[0], /数值冲突/);
  assert.deepEqual(run.projection.research.facts.map(({ id }) => id), ["loans-2023"]);
  assert.deepEqual(up(0, "research", "--replay", run.runId).projection, run.projection);
  assert.match(up(1, "research", "--apply", run.runId).reason, /key-evidence-unresolved/);
  assert.equal(exists(RESEARCH), false);
});

test("subtracting percentages produces percentage points, not percent change", (t) => {
  const { up, put, worksheet } = workspace(t, "normal", ({ facts }, { put }) => {
    for (const [index, raw] of ["40", "50"].entries()) {
      const observation = facts[index].observations[0];
      const body = `${observation.locator.label}：纸本外借占比 ${raw}%。`;
      put(rawPath(observation.source), body);
      Object.assign(observation, { raw, basis: { ...observation.basis, unit: "%" }, locator: { ...observation.locator, end: body.length } });
    }
    facts.at(-1).formula.operation = "difference";
    facts.at(-1).formula.basis.unit = "pp";
  });
  const fact = up(0, "research").projection.research.facts.at(-1);
  assert.equal(fact.value, 10);
  assert.equal(fact.unit, "pp");
  assert.match(fact.claim, /10个百分点/);
  worksheet.facts.at(-1).formula.basis.unit = "%";
  put(SOURCES, worksheet);
  assert.match(up(1, "research").projection.research.openQuestions[0], /推算缺少/);
});

test("different observation dates in the same period are separate facts, not a conflict", (t) => {
  const { up, put, worksheet } = workspace(t, "normal", ({ facts }) => {
    facts.pop();
    facts[1].scope.period = facts[0].scope.period;
    facts[0].observations[0].observedOn = "2023-12-30";
    facts[1].observations[0].observedOn = "2023-12-31";
  });
  const { research } = up(0, "research").projection;
  assert.deepEqual(research.facts.map(({ value }) => value), [12, 16]);
  assert.match(research.facts[0].scope, /2023-12-30/);
  assert.match(research.facts[1].scope, /2023-12-31/);
  const second = worksheet.facts[1].observations[0];
  second.observedOn = "2023-12-30";
  put(SOURCES, worksheet);
  assert.match(up(1, "research").reason, /duplicate fact scope and observation date/);
  second.observedOn = "2023-12-31";
  worksheet.facts[0].observations.push(second);
  worksheet.facts.pop();
  put(SOURCES, worksheet);
  assert.match(up(1, "research").projection.research.openQuestions[0], /数据日期不同/);
});

test("text observations project exact quoted values without authorizing unsourced numbers", (t) => {
  const { up } = workspace(t, "normal", ({ facts }) => {
    const input = facts[0];
    facts.push({
      id: "measurement-title", key: false, scope: { ...input.scope, metric: "测量名称" },
      observations: [{ ...input.observations[0], raw: "纸本外借", valueKind: "text",
        basis: { unit: "不适用", denominator: "不适用", basePeriod: "不适用" } }],
    });
  });
  const { research } = up(0, "research").projection;
  assert.equal(research.facts.at(-1).value, "纸本外借");
  assert.equal(research.allowNumbers, undefined);
});

test("numeric verification cannot match the unsigned or exponent fragment of a quote", (t) => {
  const { up, put, worksheet } = workspace(t);
  const observation = worksheet.facts[0].observations[0];
  const quote = (text, raw, unit) => {
    const body = `${observation.locator.label}：${text}。`;
    put(rawPath(observation.source), body);
    Object.assign(observation, { raw, basis: { ...observation.basis, unit }, locator: { ...observation.locator, end: body.length } });
    put(SOURCES, worksheet);
  };
  quote("−12%", "12", "%");
  assert.match(up(1, "research").projection.research.openQuestions[0], /原值/);
  quote("1e12元", "12", "元");
  assert.match(up(1, "research").projection.research.openQuestions[0], /原值/);
  quote("−12%", "-12", "%");
  const first = up(1, "research").projection.research.facts[0];
  assert.equal(first.value, -12);
  assert.equal(first.unit, "%");
});

test("dashes after a measurement are not negative signs", (t) => {
  const { up, put, worksheet } = workspace(t);
  const observation = worksheet.facts[0].observations[0];
  for (const [measurement, expected] of [["10℃－12℃", false], ["10℃-12℃", false], ["10-12℃", false], ["10℃，－12℃", true]]) {
    const body = `${observation.locator.label}：${measurement}。`;
    put(rawPath(observation.source), body);
    Object.assign(observation, {
      raw: "-12", basis: { ...observation.basis, unit: "℃" }, locator: { ...observation.locator, end: body.length },
    });
    put(SOURCES, worksheet);
    const { facts } = up(1, "research").projection.research;
    assert.equal(facts.some(({ id, value }) => id === "loans-2023" && value === -12), expected, measurement);
  }
});

test("whitespace separates a negative measurement from the preceding table field", (t) => {
  const { up, put, worksheet } = workspace(t, "normal", ({ facts }) => { facts.pop(); });
  const observation = worksheet.facts[0].observations[0];
  for (const separator of ["\t", " ", "\n"]) {
    const body = `${observation.locator.label}：2024${separator}-12%。`;
    put(rawPath(observation.source), body);
    Object.assign(observation, {
      raw: "-12", basis: { ...observation.basis, unit: "%" }, locator: { ...observation.locator, end: body.length },
    });
    put(SOURCES, worksheet);
    assert.equal(up(0, "research").projection.research.facts[0].value, -12, JSON.stringify(separator));
  }
});

test("unit verification accepts adjacent Chinese prose but not a prefix of a per-unit measurement", (t) => {
  const { up, put, worksheet } = workspace(t, "normal", ({ facts }, { put }) => {
    const observation = facts[0].observations[0];
    const body = `${observation.locator.label}：12万册次后趋稳。`;
    put(rawPath(observation.source), body);
    observation.locator.end = body.length;
  });
  assert.equal(up(0, "research").projection.research.facts[0].value, 12);
  const observation = worksheet.facts[0].observations[0];
  for (const compound of ["元/人", "元 ／ 人"]) {
    const body = `${observation.locator.label}：12${compound}。`;
    put(rawPath(observation.source), body);
    Object.assign(observation, { basis: { ...observation.basis, unit: "元" }, locator: { ...observation.locator, end: body.length } });
    put(SOURCES, worksheet);
    assert.match(up(1, "research").projection.research.openQuestions[0], /原值/);
  }
});

test("a spaced slash between prices separates measurements rather than extending their units", (t) => {
  const { up } = workspace(t, "normal", ({ facts }, { put }) => {
    facts.pop();
    const observation = facts[0].observations[0];
    const body = `${observation.locator.label}：日场/夜场：12元 / 15元。`;
    put(rawPath(observation.source), body);
    observation.basis.unit = "元";
    observation.locator.end = body.length;
  });
  const { facts } = up(0, "research").projection.research;
  assert.equal(facts[0].value, 12);
  assert.equal(facts[0].unit, "元");
});

test("fake locators and incompatible measurement bases are unresolved; reprints don't add independent support", (t) => {
  const { up, put, worksheet } = workspace(t, "normal", ({ sources, facts }) => {
    sources.push({ ...sources[0], id: "wire-copy", url: "https://copy.example.org/reprint", kind: "reprint", origin: sources[0].id });
    facts[0].observations.push({ ...facts[0].observations[0], source: "wire-copy" });
  });
  const { evidence } = up(0, "research").projection;
  assert.equal(evidence.facts[0].checks[1].originId, evidence.facts[0].checks[0].originId);
  assert.equal(evidence.facts[0].checks[1].status, "duplicate");
  worksheet.facts[0].observations[1].basis = { ...worksheet.facts[0].observations[0].basis, basePeriod: "2019", denominator: "每人" };
  put(SOURCES, worksheet);
  assert.match(up(1, "research").projection.research.openQuestions[0], /基期不一致/);
  const observation = worksheet.facts[0].observations[1];
  const mismatchedBody = `${observation.locator.label}：纸本外借 12册次；转载。`;
  put(rawPath("wire-copy"), mismatchedBody);
  worksheet.sources.at(-1).snapshot = rawPath("wire-copy");
  observation.locator = { ...observation.locator, end: mismatchedBody.length };
  observation.basis = { ...worksheet.facts[0].observations[0].basis, unit: "册次" };
  put(SOURCES, worksheet);
  assert.match(up(1, "research").projection.research.openQuestions[0], /单位、分母或基期不一致/);
  observation.basis.unit = "万册次";
  put(SOURCES, worksheet);
  assert.match(up(1, "research").projection.research.openQuestions[0], /位置、原值/);
  observation.basis.unit = "册次";
  observation.locator.label = "不存在的表";
  put(SOURCES, worksheet);
  assert.match(up(1, "research").projection.research.openQuestions[0], /位置、原值/);
});

test("source byte changes prevent application; unauthorized snapshots are not frozen or archived", (t) => {
  const { root, up, put, get, command, worksheet, exists } = workspace(t);
  const raw = rawPath(worksheet.sources[0].id);
  const original = readFileSync(join(root, raw), "utf8");
  const run = up(0, "research");
  put(raw, original.replace("ARCHIVE-PRIVATE", "CHANGED-PRIVATE"));
  assert.equal(up(0, "research", "--replay", run.runId).status, "replayed");
  assert.match(up(1, "research", "--apply", run.runId).reason, /hash-mismatch: \.onevideo\/upstream\/sources/);
  put(raw, original);
  up(0, "research", "--apply", run.runId);
  command(0, "approve", "research");
  put(raw, original + "changed");
  assert.match(up(1, "proposal", "--plan").reason, /hash-mismatch: \.onevideo\/upstream\/sources/);
  put(raw, original);
  worksheet.sources[0].license.snapshot = false;
  put(SOURCES, worksheet);
  const unlicensed = up(1, "research");
  assert.equal(unlicensed.projection.outcome.reason, "licensed-snapshots-required");
  assert.equal(get(unlicensed.runPath).replay.status, "incomplete");
  assert.equal(exists(`.onevideo/upstream/runs/${unlicensed.runId}/response.txt`), false);
  assert.equal(exists(`.onevideo/upstream/runs/${unlicensed.runId}/frozen/${raw}`), false);
  assert.equal(up(1, "research", "--replay", unlicensed.runId).status, "incomplete");
  assert.ok(archiveFiles(root, {}).every((path) => !readFileSync(join(root, path), "utf8").includes("ARCHIVE-PRIVATE")));
  worksheet.sources[0].license.excerpt = false;
  put(SOURCES, worksheet);
  const noExcerpt = up(1, "research");
  assert.equal(noExcerpt.projection.evidence.sources[0].status, "unlicensed");
  assert.equal(noExcerpt.projection.evidence.facts[0].checks[0].quote, undefined);
});

test("a long key claim remains the proposal conclusion and supplies a compact factual thesis", (t) => {
  const { up, command } = workspace(t, "normal", ({ facts }) => {
    facts.pop();
    facts[0].scope.entity = "青鹭港市立图书馆".repeat(27);
  });
  const run = up(0, "research");
  const first = run.projection.research.facts[0];
  assert.ok(first.claim.length > 240);
  up(0, "research", "--apply", run.runId);
  command(0, "approve", "research");
  const { proposal, intent } = up(0, "proposal").projection;
  assert.match(intent.thesis, /loans-2023：12万册次/);
  assert.deepEqual(validateNamed("intent", intent), []);
  assert.ok(proposal.split("\n").find((line) => line.startsWith("- **结论与适用边界**")).includes(first.claim));
  assert.ok(proposal.split("\n").find((line) => line.startsWith("- 收束")).includes(first.claim));
});

test("proposal import reuses reviewed claim gate and does not overwrite edits or approve revisions", (t) => {
  const { root, up, put, get, exists, command } = workspace(t);
  const run = up(0, "research");
  up(0, "research", "--apply", run.runId);
  command(0, "approve", "research");
  const proposal = up(0, "proposal");
  up(0, "proposal", "--apply", proposal.runId);
  command(0, "approve", "proposal");
  const intent = get(INTENT);
  put("draft.json", { proposal: "# 草稿", intent: { ...intent, keyClaims: ["unknown"] } });
  assert.match(up(1, "proposal", "--import", "draft.json").reason, /needs exactly one fact/);
  const revisedIntent = JSON.stringify({ ...intent, tone: "人工修订后待重审" }, null, 2);
  put(PROPOSAL, "# 人工修订");
  put(INTENT, revisedIntent);
  const replacement = up(0, "proposal");
  assert.match(up(1, "proposal", "--apply", replacement.runId).reason, /edited-product/);
  put("draft.json", { proposal: "# 人工修订", intent: revisedIntent });
  const imported = up(0, "proposal", "--import", "draft.json");
  up(0, "proposal", "--apply", imported.runId);
  assert.equal(readFileSync(join(root, INTENT), "utf8"), revisedIntent);
  assert.equal(exists(PROPOSAL), true);
  assert.match(command(0, "status").stdout, /proposal\s+stale/);
});

function response(statusCode, headers, chunks = []) {
  return Object.assign(Readable.from(chunks.map((chunk) => Buffer.from(chunk))), { statusCode, headers });
}

test("public source adapter pins DNS, rejects private redirects and enforces type and streaming limits offline", async () => {
  for (const url of ["file:///etc/passwd", "https://user:pass@www.example.org/data", "https://www.example.org/?token=x",
    "http://0x7f000001/", "https://[::ffff:127.0.0.1]/", "https://169.254.169.254/", "http://localhost/"]) {
    assert.throws(() => sourceUrl(url), /source URL/);
  }
  const seen = [];
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const url = "https://data.example.org/original";
  const adapter = {
    lookup, open: async (request, { address }) => {
      seen.push([request.href, address]);
      return request.href === url ? response(302, { location: "/document" })
        : response(200, { "content-type": "text/plain; charset=utf-8" }, ["原文"]);
    },
  };
  assert.equal((await fetchSource(url, adapter)).bytes.toString(), "原文");
  assert.deepEqual(seen, [[url, "93.184.216.34"], ["https://data.example.org/document", "93.184.216.34"]]);
  await assert.rejects(fetchSource(url, { ...adapter, open: async () => response(302, { location: "http://127.0.0.1/" }) }), /source URL/);
  await assert.rejects(fetchSource(url, { ...adapter, open: async () => response(302, { location: "https://other.example.org/" }) }), /approved origin/);
  await assert.rejects(fetchSource(url, { ...adapter, lookup: async () => [...await lookup(), { address: "10.2.3.4", family: 4 }] }), /public addresses/);
  await assert.rejects(fetchSource(url, { ...adapter, open: async () => response(403, { "content-type": "text/plain" }, ["search excerpt"]) }), /public UTF-8/);
  await assert.rejects(fetchSource(url, { ...adapter, limits: { ...SOURCE_LIMITS, bytes: 8 },
    open: async () => response(200, { "content-type": "text/plain" }, ["12345", "67890"]) }), /byte limit/);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { loadProject, pipelineDef } from "../cli/lib/core/project.mjs";
import { applyUpstreamStage, approveStage, stageStatus } from "../cli/lib/core/state.mjs";
import { sha256, upstreamManifestPath } from "../cli/lib/core/upstream-state.mjs";
import { shotPrompt } from "../cli/lib/prompts/shotplan.mjs";
import { statCardValue, validateShotPlan } from "../cli/lib/shotplan/index.mjs";
import { materializeStoryboard } from "../cli/lib/shotplan/materialize.mjs";
import { fixtureMaterials, ROOT, scriptApprovalArgs } from "./helpers.mjs";

const configPath = "onevideo.json", state = "state.json", script = "plan/script.json", assets = "plan/assets.json";
const shots = "plan/upstream/shots.json", board = "plan/storyboard.json", media = "public/assets/illustration.svg";
const fixture = (path) => readFileSync(join(ROOT, "tests/fixtures/upstream", path));

test("documentary stat cards display calendar years and Nintendo copy counts without grouping", async () => {
  const template = createRequire(join(ROOT, "template/package.json"));
  const { transform } = createRequire(template.resolve("@remotion/bundler"))("esbuild");
  const { code } = await transform(readFileSync(join(ROOT, "template/src/engine/format.ts"), "utf8"), { loader: "ts", format: "esm" });
  const { fmt } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
  const display = (fact) => {
    const { value, format } = statCardValue(fact);
    return fmt(value, format);
  };
  assert.equal(display({ value: 1996, unit: "年" }), "1996年");
  assert.equal(display({ value: 28.66, unit: "million pcs." }), "2866万份");
  assert.equal(display({ value: 1996, unit: "件" }), "1,996件");
  assert.equal(display({ value: 12.345, unit: "million pcs." }), "12.345million pcs.");
});

test("a stat card shown at the start reveals its scope as the value is said", () => {
  const fact = { id: "launch", value: 1996, unit: "年", claim: "首作在日本发行，首发年份为1996年。", scope: "日本",
    source: { title: "官方年表", locator: "首作" } };
  const scene = { id: "history", sceneType: "stat-cards", shots: [
    { id: "first", cue: "首作在日本发行", evidence: [{ factId: fact.id, display: "value" }] },
  ] };
  const hash = "0".repeat(64);
  const selection = { version: 1, shotPlanSha256: hash, scenes: [{ id: scene.id, type: scene.sceneType }] };
  const { scenes: [card] } = materializeStoryboard({
    script: { scenes: [{ id: scene.id, narration: fact.claim }] }, research: { facts: [fact] },
    shots: { scenes: [scene] }, shotPlanSha256: hash,
  }, Buffer.from(JSON.stringify(selection)));
  assert.equal(card.props.cards[0].cue, "first");
  assert.equal(card.cues[card.props.cards[0].noteCue], "为1996年");
});
const selections = [
  { id: "hook", type: "media", assetId: "illustration", fit: "cover", portraitFit: "contain" },
  { id: "first-year", type: "stat-cards" }, { id: "next-year", type: "stat-cards" },
];

function workspace(t, { aspect = "16:9", pipeline = "data-explainer", gates = {}, firstValue } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ov-shots-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, value) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  };
  const get = (path) => readFileSync(join(root, path));
  const json = (path) => JSON.parse(get(path));
  const exists = (path) => existsSync(join(root, path));
  const snapshot = () => readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => [join(entry.parentPath, entry.name), sha256(readFileSync(join(entry.parentPath, entry.name)))]).sort();
  const ov = (status, ...args) => {
    const result = spawnSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), ...args], {
      cwd: root, encoding: "utf8", timeout: 15_000, env: { ...process.env, PATH: "/nonexistent", ONEVIDEO_WORKERS: "" },
    });
    assert.equal(result.status, status, result.error?.message ?? (result.stderr || result.stdout));
    return result;
  };
  const up = (status, ...args) => JSON.parse(ov(status, "upstream", ...args, "--json").stdout);
  const select = (entries = selections) => put("selection.json", { version: 1, shotPlanSha256: sha256(get(shots)), scenes: entries });
  const config = {
    ...JSON.parse(readFileSync(join(ROOT, "examples/leap-year-intent/onevideo.json"))), pipeline, aspect,
    gates: { ...(pipeline === "documentary" && { staticRatioMax: 0.3 }), ...gates },
    targetSeconds: 30, upstream: { version: 1, projectId: "shot-fixture" },
  };
  put(configPath, config);
  put("plan/materials.json", fixtureMaterials());
  const project = loadProject(root), manifest = pipelineDef(config.pipeline, config);
  const status = (stage) => stageStatus(project, manifest).find(({ id }) => id === stage);
  const apply = (stage, products, inputs) => {
    const files = Object.fromEntries(Object.entries(products).map(([path, value]) => [path, JSON.stringify(value)]));
    applyUpstreamStage(project, {
      version: 1, stage, runId: "fixture-" + stage, projectId: config.upstream.projectId,
      inputs: Object.fromEntries(inputs.map((path) => [path, sha256(get(path))])),
      products: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, sha256(bytes)])),
      base: Object.fromEntries([...Object.keys(files), upstreamManifestPath(stage)].map((path) => [path, null])),
    }, files);
  };
  const sample = JSON.parse(fixture("normal/evidence.json"));
  const facts = sample.sources.map((source) => ({
    id: "loans-" + source.period, claim: source.quote, scope: source.period + " 年，" + sample.scope + `；数据日期：${source.period}-12-31`,
    value: source.value, unit: sample.unit, source: { title: source.publisher + "年报", locator: source.locator },
  }));
  if (firstValue !== undefined) {
    facts[0].value = firstValue;
    facts[0].claim = `纸本外借${firstValue}${sample.unit}。`;
  }
  const research = "plan/research.json", proposal = "plan/proposal.md", intent = "plan/intent.json", topic = "plan/upstream/topic.json";
  apply("topic", { [topic]: {} }, []);
  apply("research", { [research]: { topic: sample.topic, asOf: sample.asOf, facts } }, [topic, upstreamManifestPath("topic"), "plan/materials.json"]);
  approveStage(project, manifest, "research");
  apply("proposal", { [proposal]: "fixture proposal",
    [intent]: { audience: "中文观众", promise: "读懂口径", thesis: "按年比较", tone: "平实", keyClaims: facts.map(({ id }) => id) } },
  [research, upstreamManifestPath("research")]);
  approveStage(project, manifest, "proposal");
  apply("script", { [script]: { title: sample.topic, scenes: [
    { id: "hook", beat: "hook", question: "借阅量变了多少？", lines: ["借阅量变了多少？"], claims: [] },
    { id: "first-year", beat: "setup", question: "起点如何？", narration: facts[0].claim, claims: [facts[0].id] },
    { id: "next-year", beat: "landing", question: "后来如何？", narration: facts[1].claim, claims: [facts[1].id] },
  ] } }, [configPath, proposal, intent, upstreamManifestPath("proposal"), research, upstreamManifestPath("research"), "plan/materials.json"]);
  put("requirements.json", fixture("normal/shot-response.json"));
  put(assets, { items: [{ id: "illustration", kind: "image", file: "assets/illustration.svg", license: "own" }] });
  put(media, fixture("image.svg"));
  const applyShots = () => {
    const { runId } = up(0, "shots", "--import", "requirements.json");
    return up(0, "shots", "--apply", runId);
  };
  return { config, put, get, json, exists, snapshot, ov, up, select, status, applyShots, root };
}

test("U4 separates reviewable requirements from a deterministic storyboard; neither applies an approval", (t) => {
  const w = workspace(t);
  assert.match(w.up(1, "shots", "--plan").reason, /approval-required: script/);
  w.ov(0, "approve", "script", ...scriptApprovalArgs(w.root));
  const initial = w.snapshot();
  assert.equal(w.up(0, "shots", "--plan").status, "planned");
  assert.deepEqual(w.snapshot(), initial);
  const unknownCost = w.up(1, "shots");
  assert.match(unknownCost.reason, /cost is unknown/);
  assert.match(w.up(1, "shots", "--replay", unknownCost.runId).reason, /cost is unknown/);
  assert.ok(!w.exists("plan/costs.json"));
  const plan = w.up(0, "shots", "--import", "requirements.json");
  assert.equal(plan.status, "awaiting-selection");
  assert.ok(!w.exists(shots) && !w.exists(board));
  const beforeReplay = w.snapshot();
  assert.deepEqual(w.up(0, "shots", "--replay", plan.runId).projection, plan.projection);
  assert.deepEqual(w.snapshot(), beforeReplay);
  const beforeApply = w.get(state);
  assert.equal(w.up(0, "shots", "--apply", plan.runId).approved, false);
  assert.deepEqual(w.get(state), beforeApply);
  assert.match(w.up(1, "storyboard", "--plan").reason, /approval-required: assets/);
  w.ov(0, "approve", "assets");
  const beforeBoard = w.snapshot();
  const handoff = w.up(0, "storyboard", "--plan");
  assert.equal(handoff.selectionRequired, true);
  assert.equal(handoff.shotPlanSha256, sha256(w.get(shots)));
  assert.deepEqual(w.snapshot(), beforeBoard);
  w.select();
  const draft = w.up(0, "storyboard", "--import", "selection.json");
  assert.equal(draft.status, "awaiting-selection");
  assert.ok(!w.exists(board));
  const scenes = draft.projection.storyboard.scenes;
  assert.deepEqual(scenes.map(({ id }) => id), w.json(script).scenes.map(({ id }) => id));
  assert.equal(scenes[0].props.fit, "cover");
  assert.equal(scenes[0].props.portraitFit, "contain");
  assert.equal(scenes[0].props.caption, "非事实示意");
  assert.deepEqual(scenes[0].cues, { opening: "借阅量变了多少" });
  assert.deepEqual(scenes.map(({ shots }) => shots[0].evidence?.[0].claim), [undefined, "loans-2023", "loans-2024"]);
  assert.equal(scenes[1].props.cards[0].value, 12);
  assert.equal(scenes[1].props.cards[0].format.suffix, "万册次");
  assert.match(scenes[1].props.cards[0].note, /2023 年/);
  assert.match(scenes[1].props.cards[0].note, /数据日期：2023年12月31日/);
  assert.deepEqual(w.up(0, "storyboard", "--replay", draft.runId).projection, draft.projection);
  assert.ok(!w.exists(`.onevideo/upstream/runs/${draft.runId}/frozen/${media}`));
  const approval = w.get(state);
  assert.equal(w.up(0, "storyboard", "--apply", draft.runId).approved, false);
  assert.deepEqual(w.get(state), approval);
  w.ov(0, "approve", "storyboard");
  assert.equal(w.status("storyboard").status, "approved");
  assert.match(w.ov(1, "fix", "--apply").stderr, /cannot overwrite a tracked upstream storyboard/);
  assert.equal(w.status("storyboard").status, "approved");
  w.put(media, "<svg>replacement</svg>");
  assert.equal(w.status("storyboard").status, "stale");
  assert.equal(w.status("script").status, "approved");
  assert.match(w.ov(1, "approve", "storyboard").stderr, /hash-mismatch/);
  assert.match(w.up(1, "storyboard", "--import", "selection.json").reason, /not an available approved match/);
  assert.deepEqual(w.up(0, "storyboard", "--replay", draft.runId).projection, draft.projection);
});

test("U4 rejects missing or cross-scene evidence, vanished cues, and invented storyboard fields", (t) => {
  const w = workspace(t);
  w.ov(0, "approve", "script", ...scriptApprovalArgs(w.root));
  const normal = JSON.parse(fixture("normal/shot-response.json"));
  const bad = (mutate, reason) => {
    const response = structuredClone(normal);
    mutate(response);
    w.put("bad.json", response);
    const candidate = w.up(1, "shots", "--import", "bad.json");
    assert.match(candidate.reason, reason);
    assert.match(w.up(1, "shots", "--apply", candidate.runId).reason, reason);
    assert.ok(!w.exists(shots));
  };
  bad(({ scenes }) => {
    scenes[1].sceneType = "title";
    Object.assign(scenes[1].shots[0], { evidence: [], illustration: true });
  }, /missing shot evidence/);
  bad(({ scenes }) => { scenes[1].shots[0].evidence = [JSON.parse(fixture("conflict/shot-binding.json"))]; }, /linked by this scene/);
  bad(({ scenes }) => { scenes[0].shots[0].cue = "旁白中没有这句"; }, /cue phrase not found/);
  bad(({ scenes }) => { scenes[0].shots[0].assetId = "invented"; }, /unknown field "assetId"/);
  bad(({ scenes }) => { scenes[0].shots[0].at = 12; }, /unknown field "at"/);
});

test("U4 blocks stale apply, unsupported framing and hand edits; an explicit code fallback remains possible", (t) => {
  const w = workspace(t, { pipeline: "documentary", gates: { minAssetsPerMinute: 0 } });
  w.ov(0, "approve", "script", ...scriptApprovalArgs(w.root));
  w.applyShots();
  w.ov(0, "approve", "assets");
  w.select([{ ...selections[0], portraitFit: "stretch" }, ...selections.slice(1)]);
  assert.match(w.up(1, "storyboard", "--import", "selection.json").reason, /portraitFit/);
  w.select([{ id: "hook", type: "bullets" }, ...selections.slice(1)]);
  assert.match(w.up(1, "storyboard", "--import", "selection.json").reason, /selected scene type/);
  w.select();
  const draft = w.up(0, "storyboard", "--import", "selection.json");
  w.put(media, "<svg>new bytes</svg>");
  assert.match(w.up(1, "storyboard", "--apply", draft.runId).reason, /hash-mismatch: public\/assets/);
  assert.ok(!w.exists(board));
  w.select([{ id: "hook", type: "title" }, ...selections.slice(1)]);
  const fallback = w.up(0, "storyboard", "--import", "selection.json");
  assert.equal(fallback.projection.storyboard.scenes[0].type, "title");
  assert.ok(fallback.projection.warnings.some(({ gate }) => gate === "slideshow"));
  assert.equal(w.up(0, "storyboard", "--apply", fallback.runId).status, "applied");
  const edited = fallback.projection.storyboard;
  edited.scenes[0].props.title = "人工修改";
  w.put(board, edited);
  const rebuild = w.up(0, "storyboard", "--import", "selection.json");
  assert.match(w.up(1, "storyboard", "--apply", rebuild.runId).reason, /edited-product/);
  const cache = `.onevideo/upstream/runs/${rebuild.runId}/response.txt`;
  w.put(cache, "{}");
  assert.equal(w.up(1, "storyboard", "--replay", rebuild.runId).code, "hash-mismatch");
});

test("U4 rejects a code-only storyboard when the timeline requires media, even with media-named cues", (t) => {
  const w = workspace(t);
  w.ov(0, "approve", "script", ...scriptApprovalArgs(w.root));
  const requirements = JSON.parse(fixture("normal/shot-response.json"));
  for (const [i, id] of ["asset", "avatar", "logo"].entries()) requirements.scenes[i].shots[0].id = id;
  w.put("requirements.json", requirements);
  w.applyShots();
  w.put(assets, { items: [] });
  w.ov(0, "approve", "assets");
  w.select([{ id: "hook", type: "title" }, ...selections.slice(1)]);
  const beforePlan = w.snapshot();
  assert.match(w.up(1, "storyboard", "--plan", "--import", "selection.json").reason, /0 assets.*min 4\/min/);
  assert.deepEqual(w.snapshot(), beforePlan);
  const draft = w.up(1, "storyboard", "--import", "selection.json");
  assert.match(draft.reason, /0 assets.*min 4\/min/);
  assert.match(w.up(1, "storyboard", "--apply", draft.runId).reason, /min 4\/min/);
  assert.ok(!w.exists(board));
});

test("U4 rejects unprojectable stat-card precision before the shot plan can be applied", (t) => {
  const w = workspace(t, { firstValue: "12.123456" });
  w.ov(0, "approve", "script", ...scriptApprovalArgs(w.root));
  const requirements = JSON.parse(fixture("normal/shot-response.json"));
  const first = requirements.scenes[1];
  first.shots[0].cue = "纸本外借12.123456万册次";
  w.put("requirements.json", requirements);
  const rejected = w.up(1, "shots", "--import", "requirements.json");
  assert.match(rejected.reason, /loans-2023.*exact stat card.*reviewed statement/);
  assert.match(w.up(1, "shots", "--apply", rejected.runId).reason, /exact stat card/);
  assert.ok(!w.exists(shots));

  first.sceneType = "bullets";
  first.shots[0].evidence[0].display = "statement";
  w.put("requirements.json", requirements);
  w.applyShots();
  w.ov(0, "approve", "assets");
  w.select([selections[0], { id: "first-year", type: "bullets" }, selections[2]]);
  const accepted = w.up(0, "storyboard", "--import", "selection.json");
  assert.equal(accepted.projection.storyboard.scenes[1].props.items[0].text, "纸本外借12.123456万册次。");
});

test("U4 prompts for reviewed statements for the whole scene when any fact cannot render as a stat card", (t) => {
  const w = workspace(t, { firstValue: "12.123456" });
  const scriptPlan = w.json(script);
  const intent = w.json("plan/intent.json"), research = w.json("plan/research.json");
  const requirements = JSON.parse(fixture("normal/shot-response.json"));
  scriptPlan.scenes[1].claims.push("loans-2024");
  const first = requirements.scenes[1];
  const shot = first.shots[0];
  shot.cue = "纸本外借12.123456万册次";
  shot.evidence.push({ factId: "loans-2024", display: "value" });
  const validate = () => validateShotPlan({ script: scriptPlan, intent, research }, JSON.stringify(requirements));
  assert.throws(validate, /loans-2023.*exact stat card/);
  first.sceneType = "bullets";
  shot.evidence[0].display = "statement";
  assert.throws(validate, /evidence display does not match the scene type/);
  shot.evidence[1].display = "statement";
  assert.deepEqual(validate(), requirements);
  assert.match(shotPrompt({ script: scriptPlan, intent, facts: research.facts }, {}),
    /同一场景.*所有.*stat-cards.*value.*任一.*整场.*bullets.*所有.*statement/);
});

test("U4 does not overwrite the main aspect and is unavailable when upstream is off", (t) => {
  const w = workspace(t, { aspect: "9:16" });
  w.ov(0, "approve", "script", ...scriptApprovalArgs(w.root));
  w.applyShots();
  w.ov(0, "approve", "assets");
  assert.match(w.up(1, "storyboard", "--plan").reason, /requires a 16:9 main frame/);
  const { upstream, ...legacy } = w.config;
  w.put(configPath, legacy);
  assert.match(w.up(1, "shots", "--plan").reason, /not enabled/);
  assert.match(w.ov(1, "fix", "--apply").stderr, /needs plan\/storyboard.json and plan\/timings.json/);
});

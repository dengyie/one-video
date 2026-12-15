import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareCutTimeline } from "../cli/commands/render.mjs";
import { loadProject, pipelineDef, readJson, writeJson } from "../cli/lib/core/project.mjs";
import { upstreamConfigIssue } from "../cli/lib/core/upstream-state.mjs";
import { schemaGate, storyboardGate } from "../cli/lib/review/gates-plan.mjs";
import { materializeStoryboard } from "../cli/lib/shotplan/materialize.mjs";
import { compileTimeline } from "../cli/lib/timeline/index.mjs";
import { estimatedTimings, ROOT } from "./helpers.mjs";

const fixture = join(ROOT, "examples", "code-footage-demo");
const config = readJson(join(fixture, "onevideo.json"));
const script = readJson(join(fixture, "plan", "script.json"));
const storyboard = readJson(join(fixture, "plan", "storyboard.json"));
const assets = readJson(join(fixture, "plan", "assets.json"));
const errors = (scenes, manifest = assets, pipeline = "code-footage") =>
  storyboardGate({ scenes }, { scenes: scenes.map(({ id }) => ({ id })) }, { pipeline }, manifest)
    .filter(({ gate }) => gate === "code-footage");

test("code-footage is separately selectable and defaults to bright paper and directed sound", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-code-footage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), "init", root, "--pipeline", "code-footage"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const project = loadProject(root).config;
  assert.deepEqual(schemaGate("project", project), []);
  assert.equal(project.pipeline, "code-footage");
  assert.equal(project.style, "bright-paper");
  assert.equal(project.directorIntent, true);
  assert.equal(project.soundDirection, true);
  assert.equal(project.drawn, undefined);
  assert.equal(project.tts.model, "relay/s3-pro");
  assert.equal(project.gates.maxStill, 3);
  assert.equal(project.upstream.version, 1);
  assert.equal(upstreamConfigIssue(project), null);
  const stages = pipelineDef(project.pipeline, project).stages;
  assert.equal(stages[0].id, "materials");
  assert.equal(stages.find(({ id }) => id === "script").approval, true);
});

test("mixed plans need material and an authored explanation; unused assets and logos don't qualify", () => {
  assert.deepEqual(schemaGate("storyboard", storyboard), []);
  assert.deepEqual(errors(storyboard.scenes), []);
  const [clip, , , board] = storyboard.scenes;
  assert.match(errors([clip])[0].msg, /authored explanatory visual/);
  assert.match(errors([{ ...board, overlays: [], props: { logo: "intersection" } }])[0].msg, /declared image or video/);
  assert.match(errors([clip, board], { items: [] })[0].msg, /declared image or video/);
  assert.deepEqual(errors([board]), []);
  assert.deepEqual(errors([clip], assets, "documentary"), []);
});

test("field note compiles as picture chrome and credits remain available offscreen", async () => {
  const scene = storyboard.scenes[0];
  const onlyScript = { scenes: [script.scenes[0]] };
  const timings = await estimatedTimings(onlyScript, config);
  for (const pipeline of ["code-footage", "documentary"]) {
    const result = compileTimeline({ config: { ...config, pipeline }, script: onlyScript, storyboard: { scenes: [scene] }, timings, assets });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.timeline.scenes[0].header, scene.header);
    assert.equal(result.timeline.assets.intersection.hideCredit, pipeline === "code-footage" ? true : undefined);
    assert.match(result.timeline.assets.intersection.credit, /Thomas1313/);
  }
});

test("project-wide offscreen credits override a fragment that permits onscreen attribution", async () => {
  const scene = storyboard.scenes[0];
  const onlyScript = { scenes: [script.scenes[0]] };
  const timings = await estimatedTimings(onlyScript, config);
  for (const pipeline of ["code-footage", "documentary"]) {
    for (const allowOnscreenAttribution of [true, false]) {
      const fragments = [{
        id: "intersection-fragment",
        sceneIds: [scene.id],
        pipelineDef: { assetPolicy: { allowOnscreenAttribution } },
      }];
      const result = compileTimeline({ config: { ...config, pipeline }, script: onlyScript, storyboard: { scenes: [scene] }, timings, assets, fragments });
      assert.deepEqual(result.errors, []);
      assert.equal(result.timeline.scenes[0].fragmentId, fragments[0].id);
      assert.equal(result.timeline.assets.intersection.hideCredit, pipeline === "code-footage" || !allowOnscreenAttribution ? true : undefined);
      assert.match(result.timeline.assets.intersection.credit, /Thomas1313/);
    }
  }
});

test("tracked qualitative evidence can provide the authored explanation", () => {
  const fact = { id: "signal", claim: "黄灯提示绿灯即将结束", scope: "常亮信号", source: { title: "信号说明", locator: "黄灯" } };
  const scenes = [
    { id: "clip", sceneType: "media", shots: [{ id: "street", cue: "路口", evidence: [], assetNeed: { kind: "video" } }] },
    { id: "explain", sceneType: "bullets", shots: [{ id: "meaning", cue: fact.claim, evidence: [{ factId: fact.id, display: "claim" }] }] },
  ];
  const sha = "0".repeat(64);
  const selection = { version: 1, shotPlanSha256: sha, scenes: [
    { id: "clip", type: "media", assetId: "intersection", fit: "cover", portraitFit: "cover" },
    { id: "explain", type: "bullets" },
  ] };
  const { scenes: board } = materializeStoryboard({
    script, research: { facts: [fact] }, shots: { scenes }, assets, shotPlanSha256: sha,
  }, JSON.stringify(selection), { "public/assets/intersection.mp4": Buffer.alloc(0) });
  assert.deepEqual(schemaGate("storyboard", { scenes: board }), []);
  assert.deepEqual(errors(board), []);
});

test("a canvas containing only a title is not an authored explanation", () => {
  const clip = storyboard.scenes[0];
  const title = { id: "heading", type: "text", text: "黄灯在等什么？", x: 960, y: 540 };
  for (const items of [[], [title]]) {
    const scenes = [clip, { id: "title-only", type: "canvas", header: { title: title.text }, props: { items } }];
    assert.deepEqual(schemaGate("storyboard", { scenes }), []);
    assert.match(errors(scenes)[0]?.msg ?? "", /authored explanatory visual/);
    assert.deepEqual(errors(scenes, assets, "documentary"), []);
  }
  assert.deepEqual(errors([clip, storyboard.scenes.at(-1)]), []);
});

test("a default stat or a title that morphs into a bar explains on canvas", () => {
  const clip = storyboard.scenes[0];
  const stat = { id: "count", value: 3, text: "信号阶段", x: 960, y: 540 };
  const morph = { id: "sequence", type: "text", text: "信号阶段", x: 960, y: 540, morph: [{ at: 1, type: "bar", value: 3 }] };
  for (const item of [stat, morph]) {
    const scenes = [clip, { id: "chart", type: "canvas", props: { items: [item] } }];
    assert.deepEqual(schemaGate("storyboard", { scenes }), []);
    assert.deepEqual(errors(scenes), []);
  }
});

test("a title morph at or after the last rendered frame cannot supply the explanation", async () => {
  const clip = storyboard.scenes[0];
  const morph = { type: "bar", value: 3 };
  const canvas = (at) => ({ id: "chart", type: "canvas", duration: 2, props: { items: [
    { id: "sequence", type: "text", text: "信号阶段", x: 960, y: 540, morph: [{ ...morph, at }] },
  ] } });
  assert.deepEqual(errors([clip, canvas(1)]), []);
  for (const at of [2, 3]) {
    assert.match(errors([clip, canvas(at)])[0]?.msg ?? "", /authored explanatory visual/);
  }

  const cutScript = { scenes: [script.scenes[0], { id: "chart", narration: "信号灯。" }] };
  const timings = await estimatedTimings(cutScript, config);
  const cueBoard = { scenes: [clip, canvas({ phrase: "信号灯", offset: 5 })] };
  assert.deepEqual(storyboardGate(cueBoard, cutScript, config, assets).filter(({ gate }) => gate === "code-footage"), []);
  const { timeline, errors: compileErrors } = compileTimeline({ config, script: cutScript, storyboard: cueBoard, timings, assets });
  assert.deepEqual(compileErrors, []);
  assert.ok(storyboardGate(cueBoard, cutScript, config, assets, { timeline })
    .some(({ gate, msg }) => gate === "code-footage" && /authored explanatory visual/.test(msg)));
});

test("a canvas morph during an outgoing crossfade can supply the explanation", async () => {
  const clip = { ...storyboard.scenes[0], enter: { type: "fade", duration: 1 } };
  const board = { id: "chart", type: "canvas", duration: 2, props: { items: [
    { id: "sequence", type: "text", text: "信号阶段", x: 960, y: 540, morph: [{ type: "bar", value: 3, at: 2 }] },
  ] } };
  const cutScript = { scenes: [{ id: board.id }, script.scenes[0]] };
  const timings = await estimatedTimings(cutScript, config);
  const selected = { scenes: [board, clip] };
  const { timeline, errors: compileErrors } = compileTimeline({ config, script: cutScript, storyboard: selected, timings, assets });
  assert.deepEqual(compileErrors, []);
  const [outgoing] = timeline.scenes;
  assert.equal(outgoing.props.items[0].morph[0].t, outgoing.durationInFrames / timeline.fps);
  assert.ok(outgoing.transitionOut.tail > 1);
  for (const options of [{ timeline }, {}]) {
    assert.deepEqual(storyboardGate(selected, cutScript, config, assets, options).filter(({ gate }) => gate === "code-footage"), []);
  }
});

test("canvas links can explain relationships between inherited items", () => {
  const clip = storyboard.scenes[0];
  const start = { id: "start", type: "canvas", props: { items: [
    { id: "left", type: "dot", x: 600, y: 540 }, { id: "right", type: "dot", x: 1320, y: 540 },
  ] } };
  const next = { id: "next", type: "canvas", props: { inherit: true, links: [{ from: "left", to: "right" }] } };
  const scenes = [start, clip, next];
  assert.deepEqual(schemaGate("storyboard", { scenes }), []);
  assert.deepEqual(errors(scenes), []);
  const reset = { id: "reset", type: "canvas", props: {} };
  assert.match(errors([start, clip, reset, next])[0]?.msg ?? "", /authored explanatory visual/);
});

test("code-footage rejects automatic sources in the storyboard gate and direct compilation", async () => {
  const clip = storyboard.scenes[0];
  const board = storyboard.scenes.find(({ id }) => id === "board");
  const sources = { id: "sources", type: "sources", duration: 2, props: {} };
  const authored = { ...sources, id: "reading", props: { items: ["道路安全指南"] } };
  const [problem] = errors([clip, board, sources]);
  assert.match(problem?.msg ?? "", /scene "sources".*automatic sources.*offscreen/);
  assert.deepEqual(errors([clip, board, sources], assets, "documentary"), []);
  assert.deepEqual(errors([clip, board, authored]), []);

  const cutScript = { scenes: [script.scenes[0], { id: sources.id, narration: "资料来源。" }, { id: authored.id, narration: "下一轮开始。" }] };
  const timings = await estimatedTimings(cutScript, config);
  for (const pipeline of ["code-footage", "documentary"]) {
    const input = {
      config: { ...config, pipeline }, script: cutScript, storyboard: { scenes: [clip, sources, authored] }, timings, assets,
      research: { sources: [{ title: "信号手册" }] },
    };
    if (pipeline === "code-footage") {
      assert.throws(() => compileTimeline(input), { message: problem.msg });
      const result = compileTimeline({ ...input, storyboard: { scenes: [clip, authored] } });
      assert.deepEqual(result.errors, []);
      assert.deepEqual(result.timeline.scenes.at(-1).props.items, authored.props.items);
      continue;
    }
    const result = compileTimeline(input);
    assert.deepEqual(result.errors, []);
    const credit = result.timeline.assets.intersection.credit;
    assert.match(credit, /Thomas1313/);
    assert.deepEqual(result.timeline.scenes.map(({ id }) => id), [clip.id, sources.id, authored.id]);
    const [, automatic, manual] = result.timeline.scenes;
    assert.deepEqual(automatic.props.items, ["信号手册", `视频：${credit}`]);
    assert.deepEqual(automatic.lines.map(({ text }) => text), timings.scenes.sources.lines.map(({ text }) => text));
    assert.ok(automatic.audio);
    assert.deepEqual(manual.props.items, authored.props.items);
  }
});

test("validate --json reports automatic sources without allowing a forced preview timeline", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-code-footage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(fixture, root, { recursive: true });
  const project = loadProject(root);
  const withSources = { ...script, scenes: [...script.scenes, { id: "sources", lines: ["资料来源。"] }] };
  writeJson(project.paths.script, withSources);
  writeJson(project.paths.storyboard, { scenes: [...storyboard.scenes, { id: "sources", type: "sources", props: {} }] });
  writeJson(project.paths.timings, await estimatedTimings(withSources, config));
  const result = spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), "validate", "--json"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.notEqual(result.stdout, "", result.stderr);
  const report = JSON.parse(result.stdout);
  assert.ok(report.errors.some(({ gate, msg }) => gate === "code-footage" && /scene "sources".*automatic sources.*offscreen/.test(msg)));
  assert.throws(() => prepareCutTimeline(project, { force: true }), /automatic sources/);
  assert.equal(existsSync(project.paths.timeline), false);
});

test("approve storyboard rejects automatic sources before timing but permits editorial sources", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-code-footage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(fixture, root, { recursive: true });
  const project = loadProject(root);
  writeJson(project.paths.config, { ...project.config, directorIntent: false });
  writeJson(project.paths.script, { ...script, scenes: [...script.scenes, { id: "sources", lines: ["资料来源。"] }] });
  const sources = { id: "sources", type: "sources", props: {} };
  const approve = () => spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), "approve", "storyboard"], { cwd: root, encoding: "utf8" });
  writeJson(project.paths.storyboard, { scenes: [...storyboard.scenes, sources] });
  const blocked = approve();
  assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
  assert.match(blocked.stdout + blocked.stderr, /scene "sources".*automatic sources.*offscreen/);
  assert.equal(existsSync(project.paths.state), false);

  writeJson(project.paths.storyboard, { scenes: [...storyboard.scenes, { ...sources, props: { auto: false } }] });
  const allowed = approve();
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
  assert.ok(readJson(project.paths.state).stages.storyboard.hash);
});

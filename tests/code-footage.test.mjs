import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProject, pipelineDef, readJson } from "../cli/lib/core/project.mjs";
import { upstreamConfigIssue } from "../cli/lib/core/upstream-state.mjs";
import { schemaGate, storyboardGate } from "../cli/lib/review/gates-plan.mjs";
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

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadProject, ONEVIDEO_ROOT, readJson, styleDef, writeJson } from "../cli/lib/core/project.mjs";
import { requireFragmentApproval } from "../cli/lib/core/state.mjs";
import { previewInputs } from "../cli/lib/core/preview-inputs.mjs";
import { ffprobe, run } from "../cli/lib/core/ffmpeg.mjs";
import { ensureClipFrames } from "../cli/lib/assets/project.mjs";
import { clipFrames, countFrames } from "../cli/lib/assets/media.mjs";
import { readMixManifest } from "../cli/lib/audio/mix-inputs.mjs";
import { recordAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { loadMusicCatalog, prepareCatalogMusic, selectedMusicEntry } from "../cli/lib/library/music.mjs";
import { effectiveMusicConfig, keepMusicMetadata, timelineMusicEntry } from "../cli/lib/audio/music.mjs";
import { prepareSectionBed, resolveSectionMusic, sectionMusicPlan } from "../cli/lib/audio/section-music.mjs";
import { readWav, writeWav } from "../cli/lib/audio/wav.mjs";
import { withFragmentRangeProvenance } from "../cli/lib/timeline/fragment-provenance.mjs";
import { prepareSfx } from "../cli/lib/timeline/sfx.mjs";
import { measurePauseBed } from "../cli/lib/audio/pause-bed.mjs";
import { alignFragmentBoundaries } from "../cli/lib/timeline/rhythm.mjs";
import { applyFragmentRedos } from "../cli/lib/review/fragment-quality.mjs";
import { fragmentPacingGate } from "../cli/lib/review/gates-entries.mjs";
import {
  listFragmentPipelines,
  fragmentPipelineDef,
  isBrightStyle,
  loadFragmentPlan,
} from "../cli/lib/fragments/index.mjs";
import { checkProject, loadPlan } from "../cli/lib/review/check.mjs";
import { prepareDirectedMusic } from "../cli/lib/soundtrack/index.mjs";
import { fragmentVideoPath, frameRange, readRenders } from "../cli/lib/publish/renders.mjs";
import { estimatedTimings } from "./helpers.mjs";

function makeTempProject(files) {
  const dir = mkdtempSync(join(tmpdir(), "onevideo-frag-test-"));
  for (const [rel, data] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data, null, 2));
  }
  return dir;
}

const onevideo = (cwd, ...args) => spawnSync(process.execPath, [join(ONEVIDEO_ROOT, "cli", "onevideo.mjs"), ...args], { cwd, encoding: "utf8" });

function baseMixedFixture(overrides = {}) {
  return {
    "onevideo.json": {
      name: "frag-test",
      title: "Fragment Test",
      pipeline: "data-explainer",
      mode: "fragmented",
      style: "bright-paper",
      aspect: "16:9",
      fps: 30,
      music: { enabled: false },
      ...(overrides.config ?? {}),
    },
    "plan/blueprint.json": {
      version: 1,
      theme: {
        coreQuestion: "Why do systems scale differently?",
        thesis: "Structure determines throughput more than raw speed.",
      },
      visualAnchor: {
        accent: "#E85D04",
        accentSecondary: "#0077B6",
        brightness: "bright-only",
        captionPolicy: "unified",
      },
      fragments: [
        {
          id: "f1_world",
          title: "Opening World",
          pipeline: "pure-code",
          style: "bright-play",
          beat: "hook",
          energy: 2,
          sceneIds: ["s1"],
          bridgeOut: {
            transition: { type: "wipe", duration: 0.45 },
            musicCue: "lift",
          },
        },
        {
          id: "f2_evidence",
          title: "Field Evidence",
          pipeline: "code-footage",
          style: "bright-paper",
          beat: "build",
          energy: 4,
          sceneIds: ["s2", "s3"],
        },
      ],
      ...(overrides.blueprint ?? {}),
    },
    "plan/script.json": {
      title: "Fragment Test",
      scenes: [
        { id: "s1", fragmentId: "f1_world", beat: "hook", narration: "" },
        { id: "s2", fragmentId: "f2_evidence", beat: "build", narration: "" },
        { id: "s3", fragmentId: "f2_evidence", beat: "landing", narration: "" },
      ],
      ...(overrides.script ?? {}),
    },
    "plan/timings.json": {
      scenes: [
        { id: "s1", duration: 3, lines: [] },
        { id: "s2", duration: 3, lines: [] },
        { id: "s3", duration: 3, lines: [] },
      ],
    },
    "plan/fragments/f1_world/fragment.json": {
      version: 1,
      id: "f1_world",
      title: "Opening World",
      pipeline: "pure-code",
      style: "bright-play",
      beat: "hook",
      energy: 2,
    },
    "plan/fragments/f1_world/storyboard.json": {
      scenes: [
        {
          id: "s1",
          type: "stat-cards",
          duration: 3,
          props: {
            cards: [
              { label: "Nodes", value: 12 },
              { label: "Links", value: 48 },
            ],
          },
        },
      ],
      ...(overrides.f1Storyboard ?? {}),
    },
    "plan/fragments/f2_evidence/fragment.json": {
      version: 1,
      id: "f2_evidence",
      title: "Field Evidence",
      pipeline: "code-footage",
      style: "bright-paper",
      beat: "build",
      energy: 4,
    },
    "plan/fragments/f2_evidence/assets.json": {
      items: [
        {
          id: "sample_photo",
          kind: "image",
          file: "assets/sample_photo.png",
          source: "local",
          license: "CC0",
        },
      ],
    },
    "public/assets/sample_photo.png": Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ).toString("binary"),
    "plan/fragments/f2_evidence/storyboard.json": {
      scenes: [
        {
          id: "s2",
          type: "media",
          duration: 3,
          props: { asset: "sample_photo", caption: "Field sample" },
        },
        {
          id: "s3",
          type: "bar-compare",
          duration: 3,
          props: {
            items: [
              { label: "Baseline", value: 30 },
              { label: "Scaled", value: 90 },
            ],
          },
        },
      ],
      ...(overrides.f2Storyboard ?? {}),
    },
  };
}

test("fragment pipeline registry loads built-in manifests and checks bright styles", () => {
  const pipes = listFragmentPipelines();
  const names = pipes.map((p) => p.name);
  assert.ok(names.includes("pure-code"));
  assert.ok(names.includes("code-footage"));
  assert.ok(names.includes("paper-explainer"));
  assert.equal(fragmentPipelineDef("paper-explainer").status, "planned");

  assert.equal(fragmentPipelineDef("pure-code").assetPolicy.mode, "drawn-only");
  assert.equal(fragmentPipelineDef("code-footage").assetPolicy.mode, "required-mixed");
  assert.throws(() => fragmentPipelineDef("does-not-exist"), /unknown fragment pipeline/);

  assert.equal(isBrightStyle(styleDef("bright-paper")), true);
  assert.equal(isBrightStyle(styleDef("bright-play")), true);
  assert.equal(isBrightStyle(styleDef("playful-collage")), true);
  assert.equal(isBrightStyle(styleDef("midnight-data")), false);
  assert.equal(isBrightStyle(styleDef("neon-tech")), false);
});

test("multi-fragment project compiles to a single timeline with per-fragment themes, bridges and frame ranges", () => {
  const dir = makeTempProject(baseMixedFixture());
  try {
    const project = loadProject(dir);
    const res = checkProject(project, { needTimings: true, visualOnly: true });
    const fragErrors = res.issues.filter((i) => i.level === "error" && (i.gate.startsWith("fragment") || i.gate.startsWith("schema:") || i.gate === "timeline"));
    assert.deepEqual(fragErrors, []);
    assert.ok(res.timeline, "expected compiled timeline");
    assert.ok(res.issues.some((i) => i.gate === "element-density" && i.at.fragment === "f2_evidence"));
    assert.deepEqual(res.errors.filter((i) => ["drawn", "code-footage"].includes(i.gate)), []);

    const tl = res.timeline;
    assert.equal(tl.fragments.length, 2);
    assert.equal(tl.fragments[0].id, "f1_world");
    assert.equal(tl.fragments[1].id, "f2_evidence");
    assert.equal(tl.fragments[0].from, 0);
    assert.equal(tl.fragments[1].from, tl.fragments[0].to + 1);
    assert.equal(tl.fragments[1].to, tl.totalFrames - 1);

    // Per-fragment themes + visualAnchor accent override
    assert.equal(tl.scenes[0].fragmentId, "f1_world");
    assert.equal(tl.scenes[0].theme.name, "bright-play");
    assert.equal(tl.scenes[0].theme.colors.accent, "#E85D04");
    assert.equal(tl.scenes[1].fragmentId, "f2_evidence");
    assert.equal(tl.scenes[1].theme.name, "bright-paper");
    assert.equal(tl.scenes[1].theme.colors.accent, "#E85D04");

    // Bridge transition applied at fragment boundary
    assert.equal(tl.scenes[1].transitionIn.type, "wipe");

    // code-footage suppresses onscreen asset attribution
    assert.equal(tl.assets.sample_photo.hideCredit, true);

    // --fragment range resolution matches timeline.fragments
    assert.deepEqual(frameRange(tl, { fragment: "f1_world" }), [tl.fragments[0].from, tl.fragments[0].to]);
    assert.deepEqual(frameRange(tl, { fragment: "f2_evidence" }), [tl.fragments[1].from, tl.fragments[1].to]);
    assert.deepEqual(frameRange(tl, { fragment: " f2_evidence " }), [tl.fragments[1].from, tl.fragments[1].to]);
    assert.throws(() => frameRange(tl, { fragment: "nope" }), /unknown fragment/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pure-code rejects external media assets and code-footage requires mixed media + drawn explanation", () => {
  const fixture1 = baseMixedFixture({
    f1Storyboard: {
      scenes: [{ id: "s1", type: "media", duration: 3, props: { asset: "sample_photo" } }],
    },
  });
  fixture1["plan/assets.json"] = fixture1["plan/fragments/f2_evidence/assets.json"];
  delete fixture1["plan/fragments/f2_evidence/assets.json"];
  const dir1 = makeTempProject(fixture1);
  const dir2 = makeTempProject(baseMixedFixture({
    f2Storyboard: {
      scenes: [
        { id: "s2", type: "stat-cards", duration: 3, props: { cards: [{ label: "A", value: 1 }] } },
        { id: "s3", type: "bar-compare", duration: 3, props: { items: [{ label: "B", value: 2 }] } },
      ],
    },
  }));
  try {
    const r1 = checkProject(loadProject(dir1), { visualOnly: true });
    assert.ok(r1.errors.some((i) => i.gate === "drawn" && i.msg.includes("uses media")));

    const r2 = checkProject(loadProject(dir2), { visualOnly: true });
    assert.ok(r2.errors.some((i) => i.gate === "code-footage" && i.msg.includes("declared image or video")));
  } finally {
    rmSync(dir1, { recursive: true, force: true });
    rmSync(dir2, { recursive: true, force: true });
  }
});

test("standalone and fragment code-footage reject the same non-material and non-explanation", (t) => {
  for (const [badScene, message] of [
    [{ id: "s2", type: "canvas", duration: 3, props: { items: [] } }, /declared image or video/],
    [{ id: "s3", type: "canvas", duration: 3, props: { items: [{ id: "heading", type: "text", text: "Only a title", x: 500, y: 500 }] } }, /authored explanatory visual/],
  ]) {
    const fixture = baseMixedFixture();
    const board = fixture["plan/fragments/f2_evidence/storyboard.json"];
    board.scenes[badScene.id === "s2" ? 0 : 1] = badScene;
    const fragmented = makeTempProject(fixture);
    const standalone = makeTempProject({
      "onevideo.json": { ...fixture["onevideo.json"], mode: undefined, pipeline: "code-footage" },
      "plan/storyboard.json": board,
      "plan/assets.json": fixture["plan/fragments/f2_evidence/assets.json"],
      "plan/script.json": { ...fixture["plan/script.json"], scenes: fixture["plan/script.json"].scenes.slice(1) },
      "plan/timings.json": { scenes: fixture["plan/timings.json"].scenes.slice(1) },
      "public/assets/sample_photo.png": fixture["public/assets/sample_photo.png"],
    });
    t.after(() => [fragmented, standalone].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
    const policy = (dir, timed) => {
      const project = loadProject(dir);
      const plan = loadPlan(project);
      const result = checkProject(project, { visualOnly: true, plan: timed ? plan : { ...plan, timings: null } });
      return result.errors.filter((i) => i.gate === "code-footage").map((i) => i.msg.replace(/^fragment "f2_evidence": /, ""));
    };
    for (const timed of [false, true]) {
      assert.match(policy(standalone, timed)[0] ?? "", message);
      assert.deepEqual(policy(fragmented, timed), policy(standalone, timed));
    }
  }
});

test("fragment validate offers target timing checks despite absent sibling boards", (t) => {
  const fixture = baseMixedFixture();
  delete fixture["plan/fragments/f1_world/storyboard.json"];
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const full = onevideo(root, "fragment", "validate", "--json");
  assert.equal(full.status, 1);
  assert.ok(JSON.parse(full.stdout).issues.some((i) => i.gate === "files" && i.at.fragment === "f1_world"));
  const target = onevideo(root, "fragment", "validate", "f2_evidence", "--json");
  assert.equal(target.status, 0, target.stdout || target.stderr);
  assert.ok(JSON.parse(target.stdout).issues.some((i) => i.gate === "element-density" && i.at.fragment === "f2_evidence"));
  const local = checkProject(loadProject(root), { plan: loadPlan(loadProject(root), { target: "f2_evidence" }), visualOnly: true });
  assert.deepEqual(local.timeline.fragments.map(({ id, from, to }) => [id, from, to]), [["f2_evidence", 0, 179]]);
});

test("target validation does not apply whole-cut static or media quotas", (t) => {
  const fixture = baseMixedFixture({ config: { gates: { staticRatioMax: 0.3, minAssetsPerMinute: 4 } } });
  fixture["plan/fragments/f1_world/storyboard.json"].scenes.push({ id: "extra", type: "title", duration: 1, props: { title: "Opening" } });
  fixture["plan/blueprint.json"].fragments[0].sceneIds.push("extra");
  fixture["plan/script.json"].scenes.splice(1, 0, { id: "extra", fragmentId: "f1_world", beat: "setup" });
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const aggregate = ({ gate, msg }) => gate === "slideshow" || gate === "density" && msg.includes("/min");
  assert.deepEqual(checkProject(project).issues.filter(aggregate).filter(({ level }) => level === "error"), []);
  const result = checkProject(project, { plan: loadPlan(project, { target: "f1_world" }), visualOnly: true });
  assert.ok(result.timeline);
  assert.deepEqual(result.issues.filter(aggregate), []);
});

test("fragment approvals lock script and blueprint together and track local board inputs", (t) => {
  const fixture = baseMixedFixture();
  const board = "plan/fragments/f1_world/storyboard.json";
  const savedBoard = fixture[board];
  delete fixture[board];
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const approve = (stage) => {
    const run = onevideo(root, "approve", stage);
    assert.equal(run.status, 0, run.stdout || run.stderr);
  };
  assert.throws(() => requireFragmentApproval(project), /approve blueprint/);
  approve("blueprint");
  requireFragmentApproval(project);
  writeJson(project.p(board), savedBoard);
  approve("storyboard");
  requireFragmentApproval(project, "storyboard");
  savedBoard.scenes[0].duration = 4;
  writeJson(project.p(board), savedBoard);
  requireFragmentApproval(project);
  assert.throws(() => requireFragmentApproval(project, "storyboard"), /approve storyboard/);
  fixture["plan/script.json"].summary = "A different editorial direction.";
  writeJson(project.paths.script, fixture["plan/script.json"]);
  assert.throws(() => requireFragmentApproval(project), /approve blueprint/);
});

function carriedCanvasFixture() {
  const fixture = baseMixedFixture();
  const [head, tail] = fixture["plan/blueprint.json"].fragments;
  const identity = { pipeline: tail.pipeline, style: tail.style };
  Object.assign(head, identity);
  Object.assign(fixture["plan/fragments/f1_world/fragment.json"], identity);
  tail.continueVisualState = true;
  fixture["plan/assets.json"] = fixture["plan/fragments/f2_evidence/assets.json"];
  delete fixture["plan/fragments/f2_evidence/assets.json"];
  Object.assign(fixture["plan/fragments/f1_world/storyboard.json"].scenes[0], {
    type: "canvas", props: { items: [{ id: "sample", type: "stat", value: 1, x: 300, y: 200 },
      { id: "photo", type: "image", asset: "sample_photo", x: 600, y: 200, w: 180, h: 120 }] },
  });
  const [first, second] = fixture["plan/fragments/f2_evidence/storyboard.json"].scenes;
  Object.assign(first, { type: "canvas", props: { inherit: true, items: [] } });
  Object.assign(second, { type: "title", props: { title: "Takeaway" } });
  return fixture;
}

test("fragment approval and target validation count carried canvas explanations", (t) => {
  const fixture = carriedCanvasFixture();
  const [, tail] = fixture["plan/blueprint.json"].fragments;
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const args of [["approve", "blueprint"], ["approve", "storyboard"], ["fragment", "validate", tail.id, "--json"]]) {
    const result = onevideo(root, ...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
});

test("a code-footage fragment with only a resolved shot picture passes untimed and timed policy", (t) => {
  const fixture = baseMixedFixture();
  const [scene] = fixture["plan/fragments/f2_evidence/storyboard.json"].scenes;
  scene.type = "footage";
  delete scene.props;
  scene.shots = [{ at: 0, visualSource: { footage: "sample_photo" } }];
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const plan = loadPlan(project);
  for (const timings of [null, plan.timings]) {
    const result = checkProject(project, { plan: { ...plan, timings } });
    assert.deepEqual(result.errors, []);
    if (timings) assert.equal(result.timeline.scenes[1].props.sourceShots[0].asset, "sample_photo");
  }
});

test("a fragment preview retains shared footage referenced only by a shot source", (t) => {
  const fixture = baseMixedFixture();
  const local = "plan/fragments/f2_evidence/assets.json";
  fixture["plan/assets.json"] = fixture[local];
  delete fixture[local];
  const [scene] = fixture["plan/fragments/f2_evidence/storyboard.json"].scenes;
  scene.type = "footage";
  delete scene.props;
  scene.shots = [{ at: 0, visualSource: { footage: "sample_photo" } }];
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const plan = loadPlan(project, { target: "f2_evidence" });
  const result = checkProject(project, { plan, visualOnly: true });
  assert.deepEqual(result.errors, []);
  assert.equal(result.timeline.scenes[0].props.sourceShots[0].asset, "sample_photo");
});

test("untimed target validation does not require a predecessor canvas backdrop", (t) => {
  const fixture = carriedCanvasFixture();
  delete fixture["plan/timings.json"];
  fixture["plan/script.json"].scenes[1].narration = "Inspect the field sample.";
  fixture["plan/assets.json"].items.push({ id: "previous_backdrop", kind: "image", license: "CC0" });
  fixture["plan/fragments/f1_world/storyboard.json"].scenes[0].backdrop = { asset: "previous_backdrop" };
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const plan = loadPlan(project, { target: "f2_evidence" });
  assert.equal(plan.timings, null);
  assert.ok(plan.assets.items.some(({ id }) => id === "sample_photo"));
  assert.ok(!checkProject(project, { plan }).errors.some(({ msg }) => msg.includes("previous_backdrop")));
});

test("target validation reports missing, unreadable and invalid blueprints", (t) => {
  const fixture = baseMixedFixture();
  const blueprint = "plan/blueprint.json";
  for (const [input, diagnostic] of [
    [undefined, /missing plan\/blueprint\.json/],
    ["{", /schema:blueprint/],
    [{ version: 1 }, /schema:blueprint/],
  ]) {
    if (input === undefined) delete fixture[blueprint];
    else fixture[blueprint] = input;
    const root = makeTempProject(fixture);
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const project = loadProject(root);
    const plan = loadPlan(project, { target: "f2_evidence" });
    assert.match(checkProject(project, { plan }).errors.map(({ gate, msg }) => `${gate}: ${msg}`).join("\n"), diagnostic);
  }
});

test("a target cannot inherit across a predecessor ending on a title", (t) => {
  const fixture = carriedCanvasFixture();
  fixture["plan/blueprint.json"].fragments[0].sceneIds.push("s1_title");
  fixture["plan/fragments/f1_world/storyboard.json"].scenes.push({ id: "s1_title", type: "title", props: { title: "Break" } });
  fixture["plan/script.json"].scenes.splice(1, 0, { id: "s1_title", fragmentId: "f1_world", narration: "" });
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  for (const target of [undefined, "f2_evidence"]) {
    const plan = loadPlan(project, { target });
    assert.ok(plan.fragmentIssues.some(({ gate, at, msg }) =>
      gate === "fragment-continuity" && at?.fragment === "f2_evidence" && msg.includes("preceding fragment's last scene")));
  }
});

test("a target can inherit a valid canvas after an unrelated invalid predecessor title", (t) => {
  const fixture = carriedCanvasFixture();
  fixture["plan/blueprint.json"].fragments[0].sceneIds.unshift("s1_title");
  fixture["plan/fragments/f1_world/storyboard.json"].scenes.unshift({ id: "s1_title", type: "title", props: {} });
  fixture["plan/script.json"].scenes.unshift({ id: "s1_title", fragmentId: "f1_world", narration: "" });
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  assert.ok(loadPlan(project).fragmentIssues.some(({ gate }) => gate === "schema:storyboard"));
  const plan = loadPlan(project, { target: "f2_evidence" });
  assert.deepEqual(checkProject(project, { plan, visualOnly: true }).errors, []);
});

test("an unlisted predecessor canvas cannot supply inherited artwork", (t) => {
  const fixture = carriedCanvasFixture();
  const prior = fixture["plan/fragments/f1_world/storyboard.json"].scenes;
  fixture["plan/blueprint.json"].fragments[0].sceneIds.unshift("declared_canvas");
  fixture["plan/script.json"].scenes.unshift({ id: "declared_canvas", fragmentId: "f1_world", narration: "" });
  prior.unshift({ ...prior[0], id: "renamed_canvas" });
  prior[1].props = { inherit: true, items: [] };
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const plan = loadPlan(project, { target: "f2_evidence" });
  assert.ok(checkProject(project, { plan }).errors.some(({ gate }) => gate === "fragment-continuity"));
  assert.equal(plan.assets.items.some(({ id }) => id === "sample_photo"), false);
});

test("fragment storyboard approval estimates visually paced duration after blueprint approval", (t) => {
  const fixture = baseMixedFixture({ config: { targetSeconds: 10 } });
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const stage of ["blueprint", "storyboard"]) {
    const result = onevideo(root, "approve", stage);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  const board = "plan/fragments/f2_evidence/storyboard.json";
  fixture[board].scenes[0].duration = 9;
  writeJson(join(root, board), fixture[board]);
  const result = onevideo(root, "approve", "storyboard");
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /estimated 15s vs target 10s/);
});

test("upstream explicitly rejects a project with a blueprint even without mode", (t) => {
  const fixture = baseMixedFixture({ config: { mode: undefined, upstream: { version: 1, projectId: "neutral" } } });
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = onevideo(root, "upstream", "next");
  assert.equal(run.status, 1);
  assert.match(run.stdout + run.stderr, /fragmented projects cannot use upstream/);
});

test("fragment sources validate shapes and enforce declared ownership before assembly", (t) => {
  const fixture = baseMixedFixture();
  fixture["plan/assets.json"] = { items: {} };
  fixture["plan/fragments/f2_evidence/storyboard.json"] = { scenes: {} };
  fixture["plan/fragments/f2_evidence/assets.json"] = { items: [null] };
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = checkProject(loadProject(root));
  assert.equal(first.timeline, null);
  assert.deepEqual(first.errors.filter((i) => i.gate.startsWith("schema:")).map((i) => [i.gate, i.at?.fragment]), [
    ["schema:assets", undefined], ["schema:storyboard", "f2_evidence"], ["schema:assets", "f2_evidence"],
  ]);
  const valid = baseMixedFixture();
  const duplicate = valid["plan/fragments/f2_evidence/assets.json"];
  const [a, b, c] = valid["plan/script.json"].scenes;
  writeJson(join(root, "plan", "script.json"), { title: "Conflict", scenes: [b, { ...a, fragmentId: "f2_evidence" }, c] });
  writeJson(join(root, "plan", "assets.json"), duplicate);
  for (const name of ["storyboard", "assets"]) {
    const file = `plan/fragments/f2_evidence/${name}.json`;
    writeJson(join(root, file), valid[file]);
  }
  const { errors } = checkProject(loadProject(root));
  assert.ok(errors.some((i) => i.at?.scene === "s1" && /belongs to "f1_world"/.test(i.msg)));
  assert.ok(errors.some((i) => i.at?.scene === "s2" && /out of blueprint order/.test(i.msg)));
  assert.ok(errors.some((i) => i.at?.asset === "sample_photo" && /duplicate asset id/.test(i.msg)));
});

test("bridge sound is independent of the scene transition and honors its explicit mute", (t) => {
  const fixture = baseMixedFixture({ config: { soundDirection: true } });
  const bridge = fixture["plan/blueprint.json"].fragments[0].bridgeOut;
  bridge.sfx = "synth:tick";
  const local = "plan/fragments/f2_evidence/storyboard.json";
  fixture[local].scenes[0].enter = "cut";
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const compile = () => checkProject(loadProject(root)).timeline;
  const timeline = compile();
  assert.equal(timeline.scenes[1].transitionIn.type, "cut");
  assert.ok(timeline.sfx.some(({ sound }) => sound === "synth:tick"));
  assert.deepEqual(timeline.soundDirection.scenes[1].music.slice(0, 4).map(({ gain }) => gain), [0.55, 0.7, 0.85, 1]);
  fixture[local].scenes[0].enter = { type: "cut", sfx: null };
  writeJson(join(root, local), fixture[local]);
  assert.equal(compile().sfx.some(({ sound }) => sound === "synth:tick"), false);
});

test("fragment bars pad the outgoing shot without shifting or truncating its local narration", async (t) => {
  const fixture = baseMixedFixture({ config: { beats: { bpm: 120, scenes: false } } });
  const entry = fixture["plan/blueprint.json"].fragments[0];
  entry.bridgeOut = { durationBeats: 1.5, sfx: "synth:tick" };
  const script = fixture["plan/script.json"];
  script.scenes[0].narration = "Flow.";
  fixture["plan/timings.json"] = await estimatedTimings(script, fixture["onevideo.json"]);
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const compile = () => checkProject(loadProject(root)).timeline;
  const timeline = compile();
  const [outgoing, incoming, interior] = timeline.scenes;
  assert.deepEqual(timeline.fragments.map(({ from, to }) => [from, to]), [[0, 119], [120, 299]]);
  assert.deepEqual([outgoing.durationInFrames, incoming.from, interior.from], [120, 120, 210]);
  assert.deepEqual(incoming.transitionIn, { type: "wipe", frames: 23, lead: 11, direction: "up" });
  assert.equal(outgoing.transitionOut.tail, 12);
  assert.ok(timeline.sfx.some(({ sound, at }) => sound === "synth:tick" && at === 4));
  assert.ok(timeline.narration.length > 0);
  assert.ok(timeline.narration.at(-1)[1] < incoming.start);
  for (const [fragments, totalFrames] of [["beat", 270], [false, 270]]) {
    writeJson(join(root, "onevideo.json"), { ...fixture["onevideo.json"], beats: { bpm: 120, scenes: false, fragments } });
    const alternate = compile();
    assert.equal(alternate.totalFrames, totalFrames);
    assert.deepEqual(alternate.narration, timeline.narration);
    assert.equal(alternate.scenes[1].from, 90);
    assert.equal(alternate.accents?.some(({ frame, kind }) => frame === 90 && kind === "cut") ?? false, fragments === "beat");
  }
});

test("automatic fragment bridges follow the neighbouring shots and keep one beat and music clock", (t) => {
  const fixture = baseMixedFixture({ config: {
    beats: { bpm: 120, scenes: false },
    music: { file: "music/bed.wav" },
    soundDirection: true,
    sfx: { transition: "auto" },
  } });
  fixture["plan/script.json"].scenes[1].beat = "turn";
  const blueprint = fixture["plan/blueprint.json"];
  const [head, tail] = blueprint.fragments;
  delete head.bridgeOut;
  const boardPath = "plan/fragments/f1_world/storyboard.json";
  const board = fixture[boardPath];
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeWav(join(root, "public/music/bed.wav"), { samples: new Int16Array(48_000), sampleRate: 48_000, channels: 1 });
  const project = loadProject(root);
  const compile = () => checkProject(project);
  prepareSfx(project, {}, compile());
  const { timeline: wipe } = compile();
  const cut = wipe.scenes[1].from;
  assert.equal(cut, 120);
  assert.deepEqual(wipe.scenes[1].transitionIn, { type: "wipe", frames: 15, lead: 7, direction: "up" });
  assert.ok(wipe.sfx.some(({ at, sound, duration }) => at === cut / 30 && sound === "synth:whoosh" && duration > 0));
  assert.equal(wipe.music.src, "music/bed.wav");
  assert.ok(wipe.soundDirection.scenes[0].music.at(-1).gain > 0);
  assert.ok(wipe.soundDirection.scenes[1].music[0].gain > 0, "the automatic turn pause must not mute the bridge");
  for (const [move, energy, type, frames, direction] of [
    ["pan-right", 4, "whip", 11, "right"],
    ["pan-left", 3, "push", 15, "left"],
    ["push", 3, "through", 23, "left"],
  ]) {
    board.scenes[0].camera = move;
    tail.energy = energy;
    writeJson(join(root, boardPath), board);
    writeJson(join(root, "plan/blueprint.json"), blueprint);
    writeJson(join(root, "plan/fragments/f2_evidence/fragment.json"),
      { ...fixture["plan/fragments/f2_evidence/fragment.json"], energy });
    const { timeline } = compile();
    assert.equal(timeline.scenes[1].from, cut);
    assert.deepEqual(timeline.scenes[1].transitionIn, { type, frames, lead: Math.floor(frames / 2), direction });
    assert.deepEqual(timeline.music, wipe.music);
  }
  head.bridgeOut = { durationBeats: 2, sfx: null };
  writeJson(join(root, "plan/blueprint.json"), blueprint);
  const { timeline: muted } = compile();
  assert.equal(muted.scenes[1].transitionIn.frames, 30);
  assert.equal(muted.sfx.length, 0);
});

test("a snapped bridge sound coexists with an authored opening effect", (t) => {
  const fixture = baseMixedFixture({ config: { beats: { bpm: 120, scenes: true } } });
  fixture["plan/blueprint.json"].fragments[0].bridgeOut.sfx = "synth:tick";
  const opening = fixture["plan/fragments/f2_evidence/storyboard.json"].scenes[0];
  opening.enter = "cut";
  opening.sfx = [{ sound: "synth:pop", at: 0 }];
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { timeline } = checkProject(loadProject(root));
  const { from, start } = timeline.scenes[1];
  assert.ok(timeline.accents.some(({ frame, kind, sound }) => frame === from && kind === "cut" && sound === "synth:tick"));
  assert.deepEqual(timeline.sfx.filter(({ at }) => at === start).map(({ sound }) => sound).sort(), ["synth:pop", "synth:tick"]);
});

test("a snapped authored bridge respects a muted transition type with scene snapping disabled", (t) => {
  const fixture = baseMixedFixture({ config: {
    beats: { bpm: 120, scenes: false },
    sfx: { transition: { push: null, "*": "synth:whoosh" } },
  } });
  fixture["plan/blueprint.json"].fragments[0].bridgeOut = { transition: "push" };
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { timeline } = checkProject(loadProject(root));
  assert.equal(timeline.scenes[1].from, 120);
  assert.equal(timeline.scenes[1].transitionIn.type, "push");
  assert.deepEqual(timeline.sfx.map(({ sound }) => sound), ["synth:whoosh"]);
  assert.ok(timeline.sfx.every(({ at }) => at !== 4), "the fallback sound still plays for the next transition, not this bridge");
});

test("a fragment opening with snap false does not pad the preceding fragment", (t) => {
  const fixture = baseMixedFixture({ config: { beats: { bpm: 120, scenes: true } } });
  fixture["plan/fragments/f2_evidence/storyboard.json"].scenes[0].snap = false;
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { timeline } = checkProject(loadProject(root));
  assert.equal(timeline.scenes[0].durationInFrames, 90);
  assert.equal(timeline.scenes[1].from, 90);
  assert.equal(timeline.totalFrames, 300, "the last fragment still pads to the next bar");
  assert.ok(!timeline.accents?.some(({ sceneId, kind }) => sceneId === "s2" && kind === "cut"));
  const project = loadProject(root);
  const { beats: _beats, ...config } = project.config;
  const withoutGrid = checkProject({ ...project, config });
  assert.equal(withoutGrid.timeline?.totalFrames, 270);
  assert.ok(!withoutGrid.errors.some(({ msg }) => msg.includes("no future music beat")));
});

test("a muted snapped bridge leaves room for an automatic opening overlay sound", (t) => {
  const fixture = baseMixedFixture({ config: {
    beats: { bpm: 120, scenes: false },
    sfx: { transition: { push: null }, overlays: "auto" },
  } });
  fixture["plan/blueprint.json"].fragments[0].bridgeOut = { transition: "push" };
  fixture["plan/fragments/f2_evidence/storyboard.json"].scenes[0].overlays = [{ type: "flash", at: 0 }];
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { timeline } = checkProject(loadProject(root));
  const { from, start } = timeline.scenes[1];
  assert.equal(from, 120);
  assert.ok(timeline.accents.some(({ frame, kind, sound }) => frame === from && kind === "cut" && sound === null));
  assert.deepEqual(timeline.sfx.filter(({ at }) => at === start).map(({ sound }) => sound), ["boom"]);
});

test("authored lift and drop replace fragment intensity only during the bridge envelope", (t) => {
  const fixture = baseMixedFixture({ config: { soundDirection: true, beats: { bpm: 120, phase: 0.2, scenes: false } } });
  const blueprint = fixture["plan/blueprint.json"];
  const board = fixture["plan/fragments/f2_evidence/storyboard.json"];
  board.scenes[0].music = { energy: 2 };
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [cue, levels] of [["lift", [0.55, 0.7, 0.85, 1]], ["drop", [1, 0.85, 0.7, 0.55]]]) {
    blueprint.fragments[0].bridgeOut.musicCue = cue;
    writeJson(join(root, "plan/blueprint.json"), blueprint);
    const { timeline } = checkProject(loadProject(root));
    const { fromFrame, music } = timeline.soundDirection.scenes[1];
    assert.deepEqual(music.slice(0, 5).map((w) => [w.fromFrame - fromFrame, w.gain]),
      [...levels, 0.7].map((gain, i) => [8 * i, gain]));
  }
});

test("unsectioned cuts select a bed from local fragment storyboard music requests", async (t) => {
  const fixture = baseMixedFixture({ config: { soundDirection: true, music: { mood: "calm" } } });
  const scene = fixture["plan/fragments/f2_evidence/storyboard.json"].scenes[0];
  scene.duration = 8;
  scene.music = { mood: "energetic", energy: 5 };
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundled = loadMusicCatalog().entries.find(({ id }) => id === "incompetech-stoic-morning");
  const lively = { ...bundled, id: "fixture-lively", mood: ["energetic"], energy: 5 };
  const calm = { ...bundled, mood: ["calm"], energy: 1 };
  const project = loadProject(root);
  assert.equal((await prepareDirectedMusic(project, { catalog: { entries: [calm, lively] } })).track, lively.id);
  assert.equal(effectiveMusicConfig(root, project.config).track, lively.id);
});

test("a snapped bridge and opening effect using the same prepared WAV play only once", (t) => {
  const fixture = baseMixedFixture({ config: { beats: { bpm: 120, scenes: true } } });
  fixture["plan/blueprint.json"].fragments[0].bridgeOut.sfx = "synth:tick";
  const opening = fixture["plan/fragments/f2_evidence/storyboard.json"].scenes[0];
  opening.enter = "cut";
  opening.sfx = [{ sound: "local-opening-alias", at: 0 }];
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const initial = checkProject(project);
  prepareSfx(project, { names: "synth:tick" }, { plan: initial.plan, timeline: { sfx: [] } });
  copyFileSync(project.p("public", "sfx", "synth-tick.wav"), project.p("public", "sfx", "local-opening-alias.wav"));
  prepareSfx(project, { allowLocal: true }, initial);
  const { sounds } = readJson(project.p("plan", "sfx-lock.json"));
  assert.equal(sounds["local-opening-alias"].sha256, sounds["synth:tick"].sha256);
  const { timeline } = checkProject(project);
  const { start } = timeline.scenes[1];
  assert.deepEqual(timeline.sfx.filter(({ at }) => at === start).map(({ sound }) => sound), ["local-opening-alias"]);
});

test("an unsnapped automatic bridge deduplicates an opening WAV alias but keeps distinct sounds", (t) => {
  const fixture = baseMixedFixture({ config: { beats: { bpm: 120, scenes: true } } });
  delete fixture["plan/blueprint.json"].fragments[0].bridgeOut;
  const opening = fixture["plan/fragments/f2_evidence/storyboard.json"].scenes[0];
  opening.snap = false;
  opening.sfx = [{ sound: "local-opening-alias", at: 0 }, { sound: "synth:pop", at: 0 }];
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const initial = checkProject(project);
  prepareSfx(project, { names: "synth:whoosh" }, { plan: initial.plan, timeline: { sfx: [] } });
  copyFileSync(project.p("public", "sfx", "synth-whoosh.wav"), project.p("public", "sfx", "local-opening-alias.wav"));
  prepareSfx(project, { allowLocal: true }, initial);
  const { timeline } = checkProject(project);
  const { id, start, transitionIn } = timeline.scenes[1];
  assert.equal(start, 3);
  assert.equal(transitionIn.type, "wipe");
  assert.ok(!timeline.accents?.some(({ sceneId, kind }) => sceneId === id && kind === "cut"));
  assert.deepEqual(timeline.sfx.filter(({ at }) => at === start).map(({ sound }) => sound).sort(),
    ["local-opening-alias", "synth:pop"]);
  const boardPath = join(root, "plan/fragments/f2_evidence/storyboard.json");
  opening.sfx.shift();
  writeJson(boardPath, fixture["plan/fragments/f2_evidence/storyboard.json"]);
  assert.deepEqual(checkProject(project).timeline.sfx.filter(({ at }) => at === start).map(({ sound }) => sound).sort(),
    ["synth:pop", "synth:whoosh"]);
});

test("section boundaries must cover the film and switch-section cannot point to a missing section", (t) => {
  const fixture = baseMixedFixture({ blueprint: { musicArc: { mode: "sectioned" } } });
  Object.assign(fixture["plan/blueprint.json"].fragments[0].bridgeOut, { chapterCard: true, musicCue: "switch-section" });
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { errors } = checkProject(loadProject(root));
  for (const field of ["sectioned music", "switch-section"]) {
    assert.ok(errors.some(({ msg }) => msg.includes(field)));
  }
  assert.ok(errors.some(({ msg }) => msg.includes("cover every fragment")));
});

async function sectionedBgmFixture(t) {
  const track = "music/pulse.wav";
  const fixture = baseMixedFixture({ config: { music: {} }, blueprint: {
    musicArc: { mode: "sectioned", sections: [{ id: "pulse", track, fragments: ["f1_world", "f2_evidence"] }] },
  } });
  delete fixture["plan/blueprint.json"].fragments[0].bridgeOut.musicCue;
  const script = fixture["plan/script.json"];
  script.scenes[0].narration = "A path takes shape.";
  fixture["plan/timings.json"] = await estimatedTimings(script, fixture["onevideo.json"]);
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const samples = Int16Array.from({ length: 48000 }, (_, i) => Math.round(Math.sin(i * Math.PI / 60) * 10000));
  for (const file of [track, "audio/s1.wav"]) writeWav(join(root, "public", file), { samples, sampleRate: 48000, channels: 1 });
  return { root, script, project: loadProject(root) };
}

test("sectioned BGM keeps the previous audio manifest when narration timings are stale", async (t) => {
  const { root, script, project } = await sectionedBgmFixture(t);
  const first = onevideo(root, "bgm");
  assert.equal(first.status, 0, first.stderr);
  const file = project.p("plan", "audio", "main.json");
  const previous = readFileSync(file, "utf8");
  assert.equal(JSON.parse(previous).tracks.find(({ role }) => role === "voice").assets[0].status, "hashed");
  script.scenes[0].narration = "The narration has changed.";
  writeJson(project.paths.script, script);
  const stale = onevideo(root, "bgm");
  assert.equal(stale.status, 0, stale.stderr);
  assert.match(stale.stderr, /need fresh narration timings/);
  assert.equal(readFileSync(file, "utf8"), previous);
  assert.throws(() => readMixManifest(project, file, "main"), /manifest is stale/);
});

test("mix accepts a fresh sectioned manifest despite a previous directed track selection", async (t) => {
  const { root, project } = await sectionedBgmFixture(t);
  writeJson(project.paths.config, { ...project.config, soundDirection: true });
  const previous = { track: "incompetech-stoic-morning" };
  writeJson(project.p("plan", "music-selection.json"), { authored: "{}", personal: false, music: previous });
  const recorded = onevideo(root, "bgm");
  assert.equal(recorded.status, 0, recorded.stderr);
  const reloaded = loadProject(root);
  const selected = selectedMusicEntry(effectiveMusicConfig(root, reloaded.config));
  assert.equal(selected.id, previous.track);
  const { manifest } = readMixManifest(reloaded, project.p("plan", "audio", "main.json"), "main", null, { musicEntry: () => selected });
  assert.ok(manifest.musicSections.length);
  assert.equal(manifest.inputHashes.musicLoop, undefined);
});

test("sectioned BGM reuses the prepared sources for an alternate aspect", async (t) => {
  const { root, project } = await sectionedBgmFixture(t);
  const first = onevideo(root, "bgm");
  assert.equal(first.status, 0, first.stderr);
  const current = project.p("plan", "audio", "main.json");
  const main = readFileSync(current, "utf8");
  assert.equal(existsSync(project.p("public", "music", "bgm.wav")), false);

  const variant = onevideo(root, "bgm", "--aspect", "9:16");
  assert.equal(variant.status, 0, variant.stderr);
  const alternate = readJson(project.p("plan", "audio", "main-9x16.json"));
  assert.equal(alternate.cutId, "main-9x16");
  assert.deepEqual(alternate.musicSections, JSON.parse(main).musicSections);
  assert.equal(readFileSync(current, "utf8"), main);
});

test("authored section tracks override automatic fragment soundtrack requests", async (t) => {
  const { root, project } = await sectionedBgmFixture(t);
  writeJson(project.paths.config, { ...project.config, soundDirection: true, music: { allowRemote: true } });
  const path = project.p("plan/fragments/f2_evidence/storyboard.json");
  const board = readJson(path);
  board.scenes[0].music = { mood: "energetic", energy: 5 };
  writeJson(path, board);
  const result = onevideo(root, "bgm");
  assert.equal(result.status, 0, result.stderr);
  const manifest = readJson(project.p("plan", "audio", "main.json"));
  assert.deepEqual(manifest.musicSections.map(({ track }) => track), ["music/pulse.wav"]);
  assert.equal(existsSync(project.p("plan", "music-selection.json")), false);
});

test("sectioned BGM cannot reuse a personal-use catalog track for a commercial aspect", async (t) => {
  const { root, project } = await sectionedBgmFixture(t);
  const bundled = loadMusicCatalog().entries.find(({ id }) => id === "incompetech-stoic-morning");
  const entry = { ...bundled, id: "fixture-personal-score", license: "CC-BY-NC-4.0", commercial_ok: false };
  const run = (...args) => spawnSync(process.execPath, [join(ONEVIDEO_ROOT, "cli", "onevideo.mjs"), ...args], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, ONEVIDEO_ON_WORKER: "1", ONEVIDEO_WORKER_MUSIC_ENTRY: JSON.stringify(entry), ONEVIDEO_MUSIC_CACHE: project.p("cache") },
  });
  const blueprint = readJson(project.p("plan", "blueprint.json"));
  blueprint.musicArc.sections[0].track = entry.id;
  writeJson(project.p("plan", "blueprint.json"), blueprint);
  writeJson(project.paths.config, { ...project.config, usage: "personal" });
  for (const args of [[], ["--aspect", "9:16"]]) {
    const result = run("bgm", ...args);
    assert.equal(result.status, 0, result.stderr);
  }
  const file = project.p("plan", "audio", "main-9x16.json");
  const previous = readFileSync(file, "utf8");
  writeJson(project.paths.config, project.config);
  const rejected = run("bgm", "--aspect", "9:16");
  assert.match(rejected.stderr, /fixture-personal-score" is limited to personal use/);
  assert.equal(readFileSync(file, "utf8"), previous);
  assert.match(run("mix", "--aspect", "9:16").stderr, /audio manifest is stale/);
});

test("crossfades layered fragments and adds a chapter card without shifting the scene clock", (t) => {
  const fixture = baseMixedFixture();
  const entry = fixture["plan/blueprint.json"].fragments[0];
  entry.bridgeOut = { transition: { type: "crossfade", duration: 0.6 }, chapterCard: true };
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const { timeline, errors } = checkProject(project, { visualOnly: true });
  assert.deepEqual(errors, []);
  const [outgoing, incoming] = timeline.scenes;
  assert.deepEqual(incoming.chapterCard, { title: "Field Evidence", number: 2, frames: 50 });
  assert.deepEqual(incoming.transitionIn, { type: "fade", frames: 18, lead: 9, direction: "left", solidCrossfade: true });
  assert.equal(outgoing.transitionOut.tail, 9);
  assert.equal(outgoing.transitionOut.nextOpaque, true);
  assert.equal(incoming.from, 90);
  assert.equal(timeline.totalFrames, 270);
  const local = checkProject(project, { plan: loadPlan(project, { target: "f2_evidence" }), visualOnly: true });
  assert.equal(local.timeline.scenes[0].chapterCard, undefined);
  fixture["plan/fragments/f2_evidence/storyboard.json"].scenes[0].enter = "cut";
  writeJson(project.p("plan/fragments/f2_evidence/storyboard.json"), fixture["plan/fragments/f2_evidence/storyboard.json"]);
  const overridden = checkProject(project, { visualOnly: true }).timeline.scenes[1];
  assert.equal(overridden.transitionIn.type, "cut");
  assert.equal(overridden.chapterCard.title, "Field Evidence");
});

test("sectioned score uses a single clock and mixes equal-power crossfades sample-accurately", async (t) => {
  const root = makeTempProject({ "onevideo.json": { name: "sectioned-score", title: "Sectioned score" } });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sources = ["one", "two"].map((id, i) => {
    const src = `music/${id}.wav`;
    const path = join(root, "public", src);
    const samples = new Int16Array(48000 * 4 * 2);
    for (let s = i; s < samples.length; s += 2) samples[s] = 10000;
    writeWav(path, { samples, sampleRate: 48000, channels: 2 });
    writeJson(`${path}.beats.json`, { beats: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], downbeats: [0, 2] });
    return { src, duration: 4, sceneId: id, track: src };
  });
  const cut = [{ id: "one", from: 0, durationInFrames: 60 }, { id: "two", from: 60, durationInFrames: 60 }];
  const arc = { mode: "sectioned", sections: [{ id: "intro", crossfadeSec: 1 }, { id: "lift" }] };
  const score = resolveSectionMusic(arc, { root, cut, fps: 30, sources });
  const timeline = { music: score.compile(), fps: 30, totalFrames: 120, scenes: cut, sfx: [], beats: score.beats };
  assert.equal(timeline.music.volume, 0.52);
  assert.equal(timeline.music.duckTo, 0.35);
  const authored = resolveSectionMusic(arc, { root, cut, fps: 30, sources, config: { volume: 0.2, duckTo: 0.1 } }).compile();
  assert.equal(authored.volume, 0.2);
  assert.equal(authored.duckTo, 0.1);
  score.recordMetadata(timeline);
  const bed = sectionMusicPlan(timeline);
  assert.deepEqual(score.downbeats, [0, 2]);
  assert.equal(bed.segments[0].crossfadeSamples, 48000);
  assert.equal(prepareSectionBed(root, bed), true);
  assert.equal(prepareSectionBed(root, bed), false);
  const { samples, duration } = readWav(join(root, "public", timeline.music.src));
  assert.equal(duration, 4);
  const stereoAt = (seconds) => [...samples.subarray(seconds * 96000, seconds * 96000 + 2)];
  assert.deepEqual(stereoAt(2), [10000, 0]);
  assert.deepEqual(stereoAt(2.5), [7071, 7071]);
  assert.deepEqual(stereoAt(3), [0, 10000]);
  const project = loadProject(root);
  const redo = applyFragmentRedos(timeline, new Map([["one", { camera: { move: "push" } }]]));
  const renderManifest = async (cut) => {
    const snapshot = await recordAudioManifest(project, cut, { snapshot: true, updateCurrent: false });
    assert.ok(snapshot);
    return readJson(project.p(snapshot.path));
  };
  const baseline = await renderManifest(timeline);
  const candidate = await renderManifest(keepMusicMetadata(timeline, redo));
  assert.deepEqual(baseline.musicSections.map(({ sectionId, track, crossfadeSamples }) => [sectionId, track, crossfadeSamples]),
    [["intro", "music/one.wav", 48000], ["lift", "music/two.wav", 0]]);
  assert.deepEqual(baseline.beatGrid.downbeatSamples, [0, 96000]);
  assert.deepEqual(candidate.musicSections, baseline.musicSections);
  assert.deepEqual(candidate.beatGrid, baseline.beatGrid);
});

test("grid-locked section changes recompute the BGM start and end samples from the settled cut", (t) => {
  const root = makeTempProject({ "onevideo.json": { name: "sectioned-beats", title: "Sectioned beats" } });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sources = [0.5, 0.4].map((period, i) => {
    const id = `scene-${i}`, src = `music/${id}.wav`, path = join(root, "public", src);
    const beats = Array.from({ length: 8 }, (_, beat) => period * beat);
    writeWav(path, { samples: new Int16Array(period * 8 * 48000), sampleRate: 48000, channels: 1 });
    writeJson(`${path}.beats.json`, { beats, downbeats: [0, beats[4]] });
    return { src, duration: period * 8, sceneId: id, track: src };
  });
  const cut = sources.map(({ sceneId }, i) => ({ id: sceneId, from: i * 93, durationInFrames: 93 }));
  const arc = { sections: [{ id: "opening" }, { id: "landing" }] };
  const score = resolveSectionMusic(arc, {
    root, cut, fps: 30, sources, align: (gridAt) => alignFragmentBoundaries(cut, new Set(cut.map(({ id }) => id)), {
      fps: 30, subdivision: "bar", gridAt: (scene, end) => gridAt(scene, end + 8),
    }),
  });
  assert.deepEqual(cut.map(({ from, durationInFrames }) => [from, durationInFrames]), [[0, 120], [120, 96]]);
  assert.deepEqual(score.downbeats, [0, 2, 4, 5.6]);
  const timeline = {};
  score.recordMetadata(timeline);
  assert.deepEqual(sectionMusicPlan(timeline).segments.map(({ startSample, endSample }) =>
    [startSample, endSample]), [[0, 192000], [192000, 345600]]);
});

test("a target ignores unrelated bridges and validates its incoming and outgoing bridges", (t) => {
  const fixture = baseMixedFixture();
  const [first, second] = fixture["plan/blueprint.json"].fragments;
  second.bridgeOut = { chapterCard: true };
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const check = (target) => checkProject(project, { plan: loadPlan(project, { target }), visualOnly: true });
  assert.ok(check().errors.some(({ at, msg }) => at?.fragment === second.id && msg.includes("chapterCard")));
  assert.ok(check(first.id).timeline, "the unrelated bridge does not block timing");
  assert.ok(check(second.id).errors.some(({ at, msg }) => at?.fragment === second.id && msg.includes("chapterCard")));
  first.bridgeOut.sfx = "bad sound";
  writeJson(project.p("plan", "blueprint.json"), fixture["plan/blueprint.json"]);
  assert.ok(check(second.id).errors.some(({ at, msg }) => at?.fragment === first.id && msg.includes("invalid bridgeOut.sfx")));
});

test("macro pacing uses real visual entries, not just declared fragment energy", () => {
  const beats = ["hook", "setup", "climax", "landing"];
  const fragments = beats.map((beat, i) => ({ id: beat, beat, energy: [2, 3, 5, 1][i], from: i * 90, to: i * 90 + 89, durationInFrames: 90 }));
  const scenes = fragments.map(({ id, from }) => ({ id, from, fragmentId: id, type: "canvas", durationInFrames: 90, props: {} }));
  const tl = { fps: 30, fragments, scenes };
  const issues = fragmentPacingGate(tl);
  assert.ok(issues.some(({ at, msg }) => at.fragment === "climax" && msg.includes("does not exceed setup")));
  assert.ok(issues.some(({ msg }) => msg.includes("flat across all 4")));
  scenes[1].props.items = [{ t: 1 }];
  scenes[2].props.items = [{ t: 0.5 }, { t: 1 }, { t: 1.5 }];
  assert.deepEqual(fragmentPacingGate(tl), []);
});

test("pause bed records measured headroom and detects a missing or overpowering bed", () => {
  const manifest = { sampleRate: 100, totalSamples: 500, fps: 10,
    speechWindows: [{ startSample: 0, endSample: 100 }, { startSample: 250, endSample: 400 }] };
  const voice = new Float32Array(1000).fill(0.5);
  const bed = new Float32Array(1000).fill(0.05);
  const report = measurePauseBed(voice, bed, manifest, [15, 23]);
  assert.equal(report.status, "pass");
  assert.deepEqual(report.windows.map(({ startSample, endSample }) => [startSample, endSample]), [[135, 215], [435, 465]]);
  assert.ok(Math.abs(report.windows[0].dbBelowVoice - 20) < 0.001);
  assert.equal(measurePauseBed(voice, bed.fill(0.3), manifest, [15, 23]).status, "fail");
  assert.equal(measurePauseBed(voice, bed.fill(0), manifest, [15, 23]).windows[0].dbBelowVoice, null);
  assert.equal(measurePauseBed(voice.fill(0), bed, manifest, [15, 23]).status, "not_checked");
});

test("a local storyboard edit invalidates the stored mix manifest", async (t) => {
  const fixture = baseMixedFixture();
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const { timeline } = checkProject(project, { visualOnly: true });
  await recordAudioManifest(project, timeline);
  const path = project.p("plan", "audio", "main.json");
  readMixManifest(project, path, "main", null);
  const file = "plan/fragments/f2_evidence/storyboard.json";
  fixture[file].scenes[0].duration = 4;
  writeJson(project.p(file), fixture[file]);
  assert.throws(() => readMixManifest(project, path, "main", null), /audio manifest is stale/);
});

test("fragment manifests accept Internet Archive provenance", (t) => {
  const fixture = baseMixedFixture();
  fixture["plan/fragments/f2_evidence/assets.json"].items[0].via = "archive";
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plan = loadPlan(loadProject(root));
  assert.ok(plan.assets.items.some(({ via }) => via === "archive"));
});

test("preview inputs hash a WebM source as a file, not a depth directory", (t) => {
  const fixture = baseMixedFixture();
  const [video] = fixture["plan/fragments/f2_evidence/assets.json"].items;
  Object.assign(video, { kind: "video", file: "assets/sample.webm" });
  fixture["public/assets/sample.webm"] = "fixture clip";
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const { timeline } = checkProject(project, { visualOnly: true });
  writeJson(project.paths.timeline, timeline);
  assert.equal(timeline.assets[video.id].depth, undefined);
  assert.ok(previewInputs(root, timeline)["public/assets/sample.webm"]);
});

test("local video frame cache reads fragment manifests and changes with source bytes", async (t) => {
  const fixture = baseMixedFixture();
  const [video] = fixture["plan/fragments/f2_evidence/assets.json"].items;
  Object.assign(video, { kind: "video", file: "assets/sample.mp4" });
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const source = project.p("public", "assets", "sample.mp4");
  const frames = project.p("public", "assets", "sample.frames");
  const generate = (duration) => run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=cyan:s=64x64:r=10:d=${duration}`, "-c:v", "libx264", source]);
  const messages = [];
  const prepare = () => ensureClipFrames(project, { log: (msg) => messages.push(msg) });
  await generate(0.2);
  await prepare();
  assert.equal(countFrames(frames), 2);
  const depth = project.p("public", "assets", "sample.depth");
  const luma = project.p("public", "assets", "sample.luma.json");
  mkdirSync(depth);
  writeJson(luma, {});
  await prepare();
  assert.equal(messages.length, 1);
  assert.ok(existsSync(depth) && existsSync(luma));
  await generate(0.4);
  await prepare();
  assert.equal(countFrames(frames), 4);
  assert.equal(messages.length, 2);
  assert.equal(existsSync(depth), false);
  assert.equal(existsSync(luma), false);
});

test("the first cache stamp preserves fetched frames and their depth and luma", async (t) => {
  const fixture = baseMixedFixture();
  Object.assign(fixture["plan/fragments/f2_evidence/assets.json"].items[0], { kind: "video", file: "assets/sample.mp4" });
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const source = project.p("public", "assets", "sample.mp4");
  const frames = project.p("public", "assets", "sample.frames");
  await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=cyan:s=64x64:r=10:d=0.2", "-c:v", "libx264", source]);
  await clipFrames(source, frames);
  const depth = project.p("public", "assets", "sample.depth");
  const luma = project.p("public", "assets", "sample.luma.json");
  mkdirSync(depth);
  writeJson(luma, {});
  const messages = [];
  await ensureClipFrames(project, { log: (msg) => messages.push(msg) });
  assert.ok(existsSync(depth) && existsSync(luma));
  assert.ok(existsSync(join(frames, ".source.json")));
  assert.deepEqual(messages, []);
});

test("unmuted fragment media does not use a JPEG sequence", async (t) => {
  const fixture = baseMixedFixture();
  const [video] = fixture["plan/fragments/f2_evidence/assets.json"].items;
  Object.assign(video, { kind: "video", file: "assets/sample.mp4" });
  fixture["public/assets/sample.mp4"] = "fake clip bytes";
  fixture["public/assets/sample.frames/0001.jpg"] = "old cached frame";
  fixture["plan/fragments/f2_evidence/storyboard.json"].scenes[0].props.muted = false;
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  await ensureClipFrames(project, { log: assert.fail });
  const { timeline } = checkProject(project, { visualOnly: true });
  assert.equal(timeline.assets[video.id].seq, undefined);
});

test("fragment range provenance preserves catalog music metadata for fresh mixes", async (t) => {
  const entry = loadMusicCatalog().entries.find(({ id }) => id === "incompetech-stoic-morning");
  const fixture = baseMixedFixture({ config: { music: { track: entry.id } } });
  delete fixture["plan/blueprint.json"].fragments[0].bridgeOut.musicCue;
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const previousCache = process.env.ONEVIDEO_MUSIC_CACHE;
  process.env.ONEVIDEO_MUSIC_CACHE = join(root, "cache");
  t.after(() => {
    if (previousCache === undefined) delete process.env.ONEVIDEO_MUSIC_CACHE;
    else process.env.ONEVIDEO_MUSIC_CACHE = previousCache;
  });
  await prepareCatalogMusic(project);
  const { timeline, issues } = checkProject(project);
  assert.equal(timelineMusicEntry(timeline)?.id, entry.id, JSON.stringify({ music: timeline?.music, issues }));
  const annotated = withFragmentRangeProvenance(project, timeline);
  assert.ok(annotated.fragmentRangeSource);
  await recordAudioManifest(project, annotated);
  const { manifest } = readMixManifest(project, project.p("plan", "audio", "main.json"), "main", null, { musicEntry: entry });
  assert.ok(manifest.inputHashes.musicLoop);
});

test("fragment list only displays cached frame ranges backed by current sources", (t) => {
  const fixture = baseMixedFixture();
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const list = () => {
    const result = onevideo(root, "fragment", "list", "--json");
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(list().rangeStatus, "missing");
  writeJson(join(root, "plan", "timeline.json"), { fragments: [{ id: "f1_world", from: 100, to: 200 }] });
  assert.equal(list().rangeStatus, "unverified");
  const compiled = onevideo(root, "timeline");
  assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
  const current = list();
  assert.equal(current.rangeStatus, "current");
  assert.equal(current.fragments[1].from, 90);
  const board = "plan/fragments/f2_evidence/storyboard.json";
  fixture[board].scenes[0].duration = 4;
  writeJson(join(root, board), fixture[board]);
  const stale = list();
  assert.equal(stale.rangeStatus, "stale");
  assert.equal(Object.hasOwn(stale.fragments[1], "from"), false);
});

test("timeline --force writes without verified fragment ranges when its catalog track is unknown", (t) => {
  const fixture = baseMixedFixture({ config: { music: { track: "missing-fragment-fixture-track" } } });
  delete fixture["plan/blueprint.json"].fragments[0].bridgeOut.musicCue;
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const normal = onevideo(root, "timeline");
  assert.equal(normal.status, 1);
  assert.match(normal.stdout + normal.stderr, /\[timeline\] unknown music track "missing-fragment-fixture-track"/);
  const forced = onevideo(root, "timeline", "--force");
  assert.equal(forced.status, 0, forced.stdout + forced.stderr);
  const timeline = JSON.parse(readFileSync(join(root, "plan", "timeline.json"), "utf8"));
  assert.equal(timeline.fragments.length, 2);
  assert.equal(timeline.fragmentRangeSource, undefined);
  const listed = onevideo(root, "fragment", "list", "--json");
  assert.equal(listed.status, 0, listed.stderr);
  const list = JSON.parse(listed.stdout);
  assert.equal(list.rangeStatus, "unverified");
  assert.equal(list.fragments[0].from, undefined);
});

test("changing only the selected catalog loop marks cached fragment ranges stale", (t) => {
  const entry = loadMusicCatalog().entries.find(({ id }) => id === "incompetech-stoic-morning");
  const fixture = baseMixedFixture({ config: { music: { track: entry.id } } });
  delete fixture["plan/blueprint.json"].fragments[0].bridgeOut.musicCue;
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const timeline = withFragmentRangeProvenance(project, { fragments: [{ id: "f1_world", from: 0, to: 89 }] });
  writeJson(project.paths.timeline, timeline);
  const list = (selected) => {
    const result = spawnSync(process.execPath, [join(ONEVIDEO_ROOT, "cli", "onevideo.mjs"), "fragment", "list", "--json"], {
      cwd: root, encoding: "utf8", env: { ...process.env, ONEVIDEO_ON_WORKER: "1", ONEVIDEO_WORKER_MUSIC_ENTRY: JSON.stringify(selected) },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(list(entry).rangeStatus, "current");
  const stale = list({ ...entry, loop_points: { start: 0.5, end: 1.5 } });
  assert.equal(stale.rangeStatus, "stale");
  assert.equal(stale.fragments[0].from, undefined);
});

test("fragment output names keep fragments, drafts, and aspects distinct", (t) => {
  const root = makeTempProject(baseMixedFixture());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  assert.equal(fragmentVideoPath(project, "f1_world"), project.p("out", "frag-test.fragment-f1_world.mp4"));
  assert.equal(fragmentVideoPath(project, "f2_evidence", { aspect: "9x16", draft: true }), project.p("out", "frag-test.fragment-f2_evidence.9x16.draft.mp4"));
});

test("neutral mixed pipelines render a global-frame fragment and aligned audio stems", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
}, async (t) => {
  const fixture = baseMixedFixture({ config: { width: 320, height: 180, fps: 24 } });
  const root = makeTempProject(fixture);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = loadProject(root);
  const photo = "public/assets/sample_photo.png";
  writeFileSync(project.p(photo), Buffer.from(fixture[photo], "binary"));
  for (const args of [["approve", "blueprint"], ["approve", "storyboard"], ["fragment", "render", "f2_evidence", "--concurrency", "1"]]) {
    const result = onevideo(root, ...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  const alias = fragmentVideoPath(project, "f2_evidence");
  const measured = await ffprobe(alias);
  assert.equal(Number(measured.streams.find((s) => s.codec_type === "video").nb_frames), 144);
  assert.equal(Number(measured.streams.find((s) => s.codec_type === "audio").duration_ts), 288000);
  const [render] = readRenders(project);
  assert.equal(render.alias, "out/frag-test.fragment-f2_evidence.mp4");
  assert.deepEqual(render.frames, [72, 215]);
  assert.equal(render.part, true);
  const stems = JSON.parse(readFileSync(project.p(render.file + ".stems", "stems.json"), "utf8"));
  assert.equal(stems.startSample, 144000);
  assert.equal(stems.sampleCount, 288000);
});

test("chapter labels keep fragment themes and shared accents; conflicting chapter styles fail", () => {
  const fixture = baseMixedFixture();
  const board = fixture["plan/fragments/f1_world/storyboard.json"];
  Object.assign(board.scenes[0], { chapter: "Opening world", chapterStyle: "bright-play" });
  const compatible = makeTempProject(fixture);
  board.scenes[0].chapterStyle = "bright-paper";
  const conflicting = makeTempProject(fixture);
  try {
    const approvedStyle = checkProject(loadProject(compatible), { needTimings: true, visualOnly: true });
    assert.deepEqual(approvedStyle.timeline.scenes.map((sc) => [sc.theme.name, sc.theme.colors.accent]), [
      ["bright-play", "#E85D04"], ["bright-paper", "#E85D04"], ["bright-paper", "#E85D04"],
    ]);
    assert.equal(approvedStyle.timeline.chapters[0].title, "Opening world");
    const wrongStyle = checkProject(loadProject(conflicting), { needTimings: true, visualOnly: true });
    assert.ok(wrongStyle.errors.some((i) => i.gate === "fragment-style" && /chapterStyle .* conflicts/.test(i.msg)));
    assert.equal(wrongStyle.timeline, null);
  } finally {
    rmSync(compatible, { recursive: true, force: true });
    rmSync(conflicting, { recursive: true, force: true });
  }
});

for (const [type, key, element] of [
  ["canvas", "items", { id: "base", type: "stat", x: 500, y: 500, value: 1 }],
  ["tableau", "elements", { id: "base", type: "sky", tone: "bright" }],
]) {
  test(`fragment ${type} inheritance requires explicit same-style, same-pipeline continuity`, () => {
    const fixture = baseMixedFixture();
    const first = fixture["plan/fragments/f1_world/storyboard.json"].scenes[0];
    const second = fixture["plan/fragments/f2_evidence/storyboard.json"].scenes[0];
    const secondMeta = fixture["plan/fragments/f2_evidence/fragment.json"];
    const [head, tail] = fixture["plan/blueprint.json"].fragments;
    Object.assign(first, { type, props: { [key]: [element] } });
    Object.assign(second, { type, props: { inherit: true, [key]: [] } });
    delete fixture["plan/fragments/f2_evidence/assets.json"];
    Object.assign(tail, { pipeline: head.pipeline, style: head.style });
    Object.assign(secondMeta, { pipeline: head.pipeline, style: head.style });
    const isolated = makeTempProject(fixture);
    tail.continueVisualState = true;
    const joined = makeTempProject(fixture);
    tail.style = secondMeta.style = "bright-paper";
    const mismatched = makeTempProject(fixture);
    try {
      const run = (dir) => checkProject(loadProject(dir), { visualOnly: true, needTimings: true });
      assert.ok(run(isolated).errors.some((i) => i.gate === "fragment-continuity" && i.msg.includes("within this fragment")));
      assert.deepEqual(run(joined).timeline.scenes[1].props[key].map((el) => el.id), ["base"]);
      assert.ok(run(mismatched).errors.some((i) => i.gate === "fragment-continuity" && i.msg.includes("same canvas or tableau type, pipeline and style")));
    } finally {
      for (const dir of [isolated, joined, mismatched]) rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("dark/grey styles are rejected by default, while vivid-night opt-in allows neon-tech on pure-code", () => {
  const base = baseMixedFixture();
  base["plan/blueprint.json"].fragments[0].style = "neon-tech";
  base["plan/fragments/f1_world/fragment.json"].style = "neon-tech";
  const dirBlocked = makeTempProject(base);

  const allowed = baseMixedFixture();
  allowed["plan/blueprint.json"].visualAnchor.allowVividNight = true;
  allowed["plan/blueprint.json"].fragments[0].style = "neon-tech";
  allowed["plan/fragments/f1_world/fragment.json"].style = "neon-tech";
  const dirAllowed = makeTempProject(allowed);

  try {
    const r1 = loadFragmentPlan(loadProject(dirBlocked));
    assert.ok(r1.issues.some((i) => i.gate === "fragment-style" && i.msg.includes("allowVividNight")));

    const r2 = loadFragmentPlan(loadProject(dirAllowed));
    assert.equal(r2.issues.filter((i) => i.gate === "fragment-style").length, 0);
  } finally {
    rmSync(dirBlocked, { recursive: true, force: true });
    rmSync(dirAllowed, { recursive: true, force: true });
  }
});

test("legacy single-pipeline project remains backward compatible without blueprint.json", () => {
  const dir = makeTempProject({
    "onevideo.json": {
      name: "legacy-test",
      title: "Legacy Test",
      pipeline: "data-explainer",
      style: "bright-paper",
      aspect: "16:9",
      fps: 30,
      music: { enabled: false },
    },
    "plan/script.json": {
      title: "Legacy Test",
      scenes: [{ id: "s1", beat: "hook", narration: "" }],
    },
    "plan/storyboard.json": {
      scenes: [{ id: "s1", type: "stat-cards", duration: 3, props: { cards: [{ label: "A", value: 1 }, { label: "B", value: 2 }] } }],
    },
    "plan/timings.json": {
      scenes: [{ id: "s1", duration: 3, lines: [] }],
    },
  });
  try {
    const res = checkProject(loadProject(dir), { needTimings: true, visualOnly: true });
    assert.ok(res.timeline);
    assert.equal(res.timeline.fragments, undefined);
    assert.equal(res.timeline.scenes[0].fragmentId, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { loadProject } from "../cli/lib/core/project.mjs";
import { reviewSubject } from "../cli/lib/core/state.mjs";
import { ROOT } from "./helpers.mjs";

const ov = (cwd, ...args) => spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), ...args], {
  cwd, encoding: "utf8", env: { ...process.env, ONEVIDEO_WORKERS: "" },
});

function example(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-intent-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(ROOT, "examples", "leap-year-intent"), root, { recursive: true });
  const run = (...args) => ov(root, ...args);
  const edit = (path, apply) => {
    const file = join(root, path);
    const value = JSON.parse(readFileSync(file, "utf8"));
    apply(value);
    writeFileSync(file, JSON.stringify(value));
  };
  return { run, edit, root };
}

test("production requires approval of the current brief and its research, not just the proposal stage name", (t) => {
  const { run, edit, root } = example(t);
  const report = () => {
    const r = run("build", "--plan", "--json");
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout).stages.find((stage) => stage.id === "proposal").action;
  };
  const blocked = (...args) => {
    const r = run(...args);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /director intent needs a current approval/);
  };
  assert.equal(report(), "blocked");
  blocked("build");
  blocked("tts", "--sample", "--dry");
  const intent = join(root, "plan", "intent.json");
  const original = readFileSync(intent);
  rmSync(intent);
  const missing = run("approve", "proposal");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing plan\/intent\.json/);
  writeFileSync(intent, original);
  assert.equal(run("approve", "proposal").status, 0);
  assert.equal(report(), "reuse");
  edit("plan/research.json", (research) => { research.facts[0].scope += " 世界通用口径。"; });
  blocked("assets", "fetch");
  assert.equal(run("approve", "proposal").status, 0);
  edit("plan/intent.json", (brief) => { brief.tone = "轻松。"; });
  blocked("preview");
  assert.equal(report(), "blocked");
});

test("publish neither renders a missing format nor changes the kit after the proposal goes stale", (t) => {
  const { run, edit, root } = example(t);
  assert.equal(run("approve", "proposal").status, 0);
  mkdirSync(join(root, "out", "versions"), { recursive: true });
  writeFileSync(join(root, "out", "leap-year-intent.mp4"), "reviewed main cut");
  writeFileSync(join(root, "out", "versions", "v1.mp4"), "reviewed main cut");
  writeFileSync(join(root, "plan", "timeline.json"), JSON.stringify({ duration: 10, captions: { items: [] } }));
  writeFileSync(join(root, "plan", "review.json"), JSON.stringify({
    verdict: "pass",
    subject: { ...reviewSubject(loadProject(root)), version: "out/versions/v1.mp4" },
    evidence: { timelineMatches: true },
  }));
  assert.equal(run("approve", "review").status, 0);
  edit("plan/intent.json", (brief) => { brief.tone = "轻松。"; });
  const kit = join(root, "out", "publish");
  mkdirSync(kit);
  writeFileSync(join(kit, "captions.srt"), "published captions");

  // Tripwire at the first renderer operation: a regression must not actually start a render.
  writeFileSync(join(root, "plan", "render-runtime.json"), JSON.stringify({ runtime: "test-tripwire" }));
  const result = run("publish", "--formats", "9:16", "--no-web", "--no-archive");
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /director intent needs a current approval/);
  assert.equal(readFileSync(join(kit, "captions.srt"), "utf8"), "published captions");
  assert.deepEqual(readdirSync(kit), ["captions.srt"]);
});

test("a declared claim must have scoped research, a script reference, and evidence on a shot in that scene", (t) => {
  const { run, edit } = example(t);
  const okay = (...args) => {
    const r = run(...args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  };
  const rejected = (stage, pattern) => {
    const r = run("approve", stage);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, pattern);
  };
  okay("validate");
  edit("plan/research.json", (research) => { delete research.facts[0].scope; delete research.facts[0].source.locator; });
  rejected("proposal", /claim-source.*scope[\s\S]*claim-source.*source title and locator/);
  edit("plan/research.json", (research) => {
    research.facts[0].scope = "公历世纪年";
    research.facts[0].source.locator = "首段";
  });
  okay("approve", "proposal");
  edit("plan/script.json", (script) => { delete script.scenes[0].claims; });
  rejected("script", /claim-source.*century-rule.*not linked/);
  edit("plan/script.json", (script) => { script.scenes[0].claims = ["century-rule"]; });
  okay("approve", "script");
  okay("approve", "storyboard");
  edit("plan/storyboard.json", (board) => { board.scenes[0].shots[0].evidence[0].claim = "unrelated"; });
  rejected("storyboard", /claim-evidence.*unrelated[\s\S]*claim-evidence.*century-rule.*needs evidence/);
  edit("plan/storyboard.json", (board) => { board.scenes[0].shots = "auto"; });
  rejected("storyboard", /claim-evidence.*century-rule.*needs evidence/);
});

test("an invalid project setting cannot bypass script or storyboard claim checks", (t) => {
  const { run, edit } = example(t);
  assert.equal(run("approve", "proposal").status, 0);
  edit("onevideo.json", (config) => { config.aspect = "invalid"; });
  edit("plan/script.json", (script) => { delete script.scenes[0].claims; });
  edit("plan/storyboard.json", (board) => { board.scenes[0].shots = "auto"; });
  for (const stage of ["script", "storyboard"]) {
    if (stage === "storyboard") edit("plan/script.json", (script) => { script.scenes[0].claims = ["century-rule"]; });
    const result = run("approve", stage);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /schema:project.*aspect/);
  }
});

test("projects that do not opt in can still approve a legacy proposal", (t) => {
  const { run, edit, root } = example(t);
  edit("onevideo.json", (config) => { delete config.directorIntent; });
  rmSync(join(root, "plan", "intent.json"));
  const r = run("approve", "proposal");
  assert.equal(r.status, 0, r.stderr);
});

test("an invalid directorIntent value cannot disable key-claim checks at approval", (t) => {
  const { run, edit } = example(t);
  assert.equal(run("approve", "proposal").status, 0);
  edit("onevideo.json", (config) => { config.directorIntent = "true"; });
  edit("plan/script.json", (script) => { delete script.scenes[0].claims; });
  for (const stage of ["script", "storyboard"]) {
    const result = run("approve", stage);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /schema:project.*directorIntent/);
  }
});

test("an initialized leap-year example passes validation with the pipeline defaults applied", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-intent-init-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const initialized = ov(root, "init", "leap-year", "--example", "leap-year-intent");
  assert.equal(initialized.status, 0, initialized.stdout + initialized.stderr);
  const result = ov(join(root, "leap-year"), "validate");
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

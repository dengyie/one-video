import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approveAspectReview, approveStage, aspectReviewOutdated, aspectReviewStatus, aspectReviewSubject, previewOutdated, productsHash, reviewOutdated, reviewSubject, stageStatus } from "../cli/lib/core/state.mjs";
import { reusablePreview } from "../cli/lib/core/production.mjs";
import { previewEvidence, previewInputs } from "../cli/lib/core/preview-inputs.mjs";

test("productsHash: missing or empty (dotfiles only) products are not done", () => {
  const root = mkdtempSync(join(tmpdir(), "ov-state-"));
  assert.equal(productsHash(root, ["out"]), null);
  mkdirSync(join(root, "out"));
  writeFileSync(join(root, "out", ".DS_Store"), "x");
  assert.equal(productsHash(root, ["out"]), null);
});

test("productsHash changes with content and ignores dotfiles", () => {
  const root = mkdtempSync(join(tmpdir(), "ov-state-"));
  mkdirSync(join(root, "out"));
  writeFileSync(join(root, "out", "a.mp4"), "1");
  const h1 = productsHash(root, ["out"]);
  writeFileSync(join(root, "out", ".DS_Store"), "junk");
  assert.equal(productsHash(root, ["out"]), h1);
  writeFileSync(join(root, "out", "a.mp4"), "2");
  assert.notEqual(productsHash(root, ["out"]), h1);
});

test("productsHash is independent of where the project lives", () => {
  const mk = () => {
    const root = mkdtempSync(join(tmpdir(), "ov-state-"));
    mkdirSync(join(root, "plan"));
    writeFileSync(join(root, "plan", "script.json"), "{}");
    return root;
  };
  assert.equal(productsHash(mk(), ["plan"]), productsHash(mk(), ["plan"]));
});

test("stageStatus expands {name} in products: stills alone do not complete render", () => {
  const root = mkdtempSync(join(tmpdir(), "ov-state-"));
  mkdirSync(join(root, "out", "stills"), { recursive: true });
  writeFileSync(join(root, "out", "stills", "01.jpg"), "x");
  const project = { root, config: { name: "demo" }, paths: { state: join(root, "state.json") } };
  const pipeline = { name: "p", stages: [{ id: "render", produces: ["out/{name}.mp4"] }] };
  assert.equal(stageStatus(project, pipeline)[0].status, "pending");
  writeFileSync(join(root, "out", "demo.mp4"), "v");
  assert.equal(stageStatus(project, pipeline)[0].status, "done");
});

test("stageStatus reads only approval products and detects same-size edits to them", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-state-"));
  const project = { root, config: { name: "demo" }, paths: { state: join(root, "state.json") } };
  const pipeline = { name: "p", stages: [
    { id: "render", produces: ["render.mp4"] },
    { id: "script", produces: ["script.json"], approval: true },
    { id: "extras", produces: ["extras"] },
  ] };
  const render = join(root, "render.mp4"), script = join(root, "script.json");
  const read = fs.readFileSync;
  const spy = t.mock.method(fs, "readFileSync", (path, ...args) => {
    assert.notEqual(path, render, "status must not read the render bytes");
    return read(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    writeFileSync(render, "video");
    writeFileSync(script, "[1]");
    mkdirSync(join(root, "extras"));
    writeFileSync(join(root, "extras", ".hidden"), "not an output");
    approveStage(project, pipeline, "script");
    assert.deepEqual(stageStatus(project, pipeline).map((stage) => stage.status), ["done", "approved", "pending"]);
    writeFileSync(script, "[2]");
    assert.equal(stageStatus(project, pipeline)[1].status, "stale");
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a QC review goes stale when the main render or the timeline changes", () => {
  const root = mkdtempSync(join(tmpdir(), "ov-state-"));
  mkdirSync(join(root, "out"));
  mkdirSync(join(root, "plan"));
  mkdirSync(join(root, "out", "versions"));
  const project = { root, config: { name: "demo" }, paths: { state: join(root, "state.json") } };
  assert.equal(reviewOutdated(project), null);
  writeFileSync(join(root, "plan", "timeline.json"), "{}");
  writeFileSync(join(root, "out", "demo.mp4"), "v1");
  const version = "out/versions/v1.mp4";
  writeFileSync(join(root, version), "v1");
  const save = (timelineMatches = true) => writeFileSync(join(root, "plan", "review.json"), JSON.stringify({
    subject: { ...reviewSubject(project), version }, evidence: { timelineMatches },
  }));
  save();
  assert.equal(reviewOutdated(project), null);
  writeFileSync(join(root, "plan", "timeline.json"), '{"duration": 2}');
  assert.match(reviewOutdated(project), /timeline\.json changed after QC/);
  save(false);
  assert.match(reviewOutdated(project), /not linked to the current render timeline/);
  save();
  writeFileSync(join(root, "out", "demo.mp4"), "v2 longer");
  assert.match(reviewOutdated(project), /rendered again after QC/);
  writeFileSync(join(root, "plan", "review.json"), JSON.stringify({ issues: [] }));
  assert.match(reviewOutdated(project), /does not record which render/);
});

test("an approved preview goes stale when the timeline compiles differently", () => {
  const root = mkdtempSync(join(tmpdir(), "ov-state-"));
  mkdirSync(join(root, "plan"));
  const project = { root, config: { name: "demo" }, paths: { state: join(root, "state.json") } };
  const pipeline = { name: "p", stages: [{ id: "preview", produces: ["plan/preview.json"], approval: true }] };
  writeFileSync(join(root, "plan", "timeline.json"), "{}");
  assert.equal(stageStatus(project, pipeline)[0].status, "pending");
  writeFileSync(join(root, "still.jpg"), "preview");
  const preview = { timeline: productsHash(root, ["plan/timeline.json"]), sheets: ["still.jpg"], scenes: [{ stills: ["still.jpg"] }], inputs: previewInputs(root, {}) };
  writeFileSync(join(root, "plan", "preview.json"), JSON.stringify({ ...preview, evidence: previewEvidence(root, preview) }));
  assert.equal(stageStatus(project, pipeline)[0].status, "awaiting-approval");
  approveStage(project, pipeline, "preview");
  assert.equal(stageStatus(project, pipeline)[0].status, "approved");
  writeFileSync(join(root, "plan", "timeline.json"), '{"duration": 2}');
  assert.match(previewOutdated(project), /changed after the preview/);
  assert.equal(stageStatus(project, pipeline)[0].status, "stale");
  assert.throws(() => approveStage(project, pipeline, "preview"), /onevideo preview/);
});

test("preview reuse and sign-off require unchanged asset and review-image bytes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-state-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = (...parts) => join(root, ...parts);
  for (const dir of ["plan", "out", "public"]) mkdirSync(p(dir));
  const project = { root, p, config: { name: "test" }, paths: { state: p("plan/state.json") } };
  const pipeline = { stages: [{ id: "preview", produces: ["plan/preview.json"], approval: true }] };
  const timeline = { assets: { cover: { src: "cover.png" } }, scenes: [{ overlays: [{ type: "sticker", asset: "cover", cutout: { src: "cutout.png" } }] }] };
  writeFileSync(p("plan/timeline.json"), JSON.stringify(timeline));
  for (const file of ["public/cover.png", "public/cutout.png", "out/still.jpg", "out/sheet.jpg"]) writeFileSync(p(file), "first");
  const preview = { timeline: productsHash(root, ["plan/timeline.json"]), sheets: ["out/sheet.jpg"], scenes: [{ stills: ["out/still.jpg"] }] };
  const save = (value) => writeFileSync(p("plan/preview.json"), JSON.stringify(value));
  save(preview);
  assert.match(previewOutdated(project), /does not record input and evidence hashes/);
  assert.throws(() => approveStage(project, pipeline, "preview"), /onevideo preview/);
  save({ ...preview, inputs: previewInputs(root, timeline), evidence: previewEvidence(root, preview) });
  approveStage(project, pipeline, "preview");
  assert.equal(reusablePreview(project), true);
  for (const [file, reason] of [["public/cover.png", /render inputs changed/], ["public/cutout.png", /render inputs changed/], ["out/still.jpg", /review images changed/], ["out/sheet.jpg", /review images changed/]]) {
    writeFileSync(p(file), "other");
    assert.equal(reusablePreview(project), false, file);
    const row = stageStatus(project, pipeline)[0];
    assert.equal(row.status, "stale", file);
    assert.match(row.reason, reason, file);
    assert.throws(() => approveStage(project, pipeline, "preview"), reason);
    writeFileSync(p(file), "first");
    assert.equal(reusablePreview(project), true, file);
  }
});

test("fiction: research is optional and numbersGate stays quiet without it", async () => {
  const { numbersGate } = await import("../cli/lib/review/gates.mjs");
  const root = mkdtempSync(join(tmpdir(), "ov-fiction-"));
  const pipeline = { stages: [{ id: "research", produces: ["plan/research.json"], approval: true }, { id: "proposal", produces: ["plan/proposal.md"], approval: true }] };
  const project = (config) => ({ root, config, paths: { state: join(root, "plan", "state.json") } });
  assert.equal(stageStatus(project({}), pipeline)[0].status, "pending");
  assert.equal(stageStatus(project({ fiction: true }), pipeline)[0].status, "optional");
  const script = { scenes: [{ id: "a", narration: "三百年前，一座灯塔。" }] };
  assert.equal(numbersGate(script, null, {}).length, 1);
  assert.deepEqual(numbersGate(script, null, { fiction: true }), []);
});

test("per-aspect review sign-off binds variant bytes, variant timeline, and main timeline without breaking legacy state", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-aspect-state-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "out"));
  mkdirSync(join(root, "plan"));
  const project = { root, config: { name: "demo", aspect: "16:9" }, paths: { state: join(root, "state.json") } };
  writeFileSync(join(root, "state.json"), JSON.stringify({ stages: { review: { hash: "legacy123", at: "2026-01-01T00:00:00.000Z" } } }));
  writeFileSync(join(root, "plan", "timeline.json"), '{"aspect":"16:9"}');
  writeFileSync(join(root, "plan", "timeline.9x16.json"), '{"aspect":"9:16"}');
  writeFileSync(join(root, "out", "demo.9x16.mp4"), "portrait-v1");

  assert.equal(aspectReviewStatus(project, "9:16").status, "pending");
  assert.throws(() => approveAspectReview(project, "9:16"), /no QC review for 9:16/);

  const writeReport = (overrides = {}) => writeFileSync(join(root, "plan", "review.9x16.json"), JSON.stringify({
    verdict: "pass",
    subject: aspectReviewSubject(project, "9:16"),
    evidence: { timelineMatches: true },
    ...overrides,
  }));

  writeReport({ verdict: "fail" });
  assert.equal(aspectReviewStatus(project, "9:16").status, "failed");
  assert.throws(() => approveAspectReview(project, "9:16"), /FAIL/);

  writeReport({ evidence: { timelineMatches: false } });
  assert.equal(aspectReviewStatus(project, "9:16").status, "stale");
  assert.match(aspectReviewOutdated(project, "9:16"), /not linked to the current 9:16 render timeline/);

  writeReport();
  assert.equal(aspectReviewStatus(project, "9:16").status, "awaiting-approval");
  const rec = approveAspectReview(project, "9:16", "checked frames");
  assert.ok(rec.hash);
  assert.equal(aspectReviewStatus(project, "9:16").status, "approved");
  const saved = JSON.parse(fs.readFileSync(project.paths.state, "utf8"));
  assert.equal(saved.stages.review.hash, "legacy123", "legacy main stage approval is untouched");
  assert.equal(saved.formats["9:16"].review.note, "checked frames");

  writeFileSync(join(root, "out", "demo.9x16.mp4"), "portrait-tampered");
  assert.equal(aspectReviewStatus(project, "9:16").status, "stale");
  assert.match(aspectReviewOutdated(project, "9:16"), /bytes changed/);

  writeFileSync(join(root, "out", "demo.9x16.mp4"), "portrait-v1");
  assert.equal(aspectReviewStatus(project, "9:16").status, "approved");

  writeFileSync(join(root, "plan", "timeline.9x16.json"), '{"aspect":"9:16","captions":1}');
  assert.equal(aspectReviewStatus(project, "9:16").status, "stale");
  assert.match(aspectReviewOutdated(project, "9:16"), /timeline\.9x16\.json changed/);

  writeFileSync(join(root, "plan", "timeline.9x16.json"), '{"aspect":"9:16"}');
  writeFileSync(join(root, "plan", "timeline.json"), '{"aspect":"16:9","changed":true}');
  assert.equal(aspectReviewStatus(project, "9:16").status, "stale");
  assert.match(aspectReviewOutdated(project, "9:16"), /timeline\.json changed/);
});

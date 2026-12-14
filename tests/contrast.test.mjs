import { test } from "node:test";
import assert from "node:assert/strict";
import { contrastIssues, contrastRatio, contrastReport, regionContrast } from "../cli/lib/review/contrast.mjs";
import { previewSamples } from "../cli/lib/review/preview-samples.mjs";
import { captionPlateMetrics, captionAnchor } from "../shared/safe-layout.mjs";

const black = [0, 0, 0], white = [255, 255, 255];
const gray = (n) => [n, n, n];
const region = { box: [0, 0, 1, 1], color: white, alpha: 1, large: false };
const pixels = { rgb: Buffer.from([...black, ...gray(128)]), w: 2, h: 1 };

test("WCAG ratios use linear luminance, composited alpha, and distinguish large text", () => {
  assert.equal(contrastRatio(white, black), 21);
  assert.equal(contrastRatio(white, white), 1);
  assert.equal(contrastRatio(white, black, 0.5), contrastRatio(gray(127.5), black));
  assert.deepEqual(regionContrast(pixels, { ...region, box: [0, 0, 0.5, 1] }), { ratio: 21, minimum: 4.5, pass: true });
  assert.equal(regionContrast(pixels, region).pass, false);
  assert.equal(regionContrast(pixels, { ...region, large: true }).pass, true);
});

test("documentary caption plates clear 4.5:1 for normal and animated ink even over white", () => {
  assert.deepEqual(captionAnchor(1080, 1, false, {}), { bottom: 46 });
  assert.deepEqual(captionAnchor(1920, 1, true, { top: true }, "default"), { top: 220 });
  assert.deepEqual(captionAnchor(1080, 1, false, { y: 0.5, top: true }, "archive-strip"), { top: 540 });
  for (const preset of ["documentary-bar", "clean-lower", "archive-strip"]) {
    const { plate, highlight, borderRadius, padY, textShadow } = captionPlateMetrics(1, false, preset);
    const opacity = Number(plate.background.match(/^rgba\(0,0,0,([\d.]+)\)$/)[1]);
    const ink = (hex) => [...Buffer.from(hex.replace(/^#fff$/, "#ffffff").slice(1), "hex")];
    const bg = gray(255 * (1 - opacity));
    assert.ok(contrastRatio(ink(plate.color), bg, 0.78) >= 4.5, preset);
    assert.ok(contrastRatio(ink(highlight), bg, 0.8) >= 4.5, preset);
    assert.equal(captionPlateMetrics(0.5, false, preset).borderRadius, borderRadius / 2);
    assert.equal(captionPlateMetrics(0.5, false, preset).padY, padY / 2);
    assert.match(textShadow, /^0 1px \dpx rgba/);
  }
});

test("contrast report keeps each scene's worst finding, including caption ownership at a boundary", async () => {
  const frames = [30, 60].map((frame) => ({
    frame, file: `out/preview/${frame}.jpg`, scene: "b", background: frame,
    regions: [{ ...region, scene: "a", kind: "caption", text: "Example" }],
  }));
  const report = await contrastReport({ scenes: [{ id: "a" }, { id: "b" }] }, frames, (frame) => frame === 30 ? pixels : { ...pixels, rgb: Buffer.alloc(6, 255) });
  assert.equal(report.pass, false);
  assert.equal(report.scenes[0].samples, 2);
  assert.equal(report.scenes[0].failures.length, 1);
  assert.equal(report.scenes[0].worst.caption.frame, 60);
  assert.deepEqual(report.scenes[1], { scene: "b", samples: 0, worst: {}, failures: [] });
  assert.match(contrastIssues(report, 30)[0].msg, /scene "a" caption "Example" at 2\.00s has 1\.00:1/);
});

test("preview samples a short stable caption between default frames and distinguishes missing from unmeasured", async () => {
  const timeline = { fps: 30, aspect: "9:16", scenes: [{ id: "a", from: 0, start: 0, duration: 5, durationInFrames: 150, captions: true }],
    captions: { enabled: true, items: [{ scene: "a", start: 2.1, end: 2.6 }, { scene: "a", start: 4.95, end: 5 }] } };
  const base = [45, 120].map((frame) => ({ frame, scene: "a", reason: "scene-fraction" }));
  const plan = previewSamples(timeline, base);
  const selected = plan.coverage.find((c) => c.status === "sampled");
  assert.ok(selected.frame > 63 && selected.frame < 78);
  assert.equal(plan.coverage[1].status, "no_stable_frame");
  assert.equal(previewSamples(timeline, base, { budget: 0 }).coverage[0].status, "budget");
  const records = plan.frames.map(({ frame }) => ({ frame, scene: "a", file: `out/preview/${frame}.jpg`, regions: [], background: frame }));
  const missing = await contrastReport(timeline, records, () => pixels, plan);
  assert.equal(missing.evidence.coverage[0].status, "missing_caption");
  records.find((r) => r.frame === selected.frame).regions.push({ ...region, kind: "caption", text: "短字幕" });
  const bad = await contrastReport(timeline, records, () => pixels, plan);
  assert.equal(bad.pass, false);
  assert.equal(bad.evidence.findings[0].fromFrame, selected.frame);
  assert.deepEqual(bad.evidence.findings[0].evidence[0].box, region.box);
});

test("preview never credits a frame after an overlay ends", () => {
  const timeline = { fps: 30, scenes: [{ id: "a", start: 0, from: 0, duration: 5, durationInFrames: 150,
    overlays: [{ type: "label", t: 1, end: 1.2 }, { type: "label", t: 2, end: 2.5 }] }] };
  const { coverage } = previewSamples(timeline, [41, 68].map((frame) => ({ frame, reason: "scene-fraction" })));
  assert.equal(coverage[0].status, "no_stable_frame");
  assert.equal(coverage[1].status, "sampled");
  assert.equal(coverage[1].frame, 68);
});

test("approval preview samples brief layer effects and reports those it cannot cover", async () => {
  const fx = { effects: [{ t: 1, duration: 0.12 }, { t: 2, duration: 0.12 }] };
  const scene = { id: "a", start: 2, from: 60, duration: 5, durationInFrames: 150, layers: { fx } };
  const timeline = { fps: 30, scenes: [scene] };
  const base = [90, 124].map((frame) => ({ frame, scene: "a", reason: "scene-fraction" }));
  const plan = previewSamples(timeline, base, { budget: 1 });
  assert.deepEqual(plan.coverage.map(({ kind, status, frame }) => [kind, status, frame]), [
    ["fx", "sampled", 92], ["fx", "sampled", 122],
  ]);
  const limited = previewSamples(timeline, base, { budget: 0 });
  const report = await contrastReport(timeline, [], () => pixels, limited);
  assert.deepEqual(report.evidence.findings.map(({ id, hint }) => [id, hint]), [
    ["preview-coverage", "fx: budget"], ["preview-coverage", "fx: budget"],
  ]);
  fx.opacity = 0;
  assert.deepEqual(previewSamples(timeline, base).coverage, []);
});

test("a selected still covers an overlapping cue and frees a slot for the next caption", () => {
  const timeline = { fps: 30, scenes: [{ id: "a", from: 0, start: 0, duration: 5, durationInFrames: 150,
    captions: true, cues: { reveal: 1.5 }, props: { cue: "reveal" } }],
  captions: { enabled: true, items: [{ scene: "a", start: 1.8, end: 2.35 }, { scene: "a", start: 3.3, end: 3.8 }] } };
  const { frames, coverage } = previewSamples(timeline, [], { budget: 2 });
  const [firstCaption, secondCaption, cue] = coverage;
  assert.deepEqual(coverage.map(({ status }) => status), ["sampled", "sampled", "sampled"]);
  assert.equal(cue.kind, "cue");
  assert.equal(cue.frame, firstCaption.frame);
  assert.deepEqual(frames.map(({ reasons }) => reasons), [["caption", "cue"], ["caption"]]);
  assert.equal(frames[1].frame, secondCaption.frame);
});

test("preview uses its budget on distinct caption styles and presets before repeating a presentation", () => {
  const timeline = { fps: 30, scenes: [{ id: "a", from: 0, start: 0, duration: 5, durationInFrames: 150, captions: true }],
    captions: { enabled: true, style: "line", items: [
      { scene: "a", start: 0, end: 1 },
      { scene: "a", start: 1, end: 2 },
      { scene: "a", start: 2, end: 3, style: "word-cards" },
      { scene: "a", start: 3, end: 4, preset: "archive-strip" },
    ] } };
  const { coverage } = previewSamples(timeline, [], { budget: 3 });
  assert.deepEqual(coverage.map(({ status }) => status), ["sampled", "budget", "sampled", "sampled"]);
});

test("opt-in gradient plates keep plate geometry and clear 4.5:1 at every stop", () => {
  for (const portrait of [false, true]) {
    for (const preset of ["documentary-bar", "clean-lower", "archive-strip"]) {
      const solid = captionPlateMetrics(1, portrait, preset);
      const { plate, solidPlate, ...graded } = captionPlateMetrics(1, portrait, preset, true);
      const { plate: _plate, ...geometry } = solid;
      assert.deepEqual(graded, geometry, preset);
      assert.equal(solid.solidPlate, undefined);
      assert.match(plate.background, /linear-gradient\(90deg.*top \/ 100% 3px no-repeat, linear-gradient\(100deg/);
      const opacity = Number(solid.plate.background.match(/([\d.]+)\)$/)[1]);
      assert.equal(solidPlate.opacity, opacity);
      const stops = [...plate.background.matchAll(/rgba\((\d+),(\d+),(\d+),([\d.]+)\)/g)].map((m) => m.slice(1).map(Number));
      assert.equal(stops.length, 3);
      const ink = (hex) => [...Buffer.from(hex.replace(/^#fff$/, "#ffffff").slice(1), "hex")];
      for (const [r, g, b, a] of stops) {
        assert.equal(a, opacity);
        const bg = [r, g, b].map((c) => c * a + 255 * (1 - a));
        for (const [color, alpha] of [[plate.color, 0.78], [solid.highlight, 0.8]]) {
          assert.ok(contrastRatio(ink(color), bg, alpha) >= 4.5, `${preset} ${color}`);
        }
      }
    }
  }
  assert.deepEqual(captionPlateMetrics(1, false, "default", true), captionPlateMetrics(1, false, "default"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { contrastIssues, contrastRatio, contrastReport, regionContrast } from "../cli/lib/review/contrast.mjs";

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

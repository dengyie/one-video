import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { psnr, regionRgb } from "../cli/lib/review/psnr.mjs";
import { frameRgb } from "../cli/lib/vision/screen.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";

const template = join(ROOT, "template");

test("template prerequisites can skip locally but are required in GitHub Actions", (t) => {
  const missing = mkdtempSync(join(tmpdir(), "ov-missing-template-"));
  const previous = process.env.GITHUB_ACTIONS;
  t.after(() => {
    rmSync(missing, { recursive: true, force: true });
    if (previous === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = previous;
  });
  delete process.env.GITHUB_ACTIONS;
  assert.equal(skipMissingTemplate(join(missing, "package"), "missing package"), "missing package");
  assert.equal(skipMissingTemplate(missing, "missing package"), false);
  process.env.GITHUB_ACTIONS = "true";
  assert.equal(skipMissingTemplate(join(missing, "package"), "missing package"), false);
});

test("render source lint catches remote dependencies and nondeterministic frame inputs", {
  skip: skipMissingTemplate(join(template, "node_modules", "@babel", "parser"), "run npm run setup to install the render parser"),
}, async () => {
  const { lintRenderSource, lintRenderTree } = await import("../template/render-lint.mjs");
  const source = `// fetch("https://example.test");
    window.fetch(path);
    globalThis["fetch"](path);
    new XMLHttpRequest();
    Math.random?.();
    Date["now"]();
    <Img src="https://example.test/a.png" />;
    const style = \`url(https://example.test/\${name})\`;
    <svg xmlns="http://www.w3.org/2000/svg" />;
    random("seed"); staticFile("image.png"); getCurrentFrame();`;
  const issues = lintRenderSource(source, "sample.tsx");
  assert.deepEqual(issues.map((s) => Number(s.split(":")[1])), [2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(lintRenderTree(join(template, "src")), []);
});

test("RGB PSNR rejects invalid buffers and distinguishes identical, near, and changed stills", () => {
  const before = Buffer.from([4, 100, 200]);
  assert.equal(psnr(before, before), Infinity);
  assert.ok(psnr(before, Buffer.from([6, 102, 202])) > 38);
  assert.ok(psnr(before, Buffer.from([4, 100, 255])) < 38);
  assert.throws(() => psnr(before, Buffer.alloc(1)), /equal/);
});

test("regional PSNR catches a small defect that passes the whole-frame threshold", () => {
  const baseline = Buffer.alloc(100 * 100 * 3, 100), changed = Buffer.from(baseline);
  changed.fill(200, (20 * 100 + 20) * 3, (20 * 100 + 22) * 3);
  assert.ok(psnr(changed, baseline) >= 38);
  assert.ok(psnr(regionRgb(changed, 100, [19, 19, 23, 22]), regionRgb(baseline, 100, [19, 19, 23, 22])) < 38);
});

test("bundled FFmpeg writes pixel-diff evidence from packed RGB", async () => {
  const { writeRegressionDiff } = await import("../template/render-regression.mjs");
  const dir = mkdtempSync(join(tmpdir(), "ov-regression-diff-"));
  try {
    const output = join(dir, "diff.png");
    const actual = Buffer.from([10, 0, 80, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    await writeRegressionDiff(join(dir, "diff.rgb"), output, actual, Buffer.alloc(12), 2, 2);
    assert.deepEqual((await frameRgb(output, { width: 2 })).rgb, Buffer.from([40, 0, 255, ...Array(9).fill(0)]));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("match-cut media keeps the same project and asset grade across a scene cut", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
}, async () => {
  const { withRegressionBrowser } = await import("../template/regression-browser.mjs");
  const dir = mkdtempSync(join(tmpdir(), "ov-match-cut-grade-"));
  try {
    const publicDir = join(dir, "public");
    mkdirSync(publicDir);
    writeFileSync(join(publicDir, "gray.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#646464"/></svg>');
    const { timeline, errors } = compileTimeline({
      config: { width: 320, height: 180, grade: { exposure: 0.5 } },
      assets: { items: [
        { id: "gray", kind: "image", file: "gray.svg", grade: { contrast: 0.2 } },
        { id: "ungraded", kind: "image", file: "gray.svg", grade: false },
      ] },
      script: { scenes: [{ id: "media" }, { id: "match" }] },
      storyboard: { scenes: [
        { id: "media", type: "media", enter: "cut", duration: 1, props: { asset: "gray", dim: 0, motion: "none" } },
        { id: "match", type: "match-cut", enter: "cut", exit: "cut", duration: 1, props: { items: [{ asset: "gray" }, { asset: "ungraded" }], every: 0.5, flash: false } },
      ] },
    });
    assert.deepEqual(errors, []);
    const props = join(dir, "timeline.json");
    writeFileSync(props, JSON.stringify(timeline));
    const frames = [15, 42, 54].map((frame) => ({ frame, file: join(dir, `${frame}.png`) }));
    await withRegressionBrowser(dir, async (browser) => {
      const job = join(dir, "job.json");
      writeFileSync(job, JSON.stringify({ entry: "src/index.ts", props, publicDir, frames, scale: 1, imageFormat: "png", browserExecutable: browser.executable }));
      execFileSync(process.execPath, [join(template, "stills.mjs"), job], { timeout: 120_000 });
      browser.check();
    });
    const centers = await Promise.all(frames.map(async ({ file }) => {
      const { rgb, w, h } = await frameRgb(file, { width: 320 });
      const offset = (Math.floor(h / 2) * w + Math.floor(w / 2)) * 3;
      return [...rgb.subarray(offset, offset + 3)];
    }));
    assert.deepEqual(centers, [[155, 155, 155], [155, 155, 155], [100, 100, 100]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Postman keyframes match the checked-in PNG baselines", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion, Chromium and Noto CJK; set ONEVIDEO_RENDER_REGRESSION=1",
}, async () => {
  const { postmanRegression } = await import("../template/render-regression.mjs");
  const report = await postmanRegression({ artifacts: process.env.ONEVIDEO_REGRESSION_ARTIFACTS });
  assert.equal(report.pass, true);
  assert.match(report.network.blocked, /onevideo-qc\.invalid/);
  assert.equal(report.results.find((r) => r.scene === "portrait").localAssetVisible, true);
});

test("the p0 documentary 9:16 recut matches its fixed keyframes and overlay spots", {
  skip: !process.env.ONEVIDEO_P0_ROOT && "requires a restored examples/p0-documentary copy (frozen inputs); set ONEVIDEO_P0_ROOT",
}, async () => {
  const { p0PortraitRegression } = await import("../template/render-regression.mjs");
  const report = await p0PortraitRegression({ root: process.env.ONEVIDEO_P0_ROOT, artifacts: process.env.ONEVIDEO_REGRESSION_ARTIFACTS });
  assert.equal(report.pass, true);
  assert.ok(report.overlays.filter((o) => o.type === "lower-third").every((o) => o.y < 0.7));
});

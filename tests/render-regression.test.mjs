import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { psnr, regionRgb } from "../cli/lib/review/psnr.mjs";
import { frameRgb } from "../cli/lib/vision/screen.mjs";
import { ffmpeg } from "../cli/lib/core/ffmpeg.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { verifyGradingF1 } from "./fixtures/grading-f1.mjs";
import { verifyBackdropScrims, verifyGradingF2 } from "./fixtures/grading-f2.mjs";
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

test("world actors outside the layer can enter the frame through a wide shot", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
}, async () => {
  const { withRegressionBrowser } = await import("../template/regression-browser.mjs");
  const dir = mkdtempSync(join(tmpdir(), "ov-actor-wide-shot-"));
  try {
    const publicDir = join(dir, "public");
    mkdirSync(publicDir);
    const { timeline, errors } = compileTimeline({
      config: { width: 320, height: 180, style: "playful-collage" },
      script: { scenes: [{ id: "wide" }] },
      storyboard: { scenes: [{
        id: "wide", type: "canvas", duration: 2, camera: { move: "static" },
        props: { items: [], floor: false }, shots: [{ at: 0, zoom: 0.75, cut: true }],
        actors: ["world", "screen"].map((space) => ({ id: space, kind: "prop", space, x: 1.1, y: space === "world" ? 0.4 : 0.6, size: 0.3, color: "#ff00ff" })),
      }] },
    });
    assert.deepEqual(errors, []);
    const props = join(dir, "timeline.json");
    const frame = join(dir, "wide.png");
    writeFileSync(props, JSON.stringify(timeline));
    await withRegressionBrowser(dir, async (browser) => {
      const job = join(dir, "job.json");
      writeFileSync(job, JSON.stringify({ entry: "src/index.ts", props, publicDir, frames: [{ frame: 20, file: frame }], scale: 1, imageFormat: "png", browserExecutable: browser.executable }));
      execFileSync(process.execPath, [join(template, "stills.mjs"), job], { timeout: 120_000 });
      browser.check();
    });
    const { rgb, w } = await frameRgb(frame, { width: 320 });
    const region = regionRgb(rgb, w, [295, 65, 318, 79]);
    let painted = 0;
    for (let i = 0; i < region.length; i += 3) {
      if (region[i] > 225 && region[i + 1] < 40 && region[i + 2] > 225) painted++;
    }
    assert.ok(painted > 30, `expected off-layer actor inside the shot; got ${painted} painted pixels`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the layer stack renders screen effects over world actors and leaves screen actors fixed", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
}, async () => {
  const { withRegressionBrowser } = await import("../template/regression-browser.mjs");
  const dir = mkdtempSync(join(tmpdir(), "ov-layer-stack-"));
  try {
    const publicDir = join(dir, "public");
    mkdirSync(publicDir);
    const { timeline, errors } = compileTimeline({
      config: { width: 320, height: 180, style: "playful-collage" },
      script: { scenes: [{ id: "layers" }] },
      storyboard: { scenes: [{
        id: "layers", type: "canvas", duration: 2, camera: { move: "static" },
        props: { items: [], floor: false }, shots: [{ at: 0, zoom: 0.75, cut: true }],
        actors: [
          { id: "world", kind: "prop", space: "world", x: 0.9, y: 0.34, size: 0.3, color: "#ff00ff" },
          { id: "screen", kind: "prop", space: "screen", x: 0.9, y: 0.7, size: 0.25, color: "#00ff00" },
        ],
        layers: { animation: { depth: 2 }, fx: { effects: [
          { id: "glow", kind: "glow", x: 0.7, y: 0.42, size: 0.34, color: "#ffff88", at: 0.5, duration: 0.6 },
        ] } },
      }] },
    });
    assert.deepEqual(errors, []);
    const props = join(dir, "timeline.json");
    writeFileSync(props, JSON.stringify(timeline));
    const frames = [12, 18].map((frame) => ({ frame, file: join(dir, `${frame}.png`) }));
    await withRegressionBrowser(dir, async (browser) => {
      const job = join(dir, "job.json");
      writeFileSync(job, JSON.stringify({ entry: "src/index.ts", props, publicDir, frames, scale: 1, imageFormat: "png", browserExecutable: browser.executable }));
      execFileSync(process.execPath, [join(template, "stills.mjs"), job], { timeout: 120_000 });
      browser.check();
    });
    const images = await Promise.all(frames.map(({ file }) => frameRgb(file, { width: 320 })));
    const pixel = (i, x, y) => [...images[i].rgb.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3)];
    const [, worldGreen] = pixel(0, 224, 70);
    const [, litGreen] = pixel(1, 224, 70);
    const [screenRed, screenGreen] = pixel(0, 288, 116);
    assert.ok(worldGreen < 45, `world prop not visible in depth-2 plane: ${pixel(0, 224, 70)}`);
    assert.ok(litGreen > worldGreen + 35, `FX should cover the prop: ${pixel(1, 224, 70)}`);
    assert.ok(screenRed < 45 && screenGreen > 210, `screen prop did not stay fixed: ${pixel(0, 288, 116)}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("layered backgrounds control the default theme backdrop", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
}, async () => {
  const { withRegressionBrowser } = await import("../template/regression-browser.mjs");
  const dir = mkdtempSync(join(tmpdir(), "ov-layer-backdrop-"));
  try {
    const publicDir = join(dir, "public");
    mkdirSync(publicDir);
    writeFileSync(join(publicDir, "photo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="red"/></svg>');
    const { timeline, errors } = compileTimeline({
      config: { width: 320, height: 180, theme: { background: "grid", colors: { bg: "#112233", bgAlt: "#aabbcc" } } },
      assets: { items: [{ id: "photo", kind: "image", file: "photo.svg", license: "generated" }] },
      script: { scenes: ["show", "legacy", "hide", "push"].map((id) => ({ id })) },
      storyboard: { scenes: ["show", "legacy", "hide", "push"].map((id) => ({
        id, type: "canvas", duration: 2, enter: id === "hide" ? "fade" : id === "push" ? "push" : "cut", props: { items: [], floor: false },
        ...(id === "show" && { camera: { move: "handheld", amount: 3 }, shots: [{ at: 0, zoom: 1 }, { at: 0.7, zoom: 2, rotate: 8, cut: true }] }),
        ...(id === "push" && { backdrop: { asset: "photo" } }),
        ...(id !== "legacy" && { layers: { background: { opacity: id === "show" ? 1 : 0 } } }),
      })) },
    });
    assert.deepEqual(errors, []);
    const props = join(dir, "timeline.json");
    writeFileSync(props, JSON.stringify(timeline));
    const [show, , hide, push] = timeline.scenes;
    const overlap = hide.from - hide.transitionIn.lead;
    const frames = [show.from + 15, hide.from + 15, overlap - 1, overlap, hide.from, push.from, push.from + 15, show.from + 30]
      .map((frame) => ({ frame, file: join(dir, `${frame}.png`) }));
    await withRegressionBrowser(dir, async (browser) => {
      const job = join(dir, "job.json");
      writeFileSync(job, JSON.stringify({ entry: "src/index.ts", props, publicDir, frames, scale: 1, imageFormat: "png", browserExecutable: browser.executable }));
      execFileSync(process.execPath, [join(template, "stills.mjs"), job], { timeout: 120_000 });
      browser.check();
    });
    const images = await Promise.all(frames.map(({ file }) => frameRgb(file, { width: 320 })));
    const [shown, hidden, before, start, mid, pushing, pushed] = images.map(({ rgb }) =>
      [...rgb.subarray((36 * 320 + 224) * 3, (36 * 320 + 224) * 3 + 3)]);
    const first = images[0].rgb, last = images.at(-1).rgb;
    const maxDelta = first.reduce((max, value, i) => Math.max(max, Math.abs(value - last[i])), 0);
    assert.ok(maxDelta <= 8, `background changed by ${maxDelta} RGB levels across a camera cut`);
    assert.ok(shown[0] > hidden[0] + 50, `theme backdrop should only appear in the visible plane: ${shown} vs ${hidden}`);
    assert.deepEqual(hidden, [17, 34, 51]);
    assert.ok(Math.abs(start[0] - before[0]) < 10, `legacy backdrop jumped at fade start: ${start} vs ${before}`);
    assert.ok(mid[0] < start[0] - 15 && mid[0] > hidden[0] + 15, `legacy backdrop should fade through the overlap: ${mid}`);
    assert.deepEqual(pushing, hidden, "a hidden photo plane must not expose theme art during a push");
    assert.deepEqual(pushed, hidden);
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

test("F1 renders the three grade tiers on media only, in decode → input space → LUT → grade → blur → dim order", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
  timeout: 240_000,
}, verifyGradingF1);

test("F2 checks F0 CPU, WebGL2, no-WebGL2 fallback and malformed tables in both cuts", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
  timeout: 240_000,
}, verifyGradingF2);

test("F2 measures U6a word box luminance on actual MediaFill backdrop frames", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
  timeout: 240_000,
}, verifyBackdropScrims);

test("3D LUT renders only the opted-in media, preserving identity and matching still and video output", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
}, async (t) => {
  const { withRegressionBrowser } = await import("../template/regression-browser.mjs");
  const { bundle } = await import("../template/node_modules/@remotion/bundler/dist/index.js");
  const { renderMedia, renderStill, selectComposition } = await import("../template/node_modules/@remotion/renderer/dist/index.js");
  const dir = mkdtempSync(join(tmpdir(), "ov-cube-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const publicDir = join(dir, "public");
  const artifacts = process.env.ONEVIDEO_G5_STILLS ?? dir;
  mkdirSync(artifacts, { recursive: true });
  mkdirSync(join(publicDir, "luts"), { recursive: true });
  mkdirSync(join(publicDir, "seq.frames"));
  const colors = [[40, 90, 160], [200, 60, 32], [52, 180, 80], [184, 184, 184]];
  const rects = colors.map(([r, g, b], i) => `<rect x="${80 * i}" width="80" height="180" fill="rgb(${r},${g},${b})"/>`).join("");
  writeFileSync(join(publicDir, "chart.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">${rects}<rect width="320" height="40" fill="red"/></svg>`);
  writeFileSync(join(publicDir, "chip.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#ff00ff"/></svg>');
  const rows = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const file = (id, fn) => {
    const file = `luts/${id}.cube`;
    writeFileSync(join(publicDir, file), `LUT_3D_SIZE 2\n${rows.map(([r, g, b]) => fn(r, g, b).join(" ")).join("\n")}`);
    return { file, license: "project-owned", source: "Generated G5 fixture" };
  };
  const identity = file("identity", (r, g, b) => [r, g, b]);
  const warm = file("warm", (r, g, b) => [0.1 + r * 0.9, g, b * 0.75]);
  const items = [
    ...[["off", false], ["identity", identity], ["on", warm]].map(([id, lut]) => ({ id, kind: "image", file: "chart.svg", lut })),
    ...[["clip", "clip.mp4"], ["seq", "seq.mp4"]].map(([id, file]) => ({ id, kind: "video", file, lut: warm })),
  ];
  const compile = (item) => {
    const { timeline, errors, warnings } = compileTimeline({
      config: { width: 320, height: 180, watermark: { logo: "chip", position: "top-right" } }, root: dir,
      assets: { items: [item, { id: "chip", kind: "image", file: "chip.svg", lut: warm }] },
      script: { scenes: [{ id: "shot" }] },
      storyboard: { scenes: [{ id: "shot", type: "footage", enter: "cut", exit: "cut", duration: 2, props: { asset: item.id, dim: 0 } }] },
    });
    assert.deepEqual(errors, []);
    if (item.id === "clip") assert.match(warnings.join("\n"), /clip.*OffthreadVideo/);
    if (item.id === "seq") assert.equal(timeline.assets.seq.frames, 1);
    return timeline;
  };
  const stills = Object.fromEntries(items.map(({ id }) => [id, join(artifacts, `g5-${id}.png`)]));
  const video = join(artifacts, "g5-video.mp4");
  const entryPoint = join(template, "src/index.ts");
  const serveUrl = await bundle({ entryPoint, publicDir });
  await withRegressionBrowser(dir, async ({ executable, check }) => {
    const frame = 48;
    const still = async (item, url = serveUrl) => {
      const opts = { serveUrl: url, inputProps: compile(item), browserExecutable: executable };
      const composition = await selectComposition({ ...opts, id: "OneVideo" });
      await renderStill({ ...opts, composition, frame, output: stills[item.id], imageFormat: "png", overwrite: true });
      return { ...opts, composition };
    };
    const [off, identity, graded, clip, sequence] = items;
    await still(off);
    await ffmpeg(["-y", "-v", "error", "-loop", "1", "-i", stills.off, "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(publicDir, "clip.mp4")]);
    await ffmpeg(["-y", "-v", "error", "-i", join(publicDir, "clip.mp4"), "-frames:v", "1", "-q:v", "2", join(publicDir, "seq.frames", "%04d.jpg")]);
    writeFileSync(join(publicDir, "seq.mp4"), "");
    const videoUrl = await bundle({ entryPoint, publicDir });
    await still(identity);
    await still(graded);
    const videoOpts = await still(clip, videoUrl);
    await still(sequence, videoUrl);
    await renderMedia({ ...videoOpts, codec: "h264", crf: 1, pixelFormat: "yuv444p", imageFormat: "png", frameRange: [frame, frame], outputLocation: video, overwrite: true, concurrency: 1 });
    check();
  });
  const pixels = Object.fromEntries(await Promise.all([...Object.entries(stills), ["video", video]].map(async ([id, file]) => [id, (await frameRgb(file, { width: 320 })).rgb])));
  assert.deepEqual(pixels.identity, pixels.off);
  const pixel = (rgb, x, y) => [...rgb.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3)];
  const close = (actual, expected, tolerance) => actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= tolerance, `${actual} ≉ ${expected} (±${tolerance})`));
  for (const [i, color] of colors.entries()) {
    const x = i * 80 + 40;
    assert.deepEqual(pixel(pixels.off, x, 90), color);
    const expected = [Math.round(25.5 + color[0] * 0.9), color[1], Math.round(color[2] * 0.75)];
    assert.deepEqual(pixel(pixels.on, x, 90), expected);
    for (const id of ["clip", "seq"]) close(pixel(pixels[id], x, 90), expected, 4);
    close(pixel(pixels.video, x, 90), pixel(pixels.clip, x, 90), 3);
  }
  const logo = [292, 11, 312, 24];
  const before = regionRgb(pixels.off, 320, logo);
  assert.ok(before.some((v, i) => i % 3 === 2 && v > 200), "expected magenta watermark over red");
  assert.deepEqual(regionRgb(pixels.on, 320, logo), before);
});

test("input color space converts only opted-in media, identically on CPU, WebGL and the no-WebGL fallback", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion and Chromium; set ONEVIDEO_RENDER_REGRESSION=1",
}, async (t) => {
  const { withRegressionBrowser } = await import("../template/regression-browser.mjs");
  const { bundle } = await import("../template/node_modules/@remotion/bundler/dist/index.js");
  const { renderStill, selectComposition } = await import("../template/node_modules/@remotion/renderer/dist/index.js");
  const dir = mkdtempSync(join(tmpdir(), "ov-colorspace-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const publicDir = join(dir, "public");
  const artifacts = process.env.ONEVIDEO_G6_STILLS ?? dir;
  mkdirSync(artifacts, { recursive: true });
  mkdirSync(join(publicDir, "luts"), { recursive: true });
  mkdirSync(join(publicDir, "seq.frames"));
  const colors = [[40, 90, 160], [200, 60, 32], [52, 180, 80], [184, 184, 184]];
  // The same chart decoded as Display P3 code values, converted on the CPU reference path.
  const p3 = [[10, 91, 165], [217, 42, 3], [0, 183, 64], [184, 184, 184]];
  const rects = colors.map(([r, g, b], i) => `<rect x="${80 * i}" width="80" height="180" fill="rgb(${r},${g},${b})"/>`).join("");
  writeFileSync(join(publicDir, "chart.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">${rects}<rect width="320" height="40" fill="red"/></svg>`);
  writeFileSync(join(publicDir, "chip.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#ff00ff"/></svg>');
  const rows = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  writeFileSync(join(publicDir, "luts", "warm.cube"), `LUT_3D_SIZE 2\n${rows.map(([r, g, b]) => [0.1 + r * 0.9, g, b * 0.75].join(" ")).join("\n")}`);
  const warm = { file: "luts/warm.cube", license: "project-owned", source: "Generated G6 fixture" };
  const compile = (item, colorBackend) => {
    const { timeline, errors } = compileTimeline({
      config: { width: 320, height: 180, watermark: { logo: "chip", position: "top-right" }, ...(colorBackend && { render: { colorBackend } }) }, root: dir,
      assets: { items: [item, { id: "chip", kind: "image", file: "chip.svg", colorSpace: "rec2020" }] },
      script: { scenes: [{ id: "shot" }] },
      storyboard: { scenes: [{ id: "shot", type: "footage", enter: "cut", exit: "cut", duration: 2, props: { asset: item.id, dim: 0 } }] },
    });
    assert.deepEqual(errors, []);
    return timeline;
  };
  const chart = (id, extra = {}) => ({ id, kind: "image", file: "chart.svg", ...extra });
  const entryPoint = join(template, "src/index.ts");
  const serveUrl = await bundle({ entryPoint, publicDir });
  const stills = {};
  const logs = {};
  await withRegressionBrowser(dir, async ({ executable, check }) => {
    const still = async (name, item, { backend, gl = "swangle", url = serveUrl } = {}) => {
      logs[name] = [];
      const opts = { serveUrl: url, inputProps: compile(item, backend), browserExecutable: executable, chromiumOptions: { gl } };
      const composition = await selectComposition({ ...opts, id: "OneVideo" });
      stills[name] = join(artifacts, `g6-${name}.png`);
      await renderStill({ ...opts, composition, frame: 48, output: stills[name], imageFormat: "png", overwrite: true,
        onBrowserLog: (log) => logs[name].push(log.text) });
    };
    await still("off", chart("off"));
    await still("off-webgl", chart("off"), { backend: "webgl" });
    await still("srgb", chart("srgb", { colorSpace: "srgb" }), { backend: "webgl" });
    await still("p3-cpu", chart("p3", { colorSpace: "display-p3" }));
    await still("p3-webgl", chart("p3", { colorSpace: "display-p3" }), { backend: "webgl" });
    await still("p3-webgl-again", chart("p3", { colorSpace: "display-p3" }), { backend: "webgl" });
    // Chromium's legacy SwiftShader GL has no WebGL2: the opted-in shader must fall back to the CPU.
    await still("p3-nowebgl", chart("p3", { colorSpace: "display-p3" }), { backend: "webgl", gl: "swiftshader" });
    await still("p3-cpu-nowebgl", chart("p3", { colorSpace: "display-p3" }), { gl: "swiftshader" });
    await still("p3-lut-cpu", chart("p3", { colorSpace: "display-p3", lut: warm }));
    await still("p3-lut-webgl", chart("p3", { colorSpace: "display-p3", lut: warm }), { backend: "webgl" });
    await ffmpeg(["-y", "-v", "error", "-loop", "1", "-i", stills.off, "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv444p", "-crf", "0", join(publicDir, "clip.mp4")]);
    await ffmpeg(["-y", "-v", "error", "-i", join(publicDir, "clip.mp4"), "-frames:v", "1", "-q:v", "1", join(publicDir, "seq.frames", "%04d.jpg")]);
    writeFileSync(join(publicDir, "seq.mp4"), "");
    const videoUrl = await bundle({ entryPoint, publicDir });
    for (const [id, file] of [["clip", "clip.mp4"], ["seq", "seq.mp4"]]) {
      for (const backend of ["cpu", "webgl"]) await still(`${id}-${backend}`, { id, kind: "video", file, colorSpace: "display-p3" }, { backend, url: videoUrl });
    }
    check();
  });
  const pixels = Object.fromEntries(await Promise.all(Object.entries(stills).map(async ([id, file]) => [id, (await frameRgb(file, { width: 320 })).rgb])));
  const pixel = (rgb, x, y) => [...rgb.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3)];
  // Whole-frame comparisons report the worst byte instead of diffing 170k-element arrays.
  const within = (a, b, tolerance, label) => {
    assert.equal(a.length, b.length, label);
    let worst = 0, at = -1;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > worst) [worst, at] = [Math.abs(a[i] - b[i]), i];
    assert.ok(worst <= tolerance, `${label}: byte ${at} differs by ${worst} (±${tolerance})`);
  };
  within(pixels["off-webgl"], pixels.off, 0, "a WebGL backend without color work leaves legacy pixels alone");
  within(pixels.srgb, pixels.off, 0, "the working space is not converted");
  within(pixels["p3-webgl-again"], pixels["p3-webgl"], 0, "WebGL output repeats byte for byte");
  within(pixels["p3-nowebgl"], pixels["p3-cpu-nowebgl"], 0, "no WebGL2 falls back to the CPU result");
  within(pixels["p3-webgl"], pixels["p3-cpu"], 1, "WebGL vs CPU");
  within(pixels["p3-lut-webgl"], pixels["p3-lut-cpu"], 1, "WebGL vs CPU with LUT");
  for (const [i, color] of colors.entries()) {
    const x = i * 80 + 40;
    assert.deepEqual(pixel(pixels.off, x, 90), color);
    for (const name of ["p3-cpu", "p3-webgl", "p3-nowebgl"]) assert.deepEqual(pixel(pixels[name], x, 90), p3[i], name);
    assert.deepEqual(pixel(pixels["p3-lut-cpu"], x, 90), [Math.round(25.5 + p3[i][0] * 0.9), p3[i][1], Math.round(p3[i][2] * 0.75)]);
    for (const id of ["clip", "seq"]) {
      within(pixel(pixels[`${id}-cpu`], x, 90), p3[i], 4, `${id} CPU`);
      within(pixel(pixels[`${id}-webgl`], x, 90), pixel(pixels[`${id}-cpu`], x, 90), 1, `${id} WebGL vs CPU`);
    }
  }
  const fallback = /\[onevideo\] media color: WebGL2 → CPU \(no WebGL2 context\)/;
  assert.ok(logs["p3-nowebgl"].some((text) => fallback.test(text)), `missing fallback log: ${logs["p3-nowebgl"].join(" | ")}`);
  for (const name of ["p3-webgl", "p3-lut-webgl", "clip-webgl", "seq-webgl", "p3-cpu", "p3-cpu-nowebgl"]) assert.ok(!logs[name].some((text) => /media color/.test(text)), `${name}: ${logs[name].join(" | ")}`);
  // The watermark (a rec2020-tagged logo asset) is UI, never media: its pixels match the legacy frame.
  const logo = [292, 11, 312, 24];
  const before = regionRgb(pixels.off, 320, logo);
  assert.ok(before.some((v, i) => i % 3 === 2 && v > 200), "expected magenta watermark over red");
  for (const name of ["p3-cpu", "p3-webgl", "p3-lut-webgl"]) assert.deepEqual(regionRgb(pixels[name], 320, logo), before, name);
  // Without GPU compositing Chromium rasterizes the UI a byte apart, so that frame is held to its own CPU twin.
  assert.deepEqual(regionRgb(pixels["p3-nowebgl"], 320, logo), regionRgb(pixels["p3-cpu-nowebgl"], 320, logo));
});

test("the p0 documentary 9:16 recut matches its fixed keyframes and overlay spots", {
  skip: !process.env.ONEVIDEO_P0_ROOT && "requires a restored examples/p0-documentary copy (frozen inputs); set ONEVIDEO_P0_ROOT",
}, async () => {
  const { p0PortraitRegression } = await import("../template/render-regression.mjs");
  const report = await p0PortraitRegression({ root: process.env.ONEVIDEO_P0_ROOT, artifacts: process.env.ONEVIDEO_REGRESSION_ARTIFACTS });
  assert.equal(report.pass, true);
  assert.ok(report.overlays.filter((o) => o.type === "lower-third").every((o) => o.y < 0.7));
});

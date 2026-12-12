import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { regionRgb } from "../../cli/lib/review/psnr.mjs";
import { compileTimeline } from "../../cli/lib/timeline/compile.mjs";
import { frameRgb } from "../../cli/lib/vision/screen.mjs";
import { createFixtures } from "./grading-f0/generate.mjs";
import { createNumberedClip, decodeBarcodeFrame, sampleBoxMeanRgb } from "./video-v0/numbered-clip.mjs";
import { ROOT } from "../helpers.mjs";

const width = 320, height = 180, fps = 24;
const clamp = (value) => Math.max(0, Math.min(255, Math.round(value)));
const rgb = (values) => `rgb(${values.join(",")})`;
const rect = (x, y, w, h, color) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${rgb(color)}"/>`;
const full = (color) => rect(0, 0, width, height, color);

export async function verifyGradingF1(t) {
  const dir = mkdtempSync(join(tmpdir(), "ov-grading-f1-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f0 = createFixtures(dir);
  const publicDir = join(dir, "public");
  const raw = [100, 80, 60], bright = [150, 120, 90], chip = [219, 32, 199];
  const image = (id, file, settings = {}) => ({ id, file, kind: "image", title: "Fixture Source", license: "project-owned", ...settings });
  const svg = (id, body, settings) => {
    const file = `${id}.svg`;
    writeFileSync(join(publicDir, file), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`);
    return image(id, file, settings);
  };
  const [clip, seq] = await Promise.all([
    createNumberedClip(publicDir, { id: "clip", frames: 24, fps }),
    createNumberedClip(publicDir, { id: "sequence", frames: 24, fps, withSeq: true }),
  ]);
  const video = ({ id, file }) => ({ id, file, kind: "video", license: "generated" });
  const cube = (file) => ({ file, license: "project-owned", source: "F1 affine depth fixture" });
  const depthLut = cube("luts/depth.cube");
  const depthRows = Array.from({ length: 8 }, (_, i) => [1, 2, 4].map((bit) => i & bit ? 0.75 : 0.55).join(" "));
  writeFileSync(join(publicDir, depthLut.file), `LUT_3D_SIZE 2\n${depthRows.join("\n")}\n`);
  const chart = f0.cases["p3-steep-cpu"].chart;
  // Bake the independently recorded input-space + LUT RGB values, then brightness and SVG fade.
  // Clipping brightness before blur distinguishes the two orders at the gray-white edge.
  const pregraded = f0.samples.chart.regions.map(({ p3SteepCpu }, i) => rect(
    80 * (i % 4), 32 * Math.floor(i / 4), 80, 32,
    p3SteepCpu.map((v) => clamp(0.75 * clamp(1.5 * v) + 0.24 * 0.25 * 255)),
  )).join("");
  const assets = [
    svg("raw", full(raw), { grade: { contrast: 0.25 } }),
    svg("asset-off", full(raw), { grade: false }),
    svg("asset-none", full(raw), { grade: { preset: "none" } }),
    svg("identity", full(raw)),
    svg("bright", full(bright), { grade: false }),
    svg("chip", full(chip), { grade: false, colorSpace: "rec2020", lut: chart.lut }),
    svg("insert", full(chip), { grade: false }),
    image("chart", "chart.svg", chart),
    svg("pregraded", pregraded, { grade: false }),
    image("depth", "depth.png", { lut: depthLut }),
    video(clip), video(seq),
  ];
  const scenes = [];
  const shot = (id, type, props, extra = {}) => scenes.push({
    id, type, props, duration: 1, enter: "cut", exit: "cut", camera: { move: "static" }, ...extra,
  });
  const media = (id, asset, grade) => shot(id, "media", { asset, grade, motion: "none", dim: 0 });
  const mixed = { contrast: 0 };
  media("static-unset", "raw");
  media("static-mixed", "raw", mixed);
  media("static-false", "raw", false);
  media("static-none", "raw", { preset: "none" });
  media("asset-false", "asset-off", mixed);
  media("asset-none", "asset-none", mixed);
  media("identity", "identity", { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, fade: 0 });
  for (const asset of [clip.id, seq.id]) {
    for (const [suffix, grade] of [["off", false], ["on", mixed]]) {
      shot(`${asset}-${suffix}`, "footage", { asset, startFrom: 0.25, dim: 0, grade });
    }
  }
  const depthGrade = { exposure: 0.25, contrast: 0 };
  shot("foreground", "footage", {
    asset: "depth", dim: 0, grade: depthGrade,
    screen: {
      asset: "insert", corners: [[0.25, 0.25], [0.75, 0.25], [0.75, 0.85], [0.25, 0.85]],
      blend: "normal", occlude: { matte: { mode: "near", threshold: 0.5, soft: 0.03 } },
    },
  });
  shot("parallax", "parallax", { asset: "depth", move: "truck-left", amount: 1, dim: 0, grade: depthGrade });
  for (const dim of [0, 0.55]) for (const blur of [0, 24]) {
    const backdrop = { motion: "none", dim, blur };
    const text = { title: "Order" };
    for (const [variant, asset, grade] of [
      ["on", "chart", { contrast: 0, fade: 0.25 }],
      ["ref", "pregraded", undefined],
      ...(!dim && !blur ? [["false", "chart", false], ["none", "chart", { preset: "none" }]] : []),
    ]) shot(`order-${dim}-${blur}-${variant}`, "title", text, { backdrop: { ...backdrop, asset, grade } });
  }
  for (const [type, props] of [
    ["bar-compare", { items: [{ label: "Bar", value: 12, color: "#30c0a0" }] }],
    ["stat-cards", { cards: [{ label: "Card", value: 12, color: "#30c0a0" }] }],
  ]) {
    for (const [suffix, asset, grade] of [["on", "raw", mixed], ["ref", "bright", undefined]]) {
      shot(`${type}-${suffix}`, type, props, {
        backdrop: { asset, grade, motion: "none", dim: 0.25 },
        header: { title: "Header", subtitle: "Subtitle" },
        overlays: [{ type: "stamp", text: "Overlay", color: "#6633cc", x: 0.75, y: 0.25, t: 0, end: 1 }],
      });
    }
  }
  const { timeline, errors } = compileTimeline({
    config: { width, height, fps, grade: { exposure: 0.5, contrast: 0.2 }, watermark: { logo: "chip", position: "top-right" } },
    root: dir, assets: { items: assets }, storyboard: { scenes }, script: { scenes: scenes.map(({ id }) => ({ id })) },
    timings: { scenes: Object.fromEntries(scenes.filter(({ header }) => header).map(({ id }) => [
      id, { file: null, duration: 0, lines: [{ text: "Caption text", start: 0, end: 1 }] },
    ])) },
  });
  assert.deepEqual(errors, []);
  assert.equal(timeline.assets.clip.seq, undefined);
  assert.equal(timeline.assets.sequence.frames, 24);
  assert.equal(timeline.captions.items.length, 4);
  const { withRegressionBrowser } = await import("../../template/regression-browser.mjs");
  const { bundle } = await import("../../template/node_modules/@remotion/bundler/dist/index.js");
  const { openBrowser, renderStill, selectComposition } = await import("../../template/node_modules/@remotion/renderer/dist/index.js");
  const serveUrl = await bundle({ entryPoint: join(ROOT, "template/src/index.ts"), publicDir });
  const frames = {};
  await withRegressionBrowser(dir, async ({ executable, check }) => {
    const browser = await openBrowser("chrome", { browserExecutable: executable });
    try {
      const opts = { serveUrl, puppeteerInstance: browser };
      const composition = await selectComposition({ ...opts, inputProps: timeline, id: "OneVideo" });
      const still = async (id, scene, inputProps) => {
        const output = join(dir, `${id}.png`);
        const local = /^(clip|sequence)-/.test(scene.id) ? 6 : 18;
        await renderStill({ ...opts, composition: { ...composition, props: inputProps }, inputProps, frame: scene.from + local, output, imageFormat: "png" });
        frames[id] = (await frameRgb(output, { width })).rgb;
      };
      for (const scene of timeline.scenes) {
        const match = /^(bar-compare|stat-cards)-(on|ref)$/.exec(scene.id);
        if (!match) {
          await still(scene.id, scene, { ...timeline, watermark: null });
        } else {
          const on = timeline.scenes.find(({ id }) => id === `${match[1]}-on`);
          const uiTimeline = { ...timeline, scenes: timeline.scenes.map((s) => s === on ? { ...s, backdrop: scene.backdrop } : s) };
          await still(scene.id, on, uiTimeline);
        }
      }
      const identity = timeline.scenes.find(({ id }) => id === "identity");
      const { grade: _project, ...unconfigured } = { ...timeline, watermark: null };
      const { grade: _scene, ...props } = identity.props;
      unconfigured.scenes = timeline.scenes.map((s) => s === identity ? { ...s, props } : s);
      await still("unconfigured", identity, unconfigured);
    } finally { await browser.close({ silent: false }); }
    check();
  });

  const mean = (id, roi) => sampleBoxMeanRgb(frames[id], width, roi);
  const close = (actual, expected, tolerance, label) => {
    assert.ok(actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance), `${label}: ${actual} ≉ ${expected} (±${tolerance})`);
  };
  const center = [140, 65, 180, 85]; // Above MediaFill's lower gradient, with no UI.
  await t.test("static and identity", () => {
    assert.deepEqual(mean("static-unset", center), [156, 118, 81]);
    assert.deepEqual(mean("static-mixed", center), bright);
    assert.deepEqual(mean("unconfigured", center), raw);
    for (const id of ["static-false", "static-none", "asset-false", "asset-none", "identity"]) {
      assert.ok(frames[id].equals(frames.unconfigured), `${id} must be pixel-identical to unset`);
    }
  });
  await t.test("source seek and grade", () => {
    for (const id of [clip.id, seq.id]) {
      for (const variant of ["on", "off"]) assert.equal(decodeBarcodeFrame(frames[`${id}-${variant}`], width, height), 13, id);
      const roi = [138, 94, 150, 100];
      close(mean(`${id}-on`, roi), mean(`${id}-off`, roi).map((v) => clamp(v * 1.5)), 2, id);
    }
  });
  await t.test("depth color and matte", () => {
    const depthRgb = (color, y) => color.map((v) => clamp(clamp(1.25 * clamp(255 * 0.55 + 0.2 * v)) *
      (1 - 0.35 * Math.max(0, (y / height - 0.55) / 0.45))));
    const near = [145, 107, 175, 115];
    assert.deepEqual(mean("foreground", [145, 83, 175, 87]), chip, "far matte must leave the insert visible");
    close(mean("foreground", near), depthRgb([32, 220, 64], 111), 2, "near matte redraw above the insert");
    close(mean("foreground", [54, 58, 65, 66]), depthRgb([16, 16, 16], 62), 1, "base footage outside the insert");
    close(mean("parallax", near), depthRgb([32, 220, 64], 111), 2, "parallax near");
    close(mean("parallax", [145, 94, 175, 97]), depthRgb([28, 40, 68], 95.5), 1, "parallax far");
  });

  await t.test("backdrop order and clears", () => {
    const blurredEdge = [242, 14, 244, 18]; // To the left of x=244.8 after 6% overscan.
    for (const dim of [0, 0.55]) for (const blur of [0, 24]) {
      const edge = blur ? blurredEdge : [237, 14, 239, 18];
      for (const roi of [edge, ...f0.samples.chart.regions.slice(0, 8).map(({ roi }) => roi)]) {
        const id = `order-${dim}-${blur}`;
        close(mean(`${id}-on`, roi), mean(`${id}-ref`, roi), 2, `${id} at ${roi}`);
      }
    }
    const blurred = mean("order-0-24-on", blurredEdge)[0];
    assert.ok(blurred > 40 && blurred < 120, "blur blends graded gray and white");
    assert.ok(mean("order-0.55-24-on", blurredEdge)[0] < blurred * 0.75, "dim darkens the blurred result");
    assert.ok(frames["order-0-0-false"].equals(frames["order-0-0-none"]), "backdrop clears match");
    assert.ok(!frames["order-0-0-false"].equals(frames["order-0-0-on"]), "clearing the CSS grade must change the rendered chart");
    assert.deepEqual(mean("order-0-0-none", f0.samples.chart.regions[5].roi), f0.samples.chart.regions[5].p3SteepCpu,
      "clearing grade leaves input conversion and LUT enabled");
  });
  await t.test("transparent and opaque UI pixels", () => {
    for (const type of ["bar-compare", "stat-cards"]) {
      // Matching composited backdrops make the comparison valid for anti-aliased and transparent UI.
      assert.ok(frames[`${type}-on`].equals(frames[`${type}-ref`]), `${type} and chrome must be byte-identical`);
      const watermark = regionRgb(frames[`${type}-on`], width, [288, 7, 315, 32]);
      assert.ok(watermark.some((v, i) => i % 3 === 0 && v > 180 && watermark[i + 1] < 60 && watermark[i + 2] > 160), "watermark logo is present");
    }
  });
}

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { readWav, writeWav } from "../cli/lib/audio/wav.mjs";
import { contrastRatio, regionContrast } from "../cli/lib/review/contrast.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { runQc, qcSampleStep } from "../cli/lib/vision/qc.mjs";
import { frameRgb } from "../cli/lib/vision/screen.mjs";
import { viewAt } from "../shared/camera.mjs";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";

const template = join(ROOT, "template");
const evidence = process.env.ONEVIDEO_X3_EVIDENCE;
const full = { grain: 0.32, vignette: 0.38, leak: 0.25 };
const { grain, ...cheap } = full;
const zero = { grain: 0, vignette: 0, leak: 0 };
const fps = 30;
const sample = 30;
const label = "PLATE 07 / 16 mm";
const voice = "cue.wav";
const sfx = "x3-tick";
const caption = "Archive reference.";
const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`;
const rect = (x, y, w, h, color) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`;

function sceneInput(aspect, width, height) {
  const u = Math.min(width, height) / 1080;
  return {
    config: {
      aspect, width, height, fps, theme: { background: "plain", colors: { bg: "#18191b", muted: "#f0e2a0" } },
      captions: { enabled: true, style: "line" },
      watermark: { text: "ARCHIVE", style: "text" },
    },
    script: { scenes: [{ id: "plate", narration: caption }] },
    storyboard: { scenes: [{
      id: "plate", type: "canvas", duration: 2, hold: 0, enter: "cut", exit: "cut", camera: { move: "static" },
      backdrop: { asset: "dark", dim: 0, motion: "none", grade: { exposure: 0.08 } },
      shots: [{ at: 0, x: 0.5, y: 0.5, zoom: 1.3 }],
      props: { floor: false, items: [
        { id: "edge", type: "image", asset: "edge", x: width / u / 2, y: height / u / 2, w: 260, h: 180, settled: true },
        { id: "label", type: "text", text: label, color: "#cbc4a8", size: 17,
          x: width / u * 0.25, y: height / u * 0.32, w: 190, h: 42, settled: true },
      ] },
      overlays: [
        { type: "lower-third", text: "Film scan", x: 0.17, y: 0.67, at: 0, sfx: { sound: sfx, volume: 0.15 } },
        { type: "word", text: "A", x: 0.74, y: 0.42, at: 0, duration: 2, size: 44 },
      ],
    }] },
    timings: { scenes: { plate: { duration: 2, file: voice, lines: [{ text: caption, start: 0.1, end: 1.9 }] } } },
    assets: { items: ["dark", "edge"].map((id) => ({ id, kind: "image", file: `${id}.svg`, license: "generated" })) },
  };
}

function compile(input, config = input.config) {
  const { timeline, errors } = compileTimeline({ ...input, config });
  assert.deepEqual(errors, []);
  return timeline;
}

test("X3 resolves project → theme → null without merging or changing the rest of the v1 timeline", () => {
  const input = sceneInput("16:9", 960, 540);
  const off = compile(input);
  const theme = { ...input.config.theme, look: full };
  const overrides = [undefined, null, {}, zero, { grain: 0.1 }];
  for (const [i, look] of overrides.entries()) {
    const actual = compile(input, { ...input.config, theme, look });
    assert.deepEqual(actual, { ...off, theme: { ...off.theme, look: full }, look: i < 2 ? full : look });
  }
  assert.equal(off.version, 1);
  assert.equal(off.look, null);
  assert.ok(!("effects" in off));
  assert.ok(off.scenes[0].backdrop.grade);
  assert.ok(off.captions.items.length);
  assert.ok(off.narration.length);
  assert.equal(off.sfx[0].sound, sfx);
});

function pixels(img, box) {
  const [l, t, r, b] = box;
  const out = [];
  for (let y = Math.floor(t * img.h); y < Math.floor(b * img.h); y++) {
    for (let x = Math.floor(l * img.w); x < Math.floor(r * img.w); x++) out.push((y * img.w + x) * 3);
  }
  return out;
}
const rgbAt = (img, i) => [...img.rgb.subarray(i, i + 3)];
const gray = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const distance = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const quantile = (values, q) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * q)];
const patch = [0.06, 0.17, 0.14, 0.24];
const watermark = [0.66, 0.01, 0.99, 0.065];

test("X3 renders deterministic grain, real motion blur and protected overlay layering", {
  skip: skipMissingTemplate(join(template, "node_modules/@remotion/renderer"), "requires Remotion and Chromium"),
  timeout: evidence ? 480_000 : 120_000,
}, async (t) => {
  const dir = evidence ? resolve(evidence) : mkdtempSync(join(tmpdir(), "ov-effects-x3-"));
  if (!evidence) t.after(() => rmSync(dir, { recursive: true, force: true }));
  const publicDir = join(dir, "public");
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(join(publicDir, "edge.svg"), svg(260, 180, rect(0, 0, 130, 180, "#343434") + rect(130, 0, 130, 180, "#e6e6e6")));
  writeFileSync(join(publicDir, "dark.svg"), svg(1080, 1080, rect(0, 0, 1080, 1080, "#191c20") + rect(0, 232, 1080, 74, "#25292e") + rect(0, 307, 1080, 85, "#33383f")));
  const sampleRate = 48000;
  writeWav(join(publicDir, voice), { sampleRate, channels: 1,
    samples: Int16Array.from({ length: sampleRate * 2 }, (_, i) => Math.round(10000 * Math.sin(i * 2 * Math.PI * 440 / sampleRate))) });
  writeWav(join(publicDir, "sfx", `${sfx}.wav`), { sampleRate, channels: 1,
    samples: Int16Array.from({ length: 4800 }, (_, i) => Math.round(4000 * (1 - i / 4800) * Math.sin(i * 2 * Math.PI * 660 / sampleRate))) });

  const { bundle } = await import("../template/node_modules/@remotion/bundler/dist/index.js");
  const { openBrowser, renderMedia, renderStill, selectComposition } = await import("../template/node_modules/@remotion/renderer/dist/index.js");
  const serveUrl = await bundle({ entryPoint: join(template, "src/index.ts"), publicDir });
  const puppeteerInstance = await openBrowser("chrome");
  const dims = evidence ? [[1920, 1080], [1080, 1920]] : [[960, 540]];
  const stats = [];
  try {
    for (const [width, height] of dims) {
      const aspect = width > height ? "16:9" : "9:16";
      const prefix = `${width}x${height}`;
      const input = sceneInput(aspect, width, height);
      const baseline = compile(input);
      const look = (look) => compile(input, { ...input.config, look });
      const movingInput = structuredClone(input);
      movingInput.storyboard.scenes[0].shots = [
        { at: 0, x: 0.42, y: 0.5, zoom: 1.3 },
        { at: 0.75, x: 0.58, y: 0.5, zoom: 1.3, ease: 0.5 },
      ];
      const moving = compile(movingInput);
      assert.deepEqual(viewAt(moving.scenes[0].shots, sample / fps), viewAt(baseline.scenes[0].shots, sample / fps));
      assert.notDeepEqual(viewAt(moving.scenes[0].shots, (sample - 1) / fps), viewAt(moving.scenes[0].shots, sample / fps));

      const load = async (inputProps) => {
        const opts = { inputProps, serveUrl, puppeteerInstance };
        return { ...opts, composition: await selectComposition({ ...opts, id: "OneVideo" }) };
      };
      async function still(opts, tag, frame = sample, scale = 1, collect = true) {
        const file = join(dir, `${prefix}-${tag}-f${frame}.png`);
        const probes = new Map();
        let regions;
        await renderStill({ ...opts, output: file, frame, scale, imageFormat: "png", overwrite: true, onBrowserLog: ({ text }) => {
          if (text.startsWith("ONEVIDEO_PROBE ")) {
            const probe = JSON.parse(text.slice("ONEVIDEO_PROBE ".length));
            probes.set(probe.scene, probe);
          }
          if (text.startsWith("ONEVIDEO_CONTRAST ")) {
            const rec = JSON.parse(text.slice("ONEVIDEO_CONTRAST ".length));
            if (rec.frame === frame) regions = rec.regions;
          }
        } });
        return { file, probes: [...probes.values()], regions, ...(collect && await frameRgb(file, { width: width * scale })) };
      }
      const measure = (timeline) => load({ ...timeline, probe: true, contrastProbe: "measure" });
      const offProps = await measure(baseline);
      const off = await still(offProps, "off");
      const on = await still(await measure(look(full)), "on");
      assert.ok((await still(await measure(look(zero)), "zero")).rgb.equals(off.rgb));
      assert.ok(!on.rgb.equals(off.rgb));
      assert.ok(off.probes.some(({ overlays }) => overlays.length), "probe should report an actual scene overlay");
      assert.deepEqual(on.probes, off.probes);
      assert.deepEqual(on.regions, off.regions);
      const cap = off.regions.find(({ kind }) => kind === "caption");
      assert.ok(cap);
      assert.ok(pixels(off, cap.box).some((i) => distance(rgbAt(off, i), cap.color) === 0 && distance(rgbAt(on, i), cap.color) === 0),
        "solid caption ink above the look must retain its color");

      // Recover each glyph pixel's coverage from red; check the same ink and coverage over both backgrounds.
      const offUnder = await still(await load({ ...baseline, watermark: null }), "off-no-mark");
      const onUnder = await still(await load({ ...look(full), watermark: null }), "on-no-mark");
      const target = [240, 226, 160];
      const coverage = (i) => (off.rgb[i] - offUnder.rgb[i]) / (target[0] - offUnder.rgb[i]);
      const marks = pixels(off, watermark).filter((i) => coverage(i) > 0.15);
      assert.ok(marks.length > 4, "watermark has measurable glyph pixels");
      for (const i of marks) {
        const composite = (under) => rgbAt(under, i).map((v, k) => v + (target[k] - v) * coverage(i));
        assert.ok(distance(rgbAt(off, i), composite(offUnder)) <= 3);
        assert.ok(distance(rgbAt(on, i), composite(onUnder)) <= 3, "watermark ink is not tinted");
      }

      const grainProps = await load(look({ grain }));
      const seedA = await still(grainProps, "grain", sample);
      const seedB = await still(grainProps, "grain", sample + 2);
      const held = await still(grainProps, "grain", sample + 1);
      const replay = await still(await load(look({ grain })), "grain-replay", sample);
      assert.ok(seedA.rgb.equals(held.rgb) && seedA.rgb.equals(replay.rgb), "same held seed, including an out-of-order revisit");
      assert.ok((await still(offProps, "off", sample + 2)).rgb.equals(off.rgb), "underlying scene is unchanged across seed samples");
      assert.ok(!seedA.rgb.equals(seedB.rgb), "next sampled seed generates a distinct texture");
      assert.ok(!seedA.rgb.equals(off.rgb), "grain alone produces visible pixels");

      const motion = await still(await measure(moving), "moving");
      const edge = [0.47, 0.48, 0.53, 0.52];
      const midtones = (img) => pixels(img, edge).filter((i) => gray(rgbAt(img, i)) > 75 && gray(rgbAt(img, i)) < 207).length;
      assert.ok(midtones(motion) > midtones(off) + 4, "same camera pose with travel softens the edge");

      if (!evidence) continue;
      const variants = { off: baseline, on: look(full), cheap: look(cheap), moving, "moving-on": { ...moving, look: full } };
      let textCore;
      for (const [variant, timeline] of Object.entries(variants)) {
        const preview = await measure(timeline);
        const background = await load({ ...timeline, contrastProbe: "background" });
        const rows = [];
        const start = performance.now();
        for (const frame of [18, sample, 48]) {
          const image = await still(preview, `${variant}-preview`, frame, 0.5, false);
          const bg = await still(background, `${variant}-bg`, frame, 0.5, false);
          rows.push({ frame, image, bg });
        }
        const previewSeconds = (performance.now() - start) / 1000;
        const contrast = [];
        for (const { frame, image, bg } of rows) {
          const plate = await frameRgb(bg.file, { width: width / 2 });
          const text = image.regions.find((r) => r.text === label);
          assert.ok(text && !text.large, "a real small text region is measured");
          const row = { frame, smallText: regionContrast(plate, text).ratio,
            caption: regionContrast(plate, image.regions.find(({ kind }) => kind === "caption")).ratio };
          if (frame === sample) {
            const picture = await frameRgb(image.file, { width: width / 2 });
            if (variant === "off") textCore = pixels(picture, text.box).filter((i) => distance(rgbAt(picture, i), text.color) <= 8);
            if (textCore.length) row.renderedInkP10 = quantile(textCore.map((i) => contrastRatio(rgbAt(picture, i), rgbAt(plate, i))), 0.1);
            const lumas = pixels(plate, patch).map((i) => gray(rgbAt(plate, i)));
            row.dark = [0.1, 0.5, 0.9].map((q) => quantile(lumas, q));
          }
          contrast.push(row);
        }

        const outputLocation = join(dir, `${prefix}-${variant}.mp4`);
        const step = qcSampleStep(fps);
        const render = await load({ ...timeline, qcBounds: { id: variant, start: 0, step } });
        const samples = [];
        const exportStart = performance.now();
        await renderMedia({ ...render, outputLocation, codec: "h264", audioCodec: "aac", audioBitrate: "192k", overwrite: true,
          crf: 18, imageFormat: "jpeg", jpegQuality: 90, concurrency: 2,
          onArtifact: ({ frame, content }) => {
            samples[frame / step] = JSON.parse(Buffer.from(content).toString("utf8"));
          },
        });
        const exportSeconds = (performance.now() - exportStart) / 1000;
        assert.ok(samples.some((boxes) => boxes.length > 0), `final export retained overlay bounds: ${JSON.stringify(samples)}`);
        const qc = await runQc({ video: outputLocation, timeline, outDir: join(dir, `qc-${prefix}-${variant}`), bounds: { samples, step },
          readVoice: (src) => readWav(join(publicDir, src)) });
        assert.notEqual(qc.verdict, "fail", JSON.stringify(qc.checks));
        assert.ok(contrast.every((row) => row.smallText >= 4.5), JSON.stringify(contrast));
        writeFileSync(join(dir, `${prefix}-${variant}-qc.json`), JSON.stringify(qc, null, 2));
        stats.push({ aspect, variant, previewSeconds, exportSeconds, contrast,
          qc: qc.checks.filter(({ id }) => ["black-frames", "frozen-segments", "static-ratio"].includes(id)) });
      }
    }
    if (evidence) writeFileSync(join(dir, "measurements.json"), JSON.stringify(stats, null, 2));
  } finally {
    await puppeteerInstance.close({ silent: true });
  }
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { regionContrast } from "../../cli/lib/review/contrast.mjs";
import { compileTimeline } from "../../cli/lib/timeline/compile.mjs";
import { frameRgb } from "../../cli/lib/vision/screen.mjs";
import { hexLuminance, scrimForLuminance, wordBackgroundLuminance, wordBox } from "../../cli/lib/vision/subject.mjs";
import { colorSpaceTransform } from "../../shared/colorspace.mjs";
import { sampleBoxMeanRgb } from "./video-v0/numbered-clip.mjs";
import { createFixtures } from "./grading-f0/generate.mjs";
import { ROOT } from "../helpers.mjs";

const hash = (rgb) => createHash("sha256").update(rgb).digest("hex");
const fallbackLog = "[onevideo] media color: WebGL2 → CPU (no WebGL2 context)";
const cuts = { "16:9": [320, 180], "9:16": [1080, 1920] };
const delta = (reference, actual) => {
  assert.equal(reference.length, actual.length);
  let max = 0, changed = 0;
  for (let i = 0; i < reference.length; i++) {
    const d = Math.abs(reference[i] - actual[i]);
    max = Math.max(max, d);
    changed += Number(d !== 0);
  }
  return { max, changed };
};

export async function verifyGradingF2(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-grading-f2-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = process.env.ONEVIDEO_F2_STILLS ?? root;
  mkdirSync(artifacts, { recursive: true });
  const frozen = createFixtures(root);
  const { cases, samples } = frozen;
  const publicDir = join(root, "public");
  const read = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
  assert.deepEqual(frozen, JSON.parse(readFileSync(new URL("./grading-f0/manifest.json", import.meta.url))));
  const input = { root, script: read("plan/script.json"), storyboard: read("plan/storyboard.json"), timings: read("plan/timings.json") };
  const compile = ({ chart, render } = {}, sizes = {}) => compileTimeline({
    ...input, config: { ...read("onevideo.json"), ...sizes, ...(render && { render }) },
    assets: { items: frozen.assets.map((asset) => asset.id === "chart" ? { ...asset, ...chart } : asset) },
  });
  const diagnostics = {};
  writeFileSync(join(publicDir, "luts", "truncated.cube"), "LUT_3D_SIZE 2\n0 0 0\n");
  writeFileSync(join(publicDir, "luts", "malformed.cube"), "LUT_3D_SIZE 2\n0 NaN 0\n");
  for (const [id, error] of Object.entries({
    truncated: "expected exactly 8 RGB rows, got 1",
    malformed: "line 2: expected an RGB triple or supported 3D .cube header",
    missing: "file missing",
  })) {
    const chart = { ...cases["p3-steep-cpu"].chart, lut: { ...cases.steep.chart.lut, file: `luts/${id}.cube` } };
    const { timeline, errors } = compile({ chart });
    assert.deepEqual(errors, [`asset "chart": LUT public/luts/${id}.cube: ${error}`]);
    assert.equal(timeline.assets.chart.lut, undefined, "no substitute table");
    diagnostics[id] = errors[0];
  }

  const { withRegressionBrowser } = await import("../../template/regression-browser.mjs");
  const { bundle } = await import("../../template/node_modules/@remotion/bundler/dist/index.js");
  const { openBrowser, renderStill, selectComposition } = await import("../../template/node_modules/@remotion/renderer/dist/index.js");
  const serveUrl = await bundle({ entryPoint: join(ROOT, "template/src/index.ts"), publicDir });
  const run = async (executable, gl, visit) => {
    const browser = await openBrowser("chrome", { browserExecutable: executable, chromiumOptions: { gl } });
    try {
      const opts = { serveUrl, puppeteerInstance: browser };
      const { value: { gpu } } = await browser.connection.send("SystemInfo.getInfo");
      const still = async (name, inputProps, frame) => {
        const messages = [];
        const output = join(artifacts, `${name}.png`);
        const composition = await selectComposition({ ...opts, inputProps, id: "OneVideo" });
        const memory = async () => {
          const { value: { processInfo } } = await browser.connection.send("SystemInfo.getProcessInfo");
          return processInfo.reduce((sum, { id }) => {
            try {
              return sum + Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync(`/proc/${id}/status`, "utf8"))?.[1] ?? 0);
            } catch (error) {
              if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
              return sum;
            }
          }, 0);
        };
        const measureBrowser = Boolean(process.env.ONEVIDEO_F2_STILLS) && process.platform === "linux";
        let browserPeak = 0;
        let timer, pending;
        const sample = () => {
          if (!pending) pending = memory().then((rss) => { browserPeak = Math.max(browserPeak, rss); });
        };
        if (measureBrowser) {
          browserPeak = await memory();
          timer = setInterval(() => {
            if (pending) return;
            sample();
            pending.then(() => { pending = undefined; }, () => clearInterval(timer));
          }, 50);
        }
        const start = performance.now();
        const before = process.memoryUsage.rss();
        try {
          await renderStill({ ...opts, composition, inputProps, frame, output, imageFormat: "png", overwrite: true,
            onBrowserLog: ({ text }) => { if (text.includes("[onevideo] media color:")) messages.push(text); } });
        } finally { clearInterval(timer); }
        const ms = Math.round(performance.now() - start);
        const nodeRssMiB = [before, process.memoryUsage.rss()].map((rss) => Math.round(rss / 2 ** 20));
        await pending;
        if (measureBrowser) browserPeak = Math.max(browserPeak, await memory());
        const { rgb } = await frameRgb(output, { width: inputProps.width });
        return { rgb, evidence: { ms, nodeRssMiB, ...(measureBrowser && { browserPeakRssMiB: Math.round(browserPeak / 1024) }),
          sha256: hash(rgb), messages } };
      };
      return await visit(still, gpu.auxAttributes.glRenderer);
    } finally { await browser.close({ silent: false }); }
  };
  const evidence = { diagnostics, renderer: {}, cuts: {} };
  await withRegressionBrowser(root, async ({ executable, browserVersion, check }) => {
    evidence.browser = browserVersion;
    const timelines = {};
    const p3 = { chart: { colorSpace: "display-p3" } };
    const modes = {
      unconfigured: cases.unconfigured,
      "identity-cpu": cases.identity,
      "identity-webgl": { ...cases.identity, render: { colorBackend: "webgl" } },
      "p3-cpu": p3,
      "p3-webgl": { ...p3, render: { colorBackend: "webgl" } },
      cpu: { chart: cases["p3-steep-cpu"].chart },
      webgl: cases["p3-steep-webgl"],
      fallback: cases["p3-steep-webgl"],
    };
    for (const [aspect, [width, height]] of Object.entries(cuts)) {
      evidence.cuts[aspect] = { frames: {} };
      timelines[aspect] = {};
      for (const [name, spec] of Object.entries(modes)) {
        const { timeline, errors } = compile(spec, { aspect, width, height });
        assert.deepEqual(errors, []);
        assert.equal(timeline.version, 1);
        assert.equal(timeline.colorBackend, spec.render?.colorBackend);
        timelines[aspect][name] = timeline;
      }
    }
    const pixels = {};
    for (const [gl, names] of [["swangle", Object.keys(modes).filter((name) => name !== "fallback")], ["swiftshader", ["fallback", "cpu"]]]) {
      await run(executable, gl, async (still, renderer) => {
        evidence.renderer[gl] = renderer;
        for (const [aspect, variants] of Object.entries(timelines)) {
          const cut = evidence.cuts[aspect];
          const store = pixels[aspect] ??= {};
          for (const mode of names) {
            const label = gl === "swiftshader" && mode === "cpu" ? "cpu-no-webgl" : mode;
            const shotIds = label === "unconfigured" ? Object.keys(samples) : ["chart"];
            for (const id of shotIds) {
              const name = `${label}-${id}`;
              const repeats = ["cpu", "webgl", "fallback"].includes(label) && id === "chart" ? 2 : 1;
              for (let n = 0; n < repeats; n++) {
                const key = `${name}${n ? "-again" : ""}`;
                const result = await still(`f2-${aspect.replace(":", "x")}-${key}`, variants[mode], samples[id].frame);
                store[key] = result.rgb;
                cut.frames[key] = result.evidence;
                assert.deepEqual(result.evidence.messages, label === "fallback" && id === "chart" ? [fallbackLog] : []);
              }
            }
          }
        }
      });
    }
    for (const [aspect, p] of Object.entries(pixels)) {
      for (const name of ["cpu", "webgl", "fallback"]) assert.ok(p[`${name}-chart`].equals(p[`${name}-chart-again`]), `${aspect} ${name} repeat`);
      for (const mode of ["identity-cpu", "identity-webgl"]) {
        assert.ok(p[`${mode}-chart`].equals(p["unconfigured-chart"]), `${aspect} ${mode} identity`);
      }
      const { unconfigured, ...variants } = timelines[aspect];
      for (const { assets, scenes } of Object.values(variants)) {
        for (const id of ["archive", "depth"]) {
          assert.deepEqual(assets[id], unconfigured.assets[id]);
          assert.deepEqual(scenes.find((scene) => scene.id === id), unconfigured.scenes.find((scene) => scene.id === id));
        }
      }
      assert.ok(p["fallback-chart"].equals(p["cpu-no-webgl-chart"]), "fallback includes both matrix and LUT");
      assert.ok(!p["cpu-chart"].equals(p["p3-cpu-chart"]), "fixture must detect a skipped LUT");
      const cut = evidence.cuts[aspect];
      cut.p3Delta = delta(p["p3-cpu-chart"], p["p3-webgl-chart"]);
      cut.p3SteepDelta = delta(p["cpu-chart"], p["webgl-chart"]);
      assert.ok(cut.p3Delta.max <= 1, JSON.stringify(cut.p3Delta));
      const { width, height } = timelines[aspect].cpu;
      const scale = Math.min(width / 320, height / 180);
      const origin = [(width - 320 * scale) / 2, (height - 180 * scale) / 2];
      cut.patches = [];
      for (const { id, roi, off, p3SteepCpu } of samples.chart.regions) {
        const box = roi.map((v, i) => Math.round(v * scale + origin[i % 2]));
        const mean = (key) => sampleBoxMeanRgb(p[key], width, box);
        const p3Ref = Uint8ClampedArray.of(...off, 255);
        colorSpaceTransform("display-p3")(p3Ref);
        const gpuP3 = mean("p3-webgl-chart"), gpuLut = mean("webgl-chart");
        assert.deepEqual(mean("unconfigured-chart"), off, `${aspect} ${id} unconfigured`);
        assert.deepEqual(mean("p3-cpu-chart"), [...p3Ref.slice(0, 3)]);
        assert.deepEqual(mean("cpu-chart"), p3SteepCpu, `${aspect} ${id} CPU frozen reference`);
        assert.deepEqual(mean("fallback-chart"), p3SteepCpu, `${aspect} ${id} fallback frozen reference`);
        // The LUT's slope is 0 or 2; the final rounding budget is ±1 at the observed matrix code.
        gpuLut.forEach((code, i) => assert.ok(Math.abs(code - Math.max(0, 2 * gpuP3[i] - 255)) <= 1, `${aspect} ${id} channel ${i}`));
        cut.patches.push({ id, roi: box, p3Cpu: [...p3Ref.slice(0, 3)], p3Webgl: gpuP3, steepCpu: p3SteepCpu, steepWebgl: gpuLut });
      }
      // At edges, allow the same slope × matrix rounding plus final LUT rounding.
      assert.ok(cut.p3SteepDelta.max <= 3, JSON.stringify(cut.p3SteepDelta));
    }
    if (process.env.ONEVIDEO_F2_F0_HANDOFF) {
      const path = process.env.ONEVIDEO_F2_F0_HANDOFF;
      const bytes = readFileSync(path);
      evidence.f0HandoffSha256 = hash(bytes);
      for (const cut of JSON.parse(bytes).cuts) {
        const [width, height] = cuts[cut.aspect];
        assert.deepEqual([cut.width, cut.height], [width, height]);
        for (const [id, { frame }] of Object.entries(samples)) {
          const { file, sha256 } = cut.frames.find((f) => f.scene === id && f.frame === frame);
          const png = join(dirname(path), file);
          assert.equal(hash(readFileSync(png)), sha256);
          const { rgb } = await frameRgb(png, { width });
          (evidence.cuts[cut.aspect].handoffDelta ??= {})[id] = delta(rgb, pixels[cut.aspect][`unconfigured-${id}`]);
        }
      }
    }
    check();
  });
  writeFileSync(join(artifacts, "f2-backends.json"), JSON.stringify(evidence, null, 2) + "\n");
}

export async function verifyBackdropScrims(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-grading-f2-scrim-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = process.env.ONEVIDEO_F2_STILLS ?? root;
  mkdirSync(artifacts, { recursive: true });
  const publicDir = join(root, "public");
  const { cases } = createFixtures(root);
  const makePlate = (id, row, withRgb) => {
    const rects = `<rect width="320" height="180" fill="rgb(${row[31]},${row[31]},${row[31]})"/>` +
      row.map((v, x) => v === row[31] ? "" : `<rect x="${x * 10}" width="10" height="180" fill="rgb(${v},${v},${v})"/>`).join("");
    writeFileSync(join(publicDir, `${id}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">${rects}</svg>`);
    const samples = Array.from({ length: 18 }, () => row).flat();
    writeFileSync(join(publicDir, `${id}.luma.json`), JSON.stringify({
      w: 32, h: 18, frames: [Buffer.from(samples).toString("base64")],
      ...(withRgb && { rgbFrames: [Buffer.from(samples.flatMap((v) => [v, v, v])).toString("base64")] }),
    }));
  };
  const neutral = Array(32).fill(242);
  makePlate("legacy", neutral, false);
  makePlate("rgb", neutral, true);
  makePlate("edge", neutral.map((v, x) => x < 12 ? 16 : v), false);
  const ids = ["legacy", "rgb", "edge"];
  const assets = { items: ids.map((id) => ({ id, kind: "image", file: `${id}.svg`, license: "generated",
    ...(id === "rgb" && { lut: cases.steep.chart.lut }),
  })).concat({ id: "legacy-lut", kind: "image", file: "legacy.svg", license: "generated", lut: cases.steep.chart.lut }) };

  const { withRegressionBrowser } = await import("../../template/regression-browser.mjs");
  const { bundle } = await import("../../template/node_modules/@remotion/bundler/dist/index.js");
  const { openBrowser, renderStill, selectComposition } = await import("../../template/node_modules/@remotion/renderer/dist/index.js");
  const serveUrl = await bundle({ entryPoint: join(ROOT, "template/src/index.ts"), publicDir });
  const results = [];
  await withRegressionBrowser(root, async ({ executable, check }) => {
    const browser = await openBrowser("chrome", { browserExecutable: executable });
    try {
      const opts = { serveUrl, puppeteerInstance: browser };
      for (const [aspect, [width, height]] of Object.entries({ "16:9": [640, 360], "9:16": [360, 640] })) {
        const cases = ["legacy", "rgb", "legacy-lut"].flatMap((asset) => [undefined, 0.38, 0].map((dim) => ({ asset, dim })));
        cases.push({ asset: "edge", dim: 0, motion: "out" });
        const evidence = cases.map(({ asset, dim, motion }) => ({
          id: `${asset}-${dim ?? "default"}`, asset, dim, motion: motion ?? "none",
        }));
        const fps = 30, frameAt = 9;
        const scenes = evidence.map(({ id, asset, dim, motion }) => ({
          id, type: "title", duration: 1, enter: "cut", exit: "cut", props: { title: "" },
          backdrop: { asset, motion, ...(dim !== undefined && { dim }) },
          overlays: (asset === "edge" ? [0.5] : [0.15, 0.5, 0.85]).map((y) => ({
            type: "word", text: "88", color: "#ffffff", at: 0, duration: 0.9, size: 216, y,
            ...(asset === "edge" && { x: aspect === "16:9" ? 0.375 : 0.105 }),
          })),
        }));
        const { timeline, errors } = compileTimeline({
          root, config: { aspect, width, height, fps }, assets, storyboard: { scenes },
          script: { scenes: scenes.map(({ id }) => ({ id })) },
        });
        assert.deepEqual(errors, []);
        const composition = await selectComposition({ ...opts, inputProps: timeline, id: "OneVideo" });
        const still = async (scene, variant, overlays) => {
          const output = join(artifacts, `f2-scrim-${aspect.replace(":", "x")}-${scene.id}-${variant}.png`);
          const inputProps = { ...timeline, scenes: timeline.scenes.map((s) => s === scene ? { ...s, overlays } : s) };
          await renderStill({ ...opts, composition: { ...composition, props: inputProps }, inputProps, frame: scene.from + frameAt, output, imageFormat: "png", overwrite: true });
          return await frameRgb(output, { width });
        };
        for (const scene of timeline.scenes) {
          const plate = await still(scene, "plate", []);
          const words = await still(scene, "words", scene.overlays);
          assert.ok(!words.rgb.equals(plate.rgb), `${scene.id}: word pixels not rendered`);
          for (const o of scene.overlays) {
            const box = wordBox(o, width, height).map((v) => Math.max(0, Math.min(1, v)));
            const predicted = wordBackgroundLuminance(root, scene, timeline.assets, fps, frameAt / fps, timeline.grade, box, width, height);
            let sum = 0, n = 0, ink = 0;
            const [left, top, right, bottom] = box.map((v, i) => v * (i % 2 === 0 ? width : height));
            for (let y = Math.floor(top); y < Math.ceil(bottom); y++) {
              for (let x = Math.floor(left); x < Math.ceil(right); x++) {
                const i = (y * width + x) * 3;
                const area = (Math.min(x + 1, right) - Math.max(x, left)) * (Math.min(y + 1, bottom) - Math.max(y, top));
                sum += hexLuminance(plate.rgb.subarray(i, i + 3).toString("hex")) * area;
                n += area;
                if (words.rgb[i] >= 250 && words.rgb[i] > plate.rgb[i] + 5) ink++;
              }
            }
            assert.ok(ink > 8, `${aspect} ${scene.id}: sampled box must contain real word pixels at y=${o.y}`);
            const observed = sum / n;
            const sampledScrim = scrimForLuminance(1, observed);
            const contrast = regionContrast({ ...plate, w: width, h: height }, { box, color: [255, 255, 255], alpha: 1, large: true });
            let staticEstimate;
            if (scene.backdrop.asset === "edge") {
              const staticScene = { ...scene, backdrop: { ...scene.backdrop, motion: "none" } };
              const luminance = wordBackgroundLuminance(root, staticScene, timeline.assets, fps, frameAt / fps, timeline.grade, box, width, height);
              const scrim = scrimForLuminance(1, luminance);
              staticEstimate = { luminance, scrim };
              assert.ok(Math.abs(luminance - observed) > 0.008, `${aspect}: fixture must detect ignoring backdrop motion`);
              if (process.env.ONEVIDEO_F2_STILLS) await still(scene, "static-estimate", [{ ...o, scrim }]);
            }
            results.push({ aspect, scene: scene.id, dim: scene.backdrop.dim, y: o.y, box, ink, predicted, observed,
              compiledScrim: o.scrim ?? 0, sampledScrim, contrast, ...(staticEstimate && { staticEstimate }) });
          }
        }
      }
      check();
    } finally { await browser.close({ silent: false }); }
  });
  writeFileSync(join(artifacts, "f2-scrims.json"), JSON.stringify(results, null, 2) + "\n");
  for (const result of results) {
    assert.ok(Math.abs(result.predicted - result.observed) <= 0.008, JSON.stringify(result));
    assert.ok(Math.abs(result.compiledScrim - result.sampledScrim) <= 0.03, JSON.stringify(result));
  }
}

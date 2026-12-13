import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { runQc, runs, sampleGrayFrames } from "../cli/lib/vision/qc.mjs";
import { frameRgb } from "../cli/lib/vision/screen.mjs";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";

const template = join(ROOT, "template");
const width = 320, height = 180, fps = 30;
const red = [255, 0, 0], blue = [0, 0, 255], green = [0, 255, 0];
const rect = (x, y, w, h, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
const plate = (fill) => rect(0, 0, width, height, fill);
const backdrop = (asset) => ({ asset, dim: 0, motion: "none" });
const title = (id, extra) => ({ id, type: "title", duration: 2, props: { title: "" }, camera: { move: "static" }, ...extra });
const canvas = (id, asset, extra) => ({
  ...title(id), type: "canvas", props: { floor: false, items: [{ id: "subject", type: "image", asset, x: 960, y: 540, w: 360, h: 360, settled: true }] },
  ...extra,
});
const between = (timeline, id) => {
  const { from, transitionIn: { frames, lead } } = timeline.scenes.find((s) => s.id === id);
  return { cut: from, start: from - lead, end: from - lead + frames };
};
const pixel = (rgb, x, y = 0) => [...rgb.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)];
const same = (a, b) => a.every((v, i) => v === b[i]);
const boxFor = (rgb, color) => {
  const xs = [], ys = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!pixel(rgb, x, y).every((v, i) => Math.abs(v - color[i]) < 35)) continue;
    xs.push(x);
    ys.push(y);
  }
  assert.ok(xs.length, `missing color key ${color}`);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const spanX = ([x0, , x1]) => x1 - x0 + 1;

test("X1 renders the transition contracts with real Remotion frames", {
  skip: skipMissingTemplate(join(template, "node_modules/@remotion/renderer"), "requires Remotion and Chromium"),
  timeout: 240_000,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-effects-x1-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const publicDir = join(dir, "public");
  mkdirSync(publicDir);
  const assets = { items: [] };
  for (const [id, body] of Object.entries({
    red: plate("red"), blue: plate("blue"), hole: rect(0, 0, 306, height, "blue"),
    bright: plate("#eeeeee"), light: plate("#cccccc"), dark: plate("#181818"),
    marker: plate("#ff00ff"),
    "marked-bg": plate("#404040") + rect(115, 122, 17, 18, "#00ffff"),
    stripe: plate("#000") + rect(160, 0, 160, height, "#fff"),
  })) {
    const file = `${id}.svg`;
    writeFileSync(join(publicDir, file), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`);
    assets.items.push({ id, kind: "image", file, license: "generated" });
  }
  const compile = (scenes, bg = "#00ff00") => {
    const { timeline, errors } = compileTimeline({
      root: dir, assets, config: { width, height, fps, theme: { background: "plain", colors: { bg, bgAlt: bg } } },
      script: { scenes: scenes.map(({ id }) => ({ id })) }, storyboard: { scenes },
    });
    assert.deepEqual(errors, []);
    return timeline;
  };
  const { bundle } = await import("../template/node_modules/@remotion/bundler/dist/index.js");
  const { openBrowser, renderMedia, renderStill, selectComposition } = await import("../template/node_modules/@remotion/renderer/dist/index.js");
  const serveUrl = await bundle({ entryPoint: join(template, "src/index.ts"), publicDir });
  const puppeteerInstance = await openBrowser("chrome");
  try {
    let n = 0;
    const load = async (timeline, measureContrast = false) => {
      const opts = { serveUrl, puppeteerInstance, inputProps: { ...timeline, probe: true, ...(measureContrast && { contrastProbe: "measure" }) } };
      const composition = await selectComposition({ ...opts, id: "OneVideo" });
      return {
        opts: { ...opts, composition },
        async still(frame) {
          const file = join(dir, `frame-${n++}.png`);
          const probes = new Map();
          let regions = [];
          await renderStill({ ...opts, composition, frame, output: file, imageFormat: "png", onBrowserLog: ({ text }) => {
            const prefix = "ONEVIDEO_PROBE ";
            const contrast = "ONEVIDEO_CONTRAST ";
            if (text.startsWith(contrast)) regions = JSON.parse(text.slice(contrast.length)).regions;
            if (!text.startsWith(prefix)) return;
            const probe = JSON.parse(text.slice(prefix.length));
            probes.set(probe.scene, probe);
          } });
          return { ...await frameRgb(file, { width }), probes, regions };
        },
      };
    };

    await t.test("short opening and closing remain independent; wipe fills the common frame window", async () => {
      const timeline = compile([
        title("opening", { duration: 0.5, backdrop: backdrop("red") }),
        title("hole", { enter: { type: "wipe", easing: "linear" }, backdrop: backdrop("hole") }),
        title("red", { enter: "cut", duration: 0.6, backdrop: backdrop("red") }),
        title("blue", { enter: { type: "wipe", easing: "linear" }, backdrop: backdrop("blue") }),
      ]);
      const { still } = await load(timeline);
      const opening = between(timeline, "hole");
      assert.deepEqual(opening, { start: 12, cut: 15, end: 18 });
      assert.deepEqual(pixel((await still(0)).rgb, 0), green);
      const start = (await still(opening.start)).rgb;
      const together = (await still(opening.start + 1)).rgb;
      assert.ok(pixel(together, 20)[0] > pixel(start, 20)[0], "opening fade keeps running");
      assert.deepEqual(pixel(together, 280), blue);
      assert.deepEqual(pixel(together, 319), green, "outgoing mask is applied even through the incoming plate's hole");

      const wipe = between(timeline, "blue");
      assert.equal(wipe.end - wipe.start, 7);
      for (const frame of [wipe.start - 1, ...Array.from({ length: 7 }, (_, i) => wipe.start + i), wipe.end]) {
        const rgb = (await still(frame)).rgb;
        const p = Math.max(0, Math.min(1, (frame - wipe.start) / 7));
        const edge = width - Math.round(p * width);
        for (let x = 0; x < width; x++) {
          const color = pixel(rgb, x);
          assert.deepEqual(color, x < edge ? red : blue, `wipe coverage at frame ${frame}, x=${x}`);
        }
      }
      assert.ok((await still(timeline.totalFrames - 1)).rgb.every((v) => v === 0), "closing fade reaches black");
    });

    await t.test("a drill separates foreground and backdrop without moving the header; explicit through does not", async () => {
      const scene = (id) => canvas(id, "marker", { backdrop: backdrop("marked-bg"), header: { title: id }, enter: "cut" });
      const archive = { type: "lower-third", text: "NASA", subtitle: "AS11", at: 0.1, x: 0.08, y: 0.65 };
      const timeline = compile([
        { ...scene("split layers"), overlays: [archive] },
        { ...scene("target one"), enter: undefined, transitionIntent: "evidence-drill" },
        { ...scene("legacy layers"), overlays: [archive] },
        { ...scene("target two"), enter: { type: "through", focus: [0.5, 0] }, exit: "cut" },
      ]);
      const { still } = await load(timeline, true);
      for (const [outgoing, incoming, split] of [["split layers", "target one", true], ["legacy layers", "target two", false]]) {
        const { start } = between(timeline, incoming);
        const { transitionIn } = timeline.scenes.find(({ id }) => id === incoming);
        assert.equal(transitionIn.type, "through");
        assert.equal(transitionIn.intent, split ? "evidence-drill" : undefined);
        const pre = await still(start);
        const during = await still(start + 9);
        const mask = (rgb, color) => spanX(boxFor(rgb, color));
        const [front, back] = [[255, 0, 255], [0, 255, 255]].map((key) => mask(during.rgb, key) / mask(pre.rgb, key));
        assert.ok(front > 1.1 && back > 1, `measured layer growth: ${front}, ${back}`);
        const header = (sample) => sample.probes.get(outgoing).texts.find(({ text }) => text === outgoing).box;
        const label = (sample) => sample.regions.find(({ text }) => text === archive.subtitle);
        assert.ok(label(pre));
        if (split) {
          assert.ok(front > back + 0.08, `foreground ${front} should outpace the background ${back}`);
          assert.deepEqual(header(during), header(pre));
          assert.deepEqual(label(during), label(pre), "the archive label stays in screen space during the drill");
          const center = await still(between(timeline, incoming).cut);
          assert.deepEqual(label(center), label(pre), "the archive label remains present during the dissolve");
        } else {
          assert.ok(Math.abs(front - back) < 0.13, `legacy layers move together: ${front}, ${back}`);
          assert.notDeepEqual(header(during), header(pre));
          assert.notDeepEqual(label(during), label(pre), "explicit through still moves the label with the shot");
        }
      }
      assert.deepEqual(pixel((await still(timeline.totalFrames - 1)).rgb, 0), [64, 64, 64], "explicit closing cut retains picture");
    });

    await t.test("shot and scene cuts stay sharp between moving frames and replace the backdrop", async () => {
      const view = { zoom: 1.5, x: 0.5, y: 0.5 };
      const shot = (id, color, shots, extra) => canvas(id, "stripe", {
        duration: 1, enter: "cut", backdrop: backdrop(color), shots, ...extra,
      });
      const timeline = compile([
        shot("sharp reference", "red", [{ at: 0, ...view }]),
        shot("move", "red", [{ at: 0, ...view, x: 0.4 },
          { at: 0.5, ...view, cut: true }, { at: 0.5, ...view, x: 0.65, ease: 0.08 }]),
        shot("scene cut", "blue", [{ at: 0, ...view }], { exit: "cut" }),
      ]);
      const { still } = await load(timeline);
      const reference = (await still(15)).rgb;
      const jump = timeline.scenes[1].from + 15;
      assert.ok((await still(jump)).rgb.equals(reference), "intra-scene cut is pixel-identical to the unblurred pose");
      const gray = (rgb) => Array.from({ length: width }, (_, x) => pixel(rgb, x, 90))
        .filter(([r, g, b]) => r === g && g === b && r > 5 && r < 250).length;
      const motion = (await still(jump + 1)).rgb;
      assert.ok(gray(motion) > gray(reference) + 4, "adjacent genuine movement renders the blur");
      const cut = timeline.scenes[2].from;
      assert.deepEqual(pixel((await still(cut - 1)).rgb, 160, 15), red);
      const after = (await still(cut)).rgb;
      assert.deepEqual(pixel(after, 0), blue);
      assert.ok(after.equals((await still(cut + 1)).rgb), "scene cut matches the settled shot");
      assert.equal(gray(after), gray(reference));
      assert.equal(Array.from({ length: width }, (_, x) => pixel(after, x, 90)).some((c) => same(c, red)), false);
    });

    await t.test("dip fades the whole picture and only measured over-threshold darkness hits the gate", async () => {
      const timeline = compile([
        title("transparent-a", { enter: "cut" }),
        title("transparent-b", { transitionIntent: "time-jump" }),
        title("opaque-a", { enter: "cut", backdrop: backdrop("bright") }),
        title("opaque-b", { transitionIntent: "time-jump", backdrop: backdrop("light") }),
        title("dark-a", { enter: "cut", duration: 4.25, backdrop: backdrop("dark") }),
        title("dark-b", { enter: { type: "dip", duration: 2 }, duration: 4.25, backdrop: backdrop("dark"), exit: "cut" }),
      ], "#eeeeee");
      const { still, opts } = await load(timeline);
      for (const [id, last] of [["transparent-b", 238], ["opaque-b", 204]]) {
        const { start, cut, end } = between(timeline, id);
        const luma = async (frame) => pixel((await still(frame)).rgb, 0)[0];
        assert.equal(await luma(start - 1), 238);
        assert.equal(await luma(start), 238);
        assert.ok((await luma(start + 5)) > 80 && (await luma(start + 5)) < 180);
        assert.equal(await luma(cut), 0);
        assert.ok((await luma(cut + 5)) > 50 && (await luma(cut + 5)) < last);
        assert.ok(Math.abs((await luma(end - 1)) - last) < 4);
        assert.equal(await luma(end), last);
      }
      const video = join(dir, "dip.mp4");
      await renderMedia({ ...opts, codec: "h264", imageFormat: "png", concurrency: 2, outputLocation: video });
      const decoded = await sampleGrayFrames(video, 1);
      const dark = runs(decoded.map((pixels) => pixels.reduce((a, b) => a + b, 0) / pixels.length < 10), 1);
      const dips = ["transparent-b", "opaque-b", "dark-b"].map((id) => between(timeline, id));
      assert.equal(dark.length, dips.length);
      for (const [i, [from, to]] of dark.entries()) {
        assert.ok(dips[i].start <= from && from <= dips[i].cut && dips[i].cut < to && to <= dips[i].end);
      }
      const durations = dark.map(([from, to]) => (to - from) / fps);
      t.diagnostic(`decoded black ranges: ${JSON.stringify(dark)} frames; durations at ${fps} fps: ${durations.join(", ")} s`);
      assert.ok(durations[0] < 0.6 && durations[1] < 0.6 && durations[2] > 0.6);
      const bounds = { step: 1, samples: Array.from({ length: decoded.length }, () => []) };
      const report = await runQc({ video, timeline, outDir: join(dir, "qc"), bounds });
      assert.equal(report.checks.find(({ id }) => id === "black-frames").status, "fail");
      const [from, to] = dark[2];
      assert.deepEqual(report.visual.blackAudit, [{ from, to, confirmed: true, expected: "dip" }], "neither normal dip flags QC");
      assert.deepEqual(report.visual.findings.filter(({ id }) => id === "black-frames").map(({ from, to }) => [from, to, (to - from) / fps]),
        [[from, to, durations[2]]]);
    });
  } finally {
    await puppeteerInstance.close({ silent: true });
  }
});

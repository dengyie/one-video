import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { fileSha256 } from "../../../cli/lib/core/content-hash.mjs";
import { run, TEMPLATE_DIR } from "../../../cli/lib/core/ffmpeg.mjs";
import { styleDef, writeJson } from "../../../cli/lib/core/project.mjs";
import { mergeTheme } from "../../../cli/lib/timeline/compile.mjs";
import { boundaryTransition } from "../../../cli/lib/timeline/transitions.mjs";
import { frameRgb } from "../../../cli/lib/vision/screen.mjs";
import { captionBand } from "../../../shared/camera.mjs";
import { encodeRgbPng } from "../video-v0/numbered-clip.mjs";

const version = 1;
const width = 320, height = 180, fps = 30;
const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const BASELINES = "tests/fixtures/video-v0/baselines.json";
const P0 = "examples/p0-documentary";
const SAMPLE_LABELS = ["before", "first", "mid", "last", "after"];
// Pure RGB8 keys; a pixel belongs to a layer when every channel is within the tolerance.
const COLORS = { letterbox: [20, 17, 13], ground: [28, 40, 68], green: [32, 220, 64], orange: [250, 140, 20], magenta: [220, 40, 200], cyan: [20, 200, 230], gray: [110, 110, 110] };
const TOLERANCE = 40;
const CHAPTER_TRANSITION = { type: "wipe", direction: "left", duration: 0.7, easing: "ease-out" };

const square = (box, color, size = 90) => ({ size: [size, size], ground: "ground", boxes: [[box, color]] });
const IMAGES = {
  "subject-a": square([30, 30, 60, 60], "green"),
  "subject-b": square([20, 50, 50, 80], "orange"),
  overview: square([58, 14, 74, 30], "green"),
  detail: square([10, 10, 80, 80], "orange"),
  "backdrop-a": { size: [160, 90], ground: "gray", boxes: [[[0, 0, 160, 14], "magenta"], [[0, 76, 160, 90], "magenta"]] },
  "overview-backdrop": { size: [160, 90], ground: "gray", boxes: [[[0, 0, 160, 14], "magenta"], [[0, 76, 160, 90], "magenta"]] },
  "backdrop-b": { size: [160, 90], ground: "gray", boxes: [[[0, 0, 160, 14], "cyan"], [[0, 76, 160, 90], "cyan"]] },
};
// A canvas scene's through focus comes from its backdrop's depth map: mark where the overview
// subject ([58,14,74,30] of the 720 u square item centred in the 16:9 first screen) sits over it.
const DEPTH = { "overview-backdrop": [89, 24, 99, 35] };

// Contained media letterboxes on the theme background (MediaFill), which is the layer behind it.
const media = (id, asset, duration, extra = {}) => ({
  id, type: "media", duration, header: { title: id },
  props: { asset, fit: "contain", portraitFit: "contain", motion: "none", dim: 0 }, ...extra,
});
const device = (id, asset, extra = {}) => ({
  id, type: "device", duration: 1.5, header: { title: id }, backdrop: { asset: "backdrop-a", dim: 0, motion: "none" }, props: { device: "browser", screens: [{ asset }] }, ...extra,
});
const world = (id, item, extra = {}, props = {}, backdrop = "backdrop-a") => ({
  id, type: "canvas", duration: 1.5, header: { title: id }, backdrop: { asset: backdrop, dim: 0, motion: "none" },
  props: { floor: false, items: [{ type: "image", w: 360, h: 360, y: 540, ...item }], ...props }, ...extra,
});
const SCENES = [
  media("short-a", "subject-a", 1, { enter: "cut" }),
  media("short-b", "subject-b", 0.5),
  device("device-a", "subject-a", { enter: "cut" }),
  device("device-b", "subject-b"),
  world("world-a", { id: "a", asset: "subject-a", x: 640 }, { enter: "cut" }),
  world("world-b", { id: "b", asset: "subject-b", x: 1280 }, {}, { inherit: true }),
  world("overview", { id: "overview", asset: "overview", x: 960, w: 720, h: 720 }, { duration: 2, enter: "cut" }, { path: [{ at: 0, focus: "overview" }] }, "overview-backdrop"),
  world("detail", { id: "detail", asset: "detail", x: 960, w: 900, h: 900 }, { duration: 2, transitionIntent: "evidence-drill" }, { path: [{ at: 0, focus: "detail" }] }),
  media("lead-in", "subject-a", 2, { enter: "cut" }),
  { id: "chapter-two", type: "chapter", duration: 2, chapter: "回到地球", backdrop: { asset: "backdrop-b", dim: 0, motion: "none" },
    props: { index: 2, title: "回到地球" } },
];
// Each boundary names the layers that carry the visual foreground and background on each side.
const BOUNDARIES = [
  { group: "short-scene", from: "short-a", to: "short-b", expect: { type: "fade", frames: 6, lead: 3 },
    layers: { foreground: { out: "green", in: "orange" }, background: { out: "letterbox", in: "letterbox" } } },
  { group: "same-device", from: "device-a", to: "device-b", expect: { type: "cut", frames: 0, lead: 0 },
    layers: { foreground: { out: "green", in: "orange" }, background: { out: "magenta", in: "magenta" } } },
  { group: "inherited-world", from: "world-a", to: "world-b", expect: { type: "fade", frames: 15, lead: 7 },
    layers: { foreground: { out: "green", in: "green" }, background: { out: "magenta", in: "magenta" } } },
  { group: "evidence-drill", from: "overview", to: "detail", expect: { type: "through", frames: 24, lead: 12, intent: "evidence-drill", focus: true },
    layers: { foreground: { out: "green", in: "orange" }, background: { out: "magenta", in: "magenta" } } },
  { group: "chapter-change", from: "lead-in", to: "chapter-two", expect: { type: "wipe", frames: 21, lead: 10 },
    layers: { foreground: { out: "green", in: null }, background: { out: "letterbox", in: "cyan" } } },
];
const P0_GROUPS = { "opening>launch": "hard-cut", "launch>bootprint": "fade", "bootprint>chapter": "chapter-change", "chapter>dates": "fade" };

function imageRgb({ size: [w, h], ground, boxes }) {
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const hit = boxes.findLast(([[x0, y0, x1, y1]]) => x >= x0 && x < x1 && y >= y0 && y < y1);
    rgb.set(COLORS[hit ? hit[1] : ground], (y * w + x) * 3);
  }
  return rgb;
}

function chunk(type, data) {
  const head = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  head.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, crc]);
}

// 8-bit gray depth map (white = near), the format the depth readers decode.
function depthPng([w, h], [x0, y0, x1, y1]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = y0; y < y1; y++) raw.fill(255, y * (w + 1) + 1 + x0, y * (w + 1) + 1 + x1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// The five frames around a boundary window [from - lead, from - lead + frames): a cut has no window,
// so its first, mid and last frames are the cut frame itself.
export function boundaryFrames(from, frames, lead) {
  const first = from - lead;
  const last = frames ? first + frames - 1 : from;
  return { before: first - 1, first, mid: from, last, after: last + 1 };
}

function p0Reference() {
  const baselines = JSON.parse(readFileSync(join(REPO, BASELINES), "utf8")).p0;
  const config = JSON.parse(readFileSync(join(REPO, P0, "onevideo.json"), "utf8"));
  const storyboard = JSON.parse(readFileSync(join(REPO, P0, "plan/storyboard.json"), "utf8"));
  const theme = mergeTheme(styleDef(config.style), config.theme);
  const authored = new Map(storyboard.scenes.map((scene) => [scene.id, scene]));
  let consecutiveFades = 0;
  const boundaries = [];
  baselines.sceneCuts.forEach((cut, i) => {
    if (!i) return;
    const prev = { ...authored.get(baselines.sceneCuts[i - 1].scene), durationInFrames: baselines.sceneCuts[i - 1].durationInFrames };
    const next = { ...authored.get(cut.scene), durationInFrames: cut.durationInFrames };
    const b = boundaryTransition(prev, next, theme, baselines.fps, { chapterTurn: Boolean(next.chapter), consecutiveFades });
    consecutiveFades = b.type === "fade" ? consecutiveFades + 1 : 0;
    if (b.type !== cut.transitionIn) throw new Error(`P0 ${cut.scene}: expected ${cut.transitionIn}, derived ${b.type}`);
    const key = `${prev.id}>${next.id}`;
    boundaries.push({ group: P0_GROUPS[key], from: prev.id, to: next.id, cutFrame: cut.from,
      transition: { type: b.type, frames: b.frames, lead: b.lead }, frames: boundaryFrames(cut.from, b.frames, b.lead) });
  });
  const hardCut = baselines.hardCuts.find(({ scene }) => scene === "launch");
  if (boundaries[0].frames.before !== hardCut.leftFrame || boundaries[0].frames.first !== hardCut.rightFrame) throw new Error("P0 hard cut drifted");
  return {
    project: baselines.project, fps: baselines.fps, totalFrames: baselines.totalFrames,
    baselines: { file: BASELINES, sha256: fileSha256(join(REPO, BASELINES)) },
    sourceFiles: ["onevideo.json", "plan/storyboard.json"].map((file) => ({ file: `${P0}/${file}`, sha256: baselines.sourceFiles[file] })),
    boundaries,
  };
}

export function createFixtures(root) {
  mkdirSync(join(root, "plan"), { recursive: true });
  mkdirSync(join(root, "public"), { recursive: true });
  const files = {};
  for (const [id, image] of Object.entries(IMAGES)) files[`public/${id}.png`] = encodeRgbPng(imageRgb(image), ...image.size);
  for (const [id, box] of Object.entries(DEPTH)) files[`public/${id}.depth.png`] = depthPng(IMAGES[id].size, box);
  for (const [file, data] of Object.entries(files)) writeFileSync(join(root, file), data);
  const bg = styleDef("paper-documentary").colors.bg.match(/[0-9a-f]{2}/gi).map((h) => parseInt(h, 16));
  if (bg.join() !== COLORS.letterbox.join()) throw new Error("letterbox key differs from the paper-documentary background");
  const config = { name: "effects-x0", title: "Effects X0", pipeline: "data-explainer", aspect: "16:9", width, height, fps,
    style: "paper-documentary", theme: { chapterTransition: CHAPTER_TRANSITION } };
  const assets = Object.keys(IMAGES).map((id) => ({ id, kind: "image", file: `${id}.png`, license: "generated", source: "X0 fixture generator" }));
  const ids = SCENES.map(({ id }) => id);
  const plan = {
    "onevideo.json": config,
    "plan/assets.json": { items: assets },
    "plan/script.json": { title: config.title, scenes: ids.map((id) => ({ id })) },
    "plan/storyboard.json": { scenes: SCENES },
    "plan/timings.json": { sampleRate: 24000, scenes: Object.fromEntries(ids.map((id) => [id, { file: null, duration: 0, lines: [] }])) },
  };
  for (const [file, data] of Object.entries(plan)) writeJson(join(root, file), data);
  const manifest = {
    version, timelineVersion: 1, handoffVersion: 1, fps,
    convention: "Frames are global timeline indices. A transition window is [from - lead, from - lead + frames); before/after are the frames just outside it, mid is the nominal cut frame. Boxes are [x0,y0,x1,y1] frame fractions.",
    colors: COLORS, tolerance: TOLERANCE, images: IMAGES, depth: DEPTH,
    safeZones: {
      frame: [0.02, 0.02, 0.98, 0.98],
      caption: { "16:9": captionBand(undefined, 0, false), "9:16": captionBand(undefined, 0, true) },
    },
    boundaries: BOUNDARIES,
    p0: p0Reference(),
    inputs: Object.keys({ ...files, ...plan }).sort().map((file) => ({ file, sha256: fileSha256(join(root, file)) })),
  };
  writeJson(join(root, "effects-x0-inputs.json"), manifest);
  return manifest;
}

const round = (v) => Math.round(v * 1000) / 1000;

export function measureLayer(rgb, w, h, color) {
  const [r, g, b] = COLORS[color];
  let count = 0, sx = 0, sy = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    if (Math.abs(rgb[i] - r) > TOLERANCE || Math.abs(rgb[i + 1] - g) > TOLERANCE || Math.abs(rgb[i + 2] - b) > TOLERANCE) continue;
    count++; sx += x + 0.5; sy += y + 0.5;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  if (!count) return { color, coverage: 0 };
  return { color, coverage: round(count / (w * h)), box: [round(x0 / w), round(y0 / h), round(x1 / w), round(y1 / h)], center: [round(sx / count / w), round(sy / count / h)] };
}

const inside = ([x0, y0, x1, y1], [a0, b0, a1, b1]) => x0 >= a0 && y0 >= b0 && x1 <= a1 && y1 <= b1;
const meets = ([x0, y0, x1, y1], [a0, b0, a1, b1]) => x0 < a1 && a0 < x1 && y0 < b1 && b0 < y1;

function verifyHash(root, { file, sha256 }) {
  if (fileSha256(join(root, file)) !== sha256) throw new Error(`SHA-256 mismatch: ${file}`);
}

export function boundaryWindow(timeline, spec) {
  const i = timeline.scenes.findIndex(({ id }) => id === spec.to);
  const prev = timeline.scenes[i - 1], next = timeline.scenes[i];
  if (prev?.id !== spec.from) throw new Error(`Expected ${spec.from} before ${spec.to}`);
  const t = next.transitionIn;
  const actual = { type: t.type, frames: t.frames, lead: t.lead, ...(t.intent && { intent: t.intent }), ...(t.focus && { focus: true }) };
  if (JSON.stringify(actual) !== JSON.stringify(spec.expect)) throw new Error(`${timeline.aspect} ${spec.group}: expected ${JSON.stringify(spec.expect)}, got ${JSON.stringify(actual)}`);
  return { cutFrame: next.from, transition: { ...actual, direction: t.direction, ...(t.easing && { easing: t.easing }), ...(t.focus && { focus: t.focus }) },
    frames: boundaryFrames(next.from, t.frames, t.lead) };
}

export async function recordHandoff(root, file) {
  const inputPath = join(root, "effects-x0-inputs.json");
  const inputsSha256 = fileSha256(inputPath);
  if (inputsSha256 !== fileSha256(new URL("./manifest.json", import.meta.url))) throw new Error("X0 inputs differ from the frozen manifest");
  const inputs = JSON.parse(readFileSync(inputPath, "utf8"));
  for (const entry of inputs.inputs) verifyHash(root, entry);
  const dir = dirname(file);
  const sha256 = fileSha256(file);
  const handoff = JSON.parse(readFileSync(file, "utf8"));
  if (handoff.version !== inputs.handoffVersion || handoff.cuts.map(({ aspect }) => aspect).join(",") !== "16:9,9:16" ||
      basename(file) !== "manifest.json" || basename(dir) !== `v${handoff.version}-${sha256}`) throw new Error("Expected a content-addressed V4 dual-aspect handoff");
  if (handoff.narration.length) throw new Error("X0 expects the fixed silent fixture cut");
  const evidenceDir = join(root, "out", "effects-x0", `v${handoff.version}-${sha256}`);
  const cuts = [];
  for (const cut of handoff.cuts) {
    verifyHash(dir, cut.timeline);
    const timeline = JSON.parse(readFileSync(join(dir, cut.timeline.file), "utf8"));
    if (timeline.version !== inputs.timelineVersion || "effects" in timeline || timeline.aspect !== cut.aspect || timeline.fps !== inputs.fps) {
      throw new Error(`Expected the version ${inputs.timelineVersion} X0 timeline without an effects object: ${cut.aspect}`);
    }
    const windows = inputs.boundaries.map((spec) => ({ spec, ...boundaryWindow(timeline, spec) }));
    const prefix = dirname(cut.timeline.file);
    const frames = [...new Set(windows.flatMap(({ frames: f }) => Object.values(f)))].sort((a, b) => a - b);
    const files = Object.fromEntries(frames.map((frame) => [frame, `${prefix}/frames/${frame}.png`]));
    mkdirSync(join(evidenceDir, prefix, "frames"), { recursive: true });
    const job = join(evidenceDir, prefix, "job.json"), out = join(evidenceDir, prefix, "probe.json");
    writeJson(job, { entry: "src/index.ts", props: join(dir, cut.timeline.file), publicDir: join(root, "public"), imageFormat: "png", scale: 1, probe: true, out,
      frames: frames.map((frame) => ({ frame, file: join(evidenceDir, files[frame]) })) });
    await run(process.execPath, [join(TEMPLATE_DIR, "stills.mjs"), job], { stdio: "inherit" });
    rmSync(job);
    const probes = JSON.parse(readFileSync(out, "utf8"));
    const caption = inputs.safeZones.caption[cut.aspect];
    const sample = async (frame, label, { layers }) => {
      const { rgb, h } = await frameRgb(join(evidenceDir, files[frame]), { width: cut.width });
      // A key both scenes use cannot be split by color, so it is reported once as the shared layer.
      const measure = (side) => side.out === side.in ? { shared: measureLayer(rgb, cut.width, h, side.out) }
        : Object.fromEntries(["out", "in"].filter((k) => side[k]).map((k) => [k, measureLayer(rgb, cut.width, h, side[k])]));
      const texts = new Map();
      for (const { scene, texts: lines = [] } of probes.find((p) => p.frame === frame).scenes) for (const { text, box, a } of lines) {
        const key = JSON.stringify([text, box]);
        if (texts.has(key)) { texts.get(key).scenes.push(scene); continue; }
        texts.set(key, { scenes: [scene], text, box: box.map(round), ...(a !== undefined && { alpha: a }),
          inFrameSafe: inside(box, inputs.safeZones.frame), clearsCaption: !meets(box, caption) });
      }
      return { label, frame, file: files[frame], sha256: fileSha256(join(evidenceDir, files[frame])), foreground: measure(layers.foreground), background: measure(layers.background), texts: [...texts.values()] };
    };
    const boundaries = [];
    for (const { spec, cutFrame, transition, frames: f } of windows) {
      const samples = [];
      for (const label of SAMPLE_LABELS) samples.push(await sample(f[label], label, spec));
      boundaries.push({ group: spec.group, from: spec.from, to: spec.to, cutFrame, transition, samples });
    }
    cuts.push({ aspect: cut.aspect, width: cut.width, height: cut.height, fps: cut.fps, timeline: cut.timeline,
      safeZones: { frame: inputs.safeZones.frame, caption }, boundaries });
  }
  return { version, inputsSha256, handoff: { version: handoff.version, sha256, renderer: handoff.renderer, narration: handoff.narration },
    frameDir: relative(root, evidenceDir), p0: inputs.p0, cuts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, root, handoff] = process.argv.slice(2);
  if (command === "prepare" && root && !handoff) createFixtures(resolve(root));
  else if (command === "record" && root && handoff) {
    const evidence = await recordHandoff(resolve(root), resolve(handoff));
    writeJson(join(resolve(root), `effects-x0-${evidence.handoff.sha256}.json`), evidence);
  } else throw new Error("Usage: generate.mjs prepare <new-project-dir> | record <project-dir> <V4-manifest.json>");
}

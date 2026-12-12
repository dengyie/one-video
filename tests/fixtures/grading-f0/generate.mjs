import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileSha256 } from "../../../cli/lib/core/content-hash.mjs";
import { writeJson } from "../../../cli/lib/core/project.mjs";
import { frameRgb } from "../../../cli/lib/vision/screen.mjs";
import { parseCube } from "../../../shared/cube.mjs";
import { mediaColorTransform } from "../../../shared/media-color.mjs";
import { CLIP_HEIGHT, CLIP_WIDTH, encodeRgbPng, renderDepthRgb, renderNumberedRgb, sampleBoxMeanRgb } from "../video-v0/numbered-clip.mjs";

const version = 1;
const width = 320, height = 180, fps = 24, shotFrames = 12;
const patchHeight = 32;
const patches = [
  ["black", [0, 0, 0]], ["shadow", [32, 32, 32]], ["mid-gray", [128, 128, 128]], ["white", [255, 255, 255]],
  ["red", [255, 0, 0]], ["green", [0, 255, 0]], ["blue", [0, 0, 255]], ["saturated-orange", [244, 90, 11]],
  ["skin-light", [225, 172, 149]], ["skin-medium", [179, 118, 96]], ["skin-deep", [112, 69, 53]], ["skin-olive", [161, 130, 91]],
];
const archive = {
  title: "Astronaut bootprint on the lunar surface, AS11-40-5877",
  author: "NASA",
  license: "Public domain",
  source: "https://images.nasa.gov/details/as11-40-5877",
  url: "https://images-assets.nasa.gov/image/as11-40-5877/as11-40-5877~small.jpg",
};
const assets = [
  { id: "chart", kind: "image", file: "chart.svg", license: "generated", source: "F0 synthetic chart" },
  { id: "archive", kind: "image", file: "as11-40-5877.jpg", ...archive },
  { id: "depth", kind: "image", file: "depth.png", license: "generated", source: "V0 numbered-frame generator, frame 1" },
];
const lut = (id) => ({ file: `luts/${id}.cube`, license: "project-owned", source: "F0 fixture generator" });
const identity = lut("identity"), steep = lut("steep");
const cases = {
  unconfigured: {},
  off: { chart: { colorSpace: "srgb", lut: false, grade: false } },
  identity: { chart: { colorSpace: "srgb", lut: identity } },
  steep: { chart: { colorSpace: "srgb", lut: steep } },
  "p3-steep-cpu": { chart: { colorSpace: "display-p3", lut: steep }, render: { colorBackend: "cpu" } },
  "p3-steep-webgl": { chart: { colorSpace: "display-p3", lut: steep }, render: { colorBackend: "webgl" } },
};

function cube(nodes) {
  const rows = [];
  for (const b of nodes) for (const g of nodes) for (const r of nodes) rows.push(`${r} ${g} ${b}`);
  return `LUT_3D_SIZE ${nodes.length}\n${rows.join("\n")}\n`;
}

function chartSvg() {
  const rects = patches.map(([, rgb], i) =>
    `<rect x="${80 * (i % 4)}" y="${patchHeight * Math.floor(i / 4)}" width="80" height="${patchHeight}" fill="rgb(${rgb.join(",")})"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">\n${rects.join("\n")}\n</svg>\n`;
}

function chartSamples(steepCube) {
  const run = mediaColorTransform({ colorSpace: "display-p3", cube: parseCube(steepCube) });
  return patches.map(([id, off], i) => {
    const x = 80 * (i % 4), y = patchHeight * Math.floor(i / 4);
    const rgba = Uint8ClampedArray.of(...off, 255);
    run(rgba);
    return { id, roi: [x + 24, y + 8, x + 56, y + 24], off, identity: off,
      steep: off.map((c) => Math.max(0, 2 * c - 255)), p3SteepCpu: [...rgba.slice(0, 3)] };
  });
}

export function createFixtures(root) {
  mkdirSync(root, { recursive: true });
  mkdirSync(join(root, "plan"));
  mkdirSync(join(root, "public", "luts"), { recursive: true });
  const steepCube = cube([0, 0, 1]);
  const files = {
    "public/chart.svg": chartSvg(),
    "public/as11-40-5877.jpg": readFileSync(new URL("./as11-40-5877.jpg", import.meta.url)),
    "public/depth.png": encodeRgbPng(renderNumberedRgb(1), CLIP_WIDTH, CLIP_HEIGHT),
    "public/depth.depth.png": encodeRgbPng(renderDepthRgb(), CLIP_WIDTH, CLIP_HEIGHT),
    [`public/${identity.file}`]: cube([0, 1]),
    [`public/${steep.file}`]: steepCube,
  };
  for (const [file, data] of Object.entries(files)) writeFileSync(join(root, file), data);
  const config = { name: "grading-f0", title: "Grading F0", pipeline: "data-explainer", aspect: "16:9", width, height, fps, style: "midnight-data" };
  const ids = assets.map(({ id }) => id);
  const plan = {
    "onevideo.json": config,
    "plan/assets.json": { items: assets },
    "plan/script.json": { title: config.title, scenes: ids.map((id) => ({ id })) },
    "plan/storyboard.json": { scenes: ids.map((id) => ({
      id, type: id === "depth" ? "parallax" : "media", duration: shotFrames / fps, enter: "cut", exit: "cut",
      props: id === "depth" ? { asset: id, amount: 0, dim: 0 } : { asset: id, fit: "contain", portraitFit: "contain", motion: "none", dim: 0 },
    })) },
    "plan/timings.json": { sampleRate: 24000, scenes: Object.fromEntries(ids.map((id) => [id, { file: null, duration: 0, lines: [] }])) },
  };
  for (const [file, data] of Object.entries(plan)) writeJson(join(root, file), data);
  const manifest = {
    version, timelineVersion: 1, handoffVersion: 1, fps, shotFrames, workingSpace: "sRGB SDR RGB8",
    roiConvention: "Half-open [x0,y0,x1,y1) pixels; references are channel means rounded to nearest RGB8.",
    assets, cases,
    inputs: Object.keys({ ...files, ...plan }).sort().map((file) => ({ file, sha256: fileSha256(join(root, file)) })),
    samples: {
      chart: { frame: 6, size: [width, height], fit: "contain", regions: chartSamples(steepCube) },
      archive: { frame: 18, size: [640, 640], fit: "contain", regions: [
        { id: "lunar-soil", roi: [72, 240, 112, 280] }, { id: "archive-center", roi: [304, 304, 336, 336] },
      ] },
      depth: { frame: 30, size: [CLIP_WIDTH, CLIP_HEIGHT], fit: "cover", regions: [
        { id: "foreground", roi: [73, 57, 87, 61], mask: 255 }, { id: "background", roi: [73, 47, 87, 49], mask: 0 },
      ] },
    },
  };
  writeJson(join(root, "grading-f0-inputs.json"), manifest);
  return manifest;
}

function outputRoi(roi, [w, h], fit, width, height) {
  const scale = Math[fit === "contain" ? "min" : "max"](width / w, height / h);
  const dx = (width - w * scale) / 2, dy = (height - h * scale) / 2;
  return roi.map((v, i) => Math.round(v * scale + (i % 2 === 0 ? dx : dy)));
}

function verifyHash(root, { file, sha256 }) {
  if (fileSha256(join(root, file)) !== sha256) throw new Error(`SHA-256 mismatch: ${file}`);
}

export async function recordHandoff(root, file) {
  const inputPath = join(root, "grading-f0-inputs.json");
  const inputsSha256 = fileSha256(inputPath);
  if (inputsSha256 !== fileSha256(new URL("./manifest.json", import.meta.url))) throw new Error("F0 inputs differ from the frozen manifest");
  const inputs = JSON.parse(readFileSync(inputPath, "utf8"));
  for (const entry of inputs.inputs) verifyHash(root, entry);
  const dir = dirname(file);
  const sha256 = fileSha256(file);
  const handoff = JSON.parse(readFileSync(file, "utf8"));
  if (handoff.version !== inputs.handoffVersion || handoff.imageFormat !== "png" ||
      handoff.cuts.map(({ aspect }) => aspect).join(",") !== "16:9,9:16" ||
      basename(file) !== "manifest.json" || basename(dir) !== `v${handoff.version}-${sha256}`) throw new Error("Expected a content-addressed V4 dual-aspect PNG handoff");
  if (handoff.narration.length) throw new Error("F0 expects the fixed silent fixture cut");
  const cuts = [];
  for (const cut of handoff.cuts) {
    for (const entry of [cut.timeline, cut.shotSources, ...cut.frames]) verifyHash(dir, entry);
    const timeline = JSON.parse(readFileSync(join(dir, cut.timeline.file), "utf8"));
    const sources = JSON.parse(readFileSync(join(dir, cut.shotSources.file), "utf8"));
    if (cut.fps !== inputs.fps || timeline.version !== inputs.timelineVersion || timeline.aspect !== cut.aspect ||
        timeline.totalFrames !== inputs.assets.length * inputs.shotFrames || timeline.scenes.length !== inputs.assets.length ||
        timeline.assets.depth?.depth !== "depth.depth.png" ||
        timeline.colorBackend !== undefined || timeline.grade !== undefined) throw new Error("Expected the unconfigured F0 cut");
    const frames = [];
    for (const [scene, sample] of Object.entries(inputs.samples)) {
      const descriptor = cut.frames.find((entry) => entry.frame === sample.frame && entry.scene === scene);
      const pinnedSource = inputs.assets.find(({ id }) => id === scene);
      const source = sources.sources.find(({ id }) => id === scene);
      const shot = timeline.scenes.find(({ id }) => id === scene);
      const media = timeline.assets[scene];
      if (!descriptor?.reasons.includes("shot-midpoint") || source?.file !== `public/${pinnedSource.file}` ||
          source.source !== pinnedSource.source || source.license !== pinnedSource.license ||
          shot?.from !== sample.frame - inputs.shotFrames / 2 || shot.durationInFrames !== inputs.shotFrames ||
          media?.src !== pinnedSource.file ||
          ["grade", "lut", "colorSpace"].some((key) => key in media)) throw new Error(`Missing unconfigured F0 midpoint: ${cut.aspect} ${scene}`);
      verifyHash(root, source);
      const { rgb } = await frameRgb(join(dir, descriptor.file), { width: cut.width });
      const regions = sample.regions.map(({ id, roi }) => {
        const box = outputRoi(roi, sample.size, sample.fit, cut.width, cut.height);
        if (box[0] < 0 || box[1] < 0 || box[2] > cut.width || box[3] > cut.height) throw new Error(`ROI outside frame: ${cut.aspect} ${scene} ${id}`);
        return { id, roi: box, off: sampleBoxMeanRgb(rgb, cut.width, box) };
      });
      frames.push({ ...descriptor, regions });
    }
    cuts.push({ aspect: cut.aspect, width: cut.width, height: cut.height, fps: cut.fps, timeline: cut.timeline, shotSources: cut.shotSources, frames });
  }
  return { version, inputsSha256, handoff: { version: handoff.version, sha256, renderer: handoff.renderer, narration: handoff.narration }, cuts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, root, handoff] = process.argv.slice(2);
  if (command === "prepare" && root && !handoff) createFixtures(resolve(root));
  else if (command === "record" && root && handoff) {
    const evidence = await recordHandoff(resolve(root), resolve(handoff));
    writeJson(join(resolve(root), `grading-f0-${evidence.handoff.sha256}.json`), evidence);
  } else throw new Error("Usage: generate.mjs prepare <new-project-dir> | record <project-dir> <V4-manifest.json>");
}

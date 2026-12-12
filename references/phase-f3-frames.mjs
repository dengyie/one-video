import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileSha256 } from "../cli/lib/core/content-hash.mjs";
import { run, TEMPLATE_DIR } from "../cli/lib/core/ffmpeg.mjs";
import { readJson, writeJson } from "../cli/lib/core/project.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";

const root = resolve(process.argv[2]);
const artifacts = resolve(process.argv[3] ?? join(root, "evidence"));
mkdirSync(artifacts, { recursive: true });
const captureEnv = { DISABLE_FROM_SURFACE: "1" };
const handoff = (project) => {
  const parent = join(project, "out/video-handoff");
  const dirs = readdirSync(parent).filter((d) => /^v1-[a-f0-9]{64}$/.test(d));
  assert.equal(dirs.length, 1, "supply exactly one frozen V4 handoff");
  const file = join(parent, dirs[0], "manifest.json");
  assert.equal(dirs[0], `v1-${fileSha256(file)}`);
  return { dir: dirname(file), sha256: fileSha256(file), ...readJson(file) };
};
const verify = (dir, { file, sha256 }) => {
  assert.equal(fileSha256(join(dir, file)), sha256, file);
  return join(dir, file);
};
async function stills(dir, tag, timeline, publicDir, frames, imageFormat = "png") {
  const props = join(dir, `${tag}.timeline.json`);
  const job = join(dir, `${tag}.job.json`);
  writeJson(props, timeline);
  writeJson(job, {
    entry: "src/index.ts", props, publicDir, imageFormat, scale: 1,
    frames: frames.map((frame) => ({ frame, file: join(dir, `${tag}-${frame}.${imageFormat}`) })),
  });
  await run("env", ["DISABLE_FROM_SURFACE=1", process.execPath, join(TEMPLATE_DIR, "stills.mjs"), job], { stdio: "inherit", cwd: TEMPLATE_DIR });
}
function withoutGrade(timeline) {
  const { grade, assets, ...rest } = timeline;
  return { ...rest, assets: Object.fromEntries(Object.entries(assets).map(([id, { grade: _grade, ...asset }]) => [id, asset])) };
}
const clock = ({ fps, totalFrames, scenes }) =>
  [fps, totalFrames, scenes.map(({ id, from, durationInFrames, transitionIn, transitionOut }) =>
    [id, from, durationInFrames, transitionIn, transitionOut])];

const p0 = handoff(join(root, "off"));
const f0Root = join(root, "f0");
const f0 = handoff(f0Root);
const source = readJson(join(f0Root, "grading-f0-inputs.json"));
const alphaDir = join(artifacts, "alpha-public");
mkdirSync(alphaDir, { recursive: true });
writeFileSync(join(alphaDir, "transparent.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
const repeats = ["repeat-1", "repeat-2"];
const index = { p0Handoff: p0.sha256, f0Handoff: f0.sha256, captureEnv, repeats, cuts: {} };
for (const v4 of p0.cuts) {
  const tag = v4.aspect.replace(":", "x");
  const dir = join(artifacts, tag);
  mkdirSync(dir, { recursive: true });
  const variant = (mode) => readJson(join(root, mode, "plan", tag === "16x9" ? "timeline.json" : `timeline.${tag}.json`));
  const base = readJson(verify(p0.dir, v4.timeline));
  const off = variant("off"), on = variant("on");
  assert.equal(off.version, 1);
  assert.equal(off.colorBackend, undefined);
  assert.equal(on.colorBackend, undefined);
  assert.deepEqual(off, withoutGrade(on), `${tag}: grade is the only timeline change`);
  assert.deepEqual(clock(off), clock(base), `${tag}: V4 cut clock`);
  assert.deepEqual(off.assets, base.assets, `${tag}: V4 assets`);
  for (const descriptor of [...p0.narration, ...readJson(verify(p0.dir, v4.shotSources)).sources]) {
    for (const mode of ["off", "on"]) {
      const project = join(root, mode);
      verify(project, descriptor);
      if (descriptor.frameSequence) {
        const { directory, frames, sha256 } = descriptor.frameSequence;
        const hash = createHash("sha256");
        for (let i = 1; i <= frames; i++) hash.update(fileSha256(join(project, directory, `${String(i).padStart(4, "0")}.jpg`)));
        assert.equal(hash.digest("hex"), sha256);
      }
    }
  }
  for (const { id, audio } of off.scenes) {
    const filename = `public/${audio}`;
    const frozen = p0.narration.find(({ file }) => file === `public/${base.scenes.find((s) => s.id === id).audio}`);
    for (const mode of ["off", "on"]) verify(join(root, mode), { ...frozen, file: filename });
  }
  for (const src of new Set([off.music?.src, ...off.sfx.map(({ src }) => src)])) {
    const file = `public/${src}`;
    const sha256 = fileSha256(join(root, "p0", file));
    for (const mode of ["off", "on"]) verify(join(root, mode), { file, sha256 });
  }
  const media = ["launch", "bootprint"].map((scene) => v4.frames.find((f) => f.scene === scene && f.reasons.includes("shot-midpoint")).frame);
  const cards = ["opening", "chapter", "dates"].map((scene) => v4.frames.find((f) => f.scene === scene && f.reasons.includes("shot-midpoint")).frame);
  const cuts = off.scenes.slice(1).map((s) => [s.from - 1, s.from]);
  const frames = [...new Set([...media, ...cards, ...cuts.flat()])].sort((a, b) => a - b);
  for (const mode of ["off", "on"]) {
    const timeline = mode === "off" ? off : on;
    const publicDir = join(root, mode, "public");
    await stills(dir, mode, timeline, publicDir, frames);
    await stills(dir, `${mode}-jpeg`, timeline, publicDir, media, "jpeg");
    const assets = Object.fromEntries(Object.entries(timeline.assets).map(([id, { credit, grade }]) =>
      [id, { src: "transparent.svg", kind: "image", credit, ...(grade && { grade }) }]));
    const scenes = timeline.scenes.map(({ audio, ...scene }) => scene);
    const ui = { ...timeline, assets, scenes, music: null, sfx: [] };
    await stills(dir, `${mode}-ui`, ui, alphaDir, [...media, ...cards]);
    for (const repeat of repeats) {
      await stills(dir, `${repeat}-${mode}`, timeline, publicDir, cards);
      await stills(dir, `${repeat}-${mode}-ui`, ui, alphaDir, [...media, ...cards]);
    }
  }
  const chart = f0.cuts.find(({ aspect }) => aspect === v4.aspect);
  const chartBase = readJson(verify(f0.dir, chart.timeline));
  const { timeline, errors } = compileTimeline({
    root: f0Root,
    config: { ...readJson(join(f0Root, "onevideo.json")), aspect: chart.aspect, width: chart.width, height: chart.height },
    script: readJson(join(f0Root, "plan/script.json")),
    storyboard: readJson(join(f0Root, "plan/storyboard.json")),
    timings: readJson(join(f0Root, "plan/timings.json")),
    assets: { items: source.assets.map((asset) => asset.id === "chart" ? {
      ...asset, ...source.cases["p3-steep-cpu"].chart,
    } : asset) },
  });
  assert.deepEqual(errors, []);
  const chartFrame = source.samples.chart.frame;
  const offChart = verify(f0.dir, chart.frames.find(({ frame }) => frame === chartFrame));
  copyFileSync(offChart, join(dir, `chart-off-${chartFrame}.png`));
  await stills(dir, "chart-on", { ...chartBase, assets: timeline.assets }, join(f0Root, "public"), [chartFrame]);
  index.cuts[tag] = { media, cards, cuts, frames, chartFrame };
}
writeJson(join(artifacts, "frames.json"), index);

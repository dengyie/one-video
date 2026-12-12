import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { collectAssetRefs } from "../lib/assets/compile.mjs";
import { fileSha256 } from "../lib/core/content-hash.mjs";
import { requireRemotion, run, TEMPLATE_DIR } from "../lib/core/ffmpeg.mjs";
import { lockedRenderRuntime } from "../lib/core/production.mjs";
import { loadProject, log, readJson, UserError, writeJson } from "../lib/core/project.mjs";
import { checkProject, loadPlan, printIssues } from "../lib/review/check.mjs";
import { portraitStillsSamples, sceneHardCutFrames } from "../lib/review/preview-samples.mjs";
import { aspectTag, withAspect } from "../lib/timeline/index.mjs";
import { variantTimings } from "../lib/voice/variant.mjs";

const VERSION = 1;
const ASPECTS = ["16:9", "9:16"];

function cutFor(project, aspect, plan) {
  const cut = aspect === (project.config.aspect ?? "16:9") ? project : withAspect(project, aspect);
  const timings = cut.aspect && plan.script && plan.timings
    ? variantTimings(plan.script, plan.timings, project.config, cut.config, project.root) : plan.timings;
  if (cut.aspect && !timings) throw new UserError(`cannot derive ${aspect} timings from the main narration take`);
  const result = checkProject(cut, { needTimings: true, plan: { ...plan, timings } });
  printIssues(result.issues);
  if (result.errors.length) throw new UserError(`${aspect}: fix ${result.errors.length} pre-compose error(s) before exporting the video handoff`);
  return result.timeline;
}

function cutClock(timeline) {
  const { fps, totalFrames, scenes } = timeline;
  return JSON.stringify([fps, totalFrames, scenes.map(({ id, from, durationInFrames, audio }) => [id, from, durationInFrames, audio])]);
}

function frameSequence(project, seq, frames) {
  const directory = `public/${seq}`, digest = createHash("sha256");
  for (let i = 1; i <= frames; i++) {
    digest.update(fileSha256(project.p(directory, `${String(i).padStart(4, "0")}.jpg`)));
  }
  return { directory, frames, sha256: digest.digest("hex") };
}

function matchCutFrames(scene, fps) {
  if (scene.type !== "match-cut") return [];
  const { items } = scene.props;
  const cuts = [];
  let next = scene.durationInFrames;
  // The last eligible item wins, including when two resolved times land on the same frame.
  for (let i = items.length - 1; i > 0; i--) {
    const t = items[i].t ?? i * 0.5;
    const floor = Math.floor(t * fps);
    const frame = floor / fps >= t ? floor : floor + 1;
    if (frame >= next) continue;
    next = frame;
    if (frame > 0) cuts.push(scene.from + frame);
  }
  return cuts;
}

function shotSources(timeline, plan, project) {
  const storyboard = new Map(plan.storyboard.scenes.map((scene) => [scene.id, scene]));
  const assets = new Map((plan.assets?.items ?? []).map((asset) => [asset.id, asset]));
  const facts = new Map((plan.research?.facts ?? []).map((fact) => [fact.id, fact.source]));
  const sources = Object.keys(timeline.assets).sort().map((id) => {
    const { src, kind, credit, generated = false, seq, frames } = timeline.assets[id];
    const { source = null, license = null, fallback } = assets.get(id) ?? {};
    return { id, file: `public/${src}`, kind, credit, generated, source, license, ...(fallback && { fallbackFrom: fallback.from }),
      sha256: fileSha256(project.p("public", src)), ...(seq && frames && { frameSequence: frameSequence(project, seq, frames) }) };
  });
  const scenes = timeline.scenes.map((scene) => {
    const { id, type, from, durationInFrames, props, backdrop, overlays, shots = [] } = scene;
    const end = from + durationInFrames;
    const cuts = [...sceneHardCutFrames(scene, timeline.fps), ...matchCutFrames(scene, timeline.fps)]
      .filter((frame) => frame > from && frame < end);
    const starts = [...new Set([from, ...cuts])].sort((a, b) => a - b);
    const ranges = starts.map((start, i) => {
      const stop = starts[i + 1] ?? end;
      return { from: start, end: stop, midpoint: start + Math.floor((stop - start) / 2) };
    });
    const authored = storyboard.get(id)?.shots;
    const evidence = (Array.isArray(authored) ? authored : []).flatMap((shot, index) =>
      (shot.evidence ?? []).map(({ claim, shows }) => ({ shot: index, claim, shows, source: facts.get(claim) ?? null })));
    return { id, type, from, end, assets: [...collectAssetRefs([props, backdrop, overlays])].sort(), shots, ranges, evidence };
  });
  return { version: VERSION, aspect: timeline.aspect, scenes, sources };
}

async function exportCut(project, dir, timeline, plan) {
  const prefix = aspectTag(timeline.aspect);
  const timelinePath = `${prefix}/timeline.json`, sourcesPath = `${prefix}/shots-sources.json`;
  const describe = (file, version = VERSION) => ({ version, file, sha256: fileSha256(join(dir, file)) });
  const sources = shotSources(timeline, plan, project);
  const base = sources.scenes.flatMap(({ id, type, ranges }) =>
    ranges.flatMap(({ from, midpoint }, i) => [
      { scene: id, frame: midpoint, reason: "shot-midpoint" },
      ...(i && type === "match-cut" ? [
        { scene: id, frame: from - 1, reason: "before-cut" },
        { scene: id, frame: from, reason: "after-cut" },
      ] : []),
    ]));
  const { frames, coverage } = portraitStillsSamples(timeline, base);
  const stills = frames.map(({ frame, scene }) => ({ frame, scene, file: join(dir, prefix, "frames", `${frame}.png`) }));
  writeJson(join(dir, timelinePath), timeline);
  writeJson(join(dir, sourcesPath), sources);
  mkdirSync(join(dir, prefix, "frames"));
  const job = join(dir, "job.json");
  writeJson(job, {
    entry: "src/index.ts", props: join(dir, timelinePath), publicDir: project.p("public"),
    imageFormat: "png", scale: 1, frames: stills,
  });
  await run(process.execPath, [join(TEMPLATE_DIR, "stills.mjs"), job], { stdio: "inherit" });
  rmSync(job);
  return {
    aspect: timeline.aspect, fps: timeline.fps, width: timeline.width, height: timeline.height,
    timeline: describe(timelinePath, timeline.version), shotSources: describe(sourcesPath),
    frames: frames.map(({ frame, scene, reasons }) => ({ frame, scene, reasons, ...describe(`${prefix}/frames/${frame}.png`) })),
    coverage,
  };
}

export async function videoHandoff(args) {
  if (args._.length || Object.keys(args).some((key) => key !== "_")) throw new UserError("usage: onevideo video-handoff (always exports both aspects)");
  const project = loadProject();
  const plan = loadPlan(project);
  const timelines = ASPECTS.map((aspect) => cutFor(project, aspect, plan));
  if (!timelines[0].scenes.length || cutClock(timelines[0]) !== cutClock(timelines[1])) {
    throw new UserError("video handoff requires a nonempty cut with the same narration clock and scene boundaries in both aspects");
  }
  const runtime = lockedRenderRuntime(project.root, project.config);
  requireRemotion();
  const remotion = readJson(join(TEMPLATE_DIR, "node_modules", "@remotion", "renderer", "package.json")).version;
  const narration = [...new Set(timelines[0].scenes.map(({ audio }) => audio).filter(Boolean))].sort()
    .map((audio) => ({ file: `public/${audio}`, sha256: fileSha256(project.p("public", audio)) }));
  const parent = join(project.paths.out, "video-handoff");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, ".export-"));
  try {
    const cuts = [];
    for (const timeline of timelines) cuts.push(await exportCut(project, dir, timeline, plan));
    const manifest = {
      version: VERSION, renderer: { runtime, remotion }, imageFormat: "png",
      acceptance: { stillsReplaceFullFilm: false, humanViewingRequired: ["D3", "U6b"] }, narration, cuts,
    };
    writeJson(join(dir, "manifest.json"), manifest);
    const sha256 = fileSha256(join(dir, "manifest.json"));
    const target = join(parent, `v${VERSION}-${sha256}`);
    try { renameSync(dir, target); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      for (const entry of [{ file: "manifest.json", sha256 }, ...cuts.flatMap((cut) => [cut.timeline, cut.shotSources, ...cut.frames])]) {
        if (fileSha256(join(target, entry.file)) !== entry.sha256) throw new UserError(`corrupt video handoff: ${relative(project.root, join(target, entry.file))}`);
      }
    }
    log(`video handoff → ${relative(project.root, join(target, "manifest.json"))}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

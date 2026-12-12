import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { clipClock, clipFrames, framesDir } from "../cli/lib/assets/media.mjs";
import { ffmpeg, ffprobe } from "../cli/lib/core/ffmpeg.mjs";
import { loadProject } from "../cli/lib/core/project.mjs";
import { checkProject } from "../cli/lib/review/check.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { frameRgb } from "../cli/lib/vision/screen.mjs";
import { withRegressionBrowser } from "../template/regression-browser.mjs";
import { estimatedTimings } from "./helpers.mjs";
import {
  CLIP_HEIGHT,
  CLIP_WIDTH,
  createNumberedClip,
  decodeBarcodeFrame,
  encodeRgbPng,
  extractBaselineFrames,
  renderNumberedRgb,
  sampleBoxMeanRgb,
  sha256File,
} from "./fixtures/video-v0/numbered-clip.mjs";

const FIXTURE_DIR = join(process.cwd(), "tests/fixtures/video-v0");
const BASELINES = JSON.parse(readFileSync(join(FIXTURE_DIR, "baselines.json"), "utf8"));
const NUMBERED_BASELINE = JSON.parse(readFileSync(join(FIXTURE_DIR, "numbered-clip-baseline.json"), "utf8"));
const TEMPLATE_ENTRY = join(process.cwd(), "template/src/index.ts");
const HAS_REMOTION = existsSync(join(process.cwd(), "template/node_modules/@remotion/renderer"));

function compileClip(root, file) {
  const { timeline, errors } = compileTimeline({
    config: {}, root, assets: { items: [{ id: "clip", kind: "video", file }] },
    script: { scenes: [{ id: "s" }] },
    storyboard: { scenes: [{ id: "s", type: "footage", props: { asset: "clip" } }] },
  });
  assert.deepEqual(errors, []);
  return timeline.assets.clip;
}

async function verifyVfrSequence(t, framerate, durations, expectedRate) {
  const root = mkdtempSync(join(tmpdir(), "ov-v1-vfr-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const publicDir = join(root, "public");
  mkdirSync(publicDir);
  writeFileSync(join(root, "frame.png"), encodeRgbPng(renderNumberedRgb(1), CLIP_WIDTH, CLIP_HEIGHT));
  const list = join(root, "frames.ffconcat");
  writeFileSync(list, durations.map((duration) => `file frame.png\noption framerate ${framerate}\nduration ${duration}\n`).join(""));
  const file = "clip.mp4";
  const src = join(publicDir, file);
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-fps_mode", "vfr", "-c:v", "libx264", "-pix_fmt", "yuv420p", src]);
  const [stream] = (await ffprobe(src)).streams;
  assert.notEqual(stream.avg_frame_rate, stream.r_frame_rate);
  const sequence = join(publicDir, framesDir(file));
  const compile = () => compileClip(root, file);
  mkdirSync(sequence);
  await ffmpeg(["-i", src, "-an", "-q:v", "4", "-start_number", "1", join(sequence, "%04d.jpg")]);
  const { fps, frames } = expectedRate(stream);
  assert.deepEqual([compile().fps, compile().frames], [fps, frames]);
  assert.equal(await clipFrames(src, sequence), frames);
  assert.deepEqual([compile().fps, compile().frames], [fps, frames]);
}

it("compiles existing and freshly extracted VFR JPEG sequences at the extraction rate", async (t) => {
  await verifyVfrSequence(t, 10, Array.from({ length: 12 }, (_, i) => i === 4 ? 0.4 : 0.1), (stream) => {
    assert.equal(stream.r_frame_rate, "10/1");
    return { fps: 10, frames: 15 };
  });
});

it("does not extract thousands of JPEGs per second from a fine VFR timestamp grid", async (t) => {
  const durations = [23, 48, 119, 181, 256, 91, 105, 29, 39, 333, 87, 173, 55, 128, 177, 41, 123, 149, 200, 209, 39, 222, 173];
  await verifyVfrSequence(t, 1000, durations.map((ms) => ms / 1000), (stream) => {
    assert.equal(stream.r_frame_rate, "2000/1");
    assert.equal(stream.avg_frame_rate, "11500/1319");
    return { fps: 11500 / 1319, frames: 26 };
  });
});

it("uses the cadence of existing high-FPS JPEGs without changing the fresh extraction clock", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-v1-high-fps-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const image = join(root, "frame.png");
  writeFileSync(image, encodeRgbPng(renderNumberedRgb(1), CLIP_WIDTH, CLIP_HEIGHT));
  const file = "clip.mp4";
  const src = join(root, "public", file);
  mkdirSync(join(root, "public"));
  await ffmpeg(["-loop", "1", "-framerate", "240", "-i", image, "-t", "0.5", "-c:v", "libx264", src]);
  const [stream] = (await ffprobe(src)).streams;
  assert.equal(stream.r_frame_rate, "240/1");
  assert.equal(stream.avg_frame_rate, "240/1");
  const sequence = join(root, "public", framesDir(file));
  mkdirSync(sequence);
  await ffmpeg(["-i", src, "-an", "-q:v", "4", "-start_number", "1", join(sequence, "%04d.jpg")]);
  const clock = () => {
    const { fps, frames } = compileClip(root, file);
    return [fps, frames];
  };
  assert.deepEqual(clock(), [240, 120]);
  const freshFrames = await clipFrames(src, sequence);
  assert.ok(freshFrames > 0 && freshFrames < 120);
  assert.deepEqual(clock(), [30, freshFrames]);
});

it("probes and extracts the MP4 main track instead of a preceding alternate track", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-v1-main-track-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const image = join(root, "frame.png");
  writeFileSync(image, encodeRgbPng(renderNumberedRgb(1), CLIP_WIDTH, CLIP_HEIGHT));
  const src = join(root, "clip.mp4");
  await ffmpeg(["-loop", "1", "-framerate", "10", "-i", image, "-loop", "1", "-framerate", "15", "-i", image,
    "-map", "0:v", "-map", "1:v", "-filter:v:0", "scale=80:44", "-disposition:v:0", "0",
    "-disposition:v:1", "default", "-t", "1", "-c:v", "libx264", src]);
  const legacy = join(root, "legacy.jpg");
  await ffmpeg(["-i", src, "-an", "-q:v", "4", "-frames:v", "1", "-update", "1", legacy]);
  assert.deepEqual(clipClock(src, { sequence: true }), { fps: 15, frames: 15 });
  const seq = join(root, framesDir("clip.mp4"));
  assert.equal(await clipFrames(src, seq), 15);
  const [jpeg] = (await ffprobe(join(seq, "0001.jpg"))).streams;
  const [expected] = (await ffprobe(legacy)).streams;
  assert.deepEqual([jpeg.width, jpeg.height], [CLIP_WIDTH, CLIP_HEIGHT]);
  assert.deepEqual([jpeg.width, jpeg.height], [expected.width, expected.height]);
});

describe("video pipeline V0 frozen baselines (P0, Postman, C1)", () => {
  it("matches P0 documentary source files, licenses, WAV hashes, cut points, mid-frames, and hard cuts", async () => {
    const p0 = BASELINES.p0;
    const baseDir = join(process.cwd(), p0.project);
    const p0Base = JSON.parse(readFileSync(join(baseDir, "plan/baseline.json"), "utf8"));
    const assets = JSON.parse(readFileSync(join(baseDir, "plan/assets.json"), "utf8"));

    for (const [rel, expectedSha] of Object.entries(p0.sourceFiles)) {
      assert.equal(sha256File(join(baseDir, rel)), expectedSha, `P0 source sha mismatch: ${rel}`);
    }
    for (const a of p0.assets) {
      assert.equal(a.sha256, p0Base.inputSha256[a.file], `P0 asset sha mismatch: ${a.file}`);
      const item = assets.items.find((x) => x.id === a.id);
      assert.ok(item, `missing P0 asset ${a.id}`);
      assert.equal(a.license, item.license);
      assert.equal(a.source, item.source);
    }
    for (const [wav, expectedSha] of Object.entries(p0.wavs)) {
      assert.equal(p0Base.inputSha256[wav], expectedSha, `P0 WAV sha mismatch: ${wav}`);
    }

    const config = JSON.parse(readFileSync(join(baseDir, "onevideo.json"), "utf8"));
    const script = JSON.parse(readFileSync(join(baseDir, "plan/script.json"), "utf8"));
    const storyboard = JSON.parse(readFileSync(join(baseDir, "plan/storyboard.json"), "utf8"));
    const est = await estimatedTimings(script, config);
    const cuts = p0Base.sceneCutFrames;
    const entries = Object.entries(cuts);
    const timings = { sampleRate: 48000, scenes: {} };
    for (let i = 0; i < entries.length; i++) {
      const [id, from] = entries[i];
      const next = entries[i + 1]?.[1] ?? p0Base.clip.frames;
      const dur = (next - from) / p0Base.clip.fps;
      const scEst = est.scenes[id];
      const scale = scEst?.duration ? dur / scEst.duration : 1;
      timings.scenes[id] = {
        duration: dur,
        lines: (scEst?.lines ?? []).map((l) => ({
          ...l,
          start: +(l.start * scale).toFixed(3),
          end: +(l.end * scale).toFixed(3),
          ...(l.words ? { words: l.words.map((w) => ({ ...w, start: +(w.start * scale).toFixed(3), end: +(w.end * scale).toFixed(3) })) } : {}),
        })),
      };
    }
    const { timeline, errors } = compileTimeline({ config, script, storyboard, assets, timings });
    assert.deepEqual(errors, []);

    const frozenScenes = timeline.scenes.map((sc, i) => {
      const from = cuts[sc.id];
      const next = entries[i + 1]?.[1] ?? p0Base.clip.frames;
      const durationInFrames = next - from;
      return { ...sc, from, durationInFrames, start: +(from / p0Base.clip.fps).toFixed(3), duration: +(durationInFrames / p0Base.clip.fps).toFixed(3) };
    });
    const frozenTl = { ...timeline, fps: p0Base.clip.fps, totalFrames: p0Base.clip.frames, scenes: frozenScenes };
    const { shots, hardCuts } = extractBaselineFrames(frozenTl);
    assert.deepEqual(shots, p0.shots);
    assert.deepEqual(hardCuts, p0.hardCuts);
    assert.ok(existsSync(join(process.cwd(), p0.portraitBaselineRef)));
  });

  it("matches Postman source files, silent-voice WAV hashes, scene cuts, shot mid-frames, and hard cuts", () => {
    const pm = BASELINES.postman;
    const baseDir = join(process.cwd(), pm.project);
    for (const [rel, expectedSha] of Object.entries(pm.sourceFiles)) {
      assert.equal(sha256File(join(baseDir, rel)), expectedSha, `Postman source sha mismatch: ${rel}`);
    }
    const tmp = mkdtempSync(join(tmpdir(), "ov-v0-pm-"));
    try {
      cpSync(baseDir, tmp, { recursive: true });
      execFileSync(process.execPath, [join(process.cwd(), pm.wavGenerator), tmp]);
      const p = loadProject(tmp);
      const { timeline, errors } = checkProject(p, { needTimings: true });
      assert.deepEqual(errors, []);
      assert.equal(timeline.totalFrames, pm.totalFrames);

      const timings = JSON.parse(readFileSync(join(tmp, "plan/timings.json"), "utf8"));
      for (const [wav, expectedSha] of Object.entries(pm.wavs)) {
        const rel = wav.replace(/^public\//, "");
        assert.ok(Object.values(timings.scenes).some((s) => s.file === rel), `missing Postman WAV ${wav}`);
        assert.equal(sha256File(join(tmp, wav)), expectedSha, `Postman WAV sha mismatch: ${wav}`);
      }

      const { shots, hardCuts } = extractBaselineFrames(timeline);
      assert.deepEqual(shots, pm.shots);
      assert.deepEqual(hardCuts, pm.hardCuts);
      assert.ok(existsSync(join(process.cwd(), pm.stillsBaselineRef)));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("matches C1 4-type mixed-media sources, licenses, fallback, WAV hashes, and 16:9 + 9:16 cut/mid-frame tables", async () => {
    const c1 = BASELINES.c1;
    for (const [rel, expectedSha] of Object.entries(c1.sourceFiles)) {
      assert.equal(sha256File(join(process.cwd(), rel)), expectedSha, `C1 source sha mismatch: ${rel}`);
    }
    const baseDir = join(process.cwd(), c1.project);
    const config = JSON.parse(readFileSync(join(baseDir, "onevideo.json"), "utf8"));
    const script = JSON.parse(readFileSync(join(baseDir, "plan/script.json"), "utf8"));
    const storyboard = JSON.parse(readFileSync(join(baseDir, "plan/storyboard.json"), "utf8"));
    const c1Story = structuredClone(storyboard);
    c1Story.scenes[2].props.asset = "horizon-drift";
    const c1Clip = JSON.parse(readFileSync(join(process.cwd(), "references/phase-c-acceptance/c1-assets-clip.json"), "utf8"));
    const c1Fallback = JSON.parse(readFileSync(join(process.cwd(), "references/phase-c-acceptance/c1-assets-fallback.json"), "utf8"));

    assert.equal(c1.assets.length, 4);
    assert.deepEqual(c1.assets.map((a) => `${a.kind}:${a.via}`), [
      "video:url",
      "image:url",
      "image:generate",
      "video:generate",
    ]);
    assert.equal(c1Fallback.items.find((x) => x.id === "horizon-drift")?.fallback?.from, c1.fallbackAsset.fallbackFrom);

    for (const [label, expected] of Object.entries(c1.variants)) {
      const cfg = { ...config, aspect: expected.aspect, width: expected.width, height: expected.height };
      const timings = await estimatedTimings(script, cfg);
      const tmp = mkdtempSync(join(tmpdir(), "ov-v0-c1-"));
      try {
        for (const { file, duration } of Object.values(timings.scenes)) {
          if (!file) continue;
          const out = join(tmp, file);
          writeWav(out, { channels: 1, sampleRate: timings.sampleRate, samples: new Int16Array(Math.round(duration * timings.sampleRate)) });
          assert.equal(sha256File(out), expected.wavs[`public/${file}`], `C1 ${label} WAV mismatch: ${file}`);
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
      const { timeline, errors } = compileTimeline({ config: cfg, script, storyboard: c1Story, assets: c1Clip, timings });
      assert.deepEqual(errors, []);
      assert.equal(timeline.totalFrames, expected.totalFrames, `C1 ${label} totalFrames`);
      const { shots, hardCuts } = extractBaselineFrames(timeline);
      assert.deepEqual(shots, expected.shots, `C1 ${label} shots`);
      assert.deepEqual(hardCuts, expected.hardCuts, `C1 ${label} hardCuts`);
    }
  });
});

describe("video pipeline V1 numbered-frame baseline", { skip: !HAS_REMOTION && "template/node_modules not installed" }, () => {
  it("verifies native vs JPEG source frames, ramps, offsets, tails, depth, cuts and draft scale", async () => {
    const [{ bundle }, { renderStill, selectComposition }] = await Promise.all([
      import("../template/node_modules/@remotion/bundler/dist/index.js"),
      import("../template/node_modules/@remotion/renderer/dist/index.js"),
    ]);

    const dir = mkdtempSync(join(tmpdir(), "ov-v0-numbered-"));
    try {
      const publicDir = join(dir, "public");
      mkdirSync(publicDir, { recursive: true });

      const c30Native = await createNumberedClip(publicDir, { id: "c30-native", frames: 12, fps: 30, withSeq: false, withDepth: false });
      const c30Seq = await createNumberedClip(publicDir, { id: "c30-seq", frames: 12, fps: 30, withSeq: true, withDepth: false });
      const c30Depth = await createNumberedClip(publicDir, { id: "c30-depth", frames: 12, fps: 30, withSeq: true, withDepth: true, depthStep: 2 });
      const c15Native = await createNumberedClip(publicDir, { id: "c15-native", frames: 12, fps: 15, withSeq: false, withDepth: false });
      const c15Seq = await createNumberedClip(publicDir, { id: "c15-seq", frames: 12, fps: 15, withSeq: true, withDepth: false });

      const assets = {
        items: [c30Native, c30Seq, c30Depth, c15Native, c15Seq].map((c) => ({
          id: c.id,
          kind: "video",
          file: c.file,
          license: "project-owned",
          source: "V0 numbered-frame fixture",
          width: CLIP_WIDTH,
          height: CLIP_HEIGHT,
          duration: c.duration,
        })),
      };

      const compile = (scenes, fps) => {
        const { timeline, errors } = compileTimeline({
          config: { width: CLIP_WIDTH, height: CLIP_HEIGHT, fps },
          root: dir,
          assets,
          script: { scenes: scenes.map((s) => ({ id: s.id })) },
          storyboard: { scenes },
        });
        assert.deepEqual(errors, []);
        return timeline;
      };

      const serveUrl = await bundle({ entryPoint: TEMPLATE_ENTRY, publicDir });
      const { cases, spec } = NUMBERED_BASELINE;

      await withRegressionBrowser(dir, async ({ executable, check }) => {
        const renderAndDecode = async (name, scenes, sampleFrames, { fps = spec.projectFps, draft = false } = {}) => {
          const timeline = compile(scenes, fps);
          const opts = { serveUrl, inputProps: timeline, browserExecutable: executable };
          const composition = await selectComposition({ ...opts, id: "OneVideo" });
          assert.equal(composition.fps, fps);
          assert.equal(composition.durationInFrames, timeline.totalFrames);
          const results = [];
          for (const frame of sampleFrames) {
            const output = join(dir, `${name}-${frame}.${draft ? "jpg" : "png"}`);
            await renderStill({ ...opts, composition, frame, output, ...(draft ? { scale: 0.5, imageFormat: "jpeg", jpegQuality: 70 } : { imageFormat: "png" }), overwrite: true });
            const { rgb } = await frameRgb(output, { width: CLIP_WIDTH });
            results.push({
              frame,
              decoded: decodeBarcodeFrame(rgb, CLIP_WIDTH, CLIP_HEIGHT),
              subjectRgb: sampleBoxMeanRgb(rgb, CLIP_WIDTH, spec.subjectSampleBox),
              cutGreen: sampleBoxMeanRgb(rgb, CLIP_WIDTH, [48, 59, 49, 63])[1],
            });
          }
          return { timeline, results, extracted: extractBaselineFrames(timeline) };
        };

        for (const name of ["fps30-native", "fps30-seq", "fps15-native", "fps15-seq", "startFrom-native", "startFrom-seq"]) {
          const c = cases[name];
          const props = { asset: c.asset, dim: 0, ...(c.startFrom !== undefined ? { startFrom: c.startFrom } : {}) };
          const { timeline, results, extracted } = await renderAndDecode(
            name,
            [{ id: "s", type: "footage", enter: "cut", exit: "cut", camera: "static", duration: c.sceneDuration, props }],
            c.frames.map((f) => f.frame),
          );
          if (c.compiledSeqFps !== undefined) {
            assert.equal(timeline.assets[c.asset].fps, c.compiledSeqFps, `${name}: compiled seq fps`);
          }
          assert.deepEqual(extracted.shots, c.shots, `${name}: shot mid-frames`);
          assert.deepEqual(extracted.hardCuts, c.hardCuts, `${name}: hard cuts`);
          assert.deepEqual(
            results.map(({ frame, decoded }) => ({ frame, decoded })),
            c.frames,
            `${name}: decoded frame numbers`,
          );
        }

        // Depth off vs depth on: red title sits behind the green subject only when depth is present.
        const title = { text: "████", t: 0, y: 0.72, size: 420, color: "#ff0000", behind: true, style: "slam" };
        const off = await renderAndDecode(
          "depth-off",
          [{ id: "s", type: "footage", enter: "cut", exit: "cut", camera: "static", duration: cases["depth-off"].sceneDuration, props: { asset: "c30-seq", dim: 0, title } }],
          [cases["depth-off"].frame],
        );
        assert.equal(off.timeline.assets["c30-seq"].depth, undefined);
        assert.equal(off.results[0].decoded, cases["depth-off"].decoded);
        const [rOff, gOff] = off.results[0].subjectRgb;
        assert.ok(rOff > 180 && gOff < 80, `depth-off expected red title over subject, got rgb(${off.results[0].subjectRgb})`);

        const on = await renderAndDecode(
          "depth-on",
          [{ id: "s", type: "footage", enter: "cut", exit: "cut", camera: "static", duration: cases["depth-on"].sceneDuration, props: { asset: "c30-depth", dim: 0, title } }],
          [cases["depth-on"].frame],
        );
        assert.equal(on.timeline.assets["c30-depth"].depth, "assets/c30-depth.depth");
        assert.equal(on.timeline.assets["c30-depth"].depthStep, cases["depth-on"].depthStep);
        assert.equal(on.timeline.assets["c30-depth"].depthFrames, cases["depth-on"].depthFrames);
        assert.equal(on.results[0].decoded, cases["depth-on"].decoded);
        const [rOn, gOn] = on.results[0].subjectRgb;
        assert.ok(gOn > 160 && rOn < 90, `depth-on expected green subject in front of red title, got rgb(${on.results[0].subjectRgb})`);

        // Multi-shot + multi-scene hard cuts: verify locked per-shot mid-frames and cut left/right frames.
        const cutsCase = cases["cuts-seq"];
        const cutsRes = await renderAndDecode(
          "cuts-seq",
          [
            { id: "s1", type: "footage", enter: "cut", exit: "cut", camera: "static", duration: 0.6, props: { asset: "c30-seq", dim: 0 }, shots: [{ at: 0, zoom: 1 }, { at: 0.3, zoom: 1, cut: true }] },
            { id: "s2", type: "footage", enter: "cut", exit: "cut", camera: "static", duration: 0.4, props: { asset: "c30-seq", startFrom: 0.2, dim: 0 } },
          ],
          cutsCase.frames.map((f) => f.frame),
        );
        assert.deepEqual(cutsRes.extracted.shots, cutsCase.shots);
        assert.deepEqual(cutsRes.extracted.hardCuts, cutsCase.hardCuts);
        assert.deepEqual(
          cutsRes.results.map(({ frame, decoded }) => ({ frame, decoded })),
          cutsCase.frames,
        );

        const rampCase = cases["ramp-and-cuts"];
        const cutNeighbors = new Set(rampCase.hardCuts.flatMap(({ leftFrame, rightFrame }) => [leftFrame, rightFrame]));
        for (const asset of [c15Native.id, c15Seq.id]) {
          const scenes = [
            { id: "s1", type: "footage", enter: "cut", exit: "cut", camera: "static", duration: 1,
              props: { asset, dim: 0, startFrom: rampCase.startFrom, ramp: rampCase.ramp.map(({ t, speed }) => ({ at: t, speed })) },
              shots: [{ at: 0, zoom: 1 }, { at: 0.34, zoom: 1.1, cut: true }] },
            { id: "s2", type: "footage", enter: "cut", exit: "cut", camera: "static", duration: 0.5,
              props: { asset, dim: 0, startFrom: 0.2 } },
          ];
          for (const draft of [false, true]) {
            const probes = draft ? rampCase.frames.filter(({ frame }) => cutNeighbors.has(frame)) : rampCase.frames;
            const name = `${asset}-ramp-${draft ? "draft" : "release"}`;
            const { extracted, results, timeline } = await renderAndDecode(name, scenes, probes.map(({ frame }) => frame), { fps: rampCase.projectFps, draft });
            assert.equal(timeline.version, 1);
            assert.deepEqual(timeline.scenes[0].props.ramp.map(({ t, speed }) => ({ t, speed })), rampCase.ramp);
            assert.deepEqual(extracted.shots, rampCase.shots);
            assert.deepEqual(extracted.hardCuts, rampCase.hardCuts);
            assert.deepEqual(results.map(({ frame, decoded }) => ({ frame, decoded })), probes, name);
            const [{ leftFrame, rightFrame }] = rampCase.hardCuts;
            assert.ok(results.find(({ frame }) => frame === leftFrame).cutGreen < 80, `${name}: wide frame before hard cut`);
            assert.ok(results.find(({ frame }) => frame === rightFrame).cutGreen > 125, `${name}: zoomed frame on hard cut`);
          }
        }
        check();
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

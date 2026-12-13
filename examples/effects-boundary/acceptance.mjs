import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { toSrt, toVtt } from "../../cli/lib/captions/subtitles.mjs";
import { fileSha256 } from "../../cli/lib/core/content-hash.mjs";
import { run, TEMPLATE_DIR } from "../../cli/lib/core/ffmpeg.mjs";
import { readJson, writeJson } from "../../cli/lib/core/project.mjs";
import { contrastReport } from "../../cli/lib/review/contrast.mjs";
import { previewSamples } from "../../cli/lib/review/preview-samples.mjs";
import { probeIssues } from "../../cli/lib/review/probe.mjs";
import { frameRgb } from "../../cli/lib/vision/screen.mjs";

const p0 = resolve(import.meta.dirname, "../p0-documentary");
const experiment = readJson(join(p0, "effects-x4.json"));

export function x4Storyboard(storyboard, cut, enabled) {
  const board = structuredClone(storyboard);
  if (cut === "p0") {
    const i = board.scenes.findIndex((s) => s.id === experiment.scene);
    assert.equal(board.scenes[i - 1]?.id, experiment.previous);
    assert.deepEqual(board.scenes[i].enter, experiment.off);
    if (enabled) board.scenes[i].enter = experiment.on;
  } else if (cut === "evidence" && !enabled) {
    delete board.scenes.find((s) => s.id === "tread").transitionIntent;
  }
  return board;
}

export function verifyTimeline(off, on, cut) {
  const p0Cut = cut === "p0";
  const incoming = p0Cut ? experiment.scene : "tread";
  const outgoing = p0Cut ? experiment.previous : "bootprint";
  const boundary = (tl) => tl.scenes.find((s) => s.id === incoming);
  assert.equal(off.version, 1);
  assert.equal(boundary(off).transitionIn.type, p0Cut ? "fade" : "cut");
  assert.equal(boundary(on).transitionIn.type, p0Cut ? "wipe" : "through");
  assert.equal(boundary(on).from, boundary(off).from);
  const normalize = (tl) => ({ ...tl, scenes: tl.scenes.map((s) => {
    const scene = { ...s };
    if (s.id === incoming) {
      delete scene.enter;
      delete scene.transitionIn;
      delete scene.transitionIntent;
    }
    if (s.id === outgoing) delete scene.transitionOut;
    return scene;
  }) });
  assert.deepEqual(normalize(on), normalize(off), "only the selected boundary may differ");
  const center = boundary(on).from;
  const transitions = [boundary(off).transitionIn, boundary(on).transitionIn];
  const first = center - Math.max(...transitions.map(({ lead }) => lead));
  const after = center + Math.max(...transitions.map(({ frames, lead }) => frames - lead));
  return { incoming, outgoing, before: first - 1, first, center, last: after - 1, after };
}

function prepare(frozen, output) {
  for (const cut of ["p0", "evidence"]) for (const enabled of [false, true]) {
    const root = join(output, `${cut}-${enabled ? "on" : "off"}`);
    assert.ok(!existsSync(root), `refusing to overwrite ${root}`);
    const evidence = cut === "evidence";
    const source = evidence ? import.meta.dirname : p0;
    mkdirSync(join(root, "plan"), { recursive: true });
    const files = ["onevideo.json", "plan/script.json", ...(evidence ? [] : ["plan/proposal.md", "plan/intent.json", "plan/sfx-lock.json"])];
    for (const name of files) cpSync(join(source, name), join(root, name));
    for (const name of ["assets", "music", "audio", ...(evidence ? [] : ["sfx"])]) {
      cpSync(join(frozen, "public", name), join(root, "public", name), { recursive: true });
    }
    cpSync(join(evidence ? source : frozen, "plan/assets.json"), join(root, "plan/assets.json"));
    const research = readJson(join(frozen, "plan/research.json"));
    const timings = readJson(join(frozen, "plan/timings.json"));
    if (evidence) {
      research.facts = research.facts.filter(({ id }) => ["launch-date", "bootprint-photo"].includes(id));
      const { launch, bootprint } = timings.scenes;
      timings.scenes = { launch, bootprint };
      timings.totalNarration = launch.duration + bootprint.duration;
    }
    writeJson(join(root, "plan/research.json"), research);
    writeJson(join(root, "plan/timings.json"), timings);
    cpSync(join(root, "plan/timings.json"), join(root, "plan/timings.9x16.json"));
    const board = readJson(join(source, "plan/storyboard.json"));
    writeJson(join(root, "plan/storyboard.json"), x4Storyboard(board, cut, enabled));
  }
}

function hashes(root, sub, include = () => true) {
  const dir = join(root, sub);
  const entries = (path = "") => readdirSync(join(dir, path)).sort().flatMap((name) => {
    const rel = join(path, name), file = join(dir, rel);
    if (statSync(file).isDirectory()) return entries(rel);
    return include(rel) ? [[rel, fileSha256(file)]] : [];
  });
  return Object.fromEntries(entries());
}

async function clips(output, cut, aspect) {
  const flags = aspect === "9x16" ? ["--aspect", "9:16"] : [];
  const propFile = flags.length ? "timeline.9x16.json" : "timeline.json";
  const work = ["off", "on"].map((ab) => join(output, `${cut}-${ab}`));
  const timelines = work.map((root) => readJson(join(root, "plan", propFile)));
  const { center } = verifyTimeline(...timelines, cut);
  const { fps, totalFrames } = timelines[0];
  const start = Math.max(0, center - 2 * fps);
  const end = Math.min(totalFrames - 1, center + 2 * fps - 1);
  const dir = join(output, `${cut}-${aspect}`);
  mkdirSync(dir, { recursive: true });
  const videos = ["off", "on"].map((ab) => join(dir, `${ab}-f${start}-${end}.mp4`));
  const cli = resolve(import.meta.dirname, "../../cli/onevideo.mjs");
  for (const [i, root] of work.entries()) {
    await run(process.execPath, [cli, "render", ...flags, "--frames", `${start}-${end}`, "--out", videos[i], "--concurrency", "1"], { cwd: root, stdio: "inherit" });
  }
  const audioHash = async (file) => (await run("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-c", "copy", "-f", "hash", "-hash", "sha256", "-"])).stdout.trim();
  const hash = await audioHash(videos[0]);
  assert.match(hash, /^SHA256=[0-9a-f]{64}$/);
  assert.equal(hash, await audioHash(videos[1]));
  const size = flags.length ? "360:640" : "704:396";
  const stack = videos.map((_, i) =>
    `[${i}:v]scale=${size},setsar=1,drawtext=text=${i ? "B - X4 ON" : "A - X4 OFF"}:x=16:y=12:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.85[v${i}]`).join(";");
  const comparison = join(output, `${cut}-${aspect}-AB.mp4`);
  await run("ffmpeg", ["-v", "error", "-y", ...videos.flatMap((file) => ["-i", file]), "-filter_complex_threads", "1",
    "-filter_complex", `${stack};[v0][v1]hstack[v]`, "-map", "[v]", "-map", "0:a:0", "-c:v", "libx264",
    "-threads", "2", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", comparison]);
  writeJson(join(dir, "clip.json"), { start, end, fps, center, audioHash: hash, comparisonSha256: fileSha256(comparison) });
}

async function sample(output, cut, aspect) {
  const portrait = aspect === "9x16";
  const propFile = portrait ? "timeline.9x16.json" : "timeline.json";
  const work = ["off", "on"].map((ab) => join(output, `${cut}-${ab}`));
  const cuts = work.map((root) => readJson(join(root, "plan", propFile)));
  const boundary = verifyTimeline(...cuts, cut);
  const allHashes = work.map((root) => hashes(root, "public"));
  assert.deepEqual(...allHashes);
  const dir = join(output, `${cut}-${aspect}`);
  mkdirSync(dir, { recursive: true });
  const labels = ["before", "first", "center", "last", "after"];
  const frames = labels.map((label) => boundary[label]);
  const pngs = [];
  for (const [i, ab] of ["off", "on"].entries()) {
    const root = work[i], tl = cuts[i];
    const exact = frames.map((frame, index) => ({ frame, scene: frame < boundary.center ? boundary.outgoing : boundary.incoming,
      reason: `boundary-${labels[index]}`, file: join(dir, `${ab}-${labels[index]}-f${frame}.png`) }));
    const stable = tl.scenes.map((s) => ({ scene: s.id, frame: s.from + Math.floor(s.durationInFrames * 0.6), reason: "shot-stable" }));
    const plan = previewSamples(tl, [...exact, ...stable]);
    const paths = plan.frames.map((f) => ({ ...f, file: f.file ?? join(dir, `${ab}-sample-f${f.frame}.png`) }));
    const background = join(dir, ab);
    mkdirSync(background, { recursive: true });
    const job = join(dir, `${ab}-job.json`), out = join(dir, `${ab}-probe.json`);
    writeJson(job, { entry: "src/index.ts", props: join(root, "plan", propFile), publicDir: join(root, "public"),
      scale: 1, imageFormat: "png", probe: true, contrastDir: background, frames: paths, out });
    await run(process.execPath, [join(TEMPLATE_DIR, "stills.mjs"), job], { stdio: "inherit" });
    const measured = readJson(out);
    writeJson(join(dir, `${ab}-contrast.json`), await contrastReport(tl, measured, frameRgb, plan));
    writeJson(join(dir, `${ab}-safety.json`), {
      issues: probeIssues(measured, tl),
      boundary: measured.filter(({ frame }) => frames.includes(frame)).map(({ frame, scenes }) => ({ frame, scenes })),
    });
    writeFileSync(join(dir, `${ab}.srt`), toSrt(tl.captions.items));
    writeFileSync(join(dir, `${ab}.vtt`), toVtt(tl.captions.items));
    pngs.push([...exact, ...stable.map(({ frame }) => paths.find((f) => f.frame === frame))]);
  }
  const pixels = pngs[0].map(({ file, frame }, i) => ({
    frame, identical: readFileSync(file).equals(readFileSync(pngs[1][i].file)),
    off: fileSha256(file), on: fileSha256(pngs[1][i].file),
  }));
  for (const frame of pixels.filter(({ frame }) => frame <= boundary.before || frame >= boundary.after)) {
    assert.ok(frame.identical, `unchanged PNG bytes differ at frame ${frame.frame}`);
  }
  assert.equal(pixels.find(({ frame }) => frame === boundary.center).identical, false, "expected real pixels to change");
  for (const ext of ["srt", "vtt"]) assert.equal(fileSha256(join(dir, `off.${ext}`)), fileSha256(join(dir, `on.${ext}`)));
  writeJson(join(dir, "comparison.json"), {
    boundary, frameRanges: cuts[0].scenes.map(({ id, from, durationInFrames }) => ({ id, from, durationInFrames })),
    unchangedTimelineExceptSelectedBoundary: true, pixels, media: allHashes[0],
    captions: Object.fromEntries(["srt", "vtt"].map((ext) => [ext, fileSha256(join(dir, `off.${ext}`))])),
  });
  console.log(`${cut} ${aspect}: timeline, unchanged PNGs and inputs match; transition changes pixels at ${boundary.center}`);
}

function verifyStems(output, cut, aspect) {
  const name = cut === "p0" ? "p0-documentary" : "effects-boundary";
  const video = aspect === "9x16" ? `${name}.9x16.mp4` : "x4-full.mp4";
  const stems = ["off", "on"].map((ab) => hashes(join(output, `${cut}-${ab}`), `out/${video}.stems`, (file) => file.endsWith(".wav")));
  assert.deepEqual(...stems);
  assert.deepEqual(Object.keys(stems[0]), ["master.wav", "music.wav", "sfx.wav", "voice.wav"]);
  writeJson(join(output, `${cut}-${aspect}`, "stems.json"), stems[0]);
  console.log(`${cut} ${aspect}: ${Object.keys(stems[0]).length} delivery stems byte-identical`);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [command, root, cut, aspect] = process.argv.slice(2);
  if (command === "prepare") prepare(resolve(root), resolve(cut));
  else {
    const commands = new Map([["sample", sample], ["clips", clips], ["stems", verifyStems]]);
    if (!commands.has(command) || !["p0", "evidence"].includes(cut) || !["16x9", "9x16"].includes(aspect)) {
      throw new Error("Usage: acceptance.mjs prepare <frozen-p0> <output> | (sample|clips|stems) <output> <p0|evidence> <16x9|9x16>");
    }
    await commands.get(command)(resolve(root), cut, aspect);
  }
}

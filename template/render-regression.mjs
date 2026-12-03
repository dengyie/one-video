import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ffmpeg, ffprobe, REMOTION_BIN, run, TEMPLATE_DIR } from "../cli/lib/core/ffmpeg.mjs";
import { loadProject, writeJson } from "../cli/lib/core/project.mjs";
import { checkProject } from "../cli/lib/review/check.mjs";
import { psnr, regionRgb } from "../cli/lib/review/psnr.mjs";
import { frameRgb } from "../cli/lib/vision/screen.mjs";
import { lintRenderTree } from "./render-lint.mjs";
import { deniedHost, withRegressionBrowser } from "./regression-browser.mjs";

const ROOT = join(TEMPLATE_DIR, "..");
const BASELINES = join(ROOT, "tests", "fixtures", "postman-stills");
const MIN_PSNR = 38;
const SAMPLES = [{ scene: "hook", at: 0.15 }, { scene: "snow", at: 0.55 }];
const SCALE = 0.25;
const PORTRAIT = { scene: "portrait", frame: 15, fps: 30, aspect: "9:16", width: 180, height: 320, scale: SCALE, box: [30, 125, 150, 160] };
const MANIFEST = join(BASELINES, "manifest.json");

const printable = (score) => Number.isFinite(score) ? score : "Infinity";

export async function writeRegressionDiff(raw, diff, actual, expected, width, height) {
  writeFileSync(raw, actual.map((value, i) => Math.min(255, Math.abs(value - expected[i]) * 4)));
  await ffmpeg(["-f", "image2", "-c:v", "rawvideo", "-pixel_format", "rgb24", "-video_size", `${width}x${height}`,
    "-i", raw, "-frames:v", "1", "-y", diff]);
}

export async function postmanRegression({ write = false, artifacts } = {}) {
  if (!existsSync(REMOTION_BIN)) {
    throw new Error("Remotion is not installed (npm run setup)");
  }
  const lint = lintRenderTree(join(TEMPLATE_DIR, "src"));
  if (lint.length) throw new Error(lint.join("\n"));
  console.log("Render source lint: pass");
  const output = artifacts ? resolve(artifacts) : mkdtempSync(join(tmpdir(), "onevideo-regression-evidence-"));
  mkdirSync(output, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "onevideo-regression-"));
  try {
    const example = join(ROOT, "examples", "postman");
    mkdirSync(join(tmp, "plan"));
    for (const file of ["onevideo.json", "plan/script.json", "plan/storyboard.json"]) copyFileSync(join(example, file), join(tmp, file));
    await run(process.execPath, [join(ROOT, ".github", "prepare-silent-voice.mjs"), tmp]);
    const project = loadProject(tmp);
    const { timeline, errors } = checkProject(project, { needTimings: true });
    if (errors.length) throw new Error(errors.map((e) => e.msg).join("\n"));
    writeJson(project.paths.timeline, timeline);
    const frames = SAMPLES.map(({ scene, at }) => {
      const s = timeline.scenes.find((x) => x.id === scene);
      if (!s) throw new Error(`missing Postman regression scene "${scene}"`);
      return { scene, frame: s.from + Math.floor(s.durationInFrames * at), fps: timeline.fps, aspect: timeline.aspect,
        width: Math.round(timeline.width * SCALE), height: Math.round(timeline.height * SCALE), scale: SCALE };
    });
    const job = join(tmp, "job.json");
    const local = join(tmp, "portrait-public");
    mkdirSync(local);
    writeFileSync(join(local, "qc-panel.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280"><rect x="64" y="420" width="592" height="320" fill="#5891be"/></svg>');
    const portraitProps = join(tmp, "portrait.json");
    const samples = [...frames, PORTRAIT];
    const renderFrames = (samples) => samples.map(({ scene, frame }) => ({ frame, file: join(output, `${scene}.actual.png`) }));
    const { browserVersion, network } = await withRegressionBrowser(tmp, async ({ executable, browserVersion, check }) => {
      const capture = async (options) => {
        writeJson(job, { ...options, browserExecutable: executable, scale: SCALE, imageFormat: "png" });
        await run(process.execPath, [join(TEMPLATE_DIR, "stills.mjs"), job]);
      };
      await capture({ entry: "src/index.ts", props: project.paths.timeline, publicDir: project.p("public"), frames: renderFrames(frames) });
      check();
      writeJson(portraitProps, { requestHost: deniedHost });
      await capture({ entry: "qc-browser-fixture.tsx", composition: "QcPortrait", props: portraitProps, publicDir: local, frames: renderFrames([PORTRAIT]) });
      return { browserVersion, network: check({ negative: true }) };
    });
    console.log(`Browser network: blocked ${network.blocked}`);
    const remotion = JSON.parse(readFileSync(join(TEMPLATE_DIR, "node_modules", "remotion", "package.json"))).version;
    const font = execFileSync("fc-match", ["-f", "%{family}: %{fontversion}", "Noto Sans CJK SC"], { encoding: "utf8" }).trim();
    const manifest = { remotion, browser: browserVersion, font, samples };
    if (write) mkdirSync(BASELINES, { recursive: true });
    const prior = write ? null : JSON.parse(readFileSync(MANIFEST, "utf8"));
    if (prior && JSON.stringify(prior.samples) !== JSON.stringify(samples)) throw new Error("regression sample manifest differs; check frame pairing");
    const results = [];
    for (const { scene, frame, width, height, box } of samples) {
      const file = join(output, `${scene}.actual.png`), baseline = join(BASELINES, `${scene}.png`);
      if (write) {
        copyFileSync(file, baseline);
        console.log(`wrote ${baseline}`);
        continue;
      }
      for (const image of [file, baseline]) {
        const stream = (await ffprobe(image)).streams.find((s) => s.codec_type === "video");
        if (stream?.width !== width || stream?.height !== height) throw new Error(`${image}: expected ${width}x${height} at frame ${frame}`);
      }
      const { rgb: actual } = await frameRgb(file, { width });
      const { rgb: expected } = await frameRgb(baseline, { width });
      const score = psnr(actual, expected);
      const localScore = box ? psnr(regionRgb(actual, width, box), regionRgb(expected, width, box)) : null;
      const panel = !box || [88, 145, 190].every((v, i) => Math.abs(actual[(110 * width + 25) * 3 + i] - v) <= 2);
      const pass = panel && score >= MIN_PSNR && (localScore === null || localScore >= MIN_PSNR);
      console.log(`${scene} frame ${frame}: ${score.toFixed(2)} dB${box ? ` (region ${localScore.toFixed(2)} dB)` : ""}, minimum ${MIN_PSNR} dB`);
      const result = { scene, frame, score: printable(score), ...(box && { regionScore: printable(localScore), box, localAssetVisible: panel }), pass };
      if (!pass) {
        const raw = join(tmp, "delta.rgb"), diff = join(output, `${scene}.diff.png`);
        await writeRegressionDiff(raw, diff, actual, expected, width, height);
        const reference = join(output, `${scene}.baseline.png`);
        copyFileSync(baseline, reference);
        result.evidence = { actual: file, expected: reference, diff };
      }
      results.push(result);
    }
    if (write) writeJson(MANIFEST, manifest);
    const failures = results.filter((r) => !r.pass).sort((a, b) =>
      Math.min(Number(a.score), Number(a.regionScore ?? Infinity)) - Math.min(Number(b.score), Number(b.regionScore ?? Infinity)));
    const report = { pass: !failures.length, network, environment: manifest, baseline: prior, minimumPsnr: MIN_PSNR, results, worstFailure: failures[0]?.scene ?? null };
    writeJson(join(output, "regression.json"), report);
    if (!report.pass) throw new Error(`Still regression at ${failures[0].scene} frame ${failures[0].frame}; evidence: ${output}`);
    if (!artifacts) rmSync(output, { recursive: true, force: true });
    return report;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--artifacts");
  if (at !== -1 && !args[at + 1]) throw new Error("--artifacts requires a directory");
  await postmanRegression({ write: args.includes("--write"), artifacts: at === -1 ? undefined : args[at + 1] });
}

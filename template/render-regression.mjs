import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffprobe, REMOTION_BIN, run, TEMPLATE_DIR } from "../cli/lib/core/ffmpeg.mjs";
import { loadProject, writeJson } from "../cli/lib/core/project.mjs";
import { checkProject } from "../cli/lib/review/check.mjs";
import { psnr } from "../cli/lib/review/psnr.mjs";
import { frameRgb } from "../cli/lib/vision/screen.mjs";

const ROOT = join(TEMPLATE_DIR, "..");
const BASELINES = join(ROOT, "tests", "fixtures", "postman-stills");
const MIN_PSNR = 38;
const SAMPLES = [{ scene: "hook", at: 0.15 }, { scene: "snow", at: 0.55 }];

export async function postmanRegression({ write = false } = {}) {
  if (!existsSync(REMOTION_BIN)) {
    console.log("SKIP Postman still regression: Remotion is not installed (npm run setup)");
    return { skipped: true };
  }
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
      return { frame: s.from + Math.floor(s.durationInFrames * at), file: join(tmp, `${scene}.png`), baseline: join(BASELINES, `${scene}.png`) };
    });
    const job = join(tmp, "job.json");
    writeJson(job, { entry: "src/index.ts", props: project.paths.timeline, publicDir: project.p("public"), frames, scale: 0.25, imageFormat: "png" });
    await run(process.execPath, [join(TEMPLATE_DIR, "stills.mjs"), job]);
    if (write) mkdirSync(BASELINES, { recursive: true });
    for (const { file, baseline } of frames) {
      if (write) {
        copyFileSync(file, baseline);
        console.log(`wrote ${baseline}`);
        continue;
      }
      const dimensions = async (path) => {
        const v = (await ffprobe(path)).streams.find((s) => s.codec_type === "video");
        return [v.width, v.height];
      };
      const [w, h] = await dimensions(file), [bw, bh] = await dimensions(baseline);
      if (w !== bw || h !== bh) throw new Error(`${baseline}: ${w}x${h} does not match baseline ${bw}x${bh}`);
      const { rgb: actual } = await frameRgb(file, { width: w });
      const { rgb: expected } = await frameRgb(baseline, { width: w });
      const score = psnr(actual, expected);
      console.log(`${baseline}: ${score.toFixed(2)} dB (minimum ${MIN_PSNR} dB)`);
      if (score < MIN_PSNR) throw new Error(`Postman still regression at ${baseline}`);
    }
    return { skipped: false };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) await postmanRegression({ write: process.argv.includes("--write") });

// node frames.mjs <projectDir> <outDir>: PNG stills at the P0 baseline checkpoints, plus the compiled timeline.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const R = fileURLToPath(new URL("../../../", import.meta.url));
const { run, TEMPLATE_DIR } = await import(`${R}/cli/lib/core/ffmpeg.mjs`);
const { loadProject, writeJson } = await import(`${R}/cli/lib/core/project.mjs`);
const { checkProject } = await import(`${R}/cli/lib/review/check.mjs`);
const { withRegressionBrowser } = await import(`${R}/template/regression-browser.mjs`);
const [root, out] = process.argv.slice(2).map((p) => resolve(p));
mkdirSync(out, { recursive: true });
const project = loadProject(root);
const { timeline, errors } = checkProject(project, { needTimings: true });
if (errors.length) throw new Error(errors.map((e) => e.msg).join("\n"));
const tmp = mkdtempSync(join(tmpdir(), "c2-"));
const props = join(tmp, "timeline.json");
writeJson(props, timeline);
writeFileSync(join(out, "timeline.json"), JSON.stringify(timeline));
const cps = JSON.parse(readFileSync(join(root, "plan", "baseline.json"), "utf8")).checkpoints;
const job = join(tmp, "job.json");
await withRegressionBrowser(tmp, async ({ executable, check }) => {
  writeJson(job, { entry: "src/index.ts", props, publicDir: project.p("public"), browserExecutable: executable, scale: 1, imageFormat: "png",
    frames: cps.map((c) => ({ frame: c.frame, file: join(out, c.file.split("/").pop()) })) });
  await run(process.execPath, [join(TEMPLATE_DIR, "stills.mjs"), job]);
  mkdirSync(join(out, "probe"), { recursive: true });
  writeJson(job, { entry: "src/index.ts", props, publicDir: project.p("public"), browserExecutable: executable, scale: 1, imageFormat: "png",
    contrastDir: join(out, "probe"), out: join(out, "probe", "regions.json"),
    frames: cps.map((c) => ({ frame: c.frame, scene: c.scene, file: join(out, "probe", c.file.split("/").pop()) })) });
  await run(process.execPath, [join(TEMPLATE_DIR, "stills.mjs"), job]);
  check();
});
console.log(`${root}: ${cps.length} frames → ${out}`);

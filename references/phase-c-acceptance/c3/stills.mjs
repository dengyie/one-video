// node stills.mjs <projectDir> <outDir> <frames.json>: PNG stills of the compiled timeline at [{frame, name}].
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const R = fileURLToPath(new URL("../../../", import.meta.url));
const { run, TEMPLATE_DIR } = await import(`${R}/cli/lib/core/ffmpeg.mjs`);
const { loadProject, writeJson } = await import(`${R}/cli/lib/core/project.mjs`);
const { checkProject } = await import(`${R}/cli/lib/review/check.mjs`);
const { withRegressionBrowser } = await import(`${R}/template/regression-browser.mjs`);
const [root, out, list] = process.argv.slice(2).map((p) => resolve(p));
mkdirSync(out, { recursive: true });
const project = loadProject(root);
const { timeline, errors } = checkProject(project, { needTimings: true });
if (errors.length) throw new Error(errors.map((e) => e.msg).join("\n"));
const tmp = mkdtempSync(join(tmpdir(), "c3-"));
const props = join(tmp, "timeline.json");
writeJson(props, timeline);
writeFileSync(join(out, "timeline.json"), JSON.stringify(timeline));
const frames = JSON.parse(readFileSync(list, "utf8")).map((f) => ({ frame: f.frame, file: join(out, `${f.name}.png`) }));
const job = join(tmp, "job.json");
await withRegressionBrowser(tmp, async ({ executable, check }) => {
  writeJson(job, { entry: "src/index.ts", props, publicDir: project.p("public"), browserExecutable: executable, scale: 1, imageFormat: "png", frames });
  await run(process.execPath, [join(TEMPLATE_DIR, "stills.mjs"), job]);
  check();
});
console.log(`${root}: ${frames.length} frames → ${out}`);

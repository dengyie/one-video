// Stills for onevideo stills / preview: one bundle for the whole batch (the CLI re-bundles per
// still), and with `probe` the overlay and text boxes each frame logs (src/engine/probe.ts).
// Usage: node stills.mjs <job.json>; job = { entry, props, publicDir, scale, probe, frames: [{ frame, file }], out }.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";

const job = JSON.parse(readFileSync(process.argv[2], "utf8"));
const serveUrl = await bundle({ entryPoint: resolve(import.meta.dirname, job.entry), publicDir: job.publicDir });
const inputProps = { ...JSON.parse(readFileSync(job.props, "utf8")), ...(job.probe && { probe: true }), ...(job.contrastDir && { contrastProbe: "measure" }) };
const id = job.composition ?? "OneVideo";
const browserOptions = job.browserExecutable ? { browserExecutable: job.browserExecutable } : {};
const composition = await selectComposition({ serveUrl, id, inputProps, ...browserOptions });
const backgroundProps = job.contrastDir && { ...inputProps, probe: false, contrastProbe: "background" };
const backgroundComposition = backgroundProps && await selectComposition({ serveUrl, id, inputProps: backgroundProps, ...browserOptions });
const probes = [];
for (const { frame, file, scene } of job.frames) {
  const logs = [];
  const contrast = [];
  const options = {
    composition, serveUrl, inputProps, frame, output: file, imageFormat: job.imageFormat ?? "jpeg", scale: job.scale ?? 0.5, overwrite: true, ...browserOptions,
  };
  const collect = (prefix, value, to) => {
    if (value.startsWith(prefix)) to.push(JSON.parse(value.slice(prefix.length)));
  };
  await renderStill({
    ...options,
    onBrowserLog: ({ text }) => { collect("ONEVIDEO_PROBE ", text, logs); collect("ONEVIDEO_CONTRAST ", text, contrast); },
  });
  // React may commit a frame more than once; the last log is the frame as captured.
  const last = new Map(logs.map((p) => [p.scene, p]));
  let background, regions;
  if (job.contrastDir) {
    regions = contrast.findLast((sample) => sample.frame === frame)?.regions;
    if (!regions) throw new Error(`missing contrast probe for frame ${frame}`);
    if (regions.length) {
      background = join(job.contrastDir, `contrast-${frame}.png`);
      await renderStill({ ...options, composition: backgroundComposition, inputProps: backgroundProps, output: background, imageFormat: "png" });
    }
  }
  probes.push({ frame, file, scene, scenes: [...last.values()], regions, background });
  console.log(`✓ ${file}`);
}
if (job.out) writeFileSync(job.out, JSON.stringify(probes));

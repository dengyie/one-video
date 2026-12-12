import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileSha256 } from "../cli/lib/core/content-hash.mjs";
import { frameRgb } from "../cli/lib/vision/screen.mjs";
import { cubeTransform, isIdentityCube, parseCube } from "../shared/cube.mjs";
import { createFixtures, recordHandoff } from "./fixtures/grading-f0/generate.mjs";
import { sampleBoxMeanRgb } from "./fixtures/video-v0/numbered-clip.mjs";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";

const run = promisify(execFile);
const golden = new URL("./fixtures/grading-f0/manifest.json", import.meta.url);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-grading-f0-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, inputs: createFixtures(root) };
}

test("F0 regenerates the frozen inputs, patch references and fixture hashes offline", async (t) => {
  const { root, inputs } = fixture(t);
  assert.deepEqual(readFileSync(join(root, "grading-f0-inputs.json")), readFileSync(golden));
  for (const { file, sha256 } of inputs.inputs) assert.equal(fileSha256(join(root, file)), sha256, file);

  const readCube = (variant) => parseCube(readFileSync(join(root, "public", inputs.cases[variant].chart.lut.file), "utf8"));
  assert.equal(isIdentityCube(readCube("identity")), true);
  const steep = readCube("steep");
  assert.equal(isIdentityCube(steep), false);
  const apply = cubeTransform(steep);
  for (const { id, off, identity, steep: expected } of inputs.samples.chart.regions) {
    assert.deepEqual(identity, off, id);
    const pixel = Uint8ClampedArray.of(...off, 255);
    apply(pixel);
    assert.deepEqual([...pixel], [...expected, 255], id);
  }

  const { regions, size: [width] } = inputs.samples.depth;
  const mask = await frameRgb(join(root, "public/depth.depth.png"), { width });
  for (const { id, roi, mask: value } of regions) assert.deepEqual(sampleBoxMeanRgb(mask.rgb, width, roi), [value, value, value], id);
});

test("F0 records lossless ROI references against the same V4 manifest in both aspects", {
  skip: skipMissingTemplate(join(ROOT, "template/node_modules/@remotion/renderer"), "requires Remotion and Chromium"),
  timeout: 180_000,
}, async (t) => {
  const { root, inputs } = fixture(t);
  try {
    await run(process.execPath, [join(ROOT, "cli/onevideo.mjs"), "video-handoff"], { cwd: root });
  } catch (e) { assert.fail(`${e.stdout}\n${e.stderr}`); }
  const out = join(root, "out/video-handoff");
  const [pack] = readdirSync(out);
  const manifest = join(out, pack, "manifest.json");
  const evidence = await recordHandoff(root, manifest);
  assert.equal(pack, `v1-${evidence.handoff.sha256}`);
  assert.equal(evidence.inputsSha256, fileSha256(golden));
  assert.deepEqual(evidence.cuts.map(({ aspect }) => aspect), ["16:9", "9:16"]);
  for (const cut of evidence.cuts) {
    const [chart, archive, depth] = cut.frames;
    assert.deepEqual(cut.frames.map(({ scene, frame }) => [scene, frame]), [["chart", 6], ["archive", 18], ["depth", 30]]);
    assert.deepEqual(chart.regions.map(({ off }) => off), inputs.samples.chart.regions.map(({ off }) => off), cut.aspect);
    assert.ok(archive.regions[0].off[0] > archive.regions[1].off[0], cut.aspect);
    assert.ok(depth.regions[0].off[1] > depth.regions[1].off[1], cut.aspect);
  }
  const frame = evidence.cuts[0].frames[0];
  appendFileSync(join(dirname(manifest), frame.file), "modified");
  await assert.rejects(recordHandoff(root, manifest), { message: `SHA-256 mismatch: ${frame.file}` });
});

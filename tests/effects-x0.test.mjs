import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileSha256 } from "../cli/lib/core/content-hash.mjs";
import { boundaryFrames, boundaryWindow, createFixtures, recordHandoff } from "./fixtures/effects-x0/generate.mjs";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";

const run = promisify(execFile);
const golden = new URL("./fixtures/effects-x0/manifest.json", import.meta.url);
const LABELS = ["before", "first", "mid", "last", "after"];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-effects-x0-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, inputs: createFixtures(root) };
}

test("X0 five-frame window brackets the overlap and collapses on a hard cut", () => {
  assert.deepEqual(boundaryFrames(30, 6, 3), { before: 26, first: 27, mid: 30, last: 32, after: 33 });
  assert.deepEqual(boundaryFrames(405, 21, 10), { before: 394, first: 395, mid: 405, last: 415, after: 416 });
  assert.deepEqual(boundaryFrames(128, 0, 0), { before: 127, first: 128, mid: 128, last: 128, after: 129 });
});

test("X0 regenerates the frozen inputs and compiles every boundary group on the v1 timeline", async (t) => {
  const { root, inputs } = fixture(t);
  assert.deepEqual(readFileSync(join(root, "effects-x0-inputs.json")), readFileSync(golden));
  for (const { file, sha256 } of inputs.inputs) assert.equal(fileSha256(join(root, file)), sha256, file);
  assert.deepEqual(inputs.boundaries.map(({ group }) => group),
    ["short-scene", "same-device", "inherited-world", "evidence-drill", "chapter-change"]);

  // P0's real cuts: the hard cut matches the V0 baseline, the chapter wipe uses the same theme recipe as the fixture.
  const baselines = JSON.parse(readFileSync(join(ROOT, inputs.p0.baselines.file), "utf8"));
  assert.equal(fileSha256(join(ROOT, inputs.p0.baselines.file)), inputs.p0.baselines.sha256);
  for (const { file, sha256 } of inputs.p0.sourceFiles) assert.equal(fileSha256(join(ROOT, file)), sha256, file);
  const [cut] = baselines.p0.hardCuts;
  assert.deepEqual(inputs.p0.boundaries[0].frames, { before: cut.leftFrame, first: cut.rightFrame, mid: cut.cutFrame, last: cut.cutFrame, after: cut.cutFrame + 1 });
  assert.deepEqual(inputs.p0.boundaries.map(({ cutFrame }) => cutFrame), baselines.p0.sceneCuts.slice(1).map(({ from }) => from));
  const p0Chapter = inputs.p0.boundaries.find(({ group }) => group === "chapter-change");
  const chapter = inputs.boundaries.find(({ group }) => group === "chapter-change");
  assert.deepEqual(p0Chapter.transition, { type: chapter.expect.type, frames: chapter.expect.frames, lead: chapter.expect.lead });

  try {
    await run(process.execPath, [join(ROOT, "cli/onevideo.mjs"), "timeline"], { cwd: root });
  } catch (e) { assert.fail(`${e.stdout}\n${e.stderr}`); }
  const timeline = JSON.parse(readFileSync(join(root, "plan/timeline.json"), "utf8"));
  assert.equal(timeline.version, 1);
  assert.equal("effects" in timeline, false);
  assert.deepEqual(timeline.sfx ?? [], []);
  for (const spec of inputs.boundaries) {
    const { transition, frames } = boundaryWindow(timeline, spec);
    assert.equal(transition.type, spec.expect.type, spec.group);
    assert.deepEqual(Object.keys(frames), LABELS, spec.group);
  }
  // The short scene caps the 0.5 s fade at 40% of its 15 frames.
  const short = timeline.scenes.find(({ id }) => id === "short-b");
  assert.equal(short.durationInFrames, 15);
  assert.equal(short.transitionIn.frames, Math.floor(short.durationInFrames * 0.4));
});

test("X0 refuses inputs that drift from the frozen manifest", async (t) => {
  const { root } = fixture(t);
  writeFileSync(join(root, "public/subject-a.png"), "tampered");
  await assert.rejects(recordHandoff(root, join(root, "missing/manifest.json")), /SHA-256 mismatch: public\/subject-a\.png/);
});

test("X0 records five measured boundary frames per group in both aspects from one V4 handoff", {
  skip: skipMissingTemplate(join(ROOT, "template/node_modules/@remotion/renderer"), "requires Remotion and Chromium"),
  timeout: 300_000,
}, async (t) => {
  const { root, inputs } = fixture(t);
  try {
    await run(process.execPath, [join(ROOT, "cli/onevideo.mjs"), "video-handoff"], { cwd: root });
  } catch (e) { assert.fail(`${e.stdout}\n${e.stderr}`); }
  const out = join(root, "out/video-handoff");
  const [pack] = readdirSync(out);
  const evidence = await recordHandoff(root, join(out, pack, "manifest.json"));
  assert.equal(pack, `v1-${evidence.handoff.sha256}`);
  assert.equal(evidence.inputsSha256, fileSha256(golden));
  assert.deepEqual(evidence.cuts.map(({ aspect }) => aspect), ["16:9", "9:16"]);

  for (const cut of evidence.cuts) {
    assert.deepEqual(cut.boundaries.map(({ group }) => group), inputs.boundaries.map(({ group }) => group));
    const at = (group) => Object.fromEntries(cut.boundaries.find((b) => b.group === group).samples.map((s) => [s.label, s]));
    for (const boundary of cut.boundaries) {
      assert.deepEqual(boundary.samples.map(({ label }) => label), LABELS, `${cut.aspect} ${boundary.group}`);
      for (const sample of boundary.samples) {
        assert.equal(fileSha256(join(root, evidence.frameDir, sample.file)), sample.sha256, sample.file);
        for (const text of sample.texts) {
          assert.equal(text.inFrameSafe, true, `${cut.aspect} ${sample.frame} ${text.text}`);
          assert.equal(text.clearsCaption, true, `${cut.aspect} ${sample.frame} ${text.text}`);
        }
      }
      const { before, after } = Object.fromEntries(boundary.samples.map((s) => [s.label, s]));
      const { out = before.foreground.shared } = before.foreground;
      assert.ok(out.coverage > 0, `${cut.aspect} ${boundary.group} outgoing subject`);
      const incoming = after.foreground.in ?? after.foreground.shared;
      if (incoming) assert.ok(incoming.coverage > 0, `${cut.aspect} ${boundary.group} incoming subject`);
      assert.ok((after.background.in ?? after.background.shared).coverage > 0, `${cut.aspect} ${boundary.group} incoming background`);
    }
    // Same device: a cut with no residue of the outgoing screen.
    const device = at("same-device");
    assert.ok(device.first.foreground.out.coverage < 0.001 && device.first.foreground.in.coverage > 0);
    // Inherited world: the carried item is one shared layer that holds its place through the fade.
    const world = at("inherited-world");
    const [x0, y0] = world.before.foreground.shared.center;
    for (const label of LABELS) {
      assert.deepEqual(Object.keys(world[label].foreground), ["shared"], label);
      const [x, y] = world[label].foreground.shared.center;
      assert.ok(Math.abs(x - x0) < 0.02 && Math.abs(y - y0) < 0.02, label);
    }
    // Chapter: the incoming backdrop has replaced the letterboxed lead-in by the end of the wipe.
    const chapter = at("chapter-change");
    assert.equal(chapter.after.background.out.coverage, 0);
  }
});

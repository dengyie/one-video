import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { writeJson } from "../cli/lib/core/project.mjs";
import { portraitStillsSamples } from "../cli/lib/review/preview-samples.mjs";
import { CLIP_HEIGHT, CLIP_WIDTH, createNumberedClip, encodeRgbPng, renderNumberedRgb } from "./fixtures/video-v0/numbered-clip.mjs";
import { estimatedTimings, ROOT, skipMissingTemplate } from "./helpers.mjs";

const run = promisify(execFile);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const cli = join(ROOT, "cli/onevideo.mjs");

test("V4 exports one reproducible pair of actual cuts, source lists and lossless frames, not a human acceptance", {
  skip: skipMissingTemplate(join(ROOT, "template/node_modules/@remotion/renderer"), "requires Remotion and Chromium"),
  timeout: 180_000,
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "ov-v4-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = { name: "v4-test", title: "Handoff", pipeline: "data-explainer", aspect: "16:9", width: 320, height: 180, fps: 24, style: "midnight-data" };
  const script = {
    title: "Handoff",
    scenes: [{ id: "first", narration: "Watch the test card.", question: "What is on the screen?" }, { id: "second" }, { id: "swaps" }],
  };
  const source = { title: "Numbered synthetic frame" };
  const asset = { id: "card", kind: "image", file: "card.png", source: source.title, license: "own" };
  const alternate = { ...asset, id: "alternate", file: "alternate.png", source: "Alternate synthetic frame" };
  const clip = await createNumberedClip(join(root, "public"), { fps: 24, withSeq: true });
  const sequenceFile = (i) => join(root, "public", clip.seq, `${String(i).padStart(4, "0")}.jpg`);
  const sequenceDigest = () => sha256(Array.from({ length: clip.frames }, (_, i) => sha256(readFileSync(sequenceFile(i + 1)))).join(""));
  const storyboard = {
    scenes: [
      { id: "first", type: "media", enter: "cut", exit: "cut", props: { asset: "card", portraitFit: "contain" },
        shots: [{ at: 0, zoom: 1 }, { at: 0.5, cut: true, zoom: 1.25, evidence: [{ claim: "card", shows: "Test pattern" }] }] },
      { id: "second", type: "footage", enter: "cut", exit: "cut", duration: 0.5, shots: "auto", props: { asset: clip.id } },
      { id: "swaps", type: "match-cut", enter: "cut", exit: "cut", duration: 2,
        props: { items: [{ asset: "card" }, { asset: "card", at: 0.625 }, { asset: "alternate", at: 0.25 }, { asset: "card" }] } },
    ],
  };
  const timings = await estimatedTimings(script, config);
  mkdirSync(join(root, "public/audio"), { recursive: true });
  const wav = join(root, "public", timings.scenes.first.file);
  writeWav(wav, { channels: 1, sampleRate: 24000, samples: new Int16Array(Math.round(timings.scenes.first.duration * 24000)) });
  const png = encodeRgbPng(renderNumberedRgb(1), CLIP_WIDTH, CLIP_HEIGHT);
  writeFileSync(join(root, "public/card.png"), png);
  writeFileSync(join(root, "public/alternate.png"), encodeRgbPng(renderNumberedRgb(8), CLIP_WIDTH, CLIP_HEIGHT));
  for (const [file, value] of Object.entries({
    "onevideo.json": config, "plan/script.json": script, "plan/storyboard.json": storyboard,
    "plan/timings.json": timings, "plan/assets.json": { items: [asset, alternate, { id: clip.id, kind: "video", file: clip.file, source: "Numbered clip", license: "own" }] },
    "plan/research.json": { topic: "Fixture", asOf: "2025-01-01", facts: [{ id: "card", claim: "Synthetic test card", source }] },
  })) writeJson(join(root, file), value);

  const invoke = async () => {
    try { return await run(process.execPath, [cli, "video-handoff"], { cwd: root }); }
    catch (e) { assert.fail(`${e.stdout}\n${e.stderr}`); }
  };
  await invoke();
  const parent = join(root, "out/video-handoff");
  const [pack] = readdirSync(parent);
  const read = (file) => readFileSync(join(parent, pack, file));
  const manifestBytes = read("manifest.json");
  assert.equal(pack, `v1-${sha256(manifestBytes)}`);
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.imageFormat, "png");
  assert.deepEqual(manifest.acceptance, { stillsReplaceFullFilm: false, humanViewingRequired: ["D3", "U6b"] });
  assert.deepEqual(manifest.narration, [{ file: "public/audio/first.wav", sha256: sha256(readFileSync(wav)) }]);
  assert.deepEqual(manifest.cuts.map((cut) => cut.aspect), ["16:9", "9:16"]);
  const clocks = [];
  for (const cut of manifest.cuts) {
    for (const entry of [cut.timeline, cut.shotSources, ...cut.frames]) {
      assert.equal(entry.version, 1);
      assert.equal(entry.sha256, sha256(read(entry.file)));
    }
    const timeline = JSON.parse(read(cut.timeline.file));
    assert.equal(timeline.version, 1);
    assert.equal(timeline.aspect, cut.aspect);
    assert.deepEqual([timeline.width, timeline.height], cut.aspect === "16:9" ? [320, 180] : [1080, 1920]);
    clocks.push(timeline.scenes.map(({ id, from, durationInFrames, audio }) => ({ id, from, durationInFrames, audio })));
    const list = JSON.parse(read(cut.shotSources.file));
    assert.equal(list.version, 1);
    assert.equal(list.aspect, timeline.aspect);
    assert.deepEqual(list.scenes[0].shots, timeline.scenes[0].shots);
    assert.deepEqual(list.scenes[0].evidence, [{ shot: 1, claim: "card", shows: "Test pattern", source }]);
    assert.deepEqual(list.scenes[0].assets, ["card"]);
    const card = list.sources.find(({ id }) => id === asset.id);
    assert.equal(card.source, asset.source);
    assert.equal(card.license, asset.license);
    assert.equal(card.sha256, sha256(png));
    assert.deepEqual(list.sources.find(({ id }) => id === clip.id).frameSequence, {
      directory: `public/${clip.seq}`, frames: clip.frames, sha256: sequenceDigest(),
    });
    assert.equal(list.scenes[0].ranges.length, 2);
    const rendered = new Map(cut.frames.map((frame) => [frame.frame, frame]));
    assert.equal(rendered.size, cut.frames.length);
    assert.ok(rendered.get(11).reasons.includes("before-cut"));
    assert.ok(rendered.get(12).reasons.includes("after-cut"));
    const swaps = list.scenes.find(({ id }) => id === "swaps");
    assert.deepEqual(swaps.ranges.map(({ from, end }) => [from - swaps.from, end - swaps.from]), [[0, 6], [6, 36], [36, 48]]);
    for (const offset of [6, 36]) {
      const before = rendered.get(swaps.from + offset - 1), after = rendered.get(swaps.from + offset);
      assert.ok(before.reasons.includes("before-cut"));
      assert.ok(after.reasons.includes("after-cut"));
      assert.notEqual(before.sha256, after.sha256);
    }
    const preview = portraitStillsSamples(timeline, [], ["swaps"]);
    assert.ok(preview.frames.every(({ reasons }) => !reasons.includes("before-cut") && !reasons.includes("after-cut")));
    for (const scene of list.scenes) {
      assert.ok(rendered.get(scene.from).reasons.includes("scene-start"));
      assert.ok(rendered.get(scene.end - 1).reasons.includes("scene-end"));
      for (const { midpoint } of scene.ranges) assert.ok(rendered.get(midpoint).reasons.includes("shot-midpoint"));
    }
    for (const frame of cut.frames) {
      const bytes = read(frame.file);
      assert.equal(bytes.toString("ascii", 12, 16), "IHDR");
      assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [cut.width, cut.height]);
    }
    assert.notEqual(rendered.get(11).sha256, rendered.get(12).sha256);
  }
  assert.deepEqual(clocks[0], clocks[1]);
  assert.deepEqual(readdirSync(join(root, "plan")).filter((file) => /^(timeline|timings)/.test(file)), ["timings.json"]);
  await invoke();
  assert.deepEqual(readdirSync(parent), [pack]);
  assert.deepEqual(read("manifest.json"), manifestBytes);

  writeFileSync(sequenceFile(2), readFileSync(sequenceFile(3)));
  await invoke();
  const updatedPack = readdirSync(parent).find((entry) => entry !== pack);
  assert.ok(updatedPack, "an unsampled JPEG changes the handoff identity");
  const updated = JSON.parse(readFileSync(join(parent, updatedPack, "manifest.json")));
  for (const [i, cut] of updated.cuts.entries()) {
    assert.deepEqual(cut.timeline, manifest.cuts[i].timeline);
    assert.deepEqual(cut.frames, manifest.cuts[i].frames, "the edited JPEG was not sampled");
    const before = JSON.parse(read(manifest.cuts[i].shotSources.file)).sources.find(({ id }) => id === clip.id);
    const after = JSON.parse(readFileSync(join(parent, updatedPack, cut.shotSources.file))).sources.find(({ id }) => id === clip.id);
    assert.equal(after.sha256, before.sha256, "the original MP4 did not change");
    assert.notEqual(after.frameSequence.sha256, before.frameSequence.sha256);
    assert.equal(after.frameSequence.sha256, sequenceDigest());
  }

  rmSync(join(root, "public/card.png"));
  await assert.rejects(run(process.execPath, [cli, "video-handoff"], { cwd: root }), (error) => {
    assert.match(error.stdout, /file missing: public\/card\.png/);
    assert.match(error.stderr, /16:9: fix 1 pre-compose error/);
    return true;
  });
  assert.deepEqual(readdirSync(parent), [pack, updatedPack].sort());
});

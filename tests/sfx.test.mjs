import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "../cli/lib/core/project.mjs";
import { estimatedTimings, example, ROOT } from "./helpers.mjs";

function projectWithTimings(t) {
  const ex = example({ media: [] });
  t.after(() => rmSync(ex.root, { recursive: true, force: true }));
  const path = (...parts) => join(ex.root, ...parts);
  const run = (...args) => execFileSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), ...args], { cwd: ex.root, encoding: "utf8" });
  const config = { ...ex.config, music: { enabled: false }, sfx: {}, tts: { provider: "fish-s3", unit: "scene" } };
  for (const sb of ex.storyboard.scenes) delete sb.sfx;
  const save = () => {
    writeJson(path("onevideo.json"), config);
    writeJson(path("plan", "script.json"), ex.script);
    writeJson(path("plan", "storyboard.json"), ex.storyboard);
    writeJson(path("plan", "assets.json"), ex.fetchedAssets);
  };
  const time = async () => writeJson(path("plan", "timings.json"), await estimatedTimings(ex.script, config));
  return { ...ex, path, run, config, save, time };
}

test("sfx prepares the resolved cues and records their placements without preparing music", (t) => {
  const ex = example({ media: [] });
  t.after(() => rmSync(ex.root, { recursive: true, force: true }));
  const path = (...parts) => join(ex.root, ...parts);
  const run = (...args) => execFileSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), ...args], { cwd: ex.root, encoding: "utf8" });
  const config = { ...ex.config, sfx: { transition: "synth:whoosh", volume: 0.5 } };
  for (const sb of ex.storyboard.scenes) delete sb.sfx;
  ex.storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: 0 }];
  writeJson(path("onevideo.json"), config);
  writeJson(path("plan", "script.json"), ex.script);
  writeJson(path("plan", "storyboard.json"), ex.storyboard);
  writeJson(path("plan", "assets.json"), ex.fetchedAssets);

  run("sfx");
  const fx = path("public", "sfx", "synth-tick.wav");
  const manifestFile = path("plan", "audio", "main.json");
  assert.ok(existsSync(fx));
  assert.ok(!existsSync(manifestFile));
  writeJson(path("plan", "timings.json"), ex.timings);
  run("sfx", "synth:pop");
  assert.ok(existsSync(path("public", "sfx", "synth-pop.wav")));
  assert.ok(!existsSync(path("public", "music")));
  assert.ok(!existsSync(path("plan", "timeline.json")));

  const stage = readFileSync(manifestFile, "utf8");
  const manifest = JSON.parse(stage);
  const sfx = manifest.tracks.find((track) => track.role === "sfx");
  assert.equal(sfx.assets.find((asset) => asset.path === "public/sfx/synth-tick.wav").sha256,
    createHash("sha256").update(readFileSync(fx)).digest("hex"));
  assert.ok(!sfx.assets.some((asset) => asset.path.endsWith("synth-pop.wav")));
  run("timeline", "--force");
  assert.equal(readFileSync(manifestFile, "utf8"), stage);
  const timeline = readJson(path("plan", "timeline.json"));
  assert.equal(timeline.music, null);
  assert.equal(sfx.placements.length, timeline.sfx.length);
  assert.ok(sfx.placements.length > 1);
  for (const [i, cue] of timeline.sfx.entries()) {
    const at = Math.round(cue.at * timeline.fps);
    assert.equal(sfx.placements[i].startSample, Math.round(at * 48000 / timeline.fps));
    assert.equal(sfx.placements[i].endSample,
      Math.round(Math.min(timeline.totalFrames, at + Math.round(cue.duration * timeline.fps) + 2) * 48000 / timeline.fps));
  }

  writeJson(path("onevideo.json"), { ...config, music: { enabled: false } });
  assert.match(run("music", "--sfx", "synth:riser"), /music disabled/);
  assert.ok(existsSync(path("public", "sfx", "synth-riser.wav")));
});

test("edited narration warms unresolved SFX without overwriting the last manifest", async (t) => {
  const { path, run, script, storyboard, save, time } = projectWithTimings(t);
  save();
  await time();
  run("sfx");
  const manifest = path("plan", "audio", "main.json");
  const original = readFileSync(manifest, "utf8");
  const phrase = "新旁白提示";
  script.scenes[0].narration += phrase + "。";
  storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: phrase }];
  save();
  run("sfx");
  assert.ok(existsSync(path("public", "sfx", "synth-tick.wav")), "asset for the unresolved phrase was not prepared");
  assert.equal(readFileSync(manifest, "utf8"), original);
  await time();
  const timeline = run("timeline", "--force");
  assert.doesNotMatch(timeline, /sfx "synth:tick" missing/);
  assert.equal(readJson(manifest).tracks.find((track) => track.role === "sfx").placements.length, 1);
});

test("first alternate-aspect SFX prepares a manifest from reusable main narration", async (t) => {
  const { path, run, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: 0 }];
  save();
  await time();
  const main = readFileSync(path("plan", "timings.json"), "utf8");
  run("sfx", "--aspect", "9:16");
  const variant = readJson(path("plan", "timings.9x16.json"));
  assert.equal(variant.derivedFrom, "plan/timings.json");
  assert.equal(variant.scenes.hook.file, JSON.parse(main).scenes.hook.file);
  assert.equal(readFileSync(path("plan", "timings.json"), "utf8"), main);
  const manifest = readJson(path("plan", "audio", "main-9x16.json"));
  assert.equal(manifest.cutId, "main-9x16");
  assert.equal(manifest.tracks.find((track) => track.role === "sfx").placements.length, 1);
  assert.ok(!existsSync(path("plan", "audio", "main.json")));
});

test("alternate-aspect SFX can warm assets without synthesizing when timings cannot be reused", async (t) => {
  const { path, run, script, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: 0 }];
  save();
  await time();
  script.scenes[0].narration += "新旁白。";
  save();
  run("sfx", "--aspect", "9:16");
  assert.ok(existsSync(path("public", "sfx", "synth-tick.wav")));
  assert.ok(!existsSync(path("plan", "timings.9x16.json")));
  assert.ok(!existsSync(path("plan", "audio", "main-9x16.json")));
});

test("first alternate-aspect SFX warms assets when the voice reference is missing", async (t) => {
  const { root, path, config, storyboard, save, time } = projectWithTimings(t);
  storyboard.scenes[0].sfx = [{ sound: "synth:tick", at: 0 }];
  await time();
  config.tts = { provider: "qwen3-tts-local", ref: "missing.wav", refText: "Reference transcript." };
  save();
  const { status, stderr } = spawnSync(process.execPath, [join(ROOT, "cli/onevideo.mjs"), "sfx", "--aspect", "9:16"], { cwd: root, encoding: "utf8" });
  assert.equal(status, 0, stderr);
  assert.match(stderr, /⚠ .*tts\.ref: no file missing\.wav/);
  assert.ok(existsSync(path("public", "sfx", "synth-tick.wav")));
  assert.ok(!existsSync(path("plan", "timings.9x16.json")));
  assert.ok(!existsSync(path("plan", "audio", "main-9x16.json")));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "../cli/lib/core/project.mjs";
import { example, ROOT } from "./helpers.mjs";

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

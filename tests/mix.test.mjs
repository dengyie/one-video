import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparePcm, mixFfmpeg, readFloatPcm } from "../cli/lib/audio/mix-compare.mjs";
import { buildShadowMix } from "../cli/lib/audio/mix.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { ffprobe } from "../cli/lib/core/ffmpeg.mjs";
import { readJson, writeJson, loadProject } from "../cli/lib/core/project.mjs";
import { writeQcBounds } from "../cli/lib/core/qc-bounds.mjs";
import { withAspect } from "../cli/lib/timeline/aspect.mjs";
import { recordAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { ROOT } from "./helpers.mjs";

const rate = 48000;

test("mix aligns impulses, loops and ducks music, applies common master gain, and rejects stale inputs", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "onevideo-mix-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = (...parts) => join(root, ...parts);
  writeJson(path("onevideo.json"), { name: "mix-test", qc: { loudness: { target: -20, maxTruePeak: -2 } } });
  const voice = "audio/take.wav", music = "music/bed.wav", sfx = "sfx/impact.wav";
  const impulse = new Int16Array(rate).fill(0);
  impulse[0] = 20000;
  const put = (src, samples) => writeWav(path("public", src), { samples, channels: 1, sampleRate: rate });
  put(voice, impulse);
  put(sfx, impulse);
  const bed = new Int16Array(rate * 3 / 2).fill(8000);
  bed.fill(16000, 0, rate / 2);
  put(music, bed);
  const timeline = {
    fps: 30, totalFrames: 120, duration: 4, narration: [[1.5, 2.5]],
    scenes: [{ id: "voice", audio: voice, from: 30, durationInFrames: 45 }],
    music: { src: music, offset: 0.5, volume: 0.5, duckTo: 0.1, fade: 0.5 },
    sfx: [{ src: sfx, sound: "impact", at: 1, volume: 0.5 }],
  };
  const project = loadProject(root);
  const ref = await recordAudioManifest(project, timeline, { snapshot: true });
  assert.ok(ref);
  const command = (...args) => {
    const run = spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), "mix", ...args], { cwd: root, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stderr;
  };
  const out = (name, cut = "main") => path("out", "mix", cut, name);
  assert.equal(command(), "");
  const pcm = (name) => readFloatPcm(out(`${name}.wav`));
  const [narration, score, effects, legacy] = ["voice", "music", "sfx", "legacy"].map(pcm);
  for (const samples of [narration, score, effects, legacy]) assert.equal(samples.length, 2 * rate * 4);
  for (const stem of [narration, effects]) {
    assert.equal(stem[2 * rate - 2], 0);
    assert.ok(stem[2 * rate] > 0.15);
    assert.equal(stem[2 * rate + 2], 0);
  }
  assert.equal(score[0], 0);
  assert.ok(Math.abs(score[2 * rate] - score[2 * rate * 3]) < 0.002);
  assert.ok(score[2 * rate * 2] < score[2 * rate] / 3);
  assert.ok(score[2 * rate] > 0.08 && score[2 * rate] < 0.09);
  const master = pcm("master");
  const mastered = ["master-voice", "master-music", "master-sfx"].map(pcm);
  for (let i = 0; i < legacy.length; i++) {
    assert.ok(Math.abs(legacy[i] - (narration[i] + score[i] + effects[i])) < 1e-7);
    assert.ok(Math.abs(master[i] - (mastered[0][i] + mastered[1][i] + mastered[2][i])) < 1e-7);
  }
  const video = path("excerpt.mp4");
  await mixFfmpeg(["-v", "error", "-i", out("legacy.wav"), "-ss", "1", "-t", "2", "-c:a", "aac", video]);
  writeQcBounds(video, { step: 1, samples: [], audio: { ...ref, frames: [30, 89] } });
  assert.equal(command("--compare", video), "");
  const report = readJson(out("report.json"));
  assert.equal(report.master.targetLufs, -20);
  assert.equal(report.master.pcmTruePeakDbtp, -2);
  assert.equal(report.comparison.startSample, rate);
  assert.equal(report.comparison.endSample, rate * 3);
  assert.ok(Math.abs(report.comparison.alignment.offsetSamples) <= 48);
  assert.ok(report.comparison.alignment.correlation > 0.9);
  const before = readFileSync(out("report.json"));
  await recordAudioManifest(withAspect(project, "9:16"), timeline);
  assert.equal(command("--aspect", "9:16"), "");
  assert.ok(existsSync(out("report.json", "main-9x16")));
  writeJson(path("plan", "storyboard.json"), { scenes: [] });
  assert.match(command(), /manifest is stale/);
  put(voice, new Int16Array(impulse.length).fill(77));
  assert.match(command("--compare", video), /SHA-256 changed/);
  rmSync(path("public", voice));
  assert.match(command("--compare", video), /missing or inaccessible source/);
  assert.deepEqual(readFileSync(out("report.json")), before);
});

test("mix rejects a manifest recorded before music prepared a soundtrack", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "onevideo-mix-new-music-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeJson(join(root, "onevideo.json"), { name: "mix-new-music" });
  const project = loadProject(root);
  assert.ok(await recordAudioManifest(project, { fps: 30, totalFrames: 60, scenes: [] }));
  const run = (...args) => {
    const result = spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stderr;
  };
  assert.equal(run("mix"), "");
  const report = join(root, "out", "mix", "main", "report.json");
  const before = readFileSync(report);
  assert.equal(run("music", "--duration", "2"), "");
  assert.ok(existsSync(join(root, "public", "music", "bgm.wav")));
  assert.match(run("mix"), /manifest is stale/);
  assert.deepEqual(readFileSync(report), before);
});

test("mix matches Remotion's first audible frame and presentation delay on an untrimmed loop", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "onevideo-mix-delayed-music-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src = "music/bed.mp4";
  const file = join(root, "public", src);
  mkdirSync(join(root, "public", "music"), { recursive: true });
  await mixFfmpeg(["-v", "error", "-itsoffset", "0.085333333", "-f", "lavfi",
    "-i", `sine=frequency=777:sample_rate=${rate}:duration=1.3786666667`, "-c:a", "aac", file]);
  const { streams: [stream] } = await ffprobe(file);
  const delay = Math.round(Number(stream.start_time) * rate);
  assert.ok(delay > 0);
  writeJson(join(root, "onevideo.json"), { name: "mix-delayed", music: { file: src } });
  const project = loadProject(root);
  const ref = await recordAudioManifest(project, {
    fps: 30, totalFrames: 72, duration: 2.4, scenes: [],
    music: { src, offset: 0, volume: 0.5, duckTo: 0.5, fade: 0.02 },
  }, { snapshot: true });
  const manifest = readJson(join(root, ref.path));
  const output = join(root, "out", "mix");
  await buildShadowMix({ root, output, manifest, digest: ref.sha256 });
  const pcm = readFloatPcm(join(output, "music.wav"));
  const frame = rate / 30;
  const loop = 42 * frame;
  assert.equal(manifest.tracks[0].assets[0].samples, loop);
  assert.equal(pcm.findIndex((value) => value !== 0), 2 * frame);
  assert.ok(pcm.subarray(2 * (loop - frame), 2 * loop).some((value) => value !== 0));
  assert.ok(pcm.subarray(2 * loop, 2 * (loop + delay)).every((value) => value === 0));
  assert.ok(pcm.subarray(2 * (loop + delay), 2 * (loop + delay + frame)).some((value) => value !== 0));
});

test("PCM comparison finds a sample-accurate delay and a zero aligned null", () => {
  const reference = new Float32Array(8000), candidate = new Float32Array(8000);
  for (const [i, amp] of [[400, 0.71], [632, -0.1], [1920, 0.11]]) {
    reference[i * 2] = amp;
    candidate[(i + 37) * 2] = amp;
  }
  const result = comparePcm(reference, candidate, rate);
  assert.equal(result.offsetSamples, 37);
  assert.equal(result.correlation, 1);
  assert.equal(result.residualRmsDbfs, null);
  assert.ok(Number.isFinite(result.unalignedResidualRmsDbfs));
});

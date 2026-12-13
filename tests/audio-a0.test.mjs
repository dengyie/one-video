import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mixFfmpeg, readFloatPcm } from "../cli/lib/audio/mix-compare.mjs";
import { sha256 as hashBytes } from "../cli/lib/audio/mix-inputs.mjs";
import { muxDeliveryAudio, readDeliveryStems } from "../cli/lib/audio/mux.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { ffprobe } from "../cli/lib/core/ffmpeg.mjs";
import { loadProject, readJson, writeJson } from "../cli/lib/core/project.mjs";
import { withAspect } from "../cli/lib/timeline/aspect.mjs";
import { recordAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { sceneSpeech, timingHashes } from "../cli/lib/voice/tts.mjs";
import { ensureVariantTimings } from "../cli/lib/voice/variant.mjs";
import { ROOT } from "./helpers.mjs";

const rate = 48000;
const roles = ["voice", "music", "sfx", "master"];
const hashFile = (file) => hashBytes(readFileSync(file));

test("A0 evidence matches the frozen P0 audio inventory", () => {
  const { files } = readJson(join(ROOT, "references/phase-a-baseline/frozen-inputs.json"));
  const narration = ["opening", "launch", "bootprint", "chapter", "dates"];
  const mainManifest = files.find(({ path }) => path === "plan/audio/main.json");
  assert.ok(mainManifest);
  const cache = files.filter(({ kind }) => kind === "cached_narration_wav");
  assert.equal(cache.length, 5);
  for (const { path } of cache) assert.match(path, /^public\/audio\/lines\/[0-9a-f]{16}\.wav$/);

  const paths = [
    "plan/timings.json", "plan/timeline.json", "public/music/bgm.wav", "public/music/bgm.wav.beats.json", "public/sfx/swish.wav",
    ...narration.flatMap((id) => [`public/audio/${id}.wav`, `public/audio/${id}.wav.transcript.json`]),
    ...cache.map(({ path }) => path),
    mainManifest.path, `plan/audio/snapshots/${mainManifest.sha256}.json`,
    "out/p0-documentary.mp4", "out/p0-documentary.mp4.qc-bounds.json",
    ...[...roles.map((role) => `${role}.wav`), "stems.json"].map((file) => `out/versions/v1.mp4.stems/${file}`),
  ];
  assert.equal(new Set(paths).size, paths.length);
  const evidence = readFileSync(join(ROOT, "references/audio-a0-evidence.md"), "utf8");
  const documented = [...evidence.matchAll(/^\| `([^\x60]+)` \| `([0-9a-f]{64})` \|$/gm)]
    .map(([, path, digest]) => [path, digest]).sort();
  const inventory = files.filter(({ path }) => paths.includes(path));
  assert.equal(inventory.length, paths.length);
  assert.deepEqual(documented, inventory.map(({ path, sha256 }) => [path, sha256]).sort());
  for (const { path, bytes, sha256, actualSha256, pass } of inventory) {
    assert.ok(Number.isSafeInteger(bytes) && bytes > 0, path);
    assert.equal(pass, true, path);
    assert.equal(actualSha256, sha256, path);
    if (path.startsWith("plan/audio/snapshots/")) assert.equal(sha256, mainManifest.sha256);
    if (process.env.ONEVIDEO_AUDIO_A0_P0_ROOT) {
      const restored = readFileSync(join(process.env.ONEVIDEO_AUDIO_A0_P0_ROOT, path));
      assert.equal(restored.length, bytes, path);
      assert.equal(hashBytes(restored), sha256, path);
    }
  }
});

function wave(project, src, samples, period, peak) {
  writeWav(project.p("public", src), {
    sampleRate: rate, channels: 1,
    samples: Int16Array.from({ length: samples }, (_, i) =>
      Math.round(peak * (1 - 4 * Math.abs((i % period) / period - 0.5)))),
  });
}

async function prepare(root, soundDirection) {
  writeJson(join(root, "onevideo.json"), {
    name: "audio-a0", title: "A0 frozen audio", pipeline: "data-explainer", style: "midnight-data",
    aspect: "16:9", fps: 30, captions: { maxChars: 30 },
    tts: { unit: "scene", keyEnv: "ONEVIDEO_AUDIO_A0_UNUSED_KEY" },
    music: { volume: 0.25, duckTo: 0.1 }, soundDirection,
  });
  const project = loadProject(root);
  const portrait = withAspect(project, "9:16");
  portrait.config.captions = { maxChars: 8 };
  const scene = { id: "hook", beat: "hook", narration: "同一份旁白需要在两个画幅重新分行。" };
  const script = { scenes: [scene] };
  const storyboard = { scenes: [{
    id: scene.id, type: "title", props: { title: "Frozen A0" }, duration: 2.4,
    sfx: [{ sound: "chime", at: 0.75 }],
  }] };
  const src = "audio/hook.wav";
  wave(project, src, 2 * rate, 151, 3600);
  wave(project, "music/bgm.wav", 3 * rate, 337, 4600);
  wave(project, "sfx/chime.wav", rate / 8, 89, 2800);
  const before = hashFile(project.p("public", src));
  const { lines } = sceneSpeech(scene, project.config, {});
  assert.equal(lines.length, 1);
  const [hash] = timingHashes(scene, project.config, {});
  const timings = { scenes: { [scene.id]: {
    file: src, duration: 2, lines: [{ text: lines[0].text, speak: lines[0].speak, hash, start: 0, end: 2 }],
  } } };
  writeJson(project.paths.script, script);
  writeJson(project.paths.storyboard, storyboard);
  writeJson(project.paths.timings, timings);
  const mainTimingsHash = hashFile(project.paths.timings);
  const variant = await ensureVariantTimings(portrait, { reuseOnly: true });
  assert.equal(variant?.derivedFrom, "plan/timings.json");
  assert.ok(variant.scenes[scene.id].lines.length > lines.length);
  assert.equal(variant.scenes[scene.id].file, src);
  assert.equal(variant.scenes[scene.id].duration, timings.scenes[scene.id].duration);
  assert.equal(existsSync(portrait.paths.audioDir), false);
  assert.equal(hashFile(project.paths.timings), mainTimingsHash);
  assert.notEqual(hashFile(portrait.paths.timings), mainTimingsHash);
  assert.equal(hashFile(project.p("public", src)), before);
  return { project, portrait, script, storyboard, sourceHash: before };
}

async function deliver(project, script, storyboard, sourceHash) {
  const timings = readJson(project.paths.timings);
  const { timeline, errors } = compileTimeline({ root: project.root, config: project.config, script, storyboard, timings });
  assert.deepEqual(errors, []);
  assert.equal(timeline.aspect, project.config.aspect);
  assert.equal(Boolean(timeline.soundDirection), project.config.soundDirection);
  writeJson(project.paths.timeline, timeline);
  const snapshot = await recordAudioManifest(project, timeline, { snapshot: true });
  assert.ok(snapshot, "the compiled cut must have a production audio snapshot");
  const manifest = readJson(project.p(snapshot.path));
  const cutId = project.aspect ? "main-9x16" : "main";
  assert.equal(manifest.cutId, cutId);
  assert.equal(hashFile(project.p(snapshot.path)), snapshot.sha256);
  assert.deepEqual(manifest.tracks.map(({ role }) => role), roles.slice(0, -1));
  const [voice] = manifest.tracks[0].assets;
  assert.equal(voice.path, `public/${timings.scenes.hook.file}`);
  assert.equal(voice.sha256, sourceHash);
  assert.equal(voice.samples, 2 * rate);
  assert.equal(manifest.sampleRate, rate);

  const video = project.p(`${cutId}.mp4`);
  const size = project.aspect ? "36x64" : "64x36";
  await mixFfmpeg(["-v", "error", "-f", "lavfi", "-i", `color=color=navy:size=${size}:rate=${timeline.fps}`,
    "-frames:v", String(timeline.totalFrames), "-c:v", "libx264", "-threads:v", "1", video]);
  const frames = [0, timeline.totalFrames - 1];
  const dir = await muxDeliveryAudio({ video, project, cutId, timeline, snapshot, frames });
  assert.ok(dir, "external audio delivery must not fall back");
  const { report } = await readDeliveryStems(video);
  const samples = Math.round(timeline.totalFrames * rate / timeline.fps);
  assert.equal(manifest.totalSamples, samples);
  assert.equal(report.cutId, cutId);
  assert.equal(report.manifestSha256, snapshot.sha256);
  assert.deepEqual(report.frames, frames);
  assert.equal(report.startSample, 0);
  assert.equal(report.sampleCount, samples);
  assert.equal(report.sampleRate, rate);
  assert.equal(report.videoSha256, hashFile(video));
  const { streams } = await ffprobe(video);
  const [picture, aac] = streams;
  assert.equal(`${picture.width}x${picture.height}`, size);
  assert.equal(aac.codec_name, "aac");
  assert.equal(aac.time_base, `1/${rate}`);
  assert.equal(aac.start_pts, 0);
  assert.equal(aac.duration_ts, samples);
  assert.deepEqual(report.tracks.map(({ role }) => role), roles);
  const stems = {};
  for (const stem of report.tracks) {
    const file = join(dir, stem.file);
    const pcm = readFloatPcm(file);
    assert.equal(stem.sampleCount, samples);
    assert.equal(pcm.length, samples * 2);
    assert.ok(pcm.some((sample) => sample !== 0), stem.role);
    assert.equal(hashFile(file), stem.sha256);
    if (stem.role === "music") {
      const opening = pcm.subarray(0, rate / 5 * 2);
      if (project.config.soundDirection) assert.ok(opening.every((sample) => sample === 0));
      else assert.ok(opening.some((sample) => sample !== 0));
    }
    stems[stem.role] = stem.sha256;
  }
  assert.equal(hashFile(project.p(voice.path)), sourceHash);
  return {
    narration: voice.sha256, timings: hashFile(project.paths.timings), manifest: snapshot.sha256,
    ...stems, stemsManifest: hashFile(join(dir, "stems.json")), mp4: report.videoSha256,
    picture: report.mux.videoStreamHash, frames, samples, loudness: report.mux.loudness,
  };
}

test("A0 independently reproduces both cuts and both audio direction states offline", async (t) => {
  let networkAttempts = 0;
  t.mock.method(Socket.prototype, "connect", () => {
    networkAttempts++;
    throw new Error("A0 fixture must never open a network connection");
  });
  const keep = process.env.ONEVIDEO_AUDIO_A0_OUTPUT;
  const root = mkdtempSync(join(keep || tmpdir(), "onevideo-audio-a0-"));
  if (keep) t.diagnostic(`A0 artifacts: ${root}`);
  else t.after(() => rmSync(root, { recursive: true, force: true }));

  const run = async (name) => {
    const result = {};
    for (const [mode, enabled] of [["off", false], ["on", true]]) {
      const { project, portrait, script, storyboard, sourceHash } = await prepare(join(root, name, mode), enabled);
      result[mode] = {};
      for (const cut of [project, portrait]) {
        result[mode][cut.config.aspect] = await deliver(cut, script, storyboard, sourceHash);
      }
      assert.notEqual(result[mode]["16:9"].manifest, result[mode]["9:16"].manifest);
      assert.notEqual(result[mode]["16:9"].mp4, result[mode]["9:16"].mp4);
      assert.equal(result[mode]["16:9"].narration, result[mode]["9:16"].narration);
    }
    for (const aspect of ["16:9", "9:16"]) {
      const off = result.off[aspect], on = result.on[aspect];
      for (const field of ["narration", "timings", "picture", "samples"]) assert.equal(on[field], off[field], field);
      for (const field of ["manifest", "music", "master", "mp4"]) assert.notEqual(on[field], off[field], field);
    }
    return result;
  };
  const baseline = await run("baseline");
  assert.deepEqual(await run("repeat"), baseline);
  assert.equal(networkAttempts, 0);
  if (keep) writeJson(join(root, "results.json"), baseline);
});

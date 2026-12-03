import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mixFfmpeg, readFloatPcm } from "../cli/lib/audio/mix-compare.mjs";
import { sha256 } from "../cli/lib/audio/mix-inputs.mjs";
import { muxDeliveryAudio, readDeliveryStems } from "../cli/lib/audio/mux.mjs";
import { deliveryStemsPath } from "../cli/lib/core/render-stems.mjs";
import { writeWav } from "../cli/lib/audio/wav.mjs";
import { ffprobe } from "../cli/lib/core/ffmpeg.mjs";
import { loadProject, writeJson } from "../cli/lib/core/project.mjs";
import { recordAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";

const rate = 48000;

test("external delivery copies video, trims stems by render frames, and preserves AAC on fallback", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "onevideo-audio-mux-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = (...parts) => join(root, ...parts);
  const src = "audio/test.wav";
  const voice = path("public", src);
  const frames = [15, 45];
  const count = 49600;
  const input = path("legacy.mp4");
  writeJson(path("onevideo.json"), { name: "mux-test" });
  const project = loadProject(root);
  const tone = Int16Array.from({ length: 2 * rate }, (_, i) => Math.round(2000 * Math.sin(i * 0.1)));
  tone[rate / 2] = 14000;
  writeWav(voice, { samples: tone, channels: 1, sampleRate: rate });
  const timeline = { fps: 30, totalFrames: 60, duration: 2, narration: [[0, 2]],
    scenes: [{ id: "voice", audio: src, from: 0, durationInFrames: 60 }] };
  const snapshot = await recordAudioManifest(project, timeline, { snapshot: true });
  assert.ok(snapshot);
  await mixFfmpeg(["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=64x64:rate=30:duration=1.034",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", "-frames:v", "31", "-c:v", "libx264", "-c:a", "aac", input]);
  const options = { project, cutId: "main", timeline, snapshot, frames };
  const bytes = readFileSync(input);
  const deliver = async (name, extra = {}) => {
    const video = path(`${name}.mp4`);
    copyFileSync(input, video);
    const result = await muxDeliveryAudio({ video, ...options, ...extra });
    return { video, result };
  };
  const { video, result } = await deliver("external");
  assert.equal(result, deliveryStemsPath(video));
  const { report } = await readDeliveryStems(video);
  assert.equal(report.manifestSha256, snapshot.sha256);
  assert.deepEqual(report.frames, frames);
  assert.equal(report.startSample, rate / 2);
  assert.equal(report.sampleCount, count);
  assert.notDeepEqual(readFileSync(video), bytes);
  assert.ok(readFileSync(video).indexOf("moov") < readFileSync(video).indexOf("mdat"));
  const hashVideo = async (file) => (await mixFfmpeg(["-v", "error", "-i", file, "-map", "0:v", "-c:v", "copy",
    "-f", "streamhash", "-hash", "sha256", "-"])).stdout.trim();
  assert.equal(await hashVideo(video), await hashVideo(input));
  assert.equal(await hashVideo(video), report.mux.videoStreamHash);
  const { streams } = await ffprobe(video);
  const audio = streams.find((stream) => stream.codec_type === "audio");
  assert.equal(audio.codec_name, "aac");
  assert.equal(Number(audio.start_time), 0);
  assert.equal(Number(audio.duration_ts), count);
  const output = {};
  for (const stem of report.tracks) {
    const file = join(result, stem.file);
    assert.equal(sha256(readFileSync(file)), stem.sha256);
    assert.equal(stem.sampleCount, count);
    output[stem.role] = readFloatPcm(file);
    assert.equal(output[stem.role].length, 2 * count);
  }
  assert.deepEqual(output.voice, output.master);
  assert.ok(Math.abs(output.master[0]) > 4 * Math.abs(output.master[2]), "excerpt opens on the placed impulse");
  assert.ok(output.music.every((x) => x === 0) && output.sfx.every((x) => x === 0));
  const fallback = async (name, extra) => {
    const { video, result } = await deliver(name, extra);
    assert.equal(result, null);
    assert.deepEqual(readFileSync(video), bytes);
    assert.equal(existsSync(deliveryStemsPath(video)), false);
  };
  await fallback("legacy-switch", { legacy: true });
  await fallback("invalid-range", { frames: [15, 46] });
  writeJson(path("plan", "assets.json"), { items: [] });
  await fallback("stale");
  rmSync(path("plan", "assets.json"));
  rmSync(voice);
  await fallback("missing-source");
});

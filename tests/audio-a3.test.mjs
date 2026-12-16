import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { mixFfmpeg, readFloatPcm } from "../cli/lib/audio/mix-compare.mjs";
import { sha256 } from "../cli/lib/audio/mix-inputs.mjs";
import { muxDeliveryAudio, readDeliveryStems } from "../cli/lib/audio/mux.mjs";
import { readWav, writeWav } from "../cli/lib/audio/wav.mjs";
import { ffprobe } from "../cli/lib/core/ffmpeg.mjs";
import { loadProject, readJson, writeJson } from "../cli/lib/core/project.mjs";
import { qcBoundsPath, readQcBounds, writeQcBounds } from "../cli/lib/core/qc-bounds.mjs";
import { deliveryStemsPath } from "../cli/lib/core/render-stems.mjs";
import { timelineHash } from "../cli/lib/publish/renders.mjs";
import { withAspect } from "../cli/lib/timeline/aspect.mjs";
import { recordAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { QC_DEFAULTS, runQc } from "../cli/lib/vision/qc.mjs";
import { ROOT } from "./helpers.mjs";

const rate = 48000;
const fps = 30;
const roles = ["voice", "music", "sfx", "master"];
const voiceSrc = "audio/take.wav";
const hex = /^[a-f0-9]{64}$/;
const hash = (file) => sha256(readFileSync(file));
const exec = promisify(execFile);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "onevideo-audio-a3-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const socket = t.mock.method(Socket.prototype, "connect", () => assert.fail("A3 attempted a network connection"));
  t.after(() => assert.equal(socket.mock.callCount(), 0));
  writeJson(join(root, "onevideo.json"), {
    name: "audio-a3", title: "A3 delivery", pipeline: "data-explainer", style: "midnight-data",
    aspect: "16:9", fps, soundDirection: false, music: { volume: 0.22, duckTo: 0.07 },
  });
  const project = loadProject(root);
  const wave = (src, frames, sample) => writeWav(project.p("public", src), {
    sampleRate: rate, channels: 1, samples: Int16Array.from({ length: frames }, (_, i) => Math.round(sample(i))),
  });
  wave(voiceSrc, 3 * rate, (i) => {
    const t = i / rate;
    const phase = 2 * Math.PI * (220 * t + 51 * t * t);
    return (0.8 + 0.2 * Math.cos(7.3 * t)) * (6300 * Math.sin(phase) + 800 * Math.sin(phase * 2.1));
  });
  wave("music/bgm.wav", 5 * rate, (i) => 2600 * Math.sin(i / 63) + 1300 * Math.sin(i / 91));
  wave("sfx/chime.wav", rate / 5, (i) => 6400 * (1 - i / (rate / 5)) * Math.sin(i / 15));
  mkdirSync(project.paths.out, { recursive: true });
  return project;
}

async function deliver(project, portrait) {
  const aspect = project.config.aspect;
  const [width, height] = portrait ? [36, 64] : [64, 36];
  const seconds = portrait ? 4.5 : 4;
  Object.assign(project.config, { width, height });
  const cutId = portrait ? "main-9x16" : "main";
  const flags = portrait ? ["--aspect", "9:16"] : [];
  const script = { scenes: [{ id: "take", narration: "同一旁白，两个画幅。" }] };
  const storyboard = { scenes: [{ id: "take", type: "title", props: { title: "A3" }, duration: seconds,
    sfx: [{ sound: "chime", at: portrait ? 2.4 : 0.8 }] }] };
  const lines = portrait ? [{ text: "同一旁白", start: 0, end: 1.5 }, { text: "两个画幅", start: 1.5, end: 3 }]
    : [{ text: "同一旁白，两个画幅", start: 0, end: 3 }];
  const timings = { scenes: { take: { file: voiceSrc, duration: 3, lines } } };
  writeJson(project.paths.timings, timings);
  const { timeline, errors } = compileTimeline({ root: project.root, config: project.config, script, storyboard, timings });
  assert.deepEqual(errors, []);
  assert.equal(timeline.aspect, aspect);
  assert.equal(timeline.totalFrames, seconds * fps);
  writeJson(project.paths.timeline, timeline);
  const snapshot = await recordAudioManifest(project, timeline, { snapshot: true });
  const manifest = readJson(project.p(snapshot.path));
  assert.equal(manifest.cutId, cutId);
  assert.equal(manifest.cutHash, sha256(JSON.stringify(timeline)));
  assert.equal(manifest.inputHashes.timings, hash(project.paths.timings));
  assert.equal(hash(project.p("plan", "audio", `${cutId}.json`)), snapshot.sha256);
  assert.deepEqual(manifest.speechWindows,
    lines.map(({ start, end }) => ({ startSample: start * rate, endSample: end * rate })));
  assert.deepEqual(manifest.tracks.map(({ role }) => role), roles.slice(0, -1));
  const sourceWavs = Object.fromEntries(manifest.tracks.map(({ role, assets: [asset] }) => {
    assert.equal(asset.status, "hashed");
    assert.equal(asset.sha256, hash(project.p(asset.path)));
    assert.equal(asset.sampleRate, rate);
    return [role, { sha256: asset.sha256, samples: asset.samples }];
  }));

  const video = project.p("out", `audio-a3${portrait ? ".9x16" : ""}.mp4`);
  const frames = [0, timeline.totalFrames - 1];
  const sampleCount = Math.round((frames[1] + 1) * rate / fps);
  await mixFfmpeg(["-v", "error", "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${fps}`,
    "-frames:v", String(timeline.totalFrames), "-an", "-c:v", "libx264", "-threads:v", "1", video]);
  const dir = await muxDeliveryAudio({ video, project, cutId, timeline, snapshot, frames });
  assert.equal(dir, deliveryStemsPath(video));
  const audio = { ...snapshot, frames };
  writeQcBounds(video, { step: 15, samples: [], timeline: timelineHash(timeline), audio, audioDelivery: "external" });
  const bounds = readQcBounds(video);
  assert.deepEqual(bounds.audio, audio);
  assert.equal(bounds.audioDelivery, "external");

  const command = (...args) => exec(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), ...args],
    { cwd: project.root, encoding: "utf8" });
  const reportPath = project.p("out", "mix", cutId, "report.json");
  writeJson(reportPath, { stale: true });
  const mix = await command("mix", "--compare", video, ...flags);
  assert.equal(mix.stderr, "");
  assert.match(mix.stdout, new RegExp(`mix: ${sampleCount} samples per WAV`));
  const comparison = readJson(reportPath);
  assert.equal(comparison.stale, undefined);
  assert.equal(comparison.cutId, cutId);
  assert.equal(comparison.cutHash, manifest.cutHash);
  assert.equal(comparison.manifestSha256, snapshot.sha256);
  assert.equal(comparison.totalSamples, sampleCount);
  const { alignment, startSample, endSample } = comparison.comparison;
  assert.deepEqual(comparison.comparison.frames, frames);
  assert.equal(startSample, 0);
  assert.equal(endSample, sampleCount);
  assert.ok(Number.isInteger(alignment.offsetSamples));
  assert.ok(Math.abs(alignment.offsetSamples) <= 48, `offset ${alignment.offsetSamples} samples exceeds 1 ms`);
  assert.equal(alignment.offsetMs, alignment.offsetSamples * 1000 / rate);
  assert.ok(alignment.correlation > 0.99);
  assert.equal(alignment.comparedSamples, sampleCount - Math.abs(alignment.offsetSamples));

  const located = await command("stems", ...flags);
  assert.equal(located.stderr, "");
  const metadata = join(dir, "stems.json");
  const { report } = await readDeliveryStems(video);
  assert.equal(report.cutId, cutId);
  assert.equal(report.manifestSha256, snapshot.sha256);
  assert.equal(report.videoSha256, hash(video));
  assert.equal(report.sampleRate, rate);
  assert.equal(report.startSample, startSample);
  assert.equal(report.sampleCount, sampleCount);
  assert.deepEqual(report.frames, frames);
  assert.deepEqual(report.tracks.map(({ role }) => role), roles);
  assert.equal(report.mux.mode, "external-audio");
  assert.equal(report.mux.videoStream, "copy");
  assert.match(report.mux.videoStreamHash, /^0,v,SHA256=[a-f0-9]{64}$/);
  assert.equal(report.mux.audioCodec, "aac");
  const tracks = {};
  for (const stem of report.tracks) {
    assert.equal(stem.file, `${stem.role}.wav`);
    assert.ok(located.stdout.includes(`.mp4.stems/${stem.file}`));
    const wav = join(dir, stem.file);
    const { streams: [pcm] } = await ffprobe(wav);
    const samples = readFloatPcm(wav);
    assert.match(stem.sha256, hex);
    assert.equal(stem.sha256, hash(wav));
    assert.equal(stem.sampleCount, sampleCount);
    assert.deepEqual([pcm.codec_name, pcm.channels, pcm.sample_rate, pcm.time_base, pcm.duration_ts],
      ["pcm_f32le", 2, String(rate), `1/${rate}`, sampleCount]);
    assert.equal(samples.length, 2 * sampleCount);
    assert.ok(samples.some((sample) => sample !== 0));
    tracks[stem.role] = stem.sha256;
  }
  assert.ok(located.stdout.includes(".mp4.stems/stems.json"));
  const { streams } = await ffprobe(video);
  const [picture, aac] = streams;
  assert.equal(streams.length, 2);
  assert.deepEqual([picture.width, picture.height, Number(picture.nb_frames)], [width, height, frames[1] + 1]);
  assert.deepEqual([aac.codec_name, aac.channels, aac.sample_rate, aac.time_base, aac.start_pts, aac.duration_ts],
    ["aac", 2, String(rate), `1/${rate}`, 0, sampleCount]);

  const qc = await runQc({ video, timeline, outDir: project.p("out", "qc", cutId), bounds,
    readVoice: (file) => readWav(project.p("public", file)) });
  assert.deepEqual(qc.audio, audio);
  assert.equal(qc.probe.duration, seconds);
  const audioChecks = ["audio-codec", "duration", "loudness", "true-peak", "dead-air", "silence-in-mix-narration", "silence-in-narration"];
  const checks = Object.fromEntries(audioChecks.map((id) => {
    const check = qc.checks.find((item) => item.id === id);
    assert.equal(check?.status, "pass", `${cutId} ${id}: ${check?.detail}`);
    return [id, check.detail];
  }));
  assert.equal(checks["silence-in-mix-narration"], "no silent gaps during scheduled speech");
  assert.equal(checks["silence-in-narration"], "no gaps in the voice stem");
  assert.ok(Math.abs(qc.loudness.integrated - (-16)) <= 2);
  assert.ok(qc.loudness.truePeak <= -1);
  return { video, dir, command, flags, report, reportPath, metadata,
    evidence: { aspect, cutId, resolution: [width, height], seconds, frames, startSample, endSample, sourceWavs,
      manifest: snapshot.sha256, cutHash: manifest.cutHash, mp4: report.videoSha256, stemsJson: hash(metadata), tracks,
      mode: report.mux.mode, bitrate: report.mux.bitrate, videoStream: report.mux.videoStreamHash,
      offsetSamples: alignment.offsetSamples, offsetMs: alignment.offsetMs, correlation: alignment.correlation,
      aacSamples: aac.duration_ts, qcVerdict: qc.verdict, loudness: qc.loudness, audioChecks: checks } };
}

test("A3 verifies real external AAC and PCM delivery for both aspects and rejects cross-cut artifacts", async (t) => {
  const project = fixture(t);
  assert.deepEqual(QC_DEFAULTS.silence, { noiseDb: -45, maxGap: 1.2 });
  const main = await deliver(project, false);
  const portrait = await deliver(withAspect(project, "9:16"), true);
  for (const field of ["mp4", "manifest", "stemsJson", "cutHash"]) assert.notEqual(main.evidence[field], portrait.evidence[field]);
  assert.deepEqual(main.evidence.sourceWavs, portrait.evidence.sourceWavs);
  assert.deepEqual(main.evidence.sourceWavs.voice.samples, 3 * rate);
  for (const [cut, other] of [[main, portrait], [portrait, main]]) {
    const comparison = hash(cut.reportPath);
    const wrongCut = await cut.command("mix", "--compare", other.video, ...cut.flags);
    assert.match(wrongCut.stderr, new RegExp(`manifest belongs to ${other.report.cutId}, not ${cut.report.cutId}`));
    assert.equal(hash(cut.reportPath), comparison);

    const bounds = qcBoundsPath(cut.video);
    const originalBounds = readFileSync(bounds);
    copyFileSync(qcBoundsPath(other.video), bounds);
    assert.equal(readQcBounds(cut.video), null);
    const wrongVideo = await cut.command("mix", "--compare", cut.video, ...cut.flags);
    assert.match(wrongVideo.stderr, /no verified audio manifest/);
    assert.equal(hash(cut.reportPath), comparison);
    writeFileSync(bounds, originalBounds);

    writeJson(cut.metadata, { ...cut.report, tracks: [] });
    assert.equal(await readDeliveryStems(cut.video), null);
    writeJson(cut.metadata, { ...cut.report, manifestSha256: other.report.manifestSha256 });
    assert.equal(await readDeliveryStems(cut.video), null);
    writeJson(cut.metadata, cut.report);
    copyFileSync(join(other.dir, "voice.wav"), join(cut.dir, "voice.wav"));
    assert.equal(await readDeliveryStems(cut.video), null, "a swapped WAV with intact metadata must not be accepted");
    const repaired = await cut.command("stems", ...cut.flags);
    assert.equal(repaired.stderr, "");
    assert.equal(hash(cut.video), cut.evidence.mp4);
    assert.equal(hash(cut.metadata), cut.evidence.stemsJson);
    assert.equal(hash(join(cut.dir, "voice.wav")), cut.evidence.tracks.voice);
    assert.ok(existsSync(join(cut.dir, "master.wav")));
    t.diagnostic(JSON.stringify(cut.evidence));
  }
});

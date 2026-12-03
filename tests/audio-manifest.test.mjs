import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectAudioManifest, recordAudioManifest } from "../cli/lib/timeline/audio-manifest.mjs";
import { readWav, writeWav } from "../cli/lib/audio/wav.mjs";
import { readQcBounds, writeQcBounds } from "../cli/lib/core/qc-bounds.mjs";
import { ffmpeg, ffprobe } from "../cli/lib/core/ffmpeg.mjs";
import { writeJson } from "../cli/lib/core/project.mjs";
import { validateNamed } from "../cli/lib/core/schema.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-audio-manifest-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const p = (...parts) => join(root, ...parts);
  const paths = { timeline: p("plan", "timeline.9x16.json"), timings: p("plan", "timings.9x16.json") };
  const voice = { provider: "qwen3-tts-local", model: "local", revision: "revised", voice: "ref", unit: "scene", fallbackFor: {
    provider: "fish-s3", model: "s3-pro-free", referenceId: "community",
  }, url: "https://example.invalid/?token=not-for-the-manifest" };
  const wave = (src, fill) => writeWav(p("public", src), { samples: new Int16Array(8000).fill(fill), sampleRate: 8000, channels: 1 });
  const audio = "audio/9x16/s1.wav";
  wave(audio, 1);
  wave("music/bgm.wav", 2);
  wave("sfx/impact.wav", 3);
  writeJson(paths.timings, { voice, scenes: { s1: { file: audio, lines: [{ hash: "ecd23532a3a556e9~tauto.0" }] } } });
  const timeline = {
    fps: 29, totalFrames: 121, narration: [[0.1, 0.7]], voice, voiceFallback: voice,
    scenes: [{ id: "s1", audio, from: 2, durationInFrames: 29 }],
    music: { src: "music/bgm.wav", offset: 0.1, volume: 0.3, duckTo: 0.08, fade: 1.2, credit: "Score credit" },
    beats: [0, 1, 2], sfx: [
      { src: "sfx/impact.wav", sound: "impact", at: 0.12, volume: 0.5, duration: 1 },
      { src: "sfx/impact.wav", sound: "impact", at: 3.6, volume: 0.5, duration: 1 },
    ],
  };
  return { project: { p, paths, config: {} }, timeline, wave };
}

test("shadow manifest preserves the player's frame mounts, separates roles and records known provenance", async (t) => {
  const { project, timeline } = fixture(t);
  const before = JSON.stringify(timeline);
  const catalog = { defaults: { impact: "impact-01" }, entries: [
    { id: "impact-02", category: "impact", sha256: sha(readFileSync(project.p("public/sfx/impact.wav"))), provenance: { license: "CC0" } },
  ] };
  const manifest = await collectAudioManifest(project, timeline, { catalog });
  assert.equal(JSON.stringify(timeline), before);
  assert.deepEqual(validateNamed("audio-manifest", JSON.parse(JSON.stringify(manifest))), []);
  assert.equal(manifest.cutHash, sha(before));
  assert.equal(manifest.cutId, "main-9x16");
  assert.equal(manifest.totalSamples, 200276);
  assert.deepEqual(manifest.speechWindows, [{ startSample: 4800, endSample: 33600 }]);
  const [voice, music, sfx] = manifest.tracks;
  assert.deepEqual(manifest.tracks.map((a) => a.role), ["voice", "music", "sfx"]);
  assert.equal(voice.required, true);
  assert.equal(voice.assets[0].samples, 48000);
  assert.equal(voice.assets[0].requestFingerprint, sha('["ecd23532a3a556e9"]'));
  assert.equal(voice.assets[0].provenance.revision, "revised");
  assert.equal(voice.placements[0].endSample, 51310);
  assert.equal(music.assets[0].provenance.kind, "unknown");
  assert.equal(music.placements[0].sourceInSample, 4966);
  assert.deepEqual(manifest.musicSections, [{ sectionId: "whole-cut", mode: "bed", startSample: 0,
    endSample: manifest.totalSamples, placementIds: ["music:bed"] }]);
  assert.deepEqual(manifest.beatGrid, { beatSamples: [0, 48000, 96000], downbeatSamples: [] });
  assert.deepEqual(manifest.mix, { engine: "remotion", dspPresetId: "legacy-v1",
    ducking: { mode: "speech-windows", triggerRole: "voice", targetRole: "music", targetGain: 0.08, attackMs: 350, releaseMs: 350 },
    master: { normalization: { mode: "none" } } });
  assert.deepEqual(manifest.mux, { mode: "render-integrated", videoStream: "encode", audioCodec: "aac" });
  assert.equal(voice.stems, undefined);
  assert.equal(sfx.assets.length, 1);
  assert.equal(sfx.assets[0].license, "CC0");
  assert.equal(sfx.placements[0].startSample, 4966);
  assert.equal(sfx.placements[1].endSample, manifest.totalSamples);
  assert.deepEqual(manifest.fallbacks.map((f) => [f.role, f.scope, typeof f.actual === "string" ? f.actual : f.actual.provider]),
    [["voice", "whole-cut", "qwen3-tts-local"], ["sfx", "asset", "impact-02"]]);
  assert.doesNotMatch(JSON.stringify(manifest), /not-for-the-manifest/);
});

test("snapshots are stable, bound to source bytes, and do not invent a legacy voice", async (t) => {
  const { project, timeline, wave } = fixture(t);
  delete timeline.voice;
  delete timeline.voiceFallback;
  const first = await recordAudioManifest(project, timeline, { snapshot: true });
  const file = project.p(first.path);
  assert.equal(first.sha256, sha(readFileSync(file)));
  const before = statSync(file).mtimeMs;
  assert.deepEqual(await recordAudioManifest(project, timeline, { snapshot: true }), first);
  assert.equal(statSync(file).mtimeMs, before);
  const data = JSON.parse(readFileSync(file));
  assert.deepEqual(data.tracks[0].assets[0].provenance, { kind: "unknown" });
  assert.deepEqual(data.fallbacks, []);
  wave("music/bgm.wav", 41);
  const second = await recordAudioManifest(project, timeline, { snapshot: true });
  assert.notEqual(second.sha256, first.sha256);
  assert.equal(sha(readFileSync(file)), first.sha256);
  assert.equal(sha(readFileSync(project.p("plan/audio/main-9x16.json"))), second.sha256);

  const video = project.p("render.mp4");
  writeFileSync(video, "first video");
  const audio = { ...first, frames: [2, 5] };
  writeQcBounds(video, { step: 3, samples: [[]], audio });
  assert.deepEqual(readQcBounds(video).audio, audio);
  writeFileSync(video, "other video");
  assert.equal(readQcBounds(video), null);
  writeQcBounds(video, { step: 3, samples: [[]] });
  assert.equal(readQcBounds(video).audio, undefined);
});

test("shadow collection does not follow escaped paths or substitute missing audio", async (t) => {
  const { project, timeline } = fixture(t);
  timeline.music.src = "music/escape.wav";
  writeFileSync(project.p("private.wav"), "outside public");
  symlinkSync(project.p("private.wav"), project.p("public/music/escape.wav"));
  timeline.sfx[0].src = "sfx/../music/bgm.wav";
  timeline.sfx[1].src = "sfx/missing.wav";
  const manifest = await collectAudioManifest(project, timeline);
  for (const asset of manifest.tracks.slice(1).flatMap((track) => track.assets)) {
    assert.equal(asset.status, "unavailable");
    assert.equal(asset.sha256, undefined);
  }
  const silent = await collectAudioManifest(project, { ...timeline, music: null, sfx: [], scenes: [], narration: [], voice: null, voiceFallback: null });
  assert.deepEqual(silent.tracks, []);
  assert.deepEqual(silent.fallbacks, []);
  assert.equal(silent.musicSections, undefined);
  assert.deepEqual(silent.mix.ducking, { mode: "off" });
});

test("MP3 source samples exclude gapless encoder delay and padding", async (t) => {
  const { project, timeline, wave } = fixture(t);
  wave("music/source.wav", 123);
  const src = "music/gapless.mp3";
  const file = project.p("public", src);
  await ffmpeg(["-i", project.p("public/music/source.wav"), "-ar", "44100", "-c:a", "libmp3lame", file]);
  const { streams: [encoded] } = await ffprobe(file);
  assert.ok(Number(encoded.duration) > 1);
  timeline.music.src = src;
  const manifest = await collectAudioManifest(project, timeline);
  const [asset] = manifest.tracks.find((track) => track.role === "music").assets;
  assert.equal(asset.sampleRate, 48000);
  assert.equal(asset.channels, 1);
  assert.equal(asset.samples, 48000);
});

test("VBR MP3 without a Xing header retains PCM beyond the estimated duration", async (t) => {
  const { project, timeline } = fixture(t);
  const samples = new Int16Array(44100 * 8);
  for (let i = 0; i < 44100; i++) samples[i] = 15000 * Math.sin(i / 16);
  const input = project.p("public/music/source.wav");
  const src = "music/no-xing.mp3";
  const file = project.p("public", src);
  const pcm = project.p("decoded.wav");
  writeWav(input, { samples, sampleRate: 44100, channels: 1 });
  await ffmpeg(["-i", input, "-c:a", "libmp3lame", "-q:a", "0", "-write_xing", "0", file]);
  await ffmpeg(["-i", file, "-ar", "48000", "-c:a", "pcm_s16le", pcm]);
  const expected = readWav(pcm).samples.length;
  const { streams: [encoded] } = await ffprobe(file);
  assert.ok(Number(encoded.duration) * 48000 < expected);
  timeline.music.src = src;
  const manifest = await collectAudioManifest(project, timeline);
  assert.equal(manifest.tracks.find((track) => track.role === "music").assets[0].samples, expected);
});

test("AAC source samples stop at the declared end inside the last decoded frame", async (t) => {
  const { project, timeline, wave } = fixture(t);
  wave("music/source.wav", 123);
  const src = "music/trimmed.m4a";
  const file = project.p("public", src);
  await ffmpeg(["-i", project.p("public/music/source.wav"), "-ar", "44100", "-c:a", "aac", "-f", "mp4", file]);
  const { streams: [stream] } = await ffprobe(file);
  assert.equal(stream.duration_ts, 44100);
  const pcm = project.p("decoded.wav");
  await ffmpeg(["-i", file, "-ar", "48000", "-c:a", "pcm_s16le", pcm]);
  assert.ok(readWav(pcm).samples.length > 48000);
  timeline.music.src = src;
  const manifest = await collectAudioManifest(project, timeline);
  assert.equal(manifest.tracks.find((track) => track.role === "music").assets[0].samples, 48000);
});

test("MP3 in MP4 stops at the declared track end rather than the padded packet end", async (t) => {
  const { project, timeline, wave } = fixture(t);
  wave("music/source.wav", 123);
  const src = "music/mp3-in-mp4.m4a";
  const file = project.p("public", src);
  await ffmpeg(["-i", project.p("public/music/source.wav"), "-ar", "44100", "-c:a", "libmp3lame", "-f", "mp4", file]);
  const { streams: [stream] } = await ffprobe(file);
  assert.equal(stream.codec_name, "mp3");
  assert.equal(stream.duration_ts, 44100);
  const pcm = project.p("decoded.wav");
  await ffmpeg(["-i", file, "-ar", "48000", "-c:a", "pcm_s16le", pcm]);
  assert.ok(readWav(pcm).samples.length > 48000);
  timeline.music.src = src;
  const manifest = await collectAudioManifest(project, timeline);
  assert.equal(manifest.tracks.find((track) => track.role === "music").assets[0].samples, 48000);
});

test("request fingerprints ignore caption reflow and post-processing, but keep the ordered synthesis units", async (t) => {
  const { project, timeline } = fixture(t);
  const fingerprint = async (hashes, unit) => {
    timeline.voice.unit = unit;
    writeJson(project.paths.timings, { voice: timeline.voice, scenes: {
      s1: { file: timeline.scenes[0].audio, lines: hashes.map((hash) => ({ hash })) },
    } });
    return (await collectAudioManifest(project, timeline)).tracks[0].assets[0].requestFingerprint;
  };
  const a = "ecd23532a3a556e9", b = "fcd23532a3a556e9";
  assert.equal(await fingerprint([`${a}~tauto.0`], "scene"),
    await fingerprint([`${a}~t111.0`, `${a}~t111.1`], "scene"));
  assert.notEqual(await fingerprint([`${a}.0`], "scene"), await fingerprint([`${b}.0`], "scene"));
  assert.equal(await fingerprint([`${a}.0`, `${b}.1`], "scene"), undefined);
  assert.equal(await fingerprint([`${a}~tauto`, b], "line"), await fingerprint([a, b], "line"));
  assert.notEqual(await fingerprint([a, b], "line"), await fingerprint([b, a], "line"));
  assert.notEqual(await fingerprint([a, a], "line"), await fingerprint([a], "line"));
  assert.equal(await fingerprint(["legacy"], "line"), undefined);
});

test("legacy timings can identify the synthesis request without inferring a voice provider", async (t) => {
  const { project, timeline, wave } = fixture(t);
  const legacy = { model: "mimo-v2.5-tts", unit: "scene" };
  const audio = timeline.scenes[0].audio;
  writeJson(project.paths.timings, { voice: legacy, scenes: {
    s1: { file: audio, lines: [{ hash: "bae3a83073168715~t132.0" }, { hash: "bae3a83073168715~t132.1" }] },
  } });
  delete timeline.voice;
  delete timeline.voiceFallback;
  const legacyAsset = (await collectAudioManifest(project, timeline)).tracks[0].assets[0];
  assert.deepEqual(legacyAsset.provenance, { kind: "unknown" });
  assert.equal(legacyAsset.requestFingerprint, sha('["bae3a83073168715"]'));
  timeline.scenes[0].audio = "audio/replacement.wav";
  wave(timeline.scenes[0].audio, 4);
  assert.equal((await collectAudioManifest(project, timeline)).tracks[0].assets[0].requestFingerprint, undefined);
});

test("the contract accepts future lossless stems, sectioned music, linear mastering, and video stream copy", async (t) => {
  const { project, timeline } = fixture(t);
  const manifest = JSON.parse(JSON.stringify(await collectAudioManifest(project, timeline)));
  const pcm = { path: "out/audio/voice-dry.wav", sha256: sha("fixture stem"), sampleRate: 48000,
    channels: 2, samples: manifest.totalSamples };
  manifest.tracks[0].stems = { dry: pcm };
  manifest.musicSections.push({ sectionId: "no-bed", mode: "silence", startSample: 48000, endSample: 96000, placementIds: [] });
  manifest.mix = { engine: "ffmpeg", dspPresetId: "master-v1",
    ducking: { mode: "sidechain", triggerRole: "voice", targetRole: "music", attackMs: 100, releaseMs: 350, maxReductionDb: 12 },
    master: { normalization: { mode: "two-pass-linear", targetLufs: -16, toleranceLu: 2,
      pcmTruePeakDbtp: -1.5, deliveryTruePeakDbtp: -1, measuredLufs: -20, measuredTruePeakDbtp: -5, appliedGainDb: 3.5 } } };
  manifest.mux = { mode: "external-audio", videoStream: "copy", audioCodec: "aac", videoStreamSha256: sha("stream") };
  assert.deepEqual(validateNamed("audio-manifest", manifest), []);
  delete manifest.mix.master.normalization.pcmTruePeakDbtp;
  manifest.mux.videoStream = "encode";
  assert.ok(validateNamed("audio-manifest", manifest).some((msg) => msg.startsWith("$.mix.master.normalization")));
  assert.ok(validateNamed("audio-manifest", manifest).some((msg) => msg.startsWith("$.mux")));
});

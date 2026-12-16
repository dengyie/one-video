import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { LOUDNESS_DEFAULTS } from "../core/audio-settings.mjs";
import { ffmpeg, ffprobe } from "../core/ffmpeg.mjs";
import { readJson, UserError, warn, writeJson } from "../core/project.mjs";
import { readQcBounds } from "../core/qc-bounds.mjs";
import { deliveryStemsPath, removeDeliveryStems } from "../core/render-stems.mjs";
import { measureMix, mixFfmpeg, readFloatPcm } from "./mix-compare.mjs";
import { measurePauseBed } from "./pause-bed.mjs";
import { hasFragments, requireFragmentSources } from "../core/fragment-inputs.mjs";
import { readMixManifest, sha256 } from "./mix-inputs.mjs";
import { buildShadowMix } from "./mix.mjs";

export const DELIVERY_AUDIO_BITRATE = "192k";

class DeliveryPeakError extends UserError {}

async function fileHash(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function streamHash(file, kind) {
  const { stdout } = await mixFfmpeg(["-v", "error", "-i", file, "-map", `0:${kind}`, "-c", "copy",
    "-f", "streamhash", "-hash", "sha256", "-"]);
  if (!stdout.trim()) throw new UserError(`cannot hash copied ${kind === "v" ? "video" : "audio"} stream`);
  return stdout.trim();
}

async function limitDeliveryPeaks(master, limited, rate, ceiling) {
  const oversampledRate = rate * 4;
  const attackMs = 5;
  // Flush and remove the lookahead delay, including on FFmpeg versions without latency compensation.
  const delay = Math.trunc(oversampledRate * attackMs / 1000) - 1;
  const limit = Math.max(0.0625, 10 ** (ceiling / 20));
  await mixFfmpeg(["-v", "error", "-y", "-i", master, "-af", [
    `aresample=${oversampledRate}`, `apad=pad_len=${delay}`,
    `alimiter=limit=${limit}:attack=${attackMs}:release=15:level=0`,
    `atrim=start_sample=${delay}`, "asetpts=N/SR/TB", `aresample=${rate}`,
  ].join(","), "-c:a", "pcm_f32le", limited]);
}

async function encodeDelivery({ video, master, limited, candidate, rate, normalization, regenerate }) {
  const encode = (source) => ffmpeg(["-v", "error", "-y", "-i", video, "-i", source, "-map", "0:v", "-map", "1:a:0",
    "-c:v", "copy", "-c:a", "aac", "-b:a", DELIVERY_AUDIO_BITRATE, "-ar", String(rate),
    "-movie_timescale", String(rate), "-movflags", "+faststart", candidate]);
  const { targetLufs, pcmTruePeakDbtp, deliveryTruePeakDbtp } = normalization;
  const maximum = Math.min(LOUDNESS_DEFAULTS.maxTruePeak, deliveryTruePeakDbtp);
  // loudnorm rounds the measured peak to hundredths of a dB.
  const target = maximum - 0.01;
  const measure = () => measureMix(candidate, { targetLufs, pcmTruePeakDbtp }, ffmpeg);
  await encode(master);
  try {
    let loudness = await measure();
    const passes = ({ truePeakDbtp }) => truePeakDbtp === null || truePeakDbtp <= target;
    if (passes(loudness)) return loudness;
    if (regenerate && await streamHash(video, "a") === await streamHash(candidate, "a")) return loudness;
    let ceiling = pcmTruePeakDbtp;
    for (let retry = 0; retry < 4; retry++) {
      ceiling -= loudness.truePeakDbtp - target + 0.2;
      await limitDeliveryPeaks(master, limited, rate, ceiling);
      await encode(limited);
      loudness = await measure();
      if (passes(loudness)) return loudness;
    }
    throw new UserError(`decoded AAC still measures ${loudness.truePeakDbtp} dBTP (max ${maximum} dBTP)`);
  } catch (error) {
    throw new DeliveryPeakError(`cannot verify AAC delivery peak: ${error.message}`);
  }
}

const streamsOf = (probe, type) => probe.streams.filter((s) => s.codec_type === type);
const clock = (stream) => [stream.start_time, stream.duration, stream.nb_frames, stream.r_frame_rate];
const stemSources = { voice: "master-voice", music: "master-music", sfx: "master-sfx", master: "master" };

export async function readDeliveryStems(video) {
  const dir = deliveryStemsPath(video);
  try {
    const report = readJson(join(dir, "stems.json"), null);
    const roles = Object.keys(stemSources);
    if (!report || !Array.isArray(report.tracks) || !report.tracks.length ||
        !report.tracks.every((track) => track && Object.hasOwn(stemSources, track.role) && track.file === `${track.role}.wav`) ||
        report.videoSha256 !== await fileHash(video)) return null;
    const audio = readQcBounds(video)?.audio;
    if (!audio && report.version === undefined) {
      return report.tracks.every(({ file }) => existsSync(join(dir, file))) ? { dir, report } : null;
    }
    if (report.version !== 1 || report.tracks.length !== roles.length ||
        new Set(report.tracks.map(({ role }) => role)).size !== roles.length) return null;
    if (audio && (report.manifestSha256 !== audio.sha256 || !Array.isArray(report.frames) ||
        report.frames.length !== audio.frames.length || audio.frames.some((frame, i) => frame !== report.frames[i]))) return null;
    const matches = await Promise.all(report.tracks.map(async ({ file, sha256 }) =>
      /^[a-f0-9]{64}$/.test(sha256) && sha256 === await fileHash(join(dir, file))));
    return matches.every(Boolean) ? { dir, report } : null;
  } catch {
    return null;
  }
}

export function regenerateDeliveryStems(options) {
  return writeDeliveryAudio({ ...options, regenerate: true });
}

async function writeDeliveryAudio({ video, project, cutId, timeline, snapshot, frames, regenerate = false, legacy = false, audioIssue }) {
  try {
    if (!regenerate) removeDeliveryStems(video);
    if (legacy) return null;
    if (audioIssue) throw new UserError(audioIssue);
    if (!snapshot) throw new UserError("render did not record an audio manifest");
    const input = readMixManifest(project, project.p(snapshot.path), cutId, snapshot, { requireFresh: true });
    const { manifest } = input;
    if (manifest.cutHash !== sha256(JSON.stringify(timeline))) throw new UserError("audio manifest does not describe the rendered timeline");
    const music = project.config.music;
    if (!timeline.music && music?.enabled !== false && (music?.file || music?.track)) {
      throw new UserError("the configured background music is missing");
    }
    if (timeline.scenes.some(({ props }) => {
      const asset = timeline.assets?.[props?.asset];
      return props?.muted === false && asset?.kind === "video" && !(asset.seq && asset.frames);
    })) throw new UserError("the timeline uses footage audio outside the manifest");
    const [first, last] = frames;
    const { sampleRate, fps } = manifest;
    if (!frames.every(Number.isSafeInteger) || first < 0 || last < first || last >= manifest.totalFrames) {
      throw new UserError("render frame range does not match the audio manifest");
    }
    const start = Math.round(first * sampleRate / fps);
    const end = Math.round((last + 1) * sampleRate / fps);
    const sampleCount = end - start;
    const work = mkdtempSync(join(dirname(video), ".audio-mux-"));
    const output = deliveryStemsPath(video);
    try {
      const mixed = join(work, "mix");
      const candidate = join(work, "delivery.mp4");
      const stems = join(work, "stems");
      mkdirSync(stems);
      const report = await buildShadowMix({ root: project.root, output: mixed, ...input });
      const target = hasFragments(project) ? requireFragmentSources(project, { narrativeOnly: true }).blueprint.musicArc?.pauseBedDbBelowVoice : null;
      const pauseBed = target && measurePauseBed(readFloatPcm(join(mixed, "master-voice.wav")), readFloatPcm(join(mixed, "master-music.wav")), manifest, target);
      if (pauseBed && pauseBed.status !== "pass") warn(`[pause-bed] ${pauseBed.status}: ${pauseBed.reason ?? `${pauseBed.windows.filter((w) => !w.pass).length} pause(s) outside ${target.join("–")} dB below speech`}; see stems.json`);
      const roles = Object.entries(stemSources);
      const trim = `atrim=start_sample=${start}:end_sample=${end},asetpts=N/SR/TB`;
      await mixFfmpeg(["-v", "error", ...roles.flatMap(([, source]) => ["-i", join(mixed, `${source}.wav`)]),
        ...roles.flatMap(([role], i) => ["-map", `${i}:a:0`, "-af", trim, "-c:a", "pcm_f32le", join(stems, `${role}.wav`)])]);
      const loudness = await encodeDelivery({ video, master: join(stems, "master.wav"), limited: join(work, "limited.wav"),
        candidate, rate: sampleRate, normalization: report.master, regenerate });
      const [beforeHash, afterHash, before, after] = await Promise.all([
        streamHash(video, "v"), streamHash(candidate, "v"), ffprobe(video), ffprobe(candidate),
      ]);
      const beforeVideo = streamsOf(before, "video"), afterVideo = streamsOf(after, "video");
      const [aac] = streamsOf(after, "audio");
      if (beforeHash !== afterHash || JSON.stringify(beforeVideo.map(clock)) !== JSON.stringify(afterVideo.map(clock))
        || afterVideo.some((v) => Number(v.nb_frames) !== last - first + 1)) {
        throw new UserError("mux did not preserve rendered video bytes and frame timing");
      }
      if (streamsOf(after, "audio").length !== 1 || aac?.codec_name !== "aac" || Number(aac.sample_rate) !== sampleRate
        || aac.time_base !== `1/${sampleRate}` || Number(aac.start_pts) !== 0 || Number(aac.duration_ts) !== sampleCount) {
        throw new UserError("muxed AAC does not match the render sample rate and duration");
      }
      if (regenerate) {
        const original = streamsOf(before, "audio");
        if (original.length !== 1 || original[0].time_base !== aac.time_base || original[0].start_pts !== aac.start_pts
          || original[0].duration_ts !== aac.duration_ts || await streamHash(video, "a") !== await streamHash(candidate, "a")) {
          throw new UserError("the current mix does not match the MP4 audio");
        }
      }
      const settings = { rate: sampleRate, ...report.master };
      const tracks = await Promise.all(roles.map(async ([role]) => {
        const file = `${role}.wav`, path = join(stems, file);
        const [sha256, loudness] = await Promise.all([fileHash(path), measureMix(path, settings)]);
        return { role, file, sha256, sampleCount, loudness };
      }));
      const delivered = regenerate ? video : candidate;
      const videoSha256 = await fileHash(delivered);
      writeJson(join(stems, "stems.json"), { version: 1, cutId, frames, sampleRate, startSample: start, sampleCount,
        manifestSha256: input.digest, normalization: report.master, tracks, videoSha256, ...(pauseBed && { pauseBed }),
        mux: { mode: "external-audio", videoStream: "copy", videoStreamHash: afterHash, audioCodec: "aac",
          bitrate: DELIVERY_AUDIO_BITRATE, loudness } });
      if (regenerate) removeDeliveryStems(video);
      renameSync(stems, output);
      try {
        if (!regenerate) renameSync(candidate, video);
      } catch (error) {
        removeDeliveryStems(video);
        throw error;
      }
      return output;
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  } catch (error) {
    if (regenerate) throw new UserError(`cannot regenerate stems: ${error.message}; render the requested cut again`);
    if (error instanceof DeliveryPeakError) throw error;
    warn(`external audio: ${error.message}; keeping Remotion audio`);
    return null;
  }
}

export function muxDeliveryAudio(options) {
  return writeDeliveryAudio(options);
}

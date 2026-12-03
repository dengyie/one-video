import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { ffmpeg, ffprobe } from "../core/ffmpeg.mjs";
import { readJson, UserError, warn, writeJson } from "../core/project.mjs";
import { measureMix, mixFfmpeg } from "./mix-compare.mjs";
import { readMixManifest, sha256 } from "./mix-inputs.mjs";
import { buildShadowMix } from "./mix.mjs";

export const DELIVERY_AUDIO_BITRATE = "192k";
export const deliveryStemsPath = (video) => `${video}.stems`;

async function fileHash(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function videoHash(file) {
  const { stdout } = await mixFfmpeg(["-v", "error", "-i", file, "-map", "0:v", "-c:v", "copy",
    "-f", "streamhash", "-hash", "sha256", "-"]);
  if (!stdout.trim()) throw new UserError("cannot hash copied video stream");
  return stdout.trim();
}

const streamsOf = (probe, type) => probe.streams.filter((s) => s.codec_type === type);
const clock = (stream) => [stream.start_time, stream.duration, stream.nb_frames, stream.r_frame_rate];
const stemSources = { voice: "master-voice", music: "master-music", sfx: "master-sfx", master: "master" };

export function removeDeliveryStems(video) {
  const dir = deliveryStemsPath(video);
  if (existsSync(join(dir, "stems.json"))) rmSync(dir, { recursive: true });
}

export async function readDeliveryStems(video) {
  const dir = deliveryStemsPath(video);
  const report = readJson(join(dir, "stems.json"), null);
  if (!report) return null;
  if (report.videoSha256 !== await fileHash(video)) throw new UserError("stems do not match this MP4; render it again");
  return { dir, report };
}

export async function muxDeliveryAudio({ video, project, cutId, timeline, snapshot, frames, legacy = false, audioIssue }) {
  try {
    removeDeliveryStems(video);
    if (legacy) return null;
    if (audioIssue) throw new UserError(audioIssue);
    if (!snapshot) throw new UserError("render did not record an audio manifest");
    const input = readMixManifest(project, project.p(snapshot.path), cutId, snapshot, { requireFresh: true });
    const { manifest } = input;
    if (manifest.cutHash !== sha256(JSON.stringify(timeline))) throw new UserError("audio manifest does not describe the rendered timeline");
    if (!timeline.music && project.config.music?.enabled !== false && project.config.music?.file) {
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
      const roles = Object.entries(stemSources);
      const trim = `atrim=start_sample=${start}:end_sample=${end},asetpts=N/SR/TB`;
      await mixFfmpeg(["-v", "error", ...roles.flatMap(([, source]) => ["-i", join(mixed, `${source}.wav`)]),
        ...roles.flatMap(([role], i) => ["-map", `${i}:a:0`, "-af", trim, "-c:a", "pcm_f32le", join(stems, `${role}.wav`)])]);
      await ffmpeg(["-v", "error", "-i", video, "-i", join(stems, "master.wav"), "-map", "0:v", "-map", "1:a:0",
        "-c:v", "copy", "-c:a", "aac", "-b:a", DELIVERY_AUDIO_BITRATE, "-ar", String(sampleRate),
        "-movie_timescale", String(sampleRate), "-movflags", "+faststart", candidate]);
      const [beforeHash, afterHash, before, after] = await Promise.all([
        videoHash(video), videoHash(candidate), ffprobe(video), ffprobe(candidate),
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
      const settings = { rate: sampleRate, ...report.master };
      const tracks = await Promise.all(roles.map(async ([role]) => {
        const file = `${role}.wav`, path = join(stems, file);
        const [sha256, loudness] = await Promise.all([fileHash(path), measureMix(path, settings)]);
        return { role, file, sha256, sampleCount, loudness };
      }));
      const [loudness, videoSha256] = await Promise.all([measureMix(candidate, settings), fileHash(candidate)]);
      writeJson(join(stems, "stems.json"), { version: 1, cutId, frames, sampleRate, startSample: start, sampleCount,
        manifestSha256: input.digest, normalization: report.master, tracks, videoSha256,
        mux: { mode: "external-audio", videoStream: "copy", videoStreamHash: afterHash, audioCodec: "aac",
          bitrate: DELIVERY_AUDIO_BITRATE, loudness } });
      renameSync(stems, output);
      try {
        renameSync(candidate, video);
      } catch (error) {
        removeDeliveryStems(video);
        throw error;
      }
      return output;
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  } catch (error) {
    warn(`external audio: ${error.message}; keeping Remotion audio`);
    return null;
  }
}

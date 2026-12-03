import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { ffmpeg } from "../core/ffmpeg.mjs";
import { UserError } from "../core/project.mjs";
import { measureMix, mixFfmpeg } from "./mix-compare.mjs";
import { readWav } from "./wav.mjs";

export const musicBytesHash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const musicHash = (file) => musicBytesHash(readFileSync(file));
export const MUSIC_INGEST_VERSION = 1;
export const MUSIC_LOUDNESS = { rate: 48000, targetLufs: -20, pcmTruePeakDbtp: -1.5 };
export const catalogMusicSrc = (id) => `music/catalog/${id}.wav`;
const musicInput = (source) => ["-protocol_whitelist", "file", "-format_whitelist",
  "aac,aiff,caf,flac,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,ogg,wav", "-i", source];

async function musicFfmpeg(args) {
  try {
    return await mixFfmpeg(args);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return ffmpeg(args);
  }
}

export async function normalizeMusicFile(source, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  const temp = `${dest}.${randomUUID()}.wav`;
  try {
    // Measure and normalize the same stereo signal, including mono sources.
    const measured = await musicFfmpeg([...musicInput(source), "-map", "0:a:0", "-af",
      "aformat=sample_rates=48000:channel_layouts=stereo,loudnorm=I=-20:TP=-1.5:print_format=json", "-f", "null", "-"]);
    const json = measured.stderr.match(/\{\s*"input_i"[\s\S]*?\}/)?.[0];
    const input = json && JSON.parse(json);
    const lufs = Number(input?.input_i), peak = Number(input?.input_tp);
    if (!Number.isFinite(lufs) || !Number.isFinite(peak)) throw new UserError("music source is silent or cannot be measured");
    const gainDb = Math.min(MUSIC_LOUDNESS.targetLufs - lufs, MUSIC_LOUDNESS.pcmTruePeakDbtp - peak);
    await musicFfmpeg(["-v", "error", ...musicInput(source), "-map", "0:a:0", "-af",
      `aformat=sample_rates=48000:channel_layouts=stereo,volume=${gainDb}dB`, "-c:a", "pcm_s16le", temp]);
    const loudness = await measureMix(temp, MUSIC_LOUDNESS, musicFfmpeg);
    const { duration } = readWav(temp);
    if (!(duration > 0) || loudness.integratedLufs === null || loudness.truePeakDbtp === null) {
      throw new UserError("normalized music output cannot be measured");
    }
    renameSync(temp, dest);
    return { duration, sample_rate: 48000, channels: 2, lufs: loudness.integratedLufs,
      true_peak_dbtp: loudness.truePeakDbtp, source_lufs: lufs, source_true_peak_dbtp: peak };
  } finally {
    rmSync(temp, { force: true });
  }
}

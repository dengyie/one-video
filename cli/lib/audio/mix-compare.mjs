import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ffprobe, run } from "../core/ffmpeg.mjs";
import { UserError } from "../core/project.mjs";

export const mixFfmpeg = (args) => run("ffmpeg", ["-hide_banner", "-nostdin", ...args]);

export async function measureMix(file, { startSample = 0, endSample, rate, targetLufs, pcmTruePeakDbtp }, runFfmpeg = mixFfmpeg) {
  const trim = endSample === undefined ? [] : [`atrim=start_sample=${startSample}:end_sample=${endSample}`];
  const { stderr } = await runFfmpeg(["-i", file, "-map", "0:a:0", "-af", [
    ...(rate === undefined ? [] : [`aresample=${rate}`]), ...trim, `loudnorm=I=${targetLufs}:TP=${pcmTruePeakDbtp}:print_format=json`,
  ].join(","), "-f", "null", "-"]);
  const json = stderr.match(/\{\s*"input_i"[\s\S]*?\}/)?.[0];
  if (!json) throw new UserError("FFmpeg returned no loudness measurement");
  const j = JSON.parse(json);
  const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : null;
  if (j.input_tp !== "-inf" && finite(j.input_tp) === null) throw new UserError("FFmpeg returned an invalid true-peak measurement");
  return { integratedLufs: finite(j.input_i), truePeakDbtp: finite(j.input_tp), lraLu: finite(j.input_lra) };
}

export function readFloatPcm(file) {
  const wav = readFileSync(file);
  for (let i = 12; i + 8 <= wav.length;) {
    const size = wav.readUInt32LE(i + 4);
    if (wav.toString("ascii", i, i + 4) === "data" && size % 8 === 0 && size <= wav.length - i - 8) {
      const out = new Float32Array(size / 4);
      for (let j = 0; j < out.length; j++) out[j] = wav.readFloatLE(i + 8 + 4 * j);
      return out;
    }
    i += 8 + size + (size % 2);
  }
  throw new UserError("invalid stereo PCM from FFmpeg");
}

function pair(reference, candidate, offset, stride, residual = false) {
  let ref = 0, actual = 0, dot = 0, error = 0, count = 0;
  for (let i = Math.max(0, -offset), n = Math.min(reference.length / 2, candidate.length / 2 - offset); i < n; i += stride) {
    for (let c = 0; c < 2; c++) {
      const a = reference[2 * i + c], b = candidate[2 * (i + offset) + c];
      ref += a * a; actual += b * b; dot += a * b;
      if (residual) error += (a - b) ** 2;
      count++;
    }
  }
  return { ref, actual, dot, error, count,
    correlation: ref && actual ? dot / Math.sqrt(ref * actual) : null };
}

const db = (power) => power > 0 ? 10 * Math.log10(power) : null;

export function comparePcm(reference, candidate, rate) {
  const length = Math.min(reference.length, candidate.length) / 2;
  const maxLag = Math.min(Math.round(rate / 10), Math.floor(length / 4));
  const stride = Math.max(1, Math.floor(length / 16000));
  const block = Math.max(1, Math.round(rate / 3000));
  const downsample = (pcm) => {
    const out = new Float32Array(2 * Math.floor(pcm.length / (2 * block)));
    for (let i = 0; i < out.length / 2; i++) for (let j = 0; j < block; j++) {
      out[2 * i] += pcm[2 * (i * block + j)] / block;
      out[2 * i + 1] += pcm[2 * (i * block + j) + 1] / block;
    }
    return out;
  };
  const coarseReference = downsample(reference), coarseCandidate = downsample(candidate);
  let lag = 0, best = pair(reference, candidate, 0, stride).correlation;
  const search = (min, max) => {
    for (let i = min; i <= max; i++) {
      const r = pair(reference, candidate, i, stride).correlation;
      if (r !== null && (best === null || r > best)) { lag = i; best = r; }
    }
  };
  const coarse = [];
  for (let i = -Math.floor(maxLag / block); i <= Math.floor(maxLag / block); i++) {
    const r = pair(coarseReference, coarseCandidate, i, Math.max(1, Math.floor(stride / block))).correlation;
    if (r !== null) coarse.push([i * block, r]);
  }
  coarse.sort((a, b) => b[1] - a[1]);
  for (const center of [0, ...coarse.slice(0, 3).map(([offset]) => offset)]) {
    search(Math.max(-maxLag, center - block), Math.min(maxLag, center + block));
  }
  const aligned = pair(reference, candidate, lag, 1, true);
  const unaligned = pair(reference, candidate, 0, 1, true);
  return { offsetSamples: best === null ? null : lag, offsetMs: best === null ? null : lag / rate * 1000,
    correlation: aligned.correlation, referenceRmsDbfs: db(aligned.ref / aligned.count),
    mixRmsDbfs: db(aligned.actual / aligned.count), residualRmsDbfs: db(aligned.error / aligned.count),
    unalignedResidualRmsDbfs: db(unaligned.error / unaligned.count),
    comparedSamples: aligned.count / 2 };
}

export async function compareRender(video, frames, manifest, dir, stems, normalization) {
  const { sampleRate: rate, fps } = manifest;
  const [from, to] = frames;
  if (to >= manifest.totalFrames) throw new UserError("render range exceeds the audio manifest");
  const startSample = Math.round(from * rate / fps), endSample = Math.round((to + 1) * rate / fps);
  const { streams } = await ffprobe(video);
  const audio = streams.find(({ codec_type }) => codec_type === "audio");
  if (audio?.codec_name !== "aac") throw new UserError("comparison requires a rendered MP4 with AAC audio");
  const decoded = join(dir, "decoded.wav");
  await mixFfmpeg(["-v", "error", "-i", video, "-map", "0:a:0", "-af", `aresample=${rate},atrim=end_sample=${endSample - startSample}`,
    "-ac", "2", "-c:a", "pcm_f32le", decoded]);
  const settings = { rate, ...normalization };
  const range = { ...settings, startSample, endSample };
  const [aac, legacy, master] = await Promise.all([
    measureMix(decoded, settings), measureMix(join(dir, "legacy.wav"), range), measureMix(join(dir, "master.wav"), range),
  ]);
  const reference = readFloatPcm(decoded);
  const slice = (name) => readFloatPcm(join(dir, name)).subarray(2 * startSample, 2 * endSample);
  if (reference.length / 2 < endSample - startSample - 1) throw new UserError("rendered AAC is shorter than its recorded frame range");
  const alignment = comparePcm(reference, slice("legacy.wav"), rate);
  const metrics = (value) => ({ ...value, deltaFromAac: Object.fromEntries(Object.keys(aac).map((k) =>
    [k, aac[k] === null || value[k] === null ? null : value[k] - aac[k]])) });
  const stemToAac = Object.fromEntries(stems.map((role) => [
    role, pair(reference, slice(`${role}.wav`), alignment.offsetSamples ?? 0, 1).correlation,
  ]));
  return { frames, startSample, endSample, aac, legacy: metrics(legacy), master: metrics(master), alignment,
    stemToAac, stemReference: "mixed AAC (no isolated stems in a rendered MP4)" };
}

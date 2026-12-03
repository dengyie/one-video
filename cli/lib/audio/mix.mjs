import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { musicVolumeProps } from "../../../shared/music-envelope.mjs";
import { shadowNormalization } from "../core/audio-settings.mjs";
import { TEMPLATE_DIR } from "../core/ffmpeg.mjs";
import { UserError, writeJson } from "../core/project.mjs";
import { compareRender, measureMix, mixFfmpeg as ffmpeg } from "./mix-compare.mjs";
import { MIX_ROLES, resolveMixTracks } from "./mix-inputs.mjs";

const require = createRequire(import.meta.url);
const pcm = ["-c:a", "pcm_f32le", "-map_metadata", "-1", "-bitexact"];
const format = (rate) => `aformat=sample_fmts=s16:sample_rates=${rate}`;

function musicGain(event, { sampleRate, speechWindows, totalFrames, fps, mix }) {
  const { ducking } = mix;
  const duck = ducking.mode !== "off";
  const narration = speechWindows.map(({ startSample, endSample }) => [startSample / sampleRate, endSample / sampleRate]);
  const duration = Math.round(totalFrames / fps * 1000) / 1000;
  const { volume } = musicVolumeProps(fps, duration, {
    volume: event.gain, duckTo: duck ? ducking.targetGain : event.gain, fade: event.fadeSamples / sampleRate,
  }, duck ? narration : [], duck ? ducking.attackMs / 1000 : undefined);
  // Use the pinned renderer's FFmpeg frame interpolation and quantization, not another curve implementation.
  const { ffmpegVolumeExpression } = require(join(TEMPLATE_DIR, "node_modules", "@remotion", "renderer",
    "dist", "assets", "ffmpeg-volume-expression.js"));
  const { value, eval: when } = ffmpegVolumeExpression({ volume: Array.from({ length: totalFrames }, (_, frame) => volume(frame)),
    fps, trimLeft: 0 });
  return `volume=${value}:eval=${when}`;
}

async function renderStems(dir, manifest, tracks) {
  const { sampleRate: rate, totalSamples: length } = manifest;
  const results = await Promise.allSettled(MIX_ROLES.map(async (role) => {
    const args = ["-v", "error"];
    const graph = [];
    const parts = [];
    for (const [i, event] of (tracks[role] ?? []).entries()) {
      const { file, samples, sourceInSample, startSample, endSample, gain } = event;
      let source = file;
      let volume = `volume=${gain}`;
      let trim = `atrim=start_sample=${sourceInSample}:end_sample=${Math.min(samples, sourceInSample + endSample - startSample)}`;
      if (role === "music") {
        source = join(dir, "bed-source.wav");
        await ffmpeg(["-v", "error", "-i", file, "-map", "0:a:0", "-af",
          `${format(rate)},atrim=start_sample=${sourceInSample}:end_sample=${samples}`, "-ac", "2", "-c:a", "pcm_s16le", source]);
        args.push("-stream_loop", "-1");
        trim = `atrim=end_sample=${endSample - startSample}`;
        volume = musicGain(event, manifest);
      }
      args.push("-i", source);
      const label = `${role}${i}`;
      graph.push(`[${i}:a:0]` + [format(rate), trim, "asetpts=N/SR/TB", volume, format(rate),
        "aformat=channel_layouts=stereo", `adelay=${startSample}S:all=1`, `apad=whole_len=${length}`].join(",") + `[${label}]`);
      parts.push(`[${label}]`);
    }
    const sum = parts.length ? `${parts.join("")}amix=inputs=${parts.length}:normalize=0:dropout_transition=0`
      : `anullsrc=r=${rate}:cl=stereo`;
    graph.push(`${sum},atrim=end_sample=${length}[track]`);
    const script = join(dir, `${role}.filters`);
    writeFileSync(script, graph.join(";\n"));
    await ffmpeg([...args, "-filter_complex_script", script, "-map", "[track]", ...pcm, join(dir, `${role}.wav`)]);
    rmSync(script);
  }));
  const failed = results.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
  await ffmpeg(["-v", "error", ...MIX_ROLES.flatMap((role) => ["-i", join(dir, `${role}.wav`)]),
    "-filter_complex", `amix=inputs=${MIX_ROLES.length}:normalize=0:dropout_transition=0`, ...pcm, join(dir, "legacy.wav")]);
  rmSync(join(dir, "bed-source.wav"), { force: true });
}

async function masterMix(dir, manifest, normalization) {
  const { sampleRate: rate } = manifest;
  const { targetLufs, pcmTruePeakDbtp } = normalization;
  const names = [...MIX_ROLES, "legacy"];
  const input = (role) => join(dir, `${role}.wav`);
  const measured = await measureMix(input("legacy"), { rate, ...normalization });
  const appliedGainDb = measured.integratedLufs === null || measured.truePeakDbtp === null ? 0 :
    Math.min(targetLufs - measured.integratedLufs, pcmTruePeakDbtp - measured.truePeakDbtp);
  const args = names.flatMap((role) => ["-i", input(role)]);
  await ffmpeg(["-v", "error", ...args, ...names.flatMap((role, i) => [
    "-map", `${i}:a:0`, "-af", `volume=${appliedGainDb}dB`, ...pcm,
    join(dir, role === "legacy" ? "master.wav" : `master-${role}.wav`),
  ])]);
  return { ...normalization, measured, appliedGainDb };
}

export async function buildShadowMix({ root, output, manifest, digest, comparison }) {
  const tracks = resolveMixTracks(root, manifest);
  const normalization = manifest.shadowNormalization ?? shadowNormalization({});
  if (normalization.mode !== "two-pass-linear") throw new UserError("unsupported shadow normalization mode");
  mkdirSync(dirname(output), { recursive: true });
  const work = mkdtempSync(join(dirname(output), ".mix-"));
  try {
    await renderStems(work, manifest, tracks);
    const master = await masterMix(work, manifest, normalization);
    const report = { manifestSha256: digest, cutId: manifest.cutId, cutHash: manifest.cutHash,
      preset: manifest.mix.dspPresetId, sampleRate: manifest.sampleRate, totalSamples: manifest.totalSamples,
      activeStems: MIX_ROLES.filter((role) => tracks[role]?.length), master };
    if (comparison) {
      report.comparison = await compareRender(comparison.video, comparison.frames, manifest, work, report.activeStems, normalization);
      rmSync(join(work, "decoded.wav"));
    }
    writeJson(join(work, "report.json"), report);
    const previous = `${work}-previous`;
    if (existsSync(output)) renameSync(output, previous);
    try {
      renameSync(work, output);
    } catch (error) {
      if (existsSync(previous)) renameSync(previous, output);
      throw error;
    }
    rmSync(previous, { recursive: true, force: true });
    return report;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

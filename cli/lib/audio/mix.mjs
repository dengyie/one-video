import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { musicVolumeProps } from "../../../shared/music-envelope.mjs";
import { shadowNormalization } from "../core/audio-settings.mjs";
import { ffprobe, TEMPLATE_DIR } from "../core/ffmpeg.mjs";
import { UserError, writeJson } from "../core/project.mjs";
import { compareRender, measureMix, mixFfmpeg as ffmpeg } from "./mix-compare.mjs";
import { MIX_ROLES, resolveMixTracks } from "./mix-inputs.mjs";

const require = createRequire(import.meta.url);
const renderer = (...path) => require(join(TEMPLATE_DIR, "node_modules", "@remotion", "renderer", "dist", ...path));
const pcm = ["-c:a", "pcm_f32le", "-map_metadata", "-1", "-bitexact"];
const format = (rate) => `aformat=sample_fmts=s16:sample_rates=${rate}`;

function musicVolumes(event, { sampleRate, speechWindows, totalFrames, fps, mix, soundDirection }) {
  const { ducking } = mix;
  const duck = ducking.mode !== "off";
  const narration = speechWindows.map(({ startSample, endSample }) => [startSample / sampleRate, endSample / sampleRate]);
  const duration = Math.round(totalFrames / fps * 1000) / 1000;
  const { volume } = musicVolumeProps(fps, duration, {
    volume: event.gain, duckTo: duck ? ducking.targetGain : event.gain, fade: event.fadeSamples / sampleRate,
  }, duck ? narration : [], duck ? ducking.attackMs / 1000 : undefined, soundDirection);
  return Array.from({ length: totalFrames }, (_, frame) => volume(frame));
}

function musicGain(event, manifest) {
  // Use the pinned renderer's FFmpeg frame interpolation and quantization, not another curve implementation.
  const { ffmpegVolumeExpression } = renderer("assets", "ffmpeg-volume-expression.js");
  const { value, eval: when } = ffmpegVolumeExpression({ volume: musicVolumes(event, manifest),
    fps: manifest.fps, trimLeft: 0 });
  return `volume=${value}:eval=${when}`;
}

function delayedMusicParts(event, manifest, streamDelay, graph, parts) {
  const { sampleRate, fps, totalSamples, totalFrames } = manifest;
  const { stringifyFfmpegFilter } = renderer("stringify-ffmpeg-filter.js");
  const { flattenVolumeArray } = renderer("assets", "flatten-volume-array.js");
  const assetDuration = event.samples / sampleRate;
  const loopFrames = assetDuration * fps;
  const volumes = musicVolumes(event, manifest);
  for (let frame = 0; frame < totalFrames;) {
    if (!volumes[frame]) { frame++; continue; }
    const startInVideo = frame;
    const loop = Math.floor(frame / loopFrames);
    const trimLeft = frame - loop * loopFrames;
    do { frame++; } while (frame < totalFrames && volumes[frame] && Math.floor(frame / loopFrames) === loop);
    const volume = flattenVolumeArray(volumes.slice(startInVideo, frame));
    const filter = stringifyFfmpegFilter({ channels: event.channels, volume, fps, assetDuration,
      chunkLengthInSeconds: totalFrames / fps, forSeamlessAacConcatenation: false,
      trimLeftOffset: 0, trimRightOffset: 0, presentationTimeOffsetInSeconds: streamDelay, sampleRate,
      asset: { toneFrequency: 1, startInVideo, trimLeft, duration: frame - startInVideo,
        audioStartFrame: 0, playbackRate: 1, preservePitch: true } });
    if (!filter) continue;
    const label = `delayed${startInVideo}`;
    const input = filter.filter.replace("[0:a]", "[0:a:0]").replace(/\[a0\]$/, "");
    graph.push([input, format(sampleRate), "aformat=channel_layouts=stereo", "asetpts=N/SR/TB",
      filter.pad_start, `apad=whole_len=${totalSamples}`].filter(Boolean).join(",") + `[${label}]`);
    parts.push(`[${label}]`);
  }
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
        if (sourceInSample === 0 && event.sourceOutSample === undefined) {
          const probe = await ffprobe(file);
          const delay = Number(probe.streams.find(({ codec_type }) => codec_type === "audio")?.start_time);
          if (delay > 0 && probe.format?.format_name !== "mp3") {
            args.push("-i", file);
            delayedMusicParts(event, manifest, delay, graph, parts);
            continue;
          }
        }
        source = join(dir, "bed-source.wav");
        await ffmpeg(["-v", "error", "-i", file, "-map", "0:a:0", "-af",
          `${format(rate)},atrim=start_sample=${sourceInSample}:end_sample=${event.sourceOutSample ?? samples}`, "-ac", "2", "-c:a", "pcm_s16le", source]);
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
      activeStems: MIX_ROLES.filter((role) => tracks[role]?.length), master,
      ...(manifest.soundDirection && { listening: manifest.soundDirection.listening }) };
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

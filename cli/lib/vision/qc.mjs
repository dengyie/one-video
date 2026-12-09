// Post-render quality control: container/stream checks, loudness, silence gaps,
// black frames, frozen/slideshow segments, and per-scene frame samples for visual review.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { ffmpeg, ffprobe } from "../core/ffmpeg.mjs";
import { LOUDNESS_DEFAULTS } from "../core/audio-settings.mjs";
import { pool } from "../core/http.mjs";
import { captionAt, captionWindows, hardCaptionVisible, sourceCaptionVisible } from "../../../shared/caption-timing.mjs";
import { deviceCaptionSlot, hardCaptionBox } from "../../../shared/safe-layout.mjs";

export const QC_DEFAULTS = {
  loudness: LOUDNESS_DEFAULTS,
  durationTolerance: 0.5,
  silence: { noiseDb: -45, maxGap: 1.2 },
  black: { luma: 10, maxRun: 0.6 },
  // A sample is static when it barely differs from the one `window` seconds earlier,
  // so slow continuous drift counts as motion, as the viewer perceives it.
  frozen: { diff: 0.6, maxRun: 8, window: 1 },
  staticRatioMax: 0.45,
  sampleFps: 2,
};

export const qcSampleStep = (fps, thresholds) => Math.max(1, Math.round(fps / (thresholds?.sampleFps ?? QC_DEFAULTS.sampleFps)));

const SFX_REPEAT_MAX = 4;

export function repeatedSfx(timeline, offset, span) {
  const counts = new Map();
  for (const cue of timeline.sfx ?? []) {
    const end = Math.min(cue.endFrame === undefined ? Infinity : cue.endFrame / timeline.fps, cue.at + (cue.duration ?? 3));
    if (cue.volume === 0 || cue.at >= offset + span || end <= offset) continue;
    const id = cue.resolvedSound ?? cue.sound ?? cue.src;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].filter(([, count]) => count > SFX_REPEAT_MAX).map(([id, count]) => `${id} ×${count}`);
}

const SAMPLE_WIDTH = 64, SAMPLE_HEIGHT = 36;
const SAMPLE_SIZE = SAMPLE_WIDTH * SAMPLE_HEIGHT;
const MIN_PICTURE_SHARE = 0.5;
const CENTER_TOP = 8, CENTER_BOTTOM = 26;

function hasPictureDetail(frame, level, firstRow = 0, endRow = SAMPLE_HEIGHT) {
  const visited = new Uint8Array(frame.length);
  for (let i = firstRow * SAMPLE_WIDTH; i < endRow * SAMPLE_WIDTH; i++) {
    if (visited[i] || frame[i] < level) continue;
    const region = [i];
    visited[i] = 1;
    let left = SAMPLE_WIDTH, right = 0, top = SAMPLE_HEIGHT, bottom = 0;
    for (let k = 0; k < region.length; k++) {
      const j = region[k];
      const x = j % SAMPLE_WIDTH, y = Math.floor(j / SAMPLE_WIDTH);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      const add = (n) => {
        if (!visited[n] && frame[n] >= level) {
          visited[n] = 1;
          region.push(n);
        }
      };
      if (x > 0) add(j - 1);
      if (x < SAMPLE_WIDTH - 1) add(j + 1);
      if (y > firstRow) add(j - SAMPLE_WIDTH);
      if (y < endRow - 1) add(j + SAMPLE_WIDTH);
    }
    if (region.length >= 0.01 * frame.length && (bottom - top >= 3 || right - left >= 0.25 * SAMPLE_WIDTH)) return true;
  }
  return false;
}

function pictureMask(boxes) {
  if (!boxes?.length) return null;
  const mask = new Uint8Array(SAMPLE_SIZE);
  for (const [left, top, right, bottom] of boxes ?? []) {
    const x0 = Math.max(0, Math.floor(left * SAMPLE_WIDTH) - 1);
    const y0 = Math.max(0, Math.floor(top * SAMPLE_HEIGHT) - 1);
    const x1 = Math.min(SAMPLE_WIDTH, Math.ceil(right * SAMPLE_WIDTH) + 1);
    const y1 = Math.min(SAMPLE_HEIGHT, Math.ceil(bottom * SAMPLE_HEIGHT) + 1);
    for (let y = y0; y < y1; y++) mask.fill(1, y * SAMPLE_WIDTH + x0, y * SAMPLE_WIDTH + x1);
  }
  return mask;
}

function isBlackPicture(frame, luma, boxes) {
  if (frame.length !== SAMPLE_SIZE) return frame.every((v) => v < luma);
  const mask = pictureMask(boxes);
  // Older renders lack overlay bounds, so use the legacy center band and connected detail.
  const y0 = boxes ? 0 : CENTER_TOP, y1 = boxes ? SAMPLE_HEIGHT : CENTER_BOTTOM;
  let sum = 0, detail = 0, highlights = 0, pixels = 0;
  const picture = mask ? Uint8Array.from(frame) : frame;
  for (let i = y0 * SAMPLE_WIDTH; i < y1 * SAMPLE_WIDTH; i++) {
    if (mask?.[i]) { picture[i] = 0; continue; }
    const v = picture[i];
    sum += v;
    detail += Number(v >= 1.6 * luma);
    highlights += Number(v >= 3 * luma);
    pixels++;
  }
  return sum < luma * pixels && detail < 0.05 * pixels && highlights < 0.01 * pixels
    && !hasPictureDetail(picture, 1.6 * luma);
}

function captionRecoveryMasks(timeline, offsetFrame) {
  const captions = timeline?.captions;
  if (!captions?.enabled || captions.style === "none") return () => undefined;
  const { width, height, fps, scenes } = timeline;
  const u = Math.min(width, height) / 1080, portrait = height >= width * 1.5;
  const slot = deviceCaptionSlot(height, u, portrait);
  const visible = new Map(scenes.filter((s) => s.captions).map((s) => [
    s.id, { start: s.from / fps, end: (s.from + s.durationInFrames) / fps, device: s.type === "device" },
  ]));
  const windows = captionWindows(captions.items.filter((item) => visible.has(item.scene)), visible);
  const masks = new Map();
  return (fileFrame) => {
    const caption = captionAt(windows, (offsetFrame + fileFrame) / fps);
    if (!caption?.opacity || !hardCaptionVisible(captions, caption.item)) return undefined;
    const { item } = caption;
    if (!masks.has(item)) {
      const preset = item.preset ?? captions.preset;
      const [left, baseTop, right, baseBottom] = hardCaptionBox(item, width, height, portrait, preset,
        item.translation?.rows || item.externalCue !== undefined ? captions.wrap : undefined, sourceCaptionVisible(captions));
      let top = baseTop, bottom = baseBottom;
      if (visible.get(item.scene).device) {
        top = slot.top / height;
        bottom = 1 - slot.bottom / height;
      }
      const motion = sourceCaptionVisible(captions) && (item.style ?? captions.style) === "kinetic" ? 18 * u : 0;
      masks.set(item, pictureMask([[left - motion / width, top - motion / height, right + motion / width, bottom + motion / height]]));
    }
    return masks.get(item);
  };
}

function blackFrameState(frame, luma, boxes, hasOverlayProbes, captionMask) {
  if (boxes || (!hasOverlayProbes && !captionMask)) return isBlackPicture(frame, luma, boxes) ? "dark" : "picture";
  if (isBlackPicture(frame, luma, [])) return "dark";
  const uncovered = captionMask ? frame.map((value, i) => captionMask[i] ? 0 : value) : frame;
  const detail = 1.6 * luma;
  if (uncovered.reduce((n, value) => n + Number(value >= detail), 0) >= MIN_PICTURE_SHARE * frame.length ||
      (uncovered.length === SAMPLE_SIZE && hasPictureDetail(uncovered, detail, CENTER_TOP, CENTER_BOTTOM))) return "picture";
  return "unknown";
}

// Minimal PNG decoder for 8-bit grayscale, non-interlaced images (what ffmpeg emits with format=gray).
export function decodeGrayPng(buf) {
  let off = 8, w = 0, h = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 0 || data[12] !== 0) throw new Error("expected 8-bit gray non-interlaced PNG");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (w + 1)];
    const row = raw.subarray(y * (w + 1) + 1, (y + 1) * (w + 1));
    for (let x = 0; x < w; x++) {
      const a = x > 0 ? px[y * w + x - 1] : 0;
      const b = y > 0 ? px[(y - 1) * w + x] : 0;
      const c = x > 0 && y > 0 ? px[(y - 1) * w + x - 1] : 0;
      let v = row[x];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * w + x] = v & 255;
    }
  }
  return { width: w, height: h, pixels: px };
}

// Group consecutive true flags into [startSec, endSec] runs.
export function runs(flags, step) {
  const out = [];
  let s = -1;
  flags.forEach((f, i) => {
    if (f && s < 0) s = i;
    if (!f && s >= 0) { out.push([s * step, i * step]); s = -1; }
  });
  if (s >= 0) out.push([s * step, flags.length * step]);
  return out;
}

export function analyzeFrames(frames, fps, t = QC_DEFAULTS, overlaySamples = []) {
  const step = 1 / fps;
  const means = frames.map((f) => f.reduce((s, v) => s + v, 0) / f.length);
  const lag = Math.max(1, Math.round((t.frozen.window ?? step) * fps));
  const pictureCoverage = [];
  const diffs = frames.map((f, i) => {
    if (i < lag) return Infinity;
    const p = frames[i - lag];
    const current = overlaySamples[i], prior = overlaySamples[i - lag];
    const mask = current && prior && f.length === SAMPLE_SIZE ? pictureMask([...prior, ...current]) : null;
    let d = 0, pictureDiff = 0, pixels = 0;
    for (let j = 0; j < f.length; j++) {
      const delta = Math.abs(f[j] - p[j]);
      d += delta;
      if (!mask?.[j]) { pictureDiff += delta; pixels++; }
    }
    const coverage = current && prior && f.length === SAMPLE_SIZE ? pixels / f.length : null;
    const masked = !!mask && coverage >= MIN_PICTURE_SHARE;
    pictureCoverage.push({ sample: i, previous: i - lag, coverage, method: masked ? "masked" : "whole-frame" });
    return masked ? pictureDiff / pixels : d / f.length;
  });
  const total = frames.length * step;
  const black = runs(frames.map((f, i) => isBlackPicture(f, t.black.luma, overlaySamples[i])), step)
    .filter(([a, b]) => b - a > t.black.maxRun && a > 0.5 && b < total - 0.5);
  const staticFlags = diffs.map((d) => d < t.frozen.diff);
  const frozen = runs(staticFlags, step).filter(([a, b]) => b - a > t.frozen.maxRun);
  const staticRatio = staticFlags.filter(Boolean).length / Math.max(1, frames.length);
  return { black, frozen, staticRatio, means, diffs, pictureCoverage };
}

function parseLoudnorm(stderr) {
  const m = stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  if (!m) return null;
  const j = JSON.parse(m[0]);
  return { integrated: Number(j.input_i), truePeak: Number(j.input_tp), lra: Number(j.input_lra) };
}

function parseSilence(stderr) {
  const out = [];
  let start = null;
  for (const line of stderr.split("\n")) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/);
    const e = line.match(/silence_end:\s*([\d.]+)/);
    if (s) start = Number(s[1]);
    if (e && start !== null) { out.push([Math.max(0, start), Number(e[1])]); start = null; }
  }
  return out;
}

const speechLines = (scene, offset, span) => (scene.lines ?? [])
  .map(({ start, end }) => [Math.max(start, offset - scene.start), Math.min(end, scene.duration, offset + span - scene.start)])
  .filter(([start, end]) => end - start >= 0.05);

const speechGap = (start, end, silence) => Math.min(silence.maxGap, 0.8 * (end - start));

function plannedAudioSilence(timeline, from, to) {
  if (!timeline.soundDirection || !(to > from)) return false;
  if (timeline.scenes.some((scene) => {
    const asset = timeline.assets?.[scene.props?.asset];
    if (scene.props?.muted === false && asset?.kind === "video" && !(asset.seq && asset.frames)) return true;
    const end = scene.from + scene.durationInFrames;
    if (!scene.audio || scene.from >= to || end <= from) return false;
    if (!scene.lines?.length) return true;
    const { fps } = timeline;
    return scene.lines.some((line) =>
      Math.min(end, to, scene.from + line.end * fps) > Math.max(scene.from, from, scene.from + line.start * fps));
  })) return false;
  return ["music", "sfx"].every((role) => {
    let current = from;
    for (const scene of timeline.soundDirection.scenes) {
      for (const window of role === "music" ? scene.music : scene.sfx.windows) {
        if (window.toFrame <= current) continue;
        if (window.fromFrame > current || window.mode !== "silent") return false;
        current = window.toFrame;
        if (current >= to) return true;
      }
    }
    return false;
  });
}

export function voiceGaps(timeline, { readVoice, offset = 0, span = timeline.duration - offset, silence = QC_DEFAULTS.silence } = {}) {
  const gaps = [];
  const level = 32768 * 10 ** (silence.noiseDb / 20);
  for (const scene of timeline.scenes) {
    const lines = speechLines(scene, offset, span);
    if (!lines.length) continue;
    let voice;
    try {
      if (scene.audio) voice = readVoice?.(scene.audio);
    } catch { /* An unreadable source cannot contribute any narration. */ }
    for (const [start, end] of lines) {
      const at = scene.start - offset;
      if (!voice) { gaps.push([start + at, end + at]); continue; }
      const { samples, channels, sampleRate } = voice;
      const first = Math.round(start * sampleRate), last = Math.round(end * sampleRate);
      const min = Math.ceil(speechGap(start, end, silence) * sampleRate);
      let quiet = first;
      const record = (i) => { if (i - quiet >= min) gaps.push([quiet / sampleRate + at, i / sampleRate + at]); };
      for (let i = first; i < last; i++) {
        for (let c = 0; c < channels; c++) {
          if (Math.abs(samples[i * channels + c] ?? 0) < level) continue;
          record(i);
          quiet = i + 1;
          break;
        }
      }
      record(last);
    }
  }
  return gaps;
}

async function readGrayFrames(video, step, select = (index) => index % step === 0) {
  const bytesPerFrame = SAMPLE_SIZE;
  const frames = [];
  let pending = Buffer.alloc(0), index = 0;
  // Bundled FFmpeg has no fps/select filter; stream grayscale frames and subsample in Node.
  await ffmpeg(["-loglevel", "error", "-i", video, "-an", "-vf", `scale=${SAMPLE_WIDTH}:${SAMPLE_HEIGHT},format=gray`, "-c:v", "rawvideo", "-threads", "1", "-f", "image2pipe", "pipe:1"], {
    onStdout(chunk) {
      const bytes = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let start = 0;
      for (; start + bytesPerFrame <= bytes.length; start += bytesPerFrame) {
        if (select(index++)) frames.push(Buffer.from(bytes.subarray(start, start + bytesPerFrame)));
      }
      pending = bytes.subarray(start);
    },
  });
  if (pending.length) throw new Error("FFmpeg returned an incomplete grayscale frame");
  return { frames, frameCount: index };
}

export async function sampleGrayFrames(video, step, select) {
  return (await readGrayFrames(video, step, select)).frames;
}

export async function verifyBlackRuns({ video, candidates, fps, step, frameCount, luma, maxRun, boxesAt, transitions = [],
  timeline, offsetFrame = 0, read = sampleGrayFrames }) {
  const windows = candidates.map(([from, to]) => {
    const first = Math.round(from * fps), end = Math.min(frameCount, Math.round(to * fps));
    const left = Math.max(0, first - step), right = Math.min(frameCount - 1, end + step);
    const indices = Array.from({ length: right - left + 1 }, (_, i) => left + i);
    return { first, end, indices };
  });
  const wanted = [...new Set(windows.flatMap((w) => w.indices))].sort((a, b) => a - b);
  if (!wanted.length) return [];
  const keys = new Set(wanted);
  const frames = await read(video, 1, (index) => keys.has(index));
  const byFrame = new Map(wanted.map((f, i) => [f, frames[i]]));
  const captionMaskAt = captionRecoveryMasks(timeline, offsetFrame);
  return windows.flatMap(({ first, end, indices }) => {
    if (indices.some((f) => !byFrame.get(f))) return [{ from: first, to: end, confirmed: null }];
    const left = indices[0];
    const boxes = indices.map(boxesAt);
    const hasOverlayProbes = boxes.some(Array.isArray);
    const states = indices.map((f, i) => blackFrameState(byFrame.get(f), luma, boxes[i], hasOverlayProbes, boxes[i] ? undefined : captionMaskAt(f)));
    const findings = [];
    for (const [a, b] of runs(states.map((state) => state !== "picture"), 1)) {
      const from = left + a, to = left + b;
      if ((to - from) / fps <= maxRun) continue;
      const darkInCandidate = states.slice(Math.max(a, first - left), Math.min(b, end - left)).includes("dark");
      const coarseAnchor = first + Math.max(0, Math.ceil((from - first) / step)) * step;
      if (!darkInCandidate && (hasOverlayProbes || coarseAnchor >= Math.min(to, end))) continue;
      const confirmed = states.slice(a, b).includes("unknown") ? null : true;
      const pictureBefore = states[a - 1] === "picture", pictureAfter = states[b] === "picture";
      const expected = transitions.find(({ start, end, kind }) => from >= start && to <= end &&
        (kind === "opening-fade" ? from === 0 && pictureAfter
          : kind === "closing-fade" ? to === frameCount && pictureBefore
          : pictureBefore && pictureAfter));
      findings.push({ from, to, confirmed, ...(expected && { expected: expected.kind }) });
    }
    return findings.length ? findings : [{ from: first, to: end, confirmed: false }];
  });
}

function blackTransitionWindows(timeline, offsetFrame, frameCount) {
  const windows = [];
  const lastFrame = timeline.totalFrames ?? Math.round(timeline.duration * timeline.fps);
  for (const [i, s] of timeline.scenes.entries()) {
    const tr = s.transitionIn;
    if (!tr?.frames) continue;
    if (i === 0 && offsetFrame === 0 && tr.type === "fade") windows.push({ start: 0, end: tr.frames, kind: "opening-fade" });
    if (i > 0 && tr.type === "dip") {
      const start = s.from - tr.lead - offsetFrame;
      windows.push({ start, end: start + tr.frames, kind: "dip" });
    }
  }
  const close = timeline.scenes.at(-1)?.transitionOut;
  if (close?.type === "fade" && close.frames && offsetFrame + frameCount >= lastFrame) {
    windows.push({ start: lastFrame - close.frames - offsetFrame, end: lastFrame - offsetFrame, kind: "closing-fade" });
  }
  return windows;
}

// A part render starts `offset` seconds into the timeline and runs `span` seconds: the duration
// check, the narration intervals and the scene samples are taken on the file's own clock.
export async function runQc({ video, timeline, outDir, bounds, readVoice, thresholds = {}, offset = 0, span, partFrameCount, trustTransitions = true }) {
  const t = deepMerge(QC_DEFAULTS, thresholds);
  const checks = [];
  const add = (id, status, detail) => checks.push({ id, status, detail });
  if (timeline.soundDirection) add("sound-direction-listening", "not_checked", "Actual sound, narration masking, and musical fit need human listening");
  const voice = bounds?.voice;
  const fallback = voice?.fallbackFor ? voice : bounds?.voiceFallback;
  if (fallback?.fallbackFor) add("voice-fallback", "warn", fallback.provider &&
      (fallback.provider !== "mango" || (fallback.fallbackFor.provider && fallback.fallbackFor.provider !== "mango"))
    ? `used ${fallback.provider} (${fallback.model}) for all narration instead of ${fallback.fallbackFor.provider} (${fallback.fallbackFor.model})`
    : `used stock voice "${fallback.voice}" (${fallback.model}) instead of the requested clone (${fallback.fallbackFor.model})`);

  const repeats = bounds?.sfxRepeats;
  if (repeats?.length) add("sfx-repeat", "warn", `${repeats.join(", ")} (more than ${SFX_REPEAT_MAX} uses of the same effect)`);

  const probe = await ffprobe(video);
  const v = probe.streams.find((s) => s.codec_type === "video");
  const a = probe.streams.find((s) => s.codec_type === "audio");
  const duration = Number(probe.format.duration);
  const [num, den] = String(v?.r_frame_rate).split("/").map(Number);
  const detectedFps = den ? num / den : num;
  const fps = detectedFps > 0 ? detectedFps : timeline.fps;
  span ??= partFrameCount ? partFrameCount / fps : timeline.duration - offset;
  if (!v) add("video-stream", "fail", "no video stream");
  else {
    add("video-codec", v.codec_name === "h264" ? "pass" : "warn", `${v.codec_name} ${v.pix_fmt}`);
    add("resolution", v.width === timeline.width && v.height === timeline.height ? "pass" : "fail", `${v.width}x${v.height} (expected ${timeline.width}x${timeline.height})`);
    add("fps", Math.abs(detectedFps - timeline.fps) < 0.01 ? "pass" : "fail", `${detectedFps.toFixed(3)} fps (expected ${timeline.fps})`);
  }
  if (!a) add("audio-stream", "fail", "no audio stream");
  else add("audio-codec", a.codec_name === "aac" ? "pass" : "warn", `${a.codec_name} ${a.sample_rate}Hz ${a.channels}ch`);
  add("duration", Math.abs(duration - span) <= t.durationTolerance ? "pass" : "fail", `${duration.toFixed(2)}s (${offset ? `part from ${offset}s: ${+span.toFixed(2)}` : `timeline ${timeline.duration}`}s)`);

  const fmt = (rs) => rs.map(([s, e]) => `${s.toFixed(1)}–${e.toFixed(1)}s`).join(", ");
  const scheduled = timeline.scenes.flatMap((s) => speechLines(s, offset, span)
    .map(([start, end]) => [start + s.start - offset, end + s.start - offset]));
  let loud = null;
  if (a) {
    const minGap = scheduled.reduce((min, [s, e]) => Math.min(min, speechGap(s, e, t.silence)), t.silence.maxGap);
    const { stderr } = await ffmpeg(["-i", video, "-map", "0:a:0", "-af", `silencedetect=noise=${t.silence.noiseDb}dB:d=${minGap},loudnorm=I=${t.loudness.target}:TP=${t.loudness.maxTruePeak}:print_format=json`, "-f", "null", "-"]);
    loud = parseLoudnorm(stderr);
    const silences = parseSilence(stderr);
    const deadAir = silences.filter(([s, e]) => e - s >= t.silence.maxGap && s > 0.5 && e < duration - 1);
    const cutSpeech = scheduled.flatMap(([start, end]) => silences
      .map(([s, e]) => [Math.max(s, start), Math.min(e, end)])
      .filter(([s, e]) => e - s >= speechGap(start, end, t.silence)));
    if (loud && /"input_tp"\s*:\s*"-inf"/.test(stderr) && trustTransitions && fps === timeline.fps && !scheduled.length
        && plannedAudioSilence(timeline, Math.round(offset * fps), Math.round((offset + span) * fps))) {
      add("loudness", "not_checked", "no loudness target for verified silence in the sound direction plan");
      add("true-peak", "pass", "-inf dBTP (digital silence)");
    } else if (loud) {
      const off = Math.abs(loud.integrated - t.loudness.target);
      add("loudness", off <= t.loudness.tolerance ? "pass" : off <= t.loudness.tolerance * 2 ? "warn" : "fail", `${loud.integrated.toFixed(1)} LUFS (target ${t.loudness.target}±${t.loudness.tolerance})`);
      add("true-peak", loud.truePeak <= t.loudness.maxTruePeak ? "pass" : "warn", `${loud.truePeak.toFixed(1)} dBTP (max ${t.loudness.maxTruePeak})`);
    } else add("loudness", "warn", "loudnorm produced no measurement");
    add("dead-air", deadAir.length ? "warn" : "pass", deadAir.length ? fmt(deadAir) : `no gap > ${t.silence.maxGap}s`);
    add("silence-in-mix-narration", cutSpeech.length ? "fail" : "pass", cutSpeech.length
      ? fmt(cutSpeech) : scheduled.length ? "no silent gaps during scheduled speech" : "no narration scheduled");
  }
  const inSpeech = voiceGaps(timeline, { readVoice, offset, span, silence: t.silence });
  add("silence-in-narration", inSpeech.length ? "fail" : "pass", inSpeech.length
    ? `silent or missing voice stem: ${fmt(inSpeech)}`
    : scheduled.length ? "no gaps in the voice stem" : "no narration scheduled");

  const step = qcSampleStep(fps, t);
  const { frames, frameCount } = v ? await readGrayFrames(video, step) : { frames: [], frameCount: 0 };
  const boxesAt = (frame) => bounds && frame % bounds.step === 0 ? bounds.samples[frame / bounds.step] : undefined;
  const overlaySamples = frames.map((_, i) => boxesAt(i * step));
  const fa = analyzeFrames(frames, fps / step, t, overlaySamples);
  const linkedTimeline = trustTransitions && fps === timeline.fps ? timeline : undefined;
  const offsetFrame = Math.round(offset * fps);
  const transitions = linkedTimeline ? blackTransitionWindows(linkedTimeline, offsetFrame, frameCount) : [];
  const blackAudit = await verifyBlackRuns({ video, candidates: fa.black, fps, step, frameCount,
    luma: t.black.luma, maxRun: t.black.maxRun, boxesAt, transitions, timeline: linkedTimeline, offsetFrame });
  const black = blackAudit.filter((r) => r.confirmed !== false && !r.expected);
  const blackReason = bounds?.samples?.some(Array.isArray) ? undefined : "no overlay probes";
  const blackStatus = blackReason ? "warn" : "fail";
  if (v) {
    add("black-frames", black.length ? blackStatus : "pass", black.length
      ? fmt(black.map(({ from, to }) => [from / fps, to / fps])) + (blackReason ? ` (${blackReason})` : "") : "none");
    add("frozen-segments", fa.frozen.length ? "warn" : "pass", fa.frozen.length ? `${fmt(fa.frozen)} (> ${t.frozen.maxRun}s without motion)` : "none");
    add("static-ratio", fa.staticRatio <= t.staticRatioMax ? "pass" : "warn", `${(fa.staticRatio * 100).toFixed(0)}% of samples nearly static (max ${(t.staticRatioMax * 100).toFixed(0)}%)`);
  }

  // One frame per scene at 60% of its length (after entrances settle) for visual review.
  const framesDir = join(outDir, "frames");
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });
  const samples = (v ? timeline.scenes : []).map((s, i) => ({ scene: s.id, type: s.type, at: Math.max(0, Math.min(duration - 0.05, s.start + s.duration * 0.6 - offset)), file: join(framesDir, `${String(i + 1).padStart(2, "0")}-${s.id}.jpg`), inFile: s.start + s.duration > offset && s.start < offset + duration }))
    .filter((x) => x.inFile);
  await pool(samples, 4, (s) => ffmpeg(["-ss", s.at.toFixed(3), "-i", video, "-frames:v", "1", "-vf", "scale=960:-2", "-c:v", "mjpeg", "-q:v", "4", "-y", s.file]));

  const findingsDir = join(outDir, "findings");
  rmSync(findingsDir, { recursive: true, force: true });
  const visual = [
    ...black.map((range) => ({ ...range, id: "black-frames", status: blackStatus, threshold: t.black,
      ...(blackReason && { reason: blackReason }) })),
    ...fa.frozen.map(([a, b]) => ({ from: Math.round(a * fps), to: Math.min(frameCount, Math.round(b * fps)),
      id: "frozen-segments", status: "warn", threshold: t.frozen })),
  ];
  if (visual.length) mkdirSync(findingsDir, { recursive: true });
  for (const [i, finding] of visual.entries()) {
    const { from, to, id } = finding;
    finding.files = await pool([...new Set([from, Math.floor((from + to - 1) / 2), to - 1])], 3, async (frame) => {
      const file = join(findingsDir, `${id}-${i + 1}-f${frame}.jpg`);
      await ffmpeg(["-ss", String(frame / fps), "-i", video, "-frames:v", "1", "-vf", "scale=960:-2", "-c:v", "mjpeg", "-q:v", "4", "-y", file]);
      return { frame, file };
    });
  }

  const verdict = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "pass";
  return {
    checkedAt: new Date().toISOString(),
    video,
    verdict,
    probe: { duration, fps, width: v?.width, height: v?.height, videoCodec: v?.codec_name, audioCodec: a?.codec_name, sizeBytes: Number(probe.format.size) },
    loudness: loud,
    ...(voice && { voice }),
    ...(bounds?.audio && { audio: bounds.audio }),
    checks,
    visual: { findings: visual, blackAudit, sampleStep: step, sampleFps: fps / step,
      auditFps: fps, pictureCoverage: fa.pictureCoverage },
    frames: samples.map(({ scene, type, at, file }) => ({ scene, type, at: Math.round((at + offset) * 100) / 100, file })),
  };
}

function deepMerge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = v && typeof v === "object" && !Array.isArray(v) ? deepMerge(a[k] ?? {}, v) : v;
  return out;
}

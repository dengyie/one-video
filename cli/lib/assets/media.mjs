// Media files of a fetched asset: the cut clip, its JPEG frame sequence, depth and luma maps.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpeg, ffprobe, ffprobeSync } from "../core/ffmpeg.mjs";
import { pickClipPrompt } from "../prompts/index.mjs";

export const CLIP_MAX = 20;

// A downloaded video becomes a short, silent, ≤1080p H.264 clip: `clip: [start, seconds]`
// picks the window (default the first CLIP_MAX seconds). Returns the clip's dimensions.
export async function cutClip(src, dest, clip) {
  const [start, seconds] = Array.isArray(clip) ? [clip[0] ?? 0, clip[1] ?? CLIP_MAX] : [0, CLIP_MAX];
  await ffmpeg(["-y", "-ss", String(start), "-i", src, "-t", String(Math.min(seconds, 60)), "-an",
    "-vf", "scale=min(1920\\,iw):-2:flags=lanczos", "-r", "30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", dest]);
  const v = (await ffprobe(dest)).streams.find((x) => x.codec_type === "video");
  if (!v) throw new Error(`clip ${dest} has no video stream (start ${start}s past the end?)`);
  return { width: v.width, height: v.height, duration: +(+v.duration || seconds).toFixed(2) };
}

// Where to cut a source longer than two clips when the manifest names no window: archive films open
// on title cards and countdown leaders, so the first seconds are rarely the shot. Frames sampled
// across the film go to a vision model, which picks the one that shows the brief in live action; the
// clip is cut around it. Without a model the opening fifth is skipped. Returns { clip, pick } or null.
export const sampleTimes = (duration, k = 8) => Array.from({ length: k }, (_, i) => +((duration * (i + 0.5)) / k).toFixed(2));
// The window opens on `t`: a scene plays its clip from the start, often for only a few seconds, so
// the frame that was checked is the one on screen first.
export const windowFrom = (t, duration, seconds = CLIP_MAX) => +Math.max(0, Math.min(t, duration - seconds)).toFixed(2);

// `askFn` is the LLM client's ask (passed in: assets sits below llm); frames go to it as JPEG paths.
export async function pickClipWindow(src, { brief, llm, askFn, grab = grabFrame, probe = ffprobe, onWarn = () => {} } = {}) {
  const duration = +(await probe(src)).format?.duration || 0;
  if (duration <= CLIP_MAX * 2) return null;
  const times = sampleTimes(duration);
  const tmp = mkdtempSync(join(tmpdir(), "ov-pick-"));
  try {
    if (!askFn) throw new Error("no vision model");
    const frames = [];
    for (const [i, t] of times.entries()) frames.push(await grab(src, t, join(tmp, `${i}.jpg`)));
    // A reply that does not describe every frame did not see them (a relay can drop the images and the
    // model still answers): asked once more, then treated as no answer — never as "nothing fits".
    let data, model;
    for (let attempt = 0; ; attempt++) {
      ({ data, model } = await askFn({ prompt: pickClipPrompt({ count: times.length, times, brief }), images: frames, json: true, maxTokens: 2500, config: { llm } }));
      if (Array.isArray(data?.frames) && data.frames.length === times.length && data.frames.every((f) => String(f ?? "").trim())) break;
      if (attempt) throw new Error(`${model} described ${Array.isArray(data?.frames) ? data.frames.length : "none"} of ${times.length} frames twice`);
    }
    // -1: nothing in the film shows the brief; cut past the opening and say so (another pick or query is due).
    if (data?.best === -1) {
      onWarn(`no frame of this film shows "${brief}" (${model}: ${String(data.reason ?? "").slice(0, 120)}); try the next pick or another query`);
      return { clip: [windowFrom(duration * 0.2, duration), CLIP_MAX], pick: { model, at: null, reason: data.reason ?? null, fits: false } };
    }
    if (!Number.isInteger(data?.best) || data.best < 0 || data.best >= times.length) throw new Error(`no frame index in reply`);
    return { clip: [windowFrom(times[data.best], duration), CLIP_MAX], pick: { model, at: times[data.best], ...(data.frames?.[data.best] ? { saw: String(data.frames[data.best]) } : {}), reason: data.reason ?? null } };
  } catch (e) {
    onWarn(`clip window: ${e.message.split("\n")[0].slice(0, 160)}; skipping the opening fifth instead`);
    return { clip: [windowFrom(duration * 0.2, duration), CLIP_MAX], pick: null };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function grabFrame(src, t, out) {
  await ffmpeg(["-y", "-v", "error", "-ss", String(t), "-i", src, "-frames:v", "1", "-vf", "scale=384:-2", "-q:v", "4", out]);
  return out;
}

// Clips render from a JPEG sequence next to the mp4 (assets/<id>.frames/0001.jpg…): <Img> per frame
// is deterministic and light, where <OffthreadVideo>'s frame cache shrinks with free memory and on
// a 2 GB render node evicts frames as soon as they are decoded ("No frame found at position").
const clipSibling = (file, suffix) => file.replace(/\.mp4$/i, "") + suffix;
export const framesDir = (file) => clipSibling(file, ".frames");
// Depth map made by `onevideo depth`: one PNG for an image, a PNG sequence dir for a video.
export const depthPath = (a) => (a.kind === "video" ? clipSibling(a.file, ".depth") : a.file.replace(/\.[a-z0-9]+$/i, ".depth.png"));
// Coarse luma grid written alongside it, for text legibility (see cli/py/luma.py).
export const lumaPath = (a) => a.file.replace(/\.[a-z0-9]+$/i, ".luma.json");
export const countFrames = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4,}\.jpg$/.test(f)).length : 0);

const parseRate = (rate) => {
  const [n, d] = String(rate).split("/").map(Number);
  const fps = n / d;
  return Number.isFinite(fps) && fps > 0 ? fps : undefined;
};

// A fine timestamp grid is not a playback cadence. Like FFmpeg's rate guess, prefer the
// average when the nominal rate is unusually high and the average is a normal video rate.
const sequenceRate = (v) => {
  const nominal = parseRate(v.r_frame_rate);
  const average = parseRate(v.avg_frame_rate);
  if (nominal && nominal <= 210) return v.r_frame_rate;
  return average && average <= 210 ? v.avg_frame_rate : "30/1";
};

// Match FFmpeg's automatic video selection for MP4 tracks (ties keep the first stream).
const sequenceStream = (streams) => {
  let selected;
  let best = -1;
  for (const stream of streams) {
    if (stream.codec_type !== "video") continue;
    const score = stream.disposition?.attached_pic ? 0
      : stream.width * stream.height + (stream.disposition?.default ? 5_000_000 : 0);
    if (score > best) {
      selected = stream;
      best = score;
    }
  }
  return selected;
};

export function clipClock(file, { sequence = false, sequenceFrames = 0 } = {}) {
  const { streams } = ffprobeSync(file);
  const v = sequence ? sequenceStream(streams) : streams.find((s) => s.codec_type === "video");
  if (!v) return {};
  let fps = parseRate(sequence ? sequenceRate(v) : v.avg_frame_rate);
  if (sequence && sequenceFrames && fps) {
    const nominal = parseRate(v.r_frame_rate);
    const duration = Number(v.duration);
    // Existing sequences can predate the extraction rate cap. Choose the cadence that
    // accounts for their JPEG count, allowing a frame of rounding at the clip boundary.
    if (nominal > 210 && Number.isFinite(duration) && duration > 0) {
      const error = Math.abs(sequenceFrames - fps * duration);
      if (error > 1 && Math.abs(sequenceFrames - nominal * duration) < error) fps = nominal;
    }
  }
  const frames = Number(v.nb_frames);
  return fps ? { fps, ...(frames > 0 && { frames }) } : {};
}

export async function clipFrames(mp4, dir) {
  const v = sequenceStream((await ffprobe(mp4)).streams);
  if (!v) throw new Error(`no video stream in ${mp4}`);
  const rate = sequenceRate(v);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await ffmpeg(["-y", "-i", mp4, "-map", `0:${v.index}`, "-an", "-r", rate, "-q:v", "4", "-start_number", "1", join(dir, "%04d.jpg")]);
  const n = countFrames(dir);
  if (!n) throw new Error(`no frames extracted from ${mp4}`);
  return n;
}

export const assetFileExists = (publicDir, item) => Boolean(item.file) && existsSync(join(publicDir, item.file));

// Frames between depth maps of a clip: every 2nd only where a footage title is cut out behind the
// subject; dives, word dodging and scrims sample a few moments, so every 8th does.
export function depthStep(storyboard, id) {
  if (!storyboard) return 2;
  return storyboard.scenes.some((s) => s.type === "footage" && s.props?.asset === id && s.props?.title?.behind) ? 2 : 8;
}

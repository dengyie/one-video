import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, posix, relative, sep } from "node:path";
import { LEGACY_DUCK_RAMP_SECONDS } from "../../../shared/music-envelope.mjs";
import { shadowNormalization } from "../core/audio-settings.mjs";
import { ffmpeg, ffprobe } from "../core/ffmpeg.mjs";
import { warn, writeJson } from "../core/project.mjs";
import { loadCatalog } from "../library/catalog.mjs";
import { recordMusicTrack, timelineMusicEntry } from "../audio/music.mjs";
import { mixInputHashes } from "../audio/mix-inputs.mjs";
import { recordSfxTrack } from "./sfx.mjs";
import { recordNarrationTrack } from "../audio/narration.mjs";

const SAMPLE_RATE = 48000;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const jsonHash = (value) => hash(JSON.stringify(value));
const within = (path) => path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);

async function measureAudio(file) {
  const { streams, format } = await ffprobe(file);
  const audio = streams.find((stream) => stream.codec_type === "audio");
  if (!(audio?.channels > 0)) return;
  const filters = [`aformat=sample_fmts=s16:sample_rates=${SAMPLE_RATE}`];
  if (format?.format_name?.split(",").includes("mov")) {
    // MOV defines a track endpoint, but FFmpeg can decode the rest of the last packet.
    const [num, den] = (audio.time_base ?? "").split("/").map(Number);
    const end = Math.round(audio.duration_ts * num * SAMPLE_RATE / den);
    if (Number.isSafeInteger(end) && end > 0) filters.push(`atrim=end_sample=${end}`);
  }
  // Remotion's FFmpeg ships a WAV muxer, not a raw PCM muxer. Mono s16 bitexact with no metadata has a 44-byte header.
  const header = Buffer.alloc(44);
  let bytes = 0;
  await ffmpeg(["-v", "error", "-i", file, "-map", "0:a:0", "-af", filters.join(","),
    "-ac", "1", "-c:a", "pcm_s16le", "-map_metadata", "-1", "-bitexact", "-f", "wav", "pipe:1"], {
    onStdout(chunk) {
      if (bytes < header.length) chunk.copy(header, bytes, 0, Math.min(chunk.length, header.length - bytes));
      bytes += chunk.length;
    },
  });
  const payload = bytes - header.length;
  if (payload >= 0 && payload % 2 === 0 && header.toString("ascii", 36, 40) === "data") {
    return { sampleRate: SAMPLE_RATE, channels: audio.channels, samples: payload / 2 };
  }
}

async function readAsset(project, src) {
  if (typeof src !== "string" || !src || src.includes("\\") || src.startsWith("/") ||
      src.split("/").some((part) => !part || part === "." || part === "..") || /[:?#]/.test(src)) {
    return { status: "unavailable" };
  }
  const asset = { path: `public/${src}`, status: "unavailable" };
  try {
    const publicDir = realpathSync(project.p("public"));
    const file = realpathSync(project.p("public", src));
    if (!within(relative(publicDir, file)) || !statSync(file).isFile()) return asset;
    const bytes = readFileSync(file);
    Object.assign(asset, { status: "hashed", sha256: hash(bytes) });
    try {
      Object.assign(asset, await measureAudio(file));
    } catch { /* Unrecognized media still has a byte identity. */ }
  } catch { /* Missing or inaccessible source; never substitute another file. */ }
  return asset;
}

export async function collectAudioManifest(project, timeline, { catalog = loadCatalog() } = {}) {
  const { fps, totalFrames, narration, music, soundDirection } = timeline;
  const cutId = basename(project.paths.timeline, ".json").replace(/^timeline/, "main").replace(/\.(\d+x\d+)$/, "-$1");
  const sampleAtFrame = (frame) => Math.round(frame * SAMPLE_RATE / fps);
  const totalSamples = sampleAtFrame(totalFrames);
  const sampleAtTime = (seconds) => Math.min(totalSamples, Math.max(0, Math.round(seconds * SAMPLE_RATE)));
  const tracks = [];
  const fallbacks = [];
  const files = new Map();
  async function track(role, events, provenance) {
    if (!events.length) return;
    const assets = new Map(), placements = [];
    for (const { src, start, end, id, gain, ...event } of events) {
      const key = JSON.stringify([src, event.requestedSound, event.sceneId]);
      if (!assets.has(key)) {
        if (!files.has(src)) files.set(src, await readAsset(project, src));
        const asset = files.get(src);
        const assetId = `${role}-${assets.size + 1}`;
        assets.set(key, { assetId, ...asset, ...provenance(asset, event) });
      }
      placements.push({ eventId: id, sourceId: assets.get(key).assetId, startSample: sampleAtFrame(Math.min(totalFrames, start)),
        endSample: sampleAtFrame(Math.min(totalFrames, end)), sourceInSample: 0, gain,
        ...(gain > 0 && { gainDb: 20 * Math.log10(gain) }), ...event });
    }
    tracks.push({ role, required: role === "voice", assets: [...assets.values()], placements });
  }

  await recordNarrationTrack(project, timeline, fallbacks, track);
  const bgm = await recordMusicTrack(project, timeline, { sampleRate: SAMPLE_RATE, sampleAtFrame, totalSamples, track });

  await recordSfxTrack(timeline, catalog, fallbacks, track);

  return { version: 1, profile: "legacy-shadow", cutId, cutHash: jsonHash(timeline), fps, totalFrames, sampleRate: SAMPLE_RATE,
    ...(project.paths.config && { inputHashes: mixInputHashes(project, timelineMusicEntry(timeline)), shadowNormalization: shadowNormalization(project.config) }),
    totalSamples, speechWindows: (narration ?? []).map(([start, end]) => ({ startSample: sampleAtTime(start), endSample: sampleAtTime(end) })),
    tracks, fallbacks,
    ...(soundDirection && { soundDirection }),
    mix: { engine: "remotion", dspPresetId: "legacy-v1",
      ducking: music ? { mode: "speech-windows", triggerRole: "voice", targetRole: "music", targetGain: music.duckTo,
        attackMs: LEGACY_DUCK_RAMP_SECONDS * 1000, releaseMs: LEGACY_DUCK_RAMP_SECONDS * 1000 } : { mode: "off" },
      master: { normalization: { mode: "none" } } },
    mux: { mode: "render-integrated", videoStream: "encode", audioCodec: "aac" },
    ...bgm };
}

export async function recordAudioManifest(project, timeline, { snapshot = false, updateCurrent = true } = {}) {
  try {
    const manifest = await collectAudioManifest(project, timeline);
    const bytes = JSON.stringify(manifest, null, 2) + "\n";
    const digest = hash(bytes);
    const current = posix.join("plan", "audio", `${manifest.cutId}.json`);
    const path = snapshot ? posix.join("plan", "audio", "snapshots", `${digest}.json`) : current;
    for (const target of new Set(updateCurrent ? [path, current] : [path])) {
      const file = project.p(target);
      if (!existsSync(file) || readFileSync(file, "utf8") !== bytes) writeJson(file, manifest);
    }
    return { path, sha256: digest, profile: manifest.profile };
  } catch {
    warn("audio manifest could not be recorded; continuing with legacy audio");
    return null;
  }
}

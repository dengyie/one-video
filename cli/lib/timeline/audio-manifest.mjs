import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, posix, relative, sep } from "node:path";
import { ffprobe } from "../core/ffmpeg.mjs";
import { readJson, warn, writeJson } from "../core/project.mjs";
import { loadCatalog } from "../library/catalog.mjs";
import { parseWav } from "../audio/wav.mjs";

const SAMPLE_RATE = 48000;
const LEGACY_DUCK_RAMP_SECONDS = 0.35;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const jsonHash = (value) => hash(JSON.stringify(value));
const within = (path) => path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);

function voiceSource(voice) {
  if (!voice?.provider) return { kind: "unknown" };
  const { provider, model, revision, referenceId, reference, voice: voiceId } = voice;
  return { kind: "recorded", provider, model, revision, referenceId, voiceId,
    ...(reference?.sha256 && { referenceSha256: reference.sha256 }),
    ...(reference?.transcriptSha256 && { transcriptSha256: reference.transcriptSha256 }) };
}

function synthesisFingerprint(take, unit) {
  if (!take?.lines?.length || !["line", "scene"].includes(unit)) return;
  // Timing keys add processing tags and (in scene mode) a caption index to the raw synthesis key.
  const keys = take.lines.map(({ hash }) => /^([a-f0-9]{16})(?:~t(?:auto|-?\d+))?(?:~f[a-f0-9]{12})?(\.\d+)?$/.exec(hash));
  if (keys.some((key) => !key || Boolean(key[2]) !== (unit === "scene"))) return;
  const requests = keys.map((key) => key[1]);
  if (unit === "scene" && requests.some((key) => key !== requests[0])) return;
  return jsonHash(unit === "scene" ? requests.slice(0, 1) : requests);
}

function sourceSamples(stream, frames, sampleRate) {
  if (!frames?.length) return;
  const decoded = frames.reduce((sum, frame) => sum + (frame.nb_samples ?? NaN), 0);
  if (!Number.isSafeInteger(decoded) || decoded < 0) return;
  const [num, den] = (stream.time_base ?? "").split("/").map(Number);
  const declared = Number(stream.duration_ts) * num * sampleRate / den;
  // Use the shorter audible extent: encoders can pad packets and containers can trim the final frame.
  return Number.isSafeInteger(declared) && declared > 0 ? Math.min(declared, decoded) : decoded;
}

async function readAsset(project, src, probe) {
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
      const { sampleRate, channels, samples } = parseWav(bytes, { strict: true });
      if (sampleRate > 0 && channels > 0 && samples.length % channels === 0) {
        Object.assign(asset, { sampleRate, channels, samples: samples.length / channels });
      }
    } catch {
      try {
        const { streams, frames } = await probe(file, { audioFrames: true });
        const a = streams[0];
        const sampleRate = Number(a?.sample_rate);
        if (sampleRate > 0 && a.channels > 0) {
          const samples = sourceSamples(a, frames, sampleRate);
          Object.assign(asset, { sampleRate, channels: a.channels,
            ...(samples !== undefined && { samples }) });
        }
      } catch { /* Unrecognized media still has a byte identity. */ }
    }
  } catch { /* Missing or inaccessible source; never substitute another file. */ }
  return asset;
}

export async function collectAudioManifest(project, timeline, { catalog = loadCatalog(), probe = ffprobe } = {}) {
  const { fps, totalFrames, narration, voice, voiceFallback, music } = timeline;
  const cutId = basename(project.paths.timeline, ".json").replace(/^timeline/, "main").replace(/\.(\d+x\d+)$/, "-$1");
  const sampleAtFrame = (frame) => Math.round(frame * SAMPLE_RATE / fps);
  const totalSamples = sampleAtFrame(totalFrames);
  const sampleAtTime = (seconds) => Math.min(totalSamples, Math.max(0, Math.round(seconds * SAMPLE_RATE)));
  const tracks = [];
  const fallbacks = [];
  const files = new Map();
  const timings = readJson(project.paths.timings, null);
  async function track(role, events, provenance) {
    if (!events.length) return;
    const assets = new Map(), placements = [];
    for (const { src, start, end, id, gain, ...event } of events) {
      const key = JSON.stringify([src, event.requestedSound, event.sceneId]);
      if (!assets.has(key)) {
        if (!files.has(src)) files.set(src, await readAsset(project, src, probe));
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

  await track("voice", timeline.scenes.filter((s) => s.audio).map((s) => ({
    src: s.audio, id: `voice:${s.id}`, sceneId: s.id, start: s.from, end: s.from + s.durationInFrames, gain: 1,
  })), (asset, { sceneId }) => {
    const take = timings?.scenes?.[sceneId];
    const requestFingerprint = asset.path && take?.file === asset.path.slice("public/".length)
      ? synthesisFingerprint(take, timings?.voice?.unit) : undefined;
    return { provenance: voiceSource(voice),
      ...(requestFingerprint && { requestFingerprint }) };
  });
  const actual = voiceFallback?.fallbackFor ? voiceFallback : voice;
  if (actual?.fallbackFor) {
    fallbacks.push({ role: "voice", requested: voiceSource(actual.fallbackFor), actual: voiceSource(actual),
      reason: "recorded-voice-fallback", scope: "whole-cut" });
  }

  if (music) await track("music", [{
    src: music.src, id: "music:bed", start: 0, end: totalFrames, gain: music.volume,
    sourceInSample: sampleAtFrame(Math.round((music.offset ?? 0) * fps)), loop: true,
    fadeSamples: Math.round(music.fade * SAMPLE_RATE),
  }], () => ({
    provenance: { kind: "unknown", configuredProvider: project.config.music?.file ? "provided" : "procedural",
      ...(project.config.music?.file == null && { configuredPreset: project.config.music?.preset ?? "ambient" }) },
    ...(music.credit != null && { credit: music.credit }),
  }));

  await track("sfx", (timeline.sfx ?? []).map((s, i) => {
    const start = Math.max(0, Math.round(s.at * fps));
    return { src: s.src, id: `sfx:${i + 1}`, requestedSound: s.sound, start,
      end: start + Math.round((s.duration ?? 3) * fps) + 2, gain: s.volume, ...(s.motion && { cue: s.motion }) };
  }), (asset, { requestedSound }) => {
    const entry = asset.sha256 && catalog.entries.find((e) => (e.kind ?? "sfx") === "sfx" &&
      e.sha256 === asset.sha256 && (e.id === requestedSound || e.category === requestedSound));
    if (!entry) return { provenance: { kind: "unknown" } };
    const expected = catalog.defaults[requestedSound];
    if (expected && expected !== entry.id && requestedSound !== entry.id) {
      fallbacks.push({ role: "sfx", requested: expected, actual: entry.id, reason: "non-default-catalog-match", scope: "asset" });
    }
    const { license, author } = entry.provenance ?? {};
    return { provenance: { kind: "catalog-match", catalogId: entry.id },
      ...(license && { license }), ...(author && { credit: author }) };
  });

  return { version: 1, profile: "legacy-shadow", cutId, cutHash: jsonHash(timeline), fps, totalFrames, sampleRate: SAMPLE_RATE,
    totalSamples, speechWindows: (narration ?? []).map(([start, end]) => ({ startSample: sampleAtTime(start), endSample: sampleAtTime(end) })),
    tracks, fallbacks,
    mix: { engine: "remotion", dspPresetId: "legacy-v1",
      ducking: music ? { mode: "speech-windows", triggerRole: "voice", targetRole: "music", targetGain: music.duckTo,
        attackMs: LEGACY_DUCK_RAMP_SECONDS * 1000, releaseMs: LEGACY_DUCK_RAMP_SECONDS * 1000 } : { mode: "off" },
      master: { normalization: { mode: "none" } } },
    mux: { mode: "render-integrated", videoStream: "encode", audioCodec: "aac" },
    ...(music && {
      musicSections: [{ sectionId: "whole-cut", mode: "bed", startSample: 0, endSample: totalSamples, placementIds: ["music:bed"] }],
      beatGridHash: jsonHash({ beats: timeline.beats, downbeats: timeline.downbeats }),
    }) };
}

export async function recordAudioManifest(project, timeline, { snapshot = false } = {}) {
  try {
    const manifest = await collectAudioManifest(project, timeline);
    const bytes = JSON.stringify(manifest, null, 2) + "\n";
    const digest = hash(bytes);
    const current = posix.join("plan", "audio", `${manifest.cutId}.json`);
    const path = snapshot ? posix.join("plan", "audio", "snapshots", `${digest}.json`) : current;
    for (const target of new Set([path, current])) {
      const file = project.p(target);
      if (!existsSync(file) || readFileSync(file, "utf8") !== bytes) writeJson(file, manifest);
    }
    return { path, sha256: digest, profile: manifest.profile };
  } catch {
    warn("audio manifest could not be recorded; continuing with legacy audio");
    return null;
  }
}

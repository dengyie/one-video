import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { UserError } from "../core/project.mjs";
import { validateNamed } from "../core/schema.mjs";
import { hasFragments, requireFragmentSources, sectionMusicConfig } from "../core/fragment-inputs.mjs";
import { preparedLocalSection, preparedMusicPath } from "./music.mjs";
import { beatsFile } from "./beats.mjs";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function publicFile(root, path) {
  const publicDir = realpathSync(join(root, "public"));
  const file = realpathSync(resolve(root, path));
  if (!file.startsWith(publicDir + sep) || !statSync(file).isFile()) throw new Error();
  return file;
}

export function mixInputHashes(project, musicEntry) {
  const { paths } = project;
  const sources = hasFragments(project) ? requireFragmentSources(project) : null;
  const arc = sources?.blueprint.musicArc;
  let music;
  const prepared = arc?.mode === "sectioned" ? null : preparedMusicPath(project);
  try {
    if (prepared) music = publicFile(project.root, prepared);
  } catch { /* No readable prepared soundtrack. */ }
  const hashes = Object.fromEntries(Object.entries({
    config: paths.config, script: paths.script,
    storyboard: sources ? null : paths.storyboard, assets: sources ? null : paths.assets,
    research: paths.research, timings: paths.timings, mainTimings: project.main?.timings, music,
  }).map(([key, file]) => [key, file && existsSync(file) ? sha256(readFileSync(file)) : null]));
  if (sources) {
    hashes.fragments = sha256(JSON.stringify([...sources.files, ...sources.mediaFiles].map((file) => [
      file, existsSync(join(project.root, file)) ? sha256(readFileSync(join(project.root, file))) : null,
    ])));
  }
  if (arc?.mode === "sectioned") {
    const tracks = [...new Set(arc.sections.map(({ track }) => track))];
    hashes.sectionMusic = sha256(JSON.stringify(tracks.map((track) => {
      const config = sectionMusicConfig(track);
      try {
        const authored = publicFile(project.root, config.file ? project.p("public", config.file) : preparedMusicPath(project, config));
        const prepared = config.file ? preparedLocalSection(project.root, config.file) : null;
        const input = prepared ? publicFile(project.root, project.p("public", prepared.src)) : authored;
        const grid = beatsFile(input);
        return [track, sha256(readFileSync(authored)), prepared ? sha256(readFileSync(input)) : null,
          existsSync(grid) ? sha256(readFileSync(grid)) : null];
      } catch { return [track, null]; }
    })));
  } else {
    const entry = typeof musicEntry === "function" ? musicEntry() : musicEntry;
    if (entry) {
      const points = entry.loop_points;
      hashes.musicLoop = sha256(JSON.stringify(points ? [points.start, points.end] : null));
    }
  }
  return hashes;
}

export function readMixManifest(project, file, cutId, snapshot, { requireFresh = !snapshot, musicEntry } = {}) {
  const bytes = readFileSync(file);
  const digest = sha256(bytes);
  if (snapshot && snapshot.sha256 !== digest) throw new UserError("render's audio manifest hash does not match");
  const manifest = JSON.parse(bytes);
  const [issue] = validateNamed("audio-manifest", manifest);
  if (issue) throw new UserError(`invalid audio manifest: ${issue}`);
  if (manifest.cutId !== cutId) throw new UserError(`manifest belongs to ${manifest.cutId}, not ${cutId}`);
  if (requireFresh) {
    const expected = mixInputHashes(project, snapshot ? undefined : musicEntry);
    if (Object.entries(expected).some(([key, hash]) => manifest.inputHashes?.[key] !== hash)) {
      throw new UserError("audio manifest is stale or predates input hashes; refresh it with onevideo timeline, narration, or render");
    }
  }
  return { manifest, digest };
}

function sourceFile(root, asset) {
  const path = asset?.path;
  if (!path || /[\\:?#]/.test(path) || path.split("/").some((part) => !part || part === "." || part === "..")
    || asset.status !== "hashed" || !asset.sha256 || !asset.samples) {
    throw new UserError(`missing or unmeasured source: ${path ?? "(no asset)"}`);
  }
  try {
    return publicFile(root, path);
  } catch {
    throw new UserError(`missing or inaccessible source: ${path}`);
  }
}

export const MIX_ROLES = ["voice", "music", "sfx"];

export function resolveMixTracks(root, manifest) {
  const { totalSamples, fps, totalFrames, sampleRate, speechWindows, mix } = manifest;
  if (!Number.isSafeInteger(totalSamples) || totalSamples !== Math.round(totalFrames * sampleRate / fps)
    || mix.engine !== "remotion" || mix.dspPresetId !== "legacy-v1" || mix.master.normalization.mode !== "none"
    || speechWindows.some(({ startSample, endSample }) => startSample > endSample || endSample > totalSamples)) {
    throw new UserError("unsupported audio manifest clock or DSP preset");
  }
  const seen = new Set();
  const files = new Map();
  const tracks = {};
  for (const { role, assets, placements } of manifest.tracks) {
    if (!MIX_ROLES.includes(role) || seen.has(role)) throw new UserError(`unsupported or duplicate track: ${role}`);
    seen.add(role);
    const sources = new Map(assets.map((asset) => [asset.assetId, asset]));
    if (sources.size !== assets.length) throw new UserError(`duplicate source IDs on ${role}`);
    tracks[role] = placements.flatMap((event) => {
      if (event.startSample > event.endSample || event.endSample > totalSamples || event.crossfadeSamples
        || (role !== "music" && (event.loop || event.fadeSamples || event.sourceOutSample !== undefined))) {
        throw new UserError(`unsupported placement: ${event.eventId}`);
      }
      if (event.startSample === event.endSample) return [];
      const asset = sources.get(event.sourceId);
      const file = sourceFile(root, asset);
      if (!files.has(file)) files.set(file, sha256(readFileSync(file)));
      if (files.get(file) !== asset.sha256) throw new UserError(`stale audio source: ${relative(root, file)} (SHA-256 changed)`);
      if (asset.sampleRate !== sampleRate || event.sourceInSample >= asset.samples ||
        (event.sourceOutSample !== undefined && (event.sourceOutSample > asset.samples || event.sourceOutSample <= event.sourceInSample))) {
        throw new UserError(`source clock or trim out of range: ${asset.path}`);
      }
      return [{ ...event, file, samples: asset.samples, channels: asset.channels }];
    });
  }
  const music = tracks.music ?? [];
  const duck = mix.ducking;
  if (music.length > 1 || music.some((event) => !event.loop || !event.fadeSamples
    || event.startSample !== 0 || event.endSample !== totalSamples)
    || (duck.mode !== "off" && (duck.mode !== "speech-windows" || duck.targetRole !== "music"
      || !Number.isFinite(duck.targetGain) || !(duck.attackMs > 0 && duck.attackMs === duck.releaseMs)))
    || (speechWindows.length && !tracks.voice?.length)) {
    throw new UserError("unsupported or incomplete legacy mix tracks");
  }
  return tracks;
}

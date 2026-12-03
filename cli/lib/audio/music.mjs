import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { download } from "../core/http.mjs";
import { UserError, log, readJson } from "../core/project.mjs";
import { beatsFile, ensureBeats, everyFourth, gridBeats } from "./beats.mjs";
import { writeMusic, MUSIC_PRESETS } from "./synth.mjs";
import { STORY_BPM, storyArc, writeStory } from "./story.mjs";

const DEFAULT_MUSIC_SRC = "music/bgm.wav";
const r3 = (n) => Math.round(n * 1000) / 1000;

// A track start within one bar that best aligns weighted visual hits to downbeats.
export function bestOffset(hits, downbeats) {
  if (!hits.length || downbeats.length < 2) return 0;
  const bar = downbeats[1] - downbeats[0];
  const near = (t) => downbeats.reduce((m, d) => Math.min(m, Math.abs(d - t)), Infinity);
  let best = { off: 0, score: Infinity };
  for (let off = 0; off < bar; off = r3(off + 0.01)) {
    const score = hits.reduce((s, h) => s + h.w * Math.min(0.3, near(h.at + off)), 0);
    if (score < best.score - 1e-6) best = { off, score };
  }
  return best.off;
}

async function prepareProvided(project, { force }) {
  const { music } = project.config;
  const file = join(project.p("public"), music.file);
  if (!existsSync(file) || force) {
    if (!music.url) throw new UserError(`music.file public/${music.file} is missing; put the track there or set music.url`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await download(music.url));
    log(`music: downloaded ${music.url} → public/${music.file}`);
  }
  if (force) rmSync(beatsFile(file), { force: true });
  const b = await ensureBeats(project.root, { src: music.file });
  log(`using provided music file ${music.file}${music.credit ? ` (${music.credit})` : ""}${b ? `, ~${b.bpm} BPM, ${b.beats.length} beats` : ""}`);
}

function proceduralSettings(config, args = {}) {
  const preset = args.preset ?? config?.preset ?? "ambient";
  return { preset, seed: config?.seed ?? 7, ...(preset === "story" && { arc: config?.arc ?? [] }) };
}

function prepareProcedural(project, args, pre) {
  const { config, paths } = project;
  const synthesis = proceduralSettings(config.music, args);
  const { preset, seed, arc } = synthesis;
  if (!MUSIC_PRESETS[preset] && preset !== "story") throw new UserError(`unknown preset "${preset}" (${[...Object.keys(MUSIC_PRESETS), "story"].join(", ")})`);
  const duration = args.duration ? Number(args.duration) : pre.timeline ? pre.timeline.duration + 2 : null;
  if (!duration) throw new UserError("need timings to size the music; run: onevideo tts (or pass --duration <sec>)");
  mkdirSync(paths.musicDir, { recursive: true });
  const bgm = join(paths.musicDir, "bgm.wav");
  if (preset === "story") {
    // Scored to this cut: sections start on the scenes whose script beat opens them.
    const beatOf = new Map((pre.plan.script?.scenes ?? []).map((s) => [s.id, s.beat]));
    const scenes = (pre.timeline?.scenes ?? []).map((s) => ({ id: s.id, start: s.start, beat: beatOf.get(s.id) }));
    let sections;
    try { sections = storyArc(scenes, duration, arc); } catch (e) { throw new UserError(e.message); }
    writeStory(bgm, duration, { seed, sections });
    const grid = gridBeats(STORY_BPM, duration);
    const cut = Object.fromEntries(scenes.map((s) => [s.id, s.start]));
    writeFileSync(beatsFile(bgm), JSON.stringify({ bpm: STORY_BPM, beats: grid, downbeats: everyFourth(grid), source: "synth:story", scored: true, sections, cut, synthesis }));
    log(`music: story, ${duration.toFixed(1)}s — ${sections.map((s) => `${s.mood} ${s.start.toFixed(1)}s`).join(" → ")} → public/music/bgm.wav`);
    return;
  }
  writeMusic(bgm, duration, { preset, seed });
  // The synth knows its own tempo: the beat grid is exact, no detection needed.
  const grid = gridBeats(MUSIC_PRESETS[preset].bpm, duration);
  writeFileSync(beatsFile(bgm), JSON.stringify({ bpm: MUSIC_PRESETS[preset].bpm, beats: grid, downbeats: everyFourth(grid), source: `synth:${preset}`, synthesis }));
  log(`music: ${preset}, ${duration.toFixed(1)}s → public/music/bgm.wav`);
}

const MUSIC_PROVIDERS = {
  provided: { prepare: prepareProvided, src: (config) => config.file, credit: (config) => config.credit ?? null },
  procedural: { prepare: prepareProcedural, src: (config) => config?.file ?? DEFAULT_MUSIC_SRC, credit: () => "OneVideo 程序化合成" },
};

const musicProvider = (config) => MUSIC_PROVIDERS[config?.file ? "provided" : "procedural"];
const sourcePath = (config) => musicProvider(config).src(config);

export function preparedMusicSourceIssue(project) {
  const config = project.config.music;
  if (config?.enabled === false) return null;
  const file = project.p("public", sourcePath(config));
  if (!existsSync(file)) return "no prepared music to reuse; run onevideo bgm without --aspect first";
  if (!existsSync(beatsFile(file))) return "the prepared track has no beat cache; run onevideo bgm without --aspect first";
  return null;
}

export async function prepareMusic(project, args, pre) {
  const config = project.config.music;
  if (config?.enabled === false) return log("music disabled in onevideo.json");
  return musicProvider(config).prepare(project, args, pre);
}

export function ensureMusicBeats(root, config) {
  if (config?.enabled === false) return;
  return ensureBeats(root, { src: sourcePath(config) });
}

export function loadMusicGrid(root, config) {
  const file = root ? beatsFile(join(root, "public", sourcePath(config))) : null;
  return config?.enabled !== false && file && existsSync(file) ? readJson(file) : {};
}

function cutStory(config, { offset, grid, scenes, script, duration }) {
  if (config?.file || offset || grid.source !== "synth:story" || !Array.isArray(grid.sections) || !duration) return null;
  const beats = new Map(script.scenes.map((s) => [s.id, s.beat]));
  let sections;
  try {
    sections = storyArc(scenes.map(({ id, start }) => ({ id, start, beat: beats.get(id) })), duration + 2, config?.arc);
  } catch {
    return null;
  }
  const sameArc = sections.length === grid.sections.length && sections.every(
    (s, i) => s.mood === grid.sections[i].mood && s.start === grid.sections[i].start,
  );
  if (sameArc && grid.sections.at(-1)?.end >= duration) return null;
  const spec = { duration: duration + 2, sections, seed: config?.seed ?? 7 };
  const tag = createHash("sha256").update(JSON.stringify(spec)).digest("hex").slice(0, 16);
  return { ...spec, src: `music/story-${tag}.wav` };
}

function storyBeatGrid(duration) {
  const beats = gridBeats(STORY_BPM, duration);
  return { bpm: STORY_BPM, beats, downbeats: everyFourth(beats) };
}

export function prepareCutMusic(root, config, timeline, script) {
  if (!timeline?.music || timeline.music.src !== DEFAULT_MUSIC_SRC) return false;
  const { duration, scenes, music: { offset } } = timeline;
  const score = cutStory(config, { offset, grid: loadMusicGrid(root, config), scenes, script, duration });
  if (!score) return false;
  const file = join(root, "public", score.src);
  if (existsSync(file)) return false;
  const staging = `${file}.${randomUUID()}.tmp`;
  try {
    writeStory(staging, score.duration, score);
    renameSync(staging, file);
  } finally {
    rmSync(staging, { force: true });
  }
  log(`music: scored this cut → public/${score.src}`);
  return true;
}

export function compileMusic(config, { root, offset, grid, scenes, script, duration, warnings, score = cutStory(config, { offset, grid, scenes, script, duration }) }) {
  const useScore = score && root && existsSync(join(root, "public", score.src));
  const musicSrc = useScore ? score.src : sourcePath(config);
  const music = config?.enabled === false ? null : root && existsSync(join(root, "public", musicSrc))
    ? { src: musicSrc, offset, volume: config?.volume ?? 0.22, duckTo: config?.duckTo ?? 0.07, fade: 1.2, credit: musicProvider(config).credit(config) }
    : null;
  if (config?.enabled !== false && !music) warnings.push(`no background music (public/${musicSrc})${config?.file ? "" : "; run: onevideo music"}`);
  // The story score turns where its scenes started when it was written; a re-timed cut drifts off it.
  if (music && !useScore && grid.scored && grid.cut) {
    const moved = scenes.filter((s) => grid.cut[s.id] !== undefined && Math.abs(grid.cut[s.id] - s.start) > 0.75).map((s) => s.id);
    const changed = scenes.length !== Object.keys(grid.cut).length || scenes.some((s) => grid.cut[s.id] === undefined);
    if (moved.length || changed || score) {
      const why = moved.length ? `scenes ${moved.join(", ")} moved` : changed ? "scenes changed" : "score duration or arrangement changed";
      warnings.push(`music was scored for an earlier cut (${why}); run: onevideo music`);
    }
  }
  if (config?.file && !config?.credit) warnings.push("music.file has no music.credit; add the track title/author/license for the publish credits");
  return music;
}

// Manifest-only metadata from the same compile pass, not part of the legacy timeline JSON.
const musicMetadata = new WeakMap();

export function resolveMusic(config, { root, cut, script, duration, dryHits }) {
  const grid = loadMusicGrid(root, config);
  let offset = typeof config?.offset === "number" ? config.offset : 0;
  if (config?.offset === "auto" && grid.downbeats?.length && !grid.scored) {
    offset = bestOffset(dryHits(), grid.downbeats);
  }
  const score = cutStory(config, { offset, grid, scenes: cut, script, duration });
  const beatGrid = score ? storyBeatGrid(score.duration) : grid;
  const shift = (list) => (list ?? []).map((b) => r3(b - offset)).filter((b) => b >= 0);
  const beats = shift(beatGrid.beats);
  const downbeats = shift(beatGrid.downbeats);
  return {
    beats, downbeats,
    compile: (scenes, warnings) => compileMusic(config, { root, offset, grid, scenes, score, warnings }),
    recordMetadata(timeline) {
      if (!timeline.music) return;
      const generated = timeline.music.src === score?.src;
      const sourceGrid = generated ? beatGrid : grid;
      musicMetadata.set(timeline, {
        sections: generated ? score.sections : grid.scored && Array.isArray(grid.sections) ? grid.sections : undefined,
        grid: sourceGrid,
        beats: shift(sourceGrid.beats),
        downbeats: shift(sourceGrid.downbeats),
        pendingScore: Boolean(score && !generated),
      });
    },
  };
}

export function preparedMusicIssue(config, timeline, manifest) {
  if (config?.enabled === false) return null;
  const { grid, pendingScore } = musicMetadata.get(timeline) ?? {};
  if (pendingScore) return "the story score for this cut has not been rendered yet; render this aspect first";
  if (!grid?.beats?.length || !(grid.bpm > 0)) return "the prepared track has no beat cache; run onevideo bgm without --aspect first";
  const { assets, placements } = manifest.tracks.find(({ role }) => role === "music") ?? {};
  const placement = placements?.[0];
  const asset = assets?.[0];
  const end = (placement?.sourceInSample + manifest.totalSamples) / manifest.sampleRate;
  const audioEnd = asset?.samples / manifest.sampleRate;
  const lastBeat = grid.beats.at(-1);
  if (!(audioEnd >= end) || !(lastBeat <= audioEnd + 0.001 && lastBeat + 60 / grid.bpm + 0.001 >= end) || !manifest.beatGrid) {
    return "the prepared track and beat cache do not cover this cut; prepare a longer bed on the main cut";
  }
  return null;
}

export async function recordMusicTrack(project, timeline, { sampleRate, sampleAtFrame, totalSamples, track }) {
  const { music, fps, totalFrames, beats = [] } = timeline;
  if (!music) return {};
  const sourceInSample = sampleAtFrame(Math.round((music.offset ?? 0) * fps));
  const placementIds = ["music:bed"];
  await track("music", [{
    src: music.src, id: placementIds[0], start: 0, end: totalFrames, gain: music.volume,
    sourceInSample, loop: true, fadeSamples: Math.round(music.fade * sampleRate),
  }], () => ({
    provenance: { kind: "unknown", configuredProvider: project.config.music?.file ? "provided" : "procedural",
      ...(project.config.music?.file == null && { configuredPreset: project.config.music?.preset ?? "ambient" }) },
    ...(music.credit != null && { credit: music.credit }),
  }));
  const metadata = musicMetadata.get(timeline);
  const samples = (seconds) => Math.round(seconds * sampleRate);
  const clamp = (sample) => Math.min(totalSamples, Math.max(0, sample));
  const sections = metadata?.sections?.flatMap(({ mood, start, end }, i) => {
    const startSample = clamp(samples(start) - sourceInSample);
    const endSample = clamp(samples(end) - sourceInSample);
    return endSample > startSample ? [{ sectionId: `story-${i + 1}`, mode: "bed", mood, startSample, endSample, placementIds }] : [];
  });
  const cutSamples = (list) => list.map(samples).filter((sample) => sample >= 0 && sample <= totalSamples);
  const beatSamples = cutSamples(metadata?.beats ?? beats);
  const downbeatSamples = cutSamples(metadata?.downbeats ?? timeline.downbeats ?? []);
  return {
    musicSections: sections?.length ? sections : [{ sectionId: "whole-cut", mode: "bed", startSample: 0, endSample: totalSamples, placementIds }],
    beatGridHash: createHash("sha256").update(JSON.stringify({ beats: beatSamples, downbeats: downbeatSamples })).digest("hex"),
    ...((beatSamples.length || downbeatSamples.length) && { beatGrid: { beatSamples, downbeatSamples } }),
  };
}

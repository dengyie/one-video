import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { hasFragments, resolveFragmentSources } from "../core/fragment-inputs.mjs";
import { download } from "../core/http.mjs";
import { UserError, log, readJson } from "../core/project.mjs";
import { beatsFile, ensureBeats, everyFourth, gridBeats } from "./beats.mjs";
import { writeMusic, MUSIC_PRESETS } from "./synth.mjs";
import { STORY_BPM, storyArc, writeStory } from "./story.mjs";
import { MUSIC_INGEST_VERSION, catalogMusicSrc, musicHash, normalizeMusicFile } from "./music-ingest.mjs";
import { readWav } from "./wav.mjs";
import { copySectionMusicPlan, prepareSectionBed, sectionMusicPlan } from "./section-music.mjs";

const DEFAULT_MUSIC_SRC = "music/bgm.wav";
export const MUSIC_SELECTION = "plan/music-selection.json";
const r3 = (n) => Math.round(n * 1000) / 1000;
const playbackStart = (offset, fps) => Math.round(offset * fps) / fps;

function normalizedProvidedSrc(config, root) {
  const source = join(root, "public", config.file);
  if (!existsSync(source)) return null;
  return `music/onevideo-normalized/v${MUSIC_INGEST_VERSION}-${musicHash(source)}.wav`;
}

export function localSectionMusicPath(root, file) {
  const source = join(root, "public", file);
  if (!existsSync(source) || !realpathSync(source).startsWith(realpathSync(join(root, "public")) + sep)) {
    throw new UserError(`section track public/${file} is missing or outside public/`);
  }
  return source;
}

export function preparedLocalSection(root, file) {
  localSectionMusicPath(root, file);
  const src = normalizedProvidedSrc({ file }, root);
  const path = join(root, "public", src);
  if (!existsSync(path) || !existsSync(beatsFile(path))) return null;
  return { src, duration: readWav(path).duration };
}

export async function prepareProvidedPlayback(root, config, { force = false } = {}) {
  if (config?.enabled === false || !config?.file || config.track) return;
  const src = normalizedProvidedSrc(config, root);
  if (!src) return;
  const file = join(root, "public", src);
  if (force || !existsSync(file)) {
    await normalizeMusicFile(join(root, "public", config.file), file);
    rmSync(beatsFile(file), { force: true });
  }
}

// A track start that best aligns weighted visual hits without shrinking the loop to a short tail.
export function bestOffset(hits, downbeats, { start = 0, end, duration, fps } = {}) {
  const looping = end > start && duration > 0;
  if (!hits.length || downbeats.length < (looping ? 1 : 2)) return 0;
  const bar = downbeats.length === 1 ? end - start : downbeats[1] - downbeats[0];
  const loopFrames = looping ? Math.floor((end - playbackStart(start, fps)) * fps + 1e-9) : 0;
  const minLoopFrames = Math.max(2, Math.ceil(loopFrames / 2));
  const cutFrames = Math.max(1, Math.round(duration * fps));
  const maxShiftFrames = looping ? Math.max(0, loopFrames - Math.min(cutFrames, minLoopFrames)) : Infinity;
  const distance = (grid, time) => grid.reduce((m, beat) => Math.min(m, Math.abs(beat - time)), Infinity);
  let best = { off: 0, score: Infinity };
  const step = looping ? 1 / fps : 0.01;
  for (let i = 0; i * step < bar && i <= maxShiftFrames; i++) {
    const off = looping ? i / fps : r3(i * step);
    const candidateStart = looping ? playbackStart(start + off, fps) : 0;
    if (looping && candidateStart >= end) break;
    const grid = looping ? repeatGrid(downbeats, candidateStart, end, duration) : downbeats;
    const score = hits.reduce((s, h) => s + h.w * Math.min(0.3, distance(grid, h.at + (looping ? 0 : off))), 0);
    if (score < best.score - 1e-6) best = { off, score };
  }
  return best.off;
}

async function prepareProvided(project, { force }) {
  const { music } = project.config;
  const file = join(project.p("public"), music.file);
  if (!existsSync(file) || (force && music.url)) {
    if (!music.url) throw new UserError(`music.file public/${music.file} is missing; put the track there or set music.url`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, await download(music.url));
    log(`music: downloaded ${music.url} → public/${music.file}`);
  }
  await prepareProvidedPlayback(project.root, music, { force });
  const b = await ensureMusicBeats(project.root, music);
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

export function musicFragments(root, config) {
  if (!root) return [];
  const project = { root, config };
  const scenes = hasFragments(project)
    ? resolveFragmentSources(project, { allowMissingBoards: true }).storyboard.scenes
    : readJson(join(root, "plan", "storyboard.json"), null)?.scenes;
  if (!Array.isArray(scenes) || !scenes.some((scene) => scene?.music)) return [];
  const timings = readJson(join(root, "plan", "timings.json"), null)?.scenes;
  return scenes.filter(Boolean).map(({ id, music, duration = 0, minDuration = 0, hold = 0.5 }) => {
    const speech = timings?.[id]?.duration;
    return { id, ...music, duration: Math.max(duration, minDuration, speech > 0 ? speech + hold : duration || 4) };
  });
}

function sourcePath(config, root) {
  if (config?.track) return catalogMusicSrc(config.track);
  if (root && config?.file && existsSync(join(root, "public", "music", "onevideo-normalized"))) {
    const normalized = normalizedProvidedSrc(config, root);
    if (normalized && existsSync(join(root, "public", normalized))) return normalized;
  }
  return musicProvider(config).src(config);
}

export function effectiveMusicConfig(root, config) {
  if (!root || config.soundDirection !== true || config.music?.enabled === false) return config.music;
  const selection = readJson(join(root, MUSIC_SELECTION), null);
  const fragments = musicFragments(root, config);
  return selection?.authored === JSON.stringify(config.music ?? {}) && selection.personal === (config.usage === "personal") &&
    (selection.fragments ?? "[]") === JSON.stringify(fragments)
    ? selection.music : config.music;
}

export function preparedMusicPath(project, config = effectiveMusicConfig(project.root, project.config)) {
  return config?.enabled === false ? null : project.p("public", sourcePath(config, project.root));
}

export function preparedMusicSourceIssue(project) {
  const file = preparedMusicPath(project);
  if (!file) return null;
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
  return ensureBeats(root, { src: sourcePath(config, root) });
}

export function loadMusicGrid(root, config) {
  const file = root ? beatsFile(join(root, "public", sourcePath(config, root))) : null;
  return config?.enabled !== false && file && existsSync(file) ? readJson(file) : {};
}

function cutStory(config, { offset, grid, scenes, script, duration }) {
  if (config?.file || config?.track || offset || grid.source !== "synth:story" || !Array.isArray(grid.sections) || !duration) return null;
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
  return { beats, downbeats: everyFourth(beats) };
}

export function prepareCutMusic(root, config, timeline, script) {
  const sectionPlan = sectionMusicPlan(timeline);
  if (sectionPlan) return prepareSectionBed(root, sectionPlan);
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

export function compileMusic(config, { root, offset, trimAfter, grid, scenes, script, duration, warnings, catalogMusic,
  score = cutStory(config, { offset, grid, scenes, script, duration }) }) {
  if (config?.track && !catalogMusic) return null;
  const useScore = score && root && existsSync(join(root, "public", score.src));
  const musicSrc = useScore ? score.src : sourcePath(config, root);
  const volume = config?.volume ?? 0.22;
  const music = config?.enabled === false ? null : root && existsSync(join(root, "public", musicSrc))
    ? { src: musicSrc, offset, ...(trimAfter !== undefined && { trimAfter }), volume, duckTo: Math.min(volume, config?.duckTo ?? 0.07), fade: 1.2,
      credit: catalogMusic ? `${catalogMusic.entry.attribution} · ${catalogMusic.entry.source_url} · loudness adjusted` : musicProvider(config).credit(config) }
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

function playbackDuration(root, config, grid, catalogMusic) {
  if (catalogMusic) return catalogMusic.duration;
  if (!root || (grid.scored && !(typeof config?.offset === "number" && config.offset)) || !grid.beats?.length) return;
  const src = sourcePath(config, root);
  if (/\.wav$/iu.test(src)) {
    try { return readWav(join(root, "public", src)).duration; } catch { /* Unknown source duration. */ }
  }
}

function repeatGrid(list = [], start, end, duration) {
  const times = list.filter((beat) => beat >= r3(start) && beat < end).map((beat) => Math.max(0, beat - start));
  if (!times.length || !(end > start) || !(duration > 0)) return [];
  const span = end - start, result = new Set();
  for (let iteration = 0; iteration * span <= duration; iteration++) {
    for (const beat of times) {
      const time = r3(iteration * span + beat);
      if (time <= duration) result.add(time);
    }
  }
  return [...result].sort((a, b) => a - b);
}

export function resolveMusic(config, { root, cut, script, duration, fps = 30, dryHits, catalogMusic, manual, alignCut, gridPadding = 0 }) {
  const grid = config?.track && !catalogMusic ? {} : loadMusicGrid(root, config);
  const sourceDuration = playbackDuration(root, config, grid, catalogMusic);
  const points = catalogMusic?.entry.loop_points;
  const frameEpsilon = 1e-9;
  const loopStart = points ? Math.ceil(points.start * fps - frameEpsilon) / fps : 0;
  const loopEnd = points ? Math.floor(Math.min(points.end, sourceDuration) * fps + frameEpsilon) / fps : undefined;
  const trimAfter = loopEnd > loopStart ? loopEnd : undefined;
  const start = trimAfter === undefined ? 0 : loopStart;
  const effectiveEnd = trimAfter ?? sourceDuration;
  let offset = typeof config?.offset === "number" ? config.offset : 0;
  if (!manual?.bpm && config?.offset === "auto" && grid.downbeats?.length && !grid.scored) {
    const downbeats = grid.downbeats.filter((beat) => beat >= r3(start) && (effectiveEnd === undefined || beat < effectiveEnd));
    offset = start + bestOffset(dryHits(), downbeats, { start, end: effectiveEnd, duration, fps });
  }
  if (trimAfter !== undefined && (offset < start || Math.round(offset * fps) >= Math.round(trimAfter * fps))) offset = start;
  const resolveScore = () => cutStory(config, { offset, grid, scenes: cut, script, duration });
  const shift = (list) => (list ?? []).map((b) => r3(b - offset)).filter((b) => b >= 0);
  const effectiveStart = playbackStart(offset, fps);
  const useStoryGrid = grid.source === "synth:story" && !config?.file && !config?.track && !offset;
  const playbackGrid = (score, horizon) => {
    const manualGrid = manual?.bpm > 0 ? gridBeats(manual.bpm, horizon, manual.phase ?? 0) : null;
    const beatGrid = score || (gridPadding && useStoryGrid) ? storyBeatGrid(Math.max(score?.duration ?? 0, horizon)) : grid;
    const mapGrid = !score && effectiveEnd > effectiveStart
      ? (list) => repeatGrid(list, effectiveStart, effectiveEnd, horizon)
      : shift;
    return {
      beatGrid,
      beats: manualGrid ?? mapGrid(beatGrid.beats),
      downbeats: manualGrid ? everyFourth(manualGrid) : mapGrid(beatGrid.downbeats),
    };
  };
  let score = resolveScore();
  let playback = playbackGrid(score, duration + gridPadding);
  const changed = alignCut?.(playback);
  if ((changed && grid.scored) || gridPadding) {
    const last = cut.at(-1);
    duration = last ? r3((last.from + last.durationInFrames) / fps) : duration;
    if (grid.scored) score = resolveScore();
    playback = playbackGrid(score, duration);
  }
  const { beatGrid, beats, downbeats } = playback;
  return {
    beats, downbeats,
    compile: (scenes, warnings) => compileMusic(config, { root, offset, trimAfter, grid, scenes, score, warnings, catalogMusic }),
    recordMetadata(timeline) {
      if (!timeline.music) return;
      const generated = timeline.music.src === score?.src;
      const sourceGrid = generated ? beatGrid : grid;
      musicMetadata.set(timeline, {
        sections: generated ? score.sections : grid.scored && Array.isArray(grid.sections) ? grid.sections : undefined,
        beats: score && !manual?.bpm ? shift(sourceGrid.beats) : beats,
        downbeats: score && !manual?.bpm ? shift(sourceGrid.downbeats) : downbeats,
        pendingScore: Boolean(score && !generated),
        catalogMusic,
      });
    },
  };
}

export function hasPendingStoryScore(timeline) {
  return musicMetadata.get(timeline)?.pendingScore === true;
}

export function timelineMusicEntry(timeline) {
  return musicMetadata.get(timeline)?.catalogMusic?.entry;
}

export function keepMusicMetadata(timeline, derived) {
  const metadata = musicMetadata.get(timeline);
  if (metadata) musicMetadata.set(derived, metadata);
  copySectionMusicPlan(timeline, derived);
  return derived;
}

export async function recordMusicTrack(project, timeline, { sampleRate, sampleAtFrame, totalSamples, track }) {
  const { music, fps, totalFrames, beats = [] } = timeline;
  if (!music) return {};
  const sourceInSample = sampleAtFrame(Math.round((music.offset ?? 0) * fps));
  const placementIds = ["music:bed"];
  const sectionPlan = sectionMusicPlan(timeline);
  const metadata = sectionPlan ?? musicMetadata.get(timeline);
  await track("music", [{
    src: music.src, id: placementIds[0], start: 0, end: totalFrames, gain: music.volume,
    sourceInSample, ...(music.trimAfter !== undefined && { sourceOutSample: sampleAtFrame(Math.round(music.trimAfter * fps)) }),
    loop: true, fadeSamples: Math.round(music.fade * sampleRate),
  }], (asset) => {
    const selected = metadata?.catalogMusic;
    if (selected && asset.sha256 === selected.audioSha256) {
      const entry = selected.entry;
      return { provenance: { kind: "catalog-match", catalogId: entry.id, sourceUrl: entry.source_url,
        sourceSha256: entry.sha256, commercialOk: entry.commercial_ok,
        ...(entry.license_url && { licenseUrl: entry.license_url }),
        ...(entry.generation && { provider: "musicgen", model: entry.generation.model, revision: entry.generation.revision,
          weightsLicense: entry.generation.weights_license, weightsLicenseUrl: entry.generation.weights_license_url }),
        redistributable: entry.redistributable }, license: entry.license, credit: music.credit };
    }
    const config = project.config.music;
    return { provenance: { kind: "unknown", configuredProvider: config?.file || config?.track ? "provided" : "procedural",
      ...(!config?.file && !config?.track && { configuredPreset: config?.preset ?? "ambient" }) },
    ...(music.credit != null && { credit: music.credit }) };
  });
  const samples = (seconds) => Math.round(seconds * sampleRate);
  const clamp = (sample) => Math.min(totalSamples, Math.max(0, sample));
  const sections = sectionPlan ? sectionPlan.segments.map(({ id, track, startSample, endSample, crossfadeSamples }) => ({
    sectionId: id, mode: "bed", track, startSample, endSample, crossfadeSamples, placementIds,
  })) : metadata?.sections?.flatMap(({ mood, start, end }, i) => {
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

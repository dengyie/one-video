import { randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readJson } from "../core/project.mjs";
import { beatsFile, everyFourth, gridBeats } from "./beats.mjs";
import { musicBytesHash, musicHash } from "./music-ingest.mjs";
import { readWav, writeWav } from "./wav.mjs";

const RATE = 48000;
const DEFAULT_BED_GAIN = 0.52;
const DEFAULT_SPEECH_GAIN = 0.35;
const sampleAt = (seconds) => Math.round(seconds * RATE);
const digest = (value) => musicBytesHash(Buffer.from(JSON.stringify(value)));
const planByTimeline = new WeakMap();

export function resolveSectionMusic(arc, { config, sources, root, cut, fps, manual, align, gridPadding = 0 }) {
  const endFrame = () => cut.at(-1).from + cut.at(-1).durationInFrames;
  const firstScene = new Map(cut.map((scene) => [scene.id, scene]));
  const entries = arc.sections.map((section, i) => {
    const source = sources[i];
    const file = join(root, "public", source.src);
    const grid = readJson(beatsFile(file), {});
    const trimStart = sampleAt(source.entry?.loop_points?.start ?? 0);
    const trimEnd = Math.min(sampleAt(source.duration), sampleAt(source.entry?.loop_points?.end ?? source.duration));
    const firstDownbeat = grid.downbeats?.find((beat) => sampleAt(beat) >= trimStart && sampleAt(beat) < trimEnd);
    const fixedOffset = i === 0 ? config?.offset ?? arc.defaultBgmOffset : undefined;
    const offset = fixedOffset === undefined ? sampleAt(firstDownbeat ?? trimStart / RATE) : trimStart + sampleAt(fixedOffset);
    if (trimEnd <= offset) throw new Error(`section "${section.id}" offset is outside the track’s playable range`);
    return { ...section, ...source, grid, offset, trimEnd, scene: firstScene.get(source.sceneId),
      hash: source.audioSha256 ?? musicHash(file) };
  });
  const times = (entry, field, end) => {
    const begin = entry.scene.from / fps;
    const span = (entry.trimEnd - entry.offset) / RATE;
    return (entry.grid[field] ?? []).filter((beat) => sampleAt(beat) >= entry.offset && sampleAt(beat) < entry.trimEnd)
      .flatMap((beat) => {
        const out = [];
        for (let time = begin + (sampleAt(beat) - entry.offset) / RATE; time < end; time += span) {
          out.push(Math.round(time * 1000000) / 1000000);
        }
        return out;
      }).sort((a, b) => a - b);
  };
  const manualGrid = (duration) => manual?.bpm > 0 ? gridBeats(manual.bpm, duration, manual.phase ?? 0) : null;
  if (align) {
    const manualBeats = manualGrid(endFrame() / fps + gridPadding);
    const manualDownbeats = manualBeats && everyFourth(manualBeats);
    const owner = new Map();
    let index = 0;
    for (const scene of cut) {
      if (scene === entries[index + 1]?.scene) index++;
      owner.set(scene.id, entries[index]);
    }
    align((scene, end) => manualBeats ? { beats: manualBeats, downbeats: manualDownbeats } : {
      beats: times(owner.get(scene.id), "beats", end), downbeats: times(owner.get(scene.id), "downbeats", end),
    });
  }
  const frames = endFrame();
  const manualBeats = manualGrid(frames / fps);
  const segments = entries.map((entry, i) => {
    const startSample = sampleAt(entry.scene.from / fps);
    const endSample = sampleAt((entries[i + 1]?.scene.from ?? frames) / fps);
    const wanted = sampleAt(entry.crossfadeSec ?? 1);
    const next = entries[i + 2]?.scene.from ?? frames;
    const crossfadeSamples = i === entries.length - 1 ? 0 : Math.min(wanted,
      endSample - startSample, sampleAt(next / fps) - endSample);
    return { id: entry.id, track: entry.track, src: entry.src, hash: entry.hash,
      startSample, endSample, crossfadeSamples, offset: entry.offset, trimEnd: entry.trimEnd };
  });
  const grid = (field) => entries.flatMap((entry, i) => times(entry, field, segments[i].endSample / RATE));
  const beats = manualBeats ?? grid("beats");
  const downbeats = manualBeats ? everyFourth(manualBeats) : grid("downbeats");
  const src = `music/fragment-score-${digest({ version: 1, segments }).slice(0, 24)}.wav`;
  const credit = [...new Set(sources.map((source) => source.entry
    ? `${source.entry.attribution} · ${source.entry.source_url} · loudness adjusted`
    : source.track))].join(" / ");
  const volume = config?.volume ?? DEFAULT_BED_GAIN;
  return {
    beats, downbeats,
    compile: () => ({ src, offset: 0, volume,
      duckTo: Math.min(volume, config?.duckTo ?? volume * (DEFAULT_SPEECH_GAIN / DEFAULT_BED_GAIN)), fade: 1.2, credit }),
    recordMetadata(timeline) { planByTimeline.set(timeline, { src, segments, beats, downbeats }); },
  };
}

export const sectionMusicPlan = (timeline) => planByTimeline.get(timeline);

export function copySectionMusicPlan(timeline, derived) {
  const plan = sectionMusicPlan(timeline);
  if (plan) planByTimeline.set(derived, plan);
}

export function prepareSectionBed(root, { src, segments }) {
  const dest = join(root, "public", src);
  if (existsSync(dest)) return false;
  const total = segments.at(-1).endSample;
  const mix = new Float32Array(total * 2);
  for (const [i, segment] of segments.entries()) {
    const { samples, channels, sampleRate } = readWav(join(root, "public", segment.src));
    if (sampleRate !== RATE || channels !== 2 || segment.trimEnd * 2 > samples.length) throw new Error(`invalid prepared section audio: ${segment.src}`);
    const { startSample, endSample, crossfadeSamples, offset, trimEnd } = segment;
    const fadeIn = segments[i - 1]?.crossfadeSamples ?? 0;
    for (let s = startSample; s < endSample + crossfadeSamples; s++) {
      const local = s - startSample;
      const p = local < fadeIn ? Math.sin(Math.PI / 2 * local / fadeIn)
        : s >= endSample ? Math.cos(Math.PI / 2 * (s - endSample) / crossfadeSamples) : 1;
      const from = (offset + local % (trimEnd - offset)) * 2;
      mix[s * 2] += samples[from] * p;
      mix[s * 2 + 1] += samples[from + 1] * p;
    }
  }
  const staging = `${dest}.${randomUUID()}.tmp`;
  try {
    writeWav(staging, { samples: Int16Array.from(mix, (value) => Math.round(Math.max(-32768, Math.min(32767, value)))),
      sampleRate: RATE, channels: 2 });
    renameSync(staging, dest);
  } finally {
    rmSync(staging, { force: true });
  }
  return true;
}

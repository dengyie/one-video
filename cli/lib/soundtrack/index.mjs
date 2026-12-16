import { existsSync, rmSync } from "node:fs";
import { effectiveMusicConfig, ensureMusicBeats, localSectionMusicPath, musicFragments, MUSIC_SELECTION, prepareMusic, preparedMusicPath, prepareProvidedPlayback } from "../audio/music.mjs";
import { hasFragments, requireFragmentSources, sectionMusicConfig } from "../core/fragment-inputs.mjs";
import { requireFreeRoute } from "../core/production.mjs";
import { warn, writeJson } from "../core/project.mjs";
import { isFreeMusicDownload, loadMusicCatalog, musicCacheStatus, prepareCatalogMusic, preparedCatalogMusic, selectedSectionMusicEntry } from "../library/music.mjs";
import { checkProject } from "../review/check.mjs";
import { prepareSfx } from "../timeline/sfx.mjs";

export async function prepareSoundtrack(project, { names, force, preset, duration, context }) {
  const { music } = project.config;
  const pre = checkProject(project);
  prepareSfx(project, { names, force, reserve: true }, pre);
  if (await prepareArcMusic(project, { force, context })) return;
  if (!force && preset === undefined && duration === undefined && project.config.soundDirection === true && music?.enabled !== false) {
    return prepareDirectedMusic(project, { context });
  }
  if (music?.track && music.enabled !== false) await prepareCatalogMusic(project, { force, context });
  else {
    if (music?.enabled !== false && music?.file && music.url && (force || !existsSync(project.p("public", music.file)))) {
      requireFreeRoute(context, "unknown", `music ${music.file} download`);
    }
    await prepareMusic(project, { force, preset, duration }, pre);
  }
  if (music?.enabled !== false) rmSync(project.p(MUSIC_SELECTION), { force: true });
}

export async function prepareArcMusic(project, { force = false, context, reuseOnly = false } = {}) {
  if (!hasFragments(project)) return false;
  const { blueprint } = requireFragmentSources(project, { narrativeOnly: true });
  if (blueprint.musicArc?.mode !== "sectioned") return false;
  if (reuseOnly) return true;
  for (const track of new Set(blueprint.musicArc.sections.map((section) => section.track))) {
    const music = sectionMusicConfig(track);
    if (music.file) {
      localSectionMusicPath(project.root, music.file);
      await prepareProvidedPlayback(project.root, music, { force });
      await ensureMusicBeats(project.root, music);
    } else {
      const entry = selectedSectionMusicEntry(music, project.config.usage);
      await prepareCatalogMusic({ ...project, config: { ...project.config, music } }, { force, context, catalog: { entries: [entry] } });
    }
  }
  return true;
}

const PRESET_MOODS = {
  ambient: ["ambient", "calm", "relaxed", "hopeful"],
  bright: ["playful", "upbeat", "uplifting", "hopeful"],
  pulse: ["tense", "driving", "energetic", "pulse"],
  documentary: ["reflective", "documentary", "hopeful", "calm"],
  story: ["cinematic", "dramatic", "hopeful", "uplifting"],
};

export async function prepareDirectedMusic(project, { context, catalog = loadMusicCatalog(), fetchBytes } = {}) {
  const authored = project.config.music ?? {};
  if (authored.enabled === false) return authored;
  const fragments = musicFragments(project.root, project.config);
  const personal = project.config.usage === "personal";
  const effective = effectiveMusicConfig(project.root, project.config);
  const selection = project.p(MUSIC_SELECTION);
  const withMusic = (music) => ({ ...project, config: { ...project.config, music } });
  const available = (entry) => entry.bundled_file || preparedCatalogMusic(project.root, entry) ||
    musicCacheStatus(entry).startsWith("ok") || (authored.allowRemote && isFreeMusicDownload(entry));
  const ready = async (music, automatic = false) => {
    if (music?.track) {
      if (automatic && !catalog.entries.some((entry) => entry.id === music.track && available(entry))) return false;
      const entry = await prepareCatalogMusic(withMusic(music), { context, catalog, fetchBytes, allowFreeDownload: authored.allowRemote });
      if (!entry) return false;
      if (!automatic || typeof music.offset !== "number") return true;
      const fps = project.config.fps ?? 30;
      return Math.round(music.offset * fps) / fps < preparedCatalogMusic(project.root, entry)?.duration;
    }
    if (!existsSync(preparedMusicPath(project, music ?? {}))) return false;
    await prepareProvidedPlayback(project.root, music);
    if (music?.file) await ensureMusicBeats(project.root, music);
    return true;
  };
  if (authored.track || authored.file) {
    if (!await ready(authored)) {
      if (authored.url) requireFreeRoute(context, "unknown", `music ${authored.file} download`);
      await prepareMusic(project, {}, {});
    }
    rmSync(selection, { force: true });
    return authored;
  }
  if (!fragments.length && !authored.allowRemote && effective === project.config.music) {
    try {
      if (await ready(authored)) {
        rmSync(selection, { force: true });
        return authored;
      }
    } catch (error) {
      warn(`sound direction could not prepare the requested BGM: ${error.message}`);
    }
  }
  if (effective !== project.config.music) {
    try { if (await ready(effective, true)) return effective; }
    catch (error) { warn(`sound direction could not reuse its selected BGM: ${error.message}`); }
  }
  const { file: _file, track: _track, url: _url, credit: _credit, ...settings } = authored;
  const preset = authored.preset ?? (project.config.pipeline === "shorts" ? "bright" : "documentary");
  const moods = authored.mood ? [authored.mood.toLowerCase()] : PRESET_MOODS[preset] ?? [];
  const matches = (entry, wanted) => entry.mood.filter((mood) => wanted.includes(mood.toLowerCase())).length;
  const score = (entry) => fragments.length ? fragments.reduce((sum, fragment) => {
    const fit = matches(entry, fragment.mood ? [fragment.mood.toLowerCase()] : moods);
    const energyFit = fragment.energy == null ? 0 : (4 - Math.abs(entry.energy - fragment.energy)) / 5;
    return sum + fragment.duration * (fit * 2 + energyFit);
  }, 0) : matches(entry, moods);
  const candidates = catalog.entries.filter((entry) => (personal || entry.commercial_ok) && score(entry) > 0)
    .sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
  let chosen;
  for (const { id } of candidates) {
    try {
      const music = { ...settings, track: id };
      if (await ready(music, true)) { chosen = music; break; }
    } catch (error) {
      warn(`sound direction could not prepare BGM ${id}: ${error.message}`);
    }
  }
  if (!chosen) {
    chosen = { ...settings, preset };
    const pre = checkProject(withMusic(chosen));
    await prepareMusic(withMusic(chosen), pre.timeline ? {} : { duration: 30 }, pre);
  }
  writeJson(selection, { authored: JSON.stringify(authored), personal, fragments: JSON.stringify(fragments), music: chosen });
  return chosen;
}

// Beat grid for shot snapping; synthesized music writes its own, a provided track is analysed once.
export async function prepareRenderBeats(project, { context, log }) {
  if (await prepareArcMusic(project, { context })) return;
  const config = project.config;
  const directed = config.soundDirection === true && config.music?.enabled !== false;
  const music = directed ? await prepareDirectedMusic(project, { context }) : config.music;
  if (directed ? music.track : await prepareCatalogMusic(project, { context })) {
    if (directed) log(`music: ${music.track} (sound direction)`);
    return;
  }
  await prepareProvidedPlayback(project.root, music);
  const b = await ensureMusicBeats(project.root, music);
  if (b) log(`beats: ~${b.bpm} BPM (${b.source})`);
}

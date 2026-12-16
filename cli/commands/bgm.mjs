import { rmSync } from "node:fs";
import { effectiveMusicConfig, hasPendingStoryScore, musicFragments, MUSIC_SELECTION, prepareCutMusic, prepareMusic, preparedMusicSourceIssue } from "../lib/audio/music.mjs";
import { sceneLines } from "../lib/captions/lines.mjs";
import { loadProject, readJson, warn } from "../lib/core/project.mjs";
import { prepareCatalogMusic, preparedCatalogMusic, selectedMusicEntry } from "../lib/library/music.mjs";
import { checkProject } from "../lib/review/check.mjs";
import { timingsGate } from "../lib/review/gates-plan.mjs";
import { prepareArcMusic, prepareDirectedMusic } from "../lib/soundtrack/index.mjs";
import { recordAudioManifest } from "../lib/timeline/audio-manifest.mjs";
import { withAspect } from "../lib/timeline/aspect.mjs";
import { ensureVariantTimings } from "../lib/voice/variant.mjs";

export async function bgm(args) {
  const main = loadProject();
  const project = withAspect(main, args.aspect);
  if (project.aspect && (args.preset !== undefined || args.duration !== undefined || args.force)) {
    return warn("bgm: alternate aspects reuse prepared music; run onevideo bgm without --aspect to change it");
  }
  if (await prepareArcMusic(project, { ...args, reuseOnly: Boolean(project.aspect) })) {
    if (project.aspect && !await ensureVariantTimings(project, { reuseOnly: true })) {
      return warn("bgm: need fresh narration timings; run: onevideo tts");
    }
    const { timeline, errors } = checkProject(project);
    if (errors.some(({ gate }) => gate === "timings")) {
      return warn("bgm: need fresh narration timings; run: onevideo tts");
    }
    if (timeline?.music) {
      prepareCutMusic(project.root, project.config.music, timeline);
      await recordAudioManifest(project, timeline);
    } else if (project.aspect) {
      const issue = errors.find(({ gate }) => gate === "timeline");
      if (issue) warn(`bgm: ${issue.msg}`);
    }
    return;
  }
  let music = project.aspect ? effectiveMusicConfig(project.root, project.config) : project.config.music;
  if (project.aspect) {
    const issue = preparedMusicSourceIssue(project);
    if (issue) return warn(`bgm: ${issue}`);
    const entry = selectedMusicEntry(music);
    if (entry && !preparedCatalogMusic(project.root, entry)) {
      return warn("bgm: prepared music failed verification; run onevideo bgm without --aspect first");
    }
  }
  const directed = !project.aspect && project.config.soundDirection === true && music?.enabled !== false &&
    !args.force && args.duration === undefined && args.preset === undefined &&
    (music?.allowRemote || musicFragments(project.root, project.config).length > 0);
  const useCatalog = music?.track && music.enabled !== false;
  if (useCatalog && !project.aspect && !directed) await prepareCatalogMusic(project, args);
  const needsSceneAnchors = args.duration && music?.enabled !== false && !music?.file && !music?.track &&
    (args.preset ?? music?.preset) === "story" && music?.arc?.some(({ at }) => typeof at === "string");
  let ready = false;
  let savedAnchors = false;
  try {
    const timings = project.aspect
      ? await ensureVariantTimings(project, { reuseOnly: true })
      : readJson(project.paths.timings, null);
    const script = timings && readJson(project.paths.script, null);
    if (script) {
      const complete = script.scenes.every((scene) => {
        if (!sceneLines(scene, project.config).length) return true;
        const measured = timings.scenes?.[scene.id];
        return measured?.lines?.length && Number.isFinite(measured.duration) && measured.duration > 0;
      });
      if (!complete && (project.aspect || needsSceneAnchors)) {
        return warn("bgm: narration timings are incomplete; not placing music cues");
      }
      ready = !timingsGate(script, timings, project.config, project.root).length;
      savedAnchors = !project.aspect && needsSceneAnchors && complete;
    }
  } catch (error) {
    warn(`bgm: narration timings unavailable: ${error.message}`);
  }
  const pre = ready || savedAnchors ? checkProject(project) : { plan: { script: null }, timeline: null };
  if (project.aspect) {
    if (!ready || !pre.timeline) return;
    if (hasPendingStoryScore(pre.timeline)) {
      return warn("bgm: the story score for this cut has not been rendered yet; render this aspect first");
    }
    await recordAudioManifest(project, pre.timeline);
    return;
  }
  if (!pre.timeline && !directed && music?.enabled !== false && !music?.file && !music?.track && !args.duration) {
    return warn("bgm: need fresh timings to size the music; run: onevideo tts (or pass --duration <sec>)");
  }
  if (directed) music = await prepareDirectedMusic(project);
  else {
    if (!useCatalog) await prepareMusic(project, args, pre);
    if (music?.enabled !== false) rmSync(project.p(MUSIC_SELECTION), { force: true });
  }
  if (!ready || !pre.timeline) return;
  let { timeline } = checkProject(project, { plan: pre.plan });
  if (prepareCutMusic(project.root, music, timeline, pre.plan.script)) {
    ({ timeline } = checkProject(project, { plan: pre.plan }));
  }
  if (timeline) await recordAudioManifest(project, timeline);
}

import { prepareCutMusic, prepareMusic } from "../lib/audio/music.mjs";
import { loadProject, readJson, warn } from "../lib/core/project.mjs";
import { checkProject } from "../lib/review/check.mjs";
import { timingsGate } from "../lib/review/gates-plan.mjs";
import { recordAudioManifest } from "../lib/timeline/audio-manifest.mjs";
import { withAspect } from "../lib/timeline/aspect.mjs";
import { ensureVariantTimings } from "../lib/voice/variant.mjs";

export async function bgm(args) {
  const project = withAspect(loadProject(), args.aspect);
  const music = project.config.music;
  let ready = false;
  try {
    const timings = project.aspect
      ? await ensureVariantTimings(project, { reuseOnly: true })
      : readJson(project.paths.timings, null);
    const script = timings && readJson(project.paths.script, null);
    ready = Boolean(script && !timingsGate(script, timings, project.config, project.root).length);
  } catch (error) {
    warn(`bgm: narration timings unavailable: ${error.message}`);
  }
  const pre = ready ? checkProject(project) : { plan: { script: null }, timeline: null };
  if (!pre.timeline && music?.enabled !== false && !music?.file && !args.duration) {
    return warn("bgm: need fresh timings to size the music; run: onevideo tts (or pass --duration <sec>)");
  }
  await prepareMusic(project, args, pre, { reuseExisting: Boolean(project.aspect && !args.force && !args.duration && !args.preset) });
  if (!pre.timeline) return;
  let { timeline } = checkProject(project, { plan: pre.plan });
  if (prepareCutMusic(project.root, music, timeline, pre.plan.script)) {
    ({ timeline } = checkProject(project, { plan: pre.plan }));
  }
  if (timeline) await recordAudioManifest(project, timeline);
}

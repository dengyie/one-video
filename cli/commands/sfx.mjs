import { loadProject, readJson, warn } from "../lib/core/project.mjs";
import { checkProject } from "../lib/review/check.mjs";
import { recordAudioManifest } from "../lib/timeline/audio-manifest.mjs";
import { withAspect } from "../lib/timeline/aspect.mjs";
import { prepareSfx } from "../lib/timeline/sfx.mjs";
import { ensureVariantTimings } from "../lib/voice/variant.mjs";

export async function sfx(args) {
  const project = withAspect(loadProject(), args.aspect);
  const options = { names: args._.join(","), force: args.force };
  try {
    await ensureVariantTimings(project, { reuseOnly: true });
  } catch (error) {
    warn(`sfx: preparing candidates without ${project.aspect} narration timings: ${error.message}`);
    const storyboard = readJson(project.paths.storyboard, null);
    return prepareSfx(project, options, { plan: { storyboard }, timeline: null });
  }
  const pre = checkProject(project);
  const timelineReady = pre.timeline && !pre.errors.some(({ gate }) => gate === "timings");
  prepareSfx(project, options,
    { plan: pre.plan, timeline: timelineReady ? pre.timeline : null });
  if (!timelineReady) return;
  const { timeline } = checkProject(project, { plan: pre.plan });
  if (timeline) await recordAudioManifest(project, timeline);
}

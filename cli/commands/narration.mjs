import { loadProject, warn } from "../lib/core/project.mjs";
import { checkProject, loadPlan } from "../lib/review/check.mjs";
import { recordAudioManifest } from "../lib/timeline/audio-manifest.mjs";
import { withAspect } from "../lib/timeline/aspect.mjs";
import { measuredNarrationIssue } from "../lib/voice/narration.mjs";
import { ensureVariantTimings, timingsFresh } from "../lib/voice/variant.mjs";

export async function narration(args) {
  const project = withAspect(loadProject(), args.aspect);
  let timeline;
  try {
    const plan = loadPlan(project);
    if (!plan.script) return warn("narration: missing plan/script.json; not recording placements");
    if (project.aspect) plan.timings = await ensureVariantTimings(project, { measuredOnly: true });
    const { script, timings } = plan;
    const issue = measuredNarrationIssue(project, script, timings);
    if (issue) return warn(`narration: ${issue}; not recording placements`);
    if (!timingsFresh(script, timings, project.config, project.root)) {
      return warn("narration: timings are stale; run onevideo tts before recording placements");
    }
    const cut = checkProject(project, { plan });
    const blockingIssue = cut.errors.find(({ gate }) => gate === "ids" || gate === "timings");
    if (blockingIssue) return warn(`narration: ${blockingIssue.msg}; not recording placements`);
    ({ timeline } = cut);
  } catch (error) {
    return warn(`narration: timings unavailable: ${error.message}; not recording placements`);
  }
  if (!timeline) return warn("narration: no compiled timeline; not recording placements");
  await recordAudioManifest(project, timeline);
}

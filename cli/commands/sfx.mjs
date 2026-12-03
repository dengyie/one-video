import { loadProject } from "../lib/core/project.mjs";
import { checkProject } from "../lib/review/check.mjs";
import { recordAudioManifest } from "../lib/timeline/audio-manifest.mjs";
import { withAspect } from "../lib/timeline/aspect.mjs";
import { prepareSfx } from "../lib/timeline/sfx.mjs";

export async function sfx(args) {
  const project = withAspect(loadProject(), args.aspect);
  const pre = checkProject(project);
  prepareSfx(project, { names: args._.join(","), force: args.force }, pre);
  if (!pre.timeline) return;
  const { timeline } = checkProject(project, { plan: pre.plan });
  if (timeline) await recordAudioManifest(project, timeline);
}

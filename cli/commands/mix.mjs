import { relative, resolve } from "node:path";
import { buildShadowMix } from "../lib/audio/mix.mjs";
import { readMixManifest } from "../lib/audio/mix-inputs.mjs";
import { loadProject, log, UserError, warn } from "../lib/core/project.mjs";
import { readQcBounds } from "../lib/core/qc-bounds.mjs";
import { selectedMusicEntry } from "../lib/library/music.mjs";
import { effectiveMusicConfig } from "../lib/audio/music.mjs";
import { aspectTag, withAspect } from "../lib/timeline/aspect.mjs";

export async function mix(args) {
  const project = withAspect(loadProject(), args.aspect);
  const tag = project.aspect ? `.${aspectTag(project.aspect)}` : "";
  const cutId = tag ? `main-${tag.slice(1)}` : "main";
  try {
    const video = args.compare === true ? project.p("out", `${project.config.name}${tag}.mp4`)
      : args.compare ? resolve(args.compare) : null;
    const audio = video && readQcBounds(video)?.audio;
    if (video && !audio) throw new UserError("render has no verified audio manifest; render the requested cut again");
    const file = audio ? project.p(audio.path) : project.p("plan", "audio", `${cutId}.json`);
    const input = readMixManifest(project, file, cutId, audio, {
      musicEntry: audio ? null : () => selectedMusicEntry(effectiveMusicConfig(project.root, project.config)),
    });
    const output = project.p("out", "mix", cutId);
    const report = await buildShadowMix({ root: project.root, output, ...input,
      comparison: video && { video, frames: audio.frames } });
    log(`mix: ${report.totalSamples} samples per WAV → ${relative(project.root, output)} (report.json)`);
  } catch (error) {
    warn(`mix: ${error.message}; no mix output updated`);
  }
}

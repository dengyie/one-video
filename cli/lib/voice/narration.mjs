import { readWav } from "../audio/wav.mjs";
import { writeJson } from "../core/project.mjs";
import { runTts, sceneSpeech } from "./tts.mjs";

export async function prepareNarration(project, script, options) {
  const timings = await runTts(project, script, options);
  if (timings) writeJson(project.paths.timings, timings);
  return timings;
}

export function measuredNarrationIssue(project, script, timings) {
  if (!timings || timings.estimated) return "no measured narration timings are available";
  const lexicon = { ...(project.config.lexicon ?? {}), ...(script.lexicon ?? {}) };
  for (const scene of script.scenes) {
    const take = timings.scenes?.[scene.id];
    if (!take) return `scene "${scene.id}" has incomplete measured narration timings`;
    if (!sceneSpeech(scene, project.config, lexicon).lines.length) continue;
    if (!take.lines?.length || !Number.isFinite(take.duration) || take.duration <= 0 ||
      take.lines.some(({ start, end }) => !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start)) {
      return `scene "${scene.id}" has incomplete measured narration timings`;
    }
    const src = take.file;
    if (typeof src !== "string" || !src || /[\\:?#]/.test(src) ||
      src.split("/").some((part) => !part || part === "." || part === "..")) {
      return `scene "${scene.id}" has no usable narration WAV`;
    }
    try {
      if (readWav(project.p("public", src)).samples.length) continue;
    } catch { /* A take without readable audio is not ready to record. */ }
    return `scene "${scene.id}" has no usable narration WAV`;
  }
  return null;
}

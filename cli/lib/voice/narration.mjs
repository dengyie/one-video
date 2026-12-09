import { readWav } from "../audio/wav.mjs";
import { sceneLines } from "../captions/lines.mjs";
import { writeJson } from "../core/project.mjs";
import { runTts } from "./tts.mjs";
import { prepareWordTiming, wordTimingConfig } from "./word-timing.mjs";

export async function prepareNarration(project, script, options, { log, warn } = {}) {
  if (!options?.dry) wordTimingConfig(project.config);
  const timings = await runTts(project, script, options);
  if (!timings) return timings;
  await prepareWordTiming(project, timings, options);
  writeJson(project.paths.timings, timings);
  const n = Object.values(timings.scenes).reduce((k, s) => k + s.lines.length, 0);
  log?.(`timings: ${Object.keys(timings.scenes).length} scenes, ${n} lines, narration ${timings.totalNarration.toFixed(1)}s → plan/timings.json`);
  if (timings.acceptance) {
    const a = timings.acceptance;
    log?.(`pronunciation acceptance: ${a.status} (${a.passedScenes}/${a.checkedScenes} passed, ${a.failedScenes} failed, ${a.needsHumanScenes} needs human, ${a.notCoveredScenes} not covered; naturalness/emotion remain not_covered)`);
    for (const f of a.findings ?? []) warn?.(`pronunciation [${f.scene}]: ${f.detail}`);
  }
  for (const [id, take] of Object.entries(timings.scenes)) {
    if (take.wordTiming && take.wordTiming.status !== "complete") {
      const reasons = [...new Set(take.wordTiming.lines.map((line) => line.reason).filter(Boolean))];
      warn?.(`caption word timing [${id}]: ${take.wordTiming.status}; uncovered timings are estimated${reasons.length ? ` (${reasons.join(", ")})` : ""}`);
    }
  }
  return timings;
}

export function measuredNarrationIssue(project, script, timings) {
  if (!timings || timings.estimated) return "no measured narration timings are available";
  for (const scene of script.scenes) {
    if (!sceneLines(scene, project.config).length) continue;
    const take = timings.scenes?.[scene.id];
    if (!take?.lines?.length || !Number.isFinite(take.duration) || take.duration <= 0 ||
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

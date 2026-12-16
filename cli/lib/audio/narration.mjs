import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readJson } from "../core/project.mjs";
import { estimatedMouthEnvelope, mouthEnvelope } from "./mouth.mjs";
import { findPauses, readWav, toMono } from "./wav.mjs";

const timelineTakes = new WeakMap();

export function narrationLineKey(lines) {
  return createHash("sha256").update(JSON.stringify(lines.map(({ text, start, end, lineTimingSource }) =>
    lineTimingSource === "imported-line" ? [text, start, end, lineTimingSource] : [text, start, end]))).digest("hex");
}

export function resolveNarration(timings, root) {
  const voice = timings?.voice;
  const verified = new Map();
  const alignmentStatus = (scene, alignment) => {
    const report = alignment?.wordTiming;
    if (!report) return "no-asr-analysis";
    if (!verified.has(alignment)) {
      let valid = Boolean(report.wavSha256 && Array.isArray(alignment.lines) && report.linesKey === narrationLineKey(alignment.lines));
      if (valid && root) {
        try {
          const wav = readFileSync(join(root, "public", scene.audio));
          valid = scene.audio === timings?.scenes?.[scene.id]?.file && report.wavSha256 === createHash("sha256").update(wav).digest("hex");
        } catch { valid = false; }
      }
      verified.set(alignment, valid);
    }
    if (!verified.get(alignment)) return report.wavSha256 ? "stale-asr-analysis" : "provider-unavailable";
  };
  return {
    take: (id) => timings?.scenes?.[id],
    spokenWords(scene, lineIndex) {
      const words = timings?.scenes?.[scene.id]?.lines?.[lineIndex]?.words;
      return Array.isArray(words) && words.length ? words : null;
    },
    entryAlignment(scene) {
      const take = timings?.scenes?.[scene.id];
      for (const alignment of [take, take?.entryAlignment]) {
        if (!alignmentStatus(scene, alignment)) return alignment;
      }
    },
    spokenWordTiming(scene, lineIndex) {
      const take = timings?.scenes?.[scene.id];
      const uncovered = (reason) => ({ status: "not-covered", coverage: 0, reason });
      const reason = alignmentStatus(scene, take);
      if (reason) return uncovered(reason);
      const report = take.wordTiming;
      return report.lines?.[lineIndex] ?? uncovered("no-asr-analysis");
    },
    speechPauses(scene) {
      if (!root || !scene.audio) return [];
      try {
        const audio = readWav(join(root, "public", scene.audio));
        return findPauses(toMono(audio, audio.sampleRate), audio.sampleRate);
      } catch {
        return [];
      }
    },
    mouthTrack(id, fps, frames) {
      const take = timings?.scenes?.[id];
      if (root && take?.file && !timings.estimated) {
        try {
          const wav = readWav(join(root, "public", take.file));
          if (wav.samples.length && wav.channels > 0 && wav.sampleRate > 0) return mouthEnvelope(wav, fps, frames);
        } catch { /* Preview may have timings but no playable narration. */ }
      }
      return estimatedMouthEnvelope(take?.lines ?? [], fps, frames);
    },
    timelineVoice(hasSpeech) {
      return {
        ...(hasSpeech && voice?.provider && { voice }),
        ...(hasSpeech && voice?.fallbackFor && { voiceFallback: voice }),
      };
    },
    bind(timeline) {
      timelineTakes.set(timeline, timings);
    },
  };
}

function voiceSource(voice) {
  if (!voice?.provider) return { kind: "unknown" };
  const { provider, model, revision, referenceId, reference, voice: voiceId } = voice;
  return { kind: "recorded", provider, model, revision, referenceId, voiceId,
    ...(reference?.sha256 && { referenceSha256: reference.sha256 }),
    ...(reference?.transcriptSha256 && { transcriptSha256: reference.transcriptSha256 }) };
}

function synthesisFingerprint(take, unit) {
  if (!take?.lines?.length || !["line", "scene"].includes(unit)) return;
  // Timing keys add processing tags and (in scene mode) a caption index to the raw synthesis key.
  const keys = take.lines.map(({ hash }) => /^([a-f0-9]{16})(?:~t(?:auto|-?\d+))?(?:~f[a-f0-9]{12})?(\.\d+)?$/.exec(hash));
  if (keys.some((key) => !key || Boolean(key[2]) !== (unit === "scene"))) return;
  const requests = keys.map((key) => key[1]);
  if (unit === "scene" && requests.some((key) => key !== requests[0])) return;
  return createHash("sha256").update(JSON.stringify(unit === "scene" ? requests.slice(0, 1) : requests)).digest("hex");
}

export async function recordNarrationTrack(project, timeline, fallbacks, track) {
  const timings = timelineTakes.has(timeline) ? timelineTakes.get(timeline) : readJson(project.paths.timings, null);
  const { voice, voiceFallback, scenes } = timeline;
  await track("voice", scenes.filter((s) => s.audio).map((s) => ({
    src: s.audio, id: `voice:${s.id}`, sceneId: s.id, start: s.from, end: s.from + s.durationInFrames, gain: 1,
  })), (asset, { sceneId }) => {
    const take = timings?.scenes?.[sceneId];
    const requestFingerprint = asset.path && take?.file === asset.path.slice("public/".length)
      ? synthesisFingerprint(take, timings?.voice?.unit) : undefined;
    return { provenance: voiceSource(voice), ...(requestFingerprint && { requestFingerprint }) };
  });
  const actual = voiceFallback?.fallbackFor ? voiceFallback : voice;
  if (actual?.fallbackFor) {
    fallbacks.push({ role: "voice", requested: voiceSource(actual.fallbackFor), actual: voiceSource(actual),
      reason: "recorded-voice-fallback", scope: "whole-cut" });
  }
}

import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { readJson, writeJson } from "./project.mjs";

export const qcBoundsPath = (video) => `${video}.qc-bounds.json`;
function identity(video) {
  const fd = openSync(video, "r");
  try {
    const { size } = fstatSync(fd);
    const edge = Buffer.alloc(Math.min(size, 64 * 1024));
    const hash = createHash("sha256");
    for (const offset of new Set([0, size - edge.length])) {
      const n = readSync(fd, edge, 0, edge.length, offset);
      hash.update(edge.subarray(0, n));
    }
    return { size, signature: hash.digest("hex") };
  } finally { closeSync(fd); }
}

const isRect = (box) => Array.isArray(box) && box.length === 4 && box.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)
  && box[0] < box[2] && box[1] < box[3];

const isFrameRange = (frames) => Array.isArray(frames) && frames.length === 2
  && frames.every((f) => Number.isSafeInteger(f) && f >= 0) && frames[0] <= frames[1];
const isAudioRef = (a) => a && a.profile === "legacy-shadow" && /^[a-f0-9]{64}$/.test(a.sha256)
  && a.path === `plan/audio/snapshots/${a.sha256}.json` && isFrameRange(a.frames);
const isAspectCut = (cut) => cut && (cut.aspect === undefined || typeof cut.aspect === "string" && /^\d+:\d+$/.test(cut.aspect)) && Number.isFinite(cut.fps) && cut.fps > 0
  && typeof cut.part === "boolean" && isFrameRange(cut.frames);

export function readQcBounds(video) {
  try {
    const data = readJson(qcBoundsPath(video), null);
    if (!data || data.version !== 1 || !Number.isInteger(data.step) || data.step < 1 || !Array.isArray(data.samples)) return null;
    const { size, signature } = identity(video);
    if (data.size !== size || data.signature !== signature) return null;
    return { step: data.step, samples: data.samples.map((boxes) => Array.isArray(boxes) && boxes.every(isRect) ? boxes : null),
      ...(typeof data.timeline === "string" && /^[a-f0-9]{12,64}$/.test(data.timeline) && { timeline: data.timeline }),
      ...(typeof data.mainTimeline === "string" && /^[a-f0-9]{12,64}$/.test(data.mainTimeline) && { mainTimeline: data.mainTimeline }),
      ...(isAspectCut(data.aspectCut) && { aspectCut: data.aspectCut }),
      ...(data.usage === "personal" && { usage: data.usage }),
      ...(data.voice && { voice: data.voice }), ...(data.voiceFallback && { voiceFallback: data.voiceFallback }),
      ...(Array.isArray(data.sfxRepeats) && data.sfxRepeats.every((v) => typeof v === "string") && { sfxRepeats: data.sfxRepeats }),
      ...(["external", "remotion"].includes(data.audioDelivery) && { audioDelivery: data.audioDelivery }),
      ...(isAudioRef(data.audio) && { audio: data.audio }) };
  } catch { return null; }
}

export function writeQcBounds(video, { step, samples, timeline, mainTimeline, aspectCut, usage, voice, voiceFallback, audio, audioDelivery, sfxRepeats }) {
  writeJson(qcBoundsPath(video), { version: 1, ...identity(video), step, samples, ...(timeline && { timeline }), ...(mainTimeline && { mainTimeline }),
    aspectCut, ...(usage === "personal" && { usage }), voice, voiceFallback, audioDelivery, sfxRepeats, audio: audio ?? undefined });
}

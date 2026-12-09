import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

function timestamp(value, format) {
  const match = (format === "srt" ? /^(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/
    : /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/).exec(value);
  if (!match) return NaN;
  const [, hours = "0", minutes, seconds, ms] = match;
  return ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(ms);
}

const VTT_ENTITIES = { amp: "&", lt: "<", gt: ">", nbsp: "\u00a0", lrm: "\u200e", rlm: "\u200f" };

export function parseExternalCaptions(text, format) {
  if (format !== "srt" && format !== "vtt") throw new Error("use an .srt or .vtt file");
  if (text.includes("\0")) throw new Error("subtitle file contains a NUL character");
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = normalized.split(/\n(?:[ \t]*\n)+/);
  if (format === "vtt" && !/^WEBVTT(?:[ \t]+[^\n]*)?$/u.test(blocks.shift() ?? "")) {
    throw new Error("expected a WEBVTT header followed by a blank line (header metadata is not supported)");
  }
  const cues = [];
  for (const block of blocks) {
    if (!block.trim() || (format === "vtt" && /^NOTE(?:[ \t]|\n|$)/u.test(block))) continue;
    const lines = block.replace(/\n$/u, "").split("\n");
    const cue = cues.length + 1;
    if (format === "srt" ? /^\d+$/u.test(lines[0].trim()) : !lines[0].includes("-->")) lines.shift();
    const timing = /^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t]+(.+))?$/u.exec(lines.shift()?.trim() ?? "");
    const startMs = timing ? timestamp(timing[1], format) : NaN;
    const endMs = timing ? timestamp(timing[2], format) : NaN;
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || endMs <= startMs) {
      throw new Error(`cue ${cue}: invalid timestamp or non-positive interval`);
    }
    if (timing[3]) throw new Error(`cue ${cue}: timing settings are not supported; use plain subtitle lines`);
    if (!lines.length || lines.some((line) => !line.trim() || (format === "vtt" ? line.includes("-->") : /^\s*\d[\d:,.]*\s+-->/u.test(line)))) {
      throw new Error(`cue ${cue}: missing text or missing blank separator between cues`);
    }
    let payload = lines.join("\n");
    if (format === "vtt") {
      if (payload.includes("<")) throw new Error(`cue ${cue}: WebVTT markup and inline timestamps are not supported`);
      payload = payload.replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name) => VTT_ENTITIES[name]);
    }
    const prev = cues.at(-1);
    if (prev && startMs < prev.startMs) throw new Error(`cue ${cue}: cues must be in start-time order`);
    if (prev && startMs < prev.endMs) throw new Error(`cue ${cue}: overlaps cue ${prev.externalCue}`);
    cues.push({ externalCue: cue, text: payload, startMs, endMs });
  }
  if (!cues.length) throw new Error("file contains no subtitle cues");
  return cues;
}

function within(root, file) {
  const rel = relative(root, file);
  return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function assertOutsidePublish(publish, path, source) {
  let entries;
  try { entries = readdirSync(publish); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  if (within(realpathSync(publish), path) || entries.some((name) => {
    if (!/\.(srt|vtt)$/i.test(name)) return false;
    const target = statSync(resolve(publish, name), { throwIfNoEntry: false });
    return target?.dev === source.dev && target.ino === source.ino;
  })) throw new Error("file must not alias caption exports in out/publish");
}

export function importCaptions({ file, scene, offsetMs = 0 }, scenes, { root, fps }) {
  if (!Number.isSafeInteger(offsetMs)) throw new Error("offsetMs must be a signed safe integer");
  if (!root || !file || isAbsolute(file) || !within(root, resolve(root, file))) {
    throw new Error("file must be a path relative to the project root and inside the project");
  }
  if (within(resolve(root, "out/publish"), resolve(root, file))) {
    throw new Error("file must be outside out/publish, where publish writes caption exports");
  }
  const format = extname(file).slice(1).toLowerCase();
  if (format !== "srt" && format !== "vtt") throw new Error("use an .srt or .vtt file");
  let path, project, source;
  try {
    path = realpathSync(resolve(root, file));
    project = realpathSync(root);
    source = statSync(path);
    if (!within(project, path) || !source.isFile()) throw new Error();
  } catch {
    throw new Error("file is missing, unreadable, not a regular file, or outside the project");
  }
  assertOutsidePublish(resolve(project, "out/publish"), path, source);
  let bytes;
  try { bytes = readFileSync(path); }
  catch { throw new Error("file is missing, unreadable, not a regular file, or outside the project"); }
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("file must be valid UTF-8"); }
  const cues = parseExternalCaptions(text, format);
  const ms = (frame) => Math.round(frame * 1000 / fps);
  const bounds = scenes.map(({ id, from, durationInFrames }) => ({ id, start: ms(from), end: ms(from + durationInFrames) }));
  const scoped = scene === undefined ? undefined : bounds.find(({ id }) => id === scene);
  if (scene !== undefined && !scoped) throw new Error(`unknown scene "${scene}"`);
  const base = scoped?.start ?? 0;
  const limit = scoped?.end ?? bounds.at(-1)?.end ?? 0;
  let index = 0;
  const items = cues.map(({ startMs, endMs, ...cue }) => {
    const start = startMs + offsetMs + base, end = endMs + offsetMs + base;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < base || end > limit) {
      throw new Error(`cue ${cue.externalCue}: outside ${scoped ? `scene "${scene}"` : "the edit"} after offset`);
    }
    while (bounds[index] && start >= bounds[index].end) index++;
    const owner = bounds[index];
    if (!owner || start < owner.start || end > owner.end) {
      throw new Error(`cue ${cue.externalCue}: crosses a scene boundary; split it at the cut`);
    }
    return { ...cue, scene: owner.id, start: start / 1000, end: end / 1000 };
  });
  return { items, source: { kind: "external", format, file, sha256: createHash("sha256").update(bytes).digest("hex"),
    clock: scoped ? "scene" : "edit", ...(scoped && { scene }), offsetMs } };
}

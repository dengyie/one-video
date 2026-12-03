import { normalizeForMatch, spokenLength } from "../core/text.mjs";
import { placeCaptions } from "./layout.mjs";

const wordSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
const PAUSE_MARK = /[，,、；;：:。！？!?…]["'”’」』）】\s]*$/u;

function estimateWords(text, startMs, endMs, pauses) {
  const runs = [];
  let prefix = "";
  for (const { segment, isWordLike } of wordSegmenter.segment(text)) {
    if (isWordLike) {
      runs.push({ text: prefix + segment, weight: Math.max(1, spokenLength(segment)) });
      prefix = "";
    } else if (runs.length) runs.at(-1).text += segment;
    else prefix += segment;
  }
  if (!runs.length || endMs - startMs < runs.length) return undefined;
  let start = pauses.find(([lo, hi]) => lo <= startMs && hi > startMs && hi - startMs <= 150
    && endMs - hi >= runs.length)?.[1] ?? startMs;
  const words = [];
  function addGroup(first, last, end) {
    const count = last - first;
    const total = runs.slice(first, last).reduce((sum, run) => sum + run.weight, 0);
    let elapsed = 0;
    let boundary = start;
    for (let i = first; i < last; i++) {
      const { text, weight } = runs[i];
      const startMs = boundary;
      elapsed += weight;
      boundary = start + i - first + 1 + Math.round(elapsed / total * (end - start - count));
      words.push({ text, startMs, endMs: boundary });
    }
  }

  const total = runs.reduce((sum, run) => sum + run.weight, 0);
  let weight = 0;
  let first = 0;
  for (let i = 0; i < runs.length - 1; i++) {
    weight += runs[i].weight;
    if (!PAUSE_MARK.test(runs[i].text)) continue;
    const estimate = startMs + (endMs - startMs) * weight / total;
    let nearest;
    let distance = 450;
    for (const [lo, hi] of pauses) {
      if (lo - start < i - first + 1 || endMs - hi < runs.length - i - 1) continue;
      const delta = Math.max(lo - estimate, estimate - hi, 0);
      if (delta < distance) { nearest = [lo, hi]; distance = delta; }
    }
    if (!nearest) continue;
    addGroup(first, i + 1, nearest[0]);
    first = i + 1;
    start = nearest[1];
  }
  addGroup(first, runs.length, endMs);
  return words;
}

export function sceneCaptions(scene, lines) {
  if (scene.captions !== undefined && scene.captions !== null) return scene.captions;
  const readAloud = scene.type === "quote" && typeof scene.props?.text === "string" && lines.length > 0
    && normalizeForMatch(scene.props.text) === normalizeForMatch(lines.map((l) => l.text).join(""));
  return !readAloud;
}

export function compileCaptions(scenes, config, { place = placeCaptions, speechPauses, ...layout }) {
  const items = scenes.flatMap((scene) => {
    const offset = scene.from / layout.fps;
    const toMs = (t) => Math.round((offset + t) * 1000);
    const pauses = (scene.lines.length ? speechPauses?.(scene) ?? [] : []).map(([lo, hi]) => [toMs(lo), toMs(hi)]);
    return scene.lines.map((line) => {
      const startMs = toMs(line.start), endMs = toMs(line.end);
      const words = estimateWords(line.text, startMs, endMs, pauses);
      return {
        scene: scene.id, text: line.text, start: startMs / 1000, end: endMs / 1000,
        ...(words && { words }),
      };
    });
  });
  place(scenes, items, layout);
  return { enabled: config?.enabled !== false, style: config?.style ?? "line", items };
}

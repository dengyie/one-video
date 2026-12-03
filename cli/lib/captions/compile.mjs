import { normalizeForMatch, spokenLength } from "../core/text.mjs";
import { placeCaptions } from "./layout.mjs";

const wordSegmenter = new Intl.Segmenter("zh", { granularity: "word" });

function estimateWords(text, startMs, endMs) {
  const runs = [];
  let prefix = "";
  for (const { segment, isWordLike } of wordSegmenter.segment(text)) {
    if (isWordLike) {
      runs.push({ text: prefix + segment, weight: Math.max(1, spokenLength(segment)) });
      prefix = "";
    } else if (runs.length) runs.at(-1).text += segment;
    else prefix += segment;
  }
  const span = endMs - startMs;
  if (!runs.length || span < runs.length) return undefined;
  const total = runs.reduce((sum, run) => sum + run.weight, 0);
  let elapsed = 0;
  let boundary = startMs;
  return runs.map(({ text, weight }, i) => {
    const start = boundary;
    elapsed += weight;
    boundary = startMs + i + 1 + Math.round(elapsed / total * (span - runs.length));
    return { text, startMs: start, endMs: boundary };
  });
}

export function sceneCaptions(scene, lines) {
  if (scene.captions !== undefined && scene.captions !== null) return scene.captions;
  const readAloud = scene.type === "quote" && typeof scene.props?.text === "string" && lines.length > 0
    && normalizeForMatch(scene.props.text) === normalizeForMatch(lines.map((l) => l.text).join(""));
  return !readAloud;
}

export function compileCaptions(scenes, config, { place = placeCaptions, ...layout }) {
  const items = scenes.flatMap((scene) => scene.lines.map((line) => {
    const startMs = Math.round((scene.from / layout.fps + line.start) * 1000);
    const endMs = Math.round((scene.from / layout.fps + line.end) * 1000);
    const words = estimateWords(line.text, startMs, endMs);
    return {
      scene: scene.id, text: line.text, start: startMs / 1000, end: endMs / 1000,
      ...(words && { words }),
    };
  }));
  place(scenes, items, layout);
  return { enabled: config?.enabled !== false, style: config?.style ?? "line", items };
}

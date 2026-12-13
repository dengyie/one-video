import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeWav } from "../../../cli/lib/audio/wav.mjs";
import { sceneLines } from "../../../cli/lib/captions/lines.mjs";
import { fileSha256 } from "../../../cli/lib/core/content-hash.mjs";
import { compileTimeline } from "../../../cli/lib/timeline/compile.mjs";

const fps = 30;
const sampleRate = 8000;
const durationMs = 4000;
const wavFile = "audio/b2.wav";
const aspects = ["16:9", "9:16"];
const lineSpecs = [
  { startMs: 0, endMs: 3000, pause: "clause", words: [
    ["“Apollo 11”，", 200, 580],
    ["NASA 记录：", 580, 820],
    ["1969年7月20日，", 1120, 1550],
    ["月球距离 ", 1550, 1820],
    ["384,400 km.\n", 1820, 2080],
    ["历时 8天，", 2320, 2650],
    ["误差 4.5%。", 2650, 3000],
  ] },
  { startMs: 3200, endMs: 4000, pause: "sentence", words: [["阿波罗十一号！", 3200, 4000]] },
];
const scenes = [
  { id: "narrated", lines: lineSpecs.map(({ pause, words }) => ({ pause, text: words.map(([text]) => text).join("") })) },
  { id: "silent" },
];
const storyboard = { scenes: scenes.map(({ id }) => ({
  id, type: "title", props: { title: id }, captions: true, hold: 0,
  ...(id === "silent" && { duration: 1, enter: "cut" }),
})) };
const plates = {
  default: { preset: "default", background: "legacy" },
  "documentary-bar": { preset: "documentary-bar", background: "rgba(0,0,0,0.91)" },
  "clean-lower": { preset: "clean-lower", background: "rgba(0,0,0,0.84)" },
  "archive-strip": { preset: "archive-strip", background: "rgba(0,0,0,0.94)" },
  gradient: { preset: "archive-strip", gradient: true, background: "gradient" },
};

export function captionLineTable(script, config) {
  return script.scenes.flatMap((scene) => sceneLines(scene, config)
    .map(({ text, speak, pause }, line) => ({ scene: scene.id, line, text, ...(speak !== undefined && { speak }), pause })));
}

export function compareLineTables(wide, tall) {
  return Array.from({ length: Math.max(wide.length, tall.length) }, (_, row) => ({
    row, "16:9": wide[row] ?? null, "9:16": tall[row] ?? null,
  })).filter(({ "16:9": a, "9:16": b }) => !a || !b ||
    ["scene", "line", "text", "speak", "pause"].some((key) => a[key] !== b[key]));
}

export function requireReusableLines(wide, tall) {
  const differences = compareLineTables(wide, tall);
  if (differences.length) throw new Error(`Cannot reuse B2 WAV or word timing: caption line tables differ at row ${differences[0].row}`);
  return differences;
}

function writeVoice(root) {
  const samples = new Int16Array(durationMs * sampleRate / 1000);
  for (const [, start, end] of lineSpecs.flatMap(({ words }) => words)) {
    const first = start * sampleRate / 1000;
    const last = end * sampleRate / 1000;
    for (let i = first; i < last; i++) samples[i] = (i - first) % 40 < 20 ? 6000 : -6000;
  }
  const path = join(root, "public", wavFile);
  writeWav(path, { samples, sampleRate, channels: 1 });
  return fileSha256(path);
}

export function buildFixture(root) {
  const script = { scenes };
  const configs = Object.fromEntries(aspects.map((aspect) => [aspect, {
    name: "captions-s0", fps, aspect, captions: { style: "word-cards" },
  }]));
  const lineTables = Object.fromEntries(aspects.map((aspect) => [aspect, captionLineTable(script, configs[aspect])]));
  const differences = requireReusableLines(lineTables["16:9"], lineTables["9:16"]);
  const wavSha256 = writeVoice(root);
  const timings = { scenes: { narrated: {
    file: wavFile,
    duration: durationMs / 1000,
    lines: lineSpecs.map(({ startMs, endMs, words }, line) => ({
      text: lineTables["16:9"][line].text,
      start: startMs / 1000,
      end: endMs / 1000,
      words: words.map(([text, start, end]) => ({ text, start: start / 1000, end: end / 1000 })),
    })),
  } } };

  const keyframes = [
    { kind: "word-start", frame: 6, scene: "narrated", cue: 0, word: "“Apollo 11”，", boundaryMs: 200 },
    { kind: "word-end", frame: 25, scene: "narrated", cue: 0, word: null, boundaryMs: 820, ended: "NASA 记录：" },
    { kind: "pre-cut", frame: 119, scene: "narrated", cue: 1 },
    { kind: "post-cut", frame: 120, scene: "silent", cue: null },
    { kind: "explicit-break", frame: 62, scene: "narrated", cue: 0, word: "384,400 km.\n", side: "before" },
    { kind: "explicit-break", frame: 70, scene: "narrated", cue: 0, word: "历时 8天，", boundaryMs: 2320, side: "after" },
    ...Object.keys(plates).map((variant) => ({ kind: "caption-plate", frame: 108, scene: "narrated", cue: 1, variant })),
  ].map((sample) => ({
    ...sample, timeMs: sample.frame * 1000 / fps,
    ...(sample.cue !== null && { style: "word-cards", ...plates[sample.variant ?? "default"], gradient: sample.variant === "gradient" }),
  }));

  const manifest = {
    version: 1,
    timelineVersion: 1,
    fps,
    convention: "Frames are zero-based global indices. Word boundaries sample the first frame at or after the fixture time; word ends are exclusive.",
    inputs: [{ file: `public/${wavFile}`, sha256: wavSha256, sampleRate, channels: 1, durationMs, source: "synthetic PCM pulses (not speech or ASR)" }],
    scenes: storyboard.scenes.map(({ id, hold, duration, enter }, i) => ({
      id, hold, ...(duration !== undefined && { duration }), ...(enter !== undefined && { enter }),
      lines: i === 0 ? lineSpecs : [],
      silenceMs: i === 0 ? [[0, 200], [820, 1120], [2080, 2320], [3000, 3200]] : [],
    })),
    lineTables: { ...lineTables, differences },
    keyframes,
  };
  return { manifest, inputs: { root, script, storyboard, timings }, compile(aspect, variant = "default", style = "word-cards") {
    const config = configs[aspect];
    const { preset, gradient } = plates[variant];
    return compileTimeline({ root, script, storyboard, timings, config: {
      ...config, captions: { style, preset, ...(gradient && { gradient }) },
    } });
  } };
}

export const manifestBytes = (manifest) => JSON.stringify(manifest, null, 2) + "\n";

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.argv[2];
  if (!root) throw new Error("Usage: node fixture.mjs <output-directory>");
  mkdirSync(root, { recursive: true });
  const { manifest } = buildFixture(root);
  writeFileSync(join(root, "manifest.json"), manifestBytes(manifest));
}

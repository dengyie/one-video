import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeJson } from "../../../cli/lib/core/project.mjs";
import { writeWav } from "../../../cli/lib/audio/wav.mjs";

const output = process.argv[2];
if (!output || existsSync(join(output, "onevideo.json"))) throw new Error("Pass a fresh output directory");
const root = resolve(output);
const title = "雨水去哪里？";
const fragments = [
  { id: "hook", title: "一滴雨的旅行", beat: "hook", energy: 2, style: "bright-play", color: "#006C60",
    narration: "雨停以后，地上的水并没有消失。它只是开始了一段旅行。",
    words: ["从云落下", "聚成水滴", "寻找出口", "开始旅行"], times: [0, 1.5, 3, 5] },
  { id: "build", title: "看得见的水路", beat: "build", energy: 3, style: "bright-paper", color: "#95601B",
    narration: "落在屋顶的雨，沿着瓦片、屋檐和水管，一路走向地面。",
    words: ["落在屋顶", "沿瓦片滑动", "汇进屋檐", "经过雨水管", "到达地面"], times: [0, 1.25, 2.5, 3.75, 5] },
  { id: "turn", title: "看不见的入口", beat: "turn", energy: 5, style: "playful-collage", color: "#943765",
    narration: "落到泥土的雨，却能钻进孔隙。土壤抓不住的那部分，才会继续往下走。",
    words: ["落到土面", "进入孔隙", "打湿颗粒", "留在土里", "多余的水", "继续下渗"], times: [0, 1.25, 2.5, 3.75, 5, 6.25] },
  { id: "landing", title: "同一场雨，两条路", beat: "landing", energy: 2, style: "bright-play", color: "#205D9A",
    narration: "同一场雨，有些水留在地表，有些水回到地下。下一滴雨，还会再选一次。",
    words: ["同一场雨", "地表径流", "地下渗流", "下一滴雨"], times: [0, 2.5, 5, 7.5] },
].map((f) => ({ ...f, pipeline: "pure-code", sceneIds: [`scene-${f.id}`] }));

writeJson(join(root, "onevideo.json"), {
  name: "fragment-phase3", title, mode: "fragmented", pipeline: "data-explainer", style: "bright-play",
  aspect: "16:9", fps: 30, width: 1280, height: 720, usage: "personal", soundDirection: true,
  gates: { minAssetsPerMinute: 0 },
  tts: { provider: "fish-s3", model: "relay/s3-pro", referenceId: "048222d36be842f199ec8ac71993dce4", tempo: "auto" },
  music: { credit: "Original procedural score · Fragment Phase 3 fixture" },
  beats: { bpm: 120, snap: true }, captions: { style: "line" },
});
writeJson(join(root, "plan", "blueprint.json"), {
  version: 1, theme: { coreQuestion: title, thesis: "雨水可以沿地表流动，也能渗入土壤。" },
  visualAnchor: { brightness: "bright-only", captionPolicy: "unified" },
  musicArc: { mode: "sectioned", defaultBgmOffset: 0, pauseBedDbBelowVoice: [7, 12],
    sections: fragments.map(({ id }, i) => ({
      id, track: `music/${id}.wav`, fragments: [id], ...(i < 3 && { crossfadeSec: 1 }),
    })) },
  fragments: fragments.map(({ id, title, beat, energy, style, pipeline, sceneIds }, i) => ({
    id, title, beat, energy, style, pipeline, sceneIds,
    ...(i < 3 && { bridgeOut: { transition: { type: i === 2 ? "wipe" : "crossfade", duration: 0.65 },
      musicCue: "switch-section", sfx: "synth:tick", chapterCard: i === 1 } }),
  })),
});
writeJson(join(root, "plan", "script.json"), { title, scenes: fragments.map(({ id, sceneIds, narration, beat }) => ({
  id: sceneIds[0], fragmentId: id, narration, beat,
})) });

const RATE = 48000;
const hz = (note) => 440 * 2 ** ((note - 69) / 12);
const sine = (frequency, t) => Math.sin(2 * Math.PI * frequency * t);
const triad = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]];
const routes = [
  [[410, 380], [770, 525], [1130, 675], [1510, 520]],
  [[420, 370], [815, 370], [1190, 410], [1190, 660], [1530, 735]],
  [[590, 360], [950, 360], [1320, 360], [1320, 680], [950, 680], [590, 680]],
  [[950, 340], [520, 610], [1390, 610], [950, 740]],
];
for (const [i, f] of fragments.entries()) {
  const route = routes[i];
  const items = f.words.map((label, j) => ({
    id: `drop-${j}`, type: "stat", x: route[j][0], y: route[j][1], w: 300, h: 145,
    label, value: j + 1, color: f.color, ...(j === 1 ? { cue: "first-move" } : { at: f.times[j] }),
  }));
  const droplets = [54, 34, 20].map((size, index) => {
    const delay = index * 0.16;
    const offset = index * 24;
    return {
      id: `rain-bead-${index}`, type: "dot", x: route[0][0] - offset, y: route[0][1] - 114 - offset,
      w: size, h: size, color: f.color, opacity: 1 - index * 0.22,
      morph: route.slice(1).map(([x, y], j) => ({
        at: f.times[j] + delay, x: x - offset, y: y - 114 - offset, dur: f.times[j + 1] - f.times[j] - delay,
      })),
    };
  });
  const camera = [
    { at: 0, focus: { x: 870, y: 525 }, zoom: 0.96 },
    { at: 0.5, focus: { x: 1045, y: 565 }, zoom: 1.06, fly: f.times.at(-1) / 2 },
    { at: f.times.at(-1) / 2 + 0.5, focus: { x: 960, y: 540 }, zoom: 1, fly: f.times.at(-1) / 2 },
  ];
  writeJson(join(root, "plan", "fragments", f.id, "storyboard.json"), { scenes: [{
    id: f.sceneIds[0], type: "canvas", minDuration: 7, hold: 1.65, header: { title: f.title },
    cues: { "first-move": f.times[1] },
    layers: { background: { depth: 0.06 }, content: {}, animation: {}, fx: {} },
    props: { items: [...droplets, ...items], path: camera, links: items.slice(1).map((item, j) => ({
      from: items[i === 3 ? 0 : j].id, to: item.id, at: f.times[j + 1],
    })) },
  }] });
  const wav = new Int16Array(RATE * 16 * 2);
  for (let s = 0; s < wav.length / 2; s++) {
    const t = s / RATE;
    const beat = Math.floor(t * 2);
    const phase = t % 0.5;
    const chord = triad[Math.floor(beat / 4) % triad.length];
    const start = Math.min(1, phase / 0.014);
    const bass = 0.34 * sine(hz(chord[0] - 12), t) * start * Math.exp(-phase * 6);
    const notes = chord.map((note, j) => {
      const pluck = (i === 0 || i === 3 ? 0.2 : 0.32) * start * Math.exp(-phase * (9 + j));
      const pulse = i === 2 && j === 1 ? 0.12 * Math.sin(2 * Math.PI * 4 * t) : 0;
      return (pluck + pulse) * sine(hz(note + (beat % 4 === j ? 12 : 0)), t);
    });
    const soft = Math.min(1, t / 0.02, (16 - t) / 0.02);
    wav[s * 2] = Math.round(16000 * soft * (bass + notes[0] + notes[1] * 0.52 + notes[2] * 0.73));
    wav[s * 2 + 1] = Math.round(16000 * soft * (bass + notes[0] * 0.65 + notes[1] + notes[2] * 0.5));
  }
  writeWav(join(root, "public", "music", `${f.id}.wav`), { samples: wav, sampleRate: RATE, channels: 2 });
}

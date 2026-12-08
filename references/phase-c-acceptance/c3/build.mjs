// node build.mjs: C3 acceptance copies of the frozen P0 project (no TTS call; the dates take is cut at its 8.0 s line boundary).
import { cpSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
const R = fileURLToPath(new URL("../../../", import.meta.url)), P0 = join(homedir(), "work/p0"), W = join(homedir(), "work/c3/v");
const { fillRecipe, loadRecipes } = await import(`${R}/cli/lib/library/catalog.mjs`);
const { timingHashes, timingVoice } = await import(`${R}/cli/lib/voice/tts.mjs`);
const read = (d, f) => JSON.parse(readFileSync(join(d, f), "utf8"));
const write = (d, f, v) => writeFileSync(join(d, f), JSON.stringify(v, null, 2));
const copy = (name) => { const d = join(W, name); rmSync(d, { recursive: true, force: true }); cpSync(P0, d, { recursive: true }); rmSync(join(d, "out"), { recursive: true, force: true }); return d; };
const recipes = loadRecipes();
const fill = (name, id, vars) => { const { missing, scenes } = fillRecipe(recipes.find((r) => r.name === name), { id, vars }); if (missing.length) throw new Error(`${name}: ${missing}`); return scenes[0]; };

// Split: long read → documentary-verify-reveal (bar-compare), short card → documentary-verify.
{
  const d = copy("split");
  const config = read(d, "onevideo.json"), script = read(d, "plan/script.json"), board = read(d, "plan/storyboard.json"), timings = read(d, "plan/timings.json");
  const src = script.scenes.find((s) => s.id === "dates");
  const reveal = { ...src, lines: src.lines.slice(0, 3) };
  const verify = { id: "dates-verify", beat: src.beat, question: "比较的是日期差，还是精确飞行时长？", lines: src.lines.slice(3), claims: src.claims };
  script.scenes = script.scenes.flatMap((s) => (s.id === "dates" ? [reveal, verify] : [s]));
  const old = board.scenes.find((s) => s.id === "dates");
  const r = fill("documentary-verify-reveal", "dates", {
    title: "距发射日的日期差", unit: "天",
    bars: JSON.stringify([{ label: "7 月 20 日 · 登月", value: 4, cue: "first" }, { label: "7 月 24 日 · 溅落", value: 8, cue: "second", highlight: true }]),
    first_cue: "日期相差4天", second_cue: "日期相差8天",
    first_claim: "landing-offset", first_shows: "相对发射日，7 月 20 日登月的日期差为 4 天。",
    second_claim: "return-offset", second_shows: "同一零起点刻度下，7 月 24 日溅落的日期差为 8 天。",
  });
  const v = fill("documentary-verify", "dates-verify", {
    question: "日期差还是飞行时长？", measure_cue: "这里比较的是日期", caveat_cue: "不是精确飞行时长",
    measure: "日期差", measure_basis: "按日历日计 · 以 7 月 16 日为起点", measure_reading: "登月 +4 天 · 溅落 +8 天",
    other: "精确航时", other_basis: "按发射到溅落的时分秒计", other_reading: "本片未作比较",
    source: "数据来源：NASA", scope: "口径：日历日期差，不是精确飞行时长", claim: "landing-offset", shows: "相对发射日，7 月 20 日登月的日期差为 4 天。",
    caveat_claim: "return-offset", caveat_shows: "同一日历口径下 7 月 24 日溅落为 +8 天，并注明不是精确航时。",
  });
  board.scenes = board.scenes.flatMap((s) => (s.id === "dates" ? [{ ...r, enter: old.enter, captionY: old.captionY }, v] : [s]));
  const cut = 8.0, take = timings.scenes.dates;
  const voice = timingVoice(config, timings.voice, d);
  const lexicon = { ...(config.lexicon ?? {}), ...(script.lexicon ?? {}) };
  const shift = (l, dt) => ({ ...l, start: +(l.start - dt).toFixed(3), end: +(l.end - dt).toFixed(3), ...(l.words && { words: l.words.map((w) => ({ ...w, start: +(w.start - dt).toFixed(3), end: +(w.end - dt).toFixed(3) })) }) });
  const audio = join(d, "public", "audio");
  // Sample-exact PCM trim: stream copy cuts on packet edges and repeats the boundary samples in both halves.
  const rate = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=sample_rate", "-of", "csv=p=0", join(audio, "dates.wav")]).toString().trim());
  const n = Math.round(cut * rate);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(audio, "dates.wav"), "-af", `atrim=end_sample=${n}`, join(audio, "dates-reveal.wav")]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(audio, "dates.wav"), "-af", `atrim=start_sample=${n},asetpts=PTS-STARTPTS`, join(audio, "dates-verify.wav")]);
  const { acceptance: _a, ...rest } = take;
  const rh = timingHashes(reveal, config, lexicon, voice), vh = timingHashes(verify, config, lexicon, voice);
  timings.scenes.dates = { ...rest, file: "audio/dates-reveal.wav", duration: cut, lines: take.lines.slice(0, 3).map((l, i) => ({ ...l, hash: rh[i] })) };
  timings.scenes["dates-verify"] = { ...rest, file: "audio/dates-verify.wav", duration: +(take.duration - cut).toFixed(3), lines: take.lines.slice(3).map((l, i) => ({ ...shift(l, cut), hash: vh[i] })) };
  write(d, "plan/script.json", script); write(d, "plan/storyboard.json", board); write(d, "plan/timings.json", timings);
}

// Transitions: control without authored enters, the four intents, then authored sides and a capped dip on top.
const variant = (name, edit) => { const d = copy(name); const board = read(d, "plan/storyboard.json"); for (const s of board.scenes) edit(s); write(d, "plan/storyboard.json", board); };
const bare = (s) => { if (["launch", "bootprint", "dates"].includes(s.id)) delete s.enter; };
const INTENT = { launch: "same-space", bootprint: "evidence-drill", chapter: "chapter-break", dates: "time-jump" };
variant("noenter", bare);
variant("intents", (s) => { bare(s); if (INTENT[s.id]) s.transitionIntent = INTENT[s.id]; });
variant("precedence", (s) => {
  bare(s); if (INTENT[s.id]) s.transitionIntent = INTENT[s.id];
  if (s.id === "launch") s.enter = "cut";
  if (s.id === "bootprint") { s.enter = { type: "fade", duration: 0.45 }; s.exit = "cut"; }
  if (s.id === "dates") s.enter = { type: "dip", duration: 2 };
});
console.log("built");

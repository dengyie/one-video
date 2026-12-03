import { join } from "node:path";
import { entryAvailable, entryPath, importCandidates, loadCatalog, saveCatalog } from "../cli/lib/library/catalog.mjs";
import { readWav, toMono, writeWav } from "../cli/lib/audio/wav.mjs";
import { rng } from "../cli/lib/audio/synth.mjs";

// action, material, mood, duration class, intensity, optional companion id
const profiles = {
  boom: ["drop", "bass", "dramatic", "hit", 5],
  cash: ["purchase", "metal", "playful", "hit", 2],
  click: ["select", "plastic", "neutral", "tick", 1],
  crowd: ["gather", "voices", "lively", "bed", 2],
  ding: ["notify", "bell", "bright", "hit", 2],
  error: ["reject", "electronic", "urgent", "tick", 3],
  glitch: ["interrupt", "digital", "tense", "tick", 3],
  impact: ["strike", "solid", "dramatic", "hit", 4],
  keyboard: ["type", "plastic", "neutral", "tick", 1],
  marker: ["draw", "paper", "neutral", "tick", 1],
  "page-flip": ["turn-page", "paper", "neutral", "whoosh", 2],
  riser: ["build", "electronic", "anticipation", "riser", 3, "impact-05"],
  rocket: ["launch", "engine", "powerful", "bed", 5],
  shutter: ["capture", "mechanical", "neutral", "tick", 2],
  "success-sting": ["confirm", "electronic", "celebratory", "hit", 3],
  swish: ["sweep", "air", "nimble", "whoosh", 2],
  swell: ["build", "air", "anticipation", "riser", 3, "boom-05"],
  tick: ["mark-time", "mechanical", "neutral", "tick", 1],
  typewriter: ["type", "mechanical", "retro", "tick", 2],
  "ui-pop": ["appear", "electronic", "playful", "tick", 2],
  whip: ["snap", "air", "urgent", "whoosh", 4],
  "whoosh-cinematic": ["transition", "air", "dramatic", "whoosh", 4, "impact-05"],
  "whoosh-fast": ["transition", "air", "nimble", "whoosh", 3],
  "whoosh-soft": ["transition", "air", "calm", "whoosh", 2],
};
const actions = ["cheer", "applause", "slide", "power-up", "scrape", "rattle", "flick", "shatter", "tap", "clack", "explosion"];
const materials = ["metal", "glass", "wood", "paper", "wind", "noise", "shaker", "fire", "debris", "horn", "strings", "synth", "coins"];
const moods = ["soft", "eerie", "dark", "clean", "punchy", "airy", "heavy", "warm", "crystalline"];

function acoustics(wav) {
  const mono = toMono(wav, 12000);
  const rms = [];
  let low = 0, high = 0, lowEnergy = 0, highEnergy = 0, total = 0;
  for (let i = 0; i < mono.length; ++i) {
    const s = mono[i];
    low += 0.15 * (s - low);
    high += 0.65 * (s - high);
    total += s * s;
    lowEnergy += low * low;
    highEnergy += (s - high) ** 2;
    const j = Math.floor(i / 240);
    rms[j] = (rms[j] ?? 0) + s * s;
  }
  const peak = Math.max(...rms);
  const peakAt = rms.indexOf(peak) / rms.length;
  const active = rms.filter((value) => value >= peak * 0.01).length * 0.02;
  const spectrum = lowEnergy > total * 0.75 ? "bassy" : highEnergy > total * 0.11 ? "crisp" : null;
  return { peakAt, active, spectrum };
}

function tag(entry) {
  const [action, material, mood, baseClass, baseIntensity, pair = null] = profiles[entry.category];
  const words = (entry.note ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, " ");
  const matches = (list) => list.filter((word) => words.includes(word));
  const sound = entryAvailable(entry) ? acoustics(readWav(entryPath(entry))) : null;
  const duration = entry.audio.duration;
  const duration_class = baseClass === "hit" && (sound?.active ?? duration) < 0.13 ? "tick"
    : baseClass === "tick" && (sound?.active ?? duration) > 0.43 ? "hit" : baseClass;
  const intensity = Math.max(1, Math.min(5, baseIntensity + (/heavy|strong|powerful|explosive/.test(words) ? 1 : 0)
    - (/soft|minimal|tiny|gentle/.test(words) ? 1 : 0)));
  const shape = sound && (sound.peakAt > 0.67 ? "late-peak" : sound.peakAt < 0.16 ? "quick-attack" : null);
  const unique = (...tags) => [...new Set(tags.flat().filter(Boolean))];
  const p = entry.provenance;
  return {
    ...entry, tags: {
      action: unique(action, matches(actions), shape),
      material: unique(material, matches(materials), sound?.spectrum),
      mood: unique(mood, matches(moods)),
    },
    intensity, duration_class, pair,
    provenance: {
      ...p,
      attribution: p.attribution ?? (p.source.startsWith("kenney:") ? "Kenney" : p.source === "remotion" ? "Remotion" : p.source.split("/")[1] ?? null),
      commercial_ok: p.commercial_ok ?? true,
      redistributable: p.redistributable ?? entry.store === "repo",
    },
  };
}

const root = process.argv[2];
if (!root) throw new Error("usage: node library/sfx-curation.mjs <expanded-source-packs-dir>");
const catalog = loadCatalog();
const records = [];
const add = (category, source, attribution, page, base, clips, license = "CC0") => {
  for (const [original, note] of clips) records.push({
    category, source, attribution, original, note, license,
    url: `https://opengameart.org/content/${page}`, path: join(root, base, original),
  });
};
const kenney = (category, ...clips) => add(category, "kenney:interface-sounds", "Kenney", "interface-sounds", "kenney/Audio", clips);
const space = (category, ...clips) => add(category, "kenney:sci-fi-sounds", "Kenney", "sci-fi-sounds", "kenney-sci-fi/Audio", clips);
const sci = (category, ...clips) => add(category, "opengameart:50-cc0-sci-fi-sfx", "rubberduck", "50-cc0-sci-fi-sfx", "sci-fi", clips);
space("boom", ["lowFrequency_explosion_001.ogg", "deep rounded bass drop"], ["explosionCrunch_002.ogg", "punchy crunch explosion"]);
sci("boom", ["explosion_01.ogg", "wide noisy explosion"], ["explosion_02.ogg", "fast breaking explosion"]);
add("cash", "opengameart:rpg-sound-pack", "artisticdude", "rpg-sound-pack", "rpg/RPG Sound Pack/inventory",
  [["coin.wav", "single bright coin"], ["coin3.wav", "short coin clatter"]]);
kenney("click", ["click_005.ogg", "dry button click"]);
add("crowd", "opengameart:applause-in-a-large-hall-or-church", "eXpl0it3r", "applause-in-a-large-hall-or-church", ".", [["church.wav", "hall applause, downmixed and trimmed"]]);
add("crowd", "opengameart:crowd-shoutingspeaking-ambience", "StarNinjas (opengameart.org/users/starninjas)", "crowd-shoutingspeaking-ambience", ".", [["crowd.ogg", "crowd conversation and shouts, trimmed"]]);
add("crowd", "opengameart:free-crowd-cheering-sounds", "Gregor Quendel (Free Crowd Cheering Sounds; converted, excerpted where needed and level-adjusted)", "free-crowd-cheering-sounds",
  "cheering/Gregor Quendel - Free Crowd Cheering Sounds - MP3", [
    ["Gregor Quendel - Crowd Cheering Sounds - 04 - Strong cheering - II - Short.mp3", "strong cheer burst"],
    ["Gregor Quendel - Crowd Cheering Sounds - 07 - Soft cheering and chatter.mp3", "soft cheer and chatter"],
    ["Gregor Quendel - Crowd Cheering Sounds - 08 - Rhythmic cheering.mp3", "rhythmic group cheer"],
  ], "CC BY 4.0");
kenney("ding", ["glass_003.ogg", "crisp glass ding"], ["glass_006.ogg", "rounded glass bell"]);
kenney("error", ["error_002.ogg", "brief warning chirp"], ["error_008.ogg", "sharp descending error"]);
kenney("glitch", ["glitch_002.ogg", "short broken signal"], ["glitch_003.ogg", "fragmented data blip"], ["switch_007.ogg", "small electronic switch glitch"]);
space("impact", ["impactMetal_000.ogg", "ringing metal strike"], ["impactMetal_002.ogg", "dry metal hit"], ["impactMetal_003.ogg", "heavy metal strike"], ["doorClose_002.ogg", "mechanical door thud"]);
kenney("keyboard", ["click_004.ogg", "single key press"], ["switch_003.ogg", "mechanical switch clack"], ["switch_005.ogg", "crisp key cap release"]);
kenney("marker", ["scratch_002.ogg", "short rough stroke"], ["scratch_003.ogg", "soft scratch stroke"]);
kenney("riser", ["maximize_006.ogg", "short rising UI sweep"], ["maximize_009.ogg", "sparkly rising warp"]);
space("rocket", ["thrusterFire_002.ogg", "thruster ignition"], ["engineCircular_002.ogg", "sustained engine power"]);
kenney("success-sting", ["confirmation_001.ogg", "bright UI confirmation"], ["confirmation_003.ogg", "gentle confirmation"], ["confirmation_004.ogg", "punchy UI success"]);
kenney("tick", ["select_008.ogg", "small selection tick"]);
kenney("ui-pop", ["drop_002.ogg", "playful dropping pop"], ["select_005.ogg", "rounded selection pop"]);

const oga = (category, page, author, base, ...clips) => add(category, `opengameart:${page}`, author, page, base, clips);
const rpg = (category, folder, ...clips) => oga(category, "rpg-sound-pack", "artisticdude", `rpg/RPG Sound Pack/${folder}`, ...clips);
const swish = (category, ...clips) => oga(category, "swishes-sound-pack", "artisticdude", "swishes/swishes", ...clips);
const retro = (category, folder, ...clips) => oga(category, "512-sound-effects-8-bit-style", "Juhani Junkala",
  `retro/The Essential Retro Video Game Sound Effects Collection [512 sounds] By Juhani Junkala/${folder}`, ...clips);

space("boom", ["lowFrequency_explosion_000.ogg", "soft-edged low-frequency rumble"], ["explosionCrunch_004.ogg", "crackling sci-fi blast"]);
sci("boom", ["retro_explosion.ogg", "retro arcade explosion"]);
retro("boom", "Explosions/Long", ["sfx_exp_long5.wav", "long 8-bit blast with a falling tail"]);
retro("boom", "Explosions/Double", ["sfx_exp_double3.wav", "two-stage 8-bit detonation"]);
rpg("cash", "inventory", ["coin2.wav", "small real coin drop"], ["metal-small1.wav", "light metal token landing"]);
retro("cash", "General Sounds/Coins", ["sfx_coin_single3.wav", "isolated arcade coin pickup"],
  ["sfx_coin_double4.wav", "two-note token pickup"], ["sfx_coin_cluster7.wav", "rapid coin cluster"]);
kenney("click", ["click_002.ogg", "short dry interface click"], ["toggle_001.ogg", "binary toggle click"], ["close_003.ogg", "chunky closing button"]);
rpg("click", "inventory", ["wood-small.wav", "dry wooden button tap"]);
retro("click", "General Sounds/Buttons", ["sfx_sounds_button3.wav", "retro digital button"]);
add("crowd", "opengameart:free-crowd-cheering-sounds", "Gregor Quendel (Free Crowd Cheering Sounds; converted, excerpted and level-adjusted)", "free-crowd-cheering-sounds",
  "cheering/Gregor Quendel - Free Crowd Cheering Sounds - MP3", [
    ["Gregor Quendel - Crowd Cheering Sounds - 02 - Strong cheering and soft rhythmic cheering.mp3", "strong cheer with a rhythmic response"],
    ["Gregor Quendel - Crowd Cheering Sounds - 05 - Soft cheering - I.mp3", "restrained cheering"],
    ["Gregor Quendel - Crowd Cheering Sounds - 09 - Ambience and cheering.mp3", "audience ambience with cheers"],
    ["Gregor Quendel - Crowd Cheering Sounds - 10 - Ambience.mp3", "steady audience room ambience"],
  ], "CC BY 4.0");
kenney("ding", ["glass_001.ogg", "thin bright bell"], ["bong_001.ogg", "low rounded notification bell"], ["pluck_002.ogg", "plucked notification tone"]);
rpg("ding", "inventory", ["metal-ringing.wav", "resonant metal ring"]);
retro("ding", "General Sounds/Simple Bleeps", ["sfx_sounds_Blip10.wav", "retro notification bleep"]);
kenney("error", ["error_004.ogg", "soft rejection buzz"], ["error_007.ogg", "biting warning"], ["back_003.ogg", "cancel tone"]);
retro("error", "General Sounds/Negative Sounds", ["sfx_sounds_error6.wav", "retro invalid-action signal"],
  ["sfx_sounds_negative2.wav", "descending bad-result tone"]);
space("glitch", ["computerNoise_001.ogg", "broken computer chatter"], ["forceField_004.ogg", "flickering electrical field"]);
sci("glitch", ["weird_02.ogg", "unstable synthetic texture"], ["terminal_06.ogg", "fragmenting terminal signal"]);
kenney("glitch", ["glitch_004.ogg", "short digital dropout"]);
rpg("impact", "world", ["door.wav", "wooden door clunk"]);
rpg("impact", "inventory", ["armor-light.wav", "light armor crash"]);
space("impact", ["impactMetal_004.ogg", "hollow metal impact"]);
retro("impact", "General Sounds/Impacts", ["sfx_sounds_impact5.wav", "short arcade thump"], ["sfx_sounds_impact13.wav", "sharp electronic strike"]);
kenney("keyboard", ["click_001.ogg", "short plastic key clack"], ["switch_002.ogg", "springy keystroke"],
  ["click_003.ogg", "lighter key press"], ["switch_004.ogg", "low mechanical key action"], ["tick_002.ogg", "quiet low-profile key"]);
kenney("marker", ["scratch_001.ogg", "light scratch accent"], ["scratch_004.ogg", "rough short scratch"], ["scratch_005.ogg", "dry scrape stroke"]);
oga("page-flip", "10-book-page-flips", "StarNinjas", "book-flips",
  ["book_flip.1.ogg", "book page lift and turn"], ["book_flip.4.ogg", "quick book page flick"], ["book_flip.9.ogg", "slower page rustle and settle"]);
kenney("riser", ["maximize_002.ogg", "compact ascending UI cue"], ["maximize_005.ogg", "higher synthetic build"]);
retro("riser", "General Sounds/Positive Sounds", ["sfx_sounds_powerup4.wav", "rising arcade power-up"],
  ["sfx_sounds_powerup11.wav", "longer 8-bit ascent"]);
sci("riser", ["teleport_02.ogg", "sci-fi teleport charge"]);
space("rocket", ["thrusterFire_000.ogg", "short thruster burst"], ["spaceEngineLarge_002.ogg", "large spacecraft engine pass"],
  ["spaceEngineLow_004.ogg", "low sustained propulsion"], ["spaceEngineSmall_003.ogg", "light spacecraft engine"]);
sci("rocket", ["rocket_01.ogg", "sci-fi rocket firing"]);
oga("shutter", "camerashudder", "FacadeGaikan", "recordings", ["camera_0.ogg", "camera shutter actuation"]);
kenney("shutter", ["close_004.ogg", "short mechanical closing snap"]);
kenney("success-sting", ["confirmation_002.ogg", "bright confirmation cadence"], ["open_003.ogg", "little unlock chime"]);
retro("success-sting", "General Sounds/Fanfares", ["sfx_sounds_fanfare1.wav", "retro victory fanfare"],
  ["sfx_sounds_fanfare2.wav", "short arcade win melody"]);
retro("success-sting", "General Sounds/Positive Sounds", ["sfx_sounds_powerup17.wav", "arcade power-up confirmation"]);
swish("swish", ["swish-1.wav", "short dry swish"], ["swish-6.wav", "rounded passing swish"],
  ["swish-8.wav", "longer swish accent"], ["swish-10.wav", "quick swish flick"]);
rpg("swish", "battle", ["swing2.wav", "swift blade swish"]);
kenney("swell", ["maximize_008.ogg", "bright electronic swelling transition"]);
space("swell", ["forceField_002.ogg", "sustained electrical swell"]);
sci("swell", ["loop_ambient_weird.ogg", "eerie sci-fi ambience swell"], ["teleport_01.ogg", "tonal warp swell"]);
kenney("tick", ["tick_001.ogg", "tight mechanical tick"], ["tick_004.ogg", "small bright tick"], ["select_002.ogg", "light selection pulse"]);
retro("tick", "General Sounds/Menu Sounds", ["sfx_menu_move1.wav", "retro menu pulse"]);
oga("typewriter", "typewriter-sounds", "Cassie-OrbitGames", "recordings",
  ["typewriter1.wav", "typewriter mechanism burst"], ["typewriter4.wav", "short typewriter clack sequence"],
  ["typewriter6.wav", "compact mechanical typing"], ["typewriter7.wav", "short typewriter key action"]);
kenney("ui-pop", ["drop_001.ogg", "light falling pop"], ["select_006.ogg", "higher interface pop"], ["drop_004.ogg", "low rounded interface pop"]);
space("ui-pop", ["slime_000.ogg", "wet bubble pop"]);
rpg("ui-pop", "inventory", ["bubble3.wav", "airy inventory bubble"]);
oga("whip", "swish-bamboo-stick-weapon-swhoshes", "qubodup", "bamboo",
  ["swosh-10.flac", "tight bamboo snap"], ["swosh-24.flac", "longer bamboo whip pass"]);
rpg("whip", "battle", ["swing3.wav", "fast blade snap"]);
space("whip", ["laserSmall_002.ogg", "synthetic electric whip accent"]);
oga("whoosh-cinematic", "air-whoosh", "pyranostudios", ".", ["whoosh2_0.wav", "broad air transition"]);
space("whoosh-cinematic", ["spaceEngine_003.ogg", "cinematic spacecraft pass-by"],
  ["laserLarge_003.ogg", "bright sci-fi pass"], ["doorOpen_002.ogg", "mechanized door opening sweep"]);
swish("whoosh-fast", ["swish-3.wav", "fast dry swish transition"], ["swish-5.wav", "quick passing accent"]);
space("whoosh-fast", ["doorOpen_001.ogg", "quick sci-fi door glide"], ["laserSmall_004.ogg", "fast synthetic pass"]);
kenney("whoosh-fast", ["minimize_009.ogg", "fast shrinking UI sweep"]);
swish("whoosh-soft", ["swish-4.wav", "light short sweep"], ["swish-7.wav", "soft pass with a longer tail"]);
rpg("whoosh-soft", "inventory", ["cloth.wav", "soft cloth movement"], ["cloth-heavy.wav", "muted fabric sweep"]);
oga("whoosh-soft", "wind-whoosh-loop", "SketchMan3", "recordings", ["wind-woosh-loop.ogg", "natural soft wind wash"]);

function designed(category, { duration, cutoff, rate, tone, seed }) {
  const sampleRate = 48000;
  const frames = Math.round(sampleRate * duration);
  const samples = new Int16Array(frames * 2);
  const rand = rng(seed);
  let left = 0, right = 0, phase = 0;
  const sweep = /whoosh|swish|swell|whip/.test(category);
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate, x = i / frames;
    const air = Math.sin(Math.PI * x);
    const rise = category === "swell" ? x ** 2 * Math.min(1, (1 - x) * 16) : air ** (category === "whip" ? 4 : 1.5);
    const decay = t % (1 / rate);
    const env = sweep ? rise : Math.exp(-decay * (category === "page-flip" ? 33 : 105)) * Math.min(1, decay * 900, (1 - x) * 15);
    const smooth = Math.exp(-2 * Math.PI * cutoff * (sweep ? 0.25 + 0.75 * air : 1) / sampleRate);
    left = smooth * left + (1 - smooth) * (rand() * 2 - 1);
    right = smooth * right + (1 - smooth) * (rand() * 2 - 1);
    phase += 2 * Math.PI * tone * (sweep ? 1 - x * 0.55 : 1 + decay * 2) / sampleRate;
    const body = tone ? Math.sin(phase) * (sweep ? 0.39 : 0.18) : 0;
    const pan = sweep ? x - 0.5 : 0;
    samples[i * 2] = Math.round(23000 * env * (left * (0.7 - pan * 0.4) + right * 0.17 + body));
    samples[i * 2 + 1] = Math.round(23000 * env * (right * (0.7 + pan * 0.4) + left * 0.17 + body));
  }
  return { samples, sampleRate, channels: 2 };
}

for (const [category, clips] of Object.entries({
  "page-flip": [[0.55, 1800, 7, 0, "soft book leaf"], [0.44, 2700, 9, 0, "paper riffle"], [0.68, 4200, 7.8, 0, "glossy magazine flutter"]],
  shutter: [[0.17, 3500, 14, 310, "two-stage mechanical shutter"], [0.11, 5100, 25, 490, "compact sharp shutter"], [0.28, 2250, 11, 199, "heavy vintage shutter sequence"]],
  swish: [[0.32, 3700, 1, 0, "bright short ribbon sweep"], [0.42, 2300, 1, 95, "low soft lateral sweep"]],
  swell: [[1.8, 3400, 1, 0, "rising airy swell"], [2.2, 1700, 1, 82, "low tense tonal swell"], [1.15, 5700, 1, 0, "short reverse-style bright swell"], [2.55, 950, 1, 95, "dark bass swell"], [1.4, 3000, 1, 140, "warm soft transition swell"]],
  tick: [[0.049, 3000, 1, 1850, "short bright clock tick"], [0.088, 1450, 1, 870, "muted low clock tick"]],
  typewriter: [[0.15, 3200, 11, 310, "single mechanical key and release"], [0.42, 3700, 12, 218, "fast typing burst"], [0.51, 4500, 10, 370, "light clack sequence"], [0.37, 2450, 13, 140, "heavy metal key burst"], [0.78, 3900, 8, 184, "slow deliberate mechanical typing"]],
  whip: [[0.17, 5900, 1, 0, "crisp whip snap"], [0.25, 4450, 1, 135, "heavy pitched whip"], [0.13, 7000, 1, 0, "tight air whip"]],
  "whoosh-cinematic": [[1.22, 1700, 1, 85, "heavy bass pass-by"], [1.66, 2100, 1, 130, "dark tonal sweep"], [1.09, 4200, 1, 148, "bright sci-fi sweep"], [2.06, 1300, 1, 68, "slow bass wake"], [1.46, 2800, 1, 105, "punchy midrange flyby"]],
  "whoosh-fast": [[0.24, 2900, 1, 0, "dry quick slide"], [0.345, 3200, 1, 139, "snappy tonal slide"], [0.39, 5100, 1, 0, "crisp wind rush"], [0.47, 1800, 1, 121, "short bass sweep"]],
  "whoosh-soft": [[0.59, 1500, 1, 0, "soft airy pass-by"], [0.67, 2700, 1, 0, "light silk sweep"], [0.91, 920, 1, 0, "gentle wind gust"], [0.53, 1120, 1, 0, "muted close sweep"], [0.79, 1920, 1, 0, "wide wind rush"]],
})) {
  for (const [index, [duration, cutoff, rate, tone, note]] of clips.entries()) {
    const seed = 137 + index * 29;
    const original = `${category}-${index + 1}.wav`, path = join(root, "designed", original);
    writeWav(path, designed(category, { duration, cutoff, rate, tone, seed }));
    records.push({ category, path, original, note,
      source: "onevideo:procedural-sfx", license: "MIT", attribution: "one-video contributors",
      generation: { method: "procedural", generator: "library/sfx-curation.mjs", seed, duration, cutoff, rate, tone } });
  }
}

const model = "cvssp/audioldm-s-full-v2";
const revision = "feeb3d14203495a4b6ac0893cbdedb2159b4819c";
for (const [category, original, note, prompt, seed] of [
  ["page-flip", "paper-ai.wav", "dry single paper turn, AI-generated", "Close up foley sound effect: a single quick dry paper page turns in a quiet studio, no speech, no music.", 821],
  ["typewriter", "type-ai.wav", "short antique mechanical typing, AI-generated", "Isolated foley: a short burst of an antique mechanical typewriter clacking with bright sharp single keystrokes in a quiet studio, no music.", 846],
  ["marker", "marker-felt-ai.wav", "felt marker drawing three deliberate strokes", "Isolated close-miked foley of a felt-tip marker drawing three quick strokes on thick paper, dry quiet studio, no voice, no music", 911],
  ["marker", "marker-board-ai.wav", "squeaky whiteboard marker stroke", "Close-miked squeaky dry-erase marker drawing one continuous short line on a glossy whiteboard, no other sounds", 912],
  ["page-flip", "paper-news-ai.wav", "thin newspaper leaf turns", "Single thin newspaper sheet is lifted, turned quickly, and settles with a crisp crinkle, isolated studio foley", 913],
  ["shutter", "shutter-slr-ai.wav", "film SLR mirror slap", "A mechanical film SLR camera fires one shot, sharp mirror slap and a short metallic release, isolated close-up foley, no music", 917],
  ["shutter", "shutter-motor-ai.wav", "motorized camera burst", "Quick three-shot motorized DSLR camera shutter burst with three sharp separate mechanical clicks, isolated studio foley", 918],
  ["shutter", "shutter-leaf-ai.wav", "mechanical shutter and spring release", "Two clear metallic mechanical camera shutter clicks and a spring release with a short tail, dry isolated close-up sound effect", 930],
  ["whip", "whip-rope-ai.wav", "rope crack with air lead-in", "A rope whip quickly slices through air and cracks sharply once; tight isolated whoosh then snap sound effect, no music", 920],
  ["whoosh-cinematic", "cinematic-granular-ai.wav", "granular metallic trailer pass-by", "A short science fiction transition sound, a gritty synth jet moving past at speed with a metallic resonant tail", 931],
  ["swell", "swell-tape-ai.wav", "reverse tape swell", "A short reverse tape swell building from muted hiss to a bright broad wash, isolated transition sound effect no speech", 922],
  ["crowd", "crowd-room-ai.wav", "indoor crowd hubbub", "Diffuse background murmur of a small indoor crowd with quiet indistinct chatter and no intelligible foreground speech, room tone, no music", 923],
  ["marker", "marker-card-ai.wav", "broad marker shading cardboard", "Close-up foley of a broad marker shading a small patch of cardboard, a rough dry back-and-forth scrape, no music", 932],
]) records.push({
  category, original, path: join(root, original), note,
  source: "onevideo:audioldm", license: "CC BY-NC-SA 4.0", commercial_ok: false,
  attribution: "one-video contributors; generated with AudioLDM by Haohe Liu et al. (converted and level-adjusted)",
  url: `https://huggingface.co/${model}/tree/${revision}`,
  generation: { method: "ai", model, revision, prompt, seed, date: "2026-12-03", steps: 18, duration: 2 },
});

retro("boom", "Explosions/Odd", ["sfx_exp_odd7.wav", "offbeat bitcrushed bass burst"]);
kenney("ding", ["glass_004.ogg", "light crystalline bell"]);
rpg("ding", "inventory", ["metal-small3.wav", "small pitched metal chime"]);
space("glitch", ["computerNoise_002.ogg", "flickering terminal static"]);
kenney("keyboard", ["switch_006.ogg", "weighted key clack"]);
kenney("marker", ["scroll_003.ogg", "pulsed scratch movement"], ["scroll_005.ogg", "short rough electronic stroke"]);
space("rocket", ["spaceEngineLow_003.ogg", "pulsing low engine thrust"]);
retro("success-sting", "General Sounds/Fanfares", ["sfx_sounds_fanfare3.wav", "ascending retro victory cadence"]);
kenney("tick", ["select_003.ogg", "small bright interface tick"], ["switch_001.ogg", "muted switch tick"]);

const next = {};
for (const entry of catalog.entries.filter((e) => e.kind === "sfx")) {
  next[entry.category] = Math.max(next[entry.category] ?? 0, Number(entry.id.split("-").at(-1)));
}
const added = records.filter((r) => !catalog.entries.some((e) => e.category === r.category && e.provenance?.source === r.source && e.provenance?.original?.split("/").at(-1) === r.original));
const addedIds = new Set();
for (const candidate of added) candidate.id = `${candidate.category}-${String(++next[candidate.category]).padStart(2, "0")}`;
const result = await importCandidates(added, {
  catalog,
  onEntry: ({ id, status, error }) => {
    if (status === "added") addedIds.add(id);
    else console.error(id, status, error ?? "");
  },
});
if (result.skipped || result.failed) throw new Error(`could not ingest ${result.skipped + result.failed} clips`);
catalog.entries = catalog.entries.map((e) => e.kind === "sfx" && (addedIds.has(e.id) || Array.isArray(e.tags)) ? tag(e) : e);
saveCatalog(catalog);
console.log(`Ingested ${result.added} clips; catalog has ${catalog.entries.filter((e) => e.kind === "sfx").length} SFX entries`);

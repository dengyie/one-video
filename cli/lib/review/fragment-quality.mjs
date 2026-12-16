import { UserError } from "../core/project.mjs";

const PROFILES = {
  "pure-code": { noveltyShare: 0.02, maxNoveltyGapSeconds: 2.5, maxStaticRatio: 0.55, minMusicVsVoiceLu: -20, maxMusicVsVoiceLu: -10 },
  "code-plus-footage": { noveltyShare: 0.06, maxNoveltyGapSeconds: 3.5, maxStaticRatio: 0.45, minMusicVsVoiceLu: -22, maxMusicVsVoiceLu: -11 },
};
const SAMPLING = { maxRetries: 2, sampleFps: 4, staticDelta: 1.2, noveltyDelta: 20 };
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const reject = (field) => { throw new UserError(`invalid fragment quality setting: ${field}`); };

function keys(value, allowed, label) {
  if (!object(value)) reject(label);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) reject(`${label}.${key}`);
}

function between(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max) reject(label);
}

export function fragmentQualityConfig(profile, config = {}, sceneIds = null) {
  if (!Object.hasOwn(PROFILES, profile)) throw new UserError("--profile must be pure-code or code-plus-footage");
  keys(config, [...Object.keys(SAMPLING), "profiles", "sceneProfiles"], "config");
  const { profiles = {}, sceneProfiles = {}, ...options } = config;
  keys(profiles, Object.keys(PROFILES), "profiles");
  keys(sceneProfiles, sceneIds ?? Object.keys(sceneProfiles ?? {}), "sceneProfiles");
  const settings = { ...SAMPLING, ...options };
  between(settings.maxRetries, 0, 3, "maxRetries");
  if (!Number.isInteger(settings.maxRetries)) reject("maxRetries");
  between(settings.sampleFps, 1, 12, "sampleFps");
  between(settings.staticDelta, 0.1, 255, "staticDelta");
  between(settings.noveltyDelta, 1, 255, "noveltyDelta");
  for (const [id, value] of Object.entries(sceneProfiles)) if (!Object.hasOwn(PROFILES, value)) reject(`sceneProfiles.${id}`);
  const limits = Object.fromEntries(Object.entries(PROFILES).map(([name, defaults]) => {
    const overrides = Object.hasOwn(profiles, name) ? profiles[name] : {};
    keys(overrides, Object.keys(defaults), `profiles.${name}`);
    const values = { ...defaults, ...overrides };
    between(values.noveltyShare, 0.001, 1, `${name}.noveltyShare`);
    between(values.maxNoveltyGapSeconds, 0.1, Number.MAX_SAFE_INTEGER, `${name}.maxNoveltyGapSeconds`);
    between(values.maxStaticRatio, 0, 1, `${name}.maxStaticRatio`);
    between(values.minMusicVsVoiceLu, -60, 0, `${name}.minMusicVsVoiceLu`);
    between(values.maxMusicVsVoiceLu, values.minMusicVsVoiceLu, 0, `${name}.maxMusicVsVoiceLu`);
    return [name, values];
  }));
  return { ...settings, profile, profiles: limits, sceneProfiles };
}

export function fragmentSampleFrames(scene, fps, sampleFps) {
  const start = scene.from + ((scene.transitionIn?.frames ?? 0) - (scene.transitionIn?.lead ?? 0));
  const end = scene.from + scene.durationInFrames - ((scene.transitionOut?.frames ?? 0) - (scene.transitionOut?.tail ?? 0));
  const step = Math.max(1, Math.round(fps / sampleFps));
  const frames = [];
  for (let frame = start; frame < end; frame += step) frames.push(frame);
  if (frames.length > 1 && frames.at(-1) !== end - 1) frames.push(end - 1);
  return { frames, end };
}

function compare(a, b, delta) {
  let sum = 0, changed = 0;
  for (let i = 0; i < a.length; i++) {
    const difference = Math.abs(a[i] - b[i]);
    sum += difference;
    if (difference >= delta) changed++;
  }
  return { mean: sum / a.length, share: changed / a.length };
}

const profileFor = (config, id) => Object.hasOwn(config.sceneProfiles, id) ? config.sceneProfiles[id] : config.profile;

export function fragmentVisualMetrics(samples, frames, end, fps, config, id) {
  if (samples.length < 2 || samples.length !== frames.length) {
    return { samples: samples.length, staticRatio: null, maxNoveltyGapSeconds: null, noveltyEvents: [] };
  }
  let anchor = 0, gap = 0, staticPairs = 0;
  const noveltyEvents = [];
  const { noveltyShare } = config.profiles[profileFor(config, id)];
  for (let i = 1; i < samples.length; i++) {
    if (compare(samples[i], samples[i - 1], config.noveltyDelta).mean < config.staticDelta) staticPairs++;
    if (compare(samples[i], samples[anchor], config.noveltyDelta).share >= noveltyShare) {
      gap = Math.max(gap, frames[i] - frames[anchor]);
      anchor = i;
      noveltyEvents.push(frames[i]);
    }
  }
  return { samples: samples.length, staticRatio: staticPairs / (samples.length - 1),
    maxNoveltyGapSeconds: Math.max(gap, end - frames[anchor]) / fps, noveltyEvents };
}

export function scoreFragment({ scene, visual, audio, expectVoice, expectMusic }, config) {
  const profile = profileFor(config, scene.id);
  const limits = config.profiles[profile];
  const musicVsVoiceLu = audio && audio.music !== null && audio.voice !== null
    ? audio.music - audio.voice : null;
  const checks = {};
  const max = (value, limit) => value === null ? "unavailable" : value <= limit ? "pass" : "fail";
  checks.novelty = max(visual.maxNoveltyGapSeconds, limits.maxNoveltyGapSeconds);
  checks.static = max(visual.staticRatio, limits.maxStaticRatio);
  checks.voice = !expectVoice ? "n/a" : !audio ? "unavailable" : audio.voice === null ? "fail" : "pass";
  checks.music = !expectMusic ? "n/a" : !audio ? "unavailable" : audio.music === null ? "fail" : "pass";
  checks.balance = !expectVoice || !expectMusic ? "n/a" : musicVsVoiceLu === null ? "unavailable"
    : musicVsVoiceLu < limits.minMusicVsVoiceLu || musicVsVoiceLu > limits.maxMusicVsVoiceLu ? "fail" : "pass";
  const counted = Object.values(checks).filter((status) => status === "pass" || status === "fail");
  return { id: scene.id, profile, from: scene.from, to: scene.from + scene.durationInFrames, visual,
    audio: { voice: null, music: null, sfx: null, ...audio, musicVsVoiceLu }, checks,
    score: counted.length ? Math.round(counted.filter((status) => status === "pass").length / counted.length * 100) : null,
    verdict: counted.includes("fail") ? "low" : Object.values(checks).includes("unavailable") ? "incomplete" : "pass" };
}

export function noQualityRegression(before, after) {
  return Object.entries(before.checks).every(([name, status]) =>
    (status !== "pass" || after.checks[name] === "pass") &&
    (status !== "fail" || ["pass", "fail"].includes(after.checks[name])) &&
    (status !== "unavailable" || after.checks[name] !== "fail"));
}

export function retryPasses(before, after) {
  return noQualityRegression(before, after)
    && Object.entries(before.checks).some(([name, status]) => status === "fail" && after.checks[name] === "pass");
}

export function fragmentRedo(scene, music, direction, result, settings, attempt) {
  const actions = {};
  const { checks, profile, audio } = result;
  if ((checks.static === "fail" || checks.novelty === "fail") && !scene.shots?.length &&
      !scene.overlays?.length && !scene.actors && !scene.props?.camera?.length && !scene.props?.path?.length) {
    if (profile === "pure-code" && scene.type === "kinetic" && scene.layers &&
        (scene.layers.content?.depth ?? 1) > 0 && (scene.camera?.move === "static" ||
        (scene.camera?.move === "drift" && scene.camera.amount <= 0.35))) {
      actions.camera = { move: "pan-right", amount: attempt === 1 ? 1.5 : 3 };
    } else if (["media", "footage", "canvas"].includes(scene.type) && scene.camera?.move === "static") {
      actions.camera = { move: "push", amount: attempt === 1 ? 0.75 : 1.5 };
    }
  }
  if (checks.balance === "fail" && music && direction?.music.some(({ gain }) => gain > 0)) {
    const { minMusicVsVoiceLu, maxMusicVsVoiceLu } = settings.profiles[profile];
    const goal = (minMusicVsVoiceLu + maxMusicVsVoiceLu) / 2;
    const maxDb = attempt === 1 ? 12 : 24;
    const headroom = Math.max(0, -20 * Math.log10(Math.max(music.volume, music.duckTo)));
    const db = Math.max(-maxDb, Math.min(maxDb, headroom, goal - audio.musicVsVoiceLu));
    if (db) actions.musicDb = db;
  }
  return actions;
}

export function applyFragmentRedos(timeline, actions) {
  const scenes = timeline.scenes.map((scene) => actions.get(scene.id)?.camera
    ? { ...scene, camera: actions.get(scene.id).camera } : scene);
  const scale = (id) => 10 ** ((actions.get(id)?.musicDb ?? 0) / 20);
  const direction = timeline.soundDirection;
  if (!direction || !timeline.music || ![...actions.values()].some(({ musicDb }) => musicDb)) return { ...timeline, scenes };
  const max = Math.max(1, ...direction.scenes.map(({ sceneId }) => scale(sceneId)));
  return { ...timeline, scenes, music: { ...timeline.music, volume: timeline.music.volume * max, duckTo: timeline.music.duckTo * max },
    soundDirection: { ...direction, scenes: direction.scenes.map((scene) => ({
      ...scene, music: scene.music.map((window) => ({ ...window, gain: window.gain * (scale(scene.sceneId) / max) })),
    })) } };
}

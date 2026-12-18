// Sound design: transition, overlay and motion sounds, and their library variants.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SFX, synthSfx } from "../audio/synth.mjs";
import { encodeWav, parseWav } from "../audio/wav.mjs";
import { log, readJson, UserError, warn, writeJson } from "../core/project.mjs";
import { categories, entryAvailable, entryPath, loadCatalog, resolveSfx, sha256 } from "../library/catalog.mjs";
import { resolveAt } from "./cues.mjs";
import { dataMotionEvents } from "./events.mjs";
import { fragmentDef } from "./fragments.mjs";
import { clampT, r3 } from "./util.mjs";

// config.sfx.transition: one sound for every boundary, or a map by transition type ("*" = rest).
// sfx.transition: "auto" maps each transition type to a library category that fits its motion.
export const AUTO_TRANSITION_SFX = { "*": "whoosh-soft", fade: null, dip: null, slide: "whoosh-soft", push: "whoosh-fast", wipe: "swish", whip: "whip", zoom: "whoosh-cinematic", punch: "impact", iris: "swish", clock: "swish", through: "whoosh-cinematic" };
export const directedSfxConfig = ({ sfx, soundDirection }) =>
  sfx ?? (soundDirection === true ? { transition: "auto", overlays: "auto", motion: "auto" } : undefined);

// Sound name → public/ path: "synth:tick" (force the procedural sound) becomes sfx/synth-tick.wav.
export const sfxFile = (name) => `sfx/${name.replace(/[^a-z0-9-]/gi, "-")}.wav`;

export function resolveSfxSettings(config) {
  const sfx = directedSfxConfig(config);
  return config.style === "playful-collage"
    ? { sfx: { motion: "auto", ...sfx }, automaticLimit: 4 }
    : { sfx, automaticLimit: Infinity };
}

export function transitionSfx(cfg, type) {
  if (!cfg || type === "cut") return null;
  if (cfg === "auto") cfg = AUTO_TRANSITION_SFX;
  if (typeof cfg === "string") return cfg;
  return cfg[type] !== undefined ? cfg[type] : cfg["*"] ?? null;
}

// Overlay sounds: an overlay's `sfx` names one, "auto" picks by type, null mutes; with
// config.sfx.overlays = "auto" every overlay without its own `sfx` gets the auto sound.
export const OVERLAY_SFX = { word: "ui-pop", icon: "ui-pop", burst: "ui-pop", confetti: "success-sting", arrow: "swish", mark: "marker", callout: "click", stamp: "impact", "lower-third": "whoosh-soft", spotlight: "swell", flash: "boom", image: "ui-pop", sticker: "ui-pop", lottie: "ui-pop", hud: "ui-pop" };
export function overlaySound(ov, cfg) {
  const s = ov.sfx === undefined ? (cfg?.overlays === "auto" ? "auto" : null) : ov.sfx;
  if (!s) return null;
  const name = typeof s === "object" ? s.sound : s;
  return { sound: name === "auto" ? OVERLAY_SFX[ov.type] ?? null : name, volume: typeof s === "object" ? s.volume : undefined };
}

// config.sfx.motion = "auto": the picture's own moves make sound. A canvas flight whooshes (a long
// one cinematically), a hard cut or a slammed word lands with an impact, a push-in breathes a soft
// whoosh, footage ramping back up to speed rushes. Each role's variants rotate through the library.
export const MOTION_SFX = { fly: "whoosh-soft", flyLong: "whoosh-cinematic", cut: "impact", push: "whoosh-soft", slam: "impact", ramp: "whoosh-cinematic", tap: "click", expand: "whoosh-soft", page: "swish", still: "tick", chart: "tick", counter: "ui-pop" };
export const MOTION_GAIN = { fly: 0.8, flyLong: 0.9, cut: 0.5, push: 0.45, slam: 0.7, ramp: 0.85, tap: 0.7, expand: 0.55, page: 0.5, still: 0.35, chart: 0.55, counter: 0.55 };
const isDataMotion = (role) => role === "chart" || role === "counter";
export const slamWord = (ov) => ov.type === "word" && (ov.style ?? "slam") === "slam";

// Motion events of a compiled scene, in absolute seconds.
export function motionCues(sc, theme, excludedOverlays) {
  const out = [];
  const at = (t, role) => out.push({ role, at: r3(sc.start + Math.max(0, t)) });
  const fragment = fragmentDef(sc.type);
  if (fragment) for (const { t } of sc.props[fragment.group] ?? []) if (Number.isFinite(t)) at(t, fragment.motion);
  if (sc.type === "media" && sc.props.collage) at(0, "push");
  // Stop 0 frames the opening (and an inherited canvas's join), so it makes no sound.
  if (sc.type === "canvas") for (const [i, st] of (sc.props.path ?? []).entries()) {
    if (i === 0 || !((st.t ?? 0) > 0)) continue;
    if (st.cut) at(st.t, "cut"); else at(st.t - 0.05, (st.fly ?? 0.9) >= 1.3 ? "flyLong" : "fly");
  }
  for (const [i, sh] of (sc.shots ?? []).entries()) {
    if (i === 0 || sh.t <= 0) continue;
    if (sh.cut) at(sh.t, "cut");
    else if (Math.abs(sh.zoom - sc.shots[i - 1].zoom) >= 0.12) at(sh.t, "push");
  }
  for (const ov of sc.overlays ?? []) if (slamWord(ov) && !excludedOverlays?.has(ov)) at(ov.t, "slam");
  // A device taps, opens cards and turns pages; a match cut ticks on every still.
  if (sc.type === "device") for (const st of sc.props.steps ?? []) {
    if (st.tap) at(st.t, "tap");
    if (st.expand) at(st.t + (st.tap ? 0.25 : 0), "expand");
    else if (st.screen !== undefined && !st.tap) at(st.t, "page");
  }
  if (sc.type === "match-cut") for (const [i, it] of (sc.props.items ?? []).entries()) if (i) at(it.t, "still");
  if (sc.type === "footage") {
    let speed = 1;
    for (const r of sc.props.ramp ?? []) { if (speed < 1 && r.speed > 1.3) at((r.t ?? 0) - 0.15, "ramp"); speed = r.speed; }
    // The inserted UI turning a page or scrolling.
    for (const st of sc.props.screen?.steps ?? []) at(st.t, "page");
  }
  for (const { t, role } of dataMotionEvents({ ...sc, theme: sc.theme ?? theme })) {
    if (t >= 0 && t < sc.duration) at(t, role);
  }
  return out.sort((a, b) => a.at - b.at);
}

// The library variants of a sound category present on this host, else the category itself.
export function sfxVariants(cat, catalog) {
  const action = cat === "tick" ? "mark-time" : cat === "ui-pop" ? "appear" : null;
  const entries = catalog.entries.filter((e) => (e.kind ?? "sfx") === "sfx" && e.category === cat && entryAvailable(e));
  const tagged = action ? entries.filter((e) => e.tags?.action?.includes(action)) : [];
  const ids = (tagged.length ? tagged : entries).map((e) => e.id).sort();
  return ids.length ? ids : [cat];
}

const lockPath = (root) => join(root, "plan", "sfx-lock.json");
const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);
const isSound = (v) => typeof v === "string" && /^(?:synth:)?[a-z0-9][a-z0-9-]*$/.test(v);
const isHash = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

function readSfxLock(root) {
  const file = lockPath(root);
  const lock = readJson(file, { version: 1, sounds: {}, motion: {} });
  if (lock?.version !== 1 || !isObject(lock.sounds) || !isObject(lock.motion)
    || !Object.entries(lock.sounds).every(([name, v]) => isSound(name) && isSound(v?.id)
      && isHash(v?.sha256) && ["catalog", "synth", "local"].includes(v?.kind))
    || (Object.hasOwn(lock, "categoryCopies") && (!isObject(lock.categoryCopies)
      || !Object.entries(lock.categoryCopies).every(([name, sha]) => isSound(name) && isHash(sha))))
    || !Object.entries(lock.motion).every(([cat, ids]) => isSound(cat) && Array.isArray(ids) && ids.length && ids.every(isSound))) {
    throw new UserError(`invalid SFX lockfile: ${file}`);
  }
  return lock;
}

const sceneSounds = (scene) => scene.sfx ?? [];
const matchesSfxName = (entry, name) => (entry.kind ?? "sfx") === "sfx" && (entry.id === name || entry.category === name);

function attributionText(entry) {
  const { attribution, license, url } = entry.provenance;
  const cc = /^(CC[- ]BY(?:[- ]NC)?(?:[- ]SA)?)(?:\s+|-)(\d+(?:\.\d+)*)$/i.exec(license);
  if (!cc || !attribution) return null;
  const licenseUrl = `https://creativecommons.org/licenses/${cc[1].slice(3).replaceAll(" ", "-").toLowerCase()}/${cc[2]}/`;
  return [entry.id, attribution, url, `${license} ${licenseUrl}`].filter(Boolean).join(" · ");
}

export function createSfxCuePlan(config, fps, { automaticLimit = Infinity } = {}) {
  const cfg = { transition: null, volume: 0.5, ...config };
  const cues = [];
  const ownership = new WeakMap();
  const excludedOverlays = new WeakSet();
  const add = (sound, at, volume, extra) => cues.push({ sound, src: sfxFile(sound), at, volume, ...extra });
  return {
    excludeOverlayMotion(overlay) { excludedOverlays.add(overlay); },
    scene(sb, lines, duration, start, errors) {
      for (const fx of sceneSounds(sb)) {
        const res = resolveAt(fx.at ?? 0, lines, duration);
        if (res.error) { errors.push(`scene "${sb.id}" sfx "${fx.sound}": ${res.error}`); continue; }
        add(fx.sound, r3(start + clampT(res.t, duration)), fx.volume ?? cfg.volume);
        ownership.set(cues.at(-1), { sceneId: sb.id, authored: true });
      }
    },
    overlay(ov, start, t, sceneId) {
      if (cfg.motion === "auto" && slamWord(ov) && ov.sfx === undefined) return;
      const snd = overlaySound(ov, cfg);
      if (snd?.sound) {
        add(snd.sound, r3(start + t), snd.volume ?? cfg.volume);
        ownership.set(cues.at(-1), { sceneId, authored: ov.sfx !== undefined && ov.sfx !== "auto" && ov.sfx?.sound !== "auto" });
      }
    },
    boundary(b, from, sceneId) {
      const sound = b.sfx !== undefined ? b.sfx : transitionSfx(cfg.transition, b.type);
      if (sound) {
        const at = b.atCut ? from / fps : Math.max(0, (from - b.lead) / fps - 0.06);
        add(sound, r3(at), cfg.volume * 0.7);
        ownership.set(cues.at(-1), { sceneId, authored: b.sfx !== undefined, boundary: true, bridgeSound: b.bridgeSound });
      }
    },
    boundaryAccent(b) {
      const transition = config?.transition;
      const muted = transition === null || (transition && typeof transition === "object" &&
        (Object.hasOwn(transition, b.type) ? transition[b.type] : transition["*"]) === null);
      const sound = b.sfx !== undefined ? b.sfx : muted ? null : transitionSfx(cfg.transition, b.type) ?? undefined;
      return { ...(sound !== undefined && { sound }), ...(b.bridgeSound && { bridgeSound: true }), volume: r3(cfg.volume * 0.7) };
    },
    resolve(scenes, { root, errors, catalog, soundDirection, accents = [], theme }) {
      const direction = soundDirection && directedSfx(soundDirection, fps);
      const accentFrames = new Set(accents.filter(({ sound }) => sound !== null).map(({ frame }) => frame));
      const separate = (c) => ownership.get(c).authored || !accentFrames.has(Math.round(c.at * fps));
      const eligible = cues.filter((c) => separate(c) && (!direction || ownership.get(c).authored && direction.apply(c, ownership.get(c))));
      const recordings = new Map();
      const recording = ({ src }) => {
        if (!recordings.has(src)) {
          const file = root && join(root, "public", src);
          recordings.set(src, file && existsSync(file) ? sha256(file) : src);
        }
        return recordings.get(src);
      };
      const hasRecordingAt = (cues, cue, frame) => cues.some((c) =>
        c.volume && Math.round(c.at * fps) === frame && recording(c) === recording(cue));
      const nonBridge = eligible.some((c) => ownership.get(c).bridgeSound)
        ? eligible.filter((c) => !ownership.get(c).bridgeSound) : [];
      const scheduled = eligible.filter((cue) => !ownership.get(cue).bridgeSound ||
        !hasRecordingAt(nonBridge, cue, Math.round(cue.at * fps)));
      const occupied = new Set(scheduled.map(({ at }) => Math.round(at * fps)));
      for (const { frame, kind, sceneId, sound = kind === "cut" ? "whoosh-soft" : kind === "reveal" ? "impact" : "swish",
        volume = r3(cfg.volume * 0.65), bridgeSound } of accents) {
        if (!sound || !volume || (occupied.has(frame) && !bridgeSound)) continue;
        const cue = { at: r3(frame / fps), volume, sound, src: sfxFile(sound) };
        if (bridgeSound && occupied.has(frame) && hasRecordingAt(scheduled, cue, frame)) continue;
        if (direction && !direction.apply(cue, { sceneId, authored: true })) continue;
        occupied.add(frame);
        scheduled.push(cue);
      }
      if (direction) for (const cue of cues) {
        const owner = ownership.get(cue);
        if (separate(cue) && !owner.authored && !scheduled.some((s) => Math.abs(s.at - cue.at) < 0.2) && direction.apply(cue, owner)) scheduled.push(cue);
      }
      const lock = root && (scheduled.length || cfg.motion === "auto") ? readSfxLock(root) : null;
      if (cfg.motion === "auto") {
        catalog ??= loadCatalog();
        const locked = lock?.motion ?? {};
        const turn = {}, variants = {}, counts = new Map(), dataCounts = new Map();
        let last = -Infinity;
        for (const c of scenes.flatMap((sc) => motionCues(sc, theme, excludedOverlays).map((c) => ({ ...c, sceneId: sc.id })))) {
          if (c.at - last < 0.25 || scheduled.some((s) => Math.abs(s.at - c.at) < 0.2)) continue;
          const dataCount = isDataMotion(c.role) ? dataCounts.get(c.sceneId) ?? 0 : null;
          if (dataCount >= 2) continue;
          const cue = { at: c.at, volume: r3(cfg.volume * MOTION_GAIN[c.role]) };
          const cat = MOTION_SFX[c.role];
          const v = (variants[cat] ??= Object.hasOwn(locked, cat) ? locked[cat] : sfxVariants(cat, catalog));
          let sound;
          let next = turn[cat] ?? -1;
          for (let i = 0; i < v.length; i++) {
            const candidate = v[++next % v.length];
            if ((counts.get(candidate) ?? 0) >= automaticLimit) continue;
            sound = candidate;
            break;
          }
          if (!sound || !cue.volume || (direction && !direction.apply(cue, c))) continue;
          if (dataCount !== null) dataCounts.set(c.sceneId, dataCount + 1);
          turn[cat] = next;
          counts.set(sound, (counts.get(sound) ?? 0) + 1);
          scheduled.push({ sound, src: sfxFile(sound), ...cue, motion: c.role });
          last = c.at;
        }
      }
      scheduled.sort((a, b) => a.at - b.at);
      const lengths = new Map();
      const credits = new Map();
      const missing = new Set();
      if (root && scheduled.some(({ volume }) => volume !== 0)) catalog ??= loadCatalog();
      const credited = new Map();
      for (const entry of catalog?.entries ?? []) {
        const credit = (entry.kind ?? "sfx") === "sfx" && entry.provenance && attributionText(entry);
        if (credit) credited.set(entry.sha256, credit);
      }
      if (root) for (const cue of scheduled) {
        if (lock && Object.hasOwn(lock.sounds, cue.sound)) cue.resolvedSound = lock.sounds[cue.sound].id;
        if (!lengths.has(cue.src)) {
          const file = join(root, "public", cue.src);
          let duration = null;
          if (!existsSync(file)) missing.add(cue.src);
          else {
            try {
              const bytes = readFileSync(file);
              if (credited.size) {
                const credit = credited.get(createHash("sha256").update(bytes).digest("hex"));
                if (credit) credits.set(cue.src, credit);
              }
              duration = r3(parseWav(bytes).duration);
            } catch { /* Unknown length keeps the player default. */ }
          }
          lengths.set(cue.src, duration);
        }
        if (lengths.get(cue.src)) cue.duration = lengths.get(cue.src);
        if (cue.volume !== 0 && credits.has(cue.src)) cue.credit = credits.get(cue.src);
      }
      const names = new Set();
      for (const cue of scheduled) if (missing.has(cue.src) && !names.has(cue.sound)) {
        names.add(cue.sound);
        errors.push(`sfx "${cue.sound}" missing: public/${cue.src}; run: onevideo sfx`);
      }
      return scheduled;
    },
  };
}

function directedSfx({ scenes }, fps) {
  const byId = new Map(scenes.map((s) => [s.sceneId, s]));
  const remaining = new Map(scenes.map((s) => [s.sceneId, s.sfx.maxAutomatic]));
  const windows = scenes.flatMap((s) => s.sfx.windows);
  const silence = windows.filter((w) => w.mode === "silent");
  return {
    apply(cue, { sceneId, authored, boundary, role }) {
      const logical = byId.get(sceneId);
      const frame = Math.max(0, Math.round(cue.at * fps));
      if (!logical || (!boundary && (frame < logical.fromFrame || frame >= logical.toFrame))) return false;
      const window = windows.find((w) => w.fromFrame <= frame && frame < w.toFrame);
      if (!window || window.mode === "silent" || (boundary && logical.sfx.windows[0]?.mode === "silent")) return false;
      if (isDataMotion(role)) {
        if (logical.reason === "landing") return false;
      } else if (!authored) {
        const budget = remaining.get(sceneId);
        if (!budget || !cue.volume || Math.abs(frame - logical.anchor.frame) > Math.round(fps * 0.65)) return false;
        remaining.set(sceneId, budget - 1);
      }
      if (window.mode === "duck") cue.volume = r3(cue.volume * window.gain);
      const nextSilence = silence.find((w) => w.fromFrame > frame);
      if (nextSilence) cue.endFrame = nextSilence.fromFrame;
      return true;
    },
  };
}

const SYNTH_NEAREST = [[/whoosh|swish|whip|page/, "whoosh"], [/impact|boom|rocket|glitch|error/, "impact"], [/riser|swell/, "riser"], [/pop|click|shutter|marker|cash/, "pop"], [/ding|sting|success|crowd/, "chime"], [/tick|type|keyboard/, "tick"]];

function* sfxInventory(cfg, storyboard, catalog, motion) {
  const tr = cfg?.transition;
  const transitions = tr === "auto" ? Object.values(AUTO_TRANSITION_SFX) : typeof tr === "string" ? [tr] : Object.values(tr ?? {});
  for (const name of transitions) if (name) yield name;
  for (const sb of storyboard?.scenes ?? []) {
    for (const fx of sceneSounds(sb)) yield fx.sound;
    for (const t of [sb.enter, sb.exit]) if (t?.sfx) yield t.sfx;
    for (const ov of sb.overlays ?? []) {
      const snd = overlaySound(ov, cfg);
      if (snd?.sound) yield snd.sound;
    }
  }
  if (cfg?.motion === "auto") for (const cat of new Set(Object.values(MOTION_SFX))) {
    // Warming the project does not require the unused entries in a locked rotation.
    yield* Object.hasOwn(motion, cat) ? motion[cat].filter((id) => !catalog.entries.some((e) => e.id === id && !entryAvailable(e))) : sfxVariants(cat, catalog);
  }
}

export function prepareSfx(project, { names: extra, force, reserve = false, allowLocal = false }, { plan, timeline }) {
  const names = new Set(typeof extra === "string" ? extra.split(",").map((s) => s.trim()).filter(Boolean) : []);
  const catalog = loadCatalog();
  const sounds = catalog.entries.filter((e) => (e.kind ?? "sfx") === "sfx");
  const byId = new Map(sounds.map((entry) => [entry.id, entry]));
  const cats = categories(catalog);
  const lock = readSfxLock(project.root);
  const before = JSON.stringify(lock);
  // Legacy callers warm variants for later cuts; early calls can prepare before any timings exist.
  if ((reserve && !timeline?.soundDirection) || !timeline) {
    const { sfx } = resolveSfxSettings(project.config);
    for (const name of sfxInventory(sfx, plan.storyboard, catalog, lock.motion)) names.add(name);
    for (const { bridgeOut } of plan.fragments ?? []) if (bridgeOut?.sfx) names.add(bridgeOut.sfx);
  }
  const scheduled = new Set((timeline?.sfx ?? []).map((cue) => cue.sound));
  for (const name of scheduled) names.add(name);
  for (const cue of timeline?.sfx ?? []) if (cue.motion) {
    const cat = MOTION_SFX[cue.motion];
    if (!Object.hasOwn(lock.motion, cat)) lock.motion[cat] = sfxVariants(cat, catalog);
  }
  const used = [];
  for (const name of names) {
    if (!isSound(name)) throw new UserError(`invalid SFX name "${name}"`);
    const file = project.p("public", sfxFile(name));
    const locked = Object.hasOwn(lock.sounds, name) ? lock.sounds[name] : null;
    const category = cats.includes(name);
    const copiedHash = lock.categoryCopies && Object.hasOwn(lock.categoryCopies, name) ? lock.categoryCopies[name] : null;
    const pin = (kind, id, sha) => {
      if (locked && (locked.kind !== kind || locked.id !== id || locked.sha256 !== sha)) {
        throw new UserError(`SFX "${name}" no longer matches ${locked.id} in plan/sfx-lock.json (expected ${locked.sha256}, found ${sha})`);
      }
      if (scheduled.has(name)) lock.sounds[name] = { kind, id, sha256: sha };
      if (kind === "local" && copiedHash) delete lock.categoryCopies[name];
    };
    const remember = (sha, wrote) => {
      if (category && (wrote || scheduled.has(name))) (lock.categoryCopies ??= {})[name] = sha;
    };
    if (locked?.kind === "local") {
      if (!existsSync(file)) throw new UserError(`locked local SFX "${name}" is missing: ${file}`);
      pin("local", name, sha256(file));
      continue;
    }
    const synthName = name.startsWith("synth:") ? name.slice(6) : null;
    const existingHash = !locked && !force && existsSync(file) ? sha256(file) : null;
    const unmanagedHash = existingHash && existingHash !== copiedHash ? existingHash : null;
    const installed = category && unmanagedHash && sounds.find((e) =>
      e.category === name && e.sha256 === unmanagedHash && entryAvailable(e));
    const exact = locked?.kind === "catalog" ? byId.get(locked.id) : !locked && (installed || byId.get(name));
    if (unmanagedHash && (exact || category) && exact?.sha256 !== unmanagedHash) {
      pin("local", name, unmanagedHash);
      continue;
    }
    if (locked?.kind === "catalog" || exact) {
      const id = locked?.id ?? exact.id;
      if (!exact) throw new UserError(`locked SFX "${id}" is not in the library`);
      if (locked && exact.sha256 !== locked.sha256 && existsSync(file) && sha256(file) === locked.sha256) {
        remember(locked.sha256, false);
        used.push(`${name}→${id}`);
        continue;
      }
      if (!entryAvailable(exact)) throw new UserError(`SFX "${id}" ${exact.store === "ext" ? "external file" : "library file"} is missing: ${entryPath(exact)}`);
    }
    const lib = exact ? { entry: exact } : locked || synthName ? null : resolveSfx(name, catalog);
    if (lib) {
      if (lib.fallback) warn(`sfx "${name}": default ${catalog.defaults[name]} is not on this host; using ${lib.entry.id}`);
      const source = entryPath(lib.entry);
      const sha = sha256(source);
      pin("catalog", lib.entry.id, sha);
      if (sha !== lib.entry.sha256) throw new UserError(`SFX "${lib.entry.id}" does not match its catalog hash: ${source}`);
      const wrote = force || !existsSync(file) || sha256(file) !== sha;
      if (wrote) {
        mkdirSync(dirname(file), { recursive: true });
        copyFileSync(source, file);
      }
      remember(sha, wrote);
      used.push(`${name}→${lib.entry.id}`);
      continue;
    }
    const near = !synthName && !SFX[name] && category ? SYNTH_NEAREST.find(([re]) => re.test(name))?.[1] : null;
    const proc = locked?.kind === "synth" ? locked.id.slice(6) : synthName ?? near ?? name;
    if (!Object.hasOwn(SFX, proc)) {
      if (allowLocal && !locked && existsSync(file)) {
        pin("local", name, sha256(file));
        continue;
      }
      throw new UserError(`unknown sfx "${name}": not in the library (${cats.join(", ") || "empty; run: onevideo lib import"}) nor procedural (${Object.keys(SFX).join(", ")})`);
    }
    const wav = encodeWav(synthSfx(proc));
    const sha = createHash("sha256").update(wav).digest("hex");
    if (unmanagedHash && unmanagedHash !== sha) {
      pin("local", name, unmanagedHash);
      continue;
    }
    if (near && !locked) warn(`sfx "${name}": no library file on this host; using procedural ${near}`);
    pin("synth", `synth:${proc}`, sha);
    const wrote = force || !existsSync(file) || sha256(file) !== sha;
    if (wrote) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, wav);
    }
    remember(sha, wrote);
    used.push(`${name}→synth`);
  }
  if (JSON.stringify(lock) !== before) writeJson(lockPath(project.root), lock);
  if (used.length) log(`sfx: ${used.join(", ")} → public/sfx/`);
}

export function recordSfxTrack(timeline, catalog, fallbacks, track) {
  const { fps } = timeline;
  return track("sfx", (timeline.sfx ?? []).map((cue, i) => {
    const start = Math.max(0, Math.round(cue.at * fps));
    return { src: cue.src, id: `sfx:${i + 1}`, requestedSound: cue.sound, start,
      end: Math.min(cue.endFrame ?? Infinity, start + Math.round((cue.duration ?? 3) * fps) + 2),
      gain: cue.volume, ...(cue.motion && { cue: cue.motion }) };
  }), (asset, { requestedSound }) => {
    const entry = asset.sha256 && catalog.entries.find((e) => matchesSfxName(e, requestedSound) && e.sha256 === asset.sha256);
    if (!entry) return { provenance: { kind: "unknown" } };
    const expected = catalog.defaults[requestedSound];
    if (expected && expected !== entry.id && requestedSound !== entry.id) {
      fallbacks.push({ role: "sfx", requested: expected, actual: entry.id, reason: "non-default-catalog-match", scope: "asset" });
    }
    const { license, attribution, author } = entry.provenance ?? {};
    return { provenance: { kind: "catalog-match", catalogId: entry.id },
      ...(license && { license }), ...((attribution ?? author) && { credit: attribution ?? author }) };
  });
}

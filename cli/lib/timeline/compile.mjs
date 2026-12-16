// Timeline compiler: script + storyboard + measured timings → plan/timeline.json.
// The Remotion template reads only this file, so every timing decision lives here. The passes it
// runs live in the timeline, caption, audio, and asset domains.
import { existsSync } from "node:fs";
import { unmutedVideoRefs } from "../core/asset-references.mjs";
import { join } from "node:path";
import { readJson, styleDef } from "../core/project.mjs";
import { collectIcons, resolveIcon } from "../library/icons.mjs";
import { resolveCountry } from "../library/geo.mjs";
import { entryPath, isMonoDark, loadCatalog, resolveEntry, tintLottie } from "../library/catalog.mjs";
import { preparedCatalogMusic, selectedMusicEntry, selectedSectionMusicEntry } from "../library/music.mjs";
import { resolveNarration } from "../audio/narration.mjs";
import { collectAssetRefs, compileSceneVisuals, opaqueSceneContent } from "../assets/compile.mjs";
import { effectiveMusicConfig, preparedLocalSection, resolveMusic } from "../audio/music.mjs";
import { resolveSectionMusic } from "../audio/section-music.mjs";
import { STORY_BPM } from "../audio/story.mjs";
import { sectionMusicConfig } from "../core/fragment-inputs.mjs";
import { compileSoundDirection } from "../audio/direction.mjs";
import { depthAt, dodgeX, hexLuminance, scrimForLuminance, subjectFocus, wordBackgroundLuminance, wordBox } from "../vision/subject.mjs";
import { compileCaptions, sceneCaptions } from "../captions/compile.mjs";
import { sceneLines } from "../captions/lines.mjs";
import { resolveAt } from "./cues.mjs";
import { narrationEntries } from "./narration-entries.mjs";
import { CAMERA_DEFAULT, boundaryTransition, designFragmentBridge, normTransition } from "./transitions.mjs";
import { createSfxCuePlan, overlaySound, resolveSfxSettings, slamWord, transitionSfx } from "./sfx.mjs";
import { alignFragmentBoundaries, alignSceneBoundaries, beatFrame, localBeatLength, MAX_BAR_SECONDS } from "./rhythm.mjs";
import { compileShots, hardCuts, laidOut, rampShots, stillShots } from "./shots.mjs";
import { compileShotSourceTrack } from "../assets/shot-sources.mjs";
import { MAX_STILL, OVERLAY_EFFECTS, screenEvents } from "./events.mjs";
import { anchorNames } from "./anchors.mjs";
import { inheritCanvasItems, resolveDeviceRects, resolvePropTimes, settledElement } from "./props.mjs";
import { compileActors } from "./actors.mjs";
import { compileLayers } from "./layers.mjs";
import { compileFragment, fragmentDef } from "./fragments.mjs";
import { resolveTableauRefs } from "./tableau.mjs";
import { isAutoSources, libraryCredit, OffscreenSourcesError, sourceList } from "./credits.mjs";
import { clampT, r3 } from "./util.mjs";
import { cameraPoseAt } from "../../../shared/tableau.mjs";
import { clearBilingualLowerThirds, hardCaptionBox } from "../../../shared/safe-layout.mjs";
import { hardCaptionVisible, sourceCaptionVisible, translationCaptionVisible } from "../../../shared/caption-timing.mjs";
import { INTENT_TRANSITION } from "../../../shared/transition.mjs";

export const DIMENSIONS = { "16:9": [1920, 1080], "9:16": [1080, 1920], "1:1": [1080, 1080], "4:5": [1080, 1350] };
export const DEFAULT_HOLD = 0.5;
export const SILENT_SCENE_DEFAULT = 4;

const normCamera = (c) => (c == null ? null : typeof c === "string" ? { move: c } : c);

const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

// The channel mark. A string is the text of the default badge; an object adds a line under it
// (`sub`), a mark (`logo`: an asset id, or `icon`: Lucide name; without either the badge shows the
// text's first letter), a corner and `style: "text"` for the old plain line.
export const WATERMARK_POSITIONS = ["top-right", "top-left", "bottom-right", "bottom-left"];
export function compileWatermark(wm, { assetById, usedAssets, icons, errors, root }) {
  if (wm == null || wm === "" || wm === false) return null;
  const w = typeof wm === "string" ? { text: wm } : { ...wm };
  if (!w.text && !w.logo) { errors.push(`watermark needs "text" or "logo"`); return null; }
  w.style ??= "badge";
  w.position ??= "top-right";
  if (!WATERMARK_POSITIONS.includes(w.position)) { errors.push(`watermark position "${w.position}" (use ${WATERMARK_POSITIONS.join(", ")})`); w.position = "top-right"; }
  if (w.logo) {
    const a = assetById.get(w.logo);
    if (!a) errors.push(`watermark references unknown asset "${w.logo}"`);
    else if (!a.file) errors.push(`asset "${w.logo}" not fetched yet; run: onevideo assets fetch`);
    else {
      if (root && !existsSync(join(root, "public", a.file))) errors.push(`asset "${w.logo}" file missing: public/${a.file}; run: onevideo assets fetch`);
      usedAssets[w.logo] ??= { src: a.file, kind: a.kind, credit: null };
    }
  }
  if (w.icon && !icons[w.icon]) {
    const icon = resolveIcon(w.icon);
    if (icon) icons[w.icon] = icon; else errors.push(`watermark uses unknown icon "${w.icon}" (Lucide name or flag:<iso2>)`);
  }
  return w;
}

export function compileTimeline({ config, authoredConfig = config, script, storyboard, timings, assets, research, root, musicCatalog, visualOnly = false, fragments = null, blueprint = null, fragmentTarget, selectedSources }) {
  const errors = [];
  const warnings = [];
  const offscreenCredits = config.pipeline === "code-footage";
  if (offscreenCredits) {
    const automatic = storyboard.scenes.find(isAutoSources);
    if (automatic) throw new OffscreenSourcesError(automatic.id);
  }
  const fps = config.fps ?? 30;
  const [width, height] = config.width && config.height ? [config.width, config.height] : DIMENSIONS[config.aspect ?? "16:9"] ?? DIMENSIONS["16:9"];
  const theme = mergeTheme(styleDef(config.style ?? "midnight-data"), config.theme);
  const fragmentList = Array.isArray(fragments) && fragments.length ? fragments : null;
  const fragmentByScene = new Map();
  const fragmentStartByScene = new Map();
  const fragmentNumberByScene = new Map();
  const bridgeBeforeScene = new Map();
  if (fragmentList) {
    fragmentList.forEach((frag, idx) => {
      for (const sid of frag.sceneIds ?? []) fragmentByScene.set(sid, frag);
      const firstId = frag.sceneIds?.[0];
      if (firstId) {
        fragmentStartByScene.set(firstId, frag);
        fragmentNumberByScene.set(firstId, idx + 1);
        if (idx > 0) bridgeBeforeScene.set(firstId, fragmentList[idx - 1].bridgeOut ?? {});
      }
    });
  }
  const scriptById = new Map(script.scenes.map((s) => [s.id, s]));
  const assetById = new Map((assets?.items ?? []).map((a) => [a.id, a]));
  const unmuted = fragments?.length ? unmutedVideoRefs(storyboard) : undefined;
  const usedAssets = {};
  const icons = {};
  const lottie = {};
  const libraryCredits = [];
  let catalog = null;
  const scenes = [];
  const narration = [];
  const chapters = [];
  const boundaries = [];
  const soundBoundaries = [];
  let consecutiveFades = 0;

  const { sfx: sfxConfig, automaticLimit } = resolveSfxSettings(config);
  const sfxPlan = createSfxCuePlan(sfxConfig, fps, { automaticLimit });
  const voiceTake = resolveNarration(timings, root);
  let totalFrames = 0;
  const cut = [];
  for (const sb of storyboard.scenes) {
    const sc = scriptById.get(sb.id);
    if (!sc) { errors.push(`storyboard scene "${sb.id}" has no script entry`); continue; }
    const tm = voiceTake.take(sb.id);
    if (!tm && sceneLines(sc, config).length) { errors.push(`scene "${sb.id}" has narration but no audio; run: onevideo tts`); continue; }
    const lines = tm?.lines ?? [];
    const speech = tm?.duration ?? 0;
    let duration = speech ? speech + (sb.hold ?? DEFAULT_HOLD) : sb.duration ?? SILENT_SCENE_DEFAULT;
    if (sb.duration && speech && sb.duration < speech) warnings.push(`scene "${sb.id}": duration ${sb.duration}s is shorter than its narration (${speech.toFixed(2)}s); using narration length`);
    if (sb.duration) duration = Math.max(duration, sb.duration);
    if (sb.minDuration) duration = Math.max(duration, sb.minDuration);
    const durationInFrames = Math.ceil(Math.max(duration, fragmentList ? lines.at(-1)?.end ?? 0 : 0) * fps);
    duration = durationInFrames / fps;
    const from = totalFrames;
    const start = from / fps;
    cut.push({ sb, sc, tm, lines, duration, durationInFrames, from, start: r3(start), id: sb.id });
    totalFrames += durationInFrames;
  }
  const sectionArc = blueprint?.musicArc?.mode === "sectioned" ? blueprint.musicArc : null;
  let musicConfig = sectionArc ? { enabled: false } : effectiveMusicConfig(root, config);
  if (musicConfig?.offset === undefined && blueprint?.musicArc?.defaultBgmOffset !== undefined) {
    musicConfig = { ...musicConfig, offset: config.music?.offset ?? blueprint.musicArc.defaultBgmOffset };
  }
  let catalogMusic;
  try {
    const entry = selectedMusicEntry(musicConfig, musicCatalog);
    if (entry && root) {
      catalogMusic = preparedCatalogMusic(root, entry);
      if (!catalogMusic && !visualOnly) errors.push(`music track "${entry.id}" is not prepared or failed hash verification; run: onevideo bgm`);
    }
  } catch (error) {
    errors.push(error.message);
  }
  const snap = config.beats?.snap !== false;
  const snapScenes = snap && (config.beats?.scenes ?? (config.soundDirection === true || config.beats?.bpm > 0));
  const subdivision = snap && fragmentList && !fragmentTarget && (config.beats?.fragments ?? "bar");
  const gridPadding = subdivision ? MAX_BAR_SECONDS * fragmentList.length + (config.beats?.phase ?? 0) : 0;
  const boundaryFrames = new Map();
  let beatLengths;
  const align = (fragmentGrid, sceneGrid) => {
    if (subdivision) {
      const settled = alignFragmentBoundaries(cut, fragmentStartByScene, { fps, subdivision, gridAt: fragmentGrid });
      for (const [scene, frame] of settled.starts) boundaryFrames.set(scene, frame);
      beatLengths = settled.beatLengths;
      if (!visualOnly && (config.beats?.fragments || settled.missed.length < fragmentList.length)) {
        for (const scene of settled.missed) errors.push(`scene "${scene}": no future music beat for fragment ending; prepare BGM or set beats.bpm`);
      }
    }
    if (snapScenes) {
      const locked = subdivision ? boundaryFrames : new Set();
      for (const [scene, frame] of alignSceneBoundaries(cut, { fps }, sceneGrid, locked)) boundaryFrames.set(scene, frame);
    }
    return boundaryFrames.size > 0;
  };
  let sectionMusic;
  if (sectionArc && !fragmentTarget && root && cut.length && !errors.length) {
    try {
      const byId = new Map(fragmentList.map((fragment) => [fragment.id, fragment.sceneIds[0]]));
      const sources = sectionArc.sections.map(({ track, fragments, id }) => {
        const choice = sectionMusicConfig(track);
        const entry = selectedSectionMusicEntry(choice, config.usage, musicCatalog);
        const source = entry ? preparedCatalogMusic(root, entry) : preparedLocalSection(root, choice.file);
        if (!source) throw new Error(`section "${id}" track "${track}" is not prepared; run: onevideo bgm`);
        return { ...source, track, sceneId: byId.get(fragments[0]) };
      });
      sectionMusic = resolveSectionMusic(sectionArc, {
        config: config.music, sources, root, cut, fps, manual: config.beats, gridPadding,
        align: snapScenes || subdivision ? (gridAt) => align(
          (scene, end) => gridAt(scene, end + MAX_BAR_SECONDS + 1 / fps),
          (scene, previous) => gridAt(previous, scene.from / fps + 0.26),
        ) : undefined,
      });
    } catch (error) {
      if (!visualOnly) errors.push(error.message);
    }
  }
  const bgm = sectionMusic ?? resolveMusic(musicConfig, {
    root, cut, script, duration: r3(totalFrames / fps), fps, catalogMusic, manual: config.beats, gridPadding,
    alignCut: snapScenes || subdivision ? (grid) => align(() => grid, () => grid) : undefined,
    dryHits: () => {
      const dry = compileTimeline({ config: { ...config, music: { ...musicConfig, offset: 0 }, beats: { ...config.beats, snap: false } }, authoredConfig, script, storyboard, timings, assets, research, root, musicCatalog, visualOnly, fragments, blueprint, selectedSources });
      return dry.timeline ? hardCuts(dry.timeline) : [];
    },
  });
  const lastCut = cut.at(-1);
  totalFrames = lastCut ? lastCut.from + lastCut.durationInFrames : 0;
  const cutDuration = r3(totalFrames / fps);
  const { beats, downbeats } = bgm;
  const grid = { beats, downbeats, fps };
  const rhythmic = snapScenes && beats.length > 0;
  const accents = [];
  let lastCanvas = null;
  let lastTableau = null;
  let chapterTheme;
  let previousBoard;

  for (const { sb, sc, tm, lines, duration, durationInFrames, from } of cut) {
    const start = from / fps;
    const snapFrame = (t, preferBar, accept) => {
      const eligible = (grid) => accept ? grid.filter((b) => accept((Math.round(b * fps) - from) / fps)) : grid;
      return beatFrame(start + t, { beats: eligible(beats), downbeats: eligible(downbeats), fps, preferBar, min: from + 1, max: from + durationInFrames - 1 });
    };
    const align = rhythmic && sb.snap !== false ? (t, kind, sound, volume, preferBar = kind === "cut", accept) => {
      const frame = snapFrame(t, preferBar, accept);
      if (frame === undefined) return t;
      accents.push({ sceneId: sb.id, frame, kind, ...(sound !== undefined && { sound }), ...(volume !== undefined && { volume }) });
      return (frame - from) / fps;
    } : null;
    const chapter = sb.chapter ?? sc.chapter;
    const frag = fragmentByScene.get(sb.id);
    const fragStart = fragmentStartByScene.get(sb.id);
    const fragBridge = bridgeBeforeScene.get(sb.id);
    if (fragStart) {
      if (!fragStart.continueVisualState || sb.type !== "canvas") lastCanvas = null;
      if (!fragStart.continueVisualState || sb.type !== "tableau") lastTableau = null;
    }
    if (sb.chapterStyle && !chapter) errors.push(`scene "${sb.id}": chapterStyle needs a chapter marker`);
    if (!frag && chapter) chapterTheme = sb.chapterStyle ? styleDef(sb.chapterStyle) : undefined;
    const fragment = fragmentDef(sb.type);
    const sceneThemeOverride = frag ? frag.theme : fragment
      ? (theme.name === fragment.style ? theme : styleDef(fragment.style))
      : chapterTheme;
    const sceneTheme = sceneThemeOverride ?? theme;
    const playful = sceneTheme.name === "playful-collage";
    const prev = scenes.at(-1);
    const outgoingFrag = prev && fragmentByScene.get(prev.id);
    const authoredBridge = normTransition(fragBridge?.transition);
    const automaticBridge = outgoingFrag && fragBridge && !authoredBridge && !sb.enter && !prev.exit
      && !Object.hasOwn(INTENT_TRANSITION, sb.transitionIntent)
      ? designFragmentBridge(prev, sb, outgoingFrag, fragStart, previousBoard.camera) : null;
    const bridgeSpec = !sb.enter && !prev?.exit ? authoredBridge ?? automaticBridge : null;
    const crossfade = bridgeSpec?.type === "crossfade";
    const durationBeats = fragBridge?.durationBeats ?? automaticBridge?.durationBeats;
    const beatLength = durationBeats && (beatLengths?.get(sb.id) ?? localBeatLength(beats, start)
      ?? 60 / (config.beats?.bpm || STORY_BPM));
    const bridgeEnter = bridgeSpec ? {
      type: crossfade ? "fade" : bridgeSpec.type,
      direction: bridgeSpec.direction,
      easing: bridgeSpec.easing,
      duration: durationBeats && beatLength ? durationBeats * beatLength : bridgeSpec.duration,
    } : sb.enter;
    const next = { ...sb, ...(bridgeEnter !== undefined && { enter: bridgeEnter }), durationInFrames };
    const boundaryOptions = { chapterTurn: Boolean(chapter || fragStart), consecutiveFades };
    const boundary = prev && boundaryTransition(prev, next, sceneTheme, fps, boundaryOptions);
    const soundBoundary = boundary?.intent ? boundaryTransition(prev, next, sceneTheme, fps, { ...boundaryOptions, useIntent: false }) : boundary;
    boundaries.push(crossfade && boundary ? { ...boundary, solidCrossfade: true } : boundary);
    const configuredTransition = config.sfx?.transition;
    const automaticSound = automaticBridge ? (configuredTransition === undefined || configuredTransition === "auto"
      ? automaticBridge.sound : transitionSfx(configuredTransition, automaticBridge.type)) : undefined;
    const bridgeSound = fragBridge?.sfx !== undefined ? fragBridge.sfx : automaticSound;
    const sfx = soundBoundary?.sfx === undefined ? bridgeSound : soundBoundary.sfx;
    soundBoundaries.push(soundBoundary && { ...soundBoundary, sfx, bridgeSound: Boolean(bridgeSound && sfx === bridgeSound),
      atCut: Boolean(automaticBridge) });
    consecutiveFades = soundBoundary?.type === "fade" ? consecutiveFades + 1 : 0;
    previousBoard = sb;

    const cues = {};
    for (const [name, at] of Object.entries(sb.cues ?? {})) {
      const res = resolveAt(at, lines, duration);
      if (res.error) { errors.push(`scene "${sb.id}" cue "${name}": ${res.error}`); continue; }
      cues[name] = r3(clampT(res.t, duration));
    }
    sfxPlan.scene(sb, lines, duration, start, errors);
    const entryAlignment = config.narrationEntries === true && voiceTake.entryAlignment({ id: sb.id, audio: tm?.file });
    const narrationEntry = narrationEntries({
      enabled: config.narrationEntries === true,
      lines: entryAlignment?.lines ?? [], duration, scene: sb.id, warnings,
      timing: (i) => entryAlignment?.wordTiming.lines?.[i],
    });

    const overlays = [];
    for (const [k, ov] of (sb.overlays ?? []).entries()) {
      const where = `scene "${sb.id}" overlay ${k} (${ov.type})`;
      const wordAt = narrationEntry(ov, `overlay ${k} (${ov.type})`);
      const res = resolveAt(ov.at ?? wordAt ?? 0, lines, duration);
      if (res.error) { errors.push(`${where}: ${res.error}`); continue; }
      if (ov.on !== undefined) {
        // An inheriting canvas also shows the previous canvas's items.
        const inherited = sb.type === "canvas" && sb.props?.inherit && lastCanvas ? lastCanvas.items : [];
        const names = anchorNames(sb.type, inherited.length ? { ...sb.props, items: [...inherited, ...(sb.props.items ?? [])] } : sb.props);
        if (!names) { errors.push(`${where}: on "${ov.on}": ${sb.type} scenes have no anchors (stat-cards, compare, share, bar-compare, bar-race, line-chart, canvas do)`); continue; }
        if (!names.includes(ov.on)) { errors.push(`${where}: on "${ov.on}" is not an element of this ${sb.type} scene (${names.join(", ")})`); continue; }
      }
      let t = clampT(res.t, duration);
      const before = accents.length;
      const isAccent = align && wordAt === undefined && ov.snap !== false && (ov.snap === true || slamWord(ov) && typeof ov.at === "number");
      const overlayAudio = ov.sfx !== undefined ? overlaySound(ov, sfxConfig) : undefined;
      if (isAccent) t = align(t, "reveal", ov.sfx === null ? null : overlayAudio?.sound, overlayAudio?.volume);
      const { at, duration: d, sfx: _sfx, snap: _snap, aspects, narrationTerm: _term, ...rest } = ov;
      // A frame's own spot (aspects["9:16"]) replaces x/y/size/offset in that cut only.
      const o = { ...structuredClone(rest), ...aspects?.[config.aspect ?? "16:9"], t: r3(t), end: r3(d ? Math.min(duration + 0.5, t + d) : duration + 0.5) };
      if (ov.type === "lottie") {
        const src = ov.src;
        if (!lottie[src]) {
          catalog ??= loadCatalog();
          const hit = typeof src === "string" ? resolveEntry(src, catalog, "lottie") : null;
          const file = hit ? entryPath(hit.entry) : root && typeof src === "string" && src.endsWith(".json") ? join(root, "public", src) : null;
          if (!file || !existsSync(file)) { errors.push(`${where}: unknown lottie "${src}" (library id/category, see onevideo lib list --kind lottie, or a .json under public/)`); continue; }
          lottie[src] = readJson(file);
          const line = hit && libraryCredit(hit.entry);
          if (line && !libraryCredits.includes(line)) libraryCredits.push(line);
        }
        // Explicit tint, or black line icons tinted to the theme's text colour so they read on dark backgrounds.
        const tint = ov.tint ?? (isMonoDark(lottie[src]) ? sceneTheme.colors?.text : null);
        if (tint) {
          const key = `${src}#${tint}`;
          try { lottie[key] ??= tintLottie(lottie[src], tint); } catch (e) { errors.push(`${where}: ${e.message}`); continue; }
          o.src = key;
          delete o.tint;
        }
      }
      if (before === accents.length) sfxPlan.overlay(ov, start, t, sb.id);
      if (ov.sfx !== undefined) sfxPlan.excludeOverlayMotion(o);
      overlays.push(o);
    }

    const props = structuredClone(sb.props ?? {});
    if (fragment) compileFragment(sb, props, { assetById, config, cues, duration, theme: sceneTheme, align, errors });
    if (playful && sb.type === "media" && assetById.get(props.asset)?.kind === "image") props.collage = true;
    if (sb.type === "focus" && height >= width * 1.5) {
      const [w, h] = authoredConfig.width && authoredConfig.height
        ? [authoredConfig.width, authoredConfig.height]
        : DIMENSIONS[authoredConfig.aspect ?? "16:9"] ?? DIMENSIONS["16:9"];
      props.regionAspect = w / h;
    }
    const ctx = { cues, lines, duration, start, beats, downbeats, snap: snap && sb.snap !== false, align, narrationEntry };
    const snapTime = align ? (t) => {
      const frame = snapFrame(t, false);
      return frame === undefined ? t : (frame - from) / fps;
    } : null;
    const actors = compileActors(sb.actors ?? [], { ...ctx, snapTime }, errors, `scene "${sb.id}"`);
    const mouthTrack = actors.some((a) => a.kind === "character" && a.lipSync) ? voiceTake.mouthTrack(sb.id, fps, durationInFrames) : undefined;
    const layers = compileLayers(sb.layers ?? (fragment ? {} : undefined), { ...ctx, snapTime }, errors, `scene "${sb.id}"`, warnings);
    let inheritedCamera = false;
    // A canvas scene with `inherit` continues the previous canvas: same world, camera picks up
    // where it left off (cut into it for a seamless join).
    if (sb.type === "canvas" && props.inherit) {
      if (!lastCanvas) errors.push(`scene "${sb.id}": canvas inherit needs an earlier canvas scene`);
      else {
        // An own item without a type continues the inherited one of that id: it stays on screen in
        // its final state (its own fields restyle that state) and plays only its new morphs.
        props.items = inheritCanvasItems(lastCanvas.items, props.items);
        const end = lastCanvas.path?.[lastCanvas.path.length - 1];
        if (end) props.path = [{ ...end, at: 0, cue: undefined, cut: true }, ...(props.path ?? [])];
      }
    }
    // A tableau with `inherit` continues the previous one the same way: its elements in their final
    // state (an own element with that id and no type keyframes on from there), the camera cut in
    // where it stopped.
    if (sb.type === "tableau" && props.inherit) {
      if (!lastTableau) errors.push(`scene "${sb.id}": tableau inherit needs an earlier tableau scene`);
      else {
        const own = new Map((props.elements ?? []).map((el) => [el.id, el]));
        const before = new Map(lastTableau.elements.map((el) => [el.id, el]));
        const carried = (el) => (el.type === undefined && before.has(el.id) ? { ...settledElement(before.get(el.id)), ...el, t: 0, settled: true, to: el.to ?? [] } : el);
        props.elements = [...lastTableau.elements.filter((el) => !own.has(el.id)).map(settledElement), ...(props.elements ?? []).map(carried)];
        const dissolvesFromTableau = prev?.type === "tableau" && boundary.type === "fade";
        inheritedCamera = !props.camera?.length
          || (boundary?.type !== "cut" && (dissolvesFromTableau || lastTableau.cameraMoved));
        if (inheritedCamera) props.camera = [{ ...lastTableau.cameraEnd, at: 0, cut: true }, ...(props.camera ?? [])];
      }
    }
    for (const [i, el] of (props.elements ?? []).entries()) if (sb.type === "tableau" && !el.type) errors.push(`scene "${sb.id}" element ${el.id ?? i}: no type (only an inheriting scene may continue an element by id)`);
    resolvePropTimes(sb.type, props, ctx, errors, `scene "${sb.id}"`);
    if (sb.type === "tableau") {
      const opening = props.inherit ? lastTableau?.opening : undefined;
      if (opening && !inheritedCamera && props.camera?.[0]?.returnToOpening && props.camera[0].t > 0) {
        inheritedCamera = true;
        props.camera.unshift({ ...lastTableau.cameraEnd, t: 0, cut: true });
      }
      resolveTableauRefs(props, { width, height, duration, inheritedCamera, opening, portraitWarnings: config.aspect === "9:16" ? warnings : undefined }, errors, `scene "${sb.id}"`);
      const cameraEnd = cameraPoseAt(props.camera, duration);
      const cameraStart = cameraPoseAt(props.camera, 0);
      const cameraMoved = Object.keys(cameraEnd).some((key) => Math.abs(cameraEnd[key] - cameraStart[key]) > 1e-6);
      lastTableau = { elements: props.elements ?? [], cameraEnd, cameraMoved, opening: opening ?? cameraStart };
    }
    if (sb.type === "device") resolveDeviceRects(props, assetById, errors, `scene "${sb.id}"`);
    if (sb.type === "canvas") lastCanvas = { items: props.items ?? [], path: props.path ?? [] };
    let shots;
    if (sb.shots) {
      const res = compileShots(sb.shots, { ...ctx, fps, gentle: laidOut(sb.type) });
      res.errors.forEach((e) => errors.push(`scene "${sb.id}" ${e}`));
      if (res.shots.length) shots = res.shots;
    }
    if (selectedSources?.has(sb.id)) {
      const error = compileShotSourceTrack(shots, selectedSources.get(sb.id), fps, durationInFrames, props);
      if (error) errors.push(`scene "${sb.id}" ${error}`);
    }
    if (sb.type === "footage" && props.ramp?.length && assetById.get(props.asset)?.kind === "image") {
      const s2 = rampShots(props.ramp, shots, duration);
      if (s2.length) shots = s2;
    }
    if (isAutoSources(sb)) props.items = sourceList(research, assets, libraryCredits, collectAssetRefs(storyboard.scenes));
    if (sb.type === "map") for (const h of props.highlight ?? []) {
      const id = resolveCountry(h.id);
      if (id) h.id = id; else errors.push(`scene "${sb.id}" map highlight: unknown country "${h.id}" (use a Natural Earth numeric id, ISO alpha-2 or English name)`);
    }
    for (const name of collectIcons([props, overlays])) {
      if (icons[name]) continue;
      const icon = resolveIcon(name);
      if (icon) icons[name] = icon; else errors.push(`scene "${sb.id}" uses unknown icon "${name}" (Lucide name or flag:<iso2>)`);
    }
    if (sb.type === "unit-grid" && !icons[props.icon ?? "user-round"]) { const icon = resolveIcon(props.icon ?? "user-round"); if (icon) icons[props.icon ?? "user-round"] = icon; }
    const visual = compileSceneVisuals(sb, props, overlays, { assetById, usedAssets, root, errors, warnings, shots, playful, offscreenCredits, unmuted });
    if (frag?.pipelineDef?.assetPolicy?.allowOnscreenAttribution === false) {
      for (const ref of collectAssetRefs([sb])) if (usedAssets[ref]) usedAssets[ref].hideCredit = true;
    }
    if (playful && sceneTheme.background === "plain" && (!sb.background || sb.background === "default")) visual.opaque = true;
    if (layers) {
      visual.opaque = (layers.background?.opacity ?? 1) === 1
        || ((layers.content?.opacity ?? 1) === 1
          && (sb.type !== "split" || props.mode === "pip")
          && opaqueSceneContent(sb.type, shots ?? [])
          && (layers.content?.depth === 0 || !shots?.some((shot) => shot.zoom < 1 || shot.rotate !== 0)));
    }

    for (const l of lines) {
      narration.push([r3(start + l.start), r3(start + l.end)]);
    }
    if (chapter) chapters.push({ title: chapter, start: r3(start) });
    else if (fragStart) chapters.push({ title: fragStart.title, start: r3(start) });
    const captions = sceneCaptions(sb, lines);

    scenes.push({
      id: sb.id,
      ...(frag && { fragmentId: frag.id }),
      ...(fragBridge?.chapterCard && { chapterCard: { title: fragStart.title, number: fragmentNumberByScene.get(sb.id),
        frames: Math.max(1, Math.min(durationInFrames, Math.round(fps * 1.65))) } }),
      type: sb.type,
      from,
      durationInFrames,
      start: r3(start),
      duration: r3(duration),
      audio: tm?.file ?? null,
      enter: bridgeEnter ?? null,
      exit: sb.exit ?? null,
      ...(prev && sb.transitionIntent ? { transitionIntent: sb.transitionIntent } : {}),
      transitionIn: null,
      transitionOut: null,
      camera: { ...CAMERA_DEFAULT, ...(normCamera(sceneTheme.camera) ?? {}), ...(normCamera(sb.camera) ?? {}) },
      ...(sceneThemeOverride && { theme: sceneThemeOverride }),
      ...visual,
      captions,
      cues,
      lines: lines.map((l) => ({ text: l.text, start: l.start, end: l.end,
        ...(l.lineTimingSource === "imported-line" && { lineTimingSource: l.lineTimingSource }) })),
      props,
      ...(actors.length ? { actors } : {}),
      ...(mouthTrack && { mouthTrack }),
      ...(layers && { layers }),
      ...(overlays.length ? { overlays } : {}),
      ...(shots ? { shots } : {}),
    });
  }

  // Opening fades up from the background, closing fades out; inner boundaries overlap.
  const edge = (type, d) => ({ type: type === "cut" ? "cut" : "fade", frames: type === "cut" ? 0 : Math.round(d * fps), lead: 0, direction: "left" });
  scenes.forEach((sc, i) => {
    const prev = scenes[i - 1];
    if (!prev) { sc.transitionIn = edge(normTransition(sc.enter)?.type ?? "fade", 0.45); return; }
    const b = boundaries[i];
    const presentation = { ...(b.easing ? { easing: b.easing } : {}), ...(b.intent ? { intent: b.intent } : {}),
      ...(b.solidCrossfade && { solidCrossfade: true }) };
    sc.transitionIn = { type: b.type, frames: b.frames, lead: b.lead, direction: b.direction, ...presentation };
    prev.transitionOut = { type: b.type, frames: b.frames, tail: b.frames - b.lead, direction: b.direction, nextOpaque: b.solidCrossfade || sc.opaque || Boolean(prev.theme || sc.theme), ...presentation };
    // Through dives at the outgoing subject: an authored [x, y] on screen, else the depth map's.
    if (b.type === "through") {
      const focus = b.focus ? { x: b.focus[0], y: b.focus[1], layer: "screen" } : subjectFocus(root, prev, usedAssets, fps, width, height);
      if (focus) sc.transitionIn.focus = prev.transitionOut.focus = focus;
    }
    if (boundaryFrames.has(sc.id)) {
      accents.push({ sceneId: sc.id, frame: sc.from, kind: "cut", ...sfxPlan.boundaryAccent(soundBoundaries[i]) });
    } else sfxPlan.boundary(soundBoundaries[i], sc.from, sc.id);
  });
  // Text over media: a word without an authored x steps aside from the depth subject, and gets a
  // scrim when the background under it leaves less than 4.5:1.
  for (const sc of scenes) {
    for (const o of sc.overlays ?? []) {
      if (o.type !== "word") continue;
      const at = Math.min(sc.duration, o.t + 0.3);
      const d = depthAt(root, sc, usedAssets, fps, at);
      if (d && o.x === undefined) { const x = dodgeX(d, o, width, height); if (x !== null) o.x = x; }
      if (o.scrim !== undefined) continue;
      const box = wordBox(o, width, height);
      const bg = wordBackgroundLuminance(root, sc, usedAssets, fps, at, config.grade, box, width, height);
      if (bg !== null) {
        const text = hexLuminance(o.color ?? (sc.theme ?? theme).colors?.text);
        const k = scrimForLuminance(text, bg);
        if (k) o.scrim = k;
      }
    }
    // A word still on screen when a later one lands on top of it leaves as that one arrives.
    const words = (sc.overlays ?? []).filter((o) => o.type === "word").sort((a, b) => a.t - b.t);
    for (const [i, a] of words.entries()) {
      const b = words.slice(i + 1).find((w) => w.t < a.end && overlaps(wordBox(a, width, height), wordBox(w, width, height)));
      if (b) a.end = r3(Math.max(a.t + 0.4, b.t));
    }
    // A slammed word is the one thing to read: stickers still up from earlier lines (no duration of
    // their own) leave as it lands. Accents, source strips and anything arriving with it stay.
    for (const w of words.filter(slamWord)) for (const o of sc.overlays) {
      if (o.type === "word" || o.type === "lower-third" || OVERLAY_EFFECTS.has(o.type) || o.t > w.t - 0.3 || o.end < sc.duration + 0.5 || o.end <= w.t) continue;
      o.end = r3(Math.max(o.t + 0.4, w.t));
    }
    // A footage title still up when a word lands on it fades out as the word arrives.
    const title = (sc.type === "footage" || sc.type === "parallax") && sc.props.title;
    if (title) {
      const t0 = title.t ?? 0.2, box = wordBox({ ...title, size: title.size ?? 260, y: title.y ?? 0.42 }, width, height);
      const hit = words.find((w) => w.t > t0 && w.t < t0 + (title.duration ?? Infinity) + 0.3 && overlaps(box, wordBox(w, width, height)));
      if (hit) title.duration = r3(Math.max(0.4, hit.t - t0 - 0.3));
    }
    const { shots, ...seen } = sc;
    if (shots && sc.type !== "sources" && sc.type !== "canvas" && sc.type !== "tableau" && !laidOut(sc.type)) {
      const times = screenEvents({ scenes: [{ ...seen, start: 0 }], theme }).map((e) => e.t);
      sc.shots = stillShots(shots, times, sc.durationInFrames / fps, config.gates?.maxStill ?? MAX_STILL);
    }
  }
  const aspect = config.aspect ?? "16:9";
  const captionScenes = new Map(storyboard.scenes.map((sc) => [sc.id, sc]));
  const captionY = new Map(storyboard.scenes.map((sc) => [sc.id, sc.captionY?.[aspect]]));
  const captions = compileCaptions(scenes, config.captions, {
    root, usedAssets, fps, width, height, aspect, captionY, captionScenes, errors,
    captionCueTime: (at, scene) => resolveAt(at, scene.lines, scene.durationInFrames / fps, 0),
    speechPauses: voiceTake.speechPauses, spokenWords: voiceTake.spokenWords,
    ...(config.tts?.wordTiming && config.tts.wordTiming.enabled !== false && { spokenWordTiming: voiceTake.spokenWordTiming }),
  });
  if (captions.bilingual) {
    const portrait = height >= width * 1.5, showSource = sourceCaptionVisible(captions);
    if (captions.items.some((c) => translationCaptionVisible(captions, c))) {
      const plates = captions.items.filter((c) => hardCaptionVisible(captions, c))
        .map((c) => ({ ...c, box: hardCaptionBox(c, width, height, portrait, c.preset ?? captions.preset, captions.wrap, showSource) }));
      clearBilingualLowerThirds(scenes, plates, width, height);
    }
  }
  const last = scenes[scenes.length - 1];
  if (last) last.transitionOut = { type: normTransition(last.exit)?.type === "cut" ? "cut" : "fade", frames: normTransition(last.exit)?.type === "cut" ? 0 : Math.round(0.6 * fps), tail: 0, direction: "left", nextOpaque: false };
  const soundDirection = config.soundDirection === true
    ? compileSoundDirection(cut, scenes, fps, { grid, bridges: bridgeBeforeScene }) : undefined;
  accents.sort((a, b) => a.frame - b.frame);
  const sfx = visualOnly ? [] : sfxPlan.resolve(scenes, { root, errors, catalog, soundDirection, accents, theme });
  const music = visualOnly && sectionArc ? null : bgm.compile(scenes, warnings);
  if (!visualOnly && root && soundDirection && musicConfig?.enabled !== false && !music) errors.push("sound direction needs background music; run: onevideo render to prepare it or set music.enabled to false");
  const requestedMusicOffset = typeof musicConfig?.offset === "number" ? musicConfig.offset : music?.offset;
  if (music && catalogMusic && Math.round(requestedMusicOffset * fps) / fps >= catalogMusic.duration) {
    errors.push(`music.offset ${requestedMusicOffset}s starts at or beyond the end of "${catalogMusic.entry.id}" (${catalogMusic.duration}s)`);
  }

  const watermark = compileWatermark(config.watermark, { assetById, usedAssets, icons, errors, root });

  const timelineFragments = fragmentList
    ? fragmentList.map((f) => {
        const fs = scenes.filter((s) => s.fragmentId === f.id);
        const from = fs[0]?.from ?? 0;
        const lastScene = fs.at(-1);
        const to = lastScene ? lastScene.from + lastScene.durationInFrames - 1 : from;
        const durationInFrames = fs.length ? to - from + 1 : 0;
        return {
          id: f.id,
          title: f.title,
          pipeline: f.pipeline,
          style: f.style,
          beat: f.beat,
          energy: f.energy,
          from,
          to,
          durationInFrames,
          start: r3(from / fps),
          duration: r3(durationInFrames / fps),
          sceneIds: f.sceneIds,
          ...(f.bridgeOut ? { bridgeOut: f.bridgeOut } : {}),
        };
      })
    : null;

  const timeline = {
    version: 1,
    title: script.title ?? config.title ?? "",
    fps,
    width,
    height,
    aspect: config.aspect ?? "16:9",
    totalFrames,
    duration: cutDuration,
    theme,
    watermark,
    captions,
    narration,
    ...voiceTake.timelineVoice(narration.length > 0),
    music,
    sfx,
    ...(accents.length && { accents }),
    ...(soundDirection && { soundDirection }),
    chapters,
    ...(timelineFragments && { fragments: timelineFragments }),
    ...(blueprint?.theme && { blueprintTheme: blueprint.theme }),
    assets: usedAssets,
    icons,
    // Only the variants overlays reference (a tinted copy replaces its untinted source).
    lottie: Object.fromEntries(Object.entries(lottie).filter(([k]) => scenes.some((sc) => sc.overlays?.some((o) => o.src === k)))),
    libraryCredits,
    look: config.look ?? theme.look ?? null,
    ...(config.grade !== undefined && { grade: config.grade }),
    ...(config.render?.colorBackend === "webgl" && { colorBackend: "webgl" }),
    beats: music || config.beats?.bpm ? beats.filter((b) => b <= totalFrames / fps) : [],
    scenes,
  };
  voiceTake.bind(timeline);
  bgm.recordMetadata(timeline);
  return { timeline, errors, warnings };
}

// Style JSON nests colors/fonts/motion; a project's theme override merges one level deep.
export function mergeTheme(base, over = {}) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) out[k] = v && typeof v === "object" && !Array.isArray(v) ? { ...(base[k] ?? {}), ...v } : v;
  return out;
}

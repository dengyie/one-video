// render / stills / studio / qc / publish / build / doctor
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { UserError, loadProject, pipelineDef, readJson, writeJson, log, warn, ONEVIDEO_ROOT } from "../lib/core/project.mjs";
import { archiveProject, driveConfig, forgetArchivedFiles, sha256File } from "../lib/archive/index.mjs";
import { aspectReviewPath, aspectReviewStatus, aspectReviewSubject, aspectTimelinePath, aspectVideoPath, productsHash, requireDirectorIntentApproval, requireFragmentApproval, requireUpstreamCommand, reviewSubject, stageStatus } from "../lib/core/state.mjs";
import { fileSha256 } from "../lib/core/content-hash.mjs";
import { checkProject, loadPlan, printIssues } from "../lib/review/check.mjs";
import { REMOTION_BIN, TEMPLATE_DIR, requireRemotion, run, ffmpeg, ffprobe } from "../lib/core/ffmpeg.mjs";
import { qcSampleStep, repeatedSfx, runQc, sampleGrayFrames } from "../lib/vision/qc.mjs";
import { qcBoundsPath, readQcBounds, writeQcBounds } from "../lib/core/qc-bounds.mjs";
import { legacyAspectStemsPath, removeDeliveryStems } from "../lib/core/render-stems.mjs";
import { DELIVERY_AUDIO_BITRATE, muxDeliveryAudio, readDeliveryStems, regenerateDeliveryStems } from "../lib/audio/mux.mjs";
import { measureMix } from "../lib/audio/mix-compare.mjs";
import { readWav } from "../lib/audio/wav.mjs";
import { aspectTag, DIMENSIONS, withAspect } from "../lib/timeline/index.mjs";
import { recordAudioManifest } from "../lib/timeline/audio-manifest.mjs";
import { withFragmentRangeProvenance } from "../lib/timeline/fragment-provenance.mjs";
import { prepareSfx } from "../lib/timeline/sfx.mjs";
import { buildPublishKit, captionFileHashes, posterTime, stemGroups } from "../lib/publish/kit.mjs";
import { webRenditions } from "../lib/publish/web.mjs";
import { obsoleteOptionalCaptionFiles, optionalAssTracks, optionalCaptionTrack, toSrt, toVtt } from "../lib/captions/index.mjs";
import { resolveApiKey, trustedKeyHost } from "../lib/core/http.mjs";
import { FISH_PROVIDER } from "../lib/voice/fish.mjs";
import { ttsConfig } from "../lib/voice/tts.mjs";
import { prepareNarration } from "../lib/voice/narration.mjs";
import { ensureVariantTimings } from "../lib/voice/variant.mjs";
import { overlayProbeFrames, probeIssues, saveProbe } from "../lib/review/probe.mjs";
import { contrastIssues, contrastReport } from "../lib/review/contrast.mjs";
import { portraitStillsSamples, previewSamples } from "../lib/review/preview-samples.mjs";
import { frameLocation, qcEvidence } from "../lib/review/evidence.mjs";
import { applyFragmentRedos, fragmentQualityConfig, fragmentRedo, fragmentSampleFrames, fragmentVisualMetrics, noQualityRegression, retryPasses, scoreFragment } from "../lib/review/fragment-quality.mjs";
import { frameRgb } from "../lib/vision/screen.mjs";
import { assetFileExists, depthTools, ensureClipFrames, fetchProjectAssets, prepareDepth, projectMedia } from "../lib/assets/index.mjs";
import { IMAGE_DEFAULTS, VIDEO_DEFAULTS } from "../lib/generate/index.mjs";
import { llmConfig } from "../lib/llm/client.mjs";
import { effectiveMusicConfig, keepMusicMetadata, prepareCutMusic } from "../lib/audio/music.mjs";
import { prepareRenderBeats, prepareSoundtrack } from "../lib/soundtrack/index.mjs";
import { writeImageSheets } from "../lib/vision/sheet.mjs";
import { workerHosts } from "../lib/core/worker.mjs";
import { buildPlan, lockedRenderRuntime, productionProfile, reusablePreview } from "../lib/core/production.mjs";
import { previewEvidence, previewInputs } from "../lib/core/preview-inputs.mjs";
import { adoptLegacy, fragmentVideoPath, frameRange, localStamp, mainVersion, readRenders, recordRender, resolveVideo, sameFile, timelineHash, versionFile, videoPath } from "../lib/publish/renders.mjs";

const ENTRY = "src/index.ts";
const COMPOSITION = "OneVideo";

function requireProjectRenderer(project) {
  lockedRenderRuntime(project.root, project.config);
  requireRemotion();
}

// Render tabs when nothing is set: one per core, at most 4, and one per ~1.5 GB of RAM so a
// 2 GB node does not run out of memory.
export const autoConcurrency = (cpus = availableParallelism(), mem = totalmem()) =>
  Math.max(1, Math.min(4, cpus, Math.floor(mem / 1.5e9)));

// Compile + gate the timeline; renders never start from a stale or failing plan.
function freshTimeline(project, { force = false, onCheck, prepareSounds = false, visualOnly = false, plan, writeTimeline = true } = {}) {
  let res = checkProject(project, { needTimings: true, visualOnly, plan });
  if (res.errors.some((issue) => issue.gate === "shot-sources")) {
    printIssues(res.issues);
    throw new UserError("resolve all shot sources before rendering");
  }
  if (prepareSounds && res.timeline?.sfx.length) {
    prepareSfx(project, { allowLocal: true }, res);
    res = checkProject(project, { needTimings: true, plan: res.plan });
  }
  if (!visualOnly && (!res.errors.length || force) && prepareCutMusic(project.root, effectiveMusicConfig(project.root, project.config), res.timeline, res.plan.script)) {
    res = checkProject(project, { needTimings: true, plan: res.plan });
  }
  printIssues(res.issues);
  if (!res.timeline) throw new UserError(res.errors[0]?.msg ?? "no timeline could be compiled");
  if (res.errors.length && !force) throw new UserError(`${res.errors.length} pre-compose error(s); fix them before rendering (or --force)`);
  onCheck?.(res);
  if (visualOnly) return res.timeline;
  const timeline = withFragmentRangeProvenance(project, res.timeline);
  if (writeTimeline) writeJson(project.paths.timeline, timeline);
  return timeline;
}

export function prepareCutTimeline(project, options) {
  return freshTimeline(project, { ...options, prepareSounds: true });
}

function commonFlags(project) {
  return [`--props=${project.paths.timeline}`, `--public-dir=${project.p("public")}`];
}

export const h264OutputPath = (file) => basename(file).includes(".") ? file : `${file}.mp4`;

async function renderWithBounds(project, flags, tl, file, range, manifest, { legacy, audioIssue, cleanMaster, fragment, requireExternalAudio }) {
  const id = `qc-${randomUUID()}`;
  const start = range?.[0] ?? 0;
  const end = range?.[1] ?? tl.totalFrames - 1;
  const step = qcSampleStep(tl.fps, project.config.qc);
  const dir = mkdtempSync(join(tmpdir(), "onevideo-render-"));
  const artifacts = join(TEMPLATE_DIR, "out", COMPOSITION, id);
  const props = join(dir, "props.json");
  const video = resolve(TEMPLATE_DIR, file);
  try {
    writeFileSync(props, JSON.stringify({ ...tl, cleanMaster, qcBounds: { id, start, step } }));
    rmSync(qcBoundsPath(video), { force: true });
    await run(REMOTION_BIN, [...flags, `--props=${props}`, `--public-dir=${project.p("public")}`], { cwd: TEMPLATE_DIR, stdio: "inherit" });
    const cutId = project.aspect ? `main-${aspectTag(project.aspect)}` : "main";
    let stems;
    try {
      stems = await muxDeliveryAudio({ video, project, cutId, timeline: tl, snapshot: manifest,
        frames: [start, end], legacy, audioIssue });
      if (requireExternalAudio && !stems) throw new UserError("fragment quality needs verified external PCM stems (see external audio diagnostics)");
    } catch (error) {
      rmSync(video, { force: true });
      throw error;
    }
    if (stems) log(`external audio: AAC master muxed, PCM stems → ${relative(project.root, stems)}`);
    const samples = [];
    for (let frame = start; frame <= end; frame += step) samples.push(readJson(join(artifacts, `${frame}.json`), null));
    if (samples.some((boxes) => boxes === null)) warn("some QC overlay bounds are missing; those samples will use legacy detection");
    const mainTimelinePath = project.p("plan/timeline.json");
    const mainTimeline = project.aspect && existsSync(mainTimelinePath) ? fileSha256(mainTimelinePath) : undefined;
    writeQcBounds(video, { step, samples, timeline: timelineHash(tl), mainTimeline, voice: tl.voice, voiceFallback: tl.voiceFallback,
      aspectCut: (project.aspect || fragment) && { aspect: project.aspect, fps: tl.fps, frames: [start, end], part: fragment || start > 0 || end < tl.totalFrames - 1 },
      usage: project.config.usage,
      sfxRepeats: repeatedSfx(tl, start / tl.fps, (end - start + 1) / tl.fps),
      audioDelivery: stems ? "external" : "remotion",
      audio: manifest && { ...manifest, frames: [start, end] } });
  } finally {
    rmSync(artifacts, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function render(args) {
  return renderProject(withAspect(loadProject(), args.aspect), args);
}

async function renderProject(project, args) {
  const { tl, audioIssue } = await prepareRenderTimeline(project, args);
  return renderCut(project, tl, args, audioIssue);
}

async function prepareRenderTimeline(project, { force, writeTimeline } = {}) {
  requireDirectorIntentApproval(project);
  requireFragmentApproval(project);
  requireFragmentApproval(project, "storyboard");
  requireProjectRenderer(project);
  await ensureClipFrames(project, { log });
  await prepareRenderBeats(project, { log });
  await ensureVariantTimings(project, { reuseOnly: writeTimeline === false });
  let audioIssue;
  const tl = prepareCutTimeline(project, { force: Boolean(force), writeTimeline, onCheck({ errors }) {
    audioIssue = errors.find(({ gate }) => gate === "timings" || gate === "timeline")?.msg;
  } });
  return { tl, audioIssue };
}

async function renderCut(project, tl, args, audioIssue, { qualityCandidate = false } = {}) {
  if (!qualityCandidate) mkdirSync(join(project.paths.out, "versions"), { recursive: true });
  const draft = Boolean(args.draft);
  if (args.fragment !== undefined && [args.frames, args.scenes, args.from, args.to].some((v) => v !== undefined)) {
    throw new UserError("--fragment cannot be combined with --frames, --scenes, --from, or --to");
  }
  // A part (--scenes / --from / --to / --frames) is the 15-second sample: iterate on one stretch
  // without paying for the whole cut.
  const range = frameRange(tl, { scenes: args.scenes, from: args.from, to: args.to, frames: args.frames, fragment: args.fragment });
  const part = Boolean(args.fragment) || Boolean(range) && !(range[0] === 0 && range[1] >= Math.round(tl.duration * tl.fps) - 1);
  // The full cut renders only what the user has seen and signed off as stills; drafts, parts and
  // other frame sizes are how the preview gets there, so they are not held back.
  const needsApproval = !draft && !part && !project.aspect && !args.out;
  const previewProducts = () => productsHash(project.root, ["plan/preview.json"]);
  const previewHash = needsApproval ? previewProducts() : null;
  if (needsApproval) {
    const gate = previewGate(project);
    if (gate) throw new UserError(gate);
  }
  const fragmentFile = args.fragment && fragmentVideoPath(project, String(args.fragment).trim(), { draft, aspect: project.aspect && aspectTag(project.aspect) });
  const variant = project.aspect && !args.out ? fragmentFile || join(project.paths.out, `${project.config.name}.${aspectTag(project.aspect)}${draft ? ".draft" : ""}${part ? ".part" : ""}.mp4`) : null;
  const alias = args.out || variant ? null : fragmentFile || (part ? join(project.paths.out, `${project.config.name}.part.mp4`) : draft ? join(project.paths.out, `${project.config.name}.draft.mp4`) : videoPath(project));
  if (alias) {
    const old = adoptLegacy(project, alias, { draft, part });
    if (old) log(`kept the unversioned ${relative(project.root, alias)} as v${old.v} (${old.file})`);
  }
  const { v, file } = args.out || variant ? { v: null, file: h264OutputPath(args.out ?? variant) } : versionFile(project, { draft, part });
  const flags = [
    "--codec=h264", "--audio-codec=aac", `--audio-bitrate=${DELIVERY_AUDIO_BITRATE}`,
    `--concurrency=${args.concurrency ?? project.config.render?.concurrency ?? autoConcurrency()}`,
    `--crf=${draft ? 30 : project.config.render?.crf ?? 18}`,
    "--image-format=jpeg", `--jpeg-quality=${draft ? 70 : 90}`,
  ];
  if (draft) flags.push("--scale=0.5");
  // OffthreadVideo's frame cache defaults to a share of free memory; on a small render node it
  // evicts frames as soon as they are extracted ("No frame found at position"). Pin it when the
  // timeline plays video (render.videoCacheMB, default 512).
  if (Object.values(tl.assets ?? {}).some((a) => a.kind === "video")) {
    flags.push(`--offthreadvideo-cache-size-in-bytes=${Math.round((project.config.render?.videoCacheMB ?? 512) * 1024 * 1024)}`);
  }
  if (range) flags.push(`--frames=${range[0]}-${range[1]}`);
  const span = range ? `${(range[0] / tl.fps).toFixed(1)}–${((range[1] + 1) / tl.fps).toFixed(1)}s of ` : "";
  log(`rendering ${span}${tl.duration.toFixed(1)}s ${tl.width}x${tl.height}${draft ? " (draft, half scale)" : ""}${v ? ` as v${v}` : ""} → ${file}`);
  const t0 = Date.now();
  const manifest = await recordAudioManifest(project, tl, { snapshot: true, updateCurrent: !qualityCandidate });
  const renderTo = (target, cleanMaster) => renderWithBounds(project,
    ["render", ENTRY, COMPOSITION, target, ...flags], tl, target, range, manifest,
    { legacy: Boolean(args.legacyAudio), audioIssue, cleanMaster, fragment: Boolean(args.fragment), requireExternalAudio: qualityCandidate });
  const removeOutput = (target) => {
    const path = resolve(TEMPLATE_DIR, target);
    removeDeliveryStems(path);
    rmSync(qcBoundsPath(path), { force: true });
    rmSync(path, { force: true });
  };
  await renderTo(file, true);
  let overlays, overlayError;
  const ext = extname(file);
  const target = `${ext ? file.slice(0, -ext.length) : file}.with-overlays.mp4`;
  if (args.withOverlays === true || (!qualityCandidate && project.config.render?.withOverlays === true)) {
    log(`rendering optional caption/watermark composite → ${target}`);
    try {
      await renderTo(target, false);
      overlays = target;
    } catch (error) {
      removeOutput(target);
      overlayError = error;
    }
  } else if (variant) removeOutput(target);
  if (needsApproval && (previewHash !== previewProducts() || previewGate(project))) {
    removeOutput(file);
    if (overlays) removeOutput(overlays);
    throw new UserError("the approved preview or its inputs changed during render; run: onevideo preview");
  }
  const secs = Math.round((Date.now() - t0) / 1000);
  if (!v) {
    log(`rendered clean master in ${secs}s → ${file}`);
    if (overlayError) throw overlayError;
    return file;
  }
  const prev = readRenders(project).at(-1);
  const hash = timelineHash(tl);
  const rec = recordRender(project, {
    v, file, ...(overlays && { overlays }), at: new Date().toISOString(), draft, part, offset: range ? +(range[0] / tl.fps).toFixed(3) : 0,
    frames: range ?? [0, Math.round(tl.duration * tl.fps) - 1], ...(args.scenes ? { scenes: String(args.scenes).split(",") } : {}), ...(args.fragment ? { fragment: String(args.fragment) } : {}),
    ...(project.config.usage === "personal" && { usage: project.config.usage }),
    timeline: hash, ...(!draft && !part && { sha256: fileSha256(file) }), seconds: secs, ...(tl.voice && { voice: tl.voice }), ...(typeof args.note === "string" ? { note: args.note } : {}),
    ...(manifest && { audio: { ...manifest, frames: range ?? [0, tl.totalFrames - 1] } }),
  }, { alias });
  log(`rendered clean master v${v} in ${secs}s → ${rec.file} (${rec.alias})${prev && prev.timeline === hash ? `; timeline unchanged since v${prev.v}` : ""}`);
  if (prev) log(`compare: onevideo sheet --vs v${prev.v}`);
  if (overlayError) throw overlayError;
  return alias;
}

async function measureFragments(video, tl, scenes, offset, config) {
  const selections = scenes.map((scene) => fragmentSampleFrames(scene, tl.fps, config.sampleFps));
  const wanted = new Set(selections.flatMap(({ frames }) => frames));
  const decoded = wanted.size ? await sampleGrayFrames(video, 1, (frame) => wanted.has(frame + offset)) : [];
  if (decoded.length !== wanted.size) throw new UserError("fragment quality: rendered picture is shorter than its timeline");
  const frames = new Map([...wanted].sort((a, b) => a - b).map((frame, i) => [frame, decoded[i]]));
  const stems = await readDeliveryStems(video);
  if (!stems) throw new UserError("fragment quality needs verified external PCM stems (see external audio diagnostics)");
  const { normalization, sampleRate, startSample: stemStart } = stems.report;
  const direction = new Map(tl.soundDirection?.scenes.map((sc) => [sc.sceneId, sc]));
  const results = [];
  for (const [i, scene] of scenes.entries()) {
    const selection = selections[i];
    const visual = fragmentVisualMetrics(selection.frames.map((frame) => frames.get(frame)), selection.frames, selection.end, tl.fps, config, scene.id);
    const startSample = Math.round(scene.from * sampleRate / tl.fps) - stemStart;
    const endSample = Math.round((scene.from + scene.durationInFrames) * sampleRate / tl.fps) - stemStart;
    const audio = (endSample - startSample) / sampleRate < 0.4 ? null : Object.fromEntries(await Promise.all(
      ["voice", "music", "sfx"].map(async (role) => {
        const { integratedLufs } = await measureMix(join(stems.dir, `${role}.wav`), { ...normalization, rate: sampleRate, startSample, endSample });
        return [role, integratedLufs];
      }),
    ));
    const planned = direction.get(scene.id);
    results.push(scoreFragment({ scene, visual, audio, expectVoice: Boolean(scene.audio),
      expectMusic: Boolean(tl.music) && (!planned || planned.music.some(({ mode }) => mode !== "silent")) }, config));
  }
  return results;
}

function writeFragmentQualityReport(dir, report) {
  writeJson(join(dir, "report.json"), report);
  const fmt = (value, places = 1) => value === null ? "—" : value.toFixed(places);
  const line = ({ id, profile, score, verdict, checks, visual, audio }, label) =>
    `| ${id} | ${profile} | ${label} | ${fmt(score, 0)} (${verdict}) | ${fmt(visual.maxNoveltyGapSeconds)} | ${fmt(visual.staticRatio, 2)} | ${fmt(audio.voice)} / ${fmt(audio.music)} / ${fmt(audio.sfx)} | ${fmt(audio.musicVsVoiceLu)} | ${Object.entries(checks).filter(([, status]) => ["fail", "unavailable"].includes(status)).map(([name, status]) => `${name}: ${status}`).join(", ") || "—"} |`;
  writeFileSync(join(dir, "report.md"), [
    "# Fragment quality",
    "",
    `Baseline: ${report.baseline} · Kept clean master: ${report.cleanMaster}${report.overlays ? ` · Overlays: ${report.overlays}` : ""}`,
    report.decision,
    "",
    "| Scene | Profile | Cut | Score | Novelty gap (s) | Static ratio | Voice / music / SFX (LUFS) | Music − voice (LU) | Needs review |",
    "|---|---|---|---|---|---|---|---|---|",
    ...report.fragments.flatMap(({ before, after }) => [line(before, "before"), line(after, "kept")]),
    "",
    "## Redo decisions",
    ...report.fragments.map(({ before, attempts, outcome }) => `- ${before.id}: ${outcome}${attempts.length
      ? ` (${attempts.map(({ attempt, actions, result, error, accepted }) =>
        `#${attempt} ${Object.keys(actions).join(" + ")}: ${error ?? `${result.score}/100, ${accepted ? "selected" : "rejected"}`}`).join("; ")})` : ""}`),
    "",
  ].join("\n"));
}

export async function fragmentQuality(args) {
  const project = withAspect(loadProject(), args.aspect);
  requireUpstreamCommand(project, "render", args);
  if (args.config === true) throw new UserError("--config needs a JSON file");
  const configFile = args.config ? readJson(resolve(args.config)) : {};
  const config = fragmentQualityConfig(args.profile, configFile);
  const { tl } = await prepareRenderTimeline(project, { writeTimeline: false });
  for (const id of Object.keys(config.sceneProfiles)) {
    if (!tl.scenes.some((scene) => scene.id === id)) throw new UserError(`unknown fragment quality scene: ${id}`);
  }
  const output = project.p("out", "fragment-quality");
  mkdirSync(output, { recursive: true });
  const dir = mkdtempSync(join(output, "run-"));
  const wantsOverlays = args.withOverlays === true || project.config.render?.withOverlays === true;
  const renderCandidate = (timeline, name, options = {}) => renderCut(project, timeline,
    { concurrency: args.concurrency, ...options, out: join(dir, name) }, undefined, { qualityCandidate: true });
  const baseline = "before.mp4";
  const beforeFile = await renderCandidate(tl, baseline, { withOverlays: wantsOverlays });
  const initial = await measureFragments(beforeFile, tl, tl.scenes, 0, config);
  const fragments = [];
  const chosen = new Map();
  for (const [i, scene] of tl.scenes.entries()) {
    const before = initial[i], attempts = [];
    let best = before;
    const direction = tl.soundDirection?.scenes.find(({ sceneId }) => sceneId === scene.id);
    let outcome = before.verdict === "low" ? "retries disabled" : before.verdict;
    for (let attempt = 1; best.verdict === "low" && attempt <= config.maxRetries; attempt++) {
      const redo = fragmentRedo(scene, tl.music, direction, before, config, attempt);
      const actions = { ...chosen.get(scene.id), ...Object.fromEntries(Object.entries(redo).filter(([key]) =>
        key === "camera" ? best.checks.static === "fail" || best.checks.novelty === "fail" : best.checks.balance === "fail")) };
      if (!Object.keys(actions).length) { outcome = "no safe redo available"; break; }
      if (attempts.some((trial) => JSON.stringify(trial.actions) === JSON.stringify(actions))) break;
      const candidate = keepMusicMetadata(tl, applyFragmentRedos(tl, new Map([[scene.id, actions]])));
      const file = `trial-${i + 1}-${attempt}.mp4`;
      try {
        const part = await renderCandidate(candidate, file, { frames: `${before.from}-${before.to - 1}` });
        const [result] = await measureFragments(part, candidate, [candidate.scenes[i]], before.from, config);
        const accepted = retryPasses(best, result);
        attempts.push({ attempt, file, actions, result, accepted });
        if (accepted) {
          chosen.set(scene.id, actions);
          best = result;
        }
      } catch (error) {
        attempts.push({ attempt, file, actions, error: error.message, accepted: false });
      }
      outcome = best.verdict === "pass" ? "resolved in trial" : chosen.has(scene.id) ? "partially improved in trial" : "no improvement accepted";
    }
    fragments.push({ before, after: before, best, attempts, outcome });
  }
  let cleanMaster = baseline;
  let decision = "Baseline kept; no fragment redo cleared the acceptance checks.";
  if (chosen.size) {
    const candidate = keepMusicMetadata(tl, applyFragmentRedos(tl, chosen));
    try {
      const file = await renderCandidate(candidate, "after.mp4", { withOverlays: wantsOverlays });
      const after = await measureFragments(file, candidate, candidate.scenes, 0, config);
      if (fragments.every(({ best }, i) => noQualityRegression(best, after[i]))) {
        cleanMaster = "after.mp4";
        decision = "Redos kept after checking the complete cut.";
        fragments.forEach((fragment, i) => { fragment.after = after[i]; });
      } else {
        decision = "Baseline kept: final cut regressed after combining the selected redos.";
      }
    } catch (error) {
      decision = `Baseline kept: final cut could not be verified (${error.message}).`;
    }
  }
  const overlays = wantsOverlays ? cleanMaster.replace(/\.mp4$/, ".with-overlays.mp4") : undefined;
  writeFragmentQualityReport(dir, { version: 1, fps: tl.fps, config, baseline, cleanMaster, overlays, decision, fragments });
  log(`fragment quality: ${decision} → ${relative(project.root, join(dir, "report.md"))}`);
}

export async function versions(args) {
  const project = loadProject();
  const renders = readRenders(project);
  if (args.json) return console.log(JSON.stringify(renders, null, 2));
  if (!renders.length) return log("no renders yet; run: onevideo render [--draft] [--scenes a,b]");
  for (const r of renders) {
    const kind = [r.draft ? "draft" : "full", r.part ? "part" : null].filter(Boolean).join("+");
    const span = r.part ? `from ${r.offset}s, ${r.frames[1] - r.frames[0] + 1}f${r.scenes ? ` ${r.scenes.join(",")}` : ""}` : "whole";
    log(`  ${`v${r.v}`.padEnd(5)} ${localStamp(r.at)}  ${kind.padEnd(10)} ${span.padEnd(20)} tl ${r.timeline ?? "—".padEnd(12)}  ${r.pruned ? "(pruned) " : ""}${r.note ?? ""}`);
  }
  log(`compare two: onevideo sheet --video v${renders.at(-1).v} --vs v${renders.at(-2)?.v ?? renders.at(-1).v}`);
}

// One JPEG per scene and fraction of it (--at 0.7 or a list 0.3,0.6,0.9; a list adds the fraction to the name).
async function renderStills(project, tl, { dir, only = null, ats = [0.7], probeOverlays = false, probeContrast = false, keyFrames = false, visualOnly = false, saveLayoutProbe = true }) {
  if (ats.some((a) => !Number.isFinite(a) || a < 0 || a > 1)) throw new UserError(`--at takes fractions 0–1, got "${ats.join(",")}"`);
  mkdirSync(dir, { recursive: true });
  const shots = [], extras = [];
  for (const [i, s] of tl.scenes.entries()) {
    if (only && !only.includes(s.id)) continue;
    for (const at of ats) {
      const frame = s.from + Math.min(s.durationInFrames - 1, Math.floor(s.durationInFrames * at));
      const file = join(dir, `${String(i + 1).padStart(2, "0")}-${s.id}${ats.length > 1 ? `@${at}` : ""}.jpg`);
      shots.push({ scene: s.id, at, t: +(frame / tl.fps).toFixed(2), file, frame });
    }
    if (probeOverlays) extras.push(...overlayProbeFrames(s, tl.fps, shots.filter((shot) => shot.scene === s.id).map((shot) => shot.frame)).map((frame) => ({ frame, scene: s.id })));
  }
  if (!shots.length) return { shots, probe: [], contrast: probeContrast && await contrastReport(tl, [], frameRgb) };
  // One bundle for the batch; each frame also reports where its stickers and text landed.
  const tmp = mkdtempSync(join(tmpdir(), "onevideo-stills-"));
  try {
    const job = join(tmp, "job.json"), out = join(tmp, "probe.json");
    const base = [
      ...shots.map((sample) => ({ ...sample, reason: "scene-fraction" })),
      ...extras.map((sample) => ({ ...sample, reason: "sticker" })),
    ];
    const samplePlan = keyFrames ? portraitStillsSamples(tl, base, only) : probeContrast && previewSamples(tl, base);
    const frames = samplePlan
      ? samplePlan.frames.map(({ frame, scene, file }) => ({ frame, scene, file: file ?? join(dir, `sample-${frame}.jpg`) }))
      : [...shots.map(({ frame, file, scene }) => ({ frame, file, scene })), ...extras.map(({ frame, scene }) => ({ frame, scene, file: join(tmp, `overlay-${frame}.jpg`) }))];
    const props = visualOnly ? join(tmp, "props.json") : project.paths.timeline;
    if (visualOnly) writeJson(props, { ...tl, music: null, sfx: [], scenes: tl.scenes.map((scene) => ({ ...scene, audio: null })) });
    writeFileSync(job, JSON.stringify({ entry: ENTRY, composition: COMPOSITION, props, publicDir: project.p("public"), scale: 0.5, probe: true, ...(probeContrast && { contrastDir: tmp }), frames, out }));
    await run(process.execPath, [join(TEMPLATE_DIR, "stills.mjs"), job], { cwd: TEMPLATE_DIR, stdio: "inherit" });
    const records = readJson(out);
    if (samplePlan) {
      if (records.length !== frames.length || records.some((record, i) => record.frame !== frames[i].frame || (probeContrast && !Array.isArray(record.regions)))) {
        throw new UserError("preview probe returned incomplete or mismatched frame records");
      }
      const files = new Map(frames.map(({ frame, file }) => [frame, file]));
      for (const shot of shots) shot.file = files.get(shot.frame);
    }
    const probe = probeIssues(records, tl, { variant: project.aspect ?? null });
    if (saveLayoutProbe) saveProbe(project, tl.aspect, probe);
    const contrast = probeContrast && await contrastReport(tl, records.map((r) => ({ ...r, file: relative(project.root, r.file) })), frameRgb, samplePlan);
    return { shots, probe, contrast, coverage: samplePlan?.coverage };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export async function stills(args, { fragment } = {}) {
  const project = withAspect(loadProject(), args.aspect);
  if (fragment) requireFragmentApproval(project);
  requireProjectRenderer(project);
  let plan;
  if (fragment) {
    plan = loadPlan(project, { target: fragment });
    if (plan.fragments[0]?.continueVisualState) throw new UserError("this fragment inherits the preceding world; use onevideo fragment render for the authoritative appearance");
    if (!plan.fragmentIssues.some((i) => i.level === "error")) await ensureClipFrames(project, { log, fragment });
  } else {
    await ensureClipFrames(project, { log });
    await ensureVariantTimings(project, { reuseOnly: true });
  }
  const tl = freshTimeline(project, { force: Boolean(args.force), visualOnly: true, plan });
  const dir = join(project.paths.out, "stills", ...(fragment ? [fragment] : []), ...(project.aspect ? [aspectTag(project.aspect)] : []));
  const { probe, coverage } = await renderStills(project, tl, { dir, only: !fragment && typeof args.scene === "string" ? args.scene.split(",") : null, ats: args.at !== undefined ? String(args.at).split(",").map(Number) : [0.7], probeOverlays: args.at === undefined, keyFrames: tl.aspect === "9:16" && Boolean(args.keyFrames), visualOnly: true, saveLayoutProbe: !fragment });
  for (const c of coverage ?? []) {
    if (c.status !== "sampled") warn(`[portrait-coverage] scene "${c.scene}" ${c.kind} at ${c.start.toFixed(2)}–${c.end.toFixed(2)}s: no stable sample after reveal`);
  }
  printIssues(probe);
}

// The pre-render review: every scene as the render will show it (early and late in the scene, so
// overlays that come in on a cue are caught), tiled into out/qc/preview-NN.jpg. The user approves
// this (onevideo approve preview) before the full render; it goes stale when the timeline changes.
export const PREVIEW_AT = [0.3, 0.8];

async function saveContrastCrops(project, report) {
  const failures = report.evidence?.findings.filter((f) => f.id === "contrast") ?? [];
  if (!failures.length) return;
  const dir = join(project.paths.out, "preview", "findings");
  mkdirSync(dir, { recursive: true });
  const stream = (await ffprobe(project.p(failures[0].evidence[0].file))).streams.find((x) => x.codec_type === "video");
  const { width, height } = stream;
  for (const [i, finding] of failures.entries()) {
    const [{ file, box }] = finding.evidence;
    const [x0, y0, x1, y1] = [Math.max(0, Math.floor(box[0] * width) - 6), Math.max(0, Math.floor(box[1] * height) - 6),
      Math.min(width, Math.ceil(box[2] * width) + 6), Math.min(height, Math.ceil(box[3] * height) + 6)];
    const crop = join(dir, `contrast-f${finding.fromFrame}-${i + 1}.png`);
    try {
      await ffmpeg(["-v", "error", "-i", project.p(file), "-frames:v", "1", "-vf", `crop=${x1 - x0}:${y1 - y0}:${x0}:${y0}:exact=1`, "-y", crop]);
      finding.evidence.push({ file: relative(project.root, crop) });
    } catch {
      warn(`[contrast] could not save crop for frame ${finding.fromFrame}; inspect ${file}`);
    }
  }
}

export async function preview(args) {
  const project = loadProject();
  requireFragmentApproval(project);
  requireFragmentApproval(project, "storyboard");
  requireProjectRenderer(project);
  await ensureClipFrames(project, { log });
  await prepareRenderBeats(project, { log });
  const tl = prepareCutTimeline(project, { force: Boolean(args.force) });
  await writePreview(project, tl, args);
}

async function writePreview(project, tl, args = {}) {
  const dir = join(project.paths.out, "preview");
  rmSync(dir, { recursive: true, force: true });
  const manifest = project.p("plan", "preview.json");
  const contrastPath = join(project.paths.out, "qc", "contrast.json");
  rmSync(manifest, { force: true });
  rmSync(contrastPath, { force: true });
  const inputs = previewInputs(project.root, tl);
  const ats = args.at !== undefined ? String(args.at).split(",").map(Number) : PREVIEW_AT;
  const { shots, probe, contrast } = await renderStills(project, tl, { dir, ats, probeOverlays: true, probeContrast: true });
  const defaultFrames = new Set(shots.map(({ frame }) => frame));
  const fxShots = (contrast.evidence?.samples ?? []).filter(({ frame, reasons }) => !defaultFrames.has(frame) && reasons.includes("fx"))
    .map(({ frame, scene, file }) => ({ frame, scene, file: join(project.root, file), t: +(frame / tl.fps).toFixed(2) }));
  const cells = [...shots, ...fxShots].sort((a, b) => a.frame - b.frame);
  const sheets = await writeImageSheets(cells, join(project.paths.out, "qc"), { prefix: "preview", cols: ats.length * 2 });
  const { issues } = checkProject(project, { needTimings: true });
  printIssues(probe);
  const layout = [...issues.filter((i) => i.gate === "layout" || i.gate === "rhythm"), ...probe].map((i) => `${i.level}: ${i.msg}`);
  await saveContrastCrops(project, contrast);
  writeJson(contrastPath, { timeline: productsHash(project.root, ["plan/timeline.json"]), ...contrast });
  printIssues(contrastIssues(contrast, tl.fps));
  for (const item of (contrast.evidence?.findings ?? [])) {
    if (item.id !== "preview-coverage" || !(item.status === "warn" || item.hint.startsWith("fx: "))) continue;
    warn(`[preview-coverage] ${item.scene}${item.fromFrame === undefined ? "" : ` at frame ${item.fromFrame}`}: ${item.hint}`);
  }
  for (const s of sheets) log(`✓ ${relative(project.root, s.file)}  ${s.cols}×${s.rows}, ${ats.length} default cell(s) per scene${fxShots.length ? " plus FX samples" : ""}, in scene order`);
  log(`contrast: ${relative(project.root, contrastPath)}`);
  if (!contrast.pass) throw new UserError("preview text contrast failed; fix the findings above and run onevideo preview again");
  const preview = {
    timeline: productsHash(project.root, ["plan/timeline.json"]),
    at: new Date().toISOString(),
    sheets: sheets.map((s) => relative(project.root, s.file)),
    scenes: tl.scenes.map((s) => ({ id: s.id, type: s.type, start: s.start, stills: cells.filter((x) => x.scene === s.id).map((x) => relative(project.root, x.file)) })),
    reports: [
      relative(project.root, contrastPath),
      ...(contrast.evidence?.findings ?? []).flatMap((finding) => (finding.evidence ?? []).map(({ file }) => file)),
      ...(contrast.evidence?.samples ?? []).flatMap(({ file }) => file ? [file] : []),
    ],
    layout,
    inputs,
  };
  if (JSON.stringify(inputs) !== JSON.stringify(previewInputs(project.root, tl))) {
    throw new UserError("render inputs changed while making the preview; run: onevideo preview");
  }
  writeJson(manifest, { ...preview, evidence: previewEvidence(project.root, preview) });
  log(`next: show the preview sheet(s) to the user; once they sign off: onevideo approve preview, then onevideo render`);
}

export async function studio(args) {
  const project = loadProject();
  requireProjectRenderer(project);
  await ensureClipFrames(project, { log });
  await prepareRenderBeats(project, { log });
  freshTimeline(project, { force: true });
  await run(REMOTION_BIN, ["studio", ENTRY, ...commonFlags(project), ...(args.port ? [`--port=${args.port}`] : [])], { cwd: TEMPLATE_DIR, stdio: "inherit" });
}

export async function qc(args = {}) {
  const project = loadProject();
  if ("aspect" in args) {
    if (typeof args.aspect !== "string" || !args.aspect.trim()) {
      throw new UserError("--aspect requires a value such as 9:16");
    }
    if (args.video) throw new UserError("cannot combine --aspect and --video in qc");
    const variant = withAspect(project, args.aspect.trim());
    if (variant.aspect) return reviewAspectRender(variant);
  }
  return reviewRender(project, args.video);
}

async function reviewAspectRender(project) {
  const aspect = project.aspect;
  const tag = aspectTag(aspect);
  const video = project.p(aspectVideoPath(project, aspect));
  if (!existsSync(video)) throw new UserError(`no ${aspect} video at ${video}; run: onevideo render --aspect ${aspect}`);
  const tl = readJson(project.paths.timeline);
  const subject = aspectReviewSubject(project, aspect);
  const bounds = readQcBounds(video);
  const timelineMatches = bounds?.timeline === timelineHash(tl) && Boolean(subject.mainTimeline) && bounds?.mainTimeline === subject.mainTimeline;
  const outDir = join(project.paths.out, "qc", tag);
  const review = await runQc({ video, timeline: tl, outDir, bounds,
    readVoice: (file) => readWav(project.p("public", file)), thresholds: project.config.qc,
    offset: 0, trustTransitions: timelineMatches });
  markPersonalReview(review, project.config, bounds);
  const { fps } = review.probe;
  const { findings, ...sampling } = review.visual;
  delete review.visual;
  review.evidence = qcEvidence(findings.map(({ from, to, id, status, reason, threshold, confirmed, files }) => ({
    id, status, ...(reason && { reason }), threshold, measurement: { duration: (to - from) / fps, ...(confirmed !== undefined && { confirmed }) },
    ...(timelineMatches ? frameLocation(tl, from, to, 0) : { fileFrame: from }),
    evidence: files.map(({ frame, file }) => ({ fileFrame: frame, file: relative(project.root, file) })),
    hint: id === "black-frames" ? "Inspect both sides of the dark interval for missing picture." : "Check whether the subject intentionally holds still.",
  })), { aspect: tl.aspect, fps, timeline: productsHash(project.root, [aspectTimelinePath(aspect)]),
    timelineMatches, ...(!timelineMatches && { limitation: `Render is not linked to ${aspectTimelinePath(aspect)}; re-render with --aspect ${aspect}.` }), sampling });
  const reportPath = project.p(aspectReviewPath(aspect));
  if (JSON.stringify(aspectReviewSubject(project, aspect)) !== JSON.stringify(subject)) {
    throw new UserError(`the ${aspect} cut or timeline changed during QC; run: onevideo qc --aspect ${aspect}`);
  }
  writeJson(reportPath, { ...review, subject });
  const icon = { pass: "✓", warn: "⚠", fail: "✗", not_checked: "–" };
  for (const c of review.checks) log(`${icon[c.status]} ${c.id.padEnd(22)} ${c.detail}`);
  for (const finding of review.evidence.findings) log(`${icon[finding.status]} ${finding.id} · ${finding.scene ?? finding.scenes?.join(", ") ?? "file"} · frame ${finding.fromFrame ?? finding.fileFrame} → ${finding.evidence[0]?.file}`);
  const framesRel = relative(project.root, join(outDir, "frames"));
  log(`verdict: ${review.verdict.toUpperCase()} · ${review.frames.length} review frames in ${framesRel}/ → ${relative(project.root, reportPath)}`);
  if (timelineMatches) log(`next: look at every frame in ${framesRel}/ before approving review: onevideo approve review --aspect ${aspect}`);
  else warn(`this ${aspect} report is diagnostic only: the render is not linked to ${aspectTimelinePath(aspect)}; run: onevideo render --aspect ${aspect}, then: onevideo qc --aspect ${aspect}`);
  if (review.verdict === "fail") process.exitCode = 1;
  return review;
}

async function reviewRender(project, requestedVideo) {
  const main = videoPath(project);
  const selected = requestedVideo ? resolveVideo(project, requestedVideo) : { file: main, entry: resolveVideo(project, main).entry };
  const { file: video } = selected;
  if (!existsSync(video)) throw new UserError(`no video at ${video}; run: onevideo render`);
  let { entry } = selected;
  if (!entry) {
    const logged = readRenders(project).findLast((r) => r.alias && project.p(r.alias) === video);
    if (logged && !logged.pruned) {
      const version = project.p(logged.file);
      if (existsSync(version) && statSync(video).size === statSync(version).size) {
        const [aliasHash, versionHash] = await Promise.all([sha256File(video), sha256File(version)]);
        if (aliasHash.sha256 === versionHash.sha256) entry = logged;
      }
    }
  }
  const offset = entry?.offset ?? 0;
  // Only the main cut's report is the review stage's product (and records which render it was);
  // another version's report goes beside its own frames, so it can never be approved for publishing.
  const isMain = video === main || sameFile(video, main);
  const subject = isMain ? reviewSubject(project) : null;
  const timelinePath = entry?.aspect ? aspectTimelinePath(entry.aspect) : "plan/timeline.json";
  const tl = readJson(project.p(timelinePath));
  const outDir = isMain ? join(project.paths.out, "qc") : join(project.paths.out, "qc", entry?.v && !entry.overlay ? `v${entry.v}` : basename(video, ".mp4"));
  const version = isMain && !entry?.part && !entry?.draft && /^out\/versions\/v\d+\.mp4$/.test(entry?.file) && project.p(entry.file);
  const verifiedVersion = version && subject?.sha256 && subject.sha256 === entry.sha256 && existsSync(version) &&
    (sameFile(main, version) || fileSha256(version) === subject.sha256);
  const timelineMatches = entry?.timeline === timelineHash(tl) && (!isMain || Boolean(verifiedVersion));
  const partFrames = entry?.part ? entry.frames : null;
  const offsetFrame = timelineMatches && partFrames ? partFrames[0] : Math.round(offset * tl.fps);
  const bounds = readQcBounds(video);
  const review = await runQc({ video, timeline: tl, outDir, bounds,
    readVoice: (file) => readWav(project.p("public", file)), thresholds: project.config.qc,
    offset: timelineMatches ? offsetFrame / tl.fps : offset, partFrameCount: partFrames ? partFrames[1] - partFrames[0] + 1 : undefined,
    trustTransitions: timelineMatches });
  markPersonalReview(review, project.config, entry, bounds);
  const { fps } = review.probe;
  const { findings, ...sampling } = review.visual;
  delete review.visual;
  review.evidence = qcEvidence(findings.map(({ from, to, id, status, reason, threshold, confirmed, files }) => ({
    id, status, ...(reason && { reason }), threshold, measurement: { duration: (to - from) / fps, ...(confirmed !== undefined && { confirmed }) },
    ...(timelineMatches ? frameLocation(tl, offsetFrame + from, offsetFrame + to, offsetFrame) : { fileFrame: from }),
    evidence: files.map(({ frame, file }) => ({ fileFrame: frame, file: relative(project.root, file) })),
    hint: id === "black-frames" ? "Inspect both sides of the dark interval for missing picture." : "Check whether the subject intentionally holds still.",
  })), { aspect: tl.aspect, fps, timeline: productsHash(project.root, [timelinePath]),
    timelineMatches, ...(!timelineMatches && { limitation: "Render is not linked to this timeline; finding frames are file-local." }), sampling });
  const reportPath = isMain ? project.paths.review : join(outDir, "review.json");
  if (isMain && (JSON.stringify(reviewSubject(project)) !== JSON.stringify(subject) ||
      (verifiedVersion && !sameFile(main, version) && (!existsSync(version) || fileSha256(version) !== subject.sha256)))) {
    throw new UserError("the main cut, its version, or the timeline changed during QC; run: onevideo qc");
  }
  writeJson(reportPath, isMain ? { ...review, subject: { ...subject, ...(verifiedVersion && { version: entry.file }) } } : review);
  const icon = { pass: "✓", warn: "⚠", fail: "✗", not_checked: "–" };
  for (const c of review.checks) log(`${icon[c.status]} ${c.id.padEnd(22)} ${c.detail}`);
  for (const finding of review.evidence.findings) log(`${icon[finding.status]} ${finding.id} · ${finding.scene ?? finding.scenes?.join(", ") ?? "file"} · frame ${finding.fromFrame ?? finding.fileFrame} → ${finding.evidence[0]?.file}`);
  const framesRel = relative(project.root, join(outDir, "frames"));
  log(`verdict: ${review.verdict.toUpperCase()} · ${review.frames.length} review frames in ${framesRel}/ → ${relative(project.root, reportPath)}`);
  if (isMain && timelineMatches) log(`next: look at every frame in ${framesRel}/ before approving review`);
  else if (isMain) warn("this report is diagnostic only: the main cut is not linked to this timeline and a verified version; render, then run QC again");
  else log(`not the main cut (${relative(project.root, main)}): this report is for comparison and does not count as the review`);
  if (review.verdict === "fail") process.exitCode = 1;
  return review;
}

const personalUse = (...records) => records.some((record) => record?.usage === "personal");

function markPersonalReview(review, ...records) {
  if (!personalUse(...records)) return;
  review.usage = "personal";
  log("personal use only · not for publishing");
}

function requirePublishableUsage(...records) {
  if (personalUse(...records)) throw new UserError("personal-use cuts cannot be published");
}

// Publishing needs the human review sign-off on the current QC report (onevideo approve review).
export async function publish(args = {}) {
  const project = loadProject();
  requirePublishableUsage(project.config);
  if (args.webOnly) return publishWeb(project, args);
  const tl = readJson(project.paths.timeline);
  const script = readJson(project.paths.script);
  const research = existsSync(project.paths.research) ? readJson(project.paths.research) : null;
  const review = existsSync(project.paths.review) ? readJson(project.paths.review) : null;
  if (!review) throw new UserError("no QC review yet; run: onevideo qc");
  const main = videoPath(project);
  requirePublishableUsage(review, resolveVideo(project, main).entry, readQcBounds(main));
  if (review.verdict === "fail") throw new UserError("QC verdict is FAIL; fix and re-render before publishing");
  const reviewStage = stageStatus(project, pipelineDef(project.config.pipeline, project.config)).find((s) => s.id === "review");
  if (reviewStage?.status !== "approved") {
    const why = reviewStage?.reason ? ` (${reviewStage.reason})` : "";
    throw new UserError(`review stage is ${reviewStage?.status ?? "missing"}${why}; look at out/qc/frames/, then: onevideo approve review`);
  }
  const kit = buildPublishKit({ timeline: tl, research, config: project.config, script });
  const plannedFormats = planPublishFormats(project, args.formats);
  if (plannedFormats.length) requireDirectorIntentApproval(project);
  const formats = verifyPublishFormats(project, plannedFormats);
  const dir = join(project.paths.out, "publish");
  mkdirSync(dir, { recursive: true });
  kit.publish.formats = publishFormats(project, dir, formats);
  for (const [name, content] of Object.entries(kit.files)) writeFileSync(join(dir, name), content);
  // The cut being published (as the version file the archive holds) and a poster frame from it:
  // the player site reads both from the drive.
  kit.publish.video = review.subject.version;
  kit.publish.videoSha256 = review.subject.sha256;
  kit.publish.timelineSha256 = review.subject.timeline;
  kit.publish.captionsSha256 = captionFileHashes(kit.files, {
    ...kit.publish, srt: "captions.srt", vtt: "captions.vtt",
  });
  const cut = project.p(kit.publish.video);
  kit.publish.rendered = readRenders(project).find((r) => r.file === kit.publish.video)?.at ?? statSync(cut).mtime.toISOString();
  try {
    await ffmpeg(["-v", "error", "-y", "-ss", posterTime(kit.publish).toFixed(2), "-i", cut, "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "3", join(dir, "poster.jpg")]);
    kit.publish.poster = "out/publish/poster.jpg";
  } catch (e) {
    warn(`no poster frame (${String(e.message).split("\n")[0]}); the player site skips this video until publish makes one`);
  }
  // Lighter tiers of the cut for the player site (out/publish/web-*.mp4), archived with the kit.
  if (!args.noWeb) {
    try { kit.publish.renditions = await webRenditions({ root: project.root, main: cut, dir, probe: ffprobe, encode: ffmpeg, log }); }
    catch (e) { warn(`no web renditions (${String(e.message).split("\n")[0]}); the player site plays the full cut only`); }
  }
  requirePublishedBytes(cut, kit.publish.videoSha256);
  const obsolete = obsoleteOptionalCaptionFiles(readJson(project.paths.publish, null), kit.publish);
  forgetArchivedFiles(project.root, obsolete.map((file) => `out/publish/${file}`));
  for (const file of obsolete) rmSync(join(dir, file), { force: true });
  writeJson(project.paths.publish, kit.publish);
  for (const w of kit.publish.warnings) warn(w);
  for (const cut of [kit.publish, ...kit.publish.formats]) {
    for (const track of [cut.ass?.source, cut.ass?.translation].filter(Boolean)) {
      for (const reason of track.degradations) warn(`${track.file}: ${reason}`);
    }
  }
  log(`publish kit → ${dir} (${[...Object.keys(kit.files), ...(kit.publish.poster ? ["poster.jpg"] : [])].join(", ")})${kit.publish.video ? ` · cut ${kit.publish.video}` : ""}`);
  if (args.stems) await prepareStems(loadProject(), { publish: true, video: kit.publish.video ? cut : undefined });
  // The published cut and everything behind it go to the archive when one is configured.
  if (driveConfig() && !args.noArchive) {
    try { await archiveProject(project, { stems: Boolean(args.stems), log, warn }); }
    catch (e) { warn(`archive: ${e.message}; run onevideo archive again`); }
  }
}

// --web-only: the web renditions of the cut already published (publish.json `video`), nothing else
// rebuilt; an existing verified publication does not need a second review.
async function publishWeb(project, args) {
  if (!existsSync(project.paths.publish)) throw new UserError("nothing published yet; run: onevideo publish");
  const pub = readJson(project.paths.publish);
  if (!pub.video) throw new UserError("plan/publish.json names no cut; run: onevideo publish");
  const main = join(project.root, pub.video);
  if (!existsSync(main)) throw new UserError(`${pub.video} is not here; run: onevideo restore ${pub.video}`);
  requirePublishableUsage(pub, resolveVideo(project, main).entry, readQcBounds(main));
  requirePublishedBytes(main, pub.videoSha256);
  const dir = join(project.paths.out, "publish");
  mkdirSync(dir, { recursive: true });
  pub.renditions = await webRenditions({ root: project.root, main, dir, probe: ffprobe, encode: ffmpeg, log });
  requirePublishedBytes(main, pub.videoSha256);
  writeJson(project.paths.publish, pub);
  log(`web renditions of ${pub.video}: ${pub.renditions.map((r) => r.q).join(", ") || "none (the cut is under 480p)"}`);
  if (driveConfig() && !args.noArchive) {
    try { await archiveProject(project, { log, warn }); }
    catch (e) { warn(`archive: ${e.message}; run onevideo archive again`); }
  }
}

function requirePublishedBytes(file, sha256) {
  if (!sha256 || !existsSync(file) || fileSha256(file) !== sha256) {
    throw new UserError("the published cut is missing, lacks a verified hash, or no longer matches the QC-approved bytes; restore it or rerun QC and publish");
  }
}

// Other sizes of the same cut for other platforms (9:16 for short-video apps, 1:1 / 4:5 for feeds).
// Every included variant (requested via --formats or already rendered at out/<name>.<w>x<h>.mp4)
// must have its own current, passing, human-approved QC review; publish never silently renders or
// ships an unreviewed, stale, or tampered variant.
function planPublishFormats(project, spec) {
  const main = project.config.aspect ?? "16:9";
  const asked = spec && spec !== true ? String(spec).split(",").map((s) => s.trim()).filter(Boolean) : [];
  for (const a of asked) if (!DIMENSIONS[a]) throw new UserError(`--formats "${a}": one of ${Object.keys(DIMENSIONS).join(", ")}`);
  const formats = [];
  for (const aspect of Object.keys(DIMENSIONS).filter((a) => a !== main)) {
    const tag = aspectTag(aspect), file = join(project.paths.out, `${project.config.name}.${tag}.mp4`);
    const exists = existsSync(file);
    if (exists || asked.includes(aspect)) formats.push({ aspect, file, tag, exists });
  }
  return formats;
}

function verifyPublishFormats(project, formats) {
  return formats.map((entry) => {
    const { aspect, file, exists } = entry;
    if (!exists) {
      throw new UserError(`${aspect} variant is missing (${relative(project.root, file)}); run: onevideo render --aspect ${aspect}, then: onevideo qc --aspect ${aspect}, inspect frames, and: onevideo approve review --aspect ${aspect}`);
    }
    requirePublishableUsage(readJson(project.p(aspectReviewPath(aspect)), null), readQcBounds(file));
    const status = aspectReviewStatus(project, aspect);
    if (status.status !== "approved") {
      throw new UserError(`${aspect} variant cannot be published (${status.status}): ${status.reason}`);
    }
    const variantTimeline = withAspect(project, aspect).paths.timeline;
    if (!existsSync(variantTimeline) || fileSha256(variantTimeline) !== status.subject.timeline) {
      throw new UserError(`${aspect} variant timeline (${relative(project.root, variantTimeline)}) does not match its approved QC report; re-render and re-verify ${aspect}`);
    }
    requirePublishedBytes(file, status.subject.sha256);
    return { ...entry, status };
  });
}

function publishFormats(project, dir, formats) {
  const out = [];
  for (const { aspect, file, tag, status } of formats) {
    const tl = readJson(withAspect(project, aspect).paths.timeline);
    const srt = `captions.${tag}.srt`, vtt = `captions.${tag}.vtt`;
    const { files, captionTracks } = optionalCaptionTrack(tl.captions, tag);
    const { files: assFiles, ass } = optionalAssTracks(tl, project.config.publish?.exportAss, tag);
    const tracks = { [srt]: toSrt(tl.captions.items), [vtt]: toVtt(tl.captions.items), ...files, ...assFiles };
    for (const [name, content] of Object.entries(tracks)) writeFileSync(join(dir, name), content);
    requirePublishedBytes(file, status.subject.sha256);
    log(`${aspect} → ${relative(project.root, file)} (captions.${tag}.srt)`);
    out.push({
      aspect,
      file: relative(project.root, file),
      sha256: status.subject.sha256,
      width: tl.width,
      height: tl.height,
      timelineSha256: status.subject.timeline,
      review: status.report,
      captions: srt,
      captionsVtt: vtt,
      captionsSha256: captionFileHashes(tracks, { srt, vtt, ass, captionTracks }),
      ...(captionTracks && { captionTracks }),
      ...(ass && { ass }),
    });
  }
  return out;
}

// Voice, music and sound effects as separate WAVs at the mix's own levels (ducking included),
// so the cut can be remixed or re-voiced elsewhere; summed they give the published mix.
export async function stems(args = {}) {
  return prepareStems(withAspect(loadProject(), args.aspect), args);
}

async function prepareStems(project, args) {
  const main = project.aspect ? project.p("out", `${project.config.name}.${aspectTag(project.aspect)}.mp4`) : videoPath(project);
  const version = !project.aspect && (existsSync(main) ? mainVersion(project, main)
    : readRenders(project).findLast((r) => !r.draft && !r.part && !r.pruned && existsSync(project.p(r.file)))?.file);
  const video = args.video ? resolveVideo(project, args.video, main).file : version ? project.p(version) : main;
  const hasVideo = existsSync(video);
  const bounds = hasVideo && readQcBounds(video);
  if (hasVideo && bounds?.audioDelivery !== "remotion") {
    let bundle = await readDeliveryStems(video);
    const snapshot = !bundle && bounds?.audio;
    if (snapshot) {
      const timeline = readJson(project.paths.timeline, null);
      if (!timeline) throw new UserError("cannot regenerate stems without the compiled timeline; render the requested cut again");
      const cutId = project.aspect ? `main-${aspectTag(project.aspect)}` : "main";
      await regenerateDeliveryStems({ video, project, cutId, timeline, snapshot, frames: snapshot.frames });
      bundle = await readDeliveryStems(video);
    }
    if (bundle) {
      const groups = args.only ? String(args.only).split(",") : null;
      const dir = args.publish ? project.p("out", "publish", "stems") : bundle.dir;
      if (args.publish) mkdirSync(dir, { recursive: true });
      for (const { role, file } of bundle.report.tracks) {
        if (groups && !groups.includes(role)) continue;
        if (args.publish) copyFileSync(join(bundle.dir, file), join(dir, file));
        log(`✓ ${relative(project.root, join(dir, file))}`);
      }
      if (args.publish) copyFileSync(join(bundle.dir, "stems.json"), join(dir, "stems.json"));
      log(`stems → ${relative(project.root, dir)}/stems.json`);
      return;
    }
  }
  if (bounds?.audioDelivery !== "remotion" && (!args.publish || project.aspect || bounds?.audioDelivery === "external")) {
    throw new UserError("no matching stems or verified render manifest; render the requested cut again");
  }
  requireProjectRenderer(project);
  if (!existsSync(project.paths.timeline)) throw new UserError("no timeline yet; run: onevideo timeline");
  const tl = readJson(project.paths.timeline);
  const groups = stemGroups(tl).filter((g) => !args.only || String(args.only).split(",").includes(g));
  if (!groups.length) throw new UserError("the timeline plays no sound to split");
  const publishDir = project.p("out", "publish", "stems");
  const dir = project.aspect ? legacyAspectStemsPath(project.paths.out, aspectTag(project.aspect))
    : !args.publish && (args.video || existsSync(join(publishDir, "stems.json")))
      ? project.p("out", "stems", basename(video)) : publishDir;
  const videoHash = project.aspect && await sha256File(video);
  mkdirSync(dir, { recursive: true });
  if (existsSync(join(dir, "stems.json"))) {
    rmSync(join(dir, "stems.json"));
    rmSync(join(dir, "master.wav"), { force: true });
  }
  const tmp = mkdtempSync(join(tmpdir(), "ov-stem-"));
  try {
    for (const g of groups) {
      const props = join(tmp, `${g}.json`), file = join(dir, `${g}.wav`);
      writeJson(props, { ...tl, stem: g });
      await run(REMOTION_BIN, ["render", ENTRY, COMPOSITION, file, `--props=${props}`, `--public-dir=${project.p("public")}`, "--codec=wav", "--log=error"], { cwd: TEMPLATE_DIR });
      log(`✓ ${relative(project.root, file)}`);
    }
    if (videoHash) {
      writeJson(join(dir, "stems.json"), { videoSha256: videoHash.sha256,
        tracks: groups.map((role) => ({ role, file: `${role}.wav` })) });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  log(`stems → ${relative(project.root, dir)}/ (${groups.join(", ")}; together they are the published mix)`);
}

// Missing licensed files are fetched, clips get their frame sequences, and depth / luma maps are
// made when the depth tools exist: subject-aware dives, word dodging and scrims all read them.
async function prepareMedia(project, context) {
  const { assets: { items = [] } } = projectMedia(project);
  if (!items.length && !existsSync(project.paths.assets)) return;
  if (items.some((a) => !assetFileExists(project.p("public"), a))) {
    const [w, h] = DIMENSIONS[project.config.aspect ?? "16:9"];
    await fetchProjectAssets(project, { aspect: w / h, context }, { log, warn });
  }
  await ensureClipFrames(project, { log });
  const { missing } = depthTools();
  if (missing) warn(`depth skipped: ${missing}; text dodging, scrims and subject dives fall back to defaults`);
  else await prepareDepth(project, {}, { log });
}

// Why the full render must wait for the preview, or null when it is approved for this timeline.
export function previewGate(project) {
  const row = stageStatus(project, pipelineDef(project.config.pipeline, project.config)).find((s) => s.id === "preview");
  if (!row || row.status === "approved") return null;
  if (row.status === "pending") return "no preview yet: run onevideo preview, show out/qc/preview-*.jpg to the user, then onevideo approve preview (or render --draft / --scenes to iterate)";
  if (row.status === "stale") return `the preview is stale (${row.reason ?? "it changed after approval"}); run onevideo preview again and get it approved`;
  return "the preview is waiting for the user: show out/qc/preview-*.jpg, then onevideo approve preview";
}

export async function build(args) {
  const project = loadProject();
  const profile = productionProfile(project.config, args);
  const { output } = profile;
  if (args.plan) {
    const plan = buildPlan(project, profile);
    if (args.json) log(JSON.stringify(plan, null, 2));
    else {
      log(`${plan.pipeline} · ${plan.mode} · ${plan.runtime} · ${plan.spendPolicy}`);
      for (const { id, action, reason } of plan.stages) log(`${id}: ${action} — ${reason}`);
    }
    return;
  }
  requireFragmentApproval(project);
  requireFragmentApproval(project, "storyboard");
  requireProjectRenderer(project);
  await prepareNarration(project, readJson(project.paths.script), { force: Boolean(args.forceTts), context: profile }, { log, warn });
  await prepareSoundtrack(loadProject(), { context: profile });
  await prepareMedia(loadProject(), profile);
  await prepareRenderBeats(project, { context: profile, log });
  const tl = prepareCutTimeline(project);
  const previewCurrent = output !== "draft" && reusablePreview(project);
  if (output === "preview" || (output === "release" && (!previewCurrent || previewGate(project)))) {
    await recordAudioManifest(project, tl);
    if (!previewCurrent) await writePreview(project, tl);
    else log(`reusing current preview: ${previewGate(project) ?? "already approved"}`);
    return;
  }
  await renderCut(project, tl, { draft: output === "draft", concurrency: args.concurrency, legacyAudio: args.legacyAudio, withOverlays: args.withOverlays });
  if (output === "draft") return;
  const review = await reviewRender(loadProject());
  if (review.verdict !== "fail") log(review.usage === "personal"
    ? "next: review out/qc/frames/ (personal use only)"
    : "next: review out/qc/frames/, then: onevideo approve review && onevideo publish");
}

export async function doctor() {
  const checks = [];
  const add = (ok, name, detail) => checks.push([ok, name, detail]);
  const major = Number(process.versions.node.split(".")[0]);
  add(major >= 20, "node", `v${process.versions.node} (need ≥ 20)`);
  try { execFileSync("curl", ["--version"], { stdio: "pipe" }); add(true, "curl", "available"); } catch { add(false, "curl", "not found (needed for API calls)"); }
  add(existsSync(REMOTION_BIN), "remotion", existsSync(REMOTION_BIN) ? TEMPLATE_DIR : `run: npm ci --prefix ${TEMPLATE_DIR}`);
  if (existsSync(REMOTION_BIN)) {
    try { await ffmpeg(["-version"]); add(true, "ffmpeg", "bundled with Remotion"); } catch (e) { add(false, "ffmpeg", e.message.split("\n")[0]); }
  }
  let cfg = {};
  try { cfg = loadProject().config; add(true, "project", cfg.name); } catch { add(true, "project", "not inside a project (ok)"); }
  const t = ttsConfig(cfg);
  if (t.provider === FISH_PROVIDER) {
    const key = Boolean(process.env.FISH_AUDIO_API_KEY?.trim());
    const fallback = Boolean(t.legacy && resolveApiKey(t.legacy.keyEnv, t.legacy.baseUrl)) || Boolean(t.fallbacks?.length);
    add(key || fallback, "tts key", key ? `${t.model}: found via env FISH_AUDIO_API_KEY`
      : "Fish Audio key missing: set FISH_AUDIO_API_KEY" + (fallback ? "; fallback configured (not tested)" : ""));
  } else if (t.provider === "mango") {
    const key = resolveApiKey(t.keyEnv, t.baseUrl);
    add(Boolean(key), "tts key", key ? `found via ${key.source}` : trustedKeyHost(t.baseUrl) ? `missing: set ${t.keyEnv}` : `missing: ${new URL(t.baseUrl).host} needs its own keyEnv variable`);
  } else add(true, "tts provider", `${t.provider} on ${t.device}; run: onevideo tts --sample to check synthesis`);
  add(true, "pexels", process.env.PEXELS_API_KEY ? "PEXELS_API_KEY set" : "optional; unset (NASA/Wikimedia/Openverse/Internet Archive still work)");
  add(existsSync(join(ONEVIDEO_ROOT, "template", "src", "index.ts")), "template", join(ONEVIDEO_ROOT, "template"));
  // Generation and review share the relay key; listing the model order is enough here (no calls).
  const genKey = (c) => resolveApiKey(c.keyEnv, c.baseUrl);
  const img = { ...IMAGE_DEFAULTS, ...cfg.image }, vid = { ...VIDEO_DEFAULTS, ...cfg.video }, llm = llmConfig(cfg);
  const models = (c) => [].concat(c.model ?? c.models).join(" → ");
  add(true, "generate", `optional; image ${models(img)}${genKey(img) ? "" : " (no key)"} · video ${models(vid)}${genKey(vid) ? "" : " (no key)"}`);
  add(true, "look", `optional; ${models(llm)}${genKey(llm) ? "" : " (no key)"}`);
  const depth = depthTools();
  add(true, "depth", depth.missing ? `optional; ${depth.missing}` : `${depth.py} + ${depth.model}`);
  const workers = workerHosts();
  add(true, "workers", workers.length ? `${workers.join(", ")} (render/build/depth/stills/publish --formats run there; --local to stay)` : "optional; unset (heavy commands run here; ONEVIDEO_WORKERS=host,…)");
  for (const [ok, name, detail] of checks) log(`${ok ? "✓" : "✗"} ${name.padEnd(9)} ${detail}`);
  if (checks.some(([ok]) => !ok)) process.exitCode = 1;
}

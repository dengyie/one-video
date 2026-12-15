// Stage state: a stage is "done" when its products exist, "approved" when a human signed off
// on the exact product contents (hash recorded), and "stale" when products changed after approval.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { previewEvidence, previewInputs } from "./preview-inputs.mjs";
import { DIRECTOR_INTENT, UserError, pipelineDef, readJson, writeJson } from "./project.mjs";
import { fileSha256 } from "./content-hash.mjs";
import { FRAGMENT_NARRATIVE_INPUTS, fragmentStoryboardProducts, hasFragments } from "./fragment-inputs.mjs";
import {
  applyUpstreamSelection, upstreamAppliedDependencies, upstreamAssetPath, upstreamBusyIssue, upstreamConfigIssue, upstreamIssueText,
  upstreamFileReader, upstreamManifestPath, upstreamMaterialsIssue, upstreamMediaHash, upstreamRequiresLocalInputs, upstreamRequiredApprovals, upstreamSelectionIssue, upstreamStage, withUpstreamWriteLock,
} from "./upstream-state.mjs";

// Paths enter the hash relative to the project root, so a moved or copied project keeps its approvals.
function hasProduct(root, path, h) {
  if (!existsSync(path)) return false;
  if (statSync(path).isDirectory()) {
    // An empty directory (e.g. a fresh out/) is not a product yet.
    const files = readdirSync(path).filter((f) => !f.startsWith(".")).sort();
    if (!files.length) return false;
    if (h) for (const f of files) hasProduct(root, join(path, f), h);
  } else h?.update(relative(root, path).split("\\").join("/")).update(readFileSync(path));
  return true;
}

export function productsHash(root, products) {
  const h = createHash("sha1");
  for (const p of products) if (!hasProduct(root, join(root, p), h)) return null;
  return h.digest("hex").slice(0, 16);
}

const usesUpstream = (project) => Object.hasOwn(project.config, "upstream");
const downstreamOfStoryboard = (stageId) => upstreamRequiredApprovals(stageId).includes("storyboard");

export function upstreamCommandStage(command, args = {}) {
  const assetPreparation = ["capture", "depth", "screen"].includes(command) ||
    (command === "assets" && ["suggest", "fetch", "cutout"].includes(args._?.[0]));
  const cutPreparation = ["build", "music", "bgm", "sfx", "narration", "mix", "timeline", "stills", "video-handoff",
    "preview", "render", "studio", "qc", "publish"].includes(command) ||
    (command === "fragment" && ["preview", "render"].includes(args._?.[0])) ||
    (command === "tts" && (!args.dry || args.sample || args.audition));
  return assetPreparation ? "script" : cutPreparation ? "storyboard" : null;
}

export function upstreamCommandIssue(project, command, args) {
  const stage = upstreamCommandStage(command, args);
  return stage && usesUpstream(project) ? upstreamConfigIssue(project.config, project.root) ?? upstreamStageApproval(project, stage).problem : null;
}

export function upstreamWorkerPolicy(project) {
  if (!usesUpstream(project)) return null;
  return upstreamRequiresLocalInputs(project) ? "local" : "exclude-private";
}

export function requireUpstreamCommand(project, command, args) {
  const problem = upstreamCommandIssue(project, command, args);
  if (problem) throw new UserError(upstreamIssueText(problem));
}

// Pipeline products may name the project's video: "out/{name}.mp4".
export const stageProducts = (project, stage) => hasFragments(project) && stage.id === "storyboard"
  ? fragmentStoryboardProducts(project)
  : [
  ...(stage.produces ?? []).map((p) => p.replaceAll("{name}", project.config.name)),
  ...(stage.id === "proposal" && project.config.directorIntent === true ? [DIRECTOR_INTENT, "plan/research.json"] : []),
  ...(usesUpstream(project) && stage.approval && upstreamStage(stage.id) ? [upstreamManifestPath(stage.id)] : []),
  ...(usesUpstream(project) && stage.approval && downstreamOfStoryboard(stage.id) ? [upstreamManifestPath("storyboard")] : []),
];

export function projectPipeline(project) {
  return fragmentStages(project, pipelineDef(project.config.pipeline, project.config));
}

function fragmentStages(project, pipeline) {
  if (!hasFragments(project) || pipeline.stages.some(({ id }) => id === "blueprint")) return pipeline;
  return { ...pipeline, stages: pipeline.stages.flatMap((stage) => {
    if (stage.id === "script") return [
      { ...stage, approval: false },
      { id: "blueprint", produces: FRAGMENT_NARRATIVE_INPUTS, approval: true },
    ];
    if (stage.id === "storyboard") return [{ ...stage, approval: true }];
    return [stage];
  }) };
}

export function fragmentUpstreamIssue(project) {
  const problem = upstreamConfigIssue(project.config, project.root);
  return problem ? upstreamIssueText(problem) : null;
}

export function requireFragmentApproval(project, stage = "blueprint") {
  if (!hasFragments(project)) return;
  const problem = fragmentUpstreamIssue(project);
  if (problem) throw new UserError(problem);
  const products = stage === "blueprint" ? FRAGMENT_NARRATIVE_INPUTS : fragmentStoryboardProducts(project);
  const hash = products.length && productsHash(project.root, products);
  if (!hash || loadState(project).stages[stage]?.hash !== hash) {
    const inputs = stage === "blueprint" ? "plan/script.json and plan/blueprint.json" : "the fragment storyboards and asset manifests";
    throw new UserError(`review ${inputs}, then run onevideo approve ${stage}`);
  }
}

function upstreamApprovalProblem(project, pipeline, stageId, state, writing) {
  for (const required of upstreamRequiredApprovals(stageId)) {
    const stage = pipeline.stages.find((s) => s.id === required);
    const dependency = upstreamProblem(project, pipeline, required, state, writing);
    if (dependency) return dependency;
    const hash = stage?.approval ? productsHash(project.root, stageProducts(project, stage)) : null;
    if (!hash || state.stages[required]?.hash !== hash) return { code: "approval-required", path: required };
  }
  return null;
}

function upstreamProblem(project, pipeline, stageId, state, writing = false) {
  if (!usesUpstream(project)) return null;
  const problem = upstreamConfigIssue(project.config, project.root) ?? upstreamMaterialsIssue(project) ?? (upstreamStage(stageId)
    ? upstreamSelectionIssue(project, stageId, { writing })
    : writing ? null : upstreamBusyIssue(project.root));
  if (problem) return problem;
  if (stageId === "storyboard") {
    const read = upstreamFileReader(project.root);
    try {
      const { media } = JSON.parse(read(upstreamManifestPath("storyboard")));
      const assetProblem = upstreamStoryboardMediaIssue(project, state, media);
      if (assetProblem) return assetProblem;
    } catch { return { code: "unreadable-manifest", path: upstreamManifestPath("storyboard") }; }
  }
  return upstreamApprovalProblem(project, pipeline, stageId, state, writing);
}

export function applyUpstreamStage(project, manifest, files, { write } = {}) {
  return applyUpstreamSelection(project, manifest, files, {
    write,
    checkApproval: (stageId, media) => {
      const state = loadState(project);
      return upstreamMaterialsIssue(project) ??
        upstreamApprovalProblem(project, pipelineDef(project.config.pipeline, project.config), stageId, state, true) ??
        upstreamStoryboardMediaIssue(project, state, media);
    },
  });
}

export function upstreamStoryboardMediaIssue(project, state, media) {
  const approved = state.stages.assets?.media;
  let review, stale;
  for (const [path, expected] of Object.entries(media ?? {})) {
    let hash;
    try { hash = upstreamMediaHash(project.root, path); }
    catch { return { code: "unreadable-file", path }; }
    if (!hash) return { code: "missing-file", path };
    if (approved?.[path] !== hash) review ??= { code: "asset-approval-required", path };
    if (expected !== hash) stale ??= { code: "hash-mismatch", path };
  }
  return review ?? stale ?? null;
}

export function approvedUpstreamMedia(project) {
  return loadState(project).stages.assets?.media ?? {};
}

export function upstreamPrerequisiteIssue(project, stageId) {
  const materials = upstreamMaterialsIssue(project);
  if (materials) return materials;
  for (const dependency of upstreamAppliedDependencies(stageId)) {
    const problem = upstreamSelectionIssue(project, dependency);
    if (problem) return problem;
  }
  return upstreamApprovalProblem(project, pipelineDef(project.config.pipeline, project.config), stageId, loadState(project));
}

export function upstreamStageApproval(project, stageId, pipeline = pipelineDef(project.config.pipeline, project.config),
  state = loadState(project)) {
  const stage = pipeline.stages.find(({ id }) => id === stageId);
  if (!stage?.approval) return { current: false, record: null, hash: null, problem: { code: "approval-required", path: stageId } };
  const record = state.stages[stageId] ?? null;
  const hash = productsHash(project.root, stageProducts(project, stage));
  const outdated = hash && outdatedFor(project, stageProducts(project, stage));
  const problem = upstreamProblem(project, pipeline, stageId, state) ??
    (!hash || hash !== record?.hash ? { code: "approval-required", path: stageId } :
      outdated ? { code: "approval-outdated", path: outdated } : null);
  return { current: !problem, record, hash, problem };
}

export function directorIntentApprovalIssue(project, { writing = false } = {}) {
  if (project.config.directorIntent !== true && !usesUpstream(project)) return null;
  const configIssue = upstreamConfigIssue(project.config, project.root);
  if (configIssue) return upstreamIssueText(configIssue);
  const pipeline = pipelineDef(project.config.pipeline, project.config);
  const proposal = pipeline.stages.find((stage) => stage.id === "proposal");
  if (!proposal?.approval) return "directorIntent requires a pipeline with proposal approval (for example, data-explainer or documentary)";
  const state = usesUpstream(project) ? loadState(project) : null;
  if (state) {
    const problem = upstreamProblem(project, pipeline, "proposal", state, writing);
    if (problem) return upstreamIssueText(problem);
  }
  const hash = productsHash(project.root, stageProducts(project, proposal));
  return hash && (state ?? loadState(project)).stages.proposal?.hash === hash ? null
    : "director intent needs a current approval: review plan/proposal.md, plan/intent.json and plan/research.json, then run onevideo approve proposal";
}

export function requireDirectorIntentApproval(project) {
  const reason = directorIntentApprovalIssue(project);
  if (reason) throw new UserError(reason);
}

const REVIEW = "plan/review.json";
const aspectTag = (aspect) => String(aspect).replace(":", "x");
export const aspectReviewPath = (aspect) => `plan/review.${aspectTag(aspect)}.json`;
export const aspectTimelinePath = (aspect) => `plan/timeline.${aspectTag(aspect)}.json`;
export const aspectVideoPath = (project, aspect) => `out/${project.config.name}.${aspectTag(aspect)}.mp4`;
const aspectReviewProducts = (project, report) => usesUpstream(project) ? [report, upstreamManifestPath("storyboard")] : [report];
const aspectUpstreamProblem = (project, state, writing = false) => usesUpstream(project)
  ? upstreamProblem(project, pipelineDef(project.config.pipeline, project.config), "review", state, writing) : null;

export function reviewSubject(project) {
  const video = `out/${project.config.name}.mp4`, file = join(project.root, video);
  if (!existsSync(file)) return null;
  const timeline = join(project.root, "plan", "timeline.json");
  return { video, sha256: fileSha256(file), timeline: existsSync(timeline) ? fileSha256(timeline) : null };
}

export function aspectReviewSubject(project, aspect) {
  const video = aspectVideoPath(project, aspect), file = join(project.root, video);
  if (!existsSync(file)) return null;
  const timeline = join(project.root, aspectTimelinePath(aspect));
  const mainTimeline = join(project.root, "plan", "timeline.json");
  return {
    aspect,
    video,
    sha256: fileSha256(file),
    timeline: existsSync(timeline) ? fileSha256(timeline) : null,
    mainTimeline: existsSync(mainTimeline) ? fileSha256(mainTimeline) : null,
  };
}

// Why the QC report no longer covers an aspect variant, or null when it does (or there is none).
export function aspectReviewOutdated(project, aspect) {
  const review = readJson(join(project.root, aspectReviewPath(aspect)), null);
  if (!review) return null;
  const was = review.subject;
  if (!was?.sha256) return `the ${aspect} QC report does not record which render it checked by content hash; run: onevideo qc --aspect ${aspect}`;
  if (was.aspect !== aspect) return `the ${aspect} QC report is for a different aspect; run: onevideo qc --aspect ${aspect}`;
  if (review.evidence?.timelineMatches !== true || !was.timeline || !was.mainTimeline) {
    return `the ${aspect} QC report is not linked to the current ${aspect} render timeline; run: onevideo render --aspect ${aspect}, then: onevideo qc --aspect ${aspect}`;
  }
  const now = aspectReviewSubject(project, aspect);
  if (!now) return `${was.video} is gone; run: onevideo render --aspect ${aspect}, then: onevideo qc --aspect ${aspect}`;
  if (now.video !== was.video || now.sha256 !== was.sha256) return `${now.video} was rendered again after QC or its bytes changed; run: onevideo qc --aspect ${aspect}`;
  if (now.timeline !== was.timeline) return `${aspectTimelinePath(aspect)} changed after QC; run: onevideo render --aspect ${aspect}, then: onevideo qc --aspect ${aspect}`;
  if (now.mainTimeline !== was.mainTimeline) return `plan/timeline.json changed after ${aspect} QC; run: onevideo render --aspect ${aspect}, then: onevideo qc --aspect ${aspect}`;
  return null;
}

export function aspectReviewStatus(project, aspect, state = loadState(project)) {
  const report = aspectReviewPath(aspect);
  const tag = aspectTag(aspect);
  const rec = state.formats?.[aspect]?.review;
  const problem = aspectUpstreamProblem(project, state);
  if (problem) return { aspect, status: "stale", report, approvedAt: rec?.at ?? null, reason: upstreamIssueText(problem) };
  const hash = productsHash(project.root, aspectReviewProducts(project, report));
  if (hash === null) {
    return { aspect, status: "pending", report, approvedAt: rec?.at ?? null, reason: `no QC review for ${aspect} yet; run: onevideo qc --aspect ${aspect}` };
  }
  const review = readJson(join(project.root, report), null);
  if (review?.verdict === "fail") {
    return { aspect, status: "failed", report, approvedAt: rec?.at ?? null, reason: `${aspect} QC verdict is FAIL; fix, re-render and run: onevideo qc --aspect ${aspect}` };
  }
  const outdated = aspectReviewOutdated(project, aspect);
  if (outdated) {
    return { aspect, status: "stale", report, approvedAt: rec?.at ?? null, reason: outdated };
  }
  if (rec?.hash === hash) {
    return { aspect, status: "approved", report, approvedAt: rec.at ?? null, subject: review.subject };
  }
  if (rec?.hash) {
    return { aspect, status: "stale", report, approvedAt: rec.at ?? null, reason: `${report} changed after approval; look at out/qc/${tag}/frames/, then: onevideo approve review --aspect ${aspect}` };
  }
  return { aspect, status: "awaiting-approval", report, approvedAt: null, reason: `${aspect} review is awaiting approval; look at out/qc/${tag}/frames/, then: onevideo approve review --aspect ${aspect}` };
}

export function approveAspectReview(project, aspect, note) {
  const approve = () => approveAspectReviewLocked(project, aspect, note);
  return usesUpstream(project) ? withUpstreamWriteLock(project.root, approve) : approve();
}

function approveAspectReviewLocked(project, aspect, note) {
  const report = aspectReviewPath(aspect);
  const currentState = usesUpstream(project) ? loadState(project) : null;
  const problem = aspectUpstreamProblem(project, currentState, true);
  if (problem) throw new UserError(upstreamIssueText(problem));
  const hash = productsHash(project.root, aspectReviewProducts(project, report));
  if (hash === null) throw new UserError(`no QC review for ${aspect} yet; run: onevideo qc --aspect ${aspect}`);
  const review = readJson(join(project.root, report), null);
  if (review?.verdict === "fail") throw new UserError(`cannot approve "${aspect}" review: QC verdict is FAIL`);
  const outdated = aspectReviewOutdated(project, aspect);
  if (outdated) throw new UserError(`cannot approve "${aspect}" review: ${outdated}`);
  const state = currentState ?? loadState(project);
  state.formats = { ...(state.formats ?? {}), [aspect]: { ...(state.formats?.[aspect] ?? {}), review: { hash, at: new Date().toISOString(), ...(note ? { note } : {}) } } };
  writeJson(project.paths.state, state);
  return state.formats[aspect].review;
}

// Why the QC report no longer covers the main cut, or null when it does (or there is none).
export function reviewOutdated(project) {
  const review = readJson(join(project.root, REVIEW), null);
  if (!review) return null;
  const was = review.subject;
  if (!was?.sha256) return "the QC report does not record which render it checked by content hash; run: onevideo qc";
  if (review.evidence?.timelineMatches !== true || !was.timeline) return "the QC report is not linked to the current render timeline; run: onevideo render, then: onevideo qc";
  const now = reviewSubject(project);
  if (!now) return `${was.video} is gone; render, then: onevideo qc`;
  if (now.video !== was.video || now.sha256 !== was.sha256) return `${now.video} was rendered again after QC or its bytes changed; run: onevideo qc`;
  if (now.timeline !== was.timeline) return "plan/timeline.json changed after QC; render, then: onevideo qc";
  if (!/^out\/versions\/v\d+\.mp4$/.test(was.version)) return "the QC report does not name a delivered version; run: onevideo render, then: onevideo qc";
  const version = join(project.root, was.version);
  if (!existsSync(version) || fileSha256(version) !== was.sha256) return `${was.version} is missing or has different bytes than the QC-approved cut; restore it or render, then: onevideo qc`;
  return null;
}

// The pre-render preview (plan/preview.json) shows one timeline: stills of every scene taken from
// it. It stops covering the plan as soon as the timeline compiles differently.
const PREVIEW = "plan/preview.json";
export function previewOutdated(project) {
  const preview = readJson(join(project.root, PREVIEW), null);
  if (!preview) return null;
  const rerun = "; run: onevideo preview";
  if (!preview.inputs || !preview.evidence) return `the preview does not record input and evidence hashes${rerun}`;
  if (preview.timeline !== productsHash(project.root, ["plan/timeline.json"])) return "plan/timeline.json changed after the preview; run: onevideo preview";
  try {
    const timeline = readJson(join(project.root, "plan", "timeline.json"));
    if (JSON.stringify(preview.inputs) !== JSON.stringify(previewInputs(project.root, timeline))) return `render inputs changed after the preview${rerun}`;
    if (JSON.stringify(preview.evidence) !== JSON.stringify(previewEvidence(project.root, preview))) return `review images changed after the preview${rerun}`;
  } catch {
    return `render inputs or review images are missing or unreadable${rerun}`;
  }
  return null;
}
const outdatedFor = (project, products) => (products.includes(REVIEW) ? reviewOutdated(project) : products.includes(PREVIEW) ? previewOutdated(project) : null);

export function loadState(project) {
  return readJson(project.paths.state, { stages: {} });
}

export function stageStatus(project, pipeline, state = loadState(project)) {
  const out = [];
  let blocked = false;
  for (const stage of fragmentStages(project, pipeline).stages) {
    const products = stageProducts(project, stage);
    const problem = upstreamProblem(project, pipeline, stage.id, state);
    const hash = !problem && stage.approval && products.length ? productsHash(project.root, products) : null;
    const ready = !problem && (stage.approval
      ? hash !== null
      : products.length > 0 && products.every((p) => hasProduct(project.root, join(project.root, p))));
    const rec = state.stages[stage.id];
    const outdated = problem ? upstreamIssueText(problem) : ready ? outdatedFor(project, products) : null;
    let status;
    // A story (config.fiction) has no facts to source: research is there only if one is written.
    const optional = stage.optional || (stage.id === "research" && project.config?.fiction === true);
    if (problem) status = rec?.hash ? "stale" : "pending";
    else if (!ready) status = optional ? "optional" : "pending";
    else if (outdated) status = "stale";
    else if (!stage.approval) status = "done";
    else if (rec?.hash === hash) status = "approved";
    else if (rec?.hash) status = "stale";
    else status = "awaiting-approval";
    const row = { ...stage, produces: products, status, blocked, approvedAt: rec?.at ?? null, ...(outdated ? { reason: outdated } : {}) };
    out.push(row);
    if (!["done", "approved", "optional"].includes(status)) blocked = true;
  }
  return out;
}

export function approveStage(project, pipeline, stageId, note, { validate, reviewer, reviewed } = {}) {
  const approve = (writing) => {
    validate?.({ writing });
    return approveStageLocked(project, pipeline, stageId, note, reviewer, reviewed);
  };
  return usesUpstream(project) ? withUpstreamWriteLock(project.root, () => approve(true)) : approve(false);
}

function approveStageLocked(project, pipeline, stageId, note, reviewer, reviewed) {
  const stage = pipeline.stages.find((s) => s.id === stageId);
  if (!stage) throw new UserError(`pipeline "${pipeline.name}" has no stage "${stageId}" (${pipeline.stages.map((s) => s.id).join(", ")})`);
  const currentState = usesUpstream(project) ? loadState(project) : null;
  const problem = upstreamProblem(project, pipeline, stageId, currentState, true);
  if (problem) throw new UserError(`cannot approve "${stageId}": ${upstreamIssueText(problem)}`);
  const products = stageProducts(project, stage);
  const hash = products.length ? productsHash(project.root, products) : null;
  if (hash === null) throw new UserError(`stage "${stageId}" has no products yet (${products.join(", ")})`);
  const outdated = outdatedFor(project, products);
  if (outdated) throw new UserError(`cannot approve "${stageId}": ${outdated}`);
  if (currentState && stageId === "script" && reviewed !== hash) {
    throw new UserError("review the current draft with onevideo upstream script --review, then confirm with onevideo approve script --reviewed <review-hash>");
  }
  const state = currentState ?? loadState(project);
  const media = usesUpstream(project) && stageId === "assets" ? Object.fromEntries(
    (readJson(project.paths.assets).items ?? []).map(({ file, id }) => {
      const path = upstreamAssetPath(file);
      const sha = path && upstreamMediaHash(project.root, path);
      if (!sha) throw new UserError(`cannot approve "assets": "${id}" needs an available local media file`);
      return [path, sha];
    }),
  ) : null;
  state.stages[stageId] = { hash, at: new Date().toISOString(), ...(note ? { note } : {}),
    ...(reviewer ? { reviewer } : {}), ...(media && { media }) };
  writeJson(project.paths.state, state);
  return state.stages[stageId];
}

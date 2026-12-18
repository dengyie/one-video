// init / status / validate / approve
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { ONEVIDEO_ROOT, CONFIG_FILE, UserError, loadProject, pipelineDef, styleDef, writeJson, readJson, log } from "../lib/core/project.mjs";
import { stageStatus, approveStage, approveAspectReview, directorIntentApprovalIssue, projectPipeline, requireFragmentApproval } from "../lib/core/state.mjs";
import { hasFragments } from "../lib/core/fragment-inputs.mjs";
import {
  upstreamFileReader, upstreamIssueText, upstreamManifestPath, upstreamResearchEvidencePath, upstreamSelectionIssue,
} from "../lib/core/upstream-state.mjs";
import { checkProject, loadPlan, printIssues } from "../lib/review/check.mjs";
import { describeFix, fixPlan } from "../lib/review/fixes.mjs";
import { storedProbes } from "../lib/review/probe.mjs";
import { schemaGate } from "../lib/review/gates.mjs";
import { claimSourceGate } from "../lib/review/gates-intent.mjs";
import { DIMENSIONS, withAspect } from "../lib/timeline/index.mjs";
import { ensureVariantTimings } from "../lib/voice/variant.mjs";
import { buildMode, lockedRenderRuntime, renderRuntime } from "../lib/core/production.mjs";
import { BRIGHT_STYLE_NAMES } from "../../shared/theme.mjs";

export async function init(args) {
  const dir = resolve(args._[0] ?? ".");
  if (existsSync(join(dir, CONFIG_FILE))) throw new UserError(`${dir} is already a OneVideo project`);
  if (existsSync(dir) && readdirSync(dir).filter((f) => !f.startsWith(".")).length && !args.force) throw new UserError(`${dir} is not empty (use --force to init anyway)`);
  if (args.aspect !== undefined && !DIMENSIONS[args.aspect]) throw new UserError(`--aspect ${args.aspect === true ? "needs a value" : `"${args.aspect}"`}: one of ${Object.keys(DIMENSIONS).join(", ")}`);
  const example = args.example;
  const exampleDir = example ? join(ONEVIDEO_ROOT, "examples", example) : null;
  if (exampleDir && !existsSync(exampleDir)) throw new UserError(`unknown example "${example}" (${readdirSync(join(ONEVIDEO_ROOT, "examples")).join(", ")})`);

  const base = exampleDir ? readJson(join(exampleDir, CONFIG_FILE)) : {};
  const pipeline = pipelineDef(args.pipeline ?? base.pipeline ?? "data-explainer");
  const brightStyles = new Set(BRIGHT_STYLE_NAMES);
  const defaultStyle = brightStyles.has(pipeline.defaults?.style) ? pipeline.defaults.style : "playful-collage";
  const config = {
    name: basename(dir),
    title: args.title ?? base.title ?? basename(dir),
    pipeline: pipeline.name,
    ...pipeline.defaults,
    ...(!exampleDir && {
      style: defaultStyle,
      directorIntent: true,
      soundDirection: true,
      tts: { ...pipeline.defaults.tts, acceptance: true },
      ...(pipeline.initUpstream && { upstream: { version: 1, projectId: randomUUID() } }),
    }),
    ...base,
    ...(args.style ? { style: args.style } : {}),
    ...(args.aspect ? { aspect: args.aspect } : {}),
  };
  config.productionMode = buildMode(config, { mode: args.mode });
  config.renderRuntime = renderRuntime({ ...config, ...(args.runtime !== undefined && { renderRuntime: args.runtime }) });
  styleDef(config.style);
  mkdirSync(join(dir, "plan"), { recursive: true });
  for (const d of ["audio/lines", "music", "sfx", "assets"]) mkdirSync(join(dir, "public", d), { recursive: true });
  mkdirSync(join(dir, "out"), { recursive: true });
  if (exampleDir && existsSync(join(exampleDir, "plan"))) cpSync(join(exampleDir, "plan"), join(dir, "plan"), { recursive: true });
  if (exampleDir && existsSync(join(exampleDir, "public"))) cpSync(join(exampleDir, "public"), join(dir, "public"), { recursive: true });
  lockedRenderRuntime(dir, config);
  writeJson(join(dir, CONFIG_FILE), config);
  writeJson(join(dir, "state.json"), { stages: {} });
  writeFileSync(join(dir, ".gitignore"), "out/\npublic/audio/lines/\n*.tmp-*\n");
  log(`initialized ${dir}`);
  log(`  pipeline ${config.pipeline} · style ${config.style} · ${config.aspect} · ${config.productionMode} · ${config.renderRuntime}`);
  log(`next: cd ${dir} && onevideo status`);
}

export async function status() {
  const project = loadProject();
  const pipeline = pipelineDef(project.config.pipeline, project.config);
  const rows = stageStatus(project, pipeline);
  const icon = { done: "●", approved: "✔", "awaiting-approval": "◐", stale: "↻", pending: "○", optional: "◌" };
  log(`${project.config.title} — pipeline ${pipeline.name}`);
  log(`  production mode ${buildMode(project.config)} · render runtime ${renderRuntime(project.config)}`);
  for (const r of rows) log(`  ${icon[r.status]} ${r.id.padEnd(11)} ${r.status.padEnd(18)} ${(r.produces ?? []).join(", ")}`);
  const handoff = join(project.root, "plan", "handoff.md");
  const arch = join(project.root, "plan", "archive.json");
  if (existsSync(arch)) {
    const a = readJson(arch, { files: {} });
    const files = Object.values(a.files ?? {});
    const pruned = files.filter((f) => f.pruned).length;
    log(`archive: ${files.length} file(s) on ${a.remote ?? "the drive"}${pruned ? `, ${pruned} only there` : ""}${a.at ? ` (${a.at.slice(0, 16).replace("T", " ")} UTC)` : ""}`);
  }
  if (existsSync(handoff)) log(`handoff: plan/handoff.md (${statSync(handoff).mtime.toLocaleString()}; what is locked and what the next round changes)`);
  const next = rows.find((r) => !["done", "approved", "optional"].includes(r.status));
  if (Object.hasOwn(project.config, "upstream")) log("upstream stops and current inputs: onevideo upstream plan");
  if (!next) return log("all stages complete");
  log("");
  log(`next stage: ${next.id}`);
  log(`  director: ${join(ONEVIDEO_ROOT, next.director)}`);
  if (next.command) log(`  command:  ${next.command}`);
  if (next.status === "awaiting-approval" && next.id === "script" && project.config.upstream) log("  onevideo upstream script --review");
  else if (next.status === "awaiting-approval") log(`  review the products, then: onevideo approve ${next.id}`);
  if (next.reason?.startsWith("upstream ")) log(`  ${next.reason}`);
  else if (next.status === "stale") log(`  ${next.reason ?? "products changed since approval; review again"}, then: onevideo approve ${next.id}`);
}

export async function validate(args) {
  const project = withAspect(loadProject(), args.aspect);
  const plan = loadPlan(project);
  const hadVariantTimings = Boolean(project.aspect && plan.timings);
  if (project.aspect) plan.timings = await ensureVariantTimings(project, { measuredOnly: true });
  const { issues, errors, warnings, evidence } = checkProject(project, {
    needTimings: Boolean(args.needTimings), staleVariantTimings: hadVariantTimings && !plan.timings, evidence: args.json, plan,
  });
  if (args.json) console.log(JSON.stringify({ issues, errors, warnings, evidence }, null, 2));
  else {
    printIssues(issues);
    log(`${errors.length} error(s), ${warnings.length} warning(s)`);
  }
  if (errors.length || (args.strict && warnings.length)) process.exitCode = 1;
}

// The fixes the gates suggest (sticker positions, a late opening cue), tried on the storyboard in memory and
// re-checked, plus the stills probe's spots for stickers over text; --apply writes them (the previous storyboard is kept in out/qc/storyboard.before-fix.json).
export async function fix(args) {
  const project = loadProject();
  const upstream = Object.hasOwn(project.config, "upstream");
  if (args.apply && upstream) {
    throw new UserError("fix --apply cannot overwrite a tracked upstream storyboard; review the dry run and apply a new upstream storyboard candidate");
  }
  const plan = loadPlan(project);
  if (!plan.storyboard || !plan.timings) throw new UserError("fix needs plan/storyboard.json and plan/timings.json (run onevideo tts first)");
  const before = checkProject(project, { plan: { ...plan, storyboard: structuredClone(plan.storyboard) } });
  const original = structuredClone(plan.storyboard);
  // Stickers the last stills run saw covering text (any frame), while the storyboard is unchanged.
  const { applied, check } = fixPlan(project, plan, { extra: storedProbes(project) });
  if (!applied.length) { log(`nothing to fix automatically; ${before.errors.length} error(s), ${before.warnings.length} warning(s) remain (onevideo validate)`); return; }
  for (const a of applied) log(`✎ [${a.gate}] ${describeFix(a)}`);
  log(`${before.errors.length} → ${check.errors.length} error(s), ${before.warnings.length} → ${check.warnings.length} warning(s)`);
  if (check.errors.length > before.errors.length) {
    printIssues(check.errors);
    throw new UserError("these fixes add errors; storyboard left as it is");
  }
  if (!args.apply) {
    log(upstream ? "dry run only: apply a new upstream storyboard candidate to change the storyboard"
      : plan.fragmented ? "dry run: onevideo fix --apply writes these back to each plan/fragments/<id>/storyboard.json"
      : "dry run: onevideo fix --apply writes these to plan/storyboard.json");
    return;
  }
  if (plan.fragmented) {
    const byId = new Map((plan.storyboard.scenes ?? []).map((s) => [s.id, s]));
    const touched = [];
    for (const frag of plan.fragments ?? []) {
      const fragPath = join(project.paths.fragmentsDir, frag.id, "storyboard.json");
      const raw = readJson(fragPath, { scenes: [] });
      const prevScenes = raw.scenes ?? [];
      const nextScenes = prevScenes.map((s) => (byId.has(s.id) ? byId.get(s.id) : s));
      if (JSON.stringify(nextScenes) === JSON.stringify(prevScenes)) continue;
      writeJson(join(project.paths.out, "qc", `fragment-${frag.id}.storyboard.before-fix.json`), raw);
      writeJson(fragPath, { ...raw, scenes: nextScenes });
      touched.push(`plan/fragments/${frag.id}/storyboard.json`);
    }
    log(`wrote ${touched.join(", ")}; run onevideo timeline, then preview, and approve storyboard again if it was approved`);
    return;
  }
  writeJson(join(project.paths.out, "qc", "storyboard.before-fix.json"), original);
  writeJson(project.paths.storyboard, plan.storyboard);
  log(`wrote plan/storyboard.json (before: out/qc/storyboard.before-fix.json); run onevideo timeline, then preview, and approve storyboard again if it was approved`);
}

export async function approve(args) {
  const id = args._[0];
  if (!id) throw new UserError("usage: onevideo approve <stage> [--aspect 9:16] [--note text]");
  const project = loadProject();
  if ("reviewed" in args && (id !== "script" || !Object.hasOwn(project.config, "upstream") ||
      typeof args.reviewed !== "string" || !/^[a-f0-9]{16}$/.test(args.reviewed))) {
    throw new UserError("--reviewed requires the review hash from onevideo upstream script --review");
  }
  const recordsReviewer = Object.hasOwn(project.config, "upstream") && Object.hasOwn(args, "reviewer");
  if (recordsReviewer && (typeof args.reviewer !== "string" || !args.reviewer.trim() || "aspect" in args)) {
    throw new UserError("--reviewer requires a name and is supported for main upstream project approvals");
  }
  if ("aspect" in args) {
    if (typeof args.aspect !== "string" || !args.aspect.trim()) {
      throw new UserError("--aspect requires a value such as 9:16");
    }
    if (id !== "review") throw new UserError("--aspect is only supported with: onevideo approve review --aspect <aspect>");
    const variant = withAspect(project, args.aspect.trim());
    if (!variant.aspect) {
      throw new UserError(`--aspect ${args.aspect.trim()} matches the main cut; omit --aspect to approve the main review`);
    }
    const rec = approveAspectReview(project, variant.aspect, args.note);
    log(`approved review (${variant.aspect}, ${rec.hash})`);
    return;
  }
  const pipeline = projectPipeline(project);
  const rec = approveStage(project, pipeline, id, args.note, {
    reviewed: args.reviewed,
    reviewer: recordsReviewer ? args.reviewer.trim() : undefined,
    validate: (context) => validateApproval(project, pipeline, id, context),
  });
  log(`approved ${id} (${rec.hash})`);
}

function validateApproval(project, pipeline, id, context) {
  const stage = pipeline.stages.find((s) => s.id === id);
  if (hasFragments(project)) {
    if (id === "script") throw new UserError("approve the script and blueprint together: onevideo approve blueprint");
    if (id === "blueprint" || id === "storyboard") {
      if (id === "storyboard") requireFragmentApproval(project);
      const reason = directorIntentApprovalIssue(project, context);
      if (reason) throw new UserError(reason);
      const plan = loadPlan(project, { narrativeOnly: id === "blueprint" });
      const { errors } = checkProject(project, { plan: { ...plan, timings: null }, fragmentApproval: id });
      if (errors.length) {
        printIssues(errors);
        throw new UserError(`fix the errors above before approving "${id}"`);
      }
      return;
    }
  }
  if (id === "research" && Object.hasOwn(project.config, "upstream")) {
    const problem = upstreamSelectionIssue(project, id, context);
    if (problem) throw new UserError(`cannot approve "research": ${upstreamIssueText(problem)}`);
    const read = upstreamFileReader(project.root);
    const selection = JSON.parse(read(upstreamManifestPath(id)));
    const path = upstreamResearchEvidencePath(selection.runId);
    const evidence = Object.hasOwn(selection.inputs, path) && read(path);
    if (!evidence || schemaGate("source-evidence", JSON.parse(evidence)).length) {
      throw new UserError("approve research requires an applied source evidence index");
    }
  }
  if (stage && ["proposal", "script", "storyboard"].includes(id)) {
    const errors = schemaGate("project", project.config);
    if (errors.length) {
      printIssues(errors);
      throw new UserError(`fix the errors above before approving "${id}"`);
    }
  }
  const tracked = project.config.directorIntent === true;
  const trackedClaims = tracked && ["script", "storyboard"].includes(id);
  if (tracked && id === "proposal") {
    const intent = readJson(project.paths.intent, null);
    const research = readJson(project.paths.research, null);
    if (!intent) throw new UserError("missing plan/intent.json (stage: proposal)");
    const errors = [...schemaGate("intent", intent), ...(research ? schemaGate("research", research) : [])];
    if (!errors.length) errors.push(...claimSourceGate(intent, research));
    if (errors.length) {
      printIssues(errors);
      throw new UserError('fix the errors above before approving "proposal"');
    }
  }
  if (trackedClaims) {
    const reason = directorIntentApprovalIssue(project, context);
    if (reason) throw new UserError(reason);
  }
  if (stage?.schema) {
    const { errors, plan } = checkProject(project);
    if (tracked && id === "storyboard" && !plan.script) throw new UserError("missing plan/script.json (stage: script)");
    const relevant = errors.filter((e) => e.gate.startsWith(`schema:${stage.schema}`)
      || ((id === "script" || (tracked && id === "storyboard")) && e.gate === "facts")
      || (trackedClaims && ["schema:research", "schema:intent", "claim-source"].includes(e.gate))
      || (id === "storyboard" && e.gate === "code-footage" && e.code === "automatic-sources")
      || (tracked && id === "storyboard" && ["schema:script", "claim-evidence"].includes(e.gate)));
    if (relevant.length) {
      printIssues(relevant);
      throw new UserError(`fix the errors above before approving "${id}"`);
    }
  }
}

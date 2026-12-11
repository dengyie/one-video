import { randomUUID } from "node:crypto";
import { linkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pipelineDef, readJson, UserError, writeJson } from "./project.mjs";
import { directorIntentApprovalIssue, previewOutdated, stageStatus, upstreamCommandIssue } from "./state.mjs";
import { upstreamIssueText } from "./upstream-state.mjs";

const PROFILES = {
  draft: { output: "draft", spendPolicy: "free-only" },
  preview: { output: "preview", spendPolicy: "free-only" },
  release: { output: "release", spendPolicy: "standard" },
};
const MODES = Object.keys(PROFILES);
const RUNTIMES = ["remotion"];

export function buildMode(config, args = {}) {
  const { productionMode = "release" } = config;
  if (args.draft && args.mode !== undefined && args.mode !== "draft") {
    throw new UserError("--draft cannot be combined with a different --mode");
  }
  const mode = args.mode ?? (args.draft ? "draft" : productionMode);
  if (!MODES.includes(mode)) throw new UserError(`production mode must be one of: ${MODES.join(", ")}`);
  return mode;
}

export function renderRuntime(config) {
  const runtime = config.renderRuntime === undefined ? "remotion" : config.renderRuntime;
  if (!RUNTIMES.includes(runtime)) throw new UserError(`render runtime "${runtime}" is unavailable; supported: ${RUNTIMES.join(", ")}`);
  return runtime;
}

export function productionProfile(config, args = {}) {
  const mode = buildMode(config, args);
  const value = args.allowPaid ?? false;
  const allowPaid = [true, "true", "1"].includes(value);
  if (!allowPaid && ![false, "false", "0"].includes(value)) {
    throw new UserError("--allow-paid expects true, false, 1, or 0");
  }
  if (allowPaid && mode === "release") throw new UserError("--allow-paid is only for draft or preview builds");
  return { mode, ...PROFILES[mode], ...(allowPaid && { spendPolicy: "standard" }) };
}

export function requireFreeRoute(context, cost, subject) {
  if (context?.spendPolicy === "free-only" && cost !== "free") {
    throw new UserError(`${subject}: ${cost} cost is blocked in ${context.mode}; prepare it separately or rerun build with --allow-paid`);
  }
}

export function reusablePreview(project) {
  const manifest = readJson(project.p("plan", "preview.json"), null);
  return Boolean(manifest && !previewOutdated(project));
}

export function buildPlan(project, profile) {
  const { config, root, paths } = project;
  const { mode, output, spendPolicy } = profile;
  const pipeline = pipelineDef(config.pipeline, config);
  const runtime = renderRuntime(config);
  const lock = readJson(join(root, "plan", "render-runtime.json"), null);
  const rows = stageStatus(project, pipeline);
  const current = reusablePreview(project);
  const approved = rows.find((s) => s.id === "preview")?.status === "approved" && current;
  const stage = (id, action, reason) => ({ id, action, reason });
  const blocked = lock && lock.runtime !== runtime;
  const intentIssue = directorIntentApprovalIssue(project);
  const upstream = upstreamCommandIssue(project, "build");
  const stages = [
    ...(config.directorIntent === true ? [stage("proposal", intentIssue ? "blocked" : "reuse", intentIssue ?? "director intent approved")] : []),
    stage("runtime", blocked ? "blocked" : lock ? "reuse" : "run", blocked ? `locked to ${lock.runtime}` : lock ? "runtime already locked" : "lock runtime on execution"),
    readJson(paths.script, null)
      ? stage("voice", "run", "validate narration inputs and reuse matching clips")
      : stage("voice", "blocked", "missing plan/script.json"),
    stage("music", "run", "prepare soundtrack using domain caches"),
    stage("assets", "conditional", "prepare missing media when an asset manifest exists"),
    stage("timeline", "run", "compile and validate project inputs"),
    stage("preview", output === "draft" ? "skip" : output === "preview" && !current ? "run" : "conditional",
      output === "release" ? (approved ? "reuse current approval if still valid after preparation" : "stop at preview unless approval is valid after preparation") :
        output === "preview" && current ? "reuse current stills and sheets if the compiled timeline is unchanged" : `${mode} output policy`),
    stage("render", output === "preview" ? "skip" : output === "draft" ? "run" : "conditional",
      output === "release" ? "full output requires valid preview approval after preparation" : `${mode} output policy`),
    stage("qc", output === "release" ? "conditional" : "skip", "only for a release render"),
    stage("publish", "skip", "separate command and approval"),
  ];
  if (upstream) {
    const reason = upstreamIssueText(upstream) + "; run onevideo upstream next";
    stages.splice(0, stages.length, stage("upstream", "blocked", reason),
      ...stages.map((row) => row.action === "skip" ? row : stage(row.id, "blocked", reason)));
  }
  return { version: 1, pipeline: config.pipeline, mode, runtime, spendPolicy, stages };
}

export function lockedRenderRuntime(root, config) {
  const runtime = renderRuntime(config);
  const file = join(root, "plan", "render-runtime.json");
  if (!readJson(file, null)) {
    const tmp = `${file}.tmp-${randomUUID()}`;
    try {
      writeJson(tmp, { runtime });
      try { linkSync(tmp, file); } catch (e) { if (e.code !== "EEXIST") throw e; }
    } finally { rmSync(tmp, { force: true }); }
  }
  const lock = readJson(file);
  if (lock?.runtime !== runtime) {
    throw new UserError(`render runtime is locked to "${lock?.runtime}" in plan/render-runtime.json; refusing "${runtime}"`);
  }
  return runtime;
}

// Collects every pre-compose issue for a project; used by `validate`, `timeline` and `render`.
import { existsSync } from "node:fs";
import { readJson } from "../core/project.mjs";
import { schemaGate, numbersGate, captionGate, storyboardGate, rateGate, assetsGate, assetRefs, budgetGate, drawnGate, timingsGate, pronunciationGate, rhythmGate, revealGate, openingGate, questionGate, echoGate, deviceGate, layoutGate, fitOverlays, densityGate, footageUpscaleGate, framingGate, groundingGate, slideshowRiskGate, summarize } from "./gates.mjs";
import { compileTimeline, resolveTimelineSources } from "../timeline/index.mjs";
import { slideshowRisk } from "./gates-slideshow.mjs";
import { issueEvidence, qcEvidence } from "./evidence.mjs";
import { claimEvidenceGate, claimSourceGate } from "./gates-intent.mjs";
import { portraitMediaGate } from "./gates-layout.mjs";
import { elementDensityGate } from "./gates-entries.mjs";
import { portraitMapGate } from "./map-model.mjs";

export function loadPlan(project) {
  const { paths } = project;
  const opt = (p) => (existsSync(p) ? readJson(p) : null);
  return {
    research: opt(paths.research),
    ...(project.config.directorIntent === true && { intent: readJson(paths.intent, null) }),
    script: opt(paths.script),
    storyboard: opt(paths.storyboard),
    assets: opt(paths.assets),
    timings: opt(paths.timings),
  };
}

// `plan` checks plan files held in memory instead of the ones on disk (onevideo fix tries its changes first).
export function checkProject(project, { needTimings = false, staleVariantTimings = false, evidence = false, visualOnly = false, plan = loadPlan(project) } = {}) {
  const { config } = project;
  const issues = [...schemaGate("project", config)];
  if (config.directorIntent === true) {
    if (!plan.intent) issues.push({ level: "error", gate: "schema:intent", msg: "missing plan/intent.json (stage: proposal)" });
    else issues.push(...schemaGate("intent", plan.intent));
  }
  if (plan.research) issues.push(...schemaGate("research", plan.research));
  if (!plan.script) issues.push({ level: "error", gate: "files", msg: "missing plan/script.json (stage: script)" });
  else issues.push(...schemaGate("script", plan.script));
  if (!plan.storyboard) issues.push({ level: "error", gate: "files", msg: "missing plan/storyboard.json (stage: storyboard)" });
  else issues.push(...schemaGate("storyboard", plan.storyboard));
  if (plan.assets) issues.push(...schemaGate("assets", plan.assets));
  // Content gates need well-formed inputs; a missing later-stage file must not hide script-stage errors.
  const invalid = new Set(issues.filter((i) => i.level === "error" && i.gate.startsWith("schema:")).map((i) => i.gate.slice(7)));
  const scriptOk = plan.script && !invalid.has("script") && !invalid.has("research") && !invalid.has("project");
  const boardSchemaOk = scriptOk && plan.storyboard && !invalid.has("storyboard");
  const boardOk = boardSchemaOk && !invalid.has("assets");

  let timeline = null;
  if (config.directorIntent === true && !invalid.has("intent")) {
    if (!invalid.has("research")) issues.push(...claimSourceGate(plan.intent, plan.research, scriptOk ? plan.script : null));
    if (boardSchemaOk) issues.push(...claimEvidenceGate(plan.intent, plan.script, plan.storyboard));
  }
  if (scriptOk) {
    issues.push(...numbersGate(plan.script, plan.research, config));
    issues.push(...captionGate(plan.script, config));
    // Measured on the timeline when it compiles (below); estimated from the script until then.
    if (!(boardOk && plan.timings)) issues.push(...budgetGate(plan.script, config));
    issues.push(...questionGate(plan.script));
  }
  if (boardOk) {
    const authoredConfig = project.main?.config ?? config;
    const { assets, selectedSources, candidates, errors: sourceErrors } = resolveTimelineSources({
      root: project.root, storyboard: plan.storyboard, config: authoredConfig, assets: plan.assets,
    });
    const gatedAssets = (used) => candidates.size ? {
      items: (assets?.items ?? []).filter(({ id, file }) => file || !candidates.has(id) || used.has(id)),
    } : assets;
    issues.push(...sourceErrors.map((msg) => ({ level: "error", gate: "shot-sources", msg })));
    issues.push(...storyboardGate(plan.storyboard, plan.script, config, plan.assets));
    issues.push(...slideshowRiskGate(plan.storyboard, plan.assets));
    issues.push(...drawnGate(plan.storyboard, plan.assets, config));
    if (assets && !plan.timings) issues.push(...assetsGate(gatedAssets(assetRefs(plan.storyboard)), config));
    if (plan.timings && !sourceErrors.length) {
      issues.push(...timingsGate(plan.script, plan.timings, config, project.root));
      issues.push(...pronunciationGate(plan.script, plan.timings, config, project.root));
      issues.push(...rateGate(plan.script, plan.timings, config));
      const res = compileTimeline({ config, authoredConfig, script: plan.script, storyboard: plan.storyboard, timings: plan.timings, assets, research: plan.research, root: project.root, visualOnly, selectedSources });
      issues.push(...budgetGate(plan.script, config, res.timeline));
      if (assets) {
        const used = new Set(Object.keys(res.timeline?.assets ?? {}));
        issues.push(...assetsGate(gatedAssets(used), config, used));
      }
      issues.push(...res.errors.map((msg) => ({ level: "error", gate: "timeline", msg })));
      issues.push(...res.warnings.map((msg) => ({ level: "warn", gate: "timeline", msg })));
      // A variant frame (project.aspect, from --aspect) refits overlays placed for the main frame.
      if (res.timeline && project.aspect) {
        const moved = fitOverlays(res.timeline, config);
        const last = new Map(moved.map((m) => [`${m.scene}#${m.i}`, m]));
        for (const m of last.values()) issues.push({ level: "info", gate: "layout", msg: `scene "${m.scene}" overlay ${m.i} moved to ${Object.entries(m.set).map(([k, v]) => `${k} ${v}`).join(", ")} for ${project.aspect}` });
      }
      if (res.timeline) {
        issues.push(...footageUpscaleGate(res.timeline, assets), ...portraitMediaGate(res.timeline, assets), ...portraitMapGate(res.timeline));
        const rhythm = rhythmGate(res.timeline, config);
        issues.push(...elementDensityGate(res.timeline, config));
        const covered = new Set(rhythm.filter((i) => i.fix?.with && i.fix.path[0] === "cues").map((i) => i.fix.scene));
        issues.push(...revealGate(res.timeline).filter((i) => !covered.has(i.at.scene)), ...rhythm, ...openingGate(res.timeline, config), ...echoGate(res.timeline, config), ...deviceGate(res.timeline, config), ...layoutGate(res.timeline, config), ...framingGate(res.timeline, config), ...groundingGate(res.timeline, config, plan.storyboard), ...densityGate(res.timeline, assets, config));
      }
      timeline = res.timeline;
    } else if (staleVariantTimings) {
      issues.push({ level: "error", gate: "timings", msg: `${project.aspect} timings are stale; layout checks require fresh timings. Run: onevideo tts` });
    } else if (needTimings && !plan.timings) issues.push({ level: "error", gate: "files", msg: "missing plan/timings.json; run: onevideo tts" });
  }
  return { plan, issues, timeline, ...summarize(issues), ...(evidence && {
    evidence: qcEvidence(issues.filter((i) => i.level !== "info").map((i) => issueEvidence(i, timeline)),
      { ...(timeline && { aspect: timeline.aspect, fps: timeline.fps }),
        slideshow: boardOk ? slideshowRisk(plan.storyboard, plan.assets, { details: true, timeline }) : null }),
  }) };
}

export function printIssues(issues, log = console.log) {
  for (const i of issues) log(`${i.level === "error" ? "✗" : i.level === "info" ? "ℹ" : "⚠"} [${i.gate}] ${i.msg}`);
}

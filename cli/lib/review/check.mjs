// Collects every pre-compose issue for a project; used by `validate`, `timeline` and `render`.
import { existsSync } from "node:fs";
import { readJson } from "../core/project.mjs";
import { assetRefs } from "../core/asset-references.mjs";
import { fragmentUpstreamIssue } from "../core/state.mjs";
import { sceneLines } from "../captions/lines.mjs";
import { schemaGate, numbersGate, captionGate, storyboardGate, rateGate, assetsGate, budgetGate, drawnGate, timingsGate, pronunciationGate, rhythmGate, revealGate, openingGate, questionGate, echoGate, deviceGate, layoutGate, fitOverlays, densityGate, footageUpscaleGate, framingGate, groundingGate, slideshowRiskGate, summarize } from "./gates.mjs";
import { compileTimeline, inheritCanvasItems, OffscreenSourcesError, resolveTimelineSources } from "../timeline/index.mjs";
import { slideshowRisk } from "./gates-slideshow.mjs";
import { issueEvidence, qcEvidence } from "./evidence.mjs";
import { claimEvidenceGate, claimSourceGate } from "./gates-intent.mjs";
import { portraitMediaGate } from "./gates-layout.mjs";
import { elementDensityGate, fragmentPacingGate } from "./gates-entries.mjs";
import { pipelinePolicyGate } from "./gates-plan.mjs";
import { portraitMapGate } from "./map-model.mjs";
import { hasFragments, loadFragmentPlan } from "../fragments/index.mjs";

function fragmentPolicyIssues(plan, config, timeline, assets, selectedSources) {
  let items = [];
  function inheritForPolicy(fragment, scenes) {
    if (!fragment.continueVisualState || scenes[0]?.type !== "canvas") items = [];
    return scenes.map((scene) => {
      if (scene.type !== "canvas") return scene;
      const props = scene.props ?? {};
      items = props.inherit ? inheritCanvasItems(items, props.items) : props.items ?? [];
      return { ...scene, props: { ...props, items, inherit: false } };
    });
  }
  if (!timeline) for (const fragment of plan.continuityContext ?? []) inheritForPolicy(fragment, fragment.scenes);
  return plan.fragments.flatMap((fragment) => {
    const ids = new Set(fragment.sceneIds);
    const scenes = plan.storyboard.scenes.filter((scene) => ids.has(scene.id));
    const storyboard = { scenes: timeline ? scenes : inheritForPolicy(fragment, scenes) };
    const script = { scenes: plan.script.scenes.filter((scene) => ids.has(scene.id)) };
    const slice = timeline && { ...timeline, scenes: timeline.scenes.filter((scene) => ids.has(scene.id)) };
    const refs = assetRefs([storyboard.scenes, slice?.scenes]);
    for (const id of fragment.localAssetIds ?? []) refs.add(id);
    for (const scene of scenes) {
      for (const { asset } of selectedSources.get(scene.id)?.values() ?? []) refs.add(asset.id);
    }
    const scopedAssets = { items: (assets?.items ?? []).filter((asset) => refs.has(asset.id)) };
    const issues = pipelinePolicyGate(storyboard, script, config, scopedAssets, { fragment, timeline: slice, selectedSources });
    if (slice && (fragment.pipelineDef.gates?.includes("event-density") || config.gates?.elementDensity === true)) {
      const { targetEventIntervalSec, maxStillSec } = fragment.pipelineDef.rhythmDefaults ?? {};
      issues.push(...elementDensityGate(slice, { gates: { elementDensity: true } }, {
        fragment: fragment.id, band: targetEventIntervalSec, maxGap: maxStillSec,
      }));
    }
    return issues.map((entry) => ({
      ...entry,
      at: { ...entry.at, fragment: fragment.id },
      msg: `fragment "${fragment.id}": ${entry.msg}`,
    }));
  });
}

export function loadPlan(project, { target, narrativeOnly = false } = {}) {
  const { paths } = project;
  const opt = (p) => (existsSync(p) ? readJson(p) : null);
  const fragmented = hasFragments(project);
  const ioIssues = [];
  const read = (p, name) => {
    if (!fragmented) return opt(p);
    try { return opt(p); }
    catch (e) {
      ioIssues.push({ level: "error", gate: `schema:${name}`, msg: e.message });
      return null;
    }
  };
  const research = read(paths.research, "research");
  let timings = narrativeOnly ? null : read(paths.timings, "timings");
  if (fragmented && timings && (!timings.scenes || typeof timings.scenes !== "object"
    || Object.values(timings.scenes).some((take) => !take || typeof take !== "object" || !Array.isArray(take.lines)
      || take.lines.some((line) => !line || typeof line !== "object" || typeof line.text !== "string"
        || !Number.isFinite(line.start) || !Number.isFinite(line.end))))) {
    ioIssues.push({ level: "error", gate: "schema:timings", msg: "timings scenes must contain valid narration line arrays" });
    timings = null;
  }
  const base = {
    research,
    ...(project.config.directorIntent === true && { intent: read(paths.intent, "intent") }),
    timings,
  };
  if (!fragmented) return { ...base, script: opt(paths.script), storyboard: opt(paths.storyboard), assets: opt(paths.assets) };
  const frag = loadFragmentPlan(project, { target, narrativeOnly });
  const { script } = frag;
  const scopedScript = target && script && frag.fragments.length
    ? { ...script, scenes: script.scenes.filter((scene) => frag.fragments[0]?.sceneIds.includes(scene.id)) }
    : script;
  const scopedTimings = target && timings
    ? { ...timings, scenes: Object.fromEntries(Object.entries(timings.scenes ?? {}).filter(([id]) => frag.fragments[0]?.sceneIds.includes(id))) }
    : timings;
  const scopedAssets = new Set(frag.fragments[0]?.localAssetIds);
  if (target) {
    const carried = (frag.continuityContext ?? []).flatMap(({ scenes }) => scenes.map(({ type, props }) =>
      type === "canvas" ? props?.items : type === "tableau" ? props?.elements : null));
    for (const id of assetRefs([frag.storyboard, carried, project.config.watermark])) scopedAssets.add(id);
    for (const { shots } of frag.storyboard?.scenes ?? []) {
      if (!Array.isArray(shots)) continue;
      for (const shot of shots) {
        if (shot.visualSource?.footage) scopedAssets.add(shot.visualSource.footage);
      }
    }
  }
  return {
    ...base,
    fragmented: true,
    target,
    script: scopedScript,
    timings: scopedTimings ?? (target && Array.isArray(scopedScript?.scenes) && scopedScript.scenes.length && scopedScript.scenes.every((sc) => !sceneLines(sc, project.config).length)
      ? { scenes: {} } : null),
    blueprint: frag.blueprint,
    fragments: frag.fragments,
    fragmentIssues: [...ioIssues, ...frag.issues],
    continuityContext: frag.continuityContext,
    storyboard: frag.storyboard,
    assets: target ? { items: frag.assets.items.filter(({ id }) => scopedAssets.has(id)) } : frag.assets,
  };
}

// `plan` checks plan files held in memory instead of the ones on disk (onevideo fix tries its changes first).
export function checkProject(project, { needTimings = false, staleVariantTimings = false, evidence = false, visualOnly = false, plan = loadPlan(project), fragmentApproval } = {}) {
  const { config } = project;
  const issues = [...schemaGate("project", config)];
  if (config.directorIntent === true) {
    if (!plan.intent) issues.push({ level: "error", gate: "schema:intent", msg: "missing plan/intent.json (stage: proposal)" });
    else issues.push(...schemaGate("intent", plan.intent));
  }
  if (plan.research) issues.push(...schemaGate("research", plan.research));
  if (!plan.fragmented) {
    if (!plan.script) issues.push({ level: "error", gate: "files", msg: "missing plan/script.json (stage: script)" });
    else issues.push(...schemaGate("script", plan.script));
  }
  if (plan.fragmented) {
    const upstream = fragmentUpstreamIssue(project);
    if (upstream) issues.push({ level: "error", gate: "fragment-upstream", msg: upstream });
    issues.push(...(plan.fragmentIssues ?? []));
    if (!plan.target && Array.isArray(plan.blueprint?.fragments) && plan.blueprint.fragments.length >= 3) {
      const energies = new Set(plan.blueprint.fragments.map((f) => f.energy));
      if (energies.size === 1) {
        issues.push({ level: "warn", gate: "fragment-rhythm", msg: `all ${plan.blueprint.fragments.length} fragments share the same energy (${[...energies][0]}); vary energy across fragments for macro rhythm progression` });
      }
    }
  } else {
    if (!plan.storyboard) issues.push({ level: "error", gate: "files", msg: "missing plan/storyboard.json (stage: storyboard)" });
    else issues.push(...schemaGate("storyboard", plan.storyboard));
    if (plan.assets) issues.push(...schemaGate("assets", plan.assets));
  }
  // Content gates need well-formed inputs; a missing later-stage file must not hide script-stage errors.
  const invalid = new Set(issues.filter((i) => i.level === "error" && i.gate.startsWith("schema:")).map((i) => i.gate.slice(7)));
  const scriptOk = plan.script && !invalid.has("script") && !invalid.has("research") && !invalid.has("project");
  const fragOk = !plan.fragmented || !issues.some((i) => i.level === "error" && (i.gate.startsWith("fragment") || i.gate === "schema:blueprint" || i.gate === "schema:fragment" || i.gate === "files"));
  const boardSchemaOk = scriptOk && fragOk && plan.storyboard && !invalid.has("storyboard");
  const boardOk = boardSchemaOk && !invalid.has("assets") && !invalid.has("timings");

  let timeline = null;
  if (config.directorIntent === true && !invalid.has("intent")) {
    if (!invalid.has("research")) issues.push(...claimSourceGate(plan.intent, plan.research, scriptOk && !plan.target ? plan.script : null));
    if (boardSchemaOk) issues.push(...claimEvidenceGate(plan.intent, plan.script, plan.storyboard));
  }
  if (scriptOk) {
    issues.push(...numbersGate(plan.script, plan.research, config));
    issues.push(...captionGate(plan.script, config));
    // Measured on the timeline when it compiles (below); estimated from the script until then.
    if (!plan.target && !fragmentApproval && !(boardOk && plan.timings)) issues.push(...budgetGate(plan.script, config));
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
    if (fragmentApproval === "storyboard") issues.push(...budgetGate(plan.script, config, null, plan.storyboard));
    let res;
    const needsContinuity = plan.target && plan.fragments[0]?.continueVisualState;
    if (!sourceErrors.length && plan.timings && !needsContinuity) {
      try {
        res = compileTimeline({ config, authoredConfig, script: plan.script, storyboard: plan.storyboard, timings: plan.timings, assets, research: plan.research, root: project.root, visualOnly, fragments: plan.fragments, blueprint: plan.blueprint, fragmentTarget: plan.target, selectedSources });
      } catch (error) {
        if (!(error instanceof OffscreenSourcesError)) throw error;
        res = { timeline: null, errors: [], warnings: [] };
      }
    } else if (plan.timings && needsContinuity) {
      issues.push({ level: "warn", gate: "fragment-continuity", at: { fragment: plan.target }, msg: "timed checks require the preceding world state; use the full-cut render" });
    }
    issues.push(...storyboardGate(plan.storyboard, plan.script, config, assets, { timeline: res?.timeline, fragmented: plan.fragmented, wholeCut: !plan.target, selectedSources }));
    issues.push(...slideshowRiskGate(plan.storyboard, plan.assets));
    const policy = plan.fragmented ? fragmentPolicyIssues(plan, config, res?.timeline, assets, selectedSources) : drawnGate(plan.storyboard, plan.assets, config);
    issues.push(...policy);
    if (plan.fragmented && !plan.target && res?.timeline) issues.push(...fragmentPacingGate(res.timeline));
    if (assets && !plan.timings) issues.push(...assetsGate(gatedAssets(assetRefs(plan.storyboard)), config));
    if (plan.timings && res) {
      issues.push(...timingsGate(plan.script, plan.timings, config, project.root));
      issues.push(...pronunciationGate(plan.script, plan.timings, config, project.root));
      issues.push(...rateGate(plan.script, plan.timings, config));
      if (!plan.target) issues.push(...budgetGate(plan.script, config, res.timeline));
      if (assets) {
        const used = res.timeline && new Set(Object.keys(res.timeline.assets ?? {}));
        issues.push(...assetsGate(gatedAssets(used ?? assetRefs(plan.storyboard)), config, used));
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
        if (!plan.fragmented) issues.push(...elementDensityGate(res.timeline, config));
        const covered = new Set(rhythm.filter((i) => i.fix?.with && i.fix.path[0] === "cues").map((i) => i.fix.scene));
        issues.push(...revealGate(res.timeline).filter((i) => !covered.has(i.at.scene)), ...rhythm, ...openingGate(res.timeline, config), ...echoGate(res.timeline, config), ...deviceGate(res.timeline, config), ...layoutGate(res.timeline, config), ...framingGate(res.timeline, config), ...groundingGate(res.timeline, config, plan.storyboard), ...densityGate(res.timeline, assets, config, { wholeCut: !plan.target }));
      }
      if (!plan.fragmented || !policy.some((i) => i.level === "error")) timeline = res.timeline;
    } else if (staleVariantTimings) {
      issues.push({ level: "error", gate: "timings", msg: `${project.aspect} timings are stale; layout checks require fresh timings. Run: onevideo tts` });
    } else if (needTimings && !plan.timings) issues.push({ level: "error", gate: "files", msg: "missing plan/timings.json; run: onevideo tts" });
  }
  if (plan.target) for (const issue of issues) {
    issue.at = { fragment: plan.target, ...issue.at };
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

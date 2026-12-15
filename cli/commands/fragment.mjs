// fragment list | pipelines | validate | preview | render
import { UserError, loadProject, readJson, log } from "../lib/core/project.mjs";
import { hasFragments, listFragmentPipelines, loadBlueprint } from "../lib/fragments/index.mjs";
import { checkProject, loadPlan, printIssues } from "../lib/review/check.mjs";
import { fragmentRangeStatus } from "../lib/timeline/fragment-provenance.mjs";

export async function fragment(args, actions = {}) {
  const [sub, target] = args._;
  if (!sub || sub === "pipelines") {
    const pipes = listFragmentPipelines();
    if (args.json) { console.log(JSON.stringify(pipes, null, 2)); return; }
    for (const p of pipes) {
      log(`${p.name.padEnd(18)} ${p.title}${p.status === "planned" ? " [planned]" : ""} (default: ${p.defaultStyle}, policy: ${p.assetPolicy.mode})`);
    }
    return;
  }

  const project = loadProject();
  if (!hasFragments(project)) {
    throw new UserError("this project has no plan/blueprint.json (not in fragmented mode)");
  }

  if (sub === "list") {
    const bp = loadBlueprint(project);
    if (!bp) throw new UserError("missing plan/blueprint.json");
    let tl;
    try { tl = readJson(project.paths.timeline, null); }
    catch { tl = {}; }
    const rangeStatus = fragmentRangeStatus(project, tl);
    const tlById = new Map((rangeStatus === "current" ? tl.fragments : []).map((f) => [f.id, f]));
    const rows = (bp.fragments ?? []).map((f) => {
      const tf = tlById.get(f.id);
      return {
        ...f,
        ...(tf && { from: tf.from, to: tf.to, start: tf.start, duration: tf.duration }),
      };
    });
    if (args.json) { console.log(JSON.stringify({ theme: bp.theme, rangeStatus, fragments: rows }, null, 2)); return; }
    log(`theme: ${bp.theme.coreQuestion}`);
    if (rangeStatus !== "current") log(`frame ranges: ${rangeStatus}; run onevideo timeline to refresh`);
    for (const r of rows) {
      const span = r.duration !== undefined ? `  ${r.start}s +${r.duration}s [${r.from}-${r.to}]` : "";
      log(`  ${r.id.padEnd(16)} ${r.pipeline.padEnd(16)} ${r.style.padEnd(16)} ${r.beat.padEnd(8)} E${r.energy}  scenes=${r.sceneIds.join(",")}${span}`);
    }
    return;
  }

  if (sub === "validate") {
    const { issues } = checkProject(project, { plan: loadPlan(project, { target }), visualOnly: Boolean(target) });
    if (args.json) {
      console.log(JSON.stringify({ ok: !issues.some((i) => i.level === "error"), issues }, null, 2));
    } else {
      printIssues(issues);
      const errs = issues.filter((i) => i.level === "error").length;
      const warns = issues.filter((i) => i.level === "warn").length;
      log(errs ? `✗ ${errs} error(s), ${warns} warning(s)` : `✓ fragment validation passed (${warns} warning(s))`);
    }
    if (issues.some((i) => i.level === "error")) process.exitCode = 1;
    return;
  }

  if (sub === "preview") {
    if (!target) throw new UserError("usage: onevideo fragment preview <id> [--at 0.3,0.8]");
    if (!actions.stills) throw new UserError("fragment preview requires the CLI dispatcher");
    return actions.stills({ ...args, _: [] }, { fragment: target });
  }

  if (sub === "render") {
    if (!target) throw new UserError("usage: onevideo fragment render <id> [--draft] [--with-overlays] [--force]");
    if (!actions.render) throw new UserError("fragment render requires the CLI dispatcher");
    return actions.render({ ...args, _: [], fragment: target });
  }

  throw new UserError(`unknown fragment subcommand "${sub}" (use: pipelines, list, validate, preview, render)`);
}

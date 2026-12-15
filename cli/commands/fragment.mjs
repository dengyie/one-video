// fragment list | pipelines | validate | preview | render
import { existsSync } from "node:fs";
import { UserError, loadProject, readJson, log } from "../lib/core/project.mjs";
import { hasFragments, listFragmentPipelines, loadBlueprint, collectSceneAssetIds, fragmentSceneIds } from "../lib/fragments/index.mjs";
import { checkProject, printIssues } from "../lib/review/check.mjs";

export async function fragment(args, actions = {}) {
  const [sub, target] = args._;
  if (!sub || sub === "pipelines") {
    const pipes = listFragmentPipelines();
    if (args.json) { console.log(JSON.stringify(pipes, null, 2)); return; }
    for (const p of pipes) {
      log(`${p.name.padEnd(18)} ${p.title} (default: ${p.defaultStyle}, policy: ${p.assetPolicy.mode})`);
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
    const tl = existsSync(project.paths.timeline) ? readJson(project.paths.timeline) : null;
    const tlById = new Map((tl?.fragments ?? []).map((f) => [f.id, f]));
    const rows = (bp.fragments ?? []).map((f) => {
      const tf = tlById.get(f.id);
      return {
        ...f,
        ...(tf && { from: tf.from, to: tf.to, start: tf.start, duration: tf.duration }),
      };
    });
    if (args.json) { console.log(JSON.stringify({ theme: bp.theme, fragments: rows }, null, 2)); return; }
    log(`theme: ${bp.theme.coreQuestion}`);
    for (const r of rows) {
      const span = r.duration !== undefined ? `  ${r.start}s +${r.duration}s [${r.from}-${r.to}]` : "";
      log(`  ${r.id.padEnd(16)} ${r.pipeline.padEnd(16)} ${r.style.padEnd(16)} ${r.beat.padEnd(8)} E${r.energy}  scenes=${r.sceneIds.join(",")}${span}`);
    }
    return;
  }

  if (sub === "validate") {
    const res = checkProject(project);
    let issues = res.issues;
    if (target) {
      const bp = res.plan.blueprint ?? loadBlueprint(project);
      const ids = new Set(fragmentSceneIds(bp, target));
      const assetIds = new Set();
      for (const sc of res.plan.storyboard?.scenes ?? []) {
        if (ids.has(sc.id)) collectSceneAssetIds(sc, assetIds);
      }
      const globalGates = new Set(["schema:blueprint", "schema:project", "files"]);
      issues = issues.filter((i) =>
        globalGates.has(i.gate)
        || i.msg.includes(`"${target}"`)
        || [...ids].some((sid) => i.msg.includes(`"${sid}"`))
        || [...assetIds].some((aid) => i.msg.includes(`"${aid}"`)));
    }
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
    const bp = loadBlueprint(project);
    const ids = fragmentSceneIds(bp, target);
    if (!actions.stills) throw new UserError("fragment preview requires the CLI dispatcher");
    return actions.stills({ ...args, _: [], scene: ids.join(",") });
  }

  if (sub === "render") {
    if (!target) throw new UserError("usage: onevideo fragment render <id> [--draft] [--with-overlays] [--force]");
    if (!actions.render) throw new UserError("fragment render requires the CLI dispatcher");
    return actions.render({ ...args, _: [], fragment: target });
  }

  throw new UserError(`unknown fragment subcommand "${sub}" (use: pipelines, list, validate, preview, render)`);
}

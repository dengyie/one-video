import { existsSync } from "node:fs";
import { join } from "node:path";
import { UserError, readJson, styleDef } from "../core/project.mjs";
import { blueprintPath, fragmentDir } from "../core/fragment-inputs.mjs";
import { loadSchema, validate, validateNamed } from "../core/schema.mjs";
import { fragmentPipelineDef, isBrightStyle } from "./registry.mjs";

const INHERITABLE_SCENES = new Set(["canvas", "tableau"]);

function continuityContext(project, blueprint, target, first) {
  const context = [];
  for (let i = blueprint.fragments.findIndex(({ id }) => id === target); i > 0;) {
    const entry = blueprint.fragments[i];
    if (!entry.continueVisualState || !INHERITABLE_SCENES.has(first?.type) || first.props?.inherit !== true) break;
    const previous = blueprint.fragments[--i];
    if (previous.pipeline !== entry.pipeline || previous.style !== entry.style) break;
    try {
      const board = readJson(join(fragmentDir(project, previous.id), "storyboard.json"));
      const schema = loadSchema("storyboard");
      if (!Array.isArray(board?.scenes)
        || board.scenes.length !== previous.sceneIds.length
        || board.scenes.at(-1)?.id !== previous.sceneIds.at(-1) || board.scenes.at(-1)?.type !== first.type) break;
      const world = board.scenes.map((scene, index) => ({ scene, index })).filter(({ scene }) => scene?.type === first.type);
      const reset = world.findLastIndex(({ scene }) => scene.props?.inherit !== true);
      const carried = world.slice(Math.max(0, reset));
      if (carried.some(({ scene, index }) => scene.id !== previous.sceneIds[index]
        || validate(schema.$defs.scene, scene, schema).length
        || validate(schema.props[scene.type], scene.props ?? {}, schema).length)) break;
      const scenes = carried.map(({ scene }) => scene);
      const continues = reset < 0 && board.scenes[0] === scenes[0] && previous.continueVisualState;
      context.unshift({ ...previous, continueVisualState: continues, scenes });
      first = continues ? scenes[0] : null;
    } catch {
      break;
    }
  }
  return context;
}

export { blueprintPath, fragmentDir, hasFragments } from "../core/fragment-inputs.mjs";

export function loadBlueprint(project) {
  const p = blueprintPath(project);
  return existsSync(p) ? readJson(p) : null;
}

export function applyVisualAnchor(style, visualAnchor) {
  if (!visualAnchor) return structuredClone(style);
  const out = structuredClone(style);
  out.colors = { ...(out.colors ?? {}) };
  if (visualAnchor.accent) out.colors.accent = visualAnchor.accent;
  if (visualAnchor.accentSecondary) out.colors.accent2 = visualAnchor.accentSecondary;
  return out;
}

export function loadFragmentPlan(project, { script = null, baseAssets = null, target, narrativeOnly = false } = {}) {
  const issues = [];
  const bpPath = blueprintPath(project);
  if (!existsSync(bpPath)) {
    issues.push({ level: "error", gate: "files", msg: "missing plan/blueprint.json (required for fragmented mode)" });
    return { blueprint: null, fragments: [], storyboard: null, assets: baseAssets, visualAnchor: null, issues };
  }

  let blueprint;
  try {
    blueprint = readJson(bpPath);
  } catch (e) {
    issues.push({ level: "error", gate: "schema:blueprint", msg: e.message });
    return { blueprint: null, fragments: [], storyboard: null, assets: baseAssets, visualAnchor: null, issues };
  }

  for (const msg of validateNamed("blueprint", blueprint)) {
    issues.push({ level: "error", gate: "schema:blueprint", msg });
  }
  if (issues.length) {
    return { blueprint, fragments: [], storyboard: null, assets: baseAssets, visualAnchor: blueprint?.visualAnchor ?? null, issues };
  }

  const visualAnchor = blueprint.visualAnchor ?? null;
  const allowVividNight = visualAnchor?.allowVividNight === true;
  const seenFragIds = new Set(blueprint.fragments.map(({ id }) => id));
  if (target) fragmentSceneIds(blueprint, target);
  const visited = new Set();
  const seenSceneIds = new Map();
  const mergedScenes = [];
  const assetItems = new Map();
  if (!narrativeOnly) for (const item of baseAssets?.items ?? []) assetItems.set(item.id, item);

  const fragments = [];
  let context = [];
  for (const [index, entry] of blueprint.fragments.entries()) {
    if (target && entry.id !== target) continue;
    const addIssue = (issue) => issues.push({ ...issue, at: { ...issue.at, fragment: entry.id } });
    const fragTag = `fragment "${entry.id}"`;
    if (visited.has(entry.id)) {
      addIssue({ level: "error", gate: "fragment", msg: `${fragTag}: duplicate fragment id in blueprint.json` });
      continue;
    }
    visited.add(entry.id);

    let pipeDef = null;
    try {
      pipeDef = fragmentPipelineDef(entry.pipeline);
    } catch (e) {
      addIssue({ level: "error", gate: "fragment-pipeline", msg: `${fragTag}: ${e.message}` });
    }

    let style = null;
    try {
      style = styleDef(entry.style);
    } catch (e) {
      addIssue({ level: "error", gate: "fragment-style", msg: `${fragTag}: ${e.message}` });
    }

    if (pipeDef && style) {
      const inAllowed = pipeDef.allowedStyles.includes(entry.style);
      const inVividNight = Boolean(pipeDef.vividNightStyles?.includes(entry.style));
      if (!inAllowed && !(allowVividNight && inVividNight)) {
        addIssue({
          level: "error",
          gate: "fragment-style",
          msg: `${fragTag}: style "${entry.style}" is not allowed for pipeline "${entry.pipeline}" (allowed: ${pipeDef.allowedStyles.join(", ")}${inVividNight ? "; vivid-night requires visualAnchor.allowVividNight: true" : ""})`,
        });
      } else if (!isBrightStyle(style) && !(allowVividNight && inVividNight)) {
        addIssue({
          level: "error",
          gate: "fragment-style",
          msg: `${fragTag}: style "${entry.style}" has a dark/grey background (${style.colors?.bg}); default fragments must use a bright style`,
        });
      }
    }

    if (narrativeOnly) continue;
    const dir = fragmentDir(project, entry.id);
    const metaPath = join(dir, "fragment.json");
    if (existsSync(metaPath)) {
      try {
        const meta = readJson(metaPath);
        for (const msg of validateNamed("fragment", meta)) {
          addIssue({ level: "error", gate: "schema:fragment", msg: `${fragTag}: ${msg}` });
        }
        for (const field of ["id", "pipeline", "style", "beat", "energy"]) {
          if (meta[field] !== undefined && meta[field] !== entry[field]) {
            addIssue({
              level: "error",
              gate: "fragment",
              msg: `${fragTag}: fragment.json ${field} (${JSON.stringify(meta[field])}) disagrees with blueprint.json (${JSON.stringify(entry[field])})`,
            });
          }
        }
      } catch (e) {
        addIssue({ level: "error", gate: "schema:fragment", msg: `${fragTag}: ${e.message}` });
      }
    }

    const sbPath = join(dir, "storyboard.json");
    if (!existsSync(sbPath)) {
      addIssue({ level: "error", gate: "files", msg: `${fragTag}: missing plan/fragments/${entry.id}/storyboard.json` });
      continue;
    }

    let sb;
    try {
      sb = readJson(sbPath);
    } catch (e) {
      addIssue({ level: "error", gate: "schema:storyboard", msg: `${fragTag}: ${e.message}` });
      continue;
    }

    const sbSchema = loadSchema("storyboard");
    const sbErrors = validate(sbSchema, sb);
    if (!sbErrors.length) {
      (sb.scenes ?? []).forEach((sc, idx) => validate(sbSchema.props?.[sc.type], sc.props ?? {}, sbSchema, `$.scenes[${idx}](${sc.id}).props`, sbErrors));
    }
    for (const msg of sbErrors) {
      addIssue({ level: "error", gate: "schema:storyboard", msg: `${fragTag}: ${msg}` });
    }
    if (sbErrors.length) continue;

    const fragAssetsPath = join(dir, "assets.json");
    const localAssetIds = [];
    if (existsSync(fragAssetsPath)) {
      try {
        const fa = readJson(fragAssetsPath);
        for (const msg of validateNamed("assets", fa)) {
          addIssue({ level: "error", gate: "schema:assets", msg: `${fragTag}: ${msg}` });
        }
        for (const item of fa.items ?? []) {
          localAssetIds.push(item.id);
          if (assetItems.has(item.id)) {
            addIssue({ level: "error", gate: "fragment-assets", at: { asset: item.id }, msg: `${fragTag}: duplicate asset id "${item.id}" across manifests; declare shared assets once in plan/assets.json` });
          } else {
            assetItems.set(item.id, item);
          }
        }
      } catch (e) {
        addIssue({ level: "error", gate: "schema:assets", msg: `${fragTag}: ${e.message}` });
      }
    }

    const sbIds = (sb.scenes ?? []).map((s) => s.id);
    if (sbIds.length !== entry.sceneIds.length || sbIds.some((id, idx) => id !== entry.sceneIds[idx])) {
      addIssue({
        level: "error",
        gate: "fragment",
        msg: `${fragTag}: storyboard scene ids [${sbIds.join(", ")}] must match blueprint sceneIds [${entry.sceneIds.join(", ")}]`,
      });
    }

    const previous = blueprint.fragments[index - 1];
    const first = sb.scenes?.[0];
    if (target) context = continuityContext(project, blueprint, target, first);
    const predecessor = target ? context.at(-1)?.scenes.at(-1) : mergedScenes.at(-1);
    const availableWorlds = new Set();
    if (entry.continueVisualState) {
      if (previous?.pipeline === entry.pipeline && previous?.style === entry.style
        && predecessor?.id === previous.sceneIds.at(-1) && predecessor?.type === first?.type
        && INHERITABLE_SCENES.has(first?.type) && first.props?.inherit === true) {
        availableWorlds.add(first.type);
      } else {
        addIssue({
          level: "error",
          gate: "fragment-continuity",
          at: { scene: first?.id },
          msg: `${fragTag}: continueVisualState requires the first scene to inherit from the preceding fragment's last scene of the same canvas or tableau type, pipeline and style`,
        });
      }
    }

    for (const sc of sb.scenes ?? []) {
      if (sc.chapterStyle && sc.chapterStyle !== entry.style) {
        addIssue({
          level: "error",
          gate: "fragment-style",
          at: { scene: sc.id },
          msg: `${fragTag} scene "${sc.id}": chapterStyle "${sc.chapterStyle}" conflicts with fragment style "${entry.style}"`,
        });
      }
      if (INHERITABLE_SCENES.has(sc.type)) {
        if (sc.props?.inherit && !availableWorlds.has(sc.type)) {
          addIssue({
            level: "error",
            gate: "fragment-continuity",
            at: { scene: sc.id },
            msg: `${fragTag} scene "${sc.id}": ${sc.type} inherit needs an earlier ${sc.type} within this fragment or an explicit continueVisualState bridge`,
          });
        }
        availableWorlds.add(sc.type);
      }
      if (seenSceneIds.has(sc.id)) {
        addIssue({
          level: "error",
          gate: "fragment",
          at: { scene: sc.id },
          msg: `${fragTag}: scene "${sc.id}" already defined in fragment "${seenSceneIds.get(sc.id)}"`,
        });
      } else {
        seenSceneIds.set(sc.id, entry.id);
      }

      mergedScenes.push(sc);
    }

    const resolvedTheme = style ? applyVisualAnchor(style, visualAnchor) : null;
    fragments.push({
      ...entry,
      theme: resolvedTheme,
      pipelineDef: pipeDef,
      localAssetIds,
    });
  }

  if (blueprint.theme?.callback) {
    const { fromFragment, toFragment } = blueprint.theme.callback;
    if (!seenFragIds.has(fromFragment)) {
      issues.push({ level: "error", gate: "fragment", msg: `blueprint callback.fromFragment "${fromFragment}" is not a declared fragment` });
    }
    if (!seenFragIds.has(toFragment)) {
      issues.push({ level: "error", gate: "fragment", msg: `blueprint callback.toFragment "${toFragment}" is not a declared fragment` });
    }
  }

  if (narrativeOnly && Array.isArray(script?.scenes)) {
    for (const entry of blueprint.fragments) for (const id of entry.sceneIds) {
      if (seenSceneIds.has(id)) issues.push({ level: "error", gate: "fragment", at: { fragment: entry.id, scene: id }, msg: `blueprint scene "${id}" is declared more than once` });
      seenSceneIds.set(id, entry.id);
    }
  }
  if (Array.isArray(script?.scenes)) {
    const scriptIds = new Set(script.scenes.map((s) => s.id));
    const targetIds = new Set(blueprint.fragments.find((entry) => entry.id === target)?.sceneIds);
    for (const sc of script.scenes) {
      if (target && !targetIds.has(sc.id) && sc.fragmentId !== target) continue;
      const owner = seenSceneIds.get(sc.id);
      if (sc.fragmentId && !seenFragIds.has(sc.fragmentId)) {
        issues.push({ level: "error", gate: "fragment", at: { fragment: owner ?? sc.fragmentId, scene: sc.id }, msg: `script scene "${sc.id}" references unknown fragmentId "${sc.fragmentId}"` });
      } else if (sc.fragmentId && owner && sc.fragmentId !== owner) {
        issues.push({ level: "error", gate: "fragment", at: { fragment: owner, scene: sc.id }, msg: `script scene "${sc.id}" declares fragmentId "${sc.fragmentId}" but belongs to "${owner}" in blueprint.json` });
      } else if (narrativeOnly && !owner) {
        issues.push({ level: "error", gate: "fragment", at: { scene: sc.id }, msg: `script scene "${sc.id}" is missing from the blueprint` });
      }
    }
    for (const [sceneId, fragId] of seenSceneIds.entries()) {
      if (!scriptIds.has(sceneId)) {
        issues.push({ level: "error", gate: "fragment", at: { fragment: fragId, scene: sceneId }, msg: `fragment "${fragId}" scene "${sceneId}" is missing from plan/script.json` });
      }
    }
  }

  const mergedAssets = assetItems.size > 0 || baseAssets ? { items: [...assetItems.values()] } : null;
  return {
    blueprint,
    fragments,
    storyboard: mergedScenes.length ? { scenes: mergedScenes } : null,
    continuityContext: context,
    assets: mergedAssets,
    visualAnchor,
    issues,
  };
}

export function fragmentSceneIds(timelineOrBlueprint, fragmentId) {
  const list = timelineOrBlueprint?.fragments ?? [];
  const hit = list.find((f) => f.id === fragmentId);
  if (!hit) {
    const known = list.map((f) => f.id).join(", ");
    throw new UserError(`unknown fragment "${fragmentId}"${known ? ` (available: ${known})` : ""}`);
  }
  return hit.sceneIds;
}

export function fragmentFrameRange(timeline, fragmentId) {
  const list = timeline?.fragments ?? [];
  const hit = list.find((f) => f.id === fragmentId);
  if (!hit) {
    const known = list.map((f) => f.id).join(", ");
    throw new UserError(`unknown fragment "${fragmentId}"${known ? ` (available: ${known})` : ""}`);
  }
  return [hit.from, hit.to];
}

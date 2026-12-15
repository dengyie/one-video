import { existsSync } from "node:fs";
import { join } from "node:path";
import { UserError, readJson, styleDef } from "../core/project.mjs";
import { loadSchema, validate, validateNamed } from "../core/schema.mjs";
import { fragmentPipelineDef, isBrightStyle } from "./registry.mjs";

const MEDIA_SCENES = new Set(["footage", "media", "photo-stack", "focus", "parallax", "split"]);
const DRAWN_SCENES = new Set([
  "tableau", "canvas", "timeline", "stat-cards", "bar-compare", "bar-race",
  "line-chart", "share", "compare", "unit-grid", "scale-compare", "map",
]);
const INHERITABLE_SCENES = new Set(["canvas", "tableau"]);

export function blueprintPath(project) {
  return join(project.root, "plan", "blueprint.json");
}

export function fragmentDir(project, fragmentId) {
  return join(project.root, "plan", "fragments", fragmentId);
}

export function hasFragments(project) {
  return project.config?.mode === "fragmented" || existsSync(blueprintPath(project));
}

export function loadBlueprint(project) {
  const p = blueprintPath(project);
  return existsSync(p) ? readJson(p) : null;
}

export function collectSceneAssetIds(v, out = new Set()) {
  if (!v || typeof v !== "object") return out;
  if (Array.isArray(v)) {
    for (const item of v) collectSceneAssetIds(item, out);
    return out;
  }
  if (typeof v.asset === "string" && v.asset) out.add(v.asset);
  if (Array.isArray(v.assets)) {
    for (const id of v.assets) if (typeof id === "string" && id) out.add(id);
  }
  for (const val of Object.values(v)) if (val && typeof val === "object") collectSceneAssetIds(val, out);
  return out;
}

function sceneHasActualMedia(scene) {
  if (MEDIA_SCENES.has(scene.type)) return true;
  return collectSceneAssetIds(scene).size > 0;
}

function sceneHasMediaRef(scene) {
  return sceneHasActualMedia(scene) || scene.background === "media";
}

function sceneHasOnscreenAttribution(scene) {
  if (scene.type === "sources") return true;
  if (Array.isArray(scene.overlays) && scene.overlays.some((ov) => ov?.type === "source")) return true;
  return false;
}

export function applyVisualAnchor(style, visualAnchor) {
  if (!visualAnchor) return structuredClone(style);
  const out = structuredClone(style);
  out.colors = { ...(out.colors ?? {}) };
  if (visualAnchor.accent) out.colors.accent = visualAnchor.accent;
  if (visualAnchor.accentSecondary) out.colors.accent2 = visualAnchor.accentSecondary;
  return out;
}

export function loadFragmentPlan(project, { script = null, baseAssets = null } = {}) {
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
    return { blueprint, fragments: [], storyboard: null, assets: baseAssets, visualAnchor: blueprint.visualAnchor ?? null, issues };
  }

  const visualAnchor = blueprint.visualAnchor ?? null;
  const allowVividNight = visualAnchor?.allowVividNight === true;
  const seenFragIds = new Set();
  const seenSceneIds = new Map();
  const mergedScenes = [];
  const assetItems = new Map();
  for (const item of baseAssets?.items ?? []) assetItems.set(item.id, item);

  const fragments = [];
  for (const [index, entry] of blueprint.fragments.entries()) {
    const fragTag = `fragment "${entry.id}"`;
    if (seenFragIds.has(entry.id)) {
      issues.push({ level: "error", gate: "fragment", msg: `${fragTag}: duplicate fragment id in blueprint.json` });
      continue;
    }
    seenFragIds.add(entry.id);

    let pipeDef = null;
    try {
      pipeDef = fragmentPipelineDef(entry.pipeline);
    } catch (e) {
      issues.push({ level: "error", gate: "fragment-pipeline", msg: `${fragTag}: ${e.message}` });
    }

    let style = null;
    try {
      style = styleDef(entry.style);
    } catch (e) {
      issues.push({ level: "error", gate: "fragment-style", msg: `${fragTag}: ${e.message}` });
    }

    if (pipeDef && style) {
      const inAllowed = pipeDef.allowedStyles.includes(entry.style);
      const inVividNight = Boolean(pipeDef.vividNightStyles?.includes(entry.style));
      if (!inAllowed && !(allowVividNight && inVividNight)) {
        issues.push({
          level: "error",
          gate: "fragment-style",
          msg: `${fragTag}: style "${entry.style}" is not allowed for pipeline "${entry.pipeline}" (allowed: ${pipeDef.allowedStyles.join(", ")}${inVividNight ? "; vivid-night requires visualAnchor.allowVividNight: true" : ""})`,
        });
      } else if (!isBrightStyle(style) && !(allowVividNight && inVividNight)) {
        issues.push({
          level: "error",
          gate: "fragment-style",
          msg: `${fragTag}: style "${entry.style}" has a dark/grey background (${style.colors?.bg}); default fragments must use a bright style`,
        });
      }
    }

    const dir = fragmentDir(project, entry.id);
    const metaPath = join(dir, "fragment.json");
    if (existsSync(metaPath)) {
      try {
        const meta = readJson(metaPath);
        for (const msg of validateNamed("fragment", meta)) {
          issues.push({ level: "error", gate: "schema:fragment", msg: `${fragTag}: ${msg}` });
        }
        for (const field of ["id", "pipeline", "style", "beat", "energy"]) {
          if (meta[field] !== undefined && meta[field] !== entry[field]) {
            issues.push({
              level: "error",
              gate: "fragment",
              msg: `${fragTag}: fragment.json ${field} (${JSON.stringify(meta[field])}) disagrees with blueprint.json (${JSON.stringify(entry[field])})`,
            });
          }
        }
      } catch (e) {
        issues.push({ level: "error", gate: "schema:fragment", msg: `${fragTag}: ${e.message}` });
      }
    }

    const sbPath = join(dir, "storyboard.json");
    if (!existsSync(sbPath)) {
      issues.push({ level: "error", gate: "files", msg: `${fragTag}: missing plan/fragments/${entry.id}/storyboard.json` });
      continue;
    }

    let sb;
    try {
      sb = readJson(sbPath);
    } catch (e) {
      issues.push({ level: "error", gate: "schema:storyboard", msg: `${fragTag}: ${e.message}` });
      continue;
    }

    const sbSchema = loadSchema("storyboard");
    const sbErrors = validate(sbSchema, sb);
    if (!sbErrors.length) {
      (sb.scenes ?? []).forEach((sc, idx) => validate(sbSchema.props?.[sc.type], sc.props ?? {}, sbSchema, `$.scenes[${idx}](${sc.id}).props`, sbErrors));
    }
    for (const msg of sbErrors) {
      issues.push({ level: "error", gate: "schema:storyboard", msg: `${fragTag}: ${msg}` });
    }

    const fragAssetsPath = join(dir, "assets.json");
    if (existsSync(fragAssetsPath)) {
      try {
        const fa = readJson(fragAssetsPath);
        for (const msg of validateNamed("assets", fa)) {
          issues.push({ level: "error", gate: "schema:assets", msg: `${fragTag}: ${msg}` });
        }
        for (const item of fa.items ?? []) {
          if (assetItems.has(item.id)) {
            issues.push({ level: "error", gate: "fragment-assets", msg: `${fragTag}: duplicate asset id "${item.id}" across manifests; declare shared assets once in plan/assets.json` });
          } else {
            assetItems.set(item.id, item);
          }
        }
      } catch (e) {
        issues.push({ level: "error", gate: "schema:assets", msg: `${fragTag}: ${e.message}` });
      }
    }

    const sbIds = (sb.scenes ?? []).map((s) => s.id);
    if (sbIds.length !== entry.sceneIds.length || sbIds.some((id, idx) => id !== entry.sceneIds[idx])) {
      issues.push({
        level: "error",
        gate: "fragment",
        msg: `${fragTag}: storyboard scene ids [${sbIds.join(", ")}] must match blueprint sceneIds [${entry.sceneIds.join(", ")}]`,
      });
    }

    const previous = blueprint.fragments[index - 1];
    const predecessor = mergedScenes.at(-1);
    const first = sb.scenes?.[0];
    const availableWorlds = new Set();
    if (entry.continueVisualState) {
      if (previous?.pipeline === entry.pipeline && previous?.style === entry.style
        && predecessor?.id === previous.sceneIds.at(-1) && predecessor?.type === first?.type
        && INHERITABLE_SCENES.has(first?.type) && first.props?.inherit === true) {
        availableWorlds.add(first.type);
      } else {
        issues.push({
          level: "error",
          gate: "fragment-continuity",
          msg: `${fragTag}: continueVisualState requires the first scene to inherit from the preceding fragment's last scene of the same canvas or tableau type, pipeline and style`,
        });
      }
    }

    let hasMedia = false;
    let hasDrawn = false;
    for (const sc of sb.scenes ?? []) {
      if (sc.chapterStyle && sc.chapterStyle !== entry.style) {
        issues.push({
          level: "error",
          gate: "fragment-style",
          msg: `${fragTag} scene "${sc.id}": chapterStyle "${sc.chapterStyle}" conflicts with fragment style "${entry.style}"`,
        });
      }
      if (INHERITABLE_SCENES.has(sc.type)) {
        if (sc.props?.inherit && !availableWorlds.has(sc.type)) {
          issues.push({
            level: "error",
            gate: "fragment-continuity",
            msg: `${fragTag} scene "${sc.id}": ${sc.type} inherit needs an earlier ${sc.type} within this fragment or an explicit continueVisualState bridge`,
          });
        }
        availableWorlds.add(sc.type);
      }
      if (seenSceneIds.has(sc.id)) {
        issues.push({
          level: "error",
          gate: "fragment",
          msg: `${fragTag}: scene "${sc.id}" already defined in fragment "${seenSceneIds.get(sc.id)}"`,
        });
      } else {
        seenSceneIds.set(sc.id, entry.id);
      }

      if (pipeDef && !pipeDef.allowedScenes.includes(sc.type)) {
        issues.push({
          level: "error",
          gate: "fragment-pipeline",
          msg: `${fragTag} scene "${sc.id}": scene type "${sc.type}" is not allowed in pipeline "${entry.pipeline}"`,
        });
      }

      if (sceneHasActualMedia(sc)) hasMedia = true;
      if (DRAWN_SCENES.has(sc.type)) hasDrawn = true;

      if (pipeDef?.assetPolicy?.mode === "drawn-only" && sceneHasMediaRef(sc)) {
        issues.push({
          level: "error",
          gate: "fragment-pipeline",
          msg: `${fragTag} scene "${sc.id}": pipeline "${entry.pipeline}" is drawn-only and must not reference external media assets`,
        });
      }
      if (pipeDef?.assetPolicy?.allowOnscreenAttribution === false && sceneHasOnscreenAttribution(sc)) {
        issues.push({
          level: "error",
          gate: "fragment-pipeline",
          msg: `${fragTag} scene "${sc.id}": onscreen source/attribution is forbidden in pipeline "${entry.pipeline}"`,
        });
      }

      mergedScenes.push(sc);
    }

    if (pipeDef?.assetPolicy?.mode === "required-mixed") {
      if (pipeDef.assetPolicy.requireMediaAsset !== false && !hasMedia) {
        issues.push({
          level: "error",
          gate: "fragment-pipeline",
          msg: `${fragTag}: pipeline "${entry.pipeline}" requires at least one real media asset scene/reference`,
        });
      }
      if (pipeDef.assetPolicy.requireDrawnExplanation !== false && !hasDrawn) {
        issues.push({
          level: "error",
          gate: "fragment-pipeline",
          msg: `${fragTag}: pipeline "${entry.pipeline}" requires at least one drawn explanation scene (canvas/timeline/tableau/chart)`,
        });
      }
    }

    const resolvedTheme = style ? applyVisualAnchor(style, visualAnchor) : null;
    fragments.push({
      ...entry,
      theme: resolvedTheme,
      pipelineDef: pipeDef,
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

  if (script?.scenes) {
    const scriptIds = new Set(script.scenes.map((s) => s.id));
    for (const sc of script.scenes) {
      const owner = seenSceneIds.get(sc.id);
      if (sc.fragmentId && !seenFragIds.has(sc.fragmentId)) {
        issues.push({ level: "error", gate: "fragment", msg: `script scene "${sc.id}" references unknown fragmentId "${sc.fragmentId}"` });
      } else if (sc.fragmentId && owner && sc.fragmentId !== owner) {
        issues.push({ level: "error", gate: "fragment", msg: `script scene "${sc.id}" declares fragmentId "${sc.fragmentId}" but belongs to "${owner}" in blueprint.json` });
      }
    }
    for (const [sceneId, fragId] of seenSceneIds.entries()) {
      if (!scriptIds.has(sceneId)) {
        issues.push({ level: "error", gate: "fragment", msg: `fragment "${fragId}" scene "${sceneId}" is missing from plan/script.json` });
      }
    }
  }

  const mergedAssets = assetItems.size > 0 || baseAssets ? { items: [...assetItems.values()] } : null;
  return {
    blueprint,
    fragments,
    storyboard: mergedScenes.length ? { scenes: mergedScenes } : null,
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

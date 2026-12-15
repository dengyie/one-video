import { existsSync } from "node:fs";
import { UserError, readJson, styleDef } from "../core/project.mjs";
import { join } from "node:path";
import { blueprintPath, fragmentDir, resolveFragmentSources } from "../core/fragment-inputs.mjs";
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
  if (!existsSync(p)) return null;
  const blueprint = readJson(p);
  const errors = validateNamed("blueprint", blueprint);
  if (errors.length) throw new UserError(`invalid blueprint: ${errors.join("; ")}`);
  return blueprint;
}

export function applyVisualAnchor(style, visualAnchor) {
  if (!visualAnchor) return structuredClone(style);
  const out = structuredClone(style);
  out.colors = { ...(out.colors ?? {}) };
  if (visualAnchor.accent) out.colors.accent = visualAnchor.accent;
  if (visualAnchor.accentSecondary) out.colors.accent2 = visualAnchor.accentSecondary;
  return out;
}

export function loadFragmentPlan(project, options = {}) {
  const { target } = options;
  const sources = resolveFragmentSources(project, options);
  const { blueprint, script, assets, issues } = sources;
  const visualAnchor = blueprint?.visualAnchor ?? null;
  const allowVividNight = visualAnchor?.allowVividNight === true;
  const mergedScenes = [];
  const fragments = [];
  let context = [];
  for (const { entry, index, board: sb, localAssetIds } of sources.fragments) {
    const addIssue = (issue) => issues.push({ ...issue, at: { ...issue.at, fragment: entry.id } });
    const fragTag = `fragment "${entry.id}"`;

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

    if (!sb) continue;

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

  return {
    blueprint,
    script,
    fragments,
    storyboard: mergedScenes.length ? { scenes: mergedScenes } : null,
    continuityContext: context,
    assets,
    visualAnchor,
    issues,
  };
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

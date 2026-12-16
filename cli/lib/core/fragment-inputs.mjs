import { existsSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { readJson, UserError } from "./project.mjs";
import { assetRefs } from "./asset-references.mjs";
import { validateNamed, validateStoryboard } from "./schema.mjs";

export const BLUEPRINT = "plan/blueprint.json";
export const FRAGMENT_NARRATIVE_INPUTS = ["plan/script.json", BLUEPRINT];
export const blueprintPath = (project) => join(project.root, BLUEPRINT);
export const fragmentDir = (project, id) => join(project.root, "plan", "fragments", id);
export const hasFragments = (project) => project.config?.mode === "fragmented" || existsSync(blueprintPath(project));

export function sectionMusicConfig(track) {
  return track.startsWith("music/") ? { file: track } : { track };
}

function checkMusicArc(arc, entries, music, report) {
  const owners = new Map();
  if (arc?.mode !== "sectioned") {
    if (arc?.sections) report("fragment-music", "musicArc.sections requires mode: sectioned");
    return owners;
  }
  if (!arc.sections?.length || music?.enabled === false) report("fragment-music", "sectioned music requires musicArc.sections and enabled background music");
  if (music?.track || music?.file || music?.offset === "auto") {
    report("fragment-music", "sectioned music uses section tracks and a fixed offset; remove music.track, music.file or offset: auto");
  }
  const ids = new Set();
  const ordered = [];
  for (const section of arc.sections ?? []) {
    if (ids.has(section.id)) report("fragment-music", `duplicate music section "${section.id}"`);
    ids.add(section.id);
    const { file, track } = sectionMusicConfig(section.track);
    if (file ? !/^music\/(?:[\w-]+\/)*[\w.-]+\.(?:wav|mp3|m4a|flac|ogg)$/iu.test(file) : !/^[a-z0-9][a-z0-9_-]*$/.test(track)) {
      report("fragment-music", `invalid track "${section.track}" in section "${section.id}"; use a catalog ID or public/music relative path`);
    }
    for (const id of section.fragments) {
      ordered.push(id);
      owners.set(id, section.id);
    }
  }
  if (ordered.length !== entries.length || entries.some(({ id }, i) => id !== ordered[i])) {
    report("fragment-music", "musicArc.sections must cover every fragment exactly once, in blueprint order");
  }
  return owners;
}

export function resolveFragmentSources(project, { target, narrativeOnly = false, allowMissingBoards = false } = {}) {
  const issues = [], files = [], fragments = [], manifests = [];
  const assets = new Map(), assetOwners = new Map(), owners = new Map(), declared = new Set();
  const report = (gate, msg, at) => issues.push({ level: "error", gate, msg, ...(at && { at }) });
  const read = (path, schema, { required, at } = {}) => {
    const abs = join(project.root, path);
    if (!existsSync(abs)) {
      if (required) report("files", `missing ${path}`, at);
      return null;
    }
    try {
      const value = readJson(abs);
      const errors = schema === "storyboard" ? validateStoryboard(value) : validateNamed(schema, value);
      for (const msg of errors) report(`schema:${schema}`, `${path}: ${msg}`, at);
      if (errors.length) return null;
      files.push(path);
      return value;
    } catch (e) {
      report(`schema:${schema}`, e.message, at);
      return null;
    }
  };
  const blueprint = read(BLUEPRINT, "blueprint", { required: true });
  const narration = read("plan/script.json", "script", { required: !allowMissingBoards });
  const media = new Map();
  const addManifest = (path, fragment) => {
    const manifest = read(path, "assets", { at: fragment && { fragment } });
    if (!manifest) return [];
    manifests.push({ path, manifest });
    for (const item of manifest.items) {
      const at = { ...(fragment && { fragment }), asset: item.id };
      if (assets.has(item.id)) report("fragment-assets", `duplicate asset id "${item.id}"; declare shared assets once in plan/assets.json`, at);
      else {
        assets.set(item.id, item);
        assetOwners.set(item.id, fragment);
      }
      const paths = [item.file, item.cutout?.file, typeof item.lut === "object" ? item.lut.file : null].filter((value) => value !== undefined && value !== null);
      for (const file of paths) {
        const rel = `public/${file}`;
        const abs = join(project.root, rel);
        if (/[\\:?#]/.test(file) || file.split("/").some((part) => !part || part === "." || part === "..")
          || (existsSync(abs) && !realpathSync(abs).startsWith(realpathSync(join(project.root, "public")) + sep))) {
          report("fragment-assets", `asset "${item.id}" has an invalid public path "${file}"`, at);
        } else {
          if (!media.has(item.id)) media.set(item.id, []);
          media.get(item.id).push(rel);
        }
      }
    }
    return manifest.items.map(({ id }) => id);
  };
  if (!narrativeOnly) addManifest("plan/assets.json");
  if (blueprint) {
    const arc = blueprint.musicArc;
    const musicOwners = checkMusicArc(arc, blueprint.fragments, project.config.music, report);
    if (arc?.pauseBedDbBelowVoice && (arc.pauseBedDbBelowVoice[0] > arc.pauseBedDbBelowVoice[1] || project.config.music?.enabled === false)) {
      report("fragment-music", "pauseBedDbBelowVoice requires an ascending [min, max] dB range and enabled background music");
    }
    const targetIndex = target ? blueprint.fragments.findIndex(({ id }) => id === target) : -1;
    for (const [index, entry] of blueprint.fragments.entries()) {
      const at = { fragment: entry.id };
      const bridge = !target || index === targetIndex || index === targetIndex - 1 ? entry.bridgeOut : undefined;
      if (bridge?.sfx && !/^(?:synth:)?[a-z0-9][a-z0-9-]*$/.test(bridge.sfx)) report("fragment-bridge", `invalid bridgeOut.sfx "${bridge.sfx}"`, at);
      if (bridge?.musicCue === "switch-section") {
        const current = musicOwners.get(entry.id);
        const next = musicOwners.get(blueprint.fragments[index + 1]?.id);
        if (!current || !next || next === current) report("fragment-music", "switch-section requires a boundary between two musicArc sections", at);
      }
      else if (bridge?.musicCue && project.config.music?.enabled !== false && project.config.soundDirection !== true) {
        report("fragment-music", "bridgeOut.musicCue requires soundDirection: true when background music is enabled", at);
      }
      if (bridge && index === blueprint.fragments.length - 1 && (bridge.transition || bridge.durationBeats || bridge.sfx !== undefined || bridge.musicCue || bridge.chapterCard)) {
        report("fragment-bridge", `the last fragment has no outgoing boundary${bridge.chapterCard ? " for chapterCard" : ""}`, at);
      }
      if (declared.has(entry.id)) {
        report("fragment", `duplicate fragment id "${entry.id}" in blueprint.json`, at);
        continue;
      }
      declared.add(entry.id);
      for (const scene of entry.sceneIds) {
        if (owners.has(scene)) report("fragment", `blueprint scene "${scene}" is declared more than once`, { ...at, scene });
        else owners.set(scene, entry.id);
      }
      if (target && target !== entry.id) continue;
      const dir = `plan/fragments/${entry.id}`;
      const meta = narrativeOnly ? null : read(`${dir}/fragment.json`, "fragment", { at });
      const board = narrativeOnly ? null : read(`${dir}/storyboard.json`, "storyboard", { at, required: !allowMissingBoards });
      const localAssetIds = narrativeOnly ? [] : addManifest(`${dir}/assets.json`, entry.id);
      if (board && (board.scenes.length !== entry.sceneIds.length || board.scenes.some((scene, i) => scene.id !== entry.sceneIds[i]))) {
        report("fragment", `${dir}/storyboard.json scene IDs must match blueprint sceneIds in order`, at);
      }
      if (meta) for (const field of ["id", "pipeline", "style", "beat", "energy"]) {
        if (meta[field] !== entry[field]) report("fragment", `${dir}/fragment.json ${field} disagrees with blueprint.json`, at);
      }
      fragments.push({ entry, index, board, localAssetIds });
    }
    if (target && !declared.has(target)) throw new UserError(`unknown fragment "${target}" (available: ${[...declared].join(", ")})`);
    const callback = blueprint.theme.callback;
    if (callback) for (const field of ["fromFragment", "toFragment"]) {
      if (!declared.has(callback[field])) report("fragment", `blueprint callback.${field} "${callback[field]}" is not a declared fragment`);
    }
    if (narration) {
      const seen = new Set();
      const expected = [...owners.keys()];
      narration.scenes.forEach(({ id, fragmentId }, i) => {
        const owner = owners.get(id);
        const at = { fragment: owner ?? fragmentId, scene: id };
        if (seen.has(id)) report("fragment", `duplicate script scene "${id}"`, at);
        if (!owner) report("fragment", `script scene "${id}" is missing from the blueprint`, at);
        else if (fragmentId && fragmentId !== owner) report("fragment", `script scene "${id}" declares fragmentId "${fragmentId}" but belongs to "${owner}" in blueprint.json`, at);
        if (owner && expected[i] !== id) report("fragment", `script scene "${id}" is out of blueprint order (position ${i + 1} expects "${expected[i] ?? "(none)"}")`, at);
        seen.add(id);
      });
      for (const [id, fragment] of owners) {
        if (!seen.has(id)) report("fragment", `blueprint scene "${id}" is missing from plan/script.json`, { fragment, scene: id });
      }
    }
  }
  for (const { entry, board } of fragments) for (const scene of board?.scenes ?? []) {
    for (const asset of assetRefs([scene.props, scene.backdrop, scene.overlays])) {
      const owner = assetOwners.get(asset);
      const at = { fragment: entry.id, scene: scene.id, asset };
      if (!assets.has(asset)) report("fragment-assets", `scene "${scene.id}" uses undeclared asset "${asset}"`, at);
      else if (owner && owner !== entry.id) report("fragment-assets", `scene "${scene.id}" uses "${asset}" from fragment "${owner}"; declare shared assets in plan/assets.json`, at);
    }
  }
  const storyboard = { scenes: fragments.flatMap(({ board }) => board?.scenes ?? []) };
  const used = assetRefs([storyboard, project.config.watermark]);
  const mediaFiles = [...new Set([...used].flatMap((id) => media.get(id) ?? []))].sort();
  return { blueprint, script: narration, fragments, storyboard, assets: { items: [...assets.values()] }, manifests, files, mediaFiles, issues };
}

export function requireFragmentSources(project, options) {
  const sources = resolveFragmentSources(project, options);
  if (sources.issues.length) throw new UserError(sources.issues.map(({ msg }) => msg).join("\n"));
  return sources;
}

export function fragmentStoryboardProducts(project) {
  const sources = resolveFragmentSources(project);
  return sources.issues.length ? [] : sources.files;
}

import { readdirSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileSha256 } from "./content-hash.mjs";
import { requireFragmentSources } from "./fragment-inputs.mjs";
import { loadProject } from "./project.mjs";

function within(root, path) {
  const rel = relative(root, path);
  return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function hashPaths(root, paths) {
  const files = new Map();
  const realRoot = realpathSync(root);
  function add(path, directory) {
    const file = resolve(root, path);
    if (!within(root, file) || !within(realRoot, realpathSync(file))) throw new Error(`path outside project: ${path}`);
    if (directory) {
      for (const entry of readdirSync(file, { withFileTypes: true })) {
        add(`${path}/${entry.name}`, entry.isDirectory());
      }
    } else files.set(relative(root, file).split(sep).join("/"), fileSha256(file));
  }
  for (const [path, directory] of paths) add(path, directory);
  return Object.fromEntries([...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

export function previewInputs(root, timeline) {
  const paths = [["plan/timeline.json"]];
  if (timeline.fragments?.length) {
    const { files, mediaFiles } = requireFragmentSources(loadProject(root));
    for (const path of [...files, ...mediaFiles]) paths.push([path]);
  }
  const media = (file, directory) => { if (file) paths.push([`public/${file}`, directory]); };
  for (const asset of Object.values(timeline.assets ?? {})) {
    media(asset.src);
    media(asset.seq, true);
    media(asset.depth, asset.kind === "video");
    media(asset.luma);
  }
  for (const scene of timeline.scenes ?? []) {
    media(scene.audio);
    for (const overlay of scene.overlays ?? []) {
      if (overlay.type === "sticker") media(overlay.cutout?.src);
    }
  }
  media(timeline.music?.src);
  for (const cue of timeline.sfx ?? []) media(cue.src);
  const source = timeline.captions?.source;
  if (source?.kind === "external") paths.push([source.file]);
  const hashes = hashPaths(root, paths);
  if (source?.kind === "external" && hashes[relative(root, resolve(root, source.file)).split(sep).join("/")] !== source.sha256) {
    throw new Error("external captions changed after the timeline was compiled");
  }
  return hashes;
}

export function previewEvidence(root, manifest) {
  if (!manifest.sheets?.length || !manifest.scenes?.length || manifest.scenes.some((scene) => !scene.stills?.length)) {
    throw new Error("incomplete preview evidence");
  }
  return hashPaths(root, [...manifest.sheets, ...manifest.scenes.flatMap((scene) => scene.stills), ...(manifest.reports ?? [])].map((file) => [file]));
}

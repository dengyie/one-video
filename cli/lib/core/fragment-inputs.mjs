import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJson } from "./project.mjs";
import { validateNamed } from "./schema.mjs";

export const BLUEPRINT = "plan/blueprint.json";
export const FRAGMENT_NARRATIVE_INPUTS = ["plan/script.json", BLUEPRINT];
export const blueprintPath = (project) => join(project.root, BLUEPRINT);
export const fragmentDir = (project, id) => join(project.root, "plan", "fragments", id);
export const hasFragments = (project) => project.config?.mode === "fragmented" || existsSync(blueprintPath(project));

export function fragmentStoryboardProducts(project) {
  try {
    const blueprint = readJson(blueprintPath(project), null);
    if (validateNamed("blueprint", blueprint).length) return [];
    const files = [...FRAGMENT_NARRATIVE_INPUTS];
    const optional = (path) => { if (existsSync(join(project.root, path))) files.push(path); };
    optional("plan/assets.json");
    for (const { id } of blueprint.fragments) {
      const dir = `plan/fragments/${id}`;
      files.push(`${dir}/storyboard.json`);
      optional(`${dir}/fragment.json`);
      optional(`${dir}/assets.json`);
    }
    return files;
  } catch {
    return [];
  }
}

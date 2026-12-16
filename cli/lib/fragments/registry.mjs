import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ONEVIDEO_ROOT, UserError, readJson } from "../core/project.mjs";
import { validateNamed } from "../core/schema.mjs";

const FRAGMENT_PIPELINES_DIR = join(ONEVIDEO_ROOT, "pipelines", "fragments");

export function listFragmentPipelines() {
  if (!existsSync(FRAGMENT_PIPELINES_DIR)) return [];
  return readdirSync(FRAGMENT_PIPELINES_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const def = readJson(join(FRAGMENT_PIPELINES_DIR, f));
      const errs = validateNamed("fragment-pipeline", def);
      if (errs.length) throw new UserError(`invalid fragment pipeline ${f}: ${errs[0]}`);
      return def;
    });
}

export function fragmentPipelineDef(name) {
  const path = join(FRAGMENT_PIPELINES_DIR, `${name}.json`);
  if (!existsSync(path)) {
    const known = listFragmentPipelines().map((p) => p.name).join(", ");
    throw new UserError(`unknown fragment pipeline "${name}"${known ? ` (available: ${known})` : ""}`);
  }
  const def = readJson(path);
  const errs = validateNamed("fragment-pipeline", def);
  if (errs.length) throw new UserError(`invalid fragment pipeline "${name}": ${errs[0]}`);
  return def;
}

// Relative luminance (WCAG) of a #RRGGBB hex string; returns null if unparseable.
export function hexBgLuminance(hex) {
  if (typeof hex !== "string") return null;
  const m = hex.trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

// Bright-only baseline: rejects dark/grey backgrounds (luminance < 0.45).
export function isBrightStyle(style) {
  const lum = hexBgLuminance(style?.colors?.bg);
  return lum !== null && lum >= 0.45;
}

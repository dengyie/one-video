import { randomUUID } from "node:crypto";
import { linkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readJson, UserError, writeJson } from "./project.mjs";

const MODES = ["draft", "preview", "release"];
const RUNTIMES = ["remotion"];

export function buildMode(config, args = {}) {
  const { productionMode = "release" } = config;
  if (args.draft && args.mode !== undefined && args.mode !== "draft") {
    throw new UserError("--draft cannot be combined with a different --mode");
  }
  const mode = args.mode ?? (args.draft ? "draft" : productionMode);
  if (!MODES.includes(mode)) throw new UserError(`production mode must be one of: ${MODES.join(", ")}`);
  return mode;
}

export function renderRuntime(config) {
  const runtime = config.renderRuntime === undefined ? "remotion" : config.renderRuntime;
  if (!RUNTIMES.includes(runtime)) throw new UserError(`render runtime "${runtime}" is unavailable; supported: ${RUNTIMES.join(", ")}`);
  return runtime;
}

export function lockedRenderRuntime(root, config) {
  const runtime = renderRuntime(config);
  const file = join(root, "plan", "render-runtime.json");
  if (!readJson(file, null)) {
    const tmp = `${file}.tmp-${randomUUID()}`;
    try {
      writeJson(tmp, { runtime });
      try { linkSync(tmp, file); } catch (e) { if (e.code !== "EEXIST") throw e; }
    } finally { rmSync(tmp, { force: true }); }
  }
  const lock = readJson(file);
  if (lock?.runtime !== runtime) {
    throw new UserError(`render runtime is locked to "${lock?.runtime}" in plan/render-runtime.json; refusing "${runtime}"`);
  }
  return runtime;
}

import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { isIdentityCube, parseCube } from "../../../shared/cube.mjs";

export function readAssetLut(root, { file, license, source, author }) {
  if (!/^luts\/(?:[\w-]+\/)*[\w.-]+\.cube$/.test(file) || !license?.trim() || !source?.trim()) {
    throw new Error("LUT requires a local luts/*.cube path, license and source");
  }
  if (!root) throw new Error(`cannot resolve LUT public/${file} without a project directory`);
  const path = join(root, "public", file);
  try {
    const rel = relative(realpathSync(root), realpathSync(path));
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("LUT path resolves outside the project");
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error("expected a regular .cube file of at most 4 MiB");
    const bytes = readFileSync(path);
    const cube = parseCube(bytes.toString("utf8"));
    return { file, license, source, ...(author && { author }), sha256: createHash("sha256").update(bytes).digest("hex"), cube: isIdentityCube(cube) ? null : cube };
  } catch (error) {
    throw new Error(`LUT public/${file}: ${error.code === "ENOENT" ? "file missing" : error.message}`);
  }
}

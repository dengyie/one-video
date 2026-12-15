import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { run } from "../core/ffmpeg.mjs";
import { ONEVIDEO_ROOT, UserError } from "../core/project.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function assetSourceHash(publicDir, file) {
  const path = resolve(publicDir, file);
  if (!path.startsWith(resolve(publicDir) + sep)) throw new UserError(`asset path must be under public/: ${file}`);
  return sha(readFileSync(path));
}

function dimensions(file) {
  const png = readFileSync(file);
  if (png.length < 33 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new UserError(`invalid cutout PNG: ${file}`);
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

export async function prepareCutout(item, { publicDir, model, tolerance = 24, force, python = process.env.ONEVIDEO_PY ?? "python3" }) {
  if (!item?.file || item.kind !== "image") throw new UserError("cutout requires a fetched image asset");
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 100) throw new UserError("--tolerance must be an integer from 0 to 100");
  if (model && !existsSync(model)) throw new UserError(`local cutout model not found: ${model}`);
  const source = resolve(publicDir, item.file);
  if (!existsSync(source)) throw new UserError(`asset "${item.id}" is missing; run: onevideo assets fetch`);
  const sourceHash = assetSourceHash(publicDir, item.file);
  const recipe = model ? `onnx:${sha(readFileSync(model))}` : `flat:${tolerance}`;
  const file = `assets/cutouts/${sha(`v1:${sourceHash}:${recipe}`)}.png`;
  const output = resolve(publicDir, file);
  const cached = !force && existsSync(output);
  if (!cached) {
    const tmp = `${output}.${randomUUID()}.tmp`;
    mkdirSync(dirname(output), { recursive: true });
    try {
      const script = resolve(ONEVIDEO_ROOT, "cli/py/cutout.py");
      await run(python, [script, source, tmp, "--tolerance", String(tolerance), ...(model ? ["--model", resolve(model)] : [])]);
      dimensions(tmp);
      renameSync(tmp, output);
    } catch (e) {
      throw new UserError(e.code === "ENOENT" ? `Python not found: ${python}; install Python with Pillow or set ONEVIDEO_PY` : e.message);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  return { cutout: { file, sourceHash, ...dimensions(output) }, cached };
}

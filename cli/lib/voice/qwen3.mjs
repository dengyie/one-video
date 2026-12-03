import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { UserError } from "../core/project.mjs";

export const QWEN3_PROVIDER = "qwen3-tts-local";
export const QWEN3_MODEL = "Qwen/Qwen3-TTS-12Hz-0.6B-Base";
export const QWEN3_REVISION = "5d83992436eae1d760afd27aff78a71d676296fc";
const runner = fileURLToPath(new URL("./qwen3-runner.py", import.meta.url));
const exec = promisify(execFile);

export async function synthesizeQwen3(texts, t, onClip) {
  const python = process.env.ONEVIDEO_QWEN3_PYTHON || "python3";
  const dir = mkdtempSync(join(tmpdir(), "onevideo-qwen3-"));
  try {
    const input = join(dir, "input.json");
    writeFileSync(join(dir, "reference.wav"), t.referenceWav);
    writeFileSync(input, JSON.stringify({ texts, model: t.model, revision: t.revision, device: t.device, refText: t.refText }));
    try {
      await exec(python, [runner, input], { maxBuffer: 1024 * 1024 });
    } catch (error) {
      const detail = String(error.stderr ?? "").trim().split("\n").at(-1);
      if (error.code === "ENOENT" || error.code === 2) {
        throw new UserError(`Qwen3 TTS Python runtime unavailable; install cli/lib/voice/qwen3-requirements.txt and set ONEVIDEO_QWEN3_PYTHON to that environment's Python${detail ? ` (${detail})` : ""}`);
      }
      throw new UserError(`Qwen3 TTS failed${detail ? `: ${detail}` : ` (runner exit ${error.code ?? error.signal})`}`);
    }
    const clips = texts.map((_, i) => readFileSync(join(dir, `${i}.wav`)));
    for (const [i, clip] of clips.entries()) await onClip?.(clip, i);
    return clips;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

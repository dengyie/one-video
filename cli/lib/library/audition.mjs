import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { UserError } from "../core/project.mjs";
import { readWav, writeWav } from "../audio/wav.mjs";
import { entryAvailable, entryPath, loadCatalog, searchCatalog, SFX_TARGET } from "./catalog.mjs";

const sampleRate = SFX_TARGET.sampleRate;
const silence = (seconds) => new Int16Array(Math.round(sampleRate * seconds) * 2);

function indexBeep(index) {
  const chunks = [];
  for (const digit of String(index)) {
    const length = digit === "0" ? 0.2 : 0.045;
    const tone = silence(length);
    for (let i = 0; i < tone.length / 2; ++i) {
      const t = i / sampleRate;
      tone[2 * i] = tone[2 * i + 1] = Math.round(4600 * Math.sin(2 * Math.PI * 880 * t)
        * Math.min(1, t * 200, (length - t) * 200));
    }
    for (let i = 0; i < (Number(digit) || 1); ++i) chunks.push(tone, silence(0.035));
    chunks.push(silence(0.12));
  }
  return chunks;
}

export function auditionSfx(query, { output = "sfx-audition.wav", catalog = loadCatalog() } = {}) {
  if (!query.trim()) throw new UserError("usage: onevideo lib audition <query> [--out preview.wav]");
  const matches = searchCatalog(query, catalog).filter((e) => (e.kind ?? "sfx") === "sfx");
  const entries = matches.filter(entryAvailable);
  const unavailable = matches.filter((e) => !entries.includes(e)).map((e) => e.id);
  if (!entries.length) throw new UserError(unavailable.length
    ? `no matching SFX files on this host: ${unavailable.join(", ")}` : `no SFX matches for "${query}"`);
  const dest = resolve(output);
  const existing = existsSync(dest) && realpathSync(dest);
  if (existing && catalog.entries.some((e) => entryAvailable(e) && realpathSync(entryPath(e)) === existing)) {
    throw new UserError(`audition output would overwrite a library file: ${dest}`);
  }
  const chunks = entries.flatMap((e, i) => {
    const wav = readWav(entryPath(e));
    if (wav.sampleRate !== sampleRate || wav.channels !== 2) throw new UserError(`unexpected SFX format for "${e.id}"; expected 48 kHz stereo WAV`);
    return [...indexBeep(i + 1), silence(0.12), wav.samples, silence(0.28)];
  });
  const samples = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let position = 0;
  for (const chunk of chunks) {
    samples.set(chunk, position);
    position += chunk.length;
  }
  writeWav(dest, { samples, channels: 2, sampleRate });
  return { entries, unavailable, output: dest };
}

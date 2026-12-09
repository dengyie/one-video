// G6 media color benchmark: renders the same 1080p footage frames with no color work, with the
// input-space conversion and a 33³ LUT on the CPU, on WebGL2, and on WebGL2 forced to fall back.
// Usage: node template/color-bench.mjs [frames=60] [--out evidence.json]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { bundle } from "@remotion/bundler";
import { ensureBrowser, renderMedia, selectComposition } from "@remotion/renderer";
import { ffmpeg, TEMPLATE_DIR } from "../cli/lib/core/ffmpeg.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";

const args = process.argv.slice(2);
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
const frames = Number(args.find((a) => /^\d+$/.test(a)) ?? 60);
const dir = mkdtempSync(join(tmpdir(), "onevideo-color-bench-"));
try {
  const publicDir = join(dir, "public");
  mkdirSync(join(publicDir, "luts"), { recursive: true });
  mkdirSync(join(publicDir, "clip.frames"));
  // Distinct 1080p frames, written as PNG (the bundled FFmpeg has no lavfi/rawvideo input) and encoded to the JPEG sequence.
  const crcTable = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc = (buf) => { let c = ~0; for (const v of buf) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const chunk = (type, data) => { const td = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(crc(td)); return Buffer.concat([n, td, c]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(1920, 0); header.writeUInt32BE(1080, 4); header.set([8, 2, 0, 0, 0], 8);
  mkdirSync(join(dir, "png"));
  for (let f = 0; f < frames; f++) {
    const raw = Buffer.alloc((1920 * 3 + 1) * 1080);
    for (let y = 0, o = 0; y < 1080; y++, o++) for (let x = 0; x < 1920; x++, o += 3)
      raw.set([(x + 4 * f) & 255, (y * 255 / 1079) | 0, ((x ^ y) + f) & 255], o + 1);
    writeFileSync(join(dir, "png", `${String(f + 1).padStart(4, "0")}.png`), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]));
  }
  await ffmpeg(["-y", "-v", "error", "-i", join(dir, "png", "%04d.png"), "-q:v", "2", join(publicDir, "clip.frames", "%04d.jpg")]);
  writeFileSync(join(publicDir, "clip.mp4"), "");
  const n = 33, rows = [];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) rows.push([0.05 + 0.9 * r / (n - 1), g / (n - 1), (b / (n - 1)) ** 1.2 * 0.85].map((v) => v.toFixed(6)).join(" "));
  writeFileSync(join(publicDir, "luts", "bench.cube"), `LUT_3D_SIZE ${n}\n${rows.join("\n")}`);
  const lut = { file: "luts/bench.cube", license: "project-owned", source: "G6 benchmark fixture" };
  const timeline = (item, colorBackend) => {
    const { timeline, errors } = compileTimeline({
      config: { width: 1920, height: 1080, ...(colorBackend && { render: { colorBackend } }) }, root: dir,
      assets: { items: [{ id: "clip", kind: "video", file: "clip.mp4", ...item }] },
      script: { scenes: [{ id: "shot" }] },
      storyboard: { scenes: [{ id: "shot", type: "footage", enter: "cut", exit: "cut", duration: frames / 30, props: { asset: "clip", dim: 0 } }] },
    });
    if (errors.length) throw new Error(errors.join("\n"));
    return timeline;
  };
  const cases = [
    { name: "off (legacy)", item: {} },
    { name: "lut cpu", item: { lut } },
    { name: "lut webgl", item: { lut }, backend: "webgl" },
    { name: "rec2020+lut cpu", item: { colorSpace: "rec2020", lut } },
    { name: "rec2020+lut webgl", item: { colorSpace: "rec2020", lut }, backend: "webgl" },
    { name: "rec2020+lut webgl, no WebGL2 (fallback)", item: { colorSpace: "rec2020", lut }, backend: "webgl", gl: "swiftshader" },
  ];
  const serveUrl = await bundle({ entryPoint: join(TEMPLATE_DIR, "src/index.ts"), publicDir });
  const { path: browserExecutable } = await ensureBrowser();
  const results = [];
  for (const c of cases) {
    const opts = { serveUrl, inputProps: timeline(c.item, c.backend), browserExecutable, chromiumOptions: { gl: c.gl ?? "swangle" } };
    const composition = await selectComposition({ ...opts, id: "OneVideo" });
    const logs = [];
    const start = process.hrtime.bigint();
    await renderMedia({ ...opts, composition, codec: "h264", imageFormat: "jpeg", concurrency: 1, frameRange: [0, frames - 1],
      outputLocation: join(dir, "out.mp4"), overwrite: true, onBrowserLog: (l) => logs.push(l.text) });
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    results.push({ case: c.name, gl: c.gl ?? "swangle", frames, totalMs: Math.round(ms), msPerFrame: Math.round(ms / frames), fallback: logs.find((t) => t.includes("media color")) ?? null });
    console.log(results.at(-1));
  }
  if (out) writeFileSync(out, `${JSON.stringify({ platform: `${process.platform}-${process.arch}`, node: process.version, results }, null, 2)}\n`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

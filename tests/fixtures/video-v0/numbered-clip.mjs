import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { ffmpeg } from "../../../cli/lib/core/ffmpeg.mjs";

export const CLIP_WIDTH = 160;
export const CLIP_HEIGHT = 90;
export const BARCODE_BITS = 8;
export const BARCODE_HEIGHT = 45;
export const SUBJECT_BOX = [50, 50, 110, 85];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([head, tag, data, crc]);
}

export function encodeRgbPng(rgb, width, height) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}

// Render 1-based frame index `n` into a deterministic 160x90 RGB buffer:
// - top band (y 0..44): 8-bit LSB-first binary barcode (bit b at x = b*20..b*20+19)
// - bottom band (y 45..89): dark blue background with a bright green foreground subject box
//   at SUBJECT_BOX so depth matte cutouts (title.behind) are directly measurable in pixels.
export function renderNumberedRgb(n, width = CLIP_WIDTH, height = CLIP_HEIGHT) {
  const rgb = Buffer.alloc(width * height * 3);
  const stripeW = Math.floor(width / BARCODE_BITS);
  const [sx0, sy0, sx1, sy1] = SUBJECT_BOX;
  const accent = [(40 + n * 17) & 0xff, (80 + n * 29) & 0xff, (160 + n * 11) & 0xff];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r, g, b;
      if (y < BARCODE_HEIGHT) {
        const bit = Math.min(BARCODE_BITS - 1, Math.floor(x / stripeW));
        const on = ((n >> bit) & 1) === 1;
        r = g = b = on ? 240 : 16;
      } else if (x >= sx0 && x < sx1 && y >= sy0 && y < sy1) {
        [r, g, b] = [32, 220, 64];
      } else if (x < 24 && y >= 50 && y < 85) {
        [r, g, b] = accent;
      } else {
        [r, g, b] = [28, 40, 68];
      }
      const off = (y * width + x) * 3;
      rgb[off] = r;
      rgb[off + 1] = g;
      rgb[off + 2] = b;
    }
  }
  return rgb;
}

export function renderDepthRgb(width = CLIP_WIDTH, height = CLIP_HEIGHT) {
  const rgb = Buffer.alloc(width * height * 3, 0);
  const [sx0, sy0, sx1, sy1] = SUBJECT_BOX;
  for (let y = sy0; y < sy1; y++) {
    for (let x = sx0; x < sx1; x++) {
      const off = (y * width + x) * 3;
      rgb[off] = rgb[off + 1] = rgb[off + 2] = 255;
    }
  }
  return rgb;
}

export function decodeBarcodeFrame(rgb, width = CLIP_WIDTH, height = CLIP_HEIGHT) {
  const stripeW = width / BARCODE_BITS;
  const sampleY = Math.floor((BARCODE_HEIGHT / CLIP_HEIGHT) * height * 0.5);
  let value = 0;
  for (let bit = 0; bit < BARCODE_BITS; bit++) {
    const sampleX = Math.floor((bit + 0.5) * stripeW);
    const off = (sampleY * width + sampleX) * 3;
    const luma = 0.299 * rgb[off] + 0.587 * rgb[off + 1] + 0.114 * rgb[off + 2];
    if (luma > 128) value |= (1 << bit);
  }
  return value;
}

export function sampleBoxMeanRgb(rgb, width, [x0, y0, x1, y1]) {
  let r = 0, g = 0, b = 0, count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const off = (y * width + x) * 3;
      r += rgb[off];
      g += rgb[off + 1];
      b += rgb[off + 2];
      count++;
    }
  }
  return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

export function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

// Create a minimal numbered-frame short video clip (+ optional JPEG sequence and depth map dir).
export async function createNumberedClip(publicDir, {
  id = "numbered",
  frames = 12,
  fps = 30,
  withSeq = false,
  withDepth = false,
  depthStep = 2,
} = {}) {
  const assetsDir = join(publicDir, "assets");
  const pngDir = join(assetsDir, `${id}.src`);
  mkdirSync(pngDir, { recursive: true });
  for (let n = 1; n <= frames; n++) {
    const png = encodeRgbPng(renderNumberedRgb(n), CLIP_WIDTH, CLIP_HEIGHT);
    writeFileSync(join(pngDir, `${String(n).padStart(4, "0")}.png`), png);
  }
  const mp4Rel = `assets/${id}.mp4`;
  const mp4 = join(publicDir, mp4Rel);
  await ffmpeg([
    "-y", "-v", "error",
    "-framerate", String(fps),
    "-i", join(pngDir, "%04d.png"),
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", "-g", "1",
    "-movflags", "+faststart",
    mp4,
  ]);
  const result = { id, file: mp4Rel, frames, fps, duration: +(frames / fps).toFixed(3) };
  if (withSeq) {
    const seqRel = `assets/${id}.frames`;
    const seqDir = join(publicDir, seqRel);
    mkdirSync(seqDir, { recursive: true });
    await ffmpeg(["-y", "-v", "error", "-i", mp4, "-an", "-q:v", "2", "-start_number", "1", join(seqDir, "%04d.jpg")]);
    result.seq = seqRel;
  }
  if (withDepth) {
    const depthRel = `assets/${id}.depth`;
    const depthDir = join(publicDir, depthRel);
    mkdirSync(depthDir, { recursive: true });
    const depthFrames = Math.ceil(frames / depthStep);
    const depthPng = encodeRgbPng(renderDepthRgb(), CLIP_WIDTH, CLIP_HEIGHT);
    for (let i = 1; i <= depthFrames; i++) {
      writeFileSync(join(depthDir, `${String(i).padStart(4, "0")}.png`), depthPng);
    }
    writeFileSync(join(depthDir, "meta.json"), JSON.stringify({ step: depthStep, frames: depthFrames }));
    result.depth = depthRel;
    result.depthStep = depthStep;
    result.depthFrames = depthFrames;
  }
  return result;
}

// Compute one mid-frame per shot and left/right frames around every hard cut in a compiled timeline.
export function extractBaselineFrames(timeline) {
  const fps = timeline.fps ?? 30;
  const shots = [];
  const hardCuts = [];
  for (let i = 0; i < timeline.scenes.length; i++) {
    const sc = timeline.scenes[i];
    const lastSceneFrame = sc.from + sc.durationInFrames - 1;
    const clampFrame = (f) => Math.max(sc.from, Math.min(lastSceneFrame, f));
    if (i > 0 && (!sc.transitionIn || sc.transitionIn.type === "cut")) {
      hardCuts.push({
        kind: "scene",
        fromScene: timeline.scenes[i - 1].id,
        scene: sc.id,
        cutFrame: sc.from,
        leftFrame: sc.from - 1,
        rightFrame: sc.from,
      });
    }
    const rawTracks = sc.shots?.length
      ? sc.shots.map((sh) => ({ t: sh.t, cut: Boolean(sh.cut) }))
      : sc.type === "tableau" && sc.props?.camera?.length
        ? sc.props.camera.map((k) => ({ t: k.t, cut: Boolean(k.cut) }))
        : [{ t: 0, cut: false }];
    // Deduplicate entries that share the same timestamp (e.g. inherited t=0 camera keys).
    const dedup = [];
    for (const item of rawTracks) {
      if (dedup.length && dedup.at(-1).t === item.t) {
        dedup[dedup.length - 1] = { t: item.t, cut: dedup.at(-1).cut || item.cut };
      } else {
        dedup.push(item);
      }
    }
    for (let s = 0; s < dedup.length; s++) {
      const startSec = dedup[s].t;
      const endSec = s + 1 < dedup.length ? dedup[s + 1].t : sc.duration;
      if (dedup[s].cut && startSec > 0) {
        const floor = Math.floor(startSec * fps);
        const cutFrame = sc.from + (floor / fps >= startSec ? floor : floor + 1);
        if (cutFrame <= lastSceneFrame) {
          hardCuts.push({
            kind: "shot",
            fromScene: sc.id,
            scene: sc.id,
            shotIndex: s,
            cutFrame,
            leftFrame: cutFrame - 1,
            rightFrame: cutFrame,
          });
        }
      }
      if (endSec <= startSec && dedup.length > 1) continue;
      const midSec = (startSec + Math.max(startSec, endSec)) / 2;
      shots.push({
        scene: sc.id,
        shotIndex: s,
        startSec: +startSec.toFixed(3),
        endSec: +Math.max(startSec, endSec).toFixed(3),
        midFrame: clampFrame(sc.from + Math.floor(midSec * fps)),
      });
    }
  }
  return { shots, hardCuts };
}

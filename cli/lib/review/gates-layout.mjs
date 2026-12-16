// Picture gates, run on the compiled timeline before anything is rendered: layout (what a contact
// sheet would otherwise catch only after a full render), overlay refitting for other aspects, and
// material density. Overlay boxes are frame fractions; the camera, caption band, reveal rhythm and
// map labels come from shared/, the renderer's own models.
import { normalizeLicense } from "../core/license.mjs";
import { captionBand, seenBox, viewAt } from "../../../shared/camera.mjs";
import { meets, shift } from "../../../shared/boxes.mjs";
import { textEms } from "../../../shared/labels.mjs";
import { mediaFitForAspect } from "../../../shared/portrait.mjs";
import { paceOf } from "../../../shared/reveal.mjs";
import { authoredCaptionBox, deviceCaptionSlot, hardCaptionBox, lowerThirdBox, presetCaptionBox } from "../../../shared/safe-layout.mjs";
import { hardCaptionVisible, sourceCaptionVisible, translationCaptionVisible } from "../../../shared/caption-timing.mjs";
import { stickerGeometry, stampFontSize, stickerMotionScale, stickerStampDelay } from "../../../shared/sticker.mjs";
import { LAID_OUT_ZOOM, laidOut } from "../timeline/shots.mjs";
import { mapBoxes } from "./map-model.mjs";
import { assetRefs } from "./gates-plan.mjs";
import { STATIC_TYPES, issue } from "./issue.mjs";

// Layout, checked on the compiled timeline before anything is rendered: what a contact sheet
// would otherwise catch only after a full render. Boxes are frame fractions; overlays ride with
// the shot track, so the caption band is mapped into the scene's own coordinates at each moment.
// - an overlay over a spoken caption (error): the caption is unreadable or the sticker is cut;
// - an overlay partly out of frame, two stickers on top of each other, a sticker too small to read,
//   a keyword or sticker over a map pin or a pin, country or route label;
// - a shot pushed in so far that left-aligned or wide text leaves the frame.
const BOXED = new Set(["image", "icon", "lottie", "stamp", "sticker", "hud"]);
const HUD_ASPECT = { "route-tree": 220 / 480, "comment-feed": 220 / 480, "progress-bar": 132 / 480, lock: 132 / 480, "choice-card": 188 / 480, counter: 156 / 480 };
const LEFT_TEXT = (sc, portrait) => (sc.type === "kinetic" && sc.props?.align === "left") || sc.type === "bullets" || (sc.type === "chapter" && !portrait);
const TEXT_TYPES = new Set([...STATIC_TYPES, "kinetic"]);
export const LAYOUT_DEFAULTS = { minSticker: 240, maxTextZoom: 1.25 };

function pictureWindows(scene) {
  const track = scene.props?.sourceShots ?? [];
  const end = scene.durationInFrames + (scene.transitionOut?.tail ?? 0);
  const base = scene.props?.asset && (!track.length || track[0].frame > 0)
    ? [{ asset: scene.props.asset, from: 0, to: track[0]?.frame ?? end, field: "props.asset" }] : [];
  return [...base, ...track.map((shot, i) => ({
    asset: shot.asset, from: shot.frame, to: track[i + 1]?.frame ?? end, field: "shots",
  }))];
}

export function portraitMediaGate(timeline, assets) {
  if (timeline.aspect !== "9:16") return [];
  const byId = new Map((assets?.items ?? []).map((asset) => [asset.id, asset]));
  const out = [];
  for (const sc of timeline.scenes) {
    const p = sc.props ?? {};
    const cover = sc.type === "media" ? mediaFitForAspect(timeline.aspect, p.fit, p.portraitFit) === "cover"
      : sc.type === "footage" && !p.portraitBackdropBlur;
    if (!cover) continue;
    const windows = p.sourceShots?.length ? pictureWindows(sc).map(({ asset, from, to, field }) => ({
      asset, from: from / timeline.fps, to: Math.min(sc.duration, to / timeline.fps), field,
    })) : p.asset ? [{ asset: p.asset, from: 0, to: sc.duration, field: "props.asset" }] : [];
    for (const { asset, from, to, field } of windows) {
      const { width, height } = byId.get(asset) ?? {};
      const ratio = (width * timeline.height) / (height * timeline.width);
      const share = Math.min(ratio, 1 / ratio);
      if (share >= 0.99) continue;
      const coverage = Number.isFinite(share) ? `cover shows only ${Math.round(share * 100)}% of the source area` : "cover has no measured source dimensions";
      const remedy = sc.type === "media" ? "use portraitFit: contain or a focus scene" : "use portraitBackdropBlur to preserve the source frame";
      out.push(issue("warn", "portrait-coverage", `scene "${sc.id}" asset "${asset}": ${coverage}; verify the subject and evidence in 9:16 stills or ${remedy}`, { scene: sc.id, from: sc.start + from, to: sc.start + to, field }));
    }
  }
  return out;
}

function overlayBoxes(o, width, height) {
  // A lower-third (source strip, name plate) hangs from its top-left corner, sized from its text.
  if (o.type === "lower-third" && !o.on) return [lowerThirdBox(o, width, height)];
  if (o.on || (!BOXED.has(o.type) && o.type !== "word") || (o.type !== "sticker" && o.type !== "hud" && o.x === undefined && o.y === undefined)) return [];
  const u = Math.min(width, height) / 1080;
  const x = o.x ?? 0.5, y = o.y ?? 0.5;
  // A keyword is one line at `size` px (CJK ≈ 1em per character, the rest ≈ 0.6em).
  if (o.type === "word") {
    const size = (o.size ?? 150) * u;
    const w = textEms(o.text ?? "") * size / width, h = size / height;
    return [[x - w / 2, y - h / 2, x + w / 2, y + h / 2]];
  }
  if (o.type === "sticker") {
    if (!o.cutout) return [];
    const { w, h, outlineWidth, labelWidth, tagGap, tagHeight } = stickerGeometry(o.cutout, o.size, o.outlineWidth);
    const angle = (o.rotate ?? 0) * Math.PI / 180;
    const part = (w, h, dy = 0, tilt = 0) => {
      const a = angle + tilt * Math.PI / 180;
      const cos = Math.abs(Math.cos(a)), sin = Math.abs(Math.sin(a));
      const cx = x - dy * Math.sin(angle) * u / width, cy = y + dy * Math.cos(angle) * u / height;
      const hw = (w * cos + h * sin) * u / (2 * width), hh = (w * sin + h * cos) * u / (2 * height);
      return [cx - hw, cy - hh, cx + hw, cy + hh];
    };
    const parts = [part(w + 2 * outlineWidth, h + 2 * outlineWidth)];
    if (o.tags?.length) parts.push(part(labelWidth, tagHeight, h / 2 + tagGap + tagHeight / 2));
    if (o.stamp) {
      const f = stampFontSize(o.stamp.text, labelWidth);
      const sw = f * textEms(o.stamp.text) + 28, sh = f * 1.12 + 16;
      parts.push(part(sw, sh, h / 4, o.stamp.angle ?? -9));
    }
    return parts;
  }
  if (o.type === "hud") {
    const pxW = (o.size ?? 520) * u;
    const pxH = pxW * (HUD_ASPECT[o.hud ?? "progress-bar"] ?? (180 / 480));
    const hw = pxW / (2 * width), hh = pxH / (2 * height);
    const hy = o.y ?? 0.45;
    return [[x - hw, hy - hh, x + hw, hy + hh]];
  }
  // A stamp's box is its text at `size` px per character plus padding; the rest are size×size.
  const w = (o.type === "stamp" ? ((o.size ?? 72) * [...(o.text ?? "")].length + 80) : (o.size ?? 160)) * u / width;
  const h = (o.type === "stamp" ? (o.size ?? 72) * 1.5 : (o.size ?? 160)) * u / height;
  // An image or icon label hangs under it.
  const below = (o.type === "image" || o.type === "icon") && o.label ? 64 * u / height : 0;
  return [[x - w / 2, y - h / 2, x + w / 2, y + h / 2 + below]];
}

const bounds = (parts) => [
  Math.min(...parts.map((p) => p[0])), Math.min(...parts.map((p) => p[1])),
  Math.max(...parts.map((p) => p[2])), Math.max(...parts.map((p) => p[3])),
];
export function layoutGate(timeline, config) {
  const g = { ...LAYOUT_DEFAULTS, ...(config.gates ?? {}) };
  const { width, height } = timeline;
  const portrait = height >= width * 1.5;
  const out = [];
  const { captions: captionConfig } = timeline;
  const spoken = captionConfig?.bilingual ? captionConfig.items.filter((c) => hardCaptionVisible(captionConfig, c))
    : captionConfig?.enabled !== false && captionConfig?.style !== "none" ? captionConfig?.items ?? [] : [];
  for (const sc of timeline.scenes) {
    const pace = paceOf((sc.theme ?? timeline.theme)?.motion?.pace);
    const slot = sc.type === "device" ? { ...deviceCaptionSlot(height, Math.min(width, height) / 1080, portrait), height } : undefined;
    const captions = spoken.filter((c) => c.scene === sc.id).flatMap((c) => {
      const preset = c.preset ?? captionConfig.preset;
      if (!slot && translationCaptionVisible(captionConfig, c)) return [{
        ...c, box: hardCaptionBox(c, width, height, portrait, preset, captionConfig.wrap, sourceCaptionVisible(captionConfig)),
      }];
      if (captionConfig.wrap === "smart" && !slot) return [{ ...c, box: presetCaptionBox(c, width, height, portrait, preset, captionConfig.wrap) }];
      if (!slot && preset === undefined && c.top && c.externalCue === undefined) return [];
      const box = slot ? undefined : preset !== undefined || c.externalCue !== undefined ? presetCaptionBox(c, width, height, portrait, preset)
        : c.y !== undefined ? authoredCaptionBox(c.text, c.y, width, height, portrait) : undefined;
      return [{ ...c, box }];
    });
    const placed = [];
    const boxes = (sc.overlays ?? []).map((o) => overlayBoxes(o, width, height));
    for (const [i, o] of (sc.overlays ?? []).entries()) {
      const parts = boxes[i];
      if (!parts.length) continue;
      const box = bounds(parts);
      const at = { scene: sc.id, from: sc.start + o.t, to: sc.start + Math.min(o.end, sc.duration), field: `overlays[${i}]` };
      const name = `scene "${sc.id}" overlay ${i} (${o.type}${o.asset ? ` ${o.asset}` : ""}${o.text ? ` "${o.text}"` : ""})`;
      // The band is checked through the whole overlap: a push-in partway through can carry the overlay into it.
      const inBand = (c, bx, from) => {
        const a = Math.max(from, c.start - sc.start), b = Math.min(o.end, c.end - sc.start);
        const fps = timeline.aspect === "9:16" ? timeline.fps : undefined;
        if (fps) {
          for (let f = Math.ceil(a * fps - 1e-6); f < Math.ceil(b * fps - 1e-6); f++) {
            if (meets(bx, captionBand(sc.shots, f / fps, portrait, slot, c.box))) return true;
          }
        } else {
          for (let t = a; t < b; t += 0.25) if (meets(bx, captionBand(sc.shots, t, portrait, slot, c.box))) return true;
        }
        return false;
      };
      const stampFrom = o.type === "sticker" && o.stamp
        ? o.t + stickerStampDelay(o.entry) * stickerMotionScale(o.end - o.t) : o.t;
      const bandHit = (parts) => sc.captions !== false && captions.find((c) =>
        parts.some((b, k) => inBand(c, b, k === parts.length - 1 ? stampFrom : o.t)));
      // The part of the frame on screen through the overlay's whole life: a push-in crops its edges.
      const vis = seenBox(sc.shots, o.t, Math.min(o.end, sc.duration));
      const mapped = [];
      if (sc.type === "map") for (let t = o.t; t < o.end; t += 0.25) mapped.push(...mapBoxes(sc, t, width, height, pace));
      // Where to move it: pulled inside the frame on screen (0.02 margin), then up or down to the first place that
      // stays out of the caption band through every shot move and clear of every sticker up at the same
      // time and of the map's pins and labels. Heights are tried in hundredths, so the suggestion is a value to type in.
      const others = boxes.filter((_, k) => k !== i && sc.overlays[k].t < o.end && o.t < sc.overlays[k].end).flat();
      const r2 = (v) => Math.round(v * 100) / 100;
      const spot = () => {
        const w = box[2] - box[0], room = vis[2] - vis[0] - 0.04;
        let size;
        if (w > room) {
          if (o.type !== "word") return null;
          size = Math.floor((o.size ?? 150) * (room - 0.02) / w);
          if (size < 8) return null;
        }
        const fitted = size === undefined ? parts : overlayBoxes({ ...o, size }, width, height);
        const fit = size === undefined ? box : bounds(fitted);
        const dx = fit[0] < vis[0] + 0.02 ? vis[0] + 0.02 - fit[0] : fit[2] > vis[2] - 0.02 ? vis[2] - 0.02 - fit[2] : 0;
        const x0 = o.x ?? (o.type === "lower-third" ? 0.06 : 0.5);
        const y0 = o.y ?? (o.type === "lower-third" ? 0.72 : 0.5);
        const lo = Math.ceil((y0 + vis[1] + 0.02 - fit[1]) * 100 - 1e-6);
        const hi = Math.floor((y0 + vis[3] - 0.02 - fit[3]) * 100 + 1e-6);
        const start = Math.min(hi, Math.max(lo, y0 * 100));
        for (const [first, step] of [[Math.floor(start + 1e-6), -1], [Math.ceil(start + 1e-6), 1]]) {
          for (let row = first; row >= lo && row <= hi; row += step) {
            const y = row / 100, dy = y - y0;
            const moved = fitted.map((b) => shift(b, dx, dy));
            if (bandHit(moved) || moved.some((b) => others.some((other) => meets(b, other)) || mapped.some((m) => meets(m.box, b)))) continue;
            const set = { ...(dx && { x: r2(x0 + dx) }), y, ...(size !== undefined && { size }) };
            const move = dx ? `move it to x ${set.x}, y ${set.y}` : `move it ${dy < 0 ? "up " : dy > 0 ? "down " : ""}to y ${set.y}`;
            const text = size === undefined ? move : `reduce its size to ${size}${dx || dy ? ` and ${move}` : ""}`;
            return { text, fix: { scene: sc.id, path: ["overlays", i], set } };
          }
        }
        return null;
      };
      const moved = spot();
      const cropped = box[0] < vis[0] - 0.01 || box[1] < vis[1] - 0.01 || box[2] > vis[2] + 0.01 || box[3] > vis[3] + 0.01;
      if (cropped) out.push(issue("warn", "layout", `${name} runs off the frame at x ${o.x ?? (o.type === "lower-third" ? 0.06 : 0.5)}, y ${o.y ?? (o.type === "lower-third" ? 0.72 : 0.5)}${box[0] < -0.01 || box[1] < -0.01 || box[2] > 1.01 || box[3] > 1.01 ? "" : " once the shot pushes in"} — ${moved?.text ?? "move it inward"}`, at, moved?.fix));
      if ((o.type === "image" || o.type === "sticker") && (o.size ?? (o.type === "sticker" ? 360 : 160)) < g.minSticker) out.push(issue("warn", "layout", `${name}: size ${o.size ?? (o.type === "sticker" ? 360 : 160)} reads as a thumbnail — use ${g.minSticker}+ or make it a backdrop / photo-stack (gates.minSticker)`, at));
      const hit = bandHit(parts);
      if (hit) out.push(issue("error", "layout", `${name} sits in the caption band while "${hit.text}" is spoken — ${moved?.text ?? (hit.box ? "move it clear vertically" : `move it above y ${portrait ? 0.7 : 0.8}`)} or to a side`, at, moved?.fix));
      for (const p of placed) if (p.o.t < o.end && o.t < p.o.end && parts.some((b) => p.parts.some((other) => meets(b, other)))) out.push(issue("warn", "layout", `${name} overlaps overlay ${p.i} (${p.o.type}) — space them out or stagger their times`, at));
      if (sc.type === "map") {
        const hits = new Set(mapped.filter((m) => parts.some((b) => meets(m.box, b))).map((m) => m.what));
        if (hits.size) out.push(issue("warn", "layout", `${name} covers the map ${[...hits].join(", ")} — move it clear of the pins and labels or show it after the camera has moved on`, at));
      }
      placed.push({ i, o, parts });
    }
    // Charts and cards are laid out to the frame's edges under a header that stays put: a push crops
    // their outer labels and slides their top under the header.
    if (laidOut(sc.type)) {
      const sh = (sc.shots ?? []).find((s) => (s.zoom ?? 1) > LAID_OUT_ZOOM);
      if (sh) out.push(issue("warn", "layout", `scene "${sc.id}" (${sc.type}) shot at ${sh.t}s pushes to zoom ${sh.zoom}; labels and cards near the edges leave the frame or slide under the header — check with onevideo stills, or reveal with cues instead (keep shots within ${LAID_OUT_ZOOM})`, { scene: sc.id, from: sc.start + sh.t, to: sc.start + sc.duration, field: "shots" }));
      continue;
    }
    if (!TEXT_TYPES.has(sc.type)) continue;
    for (const sh of sc.shots ?? []) {
      const z = sh.zoom ?? 1;
      if (z <= 1.02) continue;
      const left = (sh.x ?? 0.5) - 0.5 / z;
      if (LEFT_TEXT(sc, portrait) && left > 0.06) { out.push(issue("warn", "layout", `scene "${sc.id}" shot at ${sh.t}s (zoom ${z}) crops the left edge where its left-aligned text starts — centre the text (props.align) or keep the shot wider`, { scene: sc.id, from: sc.start + sh.t, to: sc.start + sc.duration, field: "shots" })); break; }
      if (z > g.maxTextZoom) { out.push(issue("warn", "layout", `scene "${sc.id}" shot at ${sh.t}s pushes text to zoom ${z} (max ${g.maxTextZoom}); wide lines leave the frame — check with onevideo stills (gates.maxTextZoom)`, { scene: sc.id, from: sc.start + sh.t, to: sc.start + sc.duration, field: "shots" })); break; }
    }
  }
  return out;
}

// A cut in another frame (--aspect 9:16) keeps the storyboard's fractional overlay spots, which can
// land in that frame's taller caption band or off its narrower edges: each such overlay takes the
// spot layoutGate suggests, in that cut's timeline only. A few passes, since one move can block another.
export function fitOverlays(timeline, config) {
  const moved = [];
  for (const sc of timeline.scenes) {
    if (!sc.overlays?.length) continue;
    const scope = { ...timeline, scenes: [sc] };
    const fixes = () => layoutGate(scope, config).map((i) => i.fix).filter((f) => f?.path[0] === "overlays");
    let current = fixes();
    for (let pass = 0; pass < 3 && current.length; pass++) {
      for (const i of new Set(current.map((f) => f.path[1]))) {
        const fix = current.find((f) => f.path[1] === i);
        const o = sc.overlays[i];
        if (!fix || Object.entries(fix.set).every(([k, v]) => o[k] === v)) continue;
        Object.assign(o, fix.set);
        moved.push({ scene: sc.id, i, set: fix.set });
        current = fixes();
      }
    }
  }
  return moved;
}

// Material density: distinct assets (photos, footage, captures, logos and AI-generated stills
// and clips alike) per minute, and text-only scenes held with nothing to look at.
// Charts, maps and timelines are their own evidence and are not flagged.
export const DENSITY_DEFAULTS = { minAssetsPerMinute: 4, goodAssetsPerMinute: 8, bareTextMax: 6 };
export function densityGate(timeline, assets, config, { wholeCut = true } = {}) {
  const g = { ...DENSITY_DEFAULTS, ...(config.gates ?? {}) };
  // A drawn project has no media by design (the drawn gate holds it to that).
  if (config.drawn) return [];
  if (!g.minAssetsPerMinute && !g.goodAssetsPerMinute) return [];
  const generated = new Set((assets?.items ?? []).filter((a) => a.generate || normalizeLicense(a.license) === "generated").map((a) => a.id));
  const out = [];
  const measured = timeline.duration !== undefined;
  const refs = [...assetRefs(measured ? timeline.scenes : timeline.scenes.map(({ cues, ...scene }) => scene))];
  // Without measured timings, the only guaranteed rate is zero when nothing references media.
  if (!measured && refs.length) return [];
  const rate = measured ? refs.length / (Math.max(timeline.duration, 1) / 60) : 0;
  const ai = refs.filter((r) => generated.has(r)).length;
  const msg = measured ? `${refs.length} assets${ai ? ` (${ai} AI-generated)` : ""} in ${Math.round(timeline.duration)}s (${rate.toFixed(1)}/min)`
    : "0 assets referenced (0.0/min)";
  if (wholeCut && g.minAssetsPerMinute && rate < g.minAssetsPerMinute) out.push(issue("error", "density", `${msg}; min ${g.minAssetsPerMinute}/min — run onevideo assets suggest and put photos/footage behind the talk (gates.minAssetsPerMinute, 0 disables)`));
  if (!measured) return out;
  if (wholeCut && !out.length && g.goodAssetsPerMinute && rate < g.goodAssetsPerMinute) out.push(issue("warn", "density", `${msg}; ${g.goodAssetsPerMinute}/min reads as well-sourced — onevideo assets suggest finds more (gates.goodAssetsPerMinute)`));
  for (const sc of timeline.scenes) {
    if (!TEXT_TYPES.has(sc.type) || sc.type === "sources" || sc.duration <= g.bareTextMax) continue;
    if (!assetRefs(sc).size) out.push(issue("warn", "density", `scene "${sc.id}" is ${sc.duration.toFixed(1)}s of ${sc.type} text with no photo, footage or logo — add a backdrop, photo-stack or image overlay`));
  }
  return out;
}

const HEAVY_UPSCALE = 1.75;
export function footageUpscaleGate(timeline, assets) {
  const byId = new Map((assets?.items ?? []).map((a) => [a.id, a]));
  const out = [];
  for (const sc of timeline.scenes) {
    if (sc.type !== "footage") continue;
    const fit = timeline.aspect === "9:16" && sc.props.portraitBackdropBlur ? "contain" : "cover";
    for (const { asset, from: first, to } of pictureWindows(sc)) {
      const a = byId.get(asset);
      if (a?.kind !== "video" || !(a.width > 0 && a.height > 0)) continue;
      const scales = [timeline.width / a.width, timeline.height / a.height];
      const scaleToFrame = fit === "contain" ? Math.min(...scales) : Math.max(...scales);
      let peak = 0, peakFrame = first;
      for (let frame = first; frame < to; frame++) {
        const scale = scaleToFrame * viewAt(sc.shots, frame / timeline.fps).zoom;
        if (scale > peak) { peak = scale; peakFrame = frame; }
      }
      if (peak < HEAVY_UPSCALE) continue;
      const from = sc.start + peakFrame / timeline.fps;
      const framing = fit === "contain" ? "contain fit" : "cover crop";
      out.push(issue("warn", "assets", `scene "${sc.id}" footage "${a.id}": ${a.width}×${a.height} source enlarged up to ${peak.toFixed(2)}× by ${framing} and shot zoom; use a higher-resolution or aspect-matched clip, or reduce the shot zoom`,
        { scene: sc.id, from, to: from + 1 / timeline.fps }));
    }
  }
  return out;
}

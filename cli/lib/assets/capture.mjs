import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { captureUi } from "../vision/capture.mjs";

export async function captureItem(item, { publicDir, onWarn = () => {} }) {
  const c = item.capture;
  const shot = await captureUi({ url: c.url, device: c.device, wait: c.wait, click: c.click ?? [], rects: c.selectors ?? {}, full: c.full, dark: c.dark });
  if (shot.missing.length) onWarn(`${item.id}: no element for rect(s) ${shot.missing.join(", ")}`);
  mkdirSync(join(publicDir, "assets"), { recursive: true });
  const file = `assets/${item.id}.png`;
  writeFileSync(join(publicDir, file), shot.png);
  const { generate: _g, query: _q, url: _u, ...rest } = item;
  return { ...rest, kind: "image", file, via: "capture", license: item.license ?? "own", title: item.title ?? c.url, source: c.url, width: shot.width, height: shot.height, capture: { ...c, viewport: shot.viewport }, rects: shot.rects, fetchedAt: new Date().toISOString() };
}

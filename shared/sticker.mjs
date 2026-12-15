// @ts-check

/** @param {{width: number, height: number}} art @param {number} [size] @param {number} [outlineWidth] */
export function stickerGeometry(art, size = 360, outlineWidth = 8) {
  const scale = size / Math.max(art.width, art.height);
  const w = art.width * scale;
  const h = art.height * scale;
  return { w, h, outlineWidth, labelWidth: Math.max(w, size * 0.84), tagGap: outlineWidth + 10, tagHeight: 32 };
}

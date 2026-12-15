export function assetPaths(v, path = "", out = []) {
  if (Array.isArray(v)) v.forEach((x, i) => assetPaths(x, `${path}[${i}]`, out));
  else if (v && typeof v === "object") {
    for (const [key, x] of Object.entries(v)) {
      if (key === "cues") continue;
      const at = path ? `${path}.${key}` : key;
      if ((key === "asset" || key === "avatar" || key === "logo") && typeof x === "string") out.push({ id: x, path: at, key });
      else assetPaths(x, at, out);
    }
  }
  return out;
}

export const assetRefs = (v) => new Set(assetPaths(v).map(({ id }) => id));

export const unmutedVideoRefs = (storyboard) => new Set((storyboard?.scenes ?? [])
  .filter(({ type, props }) => type === "media" && props?.muted === false)
  .map(({ props }) => props.asset));

const MEDIA_SCENES = new Set(["footage", "media", "parallax", "photo-stack"]);
const MEDIA_OVERLAYS = new Set(["sticker", "image"]);

export function classifySceneMaterial(scene, assetsById) {
  const overlays = (scene.overlays ?? []).filter(({ type }) => MEDIA_OVERLAYS.has(type));
  return {
    refs: assetPaths(scene),
    mediaScene: MEDIA_SCENES.has(scene.type),
    mediaBackground: scene.background === "media",
    mediaOverlays: overlays,
    pictured: assetPaths([scene.props, scene.backdrop, overlays]).some(({ id, key }) =>
      key === "asset" && ["image", "video"].includes(assetsById.get(id)?.kind)),
    onscreenSource: scene.type === "sources" || (scene.overlays ?? []).some(({ type }) => type === "source"),
  };
}

import { named, sameWorld } from "../timeline/index.mjs";
import { issue, STATIC_TYPES } from "./issue.mjs";

const TEXT_LAYOUTS = new Set([...STATIC_TYPES, "kinetic", "headline", "stat-cards", "compare"]);
const DECORATION = new Set(["burst", "confetti", "flash", "icon", "image", "lottie", "stamp", "word"]);
export const SLIDESHOW_RISK_LIMIT = 4;

function hasShotChange(shots = []) {
  if (!Array.isArray(shots)) return false;
  const pose = (s) => JSON.stringify([s.x ?? 0.5, s.y ?? 0.5, s.zoom ?? 1, s.rotate ?? 0, s.focus ?? null]);
  return shots.some((shot, i) => i > 0 && pose(shot) !== pose(shots[i - 1]));
}

export function slideshowRisk(storyboard, assets) {
  const scenes = storyboard.scenes;
  const videos = new Set((assets?.items ?? []).filter((a) => a.kind === "video").map((a) => a.id));
  const layouts = new Map();
  const counts = { repetition: 0, decorative_visuals: 0, weak_motion: 0, weak_shot_intent: 0, typography_overreliance: 0 };
  for (const [i, scene] of scenes.entries()) {
    const props = scene.props ?? {};
    const layout = JSON.stringify([scene.type, props.layout ?? null]);
    if (!(i && (sameWorld(scenes[i - 1], scene) || (scene.type === "device" && scenes[i - 1].type === "device")))) {
      layouts.set(layout, (layouts.get(layout) ?? 0) + 1);
    }
    const overlays = scene.overlays ?? [];
    const decorative = (o) => !o.on && DECORATION.has(o.type);
    const ungroundedBackdrop = Boolean(scene.backdrop || ["grid", "stars", "aurora", "particles", "waves"].includes(scene.background));
    if (overlays.some(decorative) || ungroundedBackdrop) counts.decorative_visuals++;
    if (TEXT_LAYOUTS.has(scene.type) && ![props.asset, props.left?.asset, props.right?.asset].some(Boolean)) counts.typography_overreliance++;
    const explicitShot = hasShotChange(scene.shots);
    const intrinsicMotion = ["footage", "device", "parallax", "match-cut"].includes(scene.type)
      || (scene.type === "bar-race" && props.periods?.length >= 2) || videos.has(props.asset);
    const cues = scene.cues ?? {};
    const visualReferences = named([props, overlays.filter((o) => !decorative(o))]);
    const reveal = Object.keys(cues).some((cue) => visualReferences.has(cue))
      || overlays.some((o) => !decorative(o) && o.at !== undefined && o.at !== 0);
    if (!explicitShot && !intrinsicMotion && !reveal && scene.shots !== "auto" && !scene.shots?.auto) counts.weak_motion++;
    if (!explicitShot && !intrinsicMotion && !reveal) counts.weak_shot_intent++;
  }
  const layoutCount = [...layouts.values()].reduce((sum, n) => sum + n, 0);
  const repeats = [...layouts.values()].reduce((sum, n) => sum + n - 1, 0);
  counts.repetition = layoutCount > 1 ? repeats * scenes.length / (layoutCount - 1) : 0;
  const scores = Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, (5 * n) / Math.max(1, scenes.length)]));
  const mean = Object.values(scores).reduce((sum, n) => sum + n, 0) / Object.keys(scores).length;
  return { scores, mean, blocks: mean >= SLIDESHOW_RISK_LIMIT };
}

export function slideshowRiskGate(storyboard, assets) {
  const { scores, mean, blocks } = slideshowRisk(storyboard, assets);
  if (!blocks) return [];
  const details = Object.entries(scores).map(([name, n]) => `${name}=${n.toFixed(2)}`).join(", ");
  return [issue("error", "slideshow_risk", `storyboard risk ${mean.toFixed(2)}/5 (blocks at ${SLIDESHOW_RISK_LIMIT.toFixed(1)}; ${details}) — vary compositions and use visuals, reveals or shots that carry the story`)];
}

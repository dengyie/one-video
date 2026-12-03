import { named, sameWorld, screenEvents } from "../timeline/index.mjs";
import { issue, STATIC_TYPES } from "./issue.mjs";

const TEXT_LAYOUTS = new Set([...STATIC_TYPES, "kinetic", "headline", "stat-cards", "compare"]);
const DECORATION = new Set(["burst", "confetti", "flash", "icon", "image", "lottie", "stamp", "word"]);
export const SLIDESHOW_RISK_LIMIT = 4;

function hasShotChange(shots = []) {
  if (!Array.isArray(shots)) return false;
  const pose = (s) => JSON.stringify([s.x ?? 0.5, s.y ?? 0.5, s.zoom ?? 1, s.rotate ?? 0, s.focus ?? null]);
  return shots.some((shot, i) => i > 0 && pose(shot) !== pose(shots[i - 1]));
}

const hints = {
  repetition: "Vary repeated compositions unless the scenes intentionally share a visual world.",
  decorative_visuals: "Anchor effects to meaningful picture content.",
  weak_motion: "Add a purposeful shot or reveal rather than ambient motion.",
  weak_shot_intent: "Use a shot or visual event that conveys new information.",
  typography_overreliance: "Pair text-led scenes with a relevant visual subject.",
};

export function slideshowRisk(storyboard, assets, { details = false, timeline = null } = {}) {
  const scenes = storyboard.scenes;
  const videos = new Set((assets?.items ?? []).filter((a) => a.kind === "video").map((a) => a.id));
  const layouts = new Map();
  const contributions = Object.fromEntries(Object.keys(hints).map((key) => [key, []]));
  for (const [i, scene] of scenes.entries()) {
    const props = scene.props ?? {};
    const layout = JSON.stringify([scene.type, props.layout ?? null]);
    if (!(i && (sameWorld(scenes[i - 1], scene) || (scene.type === "device" && scenes[i - 1].type === "device")))) {
      if (layouts.has(layout)) contributions.repetition.push(scene.id);
      layouts.set(layout, (layouts.get(layout) ?? 0) + 1);
    }
    const overlays = scene.overlays ?? [];
    const decorative = (o) => !o.on && DECORATION.has(o.type);
    const ungroundedBackdrop = Boolean(scene.backdrop || ["grid", "stars", "aurora", "particles", "waves"].includes(scene.background));
    if (overlays.some(decorative) || ungroundedBackdrop) contributions.decorative_visuals.push(scene.id);
    if (TEXT_LAYOUTS.has(scene.type) && ![props.asset, props.left?.asset, props.right?.asset].some(Boolean)) contributions.typography_overreliance.push(scene.id);
    const explicitShot = hasShotChange(scene.shots);
    const intrinsicMotion = ["footage", "device", "parallax", "match-cut"].includes(scene.type)
      || (scene.type === "bar-race" && props.periods?.length >= 2) || videos.has(props.asset);
    const cues = scene.cues ?? {};
    const visualReferences = named([props, overlays.filter((o) => !decorative(o))]);
    const reveal = Object.keys(cues).some((cue) => visualReferences.has(cue))
      || overlays.some((o) => !decorative(o) && o.at !== undefined && o.at !== 0);
    if (!explicitShot && !intrinsicMotion && !reveal && scene.shots !== "auto" && !scene.shots?.auto) contributions.weak_motion.push(scene.id);
    if (!explicitShot && !intrinsicMotion && !reveal) contributions.weak_shot_intent.push(scene.id);
  }
  const layoutCount = [...layouts.values()].reduce((sum, n) => sum + n, 0);
  const repeats = [...layouts.values()].reduce((sum, n) => sum + n - 1, 0);
  const counts = Object.fromEntries(Object.entries(contributions).map(([key, ids]) => [key, ids.length]));
  counts.repetition = layoutCount > 1 ? repeats * scenes.length / (layoutCount - 1) : 0;
  const scores = Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, (5 * n) / Math.max(1, scenes.length)]));
  const mean = Object.values(scores).reduce((sum, n) => sum + n, 0) / Object.keys(scores).length;
  const result = { scores, mean, blocks: mean >= SLIDESHOW_RISK_LIMIT };
  if (!details) return result;
  const events = screenEvents(timeline).filter((e) => ["cue", "shot", "prop"].includes(e.what));
  return { ...result, threshold: SLIDESHOW_RISK_LIMIT,
    dimensions: Object.entries(contributions).map(([id, scenes]) => ({ id, scenes, measurement: scores[id], hint: hints[id] })),
    ...(timeline && { compiled: timeline.scenes.map(({ id }) => ({
      scene: id, storyboardWeakIntent: contributions.weak_shot_intent.includes(id),
      events: events.filter((e) => e.scene === id).map(({ t, what, weak }) => ({ frame: Math.round(t * timeline.fps), what, weak: !!weak })),
    })) }),
  };
}

export function slideshowRiskGate(storyboard, assets) {
  const { scores, mean, blocks } = slideshowRisk(storyboard, assets);
  if (!blocks) return [];
  const details = Object.entries(scores).map(([name, n]) => `${name}=${n.toFixed(2)}`).join(", ");
  return [issue("error", "slideshow_risk", `storyboard risk ${mean.toFixed(2)}/5 (blocks at ${SLIDESHOW_RISK_LIMIT.toFixed(1)}; ${details}) — vary compositions and use visuals, reveals or shots that carry the story`)];
}

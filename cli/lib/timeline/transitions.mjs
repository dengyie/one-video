// Scene boundaries: which transition joins two scenes and how many frames it overlaps.
import { INTENT_TRANSITION } from "../../../shared/transition.mjs";

// Seconds each transition overlaps the two scenes it joins (half before the cut, half after).
export const TRANSITION_DURATION = { fade: 0.5, slide: 0.45, push: 0.5, whip: 0.32, zoom: 0.45, punch: 0.36, iris: 0.6, wipe: 0.5, clock: 0.6, dip: 0.7, through: 0.8, cut: 0 };
export const CAMERA_DEFAULT = { move: "drift", amount: 1 };

export const normTransition = (t) => (t == null ? null : typeof t === "string" ? { type: t } : t);

// A scene that continues the world before it (canvas / tableau `inherit`): the same place, so the
// style's default (zoom, push…) would re-enter it as if it were a new one.
export const sameWorld = (prev, next) => (next.type === "canvas" || next.type === "tableau") && prev.type === next.type && Boolean(next.props?.inherit);
export const sameDevice = (prev, next) => prev.type === "device" && next.type === "device" && (prev.props?.device ?? null) === (next.props?.device ?? null);
// Transitions that move or reshape the whole frame: between two shots of one world they read as a
// glitch (the picture jumps away and lands back where it was), so the rhythm gate flags them there.
export const REFRAMING = new Set(["slide", "push", "whip", "zoom", "punch", "iris", "wipe", "clock", "through"]);

const MOVE_DIRECTION = { "pan-left": "left", "pan-right": "right", rise: "up" };
const cameraMove = (camera) => typeof camera === "string" ? camera : camera?.amount === 0 ? undefined : camera?.move;

export function designFragmentBridge(prev, next, outgoing, incoming, outgoingCamera) {
  if ((incoming.continueVisualState && sameWorld(prev, next)) || sameDevice(prev, next)) {
    return { type: "fade", durationBeats: 0.5, sound: "synth:pop" };
  }
  const outMove = cameraMove(outgoingCamera);
  const inMove = cameraMove(next.camera);
  const direction = MOVE_DIRECTION[outMove] ?? MOVE_DIRECTION[inMove];
  const accelerates = incoming.energy - outgoing.energy >= 2;
  if (direction) return accelerates
    ? { type: "whip", direction, durationBeats: 0.75, sound: "synth:whoosh" }
    : { type: "push", direction, durationBeats: 1, sound: "synth:whoosh" };
  if (outMove === "push" && inMove !== "pull") {
    return { type: "through", durationBeats: 1.5, sound: "synth:whoosh" };
  }
  if (outgoing.style !== incoming.style || prev.type !== next.type) {
    return { type: "wipe", direction: "up", durationBeats: 1, sound: "synth:whoosh" };
  }
  return accelerates
    ? { type: "punch", durationBeats: 0.75, sound: "synth:impact" }
    : { type: "push", durationBeats: 1, sound: "synth:whoosh" };
}

// The boundary between two scenes is one transition: the incoming scene's enter wins, then the
// outgoing scene's exit, then continuity, the style's chapter transition and the style default.
// Narration never moves; only visuals overlap.
export function boundaryTransition(prev, next, theme, fps, { chapterTurn = false, consecutiveFades = 0, useIntent = true } = {}) {
  // One device across several scenes stays put: the screen changes, the device never re-enters;
  // one world continued (inherit) dissolves between its two framings.
  const device = sameDevice(prev, next);
  const authored = normTransition(next.enter) ?? normTransition(prev.exit);
  const intent = useIntent && !authored && Object.hasOwn(INTENT_TRANSITION, next.transitionIntent) ? next.transitionIntent : null;
  const world = sameWorld(prev, next);
  const chapter = chapterTurn && !device && !world ? normTransition(theme.chapterTransition) : null;
  const fallback = (device ? { type: "cut" } : null) ?? (world ? { type: "fade" } : null) ?? normTransition(theme.transition) ?? { type: "fade" };
  const spec = authored ?? (intent ? { type: intent === "same-space" && device ? "cut" : INTENT_TRANSITION[intent] } : null)
    ?? chapter ?? (fallback.type === "fade" && (consecutiveFades >= 2 || (chapterTurn && consecutiveFades >= 1)) ? { type: "cut" } : fallback);
  const want = Math.round((spec.duration ?? TRANSITION_DURATION[spec.type] ?? 0.5) * fps);
  // Never let a transition eat more than 40% of either scene.
  const frames = spec.type === "cut" ? 0 : Math.min(Math.max(2, want), Math.floor(prev.durationInFrames * 0.4), Math.floor(next.durationInFrames * 0.4));
  const lead = Math.floor(frames / 2);
  return { type: spec.type, frames, lead, direction: spec.direction ?? "left", sfx: spec.sfx, ...(frames && spec.easing ? { easing: spec.easing } : {}), ...(spec.focus ? { focus: spec.focus } : {}), ...(intent ? { intent } : {}) };
}

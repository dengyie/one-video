// Pre-compose gates: catch structural, factual and pacing problems before spending a render.
// One import point for the gate families, each in its own module:
//   issue.mjs         the finding record, defaults, summarize
//   gates-plan.mjs    on the written plan: schema, numbers, storyboard, timings, rate, assets, budget, drawn
//   gates-pacing.mjs  on the compiled timeline: opening, rhythm, device holds, question, echo
//   gates-layout.mjs  on the compiled timeline: layout (map-model.mjs for maps), fitOverlays, density
//   gates-tableau.mjs on the compiled timeline: tableau framing (solid elements cut by the frame at rest)
export { normalizeLicense } from "../core/license.mjs";
export { captionGate } from "../captions/gate.mjs";
export { screenEvents } from "../timeline/index.mjs";
export { GATE_DEFAULTS, STATIC_TYPES, summarize } from "./issue.mjs";
export { schemaGate, numbersGate, storyboardGate, timingsGate, pronunciationGate, rateGate, assetsGate, budgetGate, drawnGate, assetPaths, assetRefs, SYLLABLES_PER_SEC } from "./gates-plan.mjs";
export { openingGate, rhythmGate, revealGate, DEVICE_HOLD, deviceGate, questionGate, echoGate } from "./gates-pacing.mjs";
export { LAYOUT_DEFAULTS, layoutGate, fitOverlays, DENSITY_DEFAULTS, densityGate, footageUpscaleGate } from "./gates-layout.mjs";
export { mapBoxes } from "./map-model.mjs";
export { FRAMING_DEFAULTS, framingGate, groundingGate } from "./gates-tableau.mjs";
export { slideshowRiskGate } from "./gates-slideshow.mjs";

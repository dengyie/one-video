import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validate, validateNamed } from "../cli/lib/core/schema.mjs";
import { ROOT } from "./helpers.mjs";

test("validate: types, required, enum, ranges, patterns, oneOf and $ref", () => {
  const schema = {
    $defs: { id: { type: "string", pattern: "^[a-z]+$" } },
    type: "object", required: ["id", "n"], additionalProperties: false,
    properties: { id: { $ref: "#/$defs/id" }, n: { type: "integer", minimum: 1, maximum: 3 }, k: { enum: ["a", "b"] }, v: { oneOf: [{ type: "number" }, { const: false }] } },
  };
  assert.deepEqual(validate(schema, { id: "abc", n: 2, k: "a", v: false }), []);
  const errs = validate(schema, { id: "A1", n: 9, k: "z", v: "x", extra: 1 });
  assert.equal(errs.length, 5, errs.join("\n"));
  assert.ok(validate(schema, {}).some((e) => /id/.test(e)));
});

test("tts.loudness accepts a LUFS number or false", () => {
  const base = JSON.parse(readFileSync(join(ROOT, "examples", "spacex-ipo", "onevideo.json"), "utf8"));
  assert.deepEqual(validateNamed("project", { ...base, tts: { loudness: -16 } }), []);
  assert.deepEqual(validateNamed("project", { ...base, tts: { loudness: false } }), []);
  assert.ok(validateNamed("project", { ...base, tts: { loudness: 0 } }).length);
});

test("documentary presets, caption styles and literal emphasis are schema-checked", () => {
  const base = JSON.parse(readFileSync(join(ROOT, "examples", "p0-documentary", "onevideo.json"), "utf8"));
  const project = (preset) => validateNamed("project", { ...base, captions: { preset } });
  for (const preset of ["default", "documentary-bar", "clean-lower", "archive-strip"]) {
    assert.deepEqual(project(preset), []);
  }
  for (const preset of ["word-cards", "", null, 123]) assert.ok(project(preset).some((e) => e.includes("captions.preset")));
  const storyboard = (fields) => validateNamed("storyboard", { scenes: [{ id: "launch", type: "title", ...fields }] });
  assert.deepEqual(storyboard({ captionEmphasis: ["阿波罗十一号", "NASA E-8", "8天"] }), []);
  for (const captionEmphasis of ["NASA", [""], [" "], [8]]) {
    assert.ok(storyboard({ captionEmphasis }).some((e) => e.includes("captionEmphasis")));
  }
  assert.deepEqual(storyboard({ captionPreset: "documentary-bar", captionStyle: "line",
    cues: { result: "8天" }, captionCues: { result: { style: "word-cards", preset: "default" } } }), []);
  for (const [field, value] of [["captionPreset", "word-cards"], ["captionStyle", "documentary-bar"],
    ["captionCues", { result: {} }], ["captionCues", { result: { style: "none" } }],
    ["captionCues", { result: { preset: "kinetic" } }], ["captionCues", { result: { y: 0.5 } }]]) {
    assert.ok(storyboard({ [field]: value }).some((e) => e.includes(field)));
  }
});

test("theme validates consumed visual tokens without requiring a full preset or dropping extensions", () => {
  const base = JSON.parse(readFileSync(join(ROOT, "examples", "spacex-ipo", "onevideo.json"), "utf8"));
  const issues = (theme) => validateNamed("project", { ...base, theme });
  assert.deepEqual(issues({
    fonts: { display: "serif" }, colors: { surface: "rgba(0,0,0,0.4)", accent: "rebeccapurple" },
    titleLayout: "editorial", chapterTransition: { type: "wipe", direction: "up", duration: 0.6 },
    custom: { metadata: true },
  }), []);
  assert.deepEqual(issues({ transition: null, camera: null }), []);
  for (const [theme, field] of [
    [{ palette: [] }, "palette"],
    [{ palette: [42] }, "palette"],
    [{ colors: { text: null } }, "colors.text"],
    [{ fonts: { display: "" } }, "fonts.display"],
    [{ titleLayout: "random" }, "titleLayout"],
    [{ background: "stripes" }, "background"],
    [{ chapterTransition: { type: "wipe", direction: "around" } }, "chapterTransition"],
  ]) assert.ok(issues(theme).some((e) => e.includes(field)), JSON.stringify(theme));
});

test("paired semantic surface and label font overrides accept CSS strings only", () => {
  const base = JSON.parse(readFileSync(join(ROOT, "examples", "spacex-ipo", "onevideo.json"), "utf8"));
  const issues = (theme) => validateNamed("project", { ...base, theme });
  for (const key of ["surface", "onSurface", "surfaceElevated", "onSurfaceElevated", "header", "onHeader",
    "overlay", "onOverlay", "labelSurface", "onLabel"]) {
    assert.deepEqual(issues({ colors: { [key]: "#fff" } }), []);
    assert.ok(issues({ colors: { [key]: 0 } }).some((e) => e.includes(`colors.${key}`)));
  }
  assert.deepEqual(issues({ fonts: { label: "monospace" } }), []);
  assert.ok(issues({ fonts: { label: "" } }).some((e) => e.includes("fonts.label")));
});

test("transition easing validates in both project defaults and authored scene boundaries", () => {
  const config = JSON.parse(readFileSync(join(ROOT, "examples", "editorial-documentary", "onevideo.json"), "utf8"));
  const project = (transition) => validateNamed("project", { ...config, theme: { transition, chapterTransition: transition } });
  const storyboard = (transition) => validateNamed("storyboard", { scenes: [{ id: "test", type: "title", enter: transition, exit: transition }] });
  for (const spec of ["wipe", { type: "wipe" }, ...["linear", "ease-out", "ease-in-out"].map((easing) => ({ type: "wipe", easing }))]) {
    assert.deepEqual(project(spec), []);
    assert.deepEqual(storyboard(spec), []);
  }
  for (const easing of ["spring", 1, null]) {
    assert.ok(project({ type: "wipe", easing }).length);
    assert.ok(storyboard({ type: "wipe", easing }).length);
  }
});

test("only known editorial intents are accepted on storyboard scenes", () => {
  const check = (transitionIntent) => validateNamed("storyboard", { scenes: [{ id: "test", type: "title", transitionIntent }] });
  for (const intent of ["same-space", "evidence-drill", "chapter-break", "time-jump"]) assert.deepEqual(check(intent), []);
  for (const intent of ["zoom", null, { type: "same-space" }]) assert.ok(check(intent).some((e) => e.includes("transitionIntent")));
});

test("only project, assets, media scene props and backdrops accept a valid grade", async () => {
  const { schemaGate } = await import("../cli/lib/review/gates.mjs");
  const project = { name: "grade", title: "Grade", style: "documentary", pipeline: "documentary", aspect: "16:9" };
  const asset = { id: "archive", kind: "image" };
  const media = { asset: asset.id };
  const scenes = {
    media, footage: media, parallax: media,
    focus: { ...media, regions: [{ x: 0, y: 0, w: 0.5, h: 0.5 }] },
    split: { left: media, right: { text: "NASA" } },
    "photo-stack": { items: [media] },
  };
  const check = (grade) => [
    schemaGate("project", { ...project, grade }),
    schemaGate("assets", { items: [{ ...asset, grade }] }),
    schemaGate("storyboard", { scenes: [{ id: "chart", type: "title", props: { title: "Title" }, backdrop: { ...media, grade } }] }),
    ...Object.entries(scenes).map(([type, props]) => schemaGate("storyboard", { scenes: [{ id: "media", type, props: { ...props, grade } }] })),
  ];
  for (const grade of [false, {}, { preset: "none" }, { preset: "archival-warm", exposure: -0.5, contrast: 0.4, saturation: -1, temperature: 0.5, tint: -0.3, fade: 0.35 }]) {
    for (const issues of check(grade)) assert.deepEqual(issues, []);
  }
  for (const grade of [true, null, { preset: "unknown" }, { exposure: 0.51 }, { contrast: -0.41 }, { saturation: -1.01 }, { temperature: 0.51 }, { tint: -0.31 }, { fade: -0.01 }, { gamma: 1 }]) {
    for (const issues of check(grade)) assert.ok(issues.length > 0, JSON.stringify(grade));
  }
  assert.ok(schemaGate("storyboard", { scenes: [{ id: "title", type: "title", props: { title: "Title", grade: false } }] }).length);
});

test("every pipeline stage points at an existing director and every style parses", () => {
  for (const f of readdirSync(join(ROOT, "pipelines")).filter((x) => x.endsWith(".json"))) {
    const p = JSON.parse(readFileSync(join(ROOT, "pipelines", f), "utf8"));
    assert.ok(p.stages.length >= 5, f);
    for (const s of p.stages) assert.ok(existsSync(join(ROOT, s.director)), `${f}: ${s.director}`);
  }
  for (const f of readdirSync(join(ROOT, "pipelines", "fragments")).filter((x) => x.endsWith(".json"))) {
    const fp = JSON.parse(readFileSync(join(ROOT, "pipelines", "fragments", f), "utf8"));
    assert.deepEqual(validateNamed("fragment-pipeline", fp), [], f);
  }
  for (const f of readdirSync(join(ROOT, "styles"))) {
    const s = JSON.parse(readFileSync(join(ROOT, "styles", f), "utf8"));
    assert.ok(s.colors?.bg && s.colors?.accent && s.fonts?.body, f);
    assert.deepEqual(validateNamed("project", { name: s.name, title: s.name, style: s.name, pipeline: "graphics", aspect: "16:9", theme: s }), [], f);
  }
});

test("every example passes the schemas and the pre-voice content gates", async () => {
  const { schemaGate, numbersGate, storyboardGate, captionGate, drawnGate } = await import("../cli/lib/review/gates.mjs");
  const dirs = readdirSync(join(ROOT, "examples"));
  assert.ok(dirs.includes("spacex-motion") && dirs.includes("spacex-ipo") && dirs.includes("graphics-demo") && dirs.includes("keeper"));
  for (const name of dirs) {
    const read = (f) => JSON.parse(readFileSync(join(ROOT, "examples", name, f), "utf8"));
    // A drawn example (pipeline graphics) has no asset plan at all.
    const has = (f) => existsSync(join(ROOT, "examples", name, f));
    const config = read("onevideo.json"), plan = (f) => read(join("plan", `${f}.json`));
    // Fiction (a drawn story) has no facts to source, so no research.json either.
    const [research, script, storyboard, assets] = ["research", "script", "storyboard", "assets"].map((f) => ((f === "assets" || f === "research") && !has(`plan/${f}.json`) ? null : plan(f)));
    const errors = [
      ...schemaGate("project", config), ...(research ? schemaGate("research", research) : []), ...schemaGate("script", script),
      ...schemaGate("storyboard", storyboard), ...(assets ? schemaGate("assets", assets) : []),
      ...numbersGate(script, research), ...captionGate(script, config), ...storyboardGate(storyboard, script, config, assets),
      ...drawnGate(storyboard, assets, config),
    ].filter((i) => i.level === "error");
    assert.deepEqual(errors, [], name);
    assert.equal(config.name, name);
  }
});

test("overlay aspects: per-frame x/y/size keyed by aspect", () => {
  const sb = JSON.parse(readFileSync(join(ROOT, "examples", "spacex-ipo", "plan", "storyboard.json"), "utf8"));
  const withOv = (aspects) => { const s = structuredClone(sb); s.scenes[0].overlays = [{ type: "stamp", text: "x", y: 0.3, aspects }]; return validateNamed("storyboard", s); };
  assert.deepEqual(withOv({ "9:16": { y: 0.2 } }), []);
  assert.ok(withOv({ tall: { y: 0.2 } }).some((e) => /does not match/.test(e)));
  assert.ok(withOv({ "9:16": {} }).some((e) => /needs ≥ 1/.test(e)));
  assert.deepEqual(withOv({ "9:16": { offset: [0, -120] } }), []);
  assert.ok(withOv({ "9:16": { t: 1 } }).some((e) => /unknown field "t"/.test(e)));
});

test("a mixed-source manifest records cut windows, generation sources and the still stand-in", () => {
  const items = [
    { id: "launch", kind: "video", url: "https://w/launch.ogv", clip: [103, 26], source: "https://w/File:launch", author: "NASA", license: "Public domain", via: "url", width: 1280, height: 720, duration: 26 },
    { id: "bootprint", kind: "image", url: "https://n/bootprint.jpg", source: "https://n/details", author: "NASA", license: "Public domain", via: "url", width: 2349, height: 2373 },
    { id: "horizon", kind: "image", generate: "a painted lunar horizon", file: "assets/horizon.png", via: "generate", license: "generated", author: "gpt-image-2.5", width: 1536, height: 1024 },
    { id: "drift", kind: "image", generate: { prompt: "slow push-in", from: "horizon", inspect: false }, file: "assets/horizon.png", via: "still", license: "generated", fallback: { from: "horizon", reason: "HTTP 429" } },
  ];
  assert.deepEqual(validateNamed("assets", { items }), []);
  const bad = (patch) => validateNamed("assets", { items: [{ ...items[3], ...patch }] }).length > 0;
  assert.ok(bad({ fallback: { reason: "no source" } }));
  assert.ok(bad({ fallback: { from: "horizon", model: "x" } }));
  assert.ok(bad({ via: "ai" }));
  assert.ok(bad({ generate: { prompt: "p", from: 3 } }));
  assert.ok(bad({ generate: { prompt: "p", provider: "x" } }));
  assert.ok(bad({ clip: [1, 2, 3] }));
});

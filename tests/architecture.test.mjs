import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { ROOT } from "./helpers.mjs";
import { inspectClipPrompt, lookPrompt, pickTakePrompt, sceneLine } from "../cli/lib/prompts/index.mjs";
import { loadSchema } from "../cli/lib/core/schema.mjs";
import { styleDef } from "../cli/lib/core/project.mjs";
import { fragmentDef } from "../cli/lib/timeline/fragments.mjs";

const CLI = join(ROOT, "cli");
const LIB = join(CLI, "lib");
// Domain → domains it may import (see references/architecture.md). assets ↔ generate is allowed
// at file level only: fetch calls generation, generated clips use assets/media.
const ALLOWED = {
  prompts: [], core: [], llm: ["core"], audio: ["core"], vision: ["core"], library: ["audio", "core"],
  captions: ["vision", "core"], voice: ["captions", "audio", "core"],
  topic: ["core", "llm", "prompts"],
  research: ["core", "llm", "prompts"],
  script: ["core", "llm", "prompts"],
  shotplan: ["core", "llm", "prompts"],
  generate: ["prompts", "llm", "vision", "assets", "core"], assets: ["generate", "llm", "prompts", "vision", "core"], archive: ["core"],
  fragments: ["core"],
  timeline: ["captions", "vision", "library", "audio", "assets", "fragments", "core"],
  review: ["timeline", "captions", "voice", "library", "fragments", "core"], publish: ["review", "timeline", "captions", "voice", "core"],
  soundtrack: ["audio", "core", "library", "review", "timeline"],
};

const imports = (file) => [...readFileSync(file, "utf8").matchAll(/\b(?:from|import\s*\(?)\s*["'](\.[^"']+)["']/g)].map((m) => m[1]);
const moduleFiles = (root) => readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".mjs"));
const targetOf = (file, spec) => resolve(dirname(file), spec.split(/[?#]/, 1)[0]);
const domainOf = (file) => file.startsWith(LIB + sep) ? file.slice(LIB.length + 1).split(sep)[0] : null;
const UPSTREAM = new Set(["topic", "research", "script", "shotplan"]);

test("CLI commands are only imported by the dispatcher", () => {
  const dispatcher = join(CLI, "onevideo.mjs");
  const commands = join(CLI, "commands") + sep;
  const bad = [];
  for (const f of moduleFiles(CLI)) {
    const file = join(CLI, f);
    if (file === dispatcher) continue;
    for (const spec of imports(file)) {
      const target = targetOf(file, spec);
      if (target === dispatcher || target.startsWith(commands)) bad.push(`${f} → ${spec}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("lib domains only import the layers below them", () => {
  const dirs = readdirSync(LIB, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual(dirs.sort(), Object.keys(ALLOWED).sort(), "a new domain needs a row in ALLOWED and in references/architecture.md");
  assert.deepEqual(readdirSync(LIB).filter((f) => f.endsWith(".mjs")), [], "no loose modules at cli/lib/");
  const bad = [];
  for (const f of moduleFiles(LIB)) {
    const file = join(LIB, f);
    const d = domainOf(file);
    for (const spec of imports(file)) {
      const target = targetOf(file, spec);
      const dest = domainOf(target);
      if (target.startsWith(join(ROOT, "shared") + sep)) continue;
      if (!dest || (dest !== d && !ALLOWED[d].includes(dest))) bad.push(`${f} → ${spec}`);
      if (d === "generate" && dest === "assets" && target !== join(LIB, "assets", "media.mjs")) bad.push(`${f} → ${spec}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("upstream generators and existing pipelines exchange only the core and plan contracts", () => {
  const bad = [];
  const approval = join(LIB, "core", "state.mjs");
  const upstreamState = join(LIB, "core", "upstream-state.mjs");
  const src = join(ROOT, "template", "src");
  const files = [
    ...moduleFiles(LIB).map((file) => join(LIB, file)),
    ...moduleFiles(join(CLI, "commands")).filter((file) => !["upstream.mjs", "plan.mjs"].includes(file))
      .map((file) => join(CLI, "commands", file)),
    ...readdirSync(src, { recursive: true }).filter((file) => /\.tsx?$/.test(file)).map((file) => join(src, file)),
  ];
  for (const file of files) {
    const domain = domainOf(file);
    const generating = UPSTREAM.has(domain);
    for (const spec of imports(file)) {
      const target = targetOf(file, spec);
      const dest = domainOf(target);
      if (generating && dest !== domain && !["core", "llm", "prompts"].includes(dest) && !target.startsWith(join(ROOT, "shared") + sep)) {
        bad.push(`${file} → ${spec}`);
      }
      if (generating && target === approval) bad.push(`${file} → approval state`);
      if (!generating && (UPSTREAM.has(dest) || (target === upstreamState && domain !== "core"))) bad.push(`${file} → ${spec}`);
      if (!generating && domain !== "core" && domain !== "prompts" && dest === "prompts" && /^(topic|research|proposal|script|shotplan)\.mjs$/.test(target.split(sep).at(-1))) {
        bad.push(`${file} → upstream prompt ${spec}`);
      }
    }
    const source = readFileSync(file, "utf8");
    if (generating && /(?:from|import\s*\(?)\s*["'](?:node:)?fs(?:\/promises)?["']/.test(source)) bad.push(`${file}: filesystem writes belong at the command/core boundary`);
    if (!generating && domain !== "core" && /["'`](?:\.onevideo(?:\/upstream)?|plan\/upstream)(?:[/"'`])/.test(source)) {
      bad.push(`${file}: reads upstream private paths`);
    }
  }
  assert.deepEqual(bad, []);
});

// shared/: the geometry both the renderer and the gates run (camera, label placement, boxes, easing).
// Plain ESM with no dependencies, so webpack and node load the same file.
test("shared modules are dependency-free leaves", () => {
  const dir = join(ROOT, "shared");
  const bad = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".mjs"))) {
    const src = readFileSync(join(dir, f), "utf8");
    for (const m of src.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) if (!/^\.\/[a-z]+\.mjs$/.test(m[1])) bad.push(`${f} → ${m[1]}`);
    if (!src.startsWith("// @ts-check")) bad.push(`${f}: missing // @ts-check`);
  }
  assert.deepEqual(bad, []);
});

// Template layers: engine pure modules → components → scenes → pipeline layers → Video → Root.
test("template layers only import downward", () => {
  const SRC = join(ROOT, "template", "src");
  const PURE = new Set(["types.ts", "motion.ts", "format.ts", "camera.ts", "probe.ts"]);
  const files = (d) => readdirSync(join(SRC, d)).filter((f) => /\.tsx?$/.test(f)).map((f) => [d, f]);
  const bad = [];
  for (const [d, f] of [...files("engine"), ...files("components"), ...files("scenes"), [".", "Root.tsx"], [".", "index.ts"]]) {
    const src = readFileSync(join(SRC, d, f), "utf8");
    const specs = [...src.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)].map((m) => m[1]);
    for (const s of specs) {
      const where = `${d}/${f} → ${s}`;
      if (s.startsWith("../../../")) { if (!s.startsWith("../../../shared/") && !(f === "demo.ts" && s.startsWith("../../../styles/"))) bad.push(where); continue; }
      if (d === "engine" && PURE.has(f) && !s.startsWith("./types")) bad.push(`${where} (pure engine module)`);
      if (/\/scenes(\/|$)|^\.\.\/scenes/.test(s) && !(d === "engine" && f === "Visuals.tsx")) bad.push(`${where} (only engine/Visuals mounts scenes)`);
      if (/engine\/(Video|DeliveryOverlays|Audio|Visuals|QcBounds)$|^\.\/(Video|DeliveryOverlays|Audio|Visuals|QcBounds)$/.test(s) && !(d === "engine" && f === "Video.tsx") && !(d === "." && f === "Root.tsx" && /Video$/.test(s))) bad.push(`${where} (composition root)`);
      if (/(^|\/)(Captions|Watermark)$/.test(s) && !(d === "engine" && f === "DeliveryOverlays.tsx")) bad.push(`${where} (delivery overlays)`);
      if (d === "components" && s.startsWith("../scenes")) bad.push(where);
    }
    if (d === "engine" && PURE.has(f) && /from\s*["'](react|remotion)["']/.test(src)) bad.push(`${d}/${f}: pure engine module imports react/remotion`);
  }
  assert.deepEqual(bad, []);
});

test("visual fragments register a storyboard contract, scene and style without changing other tracks", () => {
  const schema = loadSchema("storyboard");
  const registry = readFileSync(join(ROOT, "template", "src", "scenes", "index.ts"), "utf8");
  for (const [id, styleClass] of [["paper-explainer", "pure-code"], ["collage", "code-plus-footage"], ["data-animation", "pure-code"]]) {
    const fragment = fragmentDef(id);
    assert.equal(fragment.styleClass, styleClass);
    assert.equal(styleDef(fragment.style).name, fragment.style);
    assert.ok(schema.$defs.scene.properties.type.enum.includes(id));
    assert.ok(schema.props[id]);
    assert.match(registry, new RegExp(`^  "?${id}"?: \\w+Scene,`, "m"));
  }
});

test("prompt builders are pure and fill every field", () => {
  const pick = pickTakePrompt({ count: 3, aspect: "9:16", prompt: "rocket at dawn", brief: "hook shot" });
  assert.match(pick, /^These are 3 takes .* framed 9:16\.\nBrief: rocket at dawn\nWhat the shot must do: hook shot\n/);
  assert.doesNotMatch(pickTakePrompt({ count: 2, aspect: "16:9", prompt: "x" }), /What the shot must do/);
  const ins = inspectClipPrompt({ cells: 12, t0: 0.25, step: 0.5, prompt: "p" });
  assert.match(ins, /12 cells; cell i shows t = 0\.25s \+ i×0\.5s\./);
  const look = lookPrompt({ sheet: { cells: 24, t0: 10, step: 1 }, scenes: "- a (title) 0.0–3.0s: ", focus: "captions" });
  assert.match(look, /cell i shows about t = 10\.5s \+ i×1s, and each cell is stamped with its exact time/);
  assert.match(lookPrompt({ sheet: { cells: 24, t0: 10, step: 1, times: [10.6] }, scenes: "" }), /moved a little off transitions/);
  assert.match(look, /Pay extra attention to: captions\./);
  assert.match(look, /within ~1s after the cell/);
  assert.match(look, /"kind": "still\|late\|other", "span"/);
  const line = sceneLine({ id: "v", type: "line-chart", start: 39.333, duration: 18, lines: [{ start: 2.25, text: "约3500亿" }], cues: { draw: 0.6, a: 8.122, b: 8.122, c: 0, d: null } });
  assert.equal(line, "- v (line-chart) 39.3–57.3s: [41.6s] 约3500亿 · reveals at 39.9, 47.5s");
  assert.doesNotMatch(sceneLine({ id: "t", type: "title", start: 0, duration: 3, lines: [] }), /reveals/);
  for (const s of [pick, ins, look]) assert.doesNotMatch(s, /undefined|\$\{/);
});

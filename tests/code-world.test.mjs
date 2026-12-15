import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ROOT, skipMissingTemplate } from "./helpers.mjs";
import { pipelineDef, readJson } from "../cli/lib/core/project.mjs";
import { narrationLineKey } from "../cli/lib/audio/narration.mjs";
import { drawnGate, layoutGate, schemaGate } from "../cli/lib/review/gates.mjs";
import { elementDensityGate } from "../cli/lib/review/gates-entries.mjs";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { settled } from "../cli/lib/timeline/props.mjs";
import { OVERLAY_SFX } from "../cli/lib/timeline/sfx.mjs";
import { KINDS, PALETTES, elementAt, paletteAt } from "../shared/tableau.mjs";

test("code-world pipeline init defaults to bright pure-code settings with no assets stage", (t) => {
  const pipeline = pipelineDef("code-world");
  assert.equal(pipeline.stages.some((s) => s.id === "assets"), false);
  const root = mkdtempSync(join(tmpdir(), "ov-code-world-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "demo");
  const res = spawnSync(process.execPath, [join(ROOT, "cli", "onevideo.mjs"), "init", dir, "--pipeline", "code-world"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  const cfg = readJson(join(dir, "onevideo.json"));
  assert.equal(cfg.pipeline, "code-world");
  assert.equal(cfg.style, "bright-play");
  assert.equal(cfg.drawn, true);
  assert.equal(cfg.narrationEntries, true);
  assert.equal(cfg.tts.wordTiming, true);
  assert.equal(cfg.gates.elementDensity, true);
  assert.equal(cfg.soundDirection, true);
  assert.equal(cfg.directorIntent, true);
  assert.ok(cfg.music.duckTo >= 0.1);
});

test("drawnGate isolates pure-code projects from media scenes and cutout stickers", () => {
  const cfg = { drawn: true };
  const mixed = {
    scenes: [
      { id: "world", type: "tableau", props: { elements: [{ id: "sky", type: "sky", tone: "bright" }] }, overlays: [{ type: "hud", hud: "counter", text: "×2", x: 0.78, y: 0.28 }] },
      { id: "clip", type: "footage", props: {} },
      { id: "stack", type: "photo-stack", props: {} },
      { id: "cut", type: "canvas", props: { items: [] }, overlays: [{ type: "sticker" }] },
    ],
  };
  const errs = drawnGate(mixed, null, cfg).filter((i) => i.level === "error").map((i) => i.msg);
  assert.ok(!errs.some((m) => /scene "world"/.test(m)), errs.join("\n"));
  assert.ok(errs.some((m) => /scene "clip" uses media scene type "footage"/.test(m)), errs.join("\n"));
  assert.ok(errs.some((m) => /scene "stack" uses media scene type "photo-stack"/.test(m)), errs.join("\n"));
  assert.ok(errs.some((m) => /scene "cut" uses "sticker" overlay/.test(m)), errs.join("\n"));
});

test("tableau bright palette and world metaphor props (threshold, divider, badge) validate and interpolate", () => {
  assert.ok(PALETTES.bright && PALETTES.bright.stars === 0);
  for (const kind of ["threshold", "divider", "badge"]) assert.ok(KINDS[kind], kind);
  const sky = { id: "sky", type: "sky", tone: "bright" };
  assert.equal(paletteAt([sky], 0).top, PALETTES.bright.top);
  const badge = elementAt({ id: "b", type: "badge", x: 0.4, y: 0.6, dx: 0, dy: -0.08, text: "早高峰", status: "warn", t: 1, fade: 0.5 }, 1.25);
  assert.equal(badge.shown, true);
  assert.ok(badge.enter > 0 && badge.enter < 1);
  const sb = {
    scenes: [{
      id: "s1",
      type: "tableau",
      props: {
        elements: [
          sky,
          { id: "city", type: "city", x: 0.5, y: 0.76 },
          { id: "line", type: "threshold", x: 0.5, y: 0.64, spread: 0.7, text: "运力线" },
          { id: "split", type: "divider", x: 0.5, y: 0.5, h: 0.78, variant: "rift", leftLabel: "慢行", rightLabel: "快线" },
          { id: "tag", type: "badge", x: 0.3, y: 0.7, text: "35分钟", subtext: "换乘1次", status: "ok", dx: 0.04, dy: -0.1 },
        ],
      },
      overlays: [
        { type: "hud", hud: "choice-card", label: "通勤选择", entries: ["地铁", "公交", "骑行"], value: 0, x: 0.74, y: 0.3, size: 460 },
        { type: "hud", hud: "counter", label: "效率倍率", value: 2, text: "× 倍", scan: true, x: 0.26, y: 0.28, size: 400 },
      ],
    }],
  };
  assert.deepEqual(schemaGate("storyboard", sb), []);
  assert.equal(OVERLAY_SFX.hud, "ui-pop");
});

test("code-world timeline compiles narrationTerm cues on world props and hud overlays and checks layout/density", () => {
  const lines = [{ text: "早高峰的运力线把通勤分成两半，地铁快两倍。", start: 0, end: 4.5 }];
  const words = [
    ["早高峰", 0.2], ["的", 0.6], ["运力线", 1.3], ["把", 1.7], ["通勤", 2.0],
    ["分成", 2.4], ["两半", 2.8], ["地铁", 3.4], ["快两倍", 3.9],
  ].map(([text, start]) => ({ text, start, end: start + 0.25, timingSource: "measured-asr" }));
  const take = {
    file: "audio/s1.wav",
    lines,
    duration: 4.5,
    wordTiming: { wavSha256: "fx", linesKey: narrationLineKey(lines), lines: [{ status: "exact", words }] },
  };
  const config = {
    name: "cw-test", title: "CW", pipeline: "code-world", style: "bright-play", aspect: "16:9",
    drawn: true, narrationEntries: true, music: { enabled: false }, gates: { elementDensity: true },
  };
  const script = { scenes: [{ id: "s1", narration: lines[0].text }] };
  const storyboard = {
    scenes: [{
      id: "s1",
      type: "tableau",
      props: {
        elements: [
          { id: "sky", type: "sky", tone: "bright" },
          { id: "line", type: "threshold", y: 0.62, text: "运力线", narrationTerm: "运力线" },
          { id: "split", type: "divider", x: 0.5, variant: "rift", leftLabel: "地面", rightLabel: "轨交", narrationTerm: "两半" },
        ],
      },
      overlays: [
        { type: "hud", hud: "counter", label: "提速", value: 2, text: "×", x: 0.74, y: 0.28, size: 420, narrationTerm: "快两倍" },
      ],
    }],
  };
  const { timeline, errors, warnings } = compileTimeline({ config, script, storyboard, timings: { scenes: { s1: take } } });
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  const sc = timeline.scenes[0];
  assert.equal(sc.props.elements[1].t, 1.3);
  assert.equal(sc.props.elements[2].t, 2.8);
  assert.equal(sc.overlays[0].t, 3.9);
  const density = elementDensityGate(timeline, config);
  assert.equal(density.filter((i) => i.level === "warn").length, 0, density.map((i) => i.msg).join("\n"));
  assert.equal(layoutGate(timeline, config).filter((i) => i.level === "error").length, 0);
});

const template = join(ROOT, "template");
test("GameHud renders choice-card and counter panels", {
  skip: skipMissingTemplate(join(template, "node_modules", "@remotion", "bundler"), "run npm run setup to load the renderer"),
}, async () => {
  const require = createRequire(join(template, "package.json"));
  const { build } = createRequire(require.resolve("@remotion/bundler"))("esbuild");
  const { outputFiles: [output] } = await build({
    stdin: { resolveDir: template, contents: `export { GameHud } from "./src/components/GameHud";` },
    bundle: true, platform: "node", format: "cjs", external: ["react"], write: false,
  });
  const { createElement: h } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = { exports: {} };
  new Function("require", "module", output.text)(require, mod);
  const { GameHud } = mod.exports;
  const choiceHtml = renderToStaticMarkup(h(GameHud, {
    kind: "choice-card",
    state: { label: "方案选择", entries: ["地铁", "骑行"], value: 0 },
    age: 2, accent: "#006c60", font: "sans-serif",
  }));
  assert.match(choiceHtml, /方案选择/);
  assert.match(choiceHtml, /地铁/);
  assert.match(choiceHtml, /骑行/);
  const counterHtml = renderToStaticMarkup(h(GameHud, {
    kind: "counter",
    state: { label: "扫描中", value: 1.5, text: "小时", scan: true },
    age: 2, accent: "#783581", font: "sans-serif",
  }));
  assert.match(counterHtml, /扫描中/);
  assert.match(counterHtml, />1\.5</);
  assert.match(counterHtml, /小时/);
});

test("settled preserves earlier morphs on choice-card/counter and layoutGate checks centered hud overlays", () => {
  const inherited = settled({
    id: "c1", type: "counter", value: 1, x: 0.3, y: 0.3,
    morph: [{ at: 1, value: 2.5 }, { at: 2, x: 0.7 }],
  });
  assert.equal(inherited.value, 2.5);
  assert.equal(inherited.x, 0.7);
  const issues = layoutGate({
    width: 1920, height: 1080, fps: 30, captions: { enabled: false },
    scenes: [{
      id: "s1", type: "tableau", start: 0, end: 4, duration: 4, props: {},
      overlays: [
        { type: "hud", hud: "counter", t: 0, end: 4, size: 520 },
        { type: "hud", hud: "lock", t: 0, end: 4, size: 520 },
      ],
    }],
  }, { aspect: "16:9" });
  assert.ok(issues.some((i) => /overlap|cover|collide/i.test(i.msg)), issues.map((i) => i.msg).join("\n"));
});

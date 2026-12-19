import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio, highlightInk, relativeLuminance } from "../shared/contrast.mjs";
import { BRIGHT_STYLE_NAMES, canvasItemUsesSurface, resolveCanvasBarColors, resolveCanvasItemInk, resolveLabelFont, resolveSurface } from "../shared/theme.mjs";
import { isBrightStyle } from "../cli/lib/fragments/index.mjs";
import { mergeTheme } from "../cli/lib/timeline/index.mjs";
import { ROOT } from "./helpers.mjs";

test("WCAG contrast uses linear sRGB luminance for opaque hex colors", () => {
  assert.equal(contrastRatio("#FFF", "#000000"), 21);
  assert.equal(contrastRatio("#0b0f19", "#0B0F19"), 1);
  assert.equal(relativeLuminance("#f00"), 0.2126);
  assert.equal(contrastRatio("#fff", "#000b"), null);
});

test("highlight badge ink keeps the original color when readable and adapts to darker fills", () => {
  assert.equal(highlightInk("#FBBF24"), "#0b0f19");
  assert.equal(highlightInk("#123"), "#fff");
  assert.equal(highlightInk("#777"), "#000");
  for (const fill of ["#123", "#777", "#FBBF24"]) assert.ok(contrastRatio(fill, highlightInk(fill)) >= 4.5);
  assert.equal(highlightInk("var(--authored-color)"), "#0b0f19");
});

test("vector-flow accent clears 4.5:1 against both base gradient stops", () => {
  const { colors } = JSON.parse(readFileSync(join(ROOT, "styles", "vector-flow.json"), "utf8"));
  for (const bg of [colors.bg, colors.bgAlt]) assert.ok(contrastRatio(colors.accent, bg) >= 4.5);
});

test("bright-coral is a distinct bright theme with readable annotation and palette inks", () => {
  const presets = BRIGHT_STYLE_NAMES.map((name) => JSON.parse(readFileSync(join(ROOT, "styles", `${name}.json`), "utf8")));
  assert.equal(new Set(presets.map(({ colors }) => colors.bg)).size, 4);
  assert.ok(presets.every(isBrightStyle));
  const { colors, palette } = presets.find(({ name }) => name === "bright-coral");
  for (const bg of [colors.bg, colors.bgAlt, colors.surface]) {
    for (const ink of [colors.text, colors.muted, colors.highlight, ...palette]) {
      assert.ok(contrastRatio(ink, bg) >= 4.5, `${ink} on ${bg}`);
    }
  }
});

test("bright-coral supplies readable default subtitle and highlight inks on its caption plate", () => {
  const { captionBg, captionText, captionHighlight } = JSON.parse(readFileSync(join(ROOT, "styles", "bright-coral.json"), "utf8"));
  assert.ok(contrastRatio(captionText, captionBg) >= 4.5);
  assert.ok(contrastRatio(captionHighlight, captionBg) >= 4.5);
});

test("bright-coral stat-card badge, label and authored light text contrast over black media", () => {
  const { colors } = JSON.parse(readFileSync(join(ROOT, "styles", "bright-coral.json"), "utf8"));
  const { background, ink, muted } = resolveSurface(colors, "mediaCard");
  // The opaque media card covers the black pixels beneath it.
  assert.match(background, /^#[\da-f]{6}$/i);
  assert.ok(contrastRatio(ink ?? colors.accent, background) >= 4.5, "badge ink");
  assert.ok(contrastRatio(muted, background) >= 4.5, "label ink");
  assert.ok(contrastRatio("#FFFFFF", background) >= 4.5, "authored light value or comparison title");
});

test("field-journal text, annotation and series colors clear 4.5:1 on its opaque background stops", () => {
  const { colors, palette } = JSON.parse(readFileSync(join(ROOT, "styles", "field-journal.json"), "utf8"));
  for (const bg of [colors.bg, colors.bgAlt]) {
    for (const ink of [colors.text, colors.muted, colors.accent, colors.accent2, colors.highlight, ...palette]) {
      assert.ok(contrastRatio(ink, bg) >= 4.5, `${ink} on ${bg}`);
    }
  }
});

test("existing styles and old timelines retain the original surface, ink, and inherited label font", () => {
  const defaults = {
    mediaCard: "rgba(6,10,24,0.58)", header: "transparent", lowerThird: "rgba(6,10,24,0.78)",
    stamp: "rgba(0,0,0,0.25)", mediaNote: "rgba(0,0,0,0.45)", credit: "transparent", tag: "rgba(6,10,24,0.8)",
  };
  for (const file of readdirSync(join(ROOT, "styles")).filter((file) => !["print-archive.json", "playful-collage.json"].includes(file))) {
    const preset = JSON.parse(readFileSync(join(ROOT, "styles", file), "utf8"));
    for (const theme of [preset, mergeTheme(preset, { colors: { text: "#DDD", muted: "#999", surface: "#222" }, fonts: { body: "serif" } })]) {
      for (const [role, background] of Object.entries({ ...defaults, card: theme.colors.surface })) {
        const mediaCardOverride = file === "bright-coral.json" && role === "mediaCard";
        assert.deepEqual(resolveSurface(theme.colors, role), mediaCardOverride ? {
          background: "#432635", ink: "#FFF9F4", color: "#FFF9F4", muted: "#FFF9F4",
        } : {
          background, ink: undefined, color: theme.colors.text, muted: theme.colors.muted,
        }, `${file}: ${role}`);
      }
      assert.equal(resolveLabelFont(theme.fonts), theme.fonts.body, file);
    }
  }
});

test("playful collage preserves light ink on dark attribution plates and captions", () => {
  const { colors, captionText, captionHighlight } = JSON.parse(readFileSync(join(ROOT, "styles", "playful-collage.json"), "utf8"));
  for (const role of ["lowerThird", "credit"]) {
    const plate = resolveSurface(colors, role);
    assert.equal(plate.background, "rgba(36,24,48,0.92)");
    assert.ok(contrastRatio(plate.color, "#36303f") >= 4.5, role);
  }
  assert.ok(contrastRatio(captionText, "#241830") >= 4.5);
  assert.ok(contrastRatio(captionHighlight, "#241830") >= 4.5);
});

test("playful collage header ink clears contrast over black media", () => {
  const { colors } = JSON.parse(readFileSync(join(ROOT, "styles", "playful-collage.json"), "utf8"));
  const { background, color, muted } = resolveSurface(colors, "header");
  const plate = background === "transparent" ? "#000000" : background;
  assert.ok(contrastRatio(color, plate) >= 3, `title: ${color} on ${plate}`);
  assert.ok(contrastRatio(muted, plate) >= 4.5, `subtitle: ${muted} on ${plate}`);
});

test("opt-in surface pairs resolve independently and project overrides win", () => {
  const preset = JSON.parse(readFileSync(join(ROOT, "styles", "print-archive.json"), "utf8"));
  const pairs = {
    card: ["surface", "onSurface"], mediaCard: ["surfaceElevated", "onSurfaceElevated"], header: ["header", "onHeader"],
    lowerThird: ["overlay", "onOverlay"], stamp: ["overlay", "onOverlay"], mediaNote: ["overlay", "onOverlay"],
    tag: ["labelSurface", "onLabel"], credit: ["labelSurface", "onLabel"],
  };
  for (const [role, [surface, foreground]] of Object.entries(pairs)) {
    const { background, color, muted } = resolveSurface(preset.colors, role);
    assert.equal(background, preset.colors[surface], role);
    assert.equal(color, preset.colors[foreground], role);
    assert.equal(muted, color);
    assert.ok(contrastRatio(background, color) >= 4.5, role);
  }
  for (const bg of [preset.colors.bg, preset.colors.bgAlt]) {
    for (const ink of [preset.colors.text, preset.colors.muted, ...preset.palette]) {
      assert.ok(contrastRatio(bg, ink) >= 4.5, `${ink} on ${bg}`);
    }
  }
  assert.equal(resolveLabelFont(preset.fonts), preset.fonts.label);
  const project = mergeTheme(preset, { colors: { onSurface: "#101010" }, fonts: { label: "monospace" } });
  assert.equal(resolveSurface(project.colors, "card").color, "#101010");
  assert.equal(resolveSurface(project.colors, "mediaCard").color, preset.colors.onSurfaceElevated);
  assert.equal(resolveLabelFont(project.fonts), "monospace");
  assert.equal(resolveSurface(project.colors, "card").background, preset.colors.surface);
});

const mix = (fg, bg, alpha) => "#" + [1, 3, 5].map((i) => {
  const channel = (hex) => parseInt(hex.slice(i, i + 2), 16);
  return Math.round(channel(fg) * alpha + channel(bg) * (1 - alpha)).toString(16).padStart(2, "0");
}).join("");

test("print-archive caption ink stays legible on the default plate even over white", () => {
  const { colors, captionBg } = JSON.parse(readFileSync(join(ROOT, "styles", "print-archive.json"), "utf8"));
  assert.equal(captionBg, undefined);
  const plate = mix("#000000", "#ffffff", 0.86);
  const inks = {
    line: colors.text,
    karaokeUpcoming: mix(colors.text, plate, 0.78),
    karaokeSpoken: colors.highlight,
    kineticKey: mix(mix(colors.accent, "#ffffff", 0.55), plate, 0.8),
  };
  for (const [mode, ink] of Object.entries(inks)) {
    assert.ok(contrastRatio(ink, plate) >= 4.5, `${mode}: ${ink} on ${plate}`);
  }
});

test("print-archive canvas labels and values and inactive bullet markers contrast on paper", () => {
  const { colors } = JSON.parse(readFileSync(join(ROOT, "styles", "print-archive.json"), "utf8"));
  const paper = resolveSurface(colors, "card");
  for (const type of ["stat", "bar"]) {
    assert.equal(canvasItemUsesSurface(type), true);
    const { label, value } = resolveCanvasItemInk(colors, type);
    assert.ok(contrastRatio(paper.background, label) >= 4.5);
    assert.ok(contrastRatio(paper.background, value) >= 4.5);
  }
  for (const stage of [colors.bg, colors.bgAlt]) {
    assert.ok(contrastRatio(mix(paper.background, stage, 0.72), mix(paper.color, stage, 0.72)) >= 4.5);
  }
});

test("untyped canvas stats use stage ink rather than ink from an undrawn surface", () => {
  const { colors } = JSON.parse(readFileSync(join(ROOT, "styles", "print-archive.json"), "utf8"));
  assert.equal(canvasItemUsesSurface(undefined), false);
  const { label, value } = resolveCanvasItemInk(colors, undefined);
  assert.equal(label, colors.muted);
  assert.equal(value, colors.accent);
  for (const stage of [colors.bg, colors.bgAlt]) {
    assert.ok(contrastRatio(label, stage) >= 4.5);
    assert.ok(contrastRatio(value, stage) >= 4.5);
  }
});

test("print-archive partial canvas bar fill contrasts against its track", () => {
  const { colors } = JSON.parse(readFileSync(join(ROOT, "styles", "print-archive.json"), "utf8"));
  const preferred = resolveCanvasItemInk(colors, "bar").value;
  const bar = resolveCanvasBarColors(colors, preferred);
  assert.deepEqual(bar, { fill: preferred, track: colors.border });
  assert.ok(contrastRatio(bar.fill, bar.track) >= 3);
  for (const [fill, border] of [
    [preferred, preferred], ["#fff", "#eee"], ["#333", "#000"], ["navy", "#eee"],
    [preferred, "rgba(0,0,0,0.2)"], ["navy", "currentColor"],
  ]) {
    const resolved = resolveCanvasBarColors({ ...colors, border }, fill);
    assert.ok(contrastRatio(resolved.fill, resolved.track) >= 3, `${fill} on ${border}`);
  }
  assert.deepEqual(resolveCanvasBarColors({ border: "#111" }, "#111"), { fill: "#111", track: "#111" });
});

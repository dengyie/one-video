import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio, highlightInk, relativeLuminance } from "../shared/contrast.mjs";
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

test("field-journal text, annotation and series colors clear 4.5:1 on its opaque background stops", () => {
  const { colors, palette } = JSON.parse(readFileSync(join(ROOT, "styles", "field-journal.json"), "utf8"));
  for (const bg of [colors.bg, colors.bgAlt]) {
    for (const ink of [colors.text, colors.muted, colors.accent, colors.accent2, colors.highlight, ...palette]) {
      assert.ok(contrastRatio(ink, bg) >= 4.5, `${ink} on ${bg}`);
    }
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { combineMediaFilter, GRADE_PRESETS, gradeToMediaStyle, resolveGrade } from "../shared/grade.mjs";

test("scene fields override asset and project fields, including preset values", () => {
  assert.deepEqual(resolveGrade(
    { preset: "neutral", exposure: 0.2 },
    { preset: "archival-warm", saturation: -0.1, tint: -0.1 },
    { preset: "documentary-matte", contrast: 0, fade: 0.1 },
  ), { exposure: 0.2, contrast: 0, saturation: -0.08, temperature: 0.18, tint: -0.1, fade: 0.1 });
  assert.ok(Object.isFrozen(GRADE_PRESETS) && Object.values(GRADE_PRESETS).every(Object.isFrozen));
});

test("false and none stop grading at every scope even when other scopes opt in", () => {
  for (const off of [false, { preset: "none", exposure: 0.25 }]) {
    for (const index of [0, 1, 2]) {
      const layers = Array(3).fill({ preset: "neutral" });
      layers[index] = off;
      assert.equal(resolveGrade(...layers), null);
    }
  }
});

test("grades clamp to supported bounds and produce deterministic, composable filters", () => {
  assert.deepEqual(resolveGrade({ exposure: 1, contrast: -1, saturation: -2, temperature: -1, tint: 2, fade: 1 }),
    { exposure: 0.5, contrast: -0.4, saturation: -1, temperature: -0.5, tint: 0.3, fade: 0.35 });
  for (const grade of [undefined, {}, { exposure: 0, saturation: 0, temperature: 0, tint: 0, fade: 0 }]) {
    assert.deepEqual(gradeToMediaStyle(resolveGrade(grade)), {});
  }
  const { filter } = gradeToMediaStyle(resolveGrade({ exposure: 0.25, contrast: -0.25, saturation: -1 }));
  assert.equal(combineMediaFilter(filter, 2.5), "brightness(1.25) contrast(0.75) saturate(0) blur(2.5px)");
  assert.equal(combineMediaFilter(undefined, 2.5), "blur(2.5px)");
  assert.equal(combineMediaFilter(), undefined);
  const warm = gradeToMediaStyle(resolveGrade({ temperature: 0.2, fade: 0.1 }));
  assert.match(decodeURIComponent(warm.filter), /values="0.94500 0 0 0 0.02400 0 0.90000 0 0 0.02400 0 0 0.85500 0 0.02400 0 0 0 1 0"/);
  assert.deepEqual(warm, gradeToMediaStyle(resolveGrade({ fade: 0.1, temperature: 0.2 })));
  assert.notDeepEqual(warm, gradeToMediaStyle(resolveGrade({ temperature: -0.2, fade: 0.1 })));
});

test("only media renderers read a grade, so captions, charts, cards, watermark and FilmLook stay untinted", () => {
  const src = fileURLToPath(new URL("../template/src/", import.meta.url));
  const readers = readdirSync(src, { recursive: true })
    .filter((f) => /\.tsx$/.test(f) && /\bgrade\b/.test(readFileSync(join(src, f), "utf8")))
    .map((f) => f.split(sep).join("/"))
    .sort();
  assert.deepEqual(readers, ["components/Media.tsx", "engine/Visuals.tsx", "scenes/Footage.tsx", "scenes/Frame.tsx", "scenes/Promo.tsx", "scenes/Story.tsx"]);
  const visuals = readFileSync(join(src, "engine/Visuals.tsx"), "utf8");
  assert.deepEqual(visuals.match(/<\w+[^>]*\bgrade=/g)?.map((m) => m.match(/^<(\w+)/)[1]), ["MediaFill"]);
});

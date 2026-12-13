import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compileTimeline } from "../cli/lib/timeline/compile.mjs";
import { fillRecipe, ingestLottie, loadCatalog, loadRecipes } from "../cli/lib/library/catalog.mjs";
import { libraryCredit } from "../cli/lib/timeline/credits.mjs";
import { fitOverlays, layoutGate, rhythmGate, schemaGate, screenEvents, slideshowRiskGate } from "../cli/lib/review/gates.mjs";
import { slideshowRisk } from "../cli/lib/review/gates-slideshow.mjs";
import { hexLuminance, scrimForLuminance } from "../cli/lib/vision/subject.mjs";
import { ROOT } from "./helpers.mjs";

const line = (text, start, end) => ({ text, start, end });
const timingsOf = (entries) => ({ scenes: Object.fromEntries(entries.map(([id, duration, lines]) => [id, { duration, lines, file: `audio/${id}.wav` }])) });
const baseConfig = (extra = {}) => ({ title: "X2", aspect: "16:9", fps: 30, captions: { enabled: true, style: "line" }, ...extra });

test("X2 cue timing: scene-relative t/end, default at:0, default end, and explicit scrim:0 vs omitted", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-x2-timing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "public"), { recursive: true });
  writeFileSync(join(dir, "public/bright.png"), "stub");
  writeFileSync(join(dir, "public/bright.luma.json"), JSON.stringify({ w: 8, h: 8, frames: [Buffer.alloc(64, 245).toString("base64")] }));

  const assets = { items: [{ id: "bright", kind: "image", file: "bright.png", luma: "bright.luma.json", width: 64, height: 64, license: "public-domain" }] };
  const script = {
    title: "X2 timing",
    scenes: [
      { id: "lead", narration: "开场铺垫。" },
      { id: "main", narration: "这里出现关键数字，最后收尾。" },
    ],
  };
  const timings = timingsOf([
    ["lead", 3, [line("开场铺垫。", 0.2, 2.5)]],
    ["main", 6, [line("这里出现关键数字，最后收尾。", 0.5, 5.2)]],
  ]);
  const storyboard = {
    scenes: [
      { id: "lead", type: "title", props: { title: "Lead" } },
      {
        id: "main",
        type: "title",
        backdrop: { asset: "bright", dim: 0 },
        props: { title: "" },
        overlays: [
          { type: "lower-third", text: "来源：NASA" },
          { type: "word", text: "自动遮罩", at: "关键数字", duration: 2, y: 0.3 },
          { type: "word", text: "显式零遮罩", at: -1.5, duration: 10, y: 0.55, scrim: 0 },
        ],
      },
    ],
  };

  const res = compileTimeline({ config: baseConfig(), script, storyboard, timings, assets, root: dir });
  assert.deepEqual(res.errors, []);
  assert.equal(res.timeline.version, 1);
  assert.equal("effects" in res.timeline, false);

  const main = res.timeline.scenes[1];
  const [lt, autoScrim, zeroScrim] = main.overlays;
  assert.equal(lt.t, 0, "omitted at defaults to 0");
  assert.equal(lt.end, +(main.duration + 0.5).toFixed(3), "omitted duration defaults to scene duration + 0.5");
  assert.ok(autoScrim.t > 0 && autoScrim.t < main.duration, "phrase cue resolves to scene-relative seconds");
  assert.equal(autoScrim.end, +(autoScrim.t + 2).toFixed(3));
  assert.equal(zeroScrim.t, +(main.duration - 1.5).toFixed(3), "negative at resolves from scene tail");
  assert.equal(zeroScrim.end, +(main.duration + 0.5).toFixed(3), "explicit duration clamps at scene duration + 0.5");
  assert.ok(autoScrim.scrim > 0, `expected automatic scrim > 0 on bright backdrop, got ${autoScrim.scrim}`);
  assert.equal(zeroScrim.scrim, 0, "explicit scrim: 0 stays 0 and is not overwritten");
});

test("X2 word contrast: scrimForLuminance enforces WCAG 4.5:1 only when needed", () => {
  const white = hexLuminance("#ffffff");
  const dark = hexLuminance("#111111");
  assert.equal(scrimForLuminance(white, 0.05), 0, "white on dark already meets 4.5:1");
  assert.ok(scrimForLuminance(white, 0.85) > 0.5, "white on bright requires a protective scrim");
  assert.equal(scrimForLuminance(dark, 0.9), 0, "dark on bright already meets 4.5:1");
  assert.ok(scrimForLuminance(dark, 0.05) > 0.5, "dark on dark requires a protective scrim");
});

test("X2 anchor binding: valid on/place/offset, unknown authored anchor rejection, ShareScene total cue, and fallback", () => {
  const script = {
    title: "X2 anchors",
    scenes: [
      { id: "share", narration: "合计三百亿美元，甲占一半。" },
      { id: "bars", narration: "第一项和第二项对比。" },
      { id: "bad", narration: "错误锚点测试。" },
    ],
  };
  const timings = timingsOf([
    ["share", 5, [line("合计三百亿美元，甲占一半。", 0.3, 4.5)]],
    ["bars", 5, [line("第一项和第二项对比。", 0.3, 4.5)]],
    ["bad", 3, [line("错误锚点测试。", 0.2, 2.5)]],
  ]);
  const goodBoard = {
    scenes: [
      {
        id: "share",
        type: "share",
        cues: { sum: "合计", a: "甲" },
        props: {
          title: "占比",
          total: { label: "总计", cue: "sum" },
          segments: [{ label: "甲", value: 50, cue: "a" }, { label: "乙", value: 50 }],
        },
        overlays: [
          { type: "mark", shape: "circle", on: "sum", place: "center", offset: [12, -8], rect: [0.6, 0.2, 0.2, 0.1], at: 1 },
          { type: "arrow", on: "seg1", place: "top", offset: [0, -16], from: [0.3, 0.2], to: [0.6, 0.5], at: 1.5 },
        ],
      },
      {
        id: "bars",
        type: "bar-compare",
        cues: { first: "第一项", second: "第二项" },
        props: {
          title: "对比",
          items: [{ label: "第一项", value: 10, cue: "first" }, { label: "第二项", value: 20, cue: "second" }],
        },
        overlays: [
          { type: "callout", text: "高出一倍", on: "second", place: "right", offset: [16, 0], x: 0.72, y: 0.52, at: 2 },
        ],
      },
      { id: "bad", type: "title", props: { title: "End" } },
    ],
  };

  const ok = compileTimeline({ config: baseConfig(), script, storyboard: goodBoard, timings });
  assert.deepEqual(ok.errors, []);
  const [mark, arrow] = ok.timeline.scenes[0].overlays;
  assert.equal(mark.on, "sum");
  assert.equal(mark.place, "center");
  assert.deepEqual(mark.offset, [12, -8]);
  assert.deepEqual(mark.rect, [0.6, 0.2, 0.2, 0.1]);
  assert.equal(arrow.on, "seg1");
  assert.deepEqual(arrow.to, [0.6, 0.5]);

  // Unknown anchor on an anchorable scene and any anchor on a non-anchorable scene must fail compilation.
  const badBoard = {
    scenes: [
      goodBoard.scenes[0],
      {
        ...goodBoard.scenes[1],
        overlays: [{ type: "callout", text: "不存在", on: "nonexistent", at: 1 }],
      },
      {
        id: "bad",
        type: "title",
        props: { title: "End" },
        overlays: [{ type: "mark", on: "ring", at: 1 }],
      },
    ],
  };
  const bad = compileTimeline({ config: baseConfig(), script, storyboard: badBoard, timings });
  assert.equal(bad.errors.length, 2);
  assert.match(bad.errors[0], /on "nonexistent" is not an element of this bar-compare scene/);
  assert.match(bad.errors[1], /title scenes have no anchors/);

  // Renderer contracts: ShareScene binds totalRow.cue (yielding to any segment sharing that cue) and Overlay.tsx falls back on x/y/rect/arrow.to.
  const dataTsx = readFileSync(join(ROOT, "template/src/scenes/Data.tsx"), "utf8");
  assert.match(dataTsx, /data-anchor=\{\["total", totalRow\.cue && !segments\.some\(\(s\) => s\.cue === totalRow\.cue\) \? totalRow\.cue : ""\]\.filter\(Boolean\)\.join\(" "\)\}/);
  const overlayTsx = readFileSync(join(ROOT, "template/src/components/Overlay.tsx"), "utf8");
  assert.match(overlayTsx, /o\.x !== undefined \|\| o\.y !== undefined \|\| o\.rect \|\| \(o\.type === "arrow" && o\.to\)/);
});

test("X2 lower-third layout under bilingual captions (16:9) and narrow 9:16 aspect with default x/y", () => {
  const script = {
    title: "X2 lower-third",
    scenes: [{ id: "s1", narration: "这是阿波罗十一号月面档案照片。" }],
  };
  const timings = timingsOf([
    ["s1", 6, [line("这是阿波罗十一号月面档案照片。", 0.5, 5.5)]],
  ]);
  const storyboard = {
    scenes: [{
      id: "s1",
      type: "title",
      props: { title: "Archive" },
      // Deliberately omit x/y so lower-third uses its defaults (x: 0.06, y: 0.72).
      overlays: [{ type: "lower-third", text: "NASA 月面照片", subtitle: "档案编号 AS11-40-5877", at: 0.5 }],
    }],
  };

  // 1) 16:9 bilingual captions lift the lower-third clear of the taller bilingual plate.
  const bilingualConfig = baseConfig({
    captions: {
      enabled: true,
      style: "line",
      preset: "documentary-bar",
      bilingual: {
        sourceLanguage: "zh-CN",
        translationLanguage: "en",
        sourceBurnIn: true,
        translationBurnIn: true,
      },
    },
  });
  const biBoard = {
    scenes: [{
      ...storyboard.scenes[0],
      captionTranslations: { "16:9": [{ line: 1, source: "这是阿波罗十一号月面档案照片。", text: "This is an Apollo 11 lunar archive photograph." }] },
    }],
  };
  const bi = compileTimeline({ config: bilingualConfig, script, storyboard: biBoard, timings });
  assert.deepEqual(bi.errors, []);
  const biStrip = bi.timeline.scenes[0].overlays[0];
  assert.ok(biStrip.y < 0.72, `expected bilingual 16:9 lower-third to lift above 0.72, got ${biStrip.y}`);
  assert.deepEqual(layoutGate(bi.timeline, bilingualConfig).filter((i) => i.gate === "layout"), []);

  // 2) Narrow 9:16 aspect: layoutGate + fitOverlays must use lower-third's default x:0.06, y:0.72 (not 0.5, 0.5).
  const portraitConfig = baseConfig({ aspect: "9:16" });
  const port = compileTimeline({ config: portraitConfig, script, storyboard, timings });
  assert.deepEqual(port.errors, []);
  const beforeIssues = layoutGate(port.timeline, portraitConfig).filter((i) => i.gate === "layout");
  assert.ok(beforeIssues.some((i) => /sits in the caption band/.test(i.msg)), "default y:0.72 collides with 9:16 caption band");
  const moved = fitOverlays(port.timeline, portraitConfig);
  assert.ok(moved.length >= 1);
  const portStrip = port.timeline.scenes[0].overlays[0];
  assert.ok(portStrip.y < 0.72 && portStrip.y > 0.55, `expected accurate 9:16 refit y near ~0.64, got ${portStrip.y}`);
  assert.equal(portStrip.x, undefined, "in-bounds default x:0.06 should not be jumped to 0.5");
  assert.deepEqual(layoutGate(port.timeline, portraitConfig).filter((i) => i.gate === "layout"), []);
});

test("X2 source/credit strip preservation: slammed word overlay does not cut short lower-third strips", () => {
  const script = {
    title: "X2 source strip",
    scenes: [{ id: "s1", narration: "背景交代之后，重点词直接弹出。" }],
  };
  const timings = timingsOf([
    ["s1", 6, [line("背景交代之后，重点词直接弹出。", 0.3, 5.5)]],
  ]);
  const storyboard = {
    scenes: [{
      id: "s1",
      type: "title",
      props: { title: "Source" },
      overlays: [
        { type: "lower-third", text: "来源：NASA", subtitle: "AS11-40-5877", x: 0.06, y: 0.62, at: 0.5 },
        { type: "icon", icon: "sparkles", x: 0.8, y: 0.3, at: 0.5 },
        { type: "word", text: "重点", at: 3.0, y: 0.4 },
      ],
    }],
  };

  const res = compileTimeline({ config: baseConfig(), script, storyboard, timings });
  assert.deepEqual(res.errors, []);
  const [lt, icon, word] = res.timeline.scenes[0].overlays;
  assert.equal(lt.end, +(res.timeline.scenes[0].duration + 0.5).toFixed(3), "lower-third source strip must stay intact");
  assert.equal(icon.end, word.t, "decorative sticker still yields to slammed word");
});

test("X2 Lottie local references (timeline.lottie), license metadata, and CC BY credits", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ov-x2-lottie-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "public/anim"), { recursive: true });
  const localAnim = { v: "5.7.4", fr: 30, ip: 0, op: 30, w: 64, h: 64, layers: [] };
  writeFileSync(join(dir, "public/anim/custom.json"), JSON.stringify(localAnim));

  const catalog = loadCatalog();
  const ccByEntry = catalog.entries.find((e) => (e.kind ?? (/\.json$/i.test(e.path ?? "") ? "lottie" : "sfx")) === "lottie" && /CC BY/i.test(e.provenance?.license ?? ""));
  assert.ok(ccByEntry, "catalog should include at least one CC BY lottie entry");
  assert.ok(ccByEntry.provenance?.license && (ccByEntry.provenance?.author || ccByEntry.provenance?.source), "catalog lottie entry carries license & provenance metadata");
  const expectedCredit = libraryCredit(ccByEntry);
  assert.match(expectedCredit, /CC BY/i);

  const script = {
    title: "X2 lottie",
    scenes: [
      { id: "s1", narration: "展示本地与内置动效。" },
      { id: "src", narration: "资料来源。" },
    ],
  };
  const timings = timingsOf([
    ["s1", 4, [line("展示本地与内置动效。", 0.2, 3.5)]],
    ["src", 3, [line("资料来源。", 0.2, 2.5)]],
  ]);
  const storyboard = {
    scenes: [
      {
        id: "s1",
        type: "title",
        props: { title: "Lottie" },
        overlays: [
          { type: "lottie", src: ccByEntry.id, x: 0.25, y: 0.4, at: 0.5 },
          { type: "lottie", src: "anim/custom.json", x: 0.75, y: 0.4, at: 1.0 },
        ],
      },
      { id: "src", type: "sources", props: {} },
    ],
  };

  const res = compileTimeline({ config: baseConfig(), script, storyboard, timings, root: dir });
  assert.deepEqual(res.errors, []);
  assert.ok(res.timeline.lottie[ccByEntry.id], "catalog lottie compiled into timeline.lottie");
  assert.deepEqual(res.timeline.lottie["anim/custom.json"], localAnim, "local public/*.json compiled into timeline.lottie");
  const sourcesScene = res.timeline.scenes.find((s) => s.id === "src");
  assert.ok(sourcesScene.props.items.includes(expectedCredit), "CC BY lottie attribution flows to sources scene");

  // Remote URL lottie must be rejected (no external runtime fetch).
  const remoteRes = compileTimeline({
    config: baseConfig(),
    script: { title: "Remote", scenes: [{ id: "s1", narration: "远程测试。" }] },
    timings: timingsOf([["s1", 3, [line("远程测试。", 0.2, 2.5)]]]),
    storyboard: { scenes: [{ id: "s1", type: "title", props: { title: "Remote" }, overlays: [{ type: "lottie", src: "https://example.com/a.json", at: 0.5 }] }] },
    root: dir,
  });
  assert.ok(remoteRes.errors.some((e) => /unknown lottie/.test(e)));

  // Ingest rejects Lottie with embedded raster assets.
  const rasterFile = join(dir, "raster.json");
  writeFileSync(rasterFile, JSON.stringify({ ...localAnim, assets: [{ p: "img.png", u: "images/" }] }));
  assert.throws(() => ingestLottie(rasterFile, { id: "bad", category: "test", license: "MIT", source: "local" }), /embeds raster images/);
});

test("X2 documentary evidence chain (locate -> reveal -> verify-reveal -> verify) vs pure decoration", () => {
  const recipes = loadRecipes();
  const fill = (name, id, vars) => {
    const { missing, scenes } = fillRecipe(recipes.find((r) => r.name === name), { id, vars });
    assert.deepEqual(missing, []);
    assert.deepEqual(schemaGate("storyboard", { scenes }), []);
    return scenes[0];
  };
  const locate = fill("documentary-locate", "locate", {
    asset: "clip1", grade: "archival-clean", source: "NASA 档案影像", place: "休斯敦", date: "1969",
    claim: "mission-start", shows: "一九六九年休斯敦控制中心影像。",
  });
  const reveal = fill("documentary-reveal", "reveal", {
    asset: "photo1", grade: "archival-clean", detail_cue: "脚印", source: "NASA 月面照片", catalog: "档案编号 AS11-40-5877",
    claim: "surface-evidence", shows: "月面靴印档案细节。",
  });
  const verifyReveal = fill("documentary-verify-reveal", "verify-reveal", {
    title: "距离发射日多少天？", unit: "日历日",
    bars: JSON.stringify([{ label: "登月", value: 4, cue: "first" }, { label: "溅落", value: 8, cue: "second" }]),
    first_cue: "登月相差四天", second_cue: "溅落相差八天",
    first_claim: "landing-offset", first_shows: "登月相差四天。", second_claim: "return-offset", second_shows: "溅落相差八天。",
  });
  const verify = fill("documentary-verify", "verify", {
    question: "日期差还是飞行时长？", measure: "日期差", measure_basis: "从发射日算", measure_reading: "登月 +4 天 · 溅落 +8 天",
    measure_cue: "这是日历日期差", other: "精确航时", other_basis: "按时分秒计", other_reading: "本片不比较",
    caveat_cue: "不是精确航时", source: "数据来源：NASA", scope: "口径：日历日期差", claim: "landing-offset",
    shows: "登月为发射日后第四个日历日。", caveat_claim: "return-offset", caveat_shows: "溅落为第八个日历日，不是精确航时。",
  });

  const storyboard = { scenes: [locate, reveal, verifyReveal, { ...verify, enter: "cut" }] };
  assert.deepEqual(schemaGate("storyboard", storyboard), []);

  const assets = {
    items: [
      { id: "clip1", kind: "video", file: "clip1.mp4", duration: 6, width: 1920, height: 1080, license: "public-domain" },
      { id: "photo1", kind: "image", file: "photo1.jpg", width: 1920, height: 1080, license: "public-domain" },
    ],
  };
  const script = {
    title: "Evidence chain",
    scenes: [
      { id: "locate", narration: "一九六九年休斯敦控制中心留下的影像。" },
      { id: "reveal", narration: "放大看月面上的这枚脚印细节。" },
      { id: "verify-reveal", narration: "登月相差四天，溅落相差八天。" },
      { id: "verify", narration: "这是日历日期差，不是精确航时。" },
    ],
  };
  const timings = timingsOf([
    ["locate", 5, [line("一九六九年休斯敦控制中心留下的影像。", 0.3, 4.5)]],
    ["reveal", 5, [line("放大看月面上的这枚脚印细节。", 0.3, 4.5)]],
    ["verify-reveal", 6, [line("登月相差四天，溅落相差八天。", 0.4, 5.2)]],
    ["verify", 4.5, [line("这是日历日期差，不是精确航时。", 0.3, 4.0)]],
  ]);

  const res = compileTimeline({ config: baseConfig(), script, storyboard, timings, assets });
  assert.deepEqual(res.errors, []);
  assert.equal(res.timeline.version, 1);
  assert.deepEqual(rhythmGate(res.timeline, {}), []);
  assert.deepEqual(layoutGate(res.timeline, {}).filter((i) => i.gate === "layout"), []);
  const events = screenEvents(res.timeline);
  assert.ok(events.some((e) => e.scene === "reveal" && e.what === "shot" && !e.weak && e.t > res.timeline.scenes[1].start), "reveal pushes in on its cue");
  const cueScenes = events.filter((e) => e.what === "cue").map((e) => e.scene);
  assert.deepEqual(cueScenes, ["verify-reveal", "verify-reveal", "verify", "verify"]);

  const risk = slideshowRisk(storyboard, assets);
  assert.equal(risk.blocks, false);
  assert.equal(risk.scores.decorative_visuals, 0);
  assert.deepEqual(slideshowRiskGate(storyboard, assets), []);

  // Pure decorative overlays on static scenes must NOT count as narrative progression.
  const decorativeOnly = {
    scenes: [
      { id: "d1", type: "bullets", props: { items: ["一"] }, overlays: [{ type: "confetti", at: 1 }] },
      { id: "d2", type: "bullets", props: { items: ["二"] }, overlays: [{ type: "burst", at: 1 }] },
      { id: "d3", type: "bullets", props: { items: ["三"] }, overlays: [{ type: "flash", at: 1 }] },
      { id: "d4", type: "bullets", props: { items: ["四"] }, overlays: [{ type: "lottie", src: "check", at: 1 }] },
    ],
  };
  const decoRisk = slideshowRisk(decorativeOnly);
  assert.equal(decoRisk.scores.decorative_visuals, 5);
  assert.equal(decoRisk.scores.weak_motion, 5);
  assert.equal(decoRisk.scores.weak_shot_intent, 5);
  assert.equal(decoRisk.blocks, true);
});

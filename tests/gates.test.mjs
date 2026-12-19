import { test } from "node:test";
import { clearBilingualLowerThirds, hardCaptionBox, lowerThirdBox } from "../shared/safe-layout.mjs";
import assert from "node:assert/strict";
import { schemaGate, numbersGate, captionGate, storyboardGate, rateGate, assetsGate, budgetGate, timingsGate, normalizeLicense, summarize, questionGate, echoGate, layoutGate, fitOverlays, densityGate, drawnGate } from "../cli/lib/review/gates.mjs";
import { revealGate, rhythmGate, screenEvents, footageUpscaleGate } from "../cli/lib/review/gates.mjs";
import { checkNotes, checkTone, matchGates, meanLuma, mergePasses, median, noteKind, storyboardSpot, toneOf } from "../cli/lib/review/look-check.mjs";
import { compileTimeline } from "../cli/lib/timeline/index.mjs";
import { example } from "./helpers.mjs";
import { slideshowRisk, slideshowRiskGate } from "../cli/lib/review/gates-slideshow.mjs";
import { portraitMediaGate } from "../cli/lib/review/gates-layout.mjs";
import { portraitMapGate } from "../cli/lib/review/map-model.mjs";
import { speakable, zhFactText } from "../cli/lib/core/text.mjs";

const msgs = (issues, gate) => issues.filter((i) => !gate || i.gate === gate).map((i) => i.msg);

test("numbersGate recognizes exact localized dates and copy counts from upstream facts", () => {
  const research = { facts: [{
    id: "copies", source: { title: "软件销售年报" }, value: 28.66, unit: "million pcs.",
    claim: "累计销售为28.66million pcs.（2026-09-30）。",
  }] };
  const valid = { id: "sales", narration: "截至2026年9月30日，累计销售2866万份。", claims: ["copies"] };
  assert.deepEqual(numbersGate({ scenes: [valid] }, research, { upstream: true }), []);
  const invalid = { ...valid, narration: valid.narration.replace("2866万份", "2966万份") };
  assert.match(msgs(numbersGate({ scenes: [invalid] }, research, { upstream: true })).join(), /2966万/);
});

test("copy-count ranges localize both bounds before validating narration", () => {
  const claim = "累计销售为20–30 million pcs.。";
  const narration = zhFactText(claim);
  assert.equal(narration, "累计销售为2000万到3000万份。");
  for (const separator of ["–", "—", "~", " - "]) {
    assert.equal(speakable(zhFactText(`20${separator}30 million pcs.`)), "2000万到3000万份");
  }
  assert.equal(zhFactText("20.5 - 30.25 million pcs."), "2050万到3025万份");
  assert.equal(zhFactText("1,050–1,100.25 million pcs."), "105000万到110025万份");
  for (const separator of ["–", "~", "-", " to ", " TO ", "至", "到"]) {
    assert.equal(zhFactText(`1,000${separator}1,050 million pcs.`), "100000万到105000万份");
  }
  assert.equal(zhFactText("20.123–30 million pcs."), "20.123–30 million pcs.");
  assert.equal(zhFactText("Sales rose in 2024 to 30 million pcs."), "Sales rose in 2024 to 3000万份");
  const research = { facts: [{ id: "copies", source: { title: "软件销售年报" }, claim }] };
  const scene = { id: "sales", narration, claims: ["copies"] };
  assert.deepEqual(numbersGate({ scenes: [scene] }, research, { upstream: true }), []);
  assert.match(msgs(numbersGate({ scenes: [{ ...scene, narration: narration.replace("2000万", "2500万") }] }, research,
    { upstream: true })).join(), /2500万/);
});

test("portrait coverage identifies risky cover crops without changing landscape or contain coverage", () => {
  const timeline = { aspect: "9:16", width: 1080, height: 1920, scenes: [
    { id: "cover", type: "media", start: 2, duration: 3, props: { asset: "wide", portraitFit: "cover" } },
    { id: "contain", type: "media", start: 5, duration: 3, props: { asset: "wide" } },
    { id: "inset", type: "footage", start: 8, duration: 3, props: { asset: "wide", portraitBackdropBlur: 34 } },
  ] };
  const assets = { items: [{ id: "wide", width: 1600, height: 900 }] };
  const [warning, ...rest] = portraitMediaGate(timeline, assets);
  assert.deepEqual(rest, []);
  assert.match(warning.msg, /asset "wide": cover shows only 32% of the source area/);
  assert.deepEqual(warning.at, { scene: "cover", from: 2, to: 5, field: "props.asset" });
  assert.deepEqual(portraitMediaGate({ ...timeline, aspect: "16:9" }, assets), []);
});

test("portrait map reports a fully hidden evidence pin and its label, but not a pin visible after a camera move", () => {
  const scene = { id: "globe", type: "map", start: 2, duration: 3, durationInFrames: 90, cues: { evidence: 0.2 }, props: {
    mode: "globe", pins: [{ lon: 0, lat: 0, label: "起点", cue: "evidence" }, { lon: 180, lat: 0, label: "终点", cue: "evidence" }],
    views: [{ center: [0, 0], zoom: 1 }],
  } };
  const tl = { aspect: "9:16", width: 1080, height: 1920, fps: 30, scenes: [scene] };
  assert.deepEqual(portraitMapGate(tl, 1).map((i) => i.at.field), ["props.pins[1]", "props.pins[1].label"]);
  scene.props.views.push({ center: [180, 0], zoom: 1, at: 2 });
  assert.deepEqual(portraitMapGate(tl, 1), []);
});

test("slideshow risk blocks at the inclusive mean of 4, not on an isolated risky dimension", () => {
  const scenes = Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, type: "bullets", props: { items: ["text only"] }, cues: { unused: 2 }, shots: [{ zoom: 1 }, { at: 2, zoom: 1 }] }));
  assert.deepEqual(slideshowRisk({ scenes }), { scores: { repetition: 5, decorative_visuals: 0, weak_motion: 5, weak_shot_intent: 5, typography_overreliance: 5 }, mean: 4, blocks: true });
  assert.match(msgs(slideshowRiskGate({ scenes }), "slideshow_risk")[0], /4\.00\/5/);
  scenes[1] = { id: "s1", type: "tableau", props: { elements: [{ cue: "reveal" }] }, cues: { reveal: 2 } };
  assert.equal(slideshowRisk({ scenes }).blocks, false);
  assert.equal(slideshowRisk({ scenes: [] }).mean, 0);
});

test("slideshow risk separates decorative animation from shots and detects meaningful layout changes", () => {
  const scenes = [
    { type: "split", props: { layout: "stack" }, overlays: [{ type: "confetti", at: 2 }] },
    { type: "split", props: { layout: "side" }, shots: [{ zoom: 1 }, { at: 2, zoom: 1.4 }] },
  ];
  assert.deepEqual(slideshowRisk({ scenes }).scores, { repetition: 0, decorative_visuals: 2.5, weak_motion: 2.5, weak_shot_intent: 2.5, typography_overreliance: 0 });
});

test("slideshow evidence attributes repeated layouts and distinguishes compiled weak shots and unused cues", () => {
  const scenes = [
    { id: "a", type: "bullets", cues: { unused: 1 }, shots: "auto" },
    { id: "b", type: "bullets", overlays: [{ type: "confetti", at: 1 }] },
    { id: "c", type: "device" }, { id: "d", type: "device" },
  ];
  const result = slideshowRisk({ scenes }, null, { details: true, timeline: { fps: 30, scenes: [
    { ...scenes[0], start: 0, duration: 3, shots: [{ t: 0, zoom: 1 }, { t: 1, zoom: 1 }] },
  ] } });
  assert.deepEqual(result.dimensions.find((d) => d.id === "repetition").scenes, ["b"]);
  assert.deepEqual(result.dimensions.find((d) => d.id === "decorative_visuals").scenes, ["b"]);
  assert.deepEqual(result.compiled[0].events.filter((e) => e.frame === 30), [{ frame: 30, what: "shot", weak: true }]);
  assert.equal(result.compiled[0].storyboardWeakIntent, true);
});

test("footage upscale warnings account for the cover crop and the shot at rendered frames", () => {
  const scene = { id: "hook", type: "footage", props: { asset: "clip" }, start: 0, durationInFrames: 60,
    shots: [{ t: 0, zoom: 1 }, { t: 1, zoom: 1.2, cut: true }, { t: 2, zoom: 2, cut: true }] };
  const assets = { items: [{ id: "clip", kind: "video", width: 1920, height: 1080 }] };
  const timeline = { fps: 30, width: 1920, height: 1080, scenes: [scene] };
  assert.deepEqual(footageUpscaleGate(timeline, assets), []);
  const portrait = { ...timeline, width: 1080, height: 1920 };
  assert.deepEqual(footageUpscaleGate(portrait, assets), [{
    level: "warn", gate: "assets",
    msg: 'scene "hook" footage "clip": 1920×1080 source enlarged up to 2.13× by cover crop and shot zoom; use a higher-resolution or aspect-matched clip, or reduce the shot zoom',
    at: { scene: "hook", from: 1, to: 1.033 },
  }]);
  assert.deepEqual(footageUpscaleGate(portrait, { items: [{ id: "clip", kind: "video" }] }), []);
});

test("portrait footage with a blurred backdrop checks the sharp inset, not the cover copy", () => {
  const scene = { id: "hook", type: "footage", props: { asset: "clip", portraitBackdropBlur: 34 }, start: 0, durationInFrames: 1 };
  const assets = { items: [{ id: "clip", kind: "video", width: 1280, height: 720 }] };
  const portrait = { aspect: "9:16", fps: 30, width: 1080, height: 1920, scenes: [scene] };
  assert.deepEqual(footageUpscaleGate(portrait, assets), []);
  assert.match(footageUpscaleGate({ ...portrait, aspect: "16:9", width: 3840, height: 2160 }, assets)[0].msg, /3\.00× by cover crop/);
  assert.match(footageUpscaleGate(portrait, { items: [{ ...assets.items[0], width: 540 }] })[0].msg, /2\.00× by contain fit/);
});

test("the SpaceX example passes every pre-compose gate", () => {
  const ex = example();
  const issues = [
    ...schemaGate("project", ex.config), ...schemaGate("research", ex.research), ...schemaGate("script", ex.script), ...schemaGate("storyboard", ex.storyboard),
    ...numbersGate(ex.script, ex.research), ...captionGate(ex.script, ex.config), ...budgetGate(ex.script, ex.config),
    ...storyboardGate(ex.storyboard, ex.script, ex.config, null), ...rateGate(ex.script, ex.timings, ex.config),
  ];
  assert.deepEqual(summarize(issues).errors, []);
  assert.deepEqual(msgs(issues, "rate"), []);
});

test("numbersGate rejects unsourced numbers and dangling claim ids", () => {
  const research = { facts: [{ id: "a", claim: "收入约187亿美元", source: { title: "t" } }], allowNumbers: ["36年"] };
  const script = { scenes: [{ id: "s", narration: "收入约187亿美元，36年后增长到999亿。", claims: ["a", "zzz"] }] };
  const m = msgs(numbersGate(script, research));
  assert.ok(m.some((x) => /"999亿"/.test(x)));
  assert.ok(!m.some((x) => /187|36/.test(x)));
  assert.ok(m.some((x) => /claim "zzz"/.test(x)));
});

test("numbersGate requires a source on every fact", () => {
  assert.ok(msgs(numbersGate({ scenes: [] }, { facts: [{ id: "x", claim: "c" }] })).some((x) => /no source/.test(x)));
});

test("numbersGate accepts scope numbers only for upstream scenes bound to the fact", () => {
  const research = { facts: [{ id: "a", scope: "分母：满18岁的读者", source: { title: "t" } }] };
  const config = { upstream: { version: 1, projectId: "scope-fixture" } };
  const scene = { id: "s", narration: "统计口径是满18岁的读者。", claims: ["a"] };
  assert.deepEqual(numbersGate({ scenes: [scene] }, research, config), []);
  assert.match(msgs(numbersGate({ scenes: [scene] }, research)).join("\n"), /"18"/);
  assert.match(msgs(numbersGate({ scenes: [{ ...scene, claims: [] }] }, research, config)).join("\n"), /"18"/);
  assert.match(msgs(numbersGate({ scenes: [{ ...scene, narration: "下降18%。" }] }, research, config)).join("\n"), /"18%"/);
});

test("schemaGate validates storyboard props per scene type", () => {
  const sb = { scenes: [{ id: "a", type: "bar-race", props: { periods: "1990" } }] };
  assert.ok(schemaGate("storyboard", sb).length > 0);
});

test("storyboardGate: periodCues must reference defined cues", () => {
  const ex = example();
  const sb = structuredClone(ex.storyboard);
  sb.scenes.find((s) => s.id === "race").props.periodCues = ["y1990", "nope", null, "y2026"];
  assert.ok(msgs(storyboardGate(sb, ex.script, ex.config, null), "cues").some((x) => /"nope"/.test(x)));
});

test("storyboardGate: only the chosen sound direction cue counts as an audio-only use", () => {
  const script = { scenes: [{ id: "turn", beat: "turn" }] };
  const board = { scenes: [{ id: "turn", type: "chapter", duration: 3, cues: { turn: 1, reveal: 2, unused: 2.5 } }] };
  const unused = (config) => storyboardGate(board, script, config).filter((i) => i.gate === "cues")
    .map((i) => i.msg.match(/cue "([^"]+)"/)?.[1]);
  assert.deepEqual(unused({ soundDirection: true }), ["reveal", "unused"]);
  assert.deepEqual(unused({}), ["turn", "reveal", "unused"]);
});

test("storyboardGate: pointCues must reference defined cues", () => {
  const ex = example();
  const sb = structuredClone(ex.storyboard);
  sb.scenes.find((s) => s.type === "line-chart").props.pointCues = [null, "gone"];
  assert.ok(msgs(storyboardGate(sb, ex.script, ex.config, null), "cues").some((x) => /"gone"/.test(x)));
});

test("storyboardGate: a cue nothing names warns; one named after a props side gets it set", () => {
  const ex = example();
  const sb = structuredClone(ex.storyboard);
  const profit = sb.scenes.find((s) => s.id === "profit");
  delete profit.props.left.cue;
  profit.cues.spare = 2;
  profit.cues.said = "整个集团";
  profit.overlays = [{ type: "word", text: "≠", at: "整个集团" }];
  const m = storyboardGate(sb, ex.script, ex.config, null).filter((i) => i.gate === "cues");
  assert.deepEqual(m.map((i) => i.msg), [
    'scene "profit": cue "left" is not used by props, overlays, shots or sfx — nothing changes on screen there (set "cue": "left" on props.left)',
    'scene "profit": cue "spare" is not used by props, overlays, shots or sfx — nothing changes on screen there',
  ]);
  assert.deepEqual(m[0].fix, { scene: "profit", path: ["props", "left", "cue"], value: "left", add: true });
  assert.equal(m[1].fix, undefined);
});

test("rateGate flags speech outside the syllables/s band", () => {
  const timings = { scenes: { s: { lines: [{ text: "一二三四五六七八九十", start: 0, end: 0.5 }] } } };
  assert.ok(msgs(rateGate({ scenes: [{ id: "s" }] }, timings, {})).some((x) => /syllables\/s/.test(x)));
  // Too slow: names the slowest line and points at tts.tempo.
  const slow = { scenes: { s: { lines: [{ text: "一二三四五六", start: 0, end: 1.5 }, { text: "灯……还亮着", start: 2, end: 4.5 }] } } };
  const [m] = msgs(rateGate({ scenes: [{ id: "s" }] }, slow, {}));
  assert.match(m, /"灯……还亮着" 1\.6\/s/);
  assert.match(m, /tts\.tempo "auto"/);
  // Already on auto and still slow: the speaker itself is the problem.
  const [m2] = msgs(rateGate({ scenes: [{ id: "s" }] }, slow, { tts: { tempo: "auto" } }));
  assert.match(m2, /even after tts\.tempo "auto".*--audition/);
});

test("budgetGate errors when narration is far from targetSeconds", () => {
  const script = { scenes: [{ id: "s", narration: "很短。" }] };
  assert.equal(budgetGate(script, { targetSeconds: 120 })[0].level, "error");
  assert.deepEqual(budgetGate(script, {}), []);
  // Once the timeline compiles it is measured, not estimated: a slow voice the estimate missed shows.
  const long = budgetGate({ scenes: [{ id: "s", narration: "很短的一句话，大约十个字。" }] }, { targetSeconds: 45 }, { duration: 56.7 });
  assert.equal(long[0].level, "error");
  assert.match(long[0].msg, /runs 57s vs target 45s \(\+26%\)/);
  assert.deepEqual(budgetGate(script, { targetSeconds: 45 }, { duration: 47 }), []);
});

test("normalizeLicense is an allowlist", () => {
  assert.equal(normalizeLicense("PD (NASA)"), "pd");
  assert.equal(normalizeLicense("CC BY-SA 4.0"), "cc-by-sa");
  assert.equal(normalizeLicense("CC BY 2.0"), "cc-by");
  assert.equal(normalizeLicense("GODL-India"), null);
  assert.equal(normalizeLicense("CC BY-NC 4.0"), null);
  assert.equal(normalizeLicense("All rights reserved"), null);
});

test("schemaGate: assets accept the clipPick that fetch writes", () => {
  const item = (clipPick) => ({ items: [{ id: "f", kind: "video", url: "https://x/f.webm", license: "Public domain", clip: [3, 20], clipPick }] });
  assert.deepEqual(schemaGate("assets", item({ model: "m", at: 3, saw: "a street", reason: "r" })).filter((i) => i.level === "error"), []);
  assert.deepEqual(schemaGate("assets", item({ model: "m", at: null, reason: null, fits: false })).filter((i) => i.level === "error"), []);
  assert.ok(schemaGate("assets", item({ model: "m", at: 3, typo: 1 })).some((i) => i.level === "error"));
});

test("assetsGate: a film that fits nothing is flagged; two windows of one film are not the same media", () => {
  const film = { kind: "video", file: "assets/a.mp4", license: "PD", source: "https://archive.org/details/f", width: 1280, height: 720 };
  const issues = assetsGate({ items: [
    { ...film, id: "a", clip: [10, 20] },
    { ...film, id: "b", clip: [300, 20], query: "stock market", clipPick: { model: "m", at: null, reason: "all animation", fits: false } },
    { ...film, id: "c", clip: [10, 20] },
  ] });
  assert.deepEqual(issues.map((i) => i.msg.replace(/\(.*$/, "").trim()), [
    'asset "b": no frame of its film shows "stock market"',
    'assets "a" and "c" are the same source media',
  ]);
});

test("assetsGate: a soft asset is flagged only when the timeline shows it", () => {
  const items = [{ id: "low", file: "assets/low.webm", license: "PD", width: 640, height: 480 }, { id: "hd", file: "assets/hd.jpg", license: "PD", width: 1920, height: 1080 }];
  const soft = (used) => assetsGate({ items }, {}, used).filter((i) => /look soft/.test(i.msg)).length;
  assert.equal(soft(), 1);
  assert.equal(soft(new Set(["low", "hd"])), 1);
  assert.equal(soft(new Set(["hd"])), 0);
});

test("assetsGate requires attribution for CC BY and blocks unknown licenses", () => {
  const issues = assetsGate({ items: [
    { id: "a", file: "assets/a.jpg", license: "CC BY 4.0" },
    { id: "b", file: "assets/b.jpg", license: "Editorial use only" },
    { id: "c", license: "CC0", width: 640, height: 480 },
  ] });
  const m = msgs(issues);
  assert.ok(m.some((x) => /"a".*author and source/.test(x)));
  assert.ok(m.some((x) => /"b".*allowlist/.test(x)));
  assert.ok(m.some((x) => /"c" not fetched/.test(x)));
  assert.ok(m.some((x) => /"c" is 640x480/.test(x)));
});

test("assetsGate accepts only explicitly declared and sourced third-party assets in personal projects", () => {
  const asset = { id: "archive", kind: "image", file: "assets/archive.jpg",
    license: "third-party-personal-use", source: "https://example.com/archive" };
  const gate = (item, config) => assetsGate({ items: [item] }, config);
  const config = { usage: "personal" };
  assert.match(gate(asset)[0].msg, /not on the allowlist/);
  assert.deepEqual(gate(asset, config), []);
  for (const source of [undefined, "archive.html", "https://", "file:///archive.jpg"]) {
    assert.match(gate({ ...asset, source }, config)[0].msg, /needs an absolute HTTP\(S\) source URL/);
  }
  assert.match(gate({ ...asset, license: undefined }, config)[0].msg, /no license recorded/);
  assert.match(gate({ ...asset, license: "unknown" }, config)[0].msg, /not on the allowlist/);
});

test("assetsGate flags a still standing in for a failed clip, not as duplicate media", () => {
  const m = msgs(assetsGate({ items: [
    { id: "pad", file: "assets/pad.png", license: "generated", source: "generated" },
    { id: "liftoff", file: "assets/pad.png", kind: "image", license: "generated", source: "generated", fallback: { from: "pad", reason: "HTTP 429" } },
  ] }));
  assert.ok(m.some((x) => /"liftoff" is still "pad".*HTTP 429.*--only liftoff/.test(x)));
  assert.ok(!m.some((x) => /same source media/.test(x)));
});

test("numbersGate matches whole number tokens, not substrings of fact numbers", () => {
  const research = { facts: [
    { id: "y", claim: "2025年营收翻倍", source: { title: "t" } },
    { id: "v", claim: "估值约 1.85万亿美元，员工 1,000 人", source: { title: "t" } },
    { id: "p", claim: "募资", value: 85.7e9, unit: "USD", source: { title: "t" } },
  ] };
  const bad = (narration) => msgs(numbersGate({ scenes: [{ id: "s", narration }] }, research));
  assert.ok(bad("规模达到 25 万亿。").some((x) => /"25万亿"/.test(x)), "25万亿 is not sourced by 2025年");
  assert.ok(bad("增长 202%。").some((x) => /"202%"/.test(x)));
  assert.deepEqual(bad("2025年，估值约1.85万亿。"), []);
  assert.ok(bad("估值约1.8万亿。").some((x) => /"1.8万亿"/.test(x)));
  assert.ok(bad("估值约1.85亿。").some((x) => /"1.85亿"/.test(x)), "units must agree");
  assert.deepEqual(bad("员工1000人。"), [], "1,000 equals 1000");
  assert.deepEqual(bad("募资857亿美元。"), [], "magnitude matches a numeric fact value");
  assert.ok(bad("规模5万亿。").some((x) => /"5万亿"/.test(x)), "a single digit with a magnitude unit is a claim");
  assert.deepEqual(bad("3 个原因。"), []);
});

test("timingsGate flags narration changed since tts", () => {
  const ex = example();
  assert.deepEqual(timingsGate(ex.script, ex.timings, ex.config), []);
  const script = structuredClone(ex.script);
  const s = script.scenes.find((x) => x.narration);
  s.narration = s.narration.replace(/。/, "，而且现在改了。");
  assert.ok(msgs(timingsGate(script, ex.timings, ex.config)).some((x) => x.includes(`scene "${s.id}"`) && /run: onevideo tts/.test(x)));
  const voice = { ...ex.config, tts: { voice: "other" } };
  assert.ok(timingsGate(ex.script, ex.timings, voice).length > 0, "a voice change invalidates timings");
  const style = { ...ex.config, tts: { ...ex.config.tts, style: "另一种语气" } };
  assert.ok(timingsGate(ex.script, ex.timings, style).length > 0, "a style change invalidates timings");
  const split = { ...ex.config, captions: { ...ex.config.captions, maxChars: 10 } };
  assert.ok(timingsGate(ex.script, ex.timings, split).length > 0, "a new caption split re-aligns the lines");
});

test("questionGate lists narrated scenes that answer no audience question", () => {
  const script = { scenes: [{ id: "a", narration: "x", question: "为什么？" }, { id: "b", narration: "y" }, { id: "c", lines: ["z"], question: " " }, { id: "credits", beat: "credits" }] };
  const out = questionGate(script);
  assert.equal(out.length, 1);
  assert.equal(out[0].level, "warn");
  assert.match(out[0].msg, /: b, c —/);
  assert.deepEqual(questionGate(example().script), []);
});

test("echoGate flags on-screen text that repeats the narration verbatim", () => {
  const lines = [{ text: "撑起估值的是星链。" }, { text: "2025年收入约187亿美元，" }];
  const tl = { scenes: [
    { id: "a", type: "footage", lines, props: { title: { text: "撑起估值的是星链" } }, overlays: [{ type: "word", text: "$187亿" }] },
    { id: "b", type: "bullets", lines, props: { items: [{ label: "2025年收入约187亿美元" }] }, overlays: [] },
    { id: "q", type: "quote", lines, props: { text: "撑起估值的是星链。" } },
  ] };
  assert.deepEqual(echoGate(tl, {}).map((i) => i.msg.match(/^scene "(\w+)": on-screen "([^"]+)"/).slice(1)), [["a", "撑起估值的是星链"], ["b", "2025年收入约187亿美元"]]);
  assert.deepEqual(echoGate(tl, { gates: { echoMinChars: 20 } }), []);
});

test("the SpaceX examples' screens do not echo their narration", () => {
  const ex = example();
  const { timeline } = compileTimeline({ ...ex, assets: ex.fetchedAssets });
  assert.deepEqual(echoGate(timeline, ex.config), []);
});

test("numbersGate checks the spoken lines, not a stale narration", () => {
  const research = { facts: [{ id: "a", claim: "营收 300 亿", source: { title: "t" } }] };
  const script = { scenes: [{ id: "s", narration: "营收 300 亿", lines: ["营收 450 亿"] }] };
  assert.match(numbersGate(script, research).map((i) => i.msg).join("\n"), /"450亿"/);
});

test("fitOverlays moves overlays placed for 16:9 out of a 9:16 caption band and inside the frame", () => {
  const img = (x, y, size) => ({ type: "image", asset: "p", x, y, size, t: 0, end: 5 });
  const word = { type: "word", text: "后黄仁勋时代", x: 0.5, y: 0.78, t: 0, end: 5 };
  const tl = { width: 1080, height: 1920, captions: { enabled: true, style: "line", items: [{ scene: "a", text: "说话中", start: 1, end: 3 }] },
    scenes: [{ id: "a", type: "media", start: 0, duration: 6, shots: [{ t: 0, zoom: 1, x: 0.5, y: 0.5 }], overlays: [word, img(0.1, 0.74, 300), img(0.5, 0.3, 300)] }] };
  assert.ok(layoutGate(tl, {}).some((i) => i.level === "error"));
  const moved = fitOverlays(tl, {});
  assert.deepEqual(layoutGate(tl, {}).filter((i) => /caption band|off the frame/.test(i.msg)), []);
  assert.ok(tl.scenes[0].overlays[0].y < 0.78 && tl.scenes[0].overlays[1].x > 0.1);
  assert.deepEqual(tl.scenes[0].overlays[2], img(0.5, 0.3, 300), "a sticker already clear stays put");
  assert.deepEqual([...new Set(moved.map((m) => m.i))].sort(), [0, 1]);
  assert.deepEqual(fitOverlays(tl, {}), [], "nothing left to move");
});

test("layoutGate sizes lower-thirds and fitOverlays lifts portrait source strips clear of captions and each other", () => {
  const strip = (text, x, y, subtitle) => ({ type: "lower-third", text, ...(subtitle && { subtitle }), x, y, t: 0, end: 6 });
  const timeline = (width, height) => ({ width, height, aspect: height > width ? "9:16" : "16:9",
    captions: { enabled: true, style: "line", items: [{ scene: "dates", text: "这里比较的是日期，不是精确飞行时长。", start: 1, end: 4, y: 0.85 }] },
    scenes: [{ id: "dates", type: "bar-compare", start: 0, duration: 6, shots: [{ t: 0, zoom: 1, x: 0.5, y: 0.5 }],
      overlays: [strip("数据来源：NASA", 0.045, 0.72, "Apollo 11 任务记录"), strip("日期差 ≠ 精确航时", 0.64, 0.72)] }] });
  const wide = timeline(1920, 1080);
  assert.deepEqual(layoutGate(wide, {}), [], "16:9 strips above the caption stay clear");
  assert.deepEqual(fitOverlays(wide, {}), []);
  const tall = timeline(1080, 1920);
  tall.captions.items[0].y = undefined;
  const before = layoutGate(tall, {}).map((i) => i.msg).join("\n");
  assert.match(before, /overlay 0 \(lower-third "数据来源：NASA"\) sits in the caption band/);
  assert.match(before, /overlay 1 \(lower-third "日期差 ≠ 精确航时"\) runs off the frame/);
  fitOverlays(tall, {});
  assert.deepEqual(layoutGate(tall, {}).filter((i) => i.level !== "info"), []);
  const [a, b] = tall.scenes[0].overlays;
  assert.ok(a.y < 0.72 && b.y < 0.72 && b.x < 0.64);
  assert.ok(lowerThirdBox(b, 1080, 1920)[2] <= 0.98, "pulled inside the frame");
});

test("fitOverlays moves a stranded word down below an authored top-edge caption", () => {
  const word = { type: "word", text: "脚印", x: 0.5, y: 0.05, size: 60, t: 0, end: 3 };
  const timeline = { width: 1080, height: 1920,
    captions: { items: [{ scene: "a", text: "到了月面", start: 0, end: 3, y: 0.02 }] },
    scenes: [{ id: "a", type: "media", start: 0, duration: 3, overlays: [word] }],
  };
  assert.match(layoutGate(timeline, {})[0]?.msg, /move it down/);
  assert.deepEqual(fitOverlays(timeline, {}), [{ scene: "a", i: 0, set: { y: 0.09 } }]);
  assert.deepEqual(layoutGate(timeline, {}), []);
});

test("the layout gate checks the authored caption height instead of the default band", () => {
  const isCollision = (y, { text = "旁白", x = 0.5 } = {}) => layoutGate({
    width: 1080, height: 1920,
    captions: { enabled: true, items: [{ scene: "a", text, start: 0, end: 4, y: 0.36 }] },
    scenes: [{ id: "a", type: "media", start: 0, duration: 4,
      overlays: [{ type: "word", text: "脚印", x, y, size: 100, t: 0, end: 4 }] }],
  }, {}).some((i) => /caption band/.test(i.msg));
  assert.equal(isCollision(0.40), true);
  assert.equal(isCollision(0.44), false);
  assert.equal(isCollision(0.44, { text: "旁白".repeat(12) }), true);
  const compound = "worldwide-worldwide-worldwide-worldwide";
  assert.equal(isCollision(0.44, { text: compound, x: 0.15 }), true);
  assert.equal(isCollision(0.44, { text: compound.replaceAll("-", "‑") }), false);
  assert.equal(isCollision(0.40, { x: 0.25 }), false);
  assert.equal(isCollision(0.80), false);
});

test("aspect overlay refit shrinks words that cannot fit anywhere in a push-in", () => {
  const word = { type: "word", text: "星链 > 60%", y: 0.4, size: 170, t: 0, end: 4 };
  const tl = { width: 1080, height: 1920, captions: { enabled: false },
    scenes: [{ id: "a", type: "footage", start: 0, duration: 4, overlays: [word],
      shots: [{ t: 0, zoom: 1 }, { t: 1, zoom: 1.22, x: 0.5, y: 0.5 }] }] };
  assert.match(layoutGate(tl, {})[0].msg, /once the shot pushes in.*reduce its size/);
  assert.equal(fitOverlays(tl, {}).length, 1);
  assert.ok(word.size < 170);
  assert.equal(word.y, 0.4);
  assert.equal(word.x, undefined);
  assert.deepEqual(layoutGate(tl, {}), []);
});

test("aspect overlay refit places simultaneous oversized words one at a time", () => {
  const words = ["星链 > 60%", "收入 > 80%"].map((text, i) => ({
    type: "word", text, x: 0.5, y: 0.86 + 0.03 * i, size: 220, t: 0, end: 4,
  }));
  const tl = { width: 1080, height: 1920, captions: { enabled: true, items: [{ scene: "a", text: "旁白", start: 0, end: 4 }] },
    scenes: [{ id: "a", type: "footage", start: 0, duration: 4, overlays: words,
      shots: [{ t: 0, zoom: 1.15, x: 0.5, y: 0.5 }] }] };
  fitOverlays(tl, {});
  assert.notEqual(words[0].y, words[1].y);
  assert.deepEqual(layoutGate(tl, {}), []);
});

test("portrait device overlays check the reserved caption slot, not the ordinary portrait band", () => {
  const items = [{ scene: "device", text: "A chapter", start: 1, end: 3 }];
  const run = (y) => layoutGate({
    width: 1080, height: 1920, captions: { enabled: true, style: "line", items },
    scenes: [{ id: "device", type: "device", start: 0, duration: 4, overlays: [{ type: "icon", x: 0.5, y, size: 90, t: 0, end: 4 }] }],
  }, {}).filter((i) => /caption band/.test(i.msg));
  assert.deepEqual(run(0.75), []);
  assert.equal(run(0.90).length, 1);
});

test("preset collisions track the padded plate, top flip and authored/device precedence", () => {
  const run = (preset, y, item = {}, type = "media") => layoutGate({
    width: 1920, height: 1080,
    captions: { preset, enabled: true, style: "line", items: [{ scene: "a", text: "旁白", start: 0, end: 3, ...item }] },
    scenes: [{ id: "a", type, start: 0, duration: 3,
      overlays: [{ type: "word", text: "标签", x: 0.5, y, size: 16, t: 0, end: 3 }] }],
  }, {}).some((i) => /caption band/.test(i.msg));
  assert.equal(run("archive-strip", 0.873), true);
  assert.equal(run("clean-lower", 0.873), false);
  assert.equal(run("clean-lower", 0.873, { preset: "archive-strip" }), true);
  assert.equal(run("archive-strip", 0.873, { preset: "clean-lower" }), false);
  assert.equal(run("documentary-bar", 0.868), true);
  assert.equal(run("default", 0.868), false);
  assert.equal(run("archive-strip", 0.102, { top: true }), true);
  assert.equal(run(undefined, 0.102, { top: true }), false);
  assert.equal(run("archive-strip", 0.422, { y: 0.4, top: true }), true);
  assert.equal(run("archive-strip", 0.422, { y: 0.4, top: true }, "device"), false);
  assert.equal(run("archive-strip", 0.88, { y: 0.4, top: true }, "device"), true);
});

test("layoutGate sizes imported multiline plates to their text, including indentation", () => {
  const run = (x, y, text = "短字幕\n第二行") => layoutGate({
    width: 1920, height: 1080,
    captions: { items: [{ scene: "a", text, externalCue: 1, y: 0.7, start: 0, end: 3 }] },
    scenes: [{ id: "a", type: "media", start: 0, duration: 3,
      overlays: [{ type: "word", text: "标签", x, y, size: 16, t: 0, end: 3 }] }],
  }, {}).some((i) => /caption band/.test(i.msg));
  assert.equal(run(0.25, 0.79), false);
  assert.equal(run(0.5, 0.79), true);
  assert.equal(run(0.58, 0.79), false);
  assert.equal(run(0.58, 0.79, "短字幕\n                第二行"), true);
});

test("layoutGate does not add a phantom row to a narrow imported URL", () => {
  const run = (suffix) => layoutGate({
    width: 1920, height: 1080,
    captions: { items: [{ scene: "a", text: `https://example.com/${suffix}`, externalCue: 1, y: 0.7, start: 0, end: 3 }] },
    scenes: [{ id: "a", type: "media", start: 0, duration: 3,
      overlays: [{ type: "word", text: "标签", x: 0.5, y: 0.795, size: 16, t: 0, end: 3 }] }],
  }, {}).some((i) => /caption band/.test(i.msg));
  assert.equal(run("i".repeat(55)), false);
  assert.equal(run("a".repeat(55)), true);
});

test("layoutGate detects a source strip only reached by the additional smart caption row", () => {
  const timeline = { width: 1080, height: 1920, captions: {
    enabled: true, style: "line", preset: "documentary-bar",
    items: [{ scene: "s", text: "这是 Apollo 11 的 NASA 档案", start: 0, end: 3 }],
  }, scenes: [{ id: "s", type: "media", start: 0, duration: 3,
    overlays: [{ type: "lower-third", text: "来源", x: 0.4, y: 0.71, t: 0, end: 3 }],
  }] };
  assert.deepEqual(layoutGate(timeline, {}), []);
  timeline.captions.wrap = "smart";
  assert.match(layoutGate(timeline, {})[0]?.msg, /lower-third "来源"\) sits in the caption band/);
});

test("layoutGate does not reserve a device caption slot for a scene with captions disabled", () => {
  const timeline = {
    width: 1080, height: 1920, captions: { enabled: true, style: "line", items: [{ scene: "device", text: "A chapter", start: 1, end: 3 }] },
    scenes: [{ id: "device", type: "device", captions: false, start: 0, duration: 4, overlays: [{ type: "icon", x: 0.5, y: 0.90, size: 90, t: 0, end: 4 }] }],
  };
  assert.deepEqual(layoutGate(timeline, {}), []);
});

test("layoutGate: overlays over spoken captions, off-frame, tiny or stacked stickers, text pushed out by a shot", () => {
  const base = { width: 1920, height: 1080, captions: { enabled: true, style: "line", items: [{ scene: "a", text: "说话中", start: 1, end: 3 }] } };
  const scene = (over) => ({ id: "a", type: "media", start: 0, duration: 6, shots: [{ t: 0, zoom: 1, x: 0.5, y: 0.5 }], overlays: [], ...over });
  const run = (sc) => layoutGate({ ...base, scenes: [scene(sc)] }, {});
  const img = (x, y, size, t = 0, end = 5) => ({ type: "image", asset: "p", x, y, size, t, end });

  assert.deepEqual(run({ overlays: [img(0.8, 0.34, 320)] }), []);
  const band = run({ overlays: [img(0.5, 0.86, 300)] });
  assert.ok(band.some((i) => i.level === "error" && /caption band/.test(i.msg)));
  // The suggested height clears the band (300px sticker: half-height 0.14, band from 0.84) and a sticker above it.
  assert.match(band[0].msg, /move it up to y 0\.7 or to a side/);
  assert.match(run({ overlays: [img(0.5, 0.86, 300), img(0.5, 0.5, 300)] })[0].msg, /move it up to y 0\.22 /, "past the sticker in the way");
  // Shown only after the caption ends: no clash.
  assert.ok(!run({ overlays: [img(0.5, 0.86, 300, 3.5, 5)] }).some((i) => /caption band/.test(i.msg)));
  assert.ok(run({ overlays: [img(0.97, 0.3, 300)] }).some((i) => /off the frame at x 0\.97, y 0\.3 — move it to x 0\.9, y 0\.3$/.test(i.msg)));
  assert.match(run({ overlays: [img(0.97, 0.95, 300)] })[0].msg, /move it to x 0\.9, y 0\.84$/, "pulled in at the corner, beside the band");
  const low = run({ overlays: [img(0.5, 0.95, 300)] });
  assert.match(low.find((i) => /off the frame/.test(i.msg)).msg, /move it up to y 0\.7$/, "inside and above the band");
  assert.match(low.find((i) => /caption band/.test(i.msg)).msg, /move it up to y 0\.7 or to a side/);
  assert.ok(run({ overlays: [img(0.8, 0.3, 160)] }).some((i) => /thumbnail/.test(i.msg)));
  // Inside the frame, but cropped once the shot pushes in.
  assert.match(run({ overlays: [img(0.88, 0.3, 300)], shots: [{ t: 0, zoom: 1, x: 0.5, y: 0.5 }, { t: 2, zoom: 1.2, x: 0.5, y: 0.5 }] })[0].msg, /off the frame at x 0\.88, y 0\.3 once the shot pushes in — move it to x 0\.82, y 0\.3$/);
  assert.ok(run({ overlays: [img(0.4, 0.3, 300), img(0.45, 0.32, 300)] }).some((i) => /overlaps overlay 0/.test(i.msg)));
  // A keyword clear of the band at first, carried into it by a push-in partway through the line.
  const word = (y) => ({ type: "word", text: "≈48亿美元", x: 0.5, y, t: 0, end: 5 });
  const push = [{ t: 0, zoom: 1, x: 0.5, y: 0.5 }, { t: 2, zoom: 1.16, x: 0.5, y: 0.45, ease: 0.6 }];
  assert.deepEqual(run({ overlays: [word(0.74)] }), []);
  assert.ok(run({ overlays: [word(0.74)], shots: push }).some((i) => i.level === "error" && /word "≈48亿美元"\) sits in the caption band/.test(i.msg)));
  assert.deepEqual(run({ overlays: [word(0.6)], shots: push }), []);

  const left = run({ type: "kinetic", props: { align: "left" }, shots: [{ t: 0, zoom: 1.15, x: 0.5, y: 0.5 }] });
  assert.ok(left.some((i) => /left edge/.test(i.msg)));
  assert.deepEqual(run({ type: "kinetic", props: { align: "center" }, shots: [{ t: 0, zoom: 1.15, x: 0.5, y: 0.5 }] }), []);
  assert.ok(run({ type: "kinetic", props: {}, shots: [{ t: 0, zoom: 1.4, x: 0.5, y: 0.5 }] }).some((i) => /maxTextZoom/.test(i.msg)));
  // Cards and charts run to the frame's edges: a push past the gentle zoom crops them.
  assert.match(run({ type: "line-chart", shots: [{ t: 0, zoom: 1 }, { t: 2, zoom: 1.12, x: 0.44, y: 0.47 }] })[0].msg, /scene "a" \(line-chart\) shot at 2s pushes to zoom 1\.12; .*keep shots within 1\.1\)/);
  assert.deepEqual(run({ type: "stat-cards", shots: [{ t: 0, zoom: 1 }, { t: 2, zoom: 1.03 }] }), []);

  // A keyword parked on a map pin once the camera has flown in to it.
  const map = (y, extra = {}) => ({ type: "map", cues: { sg: 1 }, props: { views: [{ center: [105, 12], zoom: 2.2 }, { center: [103.8, 1.4], zoom: 9, cue: "sg" }], pins: [{ lon: 103.82, lat: 1.35, label: "总部", cue: "sg" }], ...extra }, overlays: [{ ...word(y), t: 2 }] });
  assert.ok(run(map(0.6)).some((i) => /covers the map pin/.test(i.msg)));
  assert.ok(run(map(0.45)).some((i) => /covers the map label "总部"/.test(i.msg)));
  assert.ok(!run(map(0.25)).some((i) => /covers the map/.test(i.msg)));
  // Lifted out of the caption band past a sticker, it skips the pin and its label too.
  const lifted = map(0.86);
  lifted.overlays.push({ ...img(0.5, 0.7, 240), t: 0, end: 5 });
  assert.match(run(lifted).find((i) => /caption band/.test(i.msg)).msg, /move it up to y 0\.4\d? or to a side/);
  // Every element it covers is named; a globe centres the view at mid-frame.
  assert.ok(run(map(0.5)).some((i) => /covers the map pin, label "总部"/.test(i.msg)));
  assert.ok(run(map(0.5, { mode: "globe" })).some((i) => /covers the map pin/.test(i.msg)));
  assert.ok(!run(map(0.62, { mode: "globe" })).some((i) => /covers the map/.test(i.msg)));
  // Country labels: centred on the country, or dropped under a pin that sits there.
  const us = (y, extra = {}) => ({ type: "map", cues: {}, props: { views: [{ center: [-98, 39], zoom: 3 }], highlight: [{ id: "840", label: "美国" }], ...extra }, overlays: [{ type: "word", text: "关税", x: 0.53, y, t: 2, end: 5 }] });
  assert.ok(run(us(0.4)).some((i) => /covers the map label "美国"/.test(i.msg)));
  assert.ok(!run(us(0.75)).some((i) => /covers the map/.test(i.msg)));
  const sg = (y) => map(y, { highlight: [{ id: "702", label: "新加坡", cue: "sg" }], pins: [{ lon: 103.82, lat: 1.35, cue: "sg" }] });
  assert.ok(run(sg(0.66)).some((i) => /covers the map label "新加坡"/.test(i.msg)));
});

test("densityGate: assets per minute, AI-generated ones counted, bare text scenes flagged", () => {
  const sc = (id, type, duration, extra = {}) => ({ id, type, duration, props: {}, overlays: [], ...extra });
  const tl = (scenes) => ({ duration: scenes.reduce((s, x) => s + x.duration, 0), scenes });
  const assets = { items: [{ id: "g", generate: { prompt: "x" } }, { id: "p1", license: "CC0" }] };
  const photos = (n) => Array.from({ length: n }, (_, i) => ({ type: "image", asset: `p${i}` }));

  const thin = densityGate(tl([sc("a", "media", 60, { props: { asset: "p1" }, overlays: [{ type: "image", asset: "g" }] })]), assets, {});
  assert.ok(thin.some((i) => i.level === "error" && /2 assets \(1 AI-generated\) in 60s/.test(i.msg)));
  assert.deepEqual(densityGate(tl([sc("a", "media", 60, { overlays: [...photos(7), { type: "image", asset: "g" }] })]), assets, {}), []);
  const mid = densityGate(tl([sc("a", "media", 60, { overlays: photos(5) })]), assets, {});
  assert.deepEqual(mid.map((i) => i.level), ["warn"]);
  assert.deepEqual(densityGate(tl([sc("a", "media", 60, { overlays: photos(8) })]), assets, {}), []);
  assert.deepEqual(densityGate(tl([sc("a", "media", 60)]), assets, { gates: { minAssetsPerMinute: 0, goodAssetsPerMinute: 0 } }), []);

  const bare = densityGate(tl([sc("a", "media", 50, { overlays: photos(8) }), sc("q", "quote", 8), sc("k", "kinetic", 4), sc("c", "bar-race", 9), sc("s", "sources", 9)]), assets, {});
  assert.deepEqual(msgs(bare, "density").filter((m) => /no photo/.test(m)).length, 1);
  assert.ok(bare.some((i) => /scene "q"/.test(i.msg)));
});

test("densityGate bypasses a compiled zero-asset cut only when drawn is enabled", () => {
  const id = "stats";
  const config = { drawn: true, music: { enabled: false } };
  const { timeline, errors } = compileTimeline({
    config,
    script: { scenes: [{ id }] },
    storyboard: { scenes: [{ id, type: "stat-cards", duration: 5, props: { cards: [{ label: "Samples", value: 10 }] } }] },
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(timeline.assets, {});
  assert.deepEqual(densityGate(timeline, null, config), []);
  assert.deepEqual(densityGate(timeline, null, { ...config, drawn: false }).map(({ level }) => level), ["error"]);
});

test("drawnGate holds a drawn project to code-drawn frames", () => {
  const drawn = { drawn: true };
  const board = { scenes: [
    { id: "k", type: "kinetic", background: "aurora", props: { lines: [{ text: "光" }] } },
    { id: "m", type: "media", props: { asset: "photo" } },
    { id: "c", type: "canvas", backdrop: { asset: "sky" }, props: { items: [{ id: "i", type: "image", asset: "logo-img" }] }, overlays: [{ type: "image", asset: "sticker" }] },
    { id: "d", type: "device", props: { screens: [{ id: "s", asset: "shot" }] } },
    { id: "b", type: "stat-cards", background: "media", props: { cards: [] } },
  ] };
  const out = drawnGate(board, { items: [{ id: "photo" }] }, drawn);
  const errs = out.filter((i) => i.level === "error").map((i) => i.msg);
  assert.ok(errs.some((m) => /scene "m" uses media .*props\.asset "photo"/.test(m)), errs.join("\n"));
  const c = errs.find((m) => /scene "c"/.test(m));
  for (const id of ["sky", "logo-img", "sticker"]) assert.ok(c.includes(`"${id}"`), c);
  assert.ok(errs.some((m) => /scene "d" uses media/.test(m)));
  assert.ok(errs.some((m) => /scene "b" has background "media"/.test(m)));
  assert.ok(!errs.some((m) => /scene "k"/.test(m)));
  assert.deepEqual(out.filter((i) => i.level === "warn").map((i) => i.gate), ["drawn"]);
  // Not a drawn project: the gate says nothing; a drawn one skips the asset-density gate.
  assert.deepEqual(drawnGate(board, { items: [{ id: "photo" }] }, {}), []);
  assert.deepEqual(drawnGate({ scenes: [board.scenes[0]] }, null, drawn), []);
  assert.deepEqual(densityGate({ duration: 60, scenes: [{ id: "k", type: "kinetic", duration: 60, props: {}, overlays: [] }] }, null, drawn), []);
});

// A hand-built timeline: scene a 0–10s with a cue at 3s, a weak drift at 5s and a real push at 6s;
// scene b 10–20s with only an overlay at 12s.
const lookTl = () => ({ duration: 20, scenes: [
  { id: "a", type: "media", start: 0, duration: 10, cues: { v: 3 }, props: { cue: "v" }, shots: [{ t: 0, zoom: 1 }, { t: 5, zoom: 1.02 }, { t: 6, zoom: 1.15 }], overlays: [] },
  { id: "b", type: "media", start: 10, duration: 10, cues: {}, shots: [{ t: 0, zoom: 1 }], overlays: [{ t: 2 }] },
] });

test("screenEvents: every on-screen change in timeline time, barely-moving shots marked weak", () => {
  const ev = screenEvents(lookTl());
  assert.deepEqual(ev.filter((e) => e.scene === "a").map((e) => [e.t, e.what, !!e.weak]),
    [[0, "scene", false], [0, "shot", false], [3, "cue", false], [5, "shot", true], [6, "shot", false]]);
  assert.deepEqual(ev.filter((e) => e.what === "overlay").map((e) => e.t), [12]);
  const rot = screenEvents({ scenes: [{ id: "r", start: 0, duration: 5, shots: [{ t: 0 }, { t: 2, rotate: 4 }] }] });
  assert.equal(rot.find((e) => e.t === 2).weak, undefined); // a turn of the frame is a change
  const race = { id: "r", type: "bar-race", start: 10, duration: 9, cues: { b: 6 }, props: { periods: ["1990", "2000", "2026"], periodCues: [null, null, "b"], series: [{ values: [1, 2, 3] }, { values: [2, 1, 3] }, { values: [3, 3, 1] }] } };
  assert.deepEqual(screenEvents({ scenes: [race] }).filter((e) => e.what === "prop").map((e) => +e.t.toFixed(2)), [11.15, 13.3, 16],
    "the bars' grow-in and each swap into the next period count");
});

test("rhythm does not mistake a title build and a timed overlay exit for a still hook", () => {
  const hook = { id: "hook", type: "title", start: 0, duration: 12.3, props: { title: "Hook" }, overlays: [{ type: "word", t: 5.64, end: 7.11 }, { type: "word", t: 7.11, end: 10.61 }] };
  const timeline = { duration: hook.duration, scenes: [hook] };
  assert.deepEqual(screenEvents(timeline).filter((e) => ["prop", "overlay-exit"].includes(e.what)).map((e) => e.t), [1.6, 7.11, 10.61]);
  assert.deepEqual(rhythmGate(timeline, {}), []);
  hook.overlays[1].end = hook.duration;
  assert.match(rhythmGate(timeline, {})[0].msg, /5\.2s with nothing new/);
});

test("revealGate suggests syncing a card note even when no rhythm gap exists", () => {
  const sc = { id: "card", type: "stat-cards", start: 0, duration: 4, cues: { raise: 0.4 }, props: { cards: [{ value: 100, cue: "raise", note: "史上最大 IPO" }] }, lines: [{ start: 2, end: 3.5, text: "是史上规模最大的IPO" }] };
  const tl = { duration: 4, scenes: [sc] };
  assert.deepEqual(rhythmGate(tl, {}), []);
  const [warning] = revealGate(tl);
  assert.equal(warning.gate, "reveal");
  assert.deepEqual(warning.fix, { scene: "card", path: ["cues"], set: { n1: "史上" }, add: true, with: [{ path: ["props", "cards", 0, "noteCue"], value: "n1" }] });
});

test("checkNotes: still/late notes the timeline contradicts are marked doubtful, others kept as they are", () => {
  const notes = [
    { t: 4, issue: "画面静止无变化", span: [2, 7] }, // cue 3, push 6: never more than 3s
    { t: 15, kind: "still", issue: "背景单调", span: [13, 19] }, // nothing after the 12s overlay
    { t: 2.5, issue: "数值到后面才出现" }, // cue at 3s, on its word
    { t: 16, kind: "late", issue: "标签没出现" }, // no reveal after 16s
    { t: 8, issue: "文字压住人脸" },
    { t: 9, scene: "a", issue: "画面无变化", span: [8, 12] }, // b's start and overlay are not a's
    { t: 4, issue: "0-7秒画面静止" }, // span read off the wording: 0→3 cue→6 push→7
    { t: 15, issue: "画面偏空" }, // composition, not stillness
  ];
  assert.equal(checkNotes(lookTl(), notes), 3);
  assert.deepEqual(notes.map((n) => n.check?.doubtful), [true, false, true, false, undefined, false, true, undefined]);
  assert.match(notes[0].check.why, /3\.0s cue, 6\.0s shot/);
  assert.doesNotMatch(notes[0].check.why, /5\.0s/); // the weak drift does not count
  assert.match(notes[2].check.why, /cue reveals at 3\.0s/);
  assert.equal(noteKind({ issue: "x", kind: "late" }), "late");
  assert.equal(noteKind({ issue: "时间轴约5秒无新元素" }), "still");
  assert.equal(checkNotes(null, notes), 0);
});

test("mergePasses: median score, a point several models raise counts once with how many saw it", () => {
  const n = (t, scene, issue, severity = "medium") => ({ t, scene, issue, severity });
  const { score, notes } = mergePasses([
    { score: 6, notes: [n(10, "a", "画面静止"), n(30, "b", "文字太小")] },
    { score: 8, notes: [n(11.5, "a", "无变化", "high"), n(40, "b", "裁切不当")] },
    { score: 7, notes: [n(11, "b", "画面静止")] }, // other scene: not the same point
  ], { near: 2 });
  assert.equal(score, 7);
  assert.deepEqual(notes.map((x) => [x.t, x.scene, x.seen, x.severity]), [[10, "a", 2, "high"], [11, "b", 1, "medium"], [30, "b", 1, "medium"], [40, "b", 1, "medium"]]);
  assert.equal(notes[0].issue, "无变化"); // the most severe wording, at the first pass's time
  assert.equal(median([3, null, 9, 4, 1]), 3.5);
  assert.equal(mergePasses([{ score: null, notes: [] }]).score, null);
});

test("checkTone: dark/bright claims held against the video's median, jumps against the frame before the cut", () => {
  assert.equal(toneOf({ issue: "切入明亮背景，与暗色前段反差突兀" }), "jump");
  assert.equal(toneOf({ issue: "画面偏暗看不清" }), "dark");
  assert.equal(toneOf({ issue: "背景过曝" }), "bright");
  assert.equal(toneOf({ issue: "文字太小" }), null);
  assert.equal(checkTone("dark", { luma: 0.2, median: 0.18 }).doubtful, true);
  assert.equal(checkTone("dark", { luma: 0.08, median: 0.18 }).doubtful, false);
  assert.equal(checkTone("bright", { luma: 0.19, median: 0.18 }).doubtful, true);
  assert.equal(checkTone("bright", { luma: 0.4, median: 0.18 }).doubtful, false);
  assert.match(checkTone("jump", { luma: 0.22, median: 0.2, before: 0.18 }).why, /18% → 22% across the cut: no real jump/);
  assert.equal(checkTone("jump", { luma: 0.4, median: 0.2, before: 0.1 }).doubtful, false);
  assert.equal(checkTone("jump", { luma: 0.4, median: 0.2 }), null); // nothing before the first scene
  assert.equal(checkTone("dark", { luma: NaN, median: 0.2 }), null);
  assert.ok(Math.abs(meanLuma(Buffer.from([255, 255, 255, 0, 0, 0])) - 0.5) < 1e-9);
});

test("matchGates: a note a timeline gate also flags, in its scene and stretch, is confirmed", () => {
  const issues = rhythmGate(lookTl(), {});
  assert.deepEqual(issues[0].at, { scene: "b", from: 12, to: 20 });
  const notes = [
    { t: 15, scene: "b", issue: "画面长时间静止" },
    { t: 15, scene: "b", issue: "贴纸偏小" },
    { t: 15, scene: "a", issue: "画面静止" },
    { t: 8, scene: "b", issue: "画面静止" },
    { t: 15, scene: "b", issue: "画面静止", check: { doubtful: true } },
  ];
  const small = { level: "warn", gate: "layout", msg: "small", at: { scene: "b", from: 14, to: 16 } };
  assert.equal(matchGates(notes, [...issues, { level: "warn", gate: "layout", msg: "unplaced" }, small]), 2);
  assert.match(notes[0].gate.msg, /^8\.0s with nothing new on screen from 12\.0s/);
  assert.deepEqual(notes[1].gate, { gate: "layout", msg: "small" }, "placement notes meet layout, not rhythm");
  assert.equal(notes[2].gate, undefined);
  assert.equal(notes[3].gate, undefined);
  assert.equal(notes[4].gate, undefined, "the timeline already contradicts it");
  const opening = { level: "warn", gate: "opening", msg: "o", at: { scene: "a", from: 0, to: 4 } };
  const early = [{ t: 1, scene: "a", issue: "字幕位置不统一" }, { t: 3, scene: "a", issue: "开场画面无新变化" }];
  assert.equal(matchGates(early, [opening]), 1);
  assert.equal(early[1].gate.gate, "opening", "only a stall or late reveal meets the opening gate");
});

test("rhythmGate: editorial continuity warns only on a disruptive presentation and fixes its owner", () => {
  const tl = lookTl();
  const [prev, next] = tl.scenes;
  Object.assign(next, { transitionIntent: "same-space", enter: "wipe", transitionIn: { type: "wipe" } });
  const continuity = () => rhythmGate(tl, {}).find((i) => i.msg.includes("continues one space"));
  assert.deepEqual(continuity().fix, { scene: next.id, path: ["enter"], value: "fade" });
  next.transitionIn.type = "fade";
  assert.equal(continuity(), undefined);
  Object.assign(prev, { type: "canvas", props: {} });
  Object.assign(next, { type: "canvas", props: { inherit: true }, enter: null, transitionIntent: "time-jump", transitionIn: { type: "dip", intent: "time-jump" } });
  assert.deepEqual(continuity().fix, { scene: next.id, path: ["transitionIntent"], value: "same-space" });
});

test("rhythmGate: editorial continuity keeps the winning transition's authored options", () => {
  const tl = lookTl();
  const [prev, next] = tl.scenes;
  prev.exit = { type: "wipe", duration: 0.6, direction: "up", sfx: false };
  Object.assign(next, {
    transitionIntent: "same-space",
    enter: { type: "wipe", duration: 0.8, easing: "linear", sfx: null },
    transitionIn: { type: "wipe" },
  });
  const fix = () => rhythmGate(tl, {}).find((i) => i.msg.includes("continues one space")).fix;
  assert.deepEqual(fix(), { scene: next.id, path: ["enter"], value: { ...next.enter, type: "fade" } });
  assert.equal(next.enter.type, "wipe");
  next.enter = null;
  assert.deepEqual(fix(), { scene: prev.id, path: ["exit"], value: { ...prev.exit, type: "fade" } });
  assert.equal(prev.exit.type, "wipe");
});

test("rhythmGate: a still stretch names the narration line to cue a reveal on", () => {
  const tl = lookTl();
  tl.scenes[1].lines = [{ text: "开场", start: 0.5 }, { text: "“英伟达”市值，跌了三成", start: 5.5 }, { text: "最后", start: 9.5 }];
  const [gap] = rhythmGate(tl, {});
  assert.match(gap.msg, /cue a reveal on "英伟达" \(15\.5s\)/);
  assert.deepEqual(gap.at, { scene: "b", from: 12, to: 20, field: "cues" });
  tl.scenes[1].lines = [{ text: "英伟达市值很高", start: 0.5 }, { text: "英伟达市值", start: 5.5 }, { text: "跌了三成", start: 7 }];
  assert.match(rhythmGate(tl, {})[0].msg, /"跌了三成" \(17\.0s\)/, "a phrase an earlier line says would cue there");
  tl.scenes[1].lines = [{ text: "最后", start: 9.5 }];
  assert.match(rhythmGate(tl, {})[0].msg, /— add a cue, shot or overlay/, "no line inside the stretch: no phrase");
});

test("rhythmGate: a cue just after a still stretch whose line starts in it moves to the line's opening", () => {
  const tl = lookTl();
  Object.assign(tl.scenes[1], { cues: { l: 8.3 }, props: { cue: "l" }, lines: [{ text: "开场", start: 0.5, end: 2 }, { text: "11月8日，他发公开信", start: 6.2, end: 9.6 }] });
  const [gap] = rhythmGate(tl, {});
  assert.match(gap.msg, /— move cue "l" to "11月8日" \(16\.0s\), where its line starts/);
  assert.deepEqual([gap.at.field, gap.fix], ["cues", { scene: "b", path: ["cues", "l"], value: "11月8日" }]);
  tl.scenes[1].lines[1].start = 7.6;
  assert.doesNotMatch(rhythmGate(tl, {})[0].msg, /move cue/, "moved, it would still leave too long a stretch");
  tl.scenes[1].lines[1] = { text: "11月8日，他发公开信", start: 6.2, end: 7.5 };
  assert.doesNotMatch(rhythmGate(tl, {})[0].msg, /move cue/, "a cue that fires after its line ended is on later words: left alone");
  tl.scenes[1].props = {};
  assert.doesNotMatch(rhythmGate(tl, {})[0].msg, /move cue/, "a cue nothing uses is no reveal");
});

test("rhythmGate: a written shot in a still stretch that barely moves is pushed further, its hold with it", () => {
  const tl = lookTl();
  Object.assign(tl.scenes[1], { type: "unit-grid", shots: [{ t: 0, zoom: 1, k: 0 }, { t: 6, zoom: 1.04, k: 1 }, { t: 8, zoom: 1.04, k: 2 }] });
  const [gap] = rhythmGate(tl, {});
  assert.match(gap.msg, /— the shot at 16\.0s barely moves — push it to zoom 1\.06 \(from 1\.04\)/);
  assert.deepEqual([gap.at.field, gap.fix], ["shots", { scene: "b", path: ["shots", 1, "zoom"], value: 1.06, add: true, with: [{ path: ["shots", 2, "zoom"], value: 1.06 }] }]);
  tl.scenes[1].shots[1].t = 3;
  assert.doesNotMatch(rhythmGate(tl, {})[0].msg, /barely moves/, "pushed, it would still leave too long a stretch");
  tl.scenes[1].shots = [{ t: 0, zoom: 1 }, { t: 6, zoom: 1.04 }];
  assert.doesNotMatch(rhythmGate(tl, {})[0].msg, /barely moves/, "a shot the compiler made is not the storyboard's to change");
});

test("rhythmGate: a scene with no shot track is offered the auto one", () => {
  const tl = lookTl();
  delete tl.scenes[1].shots;
  const [gap] = rhythmGate(tl, {});
  assert.match(gap.msg, /— add "shots": "auto", or a cue or overlay/);
  assert.deepEqual(gap.at, { scene: "b", from: 12, to: 20, field: "shots" });
  assert.deepEqual(gap.fix, { scene: "b", path: ["shots"], value: "auto", add: true });
  tl.scenes[1].type = "device";
  assert.equal(rhythmGate(tl, {})[0].fix, undefined, "a device keeps its own camera");
  tl.scenes[1].type = "line-chart";
  assert.equal(rhythmGate(tl, {})[0].fix, undefined, "a chart is revealed with cues, not pushed into");
});

test("storyboardSpot: the line of the scene's field to change, else of the scene", () => {
  const text = JSON.stringify({ scenes: [
    { id: "a", type: "title", overlays: [{ type: "word", text: "x" }] },
    { id: "b", type: "device", props: { steps: [{ tap: [0.5, 0.5] }] }, cues: { k: "x" }, overlays: [{ type: "image", asset: "y" }] },
  ] }, null, 2);
  const line = (re) => text.split("\n").findIndex((l) => re.test(l)) + 1;
  const bId = line(/"id": "b"/);
  assert.equal(storyboardSpot(text, "b", "overlays[0]"), text.split("\n").findIndex((l, i) => i >= bId && /"overlays"/.test(l)) + 1, "not scene a's overlays");
  assert.equal(storyboardSpot(text, "b", "props.steps"), line(/"steps"/));
  assert.equal(storyboardSpot(text, "a", "shots"), line(/"id": "a"/), "auto shots: the scene itself");
  assert.equal(storyboardSpot(text, "a", "cues"), line(/"id": "a"/), "b's cues are not a's");
  assert.equal(storyboardSpot(text, "zz", "cues"), null);
});

test("storyboardGate: one world continued (inherit) is not a variety repeat", () => {
  const ids = ["a", "b", "c", "d"];
  const script = { scenes: ids.map((id) => ({ id, narration: "一句话。" })) };
  const sb = (inherit) => ({ scenes: ids.map((id, i) => ({ id, type: "tableau", props: { elements: [], ...(i && inherit ? { inherit: true } : {}) } })) });
  const variety = (s) => storyboardGate(s, script, {}, null).filter((x) => x.gate === "variety");
  assert.equal(variety(sb(false)).length, 1);
  assert.deepEqual(variety(sb(true)), []);
});

test("16:9 lower-thirds clear the taller bilingual plate under a push-in; single-language stays put", () => {
  const strip = { type: "lower-third", text: "NASA 月面照片", subtitle: "档案编号 AS11-40-5877", x: 0.13, y: 0.68, t: 0.5, end: 9 };
  const timeline = (bilingual) => ({ width: 1920, height: 1080, aspect: "16:9",
    captions: { enabled: true, style: "line", preset: "documentary-bar", ...(bilingual && { bilingual: { sourceBurnIn: true, translationBurnIn: true } }),
      items: [{ scene: "a", text: "这是阿波罗11号留下的靴印。", start: 1, end: 8, y: 0.85, ...(bilingual && { translation: { rows: ["This is the bootprint Apollo 11 left behind."] } }) }] },
    scenes: [{ id: "a", type: "media", start: 0, duration: 8.5, captions: true, overlays: [{ ...strip }],
      shots: [{ t: 0, zoom: 1, x: 0.5, y: 0.5 }, { t: 4, zoom: 1.12, x: 0.5, y: 0.5 }, { t: 7.5, zoom: 1.2, x: 0.5, y: 0.5 }] }] });
  const plates = (tl) => tl.captions.items.filter((c) => c.translation?.rows).map((c) => ({ ...c, box: hardCaptionBox(c, tl.width, tl.height, tl.height >= tl.width * 1.5, "documentary-bar") }));
  const single = timeline(false);
  assert.deepEqual(clearBilingualLowerThirds(single.scenes, plates(single), 1920, 1080), []);
  assert.deepEqual(single.scenes[0].overlays[0], strip);
  const both = timeline(true);
  assert.match(layoutGate(both, {}).map((i) => i.msg).join("\n"), /lower-third "NASA 月面照片"\) sits in the caption band/);
  const moved = clearBilingualLowerThirds(both.scenes, plates(both), 1920, 1080);
  assert.equal(moved.length, 1);
  assert.ok(both.scenes[0].overlays[0].y < 0.68 && both.scenes[0].overlays[0].y >= 0.6);
  assert.deepEqual(layoutGate(both, {}).filter((i) => i.gate === "layout"), []);
  assert.deepEqual(clearBilingualLowerThirds(both.scenes, plates(both), 1920, 1080), [], "nothing left to move");
  const tall = { ...timeline(true), width: 1080, height: 1920 };
  assert.deepEqual(clearBilingualLowerThirds(tall.scenes, plates(tall), 1080, 1920), [], "9:16 keeps its own refit");
  const stacked = timeline(true);
  stacked.scenes[0].overlays.push({ ...strip, text: "第二条", y: 0.58 });
  assert.deepEqual(clearBilingualLowerThirds(stacked.scenes, plates(stacked), 1920, 1080), [], "never lifted onto another strip");
  assert.equal(stacked.scenes[0].overlays[0].y, 0.68);
});

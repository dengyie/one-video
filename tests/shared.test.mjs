import { test } from "node:test";
import assert from "node:assert/strict";
import { captionAt, captionPageAt, captionSpokenCount, captionWindows } from "../shared/caption-timing.mjs";
import { closingFade } from "../shared/transition.mjs";
import { musicVolumeProps } from "../shared/music-envelope.mjs";
import { rightShotInset } from "../shared/camera.mjs";
import { focusRegionInMedia, mediaFitForAspect, placePortraitChartLabels, portraitBottomInset, portraitChartLayout, portraitChartNoteBounds, portraitChartNoteY, portraitChartText, portraitChartTicks, portraitChartTipLabel, portraitFocusImage, portraitFocusZoom, projectFocusRegion, stackPortraitChartNote } from "../shared/portrait.mjs";
import { captionAnchor, portraitFocusLabelBottom } from "../shared/safe-layout.mjs";
import {
  area, cameraMoving, captionBand, clampView, clearOf, cueOr, easeOut, inFrame, labelWidth, LABEL_H, mapViewAt,
  meets, overlap, paceOf, placePinLabels, revealAt, seenBox, seenSpan, textEms, viewAt, visibleOnGlobe, WIDE,
} from "../shared/index.mjs";

test("portrait media defaults to contain and honours explicit authoring without changing landscape", () => {
  assert.equal(mediaFitForAspect("16:9"), undefined);
  assert.equal(mediaFitForAspect("9:16"), "contain");
  assert.equal(mediaFitForAspect("9:16", "cover", "contain"), "contain");
  assert.equal(mediaFitForAspect("9:16", "contain", "cover"), "cover");
  assert.equal(mediaFitForAspect("16:9", "contain", "cover"), "contain");
});

test("portrait focus keeps the newly highlighted edge region inside during the handoff", () => {
  const region = { x: 0.85, y: 0.2, w: 0.15, h: 0.25 };
  const project = (r) => projectFocusRegion(portraitFocusImage(1080, 1300, 16 / 9, 0.58, 0.5, 2.5, r), region);
  const old = project();
  assert.ok(old.x + old.w > 1080);
  const box = project(region);
  assert.ok(box.x >= 0 && box.x + box.w <= 1080 + 1e-9);
});
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("portrait line chart uses the wrapped legend instead of squeezing a long note below the label size", () => {
  const layout = portraitChartLayout(952, 1300, 1, undefined, ["10"], true);
  const place = (text) => placePortraitChartLabels([{ text, x: 770, y: 250, size: 24, note: true }], layout, 1, 4, 870, [], undefined);
  assert.equal(place("证".repeat(40)), null);
  assert.equal(place("证".repeat(30))[0].fontSize, 24);
});

test("portrait line charts reserve title and axis space, keep edge labels inside, and thin overlapping ticks", () => {
  const width = 952, height = 1350;
  const layout = portraitChartLayout(width, height, 1, "月".repeat(30), ["100", "100,000,000"], true);
  assert.equal(layout.titleHeight, 128);
  assert.equal(layout.svgHeight + layout.titleHeight, height);
  assert.equal(layout.left + layout.plotWidth + 24, width);
  assert.equal(layout.top + layout.plotHeight + 76, layout.svgHeight);
  assert.ok(layout.left > portraitChartLayout(width, height, 1, undefined, ["100"], false).left);
  const range = [4, width - 4];
  const candidates = [0, 60, 440, width].map((plotX) => ({ label: "2024-12-31", plotX }));
  const [first, middle, last] = portraitChartTicks(candidates, 24, ...range, 12);
  assert.deepEqual([first.plotX, middle.plotX, last.plotX], [0, 440, width]);
  near(first.left, range[0]);
  near(last.left + last.width, range[1]);
  const note = portraitChartText("地面站".repeat(40), width, 24, ...range);
  assert.ok(note.fontSize < 24);
  near(note.left + note.width, range[1]);
});

test("portrait line chart ticks keep the plot endpoints even when label edges reverse or collide", () => {
  const date = (label, plotX) => ({ label, plotX });
  const first = date("2024-01", 0), penultimate = date("2024-12", 922), last = date("2024-12-31", 928);
  const ticks = portraitChartTicks([penultimate, last, first], 24, 4, 948, 12);
  assert.deepEqual(ticks.map((tick) => tick.label), [first.label, last.label]);
  const [a, b] = portraitChartTicks([date(first.label, 0), date(last.label, 80)], 24, 4, 96, 12);
  assert.deepEqual([a.label, b.label], [first.label, last.label]);
  near(a.left + a.width + 12, b.left);
  near(b.left + b.width, 96);
});

test("portrait line chart tip values yield to annotations on the same point", () => {
  const tip = ["845", 928, 48, 4, 948];
  assert.equal(portraitChartTipLabel(...tip, true), null);
  assert.deepEqual(portraitChartTipLabel(...tip, false), portraitChartText(...tip));
});

test("portrait line chart callouts lift above segments crossing the text span", () => {
  const note = { left: 200, width: 120 };
  const slope = [[140, 40], [340, 240]];
  const outside = [[0, 30], [100, 20]];
  const layout = (baseline, lines) => portraitChartNoteY(note, baseline, lines, 1, [-96, 300]);
  assert.equal(layout(150, [outside]), 150);
  assert.equal(layout(150, [outside, slope]), 28);
  assert.equal(layout(150, [[...slope].reverse()]), 28);
  assert.equal(layout(0, [slope]), 0);
  assert.equal(layout(150, [[[250, 80], [250, 20]]]), -44);
});

test("portrait line chart callouts stay inside the chart when a segment exceeds the axis range", () => {
  const note = { left: 0, width: 200 };
  assert.equal(portraitChartNoteY(note, 120, [[[0, 400], [100, -450], [200, 200]]], 1, [-96, 496]), -96);
  assert.equal(portraitChartNoteY(note, 560, [], 1, [-96, 496]), 496);
});

test("portrait line chart callouts stack at shared x coordinates and stay within bounds", () => {
  const note = { left: 0, width: 200, fontSize: 24 };
  const lines = [[[0, 60], [100, 160]], [[0, 80], [100, 200]]];
  const bounds = [-96, 496];
  const [a, b] = [80, 120].map((baseline) => ({ ...note, y: portraitChartNoteY(note, baseline, lines, 1, bounds) }));
  assert.equal(a.y, b.y);
  assert.equal(stackPortraitChartNote(b, [a], 8, bounds), a.y - 32);
  assert.equal(stackPortraitChartNote({ ...b, left: 220 }, [a], 8, bounds), b.y);
  const atCeiling = { ...note, y: bounds[0] };
  assert.equal(stackPortraitChartNote(atCeiling, [atCeiling], 8, bounds), atCeiling.y + 32);
});

test("portrait line chart callouts stack below the y-axis title or drop when they cannot fit", () => {
  const layout = { top: 124, plotHeight: 500 };
  const titleY = 20 - layout.top;
  const note = { left: -84, width: 208, fontSize: 24, y: -64 };
  const noTitle = portraitChartNoteBounds(layout, note.fontSize, 1);
  assert.equal(stackPortraitChartNote(note, [note], 8, noTitle), -96);
  const withTitle = portraitChartNoteBounds(layout, note.fontSize, 1, titleY);
  const stacked = stackPortraitChartNote(note, [note], 8, withTitle);
  assert.equal(stacked, -32);
  assert.ok(stacked - note.fontSize > titleY);
  assert.equal(stackPortraitChartNote(note, [note], 8, [withTitle[0], -44]), null);
});

test("portrait focus projects an authored landscape region through the same image crop and zoom", () => {
  near(portraitBottomInset(1920, 420), 499.2);
  near(portraitBottomInset(1920, 540), 540);
  const w = 1080, h = 1080;
  const aspect = 16 / 9;
  const region = { x: 0.8, y: 0.53, w: 0.09, h: 0.28 };
  assert.deepEqual(portraitFocusImage(w, h, aspect, 0.5, 0.5, 1), { x: 0, y: 236.25, w, h: 607.5 });
  const z = portraitFocusZoom(w, h, aspect, region, 2.6);
  const image = portraitFocusImage(w, h, aspect, 0.845, 0.67, z);
  const box = projectFocusRegion(image, region);
  near(image.x + image.w, w);
  near(box.x, 518.4);
  near(box.w, 252.72);
  assert.ok(box.y >= 0 && box.y + box.h <= h);
  const wide = { x: 0.08, y: 0.2, w: 0.8, h: 0.6 };
  const capped = portraitFocusZoom(w, h, aspect, wide, 4);
  const wideBox = projectFocusRegion(portraitFocusImage(w, h, aspect, 0.48, 0.5, capped), wide);
  assert.ok(capped < 4 && wideBox.x >= 0 && wideBox.x + wideBox.w <= w);
});

test("portrait focus preserves the source pixels of a region authored against the project's cover crop", () => {
  const region = { x: 0.1, y: 0.1, w: 0.2, h: 0.3 };
  const portrait = 9 / 16, photo = 3 / 4;
  assert.deepEqual(focusRegionInMedia(region, portrait, portrait), region);
  const target = focusRegionInMedia(region, photo, portrait);
  near(target.x, 0.2);
  near(target.w, 0.15);
  near(target.y, 0.1);
  const image = portraitFocusImage(1080, 1000, photo, 0.5, 0.5, 1);
  assert.deepEqual(image, { x: 165, y: 0, w: 750, h: 1000 });
  near(projectFocusRegion(image, target).x, 315);
  near(focusRegionInMedia(region, 16 / 9, portrait).x, 0.3734375);
});

test("portrait focus labels reserve clearance for captions with a raised top edge", () => {
  const height = 1920;
  const standard = { text: "独立旁白字幕" };
  const raised = { ...standard, y: 0.70 };
  const bottom = (captions) => portraitFocusLabelBottom(1080, height, 420, 144, captions);
  const { top } = captionAnchor(height, 1, true, raised);
  near(height - bottom([raised]), top - 14);
  near(bottom([standard]), bottom([]));
  near(bottom([{ ...standard, y: 0.1 }]), bottom([]));
});

test("caption timing: short gaps and overlaps switch at speech onset without opacity drops", () => {
  const a = { text: "山梁", start: 5.083, end: 9.133 };
  const b = { text: "走进镇子", start: 9.383, end: 10.333 };
  const c = { text: "冬天", start: 10.2, end: 10.8 };
  const windows = captionWindows([c, a, b]);
  assert.deepEqual(captionAt(windows, 9.333), { item: a, fadeIn: 1, opacity: 1 });
  assert.deepEqual(captionAt(windows, b.start), { item: b, fadeIn: 1, opacity: 1 });
  assert.deepEqual(captionAt(windows, c.start), { item: c, fadeIn: 1, opacity: 1 });
  assert.equal(captionAt(windows, 11.1), undefined);
});

test("caption timing: isolated lines fade in and out; expired lines do not reappear", () => {
  const a = { start: 1, end: 4 }, b = { start: 2, end: 2.5 }, c = { start: 5, end: 6 };
  const windows = captionWindows([a, b, c]);
  assert.equal(captionAt(windows, 0.94), undefined);
  near(captionAt(windows, 1.01).opacity, 0.5);
  near(captionAt(windows, 2.69).opacity, 0.5);
  assert.equal(captionAt(windows, 3), undefined);
  near(captionAt(windows, 5.01).opacity, 0.5);
  near(captionAt(windows, 6.19).opacity, 0.5);
});

test("caption timing grants fast lines a bounded reading hold and clips display at scene cuts", () => {
  const fast = { scene: "a", text: "这是很难快速看完的一句字幕", start: 0.05, end: 0.2 };
  const end = { scene: "a", text: "最后一句", start: 1.8, end: 1.98 };
  const next = { scene: "b", text: "下一幕", start: 2, end: 3.6 };
  const bounds = new Map([["a", { start: 0, end: 2 }], ["b", { start: 2, end: 4 }]]);
  const [first, second, third] = captionWindows([fast, end, next], bounds);
  near(first.end, 0.65);
  assert.equal(second.end, 2);
  assert.equal(third.start, 2);
  assert.equal(third.joinedIn, false);
  assert.equal(captionAt([first, second, third], 1.99).item, end);
  assert.equal(captionAt([first, second, third], 2.1).item, next);
  assert.equal(captionAt([first, second, third], 3.5).item, next);
});

test("karaoke advances whole timed words and supports timelines without word timestamps", () => {
  const cue = { text: "SpaceX 上市", start: 3, end: 4 };
  const timed = { ...cue, words: [
    { text: "SpaceX ", startMs: 3000, endMs: 3650 },
    { text: "上市", startMs: 3650, endMs: 4000 },
  ] };
  assert.deepEqual([2.99, 3, 3.649, 3.65, 4].map((t) => captionSpokenCount(timed, t)), [0, 7, 7, 9, 9]);
  assert.equal(captionSpokenCount(cue, 3.5), 5);
});

test("word-cards switch at the next onset and do not highlight during pauses or holds", () => {
  const page = (text, startMs, endMs) => ({ text, startMs, endMs, words: [{ text, startMs, endMs }] });
  const pages = [page("市场", 3200, 3550), page("不是", 3800, 4150)];
  assert.deepEqual([3.18, 3.2, 3.55, 3.79, 3.8, 4.15].map((t) => {
    const { page: visible, active } = captionPageAt(pages, t);
    return [visible.text, active];
  }), [["市场", -1], ["市场", 0], ["市场", -1], ["市场", -1], ["不是", 0], ["不是", -1]]);
  assert.equal(captionPageAt(undefined, 3.8), undefined);
});

test("closing fade covers the visual on the last encoded frame", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map((frame) => closingFade(frame, 5)), [0, 0.0625, 0.5, 0.9375, 1]);
  assert.equal(closingFade(0, 1), 1);
});

test("music envelope extends across loops, ducks under later speech and fades at the end of the cut", () => {
  const { loopVolumeCurveBehavior, volume } = musicVolumeProps(30, 12, { volume: 0.3, duckTo: 0.1, fade: 1 }, [[1, 2], [7, 8]]);
  assert.equal(loopVolumeCurveBehavior, "extend");
  assert.equal(volume(0), 0);
  near(volume(5 * 30), 0.3);
  near(volume(6.8 * 30), 0.1 + 0.2 * 0.2 / 0.35);
  near(volume(7.5 * 30), 0.1);
  near(volume(11.5 * 30), 0.15);
  assert.equal(volume(12 * 30), 0);
});

test("music envelope honors historical render snapshots that stored a higher duck gain", () => {
  const { volume } = musicVolumeProps(30, 12, { volume: 0.04, duckTo: 0.07, fade: 1 }, [[7, 8]]);
  near(volume(150), 0.04);
  near(volume(225), 0.07);
});

test("boxes: meets is strict, overlap is the shared area", () => {
  assert.equal(meets([0, 0, 1, 1], [1, 0, 2, 1]), false);
  assert.equal(meets([0, 0, 1, 1], [0.5, 0.5, 2, 2]), true);
  near(overlap([0, 0, 1, 1], [0.5, 0.5, 2, 2]), 0.25);
  assert.equal(area([1, 1, 0, 0]), 0);
});

test("camera: a push-in never shows past the layer edge, and holds once it lands", () => {
  assert.deepEqual(viewAt(undefined, 3), WIDE);
  assert.deepEqual(clampView({ zoom: 2, x: 0.9, y: 0.1, rotate: 0 }), { zoom: 2, x: 0.75, y: 0.25, rotate: 0 });
  // zoom < 1 shows the edge by design: left alone.
  assert.deepEqual(clampView({ zoom: 0.8, x: 0.9, y: 0.1, rotate: 0 }), { zoom: 0.8, x: 0.9, y: 0.1, rotate: 0 });
  const shots = [{ t: 0, zoom: 1 }, { t: 1, zoom: 2, x: 1, y: 0.5, ease: 1 }];
  assert.equal(viewAt(shots, 0.5).zoom, 1);
  const end = viewAt(shots, 2.5);
  assert.equal(end.zoom, 2);
  assert.equal(end.x, 0.75);
  assert.equal(cameraMoving(shots, 0.5), false);
  assert.equal(cameraMoving(shots, 1.4), true);
  assert.equal(cameraMoving(shots, 2.5), false);
  // A cut jumps: moving only on the frame it lands.
  const cut = [{ t: 0 }, { t: 1, zoom: 1.5, cut: true }];
  assert.equal(viewAt(cut, 1).zoom, 1.5);
  assert.equal(cameraMoving(cut, 1.2), false);
});

test("camera: seenSpan and seenBox keep only what stays on screen through the window", () => {
  assert.deepEqual(seenSpan(undefined, 0, 4), [0, 1]);
  const shots = [{ t: 0, zoom: 2, x: 0.25, cut: true }, { t: 2, zoom: 2, x: 0.75, cut: true }];
  assert.deepEqual(seenSpan(shots, 0, 1), [0, 0.5]);
  // Across the cut nothing is on screen the whole time.
  const [l, r] = seenSpan(shots, 0, 3);
  assert.ok(r <= l);
  assert.deepEqual(seenBox(shots, 0, 1), [0, 0.25, 0.5, 0.75]);
  assert.deepEqual(seenBox(undefined, 0, 1), [0, 0, 1, 1]);
});

test("camera: the caption band maps back through a push-in", () => {
  assert.deepEqual(captionBand(undefined, 0), [0.2, 0.84, 0.8, 0.96]);
  assert.deepEqual(captionBand(undefined, 0, true), [0.2, 0.74, 0.8, 0.86]);
  const [x0, y0, x1, y1] = captionBand([{ t: 0, zoom: 2, cut: true }], 0);
  near(x0, 0.35); near(x1, 0.65); near(y0, 0.67); near(y1, 0.73);
});

test("the scale comparison ratio keeps its right margin through a late push-in", () => {
  const shots = [{ t: 0, zoom: 1 }, { t: 4.15, zoom: 1.1, ease: 1.6 }];
  for (const width of [1920, 1080]) {
    const margin = 96;
    assert.equal(rightShotInset(undefined, 5, 7.7, width, margin), margin);
    const inset = rightShotInset(shots, 5, 7.7, width, margin);
    assert.ok(inset > margin);
    for (const t of [5, 5.5, 6, 7.7]) {
      const { zoom, x } = viewAt(shots, t);
      const edge = width / 2 + zoom * (width - inset - x * width);
      assert.ok(edge <= width - margin);
    }
  }
});

test("labels: text width counts CJK as 1em, the rest as 0.6em", () => {
  assert.equal(textEms("上海"), 2);
  near(textEms("ab"), 1.2);
  near(labelWidth("上海ab"), (2 + 1.2) * 28 + 36);
  // Kept inside a span with a 24u margin either side.
  assert.equal(inFrame(0, 100, [0, 1000], 1), 74);
  assert.equal(inFrame(1000, 100, [0, 1000], 1), 926);
  assert.equal(inFrame(500, 100, [0, 1000], 1), 500);
});

test("labels: clearOf steps a label clear of placed ones and records only a visible one", () => {
  const placed = [[0, 0, 100, 50]];
  const [x, y] = clearOf(placed, 50, 25, 100, 50, 1, 1);
  assert.equal(x, 50);
  assert.equal(y, 25 + 56);
  assert.equal(placed.length, 2);
  clearOf(placed, 500, 500, 100, 50, -1, 1, 0);
  assert.equal(placed.length, 2);
});

test("labels: a pin label goes right, flips left at the frame edge or on a clash, then steps down", () => {
  const h = LABEL_H, w = labelWidth("东京");
  const [a] = placePinLabels([{ x: 100, y: 300, text: "东京", o: 1 }], 1, [0, 1920]);
  assert.equal(a.x, 122);
  near(a.y, 300 - 26);
  // Near the right edge: flips to the left of the pin.
  const [b] = placePinLabels([{ x: 1900, y: 300, text: "东京", o: 1 }], 1, [0, 1920]);
  assert.equal(b.x, 1900 - 22 - w);
  // Two pins at the same spot: the second flips left of its pin.
  const [, d] = placePinLabels([{ x: 500, y: 300, text: "东京", o: 1 }, { x: 500, y: 300, text: "羽田", o: 1 }], 1, [0, 1920]);
  assert.equal(d.x, 500 - 22 - labelWidth("羽田"));
  // Hidden or missing items take no room.
  assert.deepEqual(placePinLabels([null, { x: 1, y: 1, text: "x", o: 0 }], 1, [0, 1920]), []);
  assert.ok(h > 0);
});

test("labels: globe visibility and the map camera's flight between views", () => {
  assert.equal(visibleOnGlobe([105, 25], [105, 25]), true);
  assert.equal(visibleOnGlobe([-75, -25], [105, 25]), false);
  const views = [{ center: [170, 0], zoom: 1 }, { center: [-170, 10], zoom: 4 }];
  const starts = [0, 3];
  assert.deepEqual(mapViewAt(views, starts, 0, 1), { center: [170, 0], zoom: 1 });
  const end = mapViewAt(views, starts, 3, 1);
  // Shortest way round: across the date line, not back through 0°.
  near(end.center[0], 190); near(end.center[1], 10); near(end.zoom, 4);
  const mid = mapViewAt(views, starts, 2.5, 1);
  near(mid.zoom, 2, 1e-9); // log-space halfway between 1 and 4
});

test("reveal: a named cue wins, else the stagger across the scene's first 55%", () => {
  const sc = { duration: 10, cues: { b: 4.2, none: null } };
  assert.equal(paceOf("fast"), 0.7);
  assert.equal(paceOf("nope"), 1);
  assert.equal(revealAt(sc, 1, 0, 3, "b"), 4.2);
  near(revealAt(sc, 1, 0, 3), 0.35);
  near(revealAt(sc, 1, 2, 3), 4.2);
  near(revealAt(sc, 1, 0, 1, "none"), 0.35);
  assert.equal(cueOr(sc, "b", 9), 4.2);
  assert.equal(cueOr(sc, "none", 9), 9);
  assert.equal(cueOr(sc, undefined, 9), 9);
  assert.equal(easeOut(-1), 0);
  assert.equal(easeOut(2), 1);
});

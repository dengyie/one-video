import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findPauses, readWav } from "../cli/lib/audio/wav.mjs";
import { toSrt, toVtt } from "../cli/lib/captions/subtitles.mjs";
import { fileSha256 } from "../cli/lib/core/content-hash.mjs";
import { captionAt, captionPresentationAt, captionWindows } from "../shared/caption-timing.mjs";
import { captionPlateMetrics } from "../shared/safe-layout.mjs";
import { buildFixture, captionLineTable, compareLineTables, manifestBytes, requireReusableLines } from "./fixtures/captions-s0/fixture.mjs";

const goldenBytes = readFileSync(new URL("./fixtures/captions-s0/manifest.json", import.meta.url), "utf8");
const golden = JSON.parse(goldenBytes);
const aspects = ["16:9", "9:16"];
const protectedTokens = ["Apollo 11", "NASA", "阿波罗十一号", "1969年7月20日", "384,400 km", "8天", "4.5%"];
const canonical = [
  "“Apollo 11”，NASA 记录：1969年7月20日，月球距离 384,400 km.\n历时 8天，误差 4.5%。",
  "阿波罗十一号！",
];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "ov-captions-s0-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { manifest, compile } = buildFixture(root);
  return { root, manifest, cut(aspect, variant, style) {
    const { timeline, errors } = compile(aspect, variant, style);
    assert.deepEqual(errors, []);
    assert.equal(timeline.version, golden.timelineVersion);
    assert.equal(timeline.fps, golden.fps);
    assert.equal(timeline.aspect, aspect);
    return timeline;
  } };
}

test("S0 regenerates the manifest and frozen PCM with the documented speech windows and pauses", (t) => {
  const { root, manifest } = fixture(t);
  assert.equal(manifestBytes(manifest), goldenBytes);
  const [input] = golden.inputs;
  const path = join(root, input.file);
  assert.equal(fileSha256(path), input.sha256);
  const { samples, sampleRate, channels, duration } = readWav(path);
  assert.equal(sampleRate, input.sampleRate);
  assert.equal(channels, input.channels);
  assert.equal(duration * 1000, input.durationMs);
  const scene = golden.scenes[0];
  const detected = findPauses(samples, sampleRate).map((spans) => spans.map((sec) => Math.round(sec * 1000)));
  assert.deepEqual(detected, scene.silenceMs);
  assert.ok(detected.every(([start, end]) => end - start >= 180));
  for (const { words } of scene.lines) for (const [, start, end] of words) {
    assert.ok(samples.subarray(start * sampleRate / 1000, end * sampleRate / 1000).every((sample) => sample !== 0));
  }
});

test("S0 freezes canonical mixed-script lines and paginates without cutting protected tokens", (t) => {
  const { cut } = fixture(t);
  const timelines = aspects.map((aspect) => cut(aspect));
  for (const { captions } of timelines) {
    assert.equal(captions.style, "word-cards");
    assert.deepEqual(captions.items.map(({ text, start, end }) => [text, start, end]),
      [[canonical[0], 0, 3], [canonical[1], 3.2, 4]]);
    assert.deepEqual(captions.items[0].cardSilences, golden.scenes[0].silenceMs.slice(0, 3));
    for (const item of captions.items) {
      assert.ok(item.pages.length > 0);
      assert.equal(item.pages.map(({ text }) => text).join(""), item.text);
      assert.equal(item.words.map(({ text }) => text).join(""), item.text);
      for (const token of protectedTokens.filter((token) => item.text.includes(token))) {
        assert.ok(item.pages.some(({ text }) => text.includes(token)), token);
      }
      let cursor = item.start * 1000;
      for (const page of item.pages) {
        assert.ok(page.startMs >= cursor && page.endMs > page.startMs && page.endMs <= item.end * 1000);
        assert.equal(page.words.map(({ text }) => text).join(""), page.text);
        cursor = page.endMs;
      }
    }
  }
  assert.ok(timelines[1].captions.items[0].pages.length > timelines[0].captions.items[0].pages.length);
});

test("S0 keyframes resolve word edges, scene cuts, the authored break and caption plates in both cuts", (t) => {
  const { cut } = fixture(t);
  assert.deepEqual([...new Set(golden.keyframes.map(({ kind }) => kind))],
    ["word-start", "word-end", "pre-cut", "post-cut", "explicit-break", "caption-plate"]);
  assert.deepEqual(golden.keyframes.filter(({ kind }) => kind === "caption-plate").map(({ variant }) => variant),
    ["default", "documentary-bar", "clean-lower", "archive-strip", "gradient"]);
  for (const aspect of aspects) {
    const variants = new Map();
    for (const { kind, frame, timeMs, scene, cue, variant = "default", style, preset, gradient, background,
      word, boundaryMs, ended, side } of golden.keyframes) {
      const label = `${aspect} ${kind} ${variant} @ ${frame}`;
      if (!variants.has(variant)) variants.set(variant, cut(aspect, variant));
      const tl = variants.get(variant);
      assert.ok(Number.isInteger(frame) && frame >= 0 && frame < tl.totalFrames, label);
      assert.equal(timeMs, frame * 1000 / tl.fps, label);
      const time = frame / tl.fps;
      const activeScene = tl.scenes.find((s) => s.from <= frame && frame < s.from + s.durationInFrames);
      assert.equal(activeScene?.id, scene, label);
      if (kind === "pre-cut") assert.equal(frame + 1, tl.scenes[1].from, label);
      if (kind === "post-cut") {
        assert.equal(frame, activeScene.from, label);
        assert.equal(activeScene.transitionIn.type, "cut", label);
      }
      const sceneBounds = new Map(tl.scenes.filter((s) => s.captions).map((s) =>
        [s.id, { start: s.from / tl.fps, end: (s.from + s.durationInFrames) / tl.fps }]));
      const sample = (at) => captionAt(captionWindows(tl.captions.items.filter((c) => sceneBounds.has(c.scene)), sceneBounds), at);
      const item = sample(time)?.item;
      assert.equal(item, cue === null ? undefined : tl.captions.items[cue], label);
      if (!item) continue;
      assert.equal(item.style ?? tl.captions.style, style, label);
      const effectivePreset = item.preset ?? tl.captions.preset;
      const effectiveGradient = tl.captions.gradient === true;
      assert.equal(effectivePreset, preset, label);
      assert.equal(effectiveGradient, gradient, label);
      const plate = captionPlateMetrics(Math.min(tl.width, tl.height) / 1080, aspect === "9:16", effectivePreset, effectiveGradient);
      assert.equal(plate.solidPlate ? "gradient" : plate.plate?.background ?? "legacy", background, label);
      if (word !== undefined) {
        const { card } = captionPresentationAt(item, time, false);
        assert.equal(card.page.words[card.active]?.text ?? null, word, label);
        if (boundaryMs !== undefined) {
          assert.equal(frame, Math.ceil(boundaryMs * tl.fps / 1000), label);
          if (ended) {
            const previous = captionPresentationAt(sample((frame - 1) / tl.fps).item, (frame - 1) / tl.fps, false).card;
            assert.equal(previous.page.words[previous.active].text, ended, label);
            assert.equal(previous.page.words[previous.active].endMs, boundaryMs, label);
          } else {
            assert.equal(card.page.words[card.active].startMs, boundaryMs, label);
          }
        }
        if (side === "before") assert.ok(card.page.text.endsWith("\n"), label);
        if (side === "after") assert.ok(card.page.text.startsWith(word), label);
      }
    }
  }
});

test("S0 both cuts read the same WAV and word anchors, with zero line-table or SRT/VTT differences", (t) => {
  const { cut, root } = fixture(t);
  const tables = golden.lineTables;
  assert.deepEqual(requireReusableLines(tables["16:9"], tables["9:16"]), tables.differences);
  assert.deepEqual(tables.differences, []);
  const base = cut("16:9");
  const subtitles = ({ captions }) => [toSrt(captions.items), toVtt(captions.items)].map((text) => Buffer.from(text));
  for (const aspect of aspects) for (const variant of ["default", "documentary-bar", "clean-lower", "archive-strip", "gradient"]) {
    const tl = cut(aspect, variant);
    const lines = tl.scenes.flatMap(({ id, lines }) => lines.map(({ text }, line) => ({ scene: id, line, text })));
    assert.deepEqual(lines, tables[aspect].map(({ scene, line, text }) => ({ scene, line, text })));
    assert.equal(tl.scenes[0].audio, base.scenes[0].audio);
    assert.equal(fileSha256(join(root, "public", tl.scenes[0].audio)), golden.inputs[0].sha256);
    assert.deepEqual(tl.captions.items.map(({ words }) => words), base.captions.items.map(({ words }) => words));
    assert.deepEqual(subtitles(tl), subtitles(base));
    const plain = cut(aspect, variant, "line");
    assert.equal(plain.captions.style, "line");
    assert.ok(plain.captions.items.every(({ pages }) => !pages));
    assert.deepEqual(subtitles(plain), subtitles(base));
  }
});

test("S0 line reuse handles no narration and rejects aspect-dependent reflow", () => {
  assert.deepEqual(captionLineTable({ scenes: [{ id: "silent" }] }, { aspect: "16:9" }), []);
  assert.deepEqual(requireReusableLines([], []), []);
  const script = { scenes: [{ id: "auto", narration: "档案馆需要重新核对第一批原始记录。" }] };
  const wide = captionLineTable(script, { aspect: "16:9" });
  const tall = captionLineTable(script, { aspect: "9:16" });
  const differences = compareLineTables(wide, tall);
  assert.equal(wide.length, 1);
  assert.ok(tall.length > wide.length);
  assert.equal(differences[0].row, 0);
  assert.equal(differences.at(-1)["16:9"], null);
  assert.throws(() => requireReusableLines(wide, tall),
    new RegExp(`Cannot reuse B2 WAV or word timing: caption line tables differ at row ${differences[0].row}`));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCaptionPages } from "../cli/lib/captions/pages.mjs";

const wide = { width: 1920, height: 1080 };
const tall = { width: 1080, height: 1920 };

function pagesOf(parts, config, gapAfter = -1) {
  const words = parts.map((text, i) => {
    const startMs = i * 200 + (gapAfter >= 0 && i > gapAfter ? 180 : 0);
    return { text, startMs, endMs: startMs + 200 };
  });
  return buildCaptionPages(parts.join(""), words, config);
}

test("width constraints preserve wide numbers, apostrophes and opening punctuation", () => {
  const pages = pagesOf(["金额", "超过", "3,500,000,000,000", "美元", "（", "Space", "X", "’s）"], tall);
  assert.deepEqual(pages.map((p) => p.text), ["金额超过", "3,500,000,000,000美元", "（SpaceX’s）"]);
  assert.deepEqual(pages.map(({ startMs, endMs }) => [startMs, endMs]), [[0, 400], [400, 800], [800, 1600]]);
});

test("word-card breaks consider pauses, phrase ends and token count", () => {
  const phrase = ["One ", "two, ", "six ", "ten"];
  assert.deepEqual(pagesOf(phrase, wide).map((p) => p.text), ["One two, ", "six ten"]);
  assert.deepEqual(pagesOf(["一", "二", "三"], wide, 0).map((p) => p.text), ["一", "二三"]);
  assert.deepEqual(pagesOf(["一", "二", "三", "四", "五", "六"], wide).map((p) => p.text), ["一二三四五", "六"]);
  assert.deepEqual(pagesOf(["one ", "two ", "three ", "four"], { ...wide, captions: { maxChars: 6 } }).map((p) => p.text), ["one two ", "three four"]);
});

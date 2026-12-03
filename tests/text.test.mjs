import { test } from "node:test";
import assert from "node:assert/strict";
import { visualLength, spokenLength, speakable, extractNumbers, normalizeForMatch } from "../cli/lib/core/text.mjs";
import { splitLines } from "../cli/lib/captions/index.mjs";

test("visualLength counts CJK as 1 and ASCII as 0.55", () => {
  assert.equal(visualLength("市值"), 2);
  assert.equal(visualLength("ab"), 1.1);
});

test("spokenLength weighs digits above Han characters and ignores punctuation", () => {
  assert.equal(spokenLength("，。！"), 0);
  assert.equal(spokenLength("约"), 1);
  assert.ok(Math.abs(spokenLength("2024年") - (4 * 1.6 + 1)) < 1e-9);
  assert.ok(Math.abs(spokenLength("IPO") - 1.8) < 1e-9);
});

test("splitLines keeps lines within maxChars and marks sentence/clause pauses", () => {
  const lines = splitLines("发行价135美元，募资约857亿美元，是史上规模最大的IPO。首日收盘上涨约19%。", 14);
  for (const l of lines) assert.ok(visualLength(l.text) <= 14, l.text);
  assert.equal(lines.at(-1).pause, "sentence");
  assert.ok(lines.some((l) => l.pause === "clause"));
  assert.ok(lines.every((l) => !/[，。]$/.test(l.text)));
});

test("splitLines never cuts inside a number or Latin word", () => {
  const lines = splitLines("当年的市值约1234567亿而SpaceX排第七名", 8);
  assert.ok(lines.length > 1);
  assert.ok(lines.some((l) => l.text.includes("1234567")));
  assert.ok(lines.some((l) => l.text.includes("SpaceX")));
});

test("portrait captions preserve grouped values and rebalance one-character tails", () => {
  const lines = splitLines("精确地说，是299,792,458米。这个数是国际单位制直接定义的。连接业务的经营利润约44亿美元", 13);
  assert.ok(lines.some((l) => l.text.includes("299,792,458")));
  assert.ok(lines.some((l) => l.text.includes("44亿美元")));
  assert.ok(lines.every((l) => visualLength(l.text) <= 13 && visualLength(l.text) > 2));
  assert.equal(lines.filter((l) => l.pause === "sentence").length, 3);
  assert.equal(lines.map((l) => l.text).join("").replace("，", ""), "精确地说是299,792,458米这个数是国际单位制直接定义的连接业务的经营利润约44亿美元");
});

test("semantic caption wrapping balances two lines without clipping a word", () => {
  const lines = splitLines("这项技术正在快速改变世界", 8);
  assert.deepEqual(lines, [
    { text: "这项技术正在", pause: "clause" },
    { text: "快速改变世界", pause: "sentence" },
  ]);
  const mixed = splitLines("火星计划， SpaceX can’t launch real-time updates", 12);
  assert.ok(mixed.every(({ text }) => visualLength(text) <= 12));
  assert.ok(mixed.some(({ text }) => text.includes("can’t")));
  assert.ok(mixed.some(({ text }) => text.includes("real-time")));
  assert.deepEqual(splitLines("Step one, then two", 13), [{ text: "Step one, then two", pause: "sentence" }]);
  assert.deepEqual(splitLines("连接业务的经营利润约44亿美元", 13).map(({ text }) => text), [
    "连接业务的经营利润", "约44亿美元",
  ]);
});

test("a fitting grouped currency amount stays intact even when its qualifier does not fit", () => {
  const amount = "3,500,000,000,000美元";
  const text = `超过${amount}`;
  const lines = splitLines(text, 13);
  assert.ok(lines.every((line) => visualLength(line.text) <= 13));
  assert.ok(lines.some((line) => line.text.includes(amount)));
  assert.equal(lines.map((line) => line.text).join(""), text);
  const narrow = splitLines(text, 8);
  assert.ok(narrow.every((line) => visualLength(line.text) <= 8));
  assert.equal(narrow.map((line) => line.text).join(""), text);
});

test("speakable applies lexicon (longest first) and built-in rules", () => {
  assert.equal(speakable("SPCX涨了19%", { SPCX: "S P C X", SP: "错" }), "S P C X涨了百分之19");
  assert.equal(speakable("3~5年"), "3到5年");
  assert.equal(speakable("3 - 5年"), "3到5年");
  assert.equal(speakable("2024-06发布"), "2024-06发布", "a date is not a range");
  assert.equal(speakable("气温-3度到-5度"), "气温-3度到-5度", "negatives keep their sign");
});

test("extractNumbers returns numbers with Chinese units", () => {
  assert.deepEqual(extractNumbers("约1.25万亿美元，36年后，排第7"), ["1.25万亿", "36年", "7"]);
});

test("normalizeForMatch strips punctuation and spaces", () => {
  assert.equal(normalizeForMatch("而 SpaceX，排在“第7”。"), "而SpaceX排在第7");
});

test("speakable reads x/× multipliers but leaves architecture names and hex alone", () => {
  assert.equal(speakable("提速x2，涨了×1.5"), "提速2倍，涨了1.5倍");
  assert.equal(speakable("x86 和 x64 架构，0x1F"), "x86 和 x64 架构，0x1F");
});

test("captionMaxChars treats a custom tall frame as portrait", async () => {
  const { captionMaxChars } = await import("../cli/lib/captions/index.mjs");
  assert.equal(captionMaxChars({ aspect: "16:9", width: 1080, height: 1920 }), 13);
  assert.equal(captionMaxChars({ aspect: "9:16" }), 13);
  assert.equal(captionMaxChars({ aspect: "4:5" }), 22);
});

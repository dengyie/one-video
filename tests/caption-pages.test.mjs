import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCaptionPages } from "../cli/lib/captions/pages.mjs";
import { compileCaptions } from "../cli/lib/captions/compile.mjs";
import { captionPageAt, captionPresentationAt, captionSpokenCount } from "../shared/caption-timing.mjs";
import { toSrt, toVtt } from "../cli/lib/captions/subtitles.mjs";
import { captionEmphasisRuns, captionEmphasisSpans, captionEmphasizedAt, kineticCaptionTokens } from "../shared/caption-emphasis.mjs";
import { wrapCaption } from "../shared/captionwrap.mjs";

const wide = { width: 1920, height: 1080 };
const tall = { width: 1080, height: 1920 };

test("presentation options are opt-in fields and do not change caption item timing or subtitle bytes", () => {
  const scene = { id: "s", from: 0, lines: [{ text: "NASA：日期相差8天。", start: 0, end: 2 }] };
  const options = { ...tall, fps: 30, place: () => {}, speechPauses: () => [[0.6, 0.9]] };
  const config = { style: "word-cards" };
  const baseline = compileCaptions([scene], config, options);
  const { readingHighlight, wrap, gradient, ...toggled } = compileCaptions([scene], {
    ...config, readingHighlight: false, wrap: "smart", gradient: true,
  }, options);
  assert.equal(readingHighlight, false);
  assert.equal(wrap, "smart");
  assert.equal(gradient, true);
  assert.ok(!["readingHighlight", "wrap", "gradient"].some((key) => Object.hasOwn(baseline, key)));
  assert.deepEqual(toggled, baseline);
  assert.equal(toSrt(toggled.items), toSrt(baseline.items));
  assert.equal(toVtt(toggled.items), toVtt(baseline.items));
});

test("smart wrap prefers a Chinese clause, preserves brackets, and balances an orphan", () => {
  const wrap = (text, width) => wrapCaption(text, width, 1, 0).map((row) => row.text);
  assert.deepEqual(wrap("登上月球之后，还要多久才能回到地球", 10), ["登上月球之后，", "还要多久才能回到地球"]);
  assert.deepEqual(wrap("阿波罗十一号任务（NASA-8）成功返航", 11), ["阿波罗十一号任务", "（NASA-8）成功返航"]);
  assert.deepEqual(wrap("确认收到月球样本", 7), ["确认收到", "月球样本"]);
});

test("smart wrap preserves source offsets and mixed-script tokens, even unusually wide ones", () => {
  const text = " NASA-8 回传了 1,250.50 美元，  地面站收到消息。";
  const rows = wrapCaption(text, 13, 1, 0);
  assert.deepEqual(rows.map((row) => row.text), ["NASA-8 回传了", "1,250.50 美元，", "地面站收到消息。"]);
  assert.deepEqual(rows.map(({ text: row, start }) => text.slice(start, start + row.length)), rows.map((row) => row.text));
  assert.deepEqual(wrapCaption("1969年7月16日，NASA-8 发射成功", 12, 1, 0).map((row) => row.text),
    ["1969年7月16日，", "NASA-8 发射成功"]);
  assert.deepEqual(wrapCaption("NASA-8", 2, 1, 0), [{ text: "NASA-8", start: 0 }]);
  assert.deepEqual(wrapCaption(text, 99, 1, 0), [{ text, start: 0 }]);
});

test("smart wrap keeps short Chinese and ISO dates intact even when wider than a row", () => {
  for (const date of ["7月16日", "1969-07-16"]) {
    const rows = wrapCaption(`发射日期${date}任务开始`, 3, 1, 0);
    assert.ok(rows.length > 1);
    assert.ok(rows.some((row) => row.text === date), date);
  }
});

test("author spans are exact, leftmost-longest, non-overlapping and keep kinetic key tokens", () => {
  const text = "🚀任务 NASA-8 到达8天，NASA-8 回传";
  const spans = captionEmphasisSpans(text, ["任务", "任务 NASA-8", "NASA-8 到达", "到达8天", "NASA-8", "nasa-8", ""]);
  assert.deepEqual(spans.map(({ start, end }) => [start, text.slice(start, end)]), [
    [2, "任务 NASA-8"], [12, "到达8天"], [17, "NASA-8"],
  ]);
  const tokens = kineticCaptionTokens(text);
  assert.equal(tokens.map(({ chars }) => chars.join("")).join(""), text);
  assert.deepEqual(tokens.filter(({ key }) => key).map(({ chars, start }) => [
    chars.join("").trim(), captionEmphasizedAt(spans, start),
  ]), [["NASA-8", true], ["8", true], ["NASA-8", true]]);
  assert.deepEqual(captionEmphasisRuns("NASA-8 到达", spans, text.indexOf("NASA-8")), [
    { text: "NASA-8", emphasized: true }, { text: " ", emphasized: false }, { text: "到达", emphasized: true },
  ]);
});

test("preset and author emphasis preserve word cards, measured pauses and subtitle export bytes", () => {
  const text = "NASA 档案，日期相差8天。";
  const scene = { id: "dates", from: 90, lines: [{ text, start: 0, end: 3 }, { text: "无强调", start: 3, end: 4 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[1.0, 1.3]] };
  const baseline = compileCaptions([scene], { style: "word-cards" }, options);
  const enhanced = compileCaptions([scene], { style: "word-cards", preset: "default" }, {
    ...options, captionEmphasis: new Map([["dates", ["NASA", "档案", "8天"]]]),
  });
  assert.equal(enhanced.preset, "default");
  const [first, second] = enhanced.items;
  const { emphasis, ...unchanged } = first;
  assert.deepEqual(emphasis.map(({ start, end }) => text.slice(start, end)), ["NASA", "档案", "8天"]);
  assert.ok(first.pages.length > 1 && first.cardSilences.length);
  assert.deepEqual([unchanged, second], baseline.items);
  assert.equal(toSrt(enhanced.items), toSrt(baseline.items));
  assert.equal(toVtt(enhanced.items), toVtt(baseline.items));
});

test("portrait word cards fall back to a whole line when neither supplied nor estimated timings are usable", () => {
  const text = "NASA 档案：1969年相差8天。";
  const scene = { id: "dates", from: 0, lines: [{ text, start: 0, end: 1 }] };
  const options = {
    ...tall, fps: 30, place: () => {},
    spokenWords: () => [{ text: "different transcript", start: 0, end: 1 }],
    speechPauses: () => [[0, 1]],
  };
  const [card] = compileCaptions([scene], { style: "word-cards" }, options).items;
  const [line] = compileCaptions([scene], { style: "line" }, options).items;
  assert.equal(card.pages, undefined);
  assert.equal(captionPresentationAt(card, 0.5, true).text, text);
  assert.equal(toSrt([card]), toSrt([line]));
  assert.equal(toVtt([card]), toVtt([line]));
});

test("an inline word-card override clears the highlight during measured silence", () => {
  const scene = { id: "s", from: 30, lines: [{ text: "hello I world", start: 0, end: 0.7 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0.28, 0.42]],
    captionScenes: new Map([["s", { captionStyle: "word-cards" }]]) };
  const [item] = compileCaptions([scene], { style: "line" }, options).items;
  const pick = (t) => {
    const { text, card } = captionPresentationAt(item, t, true);
    assert.equal(text, "hello I world");
    return card.active;
  };
  assert.deepEqual([1.2, 1.35, 1.5].map(pick), [0, -1, 2]);
});

test("karaoke on an existing page highlights the first word at its page timing", () => {
  const scene = { id: "s", from: 0, lines: [{ text: "one two", start: 0, end: 2.6 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0.2, 0.7]],
    captionScenes: new Map([["s", { captionStyle: "karaoke" }]]) };
  const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
  const { card, offset } = captionPresentationAt(item, 0.7, false);
  assert.equal(card.page.text, "two");
  assert.equal(captionSpokenCount(item, 0.7) - offset, 0);
  assert.equal(captionSpokenCount(item, 0.7, card.page), 3);
});

function pagesOf(parts, config, gapAfter = -1) {
  const words = parts.map((text, i) => {
    const startMs = i * 200 + (gapAfter >= 0 && i > gapAfter ? 180 : 0);
    return { text, startMs, endMs: startMs + 200 };
  });
  return buildCaptionPages(parts.join(""), words, config);
}

test("word-cards break at a measured pause even without punctuation", () => {
  const scene = { id: "s", from: 0, lines: [{ text: "one two three four", start: 0, end: 2 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0.66, 0.94]] };
  const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
  assert.deepEqual(item.pages.map(({ text, startMs, endMs }) => [text, startMs, endMs]), [
    ["one two ", 0, 660], ["three four", 940, 2000],
  ]);
  assert.equal(captionPageAt(item.pages, 0.8).active, -1);
  assert.deepEqual(item.words, compileCaptions([scene], { style: "karaoke" }, options).items[0].words);
});

test("word-cards snap measured pauses away from the inside of protected tokens", () => {
  const scene = { id: "s", from: 0, lines: [{ text: "go AT&T now", start: 0, end: 1 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0.38, 0.58]] };
  const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
  assert.deepEqual(item.pages.map(({ text, startMs, endMs }) => [text, startMs, endMs]), [
    ["go AT&T ", 0, 380], ["now", 580, 1000],
  ]);
  assert.equal(captionPageAt(item.pages, 0.48).active, -1);
});

test("a long word-card pause uses the only legal break even with uneven speech", () => {
  const scene = { id: "s", from: 0, lines: [{ text: "one two", start: 0, end: 2.6 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0.2, 0.7]] };
  const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
  assert.deepEqual(item.pages.map(({ text, startMs, endMs }) => [text, startMs, endMs]), [
    ["one ", 0, 200], ["two", 700, 2600],
  ]);
  const { page, active } = captionPageAt(item.pages, 0.7, item.cardSilences);
  assert.equal(page.words[active]?.text, "two");
});

test("a long word-card pause prefers plausible punctuation to a nearer unmarked break", () => {
  const scene = { id: "s", from: 0, lines: [{ text: "one two, six ten red", start: 0, end: 1.25 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0.75, 1]] };
  const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
  const { page, active } = captionPageAt(item.pages, 1, item.cardSilences);
  assert.equal(page.words[active]?.text, "six ");
});

test("a long word-card pause leaves the only punctuation anchor available to a short pause", () => {
  const scene = { id: "s", from: 0, lines: [{ text: "one, two six ten", start: 0, end: 1.5 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0.25, 0.35], [0.55, 0.8]] };
  const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
  assert.deepEqual(item.pages.flatMap((page) => page.words).slice(0, 3).map(({ text, startMs, endMs }) =>
    [text, startMs, endMs]), [["one, ", 0, 250], ["two ", 350, 550], ["six ", 800, 1150]]);
});

test("measured silence clears the highlight even when a parenthetical cannot break the card", () => {
  const scene = { id: "s", from: 30, lines: [{ text: "go (home)", start: 0, end: 1 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0.26, 0.49], [0.6, 0.7]] };
  const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
  assert.deepEqual(item.pages.map((p) => p.text), ["go (home)"]);
  const pick = (t) => captionPageAt(item.pages, t, item.cardSilences).active;
  assert.deepEqual([1.2, 1.26, 1.48, 1.49, 1.59, 1.6, 1.7].map(pick), [0, -1, -1, 1, 1, -1, 1]);
});

test("word cards give each word voiced time even when a short pause covers its old estimate", () => {
  const scene = { id: "s", from: 0, lines: [{ text: "hello I world", start: 0, end: 0.7 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0.28, 0.42]] };
  const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
  assert.deepEqual([item.words[1].startMs, item.words[1].endMs], [300, 400]);
  const active = (frame) => {
    const { page, active } = captionPageAt(item.pages, frame / 30, item.cardSilences);
    return page.words[active]?.text.trim();
  };
  const frames = Array.from({ length: 21 }, (_, frame) => active(frame));
  assert.ok(frames.includes("I"), JSON.stringify(frames));
  assert.deepEqual(frames.slice(9, 13), [undefined, undefined, undefined, undefined]);
});

test("word-card pause anchors and word estimates both exclude leading and trailing silence", () => {
  const scene = { id: "s", from: 0, lines: [{ text: "one two six", start: 0, end: 1.6 }] };
  const options = { ...wide, fps: 30, place: () => {}, speechPauses: () => [[0, 0.6], [0.8, 1.05], [1.45, 1.6]] };
  const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
  assert.deepEqual(item.pages.map(({ text, startMs, endMs }) => [text, startMs, endMs]), [
    ["one ", 600, 800], ["two six", 1050, 1450],
  ]);
  const pick = (t) => {
    const { page, active } = captionPageAt(item.pages, t, item.cardSilences);
    return page.words[active]?.text.trim();
  };
  assert.deepEqual([0.59, 0.6, 0.79, 0.8, 1.049, 1.05, 1.25, 1.45].map(pick), [
    undefined, "one", "one", undefined, undefined, "two", "six", undefined,
  ]);
});

test("width constraints preserve wide numbers, apostrophes and opening punctuation", () => {
  const pages = pagesOf(["金额", "超过", "3,500,000,000,000", "美元", "（", "Space", "X", "’s）"], tall);
  assert.deepEqual(pages.map((p) => p.text), ["金额超过", "3,500,000,000,000美元", "（SpaceX’s）"]);
  assert.deepEqual(pages.map(({ startMs, endMs }) => [startMs, endMs]), [[0, 400], [400, 800], [800, 1600]]);
});

test("word-card limits keep currency signs, units and ampersand names with their tokens", () => {
  const narrow = { ...tall, captions: { maxChars: 6 } };
  const cases = [
    [["市场总价为 $", "12,500", "左右"], "$12,500"],
    [["总重是", "3,500", "吨", "左右"], "3,500吨"],
    [["用公司的", "AT&", "T", "网络"], "AT&T"],
  ];
  const pages = cases.map(([parts]) => pagesOf(parts, narrow).map((p) => p.text));
  assert.deepEqual(pages.map((p, i) => p.join("")), cases.map(([parts]) => parts.join("")));
  assert.deepEqual(pages.map((p, i) => p.some((text) => text.includes(cases[i][1]))), [true, true, true], JSON.stringify(pages));
});

test("portrait word cards prefer a calendar date after a month even before 元", () => {
  const narrow = { ...tall, captions: { maxChars: 4 } };
  assert.deepEqual(pagesOf(["7", "月", "24", "日", "元首", "将举行", "会晤"], narrow, 3).map((page) => page.text),
    ["7月24日", "元首", "将举行", "会晤"]);
  assert.deepEqual(pagesOf(["7", "月", "20", "日", "元"], narrow, 3).map((page) => page.text), ["7月20日", "元"]);
});

test("portrait word cards keep bare yen amounts intact with or without a space", () => {
  for (const amount of ["100", "100 "]) {
    assert.deepEqual(pagesOf([amount, "日", "元"], tall, 1).map((page) => page.text), [`${amount}日元`]);
  }
});

test("portrait word cards keep a spaced calendar date intact", () => {
  const parts = ["7 ", "月 ", "24 ", "日"];
  assert.deepEqual(pagesOf(parts, tall, 2).map((page) => page.text), ["7 月 24 日"]);
});

test("portrait word cards keep a spaced day count intact", () => {
  const parts = ["8 ", "天"];
  assert.deepEqual(pagesOf(parts, tall, 0).map((page) => page.text), ["8 天"]);
});

test("portrait word cards keep a full calendar date and day counts intact across transcript tokens", () => {
  const parts = ["NASA称", "19", "69", "年", "7", "月", "16", "日，", "相差", "8", "天。"];
  const pages = pagesOf(parts, tall, 6);
  assert.equal(pages.map((page) => page.text).join(""), parts.join(""));
  assert.ok(pages.some((page) => page.text.includes("1969年7月16日")));
  assert.ok(pages.some((page) => page.text.includes("8天")));
});

test("word-cards keep a postfix currency sign on the price before an age", () => {
  const pages = pagesOf(["20€ ", "12", "岁以下免费"], { ...tall, captions: { maxChars: 6 } });
  assert.deepEqual(pages.flatMap((page) => page.words.map((word) => word.text)), ["20€ ", "12", "岁以下免费"]);
  assert.deepEqual(pages.map((page) => page.text), ["20€ 12", "岁以下免费"]);
});

test("word-cards carry a straight opening quote forward and leave the closing quote behind", () => {
  const options = { ...wide, fps: 30, place: () => {} };
  for (const quote of ['"', "'"]) {
    const text = `one two three four five ${quote}hello red sky today again${quote} next`;
    const scene = { id: "s", from: 0, lines: [{ text, start: 0, end: 4 }] };
    const [item] = compileCaptions([scene], { style: "word-cards" }, options).items;
    assert.deepEqual(item.pages.map((p) => p.text), [
      "one two three four five ", `${quote}hello red sky today again${quote} `, "next",
    ]);
    assert.equal(item.pages[1].words[0].text, `${quote}hello `);
    assert.equal(item.words.map((word) => word.text).join(""), text);
  }
});

test("word-cards pair adjacent straight quotes instead of treating a colon as an opening cue", () => {
  const options = { ...tall, fps: 30, place: () => {} };
  const text = '填写"姓名:"即可提交';
  const scene = { id: "s", from: 0, lines: [{ text, start: 0, end: 2 }] };
  const [item] = compileCaptions([scene], { style: "word-cards", maxChars: 6 }, options).items;
  assert.deepEqual(item.pages.map((p) => p.text), ['填写"姓名:"', "即可提交"]);
  assert.deepEqual(item.pages.flatMap((p) => p.words.map((w) => w.text)), ["填写", '"姓名:"', "即可", "提交"]);
});

test("word-card breaks consider pauses, phrase ends and token count", () => {
  const phrase = ["One ", "two, ", "six ", "ten"];
  assert.deepEqual(pagesOf(phrase, wide).map((p) => p.text), ["One two, ", "six ten"]);
  assert.deepEqual(pagesOf(["一", "二", "三"], wide, 0).map((p) => p.text), ["一", "二三"]);
  assert.deepEqual(pagesOf(["一", "二", "三", "四", "五", "六"], wide).map((p) => p.text), ["一二三四五", "六"]);
  assert.deepEqual(pagesOf(["one ", "two ", "three ", "four"], { ...wide, captions: { maxChars: 6 } }).map((p) => p.text), ["one two ", "three four"]);
});

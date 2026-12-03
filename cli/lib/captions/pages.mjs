import { visualLength } from "../core/text.mjs";
import { captionMaxChars, captionTokenCuts } from "./lines.mjs";

const OPEN_END = /[（(【\[《“‘「『]$/u;
const PHRASE_END = /[，,、：:；;。！？!?…][”’」』）)】\]》]*$/u;
export const CARD_PAUSE_MS = 180;
const MAX_TOKENS = 5;
const MIN_PHRASE_MS = 320;
const STRAIGHT_OPEN = /(?:^|[\s(\[{“‘「『:：])(["'])$/u;

function attachCardPrefixes(words, currencyPrefixes) {
  let prefix = "";
  let offset = 0;
  return words.map((word, i) => {
    const next = words[i + 1]?.text;
    const text = prefix + word.text;
    offset += word.text.length;
    const currencyLength = currencyPrefixes.get(offset);
    const currency = currencyLength ? text.slice(-currencyLength) : undefined;
    prefix = next ? currency ?? text.match(STRAIGHT_OPEN)?.[1] ?? "" : "";
    const display = text.slice(0, text.length - prefix.length);
    return display === word.text ? word : { ...word, text: display };
  });
}

export function captionCardWords(text, words, config) {
  const portrait = config.height >= config.width * 1.5;
  const limit = Math.min(captionMaxChars(config), portrait ? 10 : 16);
  const { protectedCuts, prefixes } = captionTokenCuts(text, limit, true);
  const cardWords = attachCardPrefixes(words, prefixes);
  const cuts = new Set();
  let offset = 0;
  for (let i = 0; i < cardWords.length; i++) {
    offset += cardWords[i].text.length;
    if (i + 1 === cardWords.length || (!protectedCuts.has(offset) && !OPEN_END.test(cardWords[i].text.trimEnd()))) cuts.add(i + 1);
  }
  return { cardWords, cuts, limit };
}

export function buildCaptionPages(text, words, config) {
  if (!words?.length) return undefined;
  const { cardWords, cuts, limit } = captionCardWords(text, words, config);
  const tokens = [];
  let first = 0;
  for (const end of cuts) {
    const text = cardWords.slice(first, end).map((part) => part.text).join("");
    tokens.push({ first, end, text, startMs: cardWords[first].startMs, endMs: cardWords[end - 1].endMs });
    first = end;
  }

  const pages = [];
  let begin = 0;
  let pageText = tokens[0].text;
  function addPage(end) {
    pages.push({
      text: pageText, startMs: tokens[begin].startMs, endMs: tokens[end - 1].endMs,
      words: cardWords.slice(tokens[begin].first, tokens[end - 1].end),
    });
  }
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    const prior = tokens[i - 1];
    const joined = pageText + token.text;
    const naturalBreak = i - begin >= 2 && tokens.length - i >= 2
      && token.startMs - tokens[begin].startMs >= MIN_PHRASE_MS && PHRASE_END.test(pageText.trimEnd());
    if (token.startMs - prior.endMs >= CARD_PAUSE_MS || naturalBreak || i - begin >= MAX_TOKENS
      || visualLength(joined.trim()) > limit + 1e-9) {
      addPage(i);
      begin = i;
      pageText = token.text;
    } else pageText = joined;
  }
  addPage(tokens.length);
  return pages;
}

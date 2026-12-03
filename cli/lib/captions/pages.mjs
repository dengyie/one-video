import { visualLength } from "../core/text.mjs";
import { captionMaxChars, captionTokenCuts } from "./lines.mjs";

const OPEN_END = /[（(【\[《“‘「『]$/u;
const PHRASE_END = /[，,、：:；;。！？!?…][”’」』）)】\]》]*$/u;
export const CARD_PAUSE_MS = 180;
const MAX_TOKENS = 5;
const MIN_PHRASE_MS = 320;

export function buildCaptionPages(text, words, config) {
  if (!words?.length) return undefined;
  const portrait = config.height >= config.width * 1.5;
  const limit = Math.min(captionMaxChars(config), portrait ? 10 : 16);
  const { protectedCuts } = captionTokenCuts(text, limit, true);
  const tokens = [];
  let offset = 0;
  let first = 0;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    offset += word.text.length;
    if (i + 1 < words.length && (protectedCuts.has(offset) || OPEN_END.test(word.text.trimEnd()))) continue;
    const text = words.slice(first, i + 1).map((part) => part.text).join("");
    tokens.push({ first, end: i + 1, text, startMs: words[first].startMs, endMs: word.endMs });
    first = i + 1;
  }

  const pages = [];
  let begin = 0;
  let pageText = tokens[0].text;
  function addPage(end) {
    pages.push({
      text: pageText, startMs: tokens[begin].startMs, endMs: tokens[end - 1].endMs,
      words: words.slice(tokens[begin].first, tokens[end - 1].end),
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

// Narration text handling: visual / spoken length, TTS pronunciation, number extraction.
// Caption-line splitting lives in ../captions/lines.mjs.

// Visible width: CJK and full-width chars count 1, ASCII counts 0.55 (proportional fonts).
export function visualLength(s) {
  let n = 0;
  for (const ch of s) n += /[\u0000-ÿ]/.test(ch) ? 0.55 : 1;
  return n;
}

// Approximate spoken syllables: numbers read longer than they look ("2024" → 4, "3500" → 4),
// Latin letters are spelled or blended, punctuation is silent. Used for speech-rate checks.
export function spokenLength(s) {
  let n = 0;
  for (const ch of s) n += /\d/.test(ch) ? 1.6 : /[A-Za-z]/.test(ch) ? 0.6 : /[\p{Script=Han}%]/u.test(ch) ? 1 : 0;
  return n;
}

const BUILTIN_RULES = [
  [/(\d+(?:\.\d+)?)\s*%/g, "百分之$1"],
  // "x3" only on its own; 0x1F and the x86 / x64 / x32 architectures are names, not multipliers.
  [/(?<![A-Za-z0-9])(?:×|x(?!(?:86|64|32)(?!\d)))(\d+(?:\.\d+)?)(?![A-Za-z\d])/g, "$1倍"],
  // Ranges only with a tilde/en dash or a spaced hyphen; "2024-06" (date) and "-3" (negative) keep their reading.
  [/(\d)\s*[~～–]\s*(\d)/g, "$1到$2"],
  [/(\d)\s+-\s+(\d)/g, "$1到$2"],
  [/——|—/g, "，"],
  [/\bvs\.?\b/gi, "对比"],
];

// Text sent to TTS; the caption keeps the written form.
export function speakable(text, lexicon = {}) {
  let s = text;
  const keys = Object.keys(lexicon).sort((a, b) => b.length - a.length);
  for (const k of keys) s = s.split(k).join(lexicon[k]);
  for (const [re, rep] of BUILTIN_RULES) s = s.replace(re, rep);
  return s;
}

// Numeric claims in narration ("1.85万亿", "36年", "百分之61" is not matched — write digits).
export function extractNumbers(text) {
  const re = /\d+(?:[.,]\d+)*\s*(?:万亿|亿|万|千|百|%|倍|年|月|日|美元|元)?/g;
  return [...text.matchAll(re)].map((m) => m[0].replace(/\s+/g, ""));
}

const MAGNITUDE = { 万亿: 1e12, 亿: 1e8, 万: 1e4, 千: 1e3, 百: 1e2 };

// "1,000美元" → { value: 1000, unit: "美元", amount: 1000 }; amount applies Chinese magnitude units.
export function parseNumber(token) {
  const m = token.replace(/\s+/g, "").match(/^(\d+(?:[.,]\d+)*)(.*)$/);
  if (!m) return null;
  const value = Number(m[1].replace(/,/g, ""));
  return { value, unit: m[2], amount: value * (MAGNITUDE[m[2]] ?? 1) };
}

export const normalizeForMatch = (s) => s.replace(/[\s，,。！？!?；;、：:“”"'‘’（）()《》【】\-—…]/g, "");

export function copiesInTenThousands(value, unit) {
  const raw = String(value);
  if (unit !== "million pcs." || !/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) return null;
  const copies = Math.round(Number(raw.replaceAll(",", "")) * 100);
  return Number.isSafeInteger(copies) ? copies : null;
}

export const zhFactText = (text) => text
  .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, year, month, day) => `${year}年${Number(month)}月${Number(day)}日`)
  .replace(/(?<![\d.,-])(-?\d+(?:,\d{3})*(?:\.\d+)?)(?:(\s*(?:[–—~～－至到-]|[Tt][Oo])\s*)(-?\d+(?:,\d{3})*(?:\.\d+)?))?\s*million pcs\./g, (match, first, separator, last) => {
    const lower = copiesInTenThousands(first, "million pcs.");
    if (last === undefined) return lower === null ? match : `${lower}万份`;
    const upper = copiesInTenThousands(last, "million pcs.");
    if (lower === null || upper === null) return match;
    return lower <= upper ? `${lower}万到${upper}万份` : `${first}${separator}${upper}万份`;
  });

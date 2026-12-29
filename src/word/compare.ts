import { PRINTED } from "./units";

/**
 * Finds the text of the PDF that did not reach Word. TeX made the PDF, so it is the truth for every paper and class.
 *
 * Both texts become lists of words. A place counts as missing when a run of words of the PDF is nowhere in Word.
 * `known` also holds the text inside the pictures of the Word file, because that text is not lost.
 */
export interface PdfLine {
  text: string;
  /** Points from the top left of the page. */
  x: number;
  y: number;
  w: number;
  h: number;
}
export type PdfText = PdfLine[][];
export interface Gap {
  page: number;
  text: string;
  /** Where it starts in the PDF. */
  place: { x: number; y: number; w: number; h: number };
}
export interface Comparison {
  gaps: Gap[];
  /** Captions such as "Figure 3" that Word does not have. */
  captions: { page: number; name: string; place: Gap["place"] }[];
  /** Quantities such as 10 µm, and numbers of at least three digits, that Word does not have. */
  numbers: Gap[];
}

const RUN = 4; // words that have to follow each other
const SHORTEST = 8; // words of the smallest gap
const NEAR = 8; // words between two that belong together
const LETTER = "\\p{L}\\p{M}";
const WORD = new RegExp(`[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}]|[${LETTER}]{2,}`, "gu");
const BREAK = new RegExp(`([${LETTER}])[-\\u00ad\\u2010\\u2011]\\s*(?=[${LETTER}])`, "gu");
const DIVIDED = new RegExp(`[${LETTER}][-\\u00ad\\u2010\\u2011]$`, "u");
const STARTS = new RegExp(`^[${LETTER}]`, "u");

/** One form for a letter that programs write in different ways: ligatures, accents, capitals. */
const fold = (word: string) => word.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/đ/g, "d").replace(/ß/g, "ss").replace(/ı/g, "i");
/** A PDF writes some accents as a letter of their own, before or after the letter that they belong to. */
const clean = (text: string) => text.normalize("NFKC").replace(/\s?[\u00a8\u00b4\u02c6\u02dc\u02c7\u0060\u00b8]\s?(?=\p{L})/gu, "").replace(BREAK, "$1");
interface Word {
  key: string;
  from: number;
  to: number;
}
const wordsOf = (text: string): Word[] => [...text.matchAll(WORD)].map((m) => ({ key: fold(m[0]), from: m.index, to: m.index + m[0].length }));

/** Page heads and feet: lines at the edge of a page that come back on other pages, whatever number stands in them. */
function withoutHeads(pages: PdfText): PdfText {
  const key = (l: PdfLine) => fold(l.text).replace(/[^\p{L}]+/gu, " ").trim();
  const edge = (lines: PdfLine[]) => {
    const down = [...lines].sort((a, b) => a.y - b.y);
    return new Set([...down.slice(0, 2), ...down.slice(-2)]);
  };
  const seen = new Map<string, number>();
  for (const lines of pages) for (const k of new Set([...edge(lines)].map(key))) seen.set(k, (seen.get(k) ?? 0) + 1);
  return pages.map((lines) => {
    const at = edge(lines);
    return lines.filter((l) => !(at.has(l) && (seen.get(key(l)) ?? 0) > 1));
  });
}

/** One form for minus signs, micro signs and special spaces. */
const signs = (text: string) => text.normalize("NFKC").replace(/[\u2212\u2013\u2010\u2011]/g, "-").replace(/\u03bc/g, "\u00b5").replace(/\u03a9/g, "Ω").replace(/[\s\u200b]+/g, " ");
const UNIT = [...PRINTED].sort((a, b) => b.length - a.length).map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const NUMBER = new RegExp(`(?<![\\p{L}\\d]|\\d\\.)(\\d+(?:,\\d{3}(?!\\d))*(?:\\.\\d+)*)(?: ?(${UNIT})( ?-\\d(?![\\d.]))?(?![\\p{L}\\d]))?`, "gu");
/** Units that are also a word or a letter of mathematics. The number alone counts then. */
const VAGUE = /^(.|as|ms|at|ct|Pa|Hz|kn)$/;
/** The quantities and numbers of a text, read in the same way in both files. A key is "10µm", "919cm-1" or "0.0123". */
function numbersIn(text: string): { key: string; number: string; from: number; to: number }[] {
  return [...text.matchAll(NUMBER)].map((m) => {
    const number = m[1].replaceAll(",", "");
    const unit = m[2] && !(VAGUE.test(m[2]) && !/[%°]/.test(m[2]) && !m[3]);
    return { key: unit ? number + m[2] + (m[3] ?? "").trim() : number, number, from: m.index, to: m.index + (unit ? m[0].length : m[1].length) };
  });
}
const DAY = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b.{0,5}\b\d{4}\b/;
function lostNumbers(pages: PdfText, known: string, gaps: Gap[]): Gap[] {
  const spaced = signs(known);
  // (0.5,300) can be two numbers, and the issue of a journal prints as 40(5) or 40.5.
  const word = new Set(numbersIn(spaced).flatMap((n) => [n.key, n.number, ...spaced.slice(n.from, n.to).split(",")]));
  for (const m of spaced.matchAll(/(\d+) ?\((\d+)\)/g)) word.add(`${m[1]}.${m[2]}`);
  const all = spaced.replaceAll(" ", "");
  /** 10¹⁸ is 1018 in the text of a PDF, and some fonts have no dash for 503-508. */
  const joined = (n: string) => [...n].some((_, i) => i > 0 && new RegExp(`(?<![\\d.])${n.slice(0, i).replaceAll(".", "\\.")}(?: | ?- ?)${n.slice(i).replaceAll(".", "\\.")}(?!\\d)`).test(spaced));
  const seen = new Set<string>();
  const out: Gap[] = [];
  for (const [page, lines] of pages.entries())
    for (const line of lines) {
      const text = signs(line.text).trim();
      for (const { key, number, from, to } of numbersIn(text)) {
        if (key === number && number.replace(/\D/g, "").length < 3) continue;
        if (word.has(key) || seen.has(key)) continue;
        if (DAY.test(text) && number.length === 4) continue; // the day of the build
        if (joined(number) && (key === number || word.has(key.slice(number.length)) || all.includes(key))) continue;
        // A long number or an address can go on over the end of a line, and a word can touch a number.
        if ((from === 0 || to >= text.length - 1 || key !== number) && all.includes(key)) continue;
        if (gaps.some((g) => g.page === page + 1 && signs(g.text).includes(text.slice(from, to)))) continue; // the sentence is in the list
        seen.add(key);
        const shown = `${from > 40 ? "…" : ""}${text.slice(Math.max(0, from - 40), to + 25).trim()}`;
        out.push({ page: page + 1, text: `${text.slice(from, to)} in “${shown}”`, place: { x: line.x, y: line.y, w: line.w, h: line.h } });
        break; // one entry for a line
      }
    }
  return out;
}

/** Null when the PDF has no text that a program can read. `apart` is the same text for numbers, with the parts of formulas set apart. */
export function compare(pdf: PdfText, known: string, apart = known): Comparison | null {
  const own = wordsOf(clean(known)).map((w) => w.key);
  const runs = new Set<string>();
  const places = new Map<string, number[]>();
  for (let i = 0; i < own.length; i++) {
    runs.add(own.slice(i, i + RUN).join(" "));
    if (own[i].length > 3) places.get(own[i])?.push(i) ?? places.set(own[i], [i]);
  }

  // The whole PDF as one row of words, because a sentence goes on over a page.
  const row: (Word & { page: number })[] = [];
  const texts: { text: string; starts: number[]; lines: PdfLine[] }[] = [];
  for (const [page, lines] of withoutHeads(pdf).entries()) {
    let text = "";
    const starts: number[] = [];
    for (const line of lines) {
      const next = clean(line.text.trim());
      // A word that is divided at the end of the line.
      if (DIVIDED.test(text) && STARTS.test(next)) text = text.slice(0, -1);
      else if (text) text += " ";
      starts.push(text.length);
      text += next;
    }
    texts.push({ text, starts, lines });
    row.push(...wordsOf(text).map((w) => ({ ...w, page })));
  }
  if (row.length < 20) return null;

  const found = new Array<boolean>(row.length).fill(false);
  for (let i = 0; i + RUN <= row.length; i++)
    if (runs.has(row.slice(i, i + RUN).map((w) => w.key).join(" "))) found.fill(true, i, i + RUN);
  if (found.filter(Boolean).length < row.length / 4) return null; // a font without letters, or another document

  const place = (page: number, from: number) => {
    const { starts, lines } = texts[page];
    const { x, y, w, h } = lines[Math.max(0, starts.findLastIndex((s) => s <= from))];
    return { x, y, w, h };
  };
  const gaps: Gap[] = [];
  for (let i = 0; i < row.length; i++) {
    if (found[i]) continue;
    let end = i;
    while (end < row.length && !found[end]) end++;
    const words = row.slice(i, end);
    // Mathematics stands in another order in Word, and its names are short. Prose has long words.
    const long = words.filter((w) => w.key.length > 3).map((w) => w.key);
    // A sentence with formulas is in Word when its long words stand there close to each other, in the same order.
    const near = long.slice(1).filter((key, n) => places.get(long[n])?.some((a) => places.get(key)?.some((b) => b > a && b - a <= NEAR))).length;
    const { page, from } = words[0];
    const last = words.findLast((w) => w.page === page)!;
    const text = texts[page].text.slice(from, last.to);
    const signs = text.match(/[\p{Sm}\p{Script=Greek}{}\u2212]/gu)?.length ?? 0;
    if (words.length >= SHORTEST && signs < words.length * 0.25 && long.length >= words.length * 0.35 && near < (long.length - 1) * 0.5) {
      gaps.push({ page: page + 1, text, place: place(page, from) });
    }
    i = end;
  }

  const captions: Comparison["captions"] = [];
  const names = new Set([...known.matchAll(/(Figure|Table|Algorithm)\s+([A-Z]{0,2}\.?\d+(?:\.\d+)*|[IVXL]+(?![A-Za-z]))/gi)].map((m) => `${m[1]} ${m[2]}`.toLowerCase()));
  for (const [page, lines] of pdf.entries())
    for (const l of lines) {
      const m = /^\s*(Fig(?:ure|\.)|Table|Algorithm)\s*([A-Z]{0,2}\.?\d+(?:\.\d+)*)\s*(?:[:|]|\.\s+\p{Lu})/iu.exec(l.text) ?? /^\s*(TABLE)\s+([IVXL]+)\s*$/.exec(l.text);
      if (!m) continue;
      const name = `${/^fig/i.test(m[1]) ? "Figure" : m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()} ${m[2]}`;
      if (!names.has(name.toLowerCase()) && !captions.some((c) => c.name === name)) captions.push({ page: page + 1, name, place: { x: l.x, y: l.y, w: l.w, h: l.h } });
    }
  return { gaps, captions, numbers: lostNumbers(withoutHeads(pdf), apart, gaps) };
}

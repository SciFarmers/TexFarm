import type { Backend } from "../backend";
import type { BibEntry } from "../latex/project";
import { flatten } from "./flatten";
import { imageTag, inlineMath, lone, MATH, prepare, snippetTag, type Snippet } from "./prepare";
import { compare, type Comparison, type PdfText } from "./compare";
import { docxText, styleDocx } from "./style";
import { blocks, groups, replaceCommands, replaceEnvironments } from "./tex";

export interface ExportHooks {
  /** An image file of the project, drawn at a width in pixels. */
  image: (name: string) => Promise<HTMLCanvasElement>;
  /** The pages of a PDF, drawn at 300 dots per inch. */
  pages: (pdf: ArrayBuffer) => Promise<HTMLCanvasElement[]>;
  /** The text of a PDF, and of an image file of the project when it is a PDF. */
  text: (pdf: ArrayBuffer) => Promise<PdfText>;
  imageText: (name: string) => Promise<PdfText>;
  bib: (key: string) => BibEntry | undefined;
  progress: (step: string) => void;
}
/** Commands that only move or size text. They have no meaning in Word, so nobody has to look at them. */
const LAYOUT =
  /^\\(?:[!,;:>]|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|(?:small|med|big)skip|[vh]skip.*|(?:add)?vspace.*|(?:no)?indent|enspace|quad|qquad|space|raggedright|raggedleft|centering|(?:md|bf|up|it|sl|sc|rm|sf|tt)(?:series|shape|family)|(?:un)?boldmath|allowbreak|looseness.*|setlength.*|setcounter.*|counterwithin.*|fancyhead.*|fancyfoot.*|relax|ignorespaces|providecolor.*|fs\.\d+)\s*(?:\{\})?$/s;
const DPI = 300;
const TEXT_CM = 16;
const MARGIN = 72; // points around a snippet, for what sticks out of its box

const base64 = (blob: Blob) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok((r.result as string).split(",")[1]);
    r.onerror = () => no(r.error);
    r.readAsDataURL(blob);
  });
async function png(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("no image");
  return base64(blob);
}
/** Cut the white border off. Null for an empty page. */
function trim(canvas: HTMLCanvasElement): HTMLCanvasElement | null {
  const { width, height } = canvas;
  const px = new Uint32Array(canvas.getContext("2d")!.getImageData(0, 0, width, height).data.buffer);
  const blank = (p: number) => p >>> 24 === 0 || (p & 0xf8f8f8) === 0xf8f8f8;
  let [left, right, top, bottom] = [width, -1, height, -1];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (blank(px[y * width + x])) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  if (right < 0) return null;
  const out = document.createElement("canvas");
  [out.width, out.height] = [right - left + 9, bottom - top + 9];
  const c = out.getContext("2d")!;
  c.fillStyle = "#fff";
  c.fillRect(0, 0, out.width, out.height);
  c.drawImage(canvas, 4 - left, 4 - top);
  return out;
}

const plain = (text: PdfText) => text.flat().map((l) => l.text).join("\n");
/** The arguments of an unknown command that hold a sentence, such as \ABSTRACT{..} of a journal. Settings have no sentences. */
function words(command: string): string {
  const open = command.indexOf("{");
  return open < 0 ? "" : groups(command.slice(open)).filter((g) => /[A-Za-z]{2,}[,;:]?\s+[A-Za-z]{2,}[,;:]?\s+[A-Za-z]{2,}/.test(g)).join("\n\n");
}

/** One page for each snippet, as large as its content. It works in all engines and needs no package. */
function snippetDocument(preamble: string, local: string, list: Snippet[]): string {
  const page = (s: Snippet) =>
    [
      "\\begingroup\\makeatletter",
      `\\def\\@captype{${s.float}}\\makeatother`,
      "\\begin{lrbox}{\\texfarmbox}%",
      s.width ? `\\begin{minipage}{${s.width}}${s.tex}\n\\end{minipage}%` : `${s.tex}%`,
      "\\end{lrbox}\\texfarmship\\endgroup",
    ].join("\n");
  return `${preamble}
\\newsavebox\\texfarmbox
\\makeatletter
\\newcommand\\texfarmimage[2]{%
  \\ifx\\Ginput@path\\@undefined\\else\\let\\input@path\\Ginput@path\\fi
  \\@tempswafalse
  \\@for\\texfarmext:=\\@empty,\\Gin@extensions\\do{\\IfFileExists{#1\\texfarmext}{\\@tempswatrue}{}}%
  \\if@tempswa#2\\fi}
\\newcommand\\texfarmship{%
  \\ifdefined\\pdfpagewidth
    \\global\\pdfpagewidth=\\dimexpr\\wd\\texfarmbox+${2 * MARGIN}pt\\relax
    \\global\\pdfpageheight=\\dimexpr\\ht\\texfarmbox+\\dp\\texfarmbox+${2 * MARGIN}pt\\relax
  \\else
    \\global\\pagewidth=\\dimexpr\\wd\\texfarmbox+${2 * MARGIN}pt\\relax
    \\global\\pageheight=\\dimexpr\\ht\\texfarmbox+\\dp\\texfarmbox+${2 * MARGIN}pt\\relax
  \\fi
  \\hoffset=-1in \\voffset=-1in
  \\shipout\\vbox{\\kern${MARGIN}pt\\hbox{\\kern${MARGIN}pt\\copy\\texfarmbox}}}
\\makeatother
\\begin{document}
% Only the pages of \\texfarmship go out. What an error leaves in the text is thrown away.
\\output={\\setbox0=\\box255 \\deadcycles=0 }
${local}
${list.map(page).join("\n")}
\\end{document}
`;
}

/**
 * Write a .docx with the numbers of the last build. Gives the place of the file, and what is missing from the Word file.
 * A part that cannot be converted never stops the export: TeX draws it, and if that fails too, Word gets a note.
 */
export async function exportWord(p: Backend, main: string, engine: string, dest: string, hooks: ExportHooks): Promise<{ saved: string; missing: string[]; check: Comparison | null }> {
  const folder = main.includes("/") ? main.slice(0, main.lastIndexOf("/") + 1) : "";
  hooks.progress("Reading…");
  const [sources, build] = await Promise.all([p.readSources(), p.wordBegin(main)]);
  const paper = flatten(sources[main], (path) => sources[folder + path] ?? sources[path]);
  const printed = await p.readPdf(main).then(hooks.text).catch(() => null); // no PDF, no check
  const { head, body: prepared, images, snippets, missing: lost } = prepare(paper, { ...build, printed: printed ? plain(printed) : "" }, hooks.bib);
  const missing = new Set(lost);
  let body = prepared;

  hooks.progress("Images…");
  for (const [id, name] of images) {
    try {
      await p.wordFigure(id, await png(await hooks.image(name)));
    } catch {
      // Another format, or a folder that only TeX knows. TeX can still draw it.
      const n = snippets.push({ tex: lone(name, "width=\\linewidth"), width: "\\textwidth", float: "figure", what: name }) - 1;
      body = body.replace(new RegExp(`\\\\includegraphics\\[width=[^\\]]*\\]\\{figures/${id}\\.png\\}`, "g"), () => snippetTag(n));
    }
  }

  // Settings of drawings that stand in the text, whole even when they fill many lines.
  const settings: string[] = [];
  for (const [names, args] of [[/^(tikzset|pgfplotsset|usetikzlibrary|usepgfplotslibrary)$/, 1], [/^colorlet$/, 2], [/^definecolor$/, 3]] as const)
    replaceCommands(paper.definitions, names, (c) => (settings.push(paper.definitions.slice(c.from, c.to)), null), args);
  const local = settings.filter((s) => !paper.preamble.includes(s)).join("\n");
  /** The text in the drawings, which is a picture in Word. */
  const drawn: string[] = [];
  const draw = async (list: Snippet[]) => {
    const pdf = await p.wordRender(main, engine, snippetDocument(paper.preamble, local, list));
    drawn.push(plain(await hooks.text(pdf.slice(0)).catch(() => [])));
    return hooks.pages(pdf);
  };
  /**
   * One page for each snippet, or null. An error in one of them changes the number of pages.
   * Then each half goes alone, so a few bad ones among many cost only a few runs.
   */
  let preambleWorks: boolean | null = null;
  const drawAll = async (list: Snippet[]): Promise<(HTMLCanvasElement | null)[]> => {
    const pages = await draw(list).catch(() => []);
    if (pages.length === list.length) return pages;
    preambleWorks ??= await draw([{ tex: "x", width: null, float: "figure", what: "" }]).then((c) => c.length === 1, () => false);
    if (list.length === 1 || !preambleWorks) return list.map(() => null);
    const middle = list.length >> 1;
    return [...(await drawAll(list.slice(0, middle))), ...(await drawAll(list.slice(middle)))];
  };
  /** Draw snippets from number `from` on, and put them into a text. */
  const place = async (text: string, from: number): Promise<string> => {
    const list = snippets.slice(from);
    if (!list.length) return text;
    hooks.progress("Drawings…");
    const pages = await drawAll(list);
    for (const [i, s] of list.entries()) {
      const canvas = pages[i] && trim(pages[i]!);
      let tag = `\\textbf{[Not converted: ${s.what.replace(/[\\{}$&#^_%~]/g, " ")}]}`;
      if (canvas) {
        const cm = Math.min(TEXT_CM, (canvas.width / DPI) * 2.54);
        await p.wordFigure(`snippet-${from + i}`, await png(canvas));
        tag = imageTag(`snippet-${from + i}`, `${cm.toFixed(2)}cm`);
      } else {
        if (!s.text) missing.add(s.what);
        if (s.quiet) tag = s.text ?? "";
      }
      text = text.replaceAll(snippetTag(from + i), () => tag);
    }
    return text;
  };
  body = await place(body, 0);

  hooks.progress("Converting…");
  let start = head;
  const convert = (text: string) => p.wordConvert(`\\documentclass{article}\\usepackage{amsmath,amssymb}\\usepackage{hyperref}\n${start}\n\\begin{document}\n${text}\n\\end{document}\n`);
  const works = (text: string) => convert(text).then(() => true, () => false);
  let result = await convert(body).catch(() => null);
  if (!result && head) {
    if (!(await works("text"))) start = "";
    result = await convert(body).catch(() => null);
  }
  if (!result) {
    // Pandoc stops at the first thing that it cannot read. Find those paragraphs, and let TeX draw them.
    const parts = blocks(body);
    const search = async (from: number, to: number): Promise<number[]> => {
      if (await works(parts.slice(from, to).join("\n\n"))) return [];
      if (to - from === 1) return [from];
      const middle = (from + to) >> 1;
      return [...(await search(from, middle)), ...(await search(middle, to))];
    };
    const first = snippets.length;
    for (const i of await search(0, parts.length)) {
      const text = parts[i].replace(/^\s*[A-Z]+PARA /, "");
      parts[i] = snippetTag(snippets.push({ tex: text, width: "\\textwidth", float: "figure", what: `the paragraph "${text.trim().slice(0, 50)}…"` }) - 1);
    }
    body = await place(parts.join("\n\n"), first);
    for (const s of snippets.slice(first)) missing.add(`${s.what} is a picture`); // it can be read, but not edited
    result = await convert(body);
  }
  // Commands of packages that pandoc does not know, such as \qty or \faIcon. TeX draws them inside the line.
  const first = snippets.length;
  const prose = new Set<string>();
  let again = body;
  for (const s of new Set(result.skipped.map((s) => s.trim()))) {
    const command = /^\\([A-Za-z]+)(?=[[{]|$)/.exec(s)?.[1];
    if (!command || /^(begin|end)$/.test(command)) continue;
    const at = new RegExp(`${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z])`, "g");
    // Prose in an unknown command is text and no drawing.
    if (words(s).length > 60) {
      again = replaceCommands(again, new RegExp(`^${command}$`), (c) => c.args[0]);
      prose.add(command);
      continue;
    }
    // A picture inside a formula would spoil all of it. Those are drawn whole, below.
    const hidden: string[] = [];
    const hide = (t: string) => `\x06${hidden.push(t) - 1}\x06`;
    const text = inlineMath(replaceEnvironments(again, MATH, (e) => hide(e.source)), (m) => hide(`$${m}$`), hide);
    if (!at.test(text)) continue;
    again = text.replace(at, () => snippetTag(snippets.length)).replace(/\x06(\d+)\x06/g, (_, n) => hidden[Number(n)]);
    snippets.push({ tex: `\\ifdefined\\${command} ${s}\\fi`, width: null, float: "figure", what: s, quiet: true, text: words(s) });
  }
  // Formulas that pandoc would leave as TeX code. A picture is the last way out.
  if (result.formulas.length) {
    const bare = (t: string) => t.replace(/^\s*(?:\$\$?|\\[[(])|(?:\$\$?|\\[\])])\s*$/g, "").replace(/\\(?:begin|end)\{(?:equation|align|gather|multline|eqnarray|alignat|flalign|displaymath|aligned|gathered|split)\*?\}(?:\{\d+\})?|\s+/g, "");
    const failed = new Set(result.formulas.map(bare));
    const before = snippets.length;
    const picture = (source: string, tex: string, width: string | null) => (failed.has(bare(source)) ? snippetTag(snippets.push({ tex, width, float: "figure", what: source }) - 1) : source);
    // The number stands in the formula already, so a star keeps TeX from adding one.
    const star = (source: string, env: string) => (env === "displaymath" ? source : source.replaceAll(`{${env}}`, `{${env.replace("*", "")}*}`));
    again = replaceEnvironments(again, MATH, (e) => picture(e.source, star(e.source, e.env), "\\textwidth"));
    again = inlineMath(again, (m) => picture(`$${m}$`, `$${m}$`, null), (m) => picture(m, `$\\displaystyle ${m.slice(2, -2).trim()}$`, null));
    const drawn = snippets.length - before;
    if (drawn) missing.add(`${drawn} formula${drawn > 1 ? "s are pictures" : " is a picture"}`);
  }
  if (snippets.length > first || prose.size) {
    again = await place(again, first);
    const drawn = await convert(again).catch(() => null);
    if (drawn) result = drawn;
  }
  if (result.formulas.length) missing.add(`${result.formulas.length} formula${result.formulas.length > 1 ? "s are" : " is"} left as TeX code, such as ${result.formulas[0].slice(0, 60)}`);
  hooks.progress("Layout…");
  const styled = styleDocx(Uint8Array.from(atob(result.docx), (c) => c.charCodeAt(0)));
  const saved = await p.wordSave(dest, await base64(new Blob([styled as BlobPart])));
  // The text inside an unknown environment is kept, so its name is not a loss.
  result.skipped.filter((s) => !/^\\(begin|end)\{/.test(s)).forEach((s) => missing.add(s.trim()));

  hooks.progress("Checking…");
  const check = await (async () => {
    if (!printed) return null;
    for (const name of images.values()) drawn.push(plain(await hooks.imageText(name).catch(() => [])));
    const pictures = drawn.join("\n");
    return compare(printed, `${docxText(styled)}\n${pictures}`, `${docxText(styled, true)}\n${pictures}`);
  })().catch(() => null); // the file is saved, so a check that fails costs nothing
  return { saved, missing: [...missing].filter((m) => !LAYOUT.test(m)), check };
}

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/**
 * Lays out the .docx of pandoc like a paper: A4, Times New Roman, a centred title block, small captions,
 * hanging references, and tables with lines above, below and under the head only.
 * prepare.ts marks the paragraphs, and the marker words go away here.
 */
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const FONT = "Times New Roman";
const TEXT_WIDTH = 16; // cm, A4 without the margins
const TABLE_SIZE = 11; // points
const CODE_SIZE = 8.5; // about 95 letters in a line
const WIDE_TABLE_SIZE = 8; // for a table that is wider than the text

/** Word refuses or repairs a file whose properties are not in this order. */
const ORDER: Record<string, string[]> = {
  rPr: "rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign".split(" "),
  pPr: "pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens spacing ind contextualSpacing jc textAlignment outlineLvl rPr sectPr".split(" "),
  tblPr: "tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook".split(" "),
  tcPr: "cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign".split(" "),
  sectPr: "headerReference footerReference footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols".split(" "),
  style: "name aliases basedOn next link autoRedefine hidden uiPriority semiHidden unhideWhenUsed qFormat locked personal personalCompose personalReply rsid pPr rPr tblPr trPr tcPr tblStylePr".split(" "),
};
type Attrs = Record<string, string | number>;
const kids = (el: Element, tag?: string) => [...el.children].filter((c) => c.namespaceURI === W && (!tag || c.localName === tag));
const kid = (el: Element, tag: string) => kids(el, tag)[0] as Element | undefined;
const all = (el: Element, tag: string) => [...el.getElementsByTagNameNS(W, tag)];
const attr = (el: Element | undefined, name: string) => el?.getAttributeNS(W, name) ?? null;

function make(owner: Element, tag: string, attrs: Attrs = {}): Element {
  const el = owner.ownerDocument.createElementNS(W, `w:${tag}`);
  for (const [k, v] of Object.entries(attrs)) el.setAttributeNS(W, `w:${k}`, String(v));
  return el;
}
/** The child of a properties element, made at its right place when it is missing. `attrs` are set on it. */
function put(parent: Element, tag: string, attrs: Attrs = {}): Element {
  let el = kid(parent, tag);
  if (!el) {
    el = make(parent, tag);
    const order = ORDER[parent.localName] ?? [];
    const later = new Set(order.slice(order.indexOf(tag) + 1));
    parent.insertBefore(el, order.includes(tag) ? (kids(parent).find((c) => later.has(c.localName)) ?? null) : null);
  }
  for (const [k, v] of Object.entries(attrs)) el.setAttributeNS(W, `w:${k}`, String(v));
  return el;
}
function replace(parent: Element, tag: string, attrs: Attrs = {}): Element {
  kids(parent, tag).forEach((c) => c.remove());
  return put(parent, tag, attrs);
}
/** Paragraph and run properties are the first child of their element. */
function props(el: Element, tag: "pPr" | "rPr" | "tcPr" | "trPr"): Element {
  if (el.localName === "style") return put(el, tag);
  let p = kid(el, tag);
  if (!p) el.insertBefore((p = make(el, tag)), el.firstChild);
  return p;
}
const cm = (n: number) => Math.round((n * 360000) / 635); // twentieths of a point
const M = "http://schemas.openxmlformats.org/officeDocument/2006/math";
/** The text with its mathematics. */
const fullText = (el: Element) => [...el.getElementsByTagName("*")].map((n) => (n.localName === "t" && (n.namespaceURI === W || n.namespaceURI === M) ? n.textContent : n.localName === "br" ? " " : "")).join("").replace(/\s+/g, " ").trim();

/** A field of Word: a code, and the text that shows until Word works it out. */
function field(owner: Element, code: string, shown: Element[] = []): Element[] {
  const run = (child: Element) => {
    const r = make(owner, "r");
    r.append(child);
    return r;
  };
  const instruction = make(owner, "instrText");
  instruction.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
  instruction.textContent = ` ${code} `;
  const mark = (type: string) => run(make(owner, "fldChar", { fldCharType: type }));
  return [mark("begin"), run(instruction), mark("separate"), ...shown, mark("end")];
}

/** Fill a list of contents, figures or tables. The names stand there at once, and Word adds the page numbers. */
function fillList(p: Element, code: string, entries: { p: Element; level: number }[], bookmark: (p: Element) => string) {
  const rows = entries.map(({ p: target, level }) => {
    const row = make(p, "p");
    layout(row, { align: "left", before: level ? 0 : 3, after: 0, first: 0, sides: [level * 0.6, 0], lines: 1.15 });
    put(props(row, "pPr"), "tabs").append(make(p, "tab", { val: "right", leader: "dot", pos: cm(TEXT_WIDTH) }));
    const link = make(p, "hyperlink", { anchor: bookmark(target), history: 1 });
    const name = make(p, "r");
    setText(name, fullText(target));
    const tab = make(p, "r");
    tab.append(make(p, "tab"));
    link.append(name, tab, ...field(p, `PAGEREF ${link.getAttributeNS(W, "anchor")} \\h`));
    row.append(link);
    return row;
  });
  if (!rows.length) return;
  const [begin, instruction, separate, end] = field(p, code);
  rows[0].insertBefore(begin, rows[0].children[1]);
  begin.after(instruction, separate);
  rows.at(-1)!.append(end);
  p.after(...rows);
}
const toggle = (rPr: Element, tag: string, on: boolean) => replace(rPr, tag, on ? {} : { val: 0 });

function setFont(style: Element, size?: number, bold?: boolean, italic?: boolean) {
  const rPr = props(style, "rPr");
  replace(rPr, "rFonts", { ascii: FONT, hAnsi: FONT, cs: FONT, eastAsia: FONT });
  if (size) put(rPr, "sz", { val: size * 2 });
  if (bold !== undefined) toggle(rPr, "b", bold);
  if (italic !== undefined) toggle(rPr, "i", italic);
  replace(rPr, "color", { val: "000000" });
}
interface Layout {
  align: "both" | "center" | "left";
  before: number;
  after: number;
  /** Indent of the first line, left and right side, in cm. */
  first?: number;
  sides?: [number, number];
  lines: number;
}
function layout(el: Element, o: Layout) {
  const pPr = props(el, "pPr");
  put(pPr, "jc", { val: o.align });
  put(pPr, "spacing", { before: o.before * 20, after: o.after * 20, line: Math.round(o.lines * 240), lineRule: "auto" });
  if (o.first !== undefined || o.sides) {
    const ind = put(pPr, "ind");
    if (o.first !== undefined) {
      for (const a of ["firstLine", "hanging"]) ind.removeAttributeNS(W, a);
      ind.setAttributeNS(W, o.first < 0 ? "w:hanging" : "w:firstLine", String(cm(Math.abs(o.first))));
    }
    if (o.sides) put(pPr, "ind", { left: cm(o.sides[0]), right: cm(o.sides[1]) });
  }
}

const textOf = (el: Element) =>
  [...el.getElementsByTagNameNS(W, "*")].map((n) => (n.localName === "t" ? n.textContent : n.localName === "tab" && n.parentElement?.localName === "r" ? "\t" : n.localName === "br" ? "\n" : "")).join("");
function setText(run: Element, text: string) {
  kids(run).forEach((c) => c.localName !== "rPr" && c.remove());
  if (!text) return;
  const t = make(run, "t");
  t.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
  t.textContent = text;
  run.append(t);
}
function stripMarker(p: Element, marker: string) {
  const runs = all(p, "r"); // also those inside a link
  const run = runs.find((r) => textOf(r).includes(marker));
  if (run) setText(run, textOf(run).replace(`${marker} `, "").replace(marker, ""));
  for (const r of runs) {
    const text = textOf(r);
    if (text.trim()) return setText(r, text.trimStart());
    if (!kids(r).some((c) => !["rPr", "t"].includes(c.localName))) setText(r, "");
  }
}

/** Widths that sum to at most `room`. Narrow columns keep theirs, and the others share by the root of their width, so one long column does not squeeze the rest. */
export function fitWidths(natural: number[], room: number): number[] {
  if (natural.reduce((a, b) => a + b, 0) <= room) return natural;
  const fixed = new Map<number, number>();
  for (;;) {
    const wide = natural.map((_, c) => c).filter((c) => !fixed.has(c));
    const rest = room - [...fixed.values()].reduce((a, b) => a + b, 0);
    const total = wide.reduce((n, c) => n + Math.sqrt(natural[c]), 0);
    const share = (c: number) => (rest * Math.sqrt(natural[c])) / total;
    const narrow = wide.filter((c) => natural[c] <= share(c));
    if (!narrow.length) return natural.map((_, c) => fixed.get(c) ?? share(c));
    narrow.forEach((c) => fixed.set(c, natural[c]));
  }
}

function styleTable(tbl: Element, cellStyle: string) {
  const tblPr = put(tbl, "tblPr");
  // prepare.ts writes the number of head rows into the first cell.
  let heads = 0;
  const mark = all(tbl, "t").find((t) => /^HEADROWS\d+/.test(t.textContent ?? ""));
  if (mark) {
    heads = Number(/\d+/.exec(mark.textContent!)![0]);
    mark.textContent = mark.textContent!.replace(/^HEADROWS\d+ ?/, "");
    const next = mark.closest("*")?.parentElement?.nextElementSibling;
    if (!mark.textContent && next && !textOf(next).trim()) next.remove();
  }
  const rows = kids(tbl, "tr").map((tr) => {
    let column = 0;
    return {
      tr,
      cells: kids(tr, "tc").map((tc) => {
        const pr = kid(tc, "tcPr");
        const span = Number(attr(pr && kid(pr, "gridSpan"), "val") ?? 1);
        const cell = { tc, column, span, length: kids(tc, "p").map(textOf).join("\n").length };
        column += span;
        return cell;
      }),
    };
  });
  const columns = Math.max(...rows.map((r) => r.cells.reduce((n, c) => n + c.span, 0)), 0);
  if (!columns) return;
  // The longest text of each column gives its width, so nothing wraps. A table that is too wide gets a smaller font.
  const longest = Array.from({ length: columns }, (_, c) => Math.max(0, ...rows.flatMap((r) => r.cells.filter((x) => x.column === c && x.span === 1).map((x) => x.length))));
  let natural = longest.map((n) => 0.21 * n + 0.8);
  const wide = natural.reduce((a, b) => a + b, 0) > TEXT_WIDTH;
  const size = wide ? WIDE_TABLE_SIZE : TABLE_SIZE;
  if (wide) natural = longest.map((n) => (0.21 * n * size) / TABLE_SIZE + 0.4);
  const widths = fitWidths(natural, TEXT_WIDTH).map((x) => Math.trunc(x * 567));

  put(tblPr, "jc", { val: "center" });
  put(tblPr, "tblW", { type: "dxa", w: widths.reduce((a, b) => a + b, 0) });
  replace(tblPr, "tblLayout", { type: "fixed" });
  const line = (sz: number) => ({ val: "single", sz, space: 0, color: "000000" });
  const borders = replace(tblPr, "tblBorders");
  for (const side of ["top", "left", "bottom", "right", "insideH", "insideV"]) borders.append(make(tbl, side, side === "top" || side === "bottom" ? line(12) : { val: "nil" }));
  kid(tbl, "tblGrid") && kids(kid(tbl, "tblGrid")!, "gridCol").forEach((g, c) => widths[c] !== undefined && g.setAttributeNS(W, "w:w", String(widths[c])));

  rows.forEach(({ tr, cells }, i) => {
    const trPr = props(tr, "trPr");
    kids(trPr, "tblHeader").forEach((x) => x.remove());
    if (i < heads) trPr.append(make(tr, "tblHeader")); // Word repeats it on each page
    if (wide) trPr.prepend(make(tr, "cantSplit"));
    for (const { tc, column, span } of cells) {
      const tcPr = props(tc, "tcPr");
      put(tcPr, "tcW", { type: "dxa", w: widths.slice(column, column + span).reduce((a, b) => a + b, 0) });
      if (!wide) replace(tcPr, "noWrap");
      if (i === heads - 1) replace(tcPr, "tcBorders").append(make(tc, "bottom", line(6)));
      for (const p of kids(tc, "p")) {
        const pPr = props(p, "pPr");
        put(pPr, "pStyle", { val: cellStyle });
        const left = span === 1 && (column === 0 || wide || (column === 1 && columns === 4));
        layout(p, { align: left ? "left" : "center", before: 2, after: 2, first: 0, lines: 1 });
        for (const r of all(p, "r")) {
          const rPr = props(r, "rPr");
          put(rPr, "sz", { val: size * 2 });
          if (i < heads && !kid(rPr, "b")) toggle(rPr, "b", false);
        }
      }
    }
  });
  tbl.after(make(tbl, "p")); // room between the table and the next paragraph
}

/** A page number at the bottom of each page, which a list of contents needs. */
function pageNumbers(files: Record<string, Uint8Array>, page: Element) {
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const part = (name: string, find: string, add: string) => (files[name] = strToU8(strFromU8(files[name]).replace(find, () => `${add}${find}`)));
  const run = (inner: string) => `<w:r><w:rPr><w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}"/><w:sz w:val="20"/></w:rPr>${inner}</w:r>`;
  const mark = (type: string) => run(`<w:fldChar w:fldCharType="${type}"/>`);
  files["word/footer-pages.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr xmlns:w="${W}"><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${mark("begin")}${run('<w:instrText xml:space="preserve"> PAGE </w:instrText>')}${mark("separate")}${run("<w:t>1</w:t>")}${mark("end")}</w:p></w:ftr>`);
  part("[Content_Types].xml", "</Types>", '<Override PartName="/word/footer-pages.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>');
  part("word/_rels/document.xml.rels", "</Relationships>", `<Relationship Id="rIdPages" Type="${R}/footer" Target="footer-pages.xml"/>`);
  const footer = replace(page, "footerReference", { type: "default" });
  footer.setAttributeNS(R, "r:id", "rIdPages");
}

/** The text of a .docx, one line for each paragraph. */
export function docxText(docx: Uint8Array, apart = false): string {
  const files = unzipSync(docx, { filter: (f) => /^word\/(document|footnotes|endnotes)\.xml$/.test(f.name) });
  return Object.values(files).flatMap((f) => all(new DOMParser().parseFromString(strFromU8(f), "application/xml").documentElement, "p")).map((p) => {
    // A raised mark is not a part of the word before it.
    for (const v of all(p, "vertAlign")) for (const t of all(v.parentElement!.parentElement!, "t")) t.textContent = ` ${t.textContent} `;
    // With `apart`, the parts of a formula are not one number: a root, an index or a fraction.
    if (apart) for (const name of ["sup", "sub", "num", "den", "deg", "e", "mc", "me"]) for (const part of p.getElementsByTagNameNS("*", name)) for (const t of [...part.getElementsByTagNameNS("*", "t")].slice(0, 1)) t.textContent = ` ${t.textContent}`;
    return fullText(p);
  }).join("\n");
}
export function styleDocx(docx: Uint8Array): Uint8Array {
  const files = unzipSync(docx);
  const open = (name: string) => new DOMParser().parseFromString(strFromU8(files[name]), "application/xml");
  const close = (name: string, d: Document) => (files[name] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${new XMLSerializer().serializeToString(d.documentElement)}`));

  const styles = open("word/styles.xml");
  const named = new Map(all(styles.documentElement, "style").map((s) => [(attr(kid(s, "name"), "val") ?? "").toLowerCase(), s]));
  const id = (name: string) => attr(named.get(name), "styleId") ?? undefined;
  for (const name of ["normal", "body text", "first paragraph", "compact"]) {
    const s = named.get(name);
    if (!s) continue;
    setFont(s, 11);
    layout(s, { align: "both", before: 0, after: 0, lines: 1.5, first: name === "body text" ? 0.6 : name === "first paragraph" ? 0 : undefined });
  }
  for (const [name, size, before, after] of [["heading 1", 14, 18, 8], ["heading 2", 12, 12, 6], ["heading 3", 11, 10, 4]] as const) {
    const s = named.get(name);
    if (!s) continue;
    setFont(s, size, true, false);
    layout(s, { align: "left", before, after, lines: 1 });
    replace(props(s, "pPr"), "keepNext");
  }
  const listing = named.get("source code");
  if (listing) {
    layout(listing, { align: "left", before: 6, after: 6, first: 0, lines: 1 });
  }
  const code = named.get("verbatim char");
  if (code) put(props(code, "rPr"), "sz", { val: 20 });
  const link = named.get("hyperlink");
  if (link) {
    replace(props(link, "rPr"), "color", { val: "000000" });
    replace(props(link, "rPr"), "u", { val: "none" });
  }
  close("word/styles.xml", styles);

  const doc = open("word/document.xml");
  const body = kid(doc.documentElement, "body")!;
  const page = put(body, "sectPr");
  for (const s of new Set([page, ...all(body, "sectPr")])) {
    put(s, "pgSz", { w: cm(21), h: cm(29.7) });
    put(s, "pgMar", { left: cm(2.5), right: cm(2.5), top: cm(2.5), bottom: cm(2.5) });
  }
  const first = id("first paragraph") ?? "FirstParagraph";
  let title = "";
  let author = "";
  let breakNext = false;
  const lists: { p: Element; name: string }[] = [];
  const captions: Record<string, Element[]> = { Figure: [], Table: [] };
  const block = (p: Element, marker: string, size: number, o: Layout) => {
    if (marker) stripMarker(p, marker);
    put(props(p, "pPr"), "pStyle", { val: first });
    layout(p, o);
    if (size) all(p, "r").forEach((r) => put(props(r, "rPr"), "sz", { val: size * 2 }));
  };
  // Code stays on the left, or Word would stretch each line. Its colours are styles with a size of their own.
  const codeId = id("source code");
  for (const p of all(body, "p")) if (codeId && attr(kid(p, "pPr") && kid(kid(p, "pPr")!, "pStyle"), "val") === codeId) all(p, "r").forEach((r) => put(props(r, "rPr"), "sz", { val: CODE_SIZE * 2 }));
  for (const p of kids(body, "p")) {
    const text = textOf(p);
    if (breakNext && text.trim()) {
      replace(props(p, "pPr"), "pageBreakBefore");
      breakNext = false;
    }
    const marker = /^(PAGEBREAK|TITLEPARA|AUTHORPARA|AFFILPARA|ABSTRACTTITLE|ABSTRACTPARA|CAPTIONPARA|NOTEPARA|BIBPARA|LISTPARA)/.exec(text)?.[1];
    if (marker === "PAGEBREAK") {
      p.remove();
      breakNext = true;
    } else if (marker === "TITLEPARA") {
      block(p, marker, 17, { align: "center", before: 24, after: 14, first: 0, lines: 1.15 });
      title = textOf(p).trim();
    } else if (marker === "AUTHORPARA") {
      block(p, marker, 12, { align: "center", before: 0, after: 6, first: 0, lines: 1.15 });
      author = textOf(p).split(/\d/)[0].trim();
    } else if (marker === "AFFILPARA") block(p, marker, 10, { align: "center", before: 0, after: 2, first: 0, lines: 1.15 });
    else if (marker === "ABSTRACTTITLE") {
      block(p, marker, 10, { align: "center", before: 18, after: 4, first: 0, lines: 1.15 });
      kids(p, "r").forEach((r) => toggle(props(r, "rPr"), "b", true));
    } else if (marker === "ABSTRACTPARA") block(p, marker, 10, { align: "both", before: 0, after: 6, first: 0, sides: [1, 1], lines: 1.15 });
    else if (marker === "CAPTIONPARA") {
      block(p, marker, 10, { align: "both", before: 4, after: 12, first: 0, lines: 1.15 });
      if (p.nextElementSibling?.localName === "tbl" || (p.nextElementSibling && all(p.nextElementSibling, "drawing").length && /^CAPTIONPARA\s+(Table|Algorithm)/.test(text))) replace(props(p, "pPr"), "keepNext"); // it stands above its table
      const kind = /^CAPTIONPARA\s+(Figure|Table) [\w.]+:/.exec(text)?.[1];
      if (kind) captions[kind].push(p);
    } else if (marker === "LISTPARA") {
      block(p, marker, 14, { align: "left", before: 18, after: 8, first: 0, lines: 1 });
      kids(p, "r").forEach((r) => toggle(props(r, "rPr"), "b", true));
      lists.push({ p, name: textOf(p).trim() });
    } else if (marker === "NOTEPARA") block(p, marker, 9, { align: "both", before: 2, after: 10, first: 0, lines: 1.15 });
    else if (marker === "BIBPARA") block(p, marker, 0, { align: "both", before: 0, after: 3, first: -0.8, sides: [0.8, 0], lines: 1.15 });
    else if (all(p, "drawing").length && !text.trim()) {
      block(p, "", 0, { align: "center", before: 12, after: 0, first: 0, lines: 1 });
      replace(props(p, "pPr"), "keepNext");
    } else if (text.startsWith("Keywords:")) put(props(p, "pPr"), "ind", { firstLine: 0 });
  }
  const cellStyle = id("compact") ?? first;
  kids(body, "tbl").forEach((t) => styleTable(t, cellStyle));
  if (lists.length) {
    let marks = 0;
    const known = new Map<Element, string>();
    const bookmark = (p: Element) => {
      const name = known.get(p) ?? `_Toc9${String(++marks).padStart(5, "0")}`;
      if (known.has(p)) return name;
      known.set(p, name);
      const pPr = kid(p, "pPr");
      const start = make(p, "bookmarkStart", { id: 900000 + marks, name });
      pPr ? pPr.after(start) : p.prepend(start);
      p.append(make(p, "bookmarkEnd", { id: 900000 + marks }));
      return name;
    };
    const levels = [1, 2, 3].map((n) => id(`heading ${n}`));
    const headings = kids(body, "p").map((p) => ({ p, level: levels.indexOf(attr(kid(p, "pPr") && kid(kid(p, "pPr")!, "pStyle"), "val") ?? "-") })).filter((x) => x.level >= 0);
    for (const { p, name } of lists) {
      const kind = /Figures|Tables/.exec(name)?.[0].slice(0, -1);
      if (!kind) fillList(p, 'TOC \\o "1-3" \\h \\z \\u', headings, bookmark);
      else fillList(p, `TOC \\h \\z \\c "${kind}"`, captions[kind].map((c) => ({ p: c, level: 0 })), bookmark);
    }
    // A hidden counter in each caption tells Word what belongs to the lists. The printed number stays the one of the PDF.
    for (const [kind, list] of Object.entries(captions)) for (const p of list) {
        const runs = field(p, `SEQ ${kind} \\h`);
        for (const r of runs) for (const [tag, val] of [["color", "FFFFFF"], ["sz", 2]] as const) put(props(r, "rPr"), tag, { val }); // other programs show the counter
        p.append(...runs);
      }
    pageNumbers(files, page);
    const settings = open("word/settings.xml");
    const root = settings.documentElement;
    const later = kids(root).find((c) => /^(hdrShapeDefaults|footnotePr|endnotePr|compat|docVars|rsids|themeFontLang|clrSchemeMapping|decimalSymbol|listSeparator)$/.test(c.localName));
    root.insertBefore(make(root, "updateFields", { val: "true" }), later ?? null);
    close("word/settings.xml", settings);
  }
  close("word/document.xml", doc);

  const core = files["docProps/core.xml"] && open("docProps/core.xml");
  if (core) {
    const DC = "http://purl.org/dc/elements/1.1/";
    for (const [tag, value] of [["title", title], ["creator", author]]) {
      const el = core.getElementsByTagNameNS(DC, tag)[0] ?? core.documentElement.appendChild(core.createElementNS(DC, `dc:${tag}`));
      el.textContent = value;
    }
    close("docProps/core.xml", core);
  }
  return zipSync(files);
}

import { EditorState, StateEffect, StateField, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import katex from "katex";
import "katex/dist/katex.min.css";
import { shortCite, type ProjectIndex } from "./latex/project";
import { parseTable, type Row } from "./latex/table";
import type { Target } from "./latex/target";
import type { Spot } from "./quick";
import { argsAfter, MATH_ENVS, scan, type Token } from "./latex/scan";
import { withCommand } from "./ui";

/**
 * The visual editor: the same document, with LaTeX commands drawn as what they mean.
 * A command shows its source while the cursor touches it.
 */
export interface VisualContext {
  index: ProjectIndex;
  openInput: (name: string) => void;
  figure: (name: string, width?: number) => Promise<HTMLElement>;
  /** Show what a citation, reference or figure points to. `direct` is a click with ⌘. */
  quick: (target: Target, at: Spot, direct: boolean, edit?: () => void) => void;
}

/** A click on a drawn citation, reference or figure. The cursor stays where it is, so the source stays hidden. */
function onQuick(el: HTMLElement, view: EditorView, target: Target, ctx: VisualContext) {
  el.classList.add("cm-v-click");
  el.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const box = el.getBoundingClientRect();
    const at = target.kind === "figure" ? { left: e.clientX, top: e.clientY, bottom: e.clientY } : box;
    ctx.quick(target, at, withCommand(e), () => {
      view.dispatch({ selection: { anchor: view.posAtDOM(el) + 1 } });
      view.focus();
    });
  });
}

/** Send this after the project index changed. */
export const refreshVisual = StateEffect.define<null>();

class Chip extends WidgetType {
  constructor(
    private text: string,
    private cls: string,
    private title = "",
    private click?: () => void,
    private quick?: { target: Target; ctx: VisualContext },
  ) {
    super();
  }
  eq(o: Chip) {
    return o.text === this.text && o.cls === this.cls && o.title === this.title;
  }
  toDOM(view: EditorView) {
    const s = document.createElement("span");
    s.className = this.cls;
    s.title = this.title;
    // A value from an analysis can hold inline math, such as $-$0.5.
    this.text.split(/(\$[^$]+\$)/).forEach((part) => {
      if (/^\$.+\$$/.test(part)) {
        const m = document.createElement("span");
        katex.render(part.slice(1, -1), m, { throwOnError: false });
        s.append(m);
      } else s.append(part.replace(/\\([%&_#$])/g, "$1").replace(/\\,|~/g, "\u00a0").replace(/--/g, "–"));
    });
    if (this.quick) onQuick(s, view, this.quick.target, this.quick.ctx);
    if (this.click)
      s.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.click!();
      });
    return s;
  }
  ignoreEvent() {
    return !!this.click || !!this.quick;
  }
}

class MathWidget extends WidgetType {
  constructor(
    private html: string,
    private display: boolean,
  ) {
    super();
  }
  eq(o: MathWidget) {
    return o.html === this.html;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = this.display ? "cm-v-display" : "cm-v-math";
    s.innerHTML = this.html; // made by KaTeX with trust off
    return s;
  }
  ignoreEvent() {
    return false;
  }
}

/** The part of the text width that a figure takes in the PDF. Without a width in the source it is the whole. */
function figureShare(options: string): number {
  const m = /(?:^|,)\s*width\s*=\s*([\d.]*)\s*(\\(?:text|line|column)width|cm|mm|in)\b/.exec(options);
  if (!m) return 1;
  const n = m[1] ? Number(m[1]) : 1;
  const share = n / ({ cm: 16, mm: 160, in: 6.3 }[m[2]] ?? 1);
  return share > 0 ? Math.min(1, share) : 1;
}

class Figure extends WidgetType {
  constructor(
    private name: string,
    private share: number,
    private ctx: VisualContext,
  ) {
    super();
  }
  eq(o: Figure) {
    return o.name === this.name && o.share === this.share;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = "cm-v-figure";
    box.textContent = this.name;
    onQuick(box, view, { kind: "figure", name: this.name }, this.ctx);
    this.ctx.figure(this.name, 820).then(
      (el) => {
        // It grows with the pane like the text, but always fits on the screen.
        const [w, h] = el instanceof HTMLImageElement ? [el.naturalWidth, el.naturalHeight] : [(el as HTMLCanvasElement).width, (el as HTMLCanvasElement).height];
        el.style.width = `min(${this.share * 100}%, ${(85 * w) / (h || 1)}vh)`;
        box.replaceChildren(el);
        view.requestMeasure();
      },
      () => (box.textContent = `${this.name} (file not found)`),
    );
    return box;
  }
  get estimatedHeight() {
    return 300;
  }
  ignoreEvent() {
    return true;
  }
}

/** The text of a table cell, with the commands that are common there. */
function inline(text: string, index: ProjectIndex, level = 0): Node[] {
  const out: Node[] = [];
  const span = (cls: string, nodes: Node[]) => {
    const s = document.createElement("span");
    s.className = cls;
    s.append(...nodes);
    out.push(s);
  };
  const re = /\$[^$]+\$|\\([A-Za-z]+)\*?|\\(.)|~|---?|[{}]|\s+|[^\\${}~\s-]+|./gs;
  for (let m; (m = re.exec(text)); ) {
    const [all, name, symbol] = m;
    if (all.length > 2 && all[0] === "$") {
      const html = renderMath(all.slice(1, -1), false, index);
      if (html) {
        const s = document.createElement("span");
        s.innerHTML = html; // made by KaTeX with trust off
        out.push(s);
      } else out.push(document.createTextNode(all));
    } else if (name) {
      const g = argsAfter(text, re.lastIndex).find((a) => !a.optional);
      const body = g && text.slice(g.from + 1, g.to - 1);
      const value = index.value(name);
      if (body !== undefined && name in STYLES) span(STYLES[name], level < 8 ? inline(body, index, level + 1) : []);
      else if (body !== undefined && /cite/i.test(name)) span("cm-v-chip", [document.createTextNode(body.split(",").map((k) => (index.bib.has(k.trim()) ? shortCite(index.bib.get(k.trim())!) : `${k.trim()}?`)).join("; "))]);
      else if (body !== undefined && /ref$/i.test(name)) span("cm-v-chip cm-v-ref", [document.createTextNode(index.numbers.get(body) || body)]);
      else if (value !== undefined && level < 8) {
        out.push(...inline(value, index, level + 1));
        if (text.startsWith("{}", re.lastIndex)) re.lastIndex += 2;
        continue;
      } else {
        // Font sizes and the like say nothing here. An unknown command stays visible.
        if (Object.hasOwn(SYMBOLS, name)) out.push(document.createTextNode(SYMBOLS[name]));
        else if (!DIM.has(name) && !/^(bfseries|itshape|tiny|large|raggedright|quad)$/.test(name)) out.push(document.createTextNode(all));
        continue;
      }
      re.lastIndex = g!.to;
    } else if (symbol) out.push(document.createTextNode(SYMBOLS[symbol] ?? symbol));
    else if (all === "~") out.push(document.createTextNode("\u00a0"));
    else if (all.startsWith("--")) out.push(document.createTextNode(all.length === 2 ? "–" : "\u2014"));
    else if (all !== "{" && all !== "}") out.push(document.createTextNode(all.trim() ? all : " "));
  }
  return out;
}

const tables = new Map<string, Row[] | null>();
function tableRows(source: string) {
  if (!tables.has(source)) {
    if (tables.size > 200) tables.clear();
    tables.set(source, parseTable(source));
  }
  return tables.get(source)!;
}
class TableWidget extends WidgetType {
  private version: number;
  constructor(
    private source: string,
    private rows: Row[],
    private index: ProjectIndex,
  ) {
    super();
    this.version = index.version;
  }
  eq(o: TableWidget) {
    return o.source === this.source && o.version === this.version;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = "cm-v-table";
    const table = document.createElement("table");
    table.title = "Click a cell to edit its source";
    for (const r of this.rows) {
      const tr = table.insertRow();
      if (r.rule) tr.className = "rule";
      for (const c of r.cells) {
        const cell = document.createElement(r.head ? "th" : "td");
        cell.colSpan = c.span;
        cell.style.textAlign = c.align;
        cell.append(...inline(c.text, this.index));
        cell.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          view.dispatch({ selection: { anchor: view.posAtDOM(box) + c.from }, scrollIntoView: true });
          view.focus();
        });
        tr.append(cell);
      }
    }
    box.append(table);
    return box;
  }
  get estimatedHeight() {
    return this.rows.length * 27 + 16;
  }
  ignoreEvent() {
    return true;
  }
}

const STYLES: Record<string, string> = {
  textbf: "cm-v-bold",
  textit: "cm-v-italic",
  emph: "cm-v-italic",
  textsl: "cm-v-italic",
  texttt: "cm-v-mono",
  underline: "cm-v-underline",
  textsuperscript: "cm-v-sup",
  textsubscript: "cm-v-sub",
  textsc: "cm-v-smallcaps",
};
const HEADINGS: Record<string, number> = { part: 1, chapter: 1, title: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 5 };
const SYMBOLS: Record<string, string> = {
  "%": "%", "&": "&", _: "_", "#": "#", $: "$", ",": "\u2009", ldots: "…", dots: "…", textasciitilde: "~", LaTeX: "LaTeX", TeX: "TeX", S: "§",
};
const DIM = new Set("centering clearpage newpage noindent maketitle small footnotesize scriptsize normalsize linenumbers nolinenumbers bibliographystyle bibliography setstretch thispagestyle toprule midrule bottomrule".split(" "));

const hide = Decoration.replace({});
const dim = Decoration.mark({ class: "cm-v-dim" });
const styleMarks = Object.fromEntries(Object.entries(STYLES).map(([k, c]) => [k, Decoration.mark({ class: c })]));
const headingLines = [0, 1, 2, 3, 4, 5].map((l) => Decoration.line({ class: `cm-v-h${l}` }));

const parsed = new WeakMap<Text, { text: string; tokens: Token[] }>();
function parse(doc: Text) {
  let p = parsed.get(doc);
  if (!p) {
    const text = doc.toString();
    parsed.set(doc, (p = { text, tokens: scan(text) }));
  }
  return p;
}

const mathCache = new Map<string, string | null>();
function renderMath(source: string, display: boolean, index: ProjectIndex): string | null {
  const macros: Record<string, string> = {};
  for (const m of source.matchAll(/\\([A-Za-z]+)/g)) {
    const def = index.macros.get(m[1]);
    if (def) macros["\\" + m[1]] = def.body;
  }
  const key = `${display}|${JSON.stringify(macros)}|${source}`;
  if (!mathCache.has(key)) {
    if (mathCache.size > 3000) mathCache.clear();
    let html: string | null = null;
    try {
      html = katex.renderToString(source.replace(/\\label\{[^}]*\}/g, ""), { displayMode: display, macros, trust: false, strict: false });
    } catch {
      // KaTeX does not know everything that TeX does. The source stays visible then.
    }
    mathCache.set(key, html);
  }
  return mathCache.get(key)!;
}

function build(state: EditorState, ctx: VisualContext): DecorationSet {
  const { text, tokens } = parse(state.doc);
  const { index } = ctx;
  const out: Range<Decoration>[] = [];
  const taken: { from: number; to: number }[] = []; // ranges where the typography pass must not write
  const touched = (from: number, to: number) => state.selection.ranges.some((r) => r.from <= to && r.to >= from);
  const swap = (from: number, to: number, w: WidgetType) => {
    out.push(Decoration.replace({ widget: w }).range(from, to));
    taken.push({ from, to });
  };
  const inner = (g: { from: number; to: number }) => text.slice(g.from + 1, g.to - 1);

  const begin = tokens.find((t) => t.type === "begin" && t.env === "document");
  const start = begin && tokens.some((t) => t.type === "command" && t.name === "documentclass") ? begin.to : 0;
  if (start) taken.push({ from: 0, to: start });
  const lists: { env: string; n: number }[] = [];
  let skip = start;
  let table = 0;

  for (const t of tokens) {
    if (t.from < skip) continue;
    if (t.type === "comment" || t.type === "raw") taken.push(t);
    else if (t.type === "begin" || t.type === "end") {
      if (MATH_ENVS.has(t.env)) continue;
      if (t.type === "begin" && /^tabular[x*]?$/.test(t.env)) {
        const close = `\\end{${t.env}}`;
        const to = text.indexOf(close, t.to) + close.length;
        // The source shows when the cursor is inside, not when it only stands before or after the table.
        const inside = state.selection.ranges.some((r) => r.from < to && r.to > t.from);
        const rows = to > t.to && !inside ? tableRows(text.slice(t.from, to)) : null;
        if (rows) {
          skip = to;
          swap(t.from, to, new TableWidget(text.slice(t.from, to), rows, index));
          continue;
        }
      }
      out.push(dim.range(t.from, t.to));
      if (/^(itemize|enumerate|description)$/.test(t.env)) t.type === "begin" ? lists.push({ env: t.env, n: 0 }) : lists.pop();
      if (/^(tabular|longtable)/.test(t.env)) table += t.type === "begin" ? 1 : -1;
    } else if (t.type === "math") {
      skip = t.to;
      taken.push(t);
      if (touched(t.from, t.to)) continue;
      const env = /^\\begin\{([a-z]+\*?)\}/.exec(text.slice(t.from, t.from + 30))?.[1];
      const keepsEnv = env && /^(equation|align|gather|alignat)/.test(env);
      const html = renderMath(text.slice(keepsEnv ? t.from : t.bodyFrom, keepsEnv ? t.to : t.bodyTo), t.display, index);
      if (html) out.push(Decoration.replace({ widget: new MathWidget(html, t.display) }).range(t.from, t.to));
    } else if (t.type === "command") {
      const name = t.name.replace(/\*$/, "");
      const args = argsAfter(text, t.to);
      const body = args.find((g) => !g.optional);
      if (name in HEADINGS && body) {
        out.push(headingLines[HEADINGS[name]].range(state.doc.lineAt(t.from).from));
        if (!touched(t.from, body.to)) out.push(hide.range(t.from, body.from + 1), hide.range(body.to - 1, body.to));
      } else if (name in STYLES && body) {
        if (body.to - body.from > 2) out.push(styleMarks[name].range(body.from + 1, body.to - 1));
        if (!touched(t.from, body.to)) out.push(hide.range(t.from, body.from + 1), hide.range(body.to - 1, body.to));
      } else if (name === "caption" && body) {
        if (!touched(t.from, body.from + 1)) swap(t.from, body.from + 1, new Chip("Caption", "cm-v-tag"));
        if (!touched(t.from, body.to)) out.push(hide.range(body.to - 1, body.to));
      } else if (/^(adjustbox|resizebox|scalebox)$/.test(name) && args.length > 1 && text.slice(args.at(-1)!.from, args.at(-1)!.to).includes("\\includegraphics")) {
        const last = args.at(-1)!;
        if (!touched(t.from, last.to)) out.push(hide.range(t.from, last.from + 1), hide.range(last.to - 1, last.to));
      } else if (name === "includegraphics" && body) {
        skip = body.to;
        if (!touched(t.from, body.to)) swap(t.from, body.to, new Figure(inner(body), figureShare(args.filter((g) => g.optional).map(inner).join()), ctx));
      } else if (/cite/i.test(name) && body) {
        skip = body.to;
        taken.push({ from: t.from, to: body.to });
        if (touched(t.from, body.to)) continue;
        const entries = inner(body).split(",").map((k) => k.trim()).filter(Boolean).map((k) => ({ k, e: index.bib.get(k) }));
        const missing = entries.some((x) => !x.e);
        const label = entries.map(({ k, e }) => (e ? shortCite(e) : `${k}?`)).join("; ");
        const title = entries.map(({ k, e }) => (e ? `${k}: ${e.title}` : `${k} is not in a .bib file`)).join("\n");
        swap(t.from, body.to, new Chip(label || "cite", missing ? "cm-v-chip cm-v-missing" : "cm-v-chip", title, undefined, { target: { kind: "cite", keys: entries.map((x) => x.k) }, ctx }));
      } else if (/ref$/i.test(name) && name !== "href" && body) {
        skip = body.to;
        taken.push({ from: t.from, to: body.to });
        if (!touched(t.from, body.to)) swap(t.from, body.to, new Chip(index.numbers.get(inner(body)) || inner(body), "cm-v-chip cm-v-ref", inner(body), undefined, { target: { kind: "ref", label: inner(body) }, ctx }));
      } else if (name === "label" && body) {
        skip = body.to;
        if (!touched(t.from, body.to)) swap(t.from, body.to, new Chip(inner(body), "cm-v-tag", "label"));
      } else if ((name === "input" || name === "include") && body) {
        skip = body.to;
        const file = inner(body);
        if (!touched(t.from, body.to)) swap(t.from, body.to, new Chip(file, "cm-v-file", `Open ${file}`, () => ctx.openInput(file)));
      } else if (name === "item" && lists.length) {
        const list = lists.at(-1)!;
        list.n++;
        if (list.env !== "description" && !args.length && !touched(t.from, t.to)) swap(t.from, t.to, new Chip(list.env === "enumerate" ? `${list.n}.` : "•", "cm-v-bullet"));
      } else if (DIM.has(name)) out.push(dim.range(t.from, args.at(-1)?.to ?? t.to));
      else if (Object.hasOwn(SYMBOLS, name) && !(table > 0 && name === "&")) {
        const to = text.startsWith("{}", t.to) ? t.to + 2 : t.to;
        if (!touched(t.from, to)) swap(t.from, to, new Chip(SYMBOLS[name].replace("$", "\\$"), ""));
      } else {
        const value = index.value(name);
        const to = text.startsWith("{}", t.to) ? t.to + 2 : t.to;
        if (value && !/\\[A-Za-z]{2,}/.test(value.replace(/\$[^$]+\$/g, "")) && !touched(t.from, to))
          swap(t.from, to, new Chip(value, "cm-v-value", `\\${name}. The value comes from a macro.`));
      }
    }
  }

  // Typography that TeX makes from plain characters.
  taken.sort((a, b) => a.from - b.from);
  let k = 0;
  let end = -1;
  for (const m of text.matchAll(/~|---?|``|''/g)) {
    while (k < taken.length && taken[k].from <= m.index) end = Math.max(end, taken[k++].to);
    if (m.index < end || text[m.index - 1] === "\\" || touched(m.index, m.index + m[0].length)) continue;
    const c = { "~": "\u00a0", "--": "–", "---": "\u2014", "``": "“", "''": "”" }[m[0]]!;
    out.push(Decoration.replace({ widget: new Chip(c, "") }).range(m.index, m.index + m[0].length));
  }
  return Decoration.set(out, true);
}

interface Drawn {
  deco: DecorationSet;
  /** What is drawn instead of its source. A selection takes such a part as a whole, because its inside cannot be seen. */
  atoms: DecorationSet;
}

export function visualMode(ctx: VisualContext): Extension {
  const draw = (state: EditorState): Drawn => {
    const deco = build(state, ctx);
    return { deco, atoms: deco.update({ filter: (from, to, d) => to > from && d.point }) };
  };
  // The cursor shows the source at its place. Under a pressed mouse or a selection nothing may change,
  // or the text would move away while somebody selects it.
  let pressed = false;
  const field = StateField.define<Drawn>({
    create: draw,
    update: (v, tr) => (tr.docChanged || tr.effects.some((e) => e.is(refreshVisual)) || (tr.selection && !pressed && tr.state.selection.main.empty) ? draw(tr.state) : v),
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v.deco),
      EditorView.atomicRanges.of((view) => (view.state.selection.main.empty ? Decoration.none : (view.state.field(f, false)?.atoms ?? Decoration.none))),
    ],
  });
  return [
    field,
    EditorView.domEventHandlers({
      mousedown: (e, view) => {
        if (e.button !== 0) return false;
        pressed = true;
        const stop = new AbortController();
        const release = () => {
          stop.abort();
          pressed = false;
          if (view.state.field(field, false) && view.state.selection.main.empty) view.dispatch({ effects: refreshVisual.of(null) });
        };
        // A press can also end outside the window, or as a drag of the selected text.
        for (const name of ["mouseup", "dragend", "blur"]) window.addEventListener(name, release, { signal: stop.signal });
        return false;
      },
    }),
    EditorView.editorAttributes.of({ class: "cm-visual" }),
  ];
}

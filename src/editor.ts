import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { latexCompletion } from "./complete";
import { argsAfter } from "./latex/scan";
import { targetAt } from "./latex/target";
import { isLatex, reflow, shownBlock, wrapParagraph, wrapping } from "./reflow-ext";
import { refreshVisual, visualMode, type VisualContext } from "./visual";
import { withCommand } from "./ui";

export type Mode = "code" | "visual";
export interface EditorHooks extends VisualContext {
  files: () => string[];
  changed: () => void;
  moved: () => void;
}

const colors = HighlightStyle.define([
  { tag: [t.keyword, t.tagName], color: "#197544" },
  { tag: t.comment, color: "#7b8794", fontStyle: "italic" },
  { tag: [t.atom, t.string, t.special(t.variableName)], color: "#8a4b08" },
  { tag: t.number, color: "#0b7261" },
  { tag: [t.bracket, t.brace], color: "#6b7280" },
  { tag: t.invalid, color: "#b42318" },
]);
const bib = StreamLanguage.define<{ depth: number }>({
  startState: () => ({ depth: 0 }),
  token(s) {
    if (s.eatSpace()) return null;
    if (s.match(/^@\w+/)) return "keyword";
    if (s.match(/^[\w-]+(?=\s*=)/)) return "atom";
    if (s.match(/^\d+/)) return "number";
    if (!s.match(/^[\w.:/-]+/)) s.next();
    return null;
  },
});

const setFlash = StateEffect.define<{ from: number; to: number } | null>();
const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) {
    for (const e of tr.effects)
      if (e.is(setFlash)) return e.value && e.value.to > e.value.from ? Decoration.set(Decoration.mark({ class: "cm-flash" }).range(e.value.from, e.value.to)) : Decoration.none;
    return v.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Put a command around the selection, or take it away when it is already there. */
function wrapWith(view: EditorView, command: string): boolean {
  const open = `\\${command}{`;
  view.dispatch(
    view.state.changeByRange((r) => {
      const s = view.state;
      if (s.sliceDoc(r.from - open.length, r.from) === open && s.sliceDoc(r.to, r.to + 1) === "}")
        return {
          changes: [{ from: r.from - open.length, to: r.from }, { from: r.to, to: r.to + 1 }],
          range: EditorSelection.range(r.from - open.length, r.to - open.length),
        };
      return { changes: [{ from: r.from, insert: open }, { from: r.to, insert: "}" }], range: EditorSelection.range(r.from + open.length, r.to + open.length) };
    }),
    { userEvent: "input.format" },
  );
  view.focus();
  return true;
}

/** Comment whole paragraphs as they are shown, not one source line inside a paragraph. */
function toggleComment(view: EditorView): boolean {
  const { state } = view;
  const { from, to } = shownBlock(state, state.selection.main.from, state.selection.main.to);
  const lines = [];
  for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) lines.push(state.doc.line(n));
  const full = lines.filter((l) => l.text.trim());
  const off = full.length > 0 && full.every((l) => /^\s*%/.test(l.text));
  view.dispatch({
    changes: full.map((l) => {
      const at = l.from + /^\s*/.exec(l.text)![0].length;
      return off ? { from: at, to: at + (l.text[at - l.from + 1] === " " ? 2 : 1) } : { from: at, insert: "% " };
    }),
    userEvent: "comment",
  });
  return true;
}

export class Editor {
  readonly view: EditorView;
  private modeSlot = new Compartment();
  private reflowSlot = new Compartment();
  mode: Mode = "code";
  reflowOn = true;
  private flashTimer = 0;

  constructor(
    parent: HTMLElement,
    private hooks: EditorHooks,
  ) {
    this.view = new EditorView({ parent });
  }

  /** A fresh state for a file. The app keeps one state per open file, so undo history and the cursor stay. */
  createState(path: string, text: string): EditorState {
    const tex = /\.(tex|sty|cls|bbl)$/.test(path);
    return EditorState.create({
      doc: text,
      extensions: [
        isLatex.of(path.endsWith(".tex")),
        EditorState.lineSeparator.of(text.includes("\r\n") ? "\r\n" : "\n"),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        EditorState.allowMultipleSelections.of(true),
        bracketMatching(),
        closeBrackets(),
        search({ top: true }),
        highlightSelectionMatches(),
        syntaxHighlighting(colors),
        tex ? StreamLanguage.define(stex) : path.endsWith(".bib") ? bib : [],
        autocompletion({ override: tex ? [latexCompletion(this.hooks.index, this.hooks.files)] : [] }),
        EditorView.contentAttributes.of({ "aria-label": "Source", spellcheck: tex ? "true" : "false" }),
        flashField,
        this.reflowSlot.of(this.reflowOn ? reflow : []),
        this.modeSlot.of(this.modeExtension(path)),
        wrapping,
        keymap.of([
          { key: "Mod-b", run: (v) => wrapWith(v, "textbf") },
          { key: "Mod-i", run: (v) => wrapWith(v, "textit"), preventDefault: true },
          { key: "Mod-/", run: toggleComment },
          { key: "Mod-Alt-q", run: wrapParagraph },
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...defaultKeymap,
          indentWithTab,
        ]),
        EditorView.domEventHandlers({
          mousedown: (e, view) => {
            if (!withCommand(e)) return false;
            const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
            if (pos === null) return false;
            const line = view.state.doc.lineAt(pos);
            for (const m of line.text.matchAll(/\\(?:input|include)(?=\{)/g)) {
              const g = argsAfter(line.text, m.index + m[0].length, 1)[0];
              if (g && pos >= line.from + m.index && pos <= line.from + g.to) {
                this.hooks.openInput(line.text.slice(g.from + 1, g.to - 1));
                return true;
              }
            }
            const target = tex && this.targetAt(view, pos);
            if (!target) return false;
            this.hooks.quick(target.what, target.at, true);
            return true;
          },
          click: (e, view) => {
            // A plain click only: a drag, a double click or a wider selection is about the text itself.
            if (!tex || withCommand(e) || e.shiftKey || e.altKey || e.detail !== 1 || !view.state.selection.main.empty) return false;
            const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
            const target = pos === null ? null : this.targetAt(view, pos);
            if (target) this.hooks.quick(target.what, target.at, false);
            return false;
          },
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) this.hooks.changed();
          if (u.docChanged || u.selectionSet) this.hooks.moved();
        }),
      ],
    });
  }
  private targetAt(view: EditorView, pos: number) {
    const from = Math.max(0, pos - 2000);
    const what = targetAt(view.state.sliceDoc(from, pos + 2000), pos - from);
    const at = what && view.coordsAtPos(pos);
    return at ? { what, at } : null;
  }
  private modeExtension(path: string) {
    return this.mode === "visual" && path.endsWith(".tex") ? visualMode(this.hooks) : [];
  }

  /** Show a state, brought up to date with the current mode. */
  show(path: string, state: EditorState) {
    this.view.setState(state);
    this.applyModes(path);
  }
  /** No file is open. */
  clear() {
    this.view.setState(EditorState.create({ extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false)] }));
  }
  applyModes(path: string) {
    this.view.dispatch({
      effects: [this.modeSlot.reconfigure(this.modeExtension(path)), this.reflowSlot.reconfigure(this.reflowOn ? reflow : [])],
    });
  }
  refresh() {
    this.view.dispatch({ effects: refreshVisual.of(null) });
  }

  get text() {
    return this.view.state.sliceDoc();
  }
  get line() {
    return this.view.state.doc.lineAt(this.view.state.selection.main.head).number;
  }

  /** Take a new version from disk as one small change, so the cursor and the scroll position stay. */
  replaceText(text: string) {
    const old = this.view.state.doc.toString();
    text = text.replace(/\r\n/g, "\n");
    let a = 0;
    while (a < old.length && a < text.length && old[a] === text[a]) a++;
    let b = 0;
    while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
    this.view.dispatch({ changes: { from: a, to: old.length - b, insert: text.slice(a, text.length - b) } });
  }

  goTo(line: number, flash = true) {
    const doc = this.view.state.doc;
    const l = doc.line(Math.max(1, Math.min(doc.lines, line)));
    this.view.dispatch({
      selection: { anchor: l.from },
      effects: [EditorView.scrollIntoView(l.from, { y: "center" }), setFlash.of(flash ? l : null)],
    });
    this.view.focus();
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => this.view.dispatch({ effects: setFlash.of(null) }), 1600);
  }

  format(command: string) {
    wrapWith(this.view, command);
  }
  insert(before: string, after = "") {
    const { from, to } = this.view.state.selection.main;
    const picked = this.view.state.sliceDoc(from, to);
    this.view.dispatch({ changes: { from, to, insert: before + picked + after }, selection: { anchor: from + before.length + picked.length }, userEvent: "input" });
    this.view.focus();
  }
  wrapParagraph() {
    wrapParagraph(this.view);
    this.view.focus();
  }
}

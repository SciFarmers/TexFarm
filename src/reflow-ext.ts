import { EditorState, Facet, StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { fill, softBreaks, wrapColumn, type Span } from "./latex/reflow";

/** Shows hard-wrapped paragraphs as flowing text. See latex/reflow.ts for the rules. The document never changes. */

class Space extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-softbreak";
    s.textContent = " ";
    return s;
  }
  ignoreEvent() {
    return false;
  }
}
const space = Decoration.replace({ widget: new Space() });

export const isLatex = Facet.define<boolean, boolean>({ combine: (v) => v[0] ?? false });

interface Reflow {
  /** Line breaks that the user typed since the file was opened. They stay visible, or Enter would seem to do nothing. */
  typed: number[];
  joined: Span[];
  deco: DecorationSet;
}
function build(state: EditorState, typed: number[]): Reflow {
  const joined = state.facet(isLatex) ? softBreaks(state.doc.toString()).filter((b) => !typed.some((p) => p >= b.from && p < b.to)) : [];
  return { typed, joined, deco: Decoration.set(joined.map((b) => space.range(b.from, b.to))) };
}
const forgetTyped = StateEffect.define<null>();

export const reflowField = StateField.define<Reflow>({
  create: (state) => build(state, []),
  update(value, tr) {
    const forget = tr.effects.some((e) => e.is(forgetTyped));
    if (!tr.docChanged && !forget) return value;
    let typed: number[] = [];
    if (!forget) {
      typed = value.typed.map((p) => tr.changes.mapPos(p, 1)).filter((p) => tr.newDoc.sliceString(p, p + 1) === "\n");
      if (tr.isUserEvent("input") && !tr.isUserEvent("input.paste"))
        tr.changes.iterChanges((_a, _b, from, _to, text) => {
          for (let i = 0, s = text.toString(); (i = s.indexOf("\n", i)) >= 0; i++) typed.push(from + i);
        });
    }
    return build(tr.state, [...new Set(typed)]);
  },
  provide: (f) => [EditorView.decorations.from(f, (v) => v.deco), EditorView.atomicRanges.of((view) => view.state.field(f, false)?.deco ?? Decoration.none)],
});

/** Grow a range to whole paragraphs as they are shown. */
export function shownBlock(state: EditorState, from: number, to: number): Span {
  const joined = state.field(reflowField, false)?.joined ?? [];
  let a = state.doc.lineAt(from).from;
  let b = state.doc.lineAt(to).to;
  for (let i = joined.length - 1; i >= 0; i--) if (joined[i].from < a && joined[i].to >= a) a = state.doc.lineAt(joined[i].from).from;
  for (const j of joined) if (j.from <= b && j.to > b) b = state.doc.lineAt(j.to).to;
  return { from: a, to: b };
}

/** Hard-wrap the paragraphs in the selection at the column that the file already uses. This does change the file. */
export function wrapParagraph(view: EditorView): boolean {
  const { state } = view;
  const text = state.doc.toString();
  const column = wrapColumn(text) || 100;
  const all = softBreaks(text);
  const sel = state.selection.main;
  const changes: { from: number; to: number; insert: string }[] = [];
  let pos = shownBlock(state, sel.from, sel.from).from;
  while (pos <= sel.to) {
    // Join by the rules, not by what is shown, so breaks that the user just typed are filled too.
    const from = state.doc.lineAt(pos).from;
    let to = state.doc.lineAt(pos).to;
    let joined = "";
    let at = from;
    for (const b of all)
      if (b.from >= from && b.from <= to && b.to > to) {
        joined += text.slice(at, b.from) + " ";
        at = b.to;
        to = state.doc.lineAt(b.to).to;
      }
    joined += text.slice(at, to);
    if (joined.trim()) {
      const insert = fill(joined, column, /^[ \t]*/.exec(joined)![0]);
      // Accept only breaks that TeX reads as a space. This leaves tables, math and comments alone.
      const candidate = text.slice(0, from) + insert + text.slice(to);
      const soft = softBreaks(candidate).filter((b) => b.from >= from && b.to <= from + insert.length).length;
      if (insert !== text.slice(from, to) && soft === insert.split("\n").length - 1) changes.push({ from, to, insert });
    }
    pos = to + 1;
    if (pos > state.doc.length) break;
  }
  view.dispatch({ changes, effects: forgetTyped.of(null), userEvent: "format" });
  return true;
}

/** Wrapped rows of an indented line start below its text, not at the left edge. */
const hangingIndent = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view);
    }
    build(view: EditorView) {
      const out: Range<Decoration>[] = [];
      for (const { from, to } of view.visibleRanges)
        for (let pos = from; pos <= to; ) {
          const line = view.state.doc.lineAt(pos);
          const n = /^ */.exec(line.text)![0].length;
          if (n && n < 24) out.push(Decoration.line({ attributes: { style: `text-indent:-${n}ch;padding-left:calc(${n}ch + 6px)` } }).range(line.from));
          pos = line.to + 1;
        }
      return Decoration.set(out, true);
    }
  },
  { decorations: (p) => p.decorations },
);

export const reflow: Extension = reflowField;
export const wrapping: Extension = [EditorView.lineWrapping, hangingIndent];

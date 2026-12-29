import { plainFormula } from "./formula";
import { equationCounter, theorems } from "./numbers";
import type { BibEntry } from "../latex/project";
import { parseTable } from "../latex/table";
import { expandReferences, type Paper } from "./flatten";
import { units } from "./units";
import { braced, environments, groups, replaceCommands, replaceEnvironments, splitOnce, type Command, takeArgument } from "./tex";

/**
 * Turns a paper into plain LaTeX that pandoc reads well, with the numbers of the PDF.
 *
 * What Word can hold becomes text, tables and images. The rest, such as drawings, panels and unusual tables,
 * becomes a snippet: TeX itself draws it, and it goes into Word as an image. Nothing here stops the export.
 * Marker words such as TITLEPARA start the paragraphs that style.ts lays out.
 */
export interface BuildOutput {
  main: string;
  /** .aux files by name without extension. */
  aux: Record<string, string>;
  bbl: string;
  /** The text of the PDF. It shows how the class prints citations, which no source beside the paper may tell. */
  printed?: string;
}
export interface Snippet {
  tex: string;
  /** A box of the width of the text, or null for the natural size. */
  width: string | null;
  /** Kind of float around it, which \subcaption needs. */
  float: string;
  /** How the report names it. */
  what: string;
  /** Leave nothing in the text when it cannot be drawn, because it may be a command that prints nothing. */
  quiet?: boolean;
  /** The text to print when it cannot be drawn. */
  text?: string;
}
export interface Prepared {
  /** LaTeX for the head of the document that pandoc reads. */
  head: string;
  body: string;
  /** Image files by the name that stands in the body. */
  images: Map<string, string>;
  snippets: Snippet[];
  missing: string[];
}
export const imageTag = (id: string, width = "\\linewidth") => `\\includegraphics[width=${width}]{figures/${id}.png}`;
export const snippetTag = (n: number) => imageTag(`snippet-${n}`, "SNIPPETWIDTH");

/** One image, drawn by TeX. An image that TeX does not find gives an empty page and not a frame, so that it is reported. */
export const lone = (name: string, options: string) => `\\texfarmimage{${name}}{\\includegraphics[${options}]{${name}}}`;

const TABULAR = /^(tabular[xy*]?|longtable|NiceTabular|tblr|longtblr|tabu|longtabu)$/;
const FLOAT = /^(sideways|wrap|SC|floating)?(figure|table|algorithm|scheme|chart|listing)\*?$/;
const DRAWN = /^(tikzpicture|pgfpicture|picture|forest|circuitikz|pspicture|algorithmic|algorithm2e|tikzcd|asy|dot2tex|overpic|chemfig|tabbing)\*?$/;
export const MATH = /^(equation|align|gather|multline|eqnarray|alignat|flalign|displaymath)\*?$/;
const PANEL = /\\begin\{(subfigure|subtable|minipage)\}|\\(subfloat|subfigure|subcaptionbox)\b/;
/** The start of a paragraph marker, at the start of a paragraph. */
const para = (marker: string, text: string) => (text.trim() ? `\n\n${marker} ${text.trim().replace(/\n\s*\n/g, "\n")}\n\n` : "");

/**
 * Links inside the document. They travel through all steps as control characters, because TeX may draw a part of the text
 * and does not need them. At the end, a link whose target is not in the text becomes plain text.
 */
const link = (target: string, text: string) => `\x04${target}\x05${text}\x06`;
const anchor = (target: string) => `\x07${target}\x06`;
const citeId = (n: number) => `cite_${n}`;
/** A label can hold any character, and Word allows few of them. */
const labelId = (label: string) => `ref_${[...label.trim()].map((c) => (/[A-Za-z0-9]/.test(c) ? c : c.codePointAt(0)!.toString(16))).join("")}`;
const plainLinks = (text: string) => text.replace(/\x07[^\x06]*\x06/g, "").replace(/\x04[^\x05]*\x05|\x06/g, "");
function resolveLinks(body: string): string {
  const seen = new Set<string>();
  body = body.replace(/\x07([^\x06]*)\x06/g, (all, id) => (seen.has(id) ? "" : (seen.add(id), all)));
  // A paragraph with nothing but a target would be an empty line in Word.
  body = body.replace(/\n\s*\n((?:\s*\x07[^\x06]*\x06)+)\s*(?=\n\s*\n|$)/g, (_, targets) => ((targets.match(/\x07[^\x06]*/g) as string[]).forEach((t) => seen.delete(t.slice(1))), ""));
  body = body.replace(/\x04([^\x05]*)\x05([^\x04-\x06]*)\x06/g, (_, id, text) => (seen.has(id) ? `\\hyperlink{${id}}{${text}}` : text));
  return plainLinks(body.replace(/\x07([^\x06]*)\x06/g, "\\hypertarget{$1}{}"));
}

export function prepare(paper: Paper, build: BuildOutput, bib: (key: string) => BibEntry | undefined): Prepared {
  const missing = new Set<string>();
  const images = new Map<string, string>();
  const snippets: Snippet[] = [];
  const snippet = (s: Snippet) => snippetTag(snippets.push(s) - 1);
  const image = (name: string, width: string) => {
    let id = [...images].find(([, n]) => n === name)?.[0];
    if (!id) images.set((id = `image-${images.size}`), name);
    return imageTag(id, width);
  };

  const aux = joinAux(build);
  const labels = readLabels(aux);
  for (const m of paper.definitions.matchAll(/\\external(?:cite)?document(?:\[([^\]]*)\])?(?:\[[^\]]*\])?\{([^}]+)\}/g))
    for (const [label, value] of readLabels(build.aux[m[2].split("/").at(-1)!] ?? "")) labels.set((m[1] ?? "") + label, value);

  let body = preambleText(paper).replace(/\\(?:footnotetext|tablefootnote)(?![A-Za-z])/g, "\\footnote").replace(/\\(?:begin|end)group(?![A-Za-z])/g, ""); // half of a group stops pandoc
  body = units(body, `${paper.style}\n${paper.definitions}`, (source, math) => {
    if (!math) return snippet({ tex: source, width: null, float: "figure", what: source });
    missing.add(source);
    return `\\text{${source.replace(/\\[A-Za-z]+|[{}$&#^_%~]/g, " ").trim()}}`;
  });
  // The reference list may stand in the text itself.
  const own = environments(body, /^thebibliography$/)[0];
  let references = readReferences(expandReferences(own?.source ?? build.bbl), bib, /\\bibcite\{[^}]*\}\{[^\n]*\\&/.test(aux) ? "\\&" : "and");
  references = references.map((r) => ({ ...r, text: paper.expand(r.text) }));
  if (!references.length) {
    // A build that failed early leaves no list. The order of the citations then gives the numbers.
    const cited = new Set<string>();
    replaceCommands(body, CITE, (c) => (c.args[0].split(",").forEach((k) => cited.add(k.trim())), null));
    references = readReferences([...cited].filter(bib).map((k) => `\\entry{${k}}{`).join("\n"), bib);
  }
  const chapters = /\\chapter\b/.test(body);
  const cites = readCites(aux, build.bbl, references, bib);
  // A name in the .aux can hold a command of the class, such as \BIBand.
  for (const c of cites.values()) for (const k of ["author", "full"] as const) c[k] = paper.expand(c[k]).replace(/\\BIBand\b(?:\s*\{\})?/g, "and").replace(/\s+/g, " ");
  const names = printedNames(build.printed ?? "", cites, citeNames(paper, cites, /\\bibliographystyle\s*\{([^}]+)\}/.exec(`${paper.definitions}\n${body}`)?.[1].trim() ?? ""));
  const listName = paper.expand(chapters ? "\\bibname" : "\\refname").trim();
  const heading = listName.startsWith("\\") ? (chapters ? "Bibliography" : "References") : listName;
  const list = () => (references.length ? `\n\n\\${chapters ? "chapter" : "section"}*{${heading}}\n\n${references.map((r, i) => para("BIBPARA", anchor(citeId(i + 1)) + (names ? r.text : `[${cites.get(r.key)?.label ?? i + 1}] ${r.text}`))).join("")}` : "");
  body = citations(body, cites, missing, names);
  body = crossReferences(body, labels, missing, paper.definitions);
  body = replaceEnvironments(body, /^thebibliography$/, list);
  body = replaceEnvironments(body, /^NiceTabular\*?$/, (e) => e.source.replace(/\\CodeBefore\b[^]*?\\Body\b|\\CodeAfter\b[^]*(?=\\end)/g, ""));
  body = body.replace(/\\bibliographystyle\s*\{[^}]+\}\s*/g, "").replace(/\\(?:bibliography\s*\{[^}]+\}|input\s*\{[^}]+\.bbl\}|printbibliography(?:\[[^\]]*\])?)/g, list);
  body = frontMatter(body, paper);
  body = wordLists(body, chapters);
  body = sections(body, contents(aux, "toc"), chapters);
  const code = `${paper.style}\n${paper.definitions}`;
  const claims = theorems(body, code, chapters, (label) => labels.get(label)?.number, build.printed ?? "", paper.expand);
  // A brace in front of rows, which the package empheq sets.
  claims.body = replaceEnvironments(claims.body, /^empheq$/, (e) => {
    const at = /^\s*\[\s*left\s*=\s*/.exec(e.body);
    const [left, next] = at ? takeArgument(e.body, at[0].length) : [null, 0];
    const rows = left === null ? null : /^[^\]]*\]\s*\{\w+\*?\}([^]*)$/.exec(e.body.slice(next))?.[1];
    if (rows == null) return e.source;
    return `\\begin{equation}${left!.replace(/\\empheql?(brace|brack|vert)/g, (_, b) => ({ brace: "\\left\\{", brack: "\\left[", vert: "\\left|" })[b as string]!)}\\begin{aligned}${rows}\\end{aligned}\\right.\\end{equation}`;
  });
  // Signs around an environment say the same twice, and TeX lets some of them pass.
  claims.body = claims.body.replace(/(?:\$\$|\\\[)(\s*\\begin\{(equation|align|gather|multline|eqnarray)\*?\}(?:(?!\$\$|\\\])[^])*?\\end\{\2\*?\}\s*)(?:\$\$|\\\])/g, "$1");
  body = equations(claims.body, labels, snippet, equationCounter(claims.body, code, chapters, build.printed ?? ""));

  // ---- Floats, tables and drawings ----
  const counted: Record<string, number> = {};
  const lists: Record<string, string[]> = { figure: contents(aux, "lof").figure ?? [], table: contents(aux, "lot").table ?? [], algorithm: contents(aux, "loa").algorithm ?? [] };
  /** "Figure 3": by the label, else by the list of figures that LaTeX wrote, else by counting. */
  const numbered = (kind: string, label: string | undefined, caption: string, targets: string[] = label ? [label] : []) => {
    const nth = counted[kind] ?? 0;
    counted[kind] = nth + 1;
    const number = (label && labels.get(label)?.number) || lists[kind]?.[nth] || String(nth + 1);
    return `\\textbf{${kind[0].toUpperCase()}${kind.slice(1)} ${number}:} ${targets.map((t) => anchor(labelId(t))).join("")}${caption}`;
  };

  const tabular = (source: string, float = "table"): string => {
    const table = plainTable(source);
    if (table) return `\n\n${table}\n\n`;
    // A long table breaks over pages, which a picture cannot, so TeX draws it as a normal one.
    return `\n\n${snippet({ tex: source, width: null, float, what: "a table" })}\n\n`;
  };

  const float = (env: string, inner: string, wide: boolean): string => {
    const kind = /table/.test(env) ? "table" : (/figure|algorithm|scheme|chart|listing/.exec(env)?.[0] ?? "figure");
    // Two figures side by side, each in its own box and with its own caption.
    const boxes = environments(inner, /^minipage$/).filter((e) => /\\caption(of)?\b/.test(e.body));
    if (boxes.length && !/\\caption(of)?\b/.test(replaceEnvironments(inner, /^minipage$/, () => "")))
      return boxes.map((b) => float(/\\captionof\{table\}/.test(b.body) ? "table" : env, b.body.replace(/^(\[[^\]]*\])*\{[^}]*\}/, ""), false)).join("");

    // A box that holds only text is a note, and not a panel.
    const text = (e: { body: string }) => !/\\includegraphics|\\begin\{|\\(sub)?caption|\\tikz|\x03/.test(e.body);
    if (environments(inner, /^minipage$/).every(text)) inner = replaceEnvironments(inner, /^minipage$/, (e) => `\n${e.body.replace(/^(\s*\[[^\]]*\])*\s*\{[^}]*\}/, "")}\n`);
    // Captions and labels of panels belong to the panels.
    const panels: string[] = [];
    let rest = replaceEnvironments(inner, /^(subfigure|subtable|minipage)$/, (e) => `\0${panels.push(e.source) - 1}\0`);
    const hide = (c: Command) => `\0${panels.push(rest.slice(c.from, c.to)) - 1}\0`;
    rest = replaceCommands(rest, /^(subfloat|subfigure)$/, hide);
    rest = replaceCommands(rest, /^subcaptionbox$/, hide, 2);
    let caption: string | null = null;
    let free = false;
    rest = replaceCommands(rest, /^captionof$/, (c) => `\\caption{${c.args[1]}}`, 2);
    rest = replaceCommands(rest, /^(caption|captionsetup)$/, (c) => {
      if (c.name.startsWith("captionsetup")) return "";
      caption ??= c.args[0];
      free = c.name.endsWith("*");
      return "";
    });
    const label = /\\label\{([^}]+)\}/.exec(`${caption ?? ""}${rest}`)?.[1];
    // A label before the caption holds the number of the section, also in the PDF.
    const early = !!label && inner.indexOf(`\\label{${label}}`) < inner.search(/\\caption(?:of)?\s*[[{*]/);
    const clean = (t: string) => t.replace(/\\label\{[^}]+\}/g, "").trim();
    const title = caption === null ? "" : free ? clean(caption) : numbered(kind, early ? undefined : label, clean(caption), [...inner.matchAll(/\\label\{([^}]+)\}/g)].map((m) => m[1]));
    const content = clean(rest.replace(/\0(\d+)\0/g, (_, n) => panels[Number(n)]));

    const tables = environments(content, TABULAR);
    const notes = () => para("NOTEPARA", leftover(PANEL.test(content) ? clean(rest.replace(/\0\d+\0/g, " ")) : content, TABULAR));
    if (tables.length && (kind === "table" || !/\\includegraphics|tikzpicture/.test(content))) {
      const parts = tables.map((t, i) => {
        // The caption of a panel stands right before or after its table.
        const near = content.slice(tables[i - 1]?.to ?? 0, tables[i + 1]?.from ?? content.length);
        const panel = PANEL.test(content) ? /\\(?:sub)?caption\*?(?=\{)/.exec(near) : null;
        const name = panel ? `(${String.fromCharCode(97 + i)}) ${braced(near, panel.index + panel[0].length)[0]}` : "";
        return (name ? para("CAPTIONPARA", `Table ${name}`.replace("Table ", "")) : "") + tabular(t.source);
      });
      return para("CAPTIONPARA", title) + parts.join("") + notes();
    }

    let picture: string;
    let below = ""; // a note that stands under the caption
    const graphics = [...content.matchAll(/\\includegraphics\*?/g)].length;
    const code = content.match(/\x03\d+\x03/g);
    if (graphics === 1 && !PANEL.test(content) && !environments(content, DRAWN).length) {
      let one: string | null = null;
      const around = replaceCommands(content, /^includegraphics$/, (c) => {
        const width = simpleWidth(c.options.join(","));
        one = width ? image(c.args[0].trim(), width) : snippet({ tex: lone(c.args[0], c.options.join(",")), width: null, float: kind, what: c.args[0] });
        return "";
      });
      const text = leftover(around, /^$/);
      const top = replaceCommands(inner.slice(0, Math.max(0, inner.search(/\\caption(of)?\b/))), /^includegraphics$/, () => "");
      if (title && !leftover(top, /^$/)) below = para("NOTEPARA", text);
      picture = one! + (below ? "" : para("NOTEPARA", text));
    } else if (code && !graphics) picture = code.join("\n\n");
    else if (!content) picture = "";
    else {
      const alone = environments(content, DRAWN);
      const single = alone.length === 1 && !leftover(content, DRAWN) && !/^algorithm/.test(alone[0].env);
      picture = snippet({ tex: single ? alone[0].source : `${kind === "algorithm" ? "" : "\\centering "}${content}`, width: single ? null : wide ? "\\textwidth" : "\\columnwidth", float: kind, what: title.replace(/^\\textbf\{([^}]*):\}.*$/s, "$1") || `a ${kind}` });
    }
    return kind === "table" || kind === "algorithm" ? `${para("CAPTIONPARA", title)}${picture}\n\n` : `\n\n${picture}\n\n${para("CAPTIONPARA", title)}${below}`;
  };

  body = replaceEnvironments(body, new RegExp(`${FLOAT.source}|${DRAWN.source}|${TABULAR.source}`), (e) => {
    if (FLOAT.test(e.env)) return float(e.env, e.body.replace(/^\s*(?:\[[^\]]*\])*(?:\{[^{}]*\}(?:\[[^\]]*\])?\{[^{}]*\})?/, (m) => (/^(wrap|floating)/.test(e.env) ? "" : m.replace(/^\s*(?:\[[^\]]*\])*/, ""))), /\*$|^sideways/.test(e.env));
    if (DRAWN.test(e.env)) return snippet({ tex: e.source, width: /^(algorithm|tabbing)/.test(e.env) ? "\\linewidth" : null, float: "figure", what: "a drawing" });
    if (!/^long/.test(e.env)) return tabular(e.source);
    // A long table has its caption inside.
    let caption = "";
    let label = "";
    const source = replaceCommands(e.source, /^(caption|label)$/, (c) => ((c.name === "label" ? (label ||= c.args[0]) : (caption ||= c.args[0])), ""));
    const inside = /\\label\{([^}]+)\}/.exec(caption);
    return para("CAPTIONPARA", caption && numbered("table", label || inside?.[1], caption.replace(/\\label\{[^}]+\}/g, ""))) + tabular(shortTable(source));
  });

  // Images that stand in the text.
  body = replaceCommands(body, /^includegraphics$/, (c) => {
    if (c.args[0].startsWith("figures/snippet-") || c.args[0].startsWith("figures/image-")) return null;
    const width = simpleWidth(c.options.join(","));
    return width ? image(c.args[0].trim(), width) : snippet({ tex: lone(c.args[0], c.options.join(",")), width: null, float: "figure", what: c.args[0] });
  });
  // \tikz in a line of text, with a group or up to its semicolon.
  body = body.replace(/\\tikz\b\s*(?:\[[^\]]*\])?\s*(?:\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|[^;{]*(?:\{[^{}]*\}[^;{]*)*;)/g, (all) => snippet({ tex: all, width: null, float: "figure", what: "a drawing in a line" }));
  // The caption of a listing is one of its options.
  body = body.replace(/\x03\d+\x03/g, (all) => {
    const options = /^\\begin\{lstlisting\}\s*(?=\[)/.exec(paper.restore(all));
    if (!options) return all;
    const text = paper.restore(all).slice(options[0].length);
    const at = /(?:^\[|,)\s*(?:caption|title)\s*=\s*/.exec(text.split("\n\n")[0].slice(0, 2000));
    if (!at) return all;
    const from = at.index + at[0].length;
    const caption = text[from] === "{" ? braced(text, from)[0] : /^[^,\]]*/.exec(text.slice(from))![0];
    const label = /[[,]\s*label\s*=\s*\{?([^,\]}]+)/.exec(text.slice(0, 2000))?.[1].trim();
    return `${para("CAPTIONPARA", numbered("listing", label, caption.replace(/^\[[^\]]*\]/, "").replace(/\s+/g, " ").trim()))}${all}`;
  });
  // Drawings that are not LaTeX sources, such as a .pgf file.
  body = body.replace(/\\(?:input|include|import)\s*\{([^}]+)\}/g, (all, name) => snippet({ tex: all, width: null, float: "figure", what: name }));

  for (const s of snippets) [s.tex, s.what] = [paper.restore(plainLinks(s.tex)), plainLinks(s.what)];
  body = paper.restore(resolveLinks(tidy(body)));
  return { head: `${head(paper.definitions)}\n${claims.head}`, body, images, snippets, missing: [...missing] };
}

/** Definitions that pandoc understands and that the text may still need. */
function head(definitions: string): string {
  const keep: string[] = [];
  for (const m of definitions.matchAll(/\\(DeclareMathOperator)\*?/g)) {
    const found = /^\s*(?:\{[^{}]*\}\s*(?:\[[^\]]*\])?\s*\{(?:[^{}]|\{[^{}]*\})*\}(?:\[[^\]]*\])?)/.exec(definitions.slice(m.index + m[0].length));
    if (found) keep.push(m[0] + found[0]);
  }
  for (const m of definitions.matchAll(/\\newcommand\*?\s*\{?\\[A-Za-z]+\}?\s*\[\d\]\s*\[[^\]]*\]\s*(?=\{)/g)) keep.push(`${m[0]}{${braced(definitions, m.index + m[0].length)[0]}}`);
  for (const m of definitions.matchAll(/\\(?:re)?newenvironment\s*\{[A-Za-z]+\*?\}\s*(?:\[\d\])?\s*(?:\[[^\]]*\])?\s*(?=\{)/g)) {
    const [begin, next] = braced(definitions, m.index + m[0].length);
    const gap = /^\s*/.exec(definitions.slice(next))![0].length;
    if (definitions[next + gap] === "{") keep.push(`${m[0]}{${begin}}{${braced(definitions, next + gap)[0]}}`);
  }
  return keep.join("\n");
}

// ---- What the build wrote ----
/** \include gives each file its own .aux. Put them where the main one reads them, so the order stays. */
function joinAux(build: BuildOutput): string {
  const read = (name: string, level: number): string => (build.aux[name] ?? "").replace(/\\@input\{([^}]+)\.aux\}/g, (_, n) => (level < 5 ? read(n.split("/").at(-1)!, level + 1) : ""));
  return read(build.main, 0);
}
interface Label {
  number: string;
  page: string;
  title: string;
  kind: string;
}
function readLabels(aux: string): Map<string, Label> {
  const out = new Map<string, Label>();
  for (const m of aux.matchAll(/\\newlabel\{([^}]+)\}(?=\{)/g)) {
    const parts = groups(braced(aux, m.index + m[0].length)[0]);
    const name = m[1].replace(/@cref$/, "");
    const label = out.get(name) ?? { number: "", page: "", title: "", kind: "" };
    if (name !== m[1]) label.kind = /^\[([^\]]*)\]/.exec(parts[0] ?? "")?.[1] ?? label.kind;
    else Object.assign(label, { number: (parts[0] ?? "").replace(/[{}]/g, "").replace(/\\relax\s*/g, ""), page: parts[1] ?? "", title: parts[2] ?? "", kind: label.kind || (/^([A-Za-z]+)/.exec(parts[3] ?? "")?.[1] ?? "") });
    out.set(name, label);
  }
  return out;
}
/** The numbers in the list of contents, figures or tables, by kind and in order. LaTeX always writes them. */
function contents(aux: string, list: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const m of aux.matchAll(/\\@writefile\{([a-z]+)\}\{\\contentsline ?\{([a-z]+)\}\{\\numberline ?(?=\{)/g))
    if (m[1] === list) (out[m[2]] ??= []).push(braced(aux, m.index + m[0].length)[0].replace(/[{}]/g, ""));
  return out;
}

interface Reference {
  key: string;
  text: string;
}
function readReferences(bbl: string, bib: (key: string) => BibEntry | undefined, and = "and"): Reference[] {
  const [, source] = splitOnce(bbl, "\\begin{thebibliography}");
  // The harvard styles, such as agsm, write \harvarditem[short]{names}{year}{key}.
  const list = source && replaceCommands(source, /^harvarditem$/, (c) => `\\bibitem{${c.args[2]}}`, 3)
    .replace(/\\harvardand\b(\\ )?/g, `${and} `).replace(/\s*\\harvardyearleft\s*/g, " (").replace(/\s*\\harvardyearright\b\s*/g, ")")
    .replace(/\\newline\s*(?=\\harvardurl)/g, " ").replace(/\\harvardurl(?=\s*\{)/g, "\\url");
  if (list !== undefined)
    return splitOnce(list, "\\end{thebibliography}")[0]
      .split(/\\bibitem(?![A-Za-z])/)
      .slice(1)
      .map((item) => {
        item = item.replace(/%\s*\n/g, "").trim();
        const [all, , key] = /^(\[(?:[^[\]]|\[[^\]]*\])*\])?\s*\{([^}]+)\}/.exec(item) ?? ["", "", ""];
        const text = item
          .slice(all.length)
          .replace(/\{\\natexlab\{(\w*)\}\}|\\natexlab\{(\w*)\}/g, "$1$2")
          .replace(/\\penalty0\s?/g, "")
          .replaceAll("\\newblock", " ")
          .replace(/\\(?:urlprefix|urlstyle\{[^}]*\})/g, "")
          .replace(/\\doi\{([^}]+)\}/g, "doi: \\href{https://doi.org/$1}{$1}");
        return { key, text: text.replace(/\s+/g, " ").replace(/ +([.,;])(?=\s|$)/g, "$1").trim() };
      });
  // biblatex writes data and not text, so the entries of the .bib file give the text.
  return [...bbl.matchAll(/\\entry\{([^}]+)\}\{/g)].map(([, key]) => {
    const e = bib(key);
    if (!e) return { key, text: key };
    const safe = (t: string) => t.replace(/([&%#_])/g, "\\$1");
    const names = e.author.split(/\s+and\s+/).filter(Boolean).join("; ");
    const { volume = "", number = "", pages = "", publisher = "", url = "", eprint = "" } = e.more ?? {};
    const issue = `${volume}${number && `(${number})`}`;
    const where = [e.journal && `\\emph{${safe(e.journal)}}`, safe(issue), pages && safe(pages.replace(/\s*-+\s*/g, "–")), safe(publisher), e.year].filter(Boolean).join(", ");
    const arxiv = /^\d{4}\.\d{4,5}|^[a-z-]+\/\d{7}/.test(eprint);
    const doi = e.doi ? `doi: \\href{https://doi.org/${e.doi}}{${safe(e.doi)}}` : arxiv ? `\\href{https://arxiv.org/abs/${eprint}}{arXiv:${safe(eprint)}}` : url && `\\url{${url}}`;
    return { key, text: `${[safe(names), safe(e.title), where, doi].filter(Boolean).map((t) => t!.replace(/\.$/, "")).join(". ")}.` };
  });
}

interface Cite {
  number: number;
  /** What stands in the brackets: the number, or a label such as Knu84. */
  label?: string;
  author: string;
  year: string;
  /** All the names, for \citet*. */
  full: string;
}
/** Numbers come from \bibcite. A style with names instead of numbers gets the order of the reference list. */
function readCites(aux: string, bbl: string, references: Reference[], bib: (key: string) => BibEntry | undefined): Map<string, Cite> {
  const cites = new Map<string, Cite>();
  references.forEach((r, i) => {
    const e = bib(r.key);
    const names = (e?.author ?? "").split(/\s+and\s+/).filter(Boolean).map((n) => (n.includes(",") ? n.split(",")[0] : n.split(" ").at(-1)!));
    const author = names.length > 2 ? `${names[0]} et al.` : names.join(" and ");
    cites.set(r.key, { number: i + 1, author, year: e?.year ?? "", full: names.length > 2 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : author });
  });
  for (const m of aux.matchAll(/\\bibcite\{([^}]+)\}(?=\{)/g)) {
    const value = braced(aux, m.index + m[0].length)[0];
    const parts = groups(value);
    const printed = parts[0] ?? value;
    const number = /^\d+$/.test(printed) ? Number(printed) : cites.get(m[1])?.number;
    // Without a package for citations, \\bibitem[Bo(2021)] prints just that.
    const own = /^\{|^\d+$/.test(value) ? "" : value.replace(/[{}]/g, "").trim();
    const clean = (t = "") => t.replace(/^\{([^]*)\}$/, "$1").replace(/\{\\natexlab\{(\w*)\}\}/g, "$1").replace(/\\ /g, " ").trim();
    if (number) cites.set(m[1], { ...(own && { label: own }), ...(/^[\p{L}+]{1,6}\d{2}[a-z]?$/u.test(clean(printed)) && { label: clean(printed) }), number, year: clean(parts[1]).replace(/\\[A-Za-z]+\s*|[{}]/g, ""), author: clean(parts[2]), full: clean(parts[3]) || clean(parts[2]) });
  }
  // biblatex keeps its labels in the .bbl file.
  for (const entry of bbl.split(/\\entry(?=\{)/).slice(1)) {
    const cite = cites.get(braced(entry, 0)[0]);
    const alpha = /\\field\{labelalpha\}\{([^{}]+)\}/.exec(entry)?.[1];
    const extra = Number(/\\field\{extraalpha\}\{(\d+)\}/.exec(entry)?.[1] ?? 0);
    if (cite && alpha) cite.label = alpha + (extra ? String.fromCharCode(96 + extra) : "");
  }
  return cites;
}

// ---- Text ----
const CITE = /^([Cc]ite[A-Za-z]*|[Tt]extcite|[Pp]arencite|[Aa]utocite|supercite|footcite)$/;
/** How a style with names prints a citation. */
interface CiteNames {
  open: string;
  close: string;
  /** What \cite does: "t" gives Name (year), "p" gives (Name, year), and "" gives Name year. */
  cite: "t" | "p" | "";
  comma: string;
  /** Between two works. */
  between: string;
}
/** What natbib does for a \bibliographystyle when the paper sets nothing itself: open, close, between, comma. */
const PRESETS: Record<string, [string, string, string, string]> = {
  agsm: ["(", ")", ",", ""], kluwer: ["(", ")", ",", ""], dcu: ["(", ")", ";", ";"], aa: ["(", ")", ";", ""], named: ["[", "]", ";", ","], agu: ["[", "]", ";", ","],
  plainnat: ["[", "]", ",", ","], abbrvnat: ["[", "]", ",", ","], unsrtnat: ["[", "]", ",", ","],
};
/** Null for a style with numbers. The last setting of the paper counts, as in LaTeX. */
function citeNames(paper: Paper, cites: Map<string, Cite>, style: string): CiteNames | null {
  if (![...cites.values()].some((c) => c.author && c.year)) return null;
  const code = `${paper.style}\n${paper.definitions}`;
  const biblatex = /\\(?:usepackage|RequirePackage)\s*\[([^\]]*)\]\s*\{biblatex\}/.exec(code)?.[1];
  if (biblatex !== undefined) return /style\s*=\s*\{?(authoryear|apa|chicago-authordate|ext-authoryear)/.test(biblatex) ? { open: "(", close: ")", cite: "", comma: /style\s*=\s*\{?apa/.test(biblatex) ? "," : "", between: ";" } : null;
  const loaded = [...code.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{[^}]*\bnatbib\b[^}]*\}/g)];
  const later = [...code.matchAll(/\\(?:setcitestyle|biboptions)\s*(?=\{)/g)].map((m) => braced(code, m.index + m[0].length)[0]);
  if (!loaded.length && !later.length) return null;
  const out = { open: "(", close: ")", cite: /\\let\s*\\cite\s*=?\s*\\(citep|parencite)\b/.test(code) ? "p" : "t", comma: ",", between: ";" } as CiteNames;
  const options = [...loaded.map((m) => m[1] ?? ""), ...later].join(",").split(",").map((o) => o.trim());
  const own = /\\bibpunct\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}\{([^{}]*)\}\{([^{}]*)\}\{([^{}]*)\}\{([^{}]*)\}/.exec(paper.definitions);
  const preset = own ? own.slice(1) : null;
  if (own && /[ns]/.test(own[4])) return null;
  if (preset) [out.open, out.close, out.between, , out.comma] = preset;
  else if (style && !options.some((o) => /^(round|square|curly|angle|comma|semicolon|colon|authoryear|numbers|super|nobibstyle|(open|close|citesep|aysep|yysep)\s*=.*)$/.test(o))) [out.open, out.close, out.between, out.comma] = PRESETS[style] ?? [out.open, out.close, out.between, out.comma];
  let numbers = !loaded.length; // only a class can have loaded it then, and the known ones start with numbers
  for (const option of options) {
    if (/^(numbers|super)$/.test(option)) numbers = true;
    else if (option === "authoryear") numbers = false;
    else if (option === "round") [out.open, out.close] = ["(", ")"];
    else if (option === "square") [out.open, out.close] = ["[", "]"];
    else if (/^(comma|semicolon)$/.test(option)) out.between = option === "comma" ? "," : ";";
    const set = /^(open|close|aysep|citesep)\s*=\s*\{?([^{}]*)\}?$/.exec(option);
    if (set) out[({ aysep: "comma", citesep: "between" }[set[1]] ?? set[1]) as "open" | "close" | "comma" | "between"] = set[2];
  }
  return numbers ? null : out;
}

/** The style of the citations in the PDF, or `guess` when the PDF does not tell. */
function printedNames(printed: string, cites: Map<string, Cite>, guess: CiteNames | null): CiteNames | null {
  const text = printed.normalize("NFKC").replace(/-\s*\n\s*/g, "").replace(/\s+/g, " ");
  const count: Record<string, number> = {};
  const add = (what: string) => (count[what] = (count[what] ?? 0) + 1);
  let asked = 0;
  let seen = 0;
  for (const c of cites.values()) {
    const author = c.author.replace(/\\[A-Za-z]+\s*|[{}~\\]/g, (m) => (m === "~" ? " " : "")).trim();
    if (!/^[\p{L}][\p{L}\s.&'-]*$/u.test(author) || !/^\d{4}/.test(c.year)) continue; // an accent as a command, which the PDF writes in its own way
    asked++;
    const at = new RegExp(`${author.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s?")}(,?) ?([([]?)${c.year.slice(0, 4)}[a-z]?([,;)\\]]?)(?= ?(\\p{Lu})?)`, "gu");
    let here = false;
    for (const [, comma, open, after, next] of text.matchAll(at)) {
      here = true;
      if (open) add(open);
      else add(comma ? "comma" : "bare");
      if (/[)\]]/.test(after)) add(after);
      else if (after && next) add(after);
    }
    if (here) seen++;
  }
  if (asked < 3) return guess;
  if (seen < asked * 0.3) return seen ? guess : null;
  const more = (a: string, b: string) => (count[a] ?? 0) > (count[b] ?? 0);
  const out: CiteNames = guess ?? { open: "(", close: ")", cite: "t", comma: ",", between: ";" };
  if (count["("] || count[")"] || count["["] || count["]"]) [out.open, out.close] = (count["["] ?? 0) + (count["]"] ?? 0) > (count["("] ?? 0) + (count[")"] ?? 0) ? ["[", "]"] : ["(", ")"];
  if (count.comma || count.bare) out.comma = more("comma", "bare") ? "," : "";
  if (count[";"] || count[","]) out.between = more(",", ";") ? "," : ";";
  return out;
}

/** Citations as the paper prints them: [1, 3--5], or (Ada, 2020; Bell, 2021) with `names`. */
function citations(body: string, cites: Map<string, Cite>, missing: Set<string>, names: CiteNames | null): string {
  body = replaceCommands(body, /^nocite$/, () => "");
  return replaceCommands(body, CITE, (c) => {
    const command = c.name.replace("*", "").toLowerCase();
    const found: Cite[] = [];
    for (const key of c.args[0].split(",").map((k) => k.trim()).filter(Boolean)) {
      const cite = cites.get(key);
      if (cite) found.push(cite);
      else missing.add(`\\${c.name}{${key}}`);
    }
    if (!found.length) return "\0[??]";
    if (command === "citeauthor") return found.map((x) => link(citeId(x.number), x.author)).join(", ");
    if (command === "citeyearpar") return `\0${names?.open ?? "("}${found.map((x) => link(citeId(x.number), x.year)).join(", ")}${names?.close ?? ")"}`;
    if (command.startsWith("citeyear")) return found.map((x) => link(citeId(x.number), x.year)).join(", ");
    const numbers = [...new Set(found.map((x) => x.number))].sort((a, b) => a - b);
    const labelled = found.some((x) => x.label);
    const parts: string[] = labelled ? [...new Set(found)].map((x) => link(citeId(x.number), x.label ?? String(x.number))) : [];
    if (!labelled)     for (let i = 0, j; i < numbers.length; i = j + 1) {
      for (j = i; numbers[j + 1] === numbers[j] + 1; ) j++;
      const one = (n: number) => link(citeId(n), String(n));
      parts.push(j - i >= 2 ? `${one(numbers[i])}--${one(numbers[j])}` : numbers.slice(i, j + 1).map(one).join(", "));
    }
    const [before, after] = c.options.length > 1 ? c.options : ["", c.options[0] ?? ""];
    if (names && command !== "citenum" && command !== "supercite") {
      const kind = command === "cite" ? names.cite : /^(citet|textcite)$/.test(command) ? "t" : /^(citep|parencite|autocite|footcite)$/.test(command) ? "p" : command === "citealp" ? "p-" : "";
      // The same authors stand once: Ada, 2020, 2021.
      const works: { author: string; years: string[]; numbers: number[] }[] = [];
      for (const x of found) {
        const author = c.name.endsWith("*") ? x.full : x.author;
        if (works.at(-1)?.author === author) (works.at(-1)!.years.push(x.year), works.at(-1)!.numbers.push(x.number));
        else works.push({ author, years: [x.year], numbers: [x.number] });
      }
      // 2018a and 2018b print as 2018a,b.
      const years = ({ years: list, numbers }: (typeof works)[number], lead: string) => list.reduce((out, y, i) => {
        const same = i && /^\d+[a-z]$/.test(y) && y.slice(0, 4) === list[i - 1].slice(0, 4);
        return `${out}${i ? (same ? "," : ", ") : ""}${link(citeId(numbers[i]), i ? (same ? y.slice(4) : y) : lead + y)}`;
      }, "");
      const pre = before.trim() ? `${before.trim()} ` : "";
      const post = after.trim() ? `, ${after.trim()}` : "";
      if (kind === "t") return `\0${works.map((w, i) => `${link(citeId(w.numbers[0]), w.author)} ${names.open}${i ? "" : pre}${years(w, "")}${i === works.length - 1 ? post : ""}${names.close}`).join(", ")}`;
      const inside = `${pre}${works.map((w) => years(w, `${w.author}${command === "citealt" ? "" : names.comma} `)).join(`${names.between} `)}${post}`;
      return `\0${kind === "p" ? `${names.open}${inside}${names.close}` : inside}`;
    }
    const people = /^(citet|citealt|textcite)/.test(command) ? found.map((x) => x.author).filter(Boolean).join(", ") : "";
    return `\0${people ? `${people} ` : ""}[${before.trim() ? `${before.trim()} ` : ""}${parts.join(", ")}${after.trim() ? `, ${after.trim()}` : ""}]`;
  }).replace(/(^|\n[ \t]*\n[ \t]*|[([{])\0/g, "$1").replace(/[ \t]*\n?[ \t]*~?\0/g, " ");
}

const NAMES: Record<string, string> = { subsection: "section", subsubsection: "section", subfigure: "figure", subtable: "table", lstlisting: "listing", AMS: "equation", Item: "item" };
function crossReferences(body: string, labels: Map<string, Label>, missing: Set<string>, definitions: string): string {
  const cleveref = /\\usepackage\s*(?:\[([^\]]*)\])?\s*\{cleveref\}/.exec(definitions)?.[1] ?? "";
  body = replaceCommands(body, /^hyperref$/, (c) => (c.options.length ? link(labelId(c.options[0]), c.args[0]) : null));
  return replaceCommands(body, /^(ref|eqref|autoref|cref|Cref|pageref|nameref|vref|labelcref|subref)$/, (c) => {
    const command = c.name.replace("*", "");
    const found = c.args[0].split(",").map((key) => {
      const label = labels.get(key.trim());
      const value = command === "pageref" ? label?.page : command === "nameref" ? label?.title : label?.number;
      if (!value) missing.add(`\\${command}{${key.trim()}}`);
      return { value: value || "??", kind: label?.kind ?? "", id: labelId(key) };
    });
    if (command === "eqref") return `(${link(found[0].id, found[0].value)})`;
    if (!/^(autoref|[cC]ref)$/.test(command)) return found.map((f) => link(f.id, f.value)).join(", ");
    // The words that cleveref and hyperref print: "Figs. 1 to 3", "Table 2".
    const kind = NAMES[found[0].kind] ?? found[0].kind;
    let name = kind;
    if (command === "cref" && !cleveref.includes("noabbrev")) name = { figure: "fig.", equation: "eq." }[kind] ?? kind;
    if (name && (command !== "cref" || cleveref.includes("capitali"))) name = name[0].toUpperCase() + name.slice(1);
    if (found.length > 1) name = name.replace(/(\.?)$/, "s$1");
    const values = found.map((f) => (kind === "equation" && command !== "autoref" ? `(${f.value})` : f.value)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const row = values.length > 2 && values.every((v, i) => Number(v) === Number(values[0]) + i);
    if (found.length === 1) return link(found[0].id, `${name ? `${name}~` : ""}${values[0]}`);
    for (const [i, v] of values.entries()) values[i] = link(found.find((f) => v.replace(/[()]/g, "") === f.value)!.id, v);
    const text = row ? `${values[0]} to ${values.at(-1)}` : values.length > 2 ? `${values.slice(0, -1).join(", ")}, and ${values.at(-1)}` : values.join(" and ");
    return `${name ? `${name}~` : ""}${text}`;
  });
}

/** The body with the abstract and the keywords that some classes take before \begin{document} and print with the title. */
function preambleText({ body, definitions, expand }: Paper): string {
  const found: string[] = [];
  replaceCommands(definitions, /^(abstract|keywords?)$/, (c) => (found.push(`\\${c.name === "abstract" ? "abstract" : "keywords"}{${c.args[0]}}`), null));
  replaceEnvironments(definitions, /^(abstract|keywords?)$/, (e) => (found.push(e.source), ""));
  if (!found.length) return body;
  const text = `\n\n${expand(found.join("\n\n"))}\n\n`;
  return /\\maketitle\b/.test(body) ? body.replace(/\\maketitle\b/, (m) => m + text) : text + body;
}

function frontMatter(body: string, paper: Paper): string {
  // Some classes take the title in the text and not in the preamble.
  const source = `${paper.definitions}\n${body}`;
  const all = (names: RegExp) => {
    const out: { mark: string; text: string }[] = [];
    replaceCommands(source, names, (c) => (out.push({ mark: c.options[0] ?? "", text: paper.expand(c.args[0]) }), null));
    return out;
  };
  // \thanks holds an address or a mail. It stands under the names, with the mark of its author.
  const notes: string[] = [];
  const MARKS = ["*", "†", "‡", "§", "¶", "‖"];
  // Elsevier keeps the texts apart: \\fnref{one} in the name, and \\fntext[one]{..} behind it.
  const apart = new Map<string, string>();
  replaceCommands(source, /^(cortext|fntext|tnotetext)$/, (c) => (c.options[0] && apart.set(c.options[0].trim(), paper.expand(c.args[0])), null));
  const noted = (t: string): string => replaceCommands(t, /^(thanks|footnote|corref|fnref|tnoteref)$/, (c) => {
    if (/ref$/.test(c.name)) return c.args[0].split(",").map((k) => (apart.has(k.trim()) ? noted(`\\thanks{${apart.get(k.trim())}}`) : "")).join("");
    const text = c.args[0].replace(/\s+/g, " ").trim();
    if (!text) return "";
    const n = notes.includes(text) ? notes.indexOf(text) : notes.push(text) - 1;
    return `\\textsuperscript{${MARKS[n % MARKS.length].repeat(1 + Math.floor(n / MARKS.length))}}`;
  });
  const plain = (t: string) => replaceCommands(t, /^(thanks|footnote|corref|fnref|orcidlink|orcidID|inst|label)$/, () => "").replace(/\\\\(\[[^\]]*\])?/g, ", ").replace(/\s+/g, " ").trim();
  const title = plain(noted(all(/^title$/)[0]?.text ?? "").replace(/\\\\(\[[^\]]*\])?/g, " "));
  const sup = (mark: string) => (/^[\w,*\s\\$^{}†‡-]{1,12}$/.test(mark) && mark ? `\\textsuperscript{${mark.replace(/[$^{}]/g, "")}}` : "");
  // \\author{Name \\\\ Place \\and Name \\\\ Place}: the first line is the name.
  const places: string[] = [];
  // IEEE puts names and places into blocks of their own, joined by marks.
  const blocks = (t: string) => {
    const marked = replaceCommands(t, /^IEEEauthorrefmark$/, (c) => `\\textsuperscript{${c.args[0]}}`);
    if (!/\\IEEEauthorblock[NA]/.test(marked)) return marked;
    const people: string[] = [];
    replaceCommands(marked, /^IEEEauthorblock[NA]$/, (c) => {
      const text = c.args[0].replace(/\\\\(\[[^\]]*\])?/g, c.name.endsWith("N") ? " " : ", ").replace(/\s+/g, " ").trim();
      if (c.name.endsWith("N")) people.push(text.replace(/,$/, ""));
      else if (text && !places.includes(plain(text))) places.push(...text.split(/,\s*(?=\\textsuperscript)/).map(plain));
      return null;
    });
    return people.join(" \\and ");
  };
  const names = all(/^author$/)
    .flatMap((a) => noted(blocks(a.text)).split(/\\and\b|\\And\b|\\AND\b/).map((n) => {
      const [name, ...lines] = n.split(/\\\\(?:\[[^\]]*\])?/).map(plain).filter(Boolean);
      const place = lines.join(", ");
      if (place && !places.includes(place)) places.push(place);
      // The place comes before the notes: Ada a,*
      const [, person, marks] = /^([^]*?)((?:\\textsuperscript\{[*†‡§¶‖]+\})*)$/.exec((name ?? "").replace(/^and\s+|,$/g, ""))!;
      return person + sup(a.mark) + (sup(a.mark) && marks ? "\\textsuperscript{,}" : "") + marks;
    }))
    .filter((n) => n.trim());
  const authors = names.length === 2 ? names.join(" and ") : names.length > 1 ? `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}` : (names[0] ?? "");
  // Some papers write the addresses into \date. A date alone comes from the build and says little.
  const date = all(/^date$/)[0]?.text.replace(/\\(small|footnotesize|normalsize|large|today)\b/g, "") ?? "";
  const written = date.length > 60 ? date.split(/\\\\(?:\s*\[[^\]]*\])?/).map(plain).filter(Boolean) : [];
  const mails = [...new Set(all(/^(email|emailAdd|ead)$/).map((m) => plain(m.text)).filter((m) => m.includes("@")))];
  const contact = [...all(/^correspondingauthor$/).map((c) => `Corresponding author: ${plain(c.text)}`), ...new Set(all(/^equalcont$/).map((c) => plain(c.text))), ...all(/^subjclass$/).map((c) => `${c.mark || "2020"} Mathematics Subject Classification. ${plain(c.text)}`)];
  const affiliations = all(/^(affil|affiliations?|address|institute)$/).map((a) => para("AFFILPARA", sup(a.mark) + plain(a.text)));
  const front = titlePage(paper, source, title, authors) ?? `${para("TITLEPARA", title)}${para("AUTHORPARA", authors)}${affiliations.join("")}${places.map((x) => para("AFFILPARA", x)).join("")}${notes.map((n, i) => para("AFFILPARA", `\\textsuperscript{${MARKS[i % MARKS.length].repeat(1 + Math.floor(i / MARKS.length))}}${plain(n)}`)).join("")}${[...written, ...contact].map((x) => para("AFFILPARA", x)).join("")}${mails.length ? para("AFFILPARA", `Email: ${mails.join(", ")}`) : ""}`;
  const inText = /\\title\s*[[{]/.test(body);
  body = replaceCommands(body, /^(twocolumn|onecolumn)$/, (c) => `${c.options[0] ?? ""}\n\n`, 0);
  body = replaceCommands(body, /^(title|author|affil|affiliations?|address|institute|date|ead|email|emailAdd|cortext|fntext|correspondingauthor|equalcont|subjclass)$/, () => "");
  // Some classes print the title without \maketitle, and others want the abstract before it. The title comes first in both.
  if (/\\maketitle\b|\\begin\{frontmatter\}/.test(body) || (title && inText)) {
    const start = body.search(/\\maketitle\b|\\begin\{frontmatter\}|\\begin\{abstract\}|\\(?:abstract|keywords)\s*\{/);
    body = (start < 0 ? front + body : body.slice(0, start) + front + body.slice(start)).replace(/\\maketitle\b|\\begin\{frontmatter\}/g, "");
  }
  body = replaceCommands(body, /^keywords$/, (c) => `\n\n\\textbf{Keywords:} ${c.args[0]}\n\n`);
  body = replaceEnvironments(body, /^(keyword|keywords|IEEEkeywords)$/, (e) => `\n\n\\textbf{Keywords:} ${e.body.replace(/\s*\\sep\b\s*/g, ", ")}\n\n`);
  // The abstract also may be a command.
  body = replaceCommands(body, /^abstract$/, (c) => `\\begin{abstract}${c.args[0]}\\end{abstract}`);
  return replaceEnvironments(body, /^abstract$/, (e) => {
    const paragraphs = e.body.split(/\n\s*\n/).map((p) => p.replace(TEX_SKIP, " ").replace(/\\noindent\b\s*|\\vspace\*?\{[^}]*\}/g, "")).filter((p) => p.trim());
    return `${para("ABSTRACTTITLE", "Abstract")}${paragraphs.map((p) => para("ABSTRACTPARA", p)).join("")}`;
  });
}

/** The title page that a paper or its class draws by itself: every line of its \maketitle, centred. Null when there is none. */
function titlePage(paper: Paper, source: string, title: string, authors: string): string | null {
  const code = `${paper.style}\n${paper.definitions}`;
  const own = [...code.matchAll(/\\(?:renewcommand\*?\s*\{?\s*\\maketitle\s*\}?|def\s*\\maketitle)\s*(?=\{)/g)].at(-1);
  if (!own || !title) return null;
  let text = braced(code, own.index + own[0].length)[0];
  if (!/\\begin\{titlepage\}/.test(text)) return null; // the title of an article, which has its own layout here
  text = text.replace(/\\@([A-Za-z]+)(?:\{\})?/g, (_, name) => {
    let value = "";
    replaceCommands(source, new RegExp(`^${name}$`), (c) => ((value = c.args[0]), null));
    return name === "title" ? "\n\nTITLEPARA\n\n" : value;
  });
  text = replaceCommands(paper.expand(text), /^(vspace|hspace|vskip|thispagestyle|pagestyle|setlength|fontsize|label|thanks)$/, () => "\n\n")
    .replace(/\\(?:begin|end)\{[A-Za-z*]+\}|\\\\\*?(?:\s*\[[^\]]*\])?|\\(?:par|vfill|newpage|clearpage)\b/g, "\n\n")
    .replace(/\\(?:vskip|hskip|kern|topskip)\s*-?[\d.]+\s*[a-z]{2}/g, "\n\n")
    .replace(/\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|centering|bfseries|fill|hfill|null|noindent)\b/g, "");
  const lines = text.split(/\n\s*\n/).map((l) => l.replace(/^[\s{}]+(?=TITLEPARA)|(?<=TITLEPARA)[\s{}]+$/g, "").trim()).filter((l) => /[A-Za-z\d]/.test(l));
  if (!lines.includes("TITLEPARA")) return null;
  const first = authors.split(",")[0].trim();
  return `${lines.map((l) => (l === "TITLEPARA" ? para("TITLEPARA", title) : para(first && l.startsWith(first) ? "AUTHORPARA" : "AFFILPARA", l))).join("")}\n\n\\clearpage\n\n`;
}

/** The lists of contents, figures and tables become lists of Word, which style.ts fills. */
function wordLists(body: string, chapters: boolean): string {
  const NAMES: Record<string, string> = { tableofcontents: "Contents", listoffigures: "List of Figures", listoftables: "List of Tables" };
  return body.replace(/\\(tableofcontents|listoffigures|listoftables)\b/g, (_, name) => `${chapters ? "\n\n\\clearpage" : ""}\n\nLISTPARA ${NAMES[name]}\n\n`);
}

const LEVELS = ["chapter", "section", "subsection", "subsubsection"];
/** What the levels become. In a book each goes one down, or a chapter would look like its sections. */
const HEADINGS = ["section", "subsection", "subsubsection", "HEADINGFOUR"];
function sections(body: string, toc: Record<string, string[]>, chapters: boolean): string {
  const heading = (level: number, text: string) => `\n\n\\${chapters ? HEADINGS[level] : HEADINGS[level - 1]}*{${text.trim()}}\n\n`;
  const seen: Record<string, number> = {};
  const count = [0, 0, 0, 0];
  let appendix = false;
  const known = LEVELS.some((l) => toc[l]);
  // The label of a section goes into its heading.
  body = replaceCommands(body, /^(chapter|section|subsection|subsubsection)$/, (c) => `\\${c.name}{${c.args[0]}}\x02`)
    .replace(/\}\x02\s*((?:\\label\{[^}]+\}\s*)+)/g, (_, labels) => `${[...labels.matchAll(/\{([^}]+)\}/g)].map((m) => anchor(labelId(m[1]))).join("")}}`).replaceAll("\x02", "");
  return replaceCommands(body, /^(chapter|section|subsection|subsubsection|appendix)$/, ({ name, args }) => {
    const level = LEVELS.indexOf(name);
    if (level < 0) return name.endsWith("*") ? heading(LEVELS.indexOf(name.slice(0, -1)), args[0]) : null; // a star: no number
    const nth = seen[name] ?? 0;
    seen[name] = nth + 1;
    count[level]++;
    count.fill(0, level + 1);
    if (body.slice(0, body.indexOf(args[0])).includes("\\appendix") && !appendix && level < 2) {
      appendix = true;
      count[level] = 1;
    }
    const counted = count.slice(count[0] ? 0 : 1, level + 1).map((n, i) => (appendix && i === 0 ? String.fromCharCode(64 + n) : n)).join(".");
    const number = known ? (toc[name]?.[nth] ?? "") : counted;
    return heading(level, `${number ? `${number} ` : ""}${args[0].trim()}`);
  });
}

/** Put the printed number at the end of its line, because Word does not number equations. */
function equations(body: string, labels: Map<string, Label>, snippet: (s: Snippet) => string, count: (at: number, given?: string) => string | null): string {
  return replaceEnvironments(body, MATH, (e) => {
    if (/\\begin\{tikz/.test(e.body)) return `\n\n${snippet({ tex: `$\\displaystyle ${e.body.replace(/\\label\{[^}]*\}/g, "")}$`, width: null, float: "figure", what: "an equation" })}\n\n`;
    const targets = [...e.body.matchAll(/\\label\{([^}]+)\}/g)].map((m) => anchor(labelId(m[1]))).join("");
    const end = (row: string) => {
      const numbers: string[] = [];
      const tagged = /\\tag\b/.test(row);
      row = replaceCommands(row, /^(label|tag)$/, (c) => {
        const n = c.name.startsWith("tag") ? c.args[0] : labels.get(c.args[0])?.number;
        if (n) numbers.push(n);
        return "";
      });
      // A row without a label has a number too.
      const silent = /\\(nonumber|notag)\b/.test(row) || e.env.endsWith("*") || e.env === "displaymath" || !row.replace(/\\hline|\s/g, "");
      if (numbers.length && !tagged) count(e.from, numbers[0]);
      else if (!silent && !numbers.length) {
        const n = count(e.from);
        if (n) numbers.push(n);
      }
      row = row.replace(/\\(nonumber|notag)\b/g, "");
      return numbers.length ? `${row.trimEnd()} \\qquad (${numbers[0]})\n` : row;
    };
    if (/^(equation|multline|displaymath)/.test(e.env)) return `${targets}\\begin{${e.env}}${end(e.body)}\\end{${e.env}}`;
    // One number for each row. A \\ inside a matrix does not end a row.
    const hidden: string[] = [];
    const flat = replaceEnvironments(e.body, /./, (x) => `\0${hidden.push(x.source) - 1}\0`);
    const rows = flat.split(/(\\\\\*?(?:\[[^\]]*\])?)/).map((r, i) => (i % 2 ? r : end(r)));
    return `${targets}\\begin{${e.env}}${rows.join("").replace(/\0(\d+)\0/g, (_, n) => hidden[Number(n)])}\\end{${e.env}}`;
  });
}

// ---- Tables ----
/** A table that breaks over pages, as a normal one: the first head, and then the rows. */
function shortTable(source: string): string {
  if (!/^\\begin\{longtable\}/.test(source)) return source;
  const open = /^\\begin\{longtable\}(\[[^\]]*\])?/.exec(source)![0].length;
  const [spec, start] = braced(source, open);
  const parts = source.slice(start, source.lastIndexOf("\\end{longtable}")).split(/\\(endfirsthead|endhead|endfoot|endlastfoot)\b/);
  const chunk = (name: string) => parts[parts.indexOf(name) - 1] ?? "";
  const top = parts.includes("endfirsthead") ? chunk("endfirsthead") : parts.includes("endhead") ? chunk("endhead") : "";
  // The caption is gone, but the \\ after it is still there.
  return `\\begin{tabular}{${spec}}${(top + parts.at(-1)).replace(/^\s*\\\\(\[[^\]]*\])?/, "")}\\end{tabular}`;
}
/** A tabular that pandoc reads without surprises. Null when only TeX can draw it. */
function plainTable(source: string): string | null {
  if (/\\includegraphics|\\tikz\b|\\diagbox|\\rotatebox/.test(source)) return null;
  const rows = parseTable(source);
  if (!rows) return null;
  const columns = Math.max(...rows.map((r) => r.cells.reduce((n, c) => n + c.span, 0)));
  const align = Array.from({ length: columns }, (_, i) => rows.find((r) => r.cells.length === columns)?.cells[i]?.align[0] ?? "l");
  const cell = (t: string) => {
    t = replaceCommands(t, /^(cellcolor|columncolor|rowcolor)$/, () => "");
    t = replaceCommands(t, /^(makecell|thead|shortstack)$/, (c) => c.args[0].replace(/\\\\(\[[^\]]*\])?/g, " "));
    t = replaceCommands(t, /^tnote$/, (c) => `\\textsuperscript{${c.args[0]}}`);
    t = t.replace(/\\(centering|raggedright|raggedleft|arraybackslash|hfill)\b\s*/g, "").trim();
    const bold = /^\\bfseries\b\s*/.exec(t);
    return bold ? `\\textbf{${t.slice(bold[0].length)}}` : t.replace(/\n\s*\n/g, " ");
  };
  const heads = rows.filter((r) => r.head).length;
  const lines = rows.map((r, i) => r.cells.map((c, k) => {
    const text = `${i === 0 && k === 0 ? `HEADROWS${heads} ` : ""}${cell(c.text)}`;
    return c.span > 1 ? `\\multicolumn{${c.span}}{${c.align[0] ?? "c"}}{${text}}` : text;
  }).join(" & "));
  return `\\begin{tabular}{${align.join("")}}\n${lines.join(" \\\\\n")} \\\\\n\\end{tabular}`;
}

/** Text around a table or image, such as notes, without the commands that only place it. */
function leftover(text: string, without: RegExp): string {
  text = replaceEnvironments(text, without, () => "");
  text = replaceCommands(text, /^(resizebox)$/, (c) => c.args[2], 3);
  text = replaceCommands(text, /^(scalebox|adjustbox|rotatebox)$/, (c) => c.args[1], 2);
  text = replaceCommands(text, /^(setlength|addtolength|fontsize)$/, () => "", 2);
  text = replaceCommands(text, /^(vspace|hspace|label|renewcommand|captionsetup|linespread|phantom|hphantom|vphantom)$/, () => "");
  text = text
    .replace(/\\(?:begin|end)\{[A-Za-z*]+\}(?:\[[^\]]*\]|\{[^{}]*\})*/g, " ")
    .replace(/\\item\s*\[([^\]]*)\]/g, "\\textsuperscript{$1}")
    .replace(/\\item\b/g, " ")
    .replace(/\\(centering|centerline|raggedright|raggedleft|tiny|scriptsize|footnotesize|small|normalsize|large|selectfont|hfill|hfil|vfill|quad|qquad|smallskip|medskip|bigskip|noindent|par|arraystretch|tabcolsep|linewidth|textwidth|columnwidth|toprule|midrule|bottomrule|hline|leavevmode|relax|strut|null)\b/g, " ")
    .replace(/\\\\(\[[^\]]*\])?|\\[,;! ]/g, " ");
  // Lengths and braces that belonged to a wrapper are not text.
  return /[A-Za-z]{2}/.test(text.replace(/\\[A-Za-z]+/g, "").replace(/\b[\d.]+(pt|cm|mm|in|em|ex)\b/g, "")) ? text.replace(/\s+/g, " ").trim() : "";
}
/** A width that Word can use. Null when the options do more, such as a crop, so that TeX has to draw it. */
function simpleWidth(options: string): string | null {
  let width = "\\linewidth";
  for (const o of options.split(",").map((x) => x.trim()).filter(Boolean)) {
    const [, key, value] = /^([a-z]+)\s*(?:=\s*(.*))?$/i.exec(o) ?? [];
    if (key === "keepaspectratio" || key === "alt" || key === "draft" || (key === "page" && value === "1")) continue;
    if (key !== "width" || !value) return null;
    const part = /^([\d.]*)\s*\\(?:line|text|column)width$/.exec(value);
    if (part) width = `${Math.min(1, Number(part[1] || 1))}\\linewidth`;
    else if (/^[\d.]+\s*(cm|mm|in|pt)$/.test(value)) width = value;
    else return null;
  }
  return width;
}

// ---- Last pass ----
/** Commands for spacing and page layout, with their number of arguments. They say nothing in Word. */
const SILENT: [RegExp, number][] = [
  [/^(setlength|addtolength|setcounter|addtocounter|markboth|fontsize|addvspace)$/, 2],
  [/^addcontentsline$/, 3],
  [/^(vspace|hspace|vskip|pagestyle|thispagestyle|linespread|enlargethispage|phantom|hphantom|vphantom|markright|label|bibliographystyle|hypersetup|pagenumbering|captionsetup|graphicspath|pdfbookmark|index|FloatBarrier|color|pagecolor)$/, 1],
];
/** \vskip0.6cm and its kind have no braces. When the word after one moves up to it, pandoc drops all the text before that place. */
const TEX_SKIP = /\\(?:[vh]skip|kern)(?![A-Za-z])\s*[-+]?\s*(?:[\d.]+\s*(?:true\s*)?(?:pt|em|ex|cm|mm|in|bp|sp|pc|dd|cc|mu)|[\d.]*\\[A-Za-z]+)(?:\s*(?:plus|minus)\s*[-\d.]+\s*(?:fil+|pt|em|ex|cm|mm|in|bp|sp|pc|dd|cc|mu))*/g;
const SILENT_WORDS = /\\(noindent|centering|scriptsize|footnotesize|small|normalsize|raggedright|nolinenumbers|linenumbers|appendix|FloatBarrier|tableofcontents|listoffigures|listoftables|doublespacing|onehalfspacing|singlespacing|sloppy|fussy|frontmatter|mainmatter|backmatter|balance|protect|selectfont|vfill|flushbottom|raggedbottom|newline|smallskip|medskip|bigskip|makeatletter|makeatother|printindex|leavevmode|phantomsection|makenomenclature)\b[ \t]*/g;
const SILENT_ENVS = /\\(?:begin|end)\{(?:singlespace|doublespace|onehalfspace|spacing|landscape|sloppypar|linenumbers|frontmatter|center|flushleft|flushright|small|footnotesize|widetext|adjustwidth|threeparttable|adjustbox|refsection|refsegment|subequations)\*?\}(?:\{[^{}]*\})*/g;

function tidy(body: string): string {
  const hidden: string[] = [];
  const hide = (t: string) => `\0${hidden.push(plainLinks(t)) - 1}\0`;
  body = body.replace(/\\(clearpage|cleardoublepage|newpage|pagebreak)\b(\[\d\])?/g, "\n\nPAGEBREAK\n\n");
  body = replaceCommands(body, /^label$/, (c) => anchor(labelId(c.args[0])));
  for (const [names, n] of SILENT) body = replaceCommands(body, names, () => "", n);
  body = body.replace(TEX_SKIP, " ").replace(SILENT_WORDS, "").replace(SILENT_ENVS, "\n\n");
  body = replaceCommands(body, /^(makecell|mbox|hbox|uline|textnormal|rotatebox)$/, (c) => (c.name === "rotatebox" ? null : c.args[0].replace(/\\\\/g, " ")));
  // The title of a coloured box stands in its options.
  body = body.replace(/(\\begin\{[A-Za-z]+\})\s*\[((?:[^\[\]{}]|\{(?:[^{}]|\{[^{}]*\})*\})*title\s*=(?:[^\[\]{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\]/g, (_, begin, options) => {
    const title = /title\s*=\s*(\{(?:[^{}]|\{[^{}]*\})*\}|[^,]*)/.exec(options)![1];
    return `${begin}\n\n\\textbf{${title.replace(/^\{([^]*)\}$/, "$1")}}\n\n`;
  });
  // enumitem says label=(\alph*). Pandoc knows the older way to write it: (a).
  const COUNTERS: Record<string, string> = { alph: "a", Alph: "A", roman: "i", Roman: "I", arabic: "1" };
  body = body.replace(/(\\begin\{(enumerate|itemize|description)\})\s*\[((?:[^\[\]]|\[[^\]]*\])*)\]/g, (all, begin, env, options) => {
    if (!/=|^(nosep|noitemsep|leftmargin|resume)/.test(options)) return all;
    const label = /label=\{?((?:[^,{}]|\{[^}]*\})*)/.exec(options)?.[1].replace(/\\(alph|Alph|roman|Roman|arabic)\*/, (_, c) => COUNTERS[c]).replace(/\\[A-Za-z]+\s*/g, "").replace(/[{}]/g, "");
    return env === "enumerate" && label ? `${begin}[${label}]` : begin;
  });
  body = replaceCommands(body, /^paragraph$/, (c) => `\n\n\\textbf{${c.args[0]}} `);
  body = body.replaceAll("\\HEADINGFOUR*", "\\paragraph*");
  body = replaceCommands(body, /^ce$/, (c) => (/^[\w()+\-^{} ]+$/.test(c.args[0]) ? c.args[0].replace(/\^\{?([\d+-]+)\}?|(?<=[A-Za-z)])(\d+)|(?<=[A-Za-z\d)])([+-])(?=\s|$)/g, (_, up, down, sign) => (down ? `\\textsubscript{${down}}` : `\\textsuperscript{${(up ?? sign).replace("-", "−")}}`)) : null));
  body = replaceCommands(body, /^ding$/, (c) => ({ 51: "✓", 52: "✔", 53: "✕", 55: "✗", 56: "✘", 72: "★", 73: "✩" })[c.args[0]] ?? null);
  body = replaceCommands(body, /^nolinkurl$/, (c) => `\\texttt{${c.args[0].replace(/(?<!\\)_/g, "\\_")}}`);
  body = replaceEnvironments(body, MATH, (e) => hide(plainFormula(e.source)));
  body = inlineMath(body, (m) => mathToText(plainLinks(plainFormula(m))), (m) => hide(plainFormula(m)));
  body = replaceCommands(body, /^ensuremath$/, (c) => mathToText(plainFormula(c.args[0])));
  body = body.replace(/\\q?quad\b\s*/g, " ");
  while (body.includes("\0")) body = body.replace(/\0(\d+)\0/g, (_, n) => hidden[Number(n)]);
  return body.replace(/\n[ \t]*\n\s*/g, "\n\n");
}

/**
 * Mathematics in a line, as $..$ or \(..\), and with `display` also $$..$$ and \[..\].
 * It reads from the left as TeX does, because in $a$$b$ the two signs in the middle are no display.
 */
export function inlineMath(text: string, fn: (source: string) => string, display?: (source: string) => string): string {
  let out = "";
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    const open = ["\\(", "\\[", "$$", "$"].find((o) => text.startsWith(o, i));
    if (!open) {
      if (text[i] === "\\") i++;
      continue;
    }
    const close = { "\\(": "\\)", "\\[": "\\]", $$: "$$", $: "$" }[open]!;
    const from = i + open.length;
    let depth = 0;
    let end = from;
    for (; end < text.length; end++) {
      if (depth === 0 && text.startsWith(close, end)) break;
      if (text[end] === "\\") end++;
      else if (text[end] === "{") depth++;
      else if (text[end] === "}" && --depth < 0) break;
    }
    // A sign that stays alone is left as it is.
    if (end >= text.length || depth < 0 || end === from) continue;
    const inner = text.slice(from, end);
    out += text.slice(at, i) + (open === "$$" || open === "\\[" ? (display ? display(open + inner + close) : open + inner + close) : fn(inner));
    at = end + close.length;
    i = at - 1;
  }
  return out + text.slice(at);
}

const SYMBOLS: Record<string, string> = {
  times: " × ", le: " ≤ ", leq: " ≤ ", ge: " ≥ ", geq: " ≥ ", in: " ∈ ", approx: " ≈ ", neq: " ≠ ", ne: " ≠ ", pm: " ± ", sim: "∼", cdot: "·", to: " → ", rightarrow: " → ", infty: "∞", ldots: "…", dots: "…", circ: "°",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε", eta: "η", theta: "θ", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "ϕ", chi: "χ", psi: "ψ", omega: "ω", Delta: "Δ", Sigma: "Σ", Omega: "Ω",
};
/** Short mathematics as text, so that people can edit and comment on it in Word. The rest stays an equation. */
export function mathToText(source: string): string {
  if (source.trim() === "-") return "−";
  if (source.trim() === "+") return "+";
  const kept: string[] = [];
  const keep = (text: string) => `\x01${kept.push(text) - 1}\x01`;
  let math = source
    .replace(/\\(log|ln|exp|min|max)(?![A-Za-z])/g, "\\text{$1}")
    .replace(/\\texttt\{[^}]*\}/g, keep)
    .replace(/\\(?:text|mathrm)\{([^{}]*)\}/g, (_, t) => keep(t))
    .replaceAll("{,}", () => keep(","))
    .replaceAll("{=}", () => keep("="))
    .replaceAll("\\%", () => keep("\\%"))
    .replace(/\\[,;!]/g, " ")
    .replace(/\\([A-Za-z]+)/g, (all, name) => SYMBOLS[name] ?? all);
  if (/[\\&]/.test(math)) return `$${source}$`;
  math = math
    .replace(/(?<![A-Za-z])([A-Za-z])(?![A-Za-z])/g, "\\emph{$1}")
    .replace(/\^\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}|\^(\\emph\{.\}|\x01\d+\x01|\S)/g, (_, a, b) => `\\textsuperscript{${a ?? b}}`)
    .replace(/_\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}|_(\\emph\{.\}|\x01\d+\x01|\S)/g, (_, a, b) => `\\textsubscript{${a ?? b}}`)
    .replace(/\s*([=<>])\s*/g, " $1 ")
    .replace(/(?<![\w)\x01])-(?=[\d\x01])/g, "−")
    .replace(/\s+/g, " ")
    .trim();
  while (math.includes("\x01")) math = math.replace(/\x01(\d+)\x01/g, (_, n) => kept[Number(n)]);
  return math;
}

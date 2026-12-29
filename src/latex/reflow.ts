import { scan } from "./scan";

/**
 * Hard-wrapped prose looks ragged in a pane that is narrower than the wrap column.
 * `softBreaks` finds the line breaks that TeX reads as a plain space. The editor draws those as a space,
 * so a paragraph fills the pane at any width while the file keeps its lines.
 */
export interface Span {
  from: number;
  to: number;
}

/** Commands that stand on their own line. Unknown commands count as prose, because papers use macros for numbers. */
const STRUCTURAL =
  /^\\(?:part|chapter|(?:sub){0,2}section|(?:sub)?paragraph|begin|end|item|bibitem|label|caption|captionof|captionsetup|input|include|includegraphics|includeonly|adjustbox|resizebox|centering|raggedright|small|footnotesize|scriptsize|normalsize|maketitle|title|author|date|affil|keywords|tableofcontents|appendix|(?:clear|new|cleardouble)page|bibliography|bibliographystyle|printbibliography|addbibresource|thispagestyle|pagestyle|pagenumbering|documentclass|usepackage|RequirePackage|externaldocument|graphicspath|hypersetup|newcommand|renewcommand|providecommand|DeclareMathOperator|newenvironment|newtheorem|newif|def|edef|let|set[a-z]+|addto[a-z]+|if[a-zA-Z]*|else|fi|vspace|hspace|vfill|bigskip|medskip|smallskip|noindent|par|(?:no)?linenumbers|toprule|midrule|bottomrule|hline|cline|cmidrule|multicolumn|\[|\])(?![A-Za-z@])\*?/;

/** Environments where the line layout carries meaning for the reader. */
const KEEP_LINES =
  /^(?:tabular[xy*]?|tabulary|longtable|array|tikzpicture|scope|axis|algorithm\w*|matrix|[pbvV]matrix|cases|split|aligned|thebibliography|filecontents\*?)$/;

export function softBreaks(text: string): Span[] {
  if (!text.includes("\n")) return [];
  const tokens = scan(text);

  // Zones where every line break stays: preamble, math, raw environments, tables.
  const zones: Span[] = [];
  const stack: { env: string; from: number }[] = [];
  const comments = new Set<number>(); // ends of comments
  let documentClass = false;
  for (const t of tokens) {
    if (t.type === "comment") comments.add(t.to);
    else if (t.type === "raw" || (t.type === "math" && t.display)) zones.push({ from: t.from, to: t.to });
    else if (t.type === "command" && t.name === "documentclass") documentClass = true;
    else if (t.type === "begin") {
      if (t.env === "document" && documentClass) zones.push({ from: 0, to: t.from });
      if (KEEP_LINES.test(t.env)) stack.push({ env: t.env, from: t.from });
    } else if (t.type === "end" && stack.at(-1)?.env === t.env) zones.push({ from: stack.pop()!.from, to: t.to });
  }
  for (const s of stack) zones.push({ from: s.from, to: text.length });
  zones.sort((a, b) => a.from - b.from);

  const breaks: Span[] = [];
  let zone = 0;
  let zoneEnd = -1;
  let depth = 0; // brace depth, to see a command whose argument goes on in the next line
  let tok = 0;
  let lineFrom = 0;
  while (true) {
    const nl = text.indexOf("\n", lineFrom);
    if (nl < 0) break;
    const depthBefore = depth;
    for (; tok < tokens.length && tokens[tok].from < nl; tok++) {
      if (tokens[tok].type === "open") depth++;
      else if (tokens[tok].type === "close") depth = Math.max(0, depth - 1);
    }
    let nextTo = text.indexOf("\n", nl + 1);
    if (nextTo < 0) nextTo = text.length;
    const line = text.slice(lineFrom, nl);
    const next = text.slice(nl + 1, nextTo);
    const nextTrim = next.trimStart();
    while (zone < zones.length && zones[zone].from <= nl) zoneEnd = Math.max(zoneEnd, zones[zone++].to);
    const lineTrim = line.trimStart();
    const standsAlone =
      STRUCTURAL.test(lineTrim) && !/^\\(?:item|noindent|bibitem)(?![A-Za-z])/.test(lineTrim) && depth <= depthBefore;
    if (
      nl >= zoneEnd &&
      lineTrim !== "" &&
      nextTrim !== "" &&
      !comments.has(nl) &&
      nextTrim[0] !== "%" &&
      nextTrim[0] !== "}" &&
      !STRUCTURAL.test(nextTrim) &&
      !standsAlone &&
      !/\\\\(?:\[[^\]]*\])?\s*$/.test(line)
    ) {
      breaks.push({ from: lineFrom + line.trimEnd().length, to: nl + 1 + (next.length - nextTrim.length) });
    }
    lineFrom = nl + 1;
  }
  return breaks;
}

/** The wrap column of a file: the length that 80% of its prose lines stay under, or 0 when it is not hard-wrapped. */
export function wrapColumn(text: string): number {
  const breaks = softBreaks(text);
  if (breaks.length < 5) return 0;
  const lengths = breaks.map((b) => b.from - (text.lastIndexOf("\n", b.from - 1) + 1)).sort((a, b) => a - b);
  const column = lengths[Math.floor(lengths.length * 0.8)];
  return column > 140 ? 0 : column;
}

/** Fill one paragraph, given without its soft breaks, to a column. */
export function fill(paragraph: string, column: number, indent = ""): string {
  const lines: string[] = [];
  let line = "";
  for (const word of paragraph.trim().split(/[ \t]+/)) {
    // Never start a line with a word that would change its meaning there.
    if (line && indent.length + line.length + 1 + word.length > column && word[0] !== "%" && !STRUCTURAL.test(word)) {
      lines.push(indent + line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  lines.push(indent + line);
  return lines.join("\n");
}

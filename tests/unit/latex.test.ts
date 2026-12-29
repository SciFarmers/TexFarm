import { expect, test } from "vitest";
import { fill, softBreaks, wrapColumn } from "../../src/latex/reflow";
import { outline, parseBib, ProjectIndex, shortCite } from "../../src/latex/project";
import { parseLog } from "../../src/latex/log";
import { parseCsv, parseTable } from "../../src/latex/table";
import { targetAt } from "../../src/latex/target";
import { argsAfter, scan } from "../../src/latex/scan";

/** The text as the editor shows it. */
function shown(text: string) {
  let out = "";
  let at = 0;
  for (const b of softBreaks(text)) {
    out += text.slice(at, b.from) + " ";
    at = b.to;
  }
  return out + text.slice(at);
}

test("joins hard-wrapped prose, also at macros and citations", () => {
  expect(shown("one two\nthree\n\\citep{a,\nb} four\n\\MyNumber{} five\n\nnext\npar")).toBe(
    "one two three \\citep{a, b} four \\MyNumber{} five\n\nnext par",
  );
});
test("keeps structure on its own lines", () => {
  const t = "\\section{A}\n\\label{a}\ntext\n\\begin{figure}[t]\n\\centering\n\\includegraphics{x}\n\\end{figure}\nmore";
  expect(shown(t)).toBe(t);
});
test("joins a caption that spans lines but keeps its label apart", () => {
  expect(shown("\\caption{\\textbf{A.}\n(a) Data.\nMore.}\n\\label{f}")).toBe("\\caption{\\textbf{A.} (a) Data. More.}\n\\label{f}");
});
test("joins list items and drops the indent of the next line", () => {
  expect(shown("\\item one\n  two\n\\item three")).toBe("\\item one two\n\\item three");
});
test("keeps comments, forced breaks, tables, math and verbatim", () => {
  for (const t of [
    "a % note\nb",
    "a\n% note\nb",
    "a \\\\\nb",
    "a \\\\[2pt]\nb",
    "\\begin{tabular}{l}\na & b\nc\n\\end{tabular}",
    "\\begin{equation}\na\n+b\n\\end{equation}",
    "\\[\na\n+b\n\\]",
    "\\begin{verbatim}\n% a\nb\n\\end{verbatim}",
    "\\documentclass{x}\nfoo\nbar\n\\begin{document}",
  ])
    expect(shown(t)).toBe(t);
  expect(shown("5\\% of\nall")).toBe("5\\% of all");
});
test("finds the wrap column, and fill keeps every word", () => {
  const words = Array.from({ length: 200 }, (_, i) => "w".repeat(1 + (i % 9))).join(" ");
  const filled = fill(words, 80);
  expect(Math.max(...filled.split("\n").map((l) => l.length))).toBeLessThanOrEqual(80);
  expect(filled.replace(/\n/g, " ")).toBe(words);
  expect(wrapColumn(filled)).toBeGreaterThan(70);
  expect(wrapColumn("one line\n\nanother")).toBe(0);
});
test("scanner survives half-typed source", () => {
  for (const t of ["\\", "\\begin{", "$x", "\\[ a", "{{{", "\\cite{a", "\\begin{verbatim} x", "}"]) expect(() => scan(t)).not.toThrow();
  expect(argsAfter("[a{]}]{b\\}c}{", 0).length).toBe(2);
});
test("project index", () => {
  const p = new ProjectIndex();
  p.setAll({
    "sup.tex": "\\documentclass{a}",
    "main.tex": "\\documentclass{a}\\label{x}\\begin{equation}\\label{eq}\\end{equation}",
    "n.tex": "\\newcommand{\\N}{120}\\newcommand{\\M}{\\N{} of 5}\\newcommand{\\F}[1]{#1}",
    "r.bib": "@article{k1, author = {Collins, Ryan L. and Brand, H and X, Y}, title={A {SV} map}, year = 2020}\n@book{k2,author={Ann Lee},year={1999}}",
  });
  expect(p.mains).toEqual(["main.tex", "sup.tex"]);
  expect(p.labels).toEqual(["eq", "x"]);
  expect([p.value("M"), p.value("F"), p.value("zz")]).toEqual(["120 of 5", undefined, undefined]);
  expect([...p.bib.values()].map(shortCite)).toEqual(["Collins et al. 2020", "Lee 1999"]);
  p.setAux("\\newlabel{x}{{3}{7}{Title}{figure.3}{}}");
  expect(p.numbers.get("x")).toBe("3");
  expect(parseBib("@article{broken")).toEqual([]);
});
test("outline", () => {
  expect(outline("\\section*{A \\textbf{b}}\n% \\section{no}\n\\subsection[s]{C}").map((h) => [h.level, h.title])).toEqual([
    [2, "A b"],
    [3, "C"],
  ]);
});
test("log parser", () => {
  const log = [
    "(./main.tex (./sections/a.tex",
    "./sections/a.tex:12: Undefined control sequence.",
    "l.12 some \\nosuch",
    "LaTeX Warning: Citation `k' on page 1 undefined on input line 14.",
    "Overfull \\hbox (12.3pt too wide) in paragraph at lines 20--22",
    "[]\\T1/ptm (text",
    ")",
    "Package natbib Warning: There were undefined citations.",
  ].join("\n");
  expect(parseLog(log)).toEqual([
    { severity: "error", message: "Undefined control sequence \\nosuch", file: "sections/a.tex", line: 12 },
    { severity: "warning", message: "Citation `k' on page 1 undefined.", file: "sections/a.tex", line: 14 },
    { severity: "warning", message: "There were undefined citations.", file: "main.tex", line: undefined },
    { severity: "box", message: "Overfull \\hbox (12.3pt too wide)", file: "sections/a.tex", line: 20 },
  ]);
});

test("finds what a click is on", () => {
  const t = "x \\citep[see][]{a1,\nb2} y \\href{u}{v} \\ref{fig:a} \\includegraphics[width=1cm]{figs/p}";
  expect(targetAt(t, t.indexOf("b2") + 1)).toEqual({ kind: "cite", keys: ["b2"] });
  expect(targetAt(t, t.indexOf("citep"))).toEqual({ kind: "cite", keys: ["a1", "b2"] });
  expect(targetAt(t, t.indexOf("fig:a"))).toEqual({ kind: "ref", label: "fig:a" });
  expect(targetAt(t, t.indexOf("figs/p"))).toEqual({ kind: "figure", name: "figs/p" });
  expect(targetAt(t, t.indexOf("{u}") + 1)).toBeNull();
  expect(targetAt(t, 0)).toBeNull();
});
test("finds entries and labels, with the figure behind a label", () => {
  const index = new ProjectIndex();
  index.setAll({
    "r.bib": "@article{x, title={T}}\n@article{y,\n doi = {https://doi.org/10.1/ab}, journal={J}}",
    "a.tex": "\\section{S}\\label{s}\n\\begin{figure}\n\\includegraphics[width=1cm]{p}\n\\caption[short]{\\textbf{A} b.}\\label{f}\n\\end{figure}\n\\begin{equation}a\\label{e}\\end{equation}\n\\begin{table}\\caption{C}\\label{t}\\end{table}",
  });
  expect(index.bib.get("y")).toMatchObject({ doi: "10.1/ab", journal: "J" });
  expect(index.bibPlace("y")).toEqual({ path: "r.bib", line: 2 });
  expect(index.labelPlace("s")).toMatchObject({ kind: "Section", line: 1 });
  expect(index.labelPlace("f")).toEqual({ path: "a.tex", line: 4, kind: "Figure", image: "p", caption: "A b." });
  expect(index.labelPlace("e")).toMatchObject({ kind: "Equation" });
  expect(index.labelPlace("t")).toMatchObject({ kind: "Table", caption: "C" });
  expect(index.labelPlace("none")).toBeNull();
});

test("reads a table with spans, lines, comments and escaped signs", () => {
  const t = "\\begin{tabular}{@{}l*{2}{r}c@{}}\n\\toprule\n & \\multicolumn{2}{c}{Pos} & \\\\\n\\cmidrule(lr){2-3}\nA & b \\& c & 1\\% & x \\\\[2pt]\n\\midrule % note & here\n\\textbf{r} & 2 & {a & b} & $x$ \\\\\n\\bottomrule\n\\end{tabular}";
  const rows = parseTable(t)!;
  expect(rows.map((r) => r.cells.map((c) => c.text))).toEqual([["", "Pos", ""], ["A", "b \\& c", "1\\%", "x"], ["\\textbf{r}", "2", "{a & b}", "$x$"]]);
  expect(rows.map((r) => [r.head, r.rule])).toEqual([[true, true], [true, false], [false, true]]);
  expect(rows[0].cells[1]).toMatchObject({ span: 2, align: "center" });
  expect(rows[1].cells.map((c) => c.align)).toEqual(["left", "right", "right", "center"]);
  expect(t.slice(rows[2].cells[1].from)).toMatch(/^2 &/);
  expect(parseTable("\\begin{tabular}{l}\\begin{tabular}{l}a\\end{tabular}\\end{tabular}")).toBeNull();
  expect(parseTable("\\begin{tabular}{l")).toBeNull();
  expect(parseTable("\\begin{tabularx}{\\linewidth}{lX}a & b\\end{tabularx}")![0].cells.map((c) => c.text)).toEqual(["a", "b"]);
});
test("reads csv with quotes and line breaks", () => {
  expect(parseCsv('a,b\r\n"x, ""y""","1\n2"\n,\n', ",")).toEqual([["a", "b"], ['x, "y"', "1\n2"], ["", ""]]);
  expect(parseCsv("a\tb\nc\td\ne\tf", "\t", 2)).toEqual([["a", "b"], ["c", "d"]]);
});

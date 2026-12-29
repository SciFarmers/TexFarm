import { expect, test } from "vitest";
import { flatten } from "../../src/word/flatten";
import { mathToText, prepare } from "../../src/word/prepare";
import { blocks, stripComments } from "../../src/word/tex";

const flat = (preamble: string, body: string, files: Record<string, string> = {}) => flatten(`${preamble}\\begin{document}${body}\\end{document}`, (p) => files[p]);
const word = (body: string, aux = "") => prepare(flat("", body), { main: "main", aux: { main: aux }, bbl: "" }, () => undefined);

test("comments go like in TeX, and a % in an address stays", () => {
  expect(stripComments("a % x\n  b\n% y\nc")).toBe("a b\nc");
  expect(stripComments("a % x\n\nb")).toBe("a \n\nb");
  expect(stripComments("5\\% \\url{e.org/%20}")).toBe("5\\% \\url{e.org/\\%20}");
});
test("macros, switches, rounded numbers and inputs", () => {
  const preamble = String.raw`\newcommand{\N}{0.958 [0.948, 0.968]}\newcommand{\M}{70.1 [65, 74]}\newcommand{\Z}{0.804 [0, 1]}
\def\aux#1 #2\relax{#1}\newcommand{\pointof}[1]{\expandafter\aux#1 \relax}\newcommand{\roundof}[2]{\fpeval{round(\pointof{#1},#2)}}
\newif\ifdraft\draftfalse`;
  expect(flat(preamble, String.raw`\roundof{\N}{2}, \roundof{\M}{0}\%, \roundof{\Z}{2}, \pointof{\N}, \N`).body).toBe(String.raw`0.96, 70\%, 0.8, 0.958, 0.958 [0.948, 0.968]`);
  expect(flat(preamble, "\\ifdraft no\\else yes\\fi").body.trim()).toBe("yes");
  expect(flat("", "\\input{a}\\import{s/}{b}", { "a.tex": "A", "s/b.tex": "B" }).body).toBe("AB");
});
test("a macro that calls itself does not hang", () => {
  expect(() => flat("\\newcommand{\\x}{\\x}", "\\x")).not.toThrow();
});
test("short mathematics becomes text", () => {
  expect(mathToText("p<10^{-3}")).toBe("\\emph{p} < 10\\textsuperscript{−3}");
  expect(mathToText("\\frac{a}{b}")).toBe("$\\frac{a}{b}$");
});
test("a drawing becomes a snippet, a normal table stays a table", () => {
  const p = word("\\begin{figure}\\begin{tikzpicture}\\end{tikzpicture}\\caption{D}\\end{figure}\\begin{table}\\begin{tabular}{l}a\\end{tabular}\\caption{T}\\end{table}");
  expect(p.snippets.map((s) => s.tex)).toEqual(["\\begin{tikzpicture}\\end{tikzpicture}"]);
  expect(p.body).toContain("\\textbf{Figure 1:} D");
  expect(p.body).toContain("\\textbf{Table 1:} T");
});
test("an unknown reference is reported and does not stop the export", () => {
  const p = word("See \\ref{x} and \\cite{y}.", "\\newlabel{a}{{1}{1}}");
  expect(p.missing.sort()).toEqual(["\\cite{y}", "\\ref{x}"]);
  expect(p.body).toContain("See ?? and [??].");
  expect(blocks("a {b\n\nc} d\n\ne")).toEqual(["a {b\n\nc} d", "e"]);
});

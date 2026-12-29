import { expect, test } from "vitest";
import { applyFixes, checkCompat, checkProject } from "../../src/latex/compat";

const titles = (t: string) => checkCompat("a.tex", t).map((f) => f.title);

test("leaves source alone that already works", () => {
  for (const t of [
    "\\ifPDFTeX\n\\usepackage[latin1]{inputenc}\\pdfminorversion=7\n\\fi",
    "\\ifpdf\\pdfinfo{/A (b)}\\else x\\fi",
    "% \\usepackage{minted}\n\\begin{verbatim}\n\\usepackage{minted}\n\\end{verbatim}",
    "\\usepackage[utf8]{inputenc}\\usepackage{microtype}\\usepackage[final]{microtype}",
    "\\ifdefined\\XeTeXversion\\else\\pdfoutput=1 \\fi",
    "\\pdfoutput=0",
    "\\newcommand{\\x}{\\pdfminorversion=7}",
    "\\usepackage[backend=bibtex,style=nature]{biblatex}",
    "\\includegraphics[width=1cm]{a.pdf}",
  ])
    expect(titles(t), t).toEqual([]);
});
test("a new conditional does not hide what follows it", () => {
  expect(titles("\\newif\\ifdraft\n\\pdfminorversion=7")).toHaveLength(1);
});
test("fixes keep the rest of the text and run once", () => {
  const t = "a\n\\pdfminorversion=7 % keep\n\\usepackage[pdftex, table]{xcolor}\nb";
  const fixed = applyFixes("a.tex", t);
  expect(fixed).toBe("a\n\\ifdefined\\pdfminorversion\\pdfminorversion=7 \\fi % keep\n\\usepackage[table]{xcolor}\nb");
  expect(applyFixes("a.tex", fixed)).toBe(fixed);
});
test("explains what it cannot fix, and changes nothing there", () => {
  const t = "\\usepackage{minted}\n\\usepackage{pstricks}\n\\includegraphics{x.eps}";
  const f = checkCompat("a.tex", t);
  expect(f.map((x) => [x.line, !!x.help, !!x.fix])).toEqual([[1, true, false], [2, true, false], [3, true, false]]);
  expect(applyFixes("a.tex", t)).toBe(t);
  expect(checkProject({ "a.tex": "ok" }, ["a.tex", "old.tex", "x.pdf"]).map((x) => x.path)).toEqual(["old.tex"]);
});

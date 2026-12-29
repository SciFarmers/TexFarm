import { expect, test } from "vitest";
import { plainFormula } from "../../src/word/formula";

const same = (cases: Record<string, string>) => {
  for (const [from, to] of Object.entries(cases)) expect(plainFormula(from)).toBe(to);
};
test("old fonts count to the end of their group", () => {
  same({
    "T_{\\rm RH}>5": "T_{\\mathrm{RH}}>5",
    "{\\cal A}": "{\\mathcal{A}}",
    "\\rm{[Eu/Fe]} = 0.23": "\\mathrm{[Eu/Fe]} = 0.23",
    "a \\bf b & \\it c \\\\ d": "a \\mathbf{b}& \\mathit{c}\\\\ d",
    "{\\rm a \\bf b}": "{\\mathrm{a}\\mathbf{b}}",
    "\\rmfamily x": "\\rmfamily x",
  });
});
test("commands that pandoc does not know", () => {
  same({
    "\\euscr{P}": "\\mathcal{P}",
    "\\widebar x": "\\overline{x}",
    "\\overline\\mathcal{O}": "\\overline{\\mathcal{O}}",
    "\\mathrel{\\smash{\\stackrel{a}{b}}}": "\\mathrel{{\\stackrel{a}{b}}}",
    "0\\farcs5": "0^{\\prime\\prime}.5",
    "\\raisebox{1pt}{$x$}": "{x}",
    "\\medmuskip=3mu x\\qedhere": " x",
    "\\begin{dcases}a\\end{dcases}": "\\begin{cases}a\\end{cases}",
    "\\frac{a}{b}": "\\frac{a}{b}",
    "\\nicefrac{1}{2}": "{1}/{2}",
  });
});

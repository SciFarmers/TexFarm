import { braced, replaceCommands, takeArgument } from "./tex";

/** The old font commands, which count to the end of their group: {\rm eff}. */
const FONTS: Record<string, string> = { rm: "mathrm", bf: "mathbf", it: "mathit", sf: "mathsf", tt: "mathtt", cal: "mathcal", mit: "mathit", frak: "mathfrak", sc: "mathrm", em: "mathit", boldmath: "mathbf" };
const FONT = Object.keys(FONTS).join("|");

/** A box holds text, or mathematics between dollar signs. */
const inside = (t: string) => (/^\s*\$[^$]*\$\s*$/.test(t) ? t.replaceAll("$", "").replace(/\\displaystyle(?![A-Za-z])/g, "") : `\\text{${t}}`);
const each = (names: string, fn: (a: string) => string) => Object.fromEntries(names.split(" ").map((n) => [n, fn]));
/** Commands with one argument that pandoc does not know, and what stands for them. */
const ONE: Record<string, (a: string) => string> = {
  ...each("smash ensuremath mathclap mathllap mathrlap lefteqn undertilde utilde protect", (a) => `{${a}}`),
  ...each("vphantom hphantom", () => ""),
  ...each("hbox mbox textnormal textsc textup textmd textsl fbox", (a) => `\\text{${a}}`),
  ...each("euscr EuScript mathpzc", (a) => `\\mathcal{${a}}`),
  mathbbm: (a) => `\\mathbb{${a}}`,
  emph: (a) => `\\mathit{${a}}`,
  widebar: (a) => `\\overline{${a}}`,
  operatornamewithlimits: (a) => `\\operatorname*{${a}}`,
  Hat: (a) => `\\hat{${a}}`,
  slashed: (a) => `\\not{${a}}`,
  bra: (a) => `\\langle ${a}|`,
  ket: (a) => `|${a}\\rangle`,
  braket: (a) => `\\langle ${a}\\rangle`,
  norm: (a) => `\\lVert ${a}\\rVert`,
  abs: (a) => `\\lvert ${a}\\rvert`,
  textsuperscript: (a) => `^{\\text{${a}}}`,
  textsubscript: (a) => `_{\\text{${a}}}`,
  hdotsfor: () => "\\dots",
};
const TWO: Record<string, (a: string, b: string) => string> = {
  nicefrac: (a, b) => `{${a}}/{${b}}`,
  cfrac: (a, b) => `\\frac{${a}}{${b}}`,
  textcolor: (_, b) => `{${b}}`,
  raisebox: (_, b) => `{${inside(b)}}`,
  scalebox: (_, b) => `{${inside(b)}}`,
};
const WORDS: Record<string, string> = {
  S: "\\text{§}", P: "\\text{¶}", degree: "^{\\circ}", textdegree: "^{\\circ}", arcdeg: "^{\\circ}", arcmin: "^{\\prime}", arcsec: "^{\\prime\\prime}",
  farcs: "^{\\prime\\prime}.", farcm: "^{\\prime}.", fdg: "^{\\circ}.", textasteriskcentered: "*", vcentcolon: ":", defeq: ":=", eqdef: "=:", coloneq: ":=", ldotp: ".",
  varlimsup: "\\overline{\\lim}", varliminf: "\\underline{\\lim}", argmax: "\\operatorname*{arg\\,max}", argmin: "\\operatorname*{arg\\,min}",
};
/** What only moves things. */
const NOTHING = /\\(?:qedhere|strut|null|relax|hfill?|nobreak|allowbreak|linebreak|mathstrut|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|centering)(?![A-Za-z])|\\-|\\penalty\s*-?\d+|\\(?:med|thin|thick)muskip\s*=?\s*[\d.]+\s*mu/g;
const GLUE = /\\(?:hskip|kern|mkern|mskip)\s*-?[\d.]+\s*[a-z]{2}/g;
const ACCENTS = /\\(?:hat|tilde|bar|vec|dot|ddot|overline|underline|widehat|widetilde|check|breve|acute|grave|mathring|sqrt)\s*(?=\\(?:math[a-z]+|bm|boldsymbol|pmb|text[a-z]*|operatorname)\s*\{)/;

function fonts(text: string): string {
  for (let from = 0; ; ) {
    const m = new RegExp(`\\\\(${FONT})(?![A-Za-z])\\s*`).exec(text.slice(from));
    if (!m) return text;
    const at = from + m.index;
    const start = at + m[0].length;
    // Up to the end of the group, of the cell or of the row, or to the next font.
    let end = start;
    for (let depth = 0; end < text.length; end++) {
      if (text[end] === "\\") {
        if (!depth && (text[end + 1] === "\\" || new RegExp(`^\\\\(?:${FONT}|end|right|qquad)(?![A-Za-z])`).test(text.slice(end, end + 12)))) break;
        end++;
      } else if (text[end] === "{") depth++;
      else if (text[end] === "}" && --depth < 0) break;
      else if ((text[end] === "&" || text[end] === "$") && !depth) break;
    }
    const rest = text.slice(start, end).trimEnd();
    // Who writes \rm{eff} = 3 means the group only, whatever TeX makes of it.
    const [group, after] = rest[0] === "{" ? braced(rest, 0) : [rest, rest.length];
    text = `${text.slice(0, at)}${rest && `\\${FONTS[m[1]]}{${group}}${rest.slice(after)}`}${text.slice(end)}`;
    from = at + 1;
  }
}

/** Mathematics in commands that pandoc can write as a formula of Word. The meaning stays. */
export function plainFormula(source: string): string {
  let text = fonts(source.replace(NOTHING, "").replace(GLUE, " ").replace(/\\(begin|end)\{dcases\*?\}/g, "\\$1{cases}"));
  const one = Object.keys(ONE).join("|");
  const open = new RegExp(`\\\\(?:${one})(?![A-Za-z])\\*?\\s*(?=[^\\s{])`);
  for (let round = 0; round < 6; round++) {
    const before = text;
    text = replaceCommands(text, /^resizebox$/, (c) => `{${inside(c.args[2])}}`, 3);
    text = replaceCommands(text, new RegExp(`^(${Object.keys(TWO).join("|")})$`), (c) => TWO[c.name.replace("*", "")](c.args[0], c.args[1]), 2);
    // An argument can be one character or command without braces.
    for (let from = 0, m; (m = open.exec(text.slice(from))); ) {
      const at = from + m.index + m[0].length;
      const [argument, end] = takeArgument(text, at);
      if (argument !== null) text = `${text.slice(0, at)}{${argument}}${text.slice(end)}`;
      from = at;
    }
    text = replaceCommands(text, new RegExp(`^(${one})$`), (c) => ONE[c.name.replace("*", "")](c.args[0]));
    for (let m; (m = ACCENTS.exec(text)); ) {
      const from = m.index + m[0].length;
      const [, end] = braced(text, text.indexOf("{", from));
      text = `${text.slice(0, from)}{${text.slice(from, end)}}${text.slice(end)}`;
    }
    text = text.replace(new RegExp(`\\\\(${Object.keys(WORDS).join("|")})(?![A-Za-z])`, "g"), (_, name) => WORDS[name]);
    text = text.replace(/\\(math[a-z]+)\s*\\\1(?![A-Za-z])/g, "\\$1");
    if (text === before) break;
  }
  return text;
}

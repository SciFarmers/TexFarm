import { expect, test } from "vitest";
import { flatten } from "../../src/word/flatten";
import { inlineMath, mathToText, prepare } from "../../src/word/prepare";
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
test("a reference list says itself what the commands of its style print", () => {
  const list = (bbl: string) => prepare(flat("\\newcommand{\\jfarm}{J. Farm}", "\\bibliography{r}"), { main: "main", aux: { main: "" }, bbl }, () => undefined).body.replace(/\s+/g, " ");
  const publisher = String.raw`\begin{thebibliography}{1}
% a comment
\ifx \bauthor \undefined \def \bauthor#1{#1}\fi
\ifx \bsnm \undefined \def \bsnm#1{#1}\fi
\ifx \bvolume \undefined \def \bvolume#1{\textbf{#1}}\fi
\ifx \barticle \undefined \def \barticle#1{#1}\fi
\ifx \doiurl \undefined \def \doiurl#1{\url{https://doi.org/#1}}\fi
\ifx \endbibitem \undefined \def \endbibitem {}\fi
%%% 1
\bibitem[\protect\citeauthoryear{Bean}{2020}]{bean}
\begin{barticle}
\bauthor{\bsnm{Bean}, B.}: Rows of corn. \jfarm \bvolume{7}. \doiurl{10.1/x_y}
\end{barticle}
\endbibitem
\end{thebibliography}`;
  expect(list(publisher)).toContain("Bean, B.: Rows of corn. J. Farm \\textbf{7}. \\url{https://doi.org/10.1/x_y}");
  const physics = String.raw`\begin{thebibliography}{1}%
\providecommand \bibnamefont [1]{#1}%
\providecommand \bibinfo [0]{\@secondoftwo}%
\providecommand \bibfield [0]{\@secondoftwo}%
\providecommand \href@noop [0]{\@secondoftwo}%
\providecommand \href [0]{\begingroup \@sanitize@url \@href}%
\providecommand \BibitemOpen [0]{}%
\providecommand \bibitemNoStop [0]{.\EOS\space}%
\providecommand \EOS [0]{\spacefactor3000\relax}%
\providecommand \BibitemShut [1]{\csname bibitem#1\endcsname}%
\bibitem [{\citenamefont {Bean}(2020)}]{bean}%
  \BibitemOpen
  \bibfield {author} {\bibinfo {author} {\bibnamefont {Bean}}, }\href@noop {} {\bibinfo {title} {Rows of corn}},\ \href {https://doi.org/10.1/x} {\bibinfo {journal} {Farm} (\bibinfo {year} {2020})}\BibitemShut {NoStop}%
\end{thebibliography}`;
  const text = list(physics);
  expect(text).toContain("Bean, Rows of corn");
  expect(text).toContain("\\href {https://doi.org/10.1/x} {Farm (2020)}");
  expect(text).not.toMatch(/bibinfo|Bibitem|spacefactor|noop|AT/);
});
test("an abstract and keywords before the document are not lost", () => {
  const front = String.raw`\renewcommand{\abstract}[1]{\gdef\theabstract{#1}}\title{Corn}\author[a]{Ann Bean,}\author[b]{and Cy Cole}\abstract{Cows eat \emph{corn}, see \cite{bean}.}\keywords{cow, corn}`;
  const { body } = prepare(flat(front, "\\maketitle First.\\bibliography{r}"), { main: "main", aux: { main: "\\bibcite{bean}{1}" }, bbl: "\\begin{thebibliography}{1}\\bibitem{bean} Bean.\\end{thebibliography}" }, () => undefined);
  const text = body.replace(/\\hyperlink\{\w+\}|[{}]/g, "").replace(/\s+/g, " ");
  expect(text).toMatch(/TITLEPARA Corn AUTHORPARA Ann Bean.*and Cy Cole.*ABSTRACTPARA Cows eat \\emphcorn, see \[1\]\..*Keywords: ?cow, corn.*First\./);
  expect(text).not.toContain("and and");
  expect(text.match(/Cows eat/g)).toHaveLength(1);
});
test("references in the style of MNRAS stay text", () => {
  const bbl = String.raw`\begin{thebibliography}{}
\makeatletter
\def\mn@doi{\begingroup\mn@urlcharsother \@ifnextchar [ {\mn@doi@}{\mn@doi@[]}}
\bibitem[\protect\citeauthoryear{{Bean}}{{Bean}}{2021}]{Bean2021_x}
{Bean} B.,  2021, \mn@doi [\mnras] {10.1093/x}, \href {https://e.org} {502, 3436}
\makeatother
\end{thebibliography}`;
  const { body } = prepare(flat("", "\\bibliography{r}"), { main: "main", aux: { main: "" }, bbl }, () => undefined);
  expect(body.replace(/\s+/g, " ")).toContain("\\href{https://doi.org/10.1093/x}{MNRAS}, \\href {https://e.org} {502, 3436}");
});
test("an own environment for a table is a table", () => {
  const p = prepare(flat("\\newenvironment{farmtable}[1]{\\begin{table}[#1]\\small}{\\end{table}}", "\\begin{farmtable}{t}\\caption{Cows}\\begin{tabular}{l}a\\end{tabular}\\end{farmtable}"), { main: "main", aux: { main: "" }, bbl: "" }, () => undefined);
  expect(p.body).toContain("Cows");
  expect(p.body).toContain("\\begin{tabular}");
  expect(p.body).not.toContain("farmtable");
});
test("the PDF decides how citations print", () => {
  const cite = (printed: string) => {
    const aux = ["Ada", "Bell", "Cole"].map((n, i) => `\\bibcite{${n}}{{${i + 1}}{202${i}}{{${n}}}{{}}}`).join("\n");
    const bbl = `\\begin{thebibliography}{3}${["Ada", "Bell", "Cole"].map((n) => `\\bibitem{${n}} ${n}.`).join("\n")}\\end{thebibliography}`;
    const { body } = prepare(flat("\\usepackage{natbib}", "Corn \\citep{Ada,Bell}."), { main: "main", aux: { main: aux }, bbl, printed }, () => undefined);
    return body.replace(/\\hyperlink\{\w+\}|[{}]/g, "").trim();
  };
  expect(cite("Corn [1, 2]. Cows [3].")).toBe("Corn [1, 2].");
  expect(cite("Corn [Ada 2020, Bell 2021]. Cows [Cole 2022].")).toBe("Corn [Ada 2020, Bell 2021].");
});
test("mathematics inside a group inside mathematics does not swallow the text after it", () => {
  const see = (t: string) => inlineMath(t, (m) => `<${m}>`);
  expect(see(String.raw`a$^{\mbox{$\dagger$}}$b, \$5 and $x$, \(y\) end`)).toBe(String.raw`a<^{\mbox{$\dagger$}}>b, \$5 and <x>, <y> end`);
  expect(see("a {5$} b $x$ c $")).toBe("a {5$} b <x> c $");
});
test("a class cannot change what a standard command means", () => {
  const files = { "farm.sty": "\\renewcommand{\\textsuperscript}[1]{$^{\\mbox{#1}}$}" };
  expect(flat("\\usepackage{farm}", "A\\textsuperscript{\\(\\dagger\\)}", files).body).toBe("A\\textsuperscript{\\(\\dagger\\)}");
});
test("a length without braces never touches the word after it", () => {
  const { body } = word("\\begin{abstract}\\vskip0.2cm\\noindent We count cows.\\end{abstract}\\vskip-0.5\\baselineskip Corn\\hskip 2pt plus 1fil grows.\\kern1.5emHay.");
  expect(body).not.toMatch(/skip|kern|0\.2|plus/);
  expect(body.replace(/\s+/g, " ")).toMatch(/We count cows\..*Corn grows\. Hay\./);
});
test("numbers with units reach pandoc as text", () => {
  const { body, snippets } = prepare(flat("\\usepackage{siunitx}", "At \\SI{919}{\\per\\centi\\metre} and \\SI{10}{\\micro\\metre}, \\num{-1.5e-3} or $x=\\SI{3}{\\ohm}$, \\SI{1}{\\strange}."), { main: "main", aux: { main: "" }, bbl: "" }, () => undefined);
  expect(body.replace(/\s+/g, " ")).toContain("At 919~cm\\textsuperscript{−1} and 10~\\textmu{}m, −1.5~×~10\\textsuperscript{−3} or");
  expect(snippets.map((s) => s.tex)).toEqual(["\\SI{1}{\\strange}"]);
});
test("an argument needs no braces", () => {
  const defs = "\\newcommand{\\wh}[1]{\\widehat{#1}}\\newcommand{\\two}[2]{(#1|#2)}\\newcommand{\\x}{X}\\newcommand{\\dt}[1]{#1t}";
  expect(flat(defs, "\\dt\\alpha").body).toBe("\\alpha t");
  expect(flat(defs, "$\\wh\\beta \\in \\wh x$, \\wh{ab} \\two a\\x{} \\two{1} 2 {keep}").body).toBe("$\\widehat{\\beta} \\in \\widehat{x}$, \\widehat{ab} (a|X){} (1|2) {keep}");
  expect(flat(defs, "{\\wh} then {b}").body).toBe("{\\wh} then {b}");
});

test("acronyms print their long form once", () => {
  const defs = "\\newacronym{ber}{BER}{bit error rate}\\DeclareAcronym{snr}{short = SNR, long = {signal to noise ratio}}\\newglossaryentry{cow}{name=cow,description={An animal}}";
  expect(flat(defs, "\\Gls{ber} and \\ac{snr}. \\gls{ber}, \\acp{snr}, \\acrlong{ber}, a \\gls{cow}. \\glsresetall\\glspl{ber}").body)
    .toBe("Bit error rate (BER) and signal to noise ratio (SNR). BER, SNRs, bit error rate, a cow. bit error rates (BERs)");
  expect(flat("", "\\ac{x}").body).toBe("\\ac{x}");
});
test("a class can have its own headings, wrapped names and tables without a float", () => {
  const files = { "farm.cls": "\\newcommand\\bmhead{\\@startsection{subparagraph}{5}{\\z@}{6pt}{-1em}{\\bmheadfont}}\\def\\fnm#1{\\leavevmode\\hbox{#1}}\\def\\And{\\end{tabular}\\hfil}" };
  const p = flat("\\documentclass{farm}\\newenvironment{small}{\\begin{minipage}{1cm}\\def\\@captype{table}}{\\end{minipage}}", "\\bmhead{Funding} \\fnm{Ada} \\And \\begin{small}\\caption{A}\\end{small}", files);
  expect(p.body).toBe("\\paragraph*{Funding} {Ada} \\And \\begin{table}\\caption{A}\\end{table}");
});

test("theorems and formulas have the numbers of the PDF", () => {
  const defs = "\\newtheorem{thm}{Theorem}[section]\\newtheorem{lem}[thm]{Lemma}\\newtheorem*{rem}{Remark}\\numberwithin{equation}{section}";
  const body = "\\section{A}\\begin{thm}a\\end{thm}\\begin{lem}[B]\\label{l}b\\end{lem}\\begin{rem}r\\end{rem}\\section{C}\\begin{lem}c\\end{lem}\\begin{equation}x\\end{equation}\\begin{align}a\\\\b\\nonumber\\\\c\\end{align}";
  const aux = "\\newlabel{l}{{1.2}{1}{}{}{}}\\@writefile{toc}{\\contentsline {section}{\\numberline {1}A}{1}{}}\\@writefile{toc}{\\contentsline {section}{\\numberline {2}C}{1}{}}";
  const get = (printed?: string) => prepare(flat(defs, body), { main: "main", aux: { main: aux }, bbl: "", printed }, () => undefined);
  const names = (head: string) => [...head.matchAll(/newtheorem\*\{\w+\}\{([^}]+)\}/g)].map((m) => m[1]);
  expect(names(get().head)).toEqual(["Theorem 1.1", "Lemma 1.2", "Remark", "Lemma 2.1"]);
  expect(get().body.match(/\\qquad \([^)]*\)/g)).toEqual(["\\qquad (2.1)", "\\qquad (2.2)", "\\qquad (2.3)"]);
  // A number that the PDF does not have is a wrong guess, and no number is better.
  expect(names(get("Theorem 1.1 Lemma 1.2 Remark Lemma 7 (2.2)").head)).toEqual(["Theorem 1.1", "Lemma 1.2", "Remark", "Lemma"]);
});
test("a comment can name the start of the document", () => {
  expect(flatten("% before \\begin{document}\n\\newcommand{\\a}{A}\n\\begin{document}\\a\\end{document}", () => undefined).body).toBe("A");
});

test("a table of the astronomy journals", () => {
  const p = flat("", "\\begin{deluxetable*}{lc}\\tablecaption{Stars\\label{t}}\\tablehead{\\colhead{Name} & \\dcolhead{T}}\\startdata A\\tablenotemark{a} & 3 \\\\ B & \\nodata \\\\ \\enddata\\tablecomments{Bright.}\\tablenotetext{a}{Red.}\\end{deluxetable*}");
  expect(p.body.replace(/\s+/g, " ").trim()).toBe("\\begin{table}\\caption{Stars}\\label{t} \\begin{tabular}{lc} Name & $T$ \\\\ \\hline A\\textsuperscript{a} & 3 \\\\ B & ... \\end{tabular} \\end{table} Note: Bright. \\textsuperscript{a} Red.");
});

test("two formulas side by side are no display", () => {
  const { body } = word("\\begin{tabular}{l}$+0.55$$^{***}$ & 1\\end{tabular} and $a$$b$ \\\\[2pt] c \\[\\frac{x}{y}\\]");
  expect(body).toContain("+0.55\\textsuperscript{***} & 1");
  expect(body).toContain("\\[\\frac{x}{y}\\]");
  expect(body).not.toContain("$$");
});
test("notes of authors stand apart in Elsevier papers", () => {
  const { body } = word("\\title{T}\\author{Ada\\fnref{e}\\corref{c}}\\author{Bo\\fnref{e}}\\cortext[c]{Write to Ada.}\\fntext[e]{Equal work.}\\maketitle");
  expect(body).toContain("Ada\\textsuperscript{*}\\textsuperscript{†}");
  expect(body).toContain("\\textsuperscript{†}Write to Ada.");
});

test("a macro that changes in the text has the meaning of its place", () => {
  expect(flat("\\newcommand{\\n}{0}", "\\n \\newcommand{\\c}{A}\\c \\renewcommand{\\c}{B}\\c \\renewcommand{\\n}{1}\\n").body.replace(/\s+/g, " ")).toBe("0 A B 1");
});

test("the document can start inside an input", () => {
  expect(flatten("\\documentclass{article}\\input{all}", (p) => (p === "all.tex" ? "\\begin{document}Hi\\end{document}" : undefined)).body).toBe("Hi");
});

test("a macro leaves no empty line, and an argument can have paragraphs", () => {
  expect(flat("\\newcommand{\\x}[1]{#1}\\newcommand{\\no}{}", "a\n\\x{\n  b}\n\\no\nc").body).toBe("a\nb\nc");
  expect(word("\\title{T}\\maketitle\\abstract{One.\n\nTwo.}").body).toContain("ABSTRACTPARA Two.");
});

test("signs around an environment go away", () => {
  expect(word("$$\\begin{eqnarray}a&=&b\\end{eqnarray}$$").body).not.toContain("$$");
});

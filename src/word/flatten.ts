import { acronyms } from "./acronyms";
import { splitDocument } from "./numbers";
import { braced, replaceCommands, replaceEnvironments, splitOnce, stripComments, takeArgument } from "./tex";

/** The paper as one text without \input and without its own macros, because pandoc does not follow either of them. */
export interface Paper {
  /** As it is in the main document. */
  preamble: string;
  body: string;
  /** What the paper defines: the preamble with its inputs, and the definitions inside the text. */
  definitions: string;
  /** The class and the packages that lie in the project, without comments. */
  style: string;
  expand: (text: string) => string;
  /** Put verbatim text back. It leaves the body first, because no command counts inside it. */
  restore: (text: string) => string;
}

const VERBATIM = /\\begin\{(verbatim|Verbatim|lstlisting|minted)(\*?)\}[^]*?\\end\{\1\2\}|\\verb\*?([^A-Za-z\s*])[^\n]*?\3/g;
/** Commands that define something, with their number of arguments. */
const DEFINING = {
  newcommand: 2, renewcommand: 2, providecommand: 2, DeclareMathOperator: 2, newtheorem: 2,
  definecolor: 3, colorlet: 2, tikzset: 1, pgfplotsset: 1, usetikzlibrary: 1, usepgfplotslibrary: 1,
};

/** `read` gives a source by its path from the folder of the main document. */
export function flatten(main: string, read: (path: string) => string | undefined): Paper {
  main = main.replace(/\r\n?/g, "\n");
  // Some papers start the document inside an \input.
  if (splitDocument(main)[1] === undefined)
    main = stripComments(main).replace(/\\input\s*\{([^}]+)\}/g, (all, name) => {
      const file = read(/\.tex$/.test(name) ? name.trim() : `${name.trim()}.tex`);
      return file?.includes("\\begin{document}") ? file : all;
    });
  const [preamble, rest] = splitDocument(main);
  if (rest === undefined) throw new Error("The main document has no \\begin{document}.");
  const top = inlineInputs(stripComments(preamble), read);
  const raw: string[] = [];
  const style = localStyle(top, read);
  let body = splitOnce(inlineInputs(stripComments(rest), read), "\\end{document}")[0].replace(VERBATIM, (all) => `\x03${raw.push(all) - 1}\x03`);
  body = body.replace(/\\protect(?![A-Za-z])\s*/g, "");
  body = deluxe(resolveSwitches(redefined(informs(body), top), top));
  const local: string[] = [];
  for (const [name, args] of Object.entries(DEFINING))
    body = replaceCommands(body, new RegExp(`^${name}$`), (c) => {
        const source = body.slice(c.from, c.to);
        if (/^\\?the(figure|table|equation|section)$/.test(c.args[0])) return ""; // the numbers come from the build
        local.push(source);
        return "";
      }, args);
  // \def\name#1{..} in the text. Its own name must not be taken for a use of it.
  for (let m; (m = /\\(?:def|gdef|edef)\s*\\@?[A-Za-z]+\s*(?:#\d)*(?=\{)/.exec(body)); ) {
    const [, end] = braced(body, m.index + m[0].length);
    local.push(body.slice(m.index, end));
    body = body.slice(0, m.index) + body.slice(end);
  }
  const definitions = `${top}\n${local.join("\n")}`;
  const macros = new Map([...styleMacros(style), ...readMacros(definitions)]);
  // A macro can hold a switch, so the switches are read again after it.
  const expand = (text: string) => roundNumbers(expandDelimited(resolveSwitches(expandMacros(text, macros), top), definitions));
  body = expandEnvironments(body, `${style}\n${definitions}`);
  return { preamble, body: expand(acronyms(nomenclature(expand(body)), definitions)), definitions, style, expand, restore: (text) => text.replace(/\x03(\d+)\x03/g, (_, n) => raw[Number(n)]) };
}

function inlineInputs(text: string, read: (path: string) => string | undefined, level = 0): string {
  return text.replace(/\\(input|include|subfile|(?:sub)?import\*?\s*\{([^}]*)\})\s*\{([^}]+)\}/g, (all, command, folder, name) => {
    const path = ((folder ?? "") + name.trim()).replace(/^\.\//, "");
    const file = read(path.endsWith(".tex") ? path : `${path}.tex`)?.replace(/\r\n?/g, "\n");
    if (file === undefined || level > 20) return all; // TeX draws it, for example a .pgf file
    // A subfile is a whole document of its own.
    const inner = file.includes("\\begin{document}") ? splitOnce(splitOnce(file, "\\begin{document}")[1]!, "\\end{document}")[0] : file;
    const text = inlineInputs(stripComments(inner), read, level + 1).replace(/\n+$/, "");
    return command === "include" ? `\\clearpage\n${text}\n` : text;
  });
}

/** The sources of the class and of the packages that lie beside the paper. The others belong to TeX. */
function localStyle(code: string, read: (path: string) => string | undefined): string {
  const out = new Map<string, string>();
  const visit = (text: string) => {
    for (const m of text.matchAll(/\\(documentclass|LoadClass|usepackage|RequirePackage)(?:WithOptions)?\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g))
      for (const name of m[2].split(",").map((n) => n.trim())) {
        const path = `${name.replace(/^\.\//, "")}.${/class/i.test(m[1]) ? "cls" : "sty"}`;
        const file = out.has(path) ? undefined : read(path);
        if (file === undefined) continue;
        out.set(path, "");
        const source = stripComments(file.replace(/\r\n?/g, "\n"));
        visit(source);
        out.set(path, source);
      }
  };
  visit(code);
  return [...out.values()].join("\n");
}

/** The commands of the INFORMS journals. */
function informs(body: string): string {
  const names: Record<string, string> = { TITLE: "title", ABSTRACT: "abstract", KEYWORDS: "keywords", AUTHOR: "author", AFF: "affil", EMAIL: "email" };
  body = replaceCommands(body, /^ARTICLEAUTHORS$/, (c) => c.args[0]);
  return replaceCommands(body, /^(TITLE|ABSTRACT|KEYWORDS|AUTHOR|AFF|EMAIL)$/, (c) => `\\${names[c.name]}{${c.args[0]}}`);
}

/** A macro that the text defines more than once has another meaning in each part. The others are expanded later, all at once. */
function redefined(body: string, top: string): string {
  const find = /\\(?:(?:re)?newcommand|providecommand)\*?\s*\{?\\([A-Za-z]+)\}?\s*(?:\[\d\]\s*)?(?=\{)|\\(?:def|gdef|edef)\s*\\([A-Za-z]+)\s*(?:#\d)*(?=\{)/g;
  const before = readMacros(top);
  const found = new Map<string, number>();
  for (const m of body.matchAll(find)) found.set(m[1] ?? m[2], (found.get(m[1] ?? m[2]) ?? 0) + 1);
  for (const [name, times] of found) {
    if (KEEP.has(name) || (times < 2 && !before.has(name))) continue;
    let out = "";
    let at = 0;
    let now = before.get(name);
    const part = (to: number) => (now ? expandMacros(body.slice(at, to), new Map([[name, now]])) : body.slice(at, to));
    for (const m of [...body.matchAll(find)].filter((m) => (m[1] ?? m[2]) === name)) {
      if (m.index < at) continue;
      const [, end] = braced(body, m.index + m[0].length);
      out += part(m.index);
      now = readMacros(body.slice(m.index, end)).get(name);
      at = end;
    }
    body = out + part(body.length);
  }
  return body;
}

/** The tables of the astronomy journals: \\tablehead, \\startdata and notes behind the table. */
function deluxe(body: string): string {
  return replaceEnvironments(body, /^(?:long)?deluxetable\*?$/, (e) => {
    let caption = "";
    let head = "";
    let label = "";
    const notes: string[] = [];
    const columns = /^\s*(?:\[[^\]]*\])?\s*(?=\{)/.exec(e.body)?.[0].length ?? 0;
    const [spec, from] = braced(e.body, columns);
    const data = splitOnce(e.body.slice(from), "\\startdata");
    const rows = splitOnce(data[1] ?? "", "\\enddata")[0].trim().replace(/\\\\\s*$/, "").replace(/\\nodata\b/g, "...").replace(/\\tablenotemark\s*\{([^{}]*)\}/g, "\\textsuperscript{$1}");
    replaceCommands(e.body.slice(from), /^(tablecaption|tablehead|label|tablecomments|tablerefs)$/, (c) => {
      if (c.name === "tablecaption") caption = c.args[0].replace(/\\label\{([^}]+)\}/, (_, l) => ((label = l), ""));
      else if (c.name === "tablehead") head = replaceCommands(c.args[0], /^(colhead|dcolhead)$/, (h) => (h.name === "dcolhead" ? `$${h.args[0].replaceAll("$", "")}$` : h.args[0])).replace(/\\tablenotemark\s*\{([^{}]*)\}/g, "\\textsuperscript{$1}");
      else if (c.name === "label") label ||= c.args[0];
      else notes.push(`${c.name === "tablerefs" ? "References" : "Note"}: ${c.args[0].trim()}`);
      return null;
    });
    replaceCommands(e.body, /^tablenotetext$/, (c) => (notes.push(`\\textsuperscript{${c.args[0]}} ${c.args[1].trim()}`), null), 2);
    return `\\begin{table}\\caption{${caption.trim()}}${label && `\\label{${label}}`}\n\\begin{tabular}{${spec}}\n${head.trim() && `${head.trim().replace(/\\\\\s*$/, "")} \\\\ \\hline\n`}${rows}\n\\end{tabular}\n\\end{table}\n\n${notes.join("\n\n")}\n\n`;
  });
}

/** An environment of the paper that opens a float or a table becomes what it stands for, because the export has to see those. */
function expandEnvironments(body: string, code: string): string {
  for (const m of code.matchAll(/\\(?:re)?newenvironment\*?\s*\{([A-Za-z]+\*?)\}\s*(?:\[(\d)\])?\s*(?=\{)/g)) {
    let [begin, next] = braced(code, m.index + m[0].length);
    const open = code.indexOf("{", next);
    const name = m[1].replace("*", "\\*");
    if (open < 0 || code.slice(next, open).trim() || !/\\begin\s*\{(figure|table|sidewaystable|sidewaysfigure|algorithm|longtable|tabular[xy*]?)\*?\}|\\def\s*\\@captype/.test(begin) || begin.includes(`\\begin{${m[1]}}`)) continue;
    // A caption without a float: the same as a float here.
    const type = /\\def\s*\\@captype\s*\{(figure|table)\}/.exec(begin)?.[1];
    if (type) begin = `\\begin{${type}}`;
    const end = type ? `\\end{${type}}` : braced(code, open)[0];
    const start = new RegExp(`\\\\begin\\s*\\{${name}\\}`);
    for (let at = body.search(start); at >= 0; at = body.search(start)) {
      let to = at + start.exec(body.slice(at))![0].length;
      let text = begin;
      for (let n = 1; n <= Number(m[2] ?? 0) && body[to] === "{"; n++) {
        const [argument, after] = braced(body, to);
        text = text.replaceAll(`#${n}`, () => argument);
        to = after;
      }
      body = body.slice(0, at) + text + body.slice(to);
    }
    body = body.replace(new RegExp(`\\\\end\\s*\\{${name}\\}`, "g"), () => end);
  }
  return body;
}

/** \nomenclature entries, sorted and put where \printnomenclature stands. */
function nomenclature(body: string): string {
  const entries: { sort: string; text: string }[] = [];
  body = replaceCommands(body, /^nomenclature$/, (c) => {
    const plain = c.args[0].replace(/\\[A-Za-z]+|[{}$\\]/g, "").trim();
    entries.push({ sort: `${c.options[0] ?? ""}${plain}`, text: `\\item[{${c.args[0].trim()}}] ${c.args[1].trim()}` });
    return "";
  }, 2);
  entries.sort((a, b) => a.sort.localeCompare(b.sort, "en"));
  const list = entries.length ? `\n\n\\${/\\chapter\b/.test(body) ? "chapter" : "section"}*{\\nomname}\n\n\\nompreamble\n\n\\begin{description}\n${entries.map((e) => e.text).join("\n")}\n\\end{description}\n\n` : "";
  let printed = false;
  return body.replace(/\\(?:printnomenclature|printnomencl)\b(?:\s*\[[^\]]*\])?/g, () => (printed ? "" : ((printed = true), list)));
}

type Macros = Map<string, { args: number; value: string }>;
/** Every macro without an optional argument. Pandoc expands the others by itself. */
function readMacros(code: string): Macros {
  const macros: Macros = new Map();
  for (const m of code.matchAll(/\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand)\*?\s*\{?\\(@?[A-Za-z]+)\}?\s*(?:\[(\d)\])?\s*(?=\{)/g))
    if (!KEEP.has(m[1])) macros.set(m[1], { args: Number(m[2] ?? 0), value: braced(code, m.index + m[0].length)[0] });
  for (const m of code.matchAll(/\\(?:def|gdef|edef)\s*\\(@?[A-Za-z]+)\s*((?:#\d)*)(?=\{)/g))
    if (!KEEP.has(m[1])) macros.set(m[1], { args: m[2].length / 2, value: braced(code, m.index + m[0].length)[0] });
  return macros;
}
/** What the export reads by itself, so a class cannot change it. */
const KNOWN = /^(title|author|date|abstract|keywords?|thanks|affil\w*|address|institute|email|and|part|chapter|(sub)*section|(sub)?paragraph|appendix|tableofcontents|listof\w+|\w*bib\w*|(front|main|back)matter|caption\w*|begin|end|item|includegraphics|footnote\w*|the[a-z]+|\w*cite\w*|text(superscript|subscript|bf|it|sc|tt|sf|rm|sl|up|md|normal)|emph|underline|And|AND|[mfh]box|href|url|math[a-z]+|\w*ref|label|[a-z]+(name|size))$/;
/** Commands of a local class that only stand for text or for other commands. Its layout code says nothing in Word. */
function styleMacros(style: string): Macros {
  const macros = readMacros(style);
  for (const [name, macro] of macros) {
    // What only keeps words together says nothing in Word.
    const value = (macro.value = macro.value.replace(/\\(?:leavevmode|unskip|nobreak|ignorespaces|hbox|mbox)(?![A-Za-z@])\s*/g, ""));
    if (KNOWN.test(name) || /\\(?:csname|expandafter|def|gdef|let|if[a-z@]*|else|fi|begingroup|futurelet|hbox|vbox|setbox|global|advance|@ifnextchar|@startsection|@ifstar)(?![A-Za-z@])/.test(value)) macros.delete(name);
  }
  // A heading of the class, such as \bmhead of Springer.
  for (const m of style.matchAll(/\\(?:newcommand\*?\s*\{?|def\s*)\\([A-Za-z]+)\}?\s*\{\s*\\@startsection\s*\{\w+\}\s*\{(\d)\}/g))
    if (!KNOWN.test(m[1])) macros.set(m[1], { args: 1, value: `\\${["section", "section", "subsection", "subsubsection"][Number(m[2])] ?? "paragraph"}*{#1}` });
  macros.set("nomname", { args: 0, value: "Nomenclature" }).set("nompreamble", { args: 0, value: "" });
  for (const [name, macro] of readMacros(style)) if (/^nom(name|preamble)$/.test(name)) macros.set(name, macro);
  return macros;
}
/** Layout commands that a paper changes. Their new meaning says nothing in Word. */
const KEEP = new Set("textbf textit emph cite citep citet ref label caption part chapter section subsection subsubsection paragraph subparagraph maketitle footnotesize small normalsize arraystretch baselinestretch figurename tablename refname bibname abstractname abstract keyword keywords".split(" "));
function expandMacros(body: string, macros: Macros): string {
  for (let round = 0; round < 10; round++) {
    let out = "";
    let at = 0;
    let found = false;
    for (const m of body.matchAll(/\\(@?[A-Za-z]+)/g)) {
      const macro = macros.get(m[1]);
      if (m.index < at || !macro) continue;
      let end = m.index + m[0].length;
      let { value } = macro;
      const given: string[] = [];
      while (given.length < macro.args) {
        const [argument, next] = takeArgument(body, end);
        if (argument === null) break;
        given.push(argument);
        end = next;
      }
      if (given.length < macro.args) continue; // not a use of it, for example \let\old\macro
      // All at once, because an argument can hold a # of its own.
      value = value.replace(/#(\d)(?=([A-Za-z])?)/g, (all, n, letter) => {
        const argument = given[Number(n) - 1] ?? all;
        return letter && /\\[A-Za-z]+$/.test(argument) ? `${argument} ` : argument;
      });
      if (!macro.args && body.startsWith("{}", end)) end += 2;
      out += body.slice(at, m.index);
      // On a line of its own, a macro must not leave an empty line, because that would end the paragraph.
      if (/(?:^|\n)[ \t]*$/.test(out)) value = value.replace(/^[ \t]*\n[ \t]*(?!\n)/, "");
      if (!value.trim() && /\n[ \t]*$/.test(out)) end += /^[ \t]*\n(?![ \t]*\n)/.exec(body.slice(end, end + 200))?.[0].length ?? 0;
      out += value;
      at = end;
      found = true;
    }
    if (!found) return body;
    body = out + body.slice(at);
  }
  return body; // a macro that names itself
}

/** The short names of journals that every class for astronomy defines. */
const JOURNALS: Record<string, string> = Object.fromEntries(
  "aj=AJ,araa=ARA\\&A,apj=ApJ,apjl=ApJ,apjlett=ApJ,apjs=ApJS,apjsupp=ApJS,ao=Appl. Opt.,apss=Ap\\&SS,aap=A\\&A,aapr=A\\&A Rev.,aaps=A\\&AS,baas=BAAS,icarus=Icarus,jcap=J. Cosmology Astropart. Phys.,jgr=J. Geophys. Res.,jqsrt=J. Quant. Spectrosc. Radiative Transfer,mnras=MNRAS,memras=MmRAS,na=New A,nar=New A Rev.,nat=Nature,pasa=PASA,pasp=PASP,pasj=PASJ,physrep=Phys. Rep.,planss=Planet. Space Sci.,pra=Phys. Rev. A,prb=Phys. Rev. B,prc=Phys. Rev. C,prd=Phys. Rev. D,pre=Phys. Rev. E,prl=Phys. Rev. Lett.,procspie=Proc. SPIE,qjras=QJRAS,skytel=S\\&T,solphys=Sol. Phys.,ssr=Space Sci. Rev.,zap=ZAp"
    .split(",").map((j) => j.split("=")),
);
/** What pandoc or prepare.ts reads in a reference by itself. */
const LINKS = /^(href|url|doi|urlprefix|urlstyle|natexlab|path)$/;
/**
 * A reference list with the commands of its own style replaced by their meaning. BibTeX styles of publishers write
 * \bauthor{..} or \bibinfo{author}{..}, and the head of the list says what each of them prints.
 */
export function expandReferences(bbl: string): string {
  // Names with an @ become plain letters, so that the rest reads them as one name.
  const plain = bbl.replace(/^[ \t]*%.*\n?/gm, "").replace(/\\[A-Za-z]*@[A-Za-z@]*/g, (name) => name.replaceAll("@", "AT"));
  const first = plain.search(/\\(?:bibitem|harvarditem)(?![A-Za-z])/);
  if (first < 0) return bbl;
  const macros = readMacros(plain.slice(0, first));
  for (const [name, macro] of macros)
    if (LINKS.test(name)) macros.delete(name);
    // Code for spaces, languages and fonts prints nothing but its last argument.
    else if (/\\(?:relax|spacefactor|spaceskip|fontdimen|catcode|begingroup|language|hskip|expandafter|let|if[a-z]*)(?![A-Za-z])/.test(macro.value)) macro.value = macro.args ? `#${macro.args}` : "";
  macros.set("ATfirstoftwo", { args: 2, value: "#1" }).set("ATsecondoftwo", { args: 2, value: "#2" }).set("ATgobble", { args: 1, value: "" });
  for (const [name, value] of Object.entries(JOURNALS)) if (!macros.has(name)) macros.set(name, { args: 0, value });
  let text = plain
    .slice(first)
    // The style of MNRAS links the journal to the paper.
    .replace(/\\mnATdoi\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}/g, (_, shown, doi) => `\\href{https://doi.org/${doi}}{${shown ?? `doi:${doi}`}}`)
    .replace(/\\mnATeprint\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, kind, id) => (/^arxiv$/i.test(kind) || !kind ? `\\href{https://arxiv.org/abs/${id}}{arXiv:${id}}` : `${kind}:${id}`));
  for (let round = 0; round < 3; round++) text = expandMacros(text, macros).replace(/\\csname\s+([A-Za-z]+)\s*\\endcsname/g, "\\$1 ");
  return `\\begin{thebibliography}{}${text.replace(/\\(?:begin|end)\{([A-Za-z]+)\}/g, (all, env) => (macros.has(env) ? "" : all))}`;
}

/** A \def whose arguments end at a given text, as in \def\first#1 #2\relax{#1}. */
function expandDelimited(body: string, code: string): string {
  for (const m of code.matchAll(/\\def\\([A-Za-z]+)((?:#\d[^#{}]*)+)(?=\{)/g)) {
    const [all, name, parameters] = m;
    if (/#\d(?:#|$)/.test(parameters)) continue; // an argument without an end text takes one token
    const ends = parameters.split(/#\d/).slice(1);
    const pattern = ends.map((e) => `([^]*?)${e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).join("");
    const value = braced(code, m.index + all.length)[0];
    body = body.replace(new RegExp(`(?:\\\\expandafter\\s*)?\\\\${name}(?![A-Za-z])\\s*${pattern}`, "g"), (...args) => value.replace(/#(\d)/g, (_, n) => args[Number(n)] ?? ""));
  }
  return body;
}

/** A number as LaTeX prints it: ties go to the even digit, and zeros at the end go away. Works on digits, not on floats. */
export function round(number: string, places: number): string {
  const [, sign, whole, part = ""] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(number)!;
  const padded = part.padEnd(places, "0");
  let kept = BigInt(whole + padded.slice(0, places));
  const rest = padded.slice(places);
  if (/^50*$/.test(rest) ? kept % 2n === 1n : rest[0] >= "5") kept++;
  const digits = String(kept).padStart(places + 1, "0");
  const cut = digits.length - places;
  return sign + (places ? `${digits.slice(0, cut)}.${digits.slice(cut)}`.replace(/\.?0+$/, "") : digits);
}
/** \fpeval{round(x,n)} of the package xfp. */
const roundNumbers = (body: string) =>
  body.replace(/\\fpeval\s*\{\s*round\(\s*(-?\d+(?:\.\d+)?)\s*(?:,\s*(\d+)\s*)?\)\s*\}/g, (_, x, n) => round(x, Number(n ?? 0)));

/** Each \ifNAME ... \else ... \fi of a \newif, reduced to the branch that is on. */
function resolveSwitches(body: string, preamble: string): string {
  for (const [, name] of preamble.matchAll(/\\newif\\if([A-Za-z]+)/g)) {
    const on = [...preamble.matchAll(new RegExp(`^\\s*\\\\${name}(true|false)\\b`, "gm"))].at(-1)?.[1] === "true";
    body = body.replace(new RegExp(`\\\\if${name}\\b([^]*?)(?:\\\\else\\b([^]*?))?\\\\fi\\b`, "g"), (_, yes, no) => (on ? yes : (no ?? "")));
  }
  return body;
}

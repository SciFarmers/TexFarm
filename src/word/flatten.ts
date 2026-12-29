import { braced, replaceCommands, splitOnce, stripComments } from "./tex";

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
  const [preamble, rest] = splitOnce(main, "\\begin{document}");
  if (rest === undefined) throw new Error("The main document has no \\begin{document}.");
  const top = inlineInputs(stripComments(preamble), read);
  const raw: string[] = [];
  const style = localStyle(top, read);
  let body = splitOnce(inlineInputs(stripComments(rest), read), "\\end{document}")[0].replace(VERBATIM, (all) => `\x03${raw.push(all) - 1}\x03`);
  body = resolveSwitches(body, top);
  const local: string[] = [];
  for (const [name, args] of Object.entries(DEFINING))
    body = replaceCommands(body, new RegExp(`^${name}$`), (c) => {
        const source = body.slice(c.from, c.to);
        if (/^\\?the(figure|table|equation|section)$/.test(c.args[0])) return ""; // the numbers come from the build
        local.push(source);
        return "";
      }, args);
  const definitions = `${top}\n${local.join("\n")}`;
  const macros = new Map([...styleMacros(style), ...readMacros(definitions)]);
  // A macro can hold a switch, so the switches are read again after it.
  const expand = (text: string) => roundNumbers(expandDelimited(resolveSwitches(expandMacros(text, macros), top), definitions));
  return { preamble, body: expand(nomenclature(expand(body))), definitions, style, expand, restore: (text) => text.replace(/\x03(\d+)\x03/g, (_, n) => raw[Number(n)]) };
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
const KNOWN = /^(title|author|date|abstract|keywords?|thanks|affil\w*|address|institute|email|and|part|chapter|(sub)*section|(sub)?paragraph|appendix|tableofcontents|listof\w+|\w*bib\w*|(front|main|back)matter|caption\w*|begin|end|item|includegraphics|footnote\w*|the[a-z]+|\w*cite\w*|\w*ref|label|[a-z]+(name|size))$/;
/** Commands of a local class that only stand for text or for other commands. Its layout code says nothing in Word. */
function styleMacros(style: string): Macros {
  const macros = readMacros(style);
  for (const [name, { value }] of macros)
    if (KNOWN.test(name) || /\\(?:csname|expandafter|def|gdef|let|if[a-z@]*|else|fi|begingroup|futurelet|hbox|vbox|setbox|global|advance|@ifnextchar|@startsection|@ifstar)(?![A-Za-z@])/.test(value)) macros.delete(name);
  macros.set("nomname", { args: 0, value: "Nomenclature" }).set("nompreamble", { args: 0, value: "" });
  for (const [name, macro] of readMacros(style)) if (/^nom(name|preamble)$/.test(name)) macros.set(name, macro);
  return macros;
}
/** Layout commands that a paper changes. Their new meaning says nothing in Word. */
const KEEP = new Set("textbf textit emph cite citep citet ref label caption section subsection maketitle footnotesize small normalsize arraystretch baselinestretch figurename tablename refname bibname abstractname".split(" "));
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
      for (let n = 1; n <= macro.args; n++) {
        const open = body.indexOf("{", end);
        if (open < 0) break;
        const [argument, next] = braced(body, open);
        value = value.replaceAll(`#${n}`, () => argument);
        end = next;
      }
      if (!macro.args && body.startsWith("{}", end)) end += 2;
      out += body.slice(at, m.index) + value;
      at = end;
      found = true;
    }
    if (!found) return body;
    body = out + body.slice(at);
  }
  return body; // a macro that names itself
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

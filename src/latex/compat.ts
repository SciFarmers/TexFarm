import { argsAfter, scan, type Token } from "./scan";

/**
 * Finds source that pdfLaTeX accepts and Tectonic (a XeTeX engine) does not.
 * Every automatic fix keeps the pdfLaTeX output the same, so co-authors with another TeX system see no change.
 * tests/engines checks each rule against the real programs.
 */
export interface Finding {
  path: string;
  line: number;
  title: string;
  /** What the user has to do, for problems without an automatic fix. */
  help?: string;
  /** The change as the user sees it, and the text that replaces from..to. */
  fix?: { from: number; to: number; insert: string };
  source: string;
}

const PDFTEX_NUMBERS =
  /^pdf(?:minorversion|majorversion|compresslevel|objcompresslevel|decimaldigits|suppresswarningpagegroup|suppressptexinfo|gentounicode|inclusioncopyfonts|inclusionerrorlevel|imageresolution|pkresolution)$/;
const PDFTEX_GROUPS = /^pdf(?:info|catalog|trailerid)$/;
/** microtype features that only pdfTeX has. Each one stops XeTeX. */
const MICROTYPE = /(?:^|,)\s*(?:expansion|tracking|kerning|spacing|activate|stretch|shrink|step|auto|selected|babel)\s*(?:=|,|$)/;

const HELP: Record<string, string> = {
  minted:
    "minted runs another program, which Tectonic does not allow. Load listings instead of minted, and change \\begin{minted}{python} to \\begin{lstlisting}[language=Python].",
  pstricks: "PSTricks needs PostScript. Build each PSTricks figure once with a full TeX system, save it as a PDF, and use \\includegraphics.",
  "auto-pst-pdf": "PSTricks needs PostScript. Build each PSTricks figure once with a full TeX system, save it as a PDF, and use \\includegraphics.",
  luacode: "Tectonic has no Lua. Write the result of the Lua code into the source, or keep LuaLaTeX as the engine for this project.",
};

export function checkCompat(path: string, text: string): Finding[] {
  const out: Finding[] = [];
  const lineOf = (pos: number) => text.slice(0, pos).split("\n").length;
  const add = (from: number, to: number, title: string, more: { insert?: string; help?: string }) =>
    out.push({ path, line: lineOf(from), title, source: text.slice(from, to), help: more.help, fix: more.insert === undefined ? undefined : { from, to, insert: more.insert } });
  // A command inside an \if... block is already guarded, and one inside braces is a macro body that we must not cut.
  let conditions = 0;
  let depth = 0;
  let before: Token | undefined;
  let skip = 0;
  for (const t of scan(text)) {
    if (t.type === "open") depth++;
    else if (t.type === "close") depth = Math.max(0, depth - 1);
    const prev = before;
    if (t.type !== "comment") before = t;
    if (t.type !== "command" || t.from < skip) continue;
    if (/^if(?!f$)/.test(t.name) && !(prev?.type === "command" && /^(newif|let|def)$/.test(prev.name))) {
      // \ifthenelse and the like take arguments and have no \fi.
      if (!/^(ifthenelse|IfFileExists|ifdefempty|ifstrequal|ifstrempty|ifbool|iftoggle|ifblank|ifcsdef|ifundef|ifdef|ifcase@)$/.test(t.name)) conditions++;
      continue;
    }
    if (t.name === "fi") {
      conditions = Math.max(0, conditions - 1);
      continue;
    }
    if (conditions || depth) continue;

    if (PDFTEX_NUMBERS.test(t.name)) {
      const m = /^\s*=?\s*-?\d+[ \t]?/.exec(text.slice(t.to, t.to + 40));
      if (m) {
        const to = t.to + m[0].trimEnd().length;
        add(t.from, to, `\\${t.name} exists only in pdfTeX`, { insert: `\\ifdefined\\${t.name}${text.slice(t.from, to)} \\fi` });
      }
    } else if (t.name === "pdfoutput") {
      // arXiv asks for this line. It makes hyperref take XeTeX for pdfTeX, which gives hundreds of errors.
      const m = /^\s*=?\s*1[ \t]?/.exec(text.slice(t.to, t.to + 20));
      if (m) {
        const to = t.to + m[0].trimEnd().length;
        add(t.from, to, "\\pdfoutput is for pdfTeX, and confuses hyperref in Tectonic", { insert: `\\ifdefined\\XeTeXversion\\else${text.slice(t.from, to)} \\fi` });
      }
    } else if (PDFTEX_GROUPS.test(t.name)) {
      const g = argsAfter(text, t.to + /^\s*/.exec(text.slice(t.to))![0].length, 1)[0];
      if (g && !g.optional) add(t.from, g.to, `\\${t.name} exists only in pdfTeX`, { insert: `\\ifdefined\\${t.name}${text.slice(t.from, g.to)}\\fi` });
    } else if (t.name === "input") {
      const m = /^(?:\{glyphtounicode(?:\.tex)?\}|\s+glyphtounicode(?:\.tex)?(?![A-Za-z]))/.exec(text.slice(t.to));
      if (m) {
        const to = t.to + m[0].length;
        add(t.from, to, "glyphtounicode works only in pdfTeX", { insert: `\\ifdefined\\pdfgentounicode\\input{glyphtounicode}\\fi` });
      }
    } else if (/^(usepackage|RequirePackage|documentclass|PassOptionsToPackage)$/.test(t.name)) {
      const args = argsAfter(text, t.to, 3);
      const name = args.find((a) => !a.optional);
      const option = args.find((a) => a.optional);
      if (!name || t.name === "PassOptionsToPackage") continue;
      skip = name.to;
      const packages = text.slice(name.from + 1, name.to - 1).split(",").map((p) => p.trim());
      const options = option ? text.slice(option.from + 1, option.to - 1) : "";
      const whole = text.slice(t.from, name.to);
      const has = (p: string) => packages.includes(p);

      for (const p of packages) if (HELP[p] && t.name !== "documentclass") add(t.from, name.to, `The package ${p} does not work in Tectonic`, { help: HELP[p] });
      if (/(?:^|,)\s*pdftex\s*(?:,|$)/.test(options) && (t.name === "documentclass" || packages.some((p) => /^(graphicx|graphics|color|xcolor|hyperref|geometry|pdfpages|bookmark)$/.test(p)))) {
        const rest = options.split(",").filter((o) => o.trim() !== "pdftex").join(",").trim();
        add(t.from, name.to, "The option pdftex is wrong for XeTeX. LaTeX finds the engine by itself", {
          insert: `\\${t.name}${rest ? `[${rest}]` : ""}${text.slice(name.from, name.to)}`,
        });
      } else if (packages.length === 1 && has("microtype") && MICROTYPE.test(options))
        add(t.from, name.to, "These microtype options exist only in pdfTeX", {
          insert: `\\ifdefined\\XeTeXversion\\usepackage{microtype}\\else${whole}\\fi`,
        });
      else if (packages.length === 1 && has("inputenc") && !/^\s*utf8x?\s*$/.test(options)) {
        // With plain ASCII text the encoding makes no difference.
        const ascii = /^[\x00-\x7f]*$/.test(text);
        add(t.from, name.to, "Tectonic reads only UTF-8", ascii ? { insert: "\\usepackage[utf8]{inputenc}" } : { help: "This file is already UTF-8, but it asks for another encoding. Change the option to utf8, then check the accents in the PDF." });
      }
    } else if (t.name === "includegraphics") {
      const g = argsAfter(text, t.to, 3).find((a) => !a.optional);
      if (g && /\.e?ps$/i.test(text.slice(g.from + 1, g.to - 1).trim()))
        add(t.from, g.to, "Tectonic cannot read EPS and PS figures", { help: "Convert the figure to PDF, for example with epstopdf or Preview, and use the PDF here." });
    } else if (t.name === "directlua") add(t.from, t.to, "Tectonic has no Lua", { help: HELP.luacode });
    else if (t.name === "includesvg") add(t.from, t.to, "SVG figures need the program Inkscape", { help: "Export the figure as PDF and use \\includegraphics." });
  }
  return out;
}

/** Everything in a project. `files` lists all paths, so that files that are not UTF-8 text show up too. */
export function checkProject(sources: Record<string, string>, files: string[]): Finding[] {
  const out = Object.keys(sources).sort().filter((p) => p.endsWith(".tex")).flatMap((p) => checkCompat(p, sources[p]));
  for (const p of files)
    if (p.endsWith(".tex") && !(p in sources))
      out.push({ path: p, line: 1, title: "This file is not UTF-8 text", source: "", help: `Convert it in a terminal and check the accents: iconv -f WINDOWS-1252 -t UTF-8 "${p}" > new.tex` });
  return out;
}

export function applyFixes(path: string, text: string): string {
  const fixes = checkCompat(path, text).flatMap((f) => f.fix ?? []);
  for (const f of fixes.sort((a, b) => b.from - a.from)) text = text.slice(0, f.from) + f.insert + text.slice(f.to);
  return text;
}

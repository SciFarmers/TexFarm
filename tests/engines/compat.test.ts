import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { applyFixes, checkCompat } from "../../src/latex/compat";

/** Needs tectonic and pdflatex. Each fix must turn a Tectonic failure into a pass and keep pdfLaTeX working. */
process.env.PATH = `${homedir()}/.local/bin:/Library/TeX/texbin:/opt/homebrew/bin:${process.env.PATH}`;
const run = (cmd: string, args: string[], cwd: string) =>
  new Promise<boolean>((r) => execFile(cmd, args, { cwd, timeout: 40_000 }, (e) => r(!e)));
const build = async (text: string) => {
  const dir = mkdtempSync(join(tmpdir(), "compat-"));
  writeFileSync(join(dir, "a.tex"), text);
  const tectonic = await run("tectonic", ["-X", "compile", "a.tex"], dir);
  const pdflatex = await run("pdflatex", ["-interaction=nonstopmode", "-halt-on-error", "-jobname=p", "a.tex"], dir);
  return { tectonic, pdflatex, text: pdflatex ? readFileSync(join(dir, "p.pdf")).length : 0 };
};
const doc = (preamble: string, first = "\\documentclass{article}") => `${first}\n${preamble}\n\\begin{document}\nHello, \\emph{efficient} world.\n\\end{document}\n`;

const CASES: Record<string, string> = {
  numbers: doc("\\pdfminorversion=7\n\\pdfcompresslevel 9\n\\pdfobjcompresslevel=2\n\\pdfsuppresswarningpagegroup=1"),
  unicode: doc("\\input{glyphtounicode}\n\\pdfgentounicode=1"),
  info: doc("\\pdfinfo{/Title (x)}\n\\pdfcatalog{/PageMode /UseNone}"),
  graphicx: doc("\\usepackage[pdftex]{graphicx}\n\\usepackage[pdftex,table]{xcolor}\n\\usepackage[pdftex,colorlinks=true]{hyperref}"),
  output: doc("\\pdfoutput=1\n\\usepackage{hyperref}"),
  class: doc("\\usepackage{graphicx}\\usepackage{hyperref}", "\\documentclass[pdftex,11pt]{article}"),
  microtype: doc("\\usepackage[activate={true,nocompatibility},final,tracking=true,kerning=true,spacing=true,factor=1100,stretch=10,shrink=10]{microtype}"),
  expansion: doc("\\usepackage[expansion=true]{microtype}"),
  inputenc: doc("\\usepackage[latin1]{inputenc}\n\\usepackage[T1]{fontenc}"),
};
describe.concurrent("each fix", () => {
  for (const [name, before] of Object.entries(CASES))
    test(name, { timeout: 90_000 }, async () => {
      const after = applyFixes("a.tex", before);
      expect(checkCompat("a.tex", after)).toEqual([]);
      const [a, b] = await Promise.all([build(before), build(after)]);
      expect(a).toMatchObject({ tectonic: false, pdflatex: true });
      expect(b).toMatchObject({ tectonic: true, pdflatex: true });
      expect(Math.abs(a.text - b.text)).toBeLessThan(60); // same pdfLaTeX output, apart from dates and IDs
    });
});

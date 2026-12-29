import { snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { shortCite, type ProjectIndex } from "./latex/project";

const SNIPPETS = [
  ["\\section{${title}}", "\\section"],
  ["\\subsection{${title}}", "\\subsection"],
  ["\\subsubsection{${title}}", "\\subsubsection"],
  ["\\paragraph{${title}}", "\\paragraph"],
  ["\\textbf{${text}}", "\\textbf"],
  ["\\textit{${text}}", "\\textit"],
  ["\\emph{${text}}", "\\emph"],
  ["\\texttt{${text}}", "\\texttt"],
  ["\\citep{${}}", "\\citep"],
  ["\\citet{${}}", "\\citet"],
  ["\\cite{${}}", "\\cite"],
  ["\\ref{${}}", "\\ref"],
  ["\\eqref{${}}", "\\eqref"],
  ["\\label{${}}", "\\label"],
  ["\\input{${}}", "\\input"],
  ["\\includegraphics[width=\\linewidth]{${}}", "\\includegraphics"],
  ["\\caption{${}}", "\\caption"],
  ["\\footnote{${}}", "\\footnote"],
  ["\\url{${}}", "\\url"],
  ["\\frac{${a}}{${b}}", "\\frac"],
  ["\\sqrt{${}}", "\\sqrt"],
  ["\\item ", "\\item"],
  ["\\begin{${env}}\n\t${}\n\\end{${env}}", "\\begin"],
  ["\\begin{figure}[tbp]\n\\centering\n\\includegraphics[width=\\linewidth]{${file}}\n\\caption{${caption}}\n\\label{fig:${name}}\n\\end{figure}", "\\begin{figure}"],
  ["\\begin{table}[tbp]\n\\centering\n\\caption{${caption}}\n\\label{tab:${name}}\n\\begin{tabular}{${ll}}\n\\toprule\n${a} & ${b} \\\\\\\\\n\\bottomrule\n\\end{tabular}\n\\end{table}", "\\begin{table}"],
  ["\\begin{equation}\n\t${}\n\\end{equation}", "\\begin{equation}"],
  ["\\begin{align}\n\t${}\n\\end{align}", "\\begin{align}"],
  ["\\begin{itemize}\n\\item ${}\n\\end{itemize}", "\\begin{itemize}"],
  ["\\begin{enumerate}\n\\item ${}\n\\end{enumerate}", "\\begin{enumerate}"],
].map(([template, label]) => snippetCompletion(template, { label, type: "keyword" }));
const SYMBOLS = "alpha beta gamma delta epsilon theta lambda mu pi rho sigma tau phi chi psi omega Delta Sigma Omega sum prod int infty partial times cdot leq geq neq approx sim pm in subset cup cap to rightarrow leftarrow ldots mathbb mathbf mathrm hat bar left right textsuperscript clearpage noindent centering toprule midrule bottomrule"
  .split(" ")
  .map((s): Completion => ({ label: "\\" + s, type: "constant" }));

export function latexCompletion(index: ProjectIndex, files: () => string[]) {
  return (c: CompletionContext): CompletionResult | null => {
    // Look back over line breaks, because a \citep{a, b} can span two source lines.
    const before = c.state.sliceDoc(Math.max(0, c.pos - 400), c.pos);
    const arg = /\\([A-Za-z]+)\*?(?:\[[^\]]*\])*\{([^{}]*)$/.exec(before);
    if (arg) {
      const [, command, inside] = arg;
      const word = /[^,\s]*$/.exec(inside)![0];
      const from = c.pos - word.length;
      const result = (options: Completion[]): CompletionResult => ({ from, options, validFor: /^[^,{}]*$/ });
      if (/cite/i.test(command))
        // The search also matches authors and titles; only the key is inserted.
        return result([...index.bib.values()].map((e) => ({ label: `${e.key} ${shortCite(e)} ${e.title}`, displayLabel: e.key, detail: shortCite(e), info: e.title, apply: e.key, type: "text" })));
      if (/ref$/i.test(command)) return result(index.labels.map((l) => ({ label: l, detail: index.numbers.get(l), type: "variable" })));
      const pick = (re: RegExp) => result(files().filter((f) => re.test(f)).map((f) => ({ label: f.replace(re, ""), type: "text" })));
      if (/^(input|include)$/.test(command)) return pick(/\.tex$/);
      if (command === "includegraphics") return pick(/\.(pdf|png|jpe?g)$/i);
      if (command === "bibliography") return pick(/\.bib$/);
    }
    const word = c.matchBefore(/\\[A-Za-z]*(\{[a-z]*)?$/);
    if (!word || (word.text === "\\" && !c.explicit && before.endsWith("\\\\"))) return null;
    const macros = [...index.macros.values()].map((m): Completion => ({
      label: "\\" + m.name,
      detail: index.value(m.name)?.slice(0, 40),
      apply: m.args ? `\\${m.name}{` : `\\${m.name}{}`,
      type: "function",
      boost: -1,
    }));
    return { from: word.from, options: [...SNIPPETS, ...SYMBOLS, ...macros], validFor: /^\\[A-Za-z]*(\{[a-z]*)?$/ };
  };
}

import type { Environment } from "./tex";
import { braced, environments, replaceEnvironments, splitOnce } from "./tex";

/** Where the numbered headings stand. sections() has written their numbers into them. */
function headings(body: string): { at: number; parts: string[] }[] {
  return [...body.matchAll(/\\(?:section|subsection|subsubsection|HEADINGFOUR)\*\{(?:Appendix\s+)?((?:\d+|[A-Z])(?:\.\d+)*)\.?\s/g)].map((m) => ({ at: m.index, parts: m[1].split(".") }));
}
const depths = (chapters: boolean): Record<string, number> => ({ chapter: 1, section: chapters ? 2 : 1, subsection: chapters ? 3 : 2, subsubsection: chapters ? 4 : 3 });

interface Kind {
  title: string;
  numbered: boolean;
  /** The environment whose counter it uses. */
  counter: string;
  within: string;
  style: string;
}
function kinds(code: string): Map<string, Kind> {
  const out = new Map<string, Kind>();
  let style = "plain";
  for (const m of code.matchAll(/\\(theoremstyle|newtheorem|spnewtheorem|newdefinition|newproof|declaretheorem)(\*?)\s*(?=[[{])/g)) {
    let at = m.index + m[0].length;
    const next = (): [string, string] | null => {
      at += /^\s*/.exec(code.slice(at, at + 100))![0].length;
      if (code[at] === "[") {
        const end = code.indexOf("]", at);
        const text = code.slice(at + 1, end);
        at = end + 1;
        return ["[", text];
      }
      if (code[at] !== "{") return null;
      const [text, to] = braced(code, at);
      at = to;
      return ["{", text];
    };
    const first = next()!;
    if (m[1] === "theoremstyle") {
      style = first[1].trim();
      continue;
    }
    if (m[1] === "declaretheorem") {
      const options = first[0] === "[" ? first[1] : "";
      const names = first[0] === "[" ? next() : first;
      if (!names) continue;
      const option = (name: RegExp) => new RegExp(`(?:^|,)\\s*(?:${name.source})\\s*=\\s*\\{?([^,{}]+)`).exec(options)?.[1].trim() ?? "";
      for (const env of names[1].split(",").map((n) => n.trim())) {
        const like = option(/sibling|numberlike|sharenumber/);
        out.set(env, { title: option(/name|title/) || env.replace(/^./, (l) => l.toUpperCase()), numbered: option(/numbered/) !== "no", counter: out.get(like)?.counter ?? (like || env), within: out.get(like)?.within ?? option(/numberwithin|parent|within/), style: option(/style/) || style });
      }
      continue;
    }
    const env = first[1].trim();
    let like = "";
    let title = next();
    if (title?.[0] === "[") {
      like = title[1].trim();
      title = next();
    }
    if (!title || title[0] !== "{") continue;
    const from = at;
    const within = next();
    if (within?.[0] !== "[") at = from;
    out.set(env, {
      title: title[1].trim(),
      numbered: !m[2] && m[1] !== "newproof",
      counter: out.get(like)?.counter ?? (like || env),
      within: like ? (out.get(like)?.within ?? "") : within?.[0] === "[" ? within[1].trim() : "",
      style: /newdefinition|newproof/.test(m[1]) ? "definition" : style,
    });
  }
  // A theorem that the paper builds by hand: \newenvironment{Def}{\refstepcounter{Theorem}\textbf{Definition~\theTheorem}}{}.
  for (const m of code.matchAll(/\\(?:re)?newenvironment\s*\{([A-Za-z]+)\}\s*(?:\[\d\])?\s*(?:\[[^\]]*\])?\s*(?=\{)/g)) {
    const [begin] = braced(code, m.index + m[0].length);
    const found = /\\refstepcounter\{(\w+)\}[^]*?\\textbf\{\s*([A-Z][a-z]+)(?:~|\\ |\s)+\\the\1(?![A-Za-z])/.exec(begin);
    if (found) out.set(m[1], { title: found[2], numbered: true, counter: out.get(found[1])?.counter ?? found[1], within: out.get(found[1])?.within ?? "", style: "definition" });
  }
  return out;
}
/** Classes such as llncs define these by themselves. */
const COMMON = ["theorem", "lemma", "proposition", "corollary", "definition", "remark", "example", "conjecture", "claim"];

/**
 * Theorems with the numbers of the PDF. Pandoc counts by itself, and it does not see the sections.
 * Every theorem gets an environment of its own, whose name holds the number.
 * The number comes from its label, or else from counting, and then only when the PDF has it too.
 */
export function theorems(body: string, code: string, chapters: boolean, number: (label: string) => string | undefined, printed: string, expand: (t: string) => string): { body: string; head: string } {
  const known = kinds(code);
  for (const env of COMMON)
    if (!known.has(env) && body.includes(`\\begin{${env}}`)) known.set(env, { title: env.replace(/^./, (l) => l.toUpperCase()), numbered: true, counter: env, within: "", style: "plain" });
  if (!known.size) return { body, head: "" };

  // Some write \\example[Name] and no environment. It then runs to the end of the paragraph here.
  body = body.replace(new RegExp(`\\\\(${[...known.keys()].filter((k) => /^[A-Za-z]+$/.test(k)).join("|") || "$^"})(?![A-Za-z])\\s*(\\[[^\\]]*\\])([^]*?)(?=\\n[ \\t]*\\n|$)`, "g"), (_, env, name, rest) => `\\begin{${env}}${name}${rest}\\end{${env}}`);

  // thm-restate prints a theorem again, with the same number.
  const again: string[] = [];
  for (const e of environments(body, /^restatable\*?$/).reverse()) {
    const parts = /^\s*(\[[^\]]*\])?\s*\{([^{}]+)\}\s*\{([^{}]+)\}/.exec(e.body);
    if (!parts) continue;
    const id = again.push("") - 1;
    const text = e.body.slice(parts[0].length);
    const copy = (label: boolean) => `\\begin{${parts[2]}}${parts[1] ?? ""}\x04${id}\x04${label ? text : text.replace(/\\label\{[^}]*\}/g, "")}\\end{${parts[2]}}`;
    const after = body.slice(e.to).replace(new RegExp(`\\\\${parts[3]}\\*?(?![A-Za-z])`, "g"), () => copy(false));
    body = body.slice(0, e.from) + copy(true) + after;
  }

  const text = printed.normalize("NFKC").replace(/\s+/g, "");
  const marks = headings(body);
  const depth = depths(chapters);
  const count: Record<string, { n: number; prefix: string }> = {};
  const head: string[] = [];
  const names = new RegExp(`^(${[...known.keys()].map((k) => k.replace(/[*+?.]/g, "\\$&")).join("|")})$`);
  body = replaceEnvironments(body, names, (e: Environment) => {
    const kind = known.get(e.env)!;
    const title = expand(kind.title);
    let name = title;
    const mark = /\x04(\d+)\x04/.exec(e.body)?.[1];
    if (kind.numbered) {
      const label = /\\label\{([^}]+)\}/.exec(e.body.replace(/\\begin\{(?:equation|align|gather|multline|eqnarray|enumerate)[^]*?\\end\{/g, ""))?.[1];
      const real = label && number(label);
      const parts = marks.findLast((h) => h.at < e.from)?.parts ?? [];
      const outer = known.has(kind.within) ? count[known.get(kind.within)!.counter] : undefined;
      const prefix = outer ? `${outer.prefix}${outer.n}.` : depth[kind.within] ? `${parts.slice(0, depth[kind.within]).join(".")}.` : "";
      const c = (count[kind.counter] ??= { n: 0, prefix });
      if (mark && again[Number(mark)]) name = `${title} ${again[Number(mark)]}`;
      else if (real && /\d$|^[A-Z]$/.test(real)) {
        const last = /^(.*?)(\d+)$/.exec(real);
        if (last) Object.assign(c, { n: Number(last[2]), prefix: last[1] });
        name = `${title} ${real}`;
        if (mark) again[Number(mark)] = real;
      } else {
        if (c.prefix !== prefix && prefix) Object.assign(c, { n: 0, prefix });
        const guess = `${c.prefix}${++c.n}`;
        if (!text || text.includes(`${title}${guess}`.replace(/\s+|\\ /g, ""))) name = `${title} ${guess}`;
        if (mark) again[Number(mark)] = guess;
      }
    }
    const env = `texfarmtheorem${String(head.length).replace(/\d/g, (d) => "abcdefghij"[Number(d)])}`;
    head.push(`\\theoremstyle{${kind.style === "plain" || kind.style === "definition" || kind.style === "remark" ? kind.style : "plain"}}\\newtheorem*{${env}}{${name}}`);
    return `\\begin{${env}}${e.body.replace(/\x04\d+\x04/, "")}\\end{${env}}`;
  });
  return { body, head: head.join("\n") };
}

/** The number of each row of a formula without a label. Null when the PDF does not have it. */
export function equationCounter(body: string, code: string, chapters: boolean, printed: string): (at: number, given?: string) => string | null {
  const text = printed.normalize("NFKC").replace(/\s+/g, "");
  const within = /\\(?:numberwithin|counterwithin\*?)\s*\{equation\}\s*\{(\w+)\}/.exec(code)?.[1] ?? (chapters ? "chapter" : "");
  const marks = headings(body);
  const parts = environments(body, /^subequations$/).map((e) => ({ from: e.from, to: e.to, n: 0, letter: 0 }));
  let n = 0;
  let prefix = "";
  let section = "";
  return (at, given) => {
    const sub = parts.find((p) => p.from < at && at < p.to);
    if (given) {
      const m = /^(.*?)(\d+)([a-z])?$/.exec(given);
      if (m) {
        [prefix, n] = [m[1], Number(m[2])];
        if (sub) [sub.n, sub.letter] = [n, m[3] ? m[3].charCodeAt(0) - 96 : 0];
      }
      if (within) section = (marks.findLast((h) => h.at < at)?.parts ?? []).slice(0, depths(chapters)[within]).join(".");
      return given;
    }
    if (within) {
      const here = (marks.findLast((h) => h.at < at)?.parts ?? []).slice(0, depths(chapters)[within]).join(".");
      if (here !== section) [section, prefix, n] = [here, here ? `${here}.` : "", 0];
    }
    if (sub && !sub.n) sub.n = ++n;
    const number = sub ? `${prefix}${sub.n}${String.fromCharCode(96 + ++sub.letter)}` : `${prefix}${++n}`;
    return !text || text.includes(`(${number})`) ? number : null;
  };
}

/** The main document may name \begin{document} in a comment first. */
export function splitDocument(main: string): [string, string | undefined] {
  const m = /^(?:[^%\n\\]|\\[^])*?\\begin\{document\}/m.exec(main);
  return m ? [main.slice(0, m.index + m[0].length - "\\begin{document}".length), main.slice(m.index + m[0].length)] : splitOnce(main, "\\begin{document}");
}

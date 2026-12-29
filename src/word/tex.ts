import { argsAfter, scan } from "../latex/scan";

/** Take comments out the way TeX does: a comment also eats its line break, but never an empty line after it. */
export function stripComments(text: string): string {
  return text
    .replace(/(\\(?:url|href|nolinkurl|path)\s*\{[^{}]*\}|\\verb\*?([^A-Za-z\s*])[^\n]*?\2|\\begin\{(verbatim|Verbatim|lstlisting|minted)\*?\}[^]*?\\end\{\3\*?\}|\\[^])|%[^\n]*(?:\n(?![ \t]*(?:\n|$))[ \t]*)?/g, (_, keep) => keep ?? "")
    .replace(/\\begin\{comment\}[^]*?\\end\{comment\}/g, "")
    // From here on, a bare % is nowhere, so no later step can take one for a comment.
    .replace(/\\(?:url|href|nolinkurl|path)\s*\{[^{}]*\}/g, (url) => url.replace(/(?<!\\)%/g, "\\%"));
}

/** The content of the brace group that opens at text[start], and the index after it. A group without an end takes the rest. */
export function braced(text: string, start: number): [string, number] {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return [text.slice(start + 1, i), i + 1];
  }
  return [text.slice(start + 1), text.length];
}
/** One argument as TeX takes it: a group, a command such as \beta, or a single character. Null at the end of a group. */
export function takeArgument(text: string, from: number): [string | null, number] {
  const at = from + /^[ \t]*(?:\n[ \t]*(?!\n))?/.exec(text.slice(from, from + 200))![0].length;
  if (text[at] === "{") return braced(text, at);
  const token = /^(?:\\(?:[A-Za-z@]+|[^])|[^{}\n&$])/u.exec(text.slice(at, at + 60))?.[0];
  return token ? [token, at + token.length] : [null, at];
}
/** All {..} groups at the start of a text. */
export function groups(text: string): string[] {
  const out: string[] = [];
  for (let at = 0; text[at] === "{"; ) {
    const [g, next] = braced(text, at);
    out.push(g);
    at = next;
  }
  return out;
}
export function splitOnce(text: string, at: string): [string, string | undefined] {
  const i = text.indexOf(at);
  return i < 0 ? [text, undefined] : [text.slice(0, i), text.slice(i + at.length)];
}

export interface Command {
  name: string;
  options: string[];
  args: string[];
  from: number;
  to: number;
}
/** Replace commands and their arguments. `fn` gives null to leave one as it is. */
export function replaceCommands(text: string, names: RegExp, fn: (c: Command) => string | null, args = 1): string {
  let out = "";
  let at = 0;
  for (const m of text.matchAll(/\\([A-Za-z]+)\*?/g)) {
    if (m.index < at || !names.test(m[1])) continue;
    let end = m.index + m[0].length;
    const options: string[] = [];
    const found: string[] = [];
    while (found.length < args || text[end] === "[") {
      const gap = /^[ \t]*\n?[ \t]*(?=[[{])/.exec(text.slice(end, end + 200))?.[0].length ?? 0;
      const start = end + gap;
      let g: { from: number; to: number; optional: boolean } | undefined = argsAfter(text, start, 1)[0];
      if (!g && text[start] === "{") {
        // An argument with several paragraphs, such as \\abstract{..}. A group that never ends takes nothing.
        const [, to] = braced(text, start);
        if (text[to - 1] === "}" && to - start < 20_000) g = { from: start, to, optional: false };
      }
      if (!g) break;
      (g.optional ? options : found).push(text.slice(g.from + 1, g.to - 1));
      end = g.to;
      if (found.length >= args) break;
    }
    if (found.length < args) continue;
    const r = fn({ name: m[0].slice(1), options, args: found, from: m.index, to: end });
    if (r === null) continue;
    out += text.slice(at, m.index) + r;
    at = end;
  }
  return out + text.slice(at);
}

export interface Environment {
  env: string;
  /** Everything between \begin{..} and \end{..}, with the arguments of the environment. */
  body: string;
  source: string;
  from: number;
  to: number;
}
/** The outermost environments that `test` accepts. */
export function environments(text: string, test: RegExp): Environment[] {
  const out: Environment[] = [];
  let open: { env: string; from: number; bodyFrom: number; depth: number } | null = null;
  for (const t of scan(text)) {
    if (t.type === "begin") {
      if (!open && test.test(t.env)) open = { env: t.env, from: t.from, bodyFrom: t.to, depth: 1 };
      else if (open?.env === t.env) open.depth++;
    } else if (t.type === "end" && open?.env === t.env && --open.depth === 0) {
      out.push({ env: open.env, body: text.slice(open.bodyFrom, t.from), source: text.slice(open.from, t.to), from: open.from, to: t.to });
      open = null;
    }
  }
  return out;
}
export function replaceEnvironments(text: string, test: RegExp, fn: (e: Environment) => string): string {
  let out = "";
  let at = 0;
  for (const e of environments(text, test)) {
    out += text.slice(at, e.from) + fn(e);
    at = e.to;
  }
  return out + text.slice(at);
}

/** Paragraphs. A blank line inside an environment or a group does not split. */
export function blocks(text: string): string[] {
  const inside: [number, number][] = environments(text, /./).map((e) => [e.from, e.to]);
  let depth = 0;
  let from = 0;
  for (const t of scan(text)) {
    if (t.type === "open" && depth++ === 0) from = t.from;
    else if (t.type === "close" && --depth <= 0) {
      if (depth === 0) inside.push([from, t.to]);
      depth = 0;
    }
  }
  const out: string[] = [];
  let at = 0;
  for (const m of text.matchAll(/\n[ \t]*\n\s*/g)) {
    if (inside.some(([a, b]) => m.index >= a && m.index < b)) continue;
    out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
  }
  return [...out, text.slice(at)].filter((b) => b.trim());
}

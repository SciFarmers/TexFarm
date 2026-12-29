/** A small LaTeX scanner. It is forgiving: half-typed source never throws. */

export type Token =
  | { type: "comment"; from: number; to: number }
  | { type: "command"; from: number; to: number; name: string }
  | { type: "open" | "close"; from: number; to: number }
  | { type: "math"; from: number; to: number; bodyFrom: number; bodyTo: number; display: boolean }
  | { type: "begin" | "end"; from: number; to: number; env: string }
  /** The body of an environment whose content is not LaTeX text, such as verbatim. */
  | { type: "raw"; from: number; to: number; env: string };

const RAW_ENVS = new Set(["verbatim", "verbatim*", "Verbatim", "lstlisting", "minted", "comment"]);
export const MATH_ENVS = new Set(
  ["equation", "align", "gather", "multline", "eqnarray", "displaymath", "math", "alignat", "flalign"].flatMap((e) => [e, e + "*"]),
);

/** End of inline or display math that starts at `from`, or -1. Math never crosses a blank line. */
function mathEnd(text: string, from: number, closer: string): number {
  for (let i = from; i < text.length; i++) {
    if (text.startsWith(closer, i)) return i;
    if (text[i] === "\\") i++;
    else if (text[i] === "\n" && /^\n[ \t]*\n/.test(text.slice(i, i + 40))) return -1;
  }
  return -1;
}

export function scan(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "%") {
      let to = text.indexOf("\n", i);
      if (to < 0) to = text.length;
      out.push({ type: "comment", from: i, to });
      i = to;
    } else if (c === "{" || c === "}") {
      out.push({ type: c === "{" ? "open" : "close", from: i, to: i + 1 });
      i++;
    } else if (c === "$") {
      const closer = text[i + 1] === "$" ? "$$" : "$";
      const bodyFrom = i + closer.length;
      const bodyTo = mathEnd(text, bodyFrom, closer);
      if (bodyTo < 0) {
        i = bodyFrom;
        continue;
      }
      const to = bodyTo + closer.length;
      out.push({ type: "math", from: i, to, bodyFrom, bodyTo, display: closer === "$$" });
      i = to;
    } else if (c === "\\") {
      const next = text[i + 1] ?? "";
      if (next === "(" || next === "[") {
        const bodyTo = mathEnd(text, i + 2, next === "(" ? "\\)" : "\\]");
        if (bodyTo >= 0) {
          out.push({ type: "math", from: i, to: bodyTo + 2, bodyFrom: i + 2, bodyTo, display: next === "[" });
          i = bodyTo + 2;
          continue;
        }
      }
      let to = i + 1;
      while (to < text.length && /[A-Za-z@]/.test(text[to])) to++;
      if (to === i + 1) to = Math.min(i + 2, text.length);
      else if (text[to] === "*") to++;
      const name = text.slice(i + 1, to);
      if (name === "begin" || name === "end") {
        const m = /^\s*\{([^{}\n]*)\}/.exec(text.slice(to, to + 80));
        if (m) {
          to += m[0].length;
          out.push({ type: name, from: i, to, env: m[1] });
          if (name === "begin" && (RAW_ENVS.has(m[1]) || MATH_ENVS.has(m[1]))) {
            let end = text.indexOf(`\\end{${m[1]}}`, to);
            if (end < 0) end = text.length;
            out.push(
              MATH_ENVS.has(m[1])
                ? { type: "math", from: i, to: Math.min(end + m[1].length + 6, text.length), bodyFrom: to, bodyTo: end, display: true }
                : { type: "raw", from: to, to: end, env: m[1] },
            );
            to = end;
          }
          i = to;
          continue;
        }
      }
      out.push({ type: "command", from: i, to, name });
      i = to;
      // A % in a web address is not a comment.
      const url = /^(url|href|nolinkurl|path)$/.test(name) && /^\{[^{}\n]*\}/.exec(text.slice(to, to + 2000));
      if (url) {
        i += url[0].length;
        out.push({ type: "open", from: to, to: to + 1 }, { type: "close", from: i - 1, to: i });
      }
    } else i++;
  }
  return out;
}

export interface Group {
  /** Position of the opening bracket. */
  from: number;
  /** Position after the closing bracket. */
  to: number;
  optional: boolean;
}

/** The [..] and {..} groups that directly follow a command. */
export function argsAfter(text: string, pos: number, max = 4): Group[] {
  const groups: Group[] = [];
  while (groups.length < max && (text[pos] === "{" || text[pos] === "[")) {
    const optional = text[pos] === "[";
    let depth = 0;
    let end = -1;
    for (let i = pos; i < text.length; i++) {
      const c = text[i];
      if (c === "\\") i++;
      else if (c === "\n" && /^\n[ \t]*\n/.test(text.slice(i, i + 40))) break;
      else if (c === "%") {
        const nl = text.indexOf("\n", i);
        if (nl < 0) break;
        i = nl;
      } else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (!optional && depth === 0) end = i;
        if (depth < 0) break;
      } else if (c === "]" && optional && depth === 0) end = i;
      if (end >= 0) break;
    }
    if (end < 0) break;
    groups.push({ from: pos, to: end + 1, optional });
    pos = end + 1;
  }
  return groups;
}

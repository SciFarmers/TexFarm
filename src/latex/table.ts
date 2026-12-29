import { argsAfter } from "./scan";

export interface Cell {
  text: string;
  /** Offset in the source, so a click can put the cursor there. */
  from: number;
  span: number;
  align: "left" | "center" | "right";
}
export interface Row {
  cells: Cell[];
  /** A horizontal line above this row. */
  rule: boolean;
  head: boolean;
}

function columns(spec: string): Cell["align"][] {
  const out: Cell["align"][] = [];
  for (let i = 0; i < spec.length; i++) {
    const c = spec[i];
    const group = (at: number) => argsAfter(spec, at, 1)[0];
    if (c === "*") {
      const [n, inner] = argsAfter(spec, i + 1, 2);
      if (!inner) break;
      const one = columns(spec.slice(inner.from + 1, inner.to - 1));
      for (let k = Math.min(100, Number(spec.slice(n.from + 1, n.to - 1)) || 0); k > 0; k--) out.push(...one);
      i = inner.to - 1;
    } else if (/[@!<>]/.test(c)) i = (group(i + 1)?.to ?? i + 1) - 1;
    else if (/[A-Za-z]/.test(c)) {
      out.push(c === "c" ? "center" : /[rS]/.test(c) ? "right" : "left");
      i = (group(i + 1)?.to ?? i + 1) - 1;
    }
  }
  return out;
}

const RULE = /^\s*(?:\\(toprule|midrule|bottomrule|hline|addlinespace|cline|cmidrule|hhline|specialrule|Xhline|rowcolor|arrayrulecolor|noalign|morecmidrules|endhead|endfirsthead|endfoot|endlastfoot)(?![A-Za-z])((?:\([^)]*\)|\[[^\]]*\]|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})*)|%[^\n]*\n)/;
const LINES = /^(toprule|midrule|bottomrule|hline|hhline|specialrule|Xhline)$/;

/** Read a whole tabular environment. Null when it holds something that a plain table cannot show. */
export function parseTable(source: string): Row[] | null {
  const begin = /^\\begin\{(tabular[xy*]?|longtable|NiceTabular)\}/.exec(source);
  const end = source.lastIndexOf("\\end{");
  if (!begin || end < 0) return null;
  const args = argsAfter(source, begin[0].length).filter((a) => !a.optional);
  const spec = args[/^tabular[xy*]$/.test(begin[1]) ? 1 : 0];
  if (!spec || source.slice(spec.to, end).includes("\\begin{")) return null;
  const cols = columns(source.slice(spec.from + 1, spec.to - 1));
  const rows: Row[] = [];
  let cells: Cell[] = [];
  let at = spec.to;
  let rule = false;
  let firstRule = -1; // rows above the first line under some text are the head
  const rules = () => {
    for (let m; (m = RULE.exec(source.slice(at, end))); at += m[0].length)
      if (LINES.test(m[1] ?? "")) {
        rule = true;
        if (firstRule < 0 && rows.length) firstRule = rows.length;
      }
  };
  const cell = (to: number) => {
    const raw = source.slice(at, to);
    const lead = /^\s*/.exec(raw)![0].length;
    let text = raw.replace(/(^|[^\\])%.*\n?/g, "$1").trim();
    let align = cols[cells.reduce((n, c) => n + c.span, 0)] ?? "left";
    let span = 1;
    const many = /^\\multicolumn(?=\{)/.exec(text);
    if (many) {
      const [n, a, body] = argsAfter(text, many[0].length, 3);
      if (body) {
        span = Math.max(1, Math.min(100, Number(text.slice(n.from + 1, n.to - 1)) || 1));
        align = columns(text.slice(a.from + 1, a.to - 1))[0] ?? align;
        text = text.slice(body.from + 1, body.to - 1).trim();
      }
    }
    const down = /^\\multirow(?:\[[^\]]*\])?(?=\{)/.exec(text);
    const body = down && argsAfter(text, down[0].length).filter((g) => !g.optional)[2];
    if (body) text = text.slice(body.from + 1, body.to - 1).trim();
    cells.push({ text, from: Math.min(at + lead, to), span, align });
  };
  const row = () => {
    if (cells.length > 1 || cells[0]?.text) {
      rows.push({ cells, rule, head: false });
      rule = false;
    }
    cells = [];
  };
  rules();
  let depth = 0;
  for (let i = at; i < end; i++) {
    const c = source[i];
    if (c === "%") i = Math.max(i, (source.indexOf("\n", i) + 1 || end) - 1);
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === "\\" && source[i + 1] === "\\" && depth === 0) {
      cell(i);
      row();
      at = i + 2 + /^\*?(?:\[[^\]]*\])?/.exec(source.slice(i + 2, i + 30))![0].length;
      rules();
      i = at - 1;
    } else if (c === "\\") i++;
    else if (c === "&" && depth === 0) {
      cell(i);
      at = i + 1;
    }
  }
  if (at < end && source.slice(at, end).trim()) {
    cell(end);
    row();
  }
  if (firstRule > 0 && firstRule < rows.length) rows.slice(0, firstRule).forEach((r) => (r.head = true));
  return rows.length ? rows : null;
}

/** Comma or tab separated text, with quoted fields. */
export function parseCsv(text: string, separator: string, max = Infinity): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  text = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  for (let i = 0; i <= text.length && rows.length < max; i++) {
    const c = text[i];
    if (quoted && c !== undefined) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[i++];
      else quoted = false;
    } else if (c === '"' && !field) quoted = true;
    else if (c === separator) row.push(field), (field = "");
    else if (c === "\n" || c === undefined) {
      if (c === "\n" || field || row.length) rows.push([...row, field]);
      row = [];
      field = "";
    } else field += c;
  }
  return rows;
}

import { argsAfter, scan } from "./scan";

export interface BibEntry {
  key: string;
  type: string;
  title: string;
  author: string;
  year: string;
  journal: string;
  doi: string;
  /** Volume, pages and what else a reference list prints. */
  more?: Record<"volume" | "number" | "pages" | "publisher" | "url" | "eprint", string>;
}
/** Where a label is, and what it names. */
export interface LabelPlace {
  path: string;
  line: number;
  kind: "Figure" | "Table" | "Equation" | "Section" | "Label";
  /** The first image of a figure, and the caption of a figure or table. */
  image?: string;
  caption?: string;
}
export interface Macro {
  name: string;
  args: number;
  body: string;
}
interface FileIndex {
  labels: string[];
  macros: Macro[];
  bib: BibEntry[];
  folders: string[];
  isMain: boolean;
}

/** \"u and \c{c} as one letter, and the letters that have a name of their own. */
const ACCENTS: Record<string, string> = { "`": "\u0300", "'": "\u0301", "^": "\u0302", "~": "\u0303", '"': "\u0308", "=": "\u0304", ".": "\u0307", u: "\u0306", v: "\u030c", H: "\u030b", t: "\u0361", c: "\u0327", d: "\u0323", k: "\u0328", b: "\u0331", r: "\u030a" };
const LETTERS: Record<string, string> = { aa: "å", AA: "Å", o: "ø", O: "Ø", l: "ł", L: "Ł", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", ss: "ß", i: "i", j: "j", dh: "ð", DH: "Ð", th: "þ", TH: "Þ", dj: "đ", DJ: "Đ", ng: "ŋ" };
export const letters = (s: string) =>
  s
    .replace(/\\(?:([`'^"~=.])|([uvHtcdkbr])(?![A-Za-z]))\s*(?:\{\s*\\?([A-Za-z])\s*\}|\\?([A-Za-z]))/g, (_, sign, name, a, b) => ((a ?? b) + ACCENTS[sign ?? name]).normalize("NFC"))
    .replace(/\\(aa|AA|ae|AE|oe|OE|ss|dh|DH|th|TH|dj|DJ|ng|o|O|l|L|i|j)(?![A-Za-z])(?:\{\}|\s+)?/g, (_, name) => LETTERS[name]);
export const plain = (s: string) =>
  letters(s.replace(/\\(?:text\w+|emph)\s*\{/g, "{")).replace(/\\([%&_#$])/g, "$1").replace(/[{}]/g, "").replace(/\s+/g, " ").trim();

export function parseBib(text: string): BibEntry[] {
  const out: BibEntry[] = [];
  const re = /@(\w+)\s*\{\s*([^,\s}]+)\s*,/g;
  let m;
  while ((m = re.exec(text))) {
    if (/^(string|comment|preamble)$/i.test(m[1])) continue;
    const next = text.indexOf("\n@", re.lastIndex);
    const body = text.slice(re.lastIndex, next < 0 ? undefined : next);
    const field = (name: string) => {
      const f = new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*`, "i").exec(body);
      if (!f) return "";
      const at = f.index + f[0].length;
      if (body[at] === "{") {
        const g = argsAfter(body, at, 1)[0];
        return g ? plain(body.slice(g.from + 1, g.to - 1)) : "";
      }
      if (body[at] === '"') return plain(body.slice(at + 1, body.indexOf('"', at + 1)));
      return /^[^,\s}]*/.exec(body.slice(at))![0];
    };
    out.push({ key: m[2], type: m[1].toLowerCase(), title: field("title"), author: field("author"), year: field("year") || field("date").slice(0, 4), journal: field("journal") || field("journaltitle") || field("booktitle"), doi: field("doi").replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, ""), more: { volume: field("volume"), number: field("number"), pages: field("pages"), publisher: field("publisher") || field("institution") || field("school"), url: field("url"), eprint: field("eprint") } });
  }
  return out;
}

/** "Collins et al. 2020" */
export function shortCite(e: BibEntry): string {
  const people = e.author.split(/\s+and\s+/).filter(Boolean);
  const last = (p = "") => (p.includes(",") ? p.split(",")[0] : p.split(" ").at(-1)!).trim();
  const who = people.length > 2 ? `${last(people[0])} et al.` : people.map(last).join(" & ");
  return `${who || e.key} ${e.year}`.trim();
}

function indexFile(path: string, text: string): FileIndex {
  if (path.endsWith(".bib")) return { labels: [], macros: [], bib: parseBib(text), folders: [], isMain: false };
  const out: FileIndex = { labels: [], macros: [], bib: [], folders: [], isMain: false };
  for (const m of text.matchAll(/^[^%\n]*\\graphicspath\s*\{((?:\s*\{[^{}]*\})+)\s*\}/gm)) out.folders.push(...[...m[1].matchAll(/\{([^{}]*)\}/g)].map((g) => g[1].trim().replace(/^\.\//, "").replace(/\/?$/, "/")));
  for (const t of scan(text)) {
    // Labels inside equations sit in a math token.
    if (t.type === "math") for (const m of text.slice(t.from, t.to).matchAll(/\\label\{([^}]*)\}/g)) out.labels.push(m[1]);
    if (t.type !== "command") continue;
    if (t.name === "label") {
      const g = argsAfter(text, t.to, 1)[0];
      if (g) out.labels.push(text.slice(g.from + 1, g.to - 1));
    } else if (t.name === "documentclass") out.isMain = /\.tex$/i.test(path); // a class can name it too
    else if (/^(re)?newcommand\*?$/.test(t.name)) {
      const gs = argsAfter(text, t.to, 4);
      const [name, body] = gs.filter((g) => !g.optional);
      const count = gs.find((g) => g.optional);
      if (name && body)
        out.macros.push({
          name: text.slice(name.from + 1, name.to - 1).replace(/^\\/, ""),
          args: count ? Number(text.slice(count.from + 1, count.to - 1)) || 0 : 0,
          body: text.slice(body.from + 1, body.to - 1),
        });
    }
  }
  return out;
}

/** What the project defines: labels, macros, citations and main documents. Only changed files are read again. */
export class ProjectIndex {
  private files = new Map<string, { text: string; index: FileIndex }>();
  /** Goes up when a drawn value may have changed. */
  version = 0;
  /** Folders of \graphicspath. */
  folders: string[] = [];
  labels: string[] = [];
  macros = new Map<string, Macro>();
  bib = new Map<string, BibEntry>();
  mains: string[] = [];
  /** Printed numbers of labels, from the .aux of the last compile. */
  numbers = new Map<string, string>();

  setAll(sources: Record<string, string>) {
    for (const path of this.files.keys()) if (!(path in sources)) this.files.delete(path);
    for (const path of Object.keys(sources).sort()) this.put(path, sources[path]);
    this.merge();
  }
  set(path: string, text: string) {
    if (!/\.(tex|bib)$/.test(path)) return;
    this.put(path, text);
    this.merge();
  }
  private put(path: string, text: string) {
    if (this.files.get(path)?.text !== text) this.files.set(path, { text, index: indexFile(path, text) });
  }
  private merge() {
    this.version++;
    this.macros.clear();
    this.bib.clear();
    this.folders = [...this.files.values()].flatMap((f) => f.index.folders);
    this.mains = [];
    const labels = new Set<string>();
    for (const [path, { index }] of this.files) {
      index.labels.forEach((l) => labels.add(l));
      index.macros.forEach((m) => this.macros.set(m.name, m));
      index.bib.forEach((b) => this.bib.set(b.key, b));
      if (index.isMain) this.mains.push(path);
    }
    this.labels = [...labels].sort();
    // A document called main comes first, then the ones closest to the project root.
    const rank = (p: string) => (/(^|\/)main\.tex$/.test(p) ? 0 : 1) + 2 * p.split("/").length;
    this.mains.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }
  setAux(aux: string) {
    this.version++;
    this.numbers = new Map([...aux.matchAll(/\\newlabel\{([^}]*)\}\{\{([^{}]*)\}/g)].map((m) => [m[1], m[2]]));
  }
  /** The line of an entry in its .bib file. */
  bibPlace(key: string): { path: string; line: number } | null {
    for (const [path, { text }] of this.files) {
      if (!path.endsWith(".bib")) continue;
      for (const m of text.matchAll(/@\w+\s*\{\s*([^,\s}]+)\s*,/g)) if (m[1] === key) return { path, line: text.slice(0, m.index).split("\n").length };
    }
    return null;
  }
  labelPlace(label: string): LabelPlace | null {
    for (const [path, { text, index }] of this.files) {
      if (!index.labels.includes(label)) continue;
      const at = text.indexOf(`\\label{${label}}`);
      if (at < 0) continue;
      const place = { path, line: text.slice(0, at).split("\n").length };
      const envs: { env: string; from: number }[] = [];
      for (const t of scan(text)) {
        if (t.type === "math" && t.from <= at && t.to > at) return { ...place, kind: "Equation" };
        if (t.type === "begin" && t.from < at) envs.push({ env: t.env, from: t.from });
        else if (t.type === "end" && t.from < at) envs.pop();
        else if (t.from >= at) break;
      }
      const float = envs.findLast((e) => /^(sideways)?(figure|table)\*?$/.test(e.env));
      if (!float) return { ...place, kind: envs.every((e) => e.env === "document") ? "Section" : "Label" };
      const end = text.indexOf(`\\end{${float.env}}`, at);
      const body = text.slice(float.from, end < 0 ? undefined : end);
      const argOf = (command: RegExp) => {
        const m = command.exec(body);
        const g = m && argsAfter(body, m.index + m[0].length).find((a) => !a.optional);
        return g ? body.slice(g.from + 1, g.to - 1).trim() : undefined;
      };
      const caption = argOf(/\\caption\*?(?=[[{])/);
      return { ...place, kind: float.env.includes("figure") ? "Figure" : "Table", image: argOf(/\\includegraphics\*?(?=[[{])/), caption: caption && plain(caption) };
    }
    return null;
  }
  /** Text of a macro without arguments, for example a number that an analysis wrote. Follows macros in macros. */
  value(name: string, level = 0): string | undefined {
    const m = this.macros.get(name);
    if (!m || m.args || m.body.length > 200 || level > 4) return undefined;
    return m.body.replace(/\\([A-Za-z]+)(\{\})?/g, (all, inner) => this.value(inner, level + 1) ?? all);
  }
}

export interface Heading {
  level: number;
  title: string;
  from: number;
}
const LEVELS = ["part", "chapter", "section", "subsection", "subsubsection", "paragraph"];

export function outline(text: string): Heading[] {
  const out: Heading[] = [];
  for (const t of scan(text)) {
    if (t.type !== "command") continue;
    const level = LEVELS.indexOf(t.name.replace("*", ""));
    if (level < 0) continue;
    const g = argsAfter(text, t.to, 2).find((g) => !g.optional);
    if (g) out.push({ level, title: plain(text.slice(g.from + 1, g.to - 1)), from: t.from });
  }
  return out;
}

import { braced, replaceCommands } from "./tex";

interface Acronym {
  short: string;
  long: string;
  shorts: string;
  longs: string;
}
/** \ac and \gls of the packages acronym, acro and glossaries. The first use prints the long form with the short one behind it. */
export function acronyms(body: string, definitions: string): string {
  const known = new Map<string, Acronym>();
  const names = new Set<string>(); // of \newglossaryentry, which has one form only
  const add = (key: string, short: string, long: string, options = "") => {
    const plural = (which: string, text: string) => new RegExp(`${which}\\s*=\\s*\\{?([^{},]+)`).exec(options)?.[1].trim() || `${text}s`;
    known.set(key.trim(), { short, long, shorts: plural("shortplural", short), longs: plural("longplural", long) });
  };
  const read = (text: string) => {
    text = replaceCommands(text, /^newacronym$/, (c) => (add(c.args[0], c.args[1], c.args[2], c.options.join(",")), ""), 3);
    // \acro{key}[short]{long}: the option stands between the two arguments.
    text = replaceCommands(text, /^(acro|acrodef|newacro)$/, (c) => (add(c.args[0], c.options[0] ?? c.args[0], c.args[1]), ""), 2);
    text = replaceCommands(text, /^DeclareAcronym$/, (c) => {
      const field = (name: string) => {
        const at = new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*`).exec(c.args[1]);
        if (!at) return "";
        const from = at.index + at[0].length;
        return c.args[1][from] === "{" ? braced(c.args[1], from)[0] : /^[^,]*/.exec(c.args[1].slice(from))![0].trim();
      };
      if (field("short")) add(c.args[0], field("short"), field("long"));
      return "";
    }, 2);
    return replaceCommands(text, /^newglossaryentry$/, (c) => {
      const at = /name\s*=\s*/.exec(c.args[1]);
      if (!at) return null;
      const from = at.index + at[0].length;
      const name = c.args[1][from] === "{" ? braced(c.args[1], from)[0] : /^[^,]*/.exec(c.args[1].slice(from))![0].trim();
      add(c.args[0], name, "");
      names.add(c.args[0].trim());
      return "";
    }, 2);
  };
  read(definitions);
  body = read(body);
  if (!known.size) return body;
  const used = new Set<string>();
  const upper = (t: string) => t.replace(/^\p{L}/u, (l) => l.toUpperCase());
  return body.split(/(\\(?:glsresetall|acresetall)(?![A-Za-z])(?:\s*\[[^\]]*\])?)/).map((part, i) => {
    if (i % 2) return (used.clear(), "");
    return replaceCommands(part, /^([aA]c(p|s|l|f|sp|lp|fp)?|[aA]cr(short|long|full)(pl)?|[gG]ls(pl)?|GLS(pl)?|gls(first|text|entryshort|entrylong|entrytext|desc)|gls(entryshort|entrylong)pl)$/, (c) => {
      const a = known.get(c.args[0].trim());
      if (!a) return null;
      const name = c.name.replace("*", "");
      const many = /^[aA]c[slf]?p$|pl$/.test(name);
      const short = many ? a.shorts : a.short;
      const long = many ? a.longs : a.long;
      let text: string;
      if (names.has(c.args[0].trim()) || !long) text = short;
      else if (/^[aA]cs|short/.test(name) || name === "glstext") text = short;
      else if (/^[aA]cl|long/.test(name)) text = long;
      else if (/^[aA]cf|full|first/.test(name) || !used.has(c.args[0].trim())) {
        if (!/full|first/.test(name)) used.add(c.args[0].trim());
        text = `${long} (${short})`;
      } else text = short;
      // Spaces after a macro name are eaten by TeX, but these take an argument, so the text goes on as it is.
      return /^[AG]/.test(name) ? upper(text) : text;
    });
  }).join("");
}

import { inlineMath } from "./prepare";
import { groups, replaceCommands } from "./tex";

/**
 * Numbers with units of the package siunitx. Pandoc drops a unit that it does not know, and a \per at the start,
 * without a word. So 10 \micro\metre could become 10 m. Here a unit is read completely, or TeX draws it.
 */
const PREFIX: Record<string, string> = {
  yocto: "y", zepto: "z", atto: "a", femto: "f", pico: "p", nano: "n", micro: "µ", milli: "m", centi: "c", deci: "d", deca: "da", deka: "da",
  hecto: "h", kilo: "k", mega: "M", giga: "G", tera: "T", peta: "P", exa: "E", zetta: "Z", yotta: "Y", kibi: "Ki", mebi: "Mi", gibi: "Gi", tebi: "Ti",
};
const LONG: Record<string, string> = {
  metre: "m", meter: "m", gram: "g", second: "s", ampere: "A", kelvin: "K", mole: "mol", candela: "cd", hertz: "Hz", newton: "N", pascal: "Pa", joule: "J", watt: "W",
  coulomb: "C", volt: "V", farad: "F", ohm: "Ω", siemens: "S", weber: "Wb", tesla: "T", henry: "H", lumen: "lm", lux: "lx", becquerel: "Bq", gray: "Gy", sievert: "Sv", katal: "kat",
  degreeCelsius: "°C", celsius: "°C", radian: "rad", steradian: "sr", minute: "min", hour: "h", day: "d", degree: "°", arcminute: "′", arcsecond: "″", hectare: "ha",
  litre: "L", liter: "L", tonne: "t", electronvolt: "eV", dalton: "Da", atomicmassunit: "u", astronomicalunit: "au", bel: "B", decibel: "dB", neper: "Np", percent: "%",
  angstrom: "Å", bar: "bar", barn: "b", bit: "bit", byte: "B", knot: "kn", nauticalmile: "M", mmHg: "mmHg", clight: "c", elementarycharge: "e", planckbar: "ℏ", parsec: "pc", molar: "M", kilogram: "kg",
};
/** The short names, such as \um and \kHz: only what siunitx has. */
const SHORT: Record<string, string> = Object.fromEntries(
  "fg pg ng ug mg g kg pm nm um mm cm dm m km as fs ps ns us ms s fmol pmol nmol umol mmol mol kmol pA nA uA mA A kA ul ml l hl uL mL L hL mHz Hz kHz MHz GHz THz mN N kN MN Pa kPa MPa GPa mohm kohm Mohm pV nV uV mV V kV uW mW W kW MW GW uJ mJ J kJ eV meV keV MeV GeV TeV kWh F fF pF nF uF K dB amu kbit Mbit"
    .split(" ").map((name) => [name, name.replace(/^u(?=[A-Za-z])/, "µ").replace("ohm", "Ω").replace("amu", "u").replace(/^Mµ/, "M").replace("kWh", "kW h")]),
);
/** Every unit as it is printed, with and without a prefix. compare.ts finds quantities with it. */
export const PRINTED = new Set([...Object.values(SHORT), ...Object.values(LONG).flatMap((u) => ["", "f", "p", "n", "µ", "m", "c", "k", "M", "G", "T"].map((p) => p + u))].filter((u) => !/^(a|A|e|c|d|h|t|u|M|min|bar|b|bit|Mbit|mbar|pc)$/.test(u)));
type Own = Map<string, string>;
interface Style {
  up: (n: string) => string;
  gap: string;
  times: string;
  minus: string;
  pm: string;
  unit: (text: string) => string;
}
// Signs go out as mathematics, which prepare.ts makes text of. TeX draws some parts of a paper itself, and knows this too.
const TEXT: Style = {
  up: (n) => `$^{${n}}$`, gap: "~", times: "~$\\times$~", minus: "$-$", pm: "~$\\pm$~",
  unit: (t) => t.replace(/%/g, "\\%").replace(/°/g, "\\textdegree{}").replace(/µ/g, "\\textmu{}").replace(/Ω/g, "$\\Omega$").replace(/Å/g, "\\AA{}").replace(/′/g, "$'$").replace(/″/g, "$''$").replace(/ℏ/g, "$\\hbar$"),
};
const MATH: Style = { up: (n) => `^{${n}}`, gap: "\\,", times: "\\times ", minus: "-", pm: "\\pm ", unit: (t) => `\\mathrm{${t.replace(/%/g, "\\%").replace(/°/g, "{}^{\\circ}").replace(/Å/g, "\\text{Å}").replace(/′/g, "'").replace(/″/g, "''").replace(/ℏ/g, "\\hbar ").replace(/µ/g, "\\mu ").replace(/Ω/g, "\\Omega ")}}` };

/** Null when something in it is not known. */
function readUnit(source: string, own: Own, slash: boolean, style: Style, level = 0): string | null {
  const all: { text: string; power: string; per: boolean }[] = [];
  let [prefix, per, power] = ["", false, ""];
  const last = () => all.at(-1);
  const add = (text: string) => {
    all.push({ text: prefix + text, power, per });
    [prefix, per, power] = ["", false, ""];
  };
  let rest = source.trim();
  if (level > 5) return null;
  while (rest) {
    const [token] = /^(?:\\[A-Za-z]+\*?|\\.|[\^_]|\{[^{}]*\}|[A-Za-zµΩ°%Å′″]+|\d+|\s+|[^])/.exec(rest)!;
    rest = rest.slice(token.length);
    if (/^\s+$/.test(token) || /^[.~]$/.test(token) || token === "\\," || token === "\\ " || token === "{}") continue;
    if (token === "/") { per = true; continue; }
    if (token === "\\%") { add("%"); continue; }
    if (token === "^") {
      const [value] = /^(?:\{[^{}]*\}|-?\d)/.exec(rest) ?? [""];
      const n = value.replace(/[{}\s]/g, "");
      if (!/^-?[\d./]+$/.test(n) || !last()) return null;
      last()!.power = n;
      rest = rest.slice(value.length);
      continue;
    }
    if (!token.startsWith("\\")) {
      if (!/^[A-Za-zµΩ°%Å′″]+$/.test(token)) return null;
      add(token);
      continue;
    }
    const name = token.slice(1);
    if (own.has(name)) rest = own.get(name)! + (/^[A-Za-z]/.test(rest) ? " " : "") + rest;
    else if (name === "per") per = true;
    else if (name === "square") power = "2";
    else if (name === "cubic") power = "3";
    else if (name === "squared" || name === "cubed") { if (!last()) return null; last()!.power = name === "squared" ? "2" : "3"; }
    else if (name === "tothe" || name === "raiseto" || name === "of") {
      const value = /^\s*\{([^{}]*)\}/.exec(rest);
      if (!value) return null;
      rest = rest.slice(value[0].length);
      if (name === "raiseto") power = value[1].trim();
      else if (!last()) return null;
      else if (name === "tothe") last()!.power = value[1].trim();
      else last()!.text += ` (${value[1]})`;
    } else if (name === "text" || name === "mathrm" || name === "textrm" || name === "rm") {
      const value = /^\s*\{([^{}\\]*)\}/.exec(rest);
      if (!value) return null;
      rest = rest.slice(value[0].length);
      add(value[1]);
    } else if (name === "mu" || name === "textmu") prefix = "µ";
    else if (name === "Omega") add("Ω");
    else if (name === "circ") return null;
    else if (PREFIX[name]) prefix = PREFIX[name];
    else if (LONG[name] ?? SHORT[name]) add(LONG[name] ?? SHORT[name]);
    else return null;
  }
  if (prefix || per || power) return null;
  const show = (u: (typeof all)[number], sign: boolean) => {
    const n = sign && u.per ? (u.power.startsWith("-") ? u.power.slice(1) : `-${u.power || "1"}`) : u.power;
    return style.unit(u.text) + (n && n !== "1" ? style.up(n) : "");
  };
  const below = all.filter((u) => u.per);
  if (!slash || !below.length) return all.map((u) => show(u, true)).join(style.gap);
  const down = below.map((u) => show(u, false)).join(style.gap);
  return `${all.filter((u) => !u.per).map((u) => show(u, false)).join(style.gap) || "1"}/${below.length > 1 ? `(${down})` : down}`;
}

/** 1.5(2)e-3 or 3 +- 1. A number in another form stays as it is written. */
function readNumber(source: string, style: Style): string {
  const one = (part: string) => {
    const m = /^([-+]|\\pm)?(\d*(?:[.,]\d*)?)(\(\d[\d.]*\))?(?:(?:\+-|\\pm|±)(\d*[.,]?\d+))?(?:[eEdD]([-+]?\d+))?$/.exec(part.replace(/\s+|~|\\,/g, ""));
    if (!m || !(m[2] || m[5])) return null;
    const [, sign = "", digits, close = "", error, power] = m;
    const point = (t: string) => t.replace(",", ".").replace(/^\./, "0.").replace(/\.$/, "");
    const value = `${sign === "-" ? style.minus : sign === "\\pm" ? style.pm.replaceAll("~", "") : sign}${point(digits)}${close}${error ? style.pm + point(error) : ""}`;
    if (power === undefined) return value;
    const ten = `10${style.up(power.replace("+", ""))}`;
    return digits ? `${error ? `(${value})` : value}${style.times}${ten}` : `${sign === "-" ? style.minus : ""}${ten}`;
  };
  const text = source.trim();
  if (/^\+-/.test(text.replace(/\s/g, ""))) return style.pm.replaceAll("~", "") + (one(text.replace(/\s/g, "").slice(2)) ?? source);
  const parts = text.split(/\s*(?:x|\\times)\s*/).map(one);
  return parts.every((p) => p !== null) ? parts.join(style.times) : source;
}

const NAMES = /^(SI|si|qty|unit|num|ang|SIrange|qtyrange|numrange|SIlist|qtylist|numlist)$/;
/** `unknown` gets a unit that nobody here can read, and gives what stands there instead. */
export function units(body: string, definitions: string, unknown: (source: string, math: boolean) => string): string {
  if (!/\\(?:SI|si|qty|unit|num|ang)(?:range|list)?(?![A-Za-z])/.test(body) || !/siunitx/.test(definitions)) return body;
  const own: Own = new Map();
  for (const m of definitions.matchAll(/\\(?:DeclareSIUnit|DeclareSIPrefix)\s*(?:\[[^\]]*\]\s*)?(?:\{\s*\\([A-Za-z]+)\s*\}|\\([A-Za-z]+))\s*(?=\{)/g))
    own.set(m[1] ?? m[2], groups(definitions.slice(m.index + m[0].length))[0] ?? "");
  const setup = [...definitions.matchAll(/per-mode\s*=\s*([a-z-]+)/g)].at(-1)?.[1];
  const convert = (text: string, style: Style, math: boolean) =>
    ["one", "two", "three"].reduce((t, _, i) => replaceCommands(t, NAMES, (c) => {
      const count = /range$/.test(c.name) ? (c.name === "numrange" ? 2 : 3) : /^(SI|qty|SIlist|qtylist)$/.test(c.name) ? 2 : 1;
      if (count !== i + 1) return null;
      const source = t.slice(c.from, c.to);
      const mode = /per-mode\s*=\s*([a-z-]+)/.exec(c.options.join())?.[1] ?? setup ?? "";
      const slash = /symbol|fraction/.test(mode);
      const word = (w: string) => (math ? `\\text{${w}}` : w);
      const number = (n: string) => readNumber(n, style);
      if (c.name === "ang") {
        const parts = c.args[0].split(";").map((p) => p.trim());
        const marks = math ? ["^{\\circ}", "'", "''"] : ["\\textdegree{}", "$'$", "$''$"];
        return parts.map((p, k) => (p ? number(p) + marks[k] : "")).join("");
      }
      const plain = /^num/.test(c.name);
      const unit = plain ? "" : readUnit(c.args.at(-1)!, own, slash, style);
      if (unit === null) return unknown(source, math);
      const join = (n: string) => (plain ? number(n) : `${number(n)}${/^\s*\\(degree|arcminute|arcsecond)\s*$/.test(c.args.at(-1)!) ? "" : style.gap}${unit}`);
      if (/range$/.test(c.name)) return `${join(c.args[0])}${word(" to ")}${join(c.args[1])}`;
      if (/list$/.test(c.name)) {
        const all = c.args[0].split(";").map((n) => join(n));
        return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")}${word(all.length > 2 ? ", and " : " and ")}${all.at(-1)}`;
      }
      return /^(si|unit)$/.test(c.name) ? unit : join(c.args[0]);
    }, i + 1), text);
  // Mathematics first, because a unit looks different there.
  body = body.replace(/\\begin\{(equation|align|gather|multline|eqnarray|alignat|flalign|displaymath|math)(\*?)\}[^]*?\\end\{\1\2\}|(?<!\\)\\\[[^]*?\\\]/g, (all) => convert(all, MATH, true));
  body = inlineMath(body, (m) => `$${convert(m, MATH, true)}$`, (m) => convert(m, MATH, true));
  return convert(body, TEXT, false);
}

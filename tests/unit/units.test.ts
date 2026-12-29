import { expect, test } from "vitest";
import { letters, parseBib } from "../../src/latex/project";
import { units } from "../../src/word/units";

const defs = "\\usepackage{siunitx}\\DeclareSIUnit{\\wavenumber}{\\per\\centi\\metre}\\DeclareSIUnit\\cow{cow}";
const see = (t: string, d = defs) =>
  units(t, d, (s) => `?${s}?`).replace(/\$\^\{([^}]*)\}\$/g, "^$1").replace(/\$(-|\\times|\\pm)\$/g, (_, n: string) => ({ "-": "-", "\\times": "x", "\\pm": "±" })[n]!).replace(/\\textmu\{\}/g, "µ").replace(/\\textdegree\{\}/g, "°").replace(/~/g, " ");
test.each([
  ["\\SI{919}{\\per\\centi\\metre}", "919 cm^-1"],
  ["\\SI{919}{\\wavenumber}", "919 cm^-1"],
  ["\\SI{10}{\\micro\\metre}", "10 µm"],
  ["\\SI{10}{\\mu\\metre} and \\qty{3}{\\um}", "10 µm and 3 µm"],
  ["\\unit{\\joule\\per\\mole\\per\\kelvin}", "J mol^-1 K^-1"],
  ["\\SI[per-mode=symbol]{8.3}{\\joule\\per\\mole\\per\\kelvin}", "8.3 J/(mol K)"],
  ["\\qty{9.81}{\\metre\\per\\second\\squared}", "9.81 m s^-2"],
  ["\\si{\\kilo\\gram\\per\\cubic\\metre}", "kg m^-3"],
  ["\\SI{5}{m.s^{-1}} \\SI{5}{m/s}", "5 m s^-1 5 m s^-1"],
  ["\\SI{5}{\\micro\\molar}", "5 µM"],
  ["\\num{1.5e-3}, \\num{e6}, \\num{-2}, \\num{.5}", "1.5 x 10^-3, 10^6, -2, 0.5"],
  ["\\SI{1.2(3)}{\\electronvolt}", "1.2(3) eV"],
  ["\\num{5 +- 1 e3}", "(5 ± 1) x 10^3"],
  ["\\SIrange{3700}{6600}{\\wavenumber}", "3700 cm^-1 to 6600 cm^-1"],
  ["\\SIlist{1;2;3}{\\metre}, \\numrange{1}{5}", "1 m, 2 m, and 3 m, 1 to 5"],
  ["\\ang{30} \\SI{20}{\\celsius} \\SI{5}{\\percent} \\SI{4}{\\degree}", "30° 20 °C 5 \\% 4°"],
  ["\\SI{12}{\\cow}", "12 cow"],
  ["\\SI{12}{\\strange\\metre}", "?\\SI{12}{\\strange\\metre}?"],
  ["\\SI{12}{\\micro}", "?\\SI{12}{\\micro}?"],
])("%s", (source, printed) => expect(see(source)).toBe(printed));
test("in mathematics a unit stays mathematics", () => {
  expect(see("$x=\\SI{3e2}{\\micro\\metre\\per\\second}$ \\[y=\\si{\\metre}\\]")).toBe("$x=3\\times 10^{2}\\,\\mathrm{\\mu m}\\,\\mathrm{s}^{-1}$ \\[y=\\mathrm{m}\\]");
  expect(see("\\begin{tabular}{l}a\\\\[2mm] \\SI{1}{\\metre}\\end{tabular}")).toContain("1 m");
});
test("without the package nothing changes", () => expect(see("\\num{3}", "")).toBe("\\num{3}"));
test("names keep their letters", () => {
  expect(letters("M{\\aa}nsson, \\O{}rsted, \\L ukasz, M\\\"uller, Fran\\c{c}ois, Ho\\v rava, Er{\\\"o}s, \\'{\\i}")).toBe("M{å}nsson, Ørsted, Łukasz, Müller, François, Hořava, Er{ö}s, í");
  expect(parseBib("@article{m, author={M{\\aa}nsson, E. and G{\\\"o}del, K.}, title={T}, volume=3, pages={1--9}, year=2020}")[0]).toMatchObject({ author: "Månsson, E. and Gödel, K.", more: { volume: "3", pages: "1--9" } });
});

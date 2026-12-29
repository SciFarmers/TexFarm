import { expect, test } from "vitest";
import { compare, type PdfText } from "../../src/word/compare";

const page = (...lines: string[]): PdfText[number] => lines.map((text, i) => ({ text, x: 70, y: 100 + 12 * i, w: 400, h: 10 }));
const BODY = ["Every farmer counts the cows before sunrise, because the milk", "goes to the market early. The corn grows behind the old barn and", "needs warm rain in the first weeks of summer to become tall."];
const LOST = "A second herd lives beyond the river, where nobody ever measured the weather.";

test("lost text is found with its page and its place", () => {
  const { gaps } = compare([page(...BODY), page(BODY[0], LOST, BODY[1])], BODY.join(" "))!;
  expect(gaps).toHaveLength(1);
  expect(gaps[0]).toMatchObject({ page: 2, place: { y: 112 } });
  expect(gaps[0].text).toContain("second herd lives beyond the river");
});
test("nothing is lost when only the form differs", () => {
  const known = "Every farmer counts the cows before sunrise, because the milk goes to the market early. The well-known corn of Zürich is of finest quality, with 1 warm rain in May.";
  const pdf = [page("2 A. Farmer", ...["Every farmer counts the cows before sun-", "rise, because the milk goes to the market early.", "The well-", "known corn of Zu\u0308rich is of ﬁnest quality, with warm rain in May."], "Journal of long and very well tended farming fields, 1"), page("4 A. Farmer", "Every farmer counts the cows before sunrise.", "Journal of long and very well tended farming fields, 3")];
  expect(compare(pdf, known)).toEqual({ gaps: [], captions: [], numbers: [] });
});
test("mathematics in another order is no loss", () => {
  const math = "where λout = hξ − ψMS and πg = ∑ mg with ΛS = MS so that rs = cos θab + sin θab";
  expect(compare([page(...BODY, math)], BODY.join(" "))!.gaps).toEqual([]);
});
test("a caption that Word does not have is named", () => {
  const { captions } = compare([page(...BODY, "Figure 2. Cows.", "Table S1: Corn.")], `${BODY.join(" ")} Table S1: Corn.`)!;
  expect(captions.map((c) => [c.name, c.page])).toEqual([["Figure 2", 1]]);
});
test("a PDF without readable text gives no answer", () => {
  expect(compare([page("\u0001\u0002")], BODY.join(" "))).toBeNull();
  expect(compare([page(...BODY)], "Something else.")).toBeNull();
});
test("a number that changed is found, also when all words are there", () => {
  const see = (pdf: string, word: string) => compare([page(...BODY, pdf)], `${BODY.join(" ")} ${word}`)!.numbers.map((n) => n.text.split(" in “")[0]);
  expect(see("a peak at 919 cm−1 and a gap of 10 μm", "a peak at 919 cm and a gap of 10 m")).toEqual(["919 cm-1"]);
  expect(see("a gap of 10 μm", "a gap of 10 m")).toEqual(["10 µm"]);
  expect(see("p = 0.0123 of 12,345 cows, 3 kg and 5% of 2.5 × 10−3", "p = 0.0123 of 12345 cows, 3 kg and 5 % of 2.5 × 10⁻³")).toEqual([]);
  expect(see("cells 1.50 2.33 and Rev. 16, 173 (2024)", "cells 1.50\n2.33 and Rev. 16, 173 (2024)")).toEqual([]);
  expect(see("UNG -0.000827 in (0.878, 0.927) at 2.4 × 1018 GeV, pages 503508, 40.5", "15.714000\nUNG\n−0.000827 in (0.878,0.927) at 2.4 × 10 18 GeV, pages 503–508, 40(5)")).toEqual([]);
  expect(see("December 29, 2026", "")).toEqual([]);
  expect(see("it weighs 0.0123", "it weighs 0.123")).toEqual(["0.0123"]);
});

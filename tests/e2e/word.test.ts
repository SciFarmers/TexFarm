import { expect, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Papers that are hard to convert. Each goes through the whole export.
 * `text` has to be in Word, `not` must not be, and `report` is the exact list that the user gets.
 */
const PAPERS: { name: string; engine?: string; text: string[]; not?: string[]; images: number; tables: number; report: string[]; gaps?: string[]; links?: string[] }[] = [
  {
    name: "article",
    text: ["Ann One and Bob Two", "goes on here, see https://e.org/a%20b", "Ada and Bell [2020]", "[see Ada and Bell, 2020, Cole, 2021, Dee, 2019, p. 3]", "See Figs. 1 and 2, Table 1, Eq. (1), (2)", "Figure 4: Two panels.", "Table 4: Long.", "raw \\cite{a1} $x$", "code % stays", "Note: numbers are made up.", "a A table note.", "A Extra", "D. Dee."],
    not: ["PARA", "HEADROWS", "comment"],
    images: 10,
    tables: 5,
    report: ["\\cite{nokey}", "\\ref{nolabel}", "gone", "\\mystery{kept?}"],
  },
  { name: "elsevier", text: ["with 5% more & better", "Ann Onea,* and Bob Twoa,b", "Keywords: one, two", "Farm-base and Farm-big work [1, 2]", "A plot with [3] in its caption.", "1.2 ± 0.1", "Table 1 and Fig. 1(a)."], images: 1, tables: 1, report: [] },
  { name: "biblatex", text: ["Final text [1, p. 4], Cole [2], [3]", "Figure 1: Wrapped.", "5 mm and 1000", "[1] Ada, A.; Bell, B. First & best."], not: ["SECRET", ".."], images: 2, tables: 0, report: [] },
  { name: "messy", engine: "pdflatex", text: ["Messy, very messy: α-test", "code_name", "Figure 1: Made by a macro.", "Trần Ánh", "Box: Inside a box, 100% kept.", "a_b % {c", "end. Line one", "Below the table with 5% noise.", "Table 2: Two at once"], not: ["after the end"], images: 5, tables: 3, report: [] },
  { name: "broken", engine: "pdflatex", text: ["Good start.", "Still here.", "Figure 2: Good drawing.", "Table 1: Too many cells.", "5% kept", "Last paragraph is kept."], images: 3, tables: 1, report: ["img/none.pdf", "the paragraph \"Bad math $\\frac{1}{2}}$ here.…\" is a picture", "\\undefinedthing"] },
  { name: "chapters", engine: "pdflatex", text: ["1.1 Sub", "Figure 1.1: In a chapter.", "(2.1)", "See A.1, 1.1 and (2.1).", "Hello [1, Bo(2021)].", "[Bo(2021)] B. Other."], images: 1, tables: 0, report: [] },
  { name: "twocol", text: ["Ann One1, Bob Two1,2", "Ada and Bell (2020) and (Cole, 2021; Dee, 2019); Dee, 2019; Ada and Bell (2020); (e.g., Ada and Bell, 2020).", "Table S1: Two head rows", "Significant.", "Fig. 1 and 1a. From an imported file, line one and line two.", "With (1) and (2)."], not: ["Ada, "], images: 1, tables: 1, report: [] },
  {
    // A class beside the paper, a title page of its own, names instead of numbers, and lists that Word fills.
    name: "thesis",
    text: ["Potatoes and Price", "by\nAnn One\nSupervisor: Bob Two\nA Master Thesis\nUniversity of Farming\nFaculty of Soil\nMay 2026", "Plan. Say who wrote it.\nEvery farmer counts the cows twice.", "Thanks to the cows.", "List of Abbreviations\nThese short forms come back later.\nCI\nConfidence interval\nOLS",
      "Prices moved (Dee, 2020; Cole and Bell, 2019), as Cole and Bell (2019) say; Ada et al. (2021, p. 2) agree (see Dee, 2020, ch. 3). The year is (2020), and Dee 2020 is short.", "(Eve, 2018a,b)", "All of Ada, Bell, Cole and Dee (2021). A gap here.", "Note. The numbers are invented, see Dee (2020).", "Figure 1.1: One field\nNote. Seen from the north.", "Contents\nDeclaration\nAcknowledgements\nList of Abbreviations\n1 Start\n1.1 Why\n1.1.1 Deeper\nBibliography\nList of Tables\nTable 1.1: Two farms", "Bibliography\nAda, A., Bell, B., Cole, C. and Dee, D. (2021), ‘Rain’", "https://e.org/dee"],
    not: ["[1]", "??", "LISTPARA", "HEADING"],
    images: 1,
    tables: 1,
    report: [],
    links: ["_cite_1", "_cite_1", "_cite_1", "_cite_1", "_cite_2", "_cite_2", "_cite_2", "_cite_3", "_cite_3", "_cite_3", "_cite_3", "_cite_3", "_cite_3", "_cite_4", "_cite_5", "_ref_e3asum", "_ref_f3aone", "_ref_s3awhy", "_ref_t3afarms"],
  },
  { name: "bbl", text: ["Corn grows [1], and cows eat it [1, 2].", "[1] Bean, B.: Rows of corn (2020)", "[2] Cole, C.: Cows and corn (2021)"], images: 0, tables: 0, report: [], gaps: ["“Nine careful people measured the old farm of this paper in a very cold spring”Page 1"] },
  { name: "letters", text: ["H2SO4 is an acid. Tables 1 to 3 and algorithm 1.", "Key point", "Boxed text stays.", "✓", "Table 4: Many rows", "Figure 1: From pgf."], images: 6, tables: 2, report: [] },
];

const has = (tool: string) => {
  try {
    return !!execFileSync("which", [tool], { env: { PATH: `${process.env.PATH}:/opt/homebrew/bin:/Library/TeX/texbin` } });
  } catch {
    return false;
  }
};

for (const paper of PAPERS)
  test(`Word export: ${paper.name}`, async ({ page }) => {
    const engine = paper.engine ?? "tectonic";
    test.skip(!has("pandoc") || !has(engine), `needs pandoc and ${engine}`);
    test.setTimeout(60_000);
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "texfarm-word-")));
    cpSync(`tests/word/${paper.name}`, dir, { recursive: true });
    const dest = join(dir, "out.docx");
    page.on("dialog", (d) => d.accept(dest));
    await page.addInitScript((e) => localStorage.setItem("engine", e), engine);
    await page.goto(`/?project=${encodeURIComponent(dir)}`);
    await page.locator("body[data-ready]").waitFor();
    await expect(page.locator(".pdfViewer .page canvas").first()).toBeVisible({ timeout: 40_000 });
    await page.getByRole("button", { name: "Export" }).click();
    await page.getByRole("button", { name: "Word (.docx)" }).click();
    const anyway = page.getByRole("button", { name: "Export anyway" });
    const report = page.locator("dialog", { hasText: "Please look at these" });
    const toast = page.locator(".toast", { hasText: "Saved" });
    await expect(anyway.or(report).or(toast).first()).toBeVisible({ timeout: 40_000 });
    if (await anyway.isVisible()) await anyway.click();
    await expect(report.or(toast).first()).toBeVisible({ timeout: 40_000 });
    expect((await report.isVisible()) ? await report.locator("li").allTextContents() : []).toEqual(paper.report);

    // The export compares its file with the PDF. A gap here is lost text, or a false alarm.
    expect.soft(await page.locator("dialog[open] .issue").allTextContents()).toEqual(paper.gaps ?? []);
    if (paper.gaps) {
      // A click shows the place in the PDF, and the list stays there without covering the work.
      await page.locator("dialog[open] .issue").first().click();
      await expect(page.locator("dialog[open]")).toHaveCount(0);
      await expect(page.locator(".sync-mark")).toBeVisible();
      await expect(page.locator(".report .issue")).toHaveCount(paper.gaps.length);
      await page.locator(".report").getByRole("button", { name: "OK" }).click();
      await expect(page.locator(".report")).toHaveCount(0);
    }
    const files = unzipSync(readFileSync(dest));
    const xml = new TextDecoder().decode(files["word/document.xml"]);
    const text = xml
      .split("</w:p>")
      .map((p) => [...p.matchAll(/<(?:w|m):t(?: [^>]*)?>([^<]*)</g)].map((m) => m[1]).join(""))
      .join("\n")
      .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[\u00a0\u2009\u202f]/g, " ");
    for (const t of paper.text) expect.soft(text).toContain(t);
    for (const t of paper.not ?? []) expect.soft(text).not.toContain(t);
    expect.soft(xml.match(/<w:drawing/g)?.length ?? 0).toBe(paper.images);
    expect.soft(xml.match(/<w:tbl>/g)?.length ?? 0).toBe(paper.tables);
    // Each link inside the document has its target, and each target is there once.
    const targets = [...xml.matchAll(/<w:bookmarkStart[^>]*w:name="([^"]+)"/g)].map((m) => m[1]);
    const links = [...xml.matchAll(/<w:hyperlink[^>]*w:anchor="([^"]+)"/g)].map((m) => m[1]);
    expect.soft(links.filter((l) => !targets.includes(l))).toEqual([]);
    expect.soft(new Set(targets).size).toBe(targets.length);
    expect.soft(xml).not.toMatch(/[\x01-\x08]/);
    if (paper.links) expect.soft(links.filter((l) => !l.startsWith("_Toc")).sort()).toEqual(paper.links);
    if (paper.name === "thesis") {
      const code = xml.split("</w:p>").find((p) => p.includes("return"))!;
      const style = new TextDecoder().decode(files["word/styles.xml"]).split("</w:style>").find((s) => s.includes('w:val="Source Code"'))!;
      expect.soft(code).toContain('w:val="SourceCode"');
      expect.soft(style).toContain('<w:jc w:val="left"');
    }
    expect(existsSync(join(dir, "main.pdf"))).toBe(false); // the project stays clean
    rmSync(dir, { recursive: true });
  });

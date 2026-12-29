import { expect, test as base, type Page } from "@playwright/test";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Each test works on its own copy of tests/fixture, through the real Rust backend. */
const test = base.extend<{ dir: string }>({
  dir: async ({ page }, use) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "texfarm-")));
    cpSync("tests/fixture", dir, { recursive: true });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`/?project=${encodeURIComponent(dir)}`);
    await page.locator("body[data-ready]").waitFor();
    await use(dir);
    expect(errors).toEqual([]);
    rmSync(dir, { recursive: true });
  },
});
const RESULTS = "sections/results.tex";
const read = (dir: string, f = RESULTS) => readFileSync(join(dir, f), "utf8");
async function openResults(page: Page) {
  await page.locator(".tree summary", { hasText: "sections" }).click();
  await page.locator(`.tree [title="${RESULTS}"]`).click();
  await expect(page.locator(".path")).toHaveText(RESULTS);
}
const compiled = (page: Page) => expect(page.locator(".pdfViewer .page canvas").first()).toBeVisible({ timeout: 12_000 });
const paragraph = (page: Page) => page.locator(".cm-line", { hasText: "Early potato plants" });
async function drag(page: Page, to: number) {
  const box = (await page.locator(".splitter").nth(1).boundingBox())!;
  await page.mouse.move(box.x + 2, 400);
  await page.mouse.down();
  await page.mouse.move(to, 400, { steps: 8 });
  await page.mouse.up();
}
/** Width of each visual row of the paragraph, as a share of the widest. */
const rows = (page: Page) =>
  paragraph(page).evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const boxes = [...r.getClientRects()].filter((b) => b.width >= 1).sort((a, b) => a.top + a.bottom - b.top - b.bottom);
    const lines: { mid: number; left: number; right: number }[] = [];
    for (const b of boxes) {
      // Math and citations are a little higher or lower than the words of the same row.
      const mid = (b.top + b.bottom) / 2;
      const line = lines.at(-1);
      if (!line || mid - line.mid > 11) lines.push({ mid, left: b.left, right: b.right });
      else Object.assign(line, { left: Math.min(line.left, b.left), right: Math.max(line.right, b.right) });
    }
    const w = lines.map((l) => l.right - l.left);
    return w.map((x) => x / Math.max(...w));
  });

test("a hard-wrapped paragraph fills the pane at every width, and the file stays the same", async ({ page, dir }) => {
  const before = read(dir);
  await openResults(page);
  for (const x of [620, 1000, 760]) {
    await drag(page, x);
    const r = await rows(page);
    expect(r.length).toBeGreaterThan(2);
    // Every row but the last is full. Without the flow, short leftovers appear in the middle.
    expect(Math.min(...r.slice(0, -1))).toBeGreaterThan(0.6);
  }
  await page.getByRole("button", { name: "Flow text: on" }).click();
  expect(Math.min(...(await page.locator(".cm-line").allTextContents()).map((t) => t.length))).toBe(0);
  await expect(paragraph(page)).not.toContainText("stable");
  await page.waitForTimeout(1000);
  expect(read(dir)).toBe(before);
});

test("typing in flowing text changes only that line, and Enter shows a new line", async ({ page, dir }) => {
  const before = read(dir).split("\n");
  await openResults(page);
  await paragraph(page).click({ position: { x: 60, y: 10 } });
  await page.keyboard.press("Meta+ArrowLeft");
  await page.keyboard.type("Large ");
  await expect(page.locator(".save")).toHaveText("Saved");
  const after = read(dir).split("\n");
  expect(after.filter((l, i) => l !== before[i])).toEqual(["Large " + before[2]]);
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-line", { hasText: /^Large $/ })).toBeVisible();
  await page.keyboard.press("Backspace");
  await expect(paragraph(page)).toContainText("Large Early");
});

test("wrap paragraph fills the source again", async ({ page, dir }) => {
  await openResults(page);
  await paragraph(page).click({ position: { x: 60, y: 10 } });
  await page.keyboard.press("Meta+ArrowLeft");
  await page.keyboard.type("Some words that make this line of the source much longer than before. ");
  await page.getByRole("button", { name: "Wrap" }).click();
  await expect.poll(() => read(dir)).toContain("Some words");
  await expect.poll(() => Math.max(...read(dir).split("\n").map((l) => l.length))).toBeLessThanOrEqual(100);
  expect(read(dir)).toContain("\\begin{itemize}\n\\item First point.\n\\item Second point.\n");
});

test("compiles outside the project and syncs both ways", async ({ page, dir }) => {
  await compiled(page);
  expect(existsSync(join(dir, "main.pdf"))).toBe(false);
  expect(existsSync(join(dir, "main.aux"))).toBe(false);
  await openResults(page);
  await paragraph(page).click({ position: { x: 60, y: 10 } });
  await page.getByRole("button", { name: "Show in PDF" }).click();
  await expect(page.locator(".sync-mark")).toBeAttached();

  await page.locator('.tree [title="main.tex"]').click();
  await page.locator(".textLayer span", { hasText: "Second point" }).dblclick();
  await expect(page.locator(".path")).toHaveText(RESULTS);
  await expect(page.locator(".of-file")).toContainText("Line 10");
});

test("a TeX error leads to its line", async ({ page, dir }) => {
  await compiled(page);
  const state = page.locator(".bottom .build-state");
  await expect(state).toHaveText(/^Built in \d/);
  await openResults(page);
  await page.locator(".cm-line", { hasText: "First point" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" \\nosuchmacro");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+s");
  const issue = page.locator(".error .issue", { hasText: "\\nosuchmacro" });
  await expect(issue).toBeVisible({ timeout: 12_000 });
  await page.locator('.tree [title="main.tex"]').click();
  await issue.click();
  await expect(page.locator(".path")).toHaveText(RESULTS);
  await expect(page.locator(".of-file")).toContainText("Line 9");
  await expect(state).toHaveText("1 error");
  expect(read(dir)).toContain("\\nosuchmacro");
});

test("visual mode draws commands and shows the source at the cursor", async ({ page, dir }) => {
  const before = read(dir);
  await compiled(page);
  await openResults(page);
  await page.getByRole("button", { name: "Visual" }).click();
  await page.locator(".cm-line", { hasText: "Second point" }).click();
  const p = paragraph(page);
  await expect(p).toContainText("Collins et al. 2020");
  await expect(p.locator(".cm-v-value")).toHaveText("120");
  await expect(p.locator(".cm-v-bold")).toHaveText("stable");
  await expect(p.locator(".cm-v-ref")).toHaveText("1");
  await expect(p.locator(".katex")).toBeVisible();
  await expect(p).not.toContainText("\\textbf");
  await p.locator(".cm-v-bold").click();
  await expect(p).toContainText("\\textbf{stable}");
  expect(read(dir)).toBe(before);
});

test("takes changes from disk, and asks when both sides changed", async ({ page, dir }) => {
  const file = join(dir, RESULTS);
  await openResults(page);
  writeFileSync(file, read(dir).replace("First point", "Outside point"));
  await expect(page.locator(".cm-content")).toContainText("Outside point");

  await page.locator(".cm-line", { hasText: "Second point" }).click();
  writeFileSync(file, read(dir).replace("Outside point", "Newer point"));
  await page.keyboard.type("mine");
  await expect(page.getByRole("dialog")).toContainText("changed on disk");
  expect(read(dir)).toContain("Newer point");
  expect(read(dir)).not.toContain("mine");
  await page.getByRole("button", { name: "Load the disk version" }).click();
  await expect(page.locator(".cm-content")).toContainText("Newer point");
  await expect(page.locator(".cm-content")).not.toContainText("mine");
});

test("completes citation keys by author", async ({ page, dir }) => {
  await openResults(page);
  await page.locator(".cm-line", { hasText: "Second point" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" \\citep{Coll");
  await expect(page.locator(".cm-tooltip-autocomplete li")).toContainText("collins2020");
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await expect(page.locator(".cm-content")).toContainText("\\citep{collins2020}");
  await expect.poll(() => read(dir)).toContain("\\citep{collins2020}");
});

test("the Tectonic check fixes the project and can undo it", async ({ page, dir }) => {
  const original = read(dir, "main.tex").replace("\\usepackage{graphicx}", "\\usepackage[pdftex]{graphicx}\n\\pdfminorversion=7\n\\usepackage{minted}");
  writeFileSync(join(dir, "main.tex"), original);
  await page.getByRole("button", { name: "Check", exact: true }).click();
  const box = page.getByRole("dialog");
  await expect(box).toContainText("2 to fix automatically, 1 to fix by hand");
  await box.getByRole("button", { name: "Fix all (2)" }).click();
  await expect(box).toContainText("0 to fix automatically, 1 to fix by hand");
  expect(read(dir, "main.tex")).toContain("\\usepackage{graphicx}\n\\ifdefined\\pdfminorversion\\pdfminorversion=7 \\fi\n");
  await box.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".cm-content")).toContainText("\\ifdefined");
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await box.getByRole("button", { name: "Undo the last fix" }).click();
  await expect(box).toContainText("2 to fix automatically");
  expect(read(dir, "main.tex")).toBe(original);
});

test("on import for Tectonic, the check comes first and the compile waits for it", async ({ page, dir }) => {
  await compiled(page);
  writeFileSync(join(dir, "main.tex"), read(dir, "main.tex").replace("\\usepackage{graphicx}", "\\usepackage[pdftex]{graphicx}"));
  await page.evaluate(() => localStorage.setItem("engine", "tectonic"));
  await page.reload();
  const box = page.getByRole("dialog");
  await expect(box).toContainText("1 to fix automatically");
  await expect(page.getByRole("button", { name: "Build PDF" })).toBeAttached();
  await box.getByRole("button", { name: "Fix all (1)" }).click();
  await expect(box).toContainText("Nothing in this project");
  await expect(page.getByRole("button", { name: "Build PDF" })).toBeAttached();
  await box.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "Problems" })).toBeVisible();
  await expect(page.locator(".pages")).toHaveAttribute("title", /tectonic/, { timeout: 12_000 });
  await expect(page.locator(".error")).toHaveCount(0);
});

test("the assistant pane runs a program in the project and gets context from the editor", async ({ page, dir }) => {
  await openResults(page);
  await page.getByRole("button", { name: "Assistant" }).click();
  await page.getByLabel("AI assistant", { exact: true }).waitFor();
  await page.locator(".ai select").selectOption("?");
  await page.getByLabel("Command").fill("cat > said.txt");
  await page.locator(".ai").getByRole("button", { name: "Start" }).click();
  await expect(page.locator(".ai").getByRole("button", { name: "Stop" })).toBeVisible();
  await page.locator(".cm-line", { hasText: "Second point" }).click({ clickCount: 3 });
  await page.getByRole("button", { name: "Revise selection" }).click();
  await expect(page.locator(".xterm-rows")).toContainText("lines 10 to");
  await page.keyboard.type("shorter");
  await page.keyboard.press("Enter");
  await expect.poll(() => (existsSync(join(dir, "said.txt")) ? read(dir, "said.txt") : "")).toMatch(/In sections\/results.tex, lines 10 to 1[01] \(".*Second point\."\): .*shorter/);
  await page.locator(".ai").getByRole("button", { name: "Stop" }).click();
  await expect(page.locator(".ai").getByRole("button", { name: "Start" })).toBeVisible();
});

test("a click on a citation shows the paper, and Google Scholar opens from there", async ({ page, context, dir }) => {
  await context.route("https://scholar.google.com/**", (r) => r.fulfill({ body: "ok" }));
  expect(existsSync(dir)).toBe(true);
  await openResults(page);
  const card = page.locator(".card");
  const cite = page.locator(".cm-line", { hasText: "collins2020" });
  const at = await cite.evaluate((el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode()); ) {
      const i = n.textContent!.indexOf("collins2020");
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i + 3);
      r.setEnd(n, i + 4);
      const b = r.getBoundingClientRect();
      return { x: b.x + 2, y: b.y + b.height / 2 };
    }
    throw new Error("no citation");
  });
  await page.mouse.click(at.x, at.y);
  await expect(card).toContainText("A structural variation reference");
  await expect(card).toContainText("Nature, 2020");
  const popup = page.waitForEvent("popup");
  await card.getByRole("button", { name: "Google Scholar" }).click();
  expect(new URL((await popup).url()).searchParams.get("q")).toBe("A structural variation reference Collins");
  await expect(card).toHaveCount(0);

  const direct = page.waitForEvent("popup");
  await page.keyboard.down("Meta");
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up("Meta");
  expect((await direct).url()).toContain("scholar.google.com");

  // Typing goes on in the text and closes the card.
  await page.waitForTimeout(600);
  await page.mouse.click(at.x, at.y);
  await expect(card).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(card).toHaveCount(0);

  await page.getByRole("button", { name: "Visual" }).click();
  await page.locator(".cm-line", { hasText: "Second point" }).click();
  await page.locator(".cm-v-chip", { hasText: "Collins et al. 2020" }).click();
  await expect(card).toContainText("Collins, Ryan");
  await card.getByRole("button", { name: "Edit" }).click();
  await expect(paragraph(page)).toContainText("\\cite{collins2020}");
});

test("a figure and a reference to it open in a quick view", async ({ page, dir }) => {
  await compiled(page);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==";
  writeFileSync(join(dir, "plot.png"), Buffer.from(png, "base64"));
  writeFileSync(join(dir, RESULTS), `See Figure~\\ref{fig:plot}.\n\n\\begin{figure}\n\\includegraphics[width=2cm]{plot}\n\\caption{A \\textbf{small} plot.}\n\\label{fig:plot}\n\\end{figure}\n`);
  await page.reload();
  await page.locator("body[data-ready]").waitFor();
  await compiled(page);
  await openResults(page);
  await page.getByRole("button", { name: "Visual" }).click();
  const ref = page.locator(".cm-line", { hasText: "See Figure" }).locator(".cm-v-ref");
  await expect(ref).toHaveText("1", { timeout: 12_000 }); // the number comes from the new build
  await ref.click();
  const card = page.locator(".card");
  await expect(card).toContainText("Figure 1");
  await expect(card).toContainText("A small plot.");
  await card.locator(".thumb img").click();
  await expect(page.locator("dialog.zoom img")).toBeVisible();
  await page.locator("dialog.zoom").click();
  await expect(page.locator("dialog.zoom")).toHaveCount(0);
  await page.locator(".cm-v-figure").click();
  await expect(card.locator(".thumb img")).toBeVisible();
});

test("the guide is a project that builds and exports to Word", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  const home = join(tmpdir(), "texfarm-e2e-home");
  rmSync(home, { recursive: true, force: true });
  await page.getByRole("button", { name: "Open the guide" }).click();
  await expect(page.locator(".project")).toHaveText(/^TexFarm Guide \d+\.\d+\.\d+$/);
  await expect(page.locator(".pdfViewer .page canvas").first()).toBeVisible({ timeout: 40_000 });
  await expect(page.locator("header button", { hasText: /error|warning/ })).toHaveCount(0);
  await expect(page.locator(".pdfViewer")).toContainText("How to use TexFarm");
  // A famous paper opens by its DOI and in Google Scholar. A book without a DOI has only the second way.
  await expect(page.getByRole("button", { name: "Visual", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.locator(".outline").getByText("Famous papers to look up").click();
  await page.evaluate(() => {
    const opened: string[] = ((window as any).opened = []);
    window.open = (url) => (opened.push(String(url)), null);
  });
  const card = page.locator(".card");
  for (const button of ["DOI", "Google Scholar"]) {
    await page.locator(".cm-v-chip", { hasText: "Watson & Crick 1953" }).click();
    await card.getByRole("button", { name: button }).click();
  }
  const opened: string[] = await page.evaluate(() => (window as any).opened);
  expect(opened[0]).toBe("https://doi.org/10.1038/171737a0");
  expect(new URL(opened[1]).searchParams.get("q")).toBe("Molecular Structure of Nucleic Acids: A Structure for Deoxyribose Nucleic Acid Watson");
  await page.locator(".cm-v-chip", { hasText: "Einstein 1905" }).click();
  await expect(card).toContainText("Zur Elektrodynamik bewegter Körper");
  await page.locator(".cm-v-chip", { hasText: "Darwin 1859" }).click();
  await expect(card.getByRole("button", { name: "Google Scholar" })).toBeVisible();
  await expect(card.getByRole("button", { name: "DOI" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const dest = join(home, "guide.docx");
  page.on("dialog", (d) => void d.accept(dest));
  await page.locator("header").getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: /^Word/ }).click();
  await expect(page.locator(".toast", { hasText: "Saved" })).toBeVisible({ timeout: 40_000 }); // and no list of lost parts
  expect(existsSync(dest)).toBe(true);
});

test("About says who made the app, and its links open in the browser", async ({ page }) => {
  await page.addInitScript(() => {
    const opened: string[] = ((window as any).opened = []);
    window.open = (url) => (opened.push(String(url)), null);
  });
  await page.goto("/");
  await page.locator(".start footer").getByRole("link", { name: "scifarmers.org" }).click();
  await page.getByRole("button", { name: "About TexFarm" }).click();
  await expect(page.locator(".about")).toContainText("2026 The SciFarmers Group");
  await expect(page.locator(".about")).toContainText("PolyForm Noncommercial 1.0.0");
  const box = page.locator("dialog.about");
  await expect(box).toContainText(`Version ${JSON.parse(readFileSync("package.json", "utf8")).version}`);
  await box.getByRole("link", { name: "scifarmers.org/tools/texfarm" }).click();
  expect(await page.evaluate(() => (window as any).opened)).toEqual(["https://scifarmers.org", "https://scifarmers.org/tools/texfarm/"]);
  expect(page.url()).toMatch(/localhost:5199\/$/);
  await box.getByRole("button", { name: "Close" }).click();
  await expect(box).toHaveCount(0);
});

test("the first screen lists recent projects", async ({ page, dir }) => {
  await page.goto("/");
  const start = page.locator(".start");
  await expect(start.getByRole("button", { name: "Open folder" })).toBeVisible();
  const item = start.locator(".recent");
  await expect(item).toHaveCount(1);
  await page.evaluate(() => localStorage.setItem("recents", JSON.stringify([...JSON.parse(localStorage.getItem("recents")!), { root: "/no/such/folder", at: 0 }])));
  await page.reload();
  await expect(item.nth(1)).toContainText("folder not found");
  await start.locator("li").nth(1).hover();
  await start.locator(".forget").nth(1).click();
  await expect(item).toHaveCount(1);
  await item.click();
  await expect(start).toBeHidden();
  await openResults(page);
  await page.locator(".project").click();
  await expect(item).toContainText("open now");
  await page.getByRole("button", { name: "Back to the editor" }).click();
  await expect(start).toBeHidden();
  expect(existsSync(dir)).toBe(true);
});

test("the size of the app changes with keys and buttons", async ({ page, dir }) => {
  const label = page.locator(".zoom-app button").nth(1);
  await page.keyboard.press("Meta+=");
  await page.locator(".zoom-app").getByText("A+").click();
  await expect(label).toHaveText("120%");
  await page.keyboard.press("Meta+-");
  await expect(label).toHaveText("110%");
  await page.keyboard.press("Meta+0");
  await expect(label).toHaveText("100%");
  expect(existsSync(dir)).toBe(true);
});

test("a citation in the PDF shows the paper too", async ({ page, dir }) => {
  await compiled(page);
  writeFileSync(join(dir, "main.tex"), read(dir, "main.tex").replace("\\input{numbers}", "\\input{numbers}\n\\usepackage{hyperref}"));
  await page.reload();
  await compiled(page);
  await page.locator('.annotationLayer a[href^="#cite."]').first().click({ timeout: 12_000 });
  const card = page.locator(".card");
  await expect(card).toContainText("A structural variation reference");
  await card.getByRole("button", { name: "Go to the reference list" }).click();
  await expect(card).toHaveCount(0);
});

test("Visual mode keeps the text in the middle, with a choice of alignment", async ({ page, dir }) => {
  const words = "Early potato plants cover more metres of a garden field than late tomatoes or red beans manage in most people. ";
  writeFileSync(join(dir, RESULTS), `${words.repeat(5)}\n\nSecond point.\n`);
  const before = read(dir);
  await openResults(page);
  const buttons = page.getByRole("group", { name: "Text alignment" });
  await expect(buttons).toBeHidden();
  await page.getByRole("button", { name: "Visual" }).click();
  await page.locator(".cm-line", { hasText: "Second point" }).click();
  await drag(page, 1300);
  const sides = () =>
    page.locator(".cm-content").evaluate((el) => {
      const pane = el.closest(".cm-scroller")!.getBoundingClientRect();
      const gutter = el.closest(".cm-scroller")!.querySelector(".cm-gutters")!.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      return [b.left - gutter.right, pane.right - b.right];
    });
  const [left, right] = await sides();
  expect(left).toBeGreaterThan(40);
  expect(Math.abs(left - right)).toBeLessThan(20);
  // Justified by default: every row but the last reaches the right edge. Aligned left, some do not.
  const worst = async () => {
    const all: number[] = [];
    for (const x of [700, 760, 820, 900]) {
      await drag(page, x);
      all.push(...(await rows(page)).slice(0, -1));
    }
    return Math.min(...all);
  };
  expect(await worst()).toBeGreaterThan(0.985);
  await buttons.getByRole("button", { name: "Align left" }).click();
  expect(await worst()).toBeLessThan(0.97);
  await buttons.getByRole("button", { name: "Center" }).click();
  await expect(paragraph(page)).toHaveCSS("text-align", "center");
  expect(read(dir)).toBe(before);
});

test("files open in tabs, which keep their undo history and come back after a restart", async ({ page, dir }) => {
  const names = page.locator(".tab-name");
  await expect(names).toHaveText(["main.tex"]);
  await openResults(page);
  await page.locator('.tree [title="refs.bib"]').click();
  await expect(names).toHaveText(["main.tex", "results.tex", "refs.bib"]);
  await names.nth(1).click();
  await page.locator(".cm-line", { hasText: "Second point" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Typed.");
  await page.keyboard.press("Control+Tab");
  await expect(page.locator(".path")).toHaveText("refs.bib");
  expect(read(dir)).toContain("Second point. Typed."); // changing tabs saves
  await page.keyboard.press("Control+Shift+Tab");
  await expect(page.locator(".path")).toHaveText(RESULTS);
  await page.keyboard.press("Meta+z");
  await expect(page.locator(".cm-content")).not.toContainText("Typed.");

  await page.keyboard.press("Meta+w");
  await expect(names).toHaveText(["main.tex", "refs.bib"]);
  await expect(page.locator(".path")).toHaveText("refs.bib");
  expect(read(dir)).not.toContain("Typed."); // closing saves too
  await page.reload();
  await expect(names).toHaveText(["main.tex", "refs.bib"]);
  await expect(page.locator(".tab.active")).toContainText("refs.bib");
  await page.getByRole("button", { name: "Close refs.bib" }).click();
  await page.getByRole("button", { name: "Close main.tex" }).click();
  await expect(names).toHaveCount(0);
  await expect(page.locator(".cm-content")).toHaveText("");
  await openResults(page);
  await expect(names).toHaveText(["results.tex"]);
});

test("tables, data files and PDFs open as views in tabs", async ({ page, dir }) => {
  await compiled(page);
  writeFileSync(join(dir, "tab.tex"), "\\begin{tabular}{lr}\n\\toprule\nScore & Yield \\\\\n\\midrule\n\\textbf{Leek} & 97\\% \\\\\nGardens & \\GardenCount{} \\\\\n\\bottomrule\n\\end{tabular}\n");
  writeFileSync(join(dir, "data.csv"), '# made by a script\ngene,score\n"A, B",1.5\nC,2\n');
  cpSync(join(dir, "main.tex"), join(dir, "copy.tex"));
  await page.getByRole("button", { name: "↻" }).click();
  await page.getByRole("button", { name: "Visual" }).click();
  await page.locator('.tree [title="tab.tex"]').click();
  const table = page.locator(".cm-v-table table");
  await expect(table.locator("th")).toHaveText(["Score", "Yield"]);
  await expect(table.locator("td")).toHaveText(["Leek", "97%", "Gardens", "120"]);
  await table.getByText("97%").click();
  await expect(table).toHaveCount(0);
  await page.keyboard.type("9");
  await expect.poll(() => read(dir, "tab.tex")).toContain("\\textbf{Leek} & 997\\%");

  await page.locator('.tree [title="data.csv"]').click();
  await expect(page.locator(".grid td")).toHaveText(["A, B", "1.5", "C", "2"]);
  await expect(page.locator(".preview .note")).toHaveText("2 rows, 2 columns, 1 comment line above");
  await expect(page.locator(".path")).toHaveText("data.csv");
  await expect(page.locator(".tools")).toBeHidden();
  await page.getByRole("button", { name: "Edit as text" }).click();
  await expect(page.locator(".cm-content")).toContainText('"A, B",1.5');
  await expect(page.locator(".tab-name")).toHaveText(["main.tex", "tab.tex", "data.csv"]);

  const saved = join(dir, "paper.pdf");
  page.once("dialog", (d) => void d.accept(saved));
  await page.getByRole("button", { name: "Export" }).click();
  await page.locator(".menu button", { hasText: "PDF" }).first().click();
  await expect.poll(() => existsSync(saved)).toBe(true);
  await page.getByRole("button", { name: "↻" }).click();
  await page.locator('.tree [title="paper.pdf"]').click();
  await expect(page.locator(".sheet canvas")).toHaveCount(1);
  await expect(page.locator(".tab.active")).toContainText("paper.pdf");
  await page.keyboard.press("Meta+w");
  await expect(page.locator(".preview")).toBeHidden();
  await expect(page.locator(".path")).toHaveText("data.csv");
});

test("a short file does not jump when its figure arrives", async ({ page, dir }) => {
  writeFileSync(join(dir, RESULTS), "First line.\n\n\\includegraphics{late}\n");
  writeFileSync(join(dir, "late.svg"), "");
  writeFileSync(join(dir, "late.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64"));
  await page.addStyleTag({ content: ".cm-v-figure img { height: 1200px; }" });
  await page.getByRole("button", { name: "↻" }).click();
  await page.getByRole("button", { name: "Visual" }).click();
  await openResults(page);
  await expect(page.locator(".cm-v-figure img")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await page.locator(".cm-scroller").evaluate((el) => el.scrollTop)).toBe(0);
});

test("a figure grows with the pane, to its width in the PDF", async ({ page, dir }) => {
  cpSync("docs/example/figures/yield.png", join(dir, "yield.png"));
  writeFileSync(join(dir, RESULTS), "First line.\n\n\\includegraphics[width=0.8\\textwidth]{yield}\n");
  await page.getByRole("button", { name: "↻" }).click();
  await openResults(page);
  await page.getByRole("button", { name: "Visual" }).click();
  const image = page.locator(".cm-v-figure img");
  await expect(image).toBeVisible();
  const share = () => image.evaluate((el) => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width);
  await page.waitForTimeout(400); // the change to Visual mode takes the mouse for a moment
  await drag(page, 700);
  const small = (await image.boundingBox())!.width;
  expect(await share()).toBeCloseTo(0.8, 1);
  await drag(page, 1100);
  await expect.poll(async () => (await image.boundingBox())!.width).toBeGreaterThan(small * 1.3);
  expect(await share()).toBeCloseTo(0.8, 1);
});

test("a build that downloads packages says so", async ({ page, dir }) => {
  expect(existsSync(dir)).toBe(true);
  await compiled(page);
  let end = () => {};
  const wait = new Promise<void>((r) => (end = r));
  await page.route("**/__call/compile", async (r) => (await wait, r.continue()));
  await page.route("**/__call/build_progress", (r) => r.fulfill({ json: [123, "hyperref.sty"] }));
  await page.getByRole("button", { name: "Build PDF" }).click();
  const note = page.locator(".getting");
  await expect(note).toContainText("123 files so far, now hyperref.sty");
  end();
  await expect(note).toBeHidden({ timeout: 12_000 });
});

test("a wide table scrolls by itself and does not widen the text", async ({ page, dir }) => {
  const cells = Array.from({ length: 14 }, (_, i) => `Column${i}name`).join(" & ");
  writeFileSync(join(dir, RESULTS), `${"Early potato plants cover many metres. ".repeat(12)}\n\n\\begin{tabular}{${"l".repeat(14)}}\n${cells} \\\\\n\\end{tabular}\n`);
  await openResults(page);
  await page.getByRole("button", { name: "Visual" }).click();
  await expect(page.locator(".cm-v-table table")).toBeVisible();
  const size = await page.locator(".cm-scroller").evaluate((el) => {
    const box = el.querySelector(".cm-v-table")!;
    return { text: el.scrollWidth - el.clientWidth, table: box.scrollWidth - box.clientWidth };
  });
  expect(size.text).toBeLessThanOrEqual(1);
  expect(size.table).toBeGreaterThan(100);
});

test("the top bar stays in one line on every screen", async ({ page, dir }) => {
  await expect(page.locator(".pdfViewer .page canvas").first()).toBeVisible();
  const bar = page.locator("header.top");
  // Fonts of other systems are wider. The errors of a build and a long name need room too.
  for (const spacing of ["0", "0.6px"]) {
    await page.addStyleTag({ content: `.top { letter-spacing: ${spacing}; }` });
    for (const width of [1920, 1536, 1440, 1366, 1280, 1138, 1024, 900, 720]) {
      await page.setViewportSize({ width, height: 700 });
      await expect.poll(() => bar.evaluate((b) => b.scrollWidth - b.clientWidth), { message: `${width} ${spacing}` }).toBeLessThanOrEqual(0);
      const box = (await bar.boundingBox())!;
      expect(box.height, `${width}`).toBeLessThan(60);
      for (const name of ["Build PDF", "Export", "Visual"]) {
        const b = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
        expect(b.x + b.width, `${name} at ${width}`).toBeLessThanOrEqual(width);
      }
    }
  }
});

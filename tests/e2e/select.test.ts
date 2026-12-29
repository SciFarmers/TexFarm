import { expect, test } from "@playwright/test";
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Visual mode, with a long paper and one paragraph full of commands. */
test.beforeEach(async ({ page }, info) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "texfarm-select-")));
  info.annotations.push({ type: "dir", description: dir });
  cpSync("tests/fixture", dir, { recursive: true });
  const busy = "Rows of beans \\cite{collins2020} grow beside \\textbf{old potatoes} and Table~\\ref{tab:x} lists $p < 0.05$ for them. ".repeat(6);
  writeFileSync(join(dir, "sections/results.tex"), `${busy}\n\n`.repeat(150));
  await page.goto(`/?project=${encodeURIComponent(dir)}`);
  await page.locator("body[data-ready]").waitFor();
  await page.locator(".tree summary", { hasText: "sections" }).click();
  await page.locator('.tree [title="sections/results.tex"]').click();
  await page.getByRole("button", { name: "Visual", exact: true }).click();
  await page.locator(".cm-visual .cm-line .cm-v-math").first().waitFor();
  // The end of the build changes the buttons above, which can move the text. The places are measured after that.
  await expect(page.getByRole("button", { name: "Build PDF" })).toBeVisible({ timeout: 12_000 });
  await expect(page.locator(".pdfViewer .page canvas").first()).toBeVisible({ timeout: 12_000 });
  await page.waitForTimeout(400);
});
test.afterEach(({}, info) => rmSync(info.annotations.find((a) => a.type === "dir")!.description!, { recursive: true }));

test("the text stands still while the mouse selects it", async ({ page }) => {
  const line = page.locator(".cm-line").first();
  const box = (await line.boundingBox())!;
  const shown = () => line.innerText();
  const before = await shown();
  await page.mouse.move(box.x + 60, box.y + 12);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(box.x + 60 + i * 25, box.y + 12 + i * 5);
    expect(await shown()).toBe(before);
  }
  await page.mouse.up();
  await page.waitForTimeout(100);
  expect(await shown()).toBe(before);
  // The picture shows the selection over the citation and the line of the cursor, and the text through it.
  await page.mouse.move(5, 5);
  const area = { x: box.x + 5, y: box.y + 32, width: 280, height: 20 }; // the second row, which is selected
  const colours = await page.evaluate(async (png) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d")!;
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, img.width, img.height).data;
    let [blue, dark, all] = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) {
      all++;
      if (d[i + 2] - d[i] > 30) blue++;
      if (d[i] + d[i + 1] + d[i + 2] < 300) dark++;
    }
    return { blue: blue / all, dark: dark / all };
  }, (await page.screenshot({ clip: area })).toString("base64"));
  expect(colours.blue).toBeGreaterThan(0.6);
  expect(colours.dark).toBeGreaterThan(0.02);
  // A click without a drag still shows the source.
  await line.locator(".cm-v-math").first().click();
  await expect(line).toContainText("$p < 0.05$");
});

test("selecting with the keyboard takes a drawn command in one step", async ({ page }) => {
  const line = page.locator(".cm-line").first();
  const box = (await line.boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + 12);
  await page.keyboard.press("Meta+ArrowUp");
  const before = await line.innerText();
  for (let i = 0; i < 16; i++) await page.keyboard.press("Shift+ArrowRight");
  expect(await line.innerText()).toBe(before);
  const picked = await page.evaluate(() => {
    const data = new DataTransfer();
    document.querySelector(".cm-content")!.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData("text/plain");
  });
  expect(picked).toBe("Rows of beans \\cite{collins2020} ");
});

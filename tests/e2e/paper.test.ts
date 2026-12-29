import { expect, test } from "@playwright/test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a new paper builds at once and gives a Word file with nothing to check", async ({ page }) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "texfarm-paper-")));
  const folder = join(home, "My paper");
  const answers = [folder, join(home, "out.docx"), folder];
  page.on("dialog", (d) => void d.accept(answers.shift()));
  await page.goto("/");
  await page.getByRole("button", { name: /^New paper/ }).click();
  await expect(page.getByText(/^Built in/)).toBeVisible({ timeout: 20_000 });
  expect(existsSync(join(folder, "main.tex"))).toBe(true);
  await page.getByRole("button", { name: "Export" }).click();
  await page.getByRole("button", { name: "Word (.docx)" }).click();
  await expect.poll(() => existsSync(join(home, "out.docx")), { timeout: 20_000 }).toBe(true);
  await expect(page.locator("dialog[open]")).toHaveCount(0); // no list of places to look at
  // The same name again: nothing is written over.
  await page.getByTitle("Recent projects").click();
  await page.getByRole("button", { name: /^New paper/ }).click();
  await expect(page.getByText(/already something with this name/)).toBeVisible();
  rmSync(home, { recursive: true });
});

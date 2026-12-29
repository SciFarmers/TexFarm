import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test as base, type Page } from "@playwright/test";

/** The answers of the website and of the plugin. The real update is tested with a packaged app. */
class Updates {
  calls: string[] = [];
  constructor(private page: Page, readonly dir: string) {}
  async start(answer: string | null | Error, download?: string) {
    await this.page.route("**/__call/check_update", (r) => (answer instanceof Error ? r.fulfill({ status: 500, body: answer.message }) : r.fulfill({ json: answer })));
    await this.page.route("**/__call/{download_update,install_update,restart_app}", (r) => {
      const name = r.request().url().split("/").at(-1)!;
      this.calls.push(name);
      return download && name === "download_update" ? r.fulfill({ status: 500, body: download }) : r.fulfill({ json: null });
    });
    await this.page.goto(`/?project=${encodeURIComponent(this.dir)}`);
    await this.page.locator("body[data-ready]").waitFor();
    await expect(this.page.locator(".cm-content")).toContainText("documentclass");
  }
  panel = () => this.page.getByRole("complementary", { name: "New version" });
}
const test = base.extend<{ app: Updates }>({
  app: async ({ page }, use) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "texfarm-update-")));
    cpSync("tests/fixture", dir, { recursive: true });
    await use(new Updates(page, dir));
    rmSync(dir, { recursive: true, force: true });
  },
});

test("an update saves the open file, installs and restarts", async ({ page, app }) => {
  await app.start("9.9.9");
  await expect(app.panel()).toContainText("TexFarm 9.9.9 is here");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Meta+ArrowUp");
  await page.keyboard.type("% typed before the update\n");
  await app.panel().getByRole("button", { name: "Update and restart" }).click();
  await expect.poll(() => app.calls).toEqual(["download_update", "install_update", "restart_app"]);
  expect(readFileSync(join(app.dir, "main.tex"), "utf8")).toContain("typed before the update");
});
test("Later hides the offer and installs nothing", async ({ page, app }) => {
  await app.start("9.9.9");
  await app.panel().getByRole("button", { name: "Later" }).click();
  await expect(app.panel()).toBeHidden();
  // The button at the bottom keeps the news, and brings the offer back.
  await page.getByRole("button", { name: "Update to TexFarm 9.9.9" }).click();
  await expect(app.panel()).toBeVisible();
  expect(app.calls).toEqual([]);
});
test("a failed update keeps the app running and points to the page", async ({ app }) => {
  await app.start("9.9.9", "the signature is wrong");
  await app.panel().getByRole("button", { name: "Update and restart" }).click();
  await expect(app.panel()).toContainText("The update did not work");
  await expect(app.panel().getByRole("button", { name: "Open the page" })).toBeEnabled();
  expect(app.calls).toEqual(["download_update"]);
});
for (const [name, answer] of [["the newest version", null], ["no network", new Error("offline")]] as const)
  test(`${name} shows nothing at the start`, async ({ page, app }) => {
    await app.start(answer);
    await page.waitForTimeout(400);
    await expect(page.locator(".update")).toHaveCount(0);
    await expect(page.locator(".toast")).toHaveCount(0);
  });
test("the button beside the version looks for an update", async ({ page, app }) => {
  await app.start(null);
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator(".toast")).toContainText("You have the newest version");
});

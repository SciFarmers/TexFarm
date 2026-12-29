import { expect, test as base, type Page } from "@playwright/test";
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Tool = "tectonic" | "pandoc" | "biber";
/** A computer whose programs and network the test controls. The rest of the backend is the real one. */
class Computer {
  has: Record<string, boolean> = { latexmk: false, tectonic: false, pandoc: false, biber: false };
  /** What each download does: take some time and work, or fail with a message. */
  net: Record<Tool, { ms: number; error?: string }> = { tectonic: { ms: 1200 }, pandoc: { ms: 1200 }, biber: { ms: 1200 } };
  /** The paper cannot be built without Biber. */
  biberPaper = false;
  asked: string[] = [];
  built = 0;
  constructor(private page: Page, readonly dir: string) {}
  async start() {
    const { page } = this;
    await page.route("**/__call/tool_status", (r) => r.fulfill({ json: this.has }));
    await page.route("**/__call/tool_progress", (r) => r.fulfill({ json: 11_000_000 }));
    await page.route("**/__call/install_tool", async (r) => {
      const tool: Tool = r.request().postDataJSON().tool;
      this.asked.push(tool);
      const { ms, error } = this.net[tool];
      await new Promise((ok) => setTimeout(ok, ms));
      if (error) return r.fulfill({ status: 500, body: error });
      this.has[tool] = true;
      await r.fulfill({ json: null });
    });
    // The build uses the TeX of the real computer, so the tests do not depend on Tectonic.
    await page.route("**/__call/compile", async (r) => {
      this.built++;
      expect(this.has.latexmk || this.has.tectonic).toBe(true); // never before there is an engine
      const built = await r.fetch({ postData: JSON.stringify({ ...r.request().postDataJSON(), engine: "pdflatex" }) });
      await r.fulfill({ json: { ...(await built.json()), needs: this.biberPaper && !this.has.biber ? "biber" : null } });
    });
    await page.goto(`/?project=${encodeURIComponent(this.dir)}`);
    await page.locator("body[data-ready]").waitFor();
  }
  row = (name: string) => this.page.locator(".setup-row", { hasText: name });
}
const test = base.extend<{ mac: Computer }>({
  mac: async ({ page }, use) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "texfarm-setup-")));
    cpSync("tests/fixture", dir, { recursive: true });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await use(new Computer(page, dir));
    expect(errors).toEqual([]);
    rmSync(dir, { recursive: true });
  },
});
const pdf = (page: Page) => page.locator(".pdfViewer .page canvas").first();

test("both programs come by themselves, and nobody has to wait", async ({ page, mac }) => {
  await mac.start();
  await expect(mac.row("Tectonic")).toContainText("11 of 22 MB");
  await expect(mac.row("Pandoc")).toContainText("11 of 47 MB");
  await expect(page.locator("dialog[open]")).toHaveCount(0); // no question
  await page.locator(".cm-content").click();
  await page.keyboard.type("typed while it loads ");
  await expect(page.locator(".cm-content")).toContainText("typed while it loads");
  expect(mac.built).toBe(0);
  await expect(pdf(page)).toBeVisible({ timeout: 12_000 }); // the build went on by itself
  await expect(page.locator(".setup")).toBeHidden({ timeout: 6000 });
  expect(mac.asked.sort()).toEqual(["pandoc", "tectonic"]);
});
test("a computer that has everything shows nothing", async ({ page, mac }) => {
  mac.has = { latexmk: true, tectonic: true, pandoc: true };
  await mac.start();
  await expect(pdf(page)).toBeVisible({ timeout: 12_000 });
  await expect(page.locator(".setup")).toHaveCount(0);
  expect(mac.asked).toEqual([]);
});
test("a computer with MacTeX builds at once, while the downloads run", async ({ page, mac }) => {
  mac.has.latexmk = true;
  mac.net.tectonic.ms = mac.net.pandoc.ms = 9000;
  await mac.start();
  await expect(pdf(page)).toBeVisible({ timeout: 8000 });
  await expect(mac.row("Tectonic")).toContainText("of 22 MB");
});
test("without a network the app still edits and saves, and Try again finishes the job", async ({ page, mac }) => {
  mac.net.tectonic = mac.net.pandoc = { ms: 50, error: "curl: (6) Could not resolve host" };
  await mac.start();
  await expect(mac.row("Tectonic")).toContainText("Check your internet connection");
  await expect(mac.row("Pandoc")).toContainText("Check your internet connection");
  await expect(page.getByRole("button", { name: "Build PDF" })).toBeEnabled();
  await page.locator(".cm-content").click();
  await page.keyboard.type("offline ");
  await expect(page.locator(".cm-content")).toContainText("offline");
  mac.net.tectonic = mac.net.pandoc = { ms: 100 };
  await mac.row("Tectonic").getByRole("button", { name: "Try again" }).click();
  await mac.row("Pandoc").getByRole("button", { name: "Try again" }).click();
  await expect(mac.row("Pandoc")).toContainText("Ready");
  await page.getByRole("button", { name: "Build PDF" }).click();
  await expect(pdf(page)).toBeVisible({ timeout: 12_000 });
});
test("the downloads start again when the network comes back", async ({ page, mac }) => {
  mac.net.pandoc = { ms: 50, error: "timeout" };
  await mac.start();
  await expect(mac.row("Pandoc")).toContainText("The download failed");
  mac.net.pandoc = { ms: 100 };
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(mac.row("Pandoc")).toContainText("Ready");
});
test("a damaged download says so", async ({ mac }) => {
  mac.net.tectonic = { ms: 50, error: "The Tectonic download does not match its checksum, so it was deleted." };
  await mac.start();
  await expect(mac.row("Tectonic")).toContainText("damaged on its way");
});
test("Export to Word waits for Pandoc and then goes on", async ({ page, mac }) => {
  mac.has = { latexmk: true, tectonic: true, pandoc: false };
  mac.net.pandoc.ms = 5000;
  const dest = join(mac.dir, "out.docx");
  page.on("dialog", (d) => d.accept(dest));
  await mac.start();
  await expect(pdf(page)).toBeVisible({ timeout: 8000 });
  await page.getByRole("button", { name: "Export" }).click();
  await page.getByRole("button", { name: "Word (.docx)" }).click();
  await expect(page.getByRole("button", { name: "Waiting…" })).toBeVisible();
  expect(existsSync(dest)).toBe(false);
  await expect.poll(() => existsSync(dest), { timeout: 12_000 }).toBe(true);
  await expect(page.locator(".toast")).toContainText("Saved");
  expect(mac.asked).toEqual(["pandoc"]); // it joined the download that was running
});
test("Biber comes only for a paper that needs it, and the build goes on by itself", async ({ page, mac }) => {
  mac.has = { latexmk: true, tectonic: true, pandoc: true, biber: false };
  mac.biberPaper = true;
  await mac.start();
  await expect(mac.row("Biber")).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.getByText(/^Built in/)).toBeVisible({ timeout: 12_000 });
  expect([mac.asked, mac.built]).toEqual([["biber"], 2]);
});
test("without a network the paper still shows, and the panel offers Biber again", async ({ page, mac }) => {
  mac.has = { latexmk: true, tectonic: true, pandoc: true, biber: false };
  mac.biberPaper = true;
  mac.net.biber = { ms: 100, error: "curl: no network" };
  await mac.start();
  await expect(mac.row("Biber")).toContainText("The download failed");
  await expect(pdf(page)).toBeVisible({ timeout: 12_000 });
  await expect(mac.row("Biber").getByRole("button", { name: "Try again" })).toBeVisible();
});

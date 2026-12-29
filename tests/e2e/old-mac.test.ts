import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// The app promises macOS 13, and the WebKit of the tests is newer. This takes away what an older one does not have.
const forget = (macOS: number) => `(() => {
  const drop = (o, ...names) => { if (o) for (const n of names) delete o[n]; };
  globalThis.imitated = ${macOS};
  // Since macOS 26
  drop(globalThis, "requestIdleCallback", "cancelIdleCallback");
  drop(Math, "sumPrecise");
  drop(Map.prototype, "getOrInsert", "getOrInsertComputed");
  drop(WeakMap.prototype, "getOrInsert", "getOrInsertComputed");
  if (${macOS} >= 15) return;
  drop(Promise, "withResolvers", "try"); drop(URL, "parse", "canParse"); drop(RegExp, "escape"); drop(AbortSignal, "any"); drop(Array, "fromAsync");
  drop(Object, "groupBy"); drop(Map, "groupBy"); drop(globalThis, "Iterator"); drop(globalThis.Document?.prototype, "startViewTransition");
  drop(Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())), "map", "filter", "take", "drop", "flatMap", "reduce", "toArray", "forEach", "some", "every", "find");
  drop(Uint8Array, "fromBase64", "fromHex"); drop(Uint8Array.prototype, "toBase64", "toHex", "setFromBase64", "setFromHex");
  drop(globalThis.Document?.prototype, "caretPositionFromPoint"); drop(globalThis, "Float16Array"); drop(globalThis.CSS, "highlights"); drop(globalThis.Element?.prototype, "checkVisibility", "togglePopover", "showPopover");
  drop(Set.prototype, "union", "intersection", "difference", "symmetricDifference", "isSubsetOf", "isSupersetOf", "isDisjointFrom");
  drop(ArrayBuffer.prototype, "transfer", "transferToFixedLength");
})();`;

for (const macOS of [13, 15]) test(`the app opens, builds and shows a paper on macOS ${macOS}`, async ({ page }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "texfarm-old-")));
  cpSync("docs/example", root, { recursive: true });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // PDF.js only warns when it leaves out a part of a page.
  page.on("console", (m) => /error|warning/.test(m.type()) && !m.text().startsWith("Failed to load resource") && errors.push(m.text()));
  await page.addInitScript(forget(macOS));
  // The init script does not run in the PDF worker. There, old-mac.ts is the first module, so the functions go right before it.
  await page.route(/old-mac/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: forget(macOS) + (await response.text()) });
  });
  // RELEASED=1 takes the page of `npm run build` in place of the source. The backend stays the same.
  if (process.env.RELEASED)
    await page.route(/^http:\/\/localhost:5199\/(?!__)/, (route) => {
      const path = new URL(route.request().url()).pathname;
      const file = `dist${path === "/" ? "/index.html" : path}`;
      if (!existsSync(file)) return route.fulfill({ status: 404 });
      if (path.includes("pdf-worker")) return route.fulfill({ contentType: "text/javascript", body: forget(macOS) + readFileSync(file, "utf8") });
      return route.fulfill({ path: file });
    });
  try {
    await page.goto(`/?project=${encodeURIComponent(root)}`);
    await page.locator("body[data-ready]").waitFor();
    await expect(page.locator('.tree [title="main.tex"]')).toBeVisible();
    await expect(page.locator(".pdfViewer .page canvas").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".pdfViewer .textLayer").first()).toContainText("Crop rotation");
    await page.locator(".tree summary", { hasText: "sections" }).click();
    await page.locator('.tree [title="sections/results.tex"]').click();
    await page.getByRole("button", { name: "Visual" }).click();
    await expect(page.locator(".cm-content .katex").first()).toBeVisible();
    await page.getByRole("button", { name: "Export" }).click();
    await expect(page.locator(".menu")).toBeVisible();
    expect(await page.workers()[0].evaluate(() => (globalThis as any).imitated)).toBe(macOS); // the worker was an old one too
    expect(errors).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a start that fails says so", async ({ page }) => {
  test.skip(!!process.env.RELEASED, "the released page has no main.ts to break");
  await page.route(/src\/main\.ts/, (r) => r.fulfill({ contentType: "text/javascript", body: 'throw new Error("no such function")' }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "TexFarm could not start" })).toBeVisible();
  await expect(page.locator(".broken pre")).toContainText("no such function");
});

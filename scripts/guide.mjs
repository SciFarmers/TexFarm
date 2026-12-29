// Writes docs/guide.md and its pictures: opens the app with docs/example, marks the parts in red and takes a picture.
// Run `npm run guide` after a change of the interface. It stops when a part that the text names is gone.
import { webkit } from "@playwright/test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";

const work = realpathSync(mkdtempSync(join(tmpdir(), "texfarm-guide-")));
process.env.TEXFARM_CACHE = join(work, "cache");
const project = join(work, "harvest");
cpSync("docs/example", project, { recursive: true });
mkdirSync("docs/images", { recursive: true });

/** The same guide as a LaTeX project. It is part of the app, and its PDF is the manual. */
const TEX = "src-tauri/guide";
const tex = (text) =>
  text
    .split(/(`[^`]+`|\*\*[^*]+\*\*)/)
    .map((part) => {
      const plain = part.replace(/^(`|\*\*)|(`|\*\*)$/g, "").replace(/[&%#_$]/g, "\\$&").replace(/⇧⌘/g, "Shift+⌘").replace(/⌘-/g, "\\cmdkey{}-").replace(/⌘/g, "\\cmdkey{}+").replace(/“/g, "``").replace(/”/g, "''");
      return part[0] === "`" ? `\\texttt{${plain}}` : part.startsWith("**") ? `\\textbf{${plain}}` : plain;
    })
    .join("");
const texPage = (p) => `\\section{${p.title}}

${p.text ? `${tex(p.text)}\n\n` : ""}\\begin{figure}[H]
\\centering
\\includegraphics[width=0.75\\textwidth]{figures/${p.file}.jpg}
\\caption{${p.title}.}\\label{fig:${p.file}}
\\end{figure}

\\begin{enumerate}
${p.marks.map(([, t]) => `\\item ${tex(t)}`).join("\n")}
\\end{enumerate}
`;

const button = (name) => (p) => p.getByRole("button", { name, exact: true });
const css = (selector, hasText) => (p) => p.locator(selector, hasText ? { hasText } : {}).first();
const openResults = async (p) => {
  await p.locator(".tree summary", { hasText: "sections" }).click();
  await p.locator('.tree [title="sections/results.tex"]').click();
  await p.locator(".pdfViewer .page canvas").first().waitFor();
};
const rich = async (p) => {
  await openResults(p);
  await button("Visual")(p).click();
  await p.locator(".cm-content img:not(.cm-widgetBuffer), .cm-content canvas").first().waitFor();
};

/** Each page has a picture. `marks` are the red frames: the part of the app, and what the guide says about it. */
const PAGES = [
  {
    file: "install-windows",
    title: "Install on Windows",
    text: "The first time, Windows says **Windows protected your PC**. This is not a bug. Windows shows it for new apps without a paid certificate, and we do not have one.",
    drawing: "scripts/guide-install-windows.html",
    marks: [
      [css("#file"), "Open the installer. It needs no administrator rights."],
      [css("#more"), "Click **More info**."],
      [css("#run"), "Click **Run anyway**. If the button is not there, **Smart App Control** is on, and it blocks every app of this kind."],
    ],
  },
  {
    file: "install",
    title: "Install on a Mac",
    text: "Open the `.dmg` and drag **TexFarm** to Applications. The first time, macOS says **“TexFarm” Not Opened**. This is not a bug. Apple shows it for every app without a paid Apple certificate, and we do not have one. You do this only once:",
    drawing: "scripts/guide-install.html",
    marks: [
      [css("#done"), "Click **Done**. Do not click Move to Trash."],
      [css("#privacy"), "Open **System Settings**, then **Privacy & Security**."],
      [css("#anyway"), "Scroll down to **Security**, and click **Open Anyway** beside TexFarm."],
      [css("#last"), "Click **Open Anyway** once more, and enter your password."],
    ],
  },
  {
    file: "start",
    title: "Start",
    text: "Open the app. The first time, it gets two free programs by itself: Tectonic for the PDF and Pandoc for Word.",
    start: true,
    marks: [
      [css(".start .primary"), "**Open folder.** Pick the folder that holds your `.tex` files."],
      [(p) => p.locator(".start").getByRole("button", { name: /^New paper/ }), "**New paper.** Start with a small paper that builds fast and gives a clean Word file."],
      [(p) => p.locator(".start").getByRole("button", { name: "Open the guide" }), "**Open the guide.** This guide is also a LaTeX project in the app. Change it, build it and export it to try everything."],
      [css(".start ul"), "**Recent projects.** Next time, one click takes you back."],
      [css(".setup"), "**First start only.** The downloads run here (about 70 MB). You can already open a paper."],
    ],
  },
  {
    file: "write",
    title: "Write and build",
    text: "**The first build can take a few minutes.** Tectonic gets the LaTeX packages that your paper uses, and the app shows which one. This needs a network. The next builds take seconds, also without a network.",
    run: rich,
    marks: [
      [css(".tree"), "**Files** of your project. Text, images, PDFs and tables open in tabs."],
      [css(".switch[aria-label='Editor mode']"), "**Source or Visual.** Visual shows headings, figures, tables and math as they look."],
      [css(".tools"), "**Format.** Headings, bold, math, citations, search and text alignment."],
      [button("Build PDF"), "**Build PDF**, or press ⌘S. The app saves by itself."],
      [css(".pdfViewer .page"), "**The PDF.** Double-click a place in it to jump to its source."],
    ],
  },
  {
    file: "cite",
    title: "Look up a paper",
    text: "Every citation leads to its paper, by DOI or through Google Scholar. The guide in the app has classics to try it with: Watson and Crick, Shannon, Turing, Einstein and Darwin.",
    project: TEX,
    run: async (p) => {
      await p.locator(".pdfViewer .page canvas").first().waitFor();
      await button("Visual")(p).click();
      await p.locator(".outline").getByText("Famous papers to look up").click();
      await p.locator(".cm-content").getByText("Watson & Crick 1953").click();
      await p.locator(".card").waitFor();
    },
    marks: [
      [(p) => p.locator(".cm-content").getByText("Watson & Crick 1953"), "**Click a citation.** It also works in the PDF, and with figures and references."],
      [(p) => p.locator(".card").getByRole("button", { name: "Google Scholar" }), "**Google Scholar** searches for the title and the first author. ⌘-click a citation goes there at once."],
      [(p) => p.locator(".card").getByRole("button", { name: "DOI" }), "**DOI** opens the paper at its publisher. The button is there when the `.bib` file has a DOI."],
      [(p) => p.locator(".card").getByRole("button", { name: "Show in .bib" }), "**Show in .bib** goes to the entry."],
    ],
  },
  {
    file: "export",
    title: "Export",
    run: async (p) => {
      await rich(p);
      await button("Export")(p).click();
    },
    marks: [
      [button("Export"), "**Export** is in the top bar."],
      [css(".menu"), "**PDF or Word.** The Word file has the numbers, tables, figures and references of the PDF. If a part does not fit into Word, the app tells you which one. With a list of contents, Word asks once to update the fields. Click **Yes**, and it adds the page numbers."],
    ],
  },
  {
    file: "errors",
    title: "Find an error",
    run: async (p) => {
      await openResults(p);
      await p.locator(".cm-line", { hasText: "A rotated field needs" }).click();
      await p.keyboard.press("Home");
      await p.keyboard.type("\\oops ");
      await button("Build PDF")(p).click();
      await p.locator(".log, .issues, .issue").first().waitFor();
      await p.getByText("Undefined control sequence").first().waitFor();
    },
    marks: [
      [(p) => p.locator("header button", { hasText: "error" }), "**The number of errors** in the last build. Click to show or hide the list."],
      [(p) => p.getByText("Undefined control sequence").first().locator("xpath=ancestor::button[1]"), "**One error.** Click it to go to its line."],
      [button("Check"), "**Check** finds source that Tectonic cannot build, and fixes the simple cases."],
    ],
  },
  {
    file: "assistant",
    title: "AI assistant",
    run: async (p) => {
      await openResults(p);
      await button("AI assistant")(p).click();
      await p.locator(".ai").waitFor();
      await p.waitForTimeout(500);
    },
    marks: [
      [button("AI assistant"), "**Show or hide it**, or press ⌘K."],
      [css(".ai select"), "**Choose the program** that you use, such as Claude Code. Install it and sign in to it first."],
      [(p) => p.locator(".ai").getByRole("button", { name: "Start", exact: true }), "**Start** runs it in the folder of your paper."],
      [(p) => p.locator(".ai").getByRole("button", { name: "Revise selection" }), "**Revise selection** sends it the place of the text that you selected. You see the request before it goes out."],
    ],
  },
];

const server = await createServer({ server: { port: 5299, strictPort: true }, logLevel: "error" });
await server.listen();
const browser = await webkit.launch();
const shoot = async (page) => {
  const context = await browser.newContext({ viewport: page.drawing ? { width: 1180, height: 440 } : { width: 1360, height: 820 }, deviceScaleFactor: 1.5 });
  const p = await context.newPage();
  p.setDefaultTimeout(20_000);
  if (page.start) {
    // A new computer, with projects that do not show the name of anybody.
    await p.route("**/__call/tool_status", (r) => r.fulfill({ json: { latexmk: false, tectonic: false, pandoc: false } }));
    await p.route("**/__call/tool_progress", (r) => r.fulfill({ json: r.request().postDataJSON().tool === "pandoc" ? 19e6 : 14e6 }));
    await p.route("**/__call/install_tool", () => {});
    await p.route("**/__call/stat_files", (r) => r.fulfill({ json: true }));
    await p.addInitScript(() => {
      const hour = 3_600_000;
      localStorage.setItem("recents", JSON.stringify([["harvest", 1], ["soil-review", 26], ["thesis", 170]].map(([n, h]) => ({ root: `/Users/me/papers/${n}`, at: Date.now() - h * hour }))));
    });
  }
  if (page.drawing) await p.setContent(readFileSync(page.drawing, "utf8"));
  else {
    const root = join(work, page.file, page.project ? "TexFarm Guide" : "harvest");
    cpSync(page.project ?? project, root, { recursive: true });
    await p.goto(`http://localhost:5299/${page.start ? "" : `?project=${encodeURIComponent(root)}`}`);
    await p.locator("body[data-ready]").waitFor();
  }
  await page.run?.(p);
  await p.waitForTimeout(1200); // pictures and movements
  const boxes = [];
  for (const [part, text] of page.marks) {
    const box = await part(p).boundingBox();
    if (!box) throw new Error(`${page.file}: nothing to mark for "${text}"`);
    boxes.push(box);
  }
  await p.evaluate((list) => {
    list.forEach(({ x, y, width, height }, i) => {
      const [l, t] = [Math.max(3, x - 3), Math.max(3, y - 3)];
      const [r, b] = [Math.min(innerWidth - 3, x + width + 3), Math.min(innerHeight - 3, y + height + 3)];
      const frame = document.createElement("div");
      frame.style.cssText = `position:fixed;z-index:9999;pointer-events:none;box-sizing:border-box;left:${l}px;top:${t}px;width:${r - l}px;height:${b - t}px;border:3px solid #e31f26;border-radius:8px`;
      const number = document.createElement("div");
      number.textContent = i + 1;
      // The number sits on the lower right corner, where it hides the least.
      number.style.cssText = `position:fixed;z-index:10000;left:${Math.min(innerWidth - 30, r - 15)}px;top:${Math.min(innerHeight - 30, b - 13)}px;width:27px;height:27px;border-radius:50%;background:#e31f26;color:#fff;font:700 15px/27px system-ui;text-align:center;box-shadow:0 0 0 2px #fff`;
      (document.querySelector("dialog[open]") ?? document.body).append(frame, number);
    });
  }, boxes);
  await p.screenshot({ path: `docs/images/${page.file}.png` });
  if (!page.drawing) await p.screenshot({ path: `${TEX}/figures/${page.file}.jpg`, type: "jpeg", quality: 65 });
  await context.close();
};
try {
  const done = await Promise.allSettled(PAGES.map(shoot));
  const failed = done.filter((d) => d.status === "rejected");
  if (failed.length) throw new Error(failed.map((f) => f.reason.message).join("\n\n"));
  const body = PAGES.map((p) => [`## ${p.title}`, p.text, `![${p.title}](images/${p.file}.png)`, p.marks.map(([, t], i) => `${i + 1}. ${t}`).join("\n")].filter(Boolean).join("\n\n"));
  // Whoever reads it in the app has installed the app already.
  const guide = readFileSync(`${TEX}/main.tex`, "utf8");
  const parts = /(% --- The parts of the app\.[^\n]*\n)[^]*(% --- End of the parts of the app ---\n)/;
  if (!parts.test(guide)) throw new Error("The guide has no place for the parts of the app");
  writeFileSync(`${TEX}/main.tex`, guide.replace(parts, (_, from, to) => `${from}${PAGES.filter((p) => !p.drawing).map(texPage).join("\n").trim()}\n${to}`));
  writeFileSync("docs/guide.md", `# How to use TexFarm\n\n<!-- Written by scripts/guide.mjs. Change the text there and run: npm run guide -->\n\nThe red numbers in each picture belong to the list below it.\nThe app has this guide as a LaTeX project. Click **Open the guide** on the first screen, build it, and try everything in it.\n\nThe pictures show a Mac. The app looks the same on Windows. There, press Ctrl instead of ⌘.\n\n${body.join("\n\n")}\n`);
} finally {
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);

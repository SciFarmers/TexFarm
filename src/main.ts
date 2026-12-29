import type { EditorState } from "@codemirror/state";
import { openSearchPanel } from "@codemirror/search";
import * as be from "./backend";
import { Editor } from "./editor";
import { applyFixes, checkProject, type Finding } from "./latex/compat";
import { parseLog, type Issue } from "./latex/log";
import { outline, ProjectIndex } from "./latex/project";
import { wrapColumn } from "./latex/reflow";
import { parseCsv } from "./latex/table";
import { PdfPane, drawPages, readText, renderFirstPage, renderPages } from "./pdf";
import { Assistant } from "./assistant";
import { citeCard, closeCard, figureCard, labelCard, labelTitle, menu, scholarUrl, type Spot } from "./quick";
import type { Target } from "./latex/target";
import { need, setUp } from "./setup";
import { version } from "../package.json";
import { showAbout } from "./about";
import { remember, StartScreen } from "./start";
import { lookForUpdate, updateButton, watchForUpdates } from "./update";
import { ask, folderName, h, isMac, smooth, splitter, toast, withCommand, keyNames } from "./ui";
import type { Comparison, Gap } from "./word/compare";
import { exportWord } from "./word/export";

const BUILD_FILES = /\.(aux|log|bbl|blg|out|toc|lof|lot|fls|fdb_latexmk|synctex\.gz|spl|xdv|nav|snm)$/;
const IMAGES = /\.(pdf|png|jpe?g|gif|svg|webp)$/i;
const GRID = /\.(csv|tsv)$/i;
const GRID_ROWS = 2000;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp" };
const PDF_ONLY = "%PDF";

// ---- State ----
interface OpenFile {
  state: EditorState;
  stamp: string;
  scroll: number;
}
let project: be.Backend | null = null;
let files: string[] = [];
let tabs: string[] = []; // open files and images, in the order of the tab bar
let current = ""; // file in the editor
let preview = ""; // image or PDF that lies over the editor
let main = "";
let dirty = false;
let saving: Promise<boolean> | null = null;
let saveTimer = 0;
let compiling = false;
let compileAgain = false;
let conflictOpen = false;
let issues: Issue[] = [];
let rawLog = "";
let findings: Finding[] = [];
const open = new Map<string, OpenFile>();
const index = new ProjectIndex();
const unfolded = new Set<string>();
const setting = {
  get: (k: string, d = "") => localStorage.getItem(k) ?? d,
  set: (k: string, v: string) => localStorage.setItem(k, v),
  project: (k: string) => `${k}:${project?.root}`,
};
const show = (e: unknown) => toast(e instanceof Error ? e.message : String(e));

// ---- Layout ----
const btn = (label: string, title: string, onclick: () => void, cls = "") => h("button", { type: "button", title, class: cls, onclick }, label);
const tree = h("div", { class: "tree" });
const tabBar = h("nav", { class: "tabs", "aria-label": "Open files" });
const outlineBox = h("div", { class: "outline" });
const editorBox = h("div", { class: "editor" });
const previewBox = h("div", { class: "preview", hidden: true });
const pathLabel = h("span", { class: "path" });
const saveLabel = h("span", { class: "save", role: "status" });
const cursorLabel = h("span");
const mainPick = h("select", { title: "Main document", "aria-label": "Main document", onchange: () => void chooseMain(mainPick.value) });
const enginePick = h(
  "select",
  { title: "TeX engine", "aria-label": "TeX engine", onchange: () => (setting.set("engine", enginePick.value), void compile()) },
  ...[["auto", "Auto"], ["pdflatex", "pdfLaTeX"], ["xelatex", "XeLaTeX"], ["lualatex", "LuaLaTeX"], ["tectonic", "Tectonic"]].map(([v, t]) => h("option", { value: v }, t)),
);
const autoBox = h("input", { type: "checkbox", onchange: () => setting.set("auto", autoBox.checked ? "1" : "") });
const compileBtn = btn("Build PDF", "Save and compile (⌘S or ⌘Enter)", () => (compiling ? void project?.stop() : void compile()), "primary");
const logBtn = btn("Problems", "Errors and warnings", () => toggleLog());
const logBox = h("div", { class: "log", hidden: true });
const pdfView = h("div", { class: "pdf-scroll", tabindex: "0", "aria-label": "PDF" }, h("div", { class: "pdfViewer" }));
const pdfEmpty = h("div", { class: "empty" }, "The PDF shows up here after the first compile.");
const getting = h("div", { class: "getting", role: "status", hidden: true });
const pageLabel = h("span", { class: "pages" });
const modeBtns = (["code", "visual"] as const).map((m) => btn(m === "code" ? "Source" : "Visual", `${m === "code" ? "LaTeX source" : "Headings, math, figures and tables as they look"} (⌘E)`, () => setMode(m)));
const reflowBtn = btn("", "Show hard-wrapped paragraphs as flowing text. The file does not change.", () => setReflow(!editor.reflowOn));
const sectionPick = h(
  "select",
  { title: "Heading", "aria-label": "Insert heading", onchange: () => ((sectionPick.value && editor.format(sectionPick.value)), (sectionPick.value = "")) },
  h("option", { value: "" }, "H"),
  ...["section", "section*", "subsection", "subsection*", "subsubsection", "paragraph"].map((s) => h("option", { value: s }, s)),
);

const sidebar = h(
  "aside",
  { class: "files-pane" },
  h("div", { class: "bar" }, h("strong", {}, "Files"), h("span", { class: "grow" }), btn("+", "New file", () => void newFile(), "icon"), btn("Rename", "Rename the open file", () => void renameFile()), btn("↻", "Read the folder again", () => void refresh(), "icon")),
  tree,
  h("div", { class: "bar" }, h("strong", {}, "Outline")),
  outlineBox,
);
/** How Visual mode lays out the text. It is a matter of taste on the screen and never changes the file. */
const ALIGN = { left: "M1 2h14M1 6h9M1 10h14M1 14h7", center: "M1 2h14M4 6h8M1 10h14M5 14h6", justify: "M1 2h14M1 6h14M1 10h14M1 14h14" } as const;
type Align = keyof typeof ALIGN;
const alignBtns = (Object.keys(ALIGN) as Align[]).map((a) => {
  const label = { left: "Align left", center: "Center", justify: "Justify" }[a];
  const b = btn("", `${label}, in Visual mode only. The file and the PDF do not change.`, () => setAlign(a));
  b.setAttribute("aria-label", label);
  b.dataset.align = a;
  b.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="${ALIGN[a]}"/></svg>`;
  return b;
});
function setAlign(a: Align) {
  editorBox.dataset.align = a;
  setting.set("align", a);
  alignBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.align === a)));
}
const tools = h(
  "div",
  { class: "tools", role: "toolbar", "aria-label": "Format" },
  sectionPick,
  btn("B", "Bold (⌘B)", () => editor.format("textbf"), "bold"),
  btn("I", "Italic (⌘I)", () => editor.format("textit"), "italic"),
  btn("∑", "Inline math", () => editor.insert("$", "$")),
  btn("Cite", "Insert a citation", () => editor.insert("\\citep{", "}")),
  btn("Ref", "Insert a reference", () => editor.insert("\\ref{", "}")),
  btn("Find", "Find and replace (⌘F)", () => openSearchPanel(editor.view)),
  btn("Wrap", "Hard-wrap the paragraph in the file at its usual column (⌥⌘Q)", () => editor.wrapParagraph()),
  h("div", { class: "align", role: "group", "aria-label": "Text alignment" }, ...alignBtns),
);
const editorPane = h(
  "section",
  { class: "pane editor-pane" },
  tabBar,
  tools,
  h("div", { class: "editor-wrap" }, editorBox, previewBox),
);
const exportBtn = btn("Export", "Save the paper as PDF or Word", () =>
  menu(exportBtn, [
    { label: "PDF", note: "The PDF as it is now", run: () => void savePdf() },
    { label: "Word (.docx)", note: "Text, tables, figures and references to edit in Word", run: () => void saveWord() },
  ]),
);
const pdfPane = h(
  "section",
  { class: "pane pdf-pane" },
  h("div", { class: "pdf-wrap" }, h("div", { class: "progress" }), pdfView, pdfEmpty, getting, logBox),
);
/** The line at the bottom: the build, the open file and the PDF. */
const buildLabel = btn("Ready", "Show or hide the errors and warnings of the last build", () => toggleLog(), "build-state");
const setBuild = (state: "" | "busy" | "good" | "bad", text: string) => {
  buildLabel.dataset.state = state;
  buildLabel.textContent = text;
};
const zoomLabel = btn("100%", "Back to normal size (⌘0)", () => zoomApp(0));
const bottom = h(
  "footer",
  { class: "bottom" },
  buildLabel,
  h("div", { class: "status of-file" }, pathLabel, saveLabel, cursorLabel, reflowBtn, btn("Show in PDF →", "Go to this line in the PDF (⌘J). Double-click the PDF to come back.", () => void toPdf())),
  h("span", { class: "grow" }),
  h(
    "div",
    { class: "status of-pdf" },
    pageLabel,
    btn("−", "Zoom out", () => pdf.zoom(1 / 1.15), "icon"),
    btn("Fit", "Fit the page width", () => pdf.fitWidth()),
    btn("+", "Zoom in", () => pdf.zoom(1.15), "icon"),
  ),
  h("div", { class: "switch zoom-app", role: "group", "aria-label": "Size of the app" }, btn("A−", "Make the app smaller (⌘−)", () => zoomApp(-1)), zoomLabel, btn("A+", "Make the app larger (⌘+)", () => zoomApp(1))),
  btn(`TexFarm ${version}`, "About TexFarm", () => showAbout(() => void showLicences()), "version"),
  updateButton,
);
const assistant = new Assistant({
  root: () => project?.root ?? null,
  save: () => save(),
  selection: () => {
    const { state } = editor.view;
    const { from, to } = state.selection.main;
    if (from === to || !current) return null;
    const [a, b] = [state.doc.lineAt(from).number, state.doc.lineAt(to).number];
    const words = state.sliceDoc(from, to).replace(/\s+/g, " ").trim();
    const quote = words.length > 160 ? `${words.slice(0, 90)} … ${words.slice(-60)}` : words;
    return `In ${current}, lines ${a} to ${b} ("${quote}"): `;
  },
  errors: () => {
    const list = issues.filter((i) => i.severity === "error").slice(0, 15);
    if (!list.length) return null;
    const rows = list.map((i) => `- ${i.file ? `${issueFile(i) ?? i.file}${i.line ? `, line ${i.line}` : ""}: ` : ""}${i.message}`);
    return `The LaTeX build of ${main} fails. Find the cause and fix it in the source with the smallest change. Errors:\n${rows.join("\n")}`;
  },
});
/** Keeps the top bar in one line on every screen. It measures, because fonts and scaling differ on every computer. */
function fitted(bar: HTMLElement): HTMLElement {
  const fit = () => {
    for (let level = 0; level <= 4; level++) {
      bar.dataset.tight = String(level);
      if (bar.scrollWidth <= bar.clientWidth) break;
    }
  };
  // In the next frame, because a new size inside the observer would call it again.
  new ResizeObserver(() => requestAnimationFrame(fit)).observe(bar);
  new MutationObserver(fit).observe(bar, { subtree: true, childList: true, characterData: true });
  void document.fonts.ready.then(fit);
  return bar;
}
const startScreen = new StartScreen({ pick: () => void pickProject(), create: () => void newPaper(), guide: () => void openGuide(), about: () => showAbout(() => void showLicences()), open: (root) => void openProject(root), current: () => project?.root ?? null });
const width = () => window.innerWidth;
const sideWidth = () => (document.body.classList.contains("no-sidebar") ? 0 : sidebar.offsetWidth);
document.querySelector("#app")!.append(
  fitted(h(
    "header",
    { class: "top" },
    btn("☰", "Show or hide the files (⌘\\)", () => toggleClass("no-sidebar"), "icon"),
    btn("TexFarm", "Recent projects", () => startScreen.show(), "project"),
    btn("Open folder", "Open a project (⌘O)", () => void pickProject(), "spare"),
    h("div", { class: "switch", role: "group", "aria-label": "Editor mode" }, ...modeBtns),
    h("span", { class: "grow" }),
    mainPick,
    enginePick,
    btn("Check", "Find source that does not work in Tectonic, and fix it", () => void showCheck()),
    logBtn,
    h("label", { title: "Build after every save" }, autoBox, "Auto"),
    compileBtn,
    exportBtn,
    h("button", { type: "button", title: keyNames("Show or hide the AI assistant (⌘K)"), onclick: () => toggleClass("with-ai") }, "AI", h("span", { class: "more" }, " assistant")),
    btn("PDF", "Show or hide the PDF (⇧⌘\\)", () => toggleClass("no-pdf")),
  )),
  h(
    "main",
    {},
    sidebar,
    splitter({ variable: "--side", key: "side", unit: "px", min: 140, max: () => width() * 0.4, reset: 230, measure: (x) => x }),
    h("div", { class: "workspace" },
      h("div", { class: "panes" },
      editorPane,
      splitter({ variable: "--split", key: "split", unit: "%", min: 15, max: () => 85, reset: 50, measure: (x) => ((x - sideWidth()) / (width() - sideWidth())) * 100 }),
      pdfPane,
      ),
      splitter({ variable: "--ai", key: "ai-height", unit: "px", axis: "y", min: 120, max: () => window.innerHeight * 0.75, reset: 300, measure: (y) => window.innerHeight - bottom.offsetHeight - y }),
      assistant.element,
    ),
  ),
  bottom,
  startScreen.element,
);

const editor = new Editor(editorBox, {
  index,
  files: () => files,
  openInput: (name) => void openInput(name),
  figure: (name, w) => figure(name, w),
  quick,
  changed: () => {
    dirty = true;
    saveLabel.textContent = "Editing…";
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void save(), 800);
  },
  moved: () => (cursorLabel.textContent = current ? `Line ${editor.line}` : ""),
});
const pdf = await PdfPane.create(pdfView);
pdf.onChange = (page, pages, scale) => (pageLabel.textContent = pages ? `${page} / ${pages} · ${Math.round(scale * 100)}%` : "");
pdf.onCite = (key, at, jump) => {
  if (!index.bib.has(key)) return false;
  citeCard(at, [key], (k) => index.bib.get(k), { source: showBib, list: jump });
  return true;
};
pdf.onPlace = (page, x, y) => void fromPdf(page, x, y);

function toggleClass(c: "no-sidebar" | "no-pdf" | "with-ai") {
  const [pane, side] = ({ "no-sidebar": [sidebar, "left"], "no-pdf": [pdfPane, "right"], "with-ai": [assistant.element, "bottom"] } as const)[c];
  void smooth(
    () => {
      document.body.classList.toggle(c);
      setting.set(c, document.body.classList.contains(c) ? "1" : "");
    },
    pane,
    side,
  );
}
/** One step larger or smaller, or 0 for the normal size. */
function zoomApp(step: number) {
  const now = Number(setting.get("zoom", "100"));
  const next = step ? Math.max(60, Math.min(200, now + step * 10)) : 100;
  setting.set("zoom", String(next));
  showZoom(next);
}
function showZoom(percent: number) {
  closeCard();
  zoomLabel.textContent = `${percent}%`;
  void be.setZoom(percent / 100).catch(show);
}
function setMode(m: "code" | "visual") {
  closeCard();
  void smooth(() => {
    editor.mode = m;
    setting.set("mode", m);
    document.body.classList.toggle("rich", m === "visual");
    modeBtns.forEach((b, i) => b.setAttribute("aria-pressed", String((i === 0) === (m === "code"))));
    if (current) editor.applyModes(current);
    if (!startScreen.shown) editor.view.focus();
  });
}
function setReflow(on: boolean) {
  editor.reflowOn = on;
  setting.set("reflow", on ? "1" : "0");
  reflowBtn.textContent = on ? "Flow text: on" : "Flow text: off";
  reflowBtn.setAttribute("aria-pressed", String(on));
  if (current) editor.applyModes(current);
}

// ---- Files ----
function drawTree() {
  type Node = Map<string, Node | string>;
  const root: Node = new Map();
  for (const f of files) {
    if (BUILD_FILES.test(f)) continue;
    const parts = f.split("/");
    let at = root;
    for (const p of parts.slice(0, -1)) {
      let next = at.get(p + "/");
      if (!(next instanceof Map)) at.set(p + "/", (next = new Map()));
      at = next;
    }
    at.set(parts.at(-1)!, f);
  }
  const draw = (node: Node, prefix: string): HTMLElement[] =>
    [...node]
      .sort(([a, x], [b, y]) => Number(y instanceof Map) - Number(x instanceof Map) || a.localeCompare(b, undefined, { numeric: true }))
      .map(([name, value]) => {
        if (typeof value === "string")
          return h("button", { type: "button", class: "file", title: value, "aria-current": value === (preview || current) ? "true" : undefined, onclick: () => void openPath(value) }, name);
        const path = prefix + name;
        const d = h("details", { open: unfolded.has(path), ontoggle: () => (d.open ? unfolded.add(path) : unfolded.delete(path)) }, h("summary", {}, name.slice(0, -1)), ...draw(value, path));
        return d;
      });
  tree.replaceChildren(...draw(root, ""));
  drawTabs();
}
function drawTabs() {
  const active = preview || current;
  const base = (p: string) => p.split("/").at(-1)!;
  tabBar.replaceChildren(
    ...tabs.map((path) => {
      // Two files with the same name also show their folder.
      const twin = tabs.some((p) => p !== path && base(p) === base(path));
      const name = twin ? path.split("/").slice(-2).join("/") : base(path);
      const close = () => void closeTab(path);
      return h(
        "div",
        { class: path === active ? "tab active" : "tab", onauxclick: (e: MouseEvent) => e.button === 1 && close() },
        h("button", { type: "button", class: "tab-name", title: path, "aria-current": path === active ? "true" : undefined, onclick: () => void openPath(path) }, name),
        h("button", { type: "button", class: "tab-close", title: "Close (⌘W)", "aria-label": `Close ${name}`, onclick: close }, "×"),
      );
    }),
  );
  tabBar.hidden = !tabs.length;
  tabBar.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  setting.set(setting.project("tabs"), JSON.stringify(tabs));
}
/** A new tab goes next to the open one. */
function addTab(path: string) {
  if (!tabs.includes(path)) tabs.splice(tabs.indexOf(preview || current) + 1, 0, path);
}
async function closeTab(path = preview || current) {
  const at = tabs.indexOf(path);
  if (at < 0 || (path === current && !(await save()))) return;
  const wasActive = path === (preview || current);
  tabs = tabs.filter((p) => p !== path);
  open.delete(path);
  if (path === preview) endPreview();
  if (path === current) {
    current = "";
    editor.clear();
    pathLabel.textContent = saveLabel.textContent = cursorLabel.textContent = "";
  }
  const next = tabs[Math.min(at, tabs.length - 1)];
  if (wasActive && next) return openPath(next);
  drawTree();
  drawOutline();
}
function stepTab(by: number) {
  if (tabs.length > 1) void openPath(tabs[(tabs.indexOf(preview || current) + by + tabs.length) % tabs.length]);
}
function unfoldTo(path: string) {
  const parts = path.split("/").slice(0, -1);
  parts.forEach((_, i) => unfolded.add(parts.slice(0, i + 1).join("/") + "/"));
}
function drawOutline() {
  if (!current.endsWith(".tex")) return outlineBox.replaceChildren();
  const text = editor.view.state.doc.toString();
  outlineBox.replaceChildren(
    ...outline(text).map((o) =>
      h("button", { type: "button", class: "file", style: `padding-left:${8 + Math.max(0, o.level - 2) * 12}px`, onclick: () => editor.goTo(editor.view.state.doc.lineAt(Math.min(o.from, editor.view.state.doc.length)).number, false) }, o.title || "(empty)"),
    ),
  );
}

/** Images, PDFs and data tables open as a view. A data table that is open as text stays text. */
async function openPath(path: string, line?: number, asText = false): Promise<void> {
  if (!project) return;
  closeCard();
  try {
    if (IMAGES.test(path) || (GRID.test(path) && !asText && line === undefined && !open.has(path))) return await openPreview(path);
    endPreview();
    if (path !== current) {
      if (!(await save())) return;
      keepState();
      let file = open.get(path);
      const disk = await project.readText(path);
      // The stored state is only good while the file on disk is still the same.
      if (!file || file.stamp !== disk.stamp) file = { state: editor.createState(path, disk.text), stamp: disk.stamp, scroll: 0 };
      open.set(path, file);
      addTab(path);
      current = path;
      editor.show(path, file.state);
      dirty = false;
      const scroll = file.scroll;
      requestAnimationFrame(() => line === undefined && (editor.view.scrollDOM.scrollTop = scroll));
      setting.set(setting.project("file"), path);
      const column = path.endsWith(".tex") ? wrapColumn(disk.text) : 0;
      pathLabel.textContent = path;
      pathLabel.title = column ? `The lines of this file are hard-wrapped near column ${column}.` : "";
      saveLabel.textContent = "Saved";
      cursorLabel.textContent = `Line ${editor.line}`;
    }
    unfoldTo(path);
    drawTree();
    drawOutline();
    if (line !== undefined) editor.goTo(line);
    else editor.view.focus();
  } catch (e) {
    if (path !== current) tabs = tabs.filter((p) => p !== path); // for example a file that is gone
    drawTabs();
    show(e);
  }
}
function keepState() {
  const f = open.get(current);
  if (f) Object.assign(f, { state: editor.view.state, scroll: editor.view.scrollDOM.scrollTop });
}
async function imageOf(path: string, w: number): Promise<HTMLElement> {
  const data = await project!.readBytes(path);
  const ext = path.split(".").at(-1)!.toLowerCase();
  if (ext === "pdf" || new TextDecoder().decode(data.slice(0, 4)) === PDF_ONLY) return renderFirstPage(data, w);
  const img = h("img", { alt: path });
  img.src = URL.createObjectURL(new Blob([data], { type: MIME[ext] }));
  await img.decode().finally(() => URL.revokeObjectURL(img.src));
  return img;
}
let stopPages = () => {};
function endPreview() {
  stopPages();
  stopPages = () => {};
  preview = "";
  previewBox.hidden = true;
  previewBox.replaceChildren();
  editorPane.classList.remove("viewing");
  pathLabel.textContent = current;
}
function grid(text: string, separator: string) {
  // Notes above the table start with # and are one field. A header such as #CHROM has more fields.
  const lines = parseCsv(text, separator, GRID_ROWS + 200);
  const notes = Math.max(0, lines.findIndex((r) => r.length > 1 || !r[0].startsWith("#")));
  const all = lines.slice(notes, notes + GRID_ROWS + 1);
  const wide = Math.max(...all.map((r) => r.length), 0);
  const number = /^\s*[-+\u2212]?[\d.,]+(e[-+]?\d+)?\s*%?\s*$/i;
  const [head = [], ...rows] = all;
  const table = h(
    "table",
    { class: "grid" },
    h("thead", {}, h("tr", {}, h("th", {}), ...head.map((c) => h("th", {}, c)))),
    h("tbody", {}, ...rows.map((r, i) => h("tr", {}, h("th", {}, String(i + 1)), ...r.map((c) => h("td", { class: number.test(c) ? "number" : undefined }, c))))),
  );
  const total = all.length > GRID_ROWS ? `the first ${GRID_ROWS} rows` : `${rows.length} rows`;
  return { table, note: `${total}, ${wide} columns${notes ? `, ${notes} comment line${notes > 1 ? "s" : ""} above` : ""}` };
}
async function openPreview(path: string) {
  if (path === preview) return;
  const p = project!;
  const isGrid = GRID.test(path);
  const box = h("div", { class: "view" });
  let note = "";
  let stop = () => {};
  if (isGrid) {
    const g = grid((await p.readText(path)).text, /\.tsv$/i.test(path) ? "\t" : ",");
    box.append(g.table);
    note = g.note;
  } else if (/\.pdf$/i.test(path)) stop = await renderPages(await p.readBytes(path), 900, box);
  else box.append(await imageOf(path, 900));
  if (p !== project) return stop();
  addTab(path);
  endPreview();
  stopPages = stop;
  preview = path;
  previewBox.replaceChildren(h("div", { class: "bar" }, h("strong", {}, path), h("span", { class: "note" }, note), h("span", { class: "grow" }), isGrid && btn("Edit as text", "Open the file in the editor", () => void openPath(path, undefined, true)), btn("Close", "Close this image", () => void closeTab(path))), box);
  previewBox.hidden = false;
  editorPane.classList.add("viewing");
  pathLabel.textContent = path;
  drawTree();
}
/** Paths in LaTeX are relative to the folder of the main document and often have no extension. */
function resolveInput(name: string, extensions: string[]) {
  const base = main.includes("/") ? main.slice(0, main.lastIndexOf("/") + 1) : "";
  const clean = name.trim().replace(/^\.\//, "");
  return extensions.map((e) => base + clean + e).find((p) => files.includes(p));
}
async function openInput(name: string) {
  const path = resolveInput(name, [".tex", ""]);
  if (path) await openPath(path);
  else toast(`${name} is not in this project.`);
}
const figurePath = (name: string) => ["", ...index.folders].map((f) => resolveInput(f + name, ["", ".pdf", ".png", ".jpg", ".jpeg"])).find(Boolean);
async function figure(name: string, w = 700): Promise<HTMLElement> {
  const path = figurePath(name);
  if (!path) throw new Error("not found");
  return imageOf(path, w);
}
const showBib = (key: string) => {
  const place = index.bibPlace(key);
  if (place) void openPath(place.path, place.line);
};
/** A click on a citation, reference or figure in the editor. With ⌘ it goes straight to the target. */
function quick(target: Target, at: Spot, direct: boolean, edit?: () => void) {
  const editing: [string, () => void][] = edit ? [["Edit", edit]] : [];
  if (target.kind === "cite") {
    const entry = index.bib.get(target.keys[0]);
    if (direct && entry) return void be.openUrl(scholarUrl(entry)).catch(show);
    return citeCard(at, target.keys, (k) => index.bib.get(k), { source: showBib, edit });
  }
  if (target.kind === "figure") return figureCard(at, target.name, figure, { actions: editing });
  const place = index.labelPlace(target.label);
  if (!place) return labelCard(at, target.label, "This label is not in the project.", editing);
  const go = () => void openPath(place.path, place.line);
  if (direct) return go();
  const title = labelTitle(place, index.numbers.get(target.label));
  const actions: [string, () => void][] = [["Go to source", go], ...editing];
  if (place.image) figureCard(at, place.image, figure, { title, caption: place.caption, actions });
  else labelCard(at, title, place.caption || `${target.label} in ${place.path}, line ${place.line}`, actions);
}
async function newFile() {
  if (!project) return;
  const folder = current.includes("/") ? current.slice(0, current.lastIndexOf("/") + 1) : "";
  const a = await ask("New file", { input: `${folder}new.tex`, buttons: ["Create", "Cancel"] });
  if (a?.button !== "Create" || !a.value) return;
  try {
    if (!(await project.write(a.value, "", "")).written) return toast(`${a.value} already exists.`);
    await refresh();
    await openPath(a.value);
  } catch (e) {
    show(e);
  }
}
async function renameFile() {
  if (!project || !current) return;
  const from = current;
  const a = await ask("Rename or move", { input: from, buttons: ["Rename", "Cancel"], text: "Paths in \\input commands do not change by themselves." });
  if (a?.button !== "Rename" || !a.value || a.value === from) return;
  try {
    if (!(await save())) return;
    await project.rename(from, a.value);
    open.delete(from);
    tabs = tabs.map((p) => (p === from ? a.value : p));
    current = "";
    await refresh();
    await openPath(a.value);
  } catch (e) {
    show(e);
  }
}

// ---- Save, and changes from outside ----
/** Save the open file. False means that the text is not on disk. */
async function save(): Promise<boolean> {
  clearTimeout(saveTimer);
  if (saving) await saving;
  if (!dirty || !project || !current) return true;
  saving = (async () => {
    const file = open.get(current)!;
    const doc = editor.view.state.doc;
    try {
      const r = await project!.write(current, editor.text, file.stamp);
      if (!r.written) return await conflict(r.stamp);
      file.stamp = r.stamp;
      if (editor.view.state.doc.eq(doc)) {
        dirty = false;
        saveLabel.textContent = "Saved";
      }
      index.set(current, doc.toString());
      drawMains();
      drawOutline();
      if (autoBox.checked) void compile();
      return true;
    } catch (e) {
      saveLabel.textContent = "Not saved";
      show(e);
      return false;
    }
  })();
  try {
    return await saving;
  } finally {
    saving = null;
  }
}
/** The file changed on disk while it had unsaved edits here. Never pick a side without asking. */
async function conflict(stamp: string): Promise<boolean> {
  if (conflictOpen) return false;
  conflictOpen = true;
  saveLabel.textContent = "Not saved";
  try {
    const a = await ask(`${current} changed on disk`, { text: "Another program wrote this file while you were editing it here.", buttons: ["Keep my version", "Load the disk version"] });
    if (!a) return false;
    const file = open.get(current)!;
    if (a.button === "Keep my version") {
      file.stamp = (await project!.write(current, editor.text, null)).stamp;
    } else {
      if (!stamp) throw "The file is gone from the disk. Keep your version to write it again.";
      const disk = await project!.readText(current);
      editor.replaceText(disk.text);
      file.stamp = disk.stamp;
    }
    clearTimeout(saveTimer);
    dirty = false;
    saveLabel.textContent = "Saved";
    return true;
  } catch (e) {
    show(e);
    return false;
  } finally {
    conflictOpen = false;
  }
}
let checking = false;
async function checkDisk() {
  if (checking || !project || !current || dirty || saving || document.hidden) return;
  checking = true;
  try {
    const path = current;
    const file = open.get(path)!;
    const [stamp] = await project.stat([path]);
    if (path !== current || dirty || saving || !stamp || stamp === file.stamp) return;
    const disk = await project.readText(path);
    if (path !== current || dirty || saving) return;
    editor.replaceText(disk.text);
    clearTimeout(saveTimer);
    dirty = false;
    file.stamp = disk.stamp;
    saveLabel.textContent = "Updated from disk";
    await refresh();
  } catch (e) {
    show(e);
  } finally {
    checking = false;
  }
}

// ---- Project ----
async function pickProject() {
  const root = await be.pickFolder();
  if (root) await openProject(root);
}
async function newPaper() {
  try {
    const root = await be.newPaper();
    if (root) await openProject(root);
  } catch (e) {
    show(e);
  }
}
/** The guide is a LaTeX project in the home folder. Its PDF is the manual. */
async function openGuide() {
  try {
    await openProject(await be.openGuide());
    // The guide starts with things to look at, and not with its preamble.
    setMode("visual");
    const line = (await project!.readText("main.tex").catch(() => null))?.text.split("\n").findIndex((l) => l.startsWith("\\section")) ?? -1;
    if (line >= 0) await openPath("main.tex", line + 1);
  } catch (e) {
    show(e);
  }
}
async function refresh() {
  if (!project) return;
  try {
    const [list, sources] = await Promise.all([project.list(), project.readSources()]);
    files = list.files;
    if (list.truncated) toast("This folder is large. Only the first 5000 files are listed.");
    index.setAll(sources);
    findings = checkProject(sources, files);
    drawMains();
    drawTree();
    drawOutline();
    editor.refresh();
  } catch (e) {
    show(e);
  }
}
function drawMains() {
  if (!index.mains.includes(main)) main = index.mains[0] ?? "";
  mainPick.replaceChildren(...index.mains.map((m) => h("option", { value: m, selected: m === main }, m)));
}
async function openProject(root: string) {
  if (!(await save())) return;
  const next = be.openBackend(root);
  try {
    await next.list();
  } catch (e) {
    return show(e);
  }
  project = next;
  remember(root);
  startScreen.hide();
  closeCard();
  assistant.stop();
  open.clear();
  tabs = [];
  current = "";
  editor.clear();
  endPreview();
  unfolded.clear();
  pdf.clear();
  pdfEmpty.hidden = false;
  setIssues([], "");
  setBuild("", "Ready");
  const name = folderName(root);
  document.querySelector(".project")!.textContent = name;
  be.setTitle(`${name} - TexFarm`);
  main = setting.get(setting.project("main"));
  const before: string[] = JSON.parse(setting.get(setting.project("tabs"), "[]"));
  await refresh();
  tabs = before.filter((p) => files.includes(p));
  const last = setting.get(setting.project("file"));
  const first = files.includes(last) ? last : main || files.find((f) => f.endsWith(".tex"));
  if (first) await openPath(first);
  if (main) {
    await loadPdf(false);
    if (await usesTectonic()) {
      // Ask once for each set of problems, before the first compile fails on them.
      const seen = findings.map((f) => f.path + f.title + f.source).join("|");
      if (findings.length && setting.get(setting.project("checked")) !== seen) {
        setting.set(setting.project("checked"), seen);
        await showCheck();
      }
    }
    void compile();
  } else toast("No file with \\documentclass in this folder.");
}
async function chooseMain(m: string) {
  main = m;
  setting.set(setting.project("main"), m);
  await loadPdf(false);
  void compile();
}

// ---- Tectonic ----
async function usesTectonic() {
  return enginePick.value === "tectonic" || (enginePick.value === "auto" && !(await be.toolStatus()).latexmk);
}
/** Wait for the engine of the first start. False means that there is no engine to run. */
async function ensureTex(): Promise<boolean> {
  try {
    if (!(await usesTectonic())) return true;
    compileBtn.textContent = "Waiting…";
    await need("tectonic");
    return true;
  } catch (e) {
    show(e);
    return false;
  } finally {
    if (!compiling) compileBtn.textContent = "Build PDF";
  }
}
interface Undo {
  path: string;
  before: string;
  after: string;
}
const undoList = (): Undo[] => JSON.parse(setting.get(setting.project("undo"), "[]"));

/** List what stops Tectonic. Resolves when the user is done, so a compile never starts behind the list. */
async function showCheck(): Promise<void> {
  if (document.querySelector("dialog[open]")) return;
  for (let action = await checkOnce(); action; action = await checkOnce())
    try {
      await action();
    } catch (e) {
      show(e);
    }
}
/** Show the list once. Gives the action that the user picked, or null. */
async function checkOnce(): Promise<(() => Promise<void>) | null> {
  if (!project || !(await save())) return null;
  await refresh();
  const auto = findings.filter((f) => f.fix);
  const manual = findings.filter((f) => !f.fix);
  const undo = undoList();
  const place = (f: Finding) => btn(`${f.path}, line ${f.line}`, "Go to this line", () => (box.close(), void openPath(f.path, f.line)), "place");
  let picked: (() => Promise<void>) | null = null;
  const act = (run: () => Promise<void>) => () => {
    picked = run;
    box.close();
  };
  const box = h(
    "dialog",
    { class: "ask check" },
    h("h2", {}, "Tectonic check"),
    h("p", {}, findings.length ? `${auto.length} to fix automatically, ${manual.length} to fix by hand.` : "Nothing in this project is known to fail in Tectonic."),
    auto.length > 0 && h("p", { class: "note" }, "The automatic fixes do not change the PDF that pdfLaTeX makes."),
    h(
      "div",
      { class: "findings" },
      ...auto.map((f) => h("div", { class: "finding" }, h("strong", {}, f.title), place(f), h("pre", { class: "old" }, f.source), h("pre", { class: "new" }, f.fix!.insert))),
      ...manual.map((f) => h("div", { class: "finding manual" }, h("strong", {}, f.title), place(f), f.source && h("pre", {}, f.source), h("p", {}, f.help ?? ""))),
    ),
    h(
      "div",
      { class: "row" },
      auto.length > 0 && btn(`Fix all (${auto.length})`, "Write the fixes", act(fixAll), "primary"),
      btn("Close", "", () => box.close()),
      undo.length > 0 && btn("Undo the last fix", undo.map((u) => u.path).join(", "), act(undoFixes)),
    ),
  );
  document.body.append(box);
  box.showModal();
  await new Promise<void>((r) => box.addEventListener("close", () => (box.remove(), r()), { once: true }));
  return picked;
}
async function fixAll() {
  const done: Undo[] = [];
  try {
    for (const path of new Set(findings.filter((f) => f.fix).map((f) => f.path))) {
      const { text, stamp } = await project!.readText(path);
      const after = applyFixes(path, text);
      if (after === text) continue;
      if (!(await project!.write(path, after, stamp)).written) throw `${path} changed on disk just now. Run the check again.`;
      done.push({ path, before: text, after });
    }
  } finally {
    if (done.length) setting.set(setting.project("undo"), JSON.stringify(done));
    await checkDisk();
    await refresh();
  }
}
async function undoFixes() {
  const left: Undo[] = [];
  for (const u of undoList()) {
    const { text, stamp } = await project!.readText(u.path);
    if (text !== u.after || !(await project!.write(u.path, u.before, stamp)).written) left.push(u);
  }
  setting.set(setting.project("undo"), "[]");
  await checkDisk();
  if (left.length) toast(`Not undone, because you edited it after the fix: ${left.map((u) => u.path).join(", ")}`);
}
async function showLicences() {
  const r = await fetch("/licences.txt");
  const box = h("dialog", { class: "ask check" }, h("h2", {}, "Licences"), h("pre", { class: "findings" }, r.ok ? await r.text() : "Not available in dev mode."), h("div", { class: "row" }, btn("Close", "", () => box.close())));
  box.addEventListener("close", () => box.remove());
  document.body.append(box);
  box.showModal();
}

// ---- Compile ----
async function loadPdf(keep: boolean) {
  try {
    await pdf.load(await project!.readPdf(main), keep);
    pdfEmpty.hidden = true;
  } catch {
    pdf.clear();
    pdfEmpty.hidden = false;
  }
}
let building: Promise<void> = Promise.resolve();
async function compile() {
  if (!project || !main || !(await save())) return;
  if (compiling) {
    compileAgain = true;
    return building;
  }
  if (!(await ensureTex())) return;
  if (compiling) return building;
  building = build();
  await building;
}
async function build() {
  compiling = true;
  compileBtn.textContent = "Stop";
  setBuild("busy", "Building…");
  compileBtn.classList.add("busy");
  pdfPane.classList.add("building");
  const [p, m] = [project!, main];
  // The first build of a paper can take minutes, because Tectonic gets the LaTeX packages that it uses.
  const timer = setInterval(async () => {
    const [n, last] = await p.buildProgress(m).catch(() => [0, ""] as const);
    if (!compiling || !n) return;
    getting.hidden = false;
    getting.replaceChildren(h("strong", {}, "Getting LaTeX packages"), h("span", {}, `${n} files so far, now ${last}`), h("small", {}, "This can take a few minutes. It happens only when a paper needs new packages."));
  }, 1500);
  try {
    let r = await p.compile(m, enginePick.value);
    if (r.needs && p === project && m === main) {
      setBuild("busy", "Waiting for Biber…");
      const here = await need(r.needs).then(() => true, (e) => (show(e), false));
      if (p !== project || m !== main) return;
      if (here) {
        setBuild("busy", "Building…");
        r = await p.compile(m, enginePick.value);
      }
    }
    if (p !== project || m !== main) return;
    const found = parseLog(r.log);
    if (!r.ok && !r.stopped && !found.some((i) => i.severity === "error")) found.unshift({ severity: "error", message: "The compile failed. Read the full log below." });
    setIssues(found, r.log);
    if (r.stopped) {
      setBuild("", "Build stopped");
      return toast("Compile stopped.");
    }
    const count = issues.filter((i) => i.severity === "error").length;
    setBuild(r.ok ? "good" : "bad", r.ok ? `Built in ${(r.ms / 1000).toFixed(1)} s` : `${count} error${count === 1 ? "" : "s"}`);
    index.setAux(r.aux);
    editor.refresh();
    await loadPdf(true);
    pageLabel.title = `${r.engine}, ${(r.ms / 1000).toFixed(1)} s`;
    if (!r.ok) toggleLog(true);
    else if (!logBox.hidden) toggleLog(false);
  } catch (e) {
    setBuild("bad", "Build failed");
    show(e);
  } finally {
    clearInterval(timer);
    if (buildLabel.dataset.state === "busy") setBuild("", "Ready"); // another project was opened meanwhile
    getting.hidden = true;
    compiling = false;
    compileBtn.textContent = "Build PDF";
    compileBtn.classList.remove("busy");
    pdfPane.classList.remove("building");
    if (compileAgain) {
      compileAgain = false;
      await build();
    }
  }
}
function setIssues(list: Issue[], log: string) {
  issues = list;
  rawLog = log;
  const errors = list.filter((i) => i.severity === "error").length;
  const warnings = list.filter((i) => i.severity === "warning").length;
  logBtn.textContent = errors ? `${errors} error${errors > 1 ? "s" : ""}` : warnings ? `Problems (${warnings})` : "Problems";
  logBtn.classList.toggle("bad", errors > 0);
  if (!logBox.hidden) toggleLog(true);
}
/** TeX paths are relative to the folder of the main document. */
function issueFile(i: Issue) {
  return i.file ? resolveInput(i.file, ["", ".tex"]) : undefined;
}
function toggleLog(on = logBox.hidden) {
  logBox.hidden = !on;
  if (!on) return;
  const names = { error: "Errors", warning: "Warnings", box: "Box warnings" };
  logBox.replaceChildren(...[
    ...(["error", "warning", "box"] as const).flatMap((s) => {
      const list = issues.filter((i) => i.severity === s);
      if (!list.length) return [];
      return [
        h(
          "details",
          { open: s !== "box", class: s },
          h("summary", {}, `${names[s]} (${list.length})`),
          ...list.slice(0, 200).map((i) => {
            const file = issueFile(i);
            return h("button", { type: "button", class: "issue", disabled: !file, onclick: () => file && void openPath(file, i.line ?? 1) }, h("span", {}, i.message), i.file && h("small", {}, `${i.file}${i.line ? `, line ${i.line}` : ""}`));
          }),
        ),
      ];
    }),
    findings.length > 0 && rawLog.includes("XeTeX") && btn(`Tectonic check: ${findings.length} known problem${findings.length > 1 ? "s" : ""}`, "Show the problems and fix them", () => void showCheck(), "primary"),
    ...(issues.length ? [] : [h("p", {}, rawLog ? "No errors and no warnings." : "Nothing is compiled yet.")]),
    h("details", {}, h("summary", {}, "Full log"), h("pre", {}, rawLog)),
  ].filter((x) => x !== false));
}
async function toPdf() {
  if (!project || !main || !current) return;
  try {
    const place = await project.sourceToPdf(main, current, editor.line);
    document.body.classList.remove("no-pdf");
    toggleLog(false);
    pdf.show(place);
  } catch (e) {
    show(e);
  }
}
async function fromPdf(page: number, x: number, y: number) {
  try {
    const place = await project!.pdfToSource(main, page, x, y);
    await openPath(place.path, place.line);
  } catch (e) {
    show(e);
  }
}
async function savePdf() {
  if (!project || !main) return;
  const dest = await be.pickSavePath(main.split("/").at(-1)!.replace(/\.tex$/, ".pdf"));
  if (!dest) return;
  try {
    toast(`Saved ${await project.exportPdf(main, dest)}`);
  } catch (e) {
    show(e);
  }
}

/** What Word does not have. A click on a place shows it in the PDF, and the list then stays beside the work. */
function exportReport(missing: string[], check: Comparison | null) {
  document.querySelector(".report")?.remove();
  const show = (page: number, place: Gap["place"]) => {
    if (box.matches(":modal")) {
      box.close();
      const panel = h("div", { class: "report ask" }, ...content(() => panel.remove()));
      document.body.append(panel);
    }
    document.body.classList.remove("no-pdf");
    toggleLog(false);
    pdf.show({ page, ...place });
  };
  const places = [
    ...(check?.captions ?? []).map((c) => ({ ...c, text: `${c.name} and its caption` })),
    ...(check?.numbers ?? []).slice(0, 40).map((n) => ({ ...n, text: `The number ${n.text}` })),
    ...(check?.gaps ?? []).map((g) => ({ ...g, text: `“${g.text.length > 160 ? `${g.text.slice(0, 160)}…` : g.text}”` })),
  ].sort((a, b) => a.page - b.page);
  const content = (close: () => void) => [
    h("h2", {}, "Saved. Please look at these places"),
    h("div", { class: "findings" },
      ...(missing.length ? [h("p", {}, "The app could not convert or check this:"), h("ul", { class: "lost" }, ...missing.map((m) => h("li", {}, m)))] : []),
      ...(places.length ? [h("p", {}, "This is in the PDF and not in the Word file. Click a place to see it:"), ...places.map((g) => h("button", { type: "button", class: "issue", onclick: () => show(g.page, g.place) }, h("span", {}, g.text), h("small", {}, `Page ${g.page}`)))] : []),
    ),
    h("div", { class: "row" }, btn("OK", "", close, "primary")),
  ];
  const box: HTMLDialogElement = h("dialog", { class: "ask check", onclose: () => box.remove() }, ...content(() => box.close()));
  document.body.append(box);
  box.showModal();
}
async function saveWord() {
  if (!project || !main || exportBtn.disabled) return;
  const p = project;
  const doc = main;
  exportBtn.disabled = true;
  try {
    if (!(await save())) return;
    exportBtn.textContent = "Waiting…";
    await need("pandoc");
    exportBtn.textContent = "Export";
    const dest = await be.pickSavePath(doc.split("/").at(-1)!.replace(/\.tex$/, ".docx"));
    if (!dest) return;
    exportBtn.textContent = "Building…";
    // Numbers of figures, sections and citations come from the build, so it has to be fresh.
    await compile();
    const errors = issues.filter((i) => i.severity === "error").length;
    if (errors) {
      const a = await ask("The build has errors", { text: `${errors} error${errors > 1 ? "s" : ""} in the LaTeX source. The Word file may miss a number or a figure there. You can export anyway.`, buttons: ["Export anyway", "Show the errors"] });
      if (a?.button !== "Export anyway") return toggleLog(true);
    }
    const { saved, missing, check } = await exportWord(p, doc, enginePick.value, dest, {
      image: async (name) => {
        const el = await figure(name, 1900);
        if (el instanceof HTMLCanvasElement) return el;
        const img = el as HTMLImageElement;
        const c = document.createElement("canvas");
        [c.width, c.height] = [img.naturalWidth, img.naturalHeight];
        c.getContext("2d")!.drawImage(img, 0, 0);
        return c;
      },
      pages: (pdf) => drawPages(pdf, 300),
      text: readText,
      imageText: async (name) => {
        const path = figurePath(name);
        return path?.endsWith(".pdf") ? readText(await p.readBytes(path)) : [];
      },
      bib: (key) => index.bib.get(key),
      progress: (step) => (exportBtn.textContent = step),
    });
    if (!check) missing.push(await p.readPdf(doc).then(() => "The PDF has no text to compare with, so please read the Word file once yourself.", () => "There is no PDF, so numbers can be missing and nobody has checked the Word file."));
    if (!missing.length && !check?.gaps.length && !check?.captions.length && !check?.numbers.length) return toast(`Saved ${saved}. All the text and numbers of the PDF are in it.`);
    exportReport(missing, check);
  } catch (e) {
    show(e);
  } finally {
    exportBtn.disabled = false;
    exportBtn.textContent = "Export";
  }
}

// ---- Keys, menu, start ----
window.addEventListener(
  "keydown",
  (e) => {
    // The web view of Windows would load the page again, or print it.
    if (!isMac && be.inApp && (e.key === "F5" || (e.ctrlKey && /^[rp]$/i.test(e.key))) && !(e.target as Element).closest?.(".term")) e.preventDefault();
    if (!e.metaKey && !e.ctrlKey) return;
    if (document.querySelector("dialog[open]")) return;
    const action = {
      s: () => void compile(),
      Enter: () => void compile(),
      j: () => void toPdf(),
      e: () => setMode(editor.mode === "code" ? "visual" : "code"),
      n: () => be.inApp && !isMac && void newPaper(),
      o: () => (!be.inApp || !isMac) && void pickProject(), // on a Mac the app menu owns this key
      k: () => toggleClass("with-ai"),
      w: () => void closeTab(),
      Tab: () => stepTab(e.shiftKey ? -1 : 1),
      "=": () => zoomApp(1),
      "+": () => zoomApp(1),
      "-": () => zoomApp(-1),
      "0": () => zoomApp(0),
      "\\": () => toggleClass("no-sidebar"),
      "|": () => toggleClass("no-pdf"),
    }[e.key];
    if (e.ctrlKey && (e.target as Element).closest?.(".term")) return; // control keys belong to the terminal
    if (startScreen.shown && !"o=+-0".includes(e.key)) return;
    // On a Mac, Ctrl does only what it does in every app. Tab is Ctrl on both.
    if (!action || e.altKey || (e.key === "Tab" ? !e.ctrlKey : !withCommand(e) && !["s", "Enter"].includes(e.key))) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  },
  true,
);
window.addEventListener("blur", () => void save());
window.addEventListener("focus", () => void checkDisk());
// A covered window keeps running, so that a build or an export goes on. It only looks at the disk when it can be seen.
setInterval(() => document.hidden || void checkDisk(), 2000);
document.addEventListener("visibilitychange", () => document.hidden || void checkDisk());
void be.onClose(save);
void be.onMenu((id) => {
  if (id === "new") void newPaper();
  if (id === "open") void pickProject();
  if (id === "about") showAbout(() => void showLicences());
  if (id === "guide") void openGuide();
  if (id === "update") void lookForUpdate(save, true);
  if (id === "licences") void showLicences();
  if (id === "quit") be.closeWindow();
});

enginePick.value = setting.get("engine", "auto");
autoBox.checked = setting.get("auto") === "1";
for (const c of ["no-sidebar", "no-pdf", "with-ai"]) document.body.classList.toggle(c, setting.get(c) === "1");
const align = setting.get("align", "justify");
setAlign(align in ALIGN ? (align as Align) : "justify");
showZoom(Number(setting.get("zoom", "100")));
setReflow(setting.get("reflow", "1") === "1");
setMode(setting.get("mode") === "visual" ? "visual" : "code");
const root = await be.startFolder();
if (root) await openProject(root);
if (!project) startScreen.show();
document.body.dataset.ready = "1";
void setUp().catch(show);
watchForUpdates(save);

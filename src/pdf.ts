import "pdfjs-dist/web/pdf_viewer.css";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs"; // the normal build needs the newest macOS
import workerUrl from "./pdf-worker?worker&url";
import { openUrl, type PdfPlace } from "./backend";
import type { PdfText } from "./word/compare";

declare const __PDF_ASSETS__: string;
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
// The viewer component reads the library from this global while it loads.
(globalThis as any).pdfjsLib = pdfjs;
const viewerModule = import("pdfjs-dist/legacy/web/pdf_viewer.mjs");

const open = (data: ArrayBuffer) =>
  pdfjs.getDocument({
    data,
    cMapUrl: `${__PDF_ASSETS__}cmaps/`,
    standardFontDataUrl: `${__PDF_ASSETS__}standard_fonts/`,
    wasmUrl: `${__PDF_ASSETS__}wasm/`,
    iccUrl: `${__PDF_ASSETS__}iccs/`,
  });

/** First page of a PDF as a canvas, for figure previews. */
export async function renderFirstPage(data: ArrayBuffer, width: number): Promise<HTMLCanvasElement> {
  const task = open(data);
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({ scale: (width * devicePixelRatio) / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvas, viewport, intent: "print" }).promise; // "print" also draws in a covered window
    return canvas;
  } finally {
    void task.destroy();
  }
}

/** Every page as a canvas at a resolution in dots per inch, for the Word export. */
export async function drawPages(data: ArrayBuffer, dpi: number): Promise<HTMLCanvasElement[]> {
  const task = open(data);
  try {
    const doc = await task.promise;
    const out: HTMLCanvasElement[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const viewport = (await doc.getPage(n)).getViewport({ scale: dpi / 72 });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await (await doc.getPage(n)).render({ canvas, viewport, intent: "print" }).promise;
      out.push(canvas);
    }
    return out;
  } finally {
    void task.destroy();
  }
}

/** The lines of text of every page, with their places, for the check of the Word export. */
export async function readText(data: ArrayBuffer): Promise<PdfText> {
  const task = open(data);
  try {
    const doc = await task.promise;
    const out: PdfText = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const [left, , , top] = page.view;
      const lines: PdfText[number] = [];
      let line: PdfText[number][number] | null = null;
      for (const item of (await page.getTextContent()).items) {
        if (!("str" in item)) continue;
        const [, , , , x, y] = item.transform;
        if (item.str.trim()) {
          line ??= { text: "", x: x - left, y: top - y - item.height, w: 0, h: item.height };
          line.w = Math.max(line.w, x - left + item.width - line.x);
        }
        if (line) line.text += item.str;
        if (item.hasEOL && line) line = (lines.push(line), null);
      }
      if (line) lines.push(line);
      out.push(lines);
      page.cleanup();
    }
    return out;
  } finally {
    void task.destroy();
  }
}

/** All pages of a PDF under each other. Only pages near the view hold a picture, so a long file stays light. */
export async function renderPages(data: ArrayBuffer, width: number, box: HTMLElement): Promise<() => void> {
  const task = open(data);
  const doc = await task.promise;
  const slots: HTMLElement[] = [];
  const watch = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const slot = target as HTMLElement;
        if (!isIntersecting) slot.replaceChildren();
        else if (!slot.firstChild) void draw(slot);
      }
    },
    { root: box, rootMargin: "1200px" },
  );
  const draw = async (slot: HTMLElement) => {
    const canvas = document.createElement("canvas");
    slot.append(canvas);
    try {
      const page = await doc.getPage(slots.indexOf(slot) + 1);
      const viewport = page.getViewport({ scale: (width * devicePixelRatio) / page.getViewport({ scale: 1 }).width });
      slot.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvas, viewport }).promise;
    } catch {
      // The tab was closed while the page was drawn.
    }
  };
  const first = (await doc.getPage(1)).getViewport({ scale: 1 });
  for (let i = 0; i < doc.numPages; i++) {
    const slot = document.createElement("div");
    slot.className = "sheet";
    slot.style.maxWidth = `${width}px`;
    slot.style.aspectRatio = `${first.width} / ${first.height}`;
    slots.push(slot);
    watch.observe(slot);
  }
  box.append(...slots);
  return () => {
    watch.disconnect();
    void task.destroy();
  };
}

export class PdfPane {
  private viewer: any;
  private task: ReturnType<typeof open> | null = null;
  private turn = 0;
  private fit = true;
  onPlace: (page: number, x: number, y: number) => void = () => {};
  /** A click on a citation. False lets the PDF jump to its reference list. */
  onCite: (key: string, at: DOMRect, jump: () => void) => boolean = () => false;
  onChange: (page: number, pages: number, scale: number) => void = () => {};

  private constructor(private container: HTMLDivElement) {}

  /** `container` must be absolutely positioned and hold one empty div. PDF.js requires both. */
  static async create(container: HTMLDivElement): Promise<PdfPane> {
    const pane = new PdfPane(container);
    const { EventBus, PDFLinkService, PDFViewer } = (await viewerModule) as any;
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 });
    pane.viewer = new PDFViewer({ container, eventBus, linkService, annotationEditorMode: -1 });
    linkService.setViewer(pane.viewer);
    pane.links = linkService;
    const changed = () => pane.onChange(pane.viewer.currentPageNumber, pane.viewer.pagesCount, pane.viewer.currentScale);
    for (const e of ["pagechanging", "scalechanging", "pagesinit"]) eventBus.on(e, changed);

    // Keep the page fitted while the pane is dragged, at the same place in the text.
    let frame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => pane.fit && pane.viewer.pagesCount && container.clientWidth > 50 && pane.keepPlace(() => pane.fitWidth()));
    }).observe(container);

    let jumping = false;
    container.addEventListener(
      "click",
      (e) => {
        const a = (e.target as Element).closest<HTMLAnchorElement>(".annotationLayer a");
        if (!a || jumping) return;
        const href = a.getAttribute("href") ?? "";
        const stop = () => (e.preventDefault(), e.stopImmediatePropagation());
        if (/^https?:/.test(href)) return stop(), void openUrl(a.href);
        // hyperref names the target of a citation cite.<key>, and biblatex cite.<n>@<key>.
        const key = /^#cite\.(?:\d+@)?(.+)$/.exec(unescape(href))?.[1];
        const jump = () => {
          jumping = true;
          a.click();
          jumping = false;
        };
        if (key && pane.onCite(key, a.getBoundingClientRect(), jump)) stop();
      },
      true,
    );
    container.addEventListener("dblclick", (e) => {
      const page = (e.target as Element).closest<HTMLElement>(".page");
      if (!page) return;
      const n = Number(page.dataset.pageNumber);
      const view = pane.viewer.getPageView(n - 1);
      const box = page.getBoundingClientRect();
      const scale = view.viewport.width / view.viewport.rawDims.pageWidth;
      getSelection()?.removeAllRanges();
      pane.onPlace(n, (e.clientX - box.left - page.clientLeft) / scale, (e.clientY - box.top - page.clientTop) / scale);
    });
    return pane;
  }
  private links: any;

  private keepPlace(change: () => void) {
    const c = this.container;
    const at = this.place();
    change();
    if (at) c.scrollTop = at.page.offsetTop + at.part * at.page.offsetHeight;
  }
  private place() {
    const top = this.container.scrollTop;
    const pages = [...this.container.querySelectorAll<HTMLElement>(".page")];
    const page = pages.find((p) => p.offsetTop + p.offsetHeight > top);
    return page && { page, index: pages.indexOf(page), part: (top - page.offsetTop) / page.offsetHeight };
  }

  /** Show a new PDF at the same place in the document as the old one. */
  async load(data: ArrayBuffer, keep: boolean) {
    const turn = ++this.turn;
    const task = open(data);
    const doc = await task.promise;
    if (turn !== this.turn) return void task.destroy();
    const old = this.task;
    const at = keep ? this.place() : undefined;
    const scale = this.viewer.currentScale;
    const ready = new Promise<void>((r) => this.viewer.eventBus.on("pagesinit", () => r(), { once: true }));
    this.viewer.setDocument(doc);
    this.links.setDocument(doc);
    this.task = task;
    await ready;
    if (this.fit) this.fitWidth();
    else this.viewer.currentScale = scale;
    await this.viewer.pagesPromise;
    if (turn === this.turn) {
      const page = at && this.container.querySelectorAll<HTMLElement>(".page")[at.index];
      this.container.scrollTop = page ? page.offsetTop + at.part * page.offsetHeight : 0;
    }
    void old?.destroy();
  }
  clear() {
    this.turn++;
    this.viewer.setDocument(null);
    this.links.setDocument(null);
    void this.task?.destroy();
    this.task = null;
  }

  fitWidth() {
    this.fit = true;
    this.viewer.currentScaleValue = "page-width";
  }
  zoom(factor: number) {
    this.fit = false;
    this.keepPlace(() => (this.viewer.currentScale = Math.max(0.25, Math.min(5, this.viewer.currentScale * factor))));
  }

  /** Scroll to a SyncTeX box and flash it. */
  show(p: PdfPlace) {
    const view = this.viewer.getPageView(p.page - 1);
    if (!view) return;
    const page: HTMLElement = view.div;
    const scale = view.viewport.width / view.viewport.rawDims.pageWidth;
    this.container.scrollTo({ top: page.offsetTop + p.y * scale - this.container.clientHeight / 3 });
    page.querySelector(".sync-mark")?.remove();
    const mark = document.createElement("div");
    mark.className = "sync-mark";
    Object.assign(mark.style, {
      left: `${p.x * scale - 4}px`,
      top: `${p.y * scale - 3}px`,
      width: `${Math.max(p.w * scale, 20) + 8}px`,
      height: `${Math.max(p.h * scale, 10) + 6}px`,
    });
    mark.addEventListener("animationend", () => mark.remove());
    page.append(mark);
  }
}

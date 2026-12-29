type Child = Node | string | null | undefined | false;
/** Create an element. Keys that start with "on" are listeners, the others are attributes. */
/** The page of the app also runs on Windows, where Ctrl does the work of ⌘. */
export const isMac = !/Windows|Linux/.test(navigator.userAgent);
export const withCommand = (e: MouseEvent | KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey && !e.metaKey);
/** Texts name the keys of a Mac. This gives them the names of the computer in use: ⇧⌘J becomes Ctrl+Shift+J. */
export const keyNames = (text: string) =>
  isMac ? text : text.replace(/([⌥⇧]*)⌘/g, (_, more: string) => `Ctrl+${more.includes("⌥") ? "Alt+" : ""}${more.includes("⇧") ? "Shift+" : ""}`);
/** The last part of a path of the computer. Windows writes it with `\\`. */
export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v as EventListener);
    else if (v !== undefined && v !== false && v !== null) el.setAttribute(k, v === true ? "" : k === "title" ? keyNames(String(v)) : String(v));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return el;
}

/**
 * Change the page with a short fade. `pane` slides in or out at its own `side`.
 * The browser animates pictures of the old and the new page, so the editor lays out its text only once.
 */
let lastMove = 0;
export async function smooth(change: () => void, pane?: HTMLElement, side?: "left" | "right" | "bottom"): Promise<void> {
  if (!document.startViewTransition || !document.body.dataset.ready || matchMedia("(prefers-reduced-motion: reduce)").matches) return change();
  const move = ++lastMove;
  if (pane) pane.style.setProperty("view-transition-name", side!);
  const t = document.startViewTransition(change);
  t.ready.catch(() => {}); // a newer change took over
  void t.finished.finally(() => move === lastMove && document.querySelectorAll<HTMLElement>("[style*=view-transition-name]").forEach((el) => el.style.removeProperty("view-transition-name")));
  await t.updateCallbackDone;
}

let hideToast = 0;
export function toast(message: string) {
  document.querySelector(".toast")?.remove();
  document.body.append(h("div", { class: "toast", role: "status" }, message));
  clearTimeout(hideToast);
  hideToast = window.setTimeout(() => {
    const el = document.querySelector(".toast");
    el?.classList.add("gone");
    window.setTimeout(() => el?.remove(), 200);
  }, 5000);
}

/** A small modal. WKWebView has no reliable prompt(), so the app draws its own. Resolves to null on cancel. */
export function ask(title: string, o: { text?: string; input?: string; buttons: string[] }): Promise<{ button: string; value: string } | null> {
  return new Promise((resolve) => {
    const input = o.input === undefined ? null : h("input", { type: "text", value: o.input, spellcheck: "false" });
    let result: { button: string; value: string } | null = null;
    const pick = (button: string) => {
      result = { button, value: input?.value.trim() ?? "" };
      box.close();
    };
    const box = h(
      "dialog",
      { class: "ask", onclose: () => (box.remove(), resolve(result)) },
      h("h2", {}, title),
      o.text && h("p", {}, o.text),
      input,
      h("div", { class: "row" }, ...o.buttons.map((b, i) => h("button", { type: "button", class: i === 0 ? "primary" : "", onclick: () => pick(b) }, b))),
    );
    input?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        pick(o.buttons[0]);
      }
    });
    document.body.append(box);
    box.showModal();
    input?.select();
  });
}

/** Drag handle between panes. It writes a CSS variable, so all layout stays in style.css. */
export function splitter(o: { variable: string; min: number; max: () => number; unit: "px" | "%"; reset: number; key: string; measure: (at: number) => number; axis?: "x" | "y" }) {
  const set = (v: number, save = true) => {
    v = Math.max(o.min, Math.min(o.max(), v));
    document.documentElement.style.setProperty(o.variable, v + o.unit);
    el.setAttribute("aria-valuenow", String(Math.round(v)));
    if (save) localStorage.setItem(o.key, String(v));
  };
  const now = () => Number(localStorage.getItem(o.key) ?? o.reset);
  const y = o.axis === "y";
  const el = h("div", {
    class: y ? "splitter flat" : "splitter",
    role: "separator",
    "aria-orientation": y ? "horizontal" : "vertical",
    "aria-label": "Resize panes",
    tabindex: "0",
    title: "Drag to resize. Double-click to reset.",
    ondblclick: () => set(o.reset),
    onkeydown: (e: KeyboardEvent) => {
      const step = e.key === (y ? "ArrowDown" : "ArrowLeft") ? -2 : e.key === (y ? "ArrowUp" : "ArrowRight") ? 2 : 0;
      if (step) set(now() + step * (o.unit === "px" ? 8 : 1));
    },
    onpointerdown: (e: PointerEvent) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      document.body.classList.add("resizing");
      const move = (ev: PointerEvent) => set(o.measure(y ? ev.clientY : ev.clientX));
      el.addEventListener("pointermove", move);
      el.addEventListener("lostpointercapture", () => {
        el.removeEventListener("pointermove", move);
        document.body.classList.remove("resizing");
      }, { once: true });
    },
  });
  set(now(), false);
  return el;
}

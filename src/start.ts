import logo from "../src-tauri/icons/128x128@2x.png";
import { HOME, link } from "./about";
import { folderExists } from "./backend";
import { h, smooth, folderName, keyNames } from "./ui";

interface Recent {
  root: string;
  at: number;
}
const KEY = "recents";
const MAX = 8;
const load = (): Recent[] => {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};
const store = (list: Recent[]) => localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
export const remember = (root: string) => store([{ root, at: Date.now() }, ...load().filter((r) => r.root !== root)]);

const since = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
export function ago(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return since.format(-min, "minute");
  if (min < 60 * 24) return since.format(-Math.round(min / 60), "hour");
  return since.format(-Math.round(min / 60 / 24), "day");
}

/** The first screen: open a folder, or go on with a recent project. It lies over the editor, which keeps its layout. */
export class StartScreen {
  readonly element = h("section", { class: "start", "aria-label": "Start", hidden: true });

  constructor(private o: { pick: () => void; create: () => void; guide: () => void; about: () => void; open: (root: string) => void; current: () => string | null }) {
    window.addEventListener("keydown", (e) => e.key === "Escape" && this.shown && !document.querySelector("dialog[open]") && this.o.current() && this.hide());
  }
  get shown() {
    return !this.element.hidden;
  }
  private set(on: boolean) {
    this.element.hidden = !on;
    // Nothing behind the screen can take the focus.
    for (const el of document.querySelectorAll<HTMLElement>("#app > :not(.start)")) el.inert = on;
  }
  show() {
    this.draw();
    void smooth(() => {
      this.set(true);
      this.element.querySelector<HTMLElement>(".recent:not(:disabled), .primary")?.focus();
    });
  }
  hide() {
    if (this.shown) void smooth(() => this.set(false));
  }
  private draw() {
    const list = load();
    const current = this.o.current();
    const items = list.map((r) => {
      const name = folderName(r.root);
      const when = h("small", {}, r.root === current ? "open now" : ago(Date.now() - r.at));
      const open = h(
        "button",
        { type: "button", class: "recent", title: r.root, onclick: () => (r.root === current ? this.hide() : this.o.open(r.root)) },
        h("strong", {}, name),
        when,
        h("span", {}, r.root.replace(/^(\/Users\/[^/]+|[A-Z]:\\Users\\[^\\]+)/i, "~")),
      );
      void folderExists(r.root).then((there) => {
        if (there) return;
        open.disabled = true;
        when.textContent = "folder not found";
      }, () => {}); // no answer: leave the entry as it is
      const forget = h("button", { type: "button", class: "forget", title: "Remove from this list. The folder stays.", "aria-label": `Remove ${name} from the list`, onclick: () => (store(load().filter((x) => x.root !== r.root)), this.draw()) }, "×");
      return h("li", {}, open, forget);
    });
    this.element.replaceChildren(
      h(
        "div",
        { class: "start-box" },
        h("div", { class: "hello" }, h("img", { src: logo, alt: "" }), h("div", {}, h("h1", {}, "TexFarm"), h("p", {}, "LaTeX papers on your own computer."))),
        h("button", { type: "button", class: "primary big", onclick: this.o.pick }, "Open folder", h("kbd", {}, keyNames("⌘O"))),
        h("button", { type: "button", class: "big", title: "Start with a small paper that builds fast and gives a clean Word file", onclick: this.o.create }, "New paper", h("kbd", {}, keyNames("⌘N"))),
        h("button", { type: "button", class: "big", title: "A small LaTeX project that explains the app. Change it, build it and export it.", onclick: this.o.guide }, "Open the guide"),
        list.length ? h("h2", {}, "Recent projects") : h("p", { class: "hint" }, "Pick the folder that holds your .tex files. TexFarm finds the main document by itself. New here? The guide is a small paper to try everything with."),
        list.length > 0 && h("ul", {}, ...items),
        current && h("button", { type: "button", class: "back", onclick: () => this.hide() }, "Back to the editor"),
        h("footer", {}, "Made by SciFarmers, ", link(HOME), h("button", { type: "button", onclick: this.o.about }, "About TexFarm")),
      ),
    );
  }
}

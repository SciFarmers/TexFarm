import { openUrl } from "./backend";
import type { BibEntry, LabelPlace } from "./latex/project";
import { h, withCommand } from "./ui";

/** Where the card points to, in window coordinates. */
export interface Spot {
  left: number;
  top: number;
  bottom: number;
}

export const scholarUrl = (e: BibEntry) =>
  `https://scholar.google.com/scholar?${new URLSearchParams({ q: `${e.title || e.key} ${e.author.split(/\s+and\s+/)[0].split(",")[0]}`.trim() })}`;

let card: HTMLElement | null = null;
export function closeCard() {
  card?.remove();
  card = null;
}
window.addEventListener("pointerdown", (e) => card && !card.contains(e.target as Node) && closeCard(), true);
window.addEventListener("wheel", (e) => card && !card.contains(e.target as Node) && closeCard(), { capture: true, passive: true });
window.addEventListener("resize", closeCard);
window.addEventListener(
  "keydown",
  (e) => {
    if (!card || /^(Meta|Shift|Alt|Control)$/.test(e.key) || (withCommand(e) && e.key === "c")) return;
    if (e.key === "Escape" || !card.contains(document.activeElement)) closeCard();
  },
  true,
);

/** A small card next to the text. It never takes the focus, so typing goes on in the editor. */
function showCard(at: Spot, label: string, ...children: (Node | null)[]) {
  closeCard();
  const el = (card = h("div", { class: "card", role: "dialog", "aria-label": label }, ...children));
  document.body.append(el);
  const place = () => {
    const { offsetWidth: w, offsetHeight: height } = el;
    const below = at.bottom + 6 + height <= window.innerHeight - 8;
    el.style.left = `${Math.max(8, Math.min(at.left - 16, window.innerWidth - w - 8))}px`;
    el.style.top = `${below ? at.bottom + 6 : Math.max(8, at.top - 6 - height)}px`;
  };
  place();
  new ResizeObserver(place).observe(el); // an image arrives later
}

const action = (label: string, run: () => void, cls = "") => h("button", { type: "button", class: cls, onclick: () => (closeCard(), run()) }, label);
const people = (e: BibEntry) => {
  const names = e.author.split(/\s+and\s+/).filter(Boolean);
  return names.length > 4 ? `${names.slice(0, 3).join("; ")} et al.` : names.join("; ");
};

export function citeCard(at: Spot, keys: string[], find: (key: string) => BibEntry | undefined, o: { source: (key: string) => void; edit?: () => void; list?: () => void }) {
  const items = keys.map((key) => {
    const e = find(key);
    if (!e) return h("div", { class: "paper" }, h("strong", {}, key), h("p", {}, "This key is not in a .bib file of the project."));
    return h(
      "div",
      { class: "paper" },
      h("strong", {}, e.title || key),
      h("p", {}, [people(e), [e.journal, e.year].filter(Boolean).join(", ")].filter(Boolean).join(" · ")),
      h(
        "div",
        { class: "row" },
        action("Google Scholar", () => void openUrl(scholarUrl(e)), "primary"),
        e.doi && action("DOI", () => void openUrl(`https://doi.org/${encodeURI(e.doi)}`)),
        action("Show in .bib", () => o.source(key)),
      ),
    );
  });
  const more = [o.list && action("Go to the reference list", o.list), o.edit && action("Edit", o.edit)].filter((x) => !!x);
  showCard(at, "Citation", ...items, more.length ? h("div", { class: "row more" }, ...more) : null);
}

export function figureCard(at: Spot, name: string, load: (name: string, width: number) => Promise<HTMLElement>, o: { title?: string; caption?: string; actions: [string, () => void][] }) {
  const box = h("button", { type: "button", class: "thumb", title: "Click to enlarge", onclick: () => (closeCard(), void enlarge(name, load)) }, "Loading…");
  showCard(
    at,
    "Figure",
    o.title ? h("strong", {}, o.title) : null,
    box,
    h("p", { class: "caption" }, o.caption || name),
    h("div", { class: "row" }, ...o.actions.map(([label, run]) => action(label, run))),
  );
  load(name, 440).then(
    (el) => box.replaceChildren(el),
    () => ((box.textContent = `${name} was not found.`), (box.disabled = true)),
  );
}

export function labelCard(at: Spot, title: string, text: string, actions: [string, () => void][]) {
  showCard(at, "Reference", h("strong", {}, title), h("p", {}, text), h("div", { class: "row" }, ...actions.map(([label, run]) => action(label, run))));
}
/** A short list of actions under a button. */
export function menu(button: HTMLElement, items: { label: string; note: string; run: () => void }[]) {
  showCard(button.getBoundingClientRect(), "Menu", h("div", { class: "menu" }, ...items.map((i) => h("button", { type: "button", onclick: () => (closeCard(), i.run()) }, h("strong", {}, i.label), h("span", {}, i.note)))));
}
export const labelTitle = (p: LabelPlace, number?: string) => `${p.kind}${number ? ` ${number}` : ""}`;

async function enlarge(name: string, load: (name: string, width: number) => Promise<HTMLElement>) {
  const el = await load(name, Math.min(1600, window.innerWidth * 0.9));
  const box = h("dialog", { class: "zoom", "aria-label": name, onclick: () => box.close(), onclose: () => box.remove() }, el);
  document.body.append(box);
  box.showModal();
}

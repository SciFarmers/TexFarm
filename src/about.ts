import logo from "../src-tauri/icons/128x128@2x.png";
import { version } from "../package.json";
import { openUrl } from "./backend";
import { h } from "./ui";

export const HOME = "https://scifarmers.org";
export const PAGE = `${HOME}/tools/texfarm/`;

/** A web address that opens in the browser of the user. */
export const link = (url: string, text = url.replace(/^https:\/\/|\/$/g, "")) =>
  h("a", { href: url, title: url, onclick: (e: Event) => (e.preventDefault(), void openUrl(url)) }, text);

/** What this program is, and who made it. */
export function showAbout(licences: () => void) {
  const row = (name: string, value: Node | string) => [h("dt", {}, name), h("dd", {}, value)];
  const box: HTMLDialogElement = h(
    "dialog",
    { class: "ask about", "aria-label": "About TexFarm", onclose: () => box.remove() },
    h("div", { class: "hello" }, h("img", { src: logo, alt: "" }), h("div", {}, h("h1", {}, "TexFarm"), h("p", {}, `Version ${version}`))),
    h("p", {}, "A smart LaTeX editor for papers on your own computer, powered by an AI assistant and quick literature lookup. It is free for noncommercial use, and its source is public."),
    h("p", {}, "We are SciFarmers, an independent group of researchers, engineers, professors and students. We made TexFarm for our own papers, and we share it with everyone."),
    h(
      "dl",
      {},
      ...row("SciFarmers", link(HOME)),
      ...row("How to use it", link(PAGE)),
      ...row("Source and problems", link("https://github.com/SciFarmers/TexFarm")),
      ...row("Licence", link("https://polyformproject.org/licenses/noncommercial/1.0.0", "PolyForm Noncommercial 1.0.0")),
      ...row("Copyright", "2026 The SciFarmers Group"),
    ),
    h("div", { class: "row" }, h("button", { type: "button", onclick: licences }, "Licences"), h("button", { type: "button", class: "primary", autofocus: true, onclick: () => box.close() }, "Close")),
  );
  document.body.append(box);
  box.showModal();
}

import { checkUpdate, downloadUpdate, installUpdate, openUrl, restartApp } from "./backend";
import { PAGE } from "./about";
import { h, toast } from "./ui";

const DAY = 86_400_000;

const title = h("h2", {});
const text = h("p", {});
const go = h("button", { type: "button", class: "primary" });
const later = h("button", { type: "button", onclick: () => (panel.hidden = true) }, "Later");
const panel = h("aside", { class: "setup update", "aria-label": "New version", hidden: true }, title, text, h("div", { class: "update-buttons" }, later, go));

/** Stands beside the version at the bottom of the window. It looks for a new version, and shows when there is one. */
export const updateButton = h("button", { type: "button", class: "update-button" });
function mark(version: string | null) {
  updateButton.classList.toggle("ready", !!version);
  const label = version ? `Update to TexFarm ${version}` : "Check for updates";
  updateButton.title = label;
  updateButton.setAttribute("aria-label", label);
  updateButton.innerHTML = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.6 1.6v3.2h-3.2"/></svg>';
  if (version) updateButton.append(`Update to ${version}`);
}
mark(null);

/** `save` stores the open file and gives false when it could not. Then the app does not restart. */
function offer(version: string, save: () => Promise<boolean>) {
  mark(version);
  title.textContent = `TexFarm ${version} is here`;
  text.textContent = "Your papers and settings stay as they are.";
  go.textContent = "Update and restart";
  go.disabled = later.hidden = false;
  go.onclick = async () => {
    go.disabled = later.hidden = true;
    go.textContent = "Updating…";
    const install = async () => {
      go.disabled = later.hidden = true;
      if (!(await save())) {
        text.textContent = "The new version is ready. Save your file first, and then restart.";
        go.textContent = "Restart";
        go.disabled = later.hidden = false;
        go.onclick = () => void install().catch(failed);
        return;
      }
      await installUpdate();
      await restartApp();
    };
    const failed = (e: unknown) => {
      text.textContent = "The update did not work. You can download the new version from our page.";
      text.title = String(e);
      go.textContent = "Open the page";
      go.disabled = later.hidden = false;
      go.onclick = () => void openUrl(PAGE);
    };
    try {
      await downloadUpdate();
      await install();
    } catch (e) {
      failed(e);
    }
  };
  if (!panel.isConnected) document.body.append(panel);
  panel.hidden = false;
}

/** Look for a new version. Only `asked`, from the menu, gives an answer when there is none or no network. */
export async function lookForUpdate(save: () => Promise<boolean>, asked = false) {
  if (go.disabled) return; // an update is running
  updateButton.classList.add("busy");
  try {
    const version = await checkUpdate();
    if (version) offer(version, save);
    else if (asked) toast("You have the newest version of TexFarm.");
  } catch {
    if (asked) toast("Could not look for a new version. Check your internet connection.");
  } finally {
    updateButton.classList.remove("busy");
  }
}
/** At the start and then once a day, because people leave the app open. */
export function watchForUpdates(save: () => Promise<boolean>) {
  updateButton.onclick = () => void lookForUpdate(save, true);
  void lookForUpdate(save);
  setInterval(() => void lookForUpdate(save), DAY);
}

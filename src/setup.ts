import { installTool, toolProgress, toolStatus, type Tool } from "./backend";
import { h } from "./ui";

/** The programs that the app downloads by itself. A `later` one comes only when a paper needs it. `mb` is the size of the download. */
const TOOLS: Record<Tool, { name: string; job: string; mb: number; later?: boolean }> = {
  tectonic: { name: "Tectonic", job: "makes the PDF", mb: 22 },
  pandoc: { name: "Pandoc", job: "makes the Word file", mb: 47 },
  biber: { name: "Biber", job: "makes the references of this paper", mb: /Mac/.test(navigator.platform) ? 92 : 45, later: true },
};
const running = new Map<Tool, Promise<void>>();

interface Row {
  element: HTMLElement;
  bar: HTMLProgressElement;
  note: HTMLElement;
  retry: HTMLElement;
}
const rows = new Map<Tool, Row>();
const panel = h("aside", { class: "setup", "aria-label": "First start", hidden: true });

function row(tool: Tool): Row {
  const known = rows.get(tool);
  if (known) return known;
  const { name, job, mb } = TOOLS[tool];
  const bar = h("progress", { max: String(mb), "aria-label": `Download of ${name}` });
  const note = h("small", {});
  const retry = h("button", { type: "button", hidden: true, onclick: () => void install(tool).catch(() => {}) }, "Try again");
  const made = { element: h("div", { class: "setup-row" }, h("strong", {}, name), h("span", {}, job), bar, note, retry), bar, note, retry };
  rows.set(tool, made);
  if (!panel.isConnected) {
    panel.append(h("h2", {}, "Getting TexFarm ready"), h("p", {}, "This happens once. You can start to write now."));
    document.body.append(panel);
  }
  panel.append(made.element);
  return made;
}

/** Download a tool. A second call joins the download that is running. */
function install(tool: Tool): Promise<void> {
  const already = running.get(tool);
  if (already) return already;
  const { name, mb } = TOOLS[tool];
  const { bar, note, retry } = row(tool);
  panel.hidden = false;
  retry.hidden = true;
  bar.value = 0;
  note.textContent = `0 of ${mb} MB`;
  const timer = setInterval(async () => {
    const done = Math.min(mb, (await toolProgress(tool).catch(() => 0)) / 1e6);
    if (!running.has(tool)) return;
    bar.value = Math.max(bar.value, done);
    note.textContent = bar.value >= mb * 0.99 ? "Checking…" : `${Math.round(bar.value)} of ${mb} MB`;
  }, 400);
  const job = installTool(tool)
    .then(
      () => {
        bar.value = mb;
        note.textContent = "Ready";
      },
      (e) => {
        const why = /checksum/.test(String(e)) ? "The file was damaged on its way." : "Check your internet connection.";
        note.textContent = `The download failed. ${why}`;
        note.title = String(e);
        retry.hidden = false;
        throw new Error(`${name} could not be downloaded. ${why}`);
      },
    )
    .finally(() => {
      clearInterval(timer);
      running.delete(tool);
      if (!running.size && [...rows.values()].every((r) => r.note.textContent === "Ready")) setTimeout(() => (panel.hidden = running.size === 0), 2500);
    });
  running.set(tool, job);
  return job;
}

/** Resolves when the tool can run. It downloads it first if the computer does not have it. */
export async function need(tool: Tool): Promise<void> {
  if (running.has(tool) || !(await toolStatus())[tool]) await install(tool);
}
/** Get everything that is missing, without a question. */
export async function setUp() {
  const has = await toolStatus();
  for (const tool of Object.keys(TOOLS) as Tool[]) if (!has[tool] && !TOOLS[tool].later) install(tool).catch(() => {}); // the panel shows the error
}
// Back online: try again without a click.
window.addEventListener("online", () => rows.forEach((r, tool) => !r.retry.hidden && void install(tool).catch(() => {})));

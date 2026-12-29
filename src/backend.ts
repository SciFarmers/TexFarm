import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import * as dialog from "@tauri-apps/plugin-dialog";

export const inApp = "__TAURI_INTERNALS__" in window;

export interface CompileResult {
  ok: boolean;
  stopped: boolean;
  engine: string;
  ms: number;
  log: string;
  aux: string;
  /** A tool that this paper needs. Build again when it is here. */
  needs?: Tool | null;
}
export interface PdfPlace {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** In the app this is Tauri IPC. In a browser it is the dev server, which runs the same Rust code. */
async function call(cmd: string, args: Record<string, unknown>, raw = false): Promise<any> {
  if (inApp) return invoke(cmd, args);
  const r = await fetch(`/__call/${cmd}`, { method: "POST", body: JSON.stringify(args), headers: { "x-texfarm": "1" } });
  if (!r.ok) throw await r.text();
  return raw ? r.arrayBuffer() : r.json();
}

/** Backend for one open project. Errors are plain strings that can be shown to the user. */
export const openBackend = (root: string) => ({
  root,
  list: (): Promise<{ files: string[]; truncated: boolean }> => call("list_files", { root }),
  readText: (path: string): Promise<{ text: string; stamp: string }> => call("read_text", { root, path }),
  readSources: (): Promise<Record<string, string>> => call("read_sources", { root }),
  readBytes: (path: string): Promise<ArrayBuffer> => call("read_bytes", { root, path }, true),
  readPdf: (main: string): Promise<ArrayBuffer> => call("read_pdf", { root, main }, true),
  stat: (paths: string[]): Promise<(string | null)[]> => call("stat_files", { root, paths }),
  write: (path: string, text: string, expected: string | null): Promise<{ written: boolean; stamp: string }> =>
    call("write_text", { root, path, text, expected }),
  rename: (from: string, to: string): Promise<void> => call("rename_file", { root, from, to }),
  exportPdf: (main: string, dest: string): Promise<string> => call("export_pdf", { root, main, dest }),
  compile: (main: string, engine: string): Promise<CompileResult> => call("compile", { root, main, engine }),
  /** LaTeX files that the running build has downloaded, and the name of the last one. */
  buildProgress: (main: string): Promise<[files: number, last: string]> => call("build_progress", { root, main }),
  wordBegin: (main: string): Promise<{ main: string; aux: Record<string, string>; bbl: string }> => call("word_begin", { root, main }),
  wordFigure: (name: string, png: string): Promise<void> => call("word_figure", { root, name, png }),
  wordRender: (main: string, engine: string, tex: string): Promise<ArrayBuffer> => call("word_render", { root, main, engine, tex }, true),
  wordConvert: (tex: string): Promise<{ docx: string; skipped: string[]; formulas: string[] }> => call("word_convert", { root, tex }),
  wordSave: (dest: string, docx: string): Promise<string> => call("word_save", { root, dest, docx }),
  stop: (): Promise<void> => call("stop_compile", {}),
  sourceToPdf: (main: string, path: string, line: number): Promise<PdfPlace> => call("source_to_pdf", { root, main, path, line }),
  pdfToSource: (main: string, page: number, x: number, y: number): Promise<{ path: string; line: number }> =>
    call("pdf_to_source", { root, main, page, x, y }),
});
export type Backend = ReturnType<typeof openBackend>;

export interface TerminalSession {
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
}
/** Run a command in a terminal in the project folder. `output` gets an empty chunk when it ends. */
export async function openTerminal(root: string, command: string, cols: number, rows: number, output: (data: Uint8Array) => void): Promise<TerminalSession> {
  if (inApp) {
    const channel = new Channel<ArrayBuffer>((data) => output(new Uint8Array(data)));
    const id = await invoke<number>("term_open", { root, command, cols, rows, output: channel });
    return {
      write: (data) => void invoke("term_write", { id, data }),
      resize: (cols, rows) => void invoke("term_resize", { id, cols, rows }),
      close: () => void invoke("term_close", { id }),
    };
  }
  const hot = import.meta.hot!;
  const id = crypto.randomUUID();
  const send = (message: object) => hot.send("term:in", { id, message });
  const listen = (m: { id: string; data: string }) => {
    if (m.id !== id) return;
    output(Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0)));
    if (!m.data) hot.off("term:out", listen);
  };
  hot.on("term:out", listen);
  send({ root, command, cols, rows });
  return { write: (data) => send({ data }), resize: (cols, rows) => send({ cols, rows }), close: () => hot.send("term:close", { id }) };
}

/** Open a web page in the browser of the user. */
export async function openUrl(url: string): Promise<void> {
  if (inApp) await invoke("open_url", { url });
  else window.open(url, "_blank", "noopener");
}
export async function folderExists(root: string): Promise<boolean> {
  const [stamp] = await call("stat_files", { root, paths: ["."] });
  return !!stamp;
}

/** Folder given on the command line, or in ?project= in a browser. */
export async function startFolder(): Promise<string | null> {
  return inApp ? invoke("start_folder") : new URLSearchParams(location.search).get("project");
}
export async function pickFolder(): Promise<string | null> {
  if (inApp) return dialog.open({ directory: true, title: "Open a LaTeX project folder" });
  return prompt("Project folder (absolute path)");
}
/** Asks for a name and a place, and starts a small paper there. */
export async function newPaper(): Promise<string | null> {
  const folder = inApp ? await dialog.save({ title: "New paper", defaultPath: "My paper" }) : prompt("New paper (absolute path)");
  return folder && call("new_paper", { folder });
}
export type Tool = "tectonic" | "pandoc" | "biber";
/** Which programs this computer has. */
export const toolStatus = (): Promise<Record<Tool | "latexmk", boolean>> => call("tool_status", {});
export const installTool = (tool: Tool): Promise<void> => call("install_tool", { tool });
/** Bytes of a running download. */
export const toolProgress = (tool: Tool): Promise<number> => call("tool_progress", { tool });
/** The newer version of the app, or null. */
export const checkUpdate = (): Promise<string | null> => call("check_update", {});
/** Puts the guide into the home folder, if it is not there, and gives its path. */
export const openGuide = (): Promise<string> => call("open_guide", {});
export const downloadUpdate = (): Promise<void> => call("download_update", {});
/** On Windows this closes the app at once. */
export const installUpdate = (): Promise<void> => call("install_update", {});
export const restartApp = (): Promise<void> => call("restart_app", {});
export async function pickSavePath(name: string): Promise<string | null> {
  const ext = name.split(".").at(-1)!;
  if (inApp) return dialog.save({ defaultPath: name, filters: [{ name: ext === "docx" ? "Word" : "PDF", extensions: [ext] }] });
  return prompt("Save as (absolute path)");
}
export async function onMenu(handler: (id: string) => void) {
  if (inApp) await listen<string>("menu", (e) => handler(e.payload));
}
/** Runs `save` before the window closes. The window stays open when it returns false. */
export async function onClose(save: () => Promise<boolean>) {
  if (inApp) {
    const w = getCurrentWindow();
    await w.onCloseRequested(async (e) => {
      if (!(await save())) e.preventDefault();
    });
  }
}
export const closeWindow = () => (inApp ? getCurrentWindow().close() : undefined);
/** Size of the whole app, like the zoom of a browser. In a browser, its own zoom does this. */
export const setZoom = async (factor: number) => void (inApp && (await getCurrentWebview().setZoom(factor)));
export const setTitle = (t: string) => {
  document.title = t;
  if (inApp) void getCurrentWindow().setTitle(t);
};

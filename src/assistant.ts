import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { openTerminal, type TerminalSession } from "./backend";
import { h, toast } from "./ui";

/** Command line assistants that work in a folder. The user installs them and signs in; the app only starts them. */
const PROGRAMS: [name: string, command: string][] = [
  ["Claude Code", "claude"],
  ["Codex", "codex"],
  ["Gemini CLI", "gemini"],
  ["OpenCode", "opencode"],
  ["Shell", ""],
  ["Other…", "?"],
];

/** The colours of the app, with the standard terminal colours dark enough for a light background. */
const THEME = {
  background: "#fbfcfb",
  foreground: "#0f1415",
  cursor: "#197544",
  cursorAccent: "#ffffff",
  selectionBackground: "#fde9a6",
  black: "#0f1415",
  red: "#b42318",
  green: "#197544",
  yellow: "#8a6500",
  blue: "#1d5fa8",
  magenta: "#8a3ea0",
  cyan: "#0b7285",
  white: "#d9dddb",
  brightBlack: "#56605c",
  brightRed: "#d13b2e",
  brightGreen: "#23925a",
  brightYellow: "#a87b00",
  brightBlue: "#2f78c8",
  brightMagenta: "#a455bb",
  brightCyan: "#168aa0",
  brightWhite: "#ffffff",
};

export interface AssistantHooks {
  root: () => string | null;
  /** Text for the assistant about the selection, or about the build errors. Null when there is nothing. */
  selection: () => string | null;
  errors: () => string | null;
  /** The assistant reads files, so the open file must be on disk first. */
  save: () => Promise<boolean>;
}

export class Assistant {
  readonly element: HTMLElement;
  private term: Terminal | null = null;
  private fit = new FitAddon();
  private session: TerminalSession | null = null;
  private box = h("div", { class: "term" });
  private pick = h("select", { "aria-label": "Program", onchange: () => this.picked() }, ...PROGRAMS.map(([n, c]) => h("option", { value: c }, n)));
  private custom = h("input", { type: "text", placeholder: "command, e.g. aider --model …", "aria-label": "Command", spellcheck: "false", hidden: true, onchange: () => localStorage.setItem("ai-command", this.custom.value) });
  private startBtn = h("button", { type: "button", class: "primary", onclick: () => void (this.session ? this.stop() : this.start()) }, "Start");

  constructor(private hooks: AssistantHooks) {
    this.pick.value = localStorage.getItem("ai") ?? "claude";
    this.custom.value = localStorage.getItem("ai-command") ?? "";
    this.picked();
    const ask = (label: string, title: string, text: () => string | null, none: string) => h("button", { type: "button", title, onclick: () => void this.send(text(), none) }, label);
    this.element = h(
      "section",
      { class: "ai", "aria-label": "AI assistant" },
      h(
        "div",
        { class: "bar" },
        h("strong", {}, "AI assistant"),
        this.pick,
        this.custom,
        this.startBtn,
        h("span", { class: "grow" }),
        ask("Revise selection", "Put the selected lines into the assistant. You write the request and press Enter.", hooks.selection, "Select some text first."),
        ask("Fix build errors", "Put the build errors into the assistant. Press Enter to send.", hooks.errors, "The last build has no errors."),
      ),
      this.box,
    );
    this.box.addEventListener("focusin", () => void hooks.save());
    new ResizeObserver(() => this.box.clientHeight > 20 && this.term && this.fit.fit()).observe(this.box);
  }
  private picked() {
    localStorage.setItem("ai", this.pick.value);
    this.custom.hidden = this.pick.value !== "?";
  }

  async start() {
    const root = this.hooks.root();
    if (!root) return toast("Open a folder first.");
    const command = this.pick.value === "?" ? this.custom.value.trim() : this.pick.value;
    if (this.pick.value === "?" && !command) return this.custom.focus();
    if (!(await this.hooks.save()) || this.session) return;
    this.term?.dispose();
    this.fit = new FitAddon();
    const term = (this.term = new Terminal({
      fontFamily: "Menlo, Consolas, monospace",
      fontSize: 12.5,
      cursorBlink: true,
      scrollback: 5000,
      theme: THEME,
      // Many programs choose light text for a dark terminal. This darkens it until it can be read here.
      minimumContrastRatio: 4.5,
    }));
    term.loadAddon(this.fit);
    this.box.replaceChildren();
    term.open(this.box);
    this.fit.fit();
    try {
      const session: TerminalSession = await openTerminal(root, command, term.cols, term.rows, (data) => {
        if (data.length) return term.write(data);
        term.write("\r\n\x1b[2mThe program ended.\x1b[0m\r\n");
        if (this.session === session) this.ended();
      });
      this.session = session;
      term.onData((d) => session.write(d));
      term.onResize(({ cols, rows }) => session.resize(cols, rows));
      this.startBtn.textContent = "Stop";
      this.startBtn.classList.remove("primary");
      term.focus();
    } catch (e) {
      toast(String(e));
    }
  }
  private ended() {
    this.session = null;
    this.startBtn.textContent = "Start";
    this.startBtn.classList.add("primary");
  }
  stop() {
    this.session?.close();
    if (this.session) this.ended();
  }

  /** Paste text into the running program. The user always presses Enter, so nothing is sent without a look. */
  private async send(text: string | null, none: string) {
    if (!text) return toast(none);
    if (!this.session) {
      await this.start();
      return toast("The assistant is starting. Click again when it is ready.");
    }
    if (!(await this.hooks.save())) return;
    this.term!.paste(text);
    this.term!.focus();
  }
}

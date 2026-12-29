// Writes dist/licences.txt: the licence of every library that the app ships. Runs as part of `npm run build`.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MANIFEST = "src-tauri/Cargo.toml";
const run = (cmd, args) => execFileSync(cmd, args, { shell: cmd === "npm" && process.platform === "win32", encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
const texts = (dir) =>
  readdirSync(dir)
    .filter((f) => /^(licen[cs]e|copying|notice|copyright|unlicense)/i.test(f) && statSync(join(dir, f)).isFile())
    .sort()
    .map((f) => readFileSync(join(dir, f), "utf8").trim());

const items = [];
for (const dir of run("npm", ["ls", "--omit=dev", "--all", "--parseable"]).trim().split("\n").slice(1)) {
  const p = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const url = `https://www.npmjs.com/package/${p.name}/v/${p.version}`;
  items.push({ name: p.name, version: p.version, licence: p.license, url, texts: texts(dir) });
}
const target = ["--manifest-path", MANIFEST];
const triple = /host: (.*)/.exec(run("rustc", ["-vV"]))[1];
const shipped = new Set(run("cargo", ["tree", ...target, "-e", "normal", "--target", triple, "--prefix", "none", "-f", "{p}"]).split("\n").map((l) => l.split(" ").slice(0, 2).join(" ")));
for (const p of JSON.parse(run("cargo", ["metadata", ...target, "--format-version", "1"])).packages) {
  if (p.name === "texfarm" || !shipped.has(`${p.name} v${p.version}`)) continue;
  const url = `https://crates.io/crates/${p.name}/${p.version}`;
  items.push({ name: p.name, version: p.version, licence: p.license ?? "see its text", url, texts: texts(dirname(p.manifest_path)) });
}
const bundled = ["cmaps", "standard_fonts", "wasm", "iccs"].map((d) => ({ name: `PDF.js ${d}`, texts: texts(`node_modules/pdfjs-dist/${d}`) }));

// Print each different text once, with the libraries that use it.
const users = new Map();
for (const i of [...items, ...bundled]) for (const t of i.texts) users.set(t, [...(users.get(t) ?? []), i.name]);
const line = "=".repeat(78);
const out = [
  readFileSync("LICENSE", "utf8").trim(),
  `${line}\nACKNOWLEDGEMENTS\nThank you to everyone who writes and maintains the projects below.\n\nThis app contains these open-source libraries. None of them was changed.\nThe source of each one, also of those under MPL-2.0, is at the link beside it.\n\nTectonic and Pandoc are separate programs and not part of this app.\nThe app downloads their official releases on the first start and does not change them:\n  Tectonic (MIT, with parts under other open-source licences)\n    https://github.com/tectonic-typesetting/tectonic\n  Pandoc, copyright John MacFarlane (GPL-2.0 or later)\n    https://github.com/jgm/pandoc\n\nAssistants such as Claude Code are programs of their own makers. The app only starts them.\n`,
  ...items.map((i) => `${i.name} ${i.version} (${i.licence})\n  ${i.url}`),
  ...[...users].map(([t, names]) => `${line}\n${[...new Set(names)].join(", ")}\n${line}\n${t}`),
];
writeFileSync("dist/licences.txt", out.join("\n\n") + "\n");
console.log(`licences.txt: ${items.length} libraries, ${items.filter((i) => !i.texts.length).length} without a licence file of their own`);

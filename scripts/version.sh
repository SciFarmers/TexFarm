#!/bin/bash
# Sets the version of the app in every file that holds it:  scripts/version.sh 0.7.1
set -euo pipefail
cd "$(dirname "$0")/.."
new="${1:-}"
[[ "${new}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "usage: scripts/version.sh 0.7.1"; exit 2; }
node -e '
  const fs = require("fs"), next = process.argv[1], old = require("./package.json").version;
  const files = { "package.json": 1, "package-lock.json": 2, "src-tauri/tauri.conf.json": 1, "src-tauri/Cargo.toml": 1, "src-tauri/Cargo.lock": 1 };
  for (const [file, times] of Object.entries(files)) {
    let text = fs.readFileSync(file, "utf8"), from = 0;
    if (file.endsWith("Cargo.lock")) from = text.indexOf("name = \"texfarm\"");
    for (let i = 0; i < times; i++) {
      const at = text.indexOf(`"${old}"`, from);
      if (at < 0) throw new Error(`${file} does not hold ${old}`);
      text = text.slice(0, at) + `"${next}"` + text.slice(at + old.length + 2);
      from = at + 1;
    }
    fs.writeFileSync(file, text);
  }
  console.log(`${old} -> ${next}`);
' "${new}"

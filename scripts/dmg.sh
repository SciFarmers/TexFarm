#!/bin/bash
# Build the release .app and .dmg, and stop when the app holds a path of this computer.
set -euo pipefail
cd "$(dirname "$0")/.."
# Panic messages hold source paths. Without this, the app would show the name of the user who built it.
export RUSTFLAGS="--remap-path-prefix=${HOME}=/build ${RUSTFLAGS:-}"
# CI=true skips the Finder script that lays out the DMG window.
# With the private key of the team, the build also makes the signed file for the updates inside the app.
key="${TEXFARM_KEY:-${HOME}/.tauri/texfarm.key}"
signed=(--config '{}')
if [ -f "${key}" ]; then
    TAURI_SIGNING_PRIVATE_KEY=$(cat "${key}")
    export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TEXFARM_KEY_PASSWORD:-}"
    signed=(--config '{"bundle":{"createUpdaterArtifacts":true}}')
else
    echo "No key at ${key}: this build cannot be an update."
fi
CI=true npx tauri build --bundles app,dmg "${signed[@]}"
target="${CARGO_TARGET_DIR:-src-tauri/target}"
binary=$(find "${target}/release/bundle/macos" -path '*/MacOS/*' -type f)
if LC_ALL=C grep -qa -- "${HOME}" "${binary}"; then
    echo "the app contains the path ${HOME}" >&2
    exit 1
fi
# What the website serves: the .dmg for people, and the signed archive with latest.json for the app.
if [ -f "${key}" ]; then
    version=$(node -p 'require("./package.json").version')
    out="${target}/release/bundle/website"
    rm -rf "${out}" && mkdir -p "${out}"
    cp "${target}/release/bundle/dmg/TexFarm_${version}_aarch64.dmg" "${out}/"
    mv "${target}/release/bundle/macos/TexFarm.app.tar.gz" "${out}/TexFarm_${version}_aarch64.app.tar.gz"
    node -e '
      const [out, version, sig] = process.argv.slice(1), fs = require("fs");
      const url = `https://scifarmers.org/downloads/TexFarm_${version}_aarch64.app.tar.gz`;
      const platforms = { "darwin-aarch64": { url, signature: fs.readFileSync(sig, "utf8") } };
      fs.writeFileSync(`${out}/latest.json`, JSON.stringify({ version, platforms }, null, 2) + "\n");
    ' "${out}" "${version}" "${target}/release/bundle/macos/TexFarm.app.tar.gz.sig"
fi
# scripts/website.sh publishes only what was built from the committed source.
if [ -z "$(git status --porcelain)" ]; then git rev-parse HEAD; else echo "uncommitted source"; fi >"${target}/release/bundle/built-from.txt"
# The .dmg holds the app. A second copy here would show up in Spotlight and Launchpad beside the installed one.
rm -rf "${target}/release/bundle/macos/TexFarm.app"

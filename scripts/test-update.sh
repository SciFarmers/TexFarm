#!/bin/bash
# Tests the update inside the app for real: an old test app must refuse a changed archive, and then replace itself with the new version.
# It works on a copy, with its own key, identifier and local server, so it touches neither the installed app nor its settings. About 2 minutes.
set -euo pipefail
cd "$(dirname "$0")/.."
new=$(node -p 'require("./package.json").version')
old=0.0.1
port=4477
work=$(cd "$(mktemp -d)" && pwd -P)
app="${work}/installed/TexFarm.app"
server=
finish() {
    pkill -f "${app}/Contents/MacOS" || true
    [ -z "${server}" ] || kill "${server}" 2>/dev/null || true
    [ "${KEEP:-}" ] && echo "kept ${work}" || rm -rf "${work}"
    rm -rf ~/Library/WebKit/org.scifarmers.texfarm-probe ~/Library/Caches/org.scifarmers.texfarm-probe
}
trap finish EXIT
mkdir -p "${work}/www" "${work}/paper" "${work}/installed"
/bin/cp -cR . "${work}/copy" # a clone of APFS, so it is quick
cd "${work}/copy"
rm -rf src-tauri/target/release/bundle/macos
npx tauri signer generate --ci -p "" -w "${work}/key" >/dev/null 2>&1

WORK="${work}" PORT="${port}" node <<'JS'
const fs = require("fs"), { WORK, PORT } = process.env;
const conf = "src-tauri/tauri.conf.json", c = JSON.parse(fs.readFileSync(conf, "utf8"));
c.identifier += "-probe";
c.plugins.updater = { pubkey: fs.readFileSync(`${WORK}/key.pub`, "utf8").trim(), endpoints: [`http://127.0.0.1:${PORT}/latest.json`], dangerousInsecureTransportProtocol: true };
fs.writeFileSync(conf, JSON.stringify(c, null, 2));
// The test app clicks the button by itself, and writes what it sees.
const page = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), invoke = window.__TAURI_INTERNALS__.invoke;
  const write = (path, value) => invoke("write_text", { root: ${JSON.stringify(`${WORK}/paper`)}, path, text: JSON.stringify(value), expected: null });
  const version = await invoke("plugin:app|version");
  await wait(2500);
  const panel = document.querySelector(".update");
  await write("ran-" + version + ".json", { version, offer: panel?.innerText ?? null });
  const button = [...(panel?.querySelectorAll("button") ?? [])].find((b) => b.textContent.startsWith("Update"));
  button?.click();
  for (let i = 0; button && i < 40; i++) {
    await wait(500);
    if (/did not work/.test(panel.innerText)) return write("refused.json", { why: panel.querySelector("p").title });
  }
})()`;
const lib = "src-tauri/src/lib.rs", rust = fs.readFileSync(lib, "utf8"), mark = "        .invoke_handler(";
if (!rust.includes(mark)) throw new Error("lib.rs has changed: no place for the test code");
fs.writeFileSync(lib, rust.replace(mark, () => `        .setup(|app| {
            use tauri::Manager;
            let w = app.get_webview_window("main").unwrap();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(1));
                w.eval(r####"${page}"####).unwrap();
            });
            Ok(())
        })
${mark}`));
JS

build() { npx tauri build --bundles app "$@" >"${work}/build.log" 2>&1 || { tail -30 "${work}/build.log"; exit 1; }; }
bundle=src-tauri/target/release/bundle/macos
echo "Building ${new}, with its signed archive…"
TAURI_SIGNING_PRIVATE_KEY=$(cat "${work}/key") TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" build --config '{"bundle":{"createUpdaterArtifacts":true}}'
mv "${bundle}/TexFarm.app.tar.gz" "${work}/good.tar.gz"
WORK="${work}" PORT="${port}" NEW="${new}" SIG="${bundle}/TexFarm.app.tar.gz.sig" node -e '
  const fs = require("fs"), { WORK, PORT, NEW, SIG } = process.env;
  fs.writeFileSync(`${WORK}/www/latest.json`, JSON.stringify({ version: NEW, platforms: { "darwin-aarch64": { url: `http://127.0.0.1:${PORT}/app.tar.gz`, signature: fs.readFileSync(SIG, "utf8") } } }));'
rm -rf "${bundle}"
echo "Building the old app, ${old}…"
build --config "{\"version\":\"${old}\"}"
mv "${bundle}/TexFarm.app" "${app}"

node -e '
  const fs = require("fs"), [dir, port] = process.argv.slice(1);
  require("http").createServer((q, r) => fs.readFile(dir + q.url.split("?")[0], (e, d) => { r.statusCode = e ? 404 : 200; r.end(d); })).listen(+port, "127.0.0.1");
' "${work}/www" "${port}" &
server=$!
version() { plutil -extract CFBundleShortVersionString raw "${app}/Contents/Info.plist"; }
start() { TEXFARM_CACHE="${work}/cache" "${app}/Contents/MacOS/texfarm" "${work}/paper" >"${work}/app.log" 2>&1 & }
wait_for() { for _ in $(seq 40); do [ ! -f "${work}/paper/$1" ] || return 0; sleep 1; done; echo "FAILED: no $1"; ls "${work}/paper"; exit 1; }
printf '\\documentclass{article}\\begin{document}A\\end{document}\n' >"${work}/paper/main.tex"

cp "${work}/good.tar.gz" "${work}/www/app.tar.gz"
printf 'X' | dd of="${work}/www/app.tar.gz" bs=1 seek=2000000 conv=notrunc 2>/dev/null
start
wait_for refused.json
grep -q "signature" "${work}/paper/refused.json" || { cat "${work}/paper/refused.json"; exit 1; }
[ "$(version)" = "${old}" ] || { echo "FAILED: a changed archive was installed"; exit 1; }
echo "ok: a changed archive is refused"
pkill -f "${app}/Contents/MacOS" || true
sleep 1
rm -f "${work}"/paper/*.json

cp "${work}/good.tar.gz" "${work}/www/app.tar.gz"
start
wait_for "ran-${new}.json"
[ "$(version)" = "${new}" ] || { echo "FAILED: the app is still $(version)"; exit 1; }
codesign -v "${app}"
echo "ok: ${old} replaced itself with ${new} and started again"

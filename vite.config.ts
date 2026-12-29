import { execFile, spawn, type ChildProcess } from "node:child_process";
import { cpSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

const BRIDGE = `src-tauri/target/debug/examples/bridge${process.platform === "win32" ? ".exe" : ""}`;

/** Lets the page run in a normal browser: /__call/<command> runs the real Rust backend through examples/bridge.rs. */
function bridge(): Plugin {
  return {
    name: "bridge",
    configureServer(server) {
      // Terminals run as one long bridge process each, over the dev server's own socket.
      const terms = new Map<string, ChildProcess>();
      server.ws.on("term:in", ({ id, message }, client) => {
        let t = terms.get(id);
        if (!t) {
          t = spawn(BRIDGE, ["term"], { stdio: ["pipe", "pipe", "inherit"] });
          terms.set(id, t);
          t.stdout!.on("data", (d: Buffer) => client.send("term:out", { id, data: d.toString("base64") }));
          t.on("close", () => (terms.delete(id), client.send("term:out", { id, data: "" })));
          client.socket.on("close", () => t!.kill());
        }
        t.stdin!.write(JSON.stringify(message) + "\n");
      });
      server.ws.on("term:close", ({ id }) => void terms.get(id)?.stdin!.end());
      server.middlewares.use("/__call/", (req, res) => {
        // Only the page itself may call the backend, not another site that is open in the browser.
        if (req.headers["x-texfarm"] !== "1") return void res.writeHead(403).end();
        let body = "";
        req.setEncoding("utf8");
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const child = execFile(BRIDGE, [req.url!.slice(1)], { encoding: "buffer", maxBuffer: 1 << 28 }, (e, out, err) => {
            res.statusCode = e ? 500 : 200;
            res.end(e ? err.toString() || e.message : out);
          });
          child.stdin!.end(body);
        });
      });
    },
  };
}

/** PDF.js loads these at run time for some fonts and images. */
function pdfAssets(): Plugin {
  return {
    name: "pdf-assets",
    closeBundle() {
      for (const d of ["cmaps", "standard_fonts", "wasm", "iccs"]) cpSync(`node_modules/pdfjs-dist/${d}`, `dist/pdfjs/${d}`, { recursive: true });
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [bridge(), pdfAssets()],
  define: { __PDF_ASSETS__: JSON.stringify(command === "serve" ? "/node_modules/pdfjs-dist/" : "/pdfjs/") },
  server: { port: 5199, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  worker: { format: "es" },
  build: { target: "safari16.4", chunkSizeWarningLimit: 3000 },
  test: { include: ["tests/{unit,engines}/**/*.test.ts"] },
}) as any);

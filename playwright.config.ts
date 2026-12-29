import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  workers: 4,
  timeout: 15_000,
  use: { browserName: "webkit", baseURL: "http://localhost:5199", viewport: { width: 1440, height: 900 } },
  webServer: {
    command: "npm run dev",
    url: "http://localhost:5199",
    reuseExistingServer: true,
    env: { TEXFARM_CACHE: join(tmpdir(), "texfarm-e2e-cache"), TEXFARM_HOME: join(tmpdir(), "texfarm-e2e-home") }, // keeps the tests out of the folders of the user
  },
});

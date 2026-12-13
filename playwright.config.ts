import { defineConfig } from "@playwright/test";

const port = Number(process.env.TAPECHECK_PORT ?? 8787);

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  outputDir: ".data/playwright",
  use: { baseURL: `http://127.0.0.1:${port}/`, browserName: "chromium", headless: true },
  webServer: {
    command: `node scripts/serve.mjs dist ${port}`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 20_000,
  },
});

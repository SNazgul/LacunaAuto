import { defineConfig } from "@playwright/test";
import * as path from "node:path";

export default defineConfig({
  testDir: "./specs",
  outputDir: "../e2e-artifacts-pwa/tests",
  globalSetup: "./setup/publish-host.ts",
  timeout: 90_000,
  workers: 1,
  retries: 0,
  captureGitInfo: { commit: true, diff: false },
  reporter: [["list"], ["json", { outputFile: path.resolve(__dirname, "../pwa-e2e-report.json") }]],
  use: {
    browserName: "chromium",
    locale: "en-US",
  },
});

// Playwright configuration for the live suite: real browser -> Web proxy -> API -> isolated
// PostgreSQL. It is deliberately separate from playwright.config.ts. The plain suite expects the
// untouched eight Development fixtures, while the live suite runs against its own database that
// also carries the deterministic fixture rows, so the two must never share a database or a run.
//
// globalSetup starts the isolated PostgreSQL, the API, and the Web host on their own ports and
// verifies the catalog; globalTeardown removes them and writes the cleanup proof. See live/README
// notes in e2e/README.md.
import { defineConfig } from "@playwright/test";
import * as path from "node:path";
import { liveWebOrigin } from "./live-runtime";

const _liveBaseUrl = liveWebOrigin();

export default defineConfig({
  testDir: path.join(__dirname, "specs"),
  outputDir: path.join(__dirname, "..", "e2e-artifacts-live", "tests"),
  timeout: 180_000,
  // One worker: the live cases share one isolated database, and the container host this suite is
  // verified on runs a browser plus two .NET hosts plus PostgreSQL.
  workers: 1,
  // No retries: a live flake must surface as a failure so it can be reproduced, not be hidden.
  retries: 0,
  globalSetup: path.join(__dirname, "setup", "live-environment.ts"),
  globalTeardown: path.join(__dirname, "setup", "live-teardown.ts"),
  reporter: [
    ["list"],
    ["json", { outputFile: path.join(__dirname, "..", "live-e2e-report.json") }],
  ],
  use: {
    browserName: "chromium",
    headless: true,
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    // Same pinned locale as the plain suite: language detection and the localized labels the
    // live cases read depend on it.
    locale: "en-US",
    baseURL: _liveBaseUrl,
    screenshot: "off",
    video: "off",
    trace: "off",
  },
});

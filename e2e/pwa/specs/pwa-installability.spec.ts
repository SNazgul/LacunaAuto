import { expect, test } from "@playwright/test";
import * as fs from "node:fs";
import * as path from "node:path";

const devToolsProbe = "/.well-known/appspecific/com.chrome.devtools.json";

test("Release Web is installable and boots under service-worker control", async ({ page, context }) => {
  const origin = process.env.PWA_E2E_HOST;
  if (!origin) {
    throw new Error("Run npm run test:pwa to start the Release publish.");
  }

  const errors: string[] = [];
  const wasmResponses: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" && !message.location().url.endsWith(devToolsProbe)) {
      errors.push(message.text());
    }
  });
  page.on("requestfailed", request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
  page.on("response", response => {
    const { pathname } = new URL(response.url());
    if (response.status() >= 400 && pathname !== devToolsProbe) {
      errors.push(`${response.status()} ${response.url()}`);
    }
    if (pathname.startsWith("/_framework/") && pathname.endsWith(".wasm") && response.ok()) {
      wasmResponses.push(pathname);
    }
  });

  expect((await page.goto(origin))?.status()).toBe(200);
  expect(await page.evaluate(() => isSecureContext)).toBe(true);
  const manifestLink = page.locator('link[rel="manifest"]');
  await expect(manifestLink).toHaveCount(1);
  const manifestUrl = new URL(await manifestLink.getAttribute("href") ?? "", origin);
  expect(manifestUrl.origin).toBe(new URL(origin).origin);
  expect(manifestUrl.pathname).toMatch(/^\/manifest\.[a-z0-9]+\.webmanifest$/);

  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  const parsed = await cdp.send("Page.getAppManifest");
  const diagnostics = await cdp.send("Page.getInstallabilityErrors");
  expect(parsed.url).toBe(manifestUrl.href);
  expect(parsed.errors).toEqual([]);
  expect(diagnostics.installabilityErrors).toEqual([]);

  const manifestResponse = await page.request.get(manifestUrl.href);
  expect(manifestResponse.status()).toBe(200);
  expect(manifestResponse.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({
    name: "LacunaAuto",
    short_name: "Lacuna",
    start_url: "/",
    scope: "/",
    display: "standalone",
  });

  for (const size of [192, 512]) {
    const icon = manifest.icons?.find((candidate: { sizes?: string }) => candidate.sizes === `${size}x${size}`);
    expect(icon).toMatchObject({ src: expect.any(String), type: "image/png" });
    const url = new URL(icon.src, manifestUrl);
    expect(url.origin).toBe(manifestUrl.origin);
    expect(await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, url.href)).toEqual([size, size]);
  }

  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return { scope: registration?.scope, state: registration?.active?.state, script: registration?.active?.scriptURL };
  })).toEqual({ scope: origin, state: "activated", script: new URL("service-worker.js", origin).href });

  const bootScript = await page.locator('script[src*="_framework/blazor.web."]').getAttribute("src");
  expect(bootScript).toMatch(/^\/?_framework\/blazor\.web\.[a-z0-9]+\.js$/);
  const integrity = await page.evaluate(async () => {
    const importMap = JSON.parse(document.querySelector('script[type="importmap"]')?.textContent ?? "{}");
    const bootEntries = Object.entries<string>(importMap.integrity ?? {})
      .filter(([asset]) => /_framework\/(blazor\.web|dotnet)(\.[a-z0-9]+)?\.js$/.test(asset));
    return Promise.all(bootEntries.map(async ([asset, expected]) => {
      const response = await fetch(asset, { cache: "no-store" });
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await response.arrayBuffer()));
      return { asset, expected, actual: `sha256-${btoa(String.fromCharCode(...digest))}`, status: response.status };
    }));
  });
  expect(integrity.length).toBeGreaterThan(0);
  for (const entry of integrity) {
    expect(entry.status, entry.asset).toBe(200);
    expect(entry.actual, entry.asset).toBe(entry.expected);
  }

  const listing = page.locator(".listing-card");
  await expect(listing).toContainText("PwaFixture");
  await expect(page.locator("#blazor-error-ui")).toBeHidden();
  const firstBootWasmCount = wasmResponses.length;
  expect(firstBootWasmCount).toBeGreaterThan(0);

  expect((await page.reload())?.status()).toBe(200);
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
    .toBe(new URL("service-worker.js", origin).href);
  await expect(listing).toContainText("PwaFixture");
  await expect(page.locator("#blazor-error-ui")).toBeHidden();
  expect(wasmResponses.length).toBeGreaterThan(firstBootWasmCount);

  await page.evaluate(() => {
    const browser = window as Window & { Blazor: { navigateTo(path: string): void }; pwaMarker?: boolean };
    browser.pwaMarker = true;
    browser.Blazor.navigateTo("/lacuna-pwa-installability-check");
  });
  await expect(page.locator(".not-found-page h1")).toHaveText("Not found");
  expect(await page.evaluate(() => (window as Window & { pwaMarker?: boolean }).pwaMarker)).toBe(true);
  expect(errors).toEqual([]);

  fs.writeFileSync(path.resolve(__dirname, "../../e2e-artifacts-pwa/pwa-evidence.json"), JSON.stringify({
    manifestUrl: manifestUrl.href,
    diagnostics: diagnostics.installabilityErrors,
    serviceWorker: new URL("service-worker.js", origin).href,
    bootScript, integrity, firstBootWasmCount, reloadWasmCount: wasmResponses.length - firstBootWasmCount, errors,
  }, null, 2));
});

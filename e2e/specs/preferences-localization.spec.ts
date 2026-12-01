import { test, expect, type Page } from "@playwright/test";
import { gotoApp, seedPreferences, clearPreferences, readPreferences, DEFAULT_PREFERENCES, normalizeSpaces, absoluteUrl } from "../helpers/app";

const UKRAINE_PREFS = { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" };
const RUSSIA_PREFS = { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" };
const MIXED_UK_FORMAT = { Language: "en", RegionalFormat: "uk-UA", CurrencyCode: "UAH" };
const MIXED_US_FORMAT = { Language: "ru", RegionalFormat: "en-US", CurrencyCode: "UAH" };

// The year-range label/error tests do not depend on catalog content, so the listings
// routes are mocked with an empty published catalog.
async function mockEmptyListings(page: Page) {
  await page.route("**/api/listings/makes", async route => {
    await route.fulfill({ json: [] });
  });
  await page.route("**/api/listings/models*", async route => {
    await route.fulfill({ json: [] });
  });
  await page.route("**/api/listings/locations", async route => {
    await route.fulfill({ json: [] });
  });
  await page.route("**/api/listings/page*", async route => {
    await route.fulfill({ json: { items: [], page: 1, pageSize: 8, totalCount: 0, totalPages: 0 } });
  });
}

async function assertYearRangeLabelsAndErrors(
  page: Page,
  groupLabel: string,
  fromLabel: string,
  toLabel: string,
  formatError: string,
  invertedError: string,
) {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  await expect(page.getByRole("group", { name: groupLabel })).toBeVisible();

  const yearFrom = page.getByRole("textbox", { name: fromLabel });
  const yearTo = page.getByRole("textbox", { name: toLabel });
  await expect(yearFrom).toBeVisible();
  await expect(yearTo).toBeVisible();

  for (const locator of [yearFrom, yearTo]) {
    const bounds = await locator.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport!.width);
    expect(bounds!.width).toBeGreaterThanOrEqual(40);
  }

  const yearError = page.locator("#listings-year-range-error");

  await yearFrom.fill("1885");
  await yearFrom.blur();
  await expect(yearError).toBeVisible();
  expect(normalizeSpaces(await yearError.innerText())).toBe(formatError);
  await expect(yearFrom).toHaveAttribute("aria-invalid", "true");
  await expect(yearFrom).toHaveAttribute("aria-describedby", "listings-year-range-error");
  await expect(yearFrom).toHaveValue("1885");

  await yearFrom.fill("2022");
  await yearFrom.press("Enter");
  await expect(yearError).toHaveCount(0);

  await yearTo.fill("2021");
  await yearTo.blur();
  await expect(yearError).toBeVisible();
  expect(normalizeSpaces(await yearError.innerText())).toBe(invertedError);
  await expect(yearTo).toHaveAttribute("aria-invalid", "true");
}

// The app has no preferences UI yet (see README "Not covered"), so preferences
// are seeded through the same localStorage key the app itself writes
// (LocalStorageUserPreferencesService). The browser locale is pinned to en-US
// by playwright.config.ts (use.locale), which makes first-run detection
// deterministic.
test.describe("Localization and persisted preferences", () => {
  test("first run persists detected preferences", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");

    const prefs = await readPreferences(page);
    expect(prefs === null).toBe(false);
    expect(prefs!.Language).toBe("en");
    expect(prefs.RegionalFormat).toBe("en-US");
    expect(prefs.CurrencyCode).toBe("USD");
  });

  test("preferences persist across a plain reload", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await seedPreferences(page, UKRAINE_PREFS, ".home-page");
    expect(normalizeSpaces(await page.locator(".search-placeholder").innerText())).toBe("Пошук");

    // No seeding on the second load: the persisted value must survive and still
    // drive the rendered strings.
    await page.reload({ waitUntil: "load" });
    await page.waitForSelector(".home-page", { timeout: 30_000 });
    const prefs = await readPreferences(page);
    expect(prefs!.Language).toBe("uk");
    expect(prefs.RegionalFormat).toBe("uk-UA");
    expect(prefs.CurrencyCode).toBe("UAH");
    expect(normalizeSpaces(await page.locator(".search-placeholder").innerText())).toBe("Пошук");
    expect(normalizeSpaces(await page.locator(".badge-new").first().innerText()).toLowerCase()).toBe("щойно додано");
  });

  test("uk language switches UI strings", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await seedPreferences(page, UKRAINE_PREFS, ".home-page");

    expect(normalizeSpaces(await page.locator(".search-placeholder").innerText())).toBe("Пошук");
    expect(normalizeSpaces(await page.locator(".badge-new").first().innerText()).toLowerCase()).toBe("щойно додано");

    await page.goto(absoluteUrl("/listings"));
    await page.waitForSelector(".listings-page", { timeout: 30_000 });
    await expect(page.getByRole("combobox", { name: "Сортування за роком моделі" })).toBeVisible();
    expect(normalizeSpaces(await page.locator("#listings-sort-filter option:checked").innerText())).toBe("Порядок за замовчуванням");
    expect(normalizeSpaces(await page.locator(".result-count").innerText())).toBe("8 результатів");
    await expect(page.locator("#listings-fuel-filter option")).toHaveText(["Усе паливо", "Бензин", "Дизель", "Електро", "Гібрид"]);
    await expect(page.locator("#listings-transmission-filter option")).toHaveText(["Усі коробки", "Автомат", "Механіка"]);

    // The 404 page is localized too.
    await gotoApp(page, "/definitely-not-a-page", ".not-found-page");
    expect(normalizeSpaces(await page.locator(".not-found-page h1").innerText())).toBe("Не знайдено");
  });

  test("ru language switches UI strings", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await seedPreferences(page, RUSSIA_PREFS, ".home-page");

    expect(normalizeSpaces(await page.locator(".search-placeholder").innerText())).toBe("Поиск");
    expect(normalizeSpaces(await page.locator(".badge-new").first().innerText()).toLowerCase()).toBe("только добавлено");

    await gotoApp(page, "/listings", ".listings-page");
    await expect(page.locator("#listings-fuel-filter option")).toHaveText(["Все виды топлива", "Бензин", "Дизель", "Электро", "Гибрид"]);
    await expect(page.locator("#listings-transmission-filter option")).toHaveText(["Все коробки", "Автомат", "Механика"]);

    await gotoApp(page, "/definitely-not-a-page", ".not-found-page");
    expect(normalizeSpaces(await page.locator(".not-found-page h1").innerText())).toBe("Не найдено");
  });

  test("uk 390px sort selector shows distinct year directions and keeps controls in viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoApp(page, "/listings", ".listings-page");
    await seedPreferences(page, UKRAINE_PREFS, ".listings-page");

    const sortFilter = page.getByRole("combobox", { name: "Сортування за роком моделі" });
    const makeFilter = page.locator("#listings-make-filter");
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();

    const assertControlsWithinViewport = async () => {
      const sortBounds = await sortFilter.boundingBox();
      const makeBounds = await makeFilter.boundingBox();
      expect(sortBounds).not.toBeNull();
      expect(makeBounds).not.toBeNull();
      expect(sortBounds!.x).toBeGreaterThanOrEqual(0);
      expect(sortBounds!.x + sortBounds!.width).toBeLessThanOrEqual(viewport!.width);
      expect(makeBounds!.x).toBeGreaterThanOrEqual(0);
      expect(makeBounds!.x + makeBounds!.width).toBeLessThanOrEqual(viewport!.width);
      expect(
        sortBounds!.x + sortBounds!.width <= makeBounds!.x
          || makeBounds!.x + makeBounds!.width <= sortBounds!.x
          || sortBounds!.y + sortBounds!.height <= makeBounds!.y
          || makeBounds!.y + makeBounds!.height <= sortBounds!.y
      ).toBe(true);
    };

    await expect(sortFilter.locator("option")).toHaveText([
      "Порядок за замовчуванням",
      "Новіші спочатку",
      "Старіші спочатку",
    ]);

    await sortFilter.selectOption("year-desc");
    await expect(sortFilter.locator("option:checked")).toHaveText("Новіші спочатку");
    await assertControlsWithinViewport();

    await sortFilter.selectOption("year-asc");
    await expect(sortFilter.locator("option:checked")).toHaveText("Старіші спочатку");
    await assertControlsWithinViewport();
  });

  test("ru 390px sort selector shows distinct year directions and keeps controls in viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoApp(page, "/listings", ".listings-page");
    await seedPreferences(page, RUSSIA_PREFS, ".listings-page");

    const sortFilter = page.getByRole("combobox", { name: "Сортировка по году модели" });
    const makeFilter = page.locator("#listings-make-filter");
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();

    const assertControlsWithinViewport = async () => {
      const sortBounds = await sortFilter.boundingBox();
      const makeBounds = await makeFilter.boundingBox();
      expect(sortBounds).not.toBeNull();
      expect(makeBounds).not.toBeNull();
      expect(sortBounds!.x).toBeGreaterThanOrEqual(0);
      expect(sortBounds!.x + sortBounds!.width).toBeLessThanOrEqual(viewport!.width);
      expect(makeBounds!.x).toBeGreaterThanOrEqual(0);
      expect(makeBounds!.x + makeBounds!.width).toBeLessThanOrEqual(viewport!.width);
      expect(
        sortBounds!.x + sortBounds!.width <= makeBounds!.x
          || makeBounds!.x + makeBounds!.width <= sortBounds!.x
          || sortBounds!.y + sortBounds!.height <= makeBounds!.y
          || makeBounds!.y + makeBounds!.height <= sortBounds!.y
      ).toBe(true);
    };

    await expect(sortFilter.locator("option")).toHaveText([
      "Порядок по умолчанию",
      "Новые сначала",
      "Старые сначала",
    ]);

    await sortFilter.selectOption("year-desc");
    await expect(sortFilter.locator("option:checked")).toHaveText("Новые сначала");
    await assertControlsWithinViewport();

    await sortFilter.selectOption("year-asc");
    await expect(sortFilter.locator("option:checked")).toHaveText("Старые сначала");
    await assertControlsWithinViewport();
  });

  test("uk 390px year range labels and inline errors are localized", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockEmptyListings(page);

    await gotoApp(page, "/listings", ".listings-page");
    await seedPreferences(page, UKRAINE_PREFS, ".listings-page");

    await assertYearRangeLabelsAndErrors(
      page,
      "Рік випуску",
      "Від року",
      "До року",
      "Вкажіть рік від 1886 до 9999.",
      "Початковий рік має бути раніше за кінцевий.",
    );
  });

  test("ru 390px year range labels and inline errors are localized", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockEmptyListings(page);

    await gotoApp(page, "/listings", ".listings-page");
    await seedPreferences(page, RUSSIA_PREFS, ".listings-page");

    await assertYearRangeLabelsAndErrors(
      page,
      "Год выпуска",
      "С года",
      "По год",
      "Укажите год от 1886 до 9999.",
      "Начальный год должен быть раньше конечного.",
    );
  });

  test("uk regional format changes separators but not currency", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await seedPreferences(page, UKRAINE_PREFS, ".home-page");

    // The listing price keeps its own currency (USD) even when CurrencyCode is UAH.
    expect(normalizeSpaces(await page.locator(".listing-card .price").first().innerText())).toBe("45 000 USD");
  });

  test("language, regional format and currency are independent", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await seedPreferences(page, MIXED_UK_FORMAT, ".home-page");

    // English strings despite uk regional format...
    expect(normalizeSpaces(await page.locator(".search-placeholder").innerText())).toBe("Search");
    // ...with uk number separators and no currency relabeling.
    expect(normalizeSpaces(await page.locator(".listing-card .price").first().innerText())).toBe("45 000 USD");
  });

  test("ru language with en regional format keeps en separators", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await seedPreferences(page, MIXED_US_FORMAT, ".home-page");

    expect(normalizeSpaces(await page.locator(".search-placeholder").innerText())).toBe("Поиск");
    expect(normalizeSpaces(await page.locator(".listing-card .price").first().innerText())).toBe("45,000 USD");
  });

  test("clearing preferences re-detects from the browser locale", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await seedPreferences(page, UKRAINE_PREFS, ".home-page");
    expect(normalizeSpaces(await page.locator(".search-placeholder").innerText())).toBe("Пошук");

    await clearPreferences(page, ".home-page");
    const prefs = await readPreferences(page);
    expect(prefs!.Language).toBe("en");
    expect(prefs.RegionalFormat).toBe("en-US");
    expect(normalizeSpaces(await page.locator(".search-placeholder").innerText())).toBe("Search");
  });
});

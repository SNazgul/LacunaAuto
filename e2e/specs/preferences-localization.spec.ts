import { test, expect, type Locator, type Page } from "@playwright/test";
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

// --- Mobile filter panel (below the 1024px desktop breakpoint) ------------------------------
// The header keeps the search field, the sort selector and the Filters trigger; every other
// filter control — Make included, as well as the whole year group — belongs to the filter panel.
// At mobile widths that panel is a full-screen modal with `display: none` while it is closed, so
// its controls are hidden rather than merely off-screen, and the header behind the open modal is
// inert and cannot be sorted. Sorting therefore happens with the panel closed, and the panel is
// reopened through its localized trigger whenever a panel control has to be measured.
type MobileStrings = {
  label: string;
  trigger: string;
  apply: string;
  make: string;
  sort: string;
  defaultOption: string;
  newestOption: string;
  oldestOption: string;
  lowestMileageOption: string;
  highestMileageOption: string;
  yearGroup: string;
  yearFrom: string;
  yearTo: string;
  yearFormatError: string;
  yearInvertedError: string;
};

const UK_MOBILE: MobileStrings = {
  label: "uk",
  trigger: "Фільтри",
  apply: "Показати результати",
  make: "Марка",
  sort: "Сортування оголошень",
  defaultOption: "Порядок за замовчуванням",
  newestOption: "Новіші спочатку",
  oldestOption: "Старіші спочатку",
  lowestMileageOption: "Менший пробіг спочатку",
  highestMileageOption: "Більший пробіг спочатку",
  yearGroup: "Рік випуску",
  yearFrom: "Від року",
  yearTo: "До року",
  yearFormatError: "Вкажіть рік від 1886 до 9999.",
  yearInvertedError: "Початковий рік має бути раніше за кінцевий.",
};

const RU_MOBILE: MobileStrings = {
  label: "ru",
  trigger: "Фильтры",
  apply: "Показать результаты",
  make: "Марка",
  sort: "Сортировка объявлений",
  defaultOption: "Порядок по умолчанию",
  newestOption: "Новые сначала",
  oldestOption: "Старые сначала",
  lowestMileageOption: "Меньший пробег сначала",
  highestMileageOption: "Больший пробег сначала",
  yearGroup: "Год выпуска",
  yearFrom: "С года",
  yearTo: "По год",
  yearFormatError: "Укажите год от 1886 до 9999.",
  yearInvertedError: "Начальный год должен быть раньше конечного.",
};

const filterPanel = (page: Page): Locator => page.locator("#listings-filter-panel");
const filterTrigger = (page: Page): Locator => page.locator(".filter-trigger");
const makeFilter = (page: Page): Locator => page.locator("#listings-make-filter");

const openFilterPanel = async (page: Page, strings: MobileStrings): Promise<void> => {
  await expect(filterTrigger(page), `${strings.label} mobile filter trigger is visible`).toBeVisible();
  await expect(filterTrigger(page), `${strings.label} filter trigger name`).toHaveAccessibleName(strings.trigger);
  await filterTrigger(page).click();
  await expect(filterPanel(page), `${strings.label} filter panel opens`).toBeVisible();
  await expect(filterTrigger(page), `${strings.label} trigger reports an open panel`)
    .toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".page-header"), `${strings.label} header is inert behind the open panel`)
    .toHaveAttribute("inert");
};

// The panel is closed through its own localized primary action rather than Escape, so the close
// path exercised here is the one the mobile layout offers in the locale under test.
const closeFilterPanel = async (page: Page, strings: MobileStrings): Promise<void> => {
  await filterPanel(page).getByRole("button", { name: strings.apply, exact: true }).click();
  await expect(filterPanel(page), `${strings.label} localized action closes the panel`).toBeHidden();
  await expect(filterTrigger(page), `${strings.label} trigger reports a closed panel`)
    .toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".page-header"), `${strings.label} header is reachable again after closing`)
    .not.toHaveAttribute("inert");
};

async function assertSortDirectionsAndViewport(page: Page, strings: MobileStrings) {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  const sortFilter = page.getByRole("combobox", { name: strings.sort });
  const make = makeFilter(page);

  await expect(page.locator(".page-header").locator("#listings-sort-filter"),
    `${strings.label} sort selector stays in the header`).toHaveCount(1);
  await expect(filterPanel(page), `${strings.label} filter panel starts closed`).toBeHidden();
  await expect(make, `${strings.label} make control is rendered inside the panel`).toHaveCount(1);
  await expect(make, `${strings.label} make control is hidden while the panel is closed`).toBeHidden();

  await expect(sortFilter.locator("option")).toHaveText([
    strings.defaultOption,
    strings.newestOption,
    strings.oldestOption,
    strings.lowestMileageOption,
    strings.highestMileageOption,
  ]);

  for (const direction of [
    { value: "year-desc", option: strings.newestOption },
    { value: "year-asc", option: strings.oldestOption },
    { value: "mileage-asc", option: strings.lowestMileageOption },
    { value: "mileage-desc", option: strings.highestMileageOption },
  ]) {
    // The header is inert while the modal is open, so the sort change is made with the panel closed.
    await sortFilter.selectOption(direction.value);
    await expect(sortFilter, `${strings.label} ${direction.value} is the applied sort`)
      .toHaveValue(direction.value);
    await expect(sortFilter.locator("option:checked"), `${strings.label} ${direction.value} option label`)
      .toHaveText(direction.option);

    const sortBounds = await sortFilter.boundingBox();
    expect(sortBounds, `${strings.label} sort bounds after ${direction.value}`).not.toBeNull();
    expect(sortBounds!.x, `${strings.label} sort left edge after ${direction.value}`)
      .toBeGreaterThanOrEqual(0);
    expect(sortBounds!.x + sortBounds!.width, `${strings.label} sort right edge after ${direction.value}`)
      .toBeLessThanOrEqual(viewport!.width);

    // Make is in the modal, so it is measured with the panel open; the header sort and the modal
    // panel intentionally overlap in that state and are not compared against each other.
    await openFilterPanel(page, strings);
    await expect(make, `${strings.label} make control name`).toHaveAccessibleName(strings.make);
    const makeBounds = await make.boundingBox();
    expect(makeBounds, `${strings.label} make bounds after ${direction.value}`).not.toBeNull();
    expect(makeBounds!.x, `${strings.label} make left edge after ${direction.value}`)
      .toBeGreaterThanOrEqual(0);
    expect(makeBounds!.x + makeBounds!.width, `${strings.label} make right edge after ${direction.value}`)
      .toBeLessThanOrEqual(viewport!.width);

    // Closing restores the header so the next sort direction can be selected.
    await closeFilterPanel(page, strings);
    await expect(make, `${strings.label} make control is hidden again after closing`).toBeHidden();
  }
}

async function assertYearRangeLabelsAndErrors(page: Page, strings: MobileStrings) {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  // The year group is part of the panel at this width, so the panel has to be open before any of
  // its labels, fields, or errors can be reached.
  await openFilterPanel(page, strings);

  await expect(page.getByRole("group", { name: strings.yearGroup })).toBeVisible();

  const yearFrom = page.getByRole("textbox", { name: strings.yearFrom });
  const yearTo = page.getByRole("textbox", { name: strings.yearTo });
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
  expect(normalizeSpaces(await yearError.innerText())).toBe(strings.yearFormatError);
  await expect(yearFrom).toHaveAttribute("aria-invalid", "true");
  await expect(yearFrom).toHaveAttribute("aria-describedby", "listings-year-range-error");
  await expect(yearFrom).toHaveValue("1885");

  await yearFrom.fill("2022");
  await yearFrom.press("Enter");
  await expect(yearError).toHaveCount(0);

  await yearTo.fill("2021");
  await yearTo.blur();
  await expect(yearError).toBeVisible();
  expect(normalizeSpaces(await yearError.innerText())).toBe(strings.yearInvertedError);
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
    await expect(page.getByRole("combobox", { name: "Сортування оголошень" })).toBeVisible();
    await expect(page.locator("#listings-sort-filter option")).toHaveText([
      "Порядок за замовчуванням",
      "Новіші спочатку",
      "Старіші спочатку",
      "Менший пробіг спочатку",
      "Більший пробіг спочатку",
    ]);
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

  test("uk 390px sort selector shows distinct year and mileage directions and keeps controls in viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoApp(page, "/listings", ".listings-page");
    await seedPreferences(page, UKRAINE_PREFS, ".listings-page");

    await assertSortDirectionsAndViewport(page, UK_MOBILE);
  });

  test("ru 390px sort selector shows distinct year and mileage directions and keeps controls in viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoApp(page, "/listings", ".listings-page");
    await seedPreferences(page, RUSSIA_PREFS, ".listings-page");

    await assertSortDirectionsAndViewport(page, RU_MOBILE);
  });

  test("uk 390px year range labels and inline errors are localized", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockEmptyListings(page);

    await gotoApp(page, "/listings", ".listings-page");
    await seedPreferences(page, UKRAINE_PREFS, ".listings-page");

    await assertYearRangeLabelsAndErrors(page, UK_MOBILE);
  });

  test("ru 390px year range labels and inline errors are localized", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockEmptyListings(page);

    await gotoApp(page, "/listings", ".listings-page");
    await seedPreferences(page, RUSSIA_PREFS, ".listings-page");

    await assertYearRangeLabelsAndErrors(page, RU_MOBILE);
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

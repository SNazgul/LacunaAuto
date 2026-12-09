import { test, expect } from "@playwright/test";
import { gotoApp, ensurePreferences, DEFAULT_PREFERENCES, normalizeSpaces, allDisabled, waitForAppReady } from "../helpers/app";

// Card payloads the mocked feed can repeat. Their ids stay clear of the Development seed, so a
// silent fallback to real seed data would change what these cases see.
const apiCard = (id: number) => ({
  id, make: "API Motors", model: `Model ${id}`, trimOrVariant: null,
  year: 2024, price: 1000 + id, originalCurrencyCode: "USD", mileage: 1000,
  fuelType: "Petrol", transmission: "Manual", location: "API location",
  imageUrl: null, isNew: false,
});

// The paged envelope the listings route answers with: one window plus the totals of the whole catalog.
const pagedFeed = (windowSize: number, totalCount: number) => ({
  items: Array.from({ length: windowSize }, (_, index) => apiCard(500 + index)),
  page: 1,
  pageSize: windowSize,
  totalCount,
  totalPages: Math.ceil(totalCount / windowSize),
});

test.describe("Home screen", () => {
  test("search control is a named control that navigates to listings", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".home-page");

    const search = page.locator(".search-bar");
    await expect(search, "the search affordance names itself").toHaveAccessibleName("Search");
    await expect(search, "it names the listings route as its destination").toHaveAttribute("href", /\/listings$/);

    await search.click();
    await expect(page).toHaveURL(/\/listings$/);
    await waitForAppReady(page, ".listings-page");
  });

  test("search control activates from the keyboard", async ({ page }) => {
    // A phone width and the desktop width: the control is the first target in the tab order in both.
    for (const viewportSize of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewportSize);
      await gotoApp(page, "/", ".home-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".home-page");

      await page.keyboard.press("Tab");
      await expect(page.locator(".search-bar"), `Tab reaches the search control at ${viewportSize.width}px`)
        .toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page, `Enter activates it at ${viewportSize.width}px`).toHaveURL(/\/listings$/);
      await waitForAppReady(page, ".listings-page");
      // The search control goes to the listings screen only: it never opens the filter panel.
      await expect(page.locator("#listings-filter-panel")).not.toHaveAttribute("aria-modal");
      await expect(page.locator(".filter-backdrop")).toHaveCount(0);
    }
  });

  test("filters control is enabled, named, and opens the Listings filters below the desktop breakpoint", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoApp(page, "/", ".home-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".home-page");

    await expect(page.locator("button.filter-button"), "the control is a real button").toHaveCount(1);
    expect(await allDisabled(page, "button.filter-button"), "the control is operable").toBe(false);
    await expect(page.locator("button.filter-button"), "its accessible name is localized")
      .toHaveAccessibleName("Filter");

    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(page.locator("button.filter-button"), "Tab reaches the filter control").toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/listings$/);
    await waitForAppReady(page, ".listings-page");

    // The listings screen owns the filter set and brings it forward as its own full-screen panel.
    await expect(page.locator("#listings-filter-panel")).toBeVisible();
    await expect(page.locator("#listings-filter-panel")).toHaveAttribute("role", "dialog");
    await expect(page.locator("#listings-filter-panel")).toHaveAttribute("aria-modal", "true");
    await expect(page.locator(".filter-trigger")).toHaveAttribute("aria-expanded", "true");
  });

  test("filters control lands on the persistent Listings sidebar at desktop width", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/", ".home-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".home-page");

    await page.locator("button.filter-button").click();
    await expect(page).toHaveURL(/\/listings$/);
    await waitForAppReady(page, ".listings-page");

    const panel = page.locator("#listings-filter-panel");
    await expect(panel, "the filters are already on screen as the sidebar").toBeVisible();
    await expect(panel, "nothing opened, so there is no modal").not.toHaveAttribute("aria-modal");
    await expect(panel, "the focused destination is the filters region").toBeFocused();
    await expect(page.locator(".filter-backdrop")).toHaveCount(0);
    await expect(page.locator(".filter-trigger"), "the mobile trigger is not offered here").toBeHidden();
  });

  test("category chips: one active, rest disabled", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".home-page");

    expect(await page.locator(".categories button").count()).toBe(6);
    expect(await page.locator(".category-chip.active").count()).toBe(1);
    expect(normalizeSpaces(await page.locator(".category-chip.active").innerText())).toBe("All Vehicles");
    expect(await allDisabled(page, ".category-chip:not(.active)")).toBe(true);
  });

  test("feed shows 8 cards with 4 Just Added badges", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".home-page");

    expect(await page.locator(".listing-card").count()).toBe(8);
    expect(await page.locator(".badge-new").count()).toBe(4);
    expect(normalizeSpaces(await page.locator(".badge-new").first().innerText()).toLowerCase()).toBe("just added");
  });

  test("home asks for one bounded page and never downloads the catalog", async ({ page }) => {
    const previewRequests: URL[] = [];
    const catalogRequests: string[] = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === "/api/listings/page") {
        previewRequests.push(url);
      } else if (url.pathname === "/api/listings") {
        catalogRequests.push(`${url.pathname}${url.search}`);
      }
    });

    await page.route("**/api/listings/page*", route => route.fulfill({ json: pagedFeed(8, 132) }));
    await gotoApp(page, "/", ".home-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".home-page");

    expect(previewRequests.length).toBeGreaterThan(0);
    const request = previewRequests[0];
    expect(request.pathname, "the feed reads the paged listings route").toBe("/api/listings/page");
    expect(request.searchParams.get("page"), "it asks for the first window").toBe("1");
    expect(request.searchParams.get("pageSize"), "it asks for a bounded window").toBe("8");
    expect(request.searchParams.get("make"), "the feed carries no make filter").toBeNull();
    expect(request.searchParams.get("sort"), "the feed carries no sort").toBeNull();
    expect(catalogRequests, "the unpaged catalog route is never a feed request").toHaveLength(0);
    expect(await page.locator(".listing-card").count(), "one bounded window is rendered").toBe(8);
  });

  test("the bounded feed says what it left out and offers one path to the catalog", async ({ page }) => {
    await page.route("**/api/listings/page*", route => route.fulfill({ json: pagedFeed(8, 132) }));
    await gotoApp(page, "/", ".home-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".home-page");

    const summary = page.locator(".feed-more-summary");
    expect(normalizeSpaces(await summary.innerText()), "the feed names its own window and the catalog")
      .toBe("Showing 8 of 132 listings");

    const link = page.locator(".feed-more-link");
    await expect(link, "the path to the catalog names itself").toHaveAccessibleName("See all listings");
    await expect(link, "it is a real link to the listings route").toHaveAttribute("href", /\/listings$/);

    for (let tab = 0; tab < 12; tab++) {
      await page.keyboard.press("Tab");
      if (await link.evaluate(element => element === document.activeElement)) {
        break;
      }
    }
    await expect(link, "Tab reaches the catalog link").toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page, "Enter follows it").toHaveURL(/\/listings$/);
    await waitForAppReady(page, ".listings-page");
    expect(await page.locator(".listing-card").count(), "the catalog answers the same first window").toBe(8);
  });

  test("first card click opens matching details", async ({ page }) => {
    await gotoApp(page, "/", ".home-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".home-page");

    await page.locator(".listing-card").first().click();
    await expect(page).toHaveURL(/\/listings\/1$/);
    expect(normalizeSpaces(await page.locator(".model-heading").innerText())).toBe("Model 3 Long Range");
  });
});

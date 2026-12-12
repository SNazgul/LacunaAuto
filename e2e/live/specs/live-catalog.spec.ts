// Live catalog regressions over the real path: Chromium -> Web host proxy -> API -> isolated
// PostgreSQL. These are the cases the mocked suite cannot prove: that the published-only predicate
// is applied before the count and the page window, that a price bound is a comparison inside the one
// source currency it is paired with, that a price ordering ranks only the rows that currency and
// those predicates kept, that a facet option list is built from published rows only, and that a
// composed listings link survives a real reload, browser history, and a details round trip.
//
// Every expectation is derived from live/live-catalog.ts, which is the same catalog the harness wrote
// into the isolated database and verified through the Web proxy before this file was allowed to run.
// readVerifiedLiveDescriptor() throws when that verification did not happen, so no live case can
// silently run against a mock or against the shared Development database.
import { test as baseTest, expect, Locator, Page } from "@playwright/test";
import {
  BODY_TYPE_CHOICES,
  COMPOSED_FILTER,
  LIVE_MAX_PAGE_SIZE,
  LIVE_PAGE_SIZE,
  PRICE_ORDER_FILTER,
  byIdOrder,
  composedFilterUrl,
  coverOf,
  expectedCurrencyOptions,
  expectedLocationOptions,
  expectedMakeOptions,
  filterPublished,
  findRow,
  idsOf,
  inSortOrder,
  liveCatalogSummary,
  pageSlice,
  priceOrderUrl,
  publishedCatalogPages,
  publishedRows,
  totalPages,
  unpublishedRows,
  type LiveListingRow,
} from "../live-catalog";
import {
  absoluteLiveUrl,
  liveWebOrigin,
  readVerifiedLiveDescriptor,
  type LiveRunDescriptor,
} from "../live-runtime";

type CatalogSummary = ReturnType<typeof liveCatalogSummary>;
type LiveRun = LiveRunDescriptor & { catalog: CatalogSummary };

const test = baseTest.extend<{ run: LiveRun }>({
  // auto: the guard runs for every live case even when a case does not ask for the fixture. The run
  // descriptor must exist, and its catalog must be the one the setup verified through the Web proxy.
  run: [async ({}, use) => {
    const descriptor = readVerifiedLiveDescriptor();
    const summary = liveCatalogSummary();
    const recorded = descriptor.catalog as CatalogSummary;
    if (JSON.stringify(recorded) !== JSON.stringify(summary)) {
      throw new Error(
        "The live run descriptor and the fixture catalog disagree, so this run is not the verified " +
        `isolated catalog.\n  descriptor: ${JSON.stringify(recorded)}\n  fixture:    ${JSON.stringify(summary)}`,
      );
    }

    if (descriptor.webOrigin !== liveWebOrigin()) {
      throw new Error(
        `The live run was verified against ${descriptor.webOrigin} but the browser is configured for ` +
        `${liveWebOrigin()}. A live case must not run against another origin.`,
      );
    }

    await use({ ...descriptor, catalog: summary });
  }, { auto: true }],
});

// Two real widths, matching the plain suite: the desktop sidebar layout and the mobile modal panel.
const VIEWPORTS = [
  { width: 1440, height: 900, layout: "sidebar" },
  { width: 390, height: 844, layout: "modal panel" },
];

// ---------------------------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------------------------

const listingsRoot = (page: Page): Locator => page.locator(".listings-page");
const resultCount = (page: Page): Locator => page.locator(".result-count");
const paginationControls = (page: Page): Locator => page.locator(".pagination-controls");
const paginationIndicator = (page: Page): Locator => page.locator(".pagination-indicator");
const listingCards = (page: Page): Locator => page.locator(".listing-card");
const cardOf = (page: Page, id: number): Locator => page.locator(`#listing-card-${id}`);
const browsingFeedback = (page: Page): Locator => page.locator(".browsing-feedback");
const chipTexts = (page: Page): Locator => page.locator(".filter-chip-text");
const bodyTypeFilter = (page: Page): Locator => page.locator("#listings-body-type-filter");
const currencyFilter = (page: Page): Locator => page.locator("#listings-currency-filter");
const priceFromInput = (page: Page): Locator => page.locator("#listings-price-from");
const priceToInput = (page: Page): Locator => page.locator("#listings-price-to");
const sortFilter = (page: Page): Locator => page.locator("#listings-sort-filter");
const makeFilter = (page: Page): Locator => page.locator("#listings-make-filter");
const locationFilter = (page: Page): Locator => page.locator("#listings-location-filter");
const filterPanel = (page: Page): Locator => page.locator("#listings-filter-panel");
const filterTrigger = (page: Page): Locator => page.locator(".filter-trigger");
const detailsShell = (page: Page): Locator => page.locator(".details-shell");
const detailsBackButton = (page: Page): Locator => page.locator(".details-header button.back-button");
const notFoundNotice = (page: Page): Locator => page.locator(".not-found");
const pageButton = (page: Page, name: "Next" | "Previous"): Locator =>
  page.getByRole("button", { name, exact: true });
const chipRemoveButton = (page: Page, accessibleName: string): Locator =>
  page.getByRole("button", { name: accessibleName, exact: true });

// ---------------------------------------------------------------------------------------------
// Readiness and observable state
// ---------------------------------------------------------------------------------------------

// Blazor WebAssembly renders after the document load event, and the shell can render while its
// listings request is still in flight. Readiness is therefore a rendered screen plus a hidden
// loading marker plus a numeric result count - never a fixed sleep.
const waitForAppReady = async (page: Page, readySelector: string): Promise<void> => {
  await page.waitForSelector(readySelector, { state: "attached", timeout: 45_000 });
  await page.locator('[data-lacuna-loading="true"]').waitFor({ state: "hidden", timeout: 45_000 });
};

const waitForListingsReady = async (page: Page): Promise<void> => {
  await waitForAppReady(page, ".listings-page");
  await expect(resultCount(page)).toHaveText(/\d+ results?/, { timeout: 45_000 });
};

const gotoLiveListings = async (page: Page, relativeUrl: string): Promise<void> => {
  await page.goto(absoluteLiveUrl(relativeUrl), { waitUntil: "load" });
  await waitForListingsReady(page);
};

// The details screen renders its own shell, so a direct details link is ready on a different marker.
const gotoLiveDetails = async (page: Page, relativeUrl: string): Promise<void> => {
  await page.goto(absoluteLiveUrl(relativeUrl), { waitUntil: "load" });
  await waitForAppReady(page, ".details-page");
};

const settle = async (page: Page, message: string): Promise<void> => {
  await expect(listingsRoot(page), `${message}: the listings screen is attached`).toBeAttached();
  await expect(page.locator('[data-lacuna-loading="true"]'), `${message}: no listings request is in flight`)
    .toHaveCount(0);
  await expect(resultCount(page), `${message}: the header reports a count`).toHaveText(/\d+ results?/);
};

const cardIdsOnPage = async (page: Page): Promise<number[]> =>
  listingCards(page).evaluateAll(elements =>
    elements.map(element => {
      const id = element.id;
      if (!id.startsWith("listing-card-")) {
        throw new Error(`A rendered card does not name itself: '${id}'`);
      }

      return Number(id.slice("listing-card-".length));
    }));

// Asserts the whole observable result state of one page window: the exact cards in the exact order,
// the count the header reports for the whole filter, and the page indicator.
const expectWindow = async (page: Page, rows: LiveListingRow[], pageNumber: number, message: string): Promise<void> => {
  const window = pageSlice(rows, pageNumber);
  const pageCount = totalPages(rows.length);
  await expect(listingCards(page), `${message}: ${window.length} card(s)`).toHaveCount(window.length);
  await expect.poll(() => cardIdsOnPage(page), { message: `${message}: the rendered card ids`, timeout: 20_000 })
    .toEqual(idsOf(window));
  await expect(resultCount(page), `${message}: the header count`)
    .toHaveText(rows.length === 1 ? "1 result" : `${rows.length} results`);
  await expect(paginationIndicator(page), `${message}: the page indicator`)
    .toHaveText(`Page ${pageNumber} of ${pageCount}`);
};

const expectNoResults = async (page: Page, message: string): Promise<void> => {
  await expect(listingCards(page), `${message}: no card is rendered`).toHaveCount(0);
  await expect(resultCount(page), `${message}: the header counts nothing`).toHaveText("0 results");
  await expect(paginationControls(page), `${message}: paging is not offered`).toHaveCount(0);
  await expect(browsingFeedback(page), `${message}: the no-results state is shown`).toContainText(/no results/i);
};

// ---------------------------------------------------------------------------------------------
// Real control paths (the same ones a visitor uses at each width)
// ---------------------------------------------------------------------------------------------

const filterPanelIsOpen = async (page: Page): Promise<boolean> =>
  filterPanel(page).evaluate(element => element.classList.contains("is-open"));

const openFilterPanelWhenModal = async (page: Page): Promise<boolean> => {
  if (!(await filterTrigger(page).isVisible())) {
    return false;
  }

  await filterTrigger(page).click();
  await expect(filterPanel(page), "the mobile filter panel opened").toBeVisible();
  await expect(filterTrigger(page), "the trigger announces the open panel").toHaveAttribute("aria-expanded", "true");
  return true;
};

const closeFilterPanelWithResults = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Show results", exact: true }).click();
  await expect(filterPanel(page), "the mobile filter panel closed").toBeHidden();
  await expect(filterTrigger(page), "the trigger announces the closed panel").toHaveAttribute("aria-expanded", "false");
};

const selectBodyType = async (page: Page, value: string): Promise<void> => {
  const isModal = await openFilterPanelWhenModal(page);
  await bodyTypeFilter(page).selectOption(value);
  if (isModal) {
    await closeFilterPanelWithResults(page);
  }

  await settle(page, `body type ${value || "all"} was applied`);
};

const selectCurrency = async (page: Page, value: string): Promise<void> => {
  const isModal = await openFilterPanelWhenModal(page);
  await currencyFilter(page).selectOption(value);
  if (isModal) {
    await closeFilterPanelWithResults(page);
  }

  await settle(page, `currency ${value || "all"} was applied`);
};

const commitPriceBound = async (page: Page, bound: "from" | "to", value: string): Promise<void> => {
  const input = bound === "from" ? priceFromInput(page) : priceToInput(page);
  // The price inputs live inside the one panel element that is the desktop sidebar and the mobile
  // modal at the same time, so at mobile width a bound is only reachable while that panel is open.
  // Enter commits the pair on its own (blur or Enter applies the draft, and Show results recognises
  // an already-applied draft as unchanged and adds no second request), so the applied/draft
  // semantics stay exactly the visitor's: open, type, commit, then leave the panel the same way the
  // mobile layout intends. At desktop width the trigger is hidden by CSS, so the sidebar path is
  // unchanged.
  const isModal = await openFilterPanelWhenModal(page);
  // A price bound is editable only while one source currency is applied; asserting that here keeps
  // the case honest about the contract the screen enforces.
  await expect(input, `the price ${bound} bound is editable`).toBeEditable();
  await input.fill(value);
  await input.press("Enter");
  if (isModal) {
    await closeFilterPanelWithResults(page);
  }

  await settle(page, `the price ${bound} bound ${value} was committed`);
};

const applyComposedFilter = async (page: Page): Promise<void> => {
  // The sort selector belongs to the header, and the header is inert while the mobile panel is open.
  await sortFilter(page).selectOption(COMPOSED_FILTER.sort);
  const isModal = await openFilterPanelWhenModal(page);
  await bodyTypeFilter(page).selectOption(COMPOSED_FILTER.bodyType);
  await currencyFilter(page).selectOption(COMPOSED_FILTER.currency);
  await expect(priceFromInput(page), "the price bounds are editable once a currency is applied").toBeEditable();
  await priceFromInput(page).fill(COMPOSED_FILTER.priceFrom);
  await priceFromInput(page).press("Enter");
  await priceToInput(page).fill(COMPOSED_FILTER.priceTo);
  await priceToInput(page).press("Enter");
  if (isModal) {
    await closeFilterPanelWithResults(page);
  }

  await settle(page, "the composed filter was applied");
};

const goToPage = async (page: Page, name: "Next" | "Previous"): Promise<void> => {
  await pageButton(page, name).click();
  await settle(page, `the ${name} page`);
};

// ---------------------------------------------------------------------------------------------
// Requests and applied links
// ---------------------------------------------------------------------------------------------

// Records the /api/listings/page requests the running screen really issued, through the Web host.
const trackPagedRequests = (page: Page): string[] => {
  const webOrigin = new URL(liveWebOrigin()).origin;
  const queries: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin === webOrigin && url.pathname === "/api/listings/page") {
      queries.push(url.searchParams.toString());
    }
  });

  return queries;
};

const queryOf = (queries: string[]): URLSearchParams => new URLSearchParams(queries.at(-1) ?? "");

// The status of every /api/listings/page response the running screen really received. A screen that
// builds an invalid request (a price ordering with no currency, for example) shows up here as a 400
// the visitor would have seen, so a case can prove the browser never produced one.
const trackPagedResponseStatuses = (page: Page): number[] => {
  const webOrigin = new URL(liveWebOrigin()).origin;
  const statuses: number[] = [];
  page.on("response", response => {
    const url = new URL(response.url());
    if (url.origin === webOrigin && url.pathname === "/api/listings/page") {
      statuses.push(response.status());
    }
  });

  return statuses;
};

const appliedUrl = (page: Page): string => {
  const url = new URL(page.url());
  return `${url.pathname}${url.search}`;
};

const expectAppliedUrl = async (page: Page, expected: string, message: string): Promise<void> => {
  await expect.poll(() => appliedUrl(page), { message, timeout: 20_000 }).toBe(expected);
};

const searchOf = (relativeUrl: string): string => new URL(absoluteLiveUrl(relativeUrl)).search;

// A restored link is only real if the running screen issued its own request with the same values.
// The applied URL is the browser-facing contract; the request the screen issues is the same filter
// set plus the client's own pagination, so page 1 (which the URL omits) and the fixed page size are
// added before comparing. Compared as sorted key/value pairs so the client cannot drop or invent a
// parameter, and so a parameter-order change would not hide a real difference.
const sortedPairs = (params: URLSearchParams): string =>
  [...params.keys()].sort().map(key => `${key}=${params.get(key)}`).join("&");

// `issuedBefore` is how many matching requests the tracker had already recorded before the step
// being tested started. Only the requests recorded after that point are compared, so a step can
// never pass on a request that existed before it ran - a tracker attached too late produces an
// empty fresh set and fails here instead of quietly reading an older entry.
const expectRestoredRequest = async (
  page: Page,
  queries: string[],
  restoredLink: string,
  message: string,
  issuedBefore = 0,
): Promise<void> => {
  const expected = new URLSearchParams(searchOf(restoredLink));
  if (!expected.has("page")) {
    expected.set("page", "1");
  }

  expected.set("pageSize", String(LIVE_PAGE_SIZE));
  const expectedPairs = sortedPairs(expected);
  await expect.poll(() => {
    const freshRequests = queries.slice(issuedBefore);
    return freshRequests.length === 0 ? "" : sortedPairs(queryOf(freshRequests));
  }, {
    message: `${message}. expected request: ${expectedPairs}`,
    timeout: 25_000,
  }).toBe(expectedPairs);
};

const expectCardInView = async (page: Page, listingId: number, message: string): Promise<void> => {
  await expect.poll(async () => {
    const box = await cardOf(page, listingId).boundingBox();
    const viewport = page.viewportSize();
    if (box === null || viewport === null) {
      return false;
    }

    return box.y >= 0 && box.y < viewport.height;
  }, { message, timeout: 20_000 }).toBe(true);
};

const squashChipText = (value: string): string =>
  value.replace(/[\u00A0\u202F]/g, " ").replace(/\s+/g, " ").replace(/\s*:\s*/g, ":").trim();

const expectChipTexts = async (page: Page, expected: string[], message: string): Promise<void> => {
  await expect.poll(() => chipTexts(page).allInnerTexts().then(texts => texts.map(squashChipText)), {
    message,
    timeout: 20_000,
  }).toEqual(expected.map(squashChipText));
};

// Reads every option a listings combobox currently offers, without applying anything: the popup is
// opened, read, and dismissed with Escape, which restores the applied value. The combobox names its
// own listbox only while that popup exists, so the reference is read after the popup is opened.
const comboboxOptionLabels = async (page: Page, combobox: Locator): Promise<string[]> => {
  await combobox.click();
  await expect(combobox, "the combobox says its option list is open").toHaveAttribute("aria-expanded", "true");
  const listboxId = await combobox.getAttribute("aria-controls");
  expect(listboxId, "an open listings combobox references its own option listbox").not.toBeNull();
  const listbox = page.locator(`#${listboxId}`);
  await expect(listbox, "the combobox opened its option list").toBeVisible();
  const labels = await listbox.locator(".filter-option-item .filter-option-button").allInnerTexts();
  await page.keyboard.press("Escape");
  await expect(listbox, "Escape closed the option list").toHaveCount(0);
  return labels.map(label => squashChipText(label));
};

const optionLabelsOf = async (select: Locator): Promise<string[]> =>
  (await select.locator("option").allInnerTexts()).map(label => squashChipText(label));

// The make and location option lists are primed by their own facet request, which the screen starts
// alongside the listings request instead of inside it. Reading them exactly once can therefore race
// a facet that has not arrived yet, so the read is polled until the listbox holds exactly the
// published options. The expected values are fixed by the fixture; only the wait is repeated.
const expectComboboxOptionLabels = async (page: Page, combobox: Locator, expected: string[], message: string): Promise<void> => {
  await expect.poll(() => comboboxOptionLabels(page, combobox), { message, timeout: 40_000 })
    .toEqual(expected.map(squashChipText));
};

// ---------------------------------------------------------------------------------------------
// Case 1: body type selection over the real catalog
// ---------------------------------------------------------------------------------------------

test.describe("Live body type selection", () => {
  for (const viewport of VIEWPORTS) {
    test(`a body type choice narrows the published catalog to its own rows at ${viewport.width}px (${viewport.layout})`, async ({ page, run }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const queries = trackPagedRequests(page);

      await gotoLiveListings(page, "/listings");
      const unfiltered = filterPublished({});
      await expectWindow(page, unfiltered, 1, "the unfiltered live catalog");
      expect(unfiltered.length, "the isolated catalog is larger than one live page")
        .toBeGreaterThan(LIVE_PAGE_SIZE);
      expect(run.catalog.publishedRowCount, "the verified published count matches the fixture")
        .toBe(unfiltered.length);

      // Every choice the screen offers is applied through the real selector, and the expected rows
      // come from the fixture. A row whose body_type is NULL matches no choice, and a choice with no
      // published row narrows to an empty catalog.
      const nullBodyRow = findRow(9016);
      expect(nullBodyRow.bodyType, "the fixture carries a published row with a NULL body type").toBeNull();
      expect(idsOf(unfiltered), "the NULL body row is part of every unfiltered page").toContain(nullBodyRow.id);

      for (const choice of BODY_TYPE_CHOICES) {
        const rowsForChoice = filterPublished({ bodyType: choice });
        await selectBodyType(page, choice);
        await expectAppliedUrl(page, `/listings?bodyType=${choice}`, `${choice} is the applied link`);
        await expectChipTexts(page, [`Body type: ${choice}`], `${choice} renders its own chip`);

        const request = queryOf(queries);
        expect(request.get("bodyType"), `${choice} reached the API as the applied filter`).toBe(choice);

        if (rowsForChoice.length === 0) {
          await expectNoResults(page, `body type ${choice} has no published row`);
          expect(request.get("bodyType"), `${choice} was still the filter the screen sent`).toBe(choice);
        } else {
          await expectWindow(page, rowsForChoice, 1, `body type ${choice}`);
        }

        const choiceIds = idsOf(rowsForChoice);
        expect(choiceIds, `body type ${choice} never matches the NULL body row`).not.toContain(nullBodyRow.id);
        for (const unpublished of unpublishedRows()) {
          expect(choiceIds, `body type ${choice} never exposes unpublished ${unpublished.id}`).not.toContain(unpublished.id);
        }
      }

      // The SUV choice is the one the composed cases use, so its paging is walked here as well: the
      // published SUVs are more than one live page, and both windows are compared with the fixture.
      const suv = filterPublished({ bodyType: "SUV" });
      expect(suv.length, "the published SUV rows cross more than one page").toBeGreaterThan(LIVE_PAGE_SIZE);
      await selectBodyType(page, "SUV");
      await expectWindow(page, suv, 1, "SUV page 1");
      await goToPage(page, "Next");
      await expectAppliedUrl(page, "/listings?bodyType=SUV&page=2", "the applied link names the second page");
      await expectWindow(page, suv, 2, "SUV page 2");
      await expect(pageButton(page, "Next"), "the last page disables Next").toBeDisabled();
      await goToPage(page, "Previous");
      await expectWindow(page, suv, 1, "the SUV first page after Previous");
      await expectAppliedUrl(page, "/listings?bodyType=SUV", "the first page drops the page parameter");
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 2: source currency and inclusive price bounds
// ---------------------------------------------------------------------------------------------

test.describe("Live currency and inclusive price bounds", () => {
  for (const viewport of VIEWPORTS) {
    test(`price bounds compare amounts only inside their own source currency at ${viewport.width}px (${viewport.layout})`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const queries = trackPagedRequests(page);

      await gotoLiveListings(page, "/listings");

      // The currency selector is built from the published catalog itself, so its option list is a
      // published-only proof on its own: the fixture's only GBP row is unpublished and GBP is absent.
      expect(await optionLabelsOf(currencyFilter(page)), "the currency options are the published currencies")
        .toEqual(["All currencies", ...expectedCurrencyOptions()]);

      // Without a source currency there is no unit to compare in, so the bounds are inert.
      await expect(priceFromInput(page), "no lower bound without a currency").toBeDisabled();
      await expect(priceToInput(page), "no upper bound without a currency").toBeDisabled();

      await selectCurrency(page, "USD");
      await expectWindow(page, filterPublished({ currency: "USD" }), 1, "the applied source currency");

      // 9002 sits exactly on the lower bound, 9001 just below it, and 9013 holds the same amount in
      // EUR. Only a currency-local, inclusive comparison produces this set.
      await commitPriceBound(page, "from", "25000");
      const atLowerBound = filterPublished({ currency: "USD", priceFrom: "25000" });
      await expectAppliedUrl(page, "/listings?currency=USD&priceFrom=25000", "the lower bound is in the applied link");
      await expectWindow(page, atLowerBound, 1, "the inclusive lower bound");
      const lowerIds = idsOf(atLowerBound);
      expect(lowerIds, "the row exactly on the lower bound is included").toContain(9002);
      expect(lowerIds, "the row just below the lower bound is excluded").not.toContain(9001);
      expect(lowerIds, "the row that holds the same amount in EUR is excluded").not.toContain(9013);

      // 9005 sits exactly on the upper bound, 9006 just above it, and 9003 is the fractional amount
      // numeric(12,2) stores inside the range.
      await commitPriceBound(page, "to", "35000");
      const bounded = filterPublished({ currency: "USD", priceFrom: "25000", priceTo: "35000" });
      await expectAppliedUrl(page, "/listings?currency=USD&priceFrom=25000&priceTo=35000", "both bounds are in the applied link");
      await expectWindow(page, bounded, 1, "the inclusive upper bound");
      const boundedIds = idsOf(bounded);
      expect(boundedIds, "the row exactly on the upper bound is included").toContain(9005);
      expect(boundedIds, "the row just above the upper bound is excluded").not.toContain(9006);
      expect(boundedIds, "the fractional amount inside the range is included").toContain(9003);
      expect(boundedIds, "the unpublished row inside the range is excluded").not.toContain(9017);
      await expectChipTexts(page, ["Currency: USD", "Price from: 25000", "Price to: 35000"], "the bound chips");

      const boundedRequest = queryOf(queries);
      expect(boundedRequest.get("currency"), "the request names the currency the bounds belong to").toBe("USD");
      expect(boundedRequest.get("priceFrom"), "the request carries the lower bound").toBe("25000");
      expect(boundedRequest.get("priceTo"), "the request carries the upper bound").toBe("35000");

      // The very same numbers, one currency later: a different published row becomes the only match.
      await selectCurrency(page, "EUR");
      const inEuro = filterPublished({ currency: "EUR", priceFrom: "25000", priceTo: "35000" });
      await expectAppliedUrl(page, "/listings?currency=EUR&priceFrom=25000&priceTo=35000", "the bounds kept their values with the new currency");
      await expectWindow(page, inEuro, 1, "the same bounds in EUR");
      expect(idsOf(inEuro), "the EUR row on the lower bound is the only match").toEqual([9013]);

      // Dropping the currency drops the bounds with it: the pair never outlives its unit.
      await selectCurrency(page, "");
      await expectAppliedUrl(page, "/listings", "the bounds left with the currency");
      await expectWindow(page, filterPublished({}), 1, "the catalog without a currency");
      await expect(priceFromInput(page), "the lower bound is inert again without a currency").toBeDisabled();
      await expect(priceToInput(page), "the upper bound is inert again without a currency").toBeDisabled();
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 3: the composed filter as a direct link
// ---------------------------------------------------------------------------------------------

test.describe("Live composed filter link", () => {
  for (const viewport of VIEWPORTS) {
    test(`a direct composed link restores its filter, chips, controls, and page 2 at ${viewport.width}px (${viewport.layout})`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const queries = trackPagedRequests(page);
      const secondPageLink = composedFilterUrl(2);
      const firstPageLink = composedFilterUrl(null);
      const rows = filterPublished(COMPOSED_FILTER);
      expect(rows.length, "the composed filter crosses two live pages").toBeGreaterThan(LIVE_PAGE_SIZE);

      // A cold visit: nothing was browsed before, so every restored value must come from the link.
      await gotoLiveListings(page, secondPageLink);
      await expectAppliedUrl(page, secondPageLink, "the direct link is kept byte-identical");
      await expectWindow(page, rows, 2, "the composed filter second page");

      const restoredRequest = queryOf(queries);
      for (const [name, value] of Object.entries(COMPOSED_FILTER)) {
        expect(restoredRequest.get(name), `the restored request carries ${name}`).toBe(value);
      }

      await expectChipTexts(page, [
        `Body type: ${COMPOSED_FILTER.bodyType}`,
        `Currency: ${COMPOSED_FILTER.currency}`,
        `Price from: ${COMPOSED_FILTER.priceFrom}`,
        `Price to: ${COMPOSED_FILTER.priceTo}`,
      ], "the restored filter chips");

      // The controls themselves hold the restored state, not only the chips. On the mobile layout
      // they live inside the panel, which is opened, read, and closed through its real path.
      const isModal = await openFilterPanelWhenModal(page);
      await expect(bodyTypeFilter(page), "the body type selector restored").toHaveValue(COMPOSED_FILTER.bodyType);
      await expect(currencyFilter(page), "the currency selector restored").toHaveValue(COMPOSED_FILTER.currency);
      await expect(priceFromInput(page), "the lower bound restored").toHaveValue(COMPOSED_FILTER.priceFrom);
      await expect(priceToInput(page), "the upper bound restored").toHaveValue(COMPOSED_FILTER.priceTo);
      if (isModal) {
        await closeFilterPanelWithResults(page);
      }

      await expect(sortFilter(page), "the sort order restored").toHaveValue(COMPOSED_FILTER.sort);

      // Paging from the restored page keeps every other applied value.
      await goToPage(page, "Previous");
      await expectAppliedUrl(page, firstPageLink, "the first page drops only the page parameter");
      await expectWindow(page, rows, 1, "the composed filter first page");
      await goToPage(page, "Next");
      await expectAppliedUrl(page, secondPageLink, "the second page is named by the applied link again");
      await expectWindow(page, rows, 2, "the composed filter second page again");
      expect(queryOf(queries).get("page"), "the last request asked for the second page").toBe("2");
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 4: refresh, browser history, and the details return
// ---------------------------------------------------------------------------------------------

test.describe("Live browse state", () => {
  for (const viewport of VIEWPORTS) {
    test(`refresh, Back, Forward, and the details return keep the composed request and its page at ${viewport.width}px (${viewport.layout})`, async ({ page, context }) => {
      test.setTimeout(300_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const rows = filterPublished(COMPOSED_FILTER);
      const firstPageLink = composedFilterUrl(null);
      const secondPageLink = composedFilterUrl(2);

      // The composed state is built through the real controls, so the history entries are the ones a
      // browser session really holds.
      await gotoLiveListings(page, "/listings");
      await expectWindow(page, filterPublished({}), 1, "the starting browse");
      await applyComposedFilter(page);
      await expectAppliedUrl(page, firstPageLink, "the applied composed filter");
      await expectWindow(page, rows, 1, "the composed filter first page");
      await goToPage(page, "Next");
      await expectAppliedUrl(page, secondPageLink, "the composed filter second page");
      await expectWindow(page, rows, 2, "the composed filter second page");

      // A real document reload: the browser re-fetches the app, and the app must rebuild the same
      // applied state from the same link and issue its own request for it. Both trackers are
      // attached before the reload: a request listener attached after it can only record requests
      // that come later, and the reload's own listings request is already gone by then.
      const documentRequests: string[] = [];
      page.on("request", request => {
        if (request.resourceType() === "document" && request.isNavigationRequest()) {
          documentRequests.push(request.url());
        }
      });
      const reloadedRequests = trackPagedRequests(page);
      const requestsBeforeReload = reloadedRequests.length;
      await page.reload({ waitUntil: "load" });
      await waitForListingsReady(page);
      expect(documentRequests.length, "the reload really fetched a new document").toBe(1);
      await expectAppliedUrl(page, secondPageLink, "the reload kept the composed link");
      await expectWindow(page, rows, 2, "the reload restored the second page");
      expect(reloadedRequests.length, "the reload issued its own listings request after the new document")
        .toBeGreaterThan(requestsBeforeReload);
      await expectRestoredRequest(
        page,
        reloadedRequests,
        secondPageLink,
        "the reload re-issued its own listings request",
        requestsBeforeReload,
      );

      // Browser history. Back and Forward each restore one composed page and each issue exactly one
      // new listings request for it.
      const historyRequests = trackPagedRequests(page);
      await goToPage(page, "Previous");
      await expectAppliedUrl(page, firstPageLink, "Previous moved to the first page");
      const requestsAfterPrevious = historyRequests.length;

      await page.goBack();
      await expectAppliedUrl(page, secondPageLink, "Back returned to the composed second page");
      await expectWindow(page, rows, 2, "Back restored the composed second page");
      await expectRestoredRequest(
        page,
        historyRequests,
        secondPageLink,
        "Back issued its own listings request",
        requestsAfterPrevious,
      );
      await expect.poll(() => historyRequests.length, {
        message: "one history step caused at least one new listings request",
        timeout: 25_000,
      }).toBeGreaterThan(requestsAfterPrevious);
      const requestsAfterBack = historyRequests.length;

      await page.goForward();
      await expectAppliedUrl(page, firstPageLink, "Forward returned to the composed first page");
      await expectWindow(page, rows, 1, "Forward restored the composed first page");
      await expectRestoredRequest(
        page,
        historyRequests,
        firstPageLink,
        "Forward issued its own listings request",
        requestsAfterBack,
      );
      await expect.poll(() => historyRequests.length, {
        message: "both history steps together caused at least two new listings requests",
        timeout: 25_000,
      }).toBeGreaterThanOrEqual(requestsAfterPrevious + 2);

      // The details round trip from page 2: the return path has to carry the whole composed state
      // plus a page greater than one, and bring the opened card back into view.
      await goToPage(page, "Next");
      await expectWindow(page, rows, 2, "the second page before the details round trip");
      const openedListingId = (await cardIdsOnPage(page))[0];
      expect(idsOf(pageSlice(rows, 2)), "the opened card belongs to the second page").toContain(openedListingId);

      const detailRequests: string[] = [];
      page.on("request", request => {
        const url = new URL(request.url());
        if (url.origin === new URL(liveWebOrigin()).origin && url.pathname === `/api/listings/${openedListingId}`) {
          detailRequests.push(url.pathname);
        }
      });

      await cardOf(page, openedListingId).click();
      await expect(page, "the card opened its own details route").toHaveURL(new RegExp(`/listings/${openedListingId}$`));
      await expect(detailsShell(page), `the details screen renders listing ${openedListingId}`).toBeVisible();
      await expect.poll(() => detailRequests.length, {
        message: "the details screen fetched this listing through the Web host",
        timeout: 25_000,
      }).toBeGreaterThanOrEqual(1);

      const returnRequests = trackPagedRequests(page);
      await detailsBackButton(page).click();
      await expectAppliedUrl(page, secondPageLink, "the details return restored the composed link and its page");
      await expectWindow(page, rows, 2, "the details return restored the second page");
      await expectCardInView(page, openedListingId, "the opened card is scrolled back into view");
      await expectRestoredRequest(page, returnRequests, secondPageLink, "the return re-issued the composed request");

      // A fresh visit to the same link is a new browse: the link alone carries the state.
      const freshPage = await context.newPage();
      try {
        await gotoLiveListings(freshPage, secondPageLink);
        await expectWindow(freshPage, rows, 2, "a fresh visit restores the composed second page");
      } finally {
        await freshPage.close();
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 5: the unpublished rows never become visible
// ---------------------------------------------------------------------------------------------

test.describe("Live unpublished rows", () => {
  test("an unpublished row stays out of the results, the facets, the count, and the pages", async ({ page, request }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const unpublishedIds = idsOf(unpublishedRows());
    const publishedIds = idsOf(publishedRows());
    expect(unpublishedIds.length, "the isolated catalog carries unpublished rows").toBeGreaterThan(0);

    await gotoLiveListings(page, "/listings");
    const unfiltered = filterPublished({});

    // Count and paging follow the published rows only.
    await expect(resultCount(page), "the header counts published rows only")
      .toHaveText(`${unfiltered.length} results`);
    await expect(paginationIndicator(page), "the page count follows the published rows")
      .toHaveText(`Page 1 of ${totalPages(unfiltered.length)}`);
    for (const id of unpublishedIds) {
      await expect(cardOf(page, id), `unpublished ${id} is not rendered on page 1`).toHaveCount(0);
    }

    // Every page is walked, so an unpublished row cannot hide on a later one.
    for (let pageNumber = 1; pageNumber <= totalPages(unfiltered.length); pageNumber += 1) {
      if (pageNumber > 1) {
        await goToPage(page, "Next");
        await expectAppliedUrl(page, `/listings?page=${pageNumber}`, `page ${pageNumber} is named by the applied link`);
        await expectWindow(page, unfiltered, pageNumber, `the unfiltered page ${pageNumber}`);
      }

      const ids = await cardIdsOnPage(page);
      expect(ids, `page ${pageNumber} holds exactly its published window`).toEqual(idsOf(pageSlice(unfiltered, pageNumber)));
      for (const id of unpublishedIds) {
        expect(ids, `page ${pageNumber} excludes unpublished ${id}`).not.toContain(id);
      }
    }

    // The facets are built from published rows: an unpublished row reuses a published body type and
    // currency, and carries a make, a location, and a currency no published row has.
    expect(await optionLabelsOf(currencyFilter(page)), "no unpublished-only currency enters the currency selector")
      .toEqual(["All currencies", ...expectedCurrencyOptions()]);
    await expectComboboxOptionLabels(
      page,
      makeFilter(page),
      ["All makes", ...expectedMakeOptions()],
      "no unpublished make enters the make options",
    );
    await expectComboboxOptionLabels(
      page,
      locationFilter(page),
      ["All locations", ...expectedLocationOptions()],
      "no unpublished location enters the location options",
    );

    // The narrowest possible leak: the composed filter matches one unpublished row exactly, so its
    // count and both windows prove the published-only predicate rather than a boundary effect.
    const composed = filterPublished(COMPOSED_FILTER);
    const wouldMatch = unpublishedRows().filter(row =>
      row.bodyType === COMPOSED_FILTER.bodyType &&
      row.currency === COMPOSED_FILTER.currency &&
      Number(row.price) >= Number(COMPOSED_FILTER.priceFrom) &&
      Number(row.price) <= Number(COMPOSED_FILTER.priceTo));
    expect(wouldMatch.length, "the fixture carries an unpublished row the composed filter would match")
      .toBeGreaterThan(0);

    await gotoLiveListings(page, composedFilterUrl(null));
    await expectWindow(page, composed, 1, "the composed filter over published rows");
    await goToPage(page, "Next");
    await expectWindow(page, composed, 2, "the composed filter second page over published rows");
    for (const row of wouldMatch) {
      expect(idsOf(composed), `the composed filter excludes unpublished ${row.id}`).not.toContain(row.id);
      await expect(cardOf(page, row.id), `unpublished ${row.id} is not rendered by the composed filter`).toHaveCount(0);
    }

    // The public contract itself, read through the Web host the browser uses: the paged route never
    // counts or windows an unpublished row, and the single-listing route answers 404 for one. The
    // published catalog is bigger than the biggest page the API may serve, so the whole published set
    // is read page by page at the API's own maximum page size and then reassembled.
    const maxPageWindows = publishedCatalogPages(LIVE_MAX_PAGE_SIZE);
    const readMaxPageIds: number[] = [];
    for (const [index, expectedWindow] of maxPageWindows.entries()) {
      const pageNumber = index + 1;
      const pagedResponse = await request.get(
        absoluteLiveUrl(`/api/listings/page?page=${pageNumber}&pageSize=${LIVE_MAX_PAGE_SIZE}`));
      expect(pagedResponse.status(), `the paged route answers page ${pageNumber} of the catalog`).toBe(200);
      const pagedBody = await pagedResponse.json();
      expect(pagedBody.totalCount, `page ${pageNumber} counts published rows only`).toBe(unfiltered.length);
      expect(pagedBody.pageSize, "the paged route echoes the requested page size").toBe(LIVE_MAX_PAGE_SIZE);
      expect(pagedBody.totalPages, `page ${pageNumber} reports how many pages the catalog needs`)
        .toBe(maxPageWindows.length);
      const windowIds = pagedBody.items.map((item: { id: number }) => item.id);
      expect(windowIds, `page ${pageNumber} holds exactly its own published window`).toEqual(idsOf(expectedWindow));
      readMaxPageIds.push(...windowIds);
    }

    expect(readMaxPageIds, "every published row is reachable through the paged route, and no unpublished row is")
      .toEqual(publishedIds);

    for (const id of unpublishedIds) {
      const single = await request.get(absoluteLiveUrl(`/api/listings/${id}`));
      expect(single.status(), `the details route answers 404 for unpublished ${id}`).toBe(404);
    }

    for (const id of publishedIds.slice(0, 3)) {
      const single = await request.get(absoluteLiveUrl(`/api/listings/${id}`));
      expect(single.status(), `the details route answers 200 for published ${id}`).toBe(200);
    }

    // The same row through the browser: a direct details link to an unpublished id renders the
    // not-found state and never a listing. The readiness marker is the details screen's own root,
    // because this link is served by the details route rather than the listings page.
    await gotoLiveDetails(page, `/listings/${unpublishedIds[0]}`);
    await expect(notFoundNotice(page), `unpublished ${unpublishedIds[0]} is not found on the details screen`).toBeVisible();
    await expect(detailsShell(page), "no details shell is rendered for an unpublished id").toHaveCount(0);

    // A body type whose only matching row is unpublished narrows to an empty published catalog.
    const emptyBodyType = BODY_TYPE_CHOICES.find(choice =>
      publishedRows().every(row => row.bodyType !== choice) &&
      unpublishedRows().some(row => row.bodyType === choice));
    expect(emptyBodyType, "the fixture carries a body type only unpublished rows have").toBeTruthy();

    await gotoLiveListings(page, "/listings");
    await selectBodyType(page, emptyBodyType as string);
    await expectNoResults(page, `body type ${emptyBodyType} has no published row`);
  });
});

// ---------------------------------------------------------------------------------------------
// Case 6: source-currency price ordering through the real controls
// ---------------------------------------------------------------------------------------------

// The sort selector's options exactly as the pinned en-US live run renders them. The two price
// choices are the pair the screen adds only while a source currency is applied.
const BASE_SORT_LABELS = [
  "Default order",
  "Newest first",
  "Oldest first",
  "Lowest mileage first",
  "Highest mileage first",
];
const PRICE_SORT_LABELS = ["Lowest price first", "Highest price first"];

// The rows this case composes through the controls, and the equal-amount pair the tie-breaker has
// to keep in ID order in both directions: 6 and 9009 both hold 55000.00 USD.
const TIED_PRICE_IDS = [6, 9009];

test.describe("Live source-currency price ordering", () => {
  for (const viewport of VIEWPORTS) {
    test(`a price ordering ranks only the rows its own currency and filters kept at ${viewport.width}px (${viewport.layout})`, async ({ page }) => {
      test.setTimeout(300_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const queries = trackPagedRequests(page);
      const statuses = trackPagedResponseStatuses(page);
      const sort = sortFilter(page);
      const composedWithoutBounds = `/listings?bodyType=${PRICE_ORDER_FILTER.bodyType}&currency=${PRICE_ORDER_FILTER.currency}`;

      await gotoLiveListings(page, "/listings");

      // Nothing is applied yet, so the selector offers no price ordering at all and the catalog keeps
      // the API's default ID order. A price ordering can never be requested from this state.
      await expect(sort, "the default order is selected without a currency").toHaveValue("");
      await expect(sort.locator("option"), "no price choice exists without a currency").toHaveText(BASE_SORT_LABELS);
      await expectWindow(page, filterPublished({}), 1, "the unfiltered live catalog");

      // The unrelated half of the composed state, then the currency, both through the real controls.
      await selectBodyType(page, PRICE_ORDER_FILTER.bodyType);
      await selectCurrency(page, PRICE_ORDER_FILTER.currency);
      await expectAppliedUrl(page, composedWithoutBounds, "body type and currency are the applied link");
      await expectWindow(
        page,
        filterPublished({ bodyType: PRICE_ORDER_FILTER.bodyType, currency: PRICE_ORDER_FILTER.currency }),
        1,
        "the body type inside the applied currency, before any bound");

      // Applying a currency is what makes the two price directions available in the same selector.
      await expect(sort.locator("option"), "the applied currency offers both price choices")
        .toHaveText([...BASE_SORT_LABELS, ...PRICE_SORT_LABELS]);

      // The bounds cut off both ends of this currency's own price range. They are committed before
      // any ordering, so the ordering can only ever rank what the predicates already kept.
      await commitPriceBound(page, "from", PRICE_ORDER_FILTER.priceFrom);
      await commitPriceBound(page, "to", PRICE_ORDER_FILTER.priceTo);
      const boundedIds = idsOf(filterPublished(PRICE_ORDER_FILTER));
      await expectAppliedUrl(
        page,
        `${composedWithoutBounds}&priceFrom=${PRICE_ORDER_FILTER.priceFrom}&priceTo=${PRICE_ORDER_FILTER.priceTo}`,
        "both bounds are in the applied link");
      await expectChipTexts(page, [
        `Body type: ${PRICE_ORDER_FILTER.bodyType}`,
        `Currency: ${PRICE_ORDER_FILTER.currency}`,
        `Price from: ${PRICE_ORDER_FILTER.priceFrom}`,
        `Price to: ${PRICE_ORDER_FILTER.priceTo}`,
      ], "the composed filter chips");
      await expectWindow(page, filterPublished(PRICE_ORDER_FILTER), 1, "the filtered set before any price ordering");
      expect(boundedIds, "the fixture holds the first equal-amount row inside the bounds").toContain(TIED_PRICE_IDS[0]);
      expect(boundedIds, "the fixture holds the second equal-amount row inside the bounds").toContain(TIED_PRICE_IDS[1]);

      // Ascending. 9002 is the row on the applied lower bound, so it leads; 9001 (18000 USD) is the
      // cheapest published row this body type and currency has at all, and the bound still excludes
      // it — the ordering never re-admits a filtered-out amount.
      const ascending = filterPublished({ ...PRICE_ORDER_FILTER, sort: "price-asc" });
      expect(ascending.length, "the ordered set crosses a real page boundary").toBeGreaterThan(LIVE_PAGE_SIZE);
      await sort.selectOption("price-asc");
      await settle(page, "the ascending price ordering was applied");
      await expect(sort, "the selector holds the ascending ordering").toHaveValue("price-asc");
      await expectAppliedUrl(page, priceOrderUrl("price-asc"), "the ascending ordering is in the applied link");
      await expectWindow(page, ascending, 1, "the ascending ordering on the first page");
      expect(ascending[0].id, "the ordering starts on the applied lower bound").toBe(9002);
      const ascendingIds = idsOf(ascending);
      expect(ascendingIds, "the row below the applied bound is not re-admitted by the ordering").not.toContain(9001);
      expect(ascendingIds, "the row above the applied bound is not re-admitted by the ordering").not.toContain(9010);
      expect(ascendingIds, "the body type predicate is applied before the ordering").not.toContain(9011);
      expect(ascendingIds, "the same amount in another currency never joins this ordering").not.toContain(9013);
      expect(ascendingIds, "an unpublished row never joins the ordering").not.toContain(9017);

      const ascendingRequest = queryOf(queries);
      expect(ascendingRequest.get("sort"), "the ordering reaches the API under its own name").toBe("price-asc");
      expect(ascendingRequest.get("currency"), "the ordering travels with the currency it compares inside of")
        .toBe(PRICE_ORDER_FILTER.currency);
      expect(ascendingRequest.get("page"), "choosing a direction restarts the result set on page 1").toBe("1");

      // The equal amounts land on the second window in this direction, so the tie-breaker is checked
      // across a real page boundary rather than next to each other.
      await goToPage(page, "Next");
      await expectAppliedUrl(page, priceOrderUrl("price-asc", 2), "the applied link names the second ordered page");
      await expectWindow(page, ascending, 2, "the ascending ordering on the second page");
      expect(idsOf(pageSlice(ascending, 2)), "equal amounts keep ID ascending across the page boundary")
        .toEqual(TIED_PRICE_IDS);
      await expect(pageButton(page, "Next"), "the last ordered page disables Next").toBeDisabled();

      // Descending. The amounts flip, the tie does not: 6 still precedes 9009.
      const descending = filterPublished({ ...PRICE_ORDER_FILTER, sort: "price-desc" });
      await sort.selectOption("price-desc");
      await settle(page, "the descending price ordering was applied");
      await expect(sort, "the selector holds the descending ordering").toHaveValue("price-desc");
      await expectAppliedUrl(page, priceOrderUrl("price-desc"), "the direction change returns to the page-less link");
      await expectWindow(page, descending, 1, "the descending ordering on the first page");
      expect(descending[0].id, "the ordering starts at the highest amount the filters kept").toBe(TIED_PRICE_IDS[0]);
      expect(idsOf(descending).slice(0, 2), "equal amounts keep ID ascending in this direction too")
        .toEqual(TIED_PRICE_IDS);
      expect(idsOf(pageSlice(descending, 2)), "the descending tail is the bounded low end")
        .toEqual([9003, 9002]);
      await goToPage(page, "Next");
      await expectAppliedUrl(page, priceOrderUrl("price-desc", 2), "the applied link names the descending second page");
      await expectWindow(page, descending, 2, "the descending ordering on the second page");
      await goToPage(page, "Previous");
      await expectWindow(page, descending, 1, "the descending ordering after Previous");

      // Removing the currency through its chip takes everything that only meant something inside it:
      // both bounds and the price ordering go, the unrelated body type stays, and the result set
      // returns to page 1 with the default ordering.
      await chipRemoveButton(page, "Remove Currency filter: USD").click();
      await settle(page, "the currency chip was removed");
      await expect(sort, "a price ordering does not outlive its currency").toHaveValue("");
      await expect(sort.locator("option"), "the price choices leave with the currency").toHaveText(BASE_SORT_LABELS);
      await expectAppliedUrl(page, `/listings?bodyType=${PRICE_ORDER_FILTER.bodyType}`, "the applied link keeps only the unrelated filter");
      await expectChipTexts(page, [`Body type: ${PRICE_ORDER_FILTER.bodyType}`], "only the unrelated filter keeps a chip");
      await expect(priceFromInput(page), "the lower bound is inert again without a currency").toBeDisabled();
      await expect(priceToInput(page), "the upper bound is inert again without a currency").toBeDisabled();
      await expectWindow(page, filterPublished({ bodyType: PRICE_ORDER_FILTER.bodyType }), 1, "the body type alone, back on page 1");
      const releasedRequest = queryOf(queries);
      expect(releasedRequest.has("sort"), "no price ordering is requested without a currency").toBe(false);
      expect(releasedRequest.has("currency"), "the currency is gone from the request").toBe(false);
      expect(releasedRequest.has("priceFrom"), "the lower bound went with it").toBe(false);
      expect(releasedRequest.has("priceTo"), "the upper bound went with it").toBe(false);
      expect(releasedRequest.get("bodyType"), "the unrelated filter survives").toBe(PRICE_ORDER_FILTER.bodyType);
      expect(releasedRequest.get("page"), "removing the currency returns to page 1").toBe("1");

      // The whole browse asked for a price ordering three times and never once asked for one without
      // a currency, so the API's 400 was never reached from the screen.
      await expect.poll(() => statuses.filter(status => status !== 200), {
        message: "every listings request this browse issued was answered with 200",
        timeout: 20_000,
      }).toEqual([]);
    });

    test(`a link that asks for a price ordering with no currency is canonicalized instead of requested at ${viewport.width}px (${viewport.layout})`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const queries = trackPagedRequests(page);
      const statuses = trackPagedResponseStatuses(page);
      const sort = sortFilter(page);

      // A hand-written or stale link: a price ordering and price bounds name no currency, and a page
      // is asked for beyond the first. None of the currency-dependent values may be forwarded.
      await gotoLiveListings(page, "/listings?bodyType=SUV&priceFrom=20000&priceTo=60000&sort=price-asc&page=2");

      await expectAppliedUrl(page, "/listings?bodyType=SUV&page=2", "the link is rewritten to the state that is really applied");
      await expect(sort, "the price ordering is not restored without its currency").toHaveValue("");
      await expect(sort.locator("option"), "no price choice appears without a currency").toHaveText(BASE_SORT_LABELS);
      await expectChipTexts(page, ["Body type: SUV"], "only the independent filter counts as applied");
      await expect(priceFromInput(page), "the dependent lower bound was dropped").toBeDisabled();
      await expect(priceToInput(page), "the dependent upper bound was dropped").toBeDisabled();

      const suvRows = filterPublished({ bodyType: "SUV" });
      await expectWindow(page, suvRows, 2, "the restored page is the one the link asked for");
      const restoredRequest = queryOf(queries);
      expect(restoredRequest.has("sort"), "a price ordering never reaches the API without a currency").toBe(false);
      expect(restoredRequest.has("currency"), "no currency is invented").toBe(false);
      expect(restoredRequest.has("priceFrom"), "a bound without its currency is dropped").toBe(false);
      expect(restoredRequest.has("priceTo"), "a bound without its currency is dropped").toBe(false);
      expect(restoredRequest.get("bodyType"), "the independent filter is applied as it arrived").toBe("SUV");
      expect(restoredRequest.get("page"), "the requested page is kept").toBe("2");
      expect(await optionLabelsOf(sort), "the selector still offers only the currency-independent orderings")
        .toEqual(BASE_SORT_LABELS);
      expect(statuses.filter(status => status !== 200), "the restored browse asked for nothing the API would reject")
        .toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 7: the price-ordering contract on the paged route, read through the Web host
// ---------------------------------------------------------------------------------------------

test.describe("Live price ordering contract", () => {
  test("the paged route orders each currency's own amounts and rejects a price ordering with no currency", async ({ request }) => {
    test.setTimeout(240_000);

    type PagedResponse = {
      totalCount: number;
      page: number;
      pageSize: number;
      totalPages: number;
      items: { id: number; price: number; originalCurrencyCode: string }[];
    };

    // Read through the same Web host the browser uses. The page size is the API's own maximum, so one
    // request returns the whole ordered set instead of a window of it.
    const readPaged = async (filterQuery: string): Promise<PagedResponse> => {
      const response = await request.get(
        absoluteLiveUrl(`/api/listings/page?${filterQuery}&page=1&pageSize=${LIVE_MAX_PAGE_SIZE}`));
      expect(response.status(), `the paged route answers '${filterQuery}' through the Web host`).toBe(200);
      return await response.json();
    };

    const idsIn = (page: PagedResponse): number[] => page.items.map(item => item.id);
    const pricesIn = (page: PagedResponse): number[] => page.items.map(item => item.price);

    // Ascending over the whole USD catalog: exactly the fixture's ordering, one currency only, with
    // the equal 55000.00 pair kept ID ascending.
    const expectedUsdAscending = filterPublished({ currency: "USD", sort: "price-asc" });
    const usdAscending = await readPaged("currency=USD&sort=price-asc");
    expect(usdAscending.totalCount, "the ordered count covers only the requested currency")
      .toBe(expectedUsdAscending.length);
    expect(idsIn(usdAscending), "every USD row comes back in ascending amount order")
      .toEqual(idsOf(expectedUsdAscending));
    expect(pricesIn(usdAscending), "the returned amounts never increase and then decrease")
      .toEqual([...pricesIn(usdAscending)].sort((left, right) => left - right));
    expect(usdAscending.items.map(item => item.originalCurrencyCode), "no other currency is ordered with these amounts")
      .toEqual(expectedUsdAscending.map(() => "USD"));
    expect(usdAscending.items.filter(item => item.price === 55000).map(item => item.id), "equal amounts keep ID ascending")
      .toEqual(TIED_PRICE_IDS);
    expect(idsIn(usdAscending), "the 25000 EUR row never joins a USD ordering").not.toContain(9013);
    expect(idsIn(usdAscending), "the unpublished row never joins the ordering").not.toContain(9017);

    // Descending over the same catalog: the amounts flip and the tie does not.
    const usdDescending = await readPaged("currency=USD&sort=price-desc");
    expect(idsIn(usdDescending), "the descending ordering is the same rows in the opposite amount order")
      .toEqual(idsOf(filterPublished({ currency: "USD", sort: "price-desc" })));
    expect(pricesIn(usdDescending), "the returned amounts never decrease and then increase")
      .toEqual([...pricesIn(usdDescending)].sort((left, right) => right - left));
    expect(usdDescending.items.filter(item => item.price === 55000).map(item => item.id), "the tie is ID ascending here too")
      .toEqual(TIED_PRICE_IDS);

    // The same numbers, the same direction, another currency: a different set entirely, ranked by its
    // own stored amounts. Nothing is converted between the two requests.
    const expectedEur = filterPublished({ currency: "EUR", sort: "price-asc" });
    const eurAscending = await readPaged("currency=EUR&sort=price-asc");
    expect(idsIn(eurAscending), "the EUR catalog is ordered by its own amounts").toEqual(idsOf(expectedEur));
    expect(expectedEur[0].id, "the row that sits mid-range in USD leads the EUR ordering").toBe(9013);
    expect(idsIn(eurAscending), "no USD amount joins a EUR ordering").not.toContain(9002);

    // The ordered set is windowed, not truncated: each page holds its own slice of the ordering and a
    // page past the end stays an empty window over the same totals.
    for (let pageNumber = 1; pageNumber <= totalPages(expectedUsdAscending.length); pageNumber += 1) {
      const windowResponse = await request.get(
        absoluteLiveUrl(`/api/listings/page?currency=USD&sort=price-asc&page=${pageNumber}&pageSize=${LIVE_PAGE_SIZE}`));
      expect(windowResponse.status(), `ordered page ${pageNumber} is answered`).toBe(200);
      const orderedWindow = await windowResponse.json();
      expect(orderedWindow.items.map((item: { id: number }) => item.id), `ordered page ${pageNumber} holds its own slice`)
        .toEqual(idsOf(pageSlice(expectedUsdAscending, pageNumber)));
      expect(orderedWindow.totalCount, `ordered page ${pageNumber} reports the filtered total`).toBe(expectedUsdAscending.length);
      expect(orderedWindow.totalPages, `ordered page ${pageNumber} reports the ordered page count`)
        .toBe(totalPages(expectedUsdAscending.length));
    }

    const beyondLastPage = await request.get(
      absoluteLiveUrl(`/api/listings/page?currency=USD&sort=price-asc&page=${totalPages(expectedUsdAscending.length) + 1}&pageSize=${LIVE_PAGE_SIZE}`));
    expect(beyondLastPage.status(), "a page past the ordered catalog is still a valid page").toBe(200);
    const beyondBody = await beyondLastPage.json();
    expect(beyondBody.items, "the page past the end holds no card").toEqual([]);
    expect(beyondBody.totalCount, "the page past the end keeps the ordered total").toBe(expectedUsdAscending.length);

    // Every predicate runs before the ordering, and the ordering runs before the window: the composed
    // request the browser applies is answered with exactly the rows the predicates kept, ordered.
    for (const sort of ["price-asc", "price-desc"]) {
      const composed = await readPaged(
        `bodyType=${PRICE_ORDER_FILTER.bodyType}&currency=${PRICE_ORDER_FILTER.currency}` +
        `&priceFrom=${PRICE_ORDER_FILTER.priceFrom}&priceTo=${PRICE_ORDER_FILTER.priceTo}&sort=${sort}`);
      expect(idsIn(composed), `the composed ordering (${sort}) ranks only the filtered rows`)
        .toEqual(idsOf(filterPublished({ ...PRICE_ORDER_FILTER, sort })));
      expect(composed.totalCount, `the composed ordering (${sort}) counts the filtered rows`).toBe(composed.items.length);
      expect(idsIn(composed), `the composed ordering (${sort}) excludes the bounded-out rows`)
        .toEqual(expect.not.arrayContaining([9001, 9010, 9013, 9017]));
    }

    // Only the exact names are a price ordering. An unsupported spelling keeps the default ID order
    // and brings no currency requirement along with it.
    const unsupportedSort = await readPaged("sort=price-ascending");
    const defaultOrder = byIdOrder(publishedRows());
    expect(unsupportedSort.totalCount).toBe(defaultOrder.length);
    expect(idsIn(unsupportedSort), "an unsupported sort keeps the default ID order")
      .toEqual(idsOf(defaultOrder.slice(0, LIVE_MAX_PAGE_SIZE)));

    // A price ordering with an absent, empty, or blank currency is a bad request, and the Web host
    // passes the API's ProblemDetails through unchanged rather than answering something else.
    for (const invalidQuery of [
      "sort=price-asc",
      "sort=price-desc",
      "sort=price-asc&currency=",
      "sort=price-desc&currency=%20%20",
      "sort=%20price-asc%20",
    ]) {
      const response = await request.get(
        absoluteLiveUrl(`/api/listings/page?${invalidQuery}&page=1&pageSize=${LIVE_PAGE_SIZE}`));
      expect(response.status(), `the Web host answers 400 for '${invalidQuery}'`).toBe(400);
      expect(response.headers()["content-type"], `the answer to '${invalidQuery}' is a problem document`)
        .toContain("application/problem+json");
      const problem = await response.json();
      expect(problem.title, `the established listings-filter title reaches the caller for '${invalidQuery}'`)
        .toBe("Invalid listings filters.");
      expect(problem.detail, `the answer names the missing currency for '${invalidQuery}'`)
        .toBe("Query parameter 'currency' is required when 'sort' requests price ordering.");
      expect(typeof problem.traceId, `the problem carries a traceId for '${invalidQuery}'`).toBe("string");
      expect(String(problem.traceId).length, `the traceId is not empty for '${invalidQuery}'`).toBeGreaterThan(0);
    }

    // The ordering never changes what the screen shows for an amount: each row keeps its own source
    // currency, so a sorted page and an unsorted one carry the same amounts.
    const unsortedUsd = await readPaged("currency=USD");
    expect(pricesIn(unsortedUsd).sort((left, right) => left - right), "ordering reorders rows without touching amounts")
      .toEqual(pricesIn(usdAscending));
  });
});

// ---------------------------------------------------------------------------------------------
// Case 8: one page is its own window over the filtered, sorted catalog
// ---------------------------------------------------------------------------------------------

// The paged route closes a page over the listing ids the filters and the sort kept, then reads the cards
// for exactly those ids in one statement. Three things must stay exactly as they were when it does, and
// each is something a page would otherwise get wrong:
// - the published-only predicate and every filter sit inside the window, so a page can never be filled
//   with rows the request was not allowed to see. The fixture places unpublished rows exactly where a
//   careless window would reach them: 9017 and 9018 sit directly behind the published rows the default
//   order page 3 reads, 9209-9214 directly behind the last page, and 9017 and 9211 match the composed
//   filter outright.
// - the same sort direction with its ID-ascending tie-breaker is reapplied to the card read, so a tie
//   group cut by a window boundary keeps both halves in the right order and the page is not silently
//   reordered by ID.
// - every card still carries its own cover out of the same single read: its first ordered photo, or the
//   older single reference when it has no ordered photos, or nothing at all when it has neither.
test.describe("Live paged window", () => {
  type PagedCard = {
    id: number;
    make: string;
    model: string;
    trimOrVariant: string | null;
    year: number;
    price: number;
    originalCurrencyCode: string;
    mileage: number;
    fuelType: string | null;
    transmission: string | null;
    bodyType: string | null;
    location: string | null;
    imageUrl: string | null;
    isNew: boolean;
  };

  type PagedWindow = {
    items: PagedCard[];
    page: number;
    pageSize: number;
    totalCount: number;
    totalPages: number;
  };

  test("a later page answers with exactly its own rows, order, covers, and totals", async ({ request }) => {
    test.setTimeout(240_000);

    const unpublishedRowIds = idsOf(unpublishedRows());

    // Read a window through the same Web host the browser uses, so this is the public route rather than
    // a second query path.
    const readWindow = async (filterQuery: string, pageNumber: number, pageSize: number): Promise<PagedWindow> => {
      const params = new URLSearchParams(filterQuery);
      params.set("page", String(pageNumber));
      params.set("pageSize", String(pageSize));
      const response = await request.get(absoluteLiveUrl(`/api/listings/page?${params.toString()}`));
      expect(response.status(), `the paged route answers page ${pageNumber} of '${filterQuery}' through the Web host`)
        .toBe(200);

      const window: PagedWindow = await response.json();
      expect(window.page, `page ${pageNumber} reports the page it answered`).toBe(pageNumber);
      expect(window.pageSize, `page ${pageNumber} reports the requested page size`).toBe(pageSize);
      return window;
    };

    const idsIn = (window: PagedWindow): number[] => window.items.map(item => item.id);
    const coversIn = (window: PagedWindow): (string | null)[] => window.items.map(item => item.imageUrl);

    // A card is the row it came from, cover included: the first ordered photo when the listing has
    // ordered photos, the older single reference when it has none, and nothing when it has neither.
    const expectCardMatchesRow = (item: PagedCard, message: string): void => {
      const row = findRow(item.id);
      expect(
        {
          make: item.make,
          model: item.model,
          trimOrVariant: item.trimOrVariant,
          year: item.year,
          price: item.price,
          originalCurrencyCode: item.originalCurrencyCode,
          mileage: item.mileage,
          fuelType: item.fuelType,
          transmission: item.transmission,
          bodyType: item.bodyType,
          location: item.location,
          imageUrl: item.imageUrl,
          isNew: item.isNew,
        },
        message,
      ).toEqual({
        make: row.make,
        model: row.model,
        trimOrVariant: row.trimOrVariant,
        year: row.year,
        price: Number(row.price),
        originalCurrencyCode: row.currency,
        mileage: row.mileage,
        fuelType: row.fuelType,
        transmission: row.transmission,
        bodyType: row.bodyType,
        location: row.location,
        imageUrl: coverOf(row),
        isNew: row.isNew,
      });
    };

    const expectWholeWindow = (
      window: PagedWindow,
      rows: LiveListingRow[],
      pageNumber: number,
      pageCount: number,
      message: string,
    ): void => {
      expect(window.totalCount, `${message}: the total covers the whole filter, not the window`)
        .toBe(rows.length);
      expect(window.totalPages, `${message}: the page count covers the whole filter`).toBe(pageCount);
      expect(idsIn(window), `${message}: ${idsOf(pageSlice(rows, pageNumber, window.pageSize)).length} ids in order`)
        .toEqual(idsOf(pageSlice(rows, pageNumber, window.pageSize)));
      expect(coversIn(window), `${message}: each card reports its own cover`)
        .toEqual(pageSlice(rows, pageNumber, window.pageSize).map(row => coverOf(row)));
      expect(
        idsIn(window).filter(id => unpublishedRowIds.includes(id)),
        `${message}: no unpublished row enters the window`,
      ).toEqual([]);
      window.items.forEach(item => expectCardMatchesRow(item, `${message}: card ${item.id} is its own row`));
    };

    // 1. The default ordering, later pages, no filter at all. Page 3 is where a window built over every
    //    row would look identical while the card read would still have to pick the singleton-only row
    //    9016 out of the eight. Page 17 is the last page of the published catalog: a window that ignored
    //    publication would read 9203-9206 here instead of 9205-9208, and the six unpublished controls
    //    9209-9214 sit immediately after the last published row.
    const publishedById = byIdOrder(publishedRows());
    const defaultPageCount = totalPages(publishedById.length);
    for (const pageNumber of [3, defaultPageCount]) {
      const answered = await readWindow("", pageNumber, LIVE_PAGE_SIZE);
      expectWholeWindow(answered, publishedById, pageNumber, defaultPageCount, `default order page ${pageNumber}`);
    }

    const singletonOnlyWindow = pageSlice(publishedById, 3);
    expect(singletonOnlyWindow.map(row => row.id), "the default order page 3 reaches the singleton-only row")
      .toContain(9016);
    expect(
      pageSlice(publishedById, defaultPageCount).map(row => row.id),
      "the last published page ends at the row before the unpublished controls",
    ).toEqual([9205, 9206, 9207, 9208]);

    // 2. The composed filter the screen applies through its own controls, on a later page. Its four
    //    year-2023 rows tie (6, 8, 9008, 9009) and the tie group is cut exactly in half by the window
    //    boundary: the head closes the first window, the tail opens the second, and both halves stay ID
    //    ascending. 9017 and 9211 match every predicate of this filter and must stay out of both halves.
    const composedOrder = filterPublished({ ...COMPOSED_FILTER });
    const composedQuery = new URL(absoluteLiveUrl(composedFilterUrl())).searchParams.toString();
    const composedPageCount = totalPages(composedOrder.length);
    expect(composedPageCount, "the composed filter spans more than one window").toBeGreaterThan(1);

    const composedWindows: PagedWindow[] = [];
    for (let pageNumber = 1; pageNumber <= composedPageCount; pageNumber += 1) {
      const answered = await readWindow(composedQuery, pageNumber, LIVE_PAGE_SIZE);
      expectWholeWindow(answered, composedOrder, pageNumber, composedPageCount, `composed filter page ${pageNumber}`);
      composedWindows.push(answered);
    }

    const tiedYearRows = composedOrder.filter(
      row => row.year === composedOrder[composedOrder.length - 1].year);
    const tiedYearIds = idsOf(tiedYearRows);
    expect(tiedYearIds.length, "the composed filter ends on a group of rows that tie on the sorted field")
      .toBeGreaterThan(1);
    expect(tiedYearIds, "the tie group is ID ascending").toEqual([...tiedYearIds].sort((left, right) => left - right));

    const composedFirstIds = idsIn(composedWindows[0]);
    const composedSecondIds = idsIn(composedWindows[1]);
    const tiedHead = tiedYearIds.filter(id => composedFirstIds.includes(id));
    const tiedTail = tiedYearIds.filter(id => !composedFirstIds.includes(id));
    expect(tiedHead.length, "part of the tie group belongs to the first window").toBeGreaterThan(0);
    expect(tiedTail.length, "the rest of the tie group belongs to the second window").toBeGreaterThan(0);
    expect(composedFirstIds.slice(-tiedHead.length), "the head of the tie group closes the first window")
      .toEqual(tiedHead);
    expect(composedSecondIds.slice(0, tiedTail.length), "the tail of the tie group opens the second window")
      .toEqual(tiedTail);

    // The composed page is the filter's own year-ascending order, never an accidental ID order: the two
    // low-id rows sit inside the tie group at the end rather than at the front.
    const ascendingCopy = [...composedFirstIds].sort((left, right) => left - right);
    expect(
      composedFirstIds.some((id, index) => id !== ascendingCopy[index]),
      "the composed window keeps the applied ordering rather than falling back to ID order",
    ).toBe(true);

    // 3. A sort direction across the whole published catalog, on its last window at the API's own maximum
    //    page size. The tail of a year-desc ordering is a set of tied years whose IDs are interleaved
    //    with the years before them, so this fails if the outer read lost the sort or the tie-breaker.
    const yearDescending = inSortOrder(publishedById, "year-desc");
    const yearPageCount = totalPages(yearDescending.length, LIVE_MAX_PAGE_SIZE);
    const yearWindow = pageSlice(yearDescending, yearPageCount, LIVE_MAX_PAGE_SIZE);
    const yearAnswered = await readWindow("sort=year-desc", yearPageCount, LIVE_MAX_PAGE_SIZE);
    expectWholeWindow(yearAnswered, yearDescending, yearPageCount, yearPageCount, "year-desc last page");

    const yearValues = yearWindow.map(row => row.year);
    expect(yearValues, "the window is ordered by year descending")
      .toEqual([...yearValues].sort((left, right) => right - left));
    const yearIds = idsIn(yearAnswered);
    const yearIdsAscendingCopy = [...yearIds].sort((left, right) => left - right);
    expect(
      yearIds.some((id, index) => id !== yearIdsAscendingCopy[index]),
      "the sorted window is not the same rows in ID order",
    ).toBe(true);

    const idsByYear = new Map<number, number[]>();
    yearWindow.forEach(row => {
      const yearGroup = idsByYear.get(row.year) ?? [];
      yearGroup.push(row.id);
      idsByYear.set(row.year, yearGroup);
    });
    expect(idsByYear.size, "the sorted window holds more than one tied year group").toBeGreaterThan(1);
    for (const [year, yearGroup] of idsByYear) {
      expect(yearGroup, `year ${year} ties stay ID ascending inside the window`)
        .toEqual([...yearGroup].sort((left, right) => left - right));
    }

    // 4. The facet routes are untouched by how a page window is chosen: they still describe the published
    //    catalog, not the current page.
    const facetRoutes: Array<{ name: string; path: string; expected: string[] }> = [
      { name: "makes", path: "/api/listings/makes", expected: expectedMakeOptions() },
      { name: "locations", path: "/api/listings/locations", expected: expectedLocationOptions() },
      { name: "currencies", path: "/api/listings/currencies", expected: expectedCurrencyOptions() },
    ];
    for (const facet of facetRoutes) {
      const response = await request.get(absoluteLiveUrl(facet.path));
      expect(response.status(), `the ${facet.name} route still answers through the Web host`).toBe(200);
      expect(await response.json(), `the ${facet.name} route still reports the published options`)
        .toEqual(facet.expected);
    }
  });

  for (const viewport of VIEWPORTS) {
    test(`the rendered later page of the composed filter keeps its own cards at ${viewport.width}px (${viewport.layout})`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      const composedOrder = filterPublished({ ...COMPOSED_FILTER });
      await gotoLiveListings(page, composedFilterUrl(2));

      await expectWindow(
        page,
        composedOrder,
        2,
        `the composed filter's second window at ${viewport.width}px`,
      );

      // The rows this window owns carry no picture in any shape, so the card keeps its placeholder and
      // renders no image element for them.
      for (const row of pageSlice(composedOrder, 2)) {
        const card = cardOf(page, row.id);
        await expect(card, `card ${row.id} is rendered on the second window`).toBeAttached();
        expect(coverOf(row), `the fixture gives listing ${row.id} no picture`).toBeNull();
        await expect(card.locator("img"), `card ${row.id} renders no image element`).toHaveCount(0);
        await expect(card.locator(".image-placeholder"), `card ${row.id} keeps its placeholder`).toHaveCount(1);
      }

      // Back one window through the real control: the head of the same tie group and the cards that do
      // own a cover, all still the same rows the filter ordered.
      await goToPage(page, "Previous");
      await expectWindow(page, composedOrder, 1, `the composed filter's first window at ${viewport.width}px`);

      for (const row of pageSlice(composedOrder, 1)) {
        const card = cardOf(page, row.id);
        const cover = coverOf(row);
        if (cover === null) {
          await expect(card.locator("img"), `card ${row.id} shows no picture`).toHaveCount(0);
          continue;
        }

        // The card's own cover: its first ordered photo, or the older single reference it carries.
        await expect(card.locator("img"), `card ${row.id} shows its own cover`)
          .toHaveCount(1);
        await expect(card.locator("img"), `card ${row.id} reports the cover the listing owns`)
          .toHaveAttribute("src", cover);
      }
    });
  }
});

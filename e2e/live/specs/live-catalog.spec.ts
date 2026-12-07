// Live catalog regressions over the real path: Chromium -> Web host proxy -> API -> isolated
// PostgreSQL. These are the cases the mocked suite cannot prove: that the published-only predicate
// is applied before the count and the page window, that a price bound is a comparison inside the one
// source currency it is paired with, that a facet option list is built from published rows only, and
// that a composed listings link survives a real reload, browser history, and a details round trip.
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
  composedFilterUrl,
  expectedCurrencyOptions,
  expectedLocationOptions,
  expectedMakeOptions,
  filterPublished,
  findRow,
  idsOf,
  liveCatalogSummary,
  pageSlice,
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
// opened, read, and dismissed with Escape, which restores the applied value.
const comboboxOptionLabels = async (page: Page, combobox: Locator): Promise<string[]> => {
  const listboxId = await combobox.getAttribute("aria-controls");
  expect(listboxId, "every listings combobox references its own option listbox").not.toBeNull();
  const listbox = page.locator(`#${listboxId}`);
  await combobox.click();
  await expect(listbox, "the combobox opened its option list").toBeVisible();
  const labels = await listbox.locator(".filter-option-item button").allInnerTexts();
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
    // page size is the API's own maximum, so one request reads the whole published catalog.
    const pagedResponse = await request.get(absoluteLiveUrl(`/api/listings/page?page=1&pageSize=${LIVE_MAX_PAGE_SIZE}`));
    expect(pagedResponse.status(), "the paged route answers the Web host request").toBe(200);
    const pagedBody = await pagedResponse.json();
    expect(pagedBody.totalCount, "the paged count excludes unpublished rows").toBe(unfiltered.length);
    expect(pagedBody.items.map((item: { id: number }) => item.id), "the paged items exclude unpublished rows")
      .toEqual(publishedIds);
    expect(pagedBody.pageSize, "the paged route echoes the requested page size").toBe(LIVE_MAX_PAGE_SIZE);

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

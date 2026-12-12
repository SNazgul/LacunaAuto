// Live bounded Home feed over the real path: Chromium -> Web host proxy -> API -> isolated PostgreSQL.
//
// What the mocked suite cannot prove here: that Home's own request is one bounded page through the
// Web proxy and not a download of the published catalog, that the window it renders is exactly the
// window the store answered - published rows only, in the store's own default order, ties included -
// that the totals the preview reports are the totals of the whole catalog rather than of the rows it
// received, that the preview's own control is a keyboard-reachable link that lands on the full
// catalog, and that Listings then reaches the rows Home left out through its normal paging, including
// the rows no single request could carry. The preserved unpaged public route is read here directly,
// which is also why no screen has to read it.
//
// Every expectation comes from live/live-catalog.ts, the same catalog the harness wrote into the
// isolated database and verified through the Web proxy. The listings API is never mocked here.
import { expect, Locator, Page, test as baseTest } from "@playwright/test";
import * as path from "node:path";
import {
  HOME_PREVIEW_PAGE_SIZE,
  LIVE_MAX_PAGE_SIZE,
  LIVE_PAGE_SIZE,
  byIdOrder,
  homePreviewRows,
  idsOf,
  publishedCatalogPages,
  publishedRows,
  publishedRowsOutsideHomePreview,
  totalPages,
  unpublishedRows,
} from "../live-catalog";
import {
  absoluteLiveUrl,
  liveWebOrigin,
  LIVE_ARTIFACTS_DIR,
  readVerifiedLiveDescriptor,
  type LiveRunDescriptor,
} from "../live-runtime";

const test = baseTest.extend<{ run: LiveRunDescriptor }>({
  // auto: the guard runs for every live case even when a case does not ask for the fixture. The run
  // descriptor must exist, and it must record the catalog the setup verified through the Web proxy.
  run: [async ({}, use) => {
    const descriptor = readVerifiedLiveDescriptor();
    if (descriptor.webOrigin !== liveWebOrigin()) {
      throw new Error(
        `The live run was verified against ${descriptor.webOrigin} but the browser is configured for ` +
        `${liveWebOrigin()}. A live case must not run against another origin.`,
      );
    }

    const published = publishedRows();
    if (published.length <= HOME_PREVIEW_PAGE_SIZE) {
      throw new Error(
        `The verified catalog holds ${published.length} published rows, so a Home preview of ` +
        `${HOME_PREVIEW_PAGE_SIZE} would be the whole catalog and this case would prove nothing.`,
      );
    }

    await use(descriptor);
  }, { auto: true }],
});

// The two Home layouts, and the three languages the preview names itself in.
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

type ScreenLanguage = {
  language: "en" | "uk" | "ru";
  regionalFormat: string;
  // The exact text the screen composes from its localized template, with the preview size and the
  // published count filled in.
  summary: (previewCount: number, totalCount: number) => string;
  seeAllName: string;
};

const SCREEN_LANGUAGES: ScreenLanguage[] = [
  {
    language: "en",
    regionalFormat: "en-US",
    summary: (previewCount, totalCount) => `Showing ${previewCount} of ${totalCount} listings`,
    seeAllName: "See all listings",
  },
  {
    language: "uk",
    regionalFormat: "uk-UA",
    summary: (previewCount, totalCount) => `Показано ${previewCount} з ${totalCount} оголошень`,
    seeAllName: "Дивитися всі оголошення",
  },
  {
    language: "ru",
    regionalFormat: "ru-RU",
    summary: (previewCount, totalCount) => `Показано ${previewCount} из ${totalCount} объявлений`,
    seeAllName: "Смотреть все объявления",
  },
];

const useLanguage = async (page: Page, language: ScreenLanguage): Promise<void> => {
  await page.addInitScript(preferences => {
    window.localStorage.setItem("lacuna_user_preferences", JSON.stringify(preferences));
  }, {
    Language: language.language,
    RegionalFormat: language.regionalFormat,
    CurrencyCode: "USD",
  });
};

// ---------------------------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------------------------

const listingCards = (page: Page): Locator => page.locator(".listing-card");
const resultCount = (page: Page): Locator => page.locator(".result-count");
const paginationIndicator = (page: Page): Locator => page.locator(".pagination-indicator");
const pageButton = (page: Page, name: "Next" | "Previous"): Locator =>
  page.getByRole("button", { name, exact: true });
const feedMoreSummary = (page: Page): Locator => page.locator(".feed-more-summary");
const feedMoreLink = (page: Page): Locator => page.locator(".feed-more-link");

// ---------------------------------------------------------------------------------------------
// Readiness and observable state
// ---------------------------------------------------------------------------------------------

const waitForAppReady = async (page: Page, readySelector: string): Promise<void> => {
  await page.waitForSelector(readySelector, { state: "attached", timeout: 45_000 });
  await page.locator('[data-lacuna-loading="true"]').waitFor({ state: "hidden", timeout: 45_000 });
};

const gotoLiveHome = async (page: Page): Promise<void> => {
  await page.goto(absoluteLiveUrl("/"), { waitUntil: "load" });
  await waitForAppReady(page, ".home-page");
};

const gotoLiveListings = async (page: Page, relativeUrl: string): Promise<void> => {
  await page.goto(absoluteLiveUrl(relativeUrl), { waitUntil: "load" });
  await waitForAppReady(page, ".listings-page");
  await expect(resultCount(page)).toHaveText(/\d+/, { timeout: 45_000 });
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

// The exact window the bounded Home preview may show: the catalog's own first page, in the store's
// default order (ID ascending, which is also the tie-break every ordering ends with).
const expectedPreviewIds = (): number[] => idsOf(homePreviewRows());

const expectHomePreviewWindow = async (page: Page, message: string): Promise<number[]> => {
  const previewIds = expectedPreviewIds();
  const unpublishedIds = idsOf(unpublishedRows());
  await expect(listingCards(page), `${message}: ${previewIds.length} card(s)`).toHaveCount(previewIds.length);

  let rendered: number[] = [];
  await expect.poll(async () => {
    rendered = await cardIdsOnPage(page);
    return rendered;
  }, { message: `${message}: the rendered cards are the bounded first page in the stored order` })
    .toEqual(previewIds);

  const leaked = rendered.filter(id => unpublishedIds.includes(id));
  expect(leaked, `${message}: no unpublished row is on the Home feed`).toHaveLength(0);
  return rendered;
};

// ---------------------------------------------------------------------------------------------
// Requests the running screen really issued
// ---------------------------------------------------------------------------------------------

const requestsOnPath = (page: Page, pathname: string): URL[] => {
  const webOrigin = new URL(liveWebOrigin()).origin;
  const urls: URL[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin === webOrigin && url.pathname === pathname) {
      urls.push(url);
    }
  });

  return urls;
};

const responsesOnPath = (page: Page, pathname: string): { url: URL; body: unknown }[] => {
  const webOrigin = new URL(liveWebOrigin()).origin;
  const bodies: { url: URL; body: unknown }[] = [];
  page.on("response", async response => {
    const url = new URL(response.url());
    if (url.origin !== webOrigin || url.pathname !== pathname) {
      return;
    }

    try {
      bodies.push({ url, body: await response.json() });
    } catch {
      bodies.push({ url, body: null });
    }
  });

  return bodies;
};

type PagedCardsResponse = {
  items: { id: number }[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
};

const describeRequest = (request: URL): string => `${request.pathname}${request.search}`;

// ---------------------------------------------------------------------------------------------
// Keyboard reachability of the preview's own control
// ---------------------------------------------------------------------------------------------

const describeFocus = (): string => {
  const active = document.activeElement;
  if (active === null || active === document.body) {
    return "the page itself";
  }

  const element = active as HTMLElement;
  const label = element.getAttribute("aria-label") ?? (element.textContent ?? "").trim().slice(0, 40);
  return element.id !== "" ? `#${element.id}` : `${element.tagName.toLowerCase()} (${label})`;
};

// Tab walks the real tab order until it lands on the control the case needs, and fails with the order
// it actually saw. Every preview card is an anchor to its own listing, so the Tab order walks through
// the preview before it reaches the catalog link behind the header controls and the category chips.
const focusByTabbing = async (page: Page, target: Locator, maxTabs: number, message: string): Promise<void> => {
  const visited: string[] = [];
  for (let index = 0; index < maxTabs; index++) {
    await page.keyboard.press("Tab");
    visited.push(await page.evaluate(describeFocus));
    if (await target.evaluate(element => element === document.activeElement)) {
      return;
    }
  }

  throw new Error(`${message}. Tab order visited: ${visited.join(" -> ")}`);
};

const horizontalOverflowOf = async (page: Page): Promise<{ scrollWidth: number; clientWidth: number }> =>
  await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));

const screenshotPath = (name: string): string => path.join(LIVE_ARTIFACTS_DIR, "screenshots", `${name}.png`);

// The published catalog cut into the windows its own screen produces at its default page size.
const catalogWindows = (): number[][] =>
  publishedCatalogPages(LIVE_PAGE_SIZE).map(window => idsOf(window));

// ---------------------------------------------------------------------------------------------
// Case 1: Home asks for one bounded page, and the store answers exactly that page
// ---------------------------------------------------------------------------------------------

test.describe("Home's bounded feed request and its rendered window", () => {
  for (const viewport of VIEWPORTS) {
    test(`the Home feed is one bounded page of published rows at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const catalogRequests = requestsOnPath(page, "/api/listings");
      const previewRequests = requestsOnPath(page, "/api/listings/page");
      const previewResponses = responsesOnPath(page, "/api/listings/page");
      const published = byIdOrder(publishedRows());
      const pageCount = totalPages(published.length, LIVE_PAGE_SIZE);

      await gotoLiveHome(page);
      await expectHomePreviewWindow(page, `the ${viewport.width}px Home feed`);

      await expect.poll(() => previewRequests.length, { message: "Home issued its own bounded request" })
        .toBeGreaterThan(0);
      for (const request of previewRequests) {
        expect(request.searchParams.size, `Home's request carries only its window: ${describeRequest(request)}`)
          .toBe(2);
        expect(request.searchParams.get("page"), `Home asks for the first window: ${describeRequest(request)}`)
          .toBe("1");
        expect(
          request.searchParams.get("pageSize"),
          `Home asks for ${HOME_PREVIEW_PAGE_SIZE} rows: ${describeRequest(request)}`,
        ).toBe(String(HOME_PREVIEW_PAGE_SIZE));
      }

      expect(catalogRequests, "Home never requests the unpaged catalog route").toHaveLength(0);

      // The answer itself is bounded: fewer cards than the catalog, and the totals describe the whole
      // catalog. A screen that downloaded every row and cut it locally could not produce this pair.
      await expect.poll(() => previewResponses.length, { message: "the bounded request was answered" })
        .toBeGreaterThan(0);
      for (const entry of previewResponses) {
        const body = entry.body as PagedCardsResponse;
        expect(body.items.length, `the answer carries ${HOME_PREVIEW_PAGE_SIZE} rows, not the catalog`)
          .toBe(HOME_PREVIEW_PAGE_SIZE);
        expect(body.page, "the answer is page 1").toBe(1);
        expect(body.pageSize, "the answer is the requested window size").toBe(HOME_PREVIEW_PAGE_SIZE);
        expect(body.totalCount, "the answer reports the whole published catalog")
          .toBe(published.length);
        expect(body.totalPages, "the answer reports the catalog's page count").toBe(pageCount);
        expect(body.items.map(card => card.id), "the answered rows are the catalog's first page")
          .toEqual(expectedPreviewIds());
      }

      const overflow = await horizontalOverflowOf(page);
      expect(overflow.scrollWidth, `no horizontal overflow at ${viewport.width}px`)
        .toBeLessThanOrEqual(overflow.clientWidth + 1);
      await page.screenshot({ path: screenshotPath(`home-feed-${viewport.width}px`), fullPage: true });
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 2: the preview says what it left out, in every screen language, and its link is reachable
// ---------------------------------------------------------------------------------------------

test.describe("The preview names the catalog it left out", () => {
  for (const language of SCREEN_LANGUAGES) {
    test(`the summary and the catalog link are localized in ${language.language}`, async ({ page }) => {
      test.setTimeout(240_000);
      const published = publishedRows();
      await useLanguage(page, language);
      await gotoLiveHome(page);

      const previewIds = await expectHomePreviewWindow(page, `the ${language.language} Home feed`);
      const expectedSummary = language.summary(previewIds.length, published.length);
      await expect(feedMoreSummary(page), `the summary is localized in ${language.language}`)
        .toHaveText(expectedSummary);
      await expect(page.locator(".feed-more"), "the preview says what it left out").toHaveCount(1);

      const link = feedMoreLink(page);
      await expect(link, `the catalog link is one control in ${language.language}`).toHaveCount(1);
      await expect(link, `the catalog link names itself in ${language.language}`)
        .toHaveAccessibleName(language.seeAllName);
      await expect(link, "the catalog link is a real link to the listings route")
        .toHaveAttribute("href", /\/listings$/);

      // Keyboard: Tab reaches it in the real order, Enter follows it. The preview cards are tab stops on
      // the way, so the walk has to be long enough to pass them.
      await focusByTabbing(
        page,
        link,
        previewIds.length + 8,
        `Tab must reach the ${language.language} catalog link`);
      await expect(link, `the catalog link is focusable in ${language.language}`).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page, `Enter follows the link in ${language.language}`).toHaveURL(/\/listings$/);
      await waitForAppReady(page, ".listings-page");

      // The route the link opens is the full catalog, not another copy of the preview.
      await expect(listingCards(page), "the catalog opens on its own first window")
        .toHaveCount(HOME_PREVIEW_PAGE_SIZE);
      await expect(paginationIndicator(page), "the catalog knows how many pages it has")
        .toContainText(String(totalPages(published.length, LIVE_PAGE_SIZE)));
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 3: Listings reaches the rows the preview left out, page by page
// ---------------------------------------------------------------------------------------------

test.describe("The catalog behind the preview", () => {
  for (const viewport of VIEWPORTS) {
    test(`the preview link reaches rows Home never showed at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const catalogRequests = requestsOnPath(page, "/api/listings");
      const previewRequests = requestsOnPath(page, "/api/listings/page");
      const published = byIdOrder(publishedRows());
      const previewIds = expectedPreviewIds();
      const beyondPreviewIds = idsOf(publishedRowsOutsideHomePreview());
      const windows = catalogWindows();
      // One request can never carry more than the API's maximum page, so these rows are only ever
      // reachable by paging. They are the rows a Home preview of this size always leaves out.
      const singleRequestIds = new Set(idsOf(publishedCatalogPages(LIVE_MAX_PAGE_SIZE)[0]));

      await gotoLiveHome(page);
      await expectHomePreviewWindow(page, `the ${viewport.width}px Home feed`);

      await feedMoreLink(page).click();
      await expect(page, "the preview link opens the listings route").toHaveURL(/\/listings$/);
      await waitForAppReady(page, ".listings-page");
      await expect(resultCount(page), "the catalog header counts every published row")
        .toContainText(String(published.length));

      // The catalog starts where the preview stopped, so the two windows are the same first page.
      await expect.poll(() => cardIdsOnPage(page), { message: "the catalog's first window" })
        .toEqual(previewIds);
      await expect(paginationIndicator(page), "the catalog knows it has more than one page")
        .toContainText(String(windows.length));

      // Its normal paging walks windows the Home feed never rendered.
      await pageButton(page, "Next").click();
      await expect.poll(() => cardIdsOnPage(page), { message: "the catalog's second window" })
        .toEqual(windows[1]);
      const unseenOnSecondWindow = windows[1].filter(id => !previewIds.includes(id));
      expect(unseenOnSecondWindow.length, "the second window holds rows the preview left out")
        .toBeGreaterThan(0);

      // And it keeps going: a window made of rows no single request could carry.
      const bulkPage = windows.findIndex(window => window.every(id => !singleRequestIds.has(id))) + 1;
      expect(bulkPage, "the catalog has a window no single maximum-size request can reach")
        .toBeGreaterThan(0);
      await gotoLiveListings(page, `/listings?page=${bulkPage}`);
      await expect.poll(() => cardIdsOnPage(page), { message: `catalog page ${bulkPage}` })
        .toEqual(windows[bulkPage - 1]);
      expect(
        windows[bulkPage - 1].filter(id => !previewIds.includes(id)).length,
        `page ${bulkPage} is made of rows the preview left out`,
      ).toBeGreaterThan(0);

      // The last window is reachable too, and paging ends exactly there.
      const lastPage = windows.length;
      await gotoLiveListings(page, `/listings?page=${lastPage}`);
      await expect.poll(() => cardIdsOnPage(page), { message: `catalog page ${lastPage}` })
        .toEqual(windows[lastPage - 1]);
      await expect(pageButton(page, "Next"), `the last catalog page offers no further page`)
        .toBeDisabled();

      const everyWindow = windows.flat();
      expect(everyWindow.length, "every published row sits on exactly one catalog page")
        .toBe(published.length);
      expect(everyWindow, "the catalog pages cover every published row and nothing else")
        .toEqual(idsOf(published));
      expect(beyondPreviewIds.length, "the rows behind the preview are real rows")
        .toBeGreaterThan(0);
      expect(windows.some(window => window.some(id => beyondPreviewIds.includes(id))),
        "at least one catalog window holds a row the preview left out").toBe(true);

      expect(catalogRequests, "walking the catalog never falls back to the unpaged route")
        .toHaveLength(0);
      expect(previewRequests.length, "the catalog walks the paged route page by page")
        .toBeGreaterThan(1);

      const overflow = await horizontalOverflowOf(page);
      expect(overflow.scrollWidth, `no horizontal overflow at ${viewport.width}px on the catalog`)
        .toBeLessThanOrEqual(overflow.clientWidth + 1);
      await page.screenshot({ path: screenshotPath(`home-feed-catalog-${viewport.width}px`), fullPage: false });
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 4: the unpaged public route stays whole, which is exactly why no screen asks for it
// ---------------------------------------------------------------------------------------------

test.describe("The preserved unpaged catalog route", () => {
  test("GET /api/listings still answers every published row while Home reads only its page", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const catalogRequests = requestsOnPath(page, "/api/listings");
    const published = byIdOrder(publishedRows());

    await gotoLiveHome(page);
    await expectHomePreviewWindow(page, "the Home feed in front of the unpaged route");
    expect(catalogRequests, "Home does not read the unpaged route").toHaveLength(0);

    const unpaged = await request.get(absoluteLiveUrl("/api/listings"));
    expect(unpaged.status(), "the unpaged catalog route still answers").toBe(200);
    const unpagedCards = await unpaged.json() as { id: number }[];
    expect(unpagedCards.map(card => card.id), "and still answers with every published row in the stored order")
      .toEqual(idsOf(published));

    const bounded = await request.get(absoluteLiveUrl(`/api/listings/page?page=1&pageSize=${HOME_PREVIEW_PAGE_SIZE}`));
    expect(bounded.status(), "the bounded route answers the same catalog").toBe(200);
    const boundedBody = await bounded.json() as PagedCardsResponse;
    expect(boundedBody.items.length, "the bounded route answers one window").toBe(HOME_PREVIEW_PAGE_SIZE);
    expect(boundedBody.totalCount, "and reports the whole catalog behind it").toBe(published.length);

    // Both routes answer the same rows the same way: the preview window is a prefix of the whole
    // catalog, not a different projection of it.
    const previewIds = expectedPreviewIds();
    const unpagedPreview = unpagedCards.filter(card => previewIds.includes(card.id));
    expect(unpagedPreview.length, "the unpaged route carries the same preview rows").toBe(previewIds.length);
    expect(boundedBody.items.map(card => card.id), "in the same order").toEqual(previewIds);
  });
});

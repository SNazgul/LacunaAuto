// Live Home entry into the Listings filters over the real path: Chromium -> Web host proxy -> API ->
// isolated PostgreSQL.
//
// What the mocked suite cannot prove here: that a keyboard activation on Home really drives the
// running app through the Web proxy into the Listings screen, that the entered Listings screen opens
// its own one filter element - the full-screen dialog below the desktop breakpoint, the persistent
// sidebar from it - and moves focus into it, that the dialog keeps its containment and its
// close/apply lifecycle when it was entered this way, that focus lands back on the Listings trigger,
// that a filter applied inside the entered panel narrows the real published catalog and survives the
// trigger re-open and browser history, that the Home filters control re-enters the applied listings
// link the same app session last reached - same narrowed catalog, same applied request - while a
// cleared filter stays cleared, and that one entry request serves exactly one arrival so no later
// visit reopens a panel the visitor already closed.
//
// Every expectation comes from live/live-catalog.ts, the same catalog the harness wrote into the
// isolated database and verified through the Web proxy. The listings API is never mocked here, and
// Home itself is asserted to ask for a bounded preview of the unfiltered catalog through the paged
// route and never for the whole catalog: the filter set stays in Listings alone.
import { expect, Locator, Page, test as baseTest } from "@playwright/test";
import * as path from "node:path";
import {
  HOME_PREVIEW_PAGE_SIZE,
  LIVE_PAGE_SIZE,
  filterPublished,
  idsOf,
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

    await use(descriptor);
  }, { auto: true }],
});

// The two layouts the same filter element has, at the widths the screens are used at. 390 and 768 are
// both below the 1024px desktop breakpoint, so both take the full-screen dialog; 1440 takes the
// persistent sidebar.
const MODAL_VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 768, height: 900 },
];
const SIDEBAR_VIEWPORT = { width: 1440, height: 900 };

// ---------------------------------------------------------------------------------------------
// Screen language
// ---------------------------------------------------------------------------------------------

// The live suite pins the browser locale to en-US, so a case that wants Ukrainian or Russian strings
// has to say so through the same preferences store the screen reads. Each language runs on its own
// page with exactly one init script: Playwright runs multiple addInitScript callbacks in undefined
// order, so a page must never carry two writers of the same preference key.
type ScreenLanguage = {
  language: "en" | "uk" | "ru";
  regionalFormat: string;
  searchName: string;
  filterName: string;
  filtersName: string;
  closeName: string;
  applyName: string;
};

const SCREEN_LANGUAGES: ScreenLanguage[] = [
  {
    language: "en",
    regionalFormat: "en-US",
    searchName: "Search",
    filterName: "Filter",
    filtersName: "Filters",
    closeName: "Close filters",
    applyName: "Show results",
  },
  {
    language: "uk",
    regionalFormat: "uk-UA",
    searchName: "Пошук",
    filterName: "Фільтр",
    filtersName: "Фільтри",
    closeName: "Закрити фільтри",
    applyName: "Показати результати",
  },
  {
    language: "ru",
    regionalFormat: "ru-RU",
    searchName: "Поиск",
    filterName: "Фильтр",
    filtersName: "Фильтры",
    closeName: "Закрыть фильтры",
    applyName: "Показать результаты",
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

const homeRoot = (page: Page): Locator => page.locator(".home-page");
const homeSearch = (page: Page): Locator => page.locator(".search-bar");
const homeFilters = (page: Page): Locator => page.locator("button.filter-button");
const listingsRoot = (page: Page): Locator => page.locator(".listings-page");
const resultCount = (page: Page): Locator => page.locator(".result-count");
const filterPanel = (page: Page): Locator => page.locator("#listings-filter-panel");
const filterPanelTitle = (page: Page): Locator => page.locator("#listings-filter-panel-title");
const filterPanelClose = (page: Page): Locator => page.locator(".filter-panel-close");
const filterPanelApply = (page: Page): Locator => page.locator(".filter-panel-apply");
const filterPanelActions = (page: Page): Locator => page.locator(".filter-panel-actions");
const filterBackdrop = (page: Page): Locator => page.locator(".filter-backdrop");
const filterTrigger = (page: Page): Locator => page.locator(".filter-trigger");
const filterTriggerBadge = (page: Page): Locator => page.locator(".filter-trigger-badge");
const filterChips = (page: Page): Locator => page.locator(".filter-chip");
const bodyTypeFilter = (page: Page): Locator => page.locator("#listings-body-type-filter");
const makeFilter = (page: Page): Locator => page.locator("#listings-make-filter");
const listingCards = (page: Page): Locator => page.locator(".listing-card");
const shellInertSelectors = [".page-header", ".listings-main", "nav.bottom-nav"];

// ---------------------------------------------------------------------------------------------
// Readiness and observable state
// ---------------------------------------------------------------------------------------------

// Blazor WebAssembly renders after the document load event, and the shell can render while its
// listings request is still in flight. Readiness is a rendered screen plus a hidden loading marker -
// never a fixed sleep. The result count is not part of it because that text is localized and each
// case compares rendered cards against the fixture instead.
const waitForAppReady = async (page: Page, readySelector: string): Promise<void> => {
  await page.waitForSelector(readySelector, { state: "attached", timeout: 45_000 });
  await page.locator('[data-lacuna-loading="true"]').waitFor({ state: "hidden", timeout: 45_000 });
};

const gotoLiveHome = async (page: Page): Promise<void> => {
  await page.goto(absoluteLiveUrl("/"), { waitUntil: "load" });
  await waitForAppReady(page, ".home-page");
};

const waitForListingsRendered = async (page: Page): Promise<void> => {
  await waitForAppReady(page, ".listings-page");
  await expect(resultCount(page), "the listings header reports a count").toHaveText(/\d+/);
};

const settle = async (page: Page, message: string): Promise<void> => {
  await expect(listingsRoot(page), `${message}: the listings screen is attached`).toBeAttached();
  await expect(page.locator('[data-lacuna-loading="true"]'), `${message}: no listings request is in flight`)
    .toHaveCount(0);
  await expect(resultCount(page), `${message}: the header reports a count`).toHaveText(/\d+/);
};

type FocusState = { id: string; tag: string; name: string; insidePanel: boolean };

const focusStateOf = async (page: Page): Promise<FocusState> =>
  await page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) {
      return { id: "", tag: "none", name: "", insidePanel: false };
    }

    const panel = document.getElementById("listings-filter-panel");
    const label = active.getAttribute("aria-label") ?? (active.textContent ?? "").trim().slice(0, 60);
    return {
      id: active.id ?? "",
      tag: active.tagName.toLowerCase(),
      name: label,
      insidePanel: panel instanceof HTMLElement && panel.contains(active),
    };
  });

const describeFocus = (state: FocusState): string =>
  state.id !== "" ? `#${state.id}` : `${state.tag} (${state.name})`;

// Keyboard activation is reached by Tab, not by programmatic focus, so the case walks the real tab
// order until it lands on the control it needs and fails with the order it actually saw.
const focusByTabbing = async (page: Page, target: Locator, maxTabs: number, message: string): Promise<void> => {
  const visited: string[] = [];
  for (let index = 0; index < maxTabs; index++) {
    await page.keyboard.press("Tab");
    const state = await focusStateOf(page);
    visited.push(describeFocus(state));
    if (await target.evaluate(element => element === document.activeElement)) {
      return;
    }
  }

  throw new Error(`${message}. Tab order visited: ${visited.join(" -> ")}`);
};

const filterPanelIsOpen = async (page: Page): Promise<boolean> =>
  filterPanel(page).evaluate(element => element.classList.contains("is-open"));

const cardIdsOnPage = async (page: Page): Promise<number[]> =>
  listingCards(page).evaluateAll(elements =>
    elements.map(element => {
      const id = element.id;
      if (!id.startsWith("listing-card-")) {
        throw new Error(`A rendered card does not name itself: '${id}'`);
      }

      return Number(id.slice("listing-card-".length));
    }));

// The whole rendered result window for a known filter, compared with the fixture the database holds.
const expectFixtureWindow = async (page: Page, rows: number[], message: string): Promise<void> => {
  const firstPage = rows.slice(0, LIVE_PAGE_SIZE);
  await expect(listingCards(page), `${message}: ${firstPage.length} card(s)`).toHaveCount(firstPage.length);
  await expect.poll(() => cardIdsOnPage(page), { message: `${message}: the rendered card ids`, timeout: 20_000 })
    .toEqual(firstPage);
};

const horizontalOverflowOf = async (page: Page): Promise<{ scrollWidth: number; clientWidth: number }> =>
  await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));

const screenshotPath = (name: string): string => path.join(LIVE_ARTIFACTS_DIR, "screenshots", `${name}.png`);

// ---------------------------------------------------------------------------------------------
// Requests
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

const appliedUrl = (page: Page): string => {
  const url = new URL(page.url());
  return `${url.pathname}${url.search}`;
};

const expectAppliedUrl = async (page: Page, expected: string, message: string): Promise<void> => {
  await expect.poll(() => appliedUrl(page), { message, timeout: 20_000 }).toBe(expected);
};

// ---------------------------------------------------------------------------------------------
// Case 1: the two Home controls, named and operable, with Home still unfiltered
// ---------------------------------------------------------------------------------------------

test.describe("Home search and filters controls", () => {
  for (const language of SCREEN_LANGUAGES) {
    test(`both controls are named and enabled in ${language.language}, and Home filters nothing`, async ({ page }) => {
      const catalogRequests = requestsOnPath(page, "/api/listings");
      const pagedRequests = requestsOnPath(page, "/api/listings/page");

      await useLanguage(page, language);
      await gotoLiveHome(page);

      await expect(homeSearch(page), `the search affordance is one control in ${language.language}`)
        .toHaveCount(1);
      await expect(homeSearch(page), `the search accessible name is localized in ${language.language}`)
        .toHaveAccessibleName(language.searchName);
      await expect(homeSearch(page), `the visible search text is localized in ${language.language}`)
        .toHaveText(language.searchName);
      await expect(homeSearch(page), `the search control names its destination in ${language.language}`)
        .toHaveAttribute("href", /\/listings$/);

      await expect(homeFilters(page), `the filter control is one enabled button in ${language.language}`)
        .toHaveCount(1);
      await expect(homeFilters(page), `the filter control is not disabled in ${language.language}`)
        .toBeEnabled();
      await expect(homeFilters(page), `the filter accessible name is localized in ${language.language}`)
        .toHaveAccessibleName(language.filterName);

      // Home asks for its own bounded preview: the same paged route Listings uses, with only a window
      // size on it and no filter. The unpaged catalog route is no longer a Home request.
      await expect.poll(() => pagedRequests.length, { message: "Home issued its own preview request" })
        .toBeGreaterThan(0);
      for (const request of pagedRequests) {
        expect(request.searchParams.size, `Home's preview request carries no filter: ${request.search}`)
          .toBe(2);
        expect(request.searchParams.get("page"), `Home's preview request asks for the first window: ${request.search}`)
          .toBe("1");
        expect(
          request.searchParams.get("pageSize"),
          `Home's preview request asks for ${HOME_PREVIEW_PAGE_SIZE} rows: ${request.search}`,
        ).toBe(String(HOME_PREVIEW_PAGE_SIZE));
      }

      expect(catalogRequests, "Home never requests the unpaged catalog route").toHaveLength(0);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 2: the search affordance really activates from the keyboard
// ---------------------------------------------------------------------------------------------

test.describe("Home keyboard activation of the search control", () => {
  for (const viewport of [...MODAL_VIEWPORTS, SIDEBAR_VIEWPORT]) {
    test(`Tab and Enter open /listings at ${viewport.width}px without opening the filters`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLiveHome(page);

      await focusByTabbing(page, homeSearch(page), 4, "Tab must reach the search control first");
      await expect(homeSearch(page), `the search control is focusable at ${viewport.width}px`).toBeFocused();

      await page.keyboard.press("Enter");
      await expect(page, `Enter activates it at ${viewport.width}px`).toHaveURL(/\/listings$/);
      await waitForListingsRendered(page);
      await expect(listingsRoot(page)).toBeVisible();

      // The search affordance goes to the listings screen only. It opens no filter panel and moves
      // focus into the results region it did not ask for.
      await expect(filterBackdrop(page), `no filter backdrop at ${viewport.width}px`).toHaveCount(0);
      await expect(filterPanel(page), `the filters are not a modal at ${viewport.width}px`)
        .not.toHaveAttribute("aria-modal");
      const focus = await focusStateOf(page);
      expect(focus.insidePanel, `the search entry does not steal focus into the filters (${describeFocus(focus)})`)
        .toBe(false);

      const overflow = await horizontalOverflowOf(page);
      expect(overflow.scrollWidth, `no horizontal overflow at ${viewport.width}px after the search entry`)
        .toBeLessThanOrEqual(overflow.clientWidth + 1);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 3: the filters control enters the full-screen panel below the breakpoint
// ---------------------------------------------------------------------------------------------

test.describe("Home filters entry below the desktop breakpoint", () => {
  for (const viewport of MODAL_VIEWPORTS) {
    test(`the entered panel is a focused modal dialog at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLiveHome(page);

      await focusByTabbing(page, homeFilters(page), 6, "Tab must reach the Home filter control");
      await page.keyboard.press("Enter");
      await expect(page, `Enter activates it at ${viewport.width}px`).toHaveURL(/\/listings$/);
      await waitForListingsRendered(page);

      // The listings screen opened its own one filter element as the full-screen dialog.
      await expect(filterPanel(page), `the panel is open at ${viewport.width}px`).toBeVisible();
      await expect.poll(() => filterPanelIsOpen(page), {
        message: `the entered panel carries the open modal state at ${viewport.width}px`,
        timeout: 20_000,
      }).toBe(true);
      await expect(filterPanel(page)).toHaveAttribute("role", "dialog");
      await expect(filterPanel(page)).toHaveAttribute("aria-modal", "true");
      await expect(filterPanel(page)).toHaveAttribute("aria-labelledby", "listings-filter-panel-title");
      await expect(filterBackdrop(page), `the backdrop exists at ${viewport.width}px`).toHaveCount(1);
      await expect(filterTrigger(page), "the trigger announces the entered panel")
        .toHaveAttribute("aria-expanded", "true");
      await expect(filterPanelActions(page), "the panel action row is rendered").toHaveCount(1);

      // Focus moved into the dialog itself, the same destination the header trigger uses.
      await expect.poll(() => focusStateOf(page), {
        message: "focus lands inside the entered dialog",
        timeout: 20_000,
      }).toMatchObject({ id: "listings-filter-panel" });

      // Everything behind the entered dialog is inert to keyboard and pointer input.
      for (const selector of shellInertSelectors) {
        await expect(page.locator(selector), `${selector} is inert behind the entered panel`)
          .toHaveAttribute("inert");
      }

      // Escape is the close path the dialog already offers, and focus returns to the Listings trigger.
      await page.keyboard.press("Escape");
      await expect(filterPanel(page), `Escape closed the entered panel at ${viewport.width}px`).toBeHidden();
      await expect(filterBackdrop(page)).toHaveCount(0);
      await expect(filterTrigger(page)).toHaveAttribute("aria-expanded", "false");
      await expect(filterTrigger(page), "closing the entered panel returns focus to the Listings trigger")
        .toBeFocused();
      for (const selector of shellInertSelectors) {
        await expect(page.locator(selector), `${selector} is reachable again after closing`)
          .not.toHaveAttribute("inert");
      }

      await page.screenshot({ path: screenshotPath(`home-filters-${viewport.width}px-after-entry`), fullPage: false });

      // Reopened from the trigger, the same panel keeps its Tab containment and its apply lifecycle.
      await filterTrigger(page).click();
      await expect(filterPanel(page)).toBeVisible();
      await expect.poll(() => focusStateOf(page), {
        message: "reopening from the trigger moves focus into the panel again",
        timeout: 20_000,
      }).toMatchObject({ id: "listings-filter-panel" });
      for (let index = 0; index < 10; index++) {
        await page.keyboard.press("Tab");
        const state = await focusStateOf(page);
        expect(state.insidePanel, `Tab ${index + 1} stays inside the panel (${describeFocus(state)})`).toBe(true);
      }

      await filterPanelApply(page).click();
      await expect(filterPanel(page), "Show results closes the panel").toBeHidden();
      await expect(filterTrigger(page), "Show results returns focus to the Listings trigger").toBeFocused();
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Case 4: the filters control enters the persistent sidebar from the breakpoint
// ---------------------------------------------------------------------------------------------

test.describe("Home filters entry from the desktop breakpoint", () => {
  test("the entered sidebar is the focus destination at 1440px, with no modal state", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(SIDEBAR_VIEWPORT);
    await gotoLiveHome(page);

    await focusByTabbing(page, homeFilters(page), 6, "Tab must reach the Home filter control");
    await page.keyboard.press("Enter");
    await expect(page, "Enter activates it at 1440px").toHaveURL(/\/listings$/);
    await waitForListingsRendered(page);

    // The same single element is the persistent sidebar: nothing opened, so nothing has to close.
    await expect(filterPanel(page), "the filters are on screen at 1440px").toBeVisible();
    await expect.poll(() => filterPanelIsOpen(page), {
      message: "the entered sidebar is not a modal at 1440px",
      timeout: 20_000,
    }).toBe(false);
    // The sidebar states its landmark role outright instead of carrying no role at all; what must stay
    // absent is the modal state - no dialog role and no aria-modal.
    await expect(filterPanel(page)).toHaveAttribute("role", "complementary");
    await expect(filterPanel(page)).not.toHaveAttribute("aria-modal");
    await expect(filterBackdrop(page), "no backdrop at the sidebar width").toHaveCount(0);
    await expect(filterTrigger(page), "the mobile trigger is not offered at 1440px").toBeHidden();
    await expect(filterPanelActions(page), "no modal action row at 1440px").toHaveCount(0);
    for (const selector of shellInertSelectors) {
      await expect(page.locator(selector), `${selector} is never inert at the sidebar width`)
        .not.toHaveAttribute("inert");
    }

    // Focus landed on the filters region itself, which names itself through its own title.
    await expect.poll(() => focusStateOf(page), {
      message: "focus lands on the filters region",
      timeout: 20_000,
    }).toMatchObject({ id: "listings-filter-panel" });
    const destination = await filterPanel(page).evaluate(element => {
      const style = getComputedStyle(element);
      return {
        outlineWidth: style.outlineWidth,
        outlineStyle: style.outlineStyle,
        labelledBy: element.getAttribute("aria-labelledby"),
        title: document.getElementById(element.getAttribute("aria-labelledby") ?? "")?.textContent?.trim() ?? "",
      };
    });
    expect(destination.labelledBy, "the destination names itself through its own title")
      .toBe("listings-filter-panel-title");
    expect(destination.title, "that title is the localized Filters name").toBe("Filters");
    expect(destination.outlineStyle, "the focused destination is visibly the focused one").not.toBe("none");
    expect(destination.outlineWidth, "and carries the same focus ring the other controls use").not.toBe("0px");

    // It is a real keyboard destination: Tab walks straight into its first filter control.
    await page.keyboard.press("Tab");
    await expect(makeFilter(page), "Tab from the entered sidebar reaches its first control").toBeFocused();

    const overflow = await horizontalOverflowOf(page);
    expect(overflow.scrollWidth, "no horizontal overflow at 1440px after the filters entry")
      .toBeLessThanOrEqual(overflow.clientWidth + 1);

    await page.screenshot({ path: screenshotPath("home-filters-1440px-after-entry"), fullPage: true });
  });
});

// ---------------------------------------------------------------------------------------------
// Case 5: a filter applied inside the entered filters, in both layouts, over the real catalog
// ---------------------------------------------------------------------------------------------

test.describe("Applied filters carried by the Home filters entry", () => {
  for (const viewport of [...MODAL_VIEWPORTS, SIDEBAR_VIEWPORT]) {
    const isModal = viewport.width < 1024;
    test(`a filter applied in the entered filters narrows the real catalog and survives the round trip at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const pagedRequests = requestsOnPath(page, "/api/listings/page");

      await gotoLiveHome(page);
      await focusByTabbing(page, homeFilters(page), 6, "Tab must reach the Home filter control");
      await page.keyboard.press("Enter");
      await waitForListingsRendered(page);

      // The fixture helpers return rows in the API's own order: ID ascending.
      const unfiltered = filterPublished({});
      const suvRows = filterPublished({ bodyType: "SUV" });
      expect(suvRows.length, "the fixture keeps more SUV rows than one page holds")
        .toBeGreaterThan(LIVE_PAGE_SIZE);
      expect(suvRows.length, "and fewer SUV rows than the whole published catalog").toBeLessThan(unfiltered.length);

      // The whole window the entry produced is the unfiltered catalog, so the applied filter really
      // narrows something.
      await expectFixtureWindow(page, idsOf(unfiltered), "the entry landed on the unfiltered catalog");
      await expect(filterChips(page), "nothing is applied on arrival").toHaveCount(0);

      // The body type selector is a filter of the panel the entry opened, so it is applied inside it.
      await expect(bodyTypeFilter(page), "the body type selector is reachable in the entered filters")
        .toBeVisible();
      await bodyTypeFilter(page).selectOption("SUV");
      await settle(page, "body type SUV was applied through the entered filters");

      const appliedRows = idsOf(suvRows);
      await expectAppliedUrl(page, "/listings?bodyType=SUV", "the applied filter travels in the listings link");
      await expectFixtureWindow(page, appliedRows, "the applied body type narrowed the published catalog");
      await expect(bodyTypeFilter(page), "the control keeps the applied selection").toHaveValue("SUV");
      await expect(filterChips(page), "one applied filter chip is shown").toHaveCount(1);
      if (isModal) {
        await expect(filterTriggerBadge(page), "the trigger badge counts the applied filter").toHaveText("1");
      }

      // Leaving and re-entering the filters keeps the applied selection and the narrowed results.
      if (isModal) {
        await filterPanelApply(page).click();
        await expect(filterPanel(page), "Show results closed the entered panel").toBeHidden();
        await expect(filterTrigger(page)).toBeFocused();

        await filterTrigger(page).click();
        await expect(bodyTypeFilter(page), "the reopened panel still holds the applied selection")
          .toHaveValue("SUV");
        await expectAppliedUrl(page, "/listings?bodyType=SUV", "reopening the panel changed nothing");
        await filterPanelApply(page).click();
        await expect(filterPanel(page)).toBeHidden();
      } else {
        await expect(filterChips(page), "the applied filter is still offered as a chip").toHaveCount(1);
      }

      expect(pagedRequests.length, "applying the filter issued its own paged listings request")
        .toBeGreaterThan(0);
      const lastRequest = pagedRequests[pagedRequests.length - 1];
      expect(lastRequest.searchParams.get("bodyType"), "the real request carried the applied filter")
        .toBe("SUV");

      // Back returns to the unfiltered entry the visitor really reached, and does not reopen anything.
      await page.goBack();
      await expectAppliedUrl(page, "/listings", "Back returned to the unfiltered entry");
      await settle(page, "Back re-requested the unfiltered entry");
      await expectFixtureWindow(page, idsOf(unfiltered), "Back restored the unfiltered catalog");
      await expect(bodyTypeFilter(page), "Back cleared the applied control").toHaveValue("");
      await expect(filterChips(page), "Back left no applied chip").toHaveCount(0);
      if (isModal) {
        await expect(filterPanel(page), "Back did not reopen the panel").toBeHidden();
      }

      await expect(filterBackdrop(page), "Back produced no backdrop").toHaveCount(0);
      await expect(filterPanel(page), "Back left no modal state").not.toHaveAttribute("aria-modal");

      // Forward restores the applied filter again, still without a modal.
      await page.goForward();
      await expectAppliedUrl(page, "/listings?bodyType=SUV", "Forward returned to the applied filter");
      await settle(page, "Forward re-requested the applied filter");
      await expectFixtureWindow(page, appliedRows, "Forward restored the narrowed catalog");
      await expect(bodyTypeFilter(page), "Forward restored the applied control").toHaveValue("SUV");
      await expect(filterBackdrop(page), "Forward produced no backdrop").toHaveCount(0);
      await expect(filterPanel(page), "Forward left no modal state").not.toHaveAttribute("aria-modal");
      if (isModal) {
        await expect(filterPanel(page), "Forward did not reopen the panel").toBeHidden();
      }

      // Leaving the applied browse through the Listings back control and activating the Home filters
      // control re-enters that same applied browse instead of a plain one.
      await page.locator(".page-header button.back-button").click();
      await waitForAppReady(page, ".home-page");
      await expect(homeRoot(page), "the Listings back control went Home").toBeVisible();
      const requestsBeforeReEntry = pagedRequests.length;

      await focusByTabbing(page, homeFilters(page), 6, "Tab must reach the Home filter control again");
      await page.keyboard.press("Enter");
      await expectAppliedUrl(page, "/listings?bodyType=SUV", "Home filters re-entered the applied listings link");
      await settle(page, "the re-entry re-requested the applied browse");
      await expect(bodyTypeFilter(page), "the re-entry restored the applied control").toHaveValue("SUV");
      await expect(filterChips(page), "the re-entry shows one applied chip").toHaveCount(1);
      await expectFixtureWindow(page, appliedRows, "the re-entry landed on the narrowed catalog");
      if (isModal) {
        await expect(filterTriggerBadge(page), "the trigger badge still counts the applied filter").toHaveText("1");
      }

      expect(pagedRequests.length, "the re-entry issued its own paged listings request")
        .toBeGreaterThan(requestsBeforeReEntry);
      const reEntryRequest = pagedRequests[requestsBeforeReEntry];
      expect(reEntryRequest.searchParams.get("bodyType"), "its first listings request carried the applied filter")
        .toBe("SUV");

      // The re-entry is a filters entry, so it lands on the filters of its layout exactly as the first
      // entry did.
      if (isModal) {
        await expect(filterPanel(page), "the re-entry opened the panel again").toBeVisible();
        await expect.poll(() => filterPanelIsOpen(page), {
          message: "the re-entry carries the open modal state",
          timeout: 20_000,
        }).toBe(true);
        await expect(filterPanel(page)).toHaveAttribute("role", "dialog");
        await expect(filterPanel(page)).toHaveAttribute("aria-modal", "true");
        await expect(filterTrigger(page), "the trigger announces the reopened panel")
          .toHaveAttribute("aria-expanded", "true");
        await expect.poll(() => focusStateOf(page), {
          message: "the re-entry moved focus into the opened panel",
          timeout: 20_000,
        }).toMatchObject({ id: "listings-filter-panel" });
      } else {
        await expect(filterPanel(page), "the re-entry landed on the persistent sidebar").toBeVisible();
        await expect(filterPanel(page)).not.toHaveAttribute("aria-modal");
        await expect(filterBackdrop(page), "the re-entry produced no backdrop").toHaveCount(0);
        await expect.poll(() => focusStateOf(page), {
          message: "the re-entry focused the filters region",
          timeout: 20_000,
        }).toMatchObject({ id: "listings-filter-panel" });
      }

      await page.screenshot({ path: screenshotPath(`home-filters-applied-${viewport.width}px`), fullPage: false });
    });
  }

  test("a filters entry does not resurrect a cleared applied state", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const pagedRequests = requestsOnPath(page, "/api/listings/page");

    await gotoLiveHome(page);
    await homeFilters(page).click();
    await waitForListingsRendered(page);
    await bodyTypeFilter(page).selectOption("SUV");
    await settle(page, "body type SUV was applied through the entered panel");
    await expectAppliedUrl(page, "/listings?bodyType=SUV", "the applied filter travels in the listings link");

    await bodyTypeFilter(page).selectOption("");
    await settle(page, "the applied filter was cleared");
    await expectAppliedUrl(page, "/listings", "clearing returned the listings link to the plain route");
    await expect(filterChips(page), "clearing left no chip").toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(filterPanel(page), "Escape closed the panel").toBeHidden();

    await page.locator(".page-header button.back-button").click();
    await waitForAppReady(page, ".home-page");
    await homeFilters(page).click();
    await waitForListingsRendered(page);

    await expectAppliedUrl(page, "/listings", "the filters entry re-entered the cleared state");
    await expect.poll(() => filterPanelIsOpen(page), {
      message: "the filters entry still entered its panel",
      timeout: 20_000,
    }).toBe(true);
    await expect(bodyTypeFilter(page), "the cleared filter is not selected again").toHaveValue("");
    await expect(filterChips(page), "no chip came back").toHaveCount(0);
    await expectFixtureWindow(page, idsOf(filterPublished({})), "the entry shows the unfiltered catalog");

    const lastRequest = pagedRequests[pagedRequests.length - 1];
    expect(lastRequest.searchParams.has("bodyType"), "and its listings request carried no body type")
      .toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Case 6: one entry request serves exactly one arrival
// ---------------------------------------------------------------------------------------------

test.describe("One filters entry request, one arrival", () => {
  test("a later Listings visit reopens nothing the visitor already closed", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoLiveHome(page);

    await focusByTabbing(page, homeFilters(page), 6, "Tab must reach the Home filter control");
    await page.keyboard.press("Enter");
    await waitForListingsRendered(page);
    await expect(filterPanel(page), "the entry opened the panel").toBeVisible();

    // Close it, go Home, and re-enter Listings through the search control.
    await page.keyboard.press("Escape");
    await expect(filterPanel(page)).toBeHidden();
    await page.locator(".page-header button.back-button").click();
    await waitForAppReady(page, ".home-page");
    await expect(homeRoot(page)).toBeVisible();

    await homeSearch(page).click();
    await expect(page).toHaveURL(/\/listings$/);
    await waitForListingsRendered(page);

    // No stale entry request: the listings screen shows the same plain browse it always showed.
    await expect(filterPanel(page), "the panel stays closed on the next arrival").toBeHidden();
    await expect(filterBackdrop(page)).toHaveCount(0);
    await expect(filterTrigger(page)).toHaveAttribute("aria-expanded", "false");
    await expect(filterChips(page), "and no filter was invented on the way").toHaveCount(0);

    // The Listings trigger is still the entry point it was.
    await filterTrigger(page).click();
    await expect(filterPanel(page), "the Listings trigger still opens the panel").toBeVisible();
    await expect(filterTrigger(page)).toHaveAttribute("aria-expanded", "true");
  });

  test("crossing the breakpoint while entered keeps one filter set and never strands focus", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoLiveHome(page);

    await focusByTabbing(page, homeFilters(page), 6, "Tab must reach the Home filter control");
    await page.keyboard.press("Enter");
    await waitForListingsRendered(page);
    await expect(filterPanel(page), "the entry opened the modal panel").toBeVisible();
    await bodyTypeFilter(page).selectOption("SUV");
    await settle(page, "body type SUV was applied inside the entered panel");

    // Widening past the breakpoint turns the same element into the sidebar: the modal state ends, the
    // applied filter survives, and focus stays inside the element that is still on screen.
    await page.setViewportSize(SIDEBAR_VIEWPORT);
    await expect.poll(() => filterPanelIsOpen(page), {
      message: "the modal state ends at the desktop breakpoint",
      timeout: 20_000,
    }).toBe(false);
    await expect(filterPanel(page), "the same element stays visible as the sidebar").toBeVisible();
    await expect(filterPanel(page)).not.toHaveAttribute("aria-modal");
    await expect(filterBackdrop(page)).toHaveCount(0);
    await expect(filterChips(page), "the applied filter survives the layout change").toHaveCount(1);
    await expect(bodyTypeFilter(page), "the control keeps the applied selection").toHaveValue("SUV");
    await expect.poll(() => focusStateOf(page), {
      message: "focus is not stranded by the layout change",
      timeout: 20_000,
    }).toMatchObject({ insidePanel: true });
    await expect(filterPanel(page), "one filter element serves both layouts").toHaveCount(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Case 7: the entered filters keep their localized names in EN, UK, and RU in both layouts
// ---------------------------------------------------------------------------------------------

test.describe("Localized names on the entered filters", () => {
  for (const language of SCREEN_LANGUAGES) {
    test(`the entered panel and its actions are localized in ${language.language}`, async ({ page }) => {
      test.setTimeout(240_000);
      await useLanguage(page, language);
      await page.setViewportSize({ width: 390, height: 844 });
      await gotoLiveHome(page);

      await homeFilters(page).click();
      await waitForListingsRendered(page);
      await expect(filterPanel(page), `the panel is open in ${language.language}`).toBeVisible();
      await expect(filterPanelTitle(page), `the panel title is localized in ${language.language}`)
        .toHaveText(language.filtersName);
      await expect(filterPanelClose(page), `the close control is localized in ${language.language}`)
        .toHaveAccessibleName(language.closeName);
      await expect(filterPanelApply(page), `the primary action is localized in ${language.language}`)
        .toHaveText(language.applyName);

      await filterPanelApply(page).click();
      await expect(filterPanel(page)).toBeHidden();
      await expect(filterTrigger(page), `the Listings trigger keeps the localized name in ${language.language}`)
        .toHaveAccessibleName(language.filtersName);
      await expect(filterTrigger(page)).toBeFocused();

      // The same names on the persistent sidebar at the desktop width.
      await page.setViewportSize(SIDEBAR_VIEWPORT);
      await expect.poll(() => filterPanelIsOpen(page), {
        message: "the desktop layout settles without a modal",
        timeout: 20_000,
      }).toBe(false);
      await expect(filterPanelTitle(page), `the sidebar title is localized in ${language.language}`)
        .toHaveText(language.filtersName);
      await expect(filterPanelClose(page), `the close control is not offered at 1440px in ${language.language}`)
        .toBeHidden();
      await expect(filterPanelActions(page), `no modal actions at 1440px in ${language.language}`).toHaveCount(0);

      const overflow = await horizontalOverflowOf(page);
      expect(overflow.scrollWidth, `no horizontal overflow in ${language.language} at 1440px`)
        .toBeLessThanOrEqual(overflow.clientWidth + 1);

      await page.screenshot({ path: screenshotPath(`home-filters-${language.language}-1440px`), fullPage: true });
    });
  }
});

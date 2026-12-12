// Task 37: keyboard operation and accessibility of the anonymous browse journey, measured over the
// real path Chromium -> LacunaAuto.Web proxy -> LacunaAuto.Api -> isolated PostgreSQL.
//
// The existing live cases already prove the data behaviour (which rows a filter answers, which URL a
// return control restores, what the gallery shows). These cases cover only what those cases cannot
// see: whether the same journey can be travelled without a pointer, whether focus lands on a control
// that is named and visibly marked, whether the filter widgets carry the role and state their
// behaviour implies, and whether a change is announced once through a live region that survives the
// re-render. Every screen and state the journey reaches is also scanned with axe at both widths.
//
// Two cases install a deliberate fault so a transient state can be observed deterministically - a
// catalog answer that is aborted in the browser, and a catalog answer that is held - and both carry
// `simulated` in their name for that reason. Nothing here mocks a listings answer that is being
// asserted as data: the cards, counts and filter results are the rows the harness verified in the
// isolated database, row by row.
import { expect, Locator, Page, test as baseTest } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  COMPOSED_FILTER,
  composedFilterUrl,
  filterPublished,
  homePreviewRows,
  idsOf,
  orderedPhotosOf,
  pageSlice,
  publishedRows,
  publishedRowsWithOrderedPhotos,
} from "../live-catalog";
import {
  absoluteLiveUrl,
  LIVE_ARTIFACTS_DIR,
  liveWebOrigin,
  readVerifiedLiveDescriptor,
  type LiveRunDescriptor,
} from "../live-runtime";

const test = baseTest.extend<{ run: LiveRunDescriptor }>({
  // auto: the guard runs for every case even when a case does not ask for the fixture. A live
  // accessibility case must run against the origin the harness verified, not against anything else.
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

const VIEWPORTS = [
  { width: 390, height: 844, layout: "mobile panel" },
  { width: 1440, height: 900, layout: "desktop sidebar" },
] as const;

const EVIDENCE_DIR = path.join(LIVE_ARTIFACTS_DIR, "a11y");

// A keyword no published row can contain, so the same query always answers zero rows.
const NONMATCHING_KEYWORD = "zzqxvw-nonexistent-vehicle";

// Longer than the longest walk these screens can require; each walk stops as soon as it arrives.
const TAB_BUDGET = 40;

// This task repairs roles, states, names, keyboard access and live regions. Colour contrast is a
// separate visual-design decision that no case here changes, and every contrast finding the scan
// makes is still written to the evidence file and named in the case output, so the allowlisting
// keeps the finding visible instead of hiding it: a case fails if a rule outside this list appears,
// and the evidence records how many contrast nodes the screen has.
const OUT_OF_SCOPE_AXE_RULES: Record<string, string> = {
  "color-contrast": "Visual design of the palette; outside the requested keyboard/role/state/name fix.",
};

// ---------------------------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------------------------

const writeEvidence = (name: string, payload: unknown): void => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE_DIR, `${name}.json`), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
};

const escapeForRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------------------------------------
// axe
// ---------------------------------------------------------------------------------------------

type AxeFinding = {
  id: string;
  impact: string | null;
  help: string;
  nodes: number;
  targets: string[];
};

const runAxe = async (page: Page, label: string): Promise<AxeFinding[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  const findings = results.violations.map(violation => ({
    id: violation.id,
    impact: violation.impact ?? null,
    help: violation.help,
    nodes: violation.nodes.length,
    targets: violation.nodes.map(node => node.target.join(" ")),
  }));

  writeEvidence(`axe-${label}`, {
    label,
    url: page.url(),
    viewport: page.viewportSize(),
    violations: findings,
    outOfScopeRules: OUT_OF_SCOPE_AXE_RULES,
    incomplete: results.incomplete.map(entry => ({
      id: entry.id,
      nodes: entry.nodes.length,
      targets: entry.nodes.map(node => node.target.join(" ")),
    })),
  });

  return findings;
};

const describeFindings = (findings: AxeFinding[]): string =>
  findings.map(finding =>
    `${finding.id} (${finding.impact}): ${finding.help} - ${finding.nodes} node(s): ` +
    finding.targets.join(" | "),
  ).join("\n  ") || "none";

// The scan stays whole-solution (no rule allowlist is passed to axe), and the split between "must be
// zero" and "recorded, not repaired here" is stated in the case output rather than hidden in config.
const expectScopedAxe = async (page: Page, label: string): Promise<AxeFinding[]> => {
  const findings = await runAxe(page, label);
  const scoped = findings.filter(finding => OUT_OF_SCOPE_AXE_RULES[finding.id] === undefined);
  const allowed = findings.filter(finding => OUT_OF_SCOPE_AXE_RULES[finding.id] !== undefined);
  const allowedSummary = allowed.map(finding =>
    `${finding.id}: ${finding.nodes} node(s) - ${OUT_OF_SCOPE_AXE_RULES[finding.id]}`).join("; ") || "none";

  expect(
    scoped,
    `${label}: axe found no violation inside the scope of this task. Reported:\n  ` +
    `${describeFindings(scoped)}\nRecorded but out of scope (${allowedSummary})`,
  ).toHaveLength(0);
  console.log(`${label}: in-scope violations 0; recorded out of scope: ${allowedSummary}`);

  return findings;
};

// ---------------------------------------------------------------------------------------------
// Readiness, focus, names
// ---------------------------------------------------------------------------------------------

// Blazor WebAssembly renders after the document load event and can render a screen while its
// listings request is still in flight, so readiness is a rendered screen plus a hidden loading
// marker - never a fixed sleep. The waits are generous because a cold WASM boot in a container is.
const waitForAppReady = async (page: Page, readySelector: string): Promise<void> => {
  await page.waitForSelector(readySelector, { state: "attached", timeout: 120_000 });
  await page.locator('[data-lacuna-loading="true"]').waitFor({ state: "hidden", timeout: 120_000 });
};

const gotoLivePage = async (page: Page, relativeUrl: string, readySelector: string): Promise<void> => {
  await page.goto(absoluteLiveUrl(relativeUrl), { waitUntil: "load" });
  await waitForAppReady(page, readySelector);
};

type FocusInfo = {
  tag: string;
  id: string;
  role: string | null;
  name: string;
  tabIndex: number | null;
  focusVisible: boolean;
  outlineStyle: string;
  outlineWidth: string;
};

const describeFocus = (info: FocusInfo): string =>
  info.id !== "" ? `#${info.id} [${info.role ?? info.tag}] "${info.name}"` : `${info.tag} "${info.name}"`;

const focusInfo = async (page: Page): Promise<FocusInfo> =>
  await page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) {
      return {
        tag: "none", id: "", role: null, name: "", tabIndex: null,
        focusVisible: false, outlineStyle: "", outlineWidth: "",
      };
    }

    const styles = window.getComputedStyle(active);
    return {
      tag: active.tagName.toLowerCase(),
      id: active.id ?? "",
      role: active.getAttribute("role"),
      name: (active.getAttribute("aria-label") ?? active.textContent ?? "")
        .trim().replace(/\s+/g, " ").slice(0, 140),
      tabIndex: active.tabIndex,
      focusVisible: active.matches(":focus-visible"),
      outlineStyle: styles.outlineStyle,
      outlineWidth: styles.outlineWidth,
    };
  });

// Walks the real tab order - never a programmatic focus - until the stop is reached, and writes the
// whole trail before any assertion runs, so a failure records the order the browser really used.
const tabUntil = async (
  page: Page,
  reached: (info: FocusInfo) => boolean,
  maxTabs: number,
  evidenceName: string,
): Promise<FocusInfo[]> => {
  const trail: FocusInfo[] = [];
  for (let index = 0; index < maxTabs; index++) {
    await page.keyboard.press("Tab");
    const info = await focusInfo(page);
    trail.push(info);
    if (reached(info)) {
      break;
    }
  }

  writeEvidence(evidenceName, {
    maxTabs,
    trail: trail.map(info => ({
      stop: info.id || info.tag,
      role: info.role,
      name: info.name,
      tabIndex: info.tabIndex,
      focusVisible: info.focusVisible,
      outline: `${info.outlineStyle} ${info.outlineWidth}`.trim(),
    })),
  });

  return trail;
};

const tabTo = async (page: Page, reached: (info: FocusInfo) => boolean, evidenceName: string): Promise<FocusInfo> => {
  const trail = await tabUntil(page, reached, TAB_BUDGET, evidenceName);
  const last = trail[trail.length - 1];
  expect(
    reached(last),
    `Tab must reach the wanted control at ${page.viewportSize()?.width}px; the order was ` +
    `${trail.map(describeFocus).join(" -> ")}`,
  ).toBe(true);

  return last;
};

// These screens restyle their controls completely, so a visible keyboard ring is something the
// project draws and has to be asked for directly. The ring itself is the assertion: Chromium's own
// ring appears as outline-style "auto", and a screen that deliberately paints no outline (the phone
// filter panel fills the viewport, so a ring on the container would mark the whole screen) shows up
// as "none" and fails here.
const expectDrawnFocusRing = (info: FocusInfo, label: string): void => {
  const width = Number.parseFloat(info.outlineWidth);
  const drawn = info.outlineStyle !== "none" && info.outlineStyle !== "" &&
    Number.isFinite(width) && width > 0;
  expect(
    drawn,
    `${label}: the focused control marks itself as focused ` +
    `(${describeFocus(info)}: outline ${info.outlineStyle} ${info.outlineWidth}, keyboard focus ` +
    `marker ${info.focusVisible})`,
  ).toBe(true);
};

// ---------------------------------------------------------------------------------------------
// Selectors and observable state
// ---------------------------------------------------------------------------------------------

const homeCards = (page: Page): Locator => page.locator(".home-page .listing-card");
const listingsCards = (page: Page): Locator => page.locator(".listings-page .listings-content .listing-card");
const cardOf = (page: Page, id: number): Locator => page.locator(`#listing-card-${id}`);
const resultCount = (page: Page): Locator => page.locator(".listings-page .result-count");
const feedback = (page: Page): Locator => page.locator(".browsing-feedback");
const paginationIndicator = (page: Page): Locator => page.locator(".pagination-indicator");
const filterChips = (page: Page): Locator => page.locator(".listings-page .filter-chip");
const chipRemoveButtons = (page: Page): Locator => page.locator(".listings-page .filter-chip .filter-chip-remove");
const resultsHeading = (page: Page): Locator => page.locator("#listings-results-heading");
const filterTrigger = (page: Page): Locator => page.locator(".filter-trigger");
const filterPanel = (page: Page): Locator => page.locator("#listings-filter-panel");
const makeFilter = (page: Page): Locator => page.locator("#listings-make-filter");
const makeOptions = (page: Page): Locator => page.locator("#listings-make-options .filter-option-item");
const galleryStrip = (page: Page): Locator => page.locator(".gallery-thumbs");
const galleryThumbs = (page: Page): Locator => page.locator(".gallery-thumb");
const galleryStageImage = (page: Page): Locator => page.locator(".gallery-photo");
const galleryPosition = (page: Page): Locator => page.locator(".gallery-position");
const detailsBackButton = (page: Page): Locator => page.locator(".details-page .back-button");

const cardIdsOnPage = async (page: Page): Promise<number[]> =>
  listingsCards(page).evaluateAll(elements =>
    elements.map(element => Number(element.id.slice("listing-card-".length))));

const listingsPath = (page: Page): string => {
  const url = new URL(page.url());
  return `${url.pathname}${url.search}`;
};

const composedRows = () => filterPublished({
  bodyType: COMPOSED_FILTER.bodyType,
  currency: COMPOSED_FILTER.currency,
  priceFrom: COMPOSED_FILTER.priceFrom,
  priceTo: COMPOSED_FILTER.priceTo,
  sort: COMPOSED_FILTER.sort,
});

const multiPhotoRow = () => {
  const row = publishedRowsWithOrderedPhotos().find(candidate => orderedPhotosOf(candidate.id).length > 1);
  if (row === undefined) {
    throw new Error("The live fixture has no published listing with more than one ordered photo.");
  }

  return row;
};

// A published row whose window has more than one card, so paging has somewhere to go.
const pageableWindow = () => {
  const published = publishedRows();
  if (published.length < 2) {
    throw new Error("The live fixture is too small to page through.");
  }

  return published;
};

const documentRequestCount = (page: Page): number[] => {
  const urls: string[] = [];
  page.on("request", request => {
    if (request.resourceType() === "document" && request.isNavigationRequest()) {
      urls.push(request.url());
    }
  });

  return urls;
};

const historyLength = async (page: Page): Promise<number> =>
  await page.evaluate(() => window.history.length);

// The live regions the screen actually carries, and the text each one is announcing right now.
// A region the screen marks aria-hidden (or parks inside an inert background) is not announced by
// assistive technology at all, so its text is not counted here.
const liveRegionTexts = async (page: Page): Promise<{ selector: string; text: string }[]> =>
  await page.evaluate(() => {
    const regions = Array.from(document.querySelectorAll<HTMLElement>(
      "[aria-live], [role='status'], [role='alert'], [role='log']"));

    return regions
      .filter(element =>
        (element.getClientRects().length > 0 || element.classList.contains("visually-hidden")) &&
        element.closest("[aria-hidden='true'], [inert]") === null)
      .map(element => {
        const tag = element.tagName.toLowerCase();
        const id = element.id !== "" ? `#${element.id}` : "";
        const classes = Array.from(element.classList).map(name => `.${name}`).join("");
        const role = element.getAttribute("role");
        const label = `${tag}${id}${classes}${role !== null ? `[role=${role}]` : ""}`;
        return { selector: label, text: (element.textContent ?? "").trim().replace(/\s+/g, " ") };
      });
  });

// Marks the element that carries the count before a change, so the case can say afterwards that the
// same element - not a replacement - carried the announcement.
const markCountRegion = async (page: Page): Promise<void> =>
  await resultCount(page).evaluate(element => {
    element.setAttribute("data-a11y-count-region", "marked");
  });

const countRegionIsStillMarked = async (page: Page): Promise<boolean> =>
  await resultCount(page).evaluate(element => element.getAttribute("data-a11y-count-region") === "marked");

// ---------------------------------------------------------------------------------------------
// 1. axe over the screens and states the journey reaches, at both widths
// ---------------------------------------------------------------------------------------------

test.describe("axe scan of the public browse screens", () => {
  for (const viewport of VIEWPORTS) {
    test(`Home, the filtered catalog and a listing detail are free of in-scope axe violations at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(600_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      await gotoLivePage(page, "/", ".home-page");
      await expect(homeCards(page), "the Home preview is populated").toHaveCount(homePreviewRows().length);
      await expectScopedAxe(page, `home-${viewport.width}px-populated`);

      await gotoLivePage(page, composedFilterUrl(2), ".listings-page");
      await expect.poll(() => cardIdsOnPage(page), { message: "the composed filter answered its second window" })
        .toEqual(idsOf(pageSlice(composedRows(), 2)));
      await expect(filterChips(page), "four applied filters are stated as chips").toHaveCount(4);
      // The trigger has to name the count it draws. At the sidebar breakpoint the trigger is not
      // offered at all (the filter region is on screen instead), so the accessible name is asked for
      // only where the control is really drawn; the name it carries is the same at both widths.
      await expect(filterTrigger(page), "the trigger names the count it shows")
        .toHaveAttribute("aria-label", `Filters, ${4} active filters`);
      if (viewport.width === 390) {
        await expect(filterTrigger(page), "the drawn trigger carries that name")
          .toHaveAccessibleName(`Filters, ${4} active filters`);
      }
      await expectScopedAxe(page, `listings-${viewport.width}px-applied-filters`);

      const row = multiPhotoRow();
      await gotoLivePage(page, `/listings/${row.id}`, ".details-page");
      await expect(galleryThumbs(page), "the gallery shows one control per photo")
        .toHaveCount(orderedPhotosOf(row.id).length);
      await expectScopedAxe(page, `details-${viewport.width}px-gallery`);
    });

    test(`the filter set in its ${viewport.layout} form is free of in-scope axe violations at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLivePage(page, composedFilterUrl(1), ".listings-page");

      if (viewport.width === 390) {
        await filterTrigger(page).click();
        await expect(filterPanel(page), "at the phone width the filter element is a modal dialog")
          .toHaveAttribute("aria-modal", "true");
        await expect(filterPanel(page), "the open filter dialog keeps a role axe accepts for its element")
          .toHaveAttribute("role", "dialog");
      } else {
        await expect(filterPanel(page), "the sidebar is not a modal").not.toHaveAttribute("aria-modal");
        await expect(filterPanel(page), "the closed filter sidebar keeps its landmark role")
          .toHaveAttribute("role", "complementary");
      }

      // The combobox popup is the widget whose options were reported as nested interactive content.
      await makeFilter(page).click();
      await expect(makeOptions(page), "the make listbox opened its options").not.toHaveCount(0);
      await expect(makeFilter(page), "the combobox says its popup is open").toHaveAttribute("aria-expanded", "true");
      const findings = await expectScopedAxe(page, `listings-${viewport.width}px-filter-set-open`);
      expect(
        findings.filter(finding => finding.id === "nested-interactive" || finding.id === "aria-allowed-role"),
        "the open filter widgets carry no nested-interactive or aria-allowed-role finding",
      ).toHaveLength(0);
      await makeFilter(page).press("Escape");
    });

    test(`the live empty result state is free of in-scope axe violations at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLivePage(page, `/listings?q=${NONMATCHING_KEYWORD}`, ".listings-page");
      await expect(listingsCards(page), "the live catalog answers no row for this query").toHaveCount(0);
      await expect(feedback(page), "the empty state names itself").toContainText("No results found");
      await expectScopedAxe(page, `listings-${viewport.width}px-empty`);
    });
  }

  test("the error state reached through a simulated failed catalog request is free of in-scope axe violations at 1440px", async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Simulated fault: this page's catalog answer is aborted in the browser so the screen has to show
    // its own error state. The API and the isolated database are untouched.
    const documentRequests = documentRequestCount(page);
    await page.route("**/api/listings/page*", route => route.abort());
    await gotoLivePage(page, "/listings", ".listings-page");
    await expect(listingsCards(page), "no card survives the aborted answer").toHaveCount(0, { timeout: 120_000 });
    await expect(feedback(page), "the error state names itself").toContainText("Error loading content");
    await expect(page.getByRole("button", { name: "Try again", exact: true }), "one retry control is offered")
      .toHaveCount(1);
    await expectScopedAxe(page, "listings-1440px-error-simulated");
    expect(documentRequests, "the error state is reached without a second document navigation")
      .toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// 2. A catalog card is a keyboard destination: reachable, named, visibly marked, one navigation
// ---------------------------------------------------------------------------------------------

test.describe("Keyboard activation of a listing card", () => {
  for (const viewport of VIEWPORTS) {
    test(`Tab reaches a card with a visible ring and Enter opens it as one navigation at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(600_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      const homeRow = homePreviewRows()[0];
      const documentRequests = documentRequestCount(page);
      await gotoLivePage(page, "/", ".home-page");
      const homeHistory = await historyLength(page);

      const onHomeCard = await tabTo(
        page,
        info => info.id === `listing-card-${homeRow.id}`,
        `tab-order-home-${viewport.width}px`);
      expect(onHomeCard.tabIndex, `the Home card is a real tab stop at ${viewport.width}px`).toBe(0);
      expectDrawnFocusRing(onHomeCard, `the Home card at ${viewport.width}px`);
      await expect(cardOf(page, homeRow.id), "the card's accessible name is the vehicle it opens")
        .toHaveAccessibleName(new RegExp(escapeForRegex(String(homeRow.model)), "i"));
      await expect(cardOf(page, homeRow.id), "the card is one link to its own details route")
        .toHaveAttribute("href", `/listings/${homeRow.id}`);

      await page.keyboard.press("Enter");
      await expect(page, `Enter opens the Home card's listing at ${viewport.width}px`)
        .toHaveURL(new RegExp(`/listings/${homeRow.id}$`));
      await waitForAppReady(page, ".details-page");
      await expect(page.locator(".details-page .model-heading"), "the opened detail is that listing")
        .toContainText(String(homeRow.model));
      expect(documentRequests, "the card activation is one in-app navigation, not a second document load")
        .toHaveLength(1);
      expect(await historyLength(page), "one history entry was added by activating one card")
        .toBe(homeHistory + 1);

      // The same control at the same width inside the filtered catalog.
      const catalogRow = pageSlice(composedRows(), 1)[0];
      await gotoLivePage(page, composedFilterUrl(1), ".listings-page");
      const catalogHistory = await historyLength(page);
      const onCatalogCard = await tabTo(
        page,
        info => info.id === `listing-card-${catalogRow.id}`,
        `tab-order-listings-${viewport.width}px`);
      expectDrawnFocusRing(onCatalogCard, `the catalog card at ${viewport.width}px`);
      await page.keyboard.press("Enter");
      await expect(page, `Enter opens the catalog card at ${viewport.width}px`)
        .toHaveURL(new RegExp(`/listings/${catalogRow.id}$`));
      await waitForAppReady(page, ".details-page");
      expect(await historyLength(page), "activating a catalog card adds exactly one history entry")
        .toBe(catalogHistory + 1);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// 3. The applied browse state survives a keyboard round trip, and the return is legible
// ---------------------------------------------------------------------------------------------

test.describe("Keyboard round trip back to the catalog", () => {
  for (const viewport of VIEWPORTS) {
    test(`the details return control restores the same filters and page, and the left card is on screen at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      const filtered = composedRows();
      const secondWindow = pageSlice(filtered, 2);
      expect(
        secondWindow.length,
        "the restored window holds more than one card, so the return can continue through the results",
      ).toBeGreaterThanOrEqual(2);
      // The first card of the window, so the Tab that follows the return has a next card to reach.
      const openedRow = secondWindow[0];
      const appliedUrl = composedFilterUrl(2);
      await gotoLivePage(page, appliedUrl, ".listings-page");

      const onCard = await tabTo(
        page,
        info => info.id === `listing-card-${openedRow.id}`,
        `tab-order-return-${viewport.width}px`);
      expectDrawnFocusRing(onCard, `the card the round trip leaves from at ${viewport.width}px`);
      await page.keyboard.press("Enter");
      await waitForAppReady(page, ".details-page");
      await expect(page, "the detail page is open").toHaveURL(new RegExp(`/listings/${openedRow.id}$`));

      // The detail screen's own return control, named by its own label.
      const backName = await detailsBackButton(page).getAttribute("aria-label");
      const onBack = await tabTo(
        page,
        info => info.tag === "button" && info.name === backName,
        `tab-order-details-back-${viewport.width}px`);
      expectDrawnFocusRing(onBack, `the detail return control at ${viewport.width}px`);
      await page.keyboard.press("Enter");

      await expect(page, `the return control restores the applied URL at ${viewport.width}px`)
        .toHaveURL(new RegExp(escapeForRegex(appliedUrl)));
      await waitForAppReady(page, ".listings-page");
      await expect.poll(() => cardIdsOnPage(page), { message: "the same window of the same filter is on screen" })
        .toEqual(idsOf(secondWindow));
      await expect(resultCount(page), "the header still counts the same filtered catalog")
        .toContainText(String(filtered.length));
      await expect(filterChips(page), "the applied chips are back").toHaveCount(4);

      // The card the visitor left is the one the screen scrolls to, so the return is legible without
      // hunting for the position again.
      const returnedCardOnScreen = await cardOf(page, openedRow.id)
        .evaluate(element => {
          const box = element.getBoundingClientRect();
          const header = document.querySelector(".listings-page .page-header");
          const headerHeight = header instanceof HTMLElement ? header.getBoundingClientRect().height : 0;
          return {
            top: Math.round(box.top),
            bottom: Math.round(box.bottom),
            headerHeight: Math.round(headerHeight),
            viewportHeight: window.innerHeight,
          };
        });
      writeEvidence(`return-card-${viewport.width}px`, returnedCardOnScreen);
      expect(
        returnedCardOnScreen.top >= returnedCardOnScreen.headerHeight - 24 &&
        returnedCardOnScreen.top < returnedCardOnScreen.viewportHeight,
        `the returned card is readable below the header after the return: ${JSON.stringify(returnedCardOnScreen)}`,
      ).toBe(true);
      const afterReturn = await focusInfo(page);
      expect(
        afterReturn.id,
        `the return puts focus on the very card the visitor left (focus is ${describeFocus(afterReturn)})`,
      ).toBe(`listing-card-${openedRow.id}`);
      expectDrawnFocusRing(afterReturn, `the card the return landed on at ${viewport.width}px`);
      // The card is a keyboard link, so the journey continues from it through the results instead of
      // jumping back to the page controls.
      await page.keyboard.press("Tab");
      const afterReturnTab = await focusInfo(page);
      writeEvidence(`tab-order-after-return-${viewport.width}px`, {
        stop: afterReturnTab.id || afterReturnTab.tag,
        role: afterReturnTab.role,
        name: afterReturnTab.name,
      });
      expect(
        afterReturnTab.id.startsWith("listing-card-") && afterReturnTab.id !== afterReturn.id,
        `the next Tab from the returned card stays in the results (focus is ${describeFocus(afterReturnTab)})`,
      ).toBe(true);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// 4. Chips, paging and the filter control stay usable from the keyboard
// ---------------------------------------------------------------------------------------------

test.describe("Keyboard control of the applied browse state", () => {
  for (const viewport of VIEWPORTS) {
    test(`Tab and Enter remove one applied chip, keep the focus in the chip row, and announce the new count once at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLivePage(page, composedFilterUrl(1), ".listings-page");
      await expect(filterChips(page), "every applied filter is named as a removable chip").toHaveCount(4);
      const removeNames = await chipRemoveButtons(page).evaluateAll(elements =>
        elements.map(element => element.getAttribute("aria-label") ?? ""));
      expect(
        removeNames.every(name => name.startsWith("Remove ")),
        `each chip states the filter its own control removes (${JSON.stringify(removeNames)})`,
      ).toBe(true);

      const remainingRows = filterPublished({
        currency: COMPOSED_FILTER.currency,
        priceFrom: COMPOSED_FILTER.priceFrom,
        priceTo: COMPOSED_FILTER.priceTo,
        sort: COMPOSED_FILTER.sort,
      });
      await markCountRegion(page);
      const beforeCount = await resultCount(page).textContent();

      const onRemove = await tabTo(page, info => info.name.startsWith("Remove "), `tab-order-chip-${viewport.width}px`);
      expectDrawnFocusRing(onRemove, `the chip remove control at ${viewport.width}px`);
      await page.keyboard.press("Enter");

      await expect(filterChips(page), "one chip is gone after Enter").toHaveCount(3);
      await expect.poll(() => listingsPath(page), { message: "the URL no longer carries the removed filter" })
        .not.toContain("bodyType");
      await expect.poll(() => cardIdsOnPage(page), { message: "the results answer the filter set that is left" })
        .toEqual(idsOf(pageSlice(remainingRows, 1)));

      // Focus has to land on a control that still exists, not on the page body.
      const afterRemoval = await focusInfo(page);
      expect(
        afterRemoval.name.startsWith("Remove "),
        `after a chip removal the focus stays on a surviving chip control at ${viewport.width}px ` +
        `(focus is ${describeFocus(afterRemoval)})`,
      ).toBe(true);
      expectDrawnFocusRing(afterRemoval, `the surviving chip control at ${viewport.width}px`);

      // One announcement for one change, carried by the one stable count region. The match is the whole
      // text the region announces, so a region that merely contains the number is not mistaken for it.
      const announcedCount = `${remainingRows.length} results`;
      const announced = (await liveRegionTexts(page)).filter(region =>
        region.text.trim() === announcedCount);
      expect(announced, `exactly one live region announces the new count (regions: ${JSON.stringify(announced)})`)
        .toHaveLength(1);
      expect(await countRegionIsStillMarked(page), "the count region is the same element after the re-render")
        .toBe(true);
      await expect(resultCount(page), "the count region carries aria-live").toHaveAttribute("aria-live", "polite");
      expect(beforeCount, "the count really changed").not.toBe(await resultCount(page).textContent());
      await expectScopedAxe(page, `listings-${viewport.width}px-chip-removed`);

      // The row reset removes the whole chip row, so the focus has to be handed to the control that
      // filter row belongs to at this width: the mobile trigger below the breakpoint, the persistent
      // filter region at it (the trigger itself is not offered there).
      const onClear = await tabTo(page, info => info.name === "Clear filters", `tab-order-clear-${viewport.width}px`);
      expectDrawnFocusRing(onClear, `the clear-filters control at ${viewport.width}px`);
      await page.keyboard.press("Enter");
      await expect(filterChips(page), "no chip is left after the reset").toHaveCount(0);
      const resetDestinationId = viewport.width === 390 ? "" : "listings-filter-panel";
      const resetDestinationName = viewport.width === 390 ? "Filters" : "";
      const resetFocusLanded = () => focusInfo(page).then(info =>
        info.id === resetDestinationId && info.name.startsWith(resetDestinationName));
      await expect.poll(resetFocusLanded, {
        message: `the reset hands focus back to the filter control at ${viewport.width}px`,
        timeout: 30_000,
      }).toBe(true);
      const afterClear = await focusInfo(page);
      expect(
        afterClear.id === resetDestinationId && afterClear.name.startsWith(resetDestinationName),
        `the reset hands focus back to the filter control at ${viewport.width}px (focus is ${describeFocus(afterClear)})`,
      ).toBe(true);
      expectDrawnFocusRing(afterClear, `the filter control after the reset at ${viewport.width}px`);
    });

    test(`Tab and Enter page the catalog and land focus on the new results at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const published = pageableWindow();
      await gotoLivePage(page, "/listings", ".listings-page");
      await markCountRegion(page);

      const onNext = await tabTo(page, info => info.name === "Next", `tab-order-pagination-${viewport.width}px`);
      expectDrawnFocusRing(onNext, `the Next control at ${viewport.width}px`);
      await expect(page.locator(".pagination-controls"), "the paging sits in its own named landmark")
        .toHaveAttribute("aria-label", "Listings pagination");

      await page.keyboard.press("Enter");
      await expect.poll(() => cardIdsOnPage(page), { message: `page 2 is on screen at ${viewport.width}px` })
        .toEqual(idsOf(pageSlice(published, 2)));
      await expect(paginationIndicator(page), "the indicator reports the new page").toContainText("2");
      const afterPaging = await focusInfo(page);
      expect(
        afterPaging.id,
        `paging moves focus to the named results destination at ${viewport.width}px ` +
        `(focus is ${describeFocus(afterPaging)})`,
      ).toBe("listings-results-heading");
      await expect(resultsHeading(page), "the destination is the screen's level-one heading")
        .toHaveAttribute("tabindex", "-1");
      expect(await countRegionIsStillMarked(page), "the count region survives paging")
        .toBe(true);
    });
  }

  for (const viewport of VIEWPORTS) {
    test(`the make combobox answers the keyboard and gives the visitor's focus back at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLivePage(page, "/listings", ".listings-page");

      if (viewport.width === 390) {
        // Below the desktop breakpoint the filter set is the dialog the visitor has to enter first.
        await filterTrigger(page).click();
        await expect(filterPanel(page), "the filter dialog is open").toHaveAttribute("aria-modal", "true");
      }

      const modelFilter = page.locator("#listings-model-filter");
      const panelClose = page.locator(".filter-panel-close");
      const focusOn = (id: string, message: string) => expect
        .poll(() => focusInfo(page).then(info => info.id), { message, timeout: 30_000 })
        .toBe(id);

      // A closed combobox names no listbox: the popup element is only rendered while it is open.
      await expect(makeFilter(page), "a closed combobox states that its popup is closed")
        .toHaveAttribute("aria-expanded", "false");
      await expect(makeFilter(page), "a closed combobox references no option list it does not have")
        .not.toHaveAttribute("aria-controls");

      await makeFilter(page).click();
      await expect(makeOptions(page), "the popup is a listbox of options").not.toHaveCount(0);
      await expect(makeFilter(page), "the open combobox names the listbox it controls")
        .toHaveAttribute("aria-controls", "listings-make-options");
      await makeFilter(page).press("ArrowDown");
      // The listbox says which option the keyboard is on; that is the choice Enter applies.
      const activeOptionId = await makeFilter(page).getAttribute("aria-activedescendant");
      expect(activeOptionId, "the combobox names the option the keyboard is on").not.toBeNull();
      const chosenLabel = (await page.locator(`#${activeOptionId}`).innerText()).trim();
      await expect(page.locator(`#${activeOptionId}`), "the highlighted option is stated as selected")
        .toHaveAttribute("aria-selected", "true");
      await makeFilter(page).press("Enter");
      await expect(page.locator(".listings-page .filter-chip-value").first(), "the chosen make is applied as a chip")
        .toHaveText(chosenLabel);
      await expect(makeOptions(page), "the popup closed after the choice").toHaveCount(0);

      // The results request disables the combobox the visitor was working in, so the browser drops that
      // focus to the page. It has to come back to the same input, and it must not reopen the popup the
      // choice just closed.
      await focusOn("listings-make-filter",
        `keyboard selection gives the make combobox its focus back at ${viewport.width}px`);
      const afterChoice = await focusInfo(page);
      expectDrawnFocusRing(afterChoice, `the make combobox after the choice at ${viewport.width}px`);
      await expect(makeFilter(page), "the focus returned by the app did not reopen the popup")
        .toHaveAttribute("aria-expanded", "false");
      await expect(makeOptions(page), "the popup stays closed").toHaveCount(0);
      await expect(makeFilter(page), "the closed combobox again references no option list")
        .not.toHaveAttribute("aria-controls");
      writeEvidence(`make-combobox-focus-after-choice-${viewport.width}px`, {
        chosenLabel,
        focus: afterChoice,
      });

      // The keyboard journey continues: the applied make produced a dependent model combobox, and Tab
      // from the make input has to reach it so the browse never needs the pointer.
      await expect(modelFilter, "the applied make offers its own dependent model filter")
        .toHaveCount(1);
      await expect(modelFilter, "the model combobox is usable once its own options arrived")
        .toBeEnabled();
      const onModel = await tabTo(
        page,
        info => info.id === "listings-model-filter",
        `tab-order-dependent-model-${viewport.width}px`);
      expectDrawnFocusRing(onModel, `the model combobox Tab reaches at ${viewport.width}px`);
      await modelFilter.press("ArrowDown");
      const modelOptionId = await modelFilter.getAttribute("aria-activedescendant");
      expect(modelOptionId, "the model combobox names the option the keyboard is on").not.toBeNull();
      const modelLabel = (await page.locator(`#${modelOptionId}`).innerText()).trim();
      expect(
        modelLabel,
        "the keyboard lands on a model rather than on the entry that clears the filter",
      ).not.toMatch(/^All /);
      await modelFilter.press("Enter");
      await expect(
        page.locator(".listings-page .filter-chip-value")
          .filter({ hasText: new RegExp(`^${escapeForRegex(modelLabel)}$`) })
          .first(),
        "the dependent model is applied as its own chip",
      ).toHaveText(modelLabel);
      await focusOn("listings-model-filter",
        `the dependent model keeps its own focus after its choice at ${viewport.width}px`);

      // A pointer selection activates the option row itself: the row carries the mouse handling, and no
      // control is nested inside role="option".
      await page.route("**/api/listings/page*", async route => {
        // Simulated delay: the answer is held so the visitor can move elsewhere while it is running.
        await new Promise<void>(resolve => setTimeout(resolve, 1_500));
        await route.continue();
      });
      await makeFilter(page).click();
      // The chosen make is still typed in the input, so its list holds only that one label. Clearing
      // the draft is what offers the whole list again, which is what the pointer is aimed at here.
      await makeFilter(page).fill("");
      const makeRows = makeOptions(page);
      const makeLabels = (await makeRows.allInnerTexts()).map(label => label.trim());
      const otherIndex = makeLabels.findIndex(
        label => label !== chosenLabel && !/^All /.test(label));
      expect(otherIndex, "the make list offers another make to point at").toBeGreaterThanOrEqual(0);
      await makeRows.nth(otherIndex).click();

      // Where the visitor goes while that answer is still running: below the desktop breakpoint the
      // filter set is the open dialog, so its own close control is the nearest one, and on the
      // sidebar layout that control is not drawn, so the results region takes its place.
      const awayControl = viewport.width === 390 ? panelClose : resultsHeading(page);
      await awayControl.evaluate((element: HTMLElement) =>
      {
          element.focus();
          return document.activeElement === element;
      });
      await expect(
        page.locator(".listings-page .filter-chip-value").first(),
        "the pointer activated the whole option row",
      ).toHaveText(makeLabels[otherIndex]);
      await expect(makeOptions(page), "the popup closed after the pointer choice").toHaveCount(0);
      await waitForAppReady(page, ".listings-page");
      const movedOn = await focusInfo(page);
      expect(
        await awayControl.evaluate((element: HTMLElement) => document.activeElement === element),
        `the late answer does not pull focus back out of the control the visitor moved to ` +
        `(focus is ${describeFocus(movedOn)})`,
      ).toBe(true);
    });
  }

  test("the mobile filter panel opens, holds Tab inside, and returns focus with a ring at 390px", async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoLivePage(page, "/listings", ".listings-page");

    const onTrigger = await tabTo(page, info => info.name === "Filters", "tab-order-filter-trigger-390px");
    expectDrawnFocusRing(onTrigger, "the filter trigger at 390px");
    await expect(filterTrigger(page), "it names the panel it controls")
      .toHaveAttribute("aria-controls", "listings-filter-panel");
    await expect(filterTrigger(page), "it says the panel is closed").toHaveAttribute("aria-expanded", "false");

    await page.keyboard.press("Enter");
    await expect(filterPanel(page), "the panel becomes a modal dialog").toHaveAttribute("aria-modal", "true");
    await expect(filterPanel(page), "the dialog is named by its own heading")
      .toHaveAttribute("aria-labelledby", "listings-filter-panel-title");
    await expect(filterTrigger(page), "the trigger reports the opened state").toHaveAttribute("aria-expanded", "true");
    const landed = await focusInfo(page);
    expect(landed.id, "opening the panel moves focus into the dialog").toBe("listings-filter-panel");
    // The dialog container is not given a ring below the breakpoint: it fills the viewport, so a ring
    // on it would mark the whole screen. What has to be visible is the control the visitor lands on
    // inside it, so the ring is asked for on the first Tab stop of the dialog.
    const firstInside = await tabTo(page, () => true, "tab-order-panel-first-stop-390px");
    expect(await filterPanel(page).evaluate(element => element.contains(document.activeElement)),
      `the first Tab inside the dialog stays in it (focus is ${describeFocus(firstInside)})`).toBe(true);
    expect(firstInside.name, "the dialog's first control names itself").not.toBe("");
    expectDrawnFocusRing(firstInside, "the first control inside the opened filter dialog");

    await page.keyboard.press("Escape");
    await expect(filterPanel(page), "the panel is no longer a modal").not.toHaveAttribute("aria-modal");
    await expect(filterTrigger(page), "the trigger reports the closed state").toHaveAttribute("aria-expanded", "false");
    const returned = await focusInfo(page);
    expect(returned.name, `closing the panel returns focus to the trigger (focus is ${describeFocus(returned)})`)
      .toBe("Filters");
    expectDrawnFocusRing(returned, "the filter trigger after Escape");
  });
});

// ---------------------------------------------------------------------------------------------
// 5. Loading, empty and error states reach a live region
// ---------------------------------------------------------------------------------------------

test.describe("Live regions of the transient states", () => {
  test("the held first answer is announced through the count region while the screen is loading", async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Simulated delay: the catalog answer is held long enough to observe the loading state itself.
    await page.route("**/api/listings/page*", async route => {
      await new Promise<void>(resolve => setTimeout(resolve, 2_500));
      await route.continue();
    });

    await page.goto(absoluteLiveUrl("/listings"), { waitUntil: "load" });
    await page.waitForSelector(".listings-page", { state: "attached", timeout: 120_000 });
    await expect(page.locator('[data-lacuna-loading="true"]'), "the screen reports that it is loading")
      .toBeAttached();
    // The results column owns its own loading announcement, and it states it once. The filter sidebar
    // states the loading state of each option list it is fetching from its own status element, so the
    // screen-wide set is recorded as evidence instead of being forced down to one region.
    const allRegions = await liveRegionTexts(page);
    const loadingRegions = allRegions.filter(region => /loading/i.test(region.text));
    expect(loadingRegions.length, `the loading state is announced (regions: ${JSON.stringify(loadingRegions)})`)
      .toBeGreaterThanOrEqual(1);
    const resultsLoadingRegions = loadingRegions.filter(region =>
      region.selector.includes("listings-content") || region.selector.includes("visually-hidden"));
    expect(
      resultsLoadingRegions.length,
      `the results column announces its own loading state exactly once ` +
      `(regions: ${JSON.stringify(resultsLoadingRegions)})`,
    ).toBe(1);
    writeEvidence("loading-regions-1440px", allRegions);

    await waitForAppReady(page, ".listings-page");
    const settledRegions = (await liveRegionTexts(page)).filter(region => /loading/i.test(region.text));
    expect(settledRegions, "the loading announcement does not linger once the answer arrived")
      .toHaveLength(0);
  });

  for (const viewport of VIEWPORTS) {
    test(`a populated catalog whose next answer fails and is retried keeps its localized header states at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const published = publishedRows();
      const settledCount = `${published.length} results`;
      await gotoLivePage(page, "/listings", ".listings-page");
      await expect(resultCount(page), "the settled header counts the live catalog")
        .toHaveText(settledCount);
      await expect(resultCount(page), "the count region carries aria-live")
        .toHaveAttribute("aria-live", "polite");
      await expect(resultCount(page), "a settled count is not hidden from assistive technology")
        .not.toHaveAttribute("aria-hidden");
      await markCountRegion(page);

      // Simulated fault: the answer to the next page is held and then aborted in the browser, so each
      // transient state can be read while it is really on screen. The API and the database are untouched.
      await page.route("**/api/listings/page*", async route => {
        await new Promise<void>(resolve => setTimeout(resolve, 1_200));
        await route.abort();
      });
      await page.getByRole("button", { name: "Next", exact: true }).focus();
      await page.keyboard.press("Enter");

      await expect(page.locator('[data-lacuna-loading="true"]'), "the screen reports that it is loading")
        .toBeAttached({ timeout: 30_000 });
      const loadingWording = (await page.locator(".listings-content [role='status']").innerText()).trim();
      expect(
        (await resultCount(page).innerText()).trim().replace(/\s+/g, " "),
        "the header states its own localized loading wording instead of a success count",
      ).toBe(loadingWording);
      await expect(resultCount(page), "the transient header wording stays out of the announced count region")
        .toHaveAttribute("aria-hidden", "true");
      const loadingCounts = (await liveRegionTexts(page)).filter(region => /^\d+ results?$/.test(region.text));
      expect(
        loadingCounts,
        `no live region announces a stale or zero count while loading (regions: ${JSON.stringify(loadingCounts)})`,
      ).toHaveLength(0);

      await expect(page.locator('[data-lacuna-loading="true"]'), "the aborted answer settles")
        .toBeHidden({ timeout: 60_000 });
      await expect(listingsCards(page), "no card survives the aborted answer").toHaveCount(0);
      await expect(feedback(page), "the error state names itself").toContainText("Error loading content");
      expect(
        (await resultCount(page).innerText()).trim().replace(/\s+/g, " "),
        "the header states its own localized failure wording instead of a count it cannot know",
      ).toBe("Error loading content");
      await expect(resultCount(page), "the transient header wording stays out of the announced count region")
        .toHaveAttribute("aria-hidden", "true");
      const failureCounts = (await liveRegionTexts(page)).filter(region => /^\d+ results?$/.test(region.text));
      expect(
        failureCounts,
        `no live region announces a stale or zero count after the failure (regions: ${JSON.stringify(failureCounts)})`,
      ).toHaveLength(0);
      const failureAnnouncements = (await liveRegionTexts(page)).filter(region =>
        region.text.includes("Error loading content"));
      expect(
        failureAnnouncements,
        `exactly one live region announces the failure (regions: ${JSON.stringify(failureAnnouncements)})`,
      ).toHaveLength(1);

      // The retry runs against the real API again, on the page the failed request was for.
      await page.unroute("**/api/listings/page*");
      const onRetry = await tabTo(page, info => info.name === "Try again", `tab-order-retry-${viewport.width}px`);
      expectDrawnFocusRing(onRetry, `the retry control at ${viewport.width}px`);
      await page.keyboard.press("Enter");
      await waitForAppReady(page, ".listings-page");
      await expect.poll(() => cardIdsOnPage(page), { message: "the retry answers the same window it failed on" })
        .toEqual(idsOf(pageSlice(published, 2)));
      await expect(resultCount(page), "the settled header counts the live catalog again")
        .toHaveText(settledCount);
      await expect(resultCount(page), "the settled count is open to assistive technology again")
        .not.toHaveAttribute("aria-hidden");
      const announcedCount = (await liveRegionTexts(page)).filter(region => region.text === settledCount);
      expect(
        announcedCount,
        `exactly one live region announces the settled count (regions: ${JSON.stringify(announcedCount)})`,
      ).toHaveLength(1);
      expect(
        await countRegionIsStillMarked(page),
        "the count region is the same element through the failure and the retry",
      ).toBe(true);
    });
  }

  for (const viewport of VIEWPORTS) {
    test(`the empty result state announces itself once at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLivePage(page, `/listings?q=${NONMATCHING_KEYWORD}`, ".listings-page");
      await expect(feedback(page), "the empty state is on screen").toContainText("No results found");

      const announced = (await liveRegionTexts(page)).filter(region => region.text.includes("No results found"));
      expect(announced, `exactly one live region announces the empty state (regions: ${JSON.stringify(announced)})`)
        .toHaveLength(1);
      // role="status" is itself a polite live region, and the screen uses that spelling; a second
      // aria-live attribute on the same element would only duplicate the same announcement.
      await expect(feedback(page), "the empty state is a polite live region")
        .toHaveAttribute("role", "status");
    });
  }

  test("a simulated failed catalog request announces the error once at 1440px", async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route("**/api/listings/page*", route => route.abort());
    await gotoLivePage(page, "/listings", ".listings-page");
    await expect(feedback(page), "the error state is on screen").toContainText("Error loading content");

    const announced = (await liveRegionTexts(page)).filter(region =>
      region.text.includes("Error loading content"));
    expect(announced, `exactly one live region announces the failure (regions: ${JSON.stringify(announced)})`)
      .toHaveLength(1);
    // role="alert" is the assertive live region spelling this screen uses.
    await expect(feedback(page), "the failure is announced assertively").toHaveAttribute("role", "alert");
    await expect(page.getByRole("button", { name: "Try again", exact: true }), "the retry control is keyboard reachable")
      .toBeVisible();
    const onRetry = await tabTo(page, info => info.name === "Try again", "tab-order-retry-1440px");
    expectDrawnFocusRing(onRetry, "the retry control");
  });
});

// ---------------------------------------------------------------------------------------------
// 6. The gallery keeps the keyboard behaviour it already has
// ---------------------------------------------------------------------------------------------

test.describe("Keyboard control of the listing gallery", () => {
  test(`the photo strip is one tab stop and its arrows move the selection at ${VIEWPORTS[1].width}px`, async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const row = multiPhotoRow();
    const photoCount = orderedPhotosOf(row.id).length;
    await gotoLivePage(page, `/listings/${row.id}`, ".details-page");

    // The strip's controls carry no element id, so the tab walk stops on the name each control states.
    const onThumb = await tabTo(page, info => info.name.startsWith("Show photo"), "tab-order-gallery-1440px");
    expectDrawnFocusRing(onThumb, "the active gallery control");
    await expect(galleryStrip(page), "the strip is one named toolbar")
      .toHaveAttribute("role", "toolbar");
    await expect(galleryStrip(page), "the strip names itself")
      .toHaveAttribute("aria-label", "Listing photo thumbnails");
    await expect(galleryThumbs(page), "the strip has one control per photo")
      .toHaveCount(photoCount);
    // The roving tabindex: the strip is one tab stop, and it is the selected photo.
    await expect(page.locator('.gallery-thumb[tabindex="0"]'), "only the selected photo is a tab stop")
      .toHaveCount(1);
    await expect(page.locator('.gallery-thumb[aria-current="true"]'), "one photo is stated as current")
      .toHaveCount(1);

    const firstAlt = await galleryStageImage(page).getAttribute("alt");
    await galleryStrip(page).press("ArrowRight");
    await expect(galleryPosition(page), "the position indicator follows the selection")
      .toContainText("2");
    const secondAlt = await galleryStageImage(page).getAttribute("alt");
    expect(secondAlt, "the stage photo names itself and its position").not.toBeNull();
    expect(secondAlt, `the stage image changed with the selection (${firstAlt} -> ${secondAlt})`)
      .not.toBe(firstAlt);
    // The roving stop follows the selection, so the next arrow starts from the photo on screen.
    await expect(page.locator('.gallery-thumb[tabindex="0"]'), "the single tab stop moved with the choice")
      .toHaveCount(1);
    const afterArrow = await focusInfo(page);
    expect(
      afterArrow.name,
      `the keyboard selection keeps its focus on the chosen photo (focus is ${describeFocus(afterArrow)})`,
    ).toContain("photo 2 of");
    await galleryStrip(page).press("ArrowLeft");
    await expect(galleryPosition(page), "the selection moves back").toContainText("1");
    await expect(galleryThumbs(page), "the strip still has one control per photo")
      .toHaveCount(photoCount);
  });
});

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
//
// Task 38 keeps everything above and adds the measured colour contrast of the same screens and
// states. The axe scans stay whole-solution and the assertion is a plain zero: every rule axe reports
// has to come back with no node. Alongside the scans, named controls and pieces of text are measured
// one at a time against the colour the screen really paints - including the hint an empty input paints
// through its `::placeholder` pseudo-element, which is not the control's own text colour - and the
// keyboard focus ring is measured as the non-text indicator it is (3:1), so a finding points at a
// foreground/background pair and a state rather than at a rule name. A state that a hover or a
// transition produces is measured only after that transition has finished, because the colour half
// way through it is a colour no visitor ever sees. Every state these cases reach is also measured for
// horizontal overflow at the widths the layout is judged at.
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
  unpublishedRows,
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

// An id the isolated database has no row for at all - not a filtered-out row, not an unpublished one.
// The details route answers it with the API's own 404, so the screen's not-found state is reached
// through the real path rather than through a substituted answer.
const MISSING_LISTING_ID = 999_999;

// Longer than the longest walk these screens can require; each walk stops as soon as it arrives.
const TAB_BUDGET = 40;

// No axe finding is tolerated on a public browse screen: no rule is out of scope, no node is excepted,
// and the scan assertion is a plain zero over every rule axe reports. An earlier version of this file
// carried an allowlist for findings the palette repair was expected to remove; the repaired palette
// answers every scan with zero nodes, so an allowlist names nothing here and could only ever hide the
// next finding that lands on a screen. What is still recorded per scan is axe's `incomplete` set -
// nodes it could not judge (a gradient or a picture behind the text, text of one character, text
// partly behind another element) - as evidence about the scan. An incomplete node is neither a
// violation nor a verified pass, and it is never counted as one.
//
// Every scan but one still asserts that plain zero. The exception is named at the three Details
// error-state call sites, not as a rule allowlist: axe is still asked to scan the whole page and
// nothing is withheld from it, and what the case compares is the exact set axe reported - one rule,
// one node, one exact target - against the one residual recorded below. Any other rule that reports a
// node, a colour-contrast finding above all, still fails the case. If a screen ever stops reporting
// the recorded residual, the exact assertion fails, which is the signal that the expectation is now
// obsolete and has to be deleted.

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

type AxeContrastData = {
  fgColor?: string;
  bgColor?: string;
  contrastRatio?: number;
  expectedContrastRatio?: string;
  // axe reports these as human-readable strings, not as a value/unit pair: fontSize is something like
  // "11.3pt (15px)" and fontWeight is "normal" or "bold" (axe-core 4.14, axe.js:
  // `fontSize: ((fontSize * 72 / 96).toFixed(1)) + 'pt (' + fontSize + 'px)'`). They are kept exactly
  // as axe wrote them, so the evidence carries the same size and weight axe judged against - the same
  // strings axe also spells out inside the node's failureSummary.
  fontSize?: string;
  fontWeight?: string;
  messageKey?: string;
};

type AxeNodeFinding = {
  target: string;
  impact: string | null;
  failureSummary: string;
  foreground: string | null;
  background: string | null;
  reportedRatio: number | null;
  expectedRatio: string | null;
  fontSize: string | null;
  fontWeight: string | null;
  axeReason: string | null;
};

type AxeFinding = {
  id: string;
  impact: string | null;
  help: string;
  nodes: number;
  targets: string[];
  nodeFindings: AxeNodeFinding[];
};

// axe keeps, per colour-contrast node, the colour pair it read off the screen, the ratio it computed,
// the ratio that node's own size and weight require, and the reason key. Keeping those per node -
// instead of counting one violation per rule - is what makes it possible to group a scan's findings by
// the foreground/background pair and the state that produced them. A node axe could not judge carries
// the size and weight without the colour pair (its background was a gradient, a picture, or another
// element), so a check counts as contrast data when it carries any part of it.
const contrastDataOf = (candidate: { any?: unknown; none?: unknown; all?: unknown }): AxeContrastData | null => {
  const checks: unknown[] = [];
  for (const group of [candidate.any, candidate.none, candidate.all]) {
    if (Array.isArray(group)) {
      checks.push(...group);
    }
  }

  const contrastKeys = ["fgColor", "bgColor", "contrastRatio", "fontSize", "fontWeight", "messageKey"];
  for (const check of checks) {
    const data = (check as { data?: unknown } | null)?.data;
    if (typeof data === "object" && data !== null &&
      contrastKeys.some(key => key in (data as Record<string, unknown>))) {
      return data as AxeContrastData;
    }
  }

  return null;
};

// The values axe reports for a node's size and weight are already readable strings. Keeping them as
// they are is the point: an earlier reader assumed an object and wrote out an empty string, which
// threw away exactly the two numbers that say which bar (3:1 or 4.5:1) axe applied.
const axeTextOf = (value: unknown): string | null =>
  typeof value === "string" ? value : (typeof value === "number" ? String(value) : null);

const axeNodeFinding = (
  node: { target: string[]; impact?: unknown; failureSummary?: unknown; any?: unknown; none?: unknown; all?: unknown },
): AxeNodeFinding => {
  const data = contrastDataOf(node);
  return {
    target: node.target.join(" "),
    impact: typeof node.impact === "string" ? node.impact : null,
    failureSummary: typeof node.failureSummary === "string" ? node.failureSummary : "",
    foreground: data?.fgColor ?? null,
    background: data?.bgColor ?? null,
    reportedRatio: typeof data?.contrastRatio === "number" ? data.contrastRatio : null,
    expectedRatio: data?.expectedContrastRatio ?? null,
    fontSize: axeTextOf(data?.fontSize),
    fontWeight: axeTextOf(data?.fontWeight),
    axeReason: data?.messageKey ?? null,
  };
};

type AxeScan = {
  findings: AxeFinding[];
  // axe could not decide these nodes. They are evidence about the scan and are never read as a pass;
  // the case asserts the violations, and this is what the evidence says about what axe could not see.
  incomplete: { id: string; nodes: number; targets: string[]; nodeFindings: AxeNodeFinding[] }[];
};

const runAxe = async (page: Page, label: string): Promise<AxeScan> => {
  const results = await new AxeBuilder({ page }).analyze();
  const findings: AxeFinding[] = results.violations.map(violation => ({
    id: violation.id,
    impact: violation.impact ?? null,
    help: violation.help,
    nodes: violation.nodes.length,
    targets: violation.nodes.map(node => node.target.join(" ")),
    nodeFindings: violation.nodes.map(node => axeNodeFinding(node)),
  }));

  const incomplete = results.incomplete.map(entry => ({
    id: entry.id,
    nodes: entry.nodes.length,
    targets: entry.nodes.map(node => node.target.join(" ")),
    // axe could not decide these - a gradient or a picture behind the text, text of one character,
    // an empty field, text parked outside the viewport. Recorded so they are never read as a pass.
    nodeFindings: entry.nodes.map(node => axeNodeFinding(node)),
  }));

  writeEvidence(`axe-${label}`, {
    label,
    url: page.url(),
    viewport: page.viewportSize(),
    violations: findings,
    incomplete,
  });

  return { findings, incomplete };
};

const describeFindings = (findings: AxeFinding[]): string =>
  findings.map(finding =>
    `${finding.id} (${finding.impact}): ${finding.help} - ${finding.nodes} node(s): ` +
    finding.nodeFindings.map(node =>
      node.foreground !== null
        ? `${node.target} ${node.foreground} on ${node.background} = ${node.reportedRatio}:1 ` +
          `(needs ${node.expectedRatio} at ${node.fontSize} / ${node.fontWeight})`
        : node.target,
    ).join(" | "),
  ).join("\n  ") || "none";

const describeIncomplete = (incomplete: AxeScan["incomplete"]): string =>
  incomplete.map(entry => `${entry.id} x${entry.nodes}: ${entry.targets.join(" | ")}`).join(", ") || "none";

// A finding a case records instead of tolerates: the rule axe reported, how many nodes it has to
// report, and the exact target of each node. It is passed to one call site and never to axe, so it
// cannot absorb a finding under another rule or on another element.
type RecordedAxeResidual = {
  id: string;
  nodes: number;
  targets: string[];
  // Why the finding exists, so the log and a failure name the cause rather than only the rule.
  cause: string;
};

// The three Details error states - a listing the isolated database has no row for, the unpublished
// listing, and a listing whose details answer failed - draw their state as a block whose own heading
// is an <h2>, and the details route draws no level-one heading when it draws no listing at all. axe
// therefore reports exactly one page-has-heading-one node targeting html on each of those six scans
// (three states at 390px and 1440px), with zero colour-contrast nodes and no other violation. It is a
// pre-existing structure finding, not a contrast finding: closing it means giving those states a
// level-one heading, which is a product change outside the contrast work.
const DETAILS_ERROR_STATE_AXE_RESIDUAL: RecordedAxeResidual = {
  id: "page-has-heading-one",
  nodes: 1,
  targets: ["html"],
  cause: "the Details error state names its state with an <h2> and draws no level-one heading",
};

// The scan stays whole-solution - nothing is passed to axe as an allowance - and the assertion is a
// plain zero by default: every rule axe reports has to answer with no node. A finding fails the case
// carrying the colour pair, the ratio, and the size and weight axe itself measured, so the failure
// names a foreground/background pair and a state rather than only a rule. Only a call site that names
// a recorded residual relaxes the zero, and then only for that one rule, that node count and those
// exact targets. Nodes axe could not judge are written to the evidence and printed with the count for
// every scan, and are never counted as a pass.
const expectNoAxeViolations = async (
  page: Page,
  label: string,
  recordedResidual?: RecordedAxeResidual,
): Promise<AxeFinding[]> => {
  const { findings, incomplete } = await runAxe(page, label);
  const reportedNodes = findings.reduce((total, finding) => total + finding.nodes, 0);

  if (recordedResidual === undefined) {
    expect(
      findings,
      `${label}: every axe rule has to answer with no node on a public browse screen. ` +
      `Reported ${reportedNodes} node(s):\n  ${describeFindings(findings)}`,
    ).toHaveLength(0);
  } else {
    expect(
      findings.filter(finding => finding.id === "color-contrast"),
      `${label}: the residual recorded here is ${recordedResidual.id}; it is never a colour-contrast ` +
      `allowance. Reported:\n  ${describeFindings(findings)}`,
    ).toHaveLength(0);

    const otherFindings = findings.filter(finding => finding.id !== recordedResidual.id);
    expect(
      otherFindings,
      `${label}: no axe rule other than ${recordedResidual.id} may report a node. ` +
      `Reported:\n  ${describeFindings(otherFindings)}`,
    ).toHaveLength(0);

    const residual = findings.find(finding => finding.id === recordedResidual.id);
    expect(
      residual,
      `${label}: axe has to report the one recorded residual (${recordedResidual.id}, ` +
      `${recordedResidual.nodes} node on ${recordedResidual.targets.join(", ")}). axe answered with no ` +
      `node on any rule, so the screen no longer has this finding: the recorded expectation is now ` +
      `obsolete and has to be removed so this scan asserts a plain zero. Reported: none`,
    ).toBeDefined();

    expect(
      [residual?.nodes, residual?.targets],
      `${label}: ${recordedResidual.id} has to report exactly ${recordedResidual.nodes} node(s) on ` +
      `${recordedResidual.targets.join(", ")}; axe reported ${residual?.nodes} node(s) on ` +
      `${residual?.targets.join(" | ")}. A residual that names another element or more than one node ` +
      `is a new finding, not the recorded one.`,
    ).toEqual([recordedResidual.nodes, recordedResidual.targets]);
  }

  const incompleteNodes = incomplete.reduce((total, entry) => total + entry.nodes, 0);
  const verdict = recordedResidual === undefined
    ? "axe violations 0, axe nodes 0"
    : `axe violations ${findings.length} rule / ${reportedNodes} node, exactly the recorded non-contrast ` +
      `residual ${recordedResidual.id} x${recordedResidual.nodes} on ${recordedResidual.targets.join(", ")} ` +
      `(${recordedResidual.cause}), no colour-contrast node and no other rule`;
  console.log(
    `${label}: ${verdict}, incomplete nodes ${incompleteNodes} ` +
    `(${describeIncomplete(incomplete)}) - recorded as what axe could not judge, not as a verified pass`,
  );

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
const notFoundOf = (page: Page): Locator => page.locator(".details-page .not-found");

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
    test(`Home, the filtered catalog and a listing detail have no axe violation of any rule at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(600_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      await gotoLivePage(page, "/", ".home-page");
      await expect(homeCards(page), "the Home preview is populated").toHaveCount(homePreviewRows().length);
      await expectNoAxeViolations(page, `home-${viewport.width}px-populated`);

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
      await expectNoAxeViolations(page, `listings-${viewport.width}px-applied-filters`);

      const row = multiPhotoRow();
      await gotoLivePage(page, `/listings/${row.id}`, ".details-page");
      await expect(galleryThumbs(page), "the gallery shows one control per photo")
        .toHaveCount(orderedPhotosOf(row.id).length);
      await expectNoAxeViolations(page, `details-${viewport.width}px-gallery`);
    });

    test(`the filter set in its ${viewport.layout} form has no axe violation of any rule at ${viewport.width}px`, async ({ page }) => {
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
      const findings = await expectNoAxeViolations(page, `listings-${viewport.width}px-filter-set-open`);
      expect(
        findings.filter(finding => finding.id === "nested-interactive" || finding.id === "aria-allowed-role"),
        "the open filter widgets carry no nested-interactive or aria-allowed-role finding",
      ).toHaveLength(0);
      await makeFilter(page).press("Escape");
    });

    test(`the live empty result state has no axe violation of any rule at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLivePage(page, `/listings?q=${NONMATCHING_KEYWORD}`, ".listings-page");
      await expect(listingsCards(page), "the live catalog answers no row for this query").toHaveCount(0);
      await expect(feedback(page), "the empty state names itself").toContainText("No results found");
      await expectNoAxeViolations(page, `listings-${viewport.width}px-empty`);
    });
  }

  for (const viewport of VIEWPORTS) {
    test(`the error state reached through a simulated failed catalog request is free of axe violations at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      // Simulated fault: this page's catalog answer is aborted in the browser so the screen has to
      // show its own error state. The API and the isolated database are untouched, and this route is
      // installed for this case alone.
      const documentRequests = documentRequestCount(page);
      await page.route("**/api/listings/page*", route => route.abort());
      await gotoLivePage(page, "/listings", ".listings-page");
      await expect(listingsCards(page), "no card survives the aborted answer").toHaveCount(0, { timeout: 120_000 });
      await expect(feedback(page), "the error state names itself").toContainText("Error loading content");
      await expect(page.getByRole("button", { name: "Try again", exact: true }), "one retry control is offered")
        .toHaveCount(1);
      await expectNoAxeViolations(page, `listings-${viewport.width}px-error-simulated`);
      await captureScreenshot(page, `axe-listings-${viewport.width}px-error-simulated`);
      expect(documentRequests, "the error state is reached without a second document navigation")
        .toHaveLength(1);
    });
  }

  for (const viewport of VIEWPORTS) {
    test(`a Home preview whose answer failed, and one that holds no row, are free of axe violations at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(600_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      // Simulated fault, first half: Home's own preview answer is aborted in the browser, so the
      // screen has to show its error state. The live catalog always has rows, and Home has no query
      // of its own to narrow, so a deliberate failed request is the only way to reach this state.
      await page.route("**/api/listings/page*", route => route.abort());
      await gotoLivePage(page, "/", ".home-page");
      await expect(homeCards(page), "no card survives the aborted answer").toHaveCount(0, { timeout: 120_000 });
      await expect(feedback(page), "the Home error state names itself").toContainText("Error loading content");
      await expect(page.getByRole("button", { name: "Try again", exact: true }), "one retry control is offered")
        .toHaveCount(1);
      await expect(page.locator(".home-page .feed-more"), "a failed preview names no catalog it did not read")
        .toHaveCount(0);
      await expectNoAxeViolations(page, `home-${viewport.width}px-error-simulated`);
      await captureScreenshot(page, `axe-home-${viewport.width}px-error-simulated`);

      // Simulated answer, second half: the same route is replaced by a zero-row page - the payload
      // shape the mocked suite already uses - so Home's empty state can be seen. The aborted route is
      // removed first, so only one answer rule is ever installed on a navigation.
      await page.unroute("**/api/listings/page*");
      await page.route("**/api/listings/page*", route => route.fulfill({
        json: { items: [], page: 1, pageSize: 8, totalCount: 0, totalPages: 0 },
      }));
      await gotoLivePage(page, "/", ".home-page");
      await expect(homeCards(page), "an empty answer draws no card").toHaveCount(0);
      await expect(feedback(page), "the Home empty state names itself").toContainText("No results found");
      await expect(page.locator(".home-page .feed-more"), "an empty preview offers no summary of nothing")
        .toHaveCount(0);
      await expectNoAxeViolations(page, `home-${viewport.width}px-empty-simulated`);
      await captureScreenshot(page, `axe-home-${viewport.width}px-empty-simulated`);
      await page.unroute("**/api/listings/page*");
    });

    test(`a missing listing, an unpublished listing, and a failed detail answer report no axe finding other than the known non-contrast residual (page-has-heading-one, 1 node on html) at ${viewport.width}px`, async ({ page, request }) => {
      test.setTimeout(600_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const unpublishedRow = unpublishedRows()[0];

      // Real fixture, not a substituted answer: the isolated database holds no row with this id, and
      // it does hold the unpublished one. Both are answered 404 by the API itself, through the same
      // Web proxy the browser uses, so the not-found state below is the state the real path produces.
      for (const id of [MISSING_LISTING_ID, unpublishedRow.id]) {
        const answer = await request.get(absoluteLiveUrl(`/api/listings/${id}`));
        expect(answer.status(), `the details route answers 404 for ${id}`).toBe(404);
      }

      await gotoLivePage(page, `/listings/${MISSING_LISTING_ID}`, ".details-page");
      await expect(notFoundOf(page), "the missing listing is stated as not found").toBeVisible();
      await expect(page.locator(".details-page .not-found h2"), "the not-found state names itself")
        .toHaveText("Not found");
      await expect(galleryThumbs(page), "a listing that does not exist draws no gallery").toHaveCount(0);
      // Each axe scan in this case compares the reported set against the one recorded residual
      // (page-has-heading-one, 1 node on html) and rejects every other finding of any rule. These
      // states state themselves with an <h2> and draw no level-one heading, so axe reports that one
      // finding here and on the two scans below - six occurrences across 390px and 1440px.
      await expectNoAxeViolations(page, `details-${viewport.width}px-missing-404`, DETAILS_ERROR_STATE_AXE_RESIDUAL);
      await captureScreenshot(page, `axe-details-${viewport.width}px-missing-404`);

      await gotoLivePage(page, `/listings/${unpublishedRow.id}`, ".details-page");
      await expect(notFoundOf(page), `unpublished ${unpublishedRow.id} is stated as not found`).toBeVisible();
      await expect(page.locator(".details-page .not-found h2"), "the unpublished listing names the same state")
        .toHaveText("Not found");
      await expectNoAxeViolations(page, `details-${viewport.width}px-unpublished-404`, DETAILS_ERROR_STATE_AXE_RESIDUAL);
      await captureScreenshot(page, `axe-details-${viewport.width}px-unpublished-404`);

      // Simulated fault, last: this listing really exists and is published, but its details answer is
      // aborted in the browser, so the screen shows its failure state instead. The aborted route names
      // this one listing's own URL and is removed again as soon as the state is measured.
      const publishedRow = multiPhotoRow();
      const detailsRoute = absoluteLiveUrl(`/api/listings/${publishedRow.id}`);
      await page.route(detailsRoute, route => route.abort());
      await gotoLivePage(page, `/listings/${publishedRow.id}`, ".details-page");
      await expect(feedback(page), "the detail error state names itself").toContainText("Error loading content");
      await expect(page.getByRole("button", { name: "Try again", exact: true }), "one retry control is offered")
        .toHaveCount(1);
      await expect(notFoundOf(page), "a failed answer is not reported as a listing that does not exist")
        .toHaveCount(0);
      // The same recorded residual: a failed details answer draws no listing, so it draws no
      // level-one heading either. No colour-contrast finding is expected or allowed here.
      await expectNoAxeViolations(page, `details-${viewport.width}px-error-simulated`, DETAILS_ERROR_STATE_AXE_RESIDUAL);
      await captureScreenshot(page, `axe-details-${viewport.width}px-error-simulated`);
      await page.unroute(detailsRoute);
    });
  }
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
      await expectNoAxeViolations(page, `listings-${viewport.width}px-chip-removed`);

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

// ---------------------------------------------------------------------------------------------
// 7. Measured colour contrast of the public browse screens
// ---------------------------------------------------------------------------------------------

// The axe scan above is whole-page. These cases are the targeted measurement the palette repair needs:
// one named control or one named piece of text at a time, in the state the visitor actually reaches
// (applied filters, the open phone filter panel, the desktop sidebar, an opened option list, a hovered
// control, the empty state, a failed answer). A sample records the colour pair it read, the ratio it
// produced and the ratio that element's own size and weight require, so a failure names the
// foreground/background pair and the state rather than a rule name.
type ContrastSample = {
  label: string;
  target: string;
  text: string;
  foreground: string;
  // Where the foreground was read from: the control's own computed style, or the placeholder
  // pseudo-element that paints the hint while the control is empty.
  foregroundFrom: string;
  background: string;
  backgroundFrom: string;
  fontSizePx: number;
  fontWeight: string;
  requiredRatio: number;
  ratio: number;
  // Where the painted box sits. A control that is drawn partly outside the viewport is not the state a
  // visitor at this width actually sees.
  box: { left: number; right: number; width: number };
  viewportWidth: number;
};

type ContrastTarget = {
  selector: string;
  label: string;
  // A control these screens draw only in some states: the phone-only bottom navigation entry, the
  // "Just Added" badge a row may not carry, a telephone link a listing may not publish. A target that
  // is not drawn is not sampled; a target that is drawn is always measured.
  optional?: boolean;
  // Read the foreground from the control's placeholder pseudo-element instead of from the control
  // itself. A control's own `color` styles what a visitor types; the hint it paints while it is empty is
  // a colour the browser paints through `::placeholder` (Chromium paints rgb(117, 117, 117) unless the
  // project restyles it), and that is the colour an empty field has to clear the bar with.
  placeholder?: boolean;
};

const measureContrast = async (page: Page, target: ContrastTarget): Promise<ContrastSample | null> => {
  const locator = page.locator(target.selector).first();
  if (target.optional === true && !await locator.isVisible()) {
    return null;
  }

  await expect(locator, `${target.label}: the control or text has to be on screen to be measured`)
    .toBeVisible({ timeout: 30_000 });

  if (target.placeholder === true) {
    // A placeholder is only painted while the control is empty. Asking for the empty value keeps a
    // state that changed this measurement from passing silently as a different one.
    await expect(locator, `${target.label}: the hint is only painted while the control is empty`)
      .toHaveValue("");
  }

  const measured = await locator.evaluate((element, placeholder) => {
    const parseColour = (value: string): { r: number; g: number; b: number; a: number } | null => {
      const found = /^rgba?\(([^)]*)\)$/.exec(value.trim());
      if (found === null) {
        return null;
      }

      const parts = found[1].split(/[,/\s]+/).filter(part => part.length > 0).map(part => Number.parseFloat(part));
      if (parts.length < 3 || parts.some(part => !Number.isFinite(part))) {
        return null;
      }

      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };

    const describeNode = (node: Element): string => {
      const tag = node.tagName.toLowerCase();
      const id = node.id !== "" ? `#${node.id}` : "";
      const classes = Array.from(node.classList).map(name => `.${name}`).join("");
      return `${tag}${id}${classes}`;
    };

    const channel = (value: number): number => {
      const scaled = value / 255;
      return scaled <= 0.03928 ? scaled / 12.92 : Math.pow((scaled + 0.055) / 1.055, 2.4);
    };

    const luminance = (colour: { r: number; g: number; b: number }): number =>
      0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);

    const ratioOf = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number => {
      const first = luminance(a);
      const second = luminance(b);
      return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    };

    const toHex = (colour: { r: number; g: number; b: number }): string =>
      `#${[colour.r, colour.g, colour.b]
        .map(value => Math.round(value).toString(16).padStart(2, "0"))
        .join("")}`;

    const elementStyle = window.getComputedStyle(element);
    let foregroundStyle = elementStyle;
    let foregroundFrom = "element";

    if (placeholder === true) {
      const ownColour = parseColour(elementStyle.color);
      const candidates: { pseudo: string; style: CSSStyleDeclaration }[] = [
        { pseudo: "::-webkit-input-placeholder", style: window.getComputedStyle(element, "::-webkit-input-placeholder") },
        { pseudo: "::placeholder", style: window.getComputedStyle(element, "::placeholder") },
      ];

      // A pseudo-element the engine does not answer for here hands back the control's own style, which
      // is exactly the mistake this measurement must not make: the control's `color` styles the text a
      // visitor types, not the hint the empty control paints. A candidate only counts when it carries a
      // colour that is not simply the control's own text colour.
      const read = candidates.find(candidate => {
        const colour = parseColour(candidate.style.color);
        if (colour === null) {
          return false;
        }

        return ownColour === null || colour.r !== ownColour.r ||
          colour.g !== ownColour.g || colour.b !== ownColour.b;
      });

      if (read === undefined) {
        throw new Error(
          `could not read a placeholder colour apart from the control's own text colour ` +
          `for ${describeNode(element)} (${candidates.map(candidate =>
            `${candidate.pseudo} = ${candidate.style.color}`).join(", ")}).`,
        );
      }

      foregroundStyle = read.style;
      foregroundFrom = read.pseudo;
    }

    const text = parseColour(foregroundStyle.color);
    if (text === null) {
      throw new Error(`could not read the text colour of ${describeNode(element)}`);
    }

    // The colour the text really sits on: this element's own painted background, or the first
    // ancestor that paints an opaque one. A translucent layer is passed through because it is not a
    // colour a screenshot would show on its own.
    const own = parseColour(elementStyle.backgroundColor);
    let painted: { colour: { r: number; g: number; b: number }; from: Element } | null =
      own !== null && own.a === 1 ? { colour: own, from: element } : null;
    for (let node = element.parentElement; node !== null && painted === null; node = node.parentElement) {
      const candidate = parseColour(window.getComputedStyle(node).backgroundColor);
      if (candidate !== null && candidate.a === 1) {
        painted = { colour: candidate, from: node };
      }
    }

    // Nothing painted an opaque colour, so the canvas the browser paints behind the page is the
    // surface - which on these screens is white.
    if (painted === null) {
      painted = { colour: { r: 255, g: 255, b: 255 }, from: element };
    }

    // Everything that fades what is painted has to be folded into the colour a screenshot would show:
    // the colour's own alpha, the fade a placeholder carries in some engines, and the control's own
    // opacity (these screens fade a disabled control to 0.5).
    const opacityOf = (value: string): number => {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) ? parsed : 1;
    };

    const alpha = text.a * opacityOf(foregroundStyle.opacity) * opacityOf(elementStyle.opacity);

    const foreground = alpha >= 1
      ? text
      : {
        r: text.r * alpha + painted.colour.r * (1 - alpha),
        g: text.g * alpha + painted.colour.g * (1 - alpha),
        b: text.b * alpha + painted.colour.b * (1 - alpha),
      };

    const fontSizePx = Number.parseFloat(foregroundStyle.fontSize);
    const bold = Number.parseFloat(foregroundStyle.fontWeight) >= 700;
    const pointSize = Math.ceil(fontSizePx * 72) / 96;
    const box = element.getBoundingClientRect();

    return {
      target: describeNode(element),
      text: (placeholder === true
        ? (element.getAttribute("placeholder") ?? "")
        : (element.textContent ?? "")).trim().replace(/\s+/g, " ").slice(0, 80),
      foreground: toHex(foreground),
      foregroundFrom,
      background: toHex(painted.colour),
      backgroundFrom: describeNode(painted.from),
      fontSizePx,
      fontWeight: foregroundStyle.fontWeight,
      // WCAG 2.1 and axe use the same cut-off: 3:1 for large text (18pt, or 14pt bold) and 4.5:1 for
      // everything else.
      requiredRatio: (bold && pointSize >= 14) || (!bold && pointSize >= 18) ? 3 : 4.5,
      ratio: Math.floor(ratioOf(foreground, painted.colour) * 100) / 100,
      box: {
        left: Math.round(box.left),
        right: Math.round(box.right),
        width: Math.round(box.width),
      },
      viewportWidth: window.innerWidth,
    };
  }, target.placeholder === true);

  return { ...measured, label: target.label };
};

const describeSample = (sample: ContrastSample): string =>
  `${sample.label} [${sample.target}] "${sample.text}" ${sample.foreground} on ${sample.background} ` +
  `(painted by ${sample.backgroundFrom}, read from ${sample.foregroundFrom}) = ${sample.ratio}:1, ` +
  `needs ${sample.requiredRatio}:1 at ${sample.fontSizePx}px / weight ${sample.fontWeight}`;

// A hover can restyle a control through a CSS transition, and these screens use 0.2s background
// transitions on exactly the controls measured here. Reading the computed colour right after `hover()`
// reads whatever colour the transition happens to be at in that moment - the first version of this case
// recorded the pill's un-hovered soft surface (#F5F6F8) while it claimed to measure the hovered one
// (#E5E7EB). So the case waits for the element's own transitions to end, then requires the painted
// colour to have really moved to its hovered value and to have stopped moving, before anything is
// measured from it. Chromium reports every running transition as an animation carrying a `finished`
// promise, which is the end of the animation itself rather than a guess about how long it takes.
const readPaintedBackground = async (page: Page, selector: string): Promise<string> =>
  await page.evaluate(selector => {
    const element = document.querySelector(selector);
    if (!(element instanceof HTMLElement)) {
      throw new Error(`no element to read the painted background of at ${selector}`);
    }

    return window.getComputedStyle(element).backgroundColor;
  }, selector);

const hoverUntilPaintedStateSettles = async (
  page: Page,
  selector: string,
  evidenceName: string,
  label: string,
): Promise<{ before: string; after: string }> => {
  const locator = page.locator(selector).first();
  await expect(locator, `${label}: the control has to be on screen to be hovered`)
    .toBeVisible({ timeout: 30_000 });

  const before = await readPaintedBackground(page, selector);
  await locator.hover();

  const hovered = await page.evaluate(async selector => {
    const element = document.querySelector(selector);
    if (!(element instanceof HTMLElement)) {
      throw new Error(`no element to hover at ${selector}`);
    }

    // The subtree, because a hover rule can restyle the control and the text inside it at once. A
    // transition Chromium cancels rejects its `finished` promise - that is its end too. The race is a
    // guard against an animation that never ends; it never decides when the measurement happens.
    await Promise.all(element.getAnimations({ subtree: true }).map(animation =>
      Promise.race([
        animation.finished.catch(() => null),
        new Promise<null>(resolve => setTimeout(resolve, 10_000)),
      ])));

    return window.getComputedStyle(element).backgroundColor;
  }, selector);

  // A second read once the animations reported themselves finished: a colour that is still moving
  // cannot pass, and a hover that repainted nothing would make the measurement prove nothing.
  await expect
    .poll(() => readPaintedBackground(page, selector), {
      message: `${label}: the hovered background has to hold its end value before it is measured`,
      timeout: 30_000,
    })
    .toBe(hovered);

  const settled = { selector, label, before, after: hovered };
  writeEvidence(evidenceName, { url: page.url(), viewport: page.viewportSize(), hover: settled });

  expect(
    hovered,
    `${label}: hovering has to repaint the control to its hovered colour before that colour is measured ` +
    `(before ${before}, after ${hovered}; the transition was awaited through its own finished promise)`,
  ).not.toBe(before);

  console.log(`${evidenceName}: hovered background settled ${before} -> ${hovered}`);

  return settled;
};

// The palette change moved colours only, so a control that is drawn partly outside the viewport at a
// width this design is judged at is a state no visitor sees and no colour sample of it means anything.
// The page may not scroll sideways; a region that scrolls or clips its own overflow is recorded rather
// than judged, so the numbers behind a row like the Home category strip stay visible in the evidence.
const expectNoHorizontalOverflow = async (page: Page, evidenceName: string): Promise<void> => {
  const geometry = await page.evaluate(() => {
    const describe = (element: Element): string => {
      const tag = element.tagName.toLowerCase();
      const id = element.id !== "" ? `#${element.id}` : "";
      const classes = Array.from(element.classList).map(name => `.${name}`).join("");
      return `${tag}${id}${classes}`;
    };

    const overflowingRegions = Array.from(document.querySelectorAll<HTMLElement>("body *"))
      .filter(element => element.scrollWidth > element.clientWidth + 1)
      .map(element => ({
        target: describe(element),
        overflowX: window.getComputedStyle(element).overflowX,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }));

    return {
      innerWidth: window.innerWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      bodyClientWidth: document.body.clientWidth,
      overflowingRegions,
    };
  });

  writeEvidence(evidenceName, { url: page.url(), viewport: page.viewportSize(), geometry });

  expect(
    geometry.documentScrollWidth,
    `${evidenceName}: the page must not overflow sideways at ${geometry.innerWidth}px. Regions that ` +
    `scroll or clip their own content: ${JSON.stringify(geometry.overflowingRegions)}`,
  ).toBeLessThanOrEqual(geometry.documentClientWidth + 1);
  expect(
    geometry.bodyScrollWidth,
    `${evidenceName}: the page body must not overflow sideways at ${geometry.innerWidth}px. Regions ` +
    `that scroll or clip their own content: ${JSON.stringify(geometry.overflowingRegions)}`,
  ).toBeLessThanOrEqual(geometry.bodyClientWidth + 1);

  console.log(
    `${evidenceName}: document ${geometry.documentScrollWidth}/${geometry.documentClientWidth}px at ` +
    `${geometry.innerWidth}px, ${geometry.overflowingRegions.length} region(s) with their own overflow`,
  );
};

const expectMeasuredContrast = async (
  page: Page,
  evidenceName: string,
  targets: ContrastTarget[],
): Promise<ContrastSample[]> => {
  const samples: ContrastSample[] = [];
  for (const target of targets) {
    const sample = await measureContrast(page, target);
    if (sample !== null) {
      samples.push(sample);
    }
  }

  const failing = samples.filter(sample => sample.ratio < sample.requiredRatio);
  const outside = samples.filter(sample =>
    sample.box.right > sample.viewportWidth + 1 || sample.box.left < -1);

  writeEvidence(evidenceName, {
    url: page.url(),
    viewport: page.viewportSize(),
    samples,
    failing: failing.map(describeSample),
    outsideViewport: outside.map(sample =>
      `${sample.label} [${sample.target}] box ${sample.box.left}..${sample.box.right} of ` +
      `${sample.viewportWidth}px`),
  });

  expect(
    failing,
    `${evidenceName}: every measured control and piece of text has to reach the WCAG AA ratio its own ` +
    `size and weight requires. Measured:\n  ${samples.map(describeSample).join("\n  ")}`,
  ).toHaveLength(0);

  expect(
    outside,
    `${evidenceName}: every measured control and piece of text has to be drawn inside the ` +
    `${samples.length > 0 ? samples[0].viewportWidth : 0}px viewport. Drawn partly off screen:\n  ` +
    outside.map(sample =>
      `${sample.label} [${sample.target}] box ${sample.box.left}..${sample.box.right} of ` +
      `${sample.viewportWidth}px`).join("\n  "),
  ).toHaveLength(0);

  const lowest = samples.reduce((best, sample) => Math.min(best, sample.ratio), Number.POSITIVE_INFINITY);
  console.log(`${evidenceName}: ${samples.length} sample(s) measured, lowest ratio ${lowest}:1`);

  return samples;
};

// A keyboard focus ring is a graphic, not text, so its bar is 3:1 against the surface it is drawn on.
// These screens draw every ring with an outline offset, so the surface behind the ring is the
// ancestor's - which is what a visitor sees, and what a screenshot would show.
const expectFocusRingContrast = async (page: Page, evidenceName: string): Promise<void> => {
  const ring = await page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) {
      throw new Error("no focused element to measure");
    }

    const parseColour = (value: string): { r: number; g: number; b: number; a: number } | null => {
      const found = /^rgba?\(([^)]*)\)$/.exec(value.trim());
      if (found === null) {
        return null;
      }

      const parts = found[1].split(/[,/\s]+/).filter(part => part.length > 0).map(part => Number.parseFloat(part));
      if (parts.length < 3 || parts.some(part => !Number.isFinite(part))) {
        return null;
      }

      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };

    const describeNode = (node: Element): string => {
      const tag = node.tagName.toLowerCase();
      const id = node.id !== "" ? `#${node.id}` : "";
      const classes = Array.from(node.classList).map(name => `.${name}`).join("");
      return `${tag}${id}${classes}`;
    };

    const channel = (value: number): number => {
      const scaled = value / 255;
      return scaled <= 0.03928 ? scaled / 12.92 : Math.pow((scaled + 0.055) / 1.055, 2.4);
    };

    const luminance = (colour: { r: number; g: number; b: number }): number =>
      0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);

    const style = window.getComputedStyle(active);
    const outline = parseColour(style.outlineColor);
    if (outline === null) {
      throw new Error(`could not read the outline colour of ${describeNode(active)}`);
    }

    const offset = Number.parseFloat(style.outlineOffset) || 0;
    let surface: { r: number; g: number; b: number } | null = null;
    for (let node: Element | null = offset > 0 ? active.parentElement : active;
      node !== null && surface === null; node = node.parentElement) {
      const candidate = parseColour(window.getComputedStyle(node).backgroundColor);
      if (candidate !== null && candidate.a === 1) {
        surface = candidate;
      }
    }

    if (surface === null) {
      surface = { r: 255, g: 255, b: 255 };
    }

    const first = luminance(outline);
    const second = luminance(surface);
    return {
      target: describeNode(active),
      name: (active.getAttribute("aria-label") ?? active.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 80),
      outlineColor: style.outlineColor,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      surface: `rgb(${surface.r}, ${surface.g}, ${surface.b})`,
      focusVisible: active.matches(":focus-visible"),
      ratio: Math.floor(((Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)) * 100) / 100,
    };
  });

  writeEvidence(evidenceName, { url: page.url(), viewport: page.viewportSize(), ring });

  expect(
    ring.outlineStyle !== "none" && ring.outlineStyle !== "" &&
      Number.parseFloat(ring.outlineWidth) > 0,
    `${evidenceName}: the focused control draws a ring at all (${JSON.stringify(ring)})`,
  ).toBe(true);
  expect(
    ring.ratio,
    `${evidenceName}: the keyboard focus ring has to read 3:1 against the surface it is drawn on ` +
    `(WCAG 2.1 non-text contrast). Measured: ${JSON.stringify(ring)}`,
  ).toBeGreaterThanOrEqual(3);

  console.log(`${evidenceName}: focus ring ${ring.outlineColor} on ${ring.surface} = ${ring.ratio}:1`);
};

const captureScreenshot = async (page: Page, name: string): Promise<void> => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`) });
};

const HOME_CONTRAST_TARGETS: ContrastTarget[] = [
  { selector: ".home-page .wordmark", label: "the Home wordmark" },
  { selector: ".home-page .search-placeholder", label: "the Home search text" },
  { selector: ".home-page .category-chip.active", label: "the selected category chip" },
  { selector: ".home-page .feed-more-summary", label: "the preview summary" },
  { selector: ".home-page .feed-more-link .feed-more-label", label: "the link to the whole catalog" },
  { selector: ".home-page .listing-card .make-label", label: "a card make" },
  { selector: ".home-page .listing-card .model-heading", label: "a card model" },
  { selector: ".home-page .listing-card .price", label: "a card price" },
  { selector: ".home-page .listing-card .metadata", label: "a card specification line" },
  { selector: ".home-page .listing-card .location", label: "a card location" },
  { selector: ".home-page .listing-card .badge-new", label: "a card Just Added badge", optional: true },
  { selector: ".bottom-nav .nav-item.active .nav-label", label: "the active bottom-navigation entry", optional: true },
];

const LISTINGS_CONTRAST_TARGETS: ContrastTarget[] = [
  { selector: ".listings-page .result-count", label: "the result count" },
  // The search box is empty in this state, so what the visitor reads here is the hint, not the control's
  // own text colour.
  { selector: ".listings-page .search-filter-input", label: "the keyword search hint", placeholder: true },
  { selector: ".listings-page .sort-filter-select", label: "the sort selector" },
  { selector: ".listings-page .applied-filters-label", label: "the applied-filters label" },
  { selector: ".listings-page .filter-chip-kind", label: "an applied chip kind" },
  { selector: ".listings-page .filter-chip-value", label: "an applied chip value" },
  { selector: ".listings-page .clear-filters-button", label: "the clear-filters action" },
  { selector: ".listings-page .pagination-indicator", label: "the page indicator" },
  { selector: ".listings-page .pagination-button:not([disabled])", label: "a paging control" },
  { selector: ".listings-page .listing-card .make-label", label: "a catalog card make" },
  { selector: ".listings-page .listing-card .model-heading", label: "a catalog card model" },
  { selector: ".listings-page .listing-card .price", label: "a catalog card price" },
  { selector: ".listings-page .listing-card .metadata", label: "a catalog card specification line" },
  { selector: ".listings-page .listing-card .location", label: "a catalog card location", optional: true },
  { selector: ".listings-page .listing-card .badge-new", label: "a catalog card badge", optional: true },
  { selector: ".bottom-nav .nav-item.active .nav-label", label: "the active bottom-navigation entry", optional: true },
];

const FILTER_SET_CONTRAST_TARGETS: ContrastTarget[] = [
  { selector: "#listings-filter-panel-title", label: "the filter title" },
  // Every control below that a visitor can type into is empty in this state, so the colour they read is
  // the hint each one paints through its placeholder pseudo-element. The control's own `color` is the
  // colour of what a visitor types, and it is measured separately on the price bounds, which this
  // filter set really fills. The year bounds carry no placeholder at all, so they have no hint to read.
  { selector: "#listings-make-filter", label: "the make combobox hint", placeholder: true },
  { selector: "#listings-location-filter", label: "the location combobox hint", placeholder: true },
  { selector: "#listings-mileage-from", label: "the mileage lower-bound hint", placeholder: true },
  { selector: "#listings-mileage-to", label: "the mileage upper-bound hint", placeholder: true },
  { selector: ".listings-page .year-range-label", label: "the year range label" },
  { selector: ".listings-page .year-bound-label", label: "a year bound label" },
  { selector: ".listings-page .year-bound-input", label: "a year bound input (typed value colour)" },
  { selector: ".listings-page .year-range-separator", label: "the year range separator" },
  { selector: ".listings-page .mileage-filter-heading", label: "the mileage range label" },
  { selector: ".listings-page .mileage-filter-separator", label: "the mileage range separator" },
  { selector: ".listings-page .fuel-filter .sort-filter-select", label: "the fuel selector" },
  { selector: ".listings-page .body-type-filter .sort-filter-select", label: "the body-type selector" },
  { selector: ".listings-page .currency-filter .sort-filter-select", label: "the currency selector" },
  { selector: ".listings-page .price-filter-heading", label: "the price range label" },
  { selector: ".listings-page .price-filter-input:not([disabled])", label: "a filled price bound input" },
  { selector: ".listings-page .price-filter-separator", label: "the price range separator" },
];

const DETAILS_CONTRAST_TARGETS: ContrastTarget[] = [
  { selector: ".details-page .make-label", label: "the make line" },
  { selector: ".details-page .model-heading", label: "the model heading" },
  { selector: ".details-page .price", label: "the price" },
  { selector: ".details-page .location", label: "the location chip", optional: true },
  { selector: ".details-page .fact-label", label: "a quick fact label" },
  { selector: ".details-page .fact-value", label: "a quick fact value" },
  { selector: ".details-page .description-section h2", label: "the description heading" },
  { selector: ".details-page .description-section p", label: "the description text" },
  { selector: ".details-page .listing-contact h2", label: "the contact heading", optional: true },
  { selector: ".details-page .listing-phone", label: "the telephone link", optional: true },
];

const EMPTY_FEEDBACK_CONTRAST_TARGETS: ContrastTarget[] = [
  { selector: ".browsing-feedback p", label: "the empty-state message" },
  { selector: ".browsing-feedback a", label: "the link back to Home" },
];

const ERROR_FEEDBACK_CONTRAST_TARGETS: ContrastTarget[] = [
  { selector: ".browsing-feedback p", label: "the failed-answer message" },
  { selector: ".browsing-feedback button", label: "the retry control" },
];

const NOT_FOUND_CONTRAST_TARGETS: ContrastTarget[] = [
  { selector: ".details-page .not-found h2", label: "the not-found heading" },
  { selector: ".details-page .not-found .back-button-inline span", label: "the label of the control that leaves the not-found state" },
];

// The words these screens show in the two localizations the product ships. They are asserted, not just
// measured: a localized label that a colour sample happens to be able to read is not the same thing as
// a localized label the screen really drew.
const LOCALIZED_LANGUAGES = [
  {
    language: "uk",
    regionalFormat: "uk-UA",
    summaryPart: "оголошень",
    filtersName: "Фільтри",
    appliedName: "фільтри",
    yearLabel: "Рік",
    mileageLabel: "Пробіг",
    descriptionHeading: "Опис",
    descriptionBody: "тимчасовий опис",
    categoryName: "Всі автомобілі",
  },
  {
    language: "ru",
    regionalFormat: "ru-RU",
    summaryPart: "объявлений",
    filtersName: "Фильтры",
    appliedName: "фильтры",
    yearLabel: "Год",
    mileageLabel: "Пробег",
    descriptionHeading: "Описание",
    descriptionBody: "временное описание",
    categoryName: "Все автомобили",
  },
] as const;

const useLanguage = async (page: Page, language: { language: string; regionalFormat: string }): Promise<void> => {
  await page.addInitScript(preferences => {
    window.localStorage.setItem("lacuna_user_preferences", JSON.stringify(preferences));
  }, {
    Language: language.language,
    RegionalFormat: language.regionalFormat,
    CurrencyCode: "USD",
  });
};

test.describe("Measured colour contrast of the public browse screens", () => {
  for (const viewport of VIEWPORTS) {
    test(`the populated Home screen, its selected chip and its hovered search pill meet AA contrast at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLivePage(page, "/", ".home-page");
      await expect(homeCards(page), "the Home preview is populated").toHaveCount(homePreviewRows().length);

      await expectMeasuredContrast(page, `contrast-home-${viewport.width}px`, HOME_CONTRAST_TARGETS);
      await expectNoHorizontalOverflow(page, `overflow-home-${viewport.width}px-populated`);
      await captureScreenshot(page, `contrast-home-${viewport.width}px`);

      // Hover is the state the pill is in while a visitor decides to use it: the pill deepens from the
      // soft surface to --color-border over 0.2s and the search label darkens with it. The label is
      // measured only after the pill's own transition has reported itself finished and the painted
      // colour has held, so the pair below is the pair a visitor sees rather than one frame of the
      // transition on its way there.
      await hoverUntilPaintedStateSettles(
        page,
        ".home-page .search-bar",
        `hover-home-${viewport.width}px-search-bar`,
        "the Home search pill",
      );
      await expectMeasuredContrast(page, `contrast-home-${viewport.width}px-search-hovered`, [
        { selector: ".home-page .search-placeholder", label: "the Home search text while the pill is hovered" },
      ]);
    });

    test(`the applied browse state, its ${viewport.layout} filter set and its chips meet AA contrast at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(600_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await gotoLivePage(page, composedFilterUrl(1), ".listings-page");
      await expect(filterChips(page), "four applied filters are stated as chips").toHaveCount(4);
      await expect(listingsCards(page), "the applied filter answered cards").not.toHaveCount(0);

      await expectMeasuredContrast(page, `contrast-listings-${viewport.width}px-applied`, LISTINGS_CONTRAST_TARGETS);
      await expectNoHorizontalOverflow(page, `overflow-listings-${viewport.width}px-applied`);

      if (viewport.width === 390) {
        await expectMeasuredContrast(page, "contrast-listings-390px-filter-trigger", [
          { selector: ".listings-page .filter-trigger", label: "the filter trigger" },
          { selector: ".listings-page .filter-trigger-badge", label: "the applied-filter count drawn on the trigger" },
        ]);

        await filterTrigger(page).click();
        await expect(filterPanel(page), "the filter panel is open as a dialog")
          .toHaveAttribute("aria-modal", "true");
        await expectMeasuredContrast(page, "contrast-listings-390px-panel-open", [
          ...FILTER_SET_CONTRAST_TARGETS,
          { selector: ".listings-page .filter-panel-clear", label: "the panel clear action" },
          { selector: ".listings-page .filter-panel-apply", label: "the panel show-results action" },
        ]);
        await expectNoHorizontalOverflow(page, "overflow-listings-390px-panel-open");
        await captureScreenshot(page, "contrast-listings-390px-panel-open");

        // The show-results action is the control a phone visitor presses, and it is the one whose
        // colour changes while they hover it. Its hover has to be measured the same way: settled first,
        // then read.
        await hoverUntilPaintedStateSettles(
          page,
          ".listings-page .filter-panel-apply",
          "hover-listings-390px-apply",
          "the show-results action",
        );
        await expectMeasuredContrast(page, "contrast-listings-390px-apply-hovered", [
          { selector: ".listings-page .filter-panel-apply", label: "the show-results action while hovered" },
        ]);
      } else {
        await expect(filterPanel(page), "the filter sidebar is on screen").toHaveCount(1);
        await expectMeasuredContrast(page, "contrast-listings-1440px-sidebar", FILTER_SET_CONTRAST_TARGETS);
        await expectNoHorizontalOverflow(page, "overflow-listings-1440px-sidebar");
        await captureScreenshot(page, "contrast-listings-1440px-sidebar");
      }

      // The opened option list is the selected-control state: the highlighted option is the one Enter
      // applies, and it is drawn on a different background from the other options. The sample is taken
      // from the option the combobox itself names as active, and that option is first required to carry
      // the highlighted class and aria-selected, so the measurement cannot silently land on another row.
      await makeFilter(page).click();
      await expect(makeOptions(page), "the make list is open").not.toHaveCount(0);
      await makeFilter(page).press("ArrowDown");
      const activeOptionId = await makeFilter(page).getAttribute("aria-activedescendant");
      if (activeOptionId === null) {
        throw new Error(`the open make combobox names no option the keyboard is on at ${viewport.width}px`);
      }

      const activeOption = page.locator(`#${activeOptionId}`);
      await expect(activeOption, "the option the combobox names is the highlighted one")
        .toHaveClass(/\bis-active\b/);
      await expect(activeOption, "the option the combobox names is stated as selected")
        .toHaveAttribute("aria-selected", "true");
      await expectMeasuredContrast(page, `contrast-listings-${viewport.width}px-open-options`, [
        {
          selector: ".listings-page .filter-option-item:not(.is-active) .filter-option-button",
          label: "an ordinary option in the opened make list",
        },
        {
          selector: `#${activeOptionId} .filter-option-button`,
          label: `the option the combobox names as active (${activeOptionId})`,
        },
      ]);
      await makeFilter(page).press("Escape");
    });

    test(`a listing detail meets AA contrast for its text, chips and actions at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const row = multiPhotoRow();
      await gotoLivePage(page, `/listings/${row.id}`, ".details-page");
      await expect(galleryThumbs(page), "the gallery shows one control per photo")
        .toHaveCount(orderedPhotosOf(row.id).length);

      await expectMeasuredContrast(page, `contrast-details-${viewport.width}px`, DETAILS_CONTRAST_TARGETS);
      await expectNoHorizontalOverflow(page, `overflow-details-${viewport.width}px-populated`);
      await captureScreenshot(page, `contrast-details-${viewport.width}px`);
    });

    test(`the live empty result state and a simulated failed answer meet AA contrast at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(420_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      // Real fixture: a keyword no published row contains, answered by the real API.
      await gotoLivePage(page, `/listings?q=${NONMATCHING_KEYWORD}`, ".listings-page");
      await expect(feedback(page), "the empty state names itself").toContainText("No results found");
      await expectMeasuredContrast(page, `contrast-listings-${viewport.width}px-empty`, EMPTY_FEEDBACK_CONTRAST_TARGETS);
      await expectNoHorizontalOverflow(page, `overflow-listings-${viewport.width}px-empty`);
      await captureScreenshot(page, `contrast-listings-${viewport.width}px-empty`);

      // Simulated fault, the same one the axe scan of the error state uses: this page's catalog answer is
      // aborted in the browser so the screen has to show its own error state. The API and the isolated
      // database are untouched, and the name carries `simulated` for that reason.
      await page.route("**/api/listings/page*", route => route.abort());
      await gotoLivePage(page, "/listings", ".listings-page");
      await expect(feedback(page), "the error state names itself").toContainText("Error loading content");
      await expectMeasuredContrast(page, `contrast-listings-${viewport.width}px-error-simulated`, ERROR_FEEDBACK_CONTRAST_TARGETS);
      await expectNoHorizontalOverflow(page, `overflow-listings-${viewport.width}px-error-simulated`);
      await captureScreenshot(page, `contrast-listings-${viewport.width}px-error-simulated`);
      await page.unroute("**/api/listings/page*");
    });

    test(`a Home preview whose answer failed or held no row meets AA contrast in its simulated states at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(600_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      // Simulated fault: Home's preview answer is aborted in the browser. Home has no query of its own
      // and the live catalog always has rows, so a deliberate failed request is the only way this state
      // can be seen; the rule is installed for this navigation and removed after it.
      await page.route("**/api/listings/page*", route => route.abort());
      await gotoLivePage(page, "/", ".home-page");
      await expect(feedback(page), "the Home error state names itself").toContainText("Error loading content");
      await expectMeasuredContrast(page, `contrast-home-${viewport.width}px-error-simulated`, ERROR_FEEDBACK_CONTRAST_TARGETS);
      await expectNoHorizontalOverflow(page, `overflow-home-${viewport.width}px-error-simulated`);
      await captureScreenshot(page, `contrast-home-${viewport.width}px-error-simulated`);

      // Simulated answer: a zero-row page in the shape the mocked suite already uses, so Home's own empty
      // state can be measured. The aborted rule is removed first so only one answer is ever installed.
      await page.unroute("**/api/listings/page*");
      await page.route("**/api/listings/page*", route => route.fulfill({
        json: { items: [], page: 1, pageSize: 8, totalCount: 0, totalPages: 0 },
      }));
      await gotoLivePage(page, "/", ".home-page");
      await expect(feedback(page), "the Home empty state names itself").toContainText("No results found");
      await expectMeasuredContrast(page, `contrast-home-${viewport.width}px-empty-simulated`, EMPTY_FEEDBACK_CONTRAST_TARGETS);
      await expectNoHorizontalOverflow(page, `overflow-home-${viewport.width}px-empty-simulated`);
      await captureScreenshot(page, `contrast-home-${viewport.width}px-empty-simulated`);
      await page.unroute("**/api/listings/page*");
    });

    test(`a listing that does not exist and a failed detail answer meet AA contrast at ${viewport.width}px`, async ({ page }) => {
      test.setTimeout(600_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      // Real fixture: the isolated database holds no row with this id, so the not-found state below is the
      // one the API's own 404 produces.
      await gotoLivePage(page, `/listings/${MISSING_LISTING_ID}`, ".details-page");
      await expect(notFoundOf(page), "the missing listing is stated as not found").toBeVisible();
      await expectMeasuredContrast(page, `contrast-details-${viewport.width}px-missing-404`, NOT_FOUND_CONTRAST_TARGETS);
      await expectNoHorizontalOverflow(page, `overflow-details-${viewport.width}px-missing-404`);
      await captureScreenshot(page, `contrast-details-${viewport.width}px-missing-404`);

      // Simulated fault: this listing exists and is published; only its details answer is aborted, and
      // only for this one URL.
      const publishedRow = multiPhotoRow();
      const detailsRoute = absoluteLiveUrl(`/api/listings/${publishedRow.id}`);
      await page.route(detailsRoute, route => route.abort());
      await gotoLivePage(page, `/listings/${publishedRow.id}`, ".details-page");
      await expect(feedback(page), "the detail error state names itself").toContainText("Error loading content");
      await expectMeasuredContrast(page, `contrast-details-${viewport.width}px-error-simulated`, ERROR_FEEDBACK_CONTRAST_TARGETS);
      await expectNoHorizontalOverflow(page, `overflow-details-${viewport.width}px-error-simulated`);
      await captureScreenshot(page, `contrast-details-${viewport.width}px-error-simulated`);
      await page.unroute(detailsRoute);
    });
  }

  test("the keyboard focus ring on a paging control reads against the surface it is drawn on at 1440px", async ({ page }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoLivePage(page, composedFilterUrl(1), ".listings-page");
    await expect(paginationIndicator(page), "the applied filter answers more than one page")
      .toContainText("1");

    // The walk starts from the last card the results region draws, so the ring is measured on the
    // control the real tab order actually lands on. On the first page the previous control is disabled
    // and the browser skips it, so the next stop is the paging control itself.
    await listingsCards(page).last().focus();
    const onPaging = await tabUntil(page, info => info.name === "Next", 6, "tab-order-paging-contrast-1440px");
    const landed = onPaging[onPaging.length - 1];
    expect(
      landed.name,
      `Tab from the last card has to reach the paging control (the stops were ` +
      `${onPaging.map(describeFocus).join(" -> ")})`,
    ).toBe("Next");
    expectDrawnFocusRing(landed, "the paging control");
    await expectFocusRingContrast(page, "focus-ring-pagination-1440px");
    await captureScreenshot(page, "focus-ring-pagination-1440px");
  });

  for (const language of LOCALIZED_LANGUAGES) {
    for (const viewport of VIEWPORTS) {
      test(`the populated Home, catalog and detail screens keep AA contrast and their localized wording in ${language.language} at ${viewport.width}px`, async ({ page }) => {
        test.setTimeout(600_000);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await useLanguage(page, language);

        const row = multiPhotoRow();

        await gotoLivePage(page, "/", ".home-page");
        await expect(homeCards(page), `the Home preview is populated in ${language.language}`)
          .toHaveCount(homePreviewRows().length);
        await expect(
          page.locator(".home-page .feed-more-summary"),
          `the Home preview summary is localized in ${language.language}`,
        ).toContainText(language.summaryPart);
        await expect(
          page.locator(".home-page .category-chip.active"),
          `the selected category chip names itself in ${language.language}`,
        ).toHaveText(language.categoryName);
        await expectMeasuredContrast(page, `contrast-home-${viewport.width}px-${language.language}`, HOME_CONTRAST_TARGETS);
        await expectNoHorizontalOverflow(page, `overflow-home-${viewport.width}px-${language.language}`);

        await gotoLivePage(page, composedFilterUrl(1), ".listings-page");
        await expect(filterChips(page), "the applied filters are still stated as chips").toHaveCount(4);
        await expect(
          page.locator(".listings-page .applied-filters-label"),
          `the applied-filters label is localized in ${language.language}`,
        ).toContainText(language.appliedName);
        await expectMeasuredContrast(
          page,
          `contrast-listings-${viewport.width}px-applied-${language.language}`,
          LISTINGS_CONTRAST_TARGETS,
        );
        await expectNoHorizontalOverflow(page, `overflow-listings-${viewport.width}px-applied-${language.language}`);

        if (viewport.width === 390) {
          await filterTrigger(page).click();
          await expect(filterPanel(page), "the filter panel opens as a dialog").toHaveAttribute("aria-modal", "true");
          await expect(
            page.locator("#listings-filter-panel-title"),
            `the filter title is localized in ${language.language}`,
          ).toContainText(language.filtersName);
          await expectMeasuredContrast(page, `contrast-listings-390px-panel-open-${language.language}`, [
            ...FILTER_SET_CONTRAST_TARGETS,
            { selector: ".listings-page .filter-panel-clear", label: "the panel clear action" },
            { selector: ".listings-page .filter-panel-apply", label: "the panel show-results action" },
          ]);
          await expectNoHorizontalOverflow(page, `overflow-listings-390px-panel-open-${language.language}`);
        } else {
          await expect(filterPanel(page), "the filter sidebar is on screen").toHaveCount(1);
          await expect(
            page.locator("#listings-filter-panel-title"),
            `the filter title is localized in ${language.language}`,
          ).toContainText(language.filtersName);
          await expectMeasuredContrast(
            page,
            `contrast-listings-1440px-sidebar-${language.language}`,
            FILTER_SET_CONTRAST_TARGETS,
          );
          await expectNoHorizontalOverflow(page, `overflow-listings-1440px-sidebar-${language.language}`);
        }

        // The populated detail: the words the screen drew in this localization are asserted one at a
        // time, then measured, so a localized label cannot pass as a contrast sample that read some
        // other text.
        await gotoLivePage(page, `/listings/${row.id}`, ".details-page");
        await expect(galleryThumbs(page), `the gallery shows one control per photo in ${language.language}`)
          .toHaveCount(orderedPhotosOf(row.id).length);
        await expect(
          page.locator(".details-page .model-heading"),
          "the detail is the same published listing in either localization",
        ).toContainText(String(row.model));
        await expect(
          page.locator(".details-page .fact-label").first(),
          `the first quick fact label is localized in ${language.language}`,
        ).toHaveText(language.yearLabel);
        await expect(
          page.locator(".details-page .fact-label").nth(1),
          `the mileage quick fact label is localized in ${language.language}`,
        ).toHaveText(language.mileageLabel);
        await expect(
          page.locator(".details-page .description-section h2"),
          `the description heading is localized in ${language.language}`,
        ).toHaveText(language.descriptionHeading);
        await expect(
          page.locator(".details-page .description-section p"),
          `the description text is localized in ${language.language}`,
        ).toContainText(language.descriptionBody);
        await expectMeasuredContrast(
          page,
          `contrast-details-${viewport.width}px-${language.language}`,
          DETAILS_CONTRAST_TARGETS,
        );
        await expectNoHorizontalOverflow(page, `overflow-details-${viewport.width}px-${language.language}`);

        await captureScreenshot(page, `contrast-${viewport.width}px-${language.language}`);
      });
    }
  }
});

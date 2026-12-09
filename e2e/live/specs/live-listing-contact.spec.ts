// Live public contact over the real path: Chromium -> Web host proxy -> API -> isolated PostgreSQL.
//
// What the isolated component tests cannot prove: that a stored contact reaches a browser through the
// details route and nowhere else, that only a contact matching the accepted pattern becomes a telephone
// address, that a listing with no usable contact offers no control at all, and that an unpublished
// listing's contact stays invisible on every public path even though it is really in the database.
//
// Every expectation comes from live/live-catalog.ts, the same catalog the harness wrote into the isolated
// database. The listing API is never mocked here.
import * as path from "node:path";
import { APIRequestContext, expect, Locator, Page, test as baseTest } from "@playwright/test";
import {
  contactValuesThatMustStayOffCards,
  publishedRowsWithUnusableContact,
  publishedRowsWithUsableContact,
  publishedRowsWithoutContact,
  telUriForContact,
  unpublishedContactValues,
  unpublishedRowsWithContact,
  type LiveListingRow,
} from "../live-catalog";
import {
  absoluteLiveUrl,
  liveApiOrigin,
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

// The two widths the screens are used at: a phone and a desktop.
const WIDTHS = [390, 1440];

// ---------------------------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------------------------

const contactOf = (page: Page): Locator => page.locator(".listing-contact");
const phoneLinkOf = (page: Page): Locator => contactOf(page).locator("a.listing-phone");
const detailsShellOf = (page: Page): Locator => page.locator(".details-shell");
const detailsContentOf = (page: Page): Locator => page.locator(".details-content");
const notFoundOf = (page: Page): Locator => page.locator(".not-found");
const telLinksOf = (page: Page): Locator => page.locator("a[href^='tel:']");

// ---------------------------------------------------------------------------------------------
// Readiness, navigation, and screenshots
// ---------------------------------------------------------------------------------------------

const waitForAppReady = async (page: Page, readySelector: string): Promise<void> => {
  await page.waitForSelector(readySelector, { state: "attached", timeout: 45_000 });
  await page.locator('[data-lacuna-loading="true"]').waitFor({ state: "hidden", timeout: 45_000 });
};

const gotoLiveDetails = async (page: Page, relativeUrl: string): Promise<void> => {
  await page.goto(absoluteLiveUrl(relativeUrl), { waitUntil: "load" });
  await waitForAppReady(page, ".details-page");
};

const gotoLiveListings = async (page: Page, relativeUrl: string): Promise<void> => {
  await page.goto(absoluteLiveUrl(relativeUrl), { waitUntil: "load" });
  await waitForAppReady(page, ".listings-page");
};

// A screenshot the reviewer can open: e2e/e2e-artifacts-live/screenshots, which the suite writes and
// Git ignores. The name says which listing, which state, and which width it shows.
const screenshotPath = (name: string): string => path.join(LIVE_ARTIFACTS_DIR, "screenshots", `${name}.png`);

const horizontalOverflowOf = async (page: Page): Promise<{ scrollWidth: number; clientWidth: number }> =>
  await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));

// ---------------------------------------------------------------------------------------------
// Screen language
// ---------------------------------------------------------------------------------------------

// The live suite pins the browser locale to en-US, so a case that wants Ukrainian or Russian strings has
// to say so through the same preferences store the screen reads. Each language runs as its own test on
// its own page with exactly one init script: Playwright runs multiple addInitScript callbacks in
// undefined order, so a page must never carry two writers of the same preference key.
type ScreenLanguage = { language: "en" | "uk" | "ru"; regionalFormat: string; heading: string; callName: string };

const SCREEN_LANGUAGES: ScreenLanguage[] = [
  { language: "en", regionalFormat: "en-US", heading: "Phone", callName: "Call" },
  { language: "uk", regionalFormat: "uk-UA", heading: "Телефон", callName: "Подзвонити" },
  { language: "ru", regionalFormat: "ru-RU", heading: "Телефон", callName: "Позвонить" },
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
// Fixture state
// ---------------------------------------------------------------------------------------------

// The contact cases run on the live-only rows, so a contact case cannot pass on a Development seed row.
const liveOnlyRow = (rows: LiveListingRow[], what: string): LiveListingRow => {
  const candidates = rows.filter(row => row.id > 1000);
  if (candidates.length === 0) {
    throw new Error(`The live fixture has no live-only ${what}.`);
  }

  return candidates[0];
};

const publishedWithContact = (): LiveListingRow =>
  liveOnlyRow(publishedRowsWithUsableContact(), "published listing that carries a usable contact");

const publishedWithoutContact = (): LiveListingRow =>
  liveOnlyRow(publishedRowsWithoutContact(), "published listing without a contact");

const publishedWithUnusableContact = (): LiveListingRow =>
  liveOnlyRow(publishedRowsWithUnusableContact(), "published listing whose stored contact is unusable");

const requireFixtureShape = (): void => {
  expect(publishedRowsWithUsableContact().length, "the fixture keeps a published listing with a usable contact")
    .toBeGreaterThan(0);
  expect(publishedRowsWithoutContact().length, "the fixture keeps a published listing without a contact")
    .toBeGreaterThan(0);
  expect(publishedRowsWithUnusableContact().length, "the fixture keeps a published listing with an unusable contact")
    .toBeGreaterThan(0);
  expect(unpublishedRowsWithContact().length, "the fixture keeps an unpublished listing with a stored contact")
    .toBeGreaterThan(0);
};

type DetailsPayload = {
  id: number;
  imageUrl: string | null;
  images: Array<{ position: number; url: string }>;
  publicPhone?: string | null;
};

// The two public origins a browser can reach: the API itself, and the Web host that proxies it. A
// contract claim about the details route is only worth making on both.
const publicOrigins = (): string[] => [liveApiOrigin(), liveWebOrigin()];

const readDetailsFrom = async (
  request: APIRequestContext,
  origin: string,
  id: number,
): Promise<{ status: number; body: DetailsPayload | null }> => {
  const response = await request.get(new URL(`api/listings/${id}`, origin).toString());
  const body = response.status() === 200 ? ((await response.json()) as DetailsPayload) : null;
  return { status: response.status(), body };
};

const requireDetailsBody = (
  details: { status: number; body: DetailsPayload | null },
  origin: string,
  id: number,
): DetailsPayload => {
  if (details.status !== 200 || details.body === null) {
    throw new Error(`The details route answered ${details.status} for listing ${id} at ${origin}.`);
  }

  return details.body;
};

// ---------------------------------------------------------------------------------------------
// Case 1: a published listing that offers a contact
// ---------------------------------------------------------------------------------------------

test.describe("Live listing contact", () => {
  test.beforeAll(() => {
    requireFixtureShape();
  });

  test("the details contract carries the stored contact on both public origins", async ({ request }) => {
    const row = publishedWithContact();
    const telUri = telUriForContact(row.publicPhone);
    expect(telUri, `the fixture contact ${row.publicPhone} matches the accepted pattern`).not.toBeNull();

    // Neither the API nor the Web host rewrites it: the details route answers the number the listing
    // stores, exactly as the store keeps it.
    for (const origin of publicOrigins()) {
      const payload = requireDetailsBody(await readDetailsFrom(request, origin, row.id), origin, row.id);
      expect(payload.publicPhone, `the details contract carries the stored contact at ${origin}`)
        .toBe(row.publicPhone);
    }
  });

  for (const language of SCREEN_LANGUAGES) {
    test(`the contact is offered as a telephone address in ${language.language}`, async ({ page }) => {
      const row = publishedWithContact();
      const telUri = telUriForContact(row.publicPhone) as string;

      await useLanguage(page, language);
      await gotoLiveDetails(page, `/listings/${row.id}`);

      await expect(detailsShellOf(page), `the listing renders in ${language.language}`).toBeVisible();
      await expect(contactOf(page), `the contact block is shown for ${row.id} in ${language.language}`)
        .toBeVisible();
      await expect(contactOf(page)).toHaveAttribute("aria-labelledby", "listing-contact-heading");
      await expect(contactOf(page).getByRole("heading"), `the contact heading is localized in ${language.language}`)
        .toHaveText(language.heading);

      const link = phoneLinkOf(page);
      await expect(link, `one contact control in ${language.language}`).toHaveCount(1);
      await expect(link, `the visible text is the contact the listing wrote in ${language.language}`)
        .toHaveText(row.publicPhone as string);
      await expect(link, `the accessible name says what the control does in ${language.language}`)
        .toHaveAttribute("aria-label", `${language.callName} ${row.publicPhone}`);

      // The address is a telephone address and nothing else: the scheme, a '+', and the digits.
      const href = await link.getAttribute("href");
      await expect(link, `the address is the number's digits alone in ${language.language}`)
        .toHaveAttribute("href", telUri);
      expect(href, "the contact address matches the accepted tel pattern").toMatch(/^tel:\+[0-9]{8,15}$/);
      expect(href, "the address holds none of the separators the listing wrote").not.toContain(" ");
    });
  }

  test("the Details page offers one telephone action alongside the listing information", async ({ page }) => {
    const row = publishedWithContact();

    await gotoLiveDetails(page, `/listings/${row.id}`);

    await expect(telLinksOf(page), "the page offers one telephone action").toHaveCount(1);
    await expect(detailsContentOf(page).locator(".title-section"), "the title section is untouched")
      .toBeVisible();
    await expect(detailsContentOf(page).locator(".quick-facts"), "the quick facts are untouched")
      .toBeVisible();
    await expect(detailsContentOf(page).locator(".description-section"), "the description is untouched")
      .toBeVisible();
    await expect(page.locator(".details-header button"), "the control back to the listings screen is untouched")
      .toHaveCount(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Case 2: a published listing that offers no contact, and one whose contact is unusable
// ---------------------------------------------------------------------------------------------

test.describe("Live listing without a usable contact", () => {
  test("a published listing with no contact offers no contact control at all", async ({ page, request }) => {
    const row = publishedWithoutContact();

    for (const origin of publicOrigins()) {
      const payload = requireDetailsBody(await readDetailsFrom(request, origin, row.id), origin, row.id);
      expect(payload, `the details contract omits the phone for ${row.id} at ${origin}`)
        .not.toHaveProperty("publicPhone");
    }

    await gotoLiveDetails(page, `/listings/${row.id}`);

    await expect(detailsShellOf(page), `the listing itself is still shown for ${row.id}`).toBeVisible();
    await expect(contactOf(page), "no contact block is invented for a listing without one").toHaveCount(0);
    await expect(telLinksOf(page), "no telephone address is invented either").toHaveCount(0);
  });

  test("a published listing whose stored contact is not a usable number offers no dial link", async ({ page, request }) => {
    const row = publishedWithUnusableContact();
    expect(telUriForContact(row.publicPhone), `the fixture contact ${row.publicPhone} must not be dialable`)
      .toBeNull();

    // The contract still reports the stored text verbatim: judging it is the reader's job, and the
    // reader's answer is that no link exists.
    for (const origin of publicOrigins()) {
      const payload = requireDetailsBody(await readDetailsFrom(request, origin, row.id), origin, row.id);
      expect(payload.publicPhone, `the details route reports the unusable contact as stored at ${origin}`)
        .toBe(row.publicPhone);
    }

    await gotoLiveDetails(page, `/listings/${row.id}`);

    await expect(detailsShellOf(page), `the listing is still shown for ${row.id}`).toBeVisible();
    await expect(contactOf(page), "an unusable contact renders no contact block").toHaveCount(0);
    await expect(telLinksOf(page), "an unusable contact renders no telephone address").toHaveCount(0);

    // Nothing the store happens to hold became an href of its own.
    const hrefs = await page.locator("a[href]").evaluateAll(
      elements => elements.map(element => element.getAttribute("href") ?? ""),
    );
    expect(hrefs.filter(href => href.startsWith("tel:")), "the page offers no telephone address").toHaveLength(0);
    expect(hrefs.join("\n"), "the stored contact text was not placed into a link").not.toContain(row.publicPhone as string);
  });
});

// ---------------------------------------------------------------------------------------------
// Case 3: a contact that belongs to an unpublished listing stays private
// ---------------------------------------------------------------------------------------------

test.describe("Live unpublished listing contact", () => {
  test("an unpublished listing's stored contact reaches no public route and no rendered page", async ({ page, request }) => {
    const privateRows = unpublishedRowsWithContact();
    const privateContacts = unpublishedContactValues();
    expect(privateContacts.length, "the fixture keeps unpublished rows that do carry a contact")
      .toBeGreaterThan(0);

    for (const row of privateRows) {
      // Direct API and Web proxy: the record is not found at all, so its contact is not answered either.
      for (const origin of publicOrigins()) {
        const response = await request.get(new URL(`api/listings/${row.id}`, origin).toString());
        expect(response.status(), `the details route answers 404 for unpublished ${row.id} at ${origin}`)
          .toBe(404);
      }
    }

    const catalogResponses = [
      "/api/listings",
      "/api/listings/page?page=1&pageSize=24",
    ];
    const payloads: string[] = [];
    for (const route of catalogResponses) {
      for (const origin of publicOrigins()) {
        const response = await request.get(new URL(route, origin).toString());
        expect(response.status(), `${route} answers at ${origin}`).toBe(200);
        const payload = JSON.stringify(await response.json());
        payloads.push(payload);

        expect(payload, `a catalog response carries no contact field: ${route} at ${origin}`)
          .not.toContain("publicPhone");
      }
    }

    // No stored contact - published or unpublished - may appear in a card payload.
    for (const contact of contactValuesThatMustStayOffCards()) {
      for (const payload of payloads) {
        expect(payload, `a listing contact leaked into a catalog response: ${contact}`).not.toContain(contact);
      }
    }

    // The same through the browser: the catalog renders no contact, and a direct details link for an
    // unpublished id renders the not-found state rather than a contact.
    await gotoLiveListings(page, "/listings");
    const renderedText = await page.locator(".listings-page").innerText();
    for (const contact of privateContacts) {
      expect(renderedText, `an unpublished listing's contact reached the rendered catalog: ${contact}`)
        .not.toContain(contact);
    }

    for (const row of privateRows) {
      await gotoLiveDetails(page, `/listings/${row.id}`);
      await expect(notFoundOf(page), `unpublished ${row.id} is not found`).toBeVisible();
      await expect(detailsShellOf(page)).toHaveCount(0);
      await expect(contactOf(page), "no contact is rendered for an unpublished id").toHaveCount(0);
      await expect(telLinksOf(page), "no telephone address is rendered for an unpublished id").toHaveCount(0);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Case 4: the two widths the screens are used at, every contact state, with screenshots
// ---------------------------------------------------------------------------------------------

test.describe("Live listing contact at 390 and 1440 CSS pixels", () => {
  for (const width of WIDTHS) {
    const height = width === 1440 ? 900 : 844;

    test(`every contact state and the layout hold at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height });

      // State 1: a published listing with a usable contact.
      const row = publishedWithContact();
      const telUri = telUriForContact(row.publicPhone) as string;
      await gotoLiveDetails(page, `/listings/${row.id}`);

      const contactBox = await contactOf(page).boundingBox();
      const contentBox = await detailsContentOf(page).boundingBox();
      const linkBox = await phoneLinkOf(page).boundingBox();
      expect(contactBox, `the contact block has a box at ${width}px`).not.toBeNull();
      expect(contentBox, "the details content has a box").not.toBeNull();
      expect(linkBox, `the contact control has a box at ${width}px`).not.toBeNull();

      // Inside the content column, not beside it or past it.
      expect(linkBox!.x >= contentBox!.x - 1, `the contact control stays inside the content at ${width}px`)
        .toBe(true);
      expect(linkBox!.x + linkBox!.width <= contentBox!.x + contentBox!.width + 1,
        `the contact control is not cut off at ${width}px`).toBe(true);
      expect(linkBox!.height, `the contact control is a reachable target at ${width}px`)
        .toBeGreaterThanOrEqual(40);

      await expect(phoneLinkOf(page), `the contact is visible at ${width}px`).toBeVisible();
      await expect(phoneLinkOf(page), `the contact offers its telephone address at ${width}px`)
        .toHaveAttribute("href", telUri);
      await expect(contactOf(page).getByRole("heading"), `the contact heading is rendered at ${width}px`)
        .toBeVisible();

      // The page may not be pushed sideways by the contact that is present right now.
      const withContact = await horizontalOverflowOf(page);
      expect(withContact.scrollWidth, `no horizontal overflow at ${width}px with the contact present`)
        .toBeLessThanOrEqual(withContact.clientWidth + 1);

      // Evidence for the reviewer: the contact block itself, and the whole screen beside it.
      await contactOf(page).screenshot({ path: screenshotPath(`contact-${row.id}-${width}px`) });
      await page.screenshot({ path: screenshotPath(`details-${row.id}-${width}px`), fullPage: true });

      // State 2: a published listing with no contact keeps the same layout with one block less.
      const emptyRow = publishedWithoutContact();
      await gotoLiveDetails(page, `/listings/${emptyRow.id}`);
      await expect(detailsShellOf(page), `the listing still renders at ${width}px`).toBeVisible();
      await expect(contactOf(page), "no contact block appears at any width").toHaveCount(0);
      await expect(telLinksOf(page), "no telephone address appears at any width").toHaveCount(0);
      const withoutContact = await horizontalOverflowOf(page);
      expect(withoutContact.scrollWidth, `no horizontal overflow at ${width}px without a contact`)
        .toBeLessThanOrEqual(withoutContact.clientWidth + 1);

      // State 2b: the same listing shape when the stored contact is unusable.
      const unusableRow = publishedWithUnusableContact();
      await gotoLiveDetails(page, `/listings/${unusableRow.id}`);
      await expect(detailsShellOf(page), `the listing with the unusable contact still renders at ${width}px`)
        .toBeVisible();
      await expect(contactOf(page), "an unusable contact renders no block at any width").toHaveCount(0);
      await expect(telLinksOf(page), "an unusable contact renders no address at any width").toHaveCount(0);

      // State 3: an unpublished listing with a stored contact - the not-found state, at the same width.
      const privateRow = unpublishedRowsWithContact()[0];
      await gotoLiveDetails(page, `/listings/${privateRow.id}`);
      await expect(notFoundOf(page), `unpublished ${privateRow.id} is not found at ${width}px`).toBeVisible();
      await expect(detailsShellOf(page)).toHaveCount(0);
      await expect(contactOf(page), "no contact is rendered for an unpublished id at any width").toHaveCount(0);
      await expect(telLinksOf(page), "no telephone address is rendered for an unpublished id at any width")
        .toHaveCount(0);
      const notFound = await horizontalOverflowOf(page);
      expect(notFound.scrollWidth, `no horizontal overflow at ${width}px on the not-found state`)
        .toBeLessThanOrEqual(notFound.clientWidth + 1);
    });
  }
});

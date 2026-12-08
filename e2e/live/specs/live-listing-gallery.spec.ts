// Live photo gallery over the real path: Chromium -> Web host proxy -> API -> isolated PostgreSQL.
// These are the cases the isolated component tests cannot prove: that the ordered photo rows the
// store keeps reach a browser in the listing's own order, that a card and the top of the same
// listing's details screen show the same cover, that the older single reference still serves a
// listing that has no ordered photos, that a listing with no picture at all is a usable state rather
// than a hole, that a photo the browser could not fetch does not take the navigation with it, and
// that the photos of an unpublished listing never reach a public response.
//
// Every expectation comes from live/live-catalog.ts, the same catalog the harness wrote into the
// isolated database and verified through the Web proxy before this file was allowed to run. The
// listing API is never mocked here; only a photo request is ever blocked, and only to reach a failed
// image.
import { APIRequestContext, expect, Locator, Page, test as baseTest } from "@playwright/test";
import {
  byIdOrder,
  coverOf,
  orderedPhotosOf,
  pageSlice,
  publishedRows,
  publishedRowsWithNoPicture,
  publishedRowsWithOnlyASingleton,
  publishedRowsWithOrderedPhotos,
  unpublishedPhotoUrls,
  unpublishedRows,
  type LiveListingRow,
} from "../live-catalog";
import {
  absoluteLiveUrl,
  liveWebOrigin,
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

// Three real widths: a phone, a small tablet, and the desktop grid.
const WIDTHS = [390, 768, 1440];

// ---------------------------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------------------------

const galleryOf = (page: Page): Locator => page.locator(".details-media .listing-gallery");
const mainPhotoOf = (page: Page): Locator => galleryOf(page).locator("img.gallery-photo");
const positionOf = (page: Page): Locator => galleryOf(page).locator("p.gallery-position");
const thumbsOf = (page: Page): Locator => galleryOf(page).locator("button.gallery-thumb");
const thumbImagesOf = (page: Page): Locator => thumbsOf(page).locator("img");
const previousOf = (page: Page): Locator => galleryOf(page).locator("button.gallery-control--previous");
const nextOf = (page: Page): Locator => galleryOf(page).locator("button.gallery-control--next");
const fallbackOf = (page: Page): Locator => galleryOf(page).locator("div.gallery-fallback");
const cardOf = (page: Page, id: number): Locator => page.locator(`#listing-card-${id}`);
const detailsShellOf = (page: Page): Locator => page.locator(".details-shell");
const notFoundOf = (page: Page): Locator => page.locator(".not-found");

// ---------------------------------------------------------------------------------------------
// Readiness and derived fixture state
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

// The references the thumbnail strip shows, in the order the strip shows them.
const thumbSrcs = async (page: Page): Promise<(string | null)[]> =>
  thumbImagesOf(page).evaluateAll(elements => elements.map(element => element.getAttribute("src")));

const attributesOf = async (locator: Locator, name: string): Promise<(string | null)[]> =>
  locator.evaluateAll((elements, attributeName) => elements.map(element => element.getAttribute(attributeName)), name);

// Which thumbnail keyboard focus is on right now, or -1 when focus is not on the strip at all.
const activeThumbIndex = async (page: Page): Promise<number> =>
  page.evaluate(() => {
    const thumbs = [...document.querySelectorAll<HTMLElement>(".details-media .gallery-thumb")];
    return thumbs.indexOf(document.activeElement as HTMLElement);
  });

// An <img> that finished decoding. A blocked request leaves complete=true with a zero intrinsic size,
// so this separates "the browser fetched it" from "the element exists".
const decodedImageCount = async (page: Page, selector: string): Promise<number> =>
  page.evaluate((sel: string) => {
    const images = [...document.querySelectorAll<HTMLImageElement>(sel)];
    return images.filter(img => img.complete && img.naturalWidth > 0 && img.naturalHeight > 0).length;
  }, selector);

const pollDecodedImages = (page: Page, selector: string) => async () => await decodedImageCount(page, selector);

// The vehicle identity the gallery puts into every image alternative, exactly as the gallery builds it.
const labelOf = (row: LiveListingRow): string =>
  row.trimOrVariant === null ? `${row.make} ${row.model}` : `${row.make} ${row.model} ${row.trimOrVariant}`;

// The alt text the gallery builds for one photo of one listing, in the language the browser is set to
// (en-US, the same pin the other suites use). The total defaults to the ordered photos the fixture keeps
// for the row; a listing that is served by the older single reference has no ordered photo rows at all,
// so its caller states the one photo it has.
const altFor = (
  row: LiveListingRow,
  position: number,
  unavailable = false,
  total = orderedPhotosOf(row.id).length,
): string => {
  const label = labelOf(row);
  return unavailable
    ? `${label}, photo ${position} of ${total} (unavailable)`
    : `${label}, photo ${position} of ${total}`;
};

// The selection state the strip must report: one thumbnail says it is the current photo and every other
// thumbnail says it is not. The component states both, so a render never leaves the strip without an
// answer to "which photo is this?".
const selectionOf = (selectedIndex: number, count: number): string[] =>
  Array.from({ length: count }, (_, index) => (index === selectedIndex ? "true" : "false"));

// The roving tabindex of the same strip: the current photo is the only stop Tab can reach.
const tabStopsOf = (selectedIndex: number, count: number): string[] =>
  Array.from({ length: count }, (_, index) => (index === selectedIndex ? "0" : "-1"));

// A published listing that carries several ordered photos, so the order the store keeps is visible
// rather than implied by a single picture.
const multiPhotoListing = (): LiveListingRow => {
  const candidates = publishedRowsWithOrderedPhotos().filter(row => orderedPhotosOf(row.id).length > 1);
  if (candidates.length === 0) {
    throw new Error("The live fixture has no published listing with more than one ordered photo.");
  }

  return candidates[0];
};

// The card cases look for one card on the catalog's first page, so the row they name has to be there.
// Saying it out loud turns a fixture change into a clear message instead of a missing locator.
const expectOnFirstCatalogPage = (row: LiveListingRow, what: string): void => {
  const firstPageIds = pageSlice(byIdOrder(publishedRows()), 1).map(cardRow => cardRow.id);
  if (!firstPageIds.includes(row.id)) {
    throw new Error(
      `The ${what} is listing ${row.id}, which is not on the first catalog page (${firstPageIds.join(", ")}). ` +
      "The card cases would be looking for a card the screen never renders.",
    );
  }
};

type DetailsPayload = {
  id: number;
  imageUrl: string | null;
  images: Array<{ position: number; url: string }>;
};

const readDetailsThroughTheWebProxy = async (
  request: APIRequestContext,
  id: number,
): Promise<{ status: number; body: DetailsPayload | null }> => {
  const response = await request.get(absoluteLiveUrl(`/api/listings/${id}`));
  const body = response.status() === 200 ? await response.json() : null;
  return { status: response.status(), body };
};

// ---------------------------------------------------------------------------------------------
// Case 1: the ordered photos of a published listing, in the listing's own order
// ---------------------------------------------------------------------------------------------

test.describe("Live listing photo order", () => {
  test("the details gallery shows one published listing's photos in its own order", async ({ page, request }) => {
    const row = multiPhotoListing();
    const photos = orderedPhotosOf(row.id);

    await gotoLiveDetails(page, `/listings/${row.id}`);

    await expect(galleryOf(page), `listing ${row.id} renders its own gallery`).toBeVisible();
    await expect(mainPhotoOf(page), "the first photo is the listing's cover")
      .toHaveAttribute("src", photos[0].url);
    await expect(mainPhotoOf(page), "the main photo names what it shows")
      .toHaveAttribute("alt", altFor(row, 1));
    await expect(positionOf(page), "the position is announced as state")
      .toHaveText(`Photo 1 of ${photos.length}`);
    await expect(positionOf(page)).toHaveAttribute("aria-live", "polite");

    await expect(thumbsOf(page), `${photos.length} thumbnails`).toHaveCount(photos.length);
    await expect.poll(() => thumbSrcs(page), { message: "the thumbnails follow the listing's own photo order" })
      .toEqual(photos.map(photo => photo.url));

    // The same references through the Web host and the API, in the order the store keeps them.
    const details = await readDetailsThroughTheWebProxy(request, row.id);
    expect(details.status, `the Web proxy answers the details route for ${row.id}`).toBe(200);
    const payload = details.body;
    if (payload === null) throw new Error(`The details payload for ${row.id} was empty.`);
    expect(payload.images.map(image => image.position), "the API reports the positions in order")
      .toEqual(photos.map(photo => photo.position));
    expect(payload.images.map(image => image.url), "the API reports the same references the browser shows")
      .toEqual(photos.map(photo => photo.url));
    expect(payload.imageUrl, "the cover the card field reports is the first ordered photo")
      .toBe(photos[0].url);

    // The gallery is labelled as a group of photos, not as a loose pile of images.
    await expect(galleryOf(page)).toHaveAttribute("role", "group");
    await expect(galleryOf(page)).toHaveAttribute("aria-roledescription", "photo gallery");
    await expect(page.locator(".details-media .gallery-thumbs")).toHaveAttribute("aria-label", "Listing photo thumbnails");
  });

  test("the catalog card of that listing shows the same cover the gallery starts on", async ({ page }) => {
    const row = multiPhotoListing();
    expectOnFirstCatalogPage(row, "multi-photo listing");

    await gotoLiveListings(page, "/listings");

    await expect(cardOf(page, row.id)).toBeVisible();
    const cardImage = cardOf(page, row.id).locator(".card-image img");
    await expect(cardImage, `the card of ${row.id} shows the listing's cover`).toHaveCount(1);
    await expect(cardImage).toHaveAttribute("src", coverOf(row) as string);
    await expect(cardImage).toHaveAttribute("alt", `${row.make} ${row.model}`);
    await expect.poll(pollDecodedImages(page, `#listing-card-${row.id} .card-image img`),
      `the cover of ${row.id} really decoded`).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Case 2: selection through the thumbnails, the controls, and the keyboard
// ---------------------------------------------------------------------------------------------

test.describe("Live gallery selection", () => {
  test("a thumbnail, a control, and the keyboard all move the same selection and report it", async ({ page }) => {
    const row = multiPhotoListing();
    const photos = orderedPhotosOf(row.id);

    await gotoLiveDetails(page, `/listings/${row.id}`);

    // Selection is stated from the first render: the strip already answers which photo is the current
    // one, and the roving tabindex leaves exactly that thumbnail reachable.
    await expect(thumbsOf(page), `${photos.length} thumbnails`).toHaveCount(photos.length);
    await expect.poll(() => attributesOf(thumbsOf(page), "aria-current"),
      { message: "the first photo is reported as the current one before anything is clicked" })
      .toEqual(selectionOf(0, photos.length));
    await expect.poll(() => attributesOf(thumbsOf(page), "tabindex"),
      { message: "only the current photo is a tab stop" })
      .toEqual(tabStopsOf(0, photos.length));

    // Thumbnail.
    await thumbsOf(page).nth(1).click();
    await expect(mainPhotoOf(page)).toHaveAttribute("src", photos[1].url);
    await expect(mainPhotoOf(page)).toHaveAttribute("alt", altFor(row, 2));
    await expect(positionOf(page)).toHaveText(`Photo 2 of ${photos.length}`);
    await expect(thumbsOf(page).nth(1), "the chosen thumbnail says it is the current photo")
      .toHaveAttribute("aria-current", "true");
    await expect.poll(() => attributesOf(thumbsOf(page), "aria-current"),
      { message: "exactly one thumbnail reports the selection, and the others say they are not it" })
      .toEqual(selectionOf(1, photos.length));
    await expect.poll(() => attributesOf(thumbsOf(page), "tabindex"),
      { message: "the tab stop moved with the selection" })
      .toEqual(tabStopsOf(1, photos.length));
    await expect(thumbsOf(page).nth(1)).toHaveClass(/is-selected/);
    await expect(thumbsOf(page).nth(1)).toHaveAttribute("aria-label", `Show photo 2 of ${photos.length}`);
    await expect.poll(pollDecodedImages(page, ".details-media img.gallery-photo"),
      "the selected photo decoded").toBe(1);

    // Control.
    await nextOf(page).click();
    await expect(mainPhotoOf(page)).toHaveAttribute("src", photos[2].url);
    await expect(positionOf(page)).toHaveText(`Photo 3 of ${photos.length}`);
    await expect(nextOf(page), "the last photo offers no further step").toBeDisabled();
    await expect(previousOf(page)).not.toBeDisabled();
    await expect.poll(() => attributesOf(thumbsOf(page), "aria-current"),
      { message: "the control moved the same selection the strip reports" })
      .toEqual(selectionOf(2, photos.length));

    // Keyboard, from the thumbnail the roving tabindex leaves reachable.
    await expect.poll(() => attributesOf(thumbsOf(page), "tabindex"),
      { message: "Tab reaches exactly the selected photo" })
      .toEqual(tabStopsOf(photos.length - 1, photos.length));

    await thumbsOf(page).nth(photos.length - 1).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(mainPhotoOf(page)).toHaveAttribute("src", photos[1].url);
    await expect(positionOf(page)).toHaveText(`Photo 2 of ${photos.length}`);
    await expect.poll(() => activeThumbIndex(page),
      { message: "keyboard focus followed the photo the keyboard selected" })
      .toBe(1);
    await expect.poll(() => attributesOf(thumbsOf(page), "aria-current"),
      { message: "the keyboard moved the same selection" })
      .toEqual(selectionOf(1, photos.length));
    await expect(thumbsOf(page).nth(1), "the thumbnail the keyboard selected stayed visible in the strip")
      .toBeInViewport();

    await page.keyboard.press("Home");
    await expect(mainPhotoOf(page)).toHaveAttribute("src", photos[0].url);
    await expect(positionOf(page)).toHaveText(`Photo 1 of ${photos.length}`);
    await expect(previousOf(page)).toBeDisabled();
    await expect.poll(() => activeThumbIndex(page),
      { message: "Home moved the focus to the first thumbnail" })
      .toBe(0);
    await expect.poll(() => attributesOf(thumbsOf(page), "tabindex"),
      { message: "the tab stop followed Home" })
      .toEqual(tabStopsOf(0, photos.length));

    await page.keyboard.press("End");
    await expect(mainPhotoOf(page)).toHaveAttribute("src", photos[photos.length - 1].url);
    await expect.poll(() => activeThumbIndex(page),
      { message: "End moved the focus to the last thumbnail" })
      .toBe(photos.length - 1);
    await expect.poll(() => attributesOf(thumbsOf(page), "aria-current"),
      { message: "End moved the selection to the last photo" })
      .toEqual(selectionOf(photos.length - 1, photos.length));
    await expect(thumbsOf(page).nth(photos.length - 1),
      "the strip scrolled so the focused thumbnail is still visible").toBeInViewport();

    // A modified key belongs to the browser, not to the strip: it must leave the photo alone.
    await page.keyboard.press("Control+Home");
    await expect(mainPhotoOf(page)).toHaveAttribute("src", photos[photos.length - 1].url);
    await expect.poll(() => activeThumbIndex(page),
      { message: "the focus stayed on the thumbnail the visitor was on" })
      .toBe(photos.length - 1);

    // A visible focus ring on the control the keyboard just used, not only a colour change.
    const focusRing = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      if (active === null) return null;
      const style = getComputedStyle(active);
      return { outlineWidth: style.outlineWidth, outlineStyle: style.outlineStyle };
    });
    expect(focusRing, "the selected thumbnail shows a focus outline").not.toBeNull();
    expect(focusRing?.outlineStyle, "the focus outline is drawn").not.toBe("none");
    expect(parseFloat(focusRing?.outlineWidth ?? "0"), "the focus outline is visible").toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------------------------
// Case 3: both fallback shapes
// ---------------------------------------------------------------------------------------------

test.describe("Live gallery fallbacks", () => {
  test("a published listing with no photo at all shows a labelled empty state and no navigation", async ({ page }) => {
    const rows = publishedRowsWithNoPicture();
    expect(rows.length, "the fixture keeps at least one published listing without any picture")
      .toBeGreaterThan(0);
    const row = rows[0];
    expectOnFirstCatalogPage(row, "no-picture listing");

    await gotoLiveDetails(page, `/listings/${row.id}`);

    await expect(detailsShellOf(page)).toBeVisible();
    await expect(mainPhotoOf(page), "no photo element is invented for a listing without one").toHaveCount(0);
    await expect(fallbackOf(page), "the empty state is a labelled image slot").toBeVisible();
    await expect(fallbackOf(page)).toHaveAttribute("role", "img");
    await expect(fallbackOf(page)).toHaveAttribute("aria-label", "No photos for this listing");
    await expect(thumbsOf(page), "nothing is offered to navigate").toHaveCount(0);
    await expect(page.locator(".details-media .gallery-control"), "no dead-end control is offered").toHaveCount(0);

    // The same row in the catalog keeps its card placeholder.
    await gotoLiveListings(page, "/listings");
    await expect(cardOf(page, row.id).locator(".card-image img")).toHaveCount(0);
    await expect(cardOf(page, row.id).locator(".card-image .image-placeholder")).toBeVisible();
  });

  test("a published listing that only carries the older single reference shows exactly that photo", async ({ page }) => {
    const rows = publishedRowsWithOnlyASingleton();
    expect(rows.length, "the fixture keeps at least one published listing with only the older reference")
      .toBeGreaterThan(0);
    const row = rows[0];

    await gotoLiveDetails(page, `/listings/${row.id}`);

    await expect(mainPhotoOf(page), "the older reference still serves the listing")
      .toHaveAttribute("src", row.imageUrl as string);
    await expect(mainPhotoOf(page), "the alternative names the whole listing, trim included")
      .toHaveAttribute("alt", altFor(row, 1, false, 1));
    await expect(positionOf(page)).toHaveText("Photo 1 of 1");
    await expect(thumbsOf(page), "one photo is not a strip to navigate").toHaveCount(0);
    await expect.poll(pollDecodedImages(page, ".details-media img.gallery-photo"),
      "the older reference really decoded").toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Case 4: a photo the browser cannot fetch
// ---------------------------------------------------------------------------------------------

test.describe("Live gallery with a failed photo", () => {
  test("a photo whose request failed keeps its label and keeps every other photo reachable", async ({ page }) => {
    const row = multiPhotoListing();
    const photos = orderedPhotosOf(row.id);
    const failing = photos[1];

    // Only this one picture is blocked. The listing routes stay untouched: this case is about a failed
    // image, not about a manufactured listing.
    await page.route(absoluteLiveUrl(failing.url), route => route.abort());

    await gotoLiveDetails(page, `/listings/${row.id}`);

    await thumbsOf(page).nth(1).click();
    await expect(mainPhotoOf(page), "the failed picture is not shown as a broken image").toHaveCount(0);
    await expect(fallbackOf(page)).toBeVisible();
    await expect(fallbackOf(page)).toHaveAttribute("role", "img");
    await expect(fallbackOf(page)).toHaveAttribute("aria-label", altFor(row, 2, true));
    await expect(positionOf(page), "the position still says which photo this is")
      .toHaveText(`Photo 2 of ${photos.length}`);

    // Navigation is still there and still works, so one broken reference does not end the gallery.
    await expect(thumbsOf(page)).toHaveCount(photos.length);
    await expect(nextOf(page)).not.toBeDisabled();
    await nextOf(page).click();
    await expect(mainPhotoOf(page)).toHaveAttribute("src", photos[2].url);
    await expect(positionOf(page)).toHaveText(`Photo 3 of ${photos.length}`);
    await expect.poll(pollDecodedImages(page, ".details-media img.gallery-photo"),
      "the photo that was not blocked decoded").toBe(1);

    await previousOf(page).click();
    await expect(fallbackOf(page), "stepping back lands on the same labelled fallback")
      .toHaveAttribute("aria-label", altFor(row, 2, true));
  });
});

// ---------------------------------------------------------------------------------------------
// Case 5: an unpublished listing's photos stay private
// ---------------------------------------------------------------------------------------------

test.describe("Live unpublished photos", () => {
  test("the photos of an unpublished listing never reach a public route or a rendered card", async ({ page, request }) => {
    const privateRows = unpublishedRows();
    const privatePhotos = unpublishedPhotoUrls();
    expect(privatePhotos.length, "the fixture keeps unpublished rows that do carry photos")
      .toBeGreaterThan(0);

    for (const row of privateRows) {
      const response = await request.get(absoluteLiveUrl(`/api/listings/${row.id}`));
      expect(response.status(), `the details route answers 404 for unpublished ${row.id}`).toBe(404);
    }

    const cards = await request.get(absoluteLiveUrl("/api/listings"));
    const cardPayload = JSON.stringify(await cards.json());
    const paged = await request.get(absoluteLiveUrl("/api/listings/page?page=1&pageSize=24"));
    const pagedPayload = JSON.stringify(await paged.json());
    for (const photoUrl of privatePhotos) {
      expect(cardPayload, `a private photo reference leaked into /api/listings: ${photoUrl}`).not.toContain(photoUrl);
      expect(pagedPayload, `a private photo reference leaked into /api/listings/page: ${photoUrl}`).not.toContain(photoUrl);
    }

    // The same through the browser: the catalog renders no such picture, and a direct details link for
    // an unpublished id renders the not-found state rather than a gallery.
    await gotoLiveListings(page, "/listings");
    const renderedSrcs = await page.evaluate(() =>
      [...document.querySelectorAll(".listings-content img")].map(img => img.getAttribute("src") ?? ""));
    for (const photoUrl of privatePhotos) {
      expect(renderedSrcs, `a private photo reference was rendered: ${photoUrl}`).not.toContain(photoUrl);
    }

    const unpublishedWithPhotos = privateRows.find(row => orderedPhotosOf(row.id).length > 0);
    if (unpublishedWithPhotos === undefined) {
      throw new Error("The live fixture has no unpublished row with a photo, so the visibility case proves nothing.");
    }

    await gotoLiveDetails(page, `/listings/${unpublishedWithPhotos.id}`);
    await expect(notFoundOf(page), `unpublished ${unpublishedWithPhotos.id} is not found`).toBeVisible();
    await expect(detailsShellOf(page)).toHaveCount(0);
    await expect(galleryOf(page), "no gallery is rendered for an unpublished id").toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Case 6: the three states at the three widths the screens are used at
// ---------------------------------------------------------------------------------------------

test.describe("Live gallery at 390, 768, and 1440 CSS pixels", () => {
  for (const width of WIDTHS) {
    test(`the populated, selected, and fallback states are usable at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      const row = multiPhotoListing();
      const photos = orderedPhotosOf(row.id);

      await gotoLiveDetails(page, `/listings/${row.id}`);

      // Populated: a stage with a decoded photo and a thumbnail strip that holds every photo.
      const stage = galleryOf(page).locator(".gallery-stage");
      const stageBox = await stage.boundingBox();
      expect(stageBox, `the stage has a box at ${width}px`).not.toBeNull();
      expect(stageBox!.width, `the stage has width at ${width}px`).toBeGreaterThan(100);
      expect(stageBox!.height, `the stage has height at ${width}px`).toBeGreaterThan(80);
      await expect(mainPhotoOf(page), `the first photo is shown at ${width}px`).toBeVisible();
      await expect.poll(pollDecodedImages(page, ".details-media img.gallery-photo"),
        `the first photo decoded at ${width}px`).toBe(1);
      await expect(thumbsOf(page), `all ${photos.length} thumbnails are shown at ${width}px`)
        .toHaveCount(photos.length);
      for (const thumbnail of await thumbsOf(page).all()) {
        await expect(thumbnail, `a thumbnail is visible at ${width}px`).toBeVisible();
      }

      // Selected: the strip scrolls the chosen photo into view and the stage shows it.
      await thumbsOf(page).nth(photos.length - 1).click();
      await expect(mainPhotoOf(page), `the chosen photo is on the stage at ${width}px`)
        .toHaveAttribute("src", photos[photos.length - 1].url);
      const selected = thumbsOf(page).nth(photos.length - 1);
      await expect(selected, `the chosen thumbnail is in view at ${width}px`).toBeInViewport();
      await expect(selected).toHaveClass(/is-selected/);
      const selectedBox = await selected.boundingBox();
      const galleryBox = await galleryOf(page).boundingBox();
      expect(selectedBox, "the chosen thumbnail has a box").not.toBeNull();
      expect(galleryBox, "the gallery has a box").not.toBeNull();
      expect(selectedBox!.x >= galleryBox!.x - 1, `the chosen thumbnail stays inside the gallery at ${width}px`)
        .toBe(true);
      expect(selectedBox!.x + selectedBox!.width <= galleryBox!.x + galleryBox!.width + 1,
        `the chosen thumbnail is not cut off at ${width}px`).toBe(true);

      // Nothing at this width may push the page sideways.
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(overflow.scrollWidth, `the page has no horizontal overflow at ${width}px`)
        .toBeLessThanOrEqual(overflow.clientWidth + 1);

      // Fallback: the listing with no photo keeps its labelled slot at the same width.
      const emptyRow = publishedRowsWithNoPicture()[0];
      await gotoLiveDetails(page, `/listings/${emptyRow.id}`);
      const fallbackBox = await fallbackOf(page).boundingBox();
      expect(fallbackBox, `the empty state has a box at ${width}px`).not.toBeNull();
      expect(fallbackBox!.width, `the empty state keeps the photo width at ${width}px`)
        .toBeGreaterThan(100);
      expect(fallbackBox!.height, `the empty state keeps the photo height at ${width}px`)
        .toBeGreaterThan(80);
      await expect(fallbackOf(page), `the empty state is labelled at ${width}px`)
        .toHaveAttribute("aria-label", "No photos for this listing");
    });
  }
});

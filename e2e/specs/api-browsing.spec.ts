import { test, expect } from "@playwright/test";
import { absoluteUrl, gotoApp, spaNavigate } from "../helpers/app";

// Deliberately different from all Development seed records: these assertions
// fail if the browser silently falls back to its old local seed data.
const listing = {
  id: 101, make: "API Motors", model: "Live vehicle", trimOrVariant: null,
  year: 2024, price: 12345, originalCurrencyCode: "EUR", mileage: 7654,
  fuelType: "Hybrid", transmission: "Manual", location: "API location",
  imageUrl: null, isNew: false,
};

const paged = (items: unknown[], page = 1, pageSize = 8, totalCount = items.length, totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / pageSize)) => ({
  items,
  page,
  pageSize,
  totalCount,
  totalPages,
});

for (const path of ["/", "/listings"]) {
  test(`${path} renders the API payload and opens its real ID`, async ({ page }) => {
    if (path === "/") {
      // Home reads the same paged route Listings uses: it asks for one window instead of the whole
      // catalog, so its mock answers the paged envelope.
      await page.route("**/api/listings/page*", route => route.fulfill({ json: paged([listing]) }));
    } else {
      await page.route("**/api/listings/makes", route => route.fulfill({ json: ["API Motors"] }));
      await page.route("**/api/listings/locations", route => route.fulfill({ json: [listing.location] }));
      await page.route("**/api/listings/page*", route => route.fulfill({ json: paged([listing]) }));
    }

    await page.route("**/api/listings/101", route => route.fulfill({ json: listing }));
    await gotoApp(page, path, ".listing-card");
    await expect(page.locator(".listing-card")).toHaveCount(1);
    await expect(page.locator(".make-label")).toHaveText("API Motors");
    await expect(page.locator(".price")).toContainText("EUR");
    await expect(page.locator(".badge-new")).toHaveCount(0);
    await page.locator(".listing-card").click();
    await expect(page).toHaveURL(/\/listings\/101$/);
    await expect(page.locator(".details-shell .model-heading")).toHaveText("Live vehicle");
    await expect(page.locator(".quick-facts")).toContainText("Hybrid");
    await expect(page.locator(".quick-facts")).toContainText("Manual");
    // The payload carries neither ordered photos nor an older singleton reference, so the details
    // screen shows its labelled no-photo fallback instead of a broken image.
    await expect(page.locator(".details-media .listing-gallery .gallery-fallback")).toBeVisible();
    await expect(page.locator(".details-media .listing-gallery .gallery-fallback"))
      .toHaveAttribute("aria-label", "No photos for this listing");
  });

  test(`${path} distinguishes loading from an empty API result`, async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    if (path === "/") {
      await page.route("**/api/listings/page*", async route => {
        await gate;
        await route.fulfill({ json: paged([]) });
      });
    } else {
      await page.route("**/api/listings/makes", route => route.fulfill({ json: [] }));
      await page.route("**/api/listings/locations", route => route.fulfill({ json: [] }));
      await page.route("**/api/listings/page*", async route => {
        await gate;
        await route.fulfill({ json: paged([]) });
      });
    }

    try {
      await page.goto(absoluteUrl(path));
      await expect(page.locator(".skeleton-card")).toHaveCount(4);
      await expect(page.locator('[data-lacuna-loading="true"]')).toHaveCount(1);
      await expect(page.locator(".browsing-feedback")).toHaveCount(0);
      release();
      await expect(page.locator(".browsing-feedback")).toContainText(/no results/i);
      await expect(page.locator(".listing-card, .skeleton-card")).toHaveCount(0);
    } finally {
      release();
    }
  });

  test(`${path} retries a failed API request without seed fallback`, async ({ page }) => {
    let attempts = 0;
    if (path === "/") {
      await page.route("**/api/listings/page*", route => {
        attempts++;
        return route.fulfill(attempts === 1 ? { status: 503, json: {} } : { json: paged([listing]) });
      });
    } else {
      await page.route("**/api/listings/makes", route => route.fulfill({ json: ["API Motors"] }));
      await page.route("**/api/listings/locations", route => route.fulfill({ json: [listing.location] }));
      await page.route("**/api/listings/page*", route => {
        attempts++;
        return route.fulfill(attempts === 1 ? { status: 503, json: {} } : { json: paged([listing]) });
      });
    }

    await page.goto(absoluteUrl(path));
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.locator(".listing-card")).toHaveCount(0);
    await page.getByRole("button", { name: /try again/i }).click();
    await expect(page.locator(".make-label")).toHaveText("API Motors");
    expect(attempts).toBe(2);
  });

  test(`${path} treats a malformed API payload as an error`, async ({ page }) => {
    if (path === "/") {
      await page.route("**/api/listings/page*", route => route.fulfill({ json: null }));
    } else {
      await page.route("**/api/listings/makes", route => route.fulfill({ json: ["API Motors"] }));
      await page.route("**/api/listings/locations", route => route.fulfill({ json: [listing.location] }));
      await page.route("**/api/listings/page*", route => route.fulfill({ json: null }));
    }

    await page.goto(absoluteUrl(path));
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.locator(".listing-card")).toHaveCount(0);
  });
}

test("details 404 is distinct from an API error", async ({ page }) => {
  await page.route("**/api/listings/101", route => route.fulfill({ status: 404 }));
  await page.goto(absoluteUrl("/listings/101"));
  await expect(page.locator(".not-found")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".details-shell")).toHaveCount(0);
});

test("details retries a failed request and clears its error", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/listings/101", route => {
    attempts++;
    return route.fulfill(attempts === 1 ? { status: 502, json: {} } : { json: listing });
  });
  await page.goto(absoluteUrl("/listings/101"));
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator(".not-found")).toHaveCount(0);
  await page.getByRole("button", { name: /try again/i }).click();
  await expect(page.locator(".model-heading")).toHaveText("Live vehicle");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("details reloads on parameter changes and ignores a cancelled response", async ({ page }) => {
  let release!: () => void;
  let started!: () => void;
  let finished!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { started = resolve; });
  const completed = new Promise<void>(resolve => { finished = resolve; });
  await page.route("**/api/listings/101", route => route.fulfill({ json: listing }));
  await page.route("**/api/listings/202", async route => {
    started();
    await gate;
    try {
      await route.fulfill({ json: { ...listing, id: 202, model: "Stale response" } });
    } finally {
      finished();
    }
  });
  await page.route("**/api/listings/303", route => route.fulfill({
    json: { ...listing, id: 303, model: "Current vehicle" },
  }));
  try {
    await gotoApp(page, "/listings/101", ".details-shell");
    await spaNavigate(page, "/listings/202");
    await requested;
    await expect(page.locator(".details-page")).toHaveAttribute("aria-busy", "true");
    await expect(page.locator(".details-page")).toHaveAttribute("data-lacuna-loading", "true");
    await expect(page.locator(".details-shell")).toHaveCount(0);
    await spaNavigate(page, "/listings/303");
    await expect(page.locator(".model-heading")).toHaveText("Current vehicle");
    release();
    await completed;
    await expect(page.locator(".model-heading")).toHaveText("Current vehicle");
  } finally {
    release();
  }
});

test("Web forwards the live API contract and keeps missing details as JSON 404", async ({ request }) => {
  const isOrderedByYear = (
    cards: Array<{ year: number; id: number }>,
    direction: "asc" | "desc"
  ): boolean => cards.every((card, index) => {
    if (index === 0) {
      return true;
    }

    const previous = cards[index - 1];
    if (direction === "desc") {
      return previous.year > card.year || (previous.year === card.year && previous.id < card.id);
    }

    return previous.year < card.year || (previous.year === card.year && previous.id < card.id);
  });

  const response = await request.get(absoluteUrl("/api/listings"));
  expect(response.status()).toBe(200);
  const cards = await response.json();
  expect(cards.length).toBe(8);
  const expectedOrderedIds = cards.map((card: { id: number }) => card.id);

  const teslaFiltered = await request.get(absoluteUrl("/api/listings?make=tesla"));
  expect(teslaFiltered.status()).toBe(200);
  const teslaCards = await teslaFiltered.json();
  expect(teslaCards.length).toBeGreaterThan(0);
  expect(teslaCards.length).toBeLessThan(cards.length);
  expect(teslaCards.every((card: { make: string }) => card.make.toLowerCase() === "tesla")).toBe(true);

  const whitespaceMake = await request.get(absoluteUrl("/api/listings?make=%20%20%20"));
  expect(whitespaceMake.status()).toBe(200);
  expect((await whitespaceMake.json()).length).toBe(cards.length);

  const noMatches = await request.get(absoluteUrl("/api/listings?make=NotARealMake"));
  expect(noMatches.status()).toBe(200);
  expect((await noMatches.json())).toEqual([]);

  const yearDesc = await request.get(absoluteUrl("/api/listings?sort=year-desc"));
  expect(yearDesc.status()).toBe(200);
  const yearDescCards = await yearDesc.json();
  expect(yearDescCards.length).toBe(cards.length);
  expect(isOrderedByYear(yearDescCards, "desc")).toBe(true);

  const yearAsc = await request.get(absoluteUrl("/api/listings?sort=year-asc"));
  expect(yearAsc.status()).toBe(200);
  const yearAscCards = await yearAsc.json();
  expect(yearAscCards.length).toBe(cards.length);
  expect(isOrderedByYear(yearAscCards, "asc")).toBe(true);

  const unsupportedSort = await request.get(absoluteUrl("/api/listings?sort=newest"));
  expect(unsupportedSort.status()).toBe(200);
  expect((await unsupportedSort.json()).map((card: { id: number }) => card.id)).toEqual(
    cards.map((card: { id: number }) => card.id)
  );

  const blankSort = await request.get(absoluteUrl("/api/listings?sort=%20%20%20"));
  expect(blankSort.status()).toBe(200);
  expect((await blankSort.json()).map((card: { id: number }) => card.id)).toEqual(
    cards.map((card: { id: number }) => card.id)
  );

  const makeAndSort = await request.get(absoluteUrl("/api/listings?make=tesla&sort=year-desc"));
  expect(makeAndSort.status()).toBe(200);
  const makeAndSortCards = await makeAndSort.json();
  expect(makeAndSortCards.length).toBeGreaterThan(0);
  expect(makeAndSortCards.every((card: { make: string }) => card.make.toLowerCase() === "tesla")).toBe(true);
  expect(isOrderedByYear(makeAndSortCards, "desc")).toBe(true);

  const pagedPageOne = await request.get(absoluteUrl("/api/listings/page?page=1&pageSize=3"));
  expect(pagedPageOne.status()).toBe(200);
  const pagedPageOnePayload = await pagedPageOne.json();
  expect(pagedPageOnePayload.page).toBe(1);
  expect(pagedPageOnePayload.pageSize).toBe(3);
  expect(pagedPageOnePayload.totalCount).toBe(cards.length);
  expect(pagedPageOnePayload.totalPages).toBe(Math.ceil(cards.length / 3));
  expect(pagedPageOnePayload.items.map((card: { id: number }) => card.id)).toEqual(expectedOrderedIds.slice(0, 3));

  const pagedPageTwo = await request.get(absoluteUrl("/api/listings/page?page=2&pageSize=3"));
  expect(pagedPageTwo.status()).toBe(200);
  const pagedPageTwoPayload = await pagedPageTwo.json();
  expect(pagedPageTwoPayload.page).toBe(2);
  expect(pagedPageTwoPayload.pageSize).toBe(3);
  expect(pagedPageTwoPayload.totalCount).toBe(cards.length);
  expect(pagedPageTwoPayload.totalPages).toBe(Math.ceil(cards.length / 3));
  expect(pagedPageTwoPayload.items.map((card: { id: number }) => card.id)).toEqual(expectedOrderedIds.slice(3, 6));

  const pagedMakeAndSort = await request.get(absoluteUrl("/api/listings/page?make=tesla&sort=year-desc&page=1&pageSize=8"));
  expect(pagedMakeAndSort.status()).toBe(200);
  const pagedMakeAndSortPayload = await pagedMakeAndSort.json();
  expect(pagedMakeAndSortPayload.totalCount).toBeGreaterThan(0);
  expect(pagedMakeAndSortPayload.items.every((card: { make: string }) => card.make.toLowerCase() === "tesla")).toBe(true);
  expect(isOrderedByYear(pagedMakeAndSortPayload.items, "desc")).toBe(true);

  const pagedMakeOnly = await request.get(absoluteUrl("/api/listings/page?make=tesla&page=1&pageSize=8"));
  expect(pagedMakeOnly.status()).toBe(200);
  const pagedMakeOnlyPayload = await pagedMakeOnly.json();
  expect(pagedMakeOnlyPayload.totalCount).toBeGreaterThan(0);
  expect(pagedMakeOnlyPayload.items.length).toBeGreaterThan(0);
  expect(pagedMakeOnlyPayload.items.every((card: { make: string }) => card.make.toLowerCase() === "tesla")).toBe(true);

  const pagedBlankModel = await request.get(absoluteUrl("/api/listings/page?make=tesla&model=%20%20%20&page=1&pageSize=8"));
  expect(pagedBlankModel.status()).toBe(200);
  const pagedBlankModelPayload = await pagedBlankModel.json();
  expect(pagedBlankModelPayload.totalCount).toBe(pagedMakeOnlyPayload.totalCount);
  expect(pagedBlankModelPayload.items.map((card: { id: number }) => card.id)).toEqual(
    pagedMakeOnlyPayload.items.map((card: { id: number }) => card.id)
  );

  const selectedModel = pagedMakeOnlyPayload.items[0].model as string;
  const encodedSelectedModel = encodeURIComponent(selectedModel);
  const pagedMakeAndModel = await request.get(absoluteUrl(`/api/listings/page?make=tesla&model=${encodedSelectedModel}&page=1&pageSize=8`));
  expect(pagedMakeAndModel.status()).toBe(200);
  const pagedMakeAndModelPayload = await pagedMakeAndModel.json();
  expect(pagedMakeAndModelPayload.totalCount).toBeGreaterThan(0);
  expect(pagedMakeAndModelPayload.items.every((card: { make: string }) => card.make.toLowerCase() === "tesla")).toBe(true);
  expect(pagedMakeAndModelPayload.items.every((card: { model: string }) => card.model.toLowerCase() === selectedModel.toLowerCase())).toBe(true);

  const electricAutomatic = await request.get(absoluteUrl(
    "/api/listings/page?fuelType=eLeCtRiC&transmission=aUtOmAtIc&sort=year-desc&page=1&pageSize=2"));
  expect(electricAutomatic.status()).toBe(200);
  const electricAutomaticPayload = await electricAutomatic.json();
  const matchingCards = cards.filter((card: { fuelType: string | null; transmission: string | null }) =>
    card.fuelType === "Electric" && card.transmission === "Automatic");
  expect(electricAutomaticPayload.totalCount).toBe(matchingCards.length);
  expect(electricAutomaticPayload.totalPages).toBe(Math.ceil(matchingCards.length / 2));
  expect(electricAutomaticPayload.items.length).toBeLessThanOrEqual(2);
  expect(electricAutomaticPayload.items.every((card: { fuelType: string; transmission: string }) =>
    card.fuelType === "Electric" && card.transmission === "Automatic")).toBe(true);
  expect(isOrderedByYear(electricAutomaticPayload.items, "desc")).toBe(true);

  const selectedFuel = pagedMakeAndModelPayload.items[0].fuelType as string;
  const selectedTransmission = pagedMakeAndModelPayload.items[0].transmission as string;
  const combinedFacets = await request.get(absoluteUrl(
    `/api/listings/page?make=tesla&model=${encodedSelectedModel}&sort=year-desc&fuelType=${selectedFuel.toLowerCase()}&transmission=${selectedTransmission.toLowerCase()}&page=1&pageSize=2`));
  expect(combinedFacets.status()).toBe(200);
  const combinedPayload = await combinedFacets.json();
  const expectedCombinedCount = cards.filter((card: { make: string; model: string; fuelType: string | null; transmission: string | null }) =>
    card.make.toLowerCase() === "tesla" && card.model.toLowerCase() === selectedModel.toLowerCase() &&
    card.fuelType === selectedFuel && card.transmission === selectedTransmission).length;
  expect(combinedPayload.totalCount).toBe(expectedCombinedCount);
  expect(combinedPayload.items.every((card: { fuelType: string; transmission: string }) =>
    card.fuelType === selectedFuel && card.transmission === selectedTransmission)).toBe(true);

  const target = cards.find((card: { fuelType: string | null; transmission: string | null }) =>
    card.fuelType !== null && card.transmission !== null) as {
      id: number; make: string; model: string; year: number; mileage: number;
      fuelType: string; transmission: string;
    } | undefined;
  expect(target).toBeDefined();
  if (!target) throw new Error("The Development seed has no complete listing to filter");

  const allFilters = new URLSearchParams({
    make: target.make, model: target.model,
    yearFrom: String(target.year), yearTo: String(target.year),
    mileageFrom: String(target.mileage), mileageTo: String(target.mileage),
    fuelType: target.fuelType.toLowerCase(), transmission: target.transmission.toLowerCase(),
    sort: "year-desc", page: "1", pageSize: "1",
  });
  const expectedAllFilters = cards.filter((card: typeof target) =>
    card.make.toLowerCase() === target.make.toLowerCase() &&
    card.model.toLowerCase() === target.model.toLowerCase() &&
    card.year === target.year && card.mileage === target.mileage &&
    card.fuelType === target.fuelType && card.transmission === target.transmission);
  const fullyFiltered = await request.get(absoluteUrl(`/api/listings/page?${allFilters}`));
  expect(fullyFiltered.status()).toBe(200);
  const fullyFilteredPayload = await fullyFiltered.json();
  expect(fullyFilteredPayload.totalCount).toBe(expectedAllFilters.length);
  expect(fullyFilteredPayload.totalPages).toBe(expectedAllFilters.length);
  expect(fullyFilteredPayload.items.map((card: { id: number }) => card.id))
    .toEqual(expectedAllFilters.slice(0, 1).map((card: typeof target) => card.id));

  allFilters.set("fuelType", "unsupported");
  const invalidCombination = await request.get(absoluteUrl(`/api/listings/page?${allFilters}`));
  expect(invalidCombination.status()).toBe(400);
  expect(invalidCombination.headers()["content-type"]).toContain("application/problem+json");
  const invalidProblem = await invalidCombination.json();
  expect(invalidProblem.title).toBe("Invalid listings filters.");
  expect(invalidProblem.traceId).toBeTruthy();

  const blankEnums = await request.get(absoluteUrl("/api/listings/page?fuelType=%20&transmission=&page=1&pageSize=8"));
  expect(blankEnums.status()).toBe(200);
  expect((await blankEnums.json()).totalCount).toBe(cards.length);

  for (const invalid of ["fuelType=Gas", "transmission=CVT"]) {
    const invalidResponse = await request.get(absoluteUrl(`/api/listings/page?${invalid}`));
    expect(invalidResponse.status()).toBe(400);
    expect(invalidResponse.headers()["content-type"]).toContain("application/problem+json");
    const problem = await invalidResponse.json();
    expect(problem.title).toBe("Invalid listings filters.");
    expect(typeof problem.traceId).toBe("string");
    expect(problem.traceId.length).toBeGreaterThan(0);
  }

  const modelWithoutMake = await request.get(absoluteUrl("/api/listings/page?model=Model%203&page=1&pageSize=8"));
  expect(modelWithoutMake.status()).toBe(400);
  expect(modelWithoutMake.headers()["content-type"]).toContain("application/problem+json");
  const modelWithoutMakeProblem = await modelWithoutMake.json();
  expect(typeof modelWithoutMakeProblem.traceId).toBe("string");
  expect(modelWithoutMakeProblem.traceId.length).toBeGreaterThan(0);

  // Year bounds are inclusive, applied before counting and paging, and keep the
  // default ID ordering when no sort is requested.
  const withinYearBounds = cards.filter((card: { year: number }) => card.year >= 2022 && card.year <= 2023);
  const withinYearBoundsIds = withinYearBounds.map((card: { id: number }) => card.id);
  const yearBounds = await request.get(absoluteUrl("/api/listings/page?yearFrom=2022&yearTo=2023&page=1&pageSize=24"));
  expect(yearBounds.status()).toBe(200);
  const yearBoundsPayload = await yearBounds.json();
  expect(yearBoundsPayload.page).toBe(1);
  expect(yearBoundsPayload.pageSize).toBe(24);
  expect(yearBoundsPayload.totalCount).toBe(withinYearBounds.length);
  expect(yearBoundsPayload.totalCount).toBeLessThan(cards.length);
  expect(yearBoundsPayload.totalPages).toBe(Math.ceil(withinYearBounds.length / 24));
  expect(yearBoundsPayload.items.map((card: { id: number }) => card.id)).toEqual(withinYearBoundsIds);
  expect(yearBoundsPayload.items.every((card: { year: number }) => card.year >= 2022 && card.year <= 2023)).toBe(true);

  const yearBoundsPageTwo = await request.get(absoluteUrl("/api/listings/page?yearFrom=2022&yearTo=2023&page=2&pageSize=2"));
  expect(yearBoundsPageTwo.status()).toBe(200);
  const yearBoundsPageTwoPayload = await yearBoundsPageTwo.json();
  expect(yearBoundsPageTwoPayload.totalCount).toBe(withinYearBounds.length);
  expect(yearBoundsPageTwoPayload.totalPages).toBe(Math.ceil(withinYearBounds.length / 2));
  expect(yearBoundsPageTwoPayload.items.map((card: { id: number }) => card.id)).toEqual(withinYearBoundsIds.slice(2, 4));

  const withinBoundsAndTesla = cards
    .filter((card: { year: number; make: string }) => card.year >= 2021 && card.year <= 2023 && card.make.toLowerCase() === "tesla")
    .sort((left: { year: number; id: number }, right: { year: number; id: number }) =>
      right.year - left.year || left.id - right.id);
  const yearBoundsWithMakeAndSort = await request.get(absoluteUrl("/api/listings/page?make=tesla&yearFrom=2021&yearTo=2023&sort=year-desc&page=1&pageSize=24"));
  expect(yearBoundsWithMakeAndSort.status()).toBe(200);
  const yearBoundsWithMakeAndSortPayload = await yearBoundsWithMakeAndSort.json();
  expect(yearBoundsWithMakeAndSortPayload.totalCount).toBe(withinBoundsAndTesla.length);
  expect(yearBoundsWithMakeAndSortPayload.items.map((card: { id: number }) => card.id)).toEqual(
    withinBoundsAndTesla.map((card: { id: number }) => card.id)
  );
  expect(yearBoundsWithMakeAndSortPayload.items.every((card: { make: string }) => card.make.toLowerCase() === "tesla")).toBe(true);
  expect(yearBoundsWithMakeAndSortPayload.items.every((card: { year: number }) => card.year >= 2021 && card.year <= 2023)).toBe(true);

  const whitespaceYearBounds = await request.get(absoluteUrl("/api/listings/page?yearFrom=%20%20&yearTo=&page=1&pageSize=8"));
  expect(whitespaceYearBounds.status()).toBe(200);
  const whitespaceYearBoundsPayload = await whitespaceYearBounds.json();
  expect(whitespaceYearBoundsPayload.totalCount).toBe(cards.length);
  expect(whitespaceYearBoundsPayload.items.map((card: { id: number }) => card.id)).toEqual(expectedOrderedIds.slice(0, 8));

  const yearBoundsBeyondAllYears = await request.get(absoluteUrl("/api/listings/page?yearFrom=2030&yearTo=2031&page=1&pageSize=8"));
  expect(yearBoundsBeyondAllYears.status()).toBe(200);
  const yearBoundsBeyondAllYearsPayload = await yearBoundsBeyondAllYears.json();
  expect(yearBoundsBeyondAllYearsPayload.totalCount).toBe(0);
  expect(yearBoundsBeyondAllYearsPayload.totalPages).toBe(0);
  expect(yearBoundsBeyondAllYearsPayload.items).toEqual([]);

  for (const invalidYearRoute of [
    "/api/listings/page?yearFrom=abc&page=1&pageSize=8",
    "/api/listings/page?yearFrom=1885&page=1&pageSize=8",
    "/api/listings/page?yearTo=10000&page=1&pageSize=8",
    "/api/listings/page?yearFrom=2024&yearTo=2023&page=1&pageSize=8",
  ]) {
    const invalidYearBounds = await request.get(absoluteUrl(invalidYearRoute));
    expect(invalidYearBounds.status()).toBe(400);
    expect(invalidYearBounds.headers()["content-type"]).toContain("application/problem+json");
    const invalidYearBoundsProblem = await invalidYearBounds.json();
    expect(invalidYearBoundsProblem.title).toBe("Invalid listings filters.");
    expect(typeof invalidYearBoundsProblem.traceId).toBe("string");
    expect(invalidYearBoundsProblem.traceId.length).toBeGreaterThan(0);
  }

  const homeIgnoresYearBounds = await request.get(absoluteUrl("/api/listings?yearFrom=2030&yearTo=2031"));
  expect(homeIgnoresYearBounds.status()).toBe(200);
  expect((await homeIgnoresYearBounds.json()).map((card: { id: number }) => card.id)).toEqual(expectedOrderedIds);

  const cardsInMileageRange = cards.filter(
    (card: { mileage: number }) => card.mileage >= 5000 && card.mileage <= 18000,
  );
  const pagedMileageRange = await request.get(
    absoluteUrl("/api/listings/page?mileageFrom=5000&mileageTo=18000&page=1&pageSize=24"),
  );
  expect(pagedMileageRange.status()).toBe(200);
  const pagedMileageRangePayload = await pagedMileageRange.json();
  expect(pagedMileageRangePayload.totalCount).toBe(cardsInMileageRange.length);
  expect(pagedMileageRangePayload.totalCount).toBeLessThan(cards.length);
  expect(pagedMileageRangePayload.items.map((card: { id: number }) => card.id))
    .toEqual(cardsInMileageRange.map((card: { id: number }) => card.id));
  expect(pagedMileageRangePayload.items.every(
    (card: { mileage: number }) => card.mileage >= 5000 && card.mileage <= 18000,
  )).toBe(true);

  const pagedMileageOpenUpper = await request.get(
    absoluteUrl("/api/listings/page?mileageFrom=18000&page=1&pageSize=24"),
  );
  expect(pagedMileageOpenUpper.status()).toBe(200);
  const pagedMileageOpenUpperPayload = await pagedMileageOpenUpper.json();
  expect(pagedMileageOpenUpperPayload.totalCount)
    .toBe(cards.filter((card: { mileage: number }) => card.mileage >= 18000).length);

  const pagedMileageOpenLower = await request.get(
    absoluteUrl("/api/listings/page?mileageTo=8000&page=1&pageSize=24"),
  );
  expect(pagedMileageOpenLower.status()).toBe(200);
  const pagedMileageOpenLowerPayload = await pagedMileageOpenLower.json();
  expect(pagedMileageOpenLowerPayload.totalCount)
    .toBe(cards.filter((card: { mileage: number }) => card.mileage <= 8000).length);

  const pagedMileageZeroToMax = await request.get(
    absoluteUrl("/api/listings/page?mileageFrom=0&mileageTo=2147483647&page=1&pageSize=24"),
  );
  expect(pagedMileageZeroToMax.status()).toBe(200);
  expect((await pagedMileageZeroToMax.json()).totalCount).toBe(cards.length);

  const pagedBlankMileage = await request.get(
    absoluteUrl("/api/listings/page?mileageFrom=&mileageTo=%20%20&page=1&pageSize=24"),
  );
  expect(pagedBlankMileage.status()).toBe(200);
  expect((await pagedBlankMileage.json()).totalCount).toBe(cards.length);

  const teslaInMileageRange = teslaCards.filter((card: { mileage: number }) => card.mileage <= 15000);
  const pagedMileageWithMakeAndSort = await request.get(
    absoluteUrl("/api/listings/page?make=tesla&mileageFrom=0&mileageTo=15000&sort=year-desc&page=1&pageSize=24"),
  );
  expect(pagedMileageWithMakeAndSort.status()).toBe(200);
  const pagedMileageWithMakeAndSortPayload = await pagedMileageWithMakeAndSort.json();
  expect(pagedMileageWithMakeAndSortPayload.totalCount).toBe(teslaInMileageRange.length);
  expect(pagedMileageWithMakeAndSortPayload.items.every(
    (card: { make: string; mileage: number }) =>
      card.make.toLowerCase() === "tesla" && card.mileage >= 0 && card.mileage <= 15000,
  )).toBe(true);
  expect(isOrderedByYear(pagedMileageWithMakeAndSortPayload.items, "desc")).toBe(true);

  for (const invalidMileageRoute of [
    "/api/listings/page?mileageFrom=abc&page=1&pageSize=8",
    "/api/listings/page?mileageTo=abc&page=1&pageSize=8",
    "/api/listings/page?mileageFrom=-1&page=1&pageSize=8",
    "/api/listings/page?mileageFrom=2147483648&page=1&pageSize=8",
    "/api/listings/page?mileageFrom=12.5&page=1&pageSize=8",
    "/api/listings/page?mileageFrom=2000&mileageTo=1000&page=1&pageSize=8",
  ]) {
    const invalidMileage = await request.get(absoluteUrl(invalidMileageRoute));
    expect(invalidMileage.status()).toBe(400);
    expect(invalidMileage.headers()["content-type"]).toContain("application/problem+json");
    const invalidMileageProblem = await invalidMileage.json();
    expect(invalidMileageProblem.title).toBe("Invalid mileage range parameters.");
    expect(typeof invalidMileageProblem.traceId).toBe("string");
    expect(invalidMileageProblem.traceId.length).toBeGreaterThan(0);
  }

  const beyondLastPage = await request.get(absoluteUrl("/api/listings/page?page=2147483647&pageSize=8"));
  expect(beyondLastPage.status()).toBe(200);
  const beyondLastPagePayload = await beyondLastPage.json();
  expect(beyondLastPagePayload.page).toBe(2147483647);
  expect(beyondLastPagePayload.pageSize).toBe(8);
  expect(beyondLastPagePayload.totalCount).toBe(cards.length);
  expect(beyondLastPagePayload.totalPages).toBe(1);
  expect(beyondLastPagePayload.items).toEqual([]);

  const invalidPage = await request.get(absoluteUrl("/api/listings/page?page=abc&pageSize=8"));
  expect(invalidPage.status()).toBe(400);
  expect(invalidPage.headers()["content-type"]).toContain("application/problem+json");
  const invalidPageProblem = await invalidPage.json();
  expect(invalidPageProblem.title).toBe("Invalid pagination parameters.");
  expect(typeof invalidPageProblem.traceId).toBe("string");
  expect(invalidPageProblem.traceId.length).toBeGreaterThan(0);

  const invalidPageSize = await request.get(absoluteUrl("/api/listings/page?page=1&pageSize=25"));
  expect(invalidPageSize.status()).toBe(400);
  expect(invalidPageSize.headers()["content-type"]).toContain("application/problem+json");
  const invalidPageSizeProblem = await invalidPageSize.json();
  expect(invalidPageSizeProblem.title).toBe("Invalid pagination parameters.");
  expect(typeof invalidPageSizeProblem.traceId).toBe("string");
  expect(invalidPageSizeProblem.traceId.length).toBeGreaterThan(0);

  const makesResponse = await request.get(absoluteUrl("/api/listings/makes"));
  expect(makesResponse.status()).toBe(200);
  const makes = await makesResponse.json();
  expect(Array.isArray(makes)).toBe(true);
  expect(makes.length).toBeGreaterThan(0);
  expect(makes.some((make: string) => make.toLowerCase() === "volkswagen")).toBe(true);

  const modelsMissingMake = await request.get(absoluteUrl("/api/listings/models"));
  expect(modelsMissingMake.status()).toBe(400);
  expect(modelsMissingMake.headers()["content-type"]).toContain("application/problem+json");
  const modelsMissingMakeProblem = await modelsMissingMake.json();
  expect(typeof modelsMissingMakeProblem.traceId).toBe("string");
  expect(modelsMissingMakeProblem.traceId.length).toBeGreaterThan(0);

  const modelsBlankMake = await request.get(absoluteUrl("/api/listings/models?make=%20%20%20"));
  expect(modelsBlankMake.status()).toBe(400);
  expect(modelsBlankMake.headers()["content-type"]).toContain("application/problem+json");
  const modelsBlankMakeProblem = await modelsBlankMake.json();
  expect(typeof modelsBlankMakeProblem.traceId).toBe("string");
  expect(modelsBlankMakeProblem.traceId.length).toBeGreaterThan(0);

  const modelsUnknownMake = await request.get(absoluteUrl("/api/listings/models?make=NotARealMake"));
  expect(modelsUnknownMake.status()).toBe(200);
  expect(await modelsUnknownMake.json()).toEqual([]);

  const modelsForTesla = await request.get(absoluteUrl("/api/listings/models?make=tesla"));
  expect(modelsForTesla.status()).toBe(200);
  const teslaModels = await modelsForTesla.json();
  expect(Array.isArray(teslaModels)).toBe(true);
  expect(teslaModels.length).toBeGreaterThan(0);
  expect(teslaModels.some((model: string) => model.toLowerCase() === selectedModel.toLowerCase())).toBe(true);

  // Location options are read from all published listings and are independent of page filters.
  // /api/listings is id-ascending, so the case-insensitive dedup keeps the label of the
  // lowest listing id, exactly as the API does. Labels stay byte-for-byte as stored.
  const locationsResponse = await request.get(absoluteUrl("/api/listings/locations"));
  expect(locationsResponse.status()).toBe(200);
  const locations = await locationsResponse.json();
  expect(Array.isArray(locations)).toBe(true);
  const expectedLocationsByLabel = new Map<string, string>();
  for (const card of cards) {
    const typedCard = card as { location: string | null };
    if (typeof typedCard.location !== "string" || typedCard.location.trim().length === 0) {
      continue;
    }

    const labelKey = typedCard.location.toLowerCase();
    if (!expectedLocationsByLabel.has(labelKey)) {
      expectedLocationsByLabel.set(labelKey, typedCard.location);
    }
  }

  const expectedLocations = [...expectedLocationsByLabel.values()];
  expectedLocations.sort((left: string, right: string) => {
    const leftKey = left.toUpperCase();
    const rightKey = right.toUpperCase();
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  expect(locations.length).toBe(expectedLocations.length);
  expect(locations).toEqual(expectedLocations);
  const filteredLocations = await request.get(
    absoluteUrl("/api/listings/locations?make=tesla&yearFrom=2030&page=9&pageSize=1&location=Nowhere"),
  );
  expect(filteredLocations.status()).toBe(200);
  expect(await filteredLocations.json()).toEqual(locations);

  const selectedLocation = cards.find((card: { location: string | null }) =>
    typeof card.location === "string" && card.location.trim().length > 0) as { location: string } | undefined;
  expect(selectedLocation).toBeDefined();
  if (!selectedLocation) throw new Error("The Development seed has no located listing to filter");

  const locationOnly = await request.get(absoluteUrl(
    `/api/listings/page?location=${encodeURIComponent(selectedLocation.location.toUpperCase())}&page=1&pageSize=24`,
  ));
  expect(locationOnly.status()).toBe(200);
  const locationOnlyPayload = await locationOnly.json();
  const cardsInSelectedLocation = cards.filter((card: { location: string }) =>
    card.location.toLowerCase() === selectedLocation.location.toLowerCase());
  expect(locationOnlyPayload.totalCount).toBe(cardsInSelectedLocation.length);
  expect(locationOnlyPayload.totalPages).toBe(Math.ceil(cardsInSelectedLocation.length / 24));
  expect(locationOnlyPayload.items.map((card: { id: number }) => card.id))
    .toEqual(cardsInSelectedLocation.map((card: { id: number }) => card.id));
  expect(locationOnlyPayload.items.every((card: { location: string }) =>
    card.location.toLowerCase() === selectedLocation.location.toLowerCase())).toBe(true);

  const blankLocation = await request.get(absoluteUrl("/api/listings/page?location=%20%20&page=1&pageSize=24"));
  expect(blankLocation.status()).toBe(200);
  expect((await blankLocation.json()).totalCount).toBe(cards.length);

  const unknownLocation = await request.get(absoluteUrl("/api/listings/page?location=NotARealLocation&page=2&pageSize=3"));
  expect(unknownLocation.status()).toBe(200);
  const unknownLocationPayload = await unknownLocation.json();
  expect(unknownLocationPayload.totalCount).toBe(0);
  expect(unknownLocationPayload.totalPages).toBe(0);
  expect(unknownLocationPayload.items).toEqual([]);

  // `%`, `_`, and backslash stay literal under PostgreSQL. The last two values would match
  // the selected real label if the database treated them as LIKE wildcards.
  for (const wildcardValue of [
    "%",
    "_",
    "\\",
    `${selectedLocation.location.slice(0, -1)}_`,
    `${selectedLocation.location}%`,
  ]) {
    const wildcardResponse = await request.get(absoluteUrl(
      `/api/listings/page?location=${encodeURIComponent(wildcardValue)}&page=1&pageSize=24`,
    ));
    expect(wildcardResponse.status()).toBe(200);
    const wildcardPayload = await wildcardResponse.json();
    expect(wildcardPayload.totalCount).toBe(
      cards.filter((card: { location: string | null }) => card.location === wildcardValue).length,
    );
  }

  const locationTarget = cardsInSelectedLocation.find((card: { fuelType: string | null; transmission: string | null }) =>
    card.fuelType !== null && card.transmission !== null) as {
      id: number; make: string; model: string; year: number; mileage: number;
      fuelType: string; transmission: string; location: string;
    } | undefined;
  expect(locationTarget).toBeDefined();
  if (!locationTarget) throw new Error("The Development seed has no complete located listing to filter");

  const allFiltersWithLocation = new URLSearchParams({
    make: locationTarget.make, model: locationTarget.model,
    yearFrom: String(locationTarget.year), yearTo: String(locationTarget.year),
    mileageFrom: String(locationTarget.mileage), mileageTo: String(locationTarget.mileage),
    fuelType: locationTarget.fuelType.toLowerCase(), transmission: locationTarget.transmission.toLowerCase(),
    location: locationTarget.location.toLowerCase(), sort: "year-desc", page: "1", pageSize: "1",
  });
  const expectedWithLocation = cards.filter((card: typeof locationTarget) =>
    card.make.toLowerCase() === locationTarget.make.toLowerCase() &&
    card.model.toLowerCase() === locationTarget.model.toLowerCase() &&
    card.year === locationTarget.year && card.mileage === locationTarget.mileage &&
    card.fuelType === locationTarget.fuelType && card.transmission === locationTarget.transmission &&
    card.location.toLowerCase() === locationTarget.location.toLowerCase());
  const fullyFilteredWithLocation = await request.get(absoluteUrl(`/api/listings/page?${allFiltersWithLocation}`));
  expect(fullyFilteredWithLocation.status()).toBe(200);
  const fullyFilteredWithLocationPayload = await fullyFilteredWithLocation.json();
  expect(fullyFilteredWithLocationPayload.totalCount).toBe(expectedWithLocation.length);
  expect(fullyFilteredWithLocationPayload.totalPages).toBe(expectedWithLocation.length);
  expect(fullyFilteredWithLocationPayload.items.map((card: { id: number }) => card.id))
    .toEqual(expectedWithLocation.slice(0, 1).map((card: typeof locationTarget) => card.id));
  expect(fullyFilteredWithLocationPayload.items.every((card: { location: string }) =>
    card.location.toLowerCase() === locationTarget.location.toLowerCase())).toBe(true);

  const wrongLocation = new URLSearchParams(allFiltersWithLocation);
  wrongLocation.set("location", "NotARealLocation");
  const wrongLocationResponse = await request.get(absoluteUrl(`/api/listings/page?${wrongLocation}`));
  expect(wrongLocationResponse.status()).toBe(200);
  expect((await wrongLocationResponse.json()).totalCount).toBe(0);

  const homeIgnoresLocation = await request.get(absoluteUrl("/api/listings?location=Kyiv%2C%20Ukraine"));
  expect(homeIgnoresLocation.status()).toBe(200);
  expect((await homeIgnoresLocation.json()).map((card: { id: number }) => card.id)).toEqual(expectedOrderedIds);

  const detail = await request.get(absoluteUrl(`/api/listings/${cards[0].id}`));
  expect(detail.status()).toBe(200);
  const { images, publicPhone, ...detailCard } = await detail.json();
  expect(publicPhone).toBe("+1 202 555 0101");
  for (const card of cards) {
    expect(card).not.toHaveProperty("publicPhone");
  }
  expect(detailCard).toEqual(cards[0]);
  expect(images).toEqual([
    { position: 1, url: cards[0].imageUrl },
    { position: 2, url: "/images/vehicles/tesla-model-3-2.svg" },
    { position: 3, url: "/images/vehicles/tesla-model-3-3.svg" },
  ]);
  const missing = await request.get(absoluteUrl("/api/listings/2147483647"));
  expect(missing.status()).toBe(404);
  expect(missing.headers()["content-type"]).toContain("application/problem+json");
  expect((await missing.json()).status).toBe(404);
});

// Mileage ordering travels Web proxy -> API only on the paged route, and the seeded catalog is
// read live so the ordering and the paging slices come from the same database.
test("Web forwards mileage sorting only on the paged listings route", async ({ request }) => {
  const isOrderedByMileage = (
    cards: Array<{ mileage: number; id: number }>,
    direction: "asc" | "desc"
  ): boolean => cards.every((card, index) => {
    if (index === 0) {
      return true;
    }

    const previous = cards[index - 1];
    if (direction === "desc") {
      return previous.mileage > card.mileage || (previous.mileage === card.mileage && previous.id < card.id);
    }

    return previous.mileage < card.mileage || (previous.mileage === card.mileage && previous.id < card.id);
  });

  const response = await request.get(absoluteUrl("/api/listings"));
  expect(response.status()).toBe(200);
  const cards = await response.json();
  expect(cards.length).toBe(8);
  const defaultOrderedIds = cards.map((card: { id: number }) => card.id);

  const expectedIds = (
    source: Array<{ mileage: number; id: number }>,
    direction: "asc" | "desc"
  ): number[] => [...source]
    .sort((left, right) => direction === "asc"
      ? left.mileage - right.mileage || left.id - right.id
      : right.mileage - left.mileage || left.id - right.id)
    .map((card: { id: number }) => card.id);

  for (const direction of ["asc", "desc"] as const) {
    const sort = `mileage-${direction}`;
    const expectedPagedIds = expectedIds(cards, direction);

    const firstPage = await request.get(absoluteUrl(`/api/listings/page?sort=${sort}&page=1&pageSize=3`));
    expect(firstPage.status()).toBe(200);
    const firstPagePayload = await firstPage.json();
    expect(firstPagePayload.totalCount).toBe(cards.length);
    expect(firstPagePayload.totalPages).toBe(3);
    expect(firstPagePayload.items.map((card: { id: number }) => card.id)).toEqual(expectedPagedIds.slice(0, 3));
    expect(isOrderedByMileage(firstPagePayload.items, direction)).toBe(true);

    const lastPage = await request.get(absoluteUrl(`/api/listings/page?sort=${sort}&page=3&pageSize=3`));
    expect(lastPage.status()).toBe(200);
    const lastPagePayload = await lastPage.json();
    expect(lastPagePayload.totalCount).toBe(cards.length);
    expect(lastPagePayload.items.map((card: { id: number }) => card.id)).toEqual(expectedPagedIds.slice(6, 9));

    // The combined filters narrow the catalog before the mileage ordering and the offset run.
    const filters = new URLSearchParams({
      make: "Tesla", yearFrom: "1886", yearTo: "9999",
      mileageFrom: "0", mileageTo: "2147483647", sort, page: "1", pageSize: "8",
    });
    const expectedFiltered = cards.filter((card: { make: string }) => card.make.toLowerCase() === "tesla");
    const filteredResponse = await request.get(absoluteUrl(`/api/listings/page?${filters}`));
    expect(filteredResponse.status()).toBe(200);
    const filteredPayload = await filteredResponse.json();
    expect(filteredPayload.totalCount).toBe(expectedFiltered.length);
    expect(filteredPayload.items.map((card: { id: number }) => card.id))
      .toEqual(expectedIds(expectedFiltered, direction));
    expect(isOrderedByMileage(filteredPayload.items, direction)).toBe(true);

    // A supported year direction still works on the same route next to the mileage modes.
    const yearStillSorted = await request.get(absoluteUrl("/api/listings/page?sort=year-desc&page=1&pageSize=8"));
    expect(yearStillSorted.status()).toBe(200);
    expect((await yearStillSorted.json()).totalCount).toBe(cards.length);

    // Price ordering is now a supported paged mode, but it requires a source currency. The Web
    // proxy must preserve the API's ProblemDetails for either direction without one.
    const priceWithoutCurrency = await request.get(absoluteUrl(`/api/listings/page?sort=price-${direction}&page=1&pageSize=8`));
    expect(priceWithoutCurrency.status()).toBe(400);
    expect(priceWithoutCurrency.headers()["content-type"]).toContain("application/problem+json");
    const priceProblem = await priceWithoutCurrency.json();
    expect(priceProblem.title).toBe("Invalid listings filters.");
    expect(priceProblem.traceId).toBeTruthy();

    const unsupported = await request.get(absoluteUrl(`/api/listings/page?sort=price-${direction}ending&page=1&pageSize=8`));
    expect(unsupported.status()).toBe(200);
    expect((await unsupported.json()).items.map((card: { id: number }) => card.id)).toEqual(defaultOrderedIds);
  }

  // Home keeps its unpaged contract: a mileage mode is not a Home sort value and falls back to ID order.
  const homeMileageSort = await request.get(absoluteUrl("/api/listings?sort=mileage-desc"));
  expect(homeMileageSort.status()).toBe(200);
  expect((await homeMileageSort.json()).map((card: { id: number }) => card.id)).toEqual(defaultOrderedIds);
});

import { test, expect, type Locator, type Page, type Route } from "@playwright/test";
import {
  gotoApp,
  ensurePreferences,
  seedPreferences,
  waitForAppReady,
  trackMainFrameDocumentRequests,
  DEFAULT_PREFERENCES,
  normalizeSpaces,
  pollLoadedImages,
} from "../helpers/app";

type ListingCard = {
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
  // Optional because the older fixtures predate the body type column; the mock treats a missing
  // value exactly like the API treats a NULL body_type row.
  bodyType?: string | null;
  location: string | null;
  imageUrl: string | null;
  isNew: boolean;
};

const PAGE_SIZE = 8;
const PROBLEM_DETAILS = { title: "Invalid listings filters.", traceId: "test-trace-id" };

const normalizeFilter = (value: string | null): string | null => {
  if (value === null) {
    return null;
  }

  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
};

const orderListings = (listings: ListingCard[], sort: string | null): ListingCard[] => {
  const ordered = [...listings];
  if (sort === "year-desc") {
    return ordered.sort((a, b) => b.year - a.year || a.id - b.id);
  }

  if (sort === "year-asc") {
    return ordered.sort((a, b) => a.year - b.year || a.id - b.id);
  }

  // Mileage ordering belongs to the paged route only, and equal mileage keeps ID ascending in
  // both directions.
  if (sort === "mileage-asc") {
    return ordered.sort((a, b) => a.mileage - b.mileage || a.id - b.id);
  }

  if (sort === "mileage-desc") {
    return ordered.sort((a, b) => b.mileage - a.mileage || a.id - b.id);
  }

  // Price ordering belongs to the paged route too, and only inside the source currency the request
  // named: it ranks each listing's own stored amount, with equal amounts keeping ID ascending in both
  // directions. It is never compared across currencies, and never applied on the unpaged Home route.
  if (sort === "price-asc") {
    return ordered.sort((a, b) => a.price - b.price || a.id - b.id);
  }

  if (sort === "price-desc") {
    return ordered.sort((a, b) => b.price - a.price || a.id - b.id);
  }

  return ordered.sort((a, b) => a.id - b.id);
};

const selectByMakeAndModel = (listings: ListingCard[], make: string | null, model: string | null): ListingCard[] => {
  const normalizedMake = normalizeFilter(make);
  const normalizedModel = normalizeFilter(model);

  let filteredListings = [...listings];
  if (normalizedMake !== null) {
    filteredListings = filteredListings.filter((listing) => listing.make.toLowerCase() === normalizedMake.toLowerCase());
  }

  if (normalizedModel !== null) {
    filteredListings = filteredListings.filter((listing) => listing.model.toLowerCase() === normalizedModel.toLowerCase());
  }

  return filteredListings;
};

// Only valid bounds ever reach the mocked API: the screen validates locally first.
const parseMileageParam = (value: string | null): number | null => {
  if (value === null) {
    return null;
  }

  const normalized = value.trim();
  if (normalized.length === 0) {
    return null;
  }

  const parsed = Number(normalized);
  return Number.isInteger(parsed) ? parsed : null;
};

const selectByMileageRange = (
  listings: ListingCard[],
  mileageFrom: number | null,
  mileageTo: number | null,
): ListingCard[] => listings.filter((listing) =>
  (mileageFrom === null || listing.mileage >= mileageFrom) &&
  (mileageTo === null || listing.mileage <= mileageTo));

// The API matches the location label exactly and case-insensitively; a partial label
// (a prefix) must not match.
const selectByLocation = (listings: ListingCard[], location: string | null): ListingCard[] => {
  if (location === null) {
    return listings;
  }

  const expected = location.toLowerCase();
  return listings.filter((listing) => (listing.location ?? "").trim().toLowerCase() === expected);
};

// The API matches the trimmed keyword as a case-insensitive literal substring of make, model,
// trim/variant, or location. SQL wildcard characters carry no special meaning.
const selectByKeyword = (listings: ListingCard[], keyword: string | null): ListingCard[] => {
  if (keyword === null) {
    return listings;
  }

  const expected = keyword.toLowerCase();
  return listings.filter((listing) =>
    [listing.make, listing.model, listing.trimOrVariant ?? "", listing.location ?? ""]
      .some((value) => value.toLowerCase().includes(expected)));
};

// The API matches the stored body type exactly and a listing without one never matches a body
// filter, which is how a pre-migration row behaves.
const selectByBody = (listings: ListingCard[], bodyType: string | null): ListingCard[] => {
  if (bodyType === null) {
    return listings;
  }

  return listings.filter(listing => (listing.bodyType ?? "") === bodyType);
};

const createPagedResponse = (listings: ListingCard[], page: number, pageSize: number) => {
  const totalCount = listings.length;
  const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / pageSize);
  if (totalCount === 0 || page > totalPages) {
    return { items: [], page, pageSize, totalCount, totalPages };
  }

  const start = (page - 1) * pageSize;
  return {
    items: listings.slice(start, start + pageSize),
    page,
    pageSize,
    totalCount,
    totalPages,
  };
};

const createMakeOptions = (listings: ListingCard[]): string[] => {
  const seenMakes = new Set<string>();
  const makes: string[] = [];
  for (const listing of listings) {
    const key = listing.make.toLowerCase();
    if (!seenMakes.has(key)) {
      seenMakes.add(key);
      makes.push(listing.make);
    }
  }

  return makes.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
};

const createModelOptions = (listings: ListingCard[], make: string | null): string[] => {
  const filteredByMake = selectByMakeAndModel(listings, make, null);
  const seenModels = new Set<string>();
  const models: string[] = [];
  for (const listing of filteredByMake) {
    const key = listing.model.toLowerCase();
    if (!seenModels.has(key)) {
      seenModels.add(key);
      models.push(listing.model);
    }
  }

  return models.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
};

const routeModelOptions = async (route: Route, listings: ListingCard[]) => {
  const url = new URL(route.request().url());
  const make = normalizeFilter(url.searchParams.get("make"));
  if (make === null) {
    await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
    return;
  }

  await route.fulfill({ json: createModelOptions(listings, make) });
};

// Mirrors GET /api/listings/locations: every published listing contributes, labels stay
// exactly as stored, duplicates are removed case-insensitively keeping the first (lowest id)
// label, and the result is sorted case-insensitively.
const createLocationOptions = (listings: ListingCard[]): string[] => {
  const seenLocations = new Set<string>();
  const locations: string[] = [];
  for (const listing of listings) {
    const location = listing.location;
    if (location === null || location.trim().length === 0) {
      continue;
    }

    const key = location.toLowerCase();
    if (!seenLocations.has(key)) {
      seenLocations.add(key);
      locations.push(location);
    }
  }

  return locations.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
};

const mockLocationOptions = async (page: Page, listings: ListingCard[]): Promise<void> => {
  await page.route("**/api/listings/locations", async route => {
    await route.fulfill({ json: createLocationOptions(listings) });
  });
};

// Mirrors GET /api/listings/currencies: the codes stay exactly as the listings store them,
// duplicates are removed case-insensitively, and the list is sorted case-insensitively.
const createCurrencyOptions = (listings: ListingCard[]): string[] => {
  const seenCurrencies = new Set<string>();
  const currencies: string[] = [];
  for (const listing of listings) {
    const currency = listing.originalCurrencyCode;
    if (currency === null || currency.trim().length === 0) {
      continue;
    }

    const key = currency.toLowerCase();
    if (!seenCurrencies.has(key)) {
      seenCurrencies.add(key);
      currencies.push(currency);
    }
  }

  return currencies.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
};

const mockCurrencyOptions = async (page: Page, listings: ListingCard[]): Promise<void> => {
  await page.route("**/api/listings/currencies", async route => {
    await route.fulfill({ json: createCurrencyOptions(listings) });
  });
};

// Only an amount the API could actually compare reaches the mocked route: the screen rejects a
// grouped value, a third decimal, a negative amount, and anything outside numeric(12,2) locally.
const parsePriceParam = (value: string | null): number | null => {
  if (value === null) {
    return null;
  }

  const normalized = value.trim();
  if (normalized.length === 0) {
    return null;
  }

  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    return null;
  }

  const parsed = Number(normalized);
  return parsed <= 9999999999.99 ? parsed : null;
};

// The API compares an amount only inside the currency it selects, so the same number held in
// another currency never answers the same price request.
const selectByCurrencyAndPrice = (
  listings: ListingCard[],
  currency: string | null,
  priceFrom: number | null,
  priceTo: number | null,
): ListingCard[] => listings.filter(listing =>
  (currency === null || listing.originalCurrencyCode.trim().toLowerCase() === currency.toLowerCase()) &&
  (priceFrom === null || listing.price >= priceFrom) &&
  (priceTo === null || listing.price <= priceTo));

type RequestedPage = {
  page: number;
  make: string | null;
  model: string | null;
  sort: string | null;
  mileageFrom: number | null;
  mileageTo: number | null;
  location: string | null;
};

// Mocks the make/model/option routes plus the paged listings route with the same
// filter-before-count-and-paging order the API implements.
const mockListingsRoutes = async (
  page: Page,
  listings: ListingCard[],
  requested: RequestedPage[],
): Promise<void> => {
  await page.route("**/api/listings/makes", async route => {
    await route.fulfill({ json: createMakeOptions(listings) });
  });
  await page.route("**/api/listings/models*", async route => routeModelOptions(route, listings));
  await mockLocationOptions(page, listings);
  await mockCurrencyOptions(page, listings);
  await page.route("**/api/listings/page*", async route => {
    const url = new URL(route.request().url());
    const make = normalizeFilter(url.searchParams.get("make"));
    const model = normalizeFilter(url.searchParams.get("model"));
    const sort = url.searchParams.get("sort");
    const mileageFrom = parseMileageParam(url.searchParams.get("mileageFrom"));
    const mileageTo = parseMileageParam(url.searchParams.get("mileageTo"));
    const location = normalizeFilter(url.searchParams.get("location"));
    const pageNumber = Number(url.searchParams.get("page") ?? "1");
    const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
    if (model !== null && make === null) {
      await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
      return;
    }

    requested.push({ page: pageNumber, make, model, sort, mileageFrom, mileageTo, location });

    const locationFiltered = selectByLocation(
      selectByMileageRange(
        selectByMakeAndModel(listings, make, model),
        mileageFrom,
        mileageTo,
      ),
      location,
    );
    await route.fulfill({
      json: createPagedResponse(orderListings(locationFiltered, sort), pageNumber, pageSize),
    });
  });
};

const parseIntParam = (url: URL, name: string): number | null => {
  const raw = normalizeFilter(url.searchParams.get(name));
  if (raw === null) {
    return null;
  }

  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : null;
};

// Mocks every listings route (options + page) with the API's filter-before-count-and-paging
// order, and records the exact query string of each listings page request.
const mockFilterableListingsRoutes = async (
  page: Page,
  listings: ListingCard[],
  requestedQueries: string[],
): Promise<void> => {
  await page.route("**/api/listings/makes", async route => {
    await route.fulfill({ json: createMakeOptions(listings) });
  });
  await page.route("**/api/listings/models*", async route => routeModelOptions(route, listings));
  await mockLocationOptions(page, listings);
  await mockCurrencyOptions(page, listings);
  await page.route("**/api/listings/page*", async route => {
    const url = new URL(route.request().url());
    requestedQueries.push(url.searchParams.toString());
    const make = normalizeFilter(url.searchParams.get("make"));
    const model = normalizeFilter(url.searchParams.get("model"));
    const sort = url.searchParams.get("sort");
    const location = normalizeFilter(url.searchParams.get("location"));
    const keyword = normalizeFilter(url.searchParams.get("q"));
    const fuel = normalizeFilter(url.searchParams.get("fuelType"));
    const transmission = normalizeFilter(url.searchParams.get("transmission"));
    const bodyType = normalizeFilter(url.searchParams.get("bodyType"));
    const currency = normalizeFilter(url.searchParams.get("currency"));
    const priceFrom = parsePriceParam(url.searchParams.get("priceFrom"));
    const priceTo = parsePriceParam(url.searchParams.get("priceTo"));
    const yearFrom = parseIntParam(url, "yearFrom");
    const yearTo = parseIntParam(url, "yearTo");
    const mileageFrom = parseMileageParam(url.searchParams.get("mileageFrom"));
    const mileageTo = parseMileageParam(url.searchParams.get("mileageTo"));
    const pageNumber = Number(url.searchParams.get("page") ?? "1");
    const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
    if (model !== null && make === null) {
      await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
      return;
    }

    // Same contract as the API: a price ordering compares the listings' own amounts and is only a
    // valid request together with the source currency it compares inside of. A browser that ever
    // asked for one without a currency would see this 400 instead of a quietly reordered page.
    if ((sort === "price-asc" || sort === "price-desc") && currency === null) {
      await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
      return;
    }

    let filtered = selectByKeyword(
      selectByLocation(
        selectByMileageRange(selectByMakeAndModel(listings, make, model), mileageFrom, mileageTo),
        location,
      ),
      keyword,
    );
    if (fuel !== null) {
      filtered = filtered.filter(listing => listing.fuelType === fuel);
    }

    if (transmission !== null) {
      filtered = filtered.filter(listing => listing.transmission === transmission);
    }

    if (bodyType !== null) {
      filtered = selectByBody(filtered, bodyType);
    }

    filtered = selectByCurrencyAndPrice(filtered, currency, priceFrom, priceTo);

    filtered = filtered.filter(listing =>
      (yearFrom === null || listing.year >= yearFrom) &&
      (yearTo === null || listing.year <= yearTo));
    await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
  });
};

const trackLocationOptionRequests = (page: Page): string[] => {
  const urls: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/listings/locations") {
      urls.push(request.url());
    }
  });

  return urls;
};

// An option row is a <li role="option"> that carries its own mouse handling: a listbox option may not
// contain a second control, so the whole row is the element a pointer activates.
// The combobox names its own listbox only while that listbox is rendered, so its reference is read
// after the popup is open. Keyboard selection is covered separately by the Enter tests.
const comboboxListboxSelector = async (combobox: Locator): Promise<string> => {
  const listboxId = await combobox.getAttribute("aria-controls");
  expect(listboxId, "an open listings combobox references its own option listbox").not.toBeNull();
  return `#${listboxId}`;
};

const optionRow = (page: Page, listboxSelector: string, optionText: string): Locator =>
  page.locator(listboxSelector).getByRole("option", { name: optionText, exact: true });

// optionText must identify exactly one option of the combobox, as in every listing filter label.
const selectComboboxOption = async (page: Page, combobox: Locator, optionText: string) => {
  await combobox.click();
  await expect(combobox, "the combobox opened its option listbox").toHaveAttribute("aria-expanded", "true");
  const listboxSelector = await comboboxListboxSelector(combobox);
  await combobox.fill(optionText);
  // The popup is re-rendered by Blazor after the draft is typed. Waiting until the narrowed list
  // shows exactly the requested option synchronises the click with that render, and the click is
  // then aimed at that option row instead of a stale row.
  await expect(page.locator(listboxSelector).getByRole("option")).toHaveText([optionText]);
  await optionRow(page, listboxSelector, optionText).click();
  // Applying an option closes its popup: this confirms the selection reached the app before the
  // caller asserts on listings requests or rendered cards.
  await expect(page.locator(listboxSelector)).toHaveCount(0);
};

const expectActiveOptionVisible = async (page: Page, combobox: Locator, listboxSelector: string) => {
  await expect.poll(async () => {
    const activeOptionId = await combobox.getAttribute("aria-activedescendant");
    if (activeOptionId === null || activeOptionId.length === 0) {
      return false;
    }

    return await page.evaluate(({ listboxSelector, activeOptionId }) => {
      const listbox = document.querySelector(listboxSelector);
      const option = document.getElementById(activeOptionId);
      if (!(listbox instanceof HTMLElement) || !(option instanceof HTMLElement)) {
        return false;
      }

      const listboxBounds = listbox.getBoundingClientRect();
      const optionBounds = option.getBoundingClientRect();
      return optionBounds.top >= listboxBounds.top - 1 && optionBounds.bottom <= listboxBounds.bottom + 1;
    }, { listboxSelector, activeOptionId });
  }).toBe(true);
};

const expectLastOptionHighlightedAndVisible = async (
  page: Page,
  combobox: Locator,
  listboxSelector: string,
  optionIdPrefix: string,
) => {
  const optionCount = await page.locator(`${listboxSelector} [role='option']`).count();
  expect(optionCount).toBeGreaterThan(0);
  await expect(combobox).toHaveAttribute("aria-activedescendant", `${optionIdPrefix}${optionCount - 1}`);
  await expectActiveOptionVisible(page, combobox, listboxSelector);
};

// --- Applied-filter chips -------------------------------------------------------------
// Chips exist only for filters that are part of the applied request, so these helpers assert
// both the rendered chip row and the exact listings query that a chip action produced.
const chipRow = (page: Page): Locator => page.locator(".applied-filters");
const chipTexts = (page: Page): Locator => page.locator(".filter-chip-text");
const chipRemoveButton = (page: Page, accessibleName: string): Locator =>
  page.getByRole("button", { name: accessibleName, exact: true });
const lastQuery = (queries: string[]): URLSearchParams => new URLSearchParams(queries.at(-1) ?? "");

// The applied state as the address bar holds it: the listings path plus its query, read the same
// way the screen writes it, so a restored link can be compared with the request it produced.
const appliedUrlParams = (page: Page): Record<string, string> =>
  Object.fromEntries(new URL(page.url()).searchParams);
const appliedUrlPathAndQuery = (page: Page): string => {
  const url = new URL(page.url());
  return `${url.pathname}${url.search}`;
};

// A chip renders its localized kind label and the applied value in two spans, so chip text is
// compared with the separator normalized instead of depending on how the markup splits them.
const squashChipText = (value: string): string => normalizeSpaces(value).replace(/\s*:\s*/g, ":");
const expectChipTexts = async (page: Page, expected: string[], message = "applied filter chips") => {
  const actual = (await chipTexts(page).allInnerTexts()).map(squashChipText);
  expect(actual, message).toEqual(expected.map(squashChipText));
};

// 40 listings in which every filter excludes a different slice of the catalog: make/model,
// location, both year bounds, both mileage bounds, fuel, transmission, and body type all stay
// independent, so applying the whole set still leaves two result pages and removing one bound
// visibly widens the result set. The chip tests rely on these counts: all nine filters that
// `applyEveryFilter` applies match 9 listings, dropping mileage-to matches 13, dropping fuel as
// well matches 17, and clearing every filter matches all 40. Body type cycles over three choices
// so a body selection is a real slice, but `applyEveryFilter` leaves it unset to keep those counts.
const createChipFixture = (): ListingCard[] =>
  Array.from({ length: 40 }, (_, index): ListingCard => {
    const id = index + 1;
    return {
      id,
      make: id % 10 === 0 ? "BMW" : "Tesla",
      model: id % 9 === 0 ? "Model Y" : "Model 3",
      trimOrVariant: "Base",
      year: 2000 + id,
      price: 20000 + id,
      originalCurrencyCode: "USD",
      mileage: ((id * 3) % 25 + 1) * 1000,
      fuelType: id % 7 === 0 ? "Petrol" : "Electric",
      transmission: id % 5 === 0 ? "Manual" : "Automatic",
      bodyType: id % 3 === 0 ? "SUV" : id % 3 === 1 ? "Sedan" : "Hatchback",
      location: id % 11 === 0 ? "Lviv, Ukraine" : "Kyiv, Ukraine",
      imageUrl: null,
      isNew: false,
    };
  });

// 12 listings for the body-type cases. Every row carries the same make/model shape except where a
// test needs a distinguishing value, so the body type is what changes the result set: four SUVs,
// three Sedans, and one each of Wagon, Coupe, Pickup, and Hatchback, plus one row that has no body
// type at all - the shape a pre-migration row keeps after the column is added.
const createBodyTypeFixture = (): ListingCard[] => [
  { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Standard Range", year: 2021, price: 30000, originalCurrencyCode: "USD", mileage: 10000, fuelType: "Electric", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 2, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2022, price: 33000, originalCurrencyCode: "USD", mileage: 11000, fuelType: "Electric", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 3, make: "Tesla", model: "Model 3", trimOrVariant: "Performance", year: 2023, price: 38000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 4, make: "Tesla", model: "Model Y", trimOrVariant: "All-Wheel Drive", year: 2024, price: 41000, originalCurrencyCode: "USD", mileage: 13000, fuelType: "Electric", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 5, make: "Tesla", model: "Model 3", trimOrVariant: "City", year: 2021, price: 18000, originalCurrencyCode: "USD", mileage: 14000, fuelType: "Petrol", transmission: "Automatic", bodyType: "Sedan", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 6, make: "Tesla", model: "Model 3", trimOrVariant: "Comfort", year: 2022, price: 20000, originalCurrencyCode: "USD", mileage: 15000, fuelType: "Electric", transmission: "Automatic", bodyType: "Sedan", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 7, make: "Tesla", model: "Model 3", trimOrVariant: "Style", year: 2023, price: 23000, originalCurrencyCode: "USD", mileage: 16000, fuelType: "Electric", transmission: "Automatic", bodyType: "Sedan", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 8, make: "Tesla", model: "Model 3", trimOrVariant: "Executive", year: 2024, price: 26000, originalCurrencyCode: "USD", mileage: 17000, fuelType: "Electric", transmission: "Manual", bodyType: "Wagon", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 9, make: "BMW", model: "X5", trimOrVariant: "M Sport", year: 2023, price: 52000, originalCurrencyCode: "USD", mileage: 18000, fuelType: "Electric", transmission: "Automatic", bodyType: "Coupe", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 10, make: "BMW", model: "X5", trimOrVariant: "Design", year: 2024, price: 55000, originalCurrencyCode: "USD", mileage: 19000, fuelType: "Electric", transmission: "Automatic", bodyType: "Pickup", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 11, make: "Tesla", model: "Model 3", trimOrVariant: "Vintage", year: 2020, price: 15000, originalCurrencyCode: "USD", mileage: 20000, fuelType: "Electric", transmission: "Automatic", bodyType: null, location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 12, make: "Tesla", model: "Model 3", trimOrVariant: "Classic", year: 2019, price: 14000, originalCurrencyCode: "USD", mileage: 21000, fuelType: "Electric", transmission: "Automatic", bodyType: "Hatchback", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
];

const BODY_TYPE_CHOICES = ["Sedan", "Hatchback", "Wagon", "SUV", "Coupe", "Van", "Pickup"];

const bodyTypeFilter = (page: Page): Locator => page.locator("#listings-body-type-filter");

// A body type is a plain selector: one change is one applied filter and one listings request, and
// no extra action is needed to commit it. Below the desktop breakpoint the control only exists
// inside the modal panel, so the panel is opened first and closed through its own primary action;
// at desktop widths the same selector is already reachable in the sidebar.
const selectBodyType = async (page: Page, value: string, applyName = "Show results"): Promise<void> => {
  const isModal = await openFilterPanelWhenModal(page);
  await bodyTypeFilter(page).selectOption(value);
  if (isModal) {
    await closeFilterPanelWithResults(page, applyName);
  }
};

// The `.metadata` block starts with the model year, so the year column identifies each rendered
// card in DOM order without depending on how the make/model labels are split.
const renderedCardYears = async (page: Page): Promise<string[]> =>
  (await page.locator(".listing-card .metadata span:first-of-type").allInnerTexts()).map(normalizeSpaces);

// 14 listings for the keyword-search tests. Each search case below is chosen so one field is the
// only matching one:
//   make       "toyota" -> 9, 10            model  "leaf" -> 12
//   trim       "m sport" -> 4, 5            location "lviv" -> 5, 8, 12
// "corolla" matches model 9, 10 while "long" matches trim 1, 2.
// 13 and 14 carry SQL wildcard characters: "auto%_group" matches only 13, the wildcard-style
// reading would also match 14 ("AutoZGroup"); "road\%_way" matches only 13 while the wildcard
// reading would also match 14 ("RoadXQWay"). Unfiltered the fixture spans two result pages.
const createSearchFixture = (): ListingCard[] => [
  { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2021, price: 40000, originalCurrencyCode: "USD", mileage: 10000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 2, make: "Tesla", model: "Model Y", trimOrVariant: "Long Range", year: 2022, price: 45000, originalCurrencyCode: "USD", mileage: 20000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 3, make: "Tesla", model: "Model 3", trimOrVariant: "City", year: 2023, price: 42000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Manual", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 4, make: "BMW", model: "X5", trimOrVariant: "M Sport", year: 2023, price: 60000, originalCurrencyCode: "USD", mileage: 30000, fuelType: "Petrol", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 5, make: "BMW", model: "X5", trimOrVariant: "M Sport", year: 2024, price: 62000, originalCurrencyCode: "USD", mileage: 31000, fuelType: "Petrol", transmission: "Manual", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 6, make: "Audi", model: "Q5", trimOrVariant: "Progress", year: 2022, price: 50000, originalCurrencyCode: "USD", mileage: 15000, fuelType: "Diesel", transmission: "Manual", location: "Kyiv Region, Ukraine", imageUrl: null, isNew: false },
  { id: 7, make: "Audi", model: "Q5", trimOrVariant: "Base", year: 2021, price: 48000, originalCurrencyCode: "USD", mileage: 16000, fuelType: "Diesel", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 8, make: "Kia", model: "Rio", trimOrVariant: "Base", year: 2020, price: 20000, originalCurrencyCode: "USD", mileage: 22000, fuelType: "Petrol", transmission: "Manual", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 9, make: "Toyota", model: "Corolla", trimOrVariant: "Hybrid", year: 2023, price: 30000, originalCurrencyCode: "USD", mileage: 18000, fuelType: "Hybrid", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: null, isNew: false },
  { id: 10, make: "Toyota", model: "Corolla", trimOrVariant: "Hybrid", year: 2024, price: 32000, originalCurrencyCode: "USD", mileage: 19000, fuelType: "Hybrid", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: null, isNew: false },
  { id: 11, make: "Honda", model: "Civic", trimOrVariant: "Sport", year: 2022, price: 28000, originalCurrencyCode: "USD", mileage: 21000, fuelType: "Petrol", transmission: "Manual", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 12, make: "Nissan", model: "Leaf", trimOrVariant: "Tekna\\Plus", year: 2021, price: 25000, originalCurrencyCode: "USD", mileage: 9000, fuelType: "Electric", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 13, make: "Auto%_Group", model: "AnyXGroup", trimOrVariant: "Base", year: 2022, price: 15000, originalCurrencyCode: "USD", mileage: 5000, fuelType: "Petrol", transmission: "Manual", location: "Road\\%_Way", imageUrl: null, isNew: false },
  { id: 14, make: "AutoZGroup", model: "Base", trimOrVariant: "RoadXQWay", year: 2022, price: 16000, originalCurrencyCode: "USD", mileage: 6000, fuelType: "Petrol", transmission: "Manual", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
];

// The complete applied-filter set: nine applied values plus a sort order that must never become
// a chip. Every control here applies through its own real path (combobox option, Enter commit,
// or select change). Below the desktop breakpoint these controls live in the modal panel, so the
// panel is opened first and the whole pending range set is committed through Show results; at
// desktop widths the same element is the persistent sidebar and every control is already
// reachable, so no trigger is involved. Callers running under a non-English locale pass that
// locale's name for the panel action.
const applyEveryFilter = async (page: Page, applyName = "Show results"): Promise<void> => {
  // The sort selector belongs to the header and the header is inert while the modal panel is open,
  // so it is applied before the panel opens.
  await page.locator("#listings-sort-filter").selectOption("year-desc");
  await openFilterPanelWhenModal(page);
  await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
  await selectComboboxOption(page, page.locator("#listings-model-filter"), "Model 3");
  await page.locator("#listings-year-from").fill("2003");
  await page.locator("#listings-year-from").press("Enter");
  await page.locator("#listings-year-to").fill("2032");
  await page.locator("#listings-year-to").press("Enter");
  await page.locator("#listings-mileage-from").fill("5000");
  await page.locator("#listings-mileage-from").press("Enter");
  await page.locator("#listings-mileage-to").fill("20000");
  await page.locator("#listings-mileage-to").press("Enter");
  await page.locator("#listings-fuel-filter").selectOption("Electric");
  await page.locator("#listings-transmission-filter").selectOption("Automatic");
  await selectComboboxOption(page, page.locator("#listings-location-filter"), "Kyiv, Ukraine");
  await closeFilterPanelIfOpen(page, applyName);
};

const applyMakeModelLocation = async (page: Page): Promise<void> => {
  await openFilterPanelWhenModal(page);
  await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
  await selectComboboxOption(page, page.locator("#listings-model-filter"), "Model 3");
  await selectComboboxOption(page, page.locator("#listings-location-filter"), "Kyiv, Ukraine");
  await closeFilterPanelIfOpen(page);
};

// --- Responsive filter panel ---------------------------------------------------------------
// Below the 1024px desktop breakpoint the filter controls live in a full-screen modal panel opened
// from the localized trigger; at desktop widths CSS presents the same single panel as the
// persistent left sidebar, so every control is already reachable. `applyEveryFilter` and
// `applyMakeModelLocation` therefore have to be preceded by openFilterPanel at mobile widths.
const filterPanel = (page: Page): Locator => page.locator("#listings-filter-panel");
const filterTrigger = (page: Page): Locator => page.locator(".filter-trigger");
const filterBackdrop = (page: Page): Locator => page.locator(".filter-backdrop");
// The close, Clear, and Show results labels are localized, so the panel-scoped helpers take the
// expected name and always address the panel's own copy of a shared name.
const filterPanelCloseButton = (page: Page, name = "Close filters"): Locator =>
  filterPanel(page).getByRole("button", { name, exact: true });
// The panel action and the chip-row action share the accessible name, so the panel button is
// always addressed through the panel itself.
const panelClearButton = (page: Page, name = "Clear filters"): Locator =>
  filterPanel(page).getByRole("button", { name, exact: true });
const showResultsButton = (page: Page, name = "Show results"): Locator =>
  page.getByRole("button", { name, exact: true });

// True only in the modal layout: the app renders the panel with `is-open` while the mobile modal
// is open, and the desktop sidebar is the same element without that state.
const filterPanelIsOpen = async (page: Page): Promise<boolean> =>
  await filterPanel(page).evaluate(element => element.classList.contains("is-open"));

// Opens the modal only when the current width uses one (the trigger is rendered). At desktop
// widths the same panel is the persistent sidebar and every control is already reachable.
const openFilterPanelWhenModal = async (page: Page): Promise<boolean> => {
  if (!(await filterTrigger(page).isVisible())) {
    return false;
  }

  await openFilterPanel(page);
  return true;
};

const closeFilterPanelIfOpen = async (page: Page, applyName = "Show results"): Promise<void> => {
  if (!(await filterPanelIsOpen(page))) {
    return;
  }

  await closeFilterPanelWithResults(page, applyName);
};

// Reports the element hit-testing finds at the centre of the given selector, or null when some
// other layer covers it. Used to prove a control is actually reachable, not merely painted.
const ownerAtElementCenter = async (page: Page, selector: string): Promise<string | null> =>
  await page.evaluate((target: string) => {
    const element = document.querySelector(target);
    if (!(element instanceof HTMLElement)) {
      return null;
    }

    const bounds = element.getBoundingClientRect();
    const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    if (!(hit instanceof Element)) {
      return null;
    }

    return hit === element || element.contains(hit) ? (hit.id || hit.className.toString()) : null;
  }, selector);

const expectFilterPanelClosed = async (page: Page): Promise<void> => {
  await expect(filterPanel(page)).toBeHidden();
  await expect(filterTrigger(page)).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".filter-backdrop")).toHaveCount(0);
};

const openFilterPanel = async (page: Page): Promise<void> => {
  await expect(filterTrigger(page)).toBeVisible();
  await filterTrigger(page).click();
  await expect(filterPanel(page)).toBeVisible();
  await expect(filterTrigger(page)).toHaveAttribute("aria-expanded", "true");
  // Opening moves focus into the panel itself, so the dialog is announced before its controls.
  await expect(filterPanel(page)).toBeFocused();
};

// The primary action label is localized, so callers in a non-English locale pass that locale's name.
const closeFilterPanelWithResults = async (page: Page, applyName = "Show results"): Promise<void> => {
  await showResultsButton(page, applyName).click();
  await expectFilterPanelClosed(page);
  // Closing returns focus to the trigger that opened the panel.
  await expect(filterTrigger(page)).toBeFocused();
};

test.describe("Listings screen", () => {
  test("header shows result count and default sort selector", async ({ page }) => {
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    expect(normalizeSpaces(await page.locator(".result-count").innerText())).toBe("8 results");
    const sortFilter = page.getByRole("combobox", { name: "Sort listings" });
    await expect(sortFilter.locator("option")).toHaveText([
      "Default order",
      "Newest first",
      "Oldest first",
      "Lowest mileage first",
      "Highest mileage first",
    ]);
    await expect(sortFilter).toHaveValue("");
    await expect(sortFilter.locator("option:checked")).toHaveText("Default order");
    await expect(page.locator("#listings-fuel-filter option")).toHaveText(["All fuels", "Petrol", "Diesel", "Electric", "Hybrid"]);
    await expect(page.locator("#listings-transmission-filter option")).toHaveText(["All transmissions", "Automatic", "Manual"]);
    // The body type selector carries one unset entry plus every defined choice, in enum order.
    await expect(bodyTypeFilter(page), "body type selector stays independent of the seeded catalog")
      .toHaveCount(1);
    await expect(bodyTypeFilter(page).locator("option")).toHaveText(["All body types", ...BODY_TYPE_CHOICES]);
    await expect(bodyTypeFilter(page)).toHaveValue("");
  });

  test("back button returns home", async ({ page }) => {
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await page.locator("button.back-button").click();
    await expect(page).toHaveURL(/^\S+\/$/);
  });

  test("seven seed covers load and decode, and the seed listing with no photo shows its placeholder", async ({ page }) => {
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const images = await page.locator(".listings-content img").all();
    // Development seed listing 5 (Volkswagen Tiguan) carries no photo at all, so its card is the
    // published no-image state. The other seven cards show their own ordered cover.
    expect(images.length).toBe(7);
    for (const image of images) {
      const src = await image.getAttribute("src");
      expect(src).toContain("/images/vehicles/");
    }

    await expect.poll(pollLoadedImages(page, ".listings-content img"), "decoded .listings-content images").toBe(7);

    await expect(page.locator("#listing-card-5 img")).toHaveCount(0);
    await expect(page.locator("#listing-card-5 .image-placeholder")).toBeVisible();
  });

  test("make selector filters, keeps options, and clears with all makes", async ({ page }) => {
    const allListings: ListingCard[] = [
      {
        id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range",
        year: 2023, price: 45000, originalCurrencyCode: "USD", mileage: 12000,
        fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true,
      },
      {
        id: 2, make: "BMW", model: "X5", trimOrVariant: "xDrive40i",
        year: 2022, price: 62000, originalCurrencyCode: "USD", mileage: 25000,
        fuelType: "Petrol", transmission: "Automatic", location: "Lviv, Ukraine",
        imageUrl: "/images/vehicles/bmw-x5.svg", isNew: false,
      },
      {
        id: 3, make: "Tesla", model: "Model Y", trimOrVariant: "Performance",
        year: 2024, price: 52000, originalCurrencyCode: "USD", mileage: 3000,
        fuelType: "Electric", transmission: "Automatic", location: "Odesa, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true,
      },
    ];
    const requestedMakes: Array<string | null> = [];

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      requestedMakes.push(make);

      if (make === "BMW") {
        await route.fulfill({ json: createPagedResponse([], pageNumber, pageSize) });
        return;
      }

      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const makeFilter = page.locator("#listings-make-filter");
    await expect(makeFilter).toBeEnabled();
    await makeFilter.click();
    await expect(page.locator("#listings-make-options [role='option']")).toHaveText(["All makes", "BMW", "Tesla"]);
    await makeFilter.press("Escape");

    await selectComboboxOption(page, makeFilter, "Tesla");
    await expect(page.locator(".listing-card")).toHaveCount(2);
    await expect(page.locator(".make-label")).toHaveText(["Tesla", "Tesla"]);

    await selectComboboxOption(page, makeFilter, "BMW");
    await expect(page.locator(".listing-card")).toHaveCount(0);
    await expect(page.locator(".browsing-feedback")).toContainText(/no results/i);

    await selectComboboxOption(page, makeFilter, "All makes");
    await expect(page.locator(".listing-card")).toHaveCount(3);
    await expect(page.locator(".make-label")).toHaveText(["Tesla", "BMW", "Tesla"]);

    expect(requestedMakes).toContain("Tesla");
    expect(requestedMakes).toContain("BMW");
    expect(requestedMakes.filter((value) => value === null).length).toBeGreaterThan(0);
  });

  test("make options failure is visible and retryable", async ({ page }) => {
    const allListings: ListingCard[] = [
      {
        id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range",
        year: 2023, price: 45000, originalCurrencyCode: "USD", mileage: 12000,
        fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true,
      },
    ];
    let makeOptionsAttempts = 0;

    await page.route("**/api/listings/makes", async route => {
      makeOptionsAttempts++;
      if (makeOptionsAttempts === 1) {
        await route.fulfill({ status: 503, json: {} });
        return;
      }

      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const sort = url.searchParams.get("sort");
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await expect(page.locator(".make-options-error")).toContainText(/unable to load make options/i);
    await page.locator(".make-options-error button").click();
    await expect(page.locator(".make-options-error")).toHaveCount(0);
    await page.locator("#listings-make-filter").click();
    await expect(page.locator("#listings-make-options [role='option']")).toHaveText(["All makes", "Tesla"]);
    expect(makeOptionsAttempts).toBeGreaterThanOrEqual(2);
  });

  test("make and sort compose, preserve selections, and honor year tie-breakers", async ({ page }) => {
    const allListings: ListingCard[] = [
      {
        id: 1, make: "Tesla", model: "Alpha", trimOrVariant: "Long Range",
        year: 2024, price: 45000, originalCurrencyCode: "USD", mileage: 12000,
        fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true,
      },
      {
        id: 2, make: "Tesla", model: "Bravo", trimOrVariant: "Base",
        year: 2022, price: 35000, originalCurrencyCode: "USD", mileage: 25000,
        fuelType: "Electric", transmission: "Automatic", location: "Lviv, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: false,
      },
      {
        id: 3, make: "Tesla", model: "Charlie", trimOrVariant: "Plaid",
        year: 2024, price: 65000, originalCurrencyCode: "USD", mileage: 9000,
        fuelType: "Electric", transmission: "Automatic", location: "Odesa, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true,
      },
      {
        id: 4, make: "BMW", model: "Delta", trimOrVariant: "xDrive40i",
        year: 2025, price: 72000, originalCurrencyCode: "USD", mileage: 3000,
        fuelType: "Petrol", transmission: "Automatic", location: "Dnipro, Ukraine",
        imageUrl: "/images/vehicles/bmw-x5.svg", isNew: true,
      },
      {
        id: 5, make: "Tesla", model: "Echo", trimOrVariant: "Performance",
        year: 2023, price: 53000, originalCurrencyCode: "USD", mileage: 11000,
        fuelType: "Electric", transmission: "Automatic", location: "Kharkiv, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: false,
      },
    ];
    const requested = new Array<{ make: string | null; model: string | null; sort: string | null; page: number }>();

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      requested.push({ make, model, sort, page: pageNumber });

      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const makeFilter = page.locator("#listings-make-filter");
    const sortFilter = page.locator("#listings-sort-filter");

    await selectComboboxOption(page, makeFilter, "Tesla");
    await expect(page.locator(".model-heading")).toHaveText([
      "Alpha Long Range",
      "Bravo Base",
      "Charlie Plaid",
      "Echo Performance",
    ]);
    await expect(sortFilter).toHaveValue("");

    await sortFilter.selectOption("year-desc");
    await expect(makeFilter).toHaveValue("Tesla");
    await expect(page.locator(".model-heading")).toHaveText([
      "Alpha Long Range",
      "Charlie Plaid",
      "Echo Performance",
      "Bravo Base",
    ]);

    await selectComboboxOption(page, makeFilter, "All makes");
    await expect(sortFilter).toHaveValue("year-desc");
    await expect(page.locator(".model-heading")).toHaveText([
      "Delta xDrive40i",
      "Alpha Long Range",
      "Charlie Plaid",
      "Echo Performance",
      "Bravo Base",
    ]);

    await selectComboboxOption(page, makeFilter, "Tesla");
    await sortFilter.selectOption("");
    await expect(makeFilter).toHaveValue("Tesla");
    await expect(page.locator(".model-heading")).toHaveText([
      "Alpha Long Range",
      "Bravo Base",
      "Charlie Plaid",
      "Echo Performance",
    ]);

    expect(requested.some((item) => item.make === "Tesla" && item.sort === "year-desc" && item.page === 1)).toBe(true);
    expect(requested.some((item) => item.make === null && item.sort === "year-desc" && item.page === 1)).toBe(true);
  });

  // A catalog for the mileage-ordering cases: three listings tie on 15000 km and two on 3000 km,
  // so both directions show the ID tie-breaker on the rendered cards.
  const createMileageTieFixture = (): ListingCard[] => [
    { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Tie A", year: 2021, price: 40000, originalCurrencyCode: "USD", mileage: 15000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
    { id: 2, make: "Tesla", model: "Model Y", trimOrVariant: "Low A", year: 2022, price: 45000, originalCurrencyCode: "USD", mileage: 3000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
    { id: 3, make: "Tesla", model: "Model S", trimOrVariant: "Tie B", year: 2023, price: 50000, originalCurrencyCode: "USD", mileage: 15000, fuelType: "Electric", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
    { id: 4, make: "Tesla", model: "Model X", trimOrVariant: "Lowest", year: 2024, price: 55000, originalCurrencyCode: "USD", mileage: 2000, fuelType: "Electric", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: null, isNew: false },
    { id: 5, make: "Tesla", model: "Roadster", trimOrVariant: "Tie C", year: 2025, price: 60000, originalCurrencyCode: "USD", mileage: 15000, fuelType: "Electric", transmission: "Manual", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
    { id: 6, make: "BMW", model: "X5", trimOrVariant: "Mid", year: 2020, price: 62000, originalCurrencyCode: "USD", mileage: 9000, fuelType: "Petrol", transmission: "Automatic", location: "Kharkiv, Ukraine", imageUrl: null, isNew: false },
    { id: 7, make: "BMW", model: "X3", trimOrVariant: "Low B", year: 2019, price: 38000, originalCurrencyCode: "USD", mileage: 3000, fuelType: "Diesel", transmission: "Manual", location: "Dnipro, Ukraine", imageUrl: null, isNew: false },
    { id: 8, make: "Audi", model: "Q5", trimOrVariant: "Highest", year: 2018, price: 43000, originalCurrencyCode: "USD", mileage: 20000, fuelType: "Diesel", transmission: "Automatic", location: "Poltava, Ukraine", imageUrl: null, isNew: false },
  ];

  test("mileage sort orders both directions and breaks equal mileage by listing id", async ({ page }) => {
    const allListings = createMileageTieFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const sortFilter = page.getByRole("combobox", { name: "Sort listings" });
    const modelHeadings = page.locator(".listing-card .model-heading");

    // No sort requested means the default listing ID order.
    await expect(modelHeadings).toHaveText([
      "Model 3 Tie A", "Model Y Low A", "Model S Tie B", "Model X Lowest",
      "Roadster Tie C", "X5 Mid", "X3 Low B", "Q5 Highest",
    ]);
    expect(lastQuery(requestedQueries).has("sort")).toBe(false);

    await sortFilter.selectOption("mileage-asc");
    await expect(sortFilter).toHaveValue("mileage-asc");
    expect(lastQuery(requestedQueries).get("sort")).toBe("mileage-asc");
    await expect(modelHeadings).toHaveText([
      "Model X Lowest", "Model Y Low A", "X3 Low B", "X5 Mid",
      "Model 3 Tie A", "Model S Tie B", "Roadster Tie C", "Q5 Highest",
    ]);

    await sortFilter.selectOption("mileage-desc");
    await expect(sortFilter).toHaveValue("mileage-desc");
    expect(lastQuery(requestedQueries).get("sort")).toBe("mileage-desc");
    await expect(modelHeadings).toHaveText([
      "Q5 Highest", "Model 3 Tie A", "Model S Tie B", "Roadster Tie C",
      "X5 Mid", "Model Y Low A", "X3 Low B", "Model X Lowest",
    ]);

    // Returning to the default order restores ID ordering, and the mileage modes stay available.
    await sortFilter.selectOption("");
    await expect(sortFilter).toHaveValue("");
    await expect(modelHeadings).toHaveText([
      "Model 3 Tie A", "Model Y Low A", "Model S Tie B", "Model X Lowest",
      "Roadster Tie C", "X5 Mid", "X3 Low B", "Q5 Highest",
    ]);
  });

  // Ten applied-result listings span two pages, so a sort change has a real page 2 to leave.
  const createMileagePagingFixture = (): ListingCard[] => {
    const mileages = [30000, 1000, 25000, 7000, 20000, 10000, 15000, 5000, 12000, 18000];
    const letters = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
    const teslaListings = mileages.map((mileage, index): ListingCard => ({
      id: index + 1,
      make: "Tesla",
      model: "Model 3",
      trimOrVariant: `Long Range ${letters[index]}`,
      year: 2018 + index,
      price: 30000 + index * 1000,
      originalCurrencyCode: "USD",
      mileage,
      fuelType: "Electric",
      transmission: "Automatic",
      location: "Kyiv, Ukraine",
      imageUrl: null,
      isNew: false,
    }));

    return [
      ...teslaListings,
      { id: 11, make: "BMW", model: "X5", trimOrVariant: "Long Range K", year: 2021, price: 60000, originalCurrencyCode: "USD", mileage: 4000, fuelType: "Petrol", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
      { id: 12, make: "BMW", model: "X3", trimOrVariant: "Long Range L", year: 2022, price: 40000, originalCurrencyCode: "USD", mileage: 6000, fuelType: "Diesel", transmission: "Manual", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
    ];
  };

  test("mileage sort keeps every applied filter and search and restarts the result set on page 1", async ({ page }) => {
    const allListings = createMileagePagingFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const sortFilter = page.getByRole("combobox", { name: "Sort listings" });
    const modelHeadings = page.locator(".listing-card .model-heading");
    const pageIndicator = page.locator(".pagination-indicator");

    await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
    await page.locator("#listings-search-input").fill("long");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.locator("#listings-mileage-from").fill("5000");
    await page.locator("#listings-mileage-from").press("Enter");

    await expect(page.locator(".result-count")).toHaveText("9 results");
    await expectChipTexts(page, ["Search: long", "Make: Tesla", "Mileage from (km): 5000"]);
    await expect(pageIndicator).toHaveText("Page 1 of 2");

    await page.getByRole("button", { name: "Next" }).click();
    await expect(pageIndicator).toHaveText("Page 2 of 2");
    expect(lastQuery(requestedQueries).get("page")).toBe("2");

    await sortFilter.selectOption("mileage-desc");
    await expect(sortFilter).toHaveValue("mileage-desc");
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      make: "Tesla", q: "long", mileageFrom: "5000", sort: "mileage-desc", page: "1",
    });
    await expect(page.locator(".result-count")).toHaveText("9 results");
    await expectChipTexts(page, ["Search: long", "Make: Tesla", "Mileage from (km): 5000"]);
    await expect(modelHeadings).toHaveText([
      "Model 3 Long Range A", "Model 3 Long Range C", "Model 3 Long Range E", "Model 3 Long Range J",
      "Model 3 Long Range G", "Model 3 Long Range I", "Model 3 Long Range F", "Model 3 Long Range D",
    ]);

    await page.getByRole("button", { name: "Next" }).click();
    await expect(modelHeadings).toHaveText(["Model 3 Long Range H"]);

    await sortFilter.selectOption("mileage-asc");
    await expect(sortFilter).toHaveValue("mileage-asc");
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      make: "Tesla", q: "long", mileageFrom: "5000", sort: "mileage-asc", page: "1",
    });
    await expect(modelHeadings).toHaveText([
      "Model 3 Long Range H", "Model 3 Long Range D", "Model 3 Long Range F", "Model 3 Long Range I",
      "Model 3 Long Range G", "Model 3 Long Range J", "Model 3 Long Range E", "Model 3 Long Range C",
    ]);
  });

  test("390px mileage sort keeps the selector inside the viewport and reorders the cards", async ({ page }) => {
    const allListings = createMileageTieFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 390, height: 844 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const sortFilter = page.getByRole("combobox", { name: "Sort listings" });
    const bounds = await sortFilter.boundingBox();
    expect(bounds, "sort selector is laid out at 390px").not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);

    await sortFilter.selectOption("mileage-asc");
    await expect(sortFilter.locator("option:checked")).toHaveText("Lowest mileage first");
    await expect(page.locator(".listing-card .model-heading").first()).toHaveText("Model X Lowest");
    expect(await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth)),
      "mileage sort horizontal overflow at 390px").toBe(0);

    await sortFilter.selectOption("mileage-desc");
    await expect(sortFilter.locator("option:checked")).toHaveText("Highest mileage first");
    await expect(page.locator(".listing-card .model-heading").first()).toHaveText("Q5 Highest");
    expect(await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth)),
      "mileage sort horizontal overflow at 390px").toBe(0);
  });

  test("390px paging preserves controls and resets page on sort and make changes", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    const longMake = "Straßenfahrzeugmanufaktur-International";
    const allListings: ListingCard[] = [
      { id: 1, make: longMake, model: "Tiguan", trimOrVariant: "R-Line", year: 2022, price: 35000, originalCurrencyCode: "USD", mileage: 18000, fuelType: "Diesel", transmission: "Automatic", location: "Kharkiv, Ukraine", imageUrl: "/images/vehicles/vw-tiguan.svg", isNew: false },
      { id: 2, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2023, price: 45000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
      { id: 3, make: "BMW", model: "X5", trimOrVariant: "xDrive40i", year: 2021, price: 62000, originalCurrencyCode: "USD", mileage: 25000, fuelType: "Petrol", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: "/images/vehicles/bmw-x5.svg", isNew: false },
      { id: 4, make: "Tesla", model: "Model Y", trimOrVariant: "Performance", year: 2024, price: 52000, originalCurrencyCode: "USD", mileage: 3000, fuelType: "Electric", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
      { id: 5, make: "Audi", model: "Q5", trimOrVariant: "S line", year: 2020, price: 43000, originalCurrencyCode: "USD", mileage: 41000, fuelType: "Diesel", transmission: "Automatic", location: "Dnipro, Ukraine", imageUrl: "/images/vehicles/default.svg", isNew: false },
      { id: 6, make: "Tesla", model: "Model S", trimOrVariant: "Plaid", year: 2024, price: 89000, originalCurrencyCode: "USD", mileage: 6000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
      { id: 7, make: "Ford", model: "Mustang", trimOrVariant: "GT", year: 2019, price: 39000, originalCurrencyCode: "USD", mileage: 50000, fuelType: "Petrol", transmission: "Manual", location: "Kharkiv, Ukraine", imageUrl: "/images/vehicles/default.svg", isNew: false },
      { id: 8, make: "Tesla", model: "Model X", trimOrVariant: "Long Range", year: 2023, price: 79000, originalCurrencyCode: "USD", mileage: 10000, fuelType: "Electric", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: false },
      { id: 9, make: "Mazda", model: "CX-5", trimOrVariant: "Touring", year: 2022, price: 31000, originalCurrencyCode: "USD", mileage: 22000, fuelType: "Petrol", transmission: "Automatic", location: "Poltava, Ukraine", imageUrl: "/images/vehicles/default.svg", isNew: false },
      { id: 10, make: "Tesla", model: "Roadster", trimOrVariant: "Base", year: 2025, price: 120000, originalCurrencyCode: "USD", mileage: 1200, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
    ];

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const makeFilter = page.locator("#listings-make-filter");
    const sortFilter = page.getByRole("combobox", { name: "Sort listings" });
    const pageIndicator = page.locator(".pagination-indicator");
    const nextButton = page.getByRole("button", { name: "Next" });
    const previousButton = page.getByRole("button", { name: "Previous" });
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();

    const assertControlsWithinViewport = async () => {
      const sortBounds = await sortFilter.boundingBox();
      const triggerBounds = await filterTrigger(page).boundingBox();
      const pagerBounds = await page.locator(".pagination-controls").boundingBox();

      expect(sortBounds).not.toBeNull();
      expect(triggerBounds).not.toBeNull();
      expect(pagerBounds).not.toBeNull();

      for (const bounds of [sortBounds!, triggerBounds!, pagerBounds!]) {
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport!.width);
      }
    };

    await expect(pageIndicator).toHaveText("Page 1 of 2");
    await expect(previousButton).toBeDisabled();
    await expect(nextButton).toBeEnabled();
    await assertControlsWithinViewport();

    await nextButton.click();
    await expect(pageIndicator).toHaveText("Page 2 of 2");
    await expect(previousButton).toBeEnabled();
    await expect(nextButton).toBeDisabled();

    await sortFilter.selectOption("year-desc");
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    await expect(sortFilter).toHaveValue("year-desc");

    await nextButton.click();
    await expect(pageIndicator).toHaveText("Page 2 of 2");

    // The make control lives in the full-screen panel at this width, and the panel keeps its own
    // scroll area so the page behind it never scrolls.
    await openFilterPanel(page);
    const makeBounds = await makeFilter.boundingBox();
    expect(makeBounds).not.toBeNull();
    expect(makeBounds!.x).toBeGreaterThanOrEqual(0);
    expect(makeBounds!.x + makeBounds!.width).toBeLessThanOrEqual(viewport!.width);

    await selectComboboxOption(page, makeFilter, longMake);
    await expect(pageIndicator).toHaveText("Page 1 of 1");
    await expect(page.locator(".listing-card")).toHaveCount(1);
    await expect(page.locator(".make-label")).toHaveText(longMake);
    await expect(nextButton).toBeDisabled();

    await selectComboboxOption(page, makeFilter, "All makes");
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    await closeFilterPanelWithResults(page);
    await expect(sortFilter).toHaveValue("year-desc");
    await assertControlsWithinViewport();
  });

  test("390px combobox typing does not fetch listings, Enter applies, and Escape restores", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    const allListings: ListingCard[] = [
      {
        id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range",
        year: 2024, price: 45000, originalCurrencyCode: "USD", mileage: 12000,
        fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true,
      },
      {
        id: 2, make: "Tesla", model: "Model Y", trimOrVariant: "Performance",
        year: 2023, price: 52000, originalCurrencyCode: "USD", mileage: 8000,
        fuelType: "Electric", transmission: "Automatic", location: "Lviv, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: false,
      },
      {
        id: 3, make: "Volkswagen", model: "Tiguan", trimOrVariant: "R-Line",
        year: 2022, price: 33000, originalCurrencyCode: "USD", mileage: 25000,
        fuelType: "Diesel", transmission: "Automatic", location: "Dnipro, Ukraine",
        imageUrl: "/images/vehicles/vw-tiguan.svg", isNew: false,
      },
    ];
    let listingsRequests = 0;

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);
    await page.route("**/api/listings/page*", async route => {
      listingsRequests++;
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
    await expect(page.locator(".listing-card")).toHaveCount(3);

    // At this width the make and model comboboxes live in the modal filter panel.
    await openFilterPanel(page);

    const makeFilter = page.locator("#listings-make-filter");
    const initialRequestCount = listingsRequests;

    await makeFilter.click();
    await makeFilter.fill("tes");
    await expect(page.locator("#listings-make-options [role='option']")).toContainText(["Tesla"]);
    expect(listingsRequests).toBe(initialRequestCount);

    await makeFilter.press("ArrowDown");
    await makeFilter.press("Enter");
    await expect.poll(() => listingsRequests).toBe(initialRequestCount + 1);
    await expect(makeFilter).toHaveValue("Tesla");
    await expect(page.locator(".listing-card")).toHaveCount(2);

    const afterMakeApplyRequestCount = listingsRequests;
    await makeFilter.click();
    await makeFilter.fill("vol");
    expect(listingsRequests).toBe(afterMakeApplyRequestCount);
    await makeFilter.press("Escape");
    await expect(makeFilter).toHaveValue("Tesla");
    expect(listingsRequests).toBe(afterMakeApplyRequestCount);

    const modelFilter = page.locator("#listings-model-filter");
    await expect(modelFilter).toBeVisible();
    await expect(modelFilter).toBeEnabled();

    const beforeModelSelectRequestCount = listingsRequests;
    await modelFilter.click();
    await modelFilter.fill("3");
    await expect(page.locator("#listings-model-options [role='option']")).toContainText(["Model 3"]);
    expect(listingsRequests).toBe(beforeModelSelectRequestCount);

    await modelFilter.press("ArrowDown");
    await modelFilter.press("Enter");
    await expect.poll(() => listingsRequests).toBe(beforeModelSelectRequestCount + 1);
    await expect(modelFilter).toHaveValue("Model 3");
    await expect(page.locator(".listing-card")).toHaveCount(1);

    const afterModelApplyRequestCount = listingsRequests;
    await modelFilter.click();
    await modelFilter.fill("zzz");
    expect(listingsRequests).toBe(afterModelApplyRequestCount);
    await modelFilter.press("Escape");
    await expect(modelFilter).toHaveValue("Model 3");
    expect(listingsRequests).toBe(afterModelApplyRequestCount);

    await selectComboboxOption(page, makeFilter, "Volkswagen");
    await expect(page.locator(".listing-card")).toHaveCount(1);
    await expect(page.locator("#listings-model-filter")).toHaveValue("");
  });

  test("make selection loads listings immediately while model options stay independent", async ({ page }) => {
    const allListings: ListingCard[] = [
      {
        id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range",
        year: 2023, price: 45000, originalCurrencyCode: "USD", mileage: 12000,
        fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true,
      },
      {
        id: 2, make: "BMW", model: "X5", trimOrVariant: "xDrive40i",
        year: 2024, price: 62000, originalCurrencyCode: "USD", mileage: 9000,
        fuelType: "Petrol", transmission: "Automatic", location: "Lviv, Ukraine",
        imageUrl: "/images/vehicles/bmw-x5.svg", isNew: true,
      },
      {
        id: 3, make: "Tesla", model: "Model Y", trimOrVariant: "Performance",
        year: 2024, price: 52000, originalCurrencyCode: "USD", mileage: 3000,
        fuelType: "Electric", transmission: "Automatic", location: "Odesa, Ukraine",
        imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true,
      },
      {
        id: 4, make: "BMW", model: "i4", trimOrVariant: "M50",
        year: 2022, price: 58000, originalCurrencyCode: "USD", mileage: 15000,
        fuelType: "Electric", transmission: "Automatic", location: "Dnipro, Ukraine",
        imageUrl: "/images/vehicles/default.svg", isNew: false,
      },
    ];
    const listingsRequests = new Array<{ make: string | null; model: string | null }>();
    let resolveTeslaModelRequest: (() => void) | null = null;
    const teslaModelRequestGate = new Promise<void>(resolve => {
      resolveTeslaModelRequest = resolve;
    });
    let bmwModelOptionsRequests = 0;

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      listingsRequests.push({ make, model });
      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });
    await page.route("**/api/listings/models*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      if (make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      if (make === "Tesla") {
        await teslaModelRequestGate;
        await route.fulfill({ json: createModelOptions(allListings, make) });
        return;
      }

      if (make === "BMW") {
        bmwModelOptionsRequests++;
        if (bmwModelOptionsRequests === 1) {
          await route.fulfill({ status: 503, json: {} });
          return;
        }
      }

      await route.fulfill({ json: createModelOptions(allListings, make) });
    });
    await mockLocationOptions(page, allListings);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const makeFilter = page.locator("#listings-make-filter");
    await selectComboboxOption(page, makeFilter, "Tesla");
    await expect.poll(() => listingsRequests.filter(request => request.make === "Tesla").length).toBe(1);

    await selectComboboxOption(page, makeFilter, "BMW");
    await expect.poll(() => listingsRequests.filter(request => request.make === "BMW").length).toBe(1);
    await expect(page.locator(".listing-card")).toHaveCount(2);
    await expect(page.locator(".make-label")).toHaveText(["BMW", "BMW"]);
    await expect(page.locator(".model-options-error")).toContainText(/unable to load model options/i);

    const listingsRequestsBeforeRetry = listingsRequests.length;
    resolveTeslaModelRequest?.();
    await expect.poll(() => listingsRequests.filter(request => request.make === "BMW").length).toBe(1);
    await expect.poll(() => listingsRequests.length).toBe(listingsRequestsBeforeRetry);

    await page.locator(".model-options-error button").click();
    await expect(page.locator(".model-options-error")).toHaveCount(0);
    await expect.poll(() => bmwModelOptionsRequests).toBe(2);
    await expect.poll(() => listingsRequests.length).toBe(listingsRequestsBeforeRetry);

    const modelFilter = page.locator("#listings-model-filter");
    await modelFilter.click();
    await expect(page.locator("#listings-model-options [role='option']")).toHaveText(["All models", "i4", "X5"]);
    await expect(page.getByRole("option", { name: "Model 3", exact: true })).toHaveCount(0);
  });

  test("390px combobox keyboard keeps active option visible and tabs past popup options", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    const allListings: ListingCard[] = [];
    let listingId = 1;
    for (let index = 1; index <= 20; index++) {
      const make = `Make ${index.toString().padStart(2, "0")}`;
      allListings.push({
        id: listingId++,
        make,
        model: "Standard",
        trimOrVariant: "Base",
        year: 2024,
        price: 25000 + index,
        originalCurrencyCode: "USD",
        mileage: 1000 + index,
        fuelType: "Petrol",
        transmission: "Automatic",
        location: "Kyiv, Ukraine",
        imageUrl: "/images/vehicles/default.svg",
        isNew: index % 2 === 0,
      });
    }

    const selectedMake = "Make 18";
    for (let index = 1; index <= 24; index++) {
      allListings.push({
        id: listingId++,
        make: selectedMake,
        model: `Series ${index.toString().padStart(2, "0")}`,
        trimOrVariant: "Base",
        year: 2025,
        price: 40000 + index,
        originalCurrencyCode: "USD",
        mileage: 500 + index,
        fuelType: "Electric",
        transmission: "Automatic",
        location: "Lviv, Ukraine",
        imageUrl: "/images/vehicles/default.svg",
        isNew: true,
      });
    }

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // The panel holds the make and model comboboxes at this width, and the focus trap keeps the
    // Tab walkthrough inside it.
    await openFilterPanel(page);

    const makeFilter = page.locator("#listings-make-filter");
    await makeFilter.click();
    await makeFilter.fill("Make");
    for (let index = 0; index < 16; index++) {
      await makeFilter.press("ArrowDown");
      await expectActiveOptionVisible(page, makeFilter, "#listings-make-options");
    }

    for (let index = 0; index < 6; index++) {
      await makeFilter.press("ArrowUp");
      await expectActiveOptionVisible(page, makeFilter, "#listings-make-options");
    }

    await makeFilter.press("Escape");
    await expect(page.locator("#listings-make-options")).toHaveCount(0);
    await expect(makeFilter).toHaveValue("");

    await makeFilter.press("ArrowUp");
    await expect(page.locator("#listings-make-options")).toHaveCount(1);
    await expectLastOptionHighlightedAndVisible(page, makeFilter, "#listings-make-options", "listings-make-option-");

    await makeFilter.press("Escape");
    await expect(page.locator("#listings-make-options")).toHaveCount(0);

    await selectComboboxOption(page, makeFilter, selectedMake);

    const modelFilter = page.locator("#listings-model-filter");
    await expect(modelFilter).toBeVisible();

    await makeFilter.click();
    await makeFilter.fill("Make");
    await makeFilter.press("Tab");
    await expect(page.locator("#listings-make-options")).toHaveCount(0);
    await expect(modelFilter).toBeFocused();
    await expect(makeFilter).toHaveValue(selectedMake);

    await modelFilter.click();
    await modelFilter.fill("Series");
    for (let index = 0; index < 16; index++) {
      await modelFilter.press("ArrowDown");
      await expectActiveOptionVisible(page, modelFilter, "#listings-model-options");
    }

    for (let index = 0; index < 8; index++) {
      await modelFilter.press("ArrowUp");
      await expectActiveOptionVisible(page, modelFilter, "#listings-model-options");
    }

    await modelFilter.press("Escape");
    await expect(page.locator("#listings-model-options")).toHaveCount(0);
    await expect(modelFilter).toHaveValue("");

    await modelFilter.press("ArrowUp");
    await expect(page.locator("#listings-model-options")).toHaveCount(1);
    await expectLastOptionHighlightedAndVisible(page, modelFilter, "#listings-model-options", "listings-model-option-");

    await modelFilter.press("Enter");
    await expect(modelFilter).not.toHaveValue("");
    await expect(page.locator(".listing-card")).toHaveCount(1);

    await selectComboboxOption(page, modelFilter, "Series 03");
    await expect(modelFilter).toHaveValue("Series 03");
    await expect(page.locator(".listing-card")).toHaveCount(1);

    await modelFilter.click();
    await modelFilter.fill("zzz");
    await modelFilter.press("Escape");
    await expect(modelFilter).toHaveValue("Series 03");

    await modelFilter.click();
    await modelFilter.fill("Series");
    await modelFilter.press("Tab");
    await expect(page.locator("#listings-model-options")).toHaveCount(0);
    await expect(modelFilter).not.toBeFocused();
  });

  test("390px keyboard Next moves focus to results and keeps first card below the sticky header", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    const allListings: ListingCard[] = Array.from({ length: 16 }, (_, index) => ({
      id: index + 1,
      make: index % 2 === 0 ? "Tesla" : "BMW",
      model: `Model ${index + 1}`,
      trimOrVariant: "Base",
      year: 2025 - (index % 4),
      price: 30000 + index,
      originalCurrencyCode: "USD",
      mileage: 5000 + index,
      fuelType: "Petrol",
      transmission: "Automatic",
      location: "Kyiv, Ukraine",
      imageUrl: "/images/vehicles/default.svg",
      isNew: index % 3 === 0,
    }));

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const nextButton = page.getByRole("button", { name: "Next" });
    const pageIndicator = page.locator(".pagination-indicator");
    await expect(pageIndicator).toHaveText("Page 1 of 2");

    await nextButton.scrollIntoViewIfNeeded();
    await nextButton.focus();
    await page.keyboard.press("Enter");

    await expect(pageIndicator).toHaveText("Page 2 of 2");
    await expect(page.locator("#listings-results-heading")).toBeFocused();
    await expect(page.locator(".listings-content .model-heading").first()).toHaveText("Model 9 Base");

    const headerBounds = await page.locator(".page-header").boundingBox();
    const firstCardBounds = await page.locator(".listings-content .listing-card").first().boundingBox();
    expect(headerBounds).not.toBeNull();
    expect(firstCardBounds).not.toBeNull();
    expect(firstCardBounds!.y).toBeGreaterThanOrEqual(headerBounds!.y + headerBounds!.height - 1);
  });

  test("catalog shrink recovery fetches the last valid page once", async ({ page }) => {
    const allListings: ListingCard[] = Array.from({ length: 16 }, (_, index) => ({
      id: index + 1,
      make: "Tesla",
      model: `Model ${index + 1}`,
      trimOrVariant: "Base",
      year: 2024 - (index % 3),
      price: 45000 + index,
      originalCurrencyCode: "USD",
      mileage: 10000 + index,
      fuelType: "Electric",
      transmission: "Automatic",
      location: "Kyiv, Ukraine",
      imageUrl: "/images/vehicles/tesla-model-3.svg",
      isNew: index % 2 === 0,
    }));
    const shrunkListings = allListings.slice(0, 8);
    const requestedPages: number[] = [];
    let catalogShrunk = false;

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      requestedPages.push(pageNumber);

      if (!catalogShrunk && pageNumber === 2) {
        catalogShrunk = true;
      }

      const activeListings = catalogShrunk ? shrunkListings : allListings;
      const filtered = selectByMakeAndModel(activeListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 2");
    await page.getByRole("button", { name: "Next" }).click();

    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 1");
    await expect(page.locator(".listing-card")).toHaveCount(8);
    expect(requestedPages).toEqual([1, 2, 1]);
  });

  test("failed page request preserves make, sort, and page for retry", async ({ page }) => {
    const teslaListings: ListingCard[] = Array.from({ length: 10 }, (_, index) => ({
      id: index + 1,
      make: "Tesla",
      model: `Model ${index + 1}`,
      trimOrVariant: "Base",
      year: 2025 - index,
      price: 50000 + index,
      originalCurrencyCode: "USD",
      mileage: 1000 + index,
      fuelType: "Electric",
      transmission: "Automatic",
      location: "Kyiv, Ukraine",
      imageUrl: "/images/vehicles/tesla-model-3.svg",
      isNew: index % 2 === 0,
    }));
    const allListings: ListingCard[] = [
      ...teslaListings,
      {
        id: 20, make: "BMW", model: "X5", trimOrVariant: "xDrive40i",
        year: 2023, price: 72000, originalCurrencyCode: "USD", mileage: 5000,
        fuelType: "Petrol", transmission: "Automatic", location: "Lviv, Ukraine",
        imageUrl: "/images/vehicles/bmw-x5.svg", isNew: true,
      },
    ];
    const requested = new Array<{ make: string | null; model: string | null; sort: string | null; page: number }>();
    let failedOnce = false;

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      if (model !== null && make === null) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      requested.push({ make, model, sort, page: pageNumber });

      if (!failedOnce && make === "Tesla" && sort === "year-desc" && pageNumber === 2) {
        failedOnce = true;
        await route.fulfill({ status: 503, json: {} });
        return;
      }

      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const makeFilter = page.locator("#listings-make-filter");
    const sortFilter = page.locator("#listings-sort-filter");

    await selectComboboxOption(page, makeFilter, "Tesla");
    await sortFilter.selectOption("year-desc");
    await page.getByRole("button", { name: "Next" }).click();

    await expect(page.getByRole("alert")).toBeVisible();
    await expect(makeFilter).toHaveValue("Tesla");
    await expect(sortFilter).toHaveValue("year-desc");

    await page.getByRole("button", { name: /try again/i }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 2");
    await expect(page.locator(".listing-card")).toHaveCount(2);

    const failedPageRequests = requested.filter((request) =>
      request.make === "Tesla" && request.sort === "year-desc" && request.page === 2);
    expect(failedPageRequests.length).toBeGreaterThanOrEqual(2);
  });

  test("mileage range applies on blur, composes with make and sort, and resets the page", async ({ page }) => {
    const allListings: ListingCard[] = Array.from({ length: 12 }, (_, index) => ({
      id: index + 1,
      make: index % 2 === 0 ? "Tesla" : "BMW",
      model: `Model ${(index + 1).toString()}`,
      trimOrVariant: "Base",
      year: 2025 - (index % 4),
      price: 30000 + index,
      originalCurrencyCode: "USD",
      mileage: 2000 * (index + 1),
      fuelType: "Petrol",
      transmission: "Automatic",
      location: "Kyiv, Ukraine",
      imageUrl: "/images/vehicles/default.svg",
      isNew: index % 3 === 0,
    }));
    const requested: RequestedPage[] = [];
    await mockListingsRoutes(page, allListings, requested);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const mileageFrom = page.locator("#listings-mileage-from");
    const mileageTo = page.locator("#listings-mileage-to");
    const pageIndicator = page.locator(".pagination-indicator");
    const sortFilter = page.locator("#listings-sort-filter");
    const makeFilter = page.locator("#listings-make-filter");

    await expect(page.locator(".listing-card")).toHaveCount(8);
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(pageIndicator).toHaveText("Page 2 of 2");

    // Typing a draft must not fetch listings.
    const requestsBeforeApply = requested.length;
    await mileageFrom.fill("10000");
    expect(requested.length).toBe(requestsBeforeApply);

    // Blur applies the bound, resets the page to 1, and keeps the sort.
    // mileages 2000..24000 -> the 8 listings >= 10000 fit exactly on page 1.
    await mileageTo.click();
    await expect(page.locator(".listing-card")).toHaveCount(8);
    await expect(pageIndicator).toHaveText("Page 1 of 1");
    expect(requested.at(-1)).toEqual({
      page: 1, make: null, model: null, sort: null, mileageFrom: 10000, mileageTo: null, location: null,
    });

    // Enter applies the upper bound; the blur that follows must not fetch again.
    await mileageTo.fill("18000");
    await mileageTo.press("Enter");
    await expect(page.locator(".listing-card")).toHaveCount(5);

    // Clicking outside commits the same normalized bounds without an extra request.
    await page.locator(".mileage-filter-heading").click();

    // The range composes with make and model-year sort.
    await selectComboboxOption(page, makeFilter, "Tesla");
    await expect(page.locator(".listing-card")).toHaveCount(3);
    expect(requested.filter((item) =>
      item.mileageFrom === 10000 && item.mileageTo === 18000 && item.make === null).length).toBe(1);
    await sortFilter.selectOption("year-desc");
    await expect(page.locator(".model-heading")).toHaveText([
      "Model 5 Base",
      "Model 9 Base",
      "Model 7 Base",
    ]);
    expect(requested.at(-1)).toEqual({
      page: 1, make: "Tesla", model: null, sort: "year-desc", mileageFrom: 10000, mileageTo: 18000, location: null,
    });

    // A blank bound clears that bound only.
    await mileageFrom.fill("");
    await mileageFrom.press("Enter");
    await expect(page.locator(".listing-card")).toHaveCount(5);
    await expect(sortFilter).toHaveValue("year-desc");
    expect(requested.at(-1)).toEqual({
      page: 1, make: "Tesla", model: null, sort: "year-desc", mileageFrom: null, mileageTo: 18000, location: null,
    });
  });

  test("invalid mileage input shows an accessible error, sends no request, and keeps the current results", async ({ page }) => {
    const allListings: ListingCard[] = [
      { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2023, price: 45000, originalCurrencyCode: "USD", mileage: 1000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
      { id: 2, make: "BMW", model: "X5", trimOrVariant: "xDrive40i", year: 2022, price: 62000, originalCurrencyCode: "USD", mileage: 5000, fuelType: "Petrol", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: "/images/vehicles/bmw-x5.svg", isNew: false },
      { id: 3, make: "Audi", model: "Q5", trimOrVariant: "S line", year: 2021, price: 43000, originalCurrencyCode: "USD", mileage: 9000, fuelType: "Diesel", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: "/images/vehicles/default.svg", isNew: false },
    ];
    const requested: RequestedPage[] = [];
    await mockListingsRoutes(page, allListings, requested);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
    await expect(page.locator(".listing-card")).toHaveCount(3);

    const mileageFrom = page.locator("#listings-mileage-from");
    const mileageTo = page.locator("#listings-mileage-to");
    const requestsBeforeInvalid = requested.length;

    for (const invalidValue of ["abc", "-100", "12.5", "1e3", "99999999999", "2147483648"]) {
      await mileageFrom.fill(invalidValue);
      await mileageTo.click();
      await expect(page.locator(".mileage-filter-error")).toBeVisible();
      await expect(page.locator(".mileage-filter-error")).toContainText(/whole kilometers/i);
      await expect(mileageFrom).toHaveAttribute("aria-invalid", "true");
      await expect(mileageFrom).toHaveAttribute("aria-describedby", "listings-mileage-error");
      await expect(page.locator(".listing-card")).toHaveCount(3);
      await expect(page.locator(".result-count")).toContainText("3 results");
      expect(requested.length, `invalid mileage draft ${invalidValue}`).toBe(requestsBeforeInvalid);
      await mileageFrom.fill("");
      await mileageTo.press("Escape");
      expect(requested.length, `clearing invalid mileage draft ${invalidValue}`).toBe(requestsBeforeInvalid);
    }

    // Blurring the lower bound while the upper bound is inverted applies the valid
    // lower bound only, then reports the inverted draft without fetching again.
    await mileageFrom.fill("5000");
    await mileageTo.fill("1000");
    await expect(page.locator(".listing-card")).toHaveCount(2);
    expect(requested.at(-1)).toEqual({
      page: 1, make: null, model: null, sort: null, mileageFrom: 5000, mileageTo: null, location: null,
    });
    const requestsAfterValidBound = requested.length;

    await expect(page.locator(".mileage-filter-error")).toContainText(/cannot be greater/i);
    await mileageTo.press("Enter");
    await expect(page.locator(".mileage-filter-error")).toContainText(/cannot be greater/i);
    expect(requested.length).toBe(requestsAfterValidBound);

    // The last valid results stay visible while the draft is invalid.
    await expect(page.locator(".listing-card")).toHaveCount(2);
    await expect(page.locator(".result-count")).toContainText("2 results");

    // Escape discards the invalid draft and restores the applied bounds.
    await mileageTo.press("Escape");
    await expect(mileageFrom).toHaveValue("5000");
    await expect(mileageTo).toHaveValue("");
    await expect(page.locator(".mileage-filter-error")).toHaveCount(0);
    expect(requested.length).toBe(requestsAfterValidBound);

    // The inverted draft is then corrected and applied.
    await mileageTo.fill("8000");
    await mileageTo.press("Enter");
    await expect(page.locator(".mileage-filter-error")).toHaveCount(0);
    await expect(page.locator(".listing-card")).toHaveCount(1);
    expect(requested.length).toBe(requestsAfterValidBound + 1);
    expect(requested.at(-1)).toEqual({
      page: 1, make: null, model: null, sort: null, mileageFrom: 5000, mileageTo: 8000, location: null,
    });
  });

  test("390px mileage Enter applies once, normalizes the draft, and stays in the viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    const allListings: ListingCard[] = Array.from({ length: 6 }, (_, index) => ({
      id: index + 1,
      make: "Tesla",
      model: `Model ${(index + 1).toString()}`,
      trimOrVariant: "Base",
      year: 2024 - index,
      price: 30000 + index,
      originalCurrencyCode: "USD",
      mileage: 3000 * index + 1000,
      fuelType: "Electric",
      transmission: "Automatic",
      location: "Kyiv, Ukraine",
      imageUrl: "/images/vehicles/tesla-model-3.svg",
      isNew: index % 2 === 0,
    }));
    const requested: RequestedPage[] = [];
    await mockListingsRoutes(page, allListings, requested);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // At 390px the mileage range lives in the modal filter panel.
    await openFilterPanel(page);

    const mileageFrom = page.locator("#listings-mileage-from");
    const mileageTo = page.locator("#listings-mileage-to");
    const requestsBeforeApply = requested.length;

    await mileageFrom.fill(" 3000 ");
    expect(requested.length).toBe(requestsBeforeApply);
    await mileageFrom.press("Enter");
    await expect.poll(() => requested.length).toBe(requestsBeforeApply + 1);
    await expect(mileageFrom).toHaveValue("3000");
    await expect(page.locator(".listing-card")).toHaveCount(5);

    // Clicking another element inside the panel blurs the input and re-commits the same
    // normalized bounds without fetching.
    await page.locator(".mileage-filter-heading").click();
    expect(requested.filter((item) =>
      item.mileageFrom === 3000 && item.mileageTo === null && item.sort === null).length).toBe(1);

    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    const overflow = await page.evaluate(
      () => Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    );
    expect(overflow).toBe(0);

    const barBounds = await page.locator(".mileage-filter").boundingBox();
    expect(barBounds).not.toBeNull();
    expect(barBounds!.x).toBeGreaterThanOrEqual(0);
    expect(Math.ceil(barBounds!.x + barBounds!.width)).toBeLessThanOrEqual(viewport!.width);
    expect(Math.ceil(barBounds!.y + barBounds!.height)).toBeLessThanOrEqual(viewport!.height);

    const fromBounds = await mileageFrom.boundingBox();
    const toBounds = await mileageTo.boundingBox();
    expect(fromBounds).not.toBeNull();
    expect(toBounds).not.toBeNull();
    for (const bounds of [fromBounds!, toBounds!]) {
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(Math.ceil(bounds.x + bounds.width)).toBeLessThanOrEqual(viewport!.width);
      expect(bounds.height).toBeGreaterThanOrEqual(40);
      expect(bounds.width).toBeGreaterThanOrEqual(120);
    }
    expect(toBounds!.x).toBeGreaterThan(fromBounds!.x);

    // Show results re-validates the same committed drafts: closing the panel adds no request.
    await closeFilterPanelWithResults(page);
    expect(requested.length).toBe(requestsBeforeApply + 1);

    const sortFilter = page.locator("#listings-sort-filter");
    await sortFilter.selectOption("year-desc");
    await expect(page.locator(".listing-card")).toHaveCount(5);
    expect(requested.at(-1)).toEqual({
      page: 1, make: null, model: null, sort: "year-desc", mileageFrom: 3000, mileageTo: null, location: null,
    });
  });

  test("mileage controls, error text, and geometry are localized for EN, UK, and RU at 390px and 1440px", async ({ page }) => {
    const locales = [
      {
        label: "en",
        preferences: DEFAULT_PREFERENCES,
        group: "Mileage range (km)",
        fromPlaceholder: "From, km",
        toPlaceholder: "To, km",
        fromName: "Mileage from in kilometers",
        toName: "Mileage to in kilometers",
        invalid: /whole kilometers/i,
      },
      {
        label: "uk",
        preferences: { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" },
        group: "Пробіг (км)",
        fromPlaceholder: "Від, км",
        toPlaceholder: "До, км",
        fromName: "Пробіг від у кілометрах",
        toName: "Пробіг до у кілометрах",
        invalid: /цілі кілометри/i,
      },
      {
        label: "ru",
        preferences: { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" },
        group: "Пробег (км)",
        fromPlaceholder: "От, км",
        toPlaceholder: "До, км",
        fromName: "Пробег от в километрах",
        toName: "Пробег до в километрах",
        invalid: /целые километры/i,
      },
    ];

    for (const locale of locales) {
      for (const viewportSize of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewportSize);
        await gotoApp(page, "/listings", ".listings-page");
        await seedPreferences(page, locale.preferences, ".listings-page");
        // Below the desktop breakpoint the mileage group is only reachable through the panel.
        await openFilterPanelWhenModal(page);

        const mileageFrom = page.locator("#listings-mileage-from");
        const mileageTo = page.locator("#listings-mileage-to");

        await expect(page.getByRole("group", { name: locale.group })).toBeVisible();
        await expect(mileageFrom).toHaveAccessibleName(locale.fromName);
        await expect(mileageTo).toHaveAccessibleName(locale.toName);
        await expect(mileageFrom).toHaveAttribute("placeholder", locale.fromPlaceholder);
        await expect(mileageTo).toHaveAttribute("placeholder", locale.toPlaceholder);

        await mileageFrom.fill("abc");
        await expect(page.locator(".mileage-filter-error")).toContainText(locale.invalid);
        await expect(page.getByRole("alert")).toContainText(locale.invalid);
        await mileageFrom.press("Escape");
        await expect(page.locator(".mileage-filter-error")).toHaveCount(0);

        const overflow = await page.evaluate(
          () => Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        );
        expect(overflow, `mileage horizontal overflow for ${locale.label} at ${viewportSize.width}px`).toBe(0);

        for (const selector of [".mileage-filter", "#listings-mileage-from", "#listings-mileage-to"]) {
          const bounds = await page.locator(selector).boundingBox();
          expect(bounds, `${selector} bounds for ${locale.label} at ${viewportSize.width}px`).not.toBeNull();
          expect(bounds!.x).toBeGreaterThanOrEqual(0);
          expect(Math.ceil(bounds!.x + bounds!.width), `${selector} width for ${locale.label}`).toBeLessThanOrEqual(viewportSize.width);
        }

        for (const selector of ["#listings-mileage-from", "#listings-mileage-to"]) {
          const bounds = await page.locator(selector).boundingBox();
          expect(bounds!.height).toBeGreaterThanOrEqual(40);
          expect(bounds!.width).toBeGreaterThanOrEqual(120);
        }
      }
    }
  });

  test("live listings filter selects a seeded make through web proxy and clears", async ({ page }) => {
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const makeFilter = page.locator("#listings-make-filter");
    await selectComboboxOption(page, makeFilter, "Volkswagen");
    await expect(page.locator(".listing-card")).toHaveCount(1);
    await expect(page.locator(".make-label")).toHaveText("Volkswagen");
    expect(normalizeSpaces(await page.locator(".result-count").innerText())).toBe("1 result");

    await selectComboboxOption(page, makeFilter, "All makes");
    await expect(page.locator(".listing-card")).toHaveCount(8);
    expect(normalizeSpaces(await page.locator(".result-count").innerText())).toBe("8 results");
  });

  test("year range filters, resets page, preserves filters, and rejects invalid input locally", async ({ page }) => {
    const allListings: ListingCard[] = [
      { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2019, price: 38000, originalCurrencyCode: "USD", mileage: 61000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: false },
      { id: 2, make: "Tesla", model: "Model 3", trimOrVariant: "Standard", year: 2021, price: 41000, originalCurrencyCode: "USD", mileage: 44000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: false },
      { id: 3, make: "Tesla", model: "Model Y", trimOrVariant: "Long Range", year: 2022, price: 49000, originalCurrencyCode: "USD", mileage: 31000, fuelType: "Electric", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: false },
      { id: 4, make: "Tesla", model: "Model Y", trimOrVariant: "Performance", year: 2023, price: 55000, originalCurrencyCode: "USD", mileage: 18000, fuelType: "Electric", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
      { id: 5, make: "Tesla", model: "Model S", trimOrVariant: "Plaid", year: 2024, price: 92000, originalCurrencyCode: "USD", mileage: 8000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
      { id: 6, make: "BMW", model: "X5", trimOrVariant: "xDrive40i", year: 2020, price: 58000, originalCurrencyCode: "USD", mileage: 52000, fuelType: "Petrol", transmission: "Automatic", location: "Kharkiv, Ukraine", imageUrl: "/images/vehicles/bmw-x5.svg", isNew: false },
      { id: 7, make: "BMW", model: "X5", trimOrVariant: "xDrive30d", year: 2022, price: 61000, originalCurrencyCode: "USD", mileage: 36000, fuelType: "Diesel", transmission: "Automatic", location: "Dnipro, Ukraine", imageUrl: "/images/vehicles/bmw-x5.svg", isNew: false },
      { id: 8, make: "BMW", model: "X3", trimOrVariant: "M40i", year: 2023, price: 54000, originalCurrencyCode: "USD", mileage: 24000, fuelType: "Petrol", transmission: "Automatic", location: "Poltava, Ukraine", imageUrl: "/images/vehicles/default.svg", isNew: false },
      { id: 9, make: "BMW", model: "i4", trimOrVariant: "eDrive40", year: 2024, price: 51000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", location: "Vinnytsia, Ukraine", imageUrl: "/images/vehicles/default.svg", isNew: true },
      { id: 10, make: "Audi", model: "Q5", trimOrVariant: "S line", year: 2018, price: 33000, originalCurrencyCode: "USD", mileage: 88000, fuelType: "Diesel", transmission: "Automatic", location: "Chernihiv, Ukraine", imageUrl: "/images/vehicles/default.svg", isNew: false },
    ];
    const requestedQueries: string[] = [];

    const parseYearParam = (url: URL, name: string): number | null => {
      const raw = normalizeFilter(url.searchParams.get(name));
      if (raw === null) {
        return null;
      }

      const value = Number(raw);
      return Number.isInteger(value) ? value : Number.NaN;
    };

    const filterByYear = (listings: ListingCard[], yearFrom: number | null, yearTo: number | null): ListingCard[] => {
      return listings.filter((listing) =>
        (yearFrom === null || Number.isNaN(yearFrom) || listing.year >= yearFrom) &&
        (yearTo === null || Number.isNaN(yearTo) || listing.year <= yearTo));
    };

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      requestedQueries.push(url.searchParams.toString());

      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const yearFrom = parseYearParam(url, "yearFrom");
      const yearTo = parseYearParam(url, "yearTo");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());

      // Mirrors the API validation for direct callers so the mock cannot hide a client mistake.
      if ((model !== null && make === null)
        || Number.isNaN(yearFrom)
        || Number.isNaN(yearTo)
        || (yearFrom !== null && yearTo !== null && yearFrom > yearTo)) {
        await route.fulfill({ status: 400, json: PROBLEM_DETAILS });
        return;
      }

      const filtered = filterByYear(selectByMakeAndModel(allListings, make, model), yearFrom, yearTo);
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, pageSize) });
    });

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const yearFromInput = page.locator("#listings-year-from");
    const yearToInput = page.locator("#listings-year-to");
    const yearError = page.locator("#listings-year-range-error");
    const pageIndicator = page.locator(".pagination-indicator");
    const nextButton = page.getByRole("button", { name: "Next" });
    const makeFilter = page.locator("#listings-make-filter");
    const modelFilter = page.locator("#listings-model-filter");
    const sortFilter = page.locator("#listings-sort-filter");

    // Applying a filter starts an asynchronous reload. The request log and the result count
    // are read only after these auto-retrying locator assertions confirm that the request was
    // issued and the settled results are rendered, so the test never inspects a stale request
    // or a transient "Loading..." count.
    const expectSettledFilterRequest = async (
      expectedRequestCount: number,
      cardCount: number,
      resultCountText: string,
    ) => {
      await expect.poll(() => requestedQueries.length).toBe(expectedRequestCount);
      await expect(page.locator(".result-count")).toHaveText(resultCountText);
      await expect(page.locator(".listing-card")).toHaveCount(cardCount);
      await expect(page.locator(".listings-page")).toHaveAttribute("data-lacuna-loading", "false");
    };

    await expect(page.getByRole("group", { name: "Model year" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "From year" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "To year" })).toBeVisible();
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    expect(requestedQueries[0]).not.toContain("yearFrom");
    expect(requestedQueries[0]).not.toContain("yearTo");

    // Page 2 first, so that applying a year bound can prove the page reset.
    await nextButton.click();
    await expect(pageIndicator).toHaveText("Page 2 of 2");

    // One-sided lower bound applied with Enter: resets to page 1 and keeps no upper bound.
    const requestsAfterPage2 = requestedQueries.length;
    await yearFromInput.fill("2022");
    await yearFromInput.press("Enter");
    await expectSettledFilterRequest(requestsAfterPage2 + 1, 6, "6 results");
    await expect(pageIndicator).toHaveText("Page 1 of 1");
    let lastQuery = requestedQueries[requestedQueries.length - 1];
    expect(lastQuery).toContain("yearFrom=2022");
    expect(lastQuery).not.toContain("yearTo");
    expect(lastQuery).toContain("page=1");
    // The page reset is real: no page 2 request was ever issued with the new bound.
    expect(requestedQueries.some((query) => query.includes("yearFrom=2022") && query.includes("page=2"))).toBe(false);

    // Upper bound applied with blur: both bounds compose with the existing filters.
    const requestsBeforeUpperBound = requestedQueries.length;
    await yearToInput.fill("2023");
    await yearToInput.blur();
    await expectSettledFilterRequest(requestsBeforeUpperBound + 1, 4, "4 results");
    lastQuery = requestedQueries[requestedQueries.length - 1];
    expect(lastQuery).toContain("yearFrom=2022");
    expect(lastQuery).toContain("yearTo=2023");

    // Make selection keeps the applied year bounds.
    const requestsBeforeMake = requestedQueries.length;
    await selectComboboxOption(page, makeFilter, "Tesla");
    await expectSettledFilterRequest(requestsBeforeMake + 1, 2, "2 results");
    lastQuery = requestedQueries[requestedQueries.length - 1];
    expect(lastQuery).toContain("make=Tesla");
    expect(lastQuery).toContain("yearFrom=2022");
    expect(lastQuery).toContain("yearTo=2023");

    // Sort selection keeps the applied make and year bounds.
    const requestsBeforeSort = requestedQueries.length;
    await sortFilter.selectOption("year-desc");
    await expectSettledFilterRequest(requestsBeforeSort + 1, 2, "2 results");
    await expect(page.locator(".model-heading")).toHaveText(["Model Y Performance", "Model Y Long Range"]);
    lastQuery = requestedQueries[requestedQueries.length - 1];
    expect(lastQuery).toContain("make=Tesla");
    expect(lastQuery).toContain("sort=year-desc");
    expect(lastQuery).toContain("yearFrom=2022");
    expect(lastQuery).toContain("yearTo=2023");

    // Out-of-range input is rejected locally: inline error, no request, last results preserved.
    const requestsBeforeInvalid = requestedQueries.length;
    const cardTextBeforeInvalid = await page.locator(".model-heading").allInnerTexts();
    await yearFromInput.fill("1885");
    await yearFromInput.blur();

    await expect(yearError).toBeVisible();
    expect(normalizeSpaces(await yearError.innerText())).toBe("Enter a year from 1886 to 9999.");
    await expect(yearFromInput).toHaveAttribute("aria-invalid", "true");
    await expect(yearFromInput).toHaveAttribute("aria-describedby", "listings-year-range-error");
    await expect(page.locator(".listings-page")).toHaveAttribute("data-lacuna-loading", "false");
    // A short settle window so that an unexpected request would have appeared in the log.
    await page.waitForTimeout(500);
    expect(requestedQueries.length).toBe(requestsBeforeInvalid);
    expect(await page.locator(".model-heading").allInnerTexts()).toEqual(cardTextBeforeInvalid);
    await expect(yearFromInput).toHaveValue("1885");

    // Inverted bounds are also rejected locally.
    await yearFromInput.fill("2024");
    await yearFromInput.press("Enter");
    await expect(yearError).toBeVisible();
    expect(normalizeSpaces(await yearError.innerText())).toBe("The start year must be earlier than the end year.");
    await expect(yearToInput).toHaveAttribute("aria-invalid", "true");
    await page.waitForTimeout(500);
    expect(requestedQueries.length).toBe(requestsBeforeInvalid);

    // Correcting a bound applies both current bounds and clears the error. The reload is
    // asynchronous, so the count and the final query are inspected only once the settled
    // single-card result is rendered.
    await yearToInput.fill("2025");
    await yearToInput.press("Enter");
    await expect(yearError).toHaveCount(0);
    await expect(yearFromInput).toHaveAttribute("aria-invalid", "false");
    await expect(yearToInput).toHaveAttribute("aria-invalid", "false");
    await expectSettledFilterRequest(requestsBeforeInvalid + 1, 1, "1 result");
    await expect(page.locator(".model-heading")).toHaveText(["Model S Plaid"]);
    lastQuery = requestedQueries[requestedQueries.length - 1];
    expect(lastQuery).toContain("yearFrom=2024");
    expect(lastQuery).toContain("yearTo=2025");
    expect(lastQuery).toContain("make=Tesla");
    expect(lastQuery).toContain("sort=year-desc");
    expect(lastQuery).toContain("page=1");

    // Clearing only the lower bound leaves a one-sided upper bound applied.
    const requestsAfterCorrectedRange = requestedQueries.length;
    await yearFromInput.fill("");
    await yearFromInput.press("Enter");
    await expectSettledFilterRequest(requestsAfterCorrectedRange + 1, 5, "5 results");
    lastQuery = requestedQueries[requestedQueries.length - 1];
    expect(lastQuery).toContain("yearTo=2025");
    expect(lastQuery).not.toContain("yearFrom");

    // Clearing the upper bound removes the year filter and keeps make and sort.
    const requestsAfterLowerClear = requestedQueries.length;
    await yearToInput.fill("");
    await yearToInput.press("Enter");
    await expectSettledFilterRequest(requestsAfterLowerClear + 1, 5, "5 results");
    lastQuery = requestedQueries[requestedQueries.length - 1];
    expect(lastQuery).not.toContain("yearFrom");
    expect(lastQuery).not.toContain("yearTo");
    expect(lastQuery).toContain("make=Tesla");
    expect(lastQuery).toContain("sort=year-desc");

    // Model selection keeps make and sort, and composes with the year bounds in one request.
    const requestsBeforeModel = requestedQueries.length;
    await expect(modelFilter).toBeVisible();
    await expect(modelFilter).toBeEnabled();
    await selectComboboxOption(page, modelFilter, "Model 3");
    await expect(modelFilter).toHaveValue("Model 3");
    await expectSettledFilterRequest(requestsBeforeModel + 1, 2, "2 results");

    const requestsBeforeFinalRange = requestedQueries.length;
    await yearFromInput.fill("2020");
    await yearFromInput.press("Enter");
    await expectSettledFilterRequest(requestsBeforeFinalRange + 1, 1, "1 result");

    const requestsBeforeFinalUpperBound = requestedQueries.length;
    await yearToInput.fill("2023");
    await yearToInput.press("Enter");
    await expectSettledFilterRequest(requestsBeforeFinalUpperBound + 1, 1, "1 result");

    lastQuery = requestedQueries[requestedQueries.length - 1];
    const composedFilters = new URLSearchParams(lastQuery);
    expect(composedFilters.get("make")).toBe("Tesla");
    expect(composedFilters.get("model")).toBe("Model 3");
    expect(composedFilters.get("yearFrom")).toBe("2020");
    expect(composedFilters.get("yearTo")).toBe("2023");
    expect(composedFilters.get("sort")).toBe("year-desc");
    expect(composedFilters.get("page")).toBe("1");
    expect(composedFilters.get("pageSize")).toBe(PAGE_SIZE.toString());
    await expect(page.locator(".listing-card")).toHaveCount(1);
    await expect(page.locator(".make-label")).toHaveText(["Tesla"]);
    await expect(page.locator(".model-heading")).toHaveText(["Model 3 Standard"]);
  });

  test("390px and 1440px year range stay inside the viewport when a model is selected", async ({ page }) => {
    const allListings: ListingCard[] = [
      { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2022, price: 45000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
      { id: 2, make: "Straßenfahrzeugmanufaktur-International", model: "Tiguan Allspace Long Range", trimOrVariant: "R-Line Performance", year: 2021, price: 35000, originalCurrencyCode: "USD", mileage: 18000, fuelType: "Diesel", transmission: "Automatic", location: "Kharkiv, Ukraine", imageUrl: "/images/vehicles/vw-tiguan.svg", isNew: false },
    ];

    await page.route("**/api/listings/makes", async route => {
      await route.fulfill({ json: createMakeOptions(allListings) });
    });
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE.toString());
      const filtered = selectByMakeAndModel(allListings, make, model);
      await route.fulfill({ json: createPagedResponse(filtered, pageNumber, pageSize) });
    });

    for (const viewportWidth of [390, 1440]) {
      await page.setViewportSize({ width: viewportWidth, height: 900 });
      await gotoApp(page, "/listings", ".listings-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
      // The make/model comboboxes and the year group are inside the panel at 390px and inside the
      // persistent sidebar at 1440px.
      await openFilterPanelWhenModal(page);

      await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
      await selectComboboxOption(page, page.locator("#listings-model-filter"), "Model 3");
      await expect(page.locator("#listings-model-filter")).toBeVisible();

      const viewport = page.viewportSize();
      expect(viewport).not.toBeNull();

      const fromBounds = await page.locator("#listings-year-from").boundingBox();
      const toBounds = await page.locator("#listings-year-to").boundingBox();
      expect(fromBounds).not.toBeNull();
      expect(toBounds).not.toBeNull();
      expect(fromBounds!.x).toBeGreaterThanOrEqual(0);
      expect(fromBounds!.x + fromBounds!.width).toBeLessThanOrEqual(viewport!.width);
      expect(toBounds!.x).toBeGreaterThanOrEqual(0);
      expect(toBounds!.x + toBounds!.width).toBeLessThanOrEqual(viewport!.width);
      // Both bounds stay on one compact row and keep enough width for a four-digit year.
      expect(Math.abs(fromBounds!.y - toBounds!.y)).toBeLessThanOrEqual(1);
      expect(fromBounds!.width).toBeGreaterThanOrEqual(40);
      expect(toBounds!.width).toBeGreaterThanOrEqual(40);

      const horizontalOverflow = await page.evaluate(
        () => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
      expect(horizontalOverflow).toBe(0);
    }
  });

  test("fuel and transmission compose with make, model, sort and paging without navigation", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const template: ListingCard = {
      id: 1, make: "Tesla", model: "Model 3", trimOrVariant: null,
      year: 2020, price: 10000, originalCurrencyCode: "USD", mileage: 1000,
      fuelType: "Electric", transmission: "Automatic", location: null,
      imageUrl: null, isNew: false,
    };
    const allListings = Array.from({ length: 10 }, (_, index): ListingCard => {
      const id = index + 1;
      return {
        ...template, id, year: 2020 + id, mileage: id * 1000,
        fuelType: id <= 6 ? "Electric" : id <= 9 ? "Petrol" : null,
        transmission: id === 5 || id === 6 ? "Manual" : "Automatic",
      };
    });
    const requested: Array<{ make: string | null; model: string | null; sort: string | null; fuel: string | null; transmission: string | null; page: number }> = [];
    const requestedQueries: string[] = [];

    await page.route("**/api/listings/makes", route => route.fulfill({ json: ["Tesla"] }));
    await page.route("**/api/listings/models*", route => routeModelOptions(route, allListings));
    await mockLocationOptions(page, allListings);
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      requestedQueries.push(url.searchParams.toString());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const fuel = normalizeFilter(url.searchParams.get("fuelType"));
      const transmission = normalizeFilter(url.searchParams.get("transmission"));
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      requested.push({ make, model, sort, fuel, transmission, page: pageNumber });
      if (fuel === "Diesel") {
        await route.fulfill({ status: 400, contentType: "application/problem+json", json: PROBLEM_DETAILS });
        return;
      }

      let filtered = selectByMakeAndModel(allListings, make, model);
      if (fuel !== null) filtered = filtered.filter(listing => listing.fuelType === fuel);
      if (transmission !== null) filtered = filtered.filter(listing => listing.transmission === transmission);
      const yearFrom = url.searchParams.has("yearFrom") ? Number(url.searchParams.get("yearFrom")) : null;
      const yearTo = url.searchParams.has("yearTo") ? Number(url.searchParams.get("yearTo")) : null;
      const mileageFrom = url.searchParams.has("mileageFrom") ? Number(url.searchParams.get("mileageFrom")) : null;
      const mileageTo = url.searchParams.has("mileageTo") ? Number(url.searchParams.get("mileageTo")) : null;
      filtered = filtered.filter(listing =>
        (yearFrom === null || listing.year >= yearFrom) &&
        (yearTo === null || listing.year <= yearTo) &&
        (mileageFrom === null || listing.mileage >= mileageFrom) &&
        (mileageTo === null || listing.mileage <= mileageTo));
      await route.fulfill({ json: createPagedResponse(orderListings(filtered, sort), pageNumber, PAGE_SIZE) });
    });

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // The sort selector and the pager belong to the header/results layer, which the open modal
    // makes inert, so they are used while the panel is closed; every other control at this width
    // is reached through the panel.
    await page.locator("#listings-sort-filter").selectOption("year-desc");
    await openFilterPanel(page);
    await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
    await selectComboboxOption(page, page.locator("#listings-model-filter"), "Model 3");
    await expect(page.getByRole("combobox", { name: "Fuel", exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Transmission", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await closeFilterPanelWithResults(page);
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 2");

    const documentRequests = trackMainFrameDocumentRequests(page);
    await openFilterPanel(page);
    await page.locator("#listings-fuel-filter").selectOption("Electric");
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 1");
    await expect(page.locator(".listing-card")).toHaveCount(6);
    await page.locator("#listings-transmission-filter").selectOption("Manual");
    await expect(page.locator(".listing-card")).toHaveCount(2);
    expect(requested.at(-1)).toEqual({ make: "Tesla", model: "Model 3", sort: "year-desc", fuel: "Electric", transmission: "Manual", page: 1 });

    await page.locator("#listings-fuel-filter").selectOption("Petrol");
    await expect(page.locator(".browsing-feedback")).toContainText(/no results/i);
    await page.locator("#listings-fuel-filter").selectOption("Diesel");
    await expect(page.getByRole("alert")).toBeVisible();
    await page.locator("#listings-fuel-filter").selectOption("");
    await expect(page.locator(".listing-card")).toHaveCount(2);
    await page.locator("#listings-transmission-filter").selectOption("");
    await expect(page.locator(".listing-card")).toHaveCount(8);
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 2");
    expect(new URL(page.url()).pathname, "filter changes stay on the listings route").toBe("/listings");
    expect(appliedUrlParams(page), "the URL keeps exactly the filters that stay applied").toEqual({
      make: "Tesla", model: "Model 3", sort: "year-desc",
    });
    expect(documentRequests, "no filter change reloads the app").toEqual([]);
    await expect(page.locator("#listings-make-filter")).toHaveValue("Tesla");
    await expect(page.locator("#listings-model-filter")).toHaveValue("Model 3");
    await expect(page.locator("#listings-sort-filter")).toHaveValue("year-desc");

    await page.locator("#listings-year-from").fill("2025");
    await page.locator("#listings-year-from").press("Enter");
    await expect(page.locator(".listing-card")).toHaveCount(6);
    await page.locator("#listings-year-to").fill("2026");
    await page.locator("#listings-year-to").press("Enter");
    await expect(page.locator(".listing-card")).toHaveCount(2);
    await page.locator("#listings-mileage-from").fill("5000");
    await page.locator("#listings-mileage-from").press("Enter");
    await page.locator("#listings-mileage-to").fill("5500");
    await page.locator("#listings-mileage-to").press("Enter");
    await expect(page.locator(".listing-card")).toHaveCount(1);
    await page.locator("#listings-fuel-filter").selectOption("Electric");
    await page.locator("#listings-transmission-filter").selectOption("Manual");
    await expect(page.locator(".listing-card")).toHaveCount(1);
    const allFilters = new URLSearchParams(requestedQueries.at(-1));
    expect(Object.fromEntries(allFilters)).toMatchObject({
      make: "Tesla", model: "Model 3", sort: "year-desc", yearFrom: "2025", yearTo: "2026",
      mileageFrom: "5000", mileageTo: "5500", fuelType: "Electric", transmission: "Manual", page: "1",
    });
    await expect(page.locator("#listings-make-filter")).toHaveValue("Tesla");
    await expect(page.locator("#listings-model-filter")).toHaveValue("Model 3");
    await closeFilterPanelIfOpen(page);
    expect(appliedUrlParams(page), "the URL carries every applied filter and nothing else").toEqual({
      make: "Tesla", model: "Model 3", sort: "year-desc", yearFrom: "2025", yearTo: "2026",
      mileageFrom: "5000", mileageTo: "5500", fuelType: "Electric", transmission: "Manual",
    });
    expect(documentRequests, "the whole composed browse stayed in one app session").toEqual([]);
  });

  test("location selector reads its own options route and typing narrows suggestions without a listings request", async ({ page }) => {
    const allListings: ListingCard[] = [
      { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2024, price: 45000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
      { id: 2, make: "BMW", model: "X5", trimOrVariant: "xDrive40i", year: 2023, price: 62000, originalCurrencyCode: "USD", mileage: 25000, fuelType: "Petrol", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: "/images/vehicles/bmw-x5.svg", isNew: false },
      { id: 3, make: "Audi", model: "Q5", trimOrVariant: "S line", year: 2022, price: 43000, originalCurrencyCode: "USD", mileage: 41000, fuelType: "Diesel", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: "/images/vehicles/default.svg", isNew: false },
      { id: 4, make: "Ford", model: "Mustang", trimOrVariant: "GT", year: 2021, price: 39000, originalCurrencyCode: "USD", mileage: 50000, fuelType: "Petrol", transmission: "Manual", location: null, imageUrl: "/images/vehicles/default.svg", isNew: false },
      { id: 5, make: "Mazda", model: "CX-5", trimOrVariant: "Touring", year: 2020, price: 31000, originalCurrencyCode: "USD", mileage: 22000, fuelType: "Petrol", transmission: "Automatic", location: "   ", imageUrl: "/images/vehicles/default.svg", isNew: false },
    ];
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);
    const locationOptionRequests = trackLocationOptionRequests(page);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const locationFilter = page.locator("#listings-location-filter");
    await expect(locationFilter).toBeEnabled();
    await expect(locationFilter).toHaveAccessibleName("Location");
    await expect(locationFilter).toHaveAttribute("placeholder", "All locations");
    await expect(locationFilter).toHaveAttribute("role", "combobox");
    await expect(locationFilter).toHaveAttribute("aria-autocomplete", "list");
    await expect(locationFilter).toHaveAttribute("aria-haspopup", "listbox");
    // The IDREF is only stated while the listbox it names exists, so a closed combobox carries none.
    await expect(locationFilter).not.toHaveAttribute("aria-controls");
    await expect(locationFilter).toHaveAttribute("aria-expanded", "false");

    // The options come from the independent locations route and never carry a filter query.
    // ensurePreferences may reload the document, so the baseline is the settled page's own read
    // instead of an absolute request count.
    await expect.poll(() => locationOptionRequests.length, "the listings page reads the locations options route").toBeGreaterThan(0);
    const optionRequestsAfterLoad = locationOptionRequests.length;
    expect(locationOptionRequests.every(url => new URL(url).search.length === 0)).toBe(true);
    expect(requestedQueries.every(query => !new URLSearchParams(query).has("location"))).toBe(true);

    await locationFilter.click();
    await expect(locationFilter).toHaveAttribute("aria-expanded", "true");
    await expect(locationFilter).toHaveAttribute("aria-activedescendant", "listings-location-option-0");
    await expect(page.locator("#listings-location-options [role='option']")).toHaveText([
      "All locations",
      "Kyiv, Ukraine",
      "Lviv, Ukraine",
      "Odesa, Ukraine",
    ]);

    const listingsRequestsBeforeTyping = requestedQueries.length;
    await locationFilter.fill("lv");
    await expect(page.locator("#listings-location-options [role='option']")).toHaveText(["Lviv, Ukraine"]);
    expect(requestedQueries.length, "typing narrows suggestions locally and must not fetch listings").toBe(listingsRequestsBeforeTyping);
    expect(locationOptionRequests.length, "typing must not re-read the options route").toBe(optionRequestsAfterLoad);

    await locationFilter.press("ArrowDown");
    await locationFilter.press("Enter");
    await expect.poll(() => requestedQueries.length).toBe(listingsRequestsBeforeTyping + 1);
    await expect(locationFilter).toHaveValue("Lviv, Ukraine");
    expect(new URLSearchParams(requestedQueries.at(-1)).get("location")).toBe("Lviv, Ukraine");
    await expect(page.locator(".listing-card")).toHaveCount(1);
    await expect(page.locator(".make-label")).toHaveText("BMW");
    await expect(page.locator("#listings-location-options")).toHaveCount(0);

    // An unapplied draft is abandoned by Escape and never reaches a listings request.
    await locationFilter.click();
    await locationFilter.fill("kie");
    expect(requestedQueries.length).toBe(listingsRequestsBeforeTyping + 1);
    await locationFilter.press("Escape");
    await expect(locationFilter).toHaveValue("Lviv, Ukraine");
    await expect(page.locator("#listings-location-options")).toHaveCount(0);
    expect(requestedQueries.length).toBe(listingsRequestsBeforeTyping + 1);
    expect(locationOptionRequests.length, "Escape must not re-read the options route").toBe(optionRequestsAfterLoad);
  });

  test("selecting and clearing a location composes with every filter, preserves them, and resets to page 1", async ({ page }) => {
    const template: ListingCard = {
      id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Base", year: 2021, price: 20000,
      originalCurrencyCode: "USD", mileage: 1000, fuelType: "Electric", transmission: "Automatic",
      location: "Kyiv, Ukraine", imageUrl: null, isNew: false,
    };
    const allListings = Array.from({ length: 14 }, (_, index): ListingCard => {
      const id = index + 1;
      return {
        ...template,
        id,
        year: 2020 + id,
        mileage: id * 1000,
        location: id <= 8 ? "Kyiv, Ukraine" : "Lviv, Ukraine",
      };
    });
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const locationFilter = page.locator("#listings-location-filter");
    const makeFilter = page.locator("#listings-make-filter");
    const modelFilter = page.locator("#listings-model-filter");
    const sortFilter = page.locator("#listings-sort-filter");
    const pageIndicator = page.locator(".pagination-indicator");

    await selectComboboxOption(page, makeFilter, "Tesla");
    await selectComboboxOption(page, modelFilter, "Model 3");
    await sortFilter.selectOption("year-desc");
    await page.locator("#listings-year-from").fill("2022");
    await page.locator("#listings-year-from").press("Enter");
    await page.locator("#listings-year-to").fill("2032");
    await page.locator("#listings-year-to").press("Enter");
    await page.locator("#listings-mileage-from").fill("2000");
    await page.locator("#listings-mileage-from").press("Enter");
    await page.locator("#listings-fuel-filter").selectOption("Electric");
    await page.locator("#listings-transmission-filter").selectOption("Automatic");

    // Ids 2..12 satisfy every applied filter: 11 listings, so page 2 is showing before the
    // location is chosen.
    await expect(page.locator(".listing-card")).toHaveCount(8);
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(pageIndicator).toHaveText("Page 2 of 2");
    const requestsBeforeLocation = requestedQueries.length;

    await selectComboboxOption(page, locationFilter, "Kyiv, Ukraine");
    expect(requestedQueries.length, "a location change fetches exactly one page").toBe(requestsBeforeLocation + 1);
    await expect(pageIndicator).toHaveText("Page 1 of 1");
    await expect(page.locator(".listing-card")).toHaveCount(7);
    expect(Object.fromEntries(new URLSearchParams(requestedQueries.at(-1)))).toMatchObject({
      make: "Tesla", model: "Model 3", sort: "year-desc", yearFrom: "2022", yearTo: "2032",
      mileageFrom: "2000", fuelType: "Electric", transmission: "Automatic",
      location: "Kyiv, Ukraine", page: "1", pageSize: "8",
    });
    await expect(locationFilter).toHaveValue("Kyiv, Ukraine");
    await expect(makeFilter).toHaveValue("Tesla");
    await expect(modelFilter).toHaveValue("Model 3");
    await expect(sortFilter).toHaveValue("year-desc");
    await expect(page.locator("#listings-year-from")).toHaveValue("2022");
    await expect(page.locator("#listings-year-to")).toHaveValue("2032");
    await expect(page.locator("#listings-mileage-from")).toHaveValue("2000");
    await expect(page.locator("#listings-fuel-filter")).toHaveValue("Electric");
    await expect(page.locator("#listings-transmission-filter")).toHaveValue("Automatic");

    await selectComboboxOption(page, locationFilter, "Lviv, Ukraine");
    await expect(page.locator(".listing-card")).toHaveCount(4);
    await expect(pageIndicator).toHaveText("Page 1 of 1");
    expect(new URLSearchParams(requestedQueries.at(-1)).get("location")).toBe("Lviv, Ukraine");

    // Clearing removes only the location filter and starts again on page 1.
    await selectComboboxOption(page, locationFilter, "All locations");
    await expect(page.locator(".listing-card")).toHaveCount(8);
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    await expect(locationFilter).toHaveValue("");
    expect(new URLSearchParams(requestedQueries.at(-1)).has("location")).toBe(false);
    expect(Object.fromEntries(new URLSearchParams(requestedQueries.at(-1)))).toMatchObject({
      make: "Tesla", model: "Model 3", sort: "year-desc", yearFrom: "2022", yearTo: "2032",
      mileageFrom: "2000", fuelType: "Electric", transmission: "Automatic", page: "1",
    });
    // Every page request issued after the location was applied still carries the make and model
    // selected before it. The unfiltered requests from loading the page are not part of this
    // contract, because ensurePreferences may reload the document before any filter exists.
    expect(requestedQueries.slice(requestsBeforeLocation).every(query => {
      const params = new URLSearchParams(query);
      return params.get("make") === "Tesla" && params.get("model") === "Model 3";
    })).toBe(true);
  });

  test("the selected location persists across paging, sorting, and further filter changes", async ({ page }) => {
    const allListings = Array.from({ length: 20 }, (_, index): ListingCard => {
      const id = index + 1;
      return {
        id,
        make: index < 16 ? "Tesla" : "BMW",
        model: "Model 3",
        trimOrVariant: "Base",
        year: 2014 + id,
        price: 20000 + id,
        originalCurrencyCode: "USD",
        mileage: id * 500,
        fuelType: index < 8 ? "Electric" : "Petrol",
        transmission: "Automatic",
        location: index < 12 ? "Kyiv, Ukraine" : "Lviv, Ukraine",
        imageUrl: null,
        isNew: false,
      };
    });
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);
    const locationOptionRequests = trackLocationOptionRequests(page);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const locationFilter = page.locator("#listings-location-filter");
    const sortFilter = page.locator("#listings-sort-filter");
    const pageIndicator = page.locator(".pagination-indicator");
    await expect.poll(() => locationOptionRequests.length, "the listings page reads the locations options route").toBeGreaterThan(0);
    const optionRequestsAfterLoad = locationOptionRequests.length;

    const requestsBeforeLocation = requestedQueries.length;
    await selectComboboxOption(page, locationFilter, "Kyiv, Ukraine");
    await expect(page.locator(".listing-card")).toHaveCount(8);
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(pageIndicator).toHaveText("Page 2 of 2");

    await sortFilter.selectOption("year-desc");
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    await expect(page.locator(".listing-card")).toHaveCount(8);

    await page.locator("#listings-fuel-filter").selectOption("Petrol");
    await expect(page.locator(".listing-card")).toHaveCount(4);
    await expect(pageIndicator).toHaveText("Page 1 of 1");

    // A make with no listing in the selected location is an ordinary empty page, not an error.
    await selectComboboxOption(page, page.locator("#listings-make-filter"), "BMW");
    await expect(page.locator(".browsing-feedback")).toContainText(/no results/i);
    await expect(page.locator(".listing-card")).toHaveCount(0);

    // Exclude page-load requests and include every interaction after selecting the location.
    const queriesAfterLocation = requestedQueries.slice(requestsBeforeLocation);
    expect(queriesAfterLocation.length).toBe(5);
    expect(queriesAfterLocation.map(query => new URLSearchParams(query).get("page"))).toEqual(["1", "2", "1", "1", "1"]);
    expect(queriesAfterLocation.every(query => new URLSearchParams(query).get("location") === "Kyiv, Ukraine")).toBe(true);
    expect(queriesAfterLocation.at(-1)?.includes("fuelType=Petrol")).toBe(true);
    await expect(locationFilter).toHaveValue("Kyiv, Ukraine");
    await expect(sortFilter).toHaveValue("year-desc");
    expect(locationOptionRequests.length, "filter changes must not re-read the options route").toBe(optionRequestsAfterLoad);

    await selectComboboxOption(page, locationFilter, "All locations");
    await expect(page.locator(".listing-card")).toHaveCount(4);
    expect(new URLSearchParams(requestedQueries.at(-1)).has("location")).toBe(false);
    expect(new URLSearchParams(requestedQueries.at(-1)).get("make")).toBe("BMW");
    await expect(locationFilter).toHaveValue("");
  });

  test("390px location combobox keeps the active option visible, applies on Enter, and restores on Escape or Tab", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const allListings = Array.from({ length: 20 }, (_, index): ListingCard => {
      const id = index + 1;
      return {
        id,
        make: index % 2 === 0 ? "Tesla" : "BMW",
        model: "Standard",
        trimOrVariant: "Base",
        year: 2020 + (index % 6),
        price: 20000 + id,
        originalCurrencyCode: "USD",
        mileage: 1000 * id,
        fuelType: "Petrol",
        transmission: "Automatic",
        location: `City ${id.toString().padStart(2, "0")}, Ukraine`,
        imageUrl: null,
        isNew: false,
      };
    });
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // The location combobox is inside the modal panel at 390px; the focus trap keeps Tab inside it.
    await openFilterPanel(page);

    const locationFilter = page.locator("#listings-location-filter");
    const requestsAfterLoad = requestedQueries.length;

    await locationFilter.click();
    await locationFilter.fill("City");
    expect(requestedQueries.length, "typing only narrows the suggestion list").toBe(requestsAfterLoad);
    await expect(page.locator("#listings-location-options [role='option']")).toHaveCount(20);

    for (let index = 0; index < 16; index++) {
      await locationFilter.press("ArrowDown");
      await expectActiveOptionVisible(page, locationFilter, "#listings-location-options");
    }

    for (let index = 0; index < 6; index++) {
      await locationFilter.press("ArrowUp");
      await expectActiveOptionVisible(page, locationFilter, "#listings-location-options");
    }

    await locationFilter.press("Escape");
    await expect(page.locator("#listings-location-options")).toHaveCount(0);
    await expect(locationFilter).toHaveAttribute("aria-expanded", "false");
    await expect(locationFilter).toHaveValue("");
    expect(requestedQueries.length).toBe(requestsAfterLoad);

    // ArrowUp with the popup closed opens it on the last option, like make/model.
    await locationFilter.press("ArrowUp");
    await expect(page.locator("#listings-location-options")).toHaveCount(1);
    await expect(locationFilter).toHaveAttribute("aria-expanded", "true");
    await expectLastOptionHighlightedAndVisible(page, locationFilter, "#listings-location-options", "listings-location-option-");
    await locationFilter.press("Escape");
    await expect(page.locator("#listings-location-options")).toHaveCount(0);

    await selectComboboxOption(page, locationFilter, "City 18, Ukraine");
    await expect(page.locator(".listing-card")).toHaveCount(1);
    await expect(page.locator(".make-label")).toHaveText("BMW");
    expect(requestedQueries.at(-1)?.includes("location=City+18%2C+Ukraine")).toBe(true);

    const requestsAfterSelect = requestedQueries.length;
    await locationFilter.click();
    await locationFilter.fill("City 0");
    await locationFilter.press("Tab");
    await expect(page.locator("#listings-location-options")).toHaveCount(0);
    await expect(locationFilter).toHaveValue("City 18, Ukraine");
    expect(requestedQueries.length).toBe(requestsAfterSelect);
    await expect(page.locator("#listings-year-from")).toBeFocused();
  });

  test("an empty options response keeps the All entry, reports no locations, and a redundant clear sends no request", async ({ page }) => {
    const allListings: ListingCard[] = [
      { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Base", year: 2023, price: 40000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", location: null, imageUrl: null, isNew: false },
      { id: 2, make: "BMW", model: "X5", trimOrVariant: "Base", year: 2022, price: 50000, originalCurrencyCode: "USD", mileage: 20000, fuelType: "Petrol", transmission: "Automatic", location: null, imageUrl: null, isNew: false },
    ];
    const requestedPages: URLSearchParams[] = [];

    await page.route("**/api/listings/makes", route => route.fulfill({ json: createMakeOptions(allListings) }));
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await page.route("**/api/listings/locations", route => route.fulfill({ json: [] }));
    await page.route("**/api/listings/page*", async route => {
      requestedPages.push(new URL(route.request().url()).searchParams);
      await route.fulfill({ json: createPagedResponse(allListings, 1, PAGE_SIZE) });
    });

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const locationFilter = page.locator("#listings-location-filter");
    await expect(locationFilter).toBeEnabled();
    await expect(page.locator(".location-options-status")).toHaveText("No locations available");
    await expect(page.locator(".location-options-error")).toHaveCount(0);

    await locationFilter.click();
    await expect(page.locator("#listings-location-options [role='option']")).toHaveText(["All locations"]);
    const requestsAfterLoad = requestedPages.length;

    await locationFilter.fill("zzz");
    await expect(page.locator("#listings-location-options .filter-option-empty")).toHaveText("No results found");
    expect(requestedPages.length).toBe(requestsAfterLoad);

    await locationFilter.press("Escape");
    await expect(locationFilter).toHaveValue("");
    await selectComboboxOption(page, locationFilter, "All locations");
    expect(requestedPages.length, "clearing an already unset location must not refetch").toBe(requestsAfterLoad);
  });

  test("location options load even when the listings request fails", async ({ page }) => {
    let failedListingsRequests = 0;
    await page.route("**/api/listings/locations", route => route.fulfill({ json: ["Kyiv, Ukraine"] }));
    await page.route("**/api/listings/page*", route => {
      failedListingsRequests++;
      return route.fulfill({ status: 502, json: PROBLEM_DETAILS });
    });

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await expect.poll(() => failedListingsRequests).toBeGreaterThan(0);
    const locationFilter = page.locator("#listings-location-filter");
    await expect(locationFilter).toBeEnabled();
    await locationFilter.click();
    await expect(page.locator("#listings-location-options [role='option']")).toHaveText([
      "All locations", "Kyiv, Ukraine",
    ]);
  });

  test("location options failure is visible and retryable without refetching the listings page", async ({ page }) => {
    const allListings: ListingCard[] = [
      { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Base", year: 2024, price: 45000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: true },
      { id: 2, make: "BMW", model: "X5", trimOrVariant: "Base", year: 2023, price: 62000, originalCurrencyCode: "USD", mileage: 25000, fuelType: "Petrol", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
      { id: 3, make: "Audi", model: "Q5", trimOrVariant: "Base", year: 2022, price: 43000, originalCurrencyCode: "USD", mileage: 41000, fuelType: "Diesel", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: null, isNew: false },
    ];
    // The options route stays failing until the test performs the manual retry, so a page reload
    // cannot accidentally produce a successful options read.
    let failLocationOptions = true;
    let locationAttempts = 0;
    let listingsRequests = 0;

    await page.route("**/api/listings/makes", route => route.fulfill({ json: createMakeOptions(allListings) }));
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await page.route("**/api/listings/locations", async route => {
      locationAttempts++;
      if (failLocationOptions) {
        await route.fulfill({ status: 502, json: PROBLEM_DETAILS });
        return;
      }

      await route.fulfill({ json: createLocationOptions(allListings) });
    });
    await page.route("**/api/listings/page*", async route => {
      listingsRequests++;
      const url = new URL(route.request().url());
      const location = normalizeFilter(url.searchParams.get("location"));
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      await route.fulfill({ json: createPagedResponse(selectByLocation(allListings, location), pageNumber, PAGE_SIZE) });
    });

    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const locationFilter = page.locator("#listings-location-filter");
    const errorBox = page.locator(".location-options-error");
    await expect(errorBox).toContainText(/unable to load location options/i);
    await expect(errorBox.getByRole("button")).toHaveText(/try again/i);
    await expect(locationFilter).toBeDisabled();
    await expect(page.locator(".listing-card")).toHaveCount(3);
    // ensurePreferences may reload the document, so request counts are measured from this settled
    // point instead of assuming how many requests the page load itself issued.
    const attemptsAfterLoad = locationAttempts;
    const listingsRequestsAfterLoad = listingsRequests;
    expect(attemptsAfterLoad, "the page reads the location options route and reports the failure").toBeGreaterThan(0);

    failLocationOptions = false;
    await errorBox.getByRole("button").click();
    await expect(errorBox).toHaveCount(0);
    await expect(locationFilter).toBeEnabled();
    expect(locationAttempts, "the manual retry reads the options route once more").toBe(attemptsAfterLoad + 1);
    expect(listingsRequests, "retrying options must not refetch the listings page").toBe(listingsRequestsAfterLoad);

    await locationFilter.click();
    await expect(page.locator("#listings-location-options [role='option']")).toHaveText([
      "All locations", "Kyiv, Ukraine", "Lviv, Ukraine", "Odesa, Ukraine",
    ]);
    await optionRow(page, "#listings-location-options", "Odesa, Ukraine").click();
    await expect(locationFilter).toHaveValue("Odesa, Ukraine");
    await expect(page.locator("#listings-location-options")).toHaveCount(0);
    await expect(page.locator(".listing-card")).toHaveCount(1);
    expect(listingsRequests, "selecting a location fetches exactly one page").toBe(listingsRequestsAfterLoad + 1);
    expect(locationAttempts, "a location change must not re-read the options route").toBe(attemptsAfterLoad + 1);
  });

  test("location control labels are localized while stored location names stay unchanged for EN, UK, and RU at 390px and 1440px", async ({ page }) => {
    const allListings: ListingCard[] = [
      { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2024, price: 45000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", isNew: true },
      { id: 2, make: "BMW", model: "X5", trimOrVariant: "xDrive40i", year: 2023, price: 62000, originalCurrencyCode: "USD", mileage: 25000, fuelType: "Petrol", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: "/images/vehicles/bmw-x5.svg", isNew: false },
      { id: 3, make: "Audi", model: "Q5", trimOrVariant: "S line", year: 2022, price: 43000, originalCurrencyCode: "USD", mileage: 41000, fuelType: "Diesel", transmission: "Automatic", location: "Straßenfahrzeug-Stadt, Ukraine", imageUrl: "/images/vehicles/default.svg", isNew: false },
    ];
    await mockFilterableListingsRoutes(page, allListings, []);

    const locales = [
      { label: "en", preferences: DEFAULT_PREFERENCES, name: "Location", allLocations: "All locations" },
      { label: "uk", preferences: { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" }, name: "Локація", allLocations: "Усі локації" },
      { label: "ru", preferences: { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" }, name: "Локация", allLocations: "Все локации" },
    ];

    for (const locale of locales) {
      for (const viewportSize of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewportSize);
        await gotoApp(page, "/listings", ".listings-page");
        await seedPreferences(page, locale.preferences, ".listings-page");
        // The location combobox is part of the panel/sidebar, never of the header row.
        await openFilterPanelWhenModal(page);

        const locationFilter = page.locator("#listings-location-filter");
        await expect(locationFilter).toBeVisible();
        await expect(locationFilter).toHaveAccessibleName(locale.name);
        await expect(locationFilter).toHaveAttribute("placeholder", locale.allLocations);

        await locationFilter.click();
        await expect(locationFilter).toHaveAttribute("aria-expanded", "true");
        // Only the All/Clear entry is localized; the stored labels are rendered verbatim.
        await expect(page.locator("#listings-location-options [role='option']")).toHaveText([
          locale.allLocations,
          "Kyiv, Ukraine",
          "Lviv, Ukraine",
          "Straßenfahrzeug-Stadt, Ukraine",
        ]);
        await locationFilter.press("Escape");
        await expect(page.locator("#listings-location-options")).toHaveCount(0);

        const horizontalOverflow = await page.evaluate(
          () => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        expect(horizontalOverflow, `location horizontal overflow for ${locale.label} at ${viewportSize.width}px`).toBe(0);

        const bounds = await locationFilter.boundingBox();
        expect(bounds, `location bounds for ${locale.label} at ${viewportSize.width}px`).not.toBeNull();
        expect(bounds!.x, `location x for ${locale.label} at ${viewportSize.width}px`).toBeGreaterThanOrEqual(0);
        expect(Math.ceil(bounds!.x + bounds!.width), `location right edge for ${locale.label} at ${viewportSize.width}px`)
          .toBeLessThanOrEqual(viewportSize.width);
        expect(bounds!.y, `location y for ${locale.label} at ${viewportSize.width}px`).toBeGreaterThanOrEqual(0);
        expect(Math.ceil(bounds!.y + bounds!.height), `location bottom edge for ${locale.label} at ${viewportSize.width}px`)
          .toBeLessThanOrEqual(viewportSize.height);
        expect(bounds!.width, `location width for ${locale.label}`).toBeGreaterThanOrEqual(100);

        // The location control joins the existing compact filter row, so its size is validated as
        // consistency with the pre-existing make control rather than an absolute pixel target.
        const makeBounds = await page.locator("#listings-make-filter").boundingBox();
        expect(makeBounds, `make bounds for ${locale.label} at ${viewportSize.width}px`).not.toBeNull();
        expect(Math.abs(bounds!.height - makeBounds!.height),
          `location height must match the make control for ${locale.label} at ${viewportSize.width}px`).toBeLessThanOrEqual(1);
        expect(Math.abs(bounds!.width - makeBounds!.width),
          `location width must match the make control for ${locale.label} at ${viewportSize.width}px`).toBeLessThanOrEqual(1);
      }
    }
  });

  test("location status and retry messages are localized for EN, UK, and RU", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const allListings: ListingCard[] = [
      { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Base", year: 2024, price: 45000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: true },
      { id: 2, make: "BMW", model: "X5", trimOrVariant: "Base", year: 2023, price: 62000, originalCurrencyCode: "USD", mileage: 25000, fuelType: "Petrol", transmission: "Automatic", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
    ];
    let optionsMode: "fail" | "empty" | "ok" = "fail";
    let listingsRequests = 0;

    await page.route("**/api/listings/makes", route => route.fulfill({ json: createMakeOptions(allListings) }));
    await page.route("**/api/listings/models*", async route => routeModelOptions(route, allListings));
    await page.route("**/api/listings/page*", async route => {
      listingsRequests++;
      const url = new URL(route.request().url());
      const location = normalizeFilter(url.searchParams.get("location"));
      await route.fulfill({ json: createPagedResponse(selectByLocation(allListings, location), 1, PAGE_SIZE) });
    });
    await page.route("**/api/listings/locations", async route => {
      if (optionsMode === "fail") {
        await route.fulfill({ status: 502, json: PROBLEM_DETAILS });
        return;
      }

      await route.fulfill({ json: optionsMode === "empty" ? [] : createLocationOptions(allListings) });
    });

    const locales = [
      {
        label: "en", preferences: DEFAULT_PREFERENCES, name: "Location",
        error: "Unable to load location options", retry: "Try again", empty: "No locations available",
      },
      {
        label: "uk", preferences: { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" }, name: "Локація",
        error: "Не вдалося завантажити локації", retry: "Спробувати ще раз", empty: "Немає доступних локацій",
      },
      {
        label: "ru", preferences: { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" }, name: "Локация",
        error: "Не удалось загрузить локации", retry: "Попробовать снова", empty: "Нет доступных локаций",
      },
    ];

    for (const locale of locales) {
      // Every locale starts with a failing options route and stays in fail mode until the test
      // presses the retry button, so the previous locale's mode cannot leak into this iteration.
      optionsMode = "fail";
      await gotoApp(page, "/listings", ".listings-page");
      await seedPreferences(page, locale.preferences, ".listings-page");
      // The location status, error, and retry controls are part of the panel at this width.
      await openFilterPanel(page);

      const locationFilter = page.locator("#listings-location-filter");
      const errorBox = page.locator(".location-options-error");
      await expect(errorBox, `${locale.label} location error text`).toContainText(locale.error);
      await expect(errorBox.getByRole("button")).toHaveText(locale.retry);
      await expect(locationFilter).toBeDisabled();
      await expect(page.locator(".listing-card")).toHaveCount(2);
      // seedPreferences reloads the document, so listings requests are measured from this settled
      // point instead of assuming an absolute number of page requests.
      const listingsRequestsAfterLoad = listingsRequests;

      optionsMode = "ok";
      await errorBox.getByRole("button").click();
      await expect(errorBox).toHaveCount(0);
      await expect(locationFilter).toBeEnabled();
      await expect(locationFilter).toHaveAccessibleName(locale.name);
      expect(listingsRequests, `${locale.label} retrying the options request must not refetch listings`)
        .toBe(listingsRequestsAfterLoad);

      // A separate reload of the same locale then answers the options route with no locations.
      optionsMode = "empty";
      await gotoApp(page, "/listings", ".listings-page");
      await openFilterPanel(page);
      await expect(page.locator(".location-options-status")).toHaveText(locale.empty);
      await expect(page.locator(".location-options-error")).toHaveCount(0);
      await expect(page.locator(".listing-card")).toHaveCount(2);
    }
  });

  test("chips mirror applied filters only, while drafts and sorting never create a chip", async ({ page }) => {
    const allListings = createChipFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await expect(chipRow(page)).toHaveCount(0);
    await expect(chipTexts(page)).toHaveCount(0);

    // Sorting is a result order, not an applied filter: it must never produce a chip.
    await page.locator("#listings-sort-filter").selectOption("year-desc");
    await expect(chipRow(page)).toHaveCount(0);
    await expect(page.locator("#listings-sort-filter")).toHaveValue("year-desc");

    const makeFilter = page.locator("#listings-make-filter");
    await selectComboboxOption(page, makeFilter, "Tesla");
    await expectChipTexts(page, ["Make: Tesla"]);

    // Typing narrows suggestions only. An unapplied combobox draft creates no chip and no request.
    const requestsAfterMake = requestedQueries.length;
    await makeFilter.click();
    await makeFilter.fill("BMW");
    await expectChipTexts(page, ["Make: Tesla"]);
    expect(requestedQueries.length, "a make draft must not fetch listings").toBe(requestsAfterMake);
    await makeFilter.press("Escape");
    await expect(makeFilter).toHaveValue("Tesla");

    const modelFilter = page.locator("#listings-model-filter");
    await modelFilter.click();
    await modelFilter.fill("Model Y");
    await expectChipTexts(page, ["Make: Tesla"], "a model draft must not create a model chip");
    expect(requestedQueries.length).toBe(requestsAfterMake);
    await modelFilter.press("Escape");
    await expect(modelFilter).toHaveValue("");

    const locationFilter = page.locator("#listings-location-filter");
    await locationFilter.click();
    await locationFilter.fill("Lviv");
    await expectChipTexts(page, ["Make: Tesla"], "a location draft must not create a location chip");
    expect(requestedQueries.length).toBe(requestsAfterMake);
    await locationFilter.press("Escape");

    // A typed range bound applies on Enter only, so the chip appears exactly when it is applied.
    await page.locator("#listings-year-from").fill("2003");
    await expectChipTexts(page, ["Make: Tesla"]);
    expect(requestedQueries.length).toBe(requestsAfterMake);
    await page.locator("#listings-year-from").press("Enter");
    await expectChipTexts(page, ["Make: Tesla", "Model year from: 2003"]);
    expect(requestedQueries.length).toBe(requestsAfterMake + 1);

    // An invalid mileage draft shows its localized error and never becomes a chip or a request.
    await page.locator("#listings-mileage-from").fill("abc");
    await page.locator("#listings-mileage-from").press("Enter");
    await expect(page.locator("#listings-mileage-error")).toBeVisible();
    await expectChipTexts(page, ["Make: Tesla", "Model year from: 2003"]);
    expect(requestedQueries.length, "invalid mileage input must not fetch listings").toBe(requestsAfterMake + 1);
    await page.locator("#listings-mileage-from").fill("");
    await page.locator("#listings-mileage-from").press("Enter");
    await expect(page.locator("#listings-mileage-error")).toHaveCount(0);

    // Removing the applied bound clears its chip and its control, and leaves no chip row behind
    // once the last applied filter is gone.
    await chipRemoveButton(page, "Remove Model year from filter: 2003").click();
    await expect(page.locator("#listings-year-from")).toHaveValue("");
    await chipRemoveButton(page, "Remove Make filter: Tesla").click();
    await expect(chipRow(page)).toHaveCount(0);
    await expect(makeFilter).toHaveValue("");
    await expect(page.locator("#listings-sort-filter")).toHaveValue("year-desc");
  });

  test("removing a chip clears only that filter, keeps the others and the sort, and restarts on page 1", async ({ page }) => {
    const allListings = createChipFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
    await applyEveryFilter(page);

    await expect(page.locator(".result-count")).toHaveText("9 results");
    await expectChipTexts(page, [
      "Make: Tesla",
      "Model: Model 3",
      "Location: Kyiv, Ukraine",
      "Model year from: 2003",
      "Model year to: 2032",
      "Mileage from (km): 5000",
      "Mileage to (km): 20000",
      "Fuel: Electric",
      "Transmission: Automatic",
    ]);
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 2");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 2");
    const requestsBeforeRemoval = requestedQueries.length;
    const documentRequests = trackMainFrameDocumentRequests(page);
    expect(appliedUrlParams(page), "a page change adds only the page").toEqual({
      make: "Tesla", model: "Model 3", location: "Kyiv, Ukraine", sort: "year-desc",
      yearFrom: "2003", yearTo: "2032", mileageFrom: "5000", mileageTo: "20000",
      fuelType: "Electric", transmission: "Automatic", page: "2",
    });

    await chipRemoveButton(page, "Remove Mileage to (km) filter: 20000").click();
    await expect(page.locator(".result-count")).toHaveText("13 results");
    await expect(page.locator(".listing-card")).toHaveCount(8);
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 2");
    await expect(page.locator("#listings-mileage-to")).toHaveValue("");
    await expect(page.locator("#listings-mileage-from")).toHaveValue("5000");
    expect(requestedQueries.length, "one chip removal fetches exactly one page").toBe(requestsBeforeRemoval + 1);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toEqual({
      make: "Tesla", model: "Model 3", sort: "year-desc", yearFrom: "2003", yearTo: "2032",
      mileageFrom: "5000", fuelType: "Electric", transmission: "Automatic",
      location: "Kyiv, Ukraine", page: "1", pageSize: "8",
    });

    // Keyboard activation of the remove button behaves exactly like a click.
    const fuelRemove = chipRemoveButton(page, "Remove Fuel filter: Electric");
    await expect(fuelRemove).toHaveAccessibleName("Remove Fuel filter: Electric");
    await fuelRemove.focus();
    await page.keyboard.press("Enter");
    // Dropping the fuel bound adds back exactly the four Petrol listings the other applied filters
    // keep (id 7, 14, 21, 28), so 13 becomes 17 and 17 spans three result pages.
    await expect(page.locator(".result-count")).toHaveText("17 results");
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 3");
    await expect(page.locator("#listings-fuel-filter")).toHaveValue("");
    expect(lastQuery(requestedQueries).has("fuelType")).toBe(false);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      make: "Tesla", model: "Model 3", sort: "year-desc", yearFrom: "2003", yearTo: "2032",
      mileageFrom: "5000", transmission: "Automatic", location: "Kyiv, Ukraine", page: "1",
    });
    await expect(page.locator("#listings-transmission-filter")).toHaveValue("Automatic");

    await chipRemoveButton(page, "Remove Model year to filter: 2032").click();
    await expect(page.locator("#listings-year-to")).toHaveValue("");
    await expect(page.locator("#listings-year-from")).toHaveValue("2003");
    expect(lastQuery(requestedQueries).has("yearTo")).toBe(false);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      make: "Tesla", model: "Model 3", sort: "year-desc", yearFrom: "2003",
      mileageFrom: "5000", transmission: "Automatic", location: "Kyiv, Ukraine", page: "1",
    });

    await chipRemoveButton(page, "Remove Location filter: Kyiv, Ukraine").click();
    await expect(page.locator("#listings-location-filter")).toHaveValue("");
    expect(lastQuery(requestedQueries).has("location")).toBe(false);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      make: "Tesla", model: "Model 3", sort: "year-desc", yearFrom: "2003",
      mileageFrom: "5000", transmission: "Automatic", page: "1",
    });
    await expectChipTexts(page, [
      "Make: Tesla",
      "Model: Model 3",
      "Model year from: 2003",
      "Mileage from (km): 5000",
      "Transmission: Automatic",
    ]);
    await expect(page.locator("#listings-sort-filter")).toHaveValue("year-desc");
    expect(new URL(page.url()).pathname, "chip removal stays on the listings route").toBe("/listings");
    expect(appliedUrlParams(page), "the URL keeps exactly the filters that stay applied").toEqual({
      make: "Tesla", model: "Model 3", yearFrom: "2003", mileageFrom: "5000",
      transmission: "Automatic", sort: "year-desc",
    });
    expect(documentRequests, "no chip removal reloads the app").toEqual([]);
  });

  test("the make chip also removes the model chip and control, while the model chip leaves make applied", async ({ page }) => {
    const allListings = createChipFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
    await applyMakeModelLocation(page);

    await expectChipTexts(page, ["Make: Tesla", "Model: Model 3", "Location: Kyiv, Ukraine"]);

    await chipRemoveButton(page, "Remove Model filter: Model 3").click();
    await expectChipTexts(page, ["Make: Tesla", "Location: Kyiv, Ukraine"]);
    await expect(page.locator("#listings-model-filter")).toHaveValue("");
    expect(lastQuery(requestedQueries).has("model")).toBe(false);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      make: "Tesla", location: "Kyiv, Ukraine", page: "1",
    });

    // The make stays applied, so its model options stay selectable and a new model can be applied.
    await selectComboboxOption(page, page.locator("#listings-model-filter"), "Model Y");
    await expectChipTexts(page, ["Make: Tesla", "Model: Model Y", "Location: Kyiv, Ukraine"]);
    expect(lastQuery(requestedQueries).get("model")).toBe("Model Y");

    await chipRemoveButton(page, "Remove Make filter: Tesla").click();
    await expectChipTexts(page, ["Location: Kyiv, Ukraine"]);
    await expect(page.locator("#listings-make-filter")).toHaveValue("");
    await expect(page.locator("#listings-model-filter"), "clearing make clears the model control").toHaveCount(0);
    expect(lastQuery(requestedQueries).has("make")).toBe(false);
    expect(lastQuery(requestedQueries).has("model")).toBe(false);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      location: "Kyiv, Ukraine", page: "1",
    });
  });

  test("clear filters removes every applied filter, keeps the sort, and resets to page 1", async ({ page }) => {
    const allListings = createChipFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
    await applyEveryFilter(page);

    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 2");
    // A body type applied last is cleared by the same reset, and it also resets the page back to 1.
    await selectBodyType(page, "SUV");
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 1");
    const requestsBeforeReset = requestedQueries.length;

    await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expect(chipRow(page)).toHaveCount(0);
    await expect(chipTexts(page)).toHaveCount(0);
    await expect(page.locator(".result-count")).toHaveText("40 results");
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 5");
    expect(requestedQueries.length, "one reset fetches exactly one page").toBe(requestsBeforeReset + 1);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toEqual({
      sort: "year-desc", page: "1", pageSize: "8",
    });
    await expect(page.locator("#listings-sort-filter")).toHaveValue("year-desc");
    await expect(page.locator("#listings-make-filter")).toHaveValue("");
    await expect(page.locator("#listings-model-filter")).toHaveCount(0);
    await expect(page.locator("#listings-location-filter")).toHaveValue("");
    await expect(page.locator("#listings-year-from")).toHaveValue("");
    await expect(page.locator("#listings-year-to")).toHaveValue("");
    await expect(page.locator("#listings-mileage-from")).toHaveValue("");
    await expect(page.locator("#listings-mileage-to")).toHaveValue("");
    await expect(page.locator("#listings-fuel-filter")).toHaveValue("");
    await expect(page.locator("#listings-transmission-filter")).toHaveValue("");
    await expect(bodyTypeFilter(page)).toHaveValue("");
  });

  test("removing the make chip during a pending model-options request leaves no stale model state", async ({ page }) => {
    const allListings = createChipFixture();
    const requestedQueries: string[] = [];
    let modelOptionRequests = 0;

    await page.route("**/api/listings/makes", route => route.fulfill({ json: createMakeOptions(allListings) }));
    await mockLocationOptions(page, allListings);
    await page.route("**/api/listings/models*", async route => {
      modelOptionRequests++;
      // The options stay in flight long enough for the make chip to be removed first.
      await new Promise(resolve => setTimeout(resolve, 1500));
      await routeModelOptions(route, allListings);
    });
    await page.route("**/api/listings/page*", async route => {
      const url = new URL(route.request().url());
      requestedQueries.push(url.searchParams.toString());
      const make = normalizeFilter(url.searchParams.get("make"));
      const model = normalizeFilter(url.searchParams.get("model"));
      const sort = url.searchParams.get("sort");
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const filtered = orderListings(selectByMakeAndModel(allListings, make, model), sort);
      await route.fulfill({ json: createPagedResponse(filtered, pageNumber, PAGE_SIZE) });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
    await expect(page.locator("#listings-model-filter")).toBeVisible();
    await expectChipTexts(page, ["Make: Tesla"]);
    expect(modelOptionRequests).toBe(1);

    await chipRemoveButton(page, "Remove Make filter: Tesla").click();
    await expect(chipRow(page)).toHaveCount(0);
    await expect(page.locator("#listings-model-filter")).toHaveCount(0);
    const queriesAfterRemoval = requestedQueries.length;
    expect(Object.fromEntries(lastQuery(requestedQueries))).toEqual({ page: "1", pageSize: "8" });

    // After the delayed options response window passes, the stale response must not restore any
    // model control, model chip, or extra listings request.
    await page.waitForTimeout(2000);
    await expect(page.locator("#listings-model-filter")).toHaveCount(0);
    await expect(chipRow(page)).toHaveCount(0);
    expect(requestedQueries.length, "a stale model-options response must not refetch listings").toBe(queriesAfterRemoval);
    expect(lastQuery(requestedQueries).has("model")).toBe(false);
  });

  test("chip labels, remove names, and the reset action are localized for EN, UK, and RU at 390px and 1440px", async ({ page }) => {
    const allListings = createChipFixture();
    await mockFilterableListingsRoutes(page, allListings, []);

    const locales = [
      {
        label: "en", preferences: DEFAULT_PREFERENCES, group: "Applied filters", clear: "Clear filters",
        apply: "Show results",
        removeName: (kind: string, value: string) => `Remove ${kind} filter: ${value}`,
        kinds: ["Make", "Model", "Location", "Model year from", "Model year to", "Mileage from (km)", "Mileage to (km)", "Fuel", "Transmission", "Body type"],
        values: ["Tesla", "Model 3", "Kyiv, Ukraine", "2003", "2032", "5000", "20000", "Electric", "Automatic", "SUV"],
      },
      {
        label: "uk", preferences: { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" },
        group: "Застосовані фільтри", clear: "Скинути фільтри", apply: "Показати результати",
        removeName: (kind: string, value: string) => `Видалити фільтр «${kind}»: ${value}`,
        kinds: ["Марка", "Модель", "Локація", "Рік випуску від", "Рік випуску до", "Пробіг від (км)", "Пробіг до (км)", "Паливо", "Коробка", "Тип кузова"],
        values: ["Tesla", "Model 3", "Kyiv, Ukraine", "2003", "2032", "5000", "20000", "Електро", "Автомат", "Позашляховик"],
      },
      {
        label: "ru", preferences: { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" },
        group: "Применённые фильтры", clear: "Сбросить фильтры", apply: "Показать результаты",
        removeName: (kind: string, value: string) => `Удалить фильтр «${kind}»: ${value}`,
        kinds: ["Марка", "Модель", "Локация", "Год выпуска от", "Год выпуска до", "Пробег от (км)", "Пробег до (км)", "Топливо", "Коробка", "Тип кузова"],
        values: ["Tesla", "Model 3", "Kyiv, Ukraine", "2003", "2032", "5000", "20000", "Электро", "Автомат", "Внедорожник"],
      },
    ];

    for (const locale of locales) {
      for (const viewportSize of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewportSize);
        await gotoApp(page, "/listings", ".listings-page");
        await seedPreferences(page, locale.preferences, ".listings-page");
        // Applying the whole set closes the mobile panel through its own localized primary action.
        await applyEveryFilter(page, locale.apply);
        await selectBodyType(page, "SUV", locale.apply);

        await expect(page.getByRole("group", { name: locale.group }), `${locale.label} chip group`).toBeVisible();
        const expectedChips = locale.kinds.map((kind, index) => `${kind}: ${locale.values[index]}`);
        await expectChipTexts(page, expectedChips, `${locale.label} chip labels at ${viewportSize.width}px`);
        await expect(page.locator(".filter-chip-value"), `${locale.label} data values stay untranslated`)
          .toHaveText(["Tesla", "Model 3", "Kyiv, Ukraine", "2003", "2032", "5000", "20000", locale.values[7], locale.values[8], locale.values[9]]);

        for (let index = 0; index < locale.kinds.length; index++) {
          await expect(
            chipRemoveButton(page, locale.removeName(locale.kinds[index], locale.values[index])),
            `${locale.label} remove name for ${locale.kinds[index]}`,
          ).toHaveCount(1);
        }

        const clearButton = page.getByRole("button", { name: locale.clear, exact: true });
        await expect(clearButton, `${locale.label} reset action`).toBeVisible();

        // Chips wrap instead of widening the document, at mobile and desktop widths.
        const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        expect(overflow, `${locale.label} horizontal overflow at ${viewportSize.width}px`).toBe(0);

        // Playwright 1.64.1 has no allBoundingBoxes(), so each chip is measured with the supported
        // per-element boundingBox(); it resolves to null when a chip is detached or hidden.
        const chips = page.locator(".filter-chip");
        await expect(chips, `${locale.label} chip count at ${viewportSize.width}px`)
          .toHaveCount(locale.kinds.length);
        for (let index = 0; index < locale.kinds.length; index++) {
          const box = await chips.nth(index).boundingBox();
          expect(box, `${locale.label} chip ${index} bounds at ${viewportSize.width}px`).not.toBeNull();
          expect(box!.x, `${locale.label} chip left edge at ${viewportSize.width}px`).toBeGreaterThanOrEqual(0);
          expect(Math.ceil(box!.x + box!.width), `${locale.label} chip right edge at ${viewportSize.width}px`)
            .toBeLessThanOrEqual(viewportSize.width);
          expect(box!.height, `${locale.label} chip height at ${viewportSize.width}px`).toBeGreaterThanOrEqual(28);
        }
        const clearBox = await clearButton.boundingBox();
        expect(clearBox, `${locale.label} reset action bounds`).not.toBeNull();
        expect(Math.ceil(clearBox!.x + clearBox!.width), `${locale.label} reset action right edge`)
          .toBeLessThanOrEqual(viewportSize.width);

        await clearButton.click();
        await expect(chipRow(page), `${locale.label} reset clears the chip row`).toHaveCount(0);
      }
    }
  });

  // --- Keyword search -------------------------------------------------------------------------
  // The field is a draft until it is submitted explicitly, so every case below drives the real
  // submit path (Search button or Enter) and asserts the exact listings query it produced.
  test("search applies only on explicit submit, keeps the current results while typing, and clears on an empty submit", async ({ page }) => {
    const allListings = createSearchFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const keywordInput = page.locator("#listings-search-input");
    const submitButton = page.getByRole("button", { name: "Search", exact: true });
    await expect(keywordInput).toBeVisible();
    await expect(submitButton).toBeEnabled();
    await expect(page.locator(".result-count")).toHaveText("14 results");
    await expect(chipRow(page)).toHaveCount(0);
    const initialRequests = requestedQueries.length;

    // Typing a draft - surrounding whitespace included - changes nothing on screen.
    await keywordInput.click();
    await keywordInput.fill("  corolla  ");
    await expect(page.locator(".result-count"), "a search draft must keep the current results").toHaveText("14 results");
    await expect(page.locator(".listing-card")).toHaveCount(8);
    await expect(chipRow(page), "an unapplied search draft must not create a chip").toHaveCount(0);
    expect(requestedQueries.length, "typing a search draft must not fetch listings").toBe(initialRequests);

    // The Search button applies the trimmed query.
    await submitButton.click();
    await expect(page.locator(".result-count")).toHaveText("2 results");
    await expect(page.locator(".model-heading")).toHaveText(["Corolla Hybrid", "Corolla Hybrid"]);
    await expectChipTexts(page, ["Search: corolla"]);
    await expect(keywordInput).toHaveValue("corolla");
    expect(requestedQueries.length, "one submit fetches exactly one page").toBe(initialRequests + 1);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toEqual({ q: "corolla", page: "1", pageSize: "8" });

    // Enter inside the field is the same explicit submit.
    await keywordInput.fill("leaf");
    await keywordInput.press("Enter");
    await expect(page.locator(".result-count")).toHaveText("1 result");
    await expect(page.locator(".make-label")).toHaveText(["Nissan"]);
    expect(lastQuery(requestedQueries).get("q")).toBe("leaf");

    // Submitting an empty field clears the applied query, its chip, and its draft.
    const requestsBeforeClear = requestedQueries.length;
    await keywordInput.fill("");
    await keywordInput.press("Enter");
    await expect(page.locator(".result-count")).toHaveText("14 results");
    await expect(chipRow(page)).toHaveCount(0);
    await expect(keywordInput).toHaveValue("");
    expect(requestedQueries.length).toBe(requestsBeforeClear + 1);
    expect(lastQuery(requestedQueries).has("q")).toBe(false);

    // A submit that leaves the applied query unchanged never fetches.
    const requestsAfterClear = requestedQueries.length;
    await submitButton.click();
    expect(requestedQueries.length, "re-submitting the same query must not fetch listings").toBe(requestsAfterClear);
  });

  test("search matches make, model, trim, and location text case-insensitively and restarts pagination on page 1", async ({ page }) => {
    const allListings = createSearchFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const keywordInput = page.locator("#listings-search-input");
    const submitButton = page.getByRole("button", { name: "Search", exact: true });
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 2");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 2");

    const searchCases = [
      { keyword: "TOYOTA", results: "2 results", makes: ["Toyota", "Toyota"] },
      { keyword: "leaf", results: "1 result", makes: ["Nissan"] },
      { keyword: "M Sport", results: "2 results", makes: ["BMW", "BMW"] },
      { keyword: "lviv", results: "3 results", makes: ["BMW", "Kia", "Nissan"] },
    ];

    for (const searchCase of searchCases) {
      await keywordInput.fill(searchCase.keyword);
      await submitButton.click();
      await expect(page.locator(".result-count"), `keyword "${searchCase.keyword}"`).toHaveText(searchCase.results);
      await expect(page.locator(".make-label"), `keyword "${searchCase.keyword}" matches its field`).toHaveText(searchCase.makes);
      await expect(page.locator(".pagination-indicator"), `keyword "${searchCase.keyword}" restarts on page 1`).toHaveText("Page 1 of 1");
      expect(lastQuery(requestedQueries).get("q"), `keyword "${searchCase.keyword}" is sent trimmed`).toBe(searchCase.keyword);
      expect(lastQuery(requestedQueries).get("page")).toBe("1");
      await expectChipTexts(page, [`Search: ${searchCase.keyword}`], `keyword "${searchCase.keyword}" chip`);
    }
  });

  test("search treats percent, underscore, and backslash as literal characters", async ({ page }) => {
    const allListings = createSearchFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const keywordInput = page.locator("#listings-search-input");
    const submitButton = page.getByRole("button", { name: "Search", exact: true });

    // Only the listing whose make is literally "Auto%_Group" matches; "AutoZGroup" matches only a
    // wildcard reading of the same query.
    await keywordInput.fill("auto%_group");
    await submitButton.click();
    await expect(page.locator(".result-count")).toHaveText("1 result");
    await expect(page.locator(".make-label")).toHaveText(["Auto%_Group"]);
    expect(requestedQueries.at(-1)).toContain("q=auto%25_group");
    expect(lastQuery(requestedQueries).get("q")).toBe("auto%_group");

    // A query that only makes sense as a wildcard matches nothing.
    await keywordInput.fill("auto%group");
    await submitButton.click();
    await expect(page.locator(".browsing-feedback")).toContainText(/no results/i);
    expect(requestedQueries.at(-1)).toContain("q=auto%25group");

    await keywordInput.fill("road\\%_way");
    await submitButton.click();
    await expect(page.locator(".result-count")).toHaveText("1 result");
    await expect(page.locator(".model-heading")).toHaveText(["AnyXGroup Base"]);
    expect(requestedQueries.at(-1)).toContain("q=road%5C%25_way");
    expect(lastQuery(requestedQueries).get("q")).toBe("road\\%_way");
    await expectChipTexts(page, ["Search: road\\%_way"]);
  });

  test("search composes with make, model, location, and sort, and chip removal clears only the query", async ({ page }) => {
    const allListings = createSearchFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const keywordInput = page.locator("#listings-search-input");
    const submitButton = page.getByRole("button", { name: "Search", exact: true });

    await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
    await selectComboboxOption(page, page.locator("#listings-location-filter"), "Kyiv, Ukraine");
    await expect(page.locator(".result-count")).toHaveText("3 results");

    await keywordInput.fill("long");
    await submitButton.click();
    await expect(page.locator(".result-count")).toHaveText("2 results");
    await expectChipTexts(page, ["Search: long", "Make: Tesla", "Location: Kyiv, Ukraine"]);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toEqual({
      make: "Tesla", location: "Kyiv, Ukraine", q: "long", page: "1", pageSize: "8",
    });

    // Sort stays a result order: applying it keeps the query and every other filter.
    await page.locator("#listings-sort-filter").selectOption("year-desc");
    await expect(page.locator(".model-heading")).toHaveText(["Model Y Long Range", "Model 3 Long Range"]);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      make: "Tesla", location: "Kyiv, Ukraine", q: "long", sort: "year-desc", page: "1",
    });

    await chipRemoveButton(page, "Remove Search filter: long").click();
    await expect(page.locator(".result-count")).toHaveText("3 results");
    await expect(keywordInput).toHaveValue("");
    await expectChipTexts(page, ["Make: Tesla", "Location: Kyiv, Ukraine"]);
    expect(lastQuery(requestedQueries).has("q")).toBe(false);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      make: "Tesla", location: "Kyiv, Ukraine", sort: "year-desc", page: "1",
    });
  });

  test("clear filters removes the applied query and its draft, keeps the sort, and resets to page 1", async ({ page }) => {
    const allListings = createSearchFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const keywordInput = page.locator("#listings-search-input");
    const submitButton = page.getByRole("button", { name: "Search", exact: true });

    await page.locator("#listings-sort-filter").selectOption("year-desc");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 2");

    await keywordInput.fill("corolla");
    await submitButton.click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 1");
    await page.locator("#listings-year-from").fill("2023");
    await page.locator("#listings-year-from").press("Enter");
    await expectChipTexts(page, ["Search: corolla", "Model year from: 2023"]);

    await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expect(chipRow(page)).toHaveCount(0);
    await expect(page.locator(".result-count")).toHaveText("14 results");
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 2");
    await expect(keywordInput).toHaveValue("");
    await expect(page.locator("#listings-year-from")).toHaveValue("");
    await expect(page.locator("#listings-sort-filter")).toHaveValue("year-desc");
    expect(Object.fromEntries(lastQuery(requestedQueries))).toEqual({
      sort: "year-desc", page: "1", pageSize: "8",
    });
  });

  test("search field, submit action, chip, and removal name are localized for EN, UK, and RU at 390px and 1440px", async ({ page }) => {
    const allListings = createSearchFixture();
    await mockFilterableListingsRoutes(page, allListings, []);

    const locales = [
      {
        label: "en", preferences: DEFAULT_PREFERENCES, field: "Search listings",
        placeholder: "Make, model, trim, or location", submit: "Search",
        kind: "Search", remove: "Remove Search filter: lviv", clear: "Clear filters",
      },
      {
        label: "uk", preferences: { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" },
        field: "Пошук оголошень", placeholder: "Марка, модель, комплектація або локація",
        submit: "Пошук", kind: "Пошук", remove: "Видалити фільтр «Пошук»: lviv", clear: "Скинути фільтри",
      },
      {
        label: "ru", preferences: { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" },
        field: "Поиск объявлений", placeholder: "Марка, модель, комплектация или локация",
        submit: "Поиск", kind: "Поиск", remove: "Удалить фильтр «Поиск»: lviv", clear: "Сбросить фильтры",
      },
    ];

    for (const locale of locales) {
      for (const viewportSize of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewportSize);
        await gotoApp(page, "/listings", ".listings-page");
        await seedPreferences(page, locale.preferences, ".listings-page");

        const keywordInput = page.locator("#listings-search-input");
        const submitButton = page.getByRole("button", { name: locale.submit, exact: true });
        await expect(keywordInput, `${locale.label} search accessible name`).toHaveAccessibleName(locale.field);
        await expect(keywordInput, `${locale.label} search placeholder`).toHaveAttribute("placeholder", locale.placeholder);
        await expect(submitButton, `${locale.label} submit action`).toBeVisible();

        await keywordInput.fill("lviv");
        await submitButton.click();
        await expect(page.locator(".listing-card"), `${locale.label} applied search at ${viewportSize.width}px`)
          .toHaveCount(3);
        await expectChipTexts(page, [`${locale.kind}: lviv`], `${locale.label} search chip`);
        await expect(chipRemoveButton(page, locale.remove), `${locale.label} chip removal name`)
          .toHaveAccessibleName(locale.remove);

        const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        expect(overflow, `${locale.label} horizontal overflow at ${viewportSize.width}px`).toBe(0);
        const inputBox = await keywordInput.boundingBox();
        expect(inputBox, `${locale.label} search field bounds`).not.toBeNull();
        expect(inputBox!.x).toBeGreaterThanOrEqual(0);
        expect(Math.ceil(inputBox!.x + inputBox!.width), `${locale.label} search field right edge`)
          .toBeLessThanOrEqual(viewportSize.width);
        const submitBox = await submitButton.boundingBox();
        expect(submitBox, `${locale.label} submit action bounds`).not.toBeNull();
        expect(Math.ceil(submitBox!.x + submitBox!.width), `${locale.label} submit action right edge`)
          .toBeLessThanOrEqual(viewportSize.width);

        if (viewportSize.width === 1440) {
          // The header row keeps only the search field and the sort selector; the transmission
          // selector belongs to the persistent sidebar, so it is no longer on the header row.
          const sortBox = await page.locator("#listings-sort-filter").boundingBox();
          const transmissionBox = await page.locator("#listings-transmission-filter").boundingBox();
          expect(sortBox).not.toBeNull();
          expect(transmissionBox).not.toBeNull();
          expect(Math.abs(inputBox!.y - sortBox!.y), `${locale.label} search aligns with sort at 1440px`)
            .toBeLessThanOrEqual(8);
          await expect(filterTrigger(page), `${locale.label} no trigger in the desktop header`)
            .toBeHidden();
          await expect(filterPanel(page), `${locale.label} sidebar is rendered at 1440px`)
            .toBeVisible();
          await expect(filterPanel(page).locator("#listings-transmission-filter"),
            `${locale.label} transmission belongs to the sidebar`).toHaveCount(1);
          expect(transmissionBox!.y, `${locale.label} transmission sits below the header row`)
            .toBeGreaterThan(sortBox!.y);
        }

        await chipRemoveButton(page, locale.remove).click();
        await expect(chipRow(page), `${locale.label} search chip removal`).toHaveCount(0);
        await expect(keywordInput, `${locale.label} removal clears the draft`).toHaveValue("");
        await expect(page.locator(".listing-card"), `${locale.label} results after removal`).toHaveCount(8);
      }
    }
  });

  // --- Responsive filter panel cases -------------------------------------------------------
  // 14 listings for the panel cases: the applied year and mileage bounds below each narrow a
  // different slice, so applying or clearing them is visible in the card count and the query log.
  const createPanelFixture = (): ListingCard[] =>
    Array.from({ length: 14 }, (_, index): ListingCard => {
      const id = index + 1;
      return {
        id,
        make: id % 2 === 0 ? "BMW" : "Tesla",
        model: id % 3 === 0 ? "Model Y" : "Model 3",
        trimOrVariant: "Base",
        year: 2016 + (id % 7),
        price: 20000 + id,
        originalCurrencyCode: "USD",
        mileage: 1000 * id,
        fuelType: "Electric",
        transmission: "Automatic",
        location: "Kyiv, Ukraine",
        imageUrl: null,
        isNew: false,
      };
    });

  const activePanelFocusState = async (page: Page): Promise<{ insidePanel: boolean; name: string }> =>
    await page.evaluate(() => {
      const panel = document.querySelector("#listings-filter-panel");
      const active = document.activeElement;
      if (!(active instanceof Element)) {
        return { insidePanel: false, name: "none" };
      }

      const label = active.getAttribute("aria-label")
        ?? (active.textContent ?? "").trim()
        ?? active.tagName.toLowerCase();
      return { insidePanel: panel !== null && panel.contains(active), name: label };
    });

  test("390px filter panel opens from the trigger and closes from its close button or Escape", async ({ page }) => {
    const requestedQueries: string[] = [];
    await page.setViewportSize({ width: 390, height: 844 });
    await mockFilterableListingsRoutes(page, createPanelFixture(), requestedQueries);
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // Below the desktop breakpoint the controls are hidden until the localized trigger opens them,
    // and the trigger is the only entry point.
    await expect(filterPanel(page)).toBeHidden();
    await expect(filterTrigger(page)).toBeVisible();
    await expect(filterTrigger(page)).toHaveAccessibleName("Filters");
    await expect(filterTrigger(page)).toHaveAttribute("aria-expanded", "false");
    await expect(showResultsButton(page)).toHaveCount(0);
    const requestsAfterLoad = requestedQueries.length;

    await openFilterPanel(page);
    await expect(filterBackdrop(page)).toHaveCount(1);
    await expect(filterPanel(page).getByRole("heading", { name: "Filters" })).toBeVisible();
    await expect(page.locator("#listings-make-filter")).toHaveCount(1);
    await expect(page.locator("#listings-year-from")).toHaveCount(1);
    expect(requestedQueries.length, "opening the panel must not fetch listings").toBe(requestsAfterLoad);

    await filterPanelCloseButton(page).click();
    await expectFilterPanelClosed(page);
    await expect(filterBackdrop(page)).toHaveCount(0);
    await expect(filterTrigger(page)).toBeFocused();

    // Escape is the other close path and also returns focus to the trigger.
    await openFilterPanel(page);
    await page.keyboard.press("Escape");
    await expectFilterPanelClosed(page);
    await expect(filterTrigger(page)).toBeFocused();
    expect(requestedQueries.length, "closing the panel must not fetch listings").toBe(requestsAfterLoad);
  });

  test("390px open panel traps Tab and Shift+Tab, and the shell behind it is unreachable", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockFilterableListingsRoutes(page, createPanelFixture(), []);
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await openFilterPanel(page);

    // Everything outside the dialog is inert, including the app shell's bottom navigation. `inert`
    // is an HTML boolean attribute, so the contract is its presence: the component renders it on the
    // header and results column as `inert="true"`, while the modal script marks the rest of the shell
    // with `inert=""`. Asserting one specific value would test the writer, not the behaviour.
    await expect(page.locator(".page-header"), "header is inert behind the open panel")
      .toHaveAttribute("inert");
    await expect(page.locator(".listings-main"), "results column is inert behind the open panel")
      .toHaveAttribute("inert");
    await expect(page.locator("nav.bottom-nav"), "bottom navigation is inert behind the open panel")
      .toHaveAttribute("inert");
    await expect(filterPanel(page), "the dialog itself is never inert").not.toHaveAttribute("inert");

    // Focus starts on the dialog container, so the first Tab is pulled into the dialog rather than
    // continuing to whatever precedes the panel in document order.
    await expect(filterPanel(page)).toBeFocused();
    await page.keyboard.press("Tab");
    let focusState = await activePanelFocusState(page);
    expect(focusState.insidePanel, `first Tab stays in the panel (${focusState.name})`).toBe(true);

    // A long Tab walk can never reach the inert header, results, or bottom navigation.
    for (let index = 0; index < 12; index++) {
      await page.keyboard.press("Tab");
      focusState = await activePanelFocusState(page);
      expect(focusState.insidePanel, `Tab ${index + 2} stays in the panel (${focusState.name})`).toBe(true);
    }

    // Both directions wrap at the dialog boundaries instead of leaving it.
    await showResultsButton(page).focus();
    await page.keyboard.press("Tab");
    focusState = await activePanelFocusState(page);
    expect(focusState.insidePanel, "Tab from the last control wraps inside the panel").toBe(true);
    expect(focusState.name).toBe("Close filters");
    await page.keyboard.press("Shift+Tab");
    focusState = await activePanelFocusState(page);
    expect(focusState.insidePanel, "Shift+Tab from the first control wraps inside the panel").toBe(true);
    expect(focusState.name).toBe("Show results");

    // Inert is not only a visual claim: an attempted focus on the sort selector behind the dialog
    // is refused, so keyboard input cannot reach the background.
    const focusAttempt = await page.evaluate(() => {
      const sortFilter = document.querySelector<HTMLElement>("#listings-sort-filter");
      sortFilter?.focus();
      const active = document.activeElement;
      return active instanceof HTMLElement ? (active.id ?? active.tagName.toLowerCase()) : "none";
    });
    expect(focusAttempt, "the background sort selector cannot take focus while the panel is open")
      .not.toBe("listings-sort-filter");

    await page.keyboard.press("Escape");
    await expectFilterPanelClosed(page);
    // Closing the dialog removes the inert state from both writers, not only from the shell.
    await expect(page.locator(".page-header"), "header is focusable again after closing")
      .not.toHaveAttribute("inert");
    await expect(page.locator(".listings-main"), "results column is focusable again after closing")
      .not.toHaveAttribute("inert");
    await expect(page.locator("nav.bottom-nav"), "bottom navigation is focusable again after closing")
      .not.toHaveAttribute("inert");
    await page.locator("#listings-sort-filter").focus();
    await expect(page.locator("#listings-sort-filter")).toBeFocused();
  });

  test("390px and 768px open panel paints above the bottom navigation and keeps both actions reachable", async ({ page }) => {
    await mockFilterableListingsRoutes(page, createChipFixture(), []);

    for (const viewportSize of [{ width: 390, height: 844 }, { width: 768, height: 900 }]) {
      await page.setViewportSize(viewportSize);
      await gotoApp(page, "/listings", ".listings-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
      await applyEveryFilter(page);

      await openFilterPanel(page);
      const layering = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>("#listings-filter-panel");
        const nav = document.querySelector<HTMLElement>("nav.bottom-nav");
        const navBounds = nav === null ? null : nav.getBoundingClientRect();
        const applyBounds = document.querySelector<HTMLElement>(".filter-panel-apply")?.getBoundingClientRect() ?? null;
        const panelBounds = panel?.getBoundingClientRect() ?? null;
        return {
          panelZIndex: panel === null ? Number.NaN : Number.parseInt(getComputedStyle(panel).zIndex, 10),
          navZIndex: nav === null ? Number.NaN : Number.parseInt(getComputedStyle(nav).zIndex, 10),
          navDisplay: nav === null ? "none" : getComputedStyle(nav).display,
          navTop: navBounds?.top ?? Number.NaN,
          applyCenterY: applyBounds === null ? Number.NaN : applyBounds.top + applyBounds.height / 2,
          applyBottom: applyBounds?.bottom ?? Number.NaN,
          panelBottom: panelBounds?.bottom ?? Number.NaN,
        };
      });

      // The shell navigation is visible at this width and its band really does overlap the panel's
      // action row, so the layering has to put the modal on top.
      expect(layering.navDisplay, `bottom navigation is visible at ${viewportSize.width}px`).not.toBe("none");
      expect(Number.isNaN(layering.navZIndex) || Number.isNaN(layering.panelZIndex),
        `both layers report a numeric z-index at ${viewportSize.width}px`).toBe(false);
      expect(layering.navTop, `the action row overlaps the navigation band at ${viewportSize.width}px`)
        .toBeLessThan(layering.applyCenterY);
      expect(layering.panelZIndex, `panel z-index above the bottom navigation at ${viewportSize.width}px`)
        .toBeGreaterThan(layering.navZIndex);

      // Pointer reachability: hit testing at the centre of each action returns that action.
      for (const selector of [".filter-panel-apply", ".filter-panel-clear"]) {
        expect(await ownerAtElementCenter(page, selector),
          `${selector} is covered by another layer at ${viewportSize.width}px`).not.toBeNull();
      }

      // Both actions stay inside the viewport and keep a touch-sized box.
      const actions = await page.locator(".filter-panel-actions").boundingBox();
      expect(actions, `action row bounds at ${viewportSize.width}px`).not.toBeNull();
      expect(Math.ceil(actions!.y + actions!.height)).toBeLessThanOrEqual(viewportSize.height);
      expect(layering.panelBottom).toBeLessThanOrEqual(viewportSize.height + 1);
      for (const selector of [".filter-panel-apply", ".filter-panel-clear"]) {
        const box = await page.locator(selector).boundingBox();
        expect(box, `${selector} bounds at ${viewportSize.width}px`).not.toBeNull();
        expect(box!.height, `${selector} height at ${viewportSize.width}px`).toBeGreaterThanOrEqual(44);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(Math.ceil(box!.x + box!.width)).toBeLessThanOrEqual(viewportSize.width);
      }

      // Keyboard reachability: the primary action activates without a pointer.
      await showResultsButton(page).focus();
      await page.keyboard.press("Enter");
      await expectFilterPanelClosed(page);
      await expect(filterTrigger(page)).toBeFocused();
      await expectChipTexts(page, [
        "Make: Tesla", "Model: Model 3", "Location: Kyiv, Ukraine",
        "Model year from: 2003", "Model year to: 2032",
        "Mileage from (km): 5000", "Mileage to (km): 20000",
        "Fuel: Electric", "Transmission: Automatic",
      ], `applied chips survive the panel round trip at ${viewportSize.width}px`);

      // Pointer reachability: the secondary action activates with a click and keeps the applied set.
      await openFilterPanel(page);
      await panelClearButton(page).click();
      await expect(filterPanel(page)).toBeVisible();
      await expectChipTexts(page, [], `Clear filters inside the panel empties the chip row at ${viewportSize.width}px`);
      await closeFilterPanelWithResults(page);
    }
  });

  test("mobile filter panel keeps one control set across the 1024px breakpoint and returns focus", async ({ page }) => {
    const requestedQueries: string[] = [];
    await page.setViewportSize({ width: 390, height: 844 });
    await mockFilterableListingsRoutes(page, createPanelFixture(), requestedQueries);
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await openFilterPanel(page);
    await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
    await expectChipTexts(page, ["Make: Tesla"]);
    const requestsAfterMake = requestedQueries.length;

    // Widening past the desktop breakpoint ends the modal state: the same single element becomes
    // the sidebar, the trigger and backdrop are dropped, and the applied filter survives. The app
    // settles that change asynchronously (matchMedia listener -> component callback -> re-render),
    // so the modal state and everything derived from it are asserted eventually instead of read once
    // from the class list immediately after the viewport change.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => filterPanelIsOpen(page),
      { message: "the modal state ends at the desktop breakpoint", timeout: 10_000 }).toBe(false);
    await expect(filterPanel(page), "the same element stays visible as the sidebar").toBeVisible();
    await expect(filterPanel(page), "the sidebar is the complementary region, not a dialog")
      .toHaveAttribute("role", "complementary");
    await expect(filterPanel(page), "the sidebar keeps no aria-modal contract").not.toHaveAttribute("aria-modal");
    await expect(filterBackdrop(page), "the backdrop is dropped with the modal state").toHaveCount(0);
    await expect(filterTrigger(page), "the trigger is dropped at the desktop width").toBeHidden();
    await expect(page.locator(".filter-panel-actions"), "the action row is dropped with the modal state")
      .toHaveCount(0);
    await expect(page.locator("#listings-make-filter")).toHaveCount(1);
    await expectChipTexts(page, ["Make: Tesla"]);
    await expect(page.locator("#listings-make-filter")).toHaveValue("Tesla");

    // Focus is not stranded: it stays inside the panel that remains on screen. The focus repair runs
    // in the same layout-change path as the modal state, so it is polled with the same patience.
    await expect.poll(() => activePanelFocusState(page),
      { message: "focus stays in the sidebar after widening", timeout: 10_000 })
      .toMatchObject({ insidePanel: true });
    expect(requestedQueries.length, "the breakpoint change must not refetch listings").toBe(requestsAfterMake);

    // Narrowing back re-arms the modal layout without duplicating the controls.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(filterPanel(page), "the sidebar becomes the hidden modal again").toBeHidden();
    await expect(filterTrigger(page)).toBeVisible();
    await expect(filterTrigger(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#listings-make-filter")).toHaveCount(1);
    await expectChipTexts(page, ["Make: Tesla"]);
    await expect.poll(async () => await page.evaluate(() => {
      const active = document.activeElement;
      return active instanceof HTMLElement ? (active.id ?? active.tagName.toLowerCase()) : "none";
    }), { message: "narrowing must not leave focus on a hidden control", timeout: 10_000 })
      .not.toBe("listings-make-filter");

    await openFilterPanel(page);
    await expect(page.locator("#listings-make-filter")).toHaveValue("Tesla");
    await closeFilterPanelWithResults(page);
    expect(requestedQueries.length, "the narrow/wide transition must not add listings requests").toBe(requestsAfterMake);
  });

  test("panel Show results keeps sort and applied filters, Clear filters resets drafts only when nothing is applied", async ({ page }) => {
    const requestedQueries: string[] = [];
    await page.setViewportSize({ width: 390, height: 844 });
    await mockFilterableListingsRoutes(page, createChipFixture(), requestedQueries);
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // The sort selector stays in the header; the panel must not change it.
    await page.locator("#listings-sort-filter").selectOption("year-desc");
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 5");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 5");

    await openFilterPanel(page);
    const requestsBeforeRanges = requestedQueries.length;

    // Each range group keeps its own commit contract: Enter in the year field applies the year bound
    // in exactly one request while the mileage draft is still untouched.
    await page.locator("#listings-year-from").fill("2036");
    await page.locator("#listings-year-from").press("Enter");
    await expect.poll(() => requestedQueries.length).toBe(requestsBeforeRanges + 1);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      yearFrom: "2036", sort: "year-desc", page: "1",
    });
    expect(lastQuery(requestedQueries).has("mileageTo")).toBe(false);

    // The remaining draft is committed by the panel action together with the already applied year
    // bound, in one further request.
    await page.locator("#listings-mileage-to").fill("20000");
    const requestsBeforeApply = requestedQueries.length;
    await showResultsButton(page).click();
    await expect.poll(() => requestedQueries.length).toBe(requestsBeforeApply + 1);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      yearFrom: "2036", mileageTo: "20000", sort: "year-desc", page: "1",
    });
    await expectFilterPanelClosed(page);
    await expect(page.locator("#listings-sort-filter")).toHaveValue("year-desc");
    // Four of the five remaining model years survive the mileage bound, so the applied pair
    // collapses the five result pages back to one and page 2 is no longer reachable.
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 1");
    await expectChipTexts(page, ["Model year from: 2036", "Mileage to (km): 20000"]);
    await expect(page.locator(".filter-chip-remove")).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();

    // Reopening keeps both applied bounds in the controls and keeps the trigger badge in sync.
    await openFilterPanel(page);
    await expect(page.locator("#listings-year-from")).toHaveValue("2036");
    await expect(page.locator("#listings-mileage-to")).toHaveValue("20000");
    await expect(filterTrigger(page).locator(".filter-trigger-badge")).toHaveText("2");
    await expect(filterTrigger(page)).toHaveAccessibleName("Filters, 2 active filters");

    // A second Show results over unchanged drafts adds no request.
    const requestsBeforeReapply = requestedQueries.length;
    await showResultsButton(page).click();
    await page.waitForTimeout(400);
    expect(requestedQueries.length, "re-applying unchanged drafts must not fetch").toBe(requestsBeforeReapply);
    await expectFilterPanelClosed(page);
    await expectChipTexts(page, ["Model year from: 2036", "Mileage to (km): 20000"]);

    // Clear filters removes every applied filter and its drafts, keeps the sort, and leaves the
    // page on 1. It does not close the panel, so the buyer can keep editing.
    await openFilterPanel(page);
    await page.locator("#listings-fuel-filter").selectOption("Electric");
    await expectChipTexts(page, [
      "Model year from: 2036",
      "Mileage to (km): 20000",
      "Fuel: Electric",
    ]);
    const requestsBeforeClear = requestedQueries.length;
    await panelClearButton(page).click();
    await expect.poll(() => requestedQueries.length).toBe(requestsBeforeClear + 1);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({ sort: "year-desc", page: "1" });
    expect(lastQuery(requestedQueries).has("yearFrom")).toBe(false);
    expect(lastQuery(requestedQueries).has("mileageTo")).toBe(false);
    expect(lastQuery(requestedQueries).has("fuelType")).toBe(false);
    await expectChipTexts(page, []);
    await expect(page.locator("#listings-year-from")).toHaveValue("");
    await expect(page.locator("#listings-mileage-to")).toHaveValue("");
    await expect(page.locator("#listings-fuel-filter")).toHaveValue("");
    await expect(page.locator("#listings-sort-filter")).toHaveValue("year-desc");
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 5");
    await expect(filterPanel(page)).toBeVisible();
    await expect(filterTrigger(page).locator(".filter-trigger-badge")).toHaveCount(0);

    // With nothing applied, Clear filters only discards the typed drafts and issues no request.
    // The make draft never applies on its own and the mileage draft is rejected, so the blur that
    // the Clear click itself causes cannot commit anything in the background.
    await page.locator("#listings-make-filter").fill("BMW");
    await page.locator("#listings-mileage-from").fill("abc");
    await expect(page.locator("#listings-mileage-error")).toBeVisible();
    await expectChipTexts(page, [], "a typed combobox draft must not become a chip");
    const requestsDuringDrafts = requestedQueries.length;
    await panelClearButton(page).click();
    await page.waitForTimeout(400);
    expect(requestedQueries.length, "clearing drafts-only state must not fetch").toBe(requestsDuringDrafts);
    await expect(page.locator("#listings-make-filter")).toHaveValue("");
    await expect(page.locator("#listings-mileage-from")).toHaveValue("");
    await expect(page.locator("#listings-mileage-error")).toHaveCount(0);
    await expectChipTexts(page, []);

    await closeFilterPanelWithResults(page);
  });

  // The year group and the mileage group stay independent on blur and Enter, as they were before the
  // panel existed: a rejected draft never applies itself and never queries anything, while the other
  // group's valid draft still applies. Show results is the panel action that refuses a half range and
  // keeps the panel open beside the rejected draft.
  test("an invalid year draft applies nothing while the mileage group still applies on its own commit", async ({ page }) => {
    const requestedQueries: string[] = [];
    await page.setViewportSize({ width: 390, height: 844 });
    await mockFilterableListingsRoutes(page, createPanelFixture(), requestedQueries);
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await openFilterPanel(page);
    const yearFrom = page.locator("#listings-year-from");
    const mileageFrom = page.locator("#listings-mileage-from");
    const requestsAfterLoad = requestedQueries.length;

    // The rejected year draft is reported by its own group and sends no request, while typing and on
    // blur.
    await yearFrom.fill("abc");
    await yearFrom.press("Tab");
    await page.waitForTimeout(400);
    expect(requestedQueries.length, "an invalid year draft must not fetch listings").toBe(requestsAfterLoad);
    await expect(page.locator("#listings-year-range-error")).toBeVisible();
    await expect(yearFrom).toHaveValue("abc");
    await expect(yearFrom).toHaveAttribute("aria-invalid", "true");
    await expectChipTexts(page, [], "a rejected draft must not create a chip");

    // The mileage group is untouched by that draft: Enter applies it and fetches exactly once, while
    // the year draft stays a draft with no bound in the query and no chip.
    await mileageFrom.fill("3000");
    await mileageFrom.press("Enter");
    await expect.poll(() => requestedQueries.length).toBe(requestsAfterLoad + 1);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({ mileageFrom: "3000", page: "1" });
    expect(lastQuery(requestedQueries).has("yearFrom")).toBe(false);
    await expectChipTexts(page, ["Mileage from (km): 3000"]);
    await expect(yearFrom).toHaveValue("abc");
    await expect(page.locator("#listings-year-range-error")).toBeVisible();

    // Show results refuses the half range: the panel stays open next to the accessible error, the
    // applied mileage bound survives, and no request is added.
    await showResultsButton(page).click();
    await page.waitForTimeout(400);
    expect(requestedQueries.length, "Show results must not apply a range with a rejected draft")
      .toBe(requestsAfterLoad + 1);
    await expect(filterPanel(page)).toBeVisible();
    await expect(page.locator("#listings-year-range-error")).toBeVisible();
    await expectChipTexts(page, ["Mileage from (km): 3000"]);

    // Correcting the rejected draft applies the year bound in exactly one further request and closes
    // the panel, with both applied bounds in the same query and the same chip row.
    await yearFrom.fill("2019");
    await showResultsButton(page).click();
    await expect.poll(() => requestedQueries.length).toBe(requestsAfterLoad + 2);
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
      yearFrom: "2019", mileageFrom: "3000", page: "1",
    });
    expect(requestedQueries.filter(query => query.includes("yearFrom=2019")).length,
      "the corrected year bound must be requested exactly once").toBe(1);
    await expectFilterPanelClosed(page);
    await expectChipTexts(page, ["Model year from: 2019", "Mileage from (km): 3000"]);
  });

  test("an invalid mileage draft applies nothing while the year group still applies in the panel and in the sidebar", async ({ page }) => {
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, createPanelFixture(), requestedQueries);

    for (const viewportSize of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewportSize);
      await gotoApp(page, "/listings", ".listings-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
      await openFilterPanelWhenModal(page);

      const yearFrom = page.locator("#listings-year-from");
      const mileageFrom = page.locator("#listings-mileage-from");
      const requestsBeforeDrafts = requestedQueries.length;

      // The rejected mileage draft keeps its own localized error and issues no request on blur.
      await mileageFrom.fill("12.5");
      await mileageFrom.press("Tab");
      await page.waitForTimeout(400);
      expect(requestedQueries.length, `a rejected mileage draft must not fetch at ${viewportSize.width}px`)
        .toBe(requestsBeforeDrafts);
      await expect(page.locator("#listings-mileage-error")).toBeVisible();
      await expect(mileageFrom).toHaveValue("12.5");
      await expect(mileageFrom).toHaveAttribute("aria-invalid", "true");
      await expectChipTexts(page, [], "a rejected draft must not create a chip");

      // The year group is independent: Enter applies the valid bound in exactly one request even while
      // the mileage draft is rejected, and that mileage bound stays out of the query.
      await yearFrom.fill("2017");
      await yearFrom.press("Enter");
      await expect.poll(() => requestedQueries.length).toBe(requestsBeforeDrafts + 1);
      expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({ yearFrom: "2017", page: "1" });
      expect(lastQuery(requestedQueries).has("mileageFrom")).toBe(false);
      await expectChipTexts(page, ["Model year from: 2017"]);
      await expect(page.locator("#listings-mileage-error")).toBeVisible();

      // In the modal layout Show results refuses the half range and keeps the panel open; the sidebar
      // offers no such action row.
      if (viewportSize.width < 1024) {
        await showResultsButton(page).click();
        await page.waitForTimeout(400);
        expect(requestedQueries.length, `Show results must not apply a rejected draft at ${viewportSize.width}px`)
          .toBe(requestsBeforeDrafts + 1);
        await expect(filterPanel(page)).toBeVisible();
      }

      // Correcting the mileage and tabbing out of it applies that bound in one further request, and
      // both applied bounds stay coherent in the query, the controls, and the chip row.
      await mileageFrom.fill("5000");
      await mileageFrom.press("Tab");
      await expect.poll(() => requestedQueries.length).toBe(requestsBeforeDrafts + 2);
      expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({
        yearFrom: "2017", mileageFrom: "5000", page: "1",
      });
      // Both viewports share one request log, so the exactly-once claim is scoped to the requests
      // this iteration issued; the same bound is legitimately requested once per viewport.
      const requestsInThisViewport = requestedQueries.slice(requestsBeforeDrafts);
      expect(requestsInThisViewport.filter(query => query.includes("mileageFrom=5000")).length,
        `the corrected mileage bound must be requested exactly once at ${viewportSize.width}px`).toBe(1);
      await expectChipTexts(page, ["Model year from: 2017", "Mileage from (km): 5000"]);
      await expect(page.locator("#listings-mileage-error")).toHaveCount(0);
      await expect(yearFrom).toHaveAttribute("aria-invalid", "false");
      await expect(mileageFrom).toHaveValue("5000");

      await closeFilterPanelIfOpen(page);
    }
  });

  test("panel trigger, title, close, Show results, and Clear filters are named in EN, UK, and RU", async ({ page }) => {
    await mockFilterableListingsRoutes(page, createPanelFixture(), []);

    const locales = [
      {
        label: "en", preferences: DEFAULT_PREFERENCES, filters: "Filters", close: "Close filters",
        apply: "Show results", clear: "Clear filters", badge: "Filters, 3 active filters",
        make: "Make", yearGroup: "Model year", transmission: "Transmission",
        yearFromKind: "Model year from", mileageFromKind: "Mileage from (km)",
      },
      {
        label: "uk", preferences: { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" },
        filters: "Фільтри", close: "Закрити фільтри", apply: "Показати результати",
        clear: "Скинути фільтри", badge: "Фільтри, Активних фільтрів: 3",
        make: "Марка", yearGroup: "Рік випуску", transmission: "Коробка",
        yearFromKind: "Рік випуску від", mileageFromKind: "Пробіг від (км)",
      },
      {
        label: "ru", preferences: { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" },
        filters: "Фильтры", close: "Закрыть фильтры", apply: "Показать результаты",
        clear: "Сбросить фильтры", badge: "Фильтры, Активных фильтров: 3",
        make: "Марка", yearGroup: "Год выпуска", transmission: "Коробка",
        yearFromKind: "Год выпуска от", mileageFromKind: "Пробег от (км)",
      },
    ];

    for (const locale of locales) {
      for (const viewportSize of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewportSize);
        await gotoApp(page, "/listings", ".listings-page");
        await seedPreferences(page, locale.preferences, ".listings-page");

        const isModal = viewportSize.width < 1024;
        if (isModal) {
          // Before any filter is applied the trigger carries only its own localized name.
          await expect(filterTrigger(page), `${locale.label} trigger name at ${viewportSize.width}px`)
            .toHaveAccessibleName(locale.filters);
          await openFilterPanel(page);
        }

        // Three applied filters so the trigger badge and its count name are exercised.
        await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
        await page.locator("#listings-year-from").fill("2019");
        await page.locator("#listings-year-from").press("Enter");
        await page.locator("#listings-mileage-from").fill("3000");
        await page.locator("#listings-mileage-from").press("Enter");
        await expectChipTexts(page, [
          `${locale.make}: Tesla`,
          `${locale.yearFromKind}: 2019`,
          `${locale.mileageFromKind}: 3000`,
        ], `${locale.label} applied chip labels at ${viewportSize.width}px`);

        await expect(page.getByRole("group", { name: locale.yearGroup }), `${locale.label} year group name`)
          .toBeVisible();
        await expect(page.locator("#listings-transmission-filter"), `${locale.label} transmission name`)
          .toHaveAccessibleName(locale.transmission);
        await expect(filterPanel(page).getByRole("heading", { name: locale.filters }),
          `${locale.label} panel title`).toBeVisible();

        if (isModal) {
          await expect(filterTrigger(page), `${locale.label} trigger count name`)
            .toHaveAccessibleName(locale.badge);
          await expect(filterTrigger(page).locator(".filter-trigger-label")).toHaveText(locale.filters);
          await expect(filterTrigger(page).locator(".filter-trigger-badge")).toHaveText("3");
          await expect(filterPanelCloseButton(page, locale.close), `${locale.label} close action name`)
            .toHaveAccessibleName(locale.close);
          await expect(showResultsButton(page, locale.apply), `${locale.label} primary action name`)
            .toHaveAccessibleName(locale.apply);
          await expect(panelClearButton(page, locale.clear), `${locale.label} reset action name`)
            .toHaveAccessibleName(locale.clear);
          await closeFilterPanelWithResults(page, locale.apply);
          // The trigger keeps the localized count name after the panel closes.
          await expect(filterTrigger(page), `${locale.label} trigger name after closing`)
            .toHaveAccessibleName(locale.badge);
        } else {
          await expect(filterTrigger(page), `${locale.label} no trigger at desktop width`).toBeHidden();
          await expect(page.getByRole("button", { name: locale.close, exact: true }),
            `${locale.label} no close action in the sidebar`).toHaveCount(0);
          await expect(page.getByRole("button", { name: locale.apply, exact: true }),
            `${locale.label} no Show results action in the sidebar`).toHaveCount(0);
          await expect(page.locator(".filter-panel-actions"),
            `${locale.label} no action row in the sidebar`).toHaveCount(0);
          // At desktop widths the only reset action is the chip-row one, with the same name.
          await expect(page.getByRole("button", { name: locale.clear, exact: true }),
            `${locale.label} chip-row reset name`).toHaveAccessibleName(locale.clear);
        }
      }
    }
  });

  test("filter panel controls have unique ids and no overflow at 390, 768, and 1440 with populated chips", async ({ page }) => {
    await mockFilterableListingsRoutes(page, createChipFixture(), []);

    for (const viewportSize of [{ width: 390, height: 844 }, { width: 768, height: 900 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewportSize);
      await gotoApp(page, "/listings", ".listings-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
      await applyEveryFilter(page);
      await openFilterPanelWhenModal(page);
      await bodyTypeFilter(page).selectOption("SUV");

      const duplicates = await page.evaluate(() => {
        const counts = new Map<string, number>();
        for (const element of Array.from(document.querySelectorAll("[id]"))) {
          counts.set(element.id, (counts.get(element.id) ?? 0) + 1);
        }

        return Array.from(counts.entries()).filter(([, count]) => count > 1).map(([id]) => id);
      });
      expect(duplicates, `duplicate element ids at ${viewportSize.width}px`).toEqual([]);

      // One panel and one of every control, in either layout.
      await expect(filterPanel(page)).toHaveCount(1);
      for (const selector of [
        "#listings-make-filter", "#listings-location-filter", "#listings-year-from", "#listings-year-to",
        "#listings-mileage-from", "#listings-mileage-to", "#listings-fuel-filter", "#listings-transmission-filter",
        "#listings-body-type-filter",
      ]) {
        await expect(page.locator(selector), `${selector} appears once at ${viewportSize.width}px}`).toHaveCount(1);
      }
      await expect(page.locator(".filter-panel-actions"), `action row count at ${viewportSize.width}px`)
        .toHaveCount(viewportSize.width < 1024 ? 1 : 0);

      const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
      expect(overflow, `horizontal overflow at ${viewportSize.width}px`).toBe(0);

      await expectChipTexts(page, [
        "Make: Tesla", "Model: Model 3", "Location: Kyiv, Ukraine",
        "Model year from: 2003", "Model year to: 2032",
        "Mileage from (km): 5000", "Mileage to (km): 20000",
        "Fuel: Electric", "Transmission: Automatic", "Body type: SUV",
      ], `chips stay populated at ${viewportSize.width}px`);

      const chips = page.locator(".filter-chip");
      await expect(chips, `chip count at ${viewportSize.width}px`).toHaveCount(10);
      for (let index = 0; index < 10; index++) {
        const box = await chips.nth(index).boundingBox();
        expect(box, `chip ${index} bounds at ${viewportSize.width}px`).not.toBeNull();
        expect(box!.x, `chip ${index} left edge at ${viewportSize.width}px`).toBeGreaterThanOrEqual(0);
        expect(Math.ceil(box!.x + box!.width), `chip ${index} right edge at ${viewportSize.width}px`)
          .toBeLessThanOrEqual(viewportSize.width);
      }

      // The panel's own controls stay inside the viewport while the chips are populated.
      for (const selector of [
        "#listings-make-filter", "#listings-year-from", "#listings-mileage-to", "#listings-transmission-filter",
        "#listings-body-type-filter",
      ]) {
        const box = await page.locator(selector).boundingBox();
        expect(box, `${selector} bounds at ${viewportSize.width}px`).not.toBeNull();
        expect(Math.ceil(box!.x + box!.width), `${selector} right edge at ${viewportSize.width}px`)
          .toBeLessThanOrEqual(viewportSize.width);
      }

      await closeFilterPanelIfOpen(page);
      if (viewportSize.width < 1024) {
        await expect(filterPanel(page), `modal panel closes cleanly at ${viewportSize.width}px`).toBeHidden();
        await expect(filterTrigger(page), `trigger is collapsed at ${viewportSize.width}px`)
          .toHaveAttribute("aria-expanded", "false");
      } else {
        // Desktop keeps the persistent sidebar: the same single element stays visible with every
        // control reachable, and it is never in the modal state.
        await expect(filterPanel(page), `panel stays visible as the sidebar at ${viewportSize.width}px`)
          .toBeVisible();
        expect(await filterPanelIsOpen(page), `the sidebar is never a modal at ${viewportSize.width}px`)
          .toBe(false);
        await expect(filterTrigger(page), `no trigger at ${viewportSize.width}px`).toBeHidden();
        await expect(page.locator(".filter-panel-actions"), `no action row at ${viewportSize.width}px`)
          .toHaveCount(0);
      }
    }
  });

  // --- Body type -------------------------------------------------------------------------------
  // Body type is an optional enum on a published listing. The selector is the filter itself: one
  // change is one applied filter and one listings request, the API narrows before it counts and
  // pages, and so the result count, the chip row, and the paging indicator all follow the same
  // filtered set.
  test("body type selector filters the catalog, composes with make, model and sort, and restarts on page 1", async ({ page }) => {
    const allListings = createBodyTypeFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // Unfiltered the fixture spans two result pages, so the page reset is observable.
    await expect(page.locator(".result-count")).toHaveText("12 results");
    await expect(page.locator(".listing-card")).toHaveCount(8);
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 2");

    await selectBodyType(page, "SUV");
    await expect(bodyTypeFilter(page)).toHaveValue("SUV");
    await expect(page.locator(".result-count")).toHaveText("4 results");
    await expect(page.locator(".listing-card")).toHaveCount(4);
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 1");
    await expectChipTexts(page, ["Body type: SUV"], "body type chip");
    expect(Object.fromEntries(lastQuery(requestedQueries))).toEqual({ bodyType: "SUV", page: "1", pageSize: "8" });

    // Make and model narrow the same result set while the body selection stays applied.
    await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
    await expect(page.locator(".result-count")).toHaveText("4 results");
    await selectComboboxOption(page, page.locator("#listings-model-filter"), "Model 3");
    await expect(page.locator(".result-count")).toHaveText("3 results");
    expect(lastQuery(requestedQueries).get("bodyType"), "body type stays applied with a model").toBe("SUV");
    expect(lastQuery(requestedQueries).get("model")).toBe("Model 3");

    // Sorting stays an independent axis and still runs over the filtered set. The card count alone
    // cannot prove the re-sort finished (both orders hold three cards), so the reload settles
    // first and renderedCardYears is awaited - it resolves its own allInnerTexts().
    await page.locator("#listings-sort-filter").selectOption("year-desc");
    await expect(page.locator(".listing-card")).toHaveCount(3);
    await expect(page.locator(".listings-page")).toHaveAttribute("data-lacuna-loading", "false");
    expect(await renderedCardYears(page)).toEqual(["2023", "2022", "2021"]);
    expect(Object.fromEntries(lastQuery(requestedQueries)))
      .toMatchObject({ sort: "year-desc", bodyType: "SUV", model: "Model 3", page: "1" });

    // A body type the catalog does not have narrows the result set to nothing without dropping the
    // other applied filters: the empty state shows and all three chips stay.
    await selectBodyType(page, "Van");
    await expect(page.locator(".listing-card")).toHaveCount(0);
    await expect(page.locator(".browsing-feedback")).toContainText("No results found");
    await expectChipTexts(page, ["Make: Tesla", "Model: Model 3", "Body type: Van"], "empty result chips");
    expect(lastQuery(requestedQueries).get("bodyType")).toBe("Van");

    // Removing only the body chip restores the model-scoped set and its sort.
    await chipRemoveButton(page, "Remove Body type filter: Van").click();
    await expect(bodyTypeFilter(page)).toHaveValue("");
    expect(lastQuery(requestedQueries).has("bodyType"), "a removed body filter sends no bodyType").toBe(false);
    await expect(page.locator(".result-count")).toHaveText("9 results");
    await expectChipTexts(page, ["Make: Tesla", "Model: Model 3"], "chips after the body chip removal");
  });

  test("a listing with no body type stays in every unfiltered result and matches no body choice", async ({ page }) => {
    const allListings = createBodyTypeFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // A row that predates the body_type column is still published and still paginates.
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 2");
    const secondPageModels = (await page.locator(".listing-card .model-heading").allInnerTexts())
      .map(normalizeSpaces);
    expect(secondPageModels, "the body-type-less row is in the unfiltered catalog").toContain("Model 3 Vintage");

    // Every defined choice selects exactly its own rows and never the row with a null body type.
    const expectedCounts: Record<string, number> = {
      Sedan: 3, Hatchback: 1, Wagon: 1, SUV: 4, Coupe: 1, Van: 0, Pickup: 1,
    };
    for (const choice of BODY_TYPE_CHOICES) {
      await selectBodyType(page, choice);
      await expect(page.locator(".listing-card"), `body type ${choice} matches its own rows`)
        .toHaveCount(expectedCounts[choice]);
      expect(lastQuery(requestedQueries).get("bodyType"), `body type ${choice} reached the API`).toBe(choice);
      if (expectedCounts[choice] > 0) {
        const matchedModels = (await page.locator(".listing-card .model-heading").allInnerTexts())
          .map(normalizeSpaces);
        expect(matchedModels, `the body-type-less row never matches ${choice}`).not.toContain("Model 3 Vintage");
      }
    }

    // Clearing the body chip returns the whole catalog, including the row with no body type.
    await chipRemoveButton(page, "Remove Body type filter: Pickup").click();
    await expect(bodyTypeFilter(page)).toHaveValue("");
    await expectChipTexts(page, [], "body chip removal empties the chip row");
    await expect(page.locator(".result-count")).toHaveText("12 results");
  });

  test("removing the body type chip clears only the body filter and keeps the other applied filters and the sort", async ({ page }) => {
    const allListings = createBodyTypeFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // Tesla (10) -> Electric (9) -> Automatic (8): every later filter narrows the same selection.
    await selectComboboxOption(page, page.locator("#listings-make-filter"), "Tesla");
    await page.locator("#listings-fuel-filter").selectOption("Electric");
    await page.locator("#listings-transmission-filter").selectOption("Automatic");
    await page.locator("#listings-sort-filter").selectOption("year-asc");
    await expect(page.locator(".result-count")).toHaveText("8 results");

    await selectBodyType(page, "SUV");
    await expect(page.locator(".result-count")).toHaveText("4 results");
    await expectChipTexts(page, ["Make: Tesla", "Fuel: Electric", "Transmission: Automatic", "Body type: SUV"],
      "body chip joins the applied chips");

    await chipRemoveButton(page, "Remove Body type filter: SUV").click();
    await expect(bodyTypeFilter(page)).toHaveValue("");
    expect(lastQuery(requestedQueries).has("bodyType"), "only the body filter was cleared").toBe(false);
    await expect(page.locator(".result-count")).toHaveText("8 results");
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 1 of 1");
    await expect(page.locator("#listings-fuel-filter")).toHaveValue("Electric");
    await expect(page.locator("#listings-transmission-filter")).toHaveValue("Automatic");
    await expect(page.locator("#listings-sort-filter")).toHaveValue("year-asc");
    await expectChipTexts(page, ["Make: Tesla", "Fuel: Electric", "Transmission: Automatic"],
      "chips after the body chip removal");
  });

  test("body type control, options, chip, and removal name are localized for EN, UK, and RU at 390, 768, and 1440px", async ({ page }) => {
    await mockFilterableListingsRoutes(page, createBodyTypeFixture(), []);

    const locales = [
      {
        label: "en", preferences: DEFAULT_PREFERENCES, apply: "Show results",
        name: "Body type", unset: "All body types",
        options: ["Sedan", "Hatchback", "Wagon", "SUV", "Coupe", "Van", "Pickup"],
        kind: "Body type", value: "SUV", remove: "Remove Body type filter: SUV", empty: "No results found",
        // The result-count word is the SharedResources "Results" value the screen renders for any
        // count other than 1, so the count text is asserted in the locale the screen uses.
        results: "results",
      },
      {
        label: "uk", preferences: { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" },
        apply: "Показати результати",
        name: "Тип кузова", unset: "Усі типи кузова",
        options: ["Седан", "Хетчбек", "Універсал", "Позашляховик", "Купе", "Фургон", "Пікап"],
        kind: "Тип кузова", value: "Позашляховик", remove: "Видалити фільтр «Тип кузова»: Позашляховик",
        empty: "Результатів не знайдено",
        results: "результатів",
      },
      {
        label: "ru", preferences: { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" },
        apply: "Показать результаты",
        name: "Тип кузова", unset: "Все типы кузова",
        options: ["Седан", "Хэтчбек", "Универсал", "Внедорожник", "Купе", "Фургон", "Пикап"],
        kind: "Тип кузова", value: "Внедорожник", remove: "Удалить фильтр «Тип кузова»: Внедорожник",
        empty: "Результатов не найдено",
        results: "результатов",
      },
    ];

    for (const locale of locales) {
      for (const viewportSize of [{ width: 390, height: 844 }, { width: 768, height: 900 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewportSize);
        await gotoApp(page, "/listings", ".listings-page");
        await seedPreferences(page, locale.preferences, ".listings-page");
        const isModal = viewportSize.width < 1024;
        if (isModal) {
          // Below the desktop breakpoint the selector lives inside the modal panel.
          await openFilterPanel(page);
        }

        const width = viewportSize.width;
        await expect(bodyTypeFilter(page), `${locale.label} control name at ${width}px`)
          .toHaveAccessibleName(locale.name);
        await expect(bodyTypeFilter(page).locator("option"), `${locale.label} choices at ${width}px`)
          .toHaveText([locale.unset, ...locale.options]);
        await expect(bodyTypeFilter(page), `${locale.label} unset entry is selected at ${width}px`)
          .toHaveValue("");

        // Selecting applies the filter immediately, in the panel or in the sidebar.
        await bodyTypeFilter(page).selectOption("SUV");
        await expect(bodyTypeFilter(page), `${locale.label} selection at ${width}px`).toHaveValue("SUV");

        const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        expect(overflow, `${locale.label} horizontal overflow at ${width}px`).toBe(0);
        const box = await bodyTypeFilter(page).boundingBox();
        expect(box, `${locale.label} control bounds at ${width}px`).not.toBeNull();
        expect(box!.x, `${locale.label} control left edge at ${width}px`).toBeGreaterThanOrEqual(0);
        expect(Math.ceil(box!.x + box!.width), `${locale.label} control right edge at ${width}px`)
          .toBeLessThanOrEqual(width);
        // The control is reachable, not only painted: at modal widths the panel is scrollable.
        await bodyTypeFilter(page).scrollIntoViewIfNeeded();
        expect(await ownerAtElementCenter(page, "#listings-body-type-filter"), `${locale.label} control is hit-testable at ${width}px`)
          .not.toBeNull();

        if (isModal) {
          await closeFilterPanelWithResults(page, locale.apply);
        }

        await expect(page.locator(".result-count"), `${locale.label} filtered count at ${width}px`)
          .toHaveText(`4 ${locale.results}`);
        await expectChipTexts(page, [`${locale.kind}: ${locale.value}`], `${locale.label} chip at ${width}px`);
        await expect(chipRemoveButton(page, locale.remove), `${locale.label} chip removal name at ${width}px`)
          .toHaveAccessibleName(locale.remove);

        await chipRemoveButton(page, locale.remove).click();
        await expect(bodyTypeFilter(page), `${locale.label} selector resets at ${width}px`).toHaveValue("");
        await expect(chipRow(page), `${locale.label} chip row clears at ${width}px`).toHaveCount(0);
        await expect(page.locator(".result-count"), `${locale.label} unfiltered count at ${width}px`)
          .toHaveText(`12 ${locale.results}`);
      }
    }
  });
});

// 12 listings for the source-currency price filter. Two listings share the numeric amount 45000
// in different currencies (id 2 USD, id 5 EUR) so a bound can be shown to compare only inside its
// own currency, one listing carries the exact numeric(12,2) upper edge 9999999999.99, one carries
// a fractional 20000.5, one carries 1 (so a maximum of 0 matches nothing), and one carries 0 (so a
// minimum of 0 is a real bound rather than an unset one).
const createCurrencyPriceFixture = (): ListingCard[] => [
  { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Standard Range", year: 2021, price: 30000, originalCurrencyCode: "USD", mileage: 10000, fuelType: "Electric", transmission: "Automatic", bodyType: "Sedan", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 2, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2022, price: 45000, originalCurrencyCode: "USD", mileage: 11000, fuelType: "Electric", transmission: "Automatic", bodyType: "Sedan", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 3, make: "Tesla", model: "Model Y", trimOrVariant: "All-Wheel Drive", year: 2023, price: 55000, originalCurrencyCode: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", bodyType: "SUV", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 4, make: "Skoda", model: "Octavia", trimOrVariant: "Ambition", year: 2020, price: 20000.5, originalCurrencyCode: "USD", mileage: 13000, fuelType: "Petrol", transmission: "Manual", bodyType: "Wagon", location: "Odesa, Ukraine", imageUrl: null, isNew: false },
  { id: 5, make: "BMW", model: "X5", trimOrVariant: "xDrive", year: 2022, price: 45000, originalCurrencyCode: "EUR", mileage: 14000, fuelType: "Diesel", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 6, make: "BMW", model: "3 Series", trimOrVariant: "Touring", year: 2021, price: 20000.5, originalCurrencyCode: "EUR", mileage: 15000, fuelType: "Diesel", transmission: "Manual", bodyType: "Wagon", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 7, make: "Audi", model: "Q5", trimOrVariant: "Base", year: 2019, price: 1, originalCurrencyCode: "EUR", mileage: 16000, fuelType: "Petrol", transmission: "Automatic", bodyType: "SUV", location: "Kharkiv, Ukraine", imageUrl: null, isNew: false },
  { id: 8, make: "Toyota", model: "RAV4", trimOrVariant: "Hybrid", year: 2023, price: 1200000, originalCurrencyCode: "UAH", mileage: 17000, fuelType: "Hybrid", transmission: "Automatic", bodyType: "SUV", location: "Odesa, Ukraine", imageUrl: null, isNew: false },
  { id: 9, make: "Toyota", model: "RAV4", trimOrVariant: "Comfort", year: 2022, price: 1520000, originalCurrencyCode: "UAH", mileage: 18000, fuelType: "Hybrid", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 10, make: "Skoda", model: "Fabia", trimOrVariant: "Celebration", year: 2018, price: 9999999999.99, originalCurrencyCode: "UAH", mileage: 19000, fuelType: "Petrol", transmission: "Manual", bodyType: "Hatchback", location: "Dnipro, Ukraine", imageUrl: null, isNew: false },
  { id: 11, make: "Ford", model: "Focus", trimOrVariant: "Titanium", year: 2020, price: 30000, originalCurrencyCode: "GBP", mileage: 20000, fuelType: "Petrol", transmission: "Manual", bodyType: "Hatchback", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 12, make: "Honda", model: "Civic", trimOrVariant: "City", year: 2024, price: 0, originalCurrencyCode: "USD", mileage: 21000, fuelType: "Electric", transmission: "Automatic", bodyType: "Sedan", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
];

const CURRENCY_CHOICES = ["EUR", "GBP", "UAH", "USD"];

const currencyFilter = (page: Page): Locator => page.locator("#listings-currency-filter");
const priceFromInput = (page: Page): Locator => page.locator("#listings-price-from");
const priceToInput = (page: Page): Locator => page.locator("#listings-price-to");
const priceError = (page: Page): Locator => page.locator("#listings-price-error");
const priceGroup = (page: Page): Locator => page.locator(".price-filter");

// The currency selector is a plain select: one change is one applied filter and one listings
// request. Below the desktop breakpoint it only exists inside the modal panel, so the panel is
// opened first and closed through its own primary action.
const selectCurrency = async (page: Page, value: string, applyName = "Show results"): Promise<void> => {
  const isModal = await openFilterPanelWhenModal(page);
  await currencyFilter(page).selectOption(value);
  if (isModal) {
    await closeFilterPanelWithResults(page, applyName);
  }
};

// A price bound is a draft until blur or Enter commits the pair, exactly like the mileage pair.
const commitPriceBound = async (page: Page, bound: "from" | "to", value: string): Promise<void> => {
  const input = bound === "from" ? priceFromInput(page) : priceToInput(page);
  await input.fill(value);
  await input.press("Enter");
};

// A currency and one lower bound together, through the layout the current width uses: both controls
// are already reachable in the desktop sidebar, while at mobile widths they are committed inside one
// open panel - the bound through Enter, the panel through its own primary action.
const selectCurrencyAndPriceBound = async (page: Page, currency: string, priceFrom: string): Promise<void> => {
  const isModal = await openFilterPanelWhenModal(page);
  await currencyFilter(page).selectOption(currency);
  await commitPriceBound(page, "from", priceFrom);
  if (isModal) {
    await closeFilterPanelWithResults(page);
  }
};

test.describe("Listings source-currency price filter", () => {
  test("the currency selector offers only the currencies the published catalog uses and applying one adds no price parameter", async ({ page }) => {
    const allListings = createCurrencyPriceFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await expect(currencyFilter(page)).toHaveAccessibleName("Currency");
    await expect(currencyFilter(page).locator("option")).toHaveText(["All currencies", ...CURRENCY_CHOICES]);
    await expect(currencyFilter(page)).toHaveValue("");
    await expect(page.locator(".result-count")).toHaveText("12 results");
    await expectChipTexts(page, [], "no currency is applied on a fresh screen");

    await currencyFilter(page).selectOption("USD");
    await expect(currencyFilter(page)).toHaveValue("USD");
    const usdQuery = lastQuery(requestedQueries);
    expect(usdQuery.get("currency"), "the applied currency travels as its own parameter").toBe("USD");
    expect(usdQuery.has("priceFrom"), "a currency alone sends no price bound").toBe(false);
    expect(usdQuery.has("priceTo"), "a currency alone sends no price bound").toBe(false);
    await expect(page.locator(".result-count")).toHaveText("5 results");
    await expectChipTexts(page, ["Currency: USD"], "currency chip after selecting a currency");

    // Every card keeps its own stored code and amount; nothing is converted or relabelled.
    const cardCurrencies = await page.locator(".listing-card .price").allInnerTexts();
    expect(cardCurrencies.every(text => normalizeSpaces(text).includes("USD")), "filtered cards keep the source code").toBe(true);

    // A code nobody uses is a valid empty result, not an error.
    await currencyFilter(page).selectOption("GBP");
    await expect(page.locator(".result-count")).toHaveText("1 result");
    await expect(page.locator(".listing-card")).toHaveCount(1);

    await currencyFilter(page).selectOption("");
    await expect(currencyFilter(page)).toHaveValue("");
    await expect(page.locator(".result-count")).toHaveText("12 results");
    await expectChipTexts(page, [], "clearing the currency clears its chip");
  });

  test("the price group is editable only after a currency is applied and commits on Enter", async ({ page }) => {
    const allListings = createCurrencyPriceFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    // Without an applied currency there is no currency to compare an amount inside of, so the
    // fields are disabled and the group names itself instead of a currency.
    await expect(priceGroup(page)).toHaveText(/Price range/);
    await expect(priceFromInput(page)).toBeDisabled();
    await expect(priceToInput(page)).toBeDisabled();

    await currencyFilter(page).selectOption("USD");
    await expect(priceFromInput(page)).toBeEnabled();
    await expect(priceToInput(page)).toBeEnabled();
    await expect(priceFromInput(page)).toHaveAttribute("placeholder", "USD");
    await expect(priceToInput(page)).toHaveAttribute("placeholder", "USD");
    await expect(priceFromInput(page)).toHaveAccessibleName("Price from");
    await expect(priceToInput(page)).toHaveAccessibleName("Price to");

    await commitPriceBound(page, "from", "30000");
    const query = lastQuery(requestedQueries);
    expect(query.get("currency")).toBe("USD");
    expect(query.get("priceFrom")).toBe("30000");
    expect(query.has("priceTo"), "an unset maximum stays unset").toBe(false);
    // USD listings at or above 30000: 30000, 45000, 55000 - the 20000.5 and 0 rows drop out.
    await expect(page.locator(".result-count")).toHaveText("3 results");
    await expectChipTexts(page, ["Currency: USD", "Price from: 30000"], "currency and price chips together");

    await commitPriceBound(page, "to", "45000");
    const boundedQuery = lastQuery(requestedQueries);
    expect(boundedQuery.get("priceFrom")).toBe("30000");
    expect(boundedQuery.get("priceTo")).toBe("45000");
    await expect(page.locator(".result-count")).toHaveText("2 results");
    await expectChipTexts(page, ["Currency: USD", "Price from: 30000", "Price to: 45000"], "both bounds are chips");
  });

  test("an amount is compared only inside its own currency, so equal numbers in two currencies stay separate", async ({ page }) => {
    const allListings = createCurrencyPriceFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await currencyFilter(page).selectOption("USD");
    await commitPriceBound(page, "from", "45000");
    await commitPriceBound(page, "to", "45000");
    await expect(page.locator(".result-count")).toHaveText("1 result");
    await expect(page.locator(".listing-card .price")).toHaveText(/45,?000 USD/);

    // The same bounds re-compared inside EUR match the EUR listing that holds the same number and
    // never the USD one: the applied bounds survive the currency switch instead of being dropped.
    await currencyFilter(page).selectOption("EUR");
    const eurQuery = lastQuery(requestedQueries);
    expect(eurQuery.get("currency")).toBe("EUR");
    expect(eurQuery.get("priceFrom")).toBe("45000");
    expect(eurQuery.get("priceTo")).toBe("45000");
    await expect(page.locator(".result-count")).toHaveText("1 result");
    await expect(page.locator(".listing-card .price")).toHaveText(/45,?000 EUR/);
    await expectChipTexts(page, ["Currency: EUR", "Price from: 45000", "Price to: 45000"], "chips follow the new currency");

    // A bound that no listing in that currency reaches is an empty result set.
    await commitPriceBound(page, "from", "0");
    await commitPriceBound(page, "to", "0");
    await expect(page.locator(".result-count")).toHaveText("0 results");
    await expect(page.locator(".browsing-feedback")).toContainText(/no results/i);
  });

  test("fractional and zero amounts round-trip exactly, and the numeric(12,2) upper edge is accepted", async ({ page }) => {
    const allListings = createCurrencyPriceFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await currencyFilter(page).selectOption("USD");
    await commitPriceBound(page, "from", "20000.5");
    await commitPriceBound(page, "to", "20000.50");
    // The exact amount is sent with the trailing digit the user typed and the stored 20000.5 matches.
    const fractionalQuery = lastQuery(requestedQueries);
    expect(fractionalQuery.get("priceFrom")).toBe("20000.5");
    expect(fractionalQuery.get("priceTo")).toBe("20000.50");
    await expect(page.locator(".result-count")).toHaveText("1 result");

    await commitPriceBound(page, "from", "0");
    await commitPriceBound(page, "to", "0");
    const zeroQuery = lastQuery(requestedQueries);
    expect(zeroQuery.get("priceFrom"), "zero is a real bound, not an omitted one").toBe("0");
    expect(zeroQuery.get("priceTo")).toBe("0");
    await expect(page.locator(".result-count")).toHaveText("1 result");

    // numeric(12,2) holds 9999999999.99: ten whole digits and two fractional digits, and the
    // listing stored with exactly that amount is matched.
    await currencyFilter(page).selectOption("UAH");
    await commitPriceBound(page, "from", "9999999999.99");
    await commitPriceBound(page, "to", "9999999999.99");
    const upperEdgeQuery = lastQuery(requestedQueries);
    expect(upperEdgeQuery.get("priceFrom")).toBe("9999999999.99");
    await expect(page.locator(".result-count")).toHaveText("1 result");
    await expectChipTexts(page, ["Currency: UAH", "Price from: 9999999999.99", "Price to: 9999999999.99"], "upper edge chips");
  });

  test("a rejected price draft is local: no request is issued and the last applied results stay on screen", async ({ page }) => {
    const allListings = createCurrencyPriceFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await currencyFilter(page).selectOption("USD");
    await commitPriceBound(page, "from", "45000");
    const appliedCount = requestedQueries.length;
    await expect(page.locator(".result-count")).toHaveText("2 results");

    const rejectedAmounts = ["10000000000", "-1", "abc", "1,000", "1.000", "1e4", "9999999999.999"];
    for (const amount of rejectedAmounts) {
      await priceFromInput(page).fill(amount);
      await priceFromInput(page).press("Enter");
      await expect(priceError(page), `${amount} is rejected locally`).toBeVisible();
      await expect(priceError(page)).toHaveText("Enter an amount from 0 to 9999999999.99 with at most 2 decimal places");
      await expect(priceFromInput(page)).toHaveAttribute("aria-invalid", "true");
      expect(requestedQueries.length, `${amount} issues no listings request`).toBe(appliedCount);
      await expect(page.locator(".result-count")).toHaveText("2 results");
      await expectChipTexts(page, ["Currency: USD", "Price from: 45000"], `${amount} leaves the applied bounds untouched`);
    }

    // An inverted pair is its own localized error, and it too never reaches the API.
    await priceFromInput(page).fill("45000");
    await priceToInput(page).fill("30000");
    await priceToInput(page).press("Enter");
    await expect(priceError(page)).toHaveText("Minimum price cannot be greater than maximum price");
    expect(requestedQueries.length, "an inverted pair issues no listings request").toBe(appliedCount);

    // Correcting the draft applies it again and clears the error.
    await priceToInput(page).fill("55000");
    await priceToInput(page).press("Enter");
    await expect(priceError(page)).toHaveCount(0);
    expect(requestedQueries.length, "the corrected draft is applied").toBe(appliedCount + 1);
    expect(lastQuery(requestedQueries).get("priceFrom")).toBe("45000");
    expect(lastQuery(requestedQueries).get("priceTo")).toBe("55000");
    await expect(page.locator(".result-count")).toHaveText("2 results");
  });

  test("clearing the currency drops the applied price bounds, their drafts, and their chips", async ({ page }) => {
    const allListings = createCurrencyPriceFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    await currencyFilter(page).selectOption("USD");
    await commitPriceBound(page, "from", "30000");
    await commitPriceBound(page, "to", "45000");
    await expect(page.locator(".result-count")).toHaveText("2 results");

    await currencyFilter(page).selectOption("");
    const clearedQuery = lastQuery(requestedQueries);
    expect(clearedQuery.has("currency"), "the cleared currency is not sent").toBe(false);
    expect(clearedQuery.has("priceFrom"), "the dependent bound is dropped with it").toBe(false);
    expect(clearedQuery.has("priceTo"), "the dependent bound is dropped with it").toBe(false);
    await expect(page.locator(".result-count")).toHaveText("12 results");
    await expectChipTexts(page, [], "no chip survives the currency removal");
    await expect(priceFromInput(page)).toHaveValue("");
    await expect(priceToInput(page)).toHaveValue("");
    await expect(priceFromInput(page)).toBeDisabled();

    // Removing the price chip keeps the currency filter; removing the currency chip removes both.
    await currencyFilter(page).selectOption("EUR");
    await commitPriceBound(page, "from", "20000.5");
    await expectChipTexts(page, ["Currency: EUR", "Price from: 20000.5"], "price chip joins the currency chip");
    await chipRemoveButton(page, "Remove Price from filter: 20000.5").click();
    await expect(currencyFilter(page)).toHaveValue("EUR");
    expect(lastQuery(requestedQueries).get("currency")).toBe("EUR");
    expect(lastQuery(requestedQueries).has("priceFrom"), "only the price bound was removed").toBe(false);
    await expectChipTexts(page, ["Currency: EUR"], "currency chip survives the price chip removal");

    await commitPriceBound(page, "from", "20000.5");
    await chipRemoveButton(page, "Remove Currency filter: EUR").click();
    await expect(currencyFilter(page)).toHaveValue("");
    await expectChipTexts(page, [], "removing the currency chip removes the price chip with it");
    await expect(priceFromInput(page)).toHaveValue("");
  });

  test("currency and price controls, chips, and the rejected-amount error are localized for EN, UK, and RU at 390, 768, and 1440px", async ({ page }) => {
    const allListings = createCurrencyPriceFixture();
    await mockFilterableListingsRoutes(page, allListings, []);

    const locales = [
      {
        label: "en", preferences: DEFAULT_PREFERENCES, apply: "Show results",
        currency: "Currency", allCurrencies: "All currencies", group: "Price range",
        from: "Price from", to: "Price to",
        invalid: "Enter an amount from 0 to 9999999999.99 with at most 2 decimal places",
        currencyChip: "Currency: USD", fromChip: "Price from: 30000", toChip: "Price to: 45000",
        removeCurrency: "Remove Currency filter: USD",
        results: "results",
      },
      {
        label: "uk", preferences: { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" },
        apply: "Показати результати",
        currency: "Валюта", allCurrencies: "Усі валюти", group: "Ціна (у валюті пропозиції)",
        from: "Ціна від у валюті пропозиції", to: "Ціна до у валюті пропозиції",
        invalid: "Введіть суму від 0 до 9999999999,99 з щонайбільше 2 знаками після коми",
        currencyChip: "Валюта: USD", fromChip: "Ціна від: 30000", toChip: "Ціна до: 45000",
        removeCurrency: "Видалити фільтр «Валюта»: USD",
        results: "результатів",
      },
      {
        label: "ru", preferences: { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" },
        apply: "Показать результаты",
        currency: "Валюта", allCurrencies: "Все валюты", group: "Цена (в валюте объявления)",
        from: "Цена от в валюте объявления", to: "Цена до в валюте объявления",
        invalid: "Введите сумму от 0 до 9999999999,99 не более чем с 2 знаками после запятой",
        currencyChip: "Валюта: USD", fromChip: "Цена от: 30000", toChip: "Цена до: 45000",
        removeCurrency: "Удалить фильтр «Валюта»: USD",
        results: "результатов",
      },
    ];

    for (const locale of locales) {
      for (const viewportSize of [{ width: 390, height: 844 }, { width: 768, height: 900 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewportSize);
        await gotoApp(page, "/listings", ".listings-page");
        await seedPreferences(page, locale.preferences, ".listings-page");
        const width = viewportSize.width;
        const isModal = width < 1024;

        if (isModal) {
          await openFilterPanel(page);
        }

        await expect(currencyFilter(page), `${locale.label} currency name at ${width}px`)
          .toHaveAccessibleName(locale.currency);
        await expect(currencyFilter(page).locator("option"), `${locale.label} currency choices at ${width}px`)
          .toHaveText([locale.allCurrencies, ...CURRENCY_CHOICES]);
        await expect(priceGroup(page), `${locale.label} price group name at ${width}px`)
          .toHaveAccessibleName(locale.group);
        await expect(priceFromInput(page), `${locale.label} lower bound name at ${width}px`)
          .toHaveAccessibleName(locale.from);
        await expect(priceToInput(page), `${locale.label} upper bound name at ${width}px`)
          .toHaveAccessibleName(locale.to);
        await expect(priceFromInput(page), `${locale.label} bounds are disabled without a currency at ${width}px`)
          .toBeDisabled();

        // Selected state: a currency is applied, both bounds are filled, and the panel closes
        // through its own localized primary action below the desktop breakpoint.
        await currencyFilter(page).selectOption("USD");
        if (isModal) {
          await closeFilterPanelWithResults(page, locale.apply);
          await openFilterPanel(page);
        }
        await expect(currencyFilter(page), `${locale.label} selection at ${width}px`).toHaveValue("USD");
        await expect(priceFromInput(page), `${locale.label} placeholder names the currency at ${width}px`)
          .toHaveAttribute("placeholder", "USD");
        await commitPriceBound(page, "from", "30000");
        await commitPriceBound(page, "to", "45000");
        await expect(priceFromInput(page), `${locale.label} applied lower bound at ${width}px`).toHaveValue("30000");
        await expect(priceToInput(page), `${locale.label} applied upper bound at ${width}px`).toHaveValue("45000");

        const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        expect(overflow, `${locale.label} horizontal overflow at ${width}px`).toBe(0);
        for (const selector of ["#listings-currency-filter", "#listings-price-from", "#listings-price-to"]) {
          const box = await page.locator(selector).boundingBox();
          expect(box, `${locale.label} ${selector} bounds at ${width}px`).not.toBeNull();
          expect(box!.x, `${locale.label} ${selector} left edge at ${width}px`).toBeGreaterThanOrEqual(0);
          expect(Math.ceil(box!.x + box!.width), `${locale.label} ${selector} right edge at ${width}px`)
            .toBeLessThanOrEqual(width);
          await page.locator(selector).scrollIntoViewIfNeeded();
          expect(await ownerAtElementCenter(page, selector), `${locale.label} ${selector} is hit-testable at ${width}px`)
            .not.toBeNull();
        }

        if (isModal) {
          await closeFilterPanelWithResults(page, locale.apply);
        }

        await expectChipTexts(page, [locale.currencyChip, locale.fromChip, locale.toChip],
          `${locale.label} currency and price chips at ${width}px`);
        await expect(page.locator(".result-count"), `${locale.label} filtered count at ${width}px`)
          .toHaveText(`2 ${locale.results}`);

        await page.screenshot({
          path: `e2e-artifacts/currency-price-selected-${locale.label}-${width}.png`,
          fullPage: true,
        });

        // The rejected amount is described in the same language as the rest of the group.
        if (isModal) {
          await openFilterPanel(page);
        }
        await priceFromInput(page).fill("10000000000");
        await priceFromInput(page).press("Enter");
        await expect(priceError(page), `${locale.label} rejected amount error at ${width}px`)
          .toHaveText(locale.invalid);

        await page.screenshot({
          path: `e2e-artifacts/currency-price-${locale.label}-${width}.png`,
          fullPage: true,
        });

        // Leaving the rejected draft behind must not leak into the next locale or width.
        await priceFromInput(page).fill("30000");
        await priceFromInput(page).press("Enter");
        await expect(priceError(page)).toHaveCount(0);
        if (isModal) {
          await closeFilterPanelWithResults(page, locale.apply);
        }
        await chipRemoveButton(page, locale.removeCurrency).click();
        await expectChipTexts(page, [], `${locale.label} chip row clears at ${width}px`);
      }
    }
  });
});

// --- Source-currency price ordering ------------------------------------------------------------
// A price ordering ranks each listing's own stored amount, so it is offered, requested, and applied
// only together with the source currency it compares inside of. The fixture keeps a currency-local
// three-way tie (ids 1, 3, 6 all hold 30000 USD) plus a row that holds the same amount in another
// currency (id 4, 30000 EUR), so an ordering that mixed currencies could not pass by accident. Ten
// USD rows span two result pages, so the ordering has a real page 2 and real page slices to show.
const createPriceOrderingFixture = (): ListingCard[] => [
  { id: 1, make: "Tesla", model: "Tie A", trimOrVariant: "Long Range", year: 2021, price: 30000, originalCurrencyCode: "USD", mileage: 15000, fuelType: "Electric", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 2, make: "Honda", model: "Lowest", trimOrVariant: "Base", year: 2024, price: 12000, originalCurrencyCode: "USD", mileage: 3000, fuelType: "Petrol", transmission: "Manual", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 3, make: "Mazda", model: "Tie B", trimOrVariant: "Comfort", year: 2019, price: 30000, originalCurrencyCode: "USD", mileage: 9000, fuelType: "Petrol", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: null, isNew: false },
  { id: 4, make: "Kia", model: "Euro Same", trimOrVariant: "City", year: 2022, price: 30000, originalCurrencyCode: "EUR", mileage: 2000, fuelType: "Diesel", transmission: "Manual", location: "Kharkiv, Ukraine", imageUrl: null, isNew: false },
  { id: 5, make: "Dacia", model: "Euro Lowest", trimOrVariant: "Street", year: 2020, price: 9000, originalCurrencyCode: "EUR", mileage: 40000, fuelType: "Petrol", transmission: "Manual", location: "Poltava, Ukraine", imageUrl: null, isNew: false },
  { id: 6, make: "Toyota", model: "Tie C", trimOrVariant: "Line", year: 2020, price: 30000, originalCurrencyCode: "USD", mileage: 9000, fuelType: "Hybrid", transmission: "Automatic", location: "Dnipro, Ukraine", imageUrl: null, isNew: false },
  { id: 7, make: "Ford", model: "Mid", trimOrVariant: "GT", year: 2025, price: 27500.5, originalCurrencyCode: "USD", mileage: 3000, fuelType: "Petrol", transmission: "Manual", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 8, make: "Audi", model: "Highest", trimOrVariant: "S line", year: 2018, price: 60000, originalCurrencyCode: "USD", mileage: 20000, fuelType: "Diesel", transmission: "Automatic", location: "Uzhhorod, Ukraine", imageUrl: null, isNew: false },
  { id: 9, make: "Skoda", model: "Second", trimOrVariant: "Ambition", year: 2020, price: 15000, originalCurrencyCode: "USD", mileage: 8500, fuelType: "Petrol", transmission: "Manual", location: "Lviv, Ukraine", imageUrl: null, isNew: false },
  { id: 10, make: "Volvo", model: "Fourth", trimOrVariant: "Plus", year: 2023, price: 40000, originalCurrencyCode: "USD", mileage: 11000, fuelType: "Hybrid", transmission: "Automatic", location: "Kyiv, Ukraine", imageUrl: null, isNew: false },
  { id: 11, make: "BMW", model: "Fifth", trimOrVariant: "xDrive", year: 2021, price: 42000, originalCurrencyCode: "USD", mileage: 25000, fuelType: "Diesel", transmission: "Automatic", location: "Odesa, Ukraine", imageUrl: null, isNew: false },
  { id: 12, make: "Seat", model: "Third", trimOrVariant: "Style", year: 2022, price: 45000, originalCurrencyCode: "USD", mileage: 6000, fuelType: "Petrol", transmission: "Manual", location: "Kharkiv, Ukraine", imageUrl: null, isNew: false },
];

const priceOrderLabels = {
  asc: "Lowest price first",
  desc: "Highest price first",
};

const baseSortLabels = [
  "Default order",
  "Newest first",
  "Oldest first",
  "Lowest mileage first",
  "Highest mileage first",
];

// A card heading is the whole visible name the ordering has to show: VehicleListingCard renders
// `@Model.Model @Model.TrimOrVariant` in one h3, so every ordering expectation spells model plus trim
// and never the model alone.
const usdAscendingHeadings = [
  "Lowest Base", "Second Ambition", "Mid GT", "Tie A Long Range", "Tie B Comfort", "Tie C Line",
  "Fourth Plus", "Fifth xDrive",
];

const usdDescendingHeadings = [
  "Highest S line", "Third Style", "Fifth xDrive", "Fourth Plus", "Tie A Long Range", "Tie B Comfort",
  "Tie C Line", "Mid GT",
];

test.describe("Listings source-currency price ordering", () => {
  test("price ordering is offered only with an applied currency and orders both directions with ID tie-breakers", async ({ page }) => {
    const allListings = createPriceOrderingFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const sortFilter = page.getByRole("combobox", { name: "Sort listings" });
    const modelHeadings = page.locator(".listing-card .model-heading");
    const pageIndicator = page.locator(".pagination-indicator");

    // Without a source currency the selector has no price choice at all, and the whole catalog keeps
    // its default ID order.
    await expect(sortFilter.locator("option")).toHaveText(baseSortLabels);
    await expect(sortFilter).toHaveValue("");
    await expect(page.locator(".result-count")).toHaveText("12 results");

    await currencyFilter(page).selectOption("USD");
    await expect(sortFilter.locator("option")).toHaveText([...baseSortLabels, priceOrderLabels.asc, priceOrderLabels.desc]);
    await expect(page.locator(".result-count")).toHaveText("10 results");
    await expect(page.locator(".listing-card .model-heading").first()).toHaveText("Tie A Long Range");

    await sortFilter.selectOption("price-asc");
    await expect(sortFilter).toHaveValue("price-asc");
    await expect(sortFilter.locator("option:checked")).toHaveText(priceOrderLabels.asc);
    const ascQuery = lastQuery(requestedQueries);
    expect(ascQuery.get("sort"), "the ascending ordering travels under its own name").toBe("price-asc");
    expect(ascQuery.get("currency"), "the ordering travels with the currency it compares inside of").toBe("USD");
    await expect(page.locator(".result-count")).toHaveText("10 results");
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    // 12000, 15000, 27500.50, then the three 30000 rows in ID order, then 40000 and 42000.
    await expect(modelHeadings).toHaveText(usdAscendingHeadings);

    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(pageIndicator).toHaveText("Page 2 of 2");
    expect(lastQuery(requestedQueries).get("page")).toBe("2");
    expect(lastQuery(requestedQueries).get("sort")).toBe("price-asc");
    await expect(modelHeadings).toHaveText(["Third Style", "Highest S line"]);

    await sortFilter.selectOption("price-desc");
    await expect(sortFilter).toHaveValue("price-desc");
    await expect(sortFilter.locator("option:checked")).toHaveText(priceOrderLabels.desc);
    // The direction flips and the result set restarts on page 1; the tie keeps ID ascending.
    await expect(pageIndicator).toHaveText("Page 1 of 2");
    expect(lastQuery(requestedQueries).get("page")).toBe("1");
    await expect(modelHeadings).toHaveText(usdDescendingHeadings);

    // The same ordering inside another currency ranks that currency's own rows only. The 30000 EUR
    // row never shares a position with the 30000 USD rows, and nothing is converted.
    await currencyFilter(page).selectOption("EUR");
    await expect(sortFilter, "the ordering survives a switch to another currency").toHaveValue("price-desc");
    const eurQuery = lastQuery(requestedQueries);
    expect(eurQuery.get("currency")).toBe("EUR");
    expect(eurQuery.get("sort")).toBe("price-desc");
    await expect(page.locator(".result-count")).toHaveText("2 results");
    await expect(modelHeadings).toHaveText(["Euro Same City", "Euro Lowest Street"]);

    // Clearing the currency takes the ordering with it: the selector returns to the default order,
    // the price choices disappear, and the next request names neither.
    await currencyFilter(page).selectOption("");
    await expect(sortFilter).toHaveValue("");
    await expect(sortFilter.locator("option")).toHaveText(baseSortLabels);
    const clearedQuery = lastQuery(requestedQueries);
    expect(clearedQuery.has("sort"), "no price ordering is requested without a currency").toBe(false);
    expect(clearedQuery.has("currency")).toBe(false);
    await expect(page.locator(".result-count")).toHaveText("12 results");
    await expect(page.locator(".listing-card .model-heading").first()).toHaveText("Tie A Long Range");
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe("/listings");
  });

  test("removing the currency by chip or by Clear filters restores the default order and keeps unrelated state", async ({ page }) => {
    const allListings = createPriceOrderingFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings?make=Tesla&bodyType=SUV&currency=USD&sort=price-asc", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const sortFilter = page.getByRole("combobox", { name: "Sort listings" });
    await expect(sortFilter).toHaveValue("price-asc");
    await expectChipTexts(page, ["Make: Tesla", "Body type: SUV", "Currency: USD"], "restored chips");

    await chipRemoveButton(page, "Remove Currency filter: USD").click();
    await expect(sortFilter, "the currency chip returns the ordering to the default order").toHaveValue("");
    const chipQuery = lastQuery(requestedQueries);
    expect(chipQuery.has("sort"), "no price ordering survives its currency").toBe(false);
    expect(chipQuery.get("make")).toBe("Tesla");
    expect(chipQuery.get("bodyType")).toBe("SUV");
    await expectChipTexts(page, ["Make: Tesla", "Body type: SUV"], "unrelated chips survive the currency chip");
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe("/listings?make=Tesla&bodyType=SUV");

    // The reset path: an applied price ordering goes back to the default order, while an ordering
    // that does not compare amounts survives it.
    await currencyFilter(page).selectOption("USD");
    await sortFilter.selectOption("price-desc");
    await expect(sortFilter).toHaveValue("price-desc");
    await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expect(sortFilter, "Clear filters returns a price ordering to the default order").toHaveValue("");
    await expectChipTexts(page, [], "Clear filters cleared every applied filter");
    expect(lastQuery(requestedQueries).has("sort")).toBe(false);

    await sortFilter.selectOption("mileage-desc");
    await currencyFilter(page).selectOption("USD");
    await currencyFilter(page).selectOption("");
    await expect(sortFilter, "a mileage ordering survives the currency").toHaveValue("mileage-desc");
    expect(lastQuery(requestedQueries).get("sort")).toBe("mileage-desc");
  });

  test("a direct link that asks for a price ordering with no currency never requests one and canonicalizes the address bar", async ({ page }) => {
    const allListings = createPriceOrderingFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    // An unrelated bound that keeps the whole 12-row catalog, so page 2 is a real page the link can
    // legitimately ask for and survive, and only the currency-dependent ordering is dropped.
    await gotoApp(page, "/listings?yearFrom=2018&sort=price-asc&page=2", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const sortFilter = page.getByRole("combobox", { name: "Sort listings" });
    const request = lastQuery(requestedQueries);
    expect(request.get("yearFrom"), "the unrelated filter is still applied").toBe("2018");
    expect(request.get("page"), "the requested page is kept").toBe("2");
    expect(request.has("sort"), "a price ordering never reaches the API without a currency").toBe(false);
    expect(request.has("currency")).toBe(false);
    await expect(page.locator(".pagination-indicator"), "the surviving page is the one on screen")
      .toHaveText("Page 2 of 2");
    await expect(sortFilter).toHaveValue("");
    await expect(sortFilter.locator("option")).toHaveText(baseSortLabels);
    expect(new URL(page.url()).pathname + new URL(page.url()).search)
      .toBe("/listings?yearFrom=2018&page=2");
  });

  test("390px price ordering keeps the selector in the viewport, reorders the cards, and leaves no overflow", async ({ page }) => {
    const allListings = createPriceOrderingFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 390, height: 844 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const sortFilter = page.getByRole("combobox", { name: "Sort listings" });
    const bounds = await sortFilter.boundingBox();
    expect(bounds, "sort selector is laid out at 390px").not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);

    await selectCurrency(page, "USD");
    await sortFilter.selectOption("price-asc");
    await expect(sortFilter.locator("option:checked")).toHaveText(priceOrderLabels.asc);
    await expect(page.locator(".listing-card .model-heading").first()).toHaveText("Lowest Base");
    expect(await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth)),
      "price ordering horizontal overflow at 390px").toBe(0);

    await sortFilter.selectOption("price-desc");
    await expect(sortFilter.locator("option:checked")).toHaveText(priceOrderLabels.desc);
    await expect(page.locator(".listing-card .model-heading").first()).toHaveText("Highest S line");
    expect(await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth)),
      "price ordering horizontal overflow at 390px").toBe(0);
  });

  test("price ordering choices are localized and stay in bounds for EN, UK, and RU at 390, 768, and 1440px", async ({ page }) => {
    const allListings = createPriceOrderingFixture();
    await mockFilterableListingsRoutes(page, allListings, []);

    const locales = [
      {
        label: "en", preferences: DEFAULT_PREFERENCES, apply: "Show results",
        sort: "Sort listings",
        base: baseSortLabels,
        asc: priceOrderLabels.asc,
        desc: priceOrderLabels.desc,
        removeCurrency: "Remove Currency filter: USD",
      },
      {
        label: "uk", preferences: { Language: "uk", RegionalFormat: "uk-UA", CurrencyCode: "UAH" },
        apply: "Показати результати",
        sort: "Сортування оголошень",
        base: ["Порядок за замовчуванням", "Новіші спочатку", "Старіші спочатку", "Менший пробіг спочатку", "Більший пробіг спочатку"],
        asc: "Менша ціна спочатку",
        desc: "Більша ціна спочатку",
        removeCurrency: "Видалити фільтр «Валюта»: USD",
      },
      {
        label: "ru", preferences: { Language: "ru", RegionalFormat: "ru-RU", CurrencyCode: "UAH" },
        apply: "Показать результаты",
        sort: "Сортировка объявлений",
        base: ["Порядок по умолчанию", "Новые сначала", "Старые сначала", "Меньший пробег сначала", "Больший пробег сначала"],
        asc: "Меньшая цена сначала",
        desc: "Большая цена сначала",
        removeCurrency: "Удалить фильтр «Валюта»: USD",
      },
    ];

    for (const locale of locales) {
      for (const viewportSize of [{ width: 390, height: 844 }, { width: 768, height: 900 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewportSize);
        await gotoApp(page, "/listings", ".listings-page");
        await seedPreferences(page, locale.preferences, ".listings-page");
        const width = viewportSize.width;
        const sortFilter = page.getByRole("combobox", { name: locale.sort });

        await expect(sortFilter, `${locale.label} sort name at ${width}px`)
          .toHaveAccessibleName(locale.sort);
        await expect(sortFilter.locator("option"), `${locale.label} no price choice without a currency at ${width}px`)
          .toHaveText(locale.base);

        await selectCurrency(page, "USD", locale.apply);
        await expect(sortFilter.locator("option"), `${locale.label} localized price choices at ${width}px`)
          .toHaveText([...locale.base, locale.asc, locale.desc]);

        // Selected state: both directions are chosen, read back, and measured.
        for (const direction of [{ value: "price-asc", option: locale.asc }, { value: "price-desc", option: locale.desc }]) {
          await sortFilter.selectOption(direction.value);
          await expect(sortFilter, `${locale.label} ${direction.value} at ${width}px`).toHaveValue(direction.value);
          await expect(sortFilter.locator("option:checked"), `${locale.label} ${direction.value} label at ${width}px`)
            .toHaveText(direction.option);

          const box = await sortFilter.boundingBox();
          expect(box, `${locale.label} sort bounds after ${direction.value} at ${width}px`).not.toBeNull();
          expect(box!.x, `${locale.label} sort left edge after ${direction.value} at ${width}px`)
            .toBeGreaterThanOrEqual(0);
          expect(Math.ceil(box!.x + box!.width), `${locale.label} sort right edge after ${direction.value} at ${width}px`)
            .toBeLessThanOrEqual(width);
          await sortFilter.scrollIntoViewIfNeeded();
          const owner = await page.evaluate(() => {
            const element = document.querySelector("#listings-sort-filter");
            if (element === null) {
              return null;
            }

            const box = element.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return hit === null ? null : hit.closest("#listings-sort-filter") !== null;
          });
          expect(owner, `${locale.label} sort is hit-testable after ${direction.value} at ${width}px`).toBe(true);

          await page.screenshot({
            path: `e2e-artifacts/price-sort-${direction.value}-${locale.label}-${width}.png`,
            fullPage: true,
          });
        }

        const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        expect(overflow, `${locale.label} horizontal overflow after price sort at ${width}px`).toBe(0);

        // Removing the currency through its chip returns the selector to the localized default order
        // and takes both price choices out of it.
        await chipRemoveButton(page, locale.removeCurrency).click();
        await expect(sortFilter, `${locale.label} default order restored at ${width}px`).toHaveValue("");
        await expect(sortFilter.locator("option"), `${locale.label} price choices withdrawn at ${width}px`)
          .toHaveText(locale.base);

        await page.screenshot({
          path: `e2e-artifacts/price-sort-restored-${locale.label}-${width}.png`,
          fullPage: true,
        });
      }
    }
  });
});

// --- Applied-state URL contract ---------------------------------------------------------------
// 40 listings arranged so the combined filters used here cut the catalog by known amounts:
// bodyType=SUV keeps the 20 even ids, adding EUR keeps the 10 of them from id 22 up, and adding
// priceFrom=22000 keeps the 9 even ids from id 24 up - two result pages with one card on the
// second. Unfiltered the fixture spans five pages, and make=Tesla alone spans three, so a page
// beyond the catalog is easy to ask for.
const createUrlStateFixture = (): ListingCard[] =>
  Array.from({ length: 40 }, (_, index): ListingCard => {
    const id = index + 1;
    return {
      id,
      make: id % 2 === 0 ? "Tesla" : "BMW",
      model: id % 2 === 0 ? "Model 3" : "X5",
      trimOrVariant: "Base",
      year: 2005 + id,
      price: 10000 + id * 500,
      originalCurrencyCode: id <= 20 ? "USD" : "EUR",
      mileage: id * 1000,
      fuelType: id % 3 === 0 ? "Diesel" : "Petrol",
      transmission: id % 4 === 0 ? "Manual" : "Automatic",
      bodyType: id % 2 === 0 ? "SUV" : "Sedan",
      location: id % 11 === 0 ? "Lviv, Ukraine" : "Kyiv, Ukraine",
      imageUrl: null,
      isNew: false,
    };
  });

// The detail screen reads /api/listings/{id}, which the paged mock does not answer. A numeric
// pattern is used instead of "**/api/listings/*" because that would also swallow the paged route
// and the options routes.
const mockListingDetailRoutes = async (page: Page, listings: ListingCard[]): Promise<void> => {
  await page.route(/\/api\/listings\/\d+$/, async route => {
    const requestedId = Number(new URL(route.request().url()).pathname.split("/").at(-1));
    const listing = listings.find(item => item.id === requestedId);
    if (!listing) {
      await route.fulfill({ status: 404, contentType: "application/problem+json", json: { title: "Listing not found." } });
      return;
    }

    await route.fulfill({ json: listing });
  });
};

// A URL write happens inside the listings request cycle, so the address bar is polled instead of
// read once right after a click.
const expectAppliedUrl = async (page: Page, expected: string, message: string): Promise<void> => {
  await expect.poll(() => appliedUrlPathAndQuery(page), { message, timeout: 15_000 }).toBe(expected);
};

const expectCardInView = async (page: Page, selector: string, message: string): Promise<void> => {
  await expect.poll(async () => {
    const box = await page.locator(selector).boundingBox();
    const viewport = page.viewportSize();
    if (box === null || viewport === null) {
      return false;
    }

    return box.y >= 0 && box.y < viewport.height;
  }, { message, timeout: 15_000 }).toBe(true);
};

// A history step changes the address bar first and only afterwards dispatches the restored location
// to the running screen, which then issues its own listings request. Reading the request log right
// after goBack or goForward can therefore still hold the previous step's request, so the log is
// polled until the step's own request is the only new one, and that request is then compared with
// the restored link. Polling for the exact count is also the assertion that one history step caused
// exactly one new listings request.
const expectRestoredRequest = async (
  requestedQueries: string[],
  expectedCount: number,
  expectedParams: Record<string, string>,
  message: string,
): Promise<void> => {
  await expect.poll(() => requestedQueries.length, {
    message: `${message} - expected exactly ${expectedCount} listings requests after the history step`,
    timeout: 15_000,
  }).toBe(expectedCount);
  expect(Object.fromEntries(new URLSearchParams(requestedQueries.at(-1) ?? "")), message).toEqual(expectedParams);
};

// The applied values a restored link put back into the filter controls. Below the desktop breakpoint
// those controls only exist inside the modal panel, so the panel is opened to read them - which also
// proves the restored choice is really selected in the mobile panel - and closed again with Escape,
// which returns focus to the trigger that opened it and must not fetch anything. An empty expected
// value is an unapplied filter.
const expectRestoredPanelValues = async (
  page: Page,
  requestedQueries: string[],
  expected: { bodyType: string; currency: string; priceFrom: string },
  width: number,
): Promise<void> => {
  const panelIsOpen = await openFilterPanelWhenModal(page);
  await expect(page.locator("#listings-body-type-filter"), `the restored body type is selected at ${width}px`)
    .toHaveValue(expected.bodyType);
  await expect(page.locator("#listings-currency-filter"), `the restored currency is selected at ${width}px`)
    .toHaveValue(expected.currency);
  await expect(page.locator("#listings-price-from"), `the restored price draft stays out of the way at ${width}px`)
    .toHaveValue(expected.priceFrom);
  if (panelIsOpen) {
    const requestsBeforeClose = requestedQueries.length;
    await page.keyboard.press("Escape");
    await expectFilterPanelClosed(page);
    await expect(filterTrigger(page), `Escape returns focus to the filter trigger at ${width}px`).toBeFocused();
    expect(requestedQueries.length, `reading the restored panel values sends no request at ${width}px`)
      .toBe(requestsBeforeClose);
  }
};

test.describe("Listings applied-state URL", () => {
  test("every applied change writes exactly the applied state while typing writes nothing", async ({ page }) => {
    const allListings = createUrlStateFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
    const documentRequests = trackMainFrameDocumentRequests(page);

    await expect(page.locator(".result-count")).toHaveText("40 results");
    await expectAppliedUrl(page, "/listings", "an unfiltered browse keeps the plain route");

    await selectBodyType(page, "SUV");
    await expect(page.locator(".result-count")).toHaveText("20 results");
    await expectAppliedUrl(page, "/listings?bodyType=SUV", "body type is its own parameter");

    await currencyFilter(page).selectOption("EUR");
    await commitPriceBound(page, "from", "22000");
    await expect(page.locator(".result-count")).toHaveText("9 results");
    await expectAppliedUrl(page, "/listings?bodyType=SUV&currency=EUR&priceFrom=22000", "currency and price follow the body type");

    await page.locator("#listings-sort-filter").selectOption("year-asc");
    await expectAppliedUrl(page, "/listings?bodyType=SUV&currency=EUR&priceFrom=22000&sort=year-asc", "the sort is part of the applied state");

    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 2 of 2");
    await expectAppliedUrl(page, "/listings?bodyType=SUV&currency=EUR&priceFrom=22000&sort=year-asc&page=2", "a page change adds only the page");

    const requestsBeforeDrafts = requestedQueries.length;
    await page.locator("#listings-search-input").fill("mod");
    await page.locator("#listings-make-filter").fill("Tes");
    expect(requestedQueries.length, "draft typing sends no listings request").toBe(requestsBeforeDrafts);
    await expectAppliedUrl(page, "/listings?bodyType=SUV&currency=EUR&priceFrom=22000&sort=year-asc&page=2", "no draft reaches the URL");
    await page.locator("#listings-make-filter").press("Escape");
    await expect(page.locator("#listings-make-filter")).toHaveValue("");
    expect(requestedQueries.length, "Escape over a combobox draft sends no request").toBe(requestsBeforeDrafts);

    // Applying the search puts one applied parameter in its own slot and restarts on page 1.
    await page.locator("#listings-search-input").press("Enter");
    await expect(page.locator(".result-count")).toHaveText("9 results");
    const appliedSearchUrl = "/listings?q=mod&bodyType=SUV&currency=EUR&priceFrom=22000&sort=year-asc";
    await expectAppliedUrl(page, appliedSearchUrl, "the applied query and the applied filters share one link");
    expect(Object.fromEntries(lastQuery(requestedQueries))).toMatchObject({ q: "mod", bodyType: "SUV", currency: "EUR", priceFrom: "22000", sort: "year-asc", page: "1" });

    const requestsAfterSearch = requestedQueries.length;
    await page.locator("#listings-mileage-from").fill("9000");
    expect(requestedQueries.length, "an uncommitted range draft sends no listings request").toBe(requestsAfterSearch);
    await expect(page.locator("#listings-mileage-from")).toHaveValue("9000");
    expect(lastQuery(requestedQueries).has("mileageFrom"), "the uncommitted bound stays out of the request").toBe(false);
    await expectAppliedUrl(page, appliedSearchUrl, "the uncommitted bound stays out of the URL");
    await page.locator("#listings-mileage-from").press("Escape");
    await expect(page.locator("#listings-mileage-from")).toHaveValue("");
    expect(requestedQueries.length, "discarding the draft sends no request").toBe(requestsAfterSearch);
    await expectAppliedUrl(page, appliedSearchUrl, "discarding the draft leaves the URL as it was");

    expect(documentRequests, "no applied change or draft reloads the app").toEqual([]);
    await page.screenshot({ path: "e2e-artifacts/listings-url-applied-1440.png", fullPage: true });
  });

  test("a direct link restores the applied request, controls, chips, badge, and page at 390px and 1440px", async ({ page }) => {
    const allListings = createUrlStateFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);
    const link = "/listings?bodyType=SUV&currency=EUR&priceFrom=22000&sort=year-asc&page=2";

    for (const viewportSize of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      const width = viewportSize.width;
      await page.setViewportSize(viewportSize);
      await gotoApp(page, link, ".listings-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

      const requestParams = Object.fromEntries(new URLSearchParams(requestedQueries.at(-1) ?? ""));
      expect(requestParams, `the link is the request the screen issues at ${width}px`).toEqual({
        bodyType: "SUV", currency: "EUR", priceFrom: "22000", sort: "year-asc", page: "2", pageSize: "8",
      });
      await expectAppliedUrl(page, link, `the address bar keeps the link at ${width}px`);
      await expect(page.locator(".result-count"), `the restored count at ${width}px`).toHaveText("9 results");
      await expect(page.locator(".listing-card"), `the restored second page at ${width}px`).toHaveCount(1);
      await expect(page.locator("#listings-sort-filter"), `the restored sort at ${width}px`).toHaveValue("year-asc");
      await expect(page.locator(".pagination-indicator"), `the restored pagination at ${width}px`).toHaveText("Page 2 of 2");
      await expectChipTexts(page, ["Body type: SUV", "Currency: EUR", "Price from: 22000"], `the restored chips at ${width}px`);

      // The trigger badge is read while the trigger is still reachable, before the panel covers it.
      const isModal = await filterTrigger(page).isVisible();
      if (isModal) {
        await expect(page.locator(".filter-trigger-badge"), `the trigger badge counts the restored filters at ${width}px`).toHaveText("3");
      }

      const panelIsOpen = await openFilterPanelWhenModal(page);
      await expect(page.locator("#listings-body-type-filter"), `the restored body type at ${width}px`).toHaveValue("SUV");
      await expect(page.locator("#listings-currency-filter"), `the restored currency at ${width}px`).toHaveValue("EUR");
      await expect(page.locator("#listings-price-from"), `the restored lower bound at ${width}px`).toHaveValue("22000");
      if (panelIsOpen) {
        // Escape leaves the restored drafts as they are, so closing the panel adds no request.
        const requestsBeforeClose = requestedQueries.length;
        await page.keyboard.press("Escape");
        await expectFilterPanelClosed(page);
        expect(requestedQueries.length, `closing the panel over restored drafts sends no request at ${width}px`).toBe(requestsBeforeClose);
      }

      await page.screenshot({ path: `e2e-artifacts/listings-url-direct-${width}.png`, fullPage: true });
    }
  });

  test("a refresh re-issues the applied request and restores every applied value at 390px and 1440px", async ({ page }) => {
    const allListings = createUrlStateFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    for (const viewportSize of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const width = viewportSize.width;
      requestedQueries.length = 0;
      await page.setViewportSize(viewportSize);
      await gotoApp(page, "/listings", ".listings-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

      await selectBodyType(page, "SUV");
      await selectCurrencyAndPriceBound(page, "EUR", "22000");
      await page.locator("#listings-sort-filter").selectOption("year-desc");
      await page.locator("#listings-search-input").fill("mod");
      await page.locator("#listings-search-input").press("Enter");
      await page.getByRole("button", { name: "Next" }).click();
      await expect(page.locator(".pagination-indicator"), `the combined browse reaches its second page at ${width}px`).toHaveText("Page 2 of 2");
      const beforeRefreshUrl = appliedUrlPathAndQuery(page);
      const requestCountBeforeRefresh = requestedQueries.length;

      await page.reload({ waitUntil: "load" });
      await waitForAppReady(page, ".listings-page");

      expect(appliedUrlPathAndQuery(page), `a refresh does not change the link at ${width}px`).toBe(beforeRefreshUrl);
      expect(requestedQueries.length, "the refreshed screen issues its own request").toBeGreaterThan(requestCountBeforeRefresh);
      expect(Object.fromEntries(new URLSearchParams(requestedQueries.at(-1) ?? "")), `the refreshed request is the applied request at ${width}px`).toEqual({
        q: "mod", bodyType: "SUV", currency: "EUR", priceFrom: "22000", sort: "year-desc", page: "2", pageSize: "8",
      });
      await expect(page.locator(".result-count"), `the refreshed count at ${width}px`).toHaveText("9 results");
      await expect(page.locator(".listing-card"), `the refreshed second page at ${width}px`).toHaveCount(1);
      await expect(page.locator("#listings-search-input"), `the refreshed search stays applied at ${width}px`).toHaveValue("mod");
      await expect(page.locator("#listings-sort-filter"), `the refreshed sort stays applied at ${width}px`).toHaveValue("year-desc");
      await expect(page.locator(".pagination-indicator"), `the refreshed page indicator at ${width}px`).toHaveText("Page 2 of 2");
      await expectChipTexts(page, ["Search: mod", "Body type: SUV", "Currency: EUR", "Price from: 22000"], `chips after a refresh at ${width}px`);
      await expectRestoredPanelValues(page, requestedQueries, { bodyType: "SUV", currency: "EUR", priceFrom: "22000" }, width);
      await page.screenshot({ path: `e2e-artifacts/listings-url-refresh-${width}.png`, fullPage: true });
    }
  });

  test("Back and Forward walk every applied page back to the plain route at 390px and 1440px", async ({ page }) => {
    const allListings = createUrlStateFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    for (const viewportSize of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const width = viewportSize.width;
      requestedQueries.length = 0;
      await page.setViewportSize(viewportSize);
      await gotoApp(page, "/listings", ".listings-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
      const documentRequests = trackMainFrameDocumentRequests(page);

      await selectBodyType(page, "SUV");
      await page.getByRole("button", { name: "Next" }).click();
      await page.getByRole("button", { name: "Next" }).click();
      await expect(page.locator(".pagination-indicator"), `the filtered browse reaches its third page at ${width}px`).toHaveText("Page 3 of 3");
      await expectAppliedUrl(page, "/listings?bodyType=SUV&page=3", `the last applied state is the last history entry at ${width}px`);
      const requestCountAfterPaging = requestedQueries.length;

      // The plain route is one of those entries: the first filter applied after opening /listings
      // pushed its own entry instead of replacing it, so three Back steps walk page 3, page 2, the
      // filtered first page, and finally the unfiltered listings the visitor actually opened.
      await page.goBack();
      await expectAppliedUrl(page, "/listings?bodyType=SUV&page=2", `Back restores the applied link with its page at ${width}px`);
      await expectRestoredRequest(requestedQueries, requestCountAfterPaging + 1, { bodyType: "SUV", page: "2", pageSize: "8" }, `Back re-issues the restored request at ${width}px`);
      await expect(page.locator(".listing-card"), `Back shows the restored page at ${width}px`).toHaveCount(8);
      await expect(page.locator(".pagination-indicator"), `Back restores the restored page number at ${width}px`).toHaveText("Page 2 of 3");
      await expectRestoredPanelValues(page, requestedQueries, { bodyType: "SUV", currency: "", priceFrom: "" }, width);

      await page.goBack();
      await expectAppliedUrl(page, "/listings?bodyType=SUV", `Back again restores the first applied page at ${width}px`);
      await expectRestoredRequest(requestedQueries, requestCountAfterPaging + 2, { bodyType: "SUV", page: "1", pageSize: "8" }, `Back re-issues the restored request at ${width}px`);
      await expect(page.locator(".result-count"), `Back restores the applied result count at ${width}px`).toHaveText("20 results");
      await expect(page.locator(".pagination-indicator"), `Back restarts the restored filter on page 1 at ${width}px`).toHaveText("Page 1 of 3");
      await expectRestoredPanelValues(page, requestedQueries, { bodyType: "SUV", currency: "", priceFrom: "" }, width);

      await page.goBack();
      await expectAppliedUrl(page, "/listings", `Back reaches the plain route the visitor opened at ${width}px`);
      await expectRestoredRequest(requestedQueries, requestCountAfterPaging + 3, { page: "1", pageSize: "8" }, `Back re-issues the unfiltered request at ${width}px`);
      await expect(page.locator(".result-count"), `the plain route is the unfiltered browse at ${width}px`).toHaveText("40 results");
      await expect(page.locator(".listing-card"), `the plain route shows its own first page at ${width}px`).toHaveCount(8);
      await expect(page.locator(".pagination-indicator"), `the plain route pages over the whole catalog at ${width}px`).toHaveText("Page 1 of 5");
      await expectChipTexts(page, [], `the plain route leaves no applied chip at ${width}px`);
      await expectRestoredPanelValues(page, requestedQueries, { bodyType: "", currency: "", priceFrom: "" }, width);
      expect(documentRequests, "Back is handled inside the running app").toEqual([]);

      await page.goForward();
      await expectAppliedUrl(page, "/listings?bodyType=SUV", `Forward restores the first applied page at ${width}px`);
      await expectRestoredRequest(requestedQueries, requestCountAfterPaging + 4, { bodyType: "SUV", page: "1", pageSize: "8" }, `Forward re-issues the restored request at ${width}px`);
      await expect(page.locator(".result-count"), `Forward restores the filtered count at ${width}px`).toHaveText("20 results");

      await page.goForward();
      await expectAppliedUrl(page, "/listings?bodyType=SUV&page=2", `Forward restores the applied link with its page at ${width}px`);
      await expectRestoredRequest(requestedQueries, requestCountAfterPaging + 5, { bodyType: "SUV", page: "2", pageSize: "8" }, `Forward re-issues the restored request at ${width}px`);
      await expect(page.locator(".pagination-indicator"), `Forward restores the second page at ${width}px`).toHaveText("Page 2 of 3");

      await page.goForward();
      await expectAppliedUrl(page, "/listings?bodyType=SUV&page=3", `Forward restores the last applied page at ${width}px`);
      await expectRestoredRequest(requestedQueries, requestCountAfterPaging + 6, { bodyType: "SUV", page: "3", pageSize: "8" }, `Forward re-issues the restored request at ${width}px`);
      await expect(page.locator(".listing-card"), `Forward shows the last page of the restored filter at ${width}px`).toHaveCount(4);
      await expect(page.locator(".pagination-indicator"), `Forward ends on the last page at ${width}px`).toHaveText("Page 3 of 3");
      await expectRestoredPanelValues(page, requestedQueries, { bodyType: "SUV", currency: "", priceFrom: "" }, width);
      expect(documentRequests, "Forward is handled inside the running app").toEqual([]);
      // Six history steps, six requests of their own - no step re-requested twice and none skipped.
      expect(requestedQueries.length, `Back and Forward issue exactly their own six requests at ${width}px`).toBe(requestCountAfterPaging + 6);
      await page.screenshot({ path: `e2e-artifacts/listings-url-history-${width}.png`, fullPage: true });
    }
  });

  test("opening a card and returning restores the filters, the page, and that card in view at 390px and 1440px", async ({ page }) => {
    const allListings = createUrlStateFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);
    await mockListingDetailRoutes(page, allListings);

    for (const viewportSize of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const width = viewportSize.width;
      requestedQueries.length = 0;
      await page.setViewportSize(viewportSize);
      await gotoApp(page, "/listings", ".listings-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");
      const documentRequests = trackMainFrameDocumentRequests(page);

      await selectBodyType(page, "SUV");
      await page.getByRole("button", { name: "Next" }).click();
      await page.getByRole("button", { name: "Next" }).click();
      await expect(page.locator(".pagination-indicator"), `the filtered browse reaches its third page at ${width}px`).toHaveText("Page 3 of 3");

      // Which listing sits at that position is the fixture's business, not the test's: the card's own
      // element id is read from the rendered card and reused as the details route and after the return.
      const openedCard = page.locator(".listing-card").nth(2);
      const openedCardId = await openedCard.getAttribute("id");
      expect(openedCardId, `the opened card names itself with its own element id at ${width}px`).toMatch(/^listing-card-\d+$/);
      const openedListingId = Number((openedCardId ?? "").slice("listing-card-".length));
      await openedCard.click();
      await expect(page, `the card opens its own details route at ${width}px`).toHaveURL(new RegExp(`/listings/${openedListingId}$`));
      await expect(page.locator(".details-shell"), `the details screen renders at ${width}px`).toBeVisible();

      await page.locator(".details-header button.back-button").click();
      await expectAppliedUrl(page, "/listings?bodyType=SUV&page=3", `the return path restores the listings page and its page at ${width}px`);
      await expect(page.locator(".result-count"), `the return restores the applied count at ${width}px`).toHaveText("20 results");
      await expect(page.locator(".listing-card"), `the return restores the third page at ${width}px`).toHaveCount(4);
      await expect(page.locator(".pagination-indicator"), `the return keeps the third page at ${width}px`).toHaveText("Page 3 of 3");
      await expectCardInView(page, `#${openedCardId}`, `the opened card is scrolled back into view at ${width}px`);
      await expectRestoredPanelValues(page, requestedQueries, { bodyType: "SUV", currency: "", priceFrom: "" }, width);
      expect(documentRequests, "the detail page and its return stay inside the running app").toEqual([]);
      await page.screenshot({ path: `e2e-artifacts/listings-url-return-${width}.png`, fullPage: true });

      // The remembered card is used by one return: a fresh visit to the same link is a new browse that
      // restores the applied page from the link alone.
      await page.goto("/listings?bodyType=SUV&page=3");
      await waitForAppReady(page, ".listings-page");
      await expect(page.locator(".listing-card"), `a fresh visit restores the same page at ${width}px`).toHaveCount(4);
      await expect(page.locator(".pagination-indicator"), `a fresh visit keeps the third page at ${width}px`).toHaveText("Page 3 of 3");
      await expectRestoredPanelValues(page, requestedQueries, { bodyType: "SUV", currency: "", priceFrom: "" }, width);
    }
  });

  test("a malformed link is reduced to one valid request, a clean URL, and no error state", async ({ page }) => {
    const allListings = createUrlStateFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);
    const malformedLink = "/listings?bodyType=Bogus&currency=EUR&priceFrom=10000000000&sort=best&page=0&mileageTo=12.5&make=Tesla&q=te";

    for (const viewportSize of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const width = viewportSize.width;
      requestedQueries.length = 0;
      await page.setViewportSize(viewportSize);
      await gotoApp(page, malformedLink, ".listings-page");
      await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

      await expectAppliedUrl(page, "/listings?make=Tesla&q=te&currency=EUR", `the link is reduced to what can be requested at ${width}px`);
      expect(Object.fromEntries(new URLSearchParams(requestedQueries.at(-1) ?? "")), `the reduced request is the applied state at ${width}px`).toEqual({
        make: "Tesla", q: "te", currency: "EUR", page: "1", pageSize: "8",
      });
      await expect(page.locator(".result-count"), `the reduced browse still has results at ${width}px`).toHaveText("10 results");
      await expect(page.getByRole("alert"), `a reduced link is not an error at ${width}px`).toHaveCount(0);
      await expect(page.locator(".listing-card"), `the reduced browse still pages at ${width}px`).toHaveCount(8);
      await expect(page.locator(".pagination-indicator"), `page 0 falls back to the first page at ${width}px`).toHaveText("Page 1 of 2");
      await expect(page.locator("#listings-search-input"), `the valid query stays applied at ${width}px`).toHaveValue("te");
      await expect(page.locator("#listings-sort-filter"), `an unsupported sort is not applied at ${width}px`).toHaveValue("");
      await expectChipTexts(page, ["Search: te", "Make: Tesla", "Currency: EUR"], `chips describe only the applied values at ${width}px`);

      const isModal = await openFilterPanelWhenModal(page);
      await expect(page.locator("#listings-make-filter"), `the valid make stays applied at ${width}px`).toHaveValue("Tesla");
      await expect(page.locator("#listings-body-type-filter"), `an unsupported body type is not applied at ${width}px`).toHaveValue("");
      await expect(page.locator("#listings-mileage-to"), `a malformed mileage bound is not applied at ${width}px`).toHaveValue("");
      await expect(page.locator("#listings-price-from"), `an out-of-range amount is not applied at ${width}px`).toHaveValue("");
      await expect(page.locator("#listings-price-from"), `the currency from the link is still usable at ${width}px`).toBeEnabled();
      if (isModal) {
        await page.keyboard.press("Escape");
        await expectFilterPanelClosed(page);
      }

      await page.screenshot({ path: `e2e-artifacts/listings-url-malformed-${width}.png`, fullPage: true });
    }
  });

  test("a page the catalog no longer has recovers once to the last page and the URL follows", async ({ page }) => {
    const allListings = createUrlStateFixture();
    const requestedQueries: string[] = [];
    await mockFilterableListingsRoutes(page, allListings, requestedQueries);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page, "/listings?make=Tesla&page=9", ".listings-page");
    await ensurePreferences(page, DEFAULT_PREFERENCES, ".listings-page");

    const requestedPages = requestedQueries.map(query => new URLSearchParams(query).get("page"));
    expect(requestedPages.at(-2), "the out-of-range page is asked for once").toBe("9");
    expect(requestedPages.at(-1), "the recovery asks for the last available page").toBe("3");
    await expectAppliedUrl(page, "/listings?make=Tesla&page=3", "the link describes the page that is really on screen");
    await expect(page.locator(".listing-card")).toHaveCount(4);
    await expect(page.locator(".pagination-indicator")).toHaveText("Page 3 of 3");
    await expect(page.locator("#listings-make-filter")).toHaveValue("Tesla");
  });
});

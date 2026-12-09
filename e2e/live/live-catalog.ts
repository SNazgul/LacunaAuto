// The deterministic catalog the live suite expects in its isolated database.
//
// `price` is a fixed-point string so an amount stays exactly the numeric(12,2) value the
// column stores, and every expectation below is derived from these rows instead of being
// written out per test. `live-environment.ts` writes `LIVE_FIXTURE_ROWS` into the isolated
// database, then verifies that the API reports exactly `publishedRows()`; a Development seed
// that no longer matches `DEVELOPMENT_SEED_ROWS`, a shared database, or a missing fixture row
// all fail the setup instead of silently changing what the browser sees.

export type LiveListingRow = {
  id: number;
  make: string;
  model: string;
  trimOrVariant: string | null;
  year: number;
  price: string;
  currency: string;
  mileage: number;
  fuelType: string;
  transmission: string;
  // null is the shape of a row that predates the body_type column: it stays in every
  // unfiltered result and matches no body type choice.
  bodyType: string | null;
  location: string | null;
  // The stored singleton reference. Ordered photos live in LIVE_IMAGE_ROWS; this value is what a row
  // carried before photos were a list of their own, and it is what a listing with no ordered photos
  // still shows. The fixture rows keep it null so the browser renders the card placeholder and makes
  // no extra image request; only the Development seed rows and 9016 carry a value here.
  imageUrl: string | null;
  // The listing's own public contact, exactly as the store keeps it. Only the details route reports it;
  // no card response does. null is a listing that supplies no contact at all, and it is the shape every
  // reader has to keep handling. Every non-null value below is built on the +1 202 555 01xx range
  // reserved for fictional numbers, so no fixture contact can ever reach a real subscriber.
  publicPhone: string | null;
  isNew: boolean;
  isPublished: boolean;
};

// One ordered photo reference. `url` is never image content: it is an absolute HTTP(S) URL or a
// site-relative path, exactly as the store keeps it.
export type ApiDetailsImage = {
  position: number;
  url: string;
};

export type LiveListingImageRow = ApiDetailsImage & {
  listingId: number;
};


export const LIVE_PAGE_SIZE = 8;
// PublicListingsEndpoints rejects a pageSize above its own maximum (400 ProblemDetails), so a single
// request can never read more than this many rows. The published fixture must stay inside it or the
// catalog guard and the whole-catalog assertions would read an error response instead of a page.
export const LIVE_MAX_PAGE_SIZE = 24;

// Mirrors src/LacunaAuto.Data/Initialization/DevelopmentListingsSeeder.cs. The live setup
// compares the API's own answer against this mirror, so a seed change surfaces as a setup
// failure rather than as a wrong expectation.
export const DEVELOPMENT_SEED_ROWS: LiveListingRow[] = [
  { id: 1, make: "Tesla", model: "Model 3", trimOrVariant: "Long Range", year: 2023, price: "45000.00", currency: "USD", mileage: 12000, fuelType: "Electric", transmission: "Automatic", bodyType: "Sedan", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/tesla-model-3.svg", publicPhone: "+1 202 555 0101", isNew: true, isPublished: true },
  { id: 2, make: "BMW", model: "X5", trimOrVariant: "xDrive40i", year: 2022, price: "62000.00", currency: "EUR", mileage: 25000, fuelType: "Petrol", transmission: "Automatic", bodyType: "SUV", location: "Lviv, Ukraine", imageUrl: "/images/vehicles/bmw-x5.svg", publicPhone: "+1 202 555 0102", isNew: false, isPublished: true },
  { id: 3, make: "Toyota", model: "RAV4", trimOrVariant: "Hybrid", year: 2023, price: "1520000.00", currency: "UAH", mileage: 8000, fuelType: "Hybrid", transmission: "Automatic", bodyType: "SUV", location: "Odesa, Ukraine", imageUrl: "/images/vehicles/toyota-rav4.svg", publicPhone: "+1 202 555 0103", isNew: true, isPublished: true },
  { id: 4, make: "Mercedes-Benz", model: "C-Class", trimOrVariant: "C 200", year: 2021, price: "42000.00", currency: "EUR", mileage: 35000, fuelType: "Petrol", transmission: "Automatic", bodyType: "Sedan", location: "Dnipro, Ukraine", imageUrl: "/images/vehicles/mercedes-c-class.svg", publicPhone: "+1 202 555 0104", isNew: false, isPublished: true },
  // The published listing that offers nothing extra: no ordered photo, no legacy reference, and no
  // contact. Every reader has to keep showing this row without inventing either.
  { id: 5, make: "Volkswagen", model: "Tiguan", trimOrVariant: "R-Line", year: 2022, price: "1390000.00", currency: "UAH", mileage: 18000, fuelType: "Diesel", transmission: "Automatic", bodyType: "SUV", location: "Kharkiv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 6, make: "Audi", model: "Q5", trimOrVariant: "Premium Plus", year: 2023, price: "55000.00", currency: "USD", mileage: 5000, fuelType: "Petrol", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/audi-q5.svg", publicPhone: "+1 202 555 0106", isNew: true, isPublished: true },
  { id: 7, make: "Ford", model: "Mustang", trimOrVariant: "GT", year: 2022, price: "48000.00", currency: "USD", mileage: 15000, fuelType: "Petrol", transmission: "Manual", bodyType: "Coupe", location: "Lviv, Ukraine", imageUrl: "/images/vehicles/ford-mustang.svg", publicPhone: "+1 202 555 0107", isNew: false, isPublished: true },
  { id: 8, make: "Honda", model: "CR-V", trimOrVariant: "EX-L", year: 2023, price: "36000.00", currency: "USD", mileage: 6000, fuelType: "Petrol", transmission: "Automatic", bodyType: "SUV", location: "Odesa, Ukraine", imageUrl: "/images/vehicles/honda-crv.svg", publicPhone: "+1 202 555 0108", isNew: true, isPublished: true },
];

// The live-only rows. Ids stay far above the Development seed so a fixture row can never be
// confused with a seeded one, and each row is placed so one filter decision separates it from
// its neighbours: 9001 sits below the applied lower bound, 9010 above the applied upper bound,
// 9002 and 9005 sit exactly on those bounds, 9003 is the fractional amount, 9013 holds the same
// amount as the USD lower bound in EUR, 9016 has no body type, and 9017/9018 are unpublished.
//
// The contact column follows the same rule as every other fixture field: a row carries one only where
// a case needs it. 9016 is the published live-only row that offers a usable contact, 9004 is the
// published row that stores a contact no reader may turn into a dial link, and the other published
// live-only rows keep none, so the published-without-contact shape stays well covered. 9017 and 9018
// carry a stored contact even though no public reader may ever see it - a contact that belongs to an
// unpublished listing and still reaches a public response is exactly as much of a leak as one of their
// private photos, and a value nothing else in the fixture uses makes that unambiguous.
export const LIVE_FIXTURE_ROWS: LiveListingRow[] = [
  // SUV rows in the applied source currency: 9001 and 9010 are the two rows the price bounds remove.
  { id: 9001, make: "Kia", model: "Sportage", trimOrVariant: "EX", year: 2016, price: "18000.00", currency: "USD", mileage: 120000, fuelType: "Petrol", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9002, make: "Kia", model: "Sportage", trimOrVariant: "Comfort", year: 2017, price: "25000.00", currency: "USD", mileage: 110000, fuelType: "Petrol", transmission: "Automatic", bodyType: "SUV", location: "Lviv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9003, make: "Kia", model: "Sorento", trimOrVariant: "Upgrade", year: 2018, price: "27500.50", currency: "USD", mileage: 100000, fuelType: "Diesel", transmission: "Automatic", bodyType: "SUV", location: "Odesa, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  // A stored contact that is not a number this screen may act on: the fictitious 202 555 01xx block
  // written with trailing text, so it fails the accepted pattern and must never become a dial link.
  { id: 9004, make: "Skoda", model: "Karoq", trimOrVariant: "Ambition", year: 2019, price: "30000.00", currency: "USD", mileage: 90000, fuelType: "Diesel", transmission: "Automatic", bodyType: "SUV", location: "Dnipro, Ukraine", imageUrl: null, publicPhone: "+1 202 555 0111 ext 4", isNew: false, isPublished: true },
  { id: 9005, make: "Skoda", model: "Karoq", trimOrVariant: "Style", year: 2020, price: "35000.00", currency: "USD", mileage: 80000, fuelType: "Petrol", transmission: "Manual", bodyType: "SUV", location: "Kharkiv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9006, make: "Kia", model: "Sportage", trimOrVariant: "Premium", year: 2021, price: "40000.00", currency: "USD", mileage: 70000, fuelType: "Petrol", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9007, make: "Skoda", model: "Kodiaq", trimOrVariant: "Laurin", year: 2022, price: "50000.00", currency: "USD", mileage: 60000, fuelType: "Diesel", transmission: "Automatic", bodyType: "SUV", location: "Lviv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9008, make: "Skoda", model: "Kodiaq", trimOrVariant: "Elite", year: 2023, price: "47000.00", currency: "USD", mileage: 55000, fuelType: "Diesel", transmission: "Automatic", bodyType: "SUV", location: "Dnipro, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9009, make: "Kia", model: "Sorento", trimOrVariant: "Elegant", year: 2023, price: "55000.00", currency: "USD", mileage: 50000, fuelType: "Hybrid", transmission: "Automatic", bodyType: "SUV", location: "Odesa, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9010, make: "Kia", model: "Sorento", trimOrVariant: "Platinum", year: 2024, price: "68000.00", currency: "USD", mileage: 30000, fuelType: "Hybrid", transmission: "Automatic", bodyType: "SUV", location: "Kyiv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  // One row per remaining body type, so every selector choice narrows to a known slice.
  { id: 9011, make: "Ford", model: "Focus", trimOrVariant: "Titanium", year: 2019, price: "17500.00", currency: "USD", mileage: 95000, fuelType: "Petrol", transmission: "Manual", bodyType: "Hatchback", location: "Kyiv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9012, make: "Ford", model: "Focus", trimOrVariant: "Active", year: 2021, price: "22000.00", currency: "USD", mileage: 75000, fuelType: "Petrol", transmission: "Manual", bodyType: "Hatchback", location: "Lviv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  // The same amount as the applied USD lower bound, held in EUR: no USD bound may match it.
  { id: 9013, make: "Skoda", model: "Octavia", trimOrVariant: "Combi", year: 2020, price: "25000.00", currency: "EUR", mileage: 85000, fuelType: "Diesel", transmission: "Manual", bodyType: "Wagon", location: "Odesa, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9014, make: "Renault", model: "Kangoo", trimOrVariant: "Life", year: 2018, price: "21000.00", currency: "USD", mileage: 105000, fuelType: "Diesel", transmission: "Manual", bodyType: "Van", location: "Dnipro, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  { id: 9015, make: "Audi", model: "A5", trimOrVariant: "Sportback", year: 2021, price: "33000.00", currency: "USD", mileage: 45000, fuelType: "Petrol", transmission: "Automatic", bodyType: "Coupe", location: "Kharkiv, Ukraine", imageUrl: null, publicPhone: null, isNew: false, isPublished: true },
  // No body type at all: present in every unfiltered result, absent from every body choice. It also
  // carries only the older single reference and no ordered photos - the shape of a row written before
  // photos were a list of their own, or of a database rolled back below them. It is the published
  // live-only row that offers a contact.
  { id: 9016, make: "Renault", model: "Megane", trimOrVariant: "GT", year: 2016, price: "19000.00", currency: "USD", mileage: 115000, fuelType: "Petrol", transmission: "Manual", bodyType: null, location: "Kyiv, Ukraine", imageUrl: "/images/vehicles/vw-tiguan.svg", publicPhone: "+1 202 555 0116", isNew: false, isPublished: true },
  // Unpublished rows. 9017 would match the composed body/currency/price filter and its own make
  // and location would enter the option facets if publication filtering ever leaked; 9018 is the
  // only row holding GBP, so GBP must never appear in the currency facet, and it is the only row
  // whose body type no published row has, so that choice must narrow to an empty catalog. Both also
  // carry ordered photos and a stored contact, so a leak would publish photos and a contact as well
  // as the row.
  { id: 9017, make: "Obscura Auto", model: "Phantom", trimOrVariant: "Touring", year: 2020, price: "30000.00", currency: "USD", mileage: 50000, fuelType: "Petrol", transmission: "Automatic", bodyType: "SUV", location: "Nowhere Vale", imageUrl: null, publicPhone: "+1 202 555 0117", isNew: false, isPublished: false },
  { id: 9018, make: "Bellmore", model: "Verano", trimOrVariant: "Luxe", year: 2019, price: "26000.00", currency: "GBP", mileage: 40000, fuelType: "Petrol", transmission: "Automatic", bodyType: "Pickup", location: "Phantom Bay", imageUrl: null, publicPhone: "+1 202 555 0118", isNew: false, isPublished: false },
];

// The photos each row carries, in the store's own terms: one row per photo, a 1-based position, and a
// reference rather than image content.
//
// The Development part mirrors DevelopmentListingsSeeder.cs, including which seed listings hold
// several photos and which holds none. The live-only part is written by the harness through
// insertFixtureRows. Every URL here names a file the Web host really serves, so a live case can fail
// on behavior but never on a picture that does not exist.
export const DEVELOPMENT_SEED_IMAGE_ROWS: LiveListingImageRow[] = [
  { listingId: 1, position: 1, url: "/images/vehicles/tesla-model-3.svg" },
  { listingId: 1, position: 2, url: "/images/vehicles/tesla-model-3-2.svg" },
  { listingId: 1, position: 3, url: "/images/vehicles/tesla-model-3-3.svg" },
  { listingId: 2, position: 1, url: "/images/vehicles/bmw-x5.svg" },
  { listingId: 2, position: 2, url: "/images/vehicles/bmw-x5-2.svg" },
  { listingId: 3, position: 1, url: "/images/vehicles/toyota-rav4.svg" },
  { listingId: 4, position: 1, url: "/images/vehicles/mercedes-c-class.svg" },
  { listingId: 6, position: 1, url: "/images/vehicles/audi-q5.svg" },
  { listingId: 6, position: 2, url: "/images/vehicles/audi-q5-2.svg" },
  { listingId: 6, position: 3, url: "/images/vehicles/audi-q5-3.svg" },
  { listingId: 7, position: 1, url: "/images/vehicles/ford-mustang.svg" },
  { listingId: 8, position: 1, url: "/images/vehicles/honda-crv.svg" },
];

// The live-only photos, listed in the order the harness writes them. 9003 is deliberately written
// position 2 before position 1, so what the browser then sees is the store's ordering rather than the
// order the rows happened to arrive in. Its own stored reference stays null, so its cover can only
// come from the ordered photos.
//
// 9017 and 9018 are unpublished, and their references name no file the Web host serves on purpose:
// every published listing already owns all thirteen real assets, so a reference copied from that set
// could not tell a private photo from a legitimate published one. A private-only reference makes the
// leak check unambiguous - if one of these strings reaches a public response or a rendered card, the
// photos of an unpublished listing leaked, and nothing else could have produced them.
export const LIVE_FIXTURE_IMAGE_ROWS: LiveListingImageRow[] = [
  { listingId: 9003, position: 2, url: "/images/vehicles/audi-q5-2.svg" },
  { listingId: 9003, position: 1, url: "/images/vehicles/audi-q5.svg" },
  { listingId: 9017, position: 1, url: "/images/vehicles/private-obscura-phantom-1.svg" },
  { listingId: 9017, position: 2, url: "/images/vehicles/private-obscura-phantom-2.svg" },
  { listingId: 9018, position: 1, url: "/images/vehicles/private-bellmore-verano.svg" },
];

export const LIVE_CATALOG_ROWS: LiveListingRow[] = [...DEVELOPMENT_SEED_ROWS, ...LIVE_FIXTURE_ROWS];

export const allImageRows = (): LiveListingImageRow[] =>
  [...DEVELOPMENT_SEED_IMAGE_ROWS, ...LIVE_FIXTURE_IMAGE_ROWS];

// The photos of one listing in the order the listing keeps them.
export const orderedPhotosOf = (listingId: number): LiveListingImageRow[] =>
  allImageRows()
    .filter(row => row.listingId === listingId)
    .sort((left, right) => left.position - right.position);

// The cover every public card must show: the listing's first ordered photo, or - only when it has no
// ordered photo at all - the older single reference it has always carried.
export const coverOf = (row: LiveListingRow): string | null => {
  const photos = orderedPhotosOf(row.id);
  return photos.length > 0 ? photos[0].url : row.imageUrl;
};

export const photoCountOf = (listingId: number): number => orderedPhotosOf(listingId).length;

export const publishedRows = (): LiveListingRow[] =>
  LIVE_CATALOG_ROWS.filter(row => row.isPublished);

export const unpublishedRows = (): LiveListingRow[] =>
  LIVE_CATALOG_ROWS.filter(row => !row.isPublished);

// References that belong only to unpublished rows. They may not appear in any public response.
export const unpublishedPhotoUrls = (): string[] =>
  unpublishedRows().flatMap(row => orderedPhotosOf(row.id).map(photo => photo.url));

// Published rows that have ordered photos, rows that carry only the older single reference, and rows
// that have no picture in any shape at all. Every public card and every details gallery has to agree
// with exactly one of these three groups.
export const publishedRowsWithOrderedPhotos = (): LiveListingRow[] =>
  byIdOrder(publishedRows()).filter(row => orderedPhotosOf(row.id).length > 0);

export const publishedRowsWithOnlyASingleton = (): LiveListingRow[] =>
  byIdOrder(publishedRows()).filter(row => orderedPhotosOf(row.id).length === 0 && row.imageUrl !== null);

export const publishedRowsWithNoPicture = (): LiveListingRow[] =>
  byIdOrder(publishedRows()).filter(row => orderedPhotosOf(row.id).length === 0 && row.imageUrl === null);

// The contact split the details screen has to honour: published rows that offer a contact, published
// rows that offer none, and unpublished rows that store one no public reader may ever see.
export const publishedRowsWithContact = (): LiveListingRow[] =>
  byIdOrder(publishedRows()).filter(row => row.publicPhone !== null);

export const publishedRowsWithoutContact = (): LiveListingRow[] =>
  byIdOrder(publishedRows()).filter(row => row.publicPhone === null);

export const unpublishedRowsWithContact = (): LiveListingRow[] =>
  unpublishedRows().filter(row => row.publicPhone !== null);

// Contact values that belong only to unpublished rows. They may not appear in any public response,
// in any rendered page, or in any catalog payload.
export const unpublishedContactValues = (): string[] =>
  unpublishedRowsWithContact().map(row => row.publicPhone as string);

// Every contact a public response must never carry: a card response reports no contact at all, and no
// unpublished contact is public data in the first place.
export const contactValuesThatMustStayOffCards = (): string[] =>
  LIVE_CATALOG_ROWS.filter(row => row.publicPhone !== null).map(row => row.publicPhone as string);

// Mirrors LacunaAuto.UI.Shared.Formatting.PhoneContactFormatter: a contact becomes a dialable address
// only when it matches the accepted international pattern - a leading '+', a non-zero country code,
// ASCII digits and readable separators only, and 8 to 15 digits in total. The digit floor is the
// screen's own UI policy, not a standard. The separators the listing used are dropped, so the address
// can hold nothing but the scheme and the digits. null means the screen offers nothing.
export const telUriForContact = (storedPhone: string | null): string | null => {
  if (storedPhone === null) {
    return null;
  }

  const trimmed = storedPhone.trim();
  if (trimmed.length === 0 || trimmed.length > 32 || trimmed[0] !== "+") {
    return null;
  }

  let digits = "";
  for (const character of trimmed.slice(1)) {
    if (character >= "0" && character <= "9") {
      if (digits.length === 0 && character === "0") {
        return null;
      }

      if (digits.length === 15) {
        return null;
      }

      digits += character;
      continue;
    }

    if (character !== " " && character !== "-" && character !== "(" && character !== ")" && character !== ".") {
      return null;
    }
  }

  return digits.length < 8 ? null : `tel:+${digits}`;
};

// The published rows split by what their stored contact may become: a row whose contact matches the
// accepted pattern, and a row whose contact is stored data that must never turn into a dial link.
export const publishedRowsWithUsableContact = (): LiveListingRow[] =>
  publishedRowsWithContact().filter(row => telUriForContact(row.publicPhone) !== null);

export const publishedRowsWithUnusableContact = (): LiveListingRow[] =>
  publishedRowsWithContact().filter(row => telUriForContact(row.publicPhone) === null);

// Every body type the screen offers, in the order Enum.GetValues<BodyType>() renders them.
export const BODY_TYPE_CHOICES = ["Sedan", "Hatchback", "Wagon", "SUV", "Coupe", "Van", "Pickup"];

// The composed filter the browse-state cases apply through the real controls.
export const COMPOSED_FILTER = {
  bodyType: "SUV",
  currency: "USD",
  priceFrom: "20000",
  priceTo: "60000",
  sort: "year-asc",
};

// The composed filter the price-ordering cases apply through the real controls: a body type, one
// source currency, and inclusive bounds that cut off both ends of that currency's own price range.
// 9001 (18000 USD) sits below the lower bound and would lead `price-asc`, 9010 (68000 USD) sits
// above the upper bound and would lead `price-desc`, 9013 holds 25000 in EUR so it lies numerically
// inside the applied range while belonging to a currency the request never named, and 9017 is the
// unpublished SUV/USD row inside the same range. None of them may appear in the ordering.
export const PRICE_ORDER_FILTER = {
  bodyType: "SUV",
  currency: "USD",
  priceFrom: "20000",
  priceTo: "60000",
};

export const composedFilterUrl = (page: number | null = null): string => {
  const params = new URLSearchParams({
    bodyType: COMPOSED_FILTER.bodyType,
    currency: COMPOSED_FILTER.currency,
    priceFrom: COMPOSED_FILTER.priceFrom,
    priceTo: COMPOSED_FILTER.priceTo,
    sort: COMPOSED_FILTER.sort,
  });
  if (page !== null) {
    params.set("page", String(page));
  }

  return `/listings?${params}`;
};

// The applied link the screen writes for the price-ordering filter, in the screen's own fixed
// parameter order (bodyType, currency, priceFrom, priceTo, sort, page).
export const priceOrderUrl = (sort: string, page: number | null = null): string => {
  const params = new URLSearchParams({
    bodyType: PRICE_ORDER_FILTER.bodyType,
    currency: PRICE_ORDER_FILTER.currency,
    priceFrom: PRICE_ORDER_FILTER.priceFrom,
    priceTo: PRICE_ORDER_FILTER.priceTo,
    sort,
  });
  if (page !== null) {
    params.set("page", String(page));
  }

  return `/listings?${params}`;
};

export const findRow = (id: number): LiveListingRow => {
  const row = LIVE_CATALOG_ROWS.find(candidate => candidate.id === id);
  if (row === undefined) {
    throw new Error(`The live catalog fixture has no row with id ${id}`);
  }

  return row;
};

// ID order is the API's default ordering and the tie-breaker of every sort direction.
export const byIdOrder = (rows: LiveListingRow[]): LiveListingRow[] =>
  [...rows].sort((left, right) => left.id - right.id);

// Mirrors the API's ordering: the sorted field first, listing ID ascending as the tie-breaker.
// A price ordering ranks each row's own stored numeric(12,2) amount and is only ever asked for
// inside one source currency, so callers must narrow `rows` to that currency first — amounts are
// never compared or ordered across currencies here either.
export const inSortOrder = (rows: LiveListingRow[], sort: string | null): LiveListingRow[] => {
  const ordered = byIdOrder(rows);
  if (sort === "year-desc") {
    return ordered.sort((left, right) => right.year - left.year || left.id - right.id);
  }

  if (sort === "year-asc") {
    return ordered.sort((left, right) => left.year - right.year || left.id - right.id);
  }

  if (sort === "mileage-asc") {
    return ordered.sort((left, right) => left.mileage - right.mileage || left.id - right.id);
  }

  if (sort === "mileage-desc") {
    return ordered.sort((left, right) => right.mileage - left.mileage || left.id - right.id);
  }

  if (sort === "price-asc") {
    return ordered.sort((left, right) => Number(left.price) - Number(right.price) || left.id - right.id);
  }

  if (sort === "price-desc") {
    return ordered.sort((left, right) => Number(right.price) - Number(left.price) || left.id - right.id);
  }

  return ordered;
};

export type LiveFilter = {
  bodyType?: string;
  currency?: string;
  priceFrom?: string;
  priceTo?: string;
  sort?: string;
};

// The published-only predicate the API applies before counting and paging, narrowed by the
// filters the live cases actually use.
export const filterPublished = (filter: LiveFilter): LiveListingRow[] => {
  let rows = publishedRows();
  if (filter.bodyType !== undefined) {
    rows = rows.filter(row => row.bodyType === filter.bodyType);
  }

  if (filter.currency !== undefined) {
    rows = rows.filter(row => row.currency === filter.currency);
  }

  if (filter.priceFrom !== undefined) {
    rows = rows.filter(row => Number(row.price) >= Number(filter.priceFrom));
  }

  if (filter.priceTo !== undefined) {
    rows = rows.filter(row => Number(row.price) <= Number(filter.priceTo));
  }

  return inSortOrder(rows, filter.sort ?? null);
};

export const pageSlice = (
  rows: LiveListingRow[],
  page: number,
  pageSize: number = LIVE_PAGE_SIZE,
): LiveListingRow[] => rows.slice((page - 1) * pageSize, page * pageSize);

export const totalPages = (rowCount: number, pageSize: number = LIVE_PAGE_SIZE): number =>
  rowCount === 0 ? 0 : Math.ceil(rowCount / pageSize);

export const idsOf = (rows: LiveListingRow[]): number[] => rows.map(row => row.id);

// The card element ids the screen renders for these rows, in the same order.
export const cardIdsOf = (rows: LiveListingRow[]): string[] =>
  rows.map(row => `listing-card-${row.id}`);

// Facet options as the API builds them: published rows only, case-insensitive dedupe keeping
// the first row by ID, then a case-insensitive sort.
const distinctSorted = (values: (string | null)[]): string[] => {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    if (value === null || value.trim().length === 0) {
      continue;
    }

    const normalized = value.trim();
    const key = normalized.toLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    unique.push(normalized);
  }

  return unique.sort((left, right) =>
    left.toLowerCase() < right.toLowerCase() ? -1 : left.toLowerCase() > right.toLowerCase() ? 1 : 0);
};

export const expectedMakeOptions = (): string[] => distinctSorted(byIdOrder(publishedRows()).map(row => row.make));

export const expectedLocationOptions = (): string[] =>
  distinctSorted(byIdOrder(publishedRows()).map(row => row.location));

export const expectedCurrencyOptions = (): string[] =>
  distinctSorted(byIdOrder(publishedRows()).map(row => row.currency));

export const expectedModelOptions = (make: string): string[] =>
  distinctSorted(byIdOrder(publishedRows().filter(row => row.make === make)).map(row => row.model));

// The values a live run reads back from the catalog, so the setup can print and compare them.
export const liveCatalogSummary = (): Record<string, unknown> => {
  const published = byIdOrder(publishedRows());
  if (published.length > LIVE_MAX_PAGE_SIZE) {
    throw new Error(
      `The fixture has ${published.length} published rows, but one request can read at most ` +
      `${LIVE_MAX_PAGE_SIZE}. The catalog guard and the whole-catalog assertions read a single page, ` +
      "so the fixture must stay within the API's maximum page size.",
    );
  }

  return {
    publishedRowCount: published.length,
    publishedRowIds: idsOf(published),
    unpublishedRowIds: idsOf(unpublishedRows()),
    makes: expectedMakeOptions(),
    locations: expectedLocationOptions(),
    currencies: expectedCurrencyOptions(),
    pageSize: LIVE_PAGE_SIZE,
    maxPageSize: LIVE_MAX_PAGE_SIZE,
    totalPages: totalPages(published.length),
    // The photo state the isolated database must hold, and the split every gallery case reads.
    orderedPhotoRowCount: allImageRows().length,
    publishedPhotoListingIds: idsOf(publishedRowsWithOrderedPhotos()),
    singletonOnlyRowIds: idsOf(publishedRowsWithOnlyASingleton()),
    noPictureRowIds: idsOf(publishedRowsWithNoPicture()),
    unpublishedPhotoUrls: unpublishedPhotoUrls(),
    // The contact state the isolated database must hold, and the split every contact case reads.
    contactRowCount: LIVE_CATALOG_ROWS.filter(row => row.publicPhone !== null).length,
    publishedContactRowIds: idsOf(publishedRowsWithContact()),
    publishedUsableContactRowIds: idsOf(publishedRowsWithUsableContact()),
    publishedUnusableContactRowIds: idsOf(publishedRowsWithUnusableContact()),
    publishedNoContactRowIds: idsOf(publishedRowsWithoutContact()),
    unpublishedContactRowIds: idsOf(unpublishedRowsWithContact()),
    unpublishedContactValues: unpublishedContactValues(),
  };
};

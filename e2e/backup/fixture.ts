// The synthetic catalog the verification writes into its own throwaway database.
//
// Nothing here is real data: every make, model, phone number and photo reference is invented for this
// run, and every photo path is a site-relative reference that is never requested from anywhere.
//
// What the fixture is chosen for is the shapes a listings restore has to reproduce exactly:
//   - explicit listing and photo ids that are not contiguous, so a restore cannot pass by renumbering;
//   - explicit identity sequence values above every stored id, so "the next id" proves the sequence
//     travelled instead of being recomputed from the rows;
//   - published and hidden listings that differ only in is_published;
//   - a multi-photo ordered gallery, a single photo, a listing that only keeps the older single
//     image_url reference, and a listing with no picture at all;
//   - photos written deliberately out of position order, so the stored order is what gets compared;
//   - boundary values (price 0.00, mileage 0, isNew both ways, five currencies, nullables left null);
//   - makes and locations that exist only on hidden listings, which no public facet may report.
//
// Every categorical value is one the domain itself accepts. `TransmissionType` is Automatic/Manual only,
// `FuelType` is Petrol/Diesel/Electric/Hybrid and `BodyType` is the seven body types: an invented value
// such as "CVT" is not a boundary case, it makes the API fail on its own enum parse, and a run that
// fails for that reason proves nothing about the restore.
import type { FixtureListingRow, FixturePhotoRow } from "./store.ts";

export const FIXTURE_LISTING_SEQUENCE_VALUE = 4200;
export const FIXTURE_PHOTO_SEQUENCE_VALUE = 4400;
export const EXPECTED_NEXT_LISTING_ID = FIXTURE_LISTING_SEQUENCE_VALUE + 1;
export const EXPECTED_NEXT_PHOTO_ID = FIXTURE_PHOTO_SEQUENCE_VALUE + 1;

const PHOTO_BASE = "/images/backup";

export const FIXTURE_LISTINGS: FixtureListingRow[] = [
  {
    id: 4101, make: "Backup", model: "Aurora", trimOrVariant: "Touring", year: 2021,
    price: "32100.55", currency: "USD", mileage: 41011, fuelType: "Petrol", transmission: "Automatic",
    bodyType: "Wagon", location: "Backup City", imageUrl: `${PHOTO_BASE}/aurora-1.svg`,
    publicPhone: "+1 202 555 0401", isNew: false, isPublished: true,
  },
  {
    id: 4102, make: "Backup", model: "Borealis", trimOrVariant: null, year: 2015,
    price: "12000.00", currency: "EUR", mileage: 150000, fuelType: "Diesel", transmission: "Manual",
    bodyType: null, location: null, imageUrl: null,
    publicPhone: null, isNew: false, isPublished: true,
  },
  {
    id: 4104, make: "Corvus", model: "Camarilla", trimOrVariant: "GT", year: 2019,
    price: "26000.10", currency: "GBP", mileage: 60000, fuelType: "Petrol", transmission: "Automatic",
    bodyType: "Sedan", location: "Phantom Bay", imageUrl: `${PHOTO_BASE}/camarilla-legacy.svg`,
    publicPhone: null, isNew: false, isPublished: true,
  },
  {
    id: 4106, make: "Vaultline", model: "Meridian", trimOrVariant: null, year: 2024,
    price: "999999.99", currency: "UAH", mileage: 0, fuelType: "Hybrid", transmission: "Automatic",
    bodyType: "Van", location: "Kyiv, Ukraine", imageUrl: null,
    publicPhone: "+1 202 555 0406", isNew: true, isPublished: true,
  },
  {
    id: 4109, make: "Anchor", model: "Drift", trimOrVariant: "EX", year: 2001,
    price: "0.00", currency: "HUF", mileage: 0, fuelType: null, transmission: null,
    bodyType: null, location: null, imageUrl: null,
    publicPhone: "+1 202 555 0409", isNew: false, isPublished: true,
  },
  {
    id: 4103, make: "Hiddenmake", model: "Solvent", trimOrVariant: "SE", year: 2020,
    price: "45000.00", currency: "USD", mileage: 20000, fuelType: "Petrol", transmission: "Manual",
    bodyType: "Coupe", location: "Vault Yard", imageUrl: null,
    publicPhone: "+1 202 555 0403", isNew: false, isPublished: false,
  },
  {
    id: 4105, make: "Hiddenmake", model: "Drifter", trimOrVariant: null, year: 2018,
    price: "15000.00", currency: "USD", mileage: 90000, fuelType: "Diesel", transmission: "Automatic",
    bodyType: "Hatchback", location: "Vault Yard South", imageUrl: `${PHOTO_BASE}/private-drifter-legacy.svg`,
    publicPhone: "+1 202 555 0405", isNew: false, isPublished: false,
  },
  {
    id: 4107, make: "Vellum", model: "Ortho", trimOrVariant: "LX", year: 2022,
    price: "33000.00", currency: "EUR", mileage: 30000, fuelType: "Petrol", transmission: "Automatic",
    bodyType: "Wagon", location: "Vault Yard", imageUrl: null,
    publicPhone: "+1 202 555 0407", isNew: true, isPublished: false,
  },
];

// Explicit photo ids, and deliberately not in position order: 3,1,2 then 2,1 then 1 then 2,1 then
// 3,1,2. The identity sequence is therefore untouched by the insert.
export const FIXTURE_PHOTOS: FixturePhotoRow[] = [
  { id: 4301, listingId: 4101, position: 3, url: `${PHOTO_BASE}/aurora-3.svg` },
  { id: 4302, listingId: 4101, position: 1, url: `${PHOTO_BASE}/aurora-1.svg` },
  { id: 4303, listingId: 4101, position: 2, url: `${PHOTO_BASE}/aurora-2.svg` },
  { id: 4304, listingId: 4106, position: 2, url: `${PHOTO_BASE}/meridian-2.svg` },
  { id: 4305, listingId: 4106, position: 1, url: `${PHOTO_BASE}/meridian-1.svg` },
  { id: 4306, listingId: 4109, position: 1, url: `${PHOTO_BASE}/drift-1.svg` },
  { id: 4307, listingId: 4103, position: 2, url: `${PHOTO_BASE}/private-solvent-2.svg` },
  { id: 4308, listingId: 4103, position: 1, url: `${PHOTO_BASE}/private-solvent-1.svg` },
  { id: 4309, listingId: 4107, position: 3, url: `${PHOTO_BASE}/private-ortho-3.svg` },
  { id: 4310, listingId: 4107, position: 1, url: `${PHOTO_BASE}/private-ortho-1.svg` },
  { id: 4311, listingId: 4107, position: 2, url: `${PHOTO_BASE}/private-ortho-2.svg` },
];

// A photo the id probe inserts and removes again: position 90 is free on every fixture listing.
export const PROBE_PHOTO_POSITION = 90;
export const PROBE_PHOTO_URL = "/images/backup/probe.svg";

export const fixtureIds = (): number[] => FIXTURE_LISTINGS.map(row => row.id).sort((left, right) => left - right);
export const fixturePhotoIds = (): number[] => FIXTURE_PHOTOS.map(row => row.id).sort((left, right) => left - right);

export const publishedFixtureIds = (): number[] =>
  FIXTURE_LISTINGS.filter(row => row.isPublished).map(row => row.id).sort((left, right) => left - right);

export const hiddenFixtureIds = (): number[] =>
  FIXTURE_LISTINGS.filter(row => !row.isPublished).map(row => row.id).sort((left, right) => left - right);

export const fixtureListing = (id: number): FixtureListingRow => {
  const row = FIXTURE_LISTINGS.find(candidate => candidate.id === id);
  if (row === undefined) {
    throw new Error(`Fixture listing ${id} does not exist.`);
  }

  return row;
};

// The order the store must hold: position first, whatever order the rows were inserted in.
export const orderedPhotosOf = (listingId: number): Array<{ id: number; position: number; url: string }> =>
  FIXTURE_PHOTOS
    .filter(photo => photo.listingId === listingId)
    .sort((left, right) => left.position - right.position)
    .map(photo => ({ id: photo.id, position: photo.position, url: photo.url }));

const publishedWithPhotoCount = (count: (photos: number) => boolean): FixtureListingRow[] =>
  publishedFixtureIds().map(id => fixtureListing(id)).filter(row => count(orderedPhotosOf(row.id).length));

export const publishedFixtureWithOrderedPhotos = (): FixtureListingRow[] => publishedWithPhotoCount(count => count > 1);
export const publishedFixtureWithASingletonPhoto = (): FixtureListingRow[] => publishedWithPhotoCount(count => count === 1);
export const publishedFixtureWithOnlyALegacyReference = (): FixtureListingRow[] =>
  publishedWithPhotoCount(count => count === 0).filter(row => row.imageUrl !== null);
export const publishedFixtureWithNoPicture = (): FixtureListingRow[] =>
  publishedWithPhotoCount(count => count === 0).filter(row => row.imageUrl === null);

export const publishedProbeListingId = (): number => publishedFixtureIds()[0];

// Values that exist only on hidden listings. A facet or a card that reports one of them leaked an
// unpublished row.
export const hiddenOnlyMakes = (): string[] => {
  const published = new Set(publishedFixtureIds().map(id => fixtureListing(id).make.toLowerCase()));
  return [...new Set(hiddenFixtureIds().map(id => fixtureListing(id).make.toLowerCase()))]
    .filter(make => !published.has(make))
    .sort();
};

export const hiddenOnlyLocations = (): string[] => {
  const published = new Set(publishedFixtureIds().map(id => fixtureListing(id).location?.toLowerCase()).filter((v): v is string => v !== undefined));
  return [...new Set(hiddenFixtureIds().map(id => fixtureListing(id).location?.toLowerCase()).filter((v): v is string => v !== undefined))]
    .filter(location => !published.has(location))
    .sort();
};

export const hiddenPhotoReferences = (): string[] => {
  const references = new Set<string>();
  for (const id of hiddenFixtureIds()) {
    const row = fixtureListing(id);
    for (const photo of orderedPhotosOf(id)) {
      references.add(photo.url);
    }

    if (row.imageUrl !== null) {
      references.add(row.imageUrl);
    }
  }

  return [...references].sort();
};

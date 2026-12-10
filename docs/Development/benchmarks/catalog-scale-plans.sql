\set ON_ERROR_STOP on

SHOW server_version;

BEGIN READ ONLY;

\echo published-all.count
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*)::int
FROM vehicle_listings AS v
WHERE v.is_published;

\echo composed-page.count
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*)::int
FROM vehicle_listings AS v
WHERE v.is_published AND v.make ILIKE 'BMW' ESCAPE '\' AND v.model ILIKE 'X3' ESCAPE '\' AND v.mileage >= 5000 AND v.mileage <= 40000 AND v.year >= 2010 AND v.year <= 2022 AND btrim(v.original_currency_code, E' \t\n\r') ILIKE 'USD' ESCAPE '\' AND v.price >= 6000.00 AND v.price <= 26000.00;

\echo options-makes
EXPLAIN (ANALYZE, BUFFERS)
SELECT v0.make
FROM (
    SELECT DISTINCT v.make
    FROM vehicle_listings AS v
    WHERE v.is_published
) AS v0
ORDER BY v0.make;

\echo options-models
EXPLAIN (ANALYZE, BUFFERS)
SELECT v0.model
FROM (
    SELECT DISTINCT v.model
    FROM vehicle_listings AS v
    WHERE v.is_published AND v.make ILIKE 'BMW' ESCAPE '\'
) AS v0
ORDER BY v0.model;

\echo options-locations
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.location
FROM vehicle_listings AS v
WHERE v.is_published AND v.location IS NOT NULL
ORDER BY v.id;

\echo options-currencies
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.original_currency_code
FROM vehicle_listings AS v
WHERE v.is_published
ORDER BY v.id;

\echo published-all: route shape
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.id AS "Id", v.make AS "Make", v.model AS "Model", v.trim_or_variant AS "TrimOrVariant", v.year AS "Year", v.price AS "Price", v.original_currency_code AS "OriginalCurrencyCode", v.mileage AS "Mileage", v.fuel_type AS "FuelType", v.transmission AS "Transmission", v.body_type AS "BodyType", v.location AS "Location", v.image_url AS "ImageUrl", (
    SELECT l.url
    FROM listing_images AS l
    WHERE l.listing_id = v.id
    ORDER BY l.position, l.id
    LIMIT 1) AS "CoverUrl", v.is_new AS "IsNew"
FROM vehicle_listings AS v
WHERE v.is_published
ORDER BY v.id
LIMIT 8 OFFSET 0;

\echo published-all: closed key window
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.id AS "Id", v.make AS "Make", v.model AS "Model", v.trim_or_variant AS "TrimOrVariant", v.year AS "Year", v.price AS "Price", v.original_currency_code AS "OriginalCurrencyCode", v.mileage AS "Mileage", v.fuel_type AS "FuelType", v.transmission AS "Transmission", v.body_type AS "BodyType", v.location AS "Location", v.image_url AS "ImageUrl", (
    SELECT l.url
    FROM listing_images AS l
    WHERE l.listing_id = v.id
    ORDER BY l.position, l.id
    LIMIT 1) AS "CoverUrl", v.is_new AS "IsNew"
FROM vehicle_listings AS v
WHERE v.is_published AND v.id IN (
    SELECT v0.id
    FROM vehicle_listings AS v0
    WHERE v0.is_published
    ORDER BY v0.id
    LIMIT 8 OFFSET 0
)
ORDER BY v.id;

\echo composed-page: route shape
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.id AS "Id", v.make AS "Make", v.model AS "Model", v.trim_or_variant AS "TrimOrVariant", v.year AS "Year", v.price AS "Price", v.original_currency_code AS "OriginalCurrencyCode", v.mileage AS "Mileage", v.fuel_type AS "FuelType", v.transmission AS "Transmission", v.body_type AS "BodyType", v.location AS "Location", v.image_url AS "ImageUrl", (
    SELECT l.url
    FROM listing_images AS l
    WHERE l.listing_id = v.id
    ORDER BY l.position, l.id
    LIMIT 1) AS "CoverUrl", v.is_new AS "IsNew"
FROM vehicle_listings AS v
WHERE v.is_published AND v.make ILIKE 'BMW' ESCAPE '\' AND v.model ILIKE 'X3' ESCAPE '\' AND v.mileage >= 5000 AND v.mileage <= 40000 AND v.year >= 2010 AND v.year <= 2022 AND btrim(v.original_currency_code, E' \t\n\r') ILIKE 'USD' ESCAPE '\' AND v.price >= 6000.00 AND v.price <= 26000.00
ORDER BY v.mileage, v.id
LIMIT 8 OFFSET 16;

\echo composed-page: closed key window
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.id AS "Id", v.make AS "Make", v.model AS "Model", v.trim_or_variant AS "TrimOrVariant", v.year AS "Year", v.price AS "Price", v.original_currency_code AS "OriginalCurrencyCode", v.mileage AS "Mileage", v.fuel_type AS "FuelType", v.transmission AS "Transmission", v.body_type AS "BodyType", v.location AS "Location", v.image_url AS "ImageUrl", (
    SELECT l.url
    FROM listing_images AS l
    WHERE l.listing_id = v.id
    ORDER BY l.position, l.id
    LIMIT 1) AS "CoverUrl", v.is_new AS "IsNew"
FROM vehicle_listings AS v
WHERE v.is_published AND v.make ILIKE 'BMW' ESCAPE '\' AND v.model ILIKE 'X3' ESCAPE '\' AND v.mileage >= 5000 AND v.mileage <= 40000 AND v.year >= 2010 AND v.year <= 2022 AND btrim(v.original_currency_code, E' \t\n\r') ILIKE 'USD' ESCAPE '\' AND v.price >= 6000.00 AND v.price <= 26000.00 AND v.id IN (
    SELECT v0.id
    FROM vehicle_listings AS v0
    WHERE v0.is_published AND v0.make ILIKE 'BMW' ESCAPE '\' AND v0.model ILIKE 'X3' ESCAPE '\' AND v0.mileage >= 5000 AND v0.mileage <= 40000 AND v0.year >= 2010 AND v0.year <= 2022 AND btrim(v0.original_currency_code, E' \t\n\r') ILIKE 'USD' ESCAPE '\' AND v0.price >= 6000.00 AND v0.price <= 26000.00
    ORDER BY v0.mileage, v0.id
    LIMIT 8 OFFSET 16
)
ORDER BY v.mileage, v.id;

\echo published-deep-page: route shape
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.id AS "Id", v.make AS "Make", v.model AS "Model", v.trim_or_variant AS "TrimOrVariant", v.year AS "Year", v.price AS "Price", v.original_currency_code AS "OriginalCurrencyCode", v.mileage AS "Mileage", v.fuel_type AS "FuelType", v.transmission AS "Transmission", v.body_type AS "BodyType", v.location AS "Location", v.image_url AS "ImageUrl", (
    SELECT l.url
    FROM listing_images AS l
    WHERE l.listing_id = v.id
    ORDER BY l.position, l.id
    LIMIT 1) AS "CoverUrl", v.is_new AS "IsNew"
FROM vehicle_listings AS v
WHERE v.is_published
ORDER BY v.id
LIMIT 8 OFFSET 9992;

\echo published-deep-page: closed key window
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.id AS "Id", v.make AS "Make", v.model AS "Model", v.trim_or_variant AS "TrimOrVariant", v.year AS "Year", v.price AS "Price", v.original_currency_code AS "OriginalCurrencyCode", v.mileage AS "Mileage", v.fuel_type AS "FuelType", v.transmission AS "Transmission", v.body_type AS "BodyType", v.location AS "Location", v.image_url AS "ImageUrl", (
    SELECT l.url
    FROM listing_images AS l
    WHERE l.listing_id = v.id
    ORDER BY l.position, l.id
    LIMIT 1) AS "CoverUrl", v.is_new AS "IsNew"
FROM vehicle_listings AS v
WHERE v.is_published AND v.id IN (
    SELECT v0.id
    FROM vehicle_listings AS v0
    WHERE v0.is_published
    ORDER BY v0.id
    LIMIT 8 OFFSET 9992
)
ORDER BY v.id;

\echo year-sort-page: route shape
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.id AS "Id", v.make AS "Make", v.model AS "Model", v.trim_or_variant AS "TrimOrVariant", v.year AS "Year", v.price AS "Price", v.original_currency_code AS "OriginalCurrencyCode", v.mileage AS "Mileage", v.fuel_type AS "FuelType", v.transmission AS "Transmission", v.body_type AS "BodyType", v.location AS "Location", v.image_url AS "ImageUrl", (
    SELECT l.url
    FROM listing_images AS l
    WHERE l.listing_id = v.id
    ORDER BY l.position, l.id
    LIMIT 1) AS "CoverUrl", v.is_new AS "IsNew"
FROM vehicle_listings AS v
WHERE v.is_published
ORDER BY v.year DESC, v.id
LIMIT 24 OFFSET 7176;

\echo year-sort-page: closed key window
EXPLAIN (ANALYZE, BUFFERS)
SELECT v.id AS "Id", v.make AS "Make", v.model AS "Model", v.trim_or_variant AS "TrimOrVariant", v.year AS "Year", v.price AS "Price", v.original_currency_code AS "OriginalCurrencyCode", v.mileage AS "Mileage", v.fuel_type AS "FuelType", v.transmission AS "Transmission", v.body_type AS "BodyType", v.location AS "Location", v.image_url AS "ImageUrl", (
    SELECT l.url
    FROM listing_images AS l
    WHERE l.listing_id = v.id
    ORDER BY l.position, l.id
    LIMIT 1) AS "CoverUrl", v.is_new AS "IsNew"
FROM vehicle_listings AS v
WHERE v.is_published AND v.id IN (
    SELECT v0.id
    FROM vehicle_listings AS v0
    WHERE v0.is_published
    ORDER BY v0.year DESC, v0.id
    LIMIT 24 OFFSET 7176
)
ORDER BY v.year DESC, v.id;

COMMIT;

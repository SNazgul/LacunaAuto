\set ON_ERROR_STOP on
BEGIN;

DO $fixture$
BEGIN
    IF current_database() !~ '^lacuna_catalog_bench_' THEN
        RAISE EXCEPTION 'Use a disposable lacuna_catalog_bench_* database';
    END IF;
    IF EXISTS (SELECT 1 FROM vehicle_listings) THEN
        RAISE EXCEPTION 'The benchmark requires an empty catalog';
    END IF;
END
$fixture$;

WITH makes (slot, make, models) AS (
    VALUES
        (0, 'Audi', ARRAY['A3', 'A4', 'Q3', 'Q5']),
        (1, 'BMW', ARRAY['F10', 'G30', 'M3', 'X3']),
        (2, 'Chevrolet', ARRAY['Cruze', 'Equinox', 'Spark', 'Tracker']),
        (3, 'Ford', ARRAY['Focus', 'Fusion', 'Kuga', 'Mondeo']),
        (4, 'Honda', ARRAY['Accord', 'City', 'Civic', 'Jazz']),
        (5, 'Hyundai', ARRAY['Ioniq', 'Santa', 'Solaris', 'Tucson']),
        (6, 'Mercedes-Benz', ARRAY['C180', 'E220', 'GLA', 'Vito']),
        (7, 'Nissan', ARRAY['Almera', 'Juke', 'Micra', 'Qashqai']),
        (8, 'Peugeot', ARRAY['208', '308', '508', 'Partner']),
        (9, 'Renault', ARRAY['Clio', 'Megane', 'Symbol', 'Trafic']),
        (10, 'Skoda', ARRAY['Fabia', 'Kodiaq', 'Octavia', 'Superb']),
        (11, 'Toyota', ARRAY['Camry', 'Corolla', 'Highlander', 'Yaris'])
)
INSERT INTO vehicle_listings
    (id, make, model, trim_or_variant, year, price, original_currency_code, mileage,
     fuel_type, transmission, body_type, location, image_url, is_new, is_published)
SELECT
    id, make, models[1 + (id / 12) % 4],
    CASE WHEN id % 29 < 25 THEN
        (ARRAY['Comfort', 'Luxury', 'Sport', 'Touring', 'GT', 'Style', 'Urban'])[1 + (id % 29) % 7]
    END,
    2008 + id % 17, 3900.00 + id % 211 * 125.50,
    CASE
        WHEN id % 1000 = 0 THEN 'PLN'
        WHEN id % 1300 = 0 THEN 'usd'
        ELSE (ARRAY['USD', 'EUR', 'GBP', 'USD', 'EUR'])[1 + id % 5]
    END,
    id % 97 * 500,
    (ARRAY['Petrol', 'Petrol', 'Diesel', 'Diesel', 'Electric', 'Hybrid', NULL])[1 + id % 7],
    CASE WHEN id % 11 <= 5 THEN 'Automatic' ELSE 'Manual' END,
    CASE WHEN id % 19 < 16 THEN
        (ARRAY['Sedan', 'Hatchback', 'Wagon', 'SUV', 'Coupe', 'Van', 'Pickup'])[1 + (id % 19) % 7]
    END,
    CASE
        WHEN id % 173 = 0 THEN NULL
        WHEN id % 181 = 0 THEN '   '
        WHEN id % 191 = 0 THEN 'KYIV '
        ELSE (ARRAY['Kyiv', 'Lviv', 'Odesa', 'Kharkiv', 'Dnipro', 'Vinnytsia', 'Zaporizhzhia',
            'Poltava', 'Cherkasy', 'Zhytomyr', 'Sumy', 'Kherson', 'Rivne', 'Ternopil',
            'Ivano-Frankivsk', 'Uzhhorod', 'Chernihiv', 'Mykolaiv', 'Kropyvnytskyi', 'Lutsk'])[1 + (id / 13) % 20]
    END,
    CASE WHEN id % 25 = 0 AND id % 10 <> 0 THEN '/images/vehicles/legacy-' || id || '.jpg' END,
    id % 23 = 0, id % 11 <> 0
FROM generate_series(1, 11000) AS listing(id)
JOIN makes ON makes.slot = listing.id % 12
ORDER BY id;

INSERT INTO listing_images (listing_id, position, url)
SELECT listing_id, position, '/images/vehicles/' || listing_id || '-' || position || '.jpg'
FROM generate_series(10, 11000, 10) AS listing(listing_id)
CROSS JOIN generate_series(1, 2) AS photo(position)
ORDER BY listing_id, CASE WHEN listing_id % 100 = 0 THEN -position ELSE position END;

ALTER TABLE vehicle_listings ALTER COLUMN id RESTART WITH 11001;
ANALYZE vehicle_listings;
ANALYZE listing_images;
COMMIT;

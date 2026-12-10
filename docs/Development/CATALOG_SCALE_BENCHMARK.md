# Published catalog scale benchmark

The paged catalog first selects the IDs in the filtered, sorted page, then projects those cards and resolves their covers. Both parts run in one PostgreSQL statement. The outer query reapplies the same sort, including the ascending ID tie-breaker. The count remains a separate statement. Cover selection still uses the first ordered photo, the legacy reference, or null.

## Reproduce

Use PostgreSQL 17 and a fresh disposable database named with the prefix `lacuna_catalog_bench_`. Apply the tracked EF migrations from the repository root, then load the fixture. The script refuses a database outside that naming convention and a catalog with existing rows.

```sh
dotnet ef database update --project src/LacunaAuto.Data --startup-project src/LacunaAuto.Api --connection "$EF_CONNECTION"
psql -X --dbname "$PG_CONNECTION" -f docs/Development/benchmarks/catalog-scale-fixture.sql
psql -X --dbname "$PG_CONNECTION" -f docs/Development/benchmarks/catalog-scale-plans.sql
```

Supply an Npgsql connection string in `EF_CONNECTION` and a libpq connection string in `PG_CONNECTION` for the same database. The fixture contains 10,000 published, 1,000 unpublished, and 2,200 ordered photo rows. It includes tied year, mileage, and price values, out-of-order photo inserts, unpublished controls, and blank or mixed-case option values. The seed runs `ANALYZE` after insertion. A fresh replay matched the original fixture row for row for listings and photos.

The [plan script](benchmarks/catalog-scale-plans.sql) runs `EXPLAIN (ANALYZE, BUFFERS)` on the measured query forms with their bound values substituted. It includes both page shapes, public and combined counts, and all four option queries. Run it repeatedly in the same environment after warming the cache. Read `loops` at the cover lookup, statement-level shared buffer hits, and `Execution Time`. The raw plan timings exclude HTTP. The repeated client timings below include query execution and row consumption.

To compare the route itself, run the API in Production with the fixture connection set through `ConnectionStrings__LacunaAuto` and set `Serilog__MinimumLevel__Override__Microsoft.EntityFrameworkCore.Database.Command=Information`. Production startup avoids writing the Development seed into the fixture. Send the following requests to the local API and inspect the logged count, page and option statements.

- Baseline shape at commit `cee13cc6eb7764d9fef456a8aca3d911ff09264e` and new shape on the same database.
- `/api/listings/page?page=1250&pageSize=8` and `/api/listings/page?sort=year-desc&page=300&pageSize=24`.
- `/api/listings/page?make=BMW&model=X3&yearFrom=2010&yearTo=2022&mileageFrom=5000&mileageTo=40000&currency=USD&priceFrom=6000&priceTo=26000&sort=mileage-asc&page=3&pageSize=8`. The filtered count is 39 and page 3 contains ordered IDs 4885, 133, 9445, 8485, 3733, 8293, 3445 and 3253.
- `/api/listings/makes`, `/api/listings/models?make=BMW`, `/api/listings/locations` and `/api/listings/currencies`.

## Observed results

PostgreSQL 17.11, same fixture and default planner settings. Each page median is from five repeat executions of the statement. Shared hit counts and lookup loops are from one representative `EXPLAIN`. The fresh fixture replay reproduced the lookup counts.

| Page | Cover lookups before → after | Shared hits before → after | Client median before → after |
| --- | ---: | ---: | ---: |
| Default order, page 1250 of size 8 | 10,000 → 8 | 21,196 → 70 | 15.05 → 2.21 ms |
| Year descending, page 300 of size 24 | 7,200 → 24 | 15,280 → 281 | 12.84 → 4.78 ms |
| Combined BMW/X3 filter, page 3 of size 8 | 24 → 8 | 207 → 199 | 4.66 → 4.86 ms |
| Default order, page 1 of size 8 | 8 → 8 | 19 → 43 | 1.19 → 1.31 ms |

The baseline cover lookup ran for rows discarded by the offset. The ID subquery removed those lookups on deep pages. The shallow and selective requests already did little cover work and measured slightly slower. A trial covering index still performed 10,000 cover lookups on the deep default page, so the change uses the query alone.

The count and facet reads use their existing queries. Baseline medians below are from seven repeated executions. Output rows describe the SQL statement before application-level option deduplication.

| Query | Rows returned by SQL | Client median |
| --- | ---: | ---: |
| All published count | 1 (10,000 listings) | 2.66 ms |
| Combined count | 1 (39 listings) | 4.36 ms |
| Make options | 12 | 3.18 ms |
| BMW model options | 4 | 4.29 ms |
| Location options | 9,942 | 3.86 ms |
| Currency options | 10,000 | 3.62 ms |

Against the replayed scale fixture, the API passed 338 response assertions for counts, ordered pages, published-only results, cover fallbacks and options. The separately isolated live Playwright suite verified the shipped request through Web, API and PostgreSQL, including later windows, exact totals and IDs, ordering across a split tie group, covers, facets and rendered cards at 390 and 1440 px. The regression asserts results without a timing threshold.

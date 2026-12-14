# LacunaAuto Current Work

## Current Goal

Continue milestone 2 browsing with shareable Listings state for published listings.

## Now

- [x] Integrate make/model, model-year range, mileage range, fuel type, transmission, sorting, and pagination through the UI, Web proxy, API, and published-only query.
- [x] Integrate the optional full-text location selector and filter through the UI, Web proxy, API, and published-only query.
- [x] Verify combined filtering before count and paging, validation responses, localization, browser behavior, and 390/1440 px layouts.
- [x] Verify removable applied-filter chips and the localized clear-filters action on `/listings` in the browser at 390 and 1440 px.
- [x] Integrate explicit keyword search through the published-only API query, Web proxy, browser client, and `/listings` UI; verify literal matching, filter composition, localization, and responsive layout.
- [x] Present the existing Listings filters through one full-screen mobile panel and persistent desktop sidebar; verify focus, localization, applied/draft state, and 390/768/1440 px layouts.
- [x] Integrate the optional localized body type filter through the `/listings` UI, Web proxy, API, and published-only query; verify the nullable-column migration against an old-schema database, combined filtering before count and paging, EN/UK/RU localization, and 390/768/1440 px browser behavior.
- [x] Integrate a published-catalog currency selector and optional inclusive price bounds through `/listings`, Web proxy, and the published-only API query; verify source-currency comparison, combined filtering, validation, chips, EN/UK/RU localization, and populated 390/768/1440 px browser states.
- [x] Carry the applied Listings browse state in the `/listings` URL and restore the same request, selections, page, and result position from links, refresh, history, and details return; verify it at mobile and desktop widths.
- [x] Add automated live browser regressions for body type, source-currency price bounds, and composed browse-state return through Web, API, and an isolated PostgreSQL database.
- [x] Add source-currency price ordering to published Listings pages, with API validation, URL recovery, localized conditional choices, and automated live browser coverage.
- [x] Store each published listing's photos as ordered external references, expose them on details, use the first one as the card cover, and present them as an accessible localized gallery on Listing Details with fallbacks for a single photo, no photo, and a failed request.
- [x] Support keyboard navigation from Home Search and restore applied Listings filters from Home Filters in the current app session.
- [x] Limit Home to eight published cards via the existing paged catalog and link to all listings.
- [x] Verify the public browse journey with keyboard navigation, focus restoration, accessible names and roles, and dynamic result states in Chromium at 390 and 1440 px.
- [x] Correct public browsing text and control-state contrast and verify the EN/UK/RU screens, filters, and feedback states at 390 and 1440 px.

Keep the next change as a small end-to-end slice. Authentication, listing management, photo upload/storage, chat, and Hybrid work remain separate.

## Next

Continue from the verified published browsing slice. Keep prices in each listing's original currency until real conversion is implemented.

## Recently Completed

- Task 41 local PostgreSQL listings backup and restore verified on Windows on 2026-12-14.
  - Added explicitly local Docker/PostgreSQL 17-only operator commands and automated proof under [e2e/backup](../../e2e/backup/README.md). The current three-table listings schema, ordered photo references/IDs and EF migrations are backed up with native custom-format pg_dump, a SHA-256 manifest, and guarded creation of a fresh restore database. The strict schema scope excludes account tables, photo bytes, secret files and unrelated objects. An operator must quiesce the source and keep trusted archive/manifest data private.
  - The actual isolated run `20261214055835_560982` passed 26/26 stages on PostgreSQL 17.11: eight synthetic listings (published and hidden), eleven photo references, four migration rows, ten constraints, two explicit indexes, exact data and both sequences; next listing/photo IDs 4201/4401. The real API exposed only published listings and their ordered photos. Incomplete, corrupt, wrong-scope and malformed archives, non-local endpoints, pre-existing outputs and restore destinations were refused. A late-truncated archive with valid TOC and recomputed manifest failed pg_restore and its new database was rolled back and dropped. Source and existing resources remained unchanged; teardown verified removal of its databases, container, volume and transient files.
  - Windows full-solution restore/build/test passed (538/538 .NET tests; 11 existing IDE0040 warnings, no errors), backup rules 24/24 and existing fixture-safety 9/9. A separate synthetic CLI round trip verified the operator commands and existing-target refusal. The Linux worker lacked Docker; Windows supplied live evidence. This is not production disaster recovery: no production deployment, backup schedule, encryption, off-site copy, PITR, account backup or external image recovery was tested.

- Task 40 NuGet audit remediation verified on Windows on 2026-12-13.
  - A fresh solution restore with NuGet audit enabled for all dependency levels reproduced three NU1903 project warnings for Microsoft.Extensions.Validation: 10.0.14 in UI.Shared and Web.Client and 10.0.0 in Hybrid. [Microsoft advisory GHSA-rqwp-67g9-2w53 / CVE-2026-136568](https://github.com/advisories/GHSA-rqwp-67g9-2w53) identifies 10.0.16 as the first patched .NET 10 package release.
  - Centrally versioned Validation 10.0.16 and referenced it directly from UI.Shared and Hybrid. Both Web.Client paths now inherit the patched version, including browser-wasm. All four Hybrid target frameworks and their restored runtime graphs resolve 10.0.16. The required transitive Options, DependencyInjection.Abstractions and Primitives patches also resolve 10.0.16; existing central ASP.NET Core/MAUI/EF versions and audit settings are unchanged.
  - Windows full-solution restore (fresh audit cache, all dependencies, low threshold) reported zero warnings, and the transitive vulnerability listing reported no vulnerable packages across all ten projects. A full rebuild passed (19 baseline warnings to 11 remaining IDE0040 style warnings, no NU1903 or errors); all 538 .NET tests passed. The worker lacks the MAUI workload, so Windows supplied the actual all-target verification. No browser or deployed runtime validation was performed.
  - The same advisory also affects ASP.NET Core runtime packs before 10.0.16. The installed host shared ASP.NET Core runtime is 10.0.15 and was not changed; host/deployed runtime patching and redeployment remain separate from this standalone NuGet package fix.

- Task 38 public browsing contrast verified on Windows on 2026-12-13.
  - Reproduced all 76 previous axe color-contrast occurrences across the 13 original scans. They group into five color pairs and three text uses: muted text on white/soft surfaces (48), accent text on white/soft surfaces (14), and white text on accent fills (14). A separate keyboard focus check measured 2.89:1 on the soft surface. Updated the shared accent, hover, secondary and muted tokens while preserving their hierarchy; the Home search label also darkens when its hovered background deepens. No browsing functionality, layout, or disabled behavior changed.
  - The full Chromium live suite passed 110/110, with 47 accessibility cases and no retries or flaky results against the real Web proxy, API and isolated PostgreSQL (132 published listings). All 24 axe scans reported zero color-contrast violations; the original 13 scans and five added scans reported no violations of any rule. Six added Details missing/unpublished/failed-answer scans each recorded exactly the same pre-existing non-contrast finding (`page-has-heading-one` on `html`), which remains a separate issue. Axe also recorded 25 indeterminate nodes, not verified passes. No contrast exception was introduced.
  - The 363 targeted text/placeholder measurements passed (lowest 4.60:1); settled Home hover measured 15.25:1, the mobile apply hover 6.64:1, and the paging focus ring 4.71:1. All 36 horizontal-overflow checks passed; populated, selected, localized, empty and error states at 390/1440 px were visually inspected. Home empty and request failure are explicitly simulated; the Listings empty search and Details 404s use the live fixture.
  - Windows solution restore/build/test passed (538/538 .NET tests), fixture ownership checks passed 9/9, and run `live_20261213033159_r9j71w` verified cleanup of its hosts, ports, PostgreSQL container and volume. The worker's live verification was blocked by its container PID/thread limit; the independent Windows runs supplied the evidence. Existing NU1903 dependency warnings remain.

- Task 37 public browse accessibility verified on Windows on 2026-12-12.
  - Home and Listings cards are keyboard-reachable links with visible focus. Listings restores the exact card and filter/page URL after returning from Details, restores focus after selecting a make/model/location or changing chips, and provides correct filter-panel and option semantics without changing the responsive layout. The visible localized result counter retains loading and failure wording; the count and loading/empty/error regions expose accessible status semantics.
  - Chromium at 390 and 1440 px independently exercised Home, Listings and Details through the real Web proxy, API and an isolated PostgreSQL database with 132 published listings. The new 25 accessibility regressions cover keyboard activation, focus after filtering and returning, the modal panel/sidebar, pagination, gallery and delayed/failed/empty responses. Existing EN/UK/RU cases passed. Across 13 axe scans, no in-scope violations were found; the 76 pre-existing color-contrast findings remain recorded for separate consideration. This verifies DOM accessibility semantics and keyboard operation.
  - Windows solution restore/build/test passed (538/538 .NET tests); fixture ownership checks passed 9/9; the full Chromium live suite passed 88/88 with one worker, no retries or flaky cases. A separate keyboard and screenshot probe at 390 and 1440 px confirmed the focus ring, layouts and restoration. Run live_20261212034951_evwlz6 verified both hosts stopped, ports closed, database/role deleted and reconnection refused.
  - In the worker, the affected plain browser tests passed on the eight-listing Development seed; the full plain suite under two workers had timing failures in api-browsing.spec.ts, which passed 13/13 in isolation. Existing NU1903 dependency warnings remain.

- Task 36 verified published catalog paging at scale on 2026-12-10.
  - The paged API selects ordered, filtered listing IDs before resolving card covers. The page read stays one SQL statement with the existing sort and ID tie-breaker. The count and facet queries retain their existing behavior.
  - On PostgreSQL 17.11 with 10,000 published and 1,000 unpublished listings, page 1250 went from 10,000 to 8 cover lookups and a median of 15.05 to 2.21 ms on repeated SQL reads. Year-descending page 300 went from 7,200 to 24 lookups. The selective page showed no speedup. See [measurements and reproduction](CATALOG_SCALE_BENCHMARK.md).
  - Windows restore and solution build passed, with 538/538 .NET tests. The scale API verification passed 338/338, fixture ownership checks passed 9/9, and Chromium passed 63/63 live cases with retries disabled. The live suite covered the Web proxy, later pages with ties, cover fallbacks and published-only options. Run `live_20261210191023_q4n3ap` confirmed cleanup of the hosts, ports, PostgreSQL container and volume.

- Task 35 Release Web PWA installability regression verified locally on 2026-12-10.
  - `npm run test:pwa` checks the Production host from a fresh Release publish in Chromium. It verifies the manifest and decoded install icons, service-worker activation and control across reload, and Blazor startup and fingerprinted asset integrity without browser errors.
  - Windows solution restore and build passed, with 538/538 .NET tests. The Release Chromium suite passed with retries disabled and verified host, port, and publish-directory cleanup. See [Release PWA installability suite](../../e2e/README.md#release-pwa-installability-suite-pwa) for reproducible checks and manual Chrome installation steps.

- Task 34 bounded Home feed verified locally on 2026-12-09.
  - Home requests page 1 with a page size of 8. The paged route filters for publication and applies ID order and pagination in PostgreSQL. Home shows the preview count and links to the unfiltered Listings catalog in English, Ukrainian, and Russian.
  - Chromium at 390 and 1440 px verified the Home request and response, eight rendered cards in ID order, and navigation to cards on later Listings pages. The isolated fixture had 132 published listings and eight unpublished controls. The catalog guard verified every published ID across pages. The public unpaged route returned all 132 published cards and remains a potentially unbounded compatibility endpoint.
  - Solution restore and build passed. All 538 .NET tests, 9 fixture ownership checks, and 13 focused Home browser cases passed. The full Chromium live suite passed 60/60 and verified cleanup of both hosts, their ports, and the isolated PostgreSQL container and volume in run `live_20261209161237_zvs8uc`. See [Listings](../Product/Screens/ListingsPage.md).

- Task 33 Home Search and Filters verified locally on 2026-12-09.
  - Home Search is a keyboard-operable link to `/listings`. Home Filters restores the last applied Listings URL in the current app session. It opens the existing dialog below 1024 px and focuses the sidebar on desktop. Closing the mobile dialog returns focus to the Listings trigger.
  - Chromium verified EN/UK/RU, keyboard activation, focus and dismissal, history restoration, and retained and cleared filters at 390, 768, and 1440 px through Web, API, and isolated PostgreSQL. A separate probe confirmed that the first request after Home Filters re-entry kept two applied filters and the recovered results page.
  - Windows solution restore and build passed, with 532/532 tests. Fixture ownership checks passed 9/9 and the live suite passed 52/52. Run `live_20261209032347_p01mle` verified cleanup of both hosts, their ports, and its PostgreSQL container and volume. See [Listings](../Product/Screens/ListingsPage.md).

- Task 31 public contact verified locally on 2026-12-09.
  - A nullable listing-owned phone is available on anonymous published Details through the API and Web proxy. Listings without a stored phone keep their existing response shape. Catalog payloads omit the field. An unpublished listing with a stored phone returns 404.
  - Details replaces the disabled contact placeholders with one localized telephone link for a usable phone. Chromium verified EN/UK/RU, published listings with a usable, missing or malformed phone, and unpublished listings at 390 and 1440 CSS pixels through Web, API, and isolated PostgreSQL 17.
  - Windows solution restore and build passed, with 532/532 tests. Fixture ownership checks passed 9/9 and the live suite passed 34/34. Run `live_20261208230036_luhgim` verified cleanup of both hosts, their ports, and its PostgreSQL container and volume. See [Listing Details](../Product/Screens/ListingDetailsPage.md).

- Task 30 accepted Roadmap milestone 2 on 2026-12-08 at baseline `9dccfba0afd45b5289dce6845a768b218926f082`.
  - A fresh, isolated PostgreSQL 17 database applied EF Core migrations and the Development seed. The catalog guard confirmed 24 published and two unpublished listings, with 17 ordered photo rows. The direct public API and Web proxy returned the same published IDs. Each unpublished details request returned 404 through both paths.
  - Chromium exercised Home, Listings, and Listing Details at 390 and 1440 px against the real hosts. Home rendered all 24 published rows and opened the separately inserted Renault Megane fixture (ID 9016). The combined make/model, year, mileage, fuel, and transmission filter selected that row. A reversed year range returned 400 ProblemDetails with a trace ID. The live catalog cases exercised composed filtering, pagination, sorting, source-currency price, and history/details return. Gallery cases checked photo order, cover parity, keyboard selection, unpublished visibility, and fallbacks at 390, 768, and 1440 px.
  - Windows solution restore and build passed, with 532/532 tests. Fixture ownership checks passed 9/9. Chromium passed 24/24 in the committed live suite and 25/25 when the independent acceptance probe was included. Run `live_20261208183458_qkmrkq` verified that teardown removed its container and volume and closed the dedicated PostgreSQL, Web, and API ports.

- Task 28 published listing gallery verified locally on 2026-12-08.
  - Development fixtures cover ordered photos, a single photo, and no photo. The published details API exposes ordered references; catalog cards use the first photo or the legacy singleton. Unpublished listings remain unavailable.
  - PostgreSQL 17 upgrade and rollback preserved all seven probe values in the old nullable column. Upgrade copied the three compatible references to position 1 and left null, blank, and older relative values in place.
  - Windows solution restore and build passed, with 532/532 tests. Fixture ownership checks passed 9/9. Chromium through Web, API, and isolated PostgreSQL passed 24/24 and verified cleanup. The browser exercised keyboard selection and focus, cover parity, missing and failed photos, publication visibility, and 390/768/1440 px layouts. A separate Chromium pass confirmed the selected-photo label in EN/UK/RU. See [Listing Details](../Product/Screens/ListingDetailsPage.md).

- Task 27 source-currency price ordering verified locally on 2026-12-07 on `codex/task27-price-sort`.
  - `GET /api/listings/page` accepts `price-asc` and `price-desc` only with a nonblank source `currency`, filters published listings before count/order/page, sorts persisted amounts within that currency, and breaks equal-price ties by ID ascending. A price sort without currency returns 400 ProblemDetails. Web proxy and browser client preserve the paged contract; Home and Details are unchanged.
  - `/listings` offers EN/UK/RU price choices only with an applied currency. Removing currency by selector, chip, or `Clear filters` resets a price sort to default while keeping unrelated filters; direct links without currency drop the invalid sort and keep valid state. Price display remains in each listing's original currency.
  - On Windows, `dotnet restore LacunaAuto.sln`, `dotnet build LacunaAuto.sln --no-restore`, and `dotnet test LacunaAuto.sln --no-restore` passed (**502/502**). The isolated PostgreSQL live Web → API browser suite passed **14/14**, including new price directions, ties, page slices, and currency removal, with verified container/volume/port cleanup. The five new mocked price-ordering browser cases passed **5/5** without retries after correcting their expectations. Selected EN/UK/RU states at 390, 768, and 1440 px passed control-bound and overflow assertions; representative screenshots were inspected.
  - A full ordinary Listings browser run against a Web-only host had **70 passes and 6 failures**: three new test-expectation defects were corrected and the affected five-case group then passed; the other three unmocked seed/API cases could not pass without an API host. The separate live suite covered the real Web/API/PostgreSQL path. PR CI and Qwen UI Review remain to be verified before merge.
- Task 26 live catalog browser regressions verified locally on 2026-12-07 on `codex/task26-live-catalog`.
  - `e2e/live/` starts its own Web host and API against a run-unique PostgreSQL 17 database. The fixture has 24 published and 2 unpublished listings, with boundary prices in USD/EUR and enough composed matches for page 2. Setup verifies the exact published rows and make/location/currency facets through the Web proxy before the browser cases run. The nine Playwright cases exercise body type choices, inclusive price bounds in the selected source currency, direct links, refresh, Back/Forward, details return to page 2, published-only counts/pages/facets, and unpublished details 404 at 390 and 1440 px. Existing mocked error scenarios remain in the separate `npm test` suite.
  - Reproducible local path: from `e2e/`, run `npm ci`, then `npm run test:fixture-safety` and `npm run test:live`. On this Windows host, two full container-mode `npm run test:live` runs passed **9/9** each with `retries: 0`, using distinct temporary databases; a third full run passed **9/9** in endpoint mode against a separate PostgreSQL admin container using `LIVE_E2E_PG_ADMIN_HOST=127.0.0.1`, `LIVE_E2E_PG_ADMIN_PORT=15432`, `LIVE_E2E_PG_ADMIN_USER=postgres`, `LIVE_E2E_PG_ADMIN_PASSWORD=root`, and `LIVE_E2E_PG_ADMIN_DATABASE=postgres`. `npm run test:fixture-safety` passed **9/9**. Container-mode cleanup proofs confirmed removal of each run's container and volume and closure of port 5433; endpoint-mode proof confirmed removal of its database and role and refusal of a fresh connection. The admin probe container was also stopped and removed.
  - The `live-e2e` job in `.github/workflows/qwen-ui-review.yml` checks out the exact PR head, runs the fixture-safety and live suites against a run-unique database/role on the bootstrapped Windows PostgreSQL service, and uploads the Playwright report and cleanup proof even on failure. The existing Qwen UI Review job retains its mocked regression suite and review artifact; the new live job is a required input to the published result. PR CI remains to be verified after opening the PR.
  - On this Windows host with .NET SDK `10.0.402`, `dotnet restore LacunaAuto.sln` and `dotnet build LacunaAuto.sln` passed, and `dotnet test LacunaAuto.sln` passed **452/452**. No product code, product scope, or roadmap was changed.
- Task 25 Listings return state verified on 2026-12-06 on `codex/25-listings-return-state`.
  - `/listings` writes only applied make/model/location, keyword, year/mileage/fuel/transmission/body type, source-currency price, sort, and page to a canonical URL. Draft text stays local and sends no listings request. A direct link, refresh, Back/Forward, and the details return path restore the applied request and controls. The first applied change preserves the plain `/listings` history entry; an invalid page still recovers once to the last available page and replaces that URL.
  - Opening a card remembers the listings URL and card position for the details return control. The returned page scrolls the card into view when it is still present. A direct details visit without remembered browse state returns to `/listings`.
  - `ListingsAppliedQuery` and component tests cover URL parsing and canonical writing, malformed links, draft isolation, history, pagination recovery, and details return. Windows Release UI.Shared tests passed **252/252**; API tests passed **200/200**.
  - The full Listings Playwright spec passed **72/72** against the running Web and API on a separate temporary PostgreSQL 17 database. New direct-link, refresh, Back/Forward, details-return, combined body/currency/price, and page >1 scenarios ran at **390 and 1440 px**. Existing EN/UK/RU, focus, keyboard, mobile panel, validation, and error scenarios also passed. Populated 390 and 1440 px screenshots were inspected without horizontal overflow.
  - A live Web → API → PostgreSQL request with `bodyType=SUV&currency=USD&priceFrom=35000&sort=mileage-asc&page=2` returned 12 matching published listings across 2 pages and 4 items on page 2. Browser direct link, refresh, and details return restored that state and the opened card at both widths. The temporary database was isolated from the existing PostgreSQL service and stopped after verification.
  - Full-solution restore, build, and test still stop at the existing `NETSDK1147` missing `maui-android` workload in the Hybrid and Frontend projects. No product-scope or roadmap change was made.
- Task 24 source-currency price filtering verified on 2026-12-05 on `codex/24-source-currency-price`.
  - `GET /api/listings/currencies` returns sorted, case-insensitively distinct uppercase codes from published listings only, independently of page filters. `GET /api/listings/page` accepts a currency alone or optional inclusive `priceFrom`/`priceTo` within it, composes every predicate before count and paging, and compares no amount across currencies. Bounds without currency and invalid ranges return 400 ProblemDetails with `traceId`. The Web proxy forwards valid and invalid page parameters and preserves API 400 responses; Home and Details are unchanged.
  - `/listings` uses the existing desktop sidebar and mobile panel for the currency selector and price range. Price drafts apply on blur or Enter, and mobile `Show results` validates year, mileage, and price together. Invalid drafts preserve the applied results. Currency and each price bound have individual removable chips; clearing currency also clears its bounds. EN/UK/RU controls and errors were checked in populated states at 390, 768, and 1440 px, and representative screenshots were inspected without horizontal overflow.
  - API tests passed **200/200** and UI.Shared client/proxy tests **186/186**. The full Listings Playwright spec completed **65/65** with one initial browser startup timeout that passed on retry; the seven focused price/currency cases passed **7/7** without retries. A disposable PostgreSQL 17 database on a separate port, reached through the running Web proxy and API, verified mixed USD/EUR amounts, published-only currency options, inclusive bounds, count/page, combined make filtering, and 400 validation. The two probe rows were removed after the live check.
  - API and Release Web builds passed. Full-solution restore, build, and test still stop at the existing `NETSDK1147` missing `maui-android` workload in the Hybrid and Frontend projects. No product-scope or roadmap change was made.

- Task 23 body type filter verified on 2026-12-05 on `codex/23-body-type-filter`.
  - Added an optional `BodyType` enum and nullable `vehicle_listings.body_type` column. The Development seed assigns realistic body types across sedan, SUV, and coupe listings. A disposable PostgreSQL 17 database was returned to the old schema with a published legacy row, then the API applied the new migration: the row remained published with a null body type, appeared without the body filter, and was excluded by a selected body type.
  - `GET /api/listings/page` accepts a case-insensitive body type name; blank is unset, while unsupported and numeric values return the existing `400` listings-filter ProblemDetails with `traceId`. Published-only filtering composes with the existing predicates before count, sort, and paging. The Web proxy and browser client forward the parameter on the paged route only.
  - `/listings` offers seven EN/UK/RU body type choices in the existing desktop sidebar and mobile panel. Selection applies immediately and resets to page 1; a localized removable chip and `Clear filters` preserve the existing applied/draft behavior, other filters, and sort. The screen contract was updated.
  - API and Web builds passed; API tests passed **145/145**, UI.Shared tests **154/154**, and the full Listings Playwright suite **58/58**. Live Web → API → PostgreSQL requests verified combined filtering and unsupported-value passthrough. Browser tests exercised EN/UK/RU selected states at 390, 768, and 1440 px; screenshots of populated EN 390, UK 768, and RU 1440 views were inspected with no horizontal overflow.
  - Full-solution restore, build, and test still stop at the existing `NETSDK1147` missing `maui-android` workload in the Hybrid and Frontend projects. No product-scope or roadmap change was made.

- Task 22 mileage sorting for published Listings pages verified on 2026-12-04 on `codex/22-mileage-sorting`.
  - `GET /api/listings/page` accepts `mileage-asc` and `mileage-desc` alongside the existing year and default sorts. Every direction uses listing ID ascending to break ties. Combined filters and keyword search run before count and sorting; sorting precedes pagination. Blank or unsupported sort values retain ID order. Home and Details behavior is unchanged.
  - The Web proxy and browser client forward both modes on the paged route only. The `/listings` selector offers localized lowest/highest mileage choices in English, Ukrainian, and Russian. A sort change resets to page 1 while retaining applied filters and search. Desktop selector width was adjusted so the longer translated choices remain visible.
  - API and Web builds passed; API tests passed **128/128** and UI.Shared client/proxy tests **138/138**. A live Web → API → disposable PostgreSQL 17 Playwright case verified both directions, page slices, combined filters, default fallback, and unchanged Home sorting. A focused browser run passed **13/13** after a clean Web asset build; the affected mileage selector cases passed **7/7** after the width correction. Screenshots of the rendered page at 390, 768, and 1440 px were inspected in EN/UK/RU, with full selected labels and no horizontal overflow.
  - Full-solution restore, build, and test still stop at the existing `NETSDK1147` missing `maui-android` workload in the Hybrid and Frontend projects. No product-scope or roadmap change was made.

- Task 21 responsive Listings filters verified on 2026-12-04 on `codex/21-responsive-listings-filters-run`.
  - Moved the existing Make, Model, Location, year, mileage, Fuel, and Transmission controls into one filter element: a full-screen modal panel below 1024 px and a persistent left sidebar from 1024 px. The mobile trigger shows the applied-filter count; the panel has localized close, clear, and show-results controls. The same applied/draft state and existing query parameters serve both layouts.
  - Opening and closing manage focus, Tab containment, Escape, backdrop clicks, and inert background content. Crossing the breakpoint keeps filter selections and focus usable. Independent year and mileage blur/Enter commits retain their prior query behavior; Show results validates both pending ranges before applying and closing. Search, sorting, pagination, chips, loading, errors, and clear-all behavior remain covered.
  - A clean Release Web publish passed. UI.Shared tests passed **122/122**, API tests **116/116**, and the full Listings Playwright spec **51/51**, including a live Web-to-API seeded filter case. Browser screenshots with ten populated chips were inspected at 390, 768, and 1440 px; the panel actions were reachable and no horizontal overflow appeared. `git diff --check` passed.
  - Full-solution restore, build, and test still stop at the existing `NETSDK1147` missing `maui-android` workload in the Hybrid and Frontend projects. No API, product-scope, or roadmap change was made.

- Published-listing keyword search verified on 2026-12-02 on `codex/listing-keyword-search-cli`.
  - Optional `q` matches the entire trimmed query as a case-insensitive literal substring in make, model, trim/variant, or location. Blank means no search; `%`, `_`, and `\` remain literal. Search combines with existing filters before count, sort, and pagination and never exposes unpublished listings. The Web proxy and browser client forward `q` only for the paged route.
  - The localized `/listings` search field applies only on Search or Enter. Typing leaves results unchanged; applying or clearing restarts on page 1 while preserving other filters and sort. The applied query has a removable chip, and `Clear filters` clears it and its draft. Styled 390 and 1440 px browser views were inspected with no horizontal overflow; desktop controls align on the top row.
  - API and Web builds passed. API tests passed **116/116**, UI.Shared tests **121/121**, and the full Listings Playwright spec **42/42**. After a desktop alignment adjustment, all five affected 390/1440 px viewport cases passed across focused runs. A disposable PostgreSQL 17 probe verified escaped wildcard characters, case/whitespace, published-only results, combinations, and live Web-proxy forwarding.
  - Full-solution restore, build, and test remain blocked by the existing missing `maui-android` workload (`NETSDK1147`).

- Listings applied-filter chips verified on 2026-12-02 on `codex/listing-active-filters-cli`.
  - The row above results shows only applied make, model, location, individual year and mileage bounds, fuel, and transmission. Unapplied drafts and sort have no chip. EN/UK/RU kind labels and remove-button names are localized; make, model, and location values remain catalog data.
  - Removing a chip preserves other filters and sort and requests page 1. Removing make also clears model and pending model options; removing model keeps make. `Clear filters` removes all applied filters and drafts, preserves sort, and requests page 1.
  - Six focused Playwright tests passed **6/6** on a local Windows Development host. They cover applied-versus-draft state, keyboard removal, individual removal, make/model dependency, reset, pending model-options response, EN/UK/RU labels and accessible names, and viewport bounds at 390/1440 px. The rendered page with all nine chips was visually inspected at both widths with styles applied, wrapping chips, and zero document horizontal overflow.
  - A clean Windows Web build passed with three pre-existing IDE0040 warnings in `IUserPreferencesService.cs`; UI.Shared tests passed **107/107**. Full-solution restore, build, and test still fail with the existing missing `maui-android` workload (`NETSDK1147`).

- Public listings location filter verified on 2026-12-01.
  - `GET /api/listings/locations` returns sorted, case-insensitively distinct, trimmed, nonblank locations from published listings independently of page filters. `GET /api/listings/page?location=...` matches the full location after trimming the request and stored text, without regard to case; SQL wildcard characters are literal. The predicate combines with existing filters before count and paging.
  - The Web proxy and browser client forward location with existing filters, sort, and pagination. The accessible `/listings` selector loads options independently of results; typing narrows suggestions locally, while selection or clearing keeps other filters and sort and resets page to 1. EN/UK/RU labels and loading, empty, and retryable option-error states are covered.
  - API and Web builds passed. API tests passed **105/105**; UI.Shared client and proxy tests passed **107/107**. Focused Playwright Listings, API browsing, and localization specs passed **53/53** against a disposable PostgreSQL 17 database and local Web/API hosts; an added browser regression for option loading during a listings failure passed **1/1**. A separate live Web → API → PostgreSQL probe verified that a padded stored location is returned trimmed in options and matches alongside an unpadded value. The selected-location page was visually inspected at 390 and 1440 px with no horizontal overflow.
  - Full-solution restore, build, and test remain blocked by the existing missing `maui-android` workload (`NETSDK1147`); targeted projects were built and tested independently.

- Integrated public catalog filters verified on 2026-11-29.
  - The Listings page, browser client, Web proxy, and API now combine make/model, optional inclusive year (1886..9999) and mileage (0..2147483647 km) bounds, fuel type, transmission, model-year sorting, and pagination. Every selected predicate runs before count and paging; changing one filter preserves the others and resets page to 1.
  - Invalid year, mileage, fuel, transmission, model, and pagination parameters retain their respective 400 ProblemDetails with trace IDs. Local range errors preserve the last applied results. EN/UK/RU controls and empty/error states remain available.
  - Combined tests cover all filters in one API request with count and paging, all browser-client query parameters, live Web proxy to PostgreSQL with all parameters, and browser filter state. API tests passed **90/90**, UI.Shared tests **86/86**, and the full Release-hosted Playwright suite **71/71**. After a desktop header layout adjustment, focused Listings/responsive tests passed **25/25**. Applied-filter layouts at 390 and 1440 px had no horizontal overflow or browser errors.
  - API and Web builds and Release publish passed. Full-solution restore, build, and test are blocked by the existing missing MAUI Android workload (`NETSDK1147`); targeted project builds and tests passed. The screen contract is in `docs/Product/Screens/ListingsPage.md` and `docs/Product/UI/UI_SPEC.md`.

- Increased the STRATA Vision smoke timeout from 60 to 240 seconds. All eight runner tests passed, and the two-PNG check accepted a loopback response delayed by 65 seconds.

- Listings combobox Escape→ArrowUp reopen fix completed on `feature/listings-model-filter`.
  - Updated [`Listings.razor`](../../src/LacunaAuto.Web/LacunaAuto.Web.Client/Pages/Listings.razor) so make/model active-option scrolling is queued and executed in `OnAfterRenderAsync`, ensuring the active option scrolls only after the listbox has rendered.
  - Fixed keyboard reopen behavior for both searchable dropdowns: after Escape closes the popup, ArrowUp reopens it on the last option and keeps that option visible.
  - Extended the existing 390px Playwright regression in [`listings.spec.ts`](../../e2e/specs/listings.spec.ts) with Escape → ArrowUp coverage for both make and model listboxes.
  - Verification on 2026-11-04:
    - `dotnet build src/LacunaAuto.Web/LacunaAuto.Web/LacunaAuto.Web.csproj` — passed.
    - `npm --prefix e2e test -- specs/listings.spec.ts --grep "390px combobox keyboard keeps active option visible and tabs past popup options"` — **1/1 passed**.
- Listings make/model combobox regression follow-up completed on `feature/listings-model-filter`.
  - Listings request timing on make changes fixed in [`Listings.razor`](../../src/LacunaAuto.Web/LacunaAuto.Web.Client/Pages/Listings.razor): selecting a make now starts the page-1 listings request immediately while model options load independently.
  - Preserved stale model-options response protection when switching makes during pending model-options requests.
  - Kept model-options retry scoped to model options only (no coupled listings refresh).
  - Improved combobox keyboard behavior:
    - active make/model option now scrolls into view during ArrowUp/ArrowDown navigation;
    - popup option buttons are removed from tab order (`tabindex="-1"`);
    - Tab closes make/model popups and advances focus naturally.
  - Added JS helper `scrollListboxOptionIntoView` in [`App.razor`](../../src/LacunaAuto.Web/LacunaAuto.Web/Components/App.razor) for listbox active-option visibility.
  - Added Playwright regressions in [`listings.spec.ts`](../../e2e/specs/listings.spec.ts):
    - delayed model-options + make-switch coverage ensuring immediate listings filtering, stale-response safety, and model-options-only retry;
    - 390px keyboard coverage for active-option visibility while scrolling and Tab behavior, with Enter/Escape/mouse interaction preservation.
  - Verification on 2026-11-04:
    - `dotnet build src/LacunaAuto.Web/LacunaAuto.Web/LacunaAuto.Web.csproj` — passed.
    - `npm --prefix e2e test -- specs/listings.spec.ts specs/api-browsing.spec.ts` — **26/26 passed**.
    - `npm --prefix e2e test` — **62/62 passed**.
- Listings make-dependent model filter + searchable combobox slice implemented on `feature/listings-model-filter` (spec commit `1e4340f` included).
  - Added `GET /api/listings/models?make=...` with contract behavior:
    - missing/blank make -> `400 ProblemDetails` with `traceId`;
    - unknown make -> `200 []`.
  - Extended `GET /api/listings/page` with optional `model` filter and contract behavior:
    - blank model leaves model filter unset;
    - nonblank model without make -> `400 ProblemDetails` with `traceId`.
  - Applied escaped exact case-insensitive matching for make/model in PostgreSQL (`ILIKE` with literal `%`, `_`, `\` handling) before count/paging; preserved sort semantics and `Id` tie-breaker.
  - Updated Web proxy forwarding to include `model` query and `/api/listings/models`, preserving upstream `400 ProblemDetails` passthrough for listings routes.
  - Replaced make/model selectors on `/listings` with accessible searchable combobox/listbox controls:
    - typed query is separate from applied filter;
    - typing narrows suggestions without triggering a listings request;
    - Enter applies highlighted option;
    - Escape/blur without selection restores applied value;
    - changing/clearing make clears selected model; make/model changes reset page to 1 while keeping sort;
    - preserved stale model-options response protection.
  - Added/updated coverage for API contract, client route composition, live Web-proxy + PostgreSQL behavior, and 390px keyboard/typeahead flows.
  - Verification on 2026-11-04:
    - `dotnet build src/LacunaAuto.Api/LacunaAuto.Api.csproj` — passed.
    - `dotnet build src/LacunaAuto.Web/LacunaAuto.Web/LacunaAuto.Web.csproj` — passed.
    - `dotnet test test/LacunaAuto.Api.Test/LacunaAuto.Api.Test.csproj` — **42/42 passed**.
    - `dotnet test test/LacunaAuto.UI.Shared.Tests/LacunaAuto.UI.Shared.Tests.csproj` — **28/28 passed**.
    - `npm --prefix e2e test -- specs/api-browsing.spec.ts` — **12/12 passed**.
    - `npm --prefix e2e test -- specs/listings.spec.ts` — **12/12 passed**.
    - `npm --prefix e2e test` — **60/60 passed**.
    - `dotnet restore/build/test LacunaAuto.sln` — blocked by existing `NETSDK1147` MAUI Android workload requirement (`LacunaAuto.Hybrid` / `LacunaAuto.Frontend`), unchanged by this slice.
- Listings pagination review follow-up completed on `feature/listings-pagination`.
  - Added post-pagination accessibility behavior on `/listings`: after successful Previous/Next actions, the app scrolls the next-page results start under the sticky header and moves focus to the results heading for keyboard/screen-reader continuity.
  - Limited upstream `400 ProblemDetails` passthrough in the Web proxy to `GET /api/listings/page` only; other listings routes keep existing non-success handling.
  - Extended the live Web-proxy + PostgreSQL Playwright contract check to request page 1 and page 2 with `pageSize=3`, assert exact ordered ID slices, and verify consistent totals across both pages.
  - Added mocked UI regressions for:
    - 390px keyboard-activated Next pagination focus/scroll behavior.
    - Catalog shrink invalidating the requested page, with a single recovery fetch to the last valid page.
  - Verification on 2026-11-04:
    - `dotnet build src/LacunaAuto.Web/LacunaAuto.Web/LacunaAuto.Web.csproj` — passed.
    - `dotnet test test/LacunaAuto.Api.Test/LacunaAuto.Api.Test.csproj` — **33/33 passed**.
    - `dotnet test test/LacunaAuto.UI.Shared.Tests/LacunaAuto.UI.Shared.Tests.csproj` — **24/24 passed**.
    - `npm --prefix e2e test -- specs/listings.spec.ts specs/api-browsing.spec.ts` — **23/23 passed**.
    - `npm --prefix e2e test` — **59/59 passed**.
    - `dotnet restore/build/test LacunaAuto.sln` — blocked by existing `NETSDK1147` MAUI Android workload requirement (`LacunaAuto.Hybrid` / `LacunaAuto.Frontend`), unchanged by this follow-up.
- Listings server-side pagination slice implemented on `feature/listings-pagination`.
  - Added paged public route `GET /api/listings/page` with 1-based paging (`page`, `pageSize`), default page size `8`, maximum `24`, and `400 ProblemDetails` + `traceId` for malformed/out-of-range pagination parameters.
  - Preserved Home contract by keeping `GET /api/listings` as the existing array response, and added `GET /api/listings/makes` for make options independent of current page.
  - Applied published-only and optional make filtering before counting and paging, preserved year sort semantics plus `Id` tie-breaker, and bounded offset math for large page values (including `page=2147483647`).
  - Updated Web proxy forwarding for `/api/listings/page` and `/api/listings/makes`; current behavior forwards upstream `400` payloads for `/api/listings/page` and preserves existing outage handling for other listings routes.
  - Updated `/listings` UI to use server-side pagination with localized Previous/Next controls and page indicator, filtered-total header count (including singular label behavior), page reset on make/sort changes, one-time fallback to the last valid page after shrink, retryable make-options errors, and retry preserving selected make/sort/page on page-request failures.
  - Updated mocks and tests for the new routes while preserving the normal eight-listing development seed.
  - Verification on 2026-11-03:
    - `dotnet test test/LacunaAuto.Api.Test/LacunaAuto.Api.Test.csproj` — **33/33 passed**.
    - `dotnet test test/LacunaAuto.UI.Shared.Tests/LacunaAuto.UI.Shared.Tests.csproj` — **24/24 passed**.
    - `npm --prefix e2e test -- specs/listings.spec.ts specs/api-browsing.spec.ts` — **21/21 passed**.
    - `npm --prefix e2e test` — **57/57 passed**.
    - `dotnet restore/build/test LacunaAuto.sln` — blocked by existing `NETSDK1147` MAUI Android workload requirement (`LacunaAuto.Hybrid` / `LacunaAuto.Frontend`), unchanged by this slice.
- Listings year-sort UX follow-up on `feature/listings-year-sort`: made the two model-year directions visually distinct in the closed selector at 390px for EN/UK/RU.
  - Shortened localized sort options so distinguishing words appear first (`Newest first` / `Oldest first`, `Новіші спочатку` / `Старіші спочатку`, `Новые сначала` / `Старые сначала`).
  - Kept model-year context in the sort control accessible name (`Sort by model year` and localized equivalents).
  - Extended Playwright coverage at 390px to verify both selected sort states and selector viewport bounds in English, Ukrainian, and Russian.
  - Verification on 2026-11-03:
    - `npm --prefix e2e test -- specs/listings.spec.ts specs/preferences-localization.spec.ts` — **17/17 passed**.
- Listings year-sort slice implemented on `feature/listings-year-sort`.
  - Replaced the static `Newest` text on `/listings` with a localized sort selector: `Default order`, `Newest first`, and `Oldest first` (EN/UK/RU localized).
  - Added optional `sort=year-desc|year-asc` flow through the browser client, Web proxy, and API. Omitted/blank/unsupported sort values now keep default ID ordering.
  - Applied sorting after published-only and make filtering in PostgreSQL-backed reads, with required tie-breaker `Id ASC` for equal years.
  - Preserved state composition: changing make keeps sort, changing sort keeps make, clearing make keeps sort, and returning to default order keeps make.
  - Added coverage for sorting directions, tie-break behavior, make+sort composition, 390px dual-control viewport safety, Home request query omissions, and live Web-proxy forwarding.
  - Verification on 2026-11-03:
    - `dotnet test test/LacunaAuto.Api.Test/LacunaAuto.Api.Test.csproj` — **24/24 passed**.
    - `dotnet test test/LacunaAuto.UI.Shared.Tests/LacunaAuto.UI.Shared.Tests.csproj` — **18/18 passed**.
    - `npm --prefix e2e test -- specs/listings.spec.ts specs/api-browsing.spec.ts specs/home.spec.ts specs/preferences-localization.spec.ts` — **32/32 passed**.
    - `npm --prefix e2e test` — **53/53 passed**.
    - `dotnet restore/build/test LacunaAuto.sln` — blocked by existing `NETSDK1147` MAUI Android workload requirement (`LacunaAuto.Hybrid` / `LacunaAuto.Frontend`), unchanged by this slice.
- Listings make-filter follow-up: localized singular result count on `/listings` when exactly one listing is shown.
  - Added `Result` localization entries for EN/UK/RU and updated Listings header text logic to keep existing loading/error/multi-result behavior unchanged.
  - Extended the live Web-proxy seeded `Volkswagen` filter test to assert `1 result` after selecting the make and `8 results` after clearing to `All makes`.
  - Verification on 2026-11-03:
    - `dotnet build src/LacunaAuto.Web/LacunaAuto.Web/LacunaAuto.Web.csproj` — passed (existing IDE0040 warnings only).
    - `dotnet test test/LacunaAuto.Api.Test/LacunaAuto.Api.Test.csproj` — **17/17 passed**.
    - `npx playwright test specs/listings.spec.ts` — **6/6 passed**.
- Milestone 2 make-filter slice implemented on `feature/listings-make-filter`.
  - The Listings page loads available makes from the unfiltered API response, preserves the options through filtered and empty states, and clears the filter with “All makes.”
  - The Web proxy forwards the encoded optional `make` parameter. The PostgreSQL query applies exact case-insensitive matching to published listings and preserves the existing order.
  - The default Development seed retains its eight listings. Playwright covers a long make at 390 px, filter selection and clearing, and live proxy filtering with a seeded make.
  - Verification on 2026-11-03 included 17 API tests, 13 UI/client tests, and all 51 Playwright tests. An isolated PostgreSQL record matched both `ß` and `ẞ` forms through the Web proxy.
- Responsive review pilot [run #17, attempt 2](https://github.com/SNazgul/LacunaAuto/actions/runs/41611745283/attempts/2) passed on `20d750d` using reviewer code from `cca8346`. STRATA read both smoke-test PNGs. Qwen received six viewport PNGs and layout measurements for `/listings` and `/listings/1`. The workflow published the PNGs, the Markdown and JSON reports, and a successful `Qwen UI Review` check on the tested SHA. Playwright passed 49/49 on PostgreSQL, API, and Web.
- Local review tests confirmed `BLOCKED` for disabled Vision or a model `PASS` with missing evidence. They also verified that a model `FAIL` is preserved and non-UI reviews skip Vision.
- Milestone 2, Slice 2.1B implemented and merged in PR #19:
  - Home, Listings, and Listing Details now read the public API through a shared browser client; removed the client-only `VehicleListingSeedData` and seed fallback.
  - Added anonymous, published-only `GET /api/listings/{id}` using the current card fields. Missing, unpublished, and non-positive IDs return 404. Descriptions and seller actions retain their existing Development placeholders; no new seller/domain fields were introduced.
  - Web forwards only the two public listing GET routes to configured `ListingsApi:BaseUrl`. Browser requests stay on the Web origin. Production requires an explicit HTTP(S) API origin; Development and the API launch profile use `http://localhost:5133/`.
  - Qwen's Web process now receives the runner's API origin, including custom-port overrides.
  - Added localized loading / empty / error states and retry. Details refresh on route-parameter changes and cancel obsolete requests; errors do not fall back to seed records or masquerade as 404.
  - Verification on 2026-11-02 with .NET SDK 10.0.402:
    - Web build and Release publish passed; Qwen runner build passed.
    - Focused API tests: **10/10 passed**, including detail/list contract parity, null optionals, and publication visibility.
    - UI/client tests: **10/10 passed** (one existing component test plus nine client-contract cases adapted from the earlier 2.1B branch). The GitHub review job runs this project before Qwen so its coverage is enforced in CI as well.
    - Playwright full suite: **49/49 passed**, with 12 new API-browsing cases and 0 retries/failures. Deliberately changed browser API payloads prove that the rendered records/IDs/currency come from API responses.
    - An isolated fresh PostgreSQL 17 test container applied `InitialListingsBrowsing`, seeded IDs 1..8, and reported identity sequence `8 / is_called=true` (next ID 9).
    - Live API and published Production Web host returned 200 for list/details; a controlled unpublished fixture and missing IDs returned 404 through both origins, with JSON 404 responses from Web.
    - A separate Web process pointed at an unavailable API returned 502 `application/problem+json` with a trace ID; upstream exception details were not exposed in the response.
    - Published Release screens exercised at 390px and 1440px: no browser page errors or horizontal overflow. Spot-checked Home, Listings, Details, empty/error and missing-listing screenshots; this is not the larger visual acceptance review.
  - Full-solution restore remains blocked by the existing `NETSDK1147` MAUI Android workload issue; no workload or Hybrid changes made.
  - Reconciled with the earlier stacked `feature/listings-ui-api-2-1b` integration (`76ea1f5`): preserved its client-contract coverage, restored the `data-lacuna-loading` marker alongside `aria-busy`, and aligned API launch profiles/Web configuration/HTTP examples on port 5133. Retained the verified same-origin Web forwarding design in PR #19 instead of adding unused browser CORS. The older branch remains untouched for reference.
- Milestone 2, Slice 2.1A backend/persistence foundation implemented (backend only, no UI wiring):
  - Added Core listing domain types independent from `LacunaAuto.UI.Shared`, including minimal card fields plus `IsPublished` and explicit persisted `IsNew` behavior.
  - Added EF Core + PostgreSQL persistence in `LacunaAuto.Data` with explicit mapping (`vehicle_listings` table), constraints, and index for published browsing reads; first migration created: `InitialListingsBrowsing`.
  - Added Development-only idempotent seeding aligned with the current 8 `VehicleListingSeedData` records (same IDs/order, image URLs, and `IsNew` values; all published for browsing).
  - Added public `GET /api/listings` (anonymous, published-only, `AsNoTracking`, deterministic `OrderBy(Id)`, DTO output for current listing cards, OpenAPI metadata); removed `/weatherforecast` sample endpoint.
  - Added focused API tests for published/unpublished behavior, deterministic order/value checks, and null-optional-field serialization (`LacunaAuto.Api.Test`): **4/4 passed**.
  - Added focused Development seeder idempotency coverage (run seeder twice without duplicate rows); this test does not claim PostgreSQL identity-sequence verification.
  - Live PostgreSQL verification completed manually on Windows against the real PostgreSQL 17 Docker container:
    - `docker compose up -d postgres` succeeded.
    - PostgreSQL was reachable on `localhost:5432`.
    - `dotnet ef database update` succeeded for `InitialListingsBrowsing`.
    - API started in Development and the Development seeder executed successfully.
    - `GET http://localhost:5132/api/listings` returned HTTP 200 with exactly 8 seeded listings (IDs 1 through 8) in deterministic order.
    - PostgreSQL query confirmed `MAX(id) = 8`.
    - `vehicle_listings_id_seq` confirmed `last_value = 8` and `is_called = true`; therefore the next normal identity-generated listing ID is `9`.
- Qwen review infrastructure now uses explicit dual origins and authoritative runtime topology for the review job:
  - Runner updates (`tools/LacunaAuto.QwenUiTester`) now distinguish Web (`http://127.0.0.1:5132/`) and API (`http://127.0.0.1:5133/`) origins, expose target-aware `http_get(target, route)` constraints, run focused API tests only when backend-relevant, and fail closed to `BLOCKED` when required topology is unavailable.
  - Workflow updates (`.github/workflows/qwen-ui-review.yml`) now start PostgreSQL via the preinstalled Windows service `postgresql-x64-17` (no Docker Compose), keep backend-diff classification for focused backend test scope only, and still enforce exact-SHA/owner/same-repo/secret isolation gates.
  - The review job now fails closed before model execution when PostgreSQL bootstrap fails: it emits a structured `BLOCKED` review artifact (`qwen-ui-review.md` + `qwen-ui-review.json` with exact tested/base SHA), sets `exit_code=3` / `model_result=BLOCKED`, and preserves the existing artifact + PR/check-run publish path.
  - Added `.github/scripts/bootstrap-postgres-windows.ps1` for review-only PostgreSQL service bootstrap + `lacunaauto` role/database provisioning.
  - Verified locally:
    - `dotnet build tools/LacunaAuto.QwenUiTester/LacunaAuto.QwenUiTester.csproj` — passed.
    - `dotnet test test/LacunaAuto.Api.Test/LacunaAuto.Api.Test.csproj` — passed (1/1).
    - `dotnet run ... --skip-regression --regression-only --api-required` with normal ports — exited `0` with topology ready.
    - `dotnet run ... --skip-regression --regression-only --api-required --api-base-url http://127.0.0.1:5132/` (forced API/Web port collision) — exited `3` with required-topology-unavailable behavior.
- E2E config-test URL-override fix, verified green at **37/37** browser tests plus 2 expected-failure fault-injection checks:
  - `specs/runner-config.spec.ts` hardcoded `expect(baseURL).toBe("http://localhost:5032/")`, which failed for a valid `E2E_BASE_URL` override. The expectation now derives from `E2E_BASE_URL` through the shared `APP_BASE_URL` helper constant (same default as the config), so `E2E_BASE_URL=http://localhost:5132/` passes and reports that origin. `actionTimeout = 15000`, `navigationTimeout = 30000` and `locale = en-US` remain hardcoded.
- E2E follow-up review pass (two findings), verified green at **37/37** browser tests plus 2 expected-failure fault-injection checks:
  - `actionTimeout` (`15000`) and `navigationTimeout` (`30000`) moved inside the `use` block; an independent probe had measured `0`/`0` with the previous top-level placement. Verified effective through the runner's own injectable option fixtures by the new permanent test `specs/runner-config.spec.ts`, which asserts `actionTimeout = 15000`, `navigationTimeout = 30000`, `locale = en-US`, and `baseURL` equal to the effective origin.
  - The falsely labeled "in-app navigation" test in `specs/navigation.spec.ts` (which assigned `window.location.href`, a full document navigation) was replaced with real Blazor client-side routing via `window.Blazor.navigateTo(path, false, false)` — the call `NavigationManager.NavigateTo` compiles to in the served `blazor.web.<hash>.js`. Evidence from the run: window marker `lacuna-spa-1792435238711` identical before and after the SPA navigation (and after returning Home), and the tracked main-frame document requests during the navigation were `[]`. The separate direct-request test still asserts HTTP 404.
  - `e2e/README.md` and this document corrected for the timeout placement and the SPA-navigation claim.
- E2E review pass on the UI automation suite (`e2e/`), verified green at **36/36** browser tests plus 2 expected-failure fault-injection checks:
  - `playwright.config.ts` rewritten with the typed `defineConfig` API of Playwright 1.64.1; invalid options removed (`reporters`, `browser`, `contextName`, `contextFlags`, boolean `screenshot`/`video`), and `locale`, `baseURL`, `actionTimeout` and `navigationTimeout` all declared inside `use` (a top-level placement is ignored by this version). Verified effective through the runner's own option fixtures in `specs/runner-config.spec.ts`: `actionTimeout = 15000`, `navigationTimeout = 30000`, `locale = en-US`, and `baseURL` equal to the effective origin. The `json` reporter writes `e2e/e2e-report.json`.
  - Image assertions now require every `<img>` to finish decoding (`complete` + intrinsic size, polled with `expect.poll`); `negative/image-load.spec.ts` blocks all vehicle image requests and fails with `Expected: 8 / Received: 0`.
  - `seedPreferences`/`clearPreferences`/`ensurePreferences` take a ready selector and wait for the rendered selector after each reload; `negative/preference-readiness.spec.ts` shows a bare reload observing `0` cards, while `specs/preference-readiness.spec.ts` (including a 400 ms-per-response slow-startup run) passes.
  - Deprecated `<NotFound>` router element replaced with the supported `NotFoundPage="typeof(NotFoundPage)"` attribute plus `@page "/not-found"` / `@layout MainLayout` on `NotFoundPage.razor`; the duplicate host `NotFound.razor` was deleted so the client page is the single `/not-found` re-execute target (removes the AmbiguousMatchException). Verified: HTTP 404 for direct unknown routes, client-side navigation via `window.Blazor.navigateTo` renders the same page in the same document, EN/UK/RU headings, Home button returns to `/`.
  - Responsive coverage extended to 599/600/899/900/1199/1200 px grid probes on Home and Listings, the 1023/1024 px bottom-nav boundary, and Listing Details overflow/geometry at 390 and 1440 px.
  - Preferences coverage extended (persistence across a plain reload, two independence combinations, clearing storage re-detects from the pinned browser locale); the redundant `disabled-controls.spec.ts` was removed after moving its only unique assertion (Home Filter button) into `home.spec.ts`.
  - `e2e/README.md` rewritten: fresh-checkout setup, effective config table, accurate per-suite coverage, negative-check evidence, real BrowserContext isolation behavior, and an explicit "Not covered" list.
- Unknown routes now render a real localized 404 page inside the app shell, driven by the client router (`LacunaAuto.Web.Client/Routes.razor`) while the host keeps returning HTTP 404 via `UseStatusCodePagesWithReExecute("/not-found")`. Verified in Chrome (EN/UK/RU) and by the E2E suite.
- Playwright UI automation suite scaffolded and verified green against the running app in `e2e/` (outside the .NET solution): navigation/routing, Home, Listings, Listing Details, EN/UK/RU localization with persisted preferences, responsive 1/2/3/4-column grid, PWA manifest/assets.
- Roadmap milestone 1 — Complete the Browsing UI Foundation — accepted.
- Web PWA installability verified in Chrome from a Release publish; the installed app launches in standalone mode.
- Published service worker uses a minimal install/activate strategy so it does not interfere with hosted .NET 10 Blazor Web App Interactive WebAssembly static-asset fingerprinting/SRI.
- Offline precaching/offline runtime behavior is intentionally deferred to a separate future decision/task.
- Home mobile layout reviewed and accepted.
- Bottom navigation fixed to `Home | Sell (+) | Search`.
- Mobile `/listings` reviewed and accepted.
- Mobile `/listings/{id}` reviewed and accepted.
- Home, Listings, and Listing Details responsive layouts reviewed and accepted across mobile, tablet, desktop, and wide desktop widths.
- Responsive listing grids use 1 / 2 / 3 / 4 columns at the agreed breakpoints, with mobile bottom navigation hidden from 1024px upward.
- EN / UK / RU browsing localization reviewed and accepted.
- Language, Regional Format, and Currency preferences verified as independent and persisted.
- Listing prices remain in their original currency; Currency preference does not relabel or fake-convert prices.
- Shared Razor UI foundation, seed-data Home/Listings/Details, localization, and persisted preferences are in place.
- Production data decision: PostgreSQL on the server; all image files will be stored separately in Backblaze B2.

## Environment Notes

The earlier `NETSDK1147` missing `maui-android` workload blocker did not reproduce on the Windows host on 2026-12-07 with .NET SDK `10.0.402`: full-solution restore, build, and test all passed. Earlier task records above retain the results observed at their dates.

The previously documented `dotnet test LacunaAuto.sln` VSTest blocker did **not** reproduce: on 2026-10-19 with .NET SDK `10.0.401`, `dotnet test LacunaAuto.sln` reported `Test run summary: Passed!` for both `LacunaAuto.Api.Test` and `LacunaAuto.UI.Shared.Tests` (0 failed). No test-infrastructure change was made.

The host `Components/Pages/NotFound.razor` (`src/LacunaAuto.Web/LacunaAuto.Web/`) was **removed**: with the supported `NotFoundPage="typeof(NotFoundPage)"` router attribute, the client page `LacunaAuto.Web.Client/Components/Pages/NotFoundPage.razor` owns `@page "/not-found"` and is the endpoint that `UseStatusCodePagesWithReExecute("/not-found")` re-executes. Keeping both pages registered the same route and produced an AmbiguousMatchException. Any future 404 content change belongs in the client `NotFoundPage.razor`.

## Agent Rule

Update this file only with work that was actually implemented and verified. Keep **Now** to one small active slice. Do not change product scope or Roadmap order without explicit user approval.

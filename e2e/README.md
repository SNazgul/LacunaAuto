# LacunaAuto UI automation (E2E)

Playwright-driven browser tests for the API-backed browsing UI (Slice 2.1B).
These tests live outside the .NET solution and do not affect `dotnet build` /
`dotnet test`.

Verified with: Node `v26.7.0`, npm `11.19.0`, Playwright `1.64.1`
(`@playwright/test` + `playwright`), .NET SDK `10.0.401`.

## Setup from a fresh checkout

```powershell
cd e2e
npm install
npx playwright install chromium      # downloads the pinned Chromium build
```

Start PostgreSQL, the API, and the Web host from the repository root.
The Development API applies migrations and seeds the eight fixture listings:

```powershell
docker compose up -d postgres
dotnet run --project src/LacunaAuto.Api --launch-profile http
# In a second terminal:
dotnet run --project src/LacunaAuto.Web/LacunaAuto.Web --launch-profile http
```

The default `http` launch profile serves plain HTTP on
`http://localhost:5032/`, which is the suite's default base URL.

Web forwards only public listing GET requests to `ListingsApi:BaseUrl`
(Development default: `http://localhost:5133/`). For custom topology, set
`ListingsApi__BaseUrl` on the Web process to the API origin. Set this explicitly
in Production as well; Web fails startup if the HTTP(S) API origin is missing.
The browser always calls the Web origin, so no browser CORS configuration is needed.
The Qwen runner passes its configured API origin to the Web process automatically.

The existing regression cases expect the untouched eight Development fixtures.
`api-browsing.spec.ts` separately intercepts browser responses with deliberately
different records to prove that Home/Listings/Details consume API data, including
loading, empty, error/retry, malformed responses, null optionals, parameter changes,
and cancellation of stale details requests. Its live HTTP case also checks the
Web-to-API forwarding path and JSON 404 behavior without interception.

## Running the tests

```powershell
cd e2e
npm test            # full suite (specs/)
npm run test:negative   # fault-injection checks, EXPECTED to fail (see below)
npm run test:live       # live catalog suite: real Web/API + isolated PostgreSQL (see live/ below)
npm run test:pwa        # Release publish output + Chromium installability (see pwa/ below)
npm run test:fixture-safety   # live fixture ownership checks, no Docker/PostgreSQL/browser needed
```

Override the target origin with `E2E_BASE_URL` (read by both config files):

```powershell
$env:E2E_BASE_URL = "http://localhost:5032/"
npm test
```

`npm test` writes a machine-readable report to `e2e/e2e-report.json`
(`reporter: [["json", { outputFile: "e2e-report.json" }]`). It contains one
entry per test with status, duration and worker index, plus run `stats`
(`expected`, `skipped`, `unexpected`, `flaky`, `duration`).

## Configuration (`playwright.config.ts`)

The config uses the typed `defineConfig` API of the installed Playwright
version. Options are verified effective by `specs/runner-config.spec.ts`, which
reads the runner's own injectable option fixtures (`actionTimeout`,
`navigationTimeout`, `locale`, `baseURL`) and asserts their values:

| Option | Verified value |
| --- | --- |
| `use.baseURL` | `E2E_BASE_URL` when set, otherwise `http://localhost:5032/` |
| `use.locale` | `en-US` |
| `use.actionTimeout` | `15000` ms |
| `use.navigationTimeout` | `30000` ms |
| default `use.viewport` | `1280x720` (tests set it explicitly) |
| `timeout` | `60000` ms |
| `workers` / `retries` | `2` / `1` |
| `screenshot` / `video` / `trace` | `"off"` (these take mode strings, not booleans) |

`actionTimeout`, `navigationTimeout`, `locale` and `baseURL` must be declared
inside `use`: a top-level placement is **not** picked up by the runner in this
version (a probe with `actionTimeout`/`navigationTimeout` at the top level read
back as `0`/`0`, and a top-level `baseURL` read back as `undefined`). The
`runner-config.spec.ts` assertions fail if that placement regresses.

The expected `baseURL` in that test is derived from `E2E_BASE_URL` through the
shared `APP_BASE_URL` helper constant (same fallback as the config), so an
origin override such as `E2E_BASE_URL=http://localhost:5132/` keeps the
assertion meaningful instead of failing. The timeouts and `locale` assertions
stay hardcoded.

## Suites

| Spec | What the assertions establish |
| --- | --- |
| `api-browsing.spec.ts` | 12 cases: API-supplied records/IDs/currency on Home and Listings; loading vs empty; failures with retry and no seed fallback; malformed payloads; details 404 vs error; same-component ID changes and stale-response cancellation; live forwarding of list/details and JSON 404 |
| `runner-config.spec.ts` | The runner's option fixtures report `actionTimeout = 15000`, `navigationTimeout = 30000`, `locale = en-US`, and `baseURL` equal to the effective origin (`E2E_BASE_URL` when set, otherwise `http://localhost:5032/`) |
| `navigation.spec.ts` | Home seed feed (8 cards); bottom-nav link clicks change the URL; Sell button carries `disabled`; unknown listing id renders the `.not-found` block and its back button returns home; direct request to an unknown route returns HTTP 404 and renders the localized `.not-found-page` inside the app layout (`main` + `nav.bottom-nav`), and its Home button returns to `/`; client-side navigation performed by `window.Blazor.navigateTo` (the call `NavigationManager.NavigateTo` compiles to) starts from rendered Home, sets a marker on the current JS window, tracks main-frame document requests, and asserts the localized not-found heading and URL, that the marker still survives, that **no** new main-frame document request was issued, and that the Home control returns to the rendered 8-card Home page in the same document |
| `home.spec.ts` | Search-bar click navigates to `/listings`; 6 category chips with exactly one active `All Vehicles`, inactive chips carry `disabled`, and the Filter button is `disabled`; 8 cards with 4 `Just Added` badges; first card click opens `/listings/1` with the matching model heading |
| `listings.spec.ts` | `8 results` / `Newest` labels; back button returns home; 8 `<img>` elements whose `src` points at `/images/vehicles/` **and that all finish decoding** (`complete` + non-zero intrinsic size, polled); Filter button `disabled` |
| `listing-details.spec.ts` | Make/model/price/location for listing 1; 4 quick facts with exact values; description section; 2 contact buttons with `disabled`; back button returns to `/listings` |
| `preferences-localization.spec.ts` | First run persists detected preferences (`en`/`en-US`/`USD` from the pinned browser locale); seeded preferences survive a plain reload and still drive the rendered strings; UK/RU string sets including the localized 404 heading; UK separators (`45 000 USD`) with the price currency unchanged; EN strings with UK separators; RU strings with EN separators (`45,000 USD`); clearing storage re-detects from the browser locale |
| `preference-readiness.spec.ts` | After a preference-triggered reload the helper returns only when the app is rendered (8 cards + localized strings), including a run where every response is delayed by 400 ms |
| `responsive.spec.ts` | Home and Listings grids at 599/600/899/900/1199/1200 px produce 1/2/2/3/3/4 columns; bottom nav visible at 1023 px and hidden at 1024 px; Listing Details at 390 and 1440 px has no horizontal document overflow and the shell/price stay inside the viewport |
| `pwa-assets.spec.ts` | `/manifest.webmanifest` returns 200 with the expected name/short name/start URL/display and 192/512 icons; both icon files return 200; the root HTML references Blazor |

The table above is the mocked `specs/` suite. Three more suites run under their own
config: `negative/` (`npm run test:negative`), `live/` (`npm run test:live`, real
API + PostgreSQL), and `pwa/` (`npm run test:pwa`, the Release publish output in
Chromium - see its own section below).

## Negative checks (`negative/`)

`npm run test:negative` runs the same assertions against a deliberately broken
app. Both tests are **expected to fail**; a green run here would mean the suite
is not actually checking what it claims:

- `image-load.spec.ts` aborts every `**/images/vehicles/**` request. The element
  count is still 8, but the decoded-image poll times out with
  `Expected: 8 / Received: 0` - proving the image assertion detects broken
  loading.
- `preference-readiness.spec.ts` seeds different preferences, reloads with
  `waitUntil: "load"` only (no readiness wait) and asserts the feed: the probe
  logs `cards right after bare reload = 0`, proving the race that
  `seedPreferences`/`ensurePreferences` must close.

The fault injection lives only in `negative/`; normal runs are unaffected.

## Live catalog suite (`live/`)

`npm run test:live` (that is `playwright test --config=live/live.config.ts`)
runs browser cases against the **real path**: Chromium -> `LacunaAuto.Web` proxy ->
`LacunaAuto.Api` -> an **isolated PostgreSQL** database. It is separate from
`specs/` on purpose: the mocked suite pins the Development seed (`8 results`)
and must keep running without Docker, so the live cases never change what
`npm test` means.

What these cases prove that mocks cannot: a body type choice narrows to exactly
its published rows at 1440 px and 390 px; a price bound is an **inclusive**
comparison inside the one source currency it is paired with (a USD bound never
matches the same amount held in EUR); a composed
`/listings?bodyType=SUV&currency=USD&priceFrom=20000&priceTo=60000&sort=year-asc&page=2`
link restores its filters, chips, control values, page window and request after
a reload, a browser Back/Forward step, and a details round trip; and an
unpublished row never enters the results, the facet option lists, the count, or
the paging - while `/api/listings/{id}` answers 404 for it.

Prerequisites and how the isolated database is created:

- **Default (container) mode**: `docker` on PATH and a free loopback port. The
  harness runs its own `postgres:17-alpine` container named
  `lacunaauto-<runId>` with its own named volume on `127.0.0.1:5433`
  (`LIVE_E2E_PG_PORT`). Before `docker run` it checks **both** names
  (`docker ps -a` and `docker volume ls`) and refuses to start if either one
  already exists - `docker run` reuses an existing named volume silently, so the
  volume check is what stops a run from later removing a volume it never made.
- **Endpoint mode**: set `LIVE_E2E_PG_ADMIN_HOST`, `LIVE_E2E_PG_ADMIN_PORT`,
  `LIVE_E2E_PG_ADMIN_USER`, `LIVE_E2E_PG_ADMIN_PASSWORD` (and optionally
  `LIVE_E2E_PG_ADMIN_DATABASE`, default `postgres`). The server is used only as
  a host: the harness creates a run-unique database **and role**
  (`lacunaauto_live_<runId>`), and refuses to start if either name already
  exists. It never touches `lacunaauto` or the Development database.
- The harness builds and starts its own API (port 5333,
  `LIVE_E2E_API_PORT`) and Web host (port 5232, `LIVE_E2E_WEB_PORT`), fails if
  either port is already occupied, and points the Web host's
  `ListingsApi__BaseUrl` at its own API. `LIVE_E2E_BASE_URL` may point the
  browser at a Web host the harness already started; the run still refuses to
  continue if the descriptor's origin differs.
- Before building, the harness runs `dotnet clean` on
  `src/LacunaAuto.Web/LacunaAuto.Web.Client` and `src/LacunaAuto.Web/LacunaAuto.Web`.
  A Debug build reused across machines keeps stale artifacts, and the observed
  failure was a Blazor scoped-CSS mismatch (`b-iioj4x6484` in the rendered
  markup next to `b-r9y3ctl1hq` in the served stylesheet): the mobile filter
  trigger and the desktop sidebar then rendered at the wrong breakpoint and every
  case failed. Cleaning first makes the run build the assets it actually serves.
  If the same checkout is used on another OS, run `npm ci` in `e2e/` as well:
  `node_modules` created on Linux holds CLI shims that Windows cannot execute.

Ownership of what is removed (`live/setup/resource-ownership.ts`): the run
descriptor records, step by step, which resources this run really created
(`databaseCreated`, `roleCreated`, `containerCreated`, `volumeCreated`) and which
names it found already present (`preexistingNames`). Every removal command is
chosen from that record and never from a target name, so a run that refused to
attach removes nothing, and a run whose creation stopped half way (role created,
database creation failed) drops exactly the resource it made. A name this run did
not create is never dropped, and the proof asserts it is **still present**. A
descriptor with no ownership record fails closed: nothing is removed.
`npm run test:fixture-safety` (that is
`node --test live/setup/resource-ownership.test.ts`) checks these decisions with
9 cases and needs no Docker, PostgreSQL, or browser.

No fallback exists. `live/specs/*` call `readVerifiedLiveDescriptor()`, which
throws unless globalSetup wrote a run descriptor whose catalog was verified
row-by-row through the Web proxy (published count, exact ordered ids, no
unpublished leak, and the make/location/currency facets). A missing Docker, a
missing admin endpoint, a busy port, a build failure, or a catalog that is not
exactly the fixture fails the run before the first browser assertion. When setup
fails, the teardown still runs, and the setup error and the cleanup result are
reported together instead of the cleanup error replacing the reason the run
refused.

`live/live-catalog.ts` defines the isolated catalog and expected results. It
combines eight Development rows with 132 live-only rows inserted after
migrations. The result is 132 published listings and eight unpublished
controls. The Home cases verify the first eight published cards, the actual
paged request, and the localized link to Listings at 390 and 1440 px. The
catalog guard verifies every published ID across pages. Browser cases follow
the link to Listings, then check rows beyond the preview and the final page.
The public unpaged route remains available and returns all 132 published
cards in the fixture.

Teardown stops only the processes this run started (verified: ports closed) and
removes only the resources its ownership record proves it created, then re-reads
the real state: `pg_database`, `pg_roles`, a fresh connection attempt to the
dropped database (must be refused), no `lacunaauto_live_*` database left that the
run cannot account for, `docker ps -a`, `docker volume ls`, and the port it
opened. Every check - including "this run created nothing, so nothing was
removed" and "the pre-existing name is still present" - is written to
`e2e-artifacts-live/live-cleanup.json`; a failed check fails the run.

The live config uses `workers: 1`, `fullyParallel: false` and `retries: 0` so a
flaky live case surfaces as a failure instead of being hidden by a retry, and
writes `e2e/live-e2e-report.json`. Re-run the suite to check stability - each
run uses a new database name and removes it again.

## Release PWA installability suite (`pwa/`)

Run from a checkout with the .NET 10 SDK and Node.js 22 or later:

```powershell
cd e2e
npm ci
npx playwright install chromium
npm run test:pwa
```

The runner cleans the Release Web projects, publishes `LacunaAuto.Web` in
Release and runs the published DLL in Production. A loopback catalog stub
supplies Home data through the Web proxy, so the suite runs without PostgreSQL,
Docker, or an API process. It starts fresh hosts on `127.0.0.1:5244` (Web) and
`127.0.0.1:5344` (stub). Set `PWA_E2E_WEB_PORT` and `PWA_E2E_STUB_PORT` if
those ports are in use. Run one instance per checkout. After a forced stop,
remove a leftover `e2e/pwa/.pwa-run.lock` only after the prior runner and Web host
have exited.

The Chromium test covers the same-origin, fingerprinted manifest, its
installability fields and decoded 192×192 and 512×512 icons, and Chromium's
`Page.getAppManifest` and `Page.getInstallabilityErrors` diagnostics. It verifies
that the published service worker activates at the app scope and controls the
reloaded page. It compares boot-script bytes with import-map integrity values
and verifies successful fingerprinted WebAssembly startup on both loads.
Console, uncaught, failed-request and HTTP errors fail the test. The browser
also exercises interactive navigation after reloading under worker control.

The JSON report is `e2e/pwa-e2e-report.json`. The `e2e/e2e-artifacts-pwa/`
directory contains browser evidence, proxy requests, the Web log, and cleanup
evidence for the Web process, the stub, and the per-run publish directory.

### Manual installation in Chrome

The automated test covers Chromium's installability checks on a trusted
loopback origin. Check the browser's install UI, OS registration, and standalone
launch separately. For a populated Home page, first start the Development API
and PostgreSQL described in [Setup from a fresh checkout](#setup-from-a-fresh-checkout).
From the repository root, publish the Web host and leave it running:

```powershell
$publishDir = Join-Path ([System.IO.Path]::GetTempPath()) "lacuna-pwa-$([guid]::NewGuid())"
dotnet publish src/LacunaAuto.Web/LacunaAuto.Web -c Release -o $publishDir
$env:DOTNET_ENVIRONMENT = "Production"
$env:ASPNETCORE_URLS = "http://127.0.0.1:5244"
$env:ListingsApi__BaseUrl = "http://localhost:5133/"
Push-Location $publishDir
try { dotnet LacunaAuto.Web.dll } finally { Pop-Location }
```

1. In a regular Chrome profile, open `http://127.0.0.1:5244/` and inspect the
   manifest and active worker in DevTools → Application.
2. Install Lacuna from Chrome's address bar or app menu. Launch it from the
   browser or OS app launcher, check that it opens in a standalone window, and
   confirm Home and navigation work. Uninstall the test app when finished.
3. For deployment acceptance, repeat on the production HTTPS origin in the
   target browser and OS. Offline caching is outside this check.

## Listings backup and restore verification (`backup/`)

A non-browser suite: the local-only `pg_dump`/`pg_restore` workflow for the listings
database and the automated proof that it round-trips.

```powershell
cd e2e
npm run test:backup-rules      # fail-closed rules only (no DB, no Docker, no network)
npm run test:backup-restore    # isolated PostgreSQL 17 + real API + negative paths
npm run backup:listings -- --help
npm run restore:listings -- --help
```

`pg_dump` and `pg_restore` always run **inside** the PostgreSQL container that owns the
data: inside the container they address `127.0.0.1:5432`, and `docker port` has to prove
that the loopback port the host uses is that container's published PostgreSQL port
before anything reads or writes. There is no host-client mode and no existing-server
mode.

`test:backup-restore` always creates its own resources and never addresses existing
ones - not `lacunaauto-postgres`, not the `lacunaauto` database, not port 5432, not the
live suite's ports. It starts its own `postgres:17-alpine` container and volume published
on `127.0.0.1:5443` (`BACKUP_E2E_PG_PORT`), labels both with its run id, creates its own
databases and role, has the real API build the schema from the tracked EF migrations,
replaces the Development seed rows with synthetic fixtures, dumps and restores them,
re-runs the API in Production against the restored database, and removes only what it
recorded creating. Proof: `e2e/e2e-artifacts-backup/<runId>/run-verification.json`.

`backup:listings` / `restore:listings` are the operator commands over a listings database
you name explicitly (`--container`, `--pg-port`, `--database`, `--role`, password from
`LACUNA_BACKUP_PG_PASSWORD`); a restore only ever writes a fresh
`lacunaauto_restore_…` database. Scope, exact commands, refusal rules, prerequisites,
trust limits and what is not covered: `backup/README.md`.

## Live suite in CI (exact path)

`.github/workflows/qwen-ui-review.yml` has a dedicated job
**`Qwen UI Review` → `Live catalog E2E on exact PR SHA` (`live-e2e`)** that runs
this suite:

```text
jobs.live-e2e.steps:
  Checkout exact PR head (actions/checkout@v4, ref: ${{ needs.prepare.outputs.head_sha }})
  Set up .NET 10 / Set up Node.js 22 (npm cache on e2e/package-lock.json)
  npm ci && npx playwright install chromium
  .\.github\scripts\bootstrap-postgres-windows.ps1 -SuperuserPassword "root"
  npm run test:fixture-safety
  npm run test:live                     # playwright test --config=live/live.config.ts
  Print live setup and cleanup evidence
  Upload live E2E evidence (actions/upload-artifact@v4, if: always())
```

It runs on `windows-latest` on the locked PR head SHA, uses the existing Windows
PostgreSQL service bootstrap (admin `postgres` at `127.0.0.1:5432`, password
`root`) and **endpoint mode**, so the harness creates its own run-unique database
and role (`lacunaauto_live_<runId>`) inside that server and drops them again; it
never touches `lacunaauto`. The step environment is
`LIVE_E2E_PG_ADMIN_HOST=127.0.0.1`, `LIVE_E2E_PG_ADMIN_PORT=5432`,
`LIVE_E2E_PG_ADMIN_USER=postgres`, `LIVE_E2E_PG_ADMIN_PASSWORD=root`,
`LIVE_E2E_PG_ADMIN_DATABASE=postgres`. A failed `npm run test:live` fails the
job, which fails the workflow and marks the published `Qwen UI Review` check run
as a failure (`needs: [prepare, review, live-e2e]`); the Qwen review artifact
upload and the PR comment are unchanged.

Setup and cleanup evidence is inspectable from CI twice: the `Print live setup
and cleanup evidence` step prints `e2e/live-e2e-report.json`,
`e2e/e2e-artifacts-live/live-cleanup.json` and the tails of the harness'
`api.log` / `web.log` into the job log, and the `Upload live E2E evidence` step
publishes the same files as the `live-e2e-<run_id>` artifact (`if: always()`, so
a failing run still leaves its cleanup proof). The separate
`qwen-ui-review-<run_id>` artifact is untouched.

The **`Run Qwen review on exact PR SHA`** job keeps running the ordinary mocked
suite: `tools/LacunaAuto.QwenUiTester` calls `playwright test` against the Web
host it starts (`http://127.0.0.1:5132/`) and preserves `e2e-report.json`, and it
also runs `node --test e2e/tools/qwen-browser-probe.test.mjs`. So a CI run now
executes three Playwright suites: the mocked one inside the review job, the live
one in `jobs.live-e2e`, and the Release publish one in `jobs.pwa-e2e`.

```text
jobs.pwa-e2e.steps:
  Checkout exact PR head (actions/checkout@v4, ref: ${{ needs.prepare.outputs.head_sha }})
  Set up .NET 10 / Set up Node.js 22 (npm cache on e2e/package-lock.json)
  npm ci && npx playwright install chromium
  npm run test:pwa                     # playwright test --config=pwa/pwa.config.ts
  Print Release PWA setup and cleanup evidence
  Upload Release PWA E2E evidence (actions/upload-artifact@v4, if: always())
```

`pwa-e2e` runs on `windows-latest` on the same locked PR head SHA and needs no
PostgreSQL, no Docker, no secrets and no running host: the suite publishes
`LacunaAuto.Web` in Release, serves it on `127.0.0.1` and stops it again (see the
section above). A failed `npm run test:pwa` fails the job, which fails the
workflow and marks the published `Qwen UI Review` check run as a failure
(`needs: [prepare, review, live-e2e, pwa-e2e]`). Its evidence is printed into the
job log and published as the `pwa-e2e-<run_id>` artifact (`if: always()`).
The review job downloads successful Release PWA evidence from the same workflow
run and verifies the report's SHA before Qwen reviews it. The PR comment and
check summary include the Release PWA job result.


## Isolation and locale assumptions

- Playwright creates a **fresh BrowserContext per test**, so `localStorage` does
  not leak between tests. The suite still calls `ensurePreferences` so each test
  states its preference precondition explicitly rather than depending on
  detection order.
- The browser locale is pinned to `en-US` (`use.locale`), which is what makes
  first-run language detection deterministic. Tests that need another language
  seed preferences explicitly.
- Number formatting is asserted through `normalizeSpaces`, which normalizes the
  NBSP/narrow-NBSP separators the app emits for UK/RU locales.

## Not covered by these tests

- There is **no preferences UI in the app** (no Preferences window in
  `LacunaAuto.Web.Client`; `UI_SPEC.md` has no such window; preferences are only
  detected/stored by `LocalStorageUserPreferencesService`). Preferences are
  therefore exercised through the same `localStorage` key the app itself writes,
  and persistence is verified across reloads. A UI-driven check becomes
  possible when that window is implemented.
- PWA **installability** is not covered by `specs/` (that suite runs against a
  Development host, which has no fingerprinted assets, no import-map integrity
  values and no published service worker). It is covered against the real Release
  publish output by the `pwa/` suite described above. What remains unverified
  there: a real browser install UI and OS/launcher registration, the HTTPS
  production origin, per-platform install behaviour, and offline caching - the
  published worker intentionally does only `skipWaiting()`/`clients.claim()`.
- Visual appearance is asserted through layout/geometry checks (grid columns,
  overflow, element positions) plus one manual screenshot of the 404 page; no
  screenshot-diffing is used.
- Filters, sorting, selling, and chat remain outside this slice. The API-backed
  empty/error/loading states are now covered; full visual acceptance remains a
  separate review. In `specs/` the browser suite does not modify the Development
  database or create unpublished fixtures - publication filtering with a real
  database and unpublished fixture rows is exercised by the live suite in
  `live/` instead.

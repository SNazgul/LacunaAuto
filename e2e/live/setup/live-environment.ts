// Playwright globalSetup for the live suite: an isolated PostgreSQL, the real API, the real Web
// host, the deterministic fixture rows, and a verified catalog - all started by this harness on
// its own ports, and all recorded in the run descriptor the teardown cleans up from.
//
// Nothing here falls back. If Docker is missing and no isolated endpoint is provided, if a live
// port is already occupied, if a build fails, or if the catalog the API reports is not exactly the
// fixture catalog, the setup throws before a single test runs.
import * as fs from "node:fs";
import * as path from "node:path";
import type { ChildProcess } from "node:child_process";
import {
  createRolePassword,
  createRunId,
  ensureLiveArtifactsDir,
  isolatedContainerName,
  isolatedDatabaseName,
  isolatedRoleName,
  LIVE_API_HOST,
  LIVE_API_PORT,
  LIVE_PG_HOST,
  LIVE_PG_PORT,
  LIVE_WEB_HOST,
  LIVE_WEB_PORT,
  liveApiOrigin,
  liveWebOrigin,
  readLiveDescriptor,
  REPO_ROOT,
  writeLiveDescriptor,
  type LiveRunDescriptor,
  type PostgresRunTarget,
} from "../live-runtime";
import { describeOwnership, unownedResources, type ResourceOwnership } from "./resource-ownership";
import {
  LIVE_CATALOG_ROWS,
  LIVE_MAX_PAGE_SIZE,
  liveCatalogSummary,
  publishedRows,
  unpublishedRows,
  LIVE_PAGE_SIZE,
  LIVE_FIXTURE_ROWS,
} from "../live-catalog";
import {
  httpGetJson,
  isPortOpen,
  runCapture,
  sleep,
  startProcess,
  waitForHttpOk,
} from "./process-tools";
import {
  containerVolumeName,
  createEndpointTarget,
  endpointModeRequested,
  insertFixtureRows,
  readCatalogCounts,
  startContainerTarget,
  waitForPostgres,
  type OwnershipRecorder,
  type PostgresCredentials,
} from "./isolated-postgres";
import { teardownLiveRun } from "./live-teardown";

const API_PROJECT = "src/LacunaAuto.Api";
const WEB_PROJECT = "src/LacunaAuto.Web/LacunaAuto.Web";
const WEB_CLIENT_PROJECT = "src/LacunaAuto.Web/LacunaAuto.Web.Client";
const TFM = "net10.0";

const log = (message: string): void => {
  console.log(`[live-e2e] ${message}`);
};

const projectDirectory = (relativeProject: string): string => path.join(REPO_ROOT, relativeProject);

const projectFile = (relativeProject: string): string =>
  path.join(projectDirectory(relativeProject), `${path.basename(relativeProject)}.csproj`);

const builtExecutable = (relativeProject: string): string => {
  const dll = path.join(projectDirectory(relativeProject), "bin", "Debug", TFM, `${path.basename(relativeProject)}.dll`);
  if (!fs.existsSync(dll)) {
    throw new Error(`${dll} does not exist. The build step must succeed before a process is started.`);
  }

  return dll;
};

const runDotnet = (target: string, relativeProject: string): void => {
  log(`${target}ing ${relativeProject}`);
  const result = runCapture("dotnet", [target, projectFile(relativeProject), "--nologo", "-v", "q"], REPO_ROOT, 900_000);
  process.stdout.write(result.stdout);
  if (result.code !== 0) {
    throw new Error(`dotnet ${target} failed for ${relativeProject} (exit ${result.code}):\n${result.stderr}`);
  }
};

// The Web host and the Blazor client project are cleaned before every live run. A Debug build that
// is reused across machines carries stale artifacts - a Blazor component compiled with one scoped
// CSS identity next to a bundle built with another - and the served page then references CSS scope
// ids its own stylesheet does not define. The mobile filter trigger and the desktop sidebar then
// render as if the breakpoint were the other one, and the run tests a layout that does not exist.
// Cleaning the two Web projects first makes the run build the assets it actually serves.
const cleanWebAssets = (): void => {
  runDotnet("clean", WEB_CLIENT_PROJECT);
  runDotnet("clean", WEB_PROJECT);
};

const buildProject = (relativeProject: string): void => {
  runDotnet("build", relativeProject);
};

const requireFreePort = async (host: string, port: number, label: string): Promise<void> => {
  if (await isPortOpen(host, port)) {
    throw new Error(
      `${label} port ${port} on ${host} is already occupied. The live suite starts its own API/Web host ` +
      "and must not share a port with another process; free the port or set LIVE_E2E_API_PORT / LIVE_E2E_WEB_PORT.",
    );
  }
};

const startHost = (
  label: string,
  relativeProject: string,
  host: string,
  port: number,
  environment: Record<string, string>,
): ChildProcess => {
  const dll = builtExecutable(relativeProject);
  const logPath = path.join(ensureLiveArtifactsDir(), `${label.toLowerCase().replace(/[^a-z]+/g, "-")}.log`);
  const logStream = fs.createWriteStream(logPath, { flags: "a" });

  log(`starting ${label} on http://${host}:${port}/ (log ${path.relative(REPO_ROOT, logPath)})`);
  const child = startProcess("dotnet", [dll], {
    cwd: projectDirectory(relativeProject),
    env: {
      ...process.env,
      ASPNETCORE_ENVIRONMENT: "Development",
      ASPNETCORE_URLS: `http://${host}:${port}`,
      // One explicit URL and no launch profile: the ports the harness polls are the ports it bound.
      ...environment,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout?.pipe(logStream);
  child.stderr?.pipe(logStream);
  child.on("error", error => log(`${label} process error: ${error.message}`));
  child.on("exit", (code, signal) => log(`${label} process exited (code ${code}, signal ${signal})`));
  return child;
};

const recordProcessPid = (field: "apiProcessPid" | "webProcessPid", pid: number): void => {
  const descriptor = readLiveDescriptor();
  if (descriptor === null) {
    throw new Error("The run descriptor is missing, so the started process cannot be recorded.");
  }

  writeLiveDescriptor({ ...descriptor, [field]: pid });
};

const connectionStringFor = (target: PostgresRunTarget): string =>
  `Host=${target.host};Port=${target.port};Database=${target.database};Username=${target.role};Password=${target.password}`;

const credentialsFor = (target: PostgresRunTarget): PostgresCredentials => ({
  host: target.host,
  port: target.port,
  database: target.database,
  role: target.role,
  password: target.password,
});

type ApiCard = {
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
  bodyType: string | null;
  location: string | null;
  imageUrl: string | null;
  isNew: boolean;
};

type ApiPage = {
  items: ApiCard[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
};

// The catalog guard. The API is asked for the whole published catalog through the Web proxy and
// every row is compared with the fixture: a shared Development database (which has only the eight
// seed rows), a missing fixture row, or an unpublished row that leaked into the public contract all
// fail here instead of quietly changing what the browser then sees.
const verifyCatalogThroughTheWebProxy = async (): Promise<void> => {
  const expected = publishedRows();
  if (expected.length > LIVE_MAX_PAGE_SIZE) {
    throw new Error(
      `The fixture has ${expected.length} published rows, above the API maximum page size of ` +
      `${LIVE_MAX_PAGE_SIZE}, so the guard cannot read the whole published catalog in one request.`,
    );
  }

  const pageUrl = new URL("api/listings/page", liveWebOrigin());
  pageUrl.searchParams.set("page", "1");
  pageUrl.searchParams.set("pageSize", String(Math.max(LIVE_PAGE_SIZE, expected.length)));
  const pageResponse = await httpGetJson<ApiPage>(pageUrl.toString());
  if (pageResponse.status !== 200 || pageResponse.body === null) {
    throw new Error(`The isolated catalog guard could not read ${pageUrl}: HTTP ${pageResponse.status}.`);
  }

  const body = pageResponse.body;
  if (body.totalCount !== expected.length) {
    throw new Error(
      `The published count is ${body.totalCount}, expected ${expected.length}. The live suite needs its own ` +
      "isolated database with the fixture rows written into it; it never runs against a shared database.",
    );
  }

  const actualIds = body.items.map(card => card.id);
  const expectedIds = expected.map(row => row.id);
  if (JSON.stringify(actualIds) !== JSON.stringify(expectedIds)) {
    throw new Error(
      `The published row set does not match the fixture.\n  expected ids: ${expectedIds.join(", ")}\n  actual ids:   ${actualIds.join(", ")}`,
    );
  }

  const leaked = body.items.filter(card => unpublishedRows().some(row => row.id === card.id));
  if (leaked.length > 0) {
    throw new Error(`Unpublished fixture rows reached the public API: ${leaked.map(row => row.id).join(", ")}.`);
  }

  for (const card of body.items) {
    const row = LIVE_CATALOG_ROWS.find(candidate => candidate.id === card.id);
    if (row === undefined) {
      throw new Error(`The API returned listing ${card.id}, which is not part of the fixture catalog.`);
    }

    const mismatches: string[] = [];
    if (card.make !== row.make) mismatches.push(`make ${card.make} != ${row.make}`);
    if (card.model !== row.model) mismatches.push(`model ${card.model} != ${row.model}`);
    if (card.year !== row.year) mismatches.push(`year ${card.year} != ${row.year}`);
    if (Number(card.price) !== Number(row.price)) mismatches.push(`price ${card.price} != ${row.price}`);
    if (card.originalCurrencyCode.trim() !== row.currency) mismatches.push(`currency ${card.originalCurrencyCode} != ${row.currency}`);
    if ((card.bodyType ?? null) !== row.bodyType) mismatches.push(`bodyType ${card.bodyType} != ${row.bodyType}`);
    if (mismatches.length > 0) {
      throw new Error(`Fixture row ${row.id} does not match what the API reports: ${mismatches.join(", ")}.`);
    }
  }

  const facetChecks: Array<{ name: string; url: string; expected: string[] }> = [
    { name: "makes", url: new URL("api/listings/makes", liveWebOrigin()).toString(), expected: publishedMakes() },
    { name: "locations", url: new URL("api/listings/locations", liveWebOrigin()).toString(), expected: publishedLocations() },
    { name: "currencies", url: new URL("api/listings/currencies", liveWebOrigin()).toString(), expected: publishedCurrencies() },
  ];

  for (const facet of facetChecks) {
    const response = await httpGetJson<string[]>(facet.url);
    if (response.status !== 200 || response.body === null) {
      throw new Error(`The ${facet.name} facet could not be read through the Web proxy: HTTP ${response.status}.`);
    }

    if (JSON.stringify(response.body) !== JSON.stringify(facet.expected)) {
      throw new Error(
        `The ${facet.name} facet does not match the published fixture.\n  expected: ${facet.expected.join(", ")}\n  actual:   ${response.body.join(", ")}`,
      );
    }
  }
};

// Kept local so the guard reads the published projection of the fixture rather than trusting a
// single derivation path.
const publishedMakes = (): string[] => liveCatalogSummary().makes as string[];
const publishedLocations = (): string[] => liveCatalogSummary().locations as string[];
const publishedCurrencies = (): string[] => liveCatalogSummary().currencies as string[];

const main = async (): Promise<void> => {
  ensureLiveArtifactsDir();

  const runId = createRunId();
  const database = isolatedDatabaseName(runId);
  const role = isolatedRoleName(runId);
  const password = createRolePassword();
  const useEndpoint = endpointModeRequested();
  const target: PostgresRunTarget = {
    mode: useEndpoint ? "endpoint" : "container",
    host: useEndpoint ? (process.env.LIVE_E2E_PG_ADMIN_HOST ?? "").trim() : LIVE_PG_HOST,
    port: useEndpoint ? Number(process.env.LIVE_E2E_PG_ADMIN_PORT ?? "5432") : LIVE_PG_PORT,
    database,
    role,
    password,
    containerName: useEndpoint ? null : isolatedContainerName(runId),
    adminHost: useEndpoint ? (process.env.LIVE_E2E_PG_ADMIN_HOST ?? "").trim() : null,
    adminPort: useEndpoint ? Number(process.env.LIVE_E2E_PG_ADMIN_PORT ?? "5432") : null,
    adminRole: useEndpoint ? (process.env.LIVE_E2E_PG_ADMIN_USER ?? "postgres").trim() : null,
    // Nothing is owned yet. The descriptor is written before anything is started so a failure
    // part-way through still has a target the teardown can finish, and every creation step below
    // rewrites this record with exactly what it created. Removal is decided from this record, so a
    // name that already existed is recorded as pre-existing and never removed.
    ownership: unownedResources(),
    preexistingNames: [],
  };

  writeLiveDescriptor({
    runId,
    startedAtUtc: new Date().toISOString(),
    webOrigin: liveWebOrigin(),
    apiOrigin: liveApiOrigin(),
    postgres: target,
    catalog: null,
    apiProcessPid: null,
    webProcessPid: null,
  });

  // Persists the ownership snapshot after each creation step so the descriptor on disk always says
  // what this run really made, including when the step after it fails.
  const recordOwnership: OwnershipRecorder = (ownership: ResourceOwnership, preexistingNames: string[]): void => {
    const descriptor = readLiveDescriptor();
    if (descriptor === null) {
      throw new Error("The run descriptor is missing, so resource ownership cannot be recorded.");
    }

    target.ownership = ownership;
    target.preexistingNames = preexistingNames;
    writeLiveDescriptor({ ...descriptor, postgres: { ...descriptor.postgres, ownership, preexistingNames } });
    log(`ownership: ${describeOwnership(ownership, preexistingNames)}`);
  };

  try {
    log(`run ${runId}: isolated PostgreSQL ${target.database} on ${target.host}:${target.port} (${target.mode})`);
    if (target.mode === "container") {
      await requireFreePort(LIVE_PG_HOST, LIVE_PG_PORT, "isolated PostgreSQL");
      startContainerTarget(target, recordOwnership);
      log(`container ${target.containerName} started (volume ${containerVolumeName(target)})`);
    } else {
      await createEndpointTarget(target, recordOwnership);
      log(`created isolated database ${target.database} and role ${target.role} on the provided server`);
    }

    await waitForPostgres(credentialsFor(target), `Isolated PostgreSQL ${target.database}`);
    log("isolated PostgreSQL answers SELECT 1");

    await requireFreePort(LIVE_API_HOST, LIVE_API_PORT, "API");
    await requireFreePort(LIVE_WEB_HOST, LIVE_WEB_PORT, "Web host");

    cleanWebAssets();
    buildProject(API_PROJECT);
    buildProject(WEB_PROJECT);

    const api = startHost("API", API_PROJECT, LIVE_API_HOST, LIVE_API_PORT, {
      ConnectionStrings__LacunaAuto: connectionStringFor(target),
      Observability__Otlp__Endpoint: "",
    });
    recordProcessPid("apiProcessPid", api.pid as number);
    await waitForHttpOk(new URL("api/listings", liveApiOrigin()).toString(), "The API", 180_000);
    log(`API is live at ${liveApiOrigin()} and applied the migrations plus the Development seed`);

    const inserted = await insertFixtureRows(credentialsFor(target), LIVE_FIXTURE_ROWS);
    log(
      `fixture rows written: ${inserted.insertedRows} rows ` +
      `(database now ${inserted.publishedRows} published / ${inserted.unpublishedRows} unpublished)`,
    );
    const counts = await readCatalogCounts(credentialsFor(target));
    if (counts.publishedRows !== publishedRows().length || counts.unpublishedRows !== unpublishedRows().length) {
      throw new Error(
        `The isolated database holds ${counts.publishedRows} published and ${counts.unpublishedRows} unpublished rows, ` +
        `expected ${publishedRows().length} and ${unpublishedRows().length}.`,
      );
    }

    const web = startHost("Web", WEB_PROJECT, LIVE_WEB_HOST, LIVE_WEB_PORT, {
      ListingsApi__BaseUrl: liveApiOrigin(),
    });
    recordProcessPid("webProcessPid", web.pid as number);
    await waitForHttpOk(liveWebOrigin(), "The Web host", 180_000);
    log(`Web host is live at ${liveWebOrigin()} and forwards to ${liveApiOrigin()}`);

    await verifyCatalogThroughTheWebProxy();
    const summary = liveCatalogSummary();
    log(`catalog guard passed: ${JSON.stringify(summary)}`);

    const descriptor: LiveRunDescriptor = readLiveDescriptor() as LiveRunDescriptor;
    writeLiveDescriptor({ ...descriptor, catalog: summary });

    // A short settling pause is not a readiness wait here: every readiness signal above was polled.
    // This only lets the API's own startup logs finish so a failure log is complete.
    await sleep(250);
  } catch (error) {
    log(`setup failed: ${(error as Error).message}`);
    log("cleaning up only the resources this run created");
    try {
      await teardownLiveRun("setup-failure");
    } catch (cleanupError) {
      // The setup error is the reason this run stopped; a cleanup failure is reported alongside it
      // rather than replacing it, so the reason a run refused is never lost.
      throw new Error(
        `${(error as Error).message}\nCleanup of this run also failed: ${(cleanupError as Error).message}`,
      );
    }

    throw error;
  }
};

export default main;

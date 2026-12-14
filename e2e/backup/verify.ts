// The automated listings backup verification: `cd e2e && npm run test:backup-restore`.
//
// What it does, in order:
//   1. starts its own throwaway PostgreSQL 17 container, volume, role and databases, named from a
//      fresh run id and labelled with that run id;
//   2. lets the real API create the schema, so the source carries exactly the tracked EF migrations
//      and the real EF history columns;
//   3. replaces the Development seed rows with synthetic fixture rows and sets both identity
//      sequences to known values;
//   4. backs that source up with the container's own pg_dump, checks the archive's table of contents
//      against the fixed schema contract, and writes an archive plus manifest it reserved with O_EXCL;
//   5. restores it into a second fresh database on the same verified endpoint and compares everything:
//      every listing row, every photo row with its id, the migration history, the catalog, both
//      sequences including is_called, and the catalog fingerprint;
//   6. proves the restored identity is really usable by generating the next listing id and the next
//      photo id, then runs the API in Production against the restored database and checks the public
//      contracts (published ids, hidden ids 404, ordered photos and cover, facets, pagination);
//   7. proves the source was not changed by any of it;
//   8. runs the failure paths: an output that already exists, an incomplete archive, a truncated
//      archive, an archive that is not an archive at all, a malformed manifest, a source that is not
//      the listings schema, an existing destination, a non-local endpoint, a wrong port mapping;
//   9. removes only what this run created, proves it is gone, and writes a run-specific proof file.
//
// It never touches the repository's Development database, its Development container or the ports those
// use. It needs docker (the context Docker itself selects, checked to be a local socket, with
// postgres:17-alpine already present) and dotnet.
import * as fs from "node:fs";
import * as path from "node:path";
import type { ChildProcess } from "node:child_process";
import {
  BACKUP_API_HOST,
  BACKUP_API_PORT,
  BACKUP_PG_HOST,
  BACKUP_PG_PORT,
  E2E_DIR,
  EXPECTED_SERVER_MAJOR,
  MAINTENANCE_DATABASE_NAME,
  POSTGRES_IMAGE,
  REPO_ROOT,
  RESTORE_DATABASE_PREFIX,
  SOURCE_DATABASE_PREFIX,
  SUITE_FORBIDDEN_DATABASE_NAMES,
  SYSTEM_DATABASE_NAMES,
  artifactsDirectoryFor,
  containerNameFor,
  containerStagingDirectoryFor,
  createIsolatedPassword,
  createRunId,
  restoreDatabaseName,
  roleNameFor,
  scratchDatabaseName,
  sourceDatabaseName,
  takenDatabaseName,
  volumeNameFor,
} from "./config.ts";
import { EXPECTED_SEQUENCES, MIGRATION_HISTORY_TABLE, archiveExpectations, readTrackedMigrationIds } from "./contract.ts";
import {
  decideArchive,
  parseArchiveToc,
  refuseDatabaseName,
  refuseNonLocalEndpoint,
  survivingDatabaseProblems,
  unownedBackupResources,
  validateSchemaContract,
  type BackupManifest,
  type BackupOwnership,
} from "./guards.ts";
import {
  compareSnapshots,
  connect,
  createDatabase,
  databaseExists,
  databasesMatchingPrefixes,
  deleteAllListingRows,
  dropDatabase,
  inspectSchema,
  insertFixtureRows,
  probeNextListingId,
  probeNextPhotoId,
  readSequenceStateOf,
  serverVersionOf,
  setSequenceValue,
  sha256OfFile,
  snapshotDatabase,
  type Credentials,
  type DatabaseSnapshot,
} from "./store.ts";
import {
  containerExists,
  dumpArchive,
  listArchive,
  removeEmptyStagingDirectories,
  requireLocalDocker,
  requirePublishedPort,
  resolveContainerTools,
  restoreArchive,
  startIsolatedCluster,
  stopIsolatedCluster,
  volumeExists,
  type ClusterOwnership,
  type ContainerTools,
  type IsolatedCluster,
} from "./tools.ts";
import { backupListings, restoreListings, type BackupResult, type StagingPaths } from "./workflow.ts";
import { commandExists, httpGetJson, isPortOpen, runCapture, sleep, startProcess, waitForHttpOk, waitForPortClosed } from "../live/setup/process-tools.ts";
import {
  FIXTURE_LISTING_SEQUENCE_VALUE,
  FIXTURE_LISTINGS,
  FIXTURE_PHOTOS,
  FIXTURE_PHOTO_SEQUENCE_VALUE,
  EXPECTED_NEXT_LISTING_ID,
  EXPECTED_NEXT_PHOTO_ID,
  PROBE_PHOTO_POSITION,
  PROBE_PHOTO_URL,
  fixtureIds,
  fixtureListing,
  hiddenFixtureIds,
  hiddenOnlyLocations,
  hiddenOnlyMakes,
  hiddenPhotoReferences,
  orderedPhotosOf,
  publishedFixtureIds,
  publishedFixtureWithASingletonPhoto,
  publishedFixtureWithNoPicture,
  publishedFixtureWithOnlyALegacyReference,
  publishedFixtureWithOrderedPhotos,
  publishedProbeListingId,
} from "./fixture.ts";

// ---------------------------------------------------------------------------
// Recorded result
// ---------------------------------------------------------------------------

type Check = { name: string; ok: boolean; detail: string };

const _checks: Check[] = [];
const _startedUtc = new Date().toISOString();
let _stage = "startup";

const record = (name: string, ok: boolean, detail: string): void => {
  _checks.push({ name, ok, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail.length > 0 ? ` - ${detail}` : ""}`);
};

const requireThat = (condition: boolean, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

const runCase = async (name: string, body: () => Promise<string>): Promise<void> => {
  try {
    record(name, true, await body());
  } catch (error) {
    record(name, false, (error as Error).message);
  }
};

// A refusal is only a refusal if it happened for the reason the case is about. A case that merely
// observes "something threw" would pass on an unrelated failure and prove nothing.
const expectRefusal = async (label: string, attempt: () => Promise<unknown>, expectedReason: RegExp): Promise<string> => {
  let failure: string | null = null;
  try {
    await attempt();
  } catch (error) {
    failure = (error as Error).message;
  }

  if (failure === null) {
    throw new Error(`${label} was accepted when it had to be refused.`);
  }

  requireThat(expectedReason.test(failure),
    `${label} was refused, but for a reason this case is not about. Expected ${String(expectedReason)}, got: ${failure.slice(0, 400)}`);

  return `refused as expected (${expectedReason.source}): ${failure.slice(0, 360)}`;
};

// ---------------------------------------------------------------------------
// Run state. Everything this run may remove is listed here, and only from here.
// ---------------------------------------------------------------------------

const _runId = createRunId();
const _runDir = artifactsDirectoryFor(_runId);
const _containerName = containerNameFor(_runId);
const _volumeName = volumeNameFor(_runId);
const _role = roleNameFor(_runId);
const _password = createIsolatedPassword();
const _sourceDatabase = sourceDatabaseName(_runId);
const _restoredDatabase = restoreDatabaseName(_runId);
const _stagingDirectory = containerStagingDirectoryFor(_runId);
const _staging: StagingPaths = {
  directory: _stagingDirectory,
  dumpFile: `${_stagingDirectory}/archive.dump`,
  listFile: `${_stagingDirectory}/list.dump`,
  restoreFile: `${_stagingDirectory}/restore.dump`,
};
const _caseStaging: StagingPaths = {
  directory: `${_stagingDirectory}/cases`,
  dumpFile: `${_stagingDirectory}/cases/archive.dump`,
  listFile: `${_stagingDirectory}/cases/list.dump`,
  restoreFile: `${_stagingDirectory}/cases/restore.dump`,
};

let _cluster: IsolatedCluster | null = null;
// What this run really created inside Docker. A container or volume that was already there, or that this
// run never started, is never removed - and never reported as removed either.
let _clusterOwnership: ClusterOwnership = { containerCreatedByThisRun: false, volumeCreatedByThisRun: false };
let _tools: ContainerTools | null = null;
let _maintenance: Credentials | null = null;
let _apiProcess: ChildProcess | null = null;
let _apiPort = 0;
let _databasesCreated: string[] = [];
// The databases this harness created itself, outside any workflow call. They stay this run's to drop no
// matter what a workflow call reports next; a database a workflow call created and rolled back is not.
let _harnessDatabasesCreated: string[] = [];
let _filesCreated: string[] = [];
const _owned = unownedBackupResources();
const _dropNotes: string[] = [];
const _apiLogFiles: string[] = [];

const maintenance = (): Credentials => {
  requireThat(_maintenance !== null, "the isolated cluster is not started.");
  return _maintenance as Credentials;
};

const tools = (): ContainerTools => {
  requireThat(_tools !== null, "the container tools are not resolved.");
  return _tools as ContainerTools;
};

const cluster = (): IsolatedCluster => {
  requireThat(_cluster !== null, "the isolated cluster is not started.");
  return _cluster as IsolatedCluster;
};

const credentialsFor = (database: string): Credentials =>
  ({ host: BACKUP_PG_HOST, port: cluster().hostPort, database, role: _role, password: _password });

// The workflow owns the set it hands over. It adds the destination database it created, and after a
// rollback it proved it names the same set again without that destination. Unioning the handed-over names
// here would keep claiming a database the workflow already dropped, and the teardown below would then
// report the same drop a second time - or, worse, try to drop a database somebody else created under that
// name in the meantime. Names this harness created on its own are added back on top of the authoritative
// set, so a workflow rollback can never make this run forget its own database.
const rememberOwnership = (ownership: BackupOwnership): void => {
  for (const filePath of ownership.filesWritten) {
    if (!_filesCreated.includes(filePath)) {
      _filesCreated.push(filePath);
    }
  }

  _databasesCreated = ownership.databasesCreated.filter(name => name.length > 0);
  for (const database of _harnessDatabasesCreated) {
    if (!_databasesCreated.includes(database)) {
      _databasesCreated.push(database);
    }
  }

  _owned.databasesCreated = [..._databasesCreated];
  _owned.filesWritten = [..._filesCreated];
  _owned.containerName = ownership.containerName;
  _owned.volumeName = ownership.volumeName;
};

const createOwnedDatabase = async (database: string): Promise<void> => {
  requireThat((await databaseExists(maintenance(), database)) === false,
    `database '${database}' already exists; this run refuses to take over a database it did not create.`);
  await createDatabase(maintenance(), database, _role);
  if (!_databasesCreated.includes(database)) {
    _databasesCreated.push(database);
  }

  if (!_harnessDatabasesCreated.includes(database)) {
    _harnessDatabasesCreated.push(database);
  }

  _owned.databasesCreated = [..._databasesCreated];
};

const dropOwnedDatabase = async (database: string): Promise<void> => {
  if (!_databasesCreated.includes(database)) {
    _dropNotes.push(`kept, never owned: ${database}`);
    return;
  }

  try {
    if (await databaseExists(maintenance(), database)) {
      await dropDatabase(maintenance(), database);
    }

    _databasesCreated = _databasesCreated.filter(name => name !== database);
    _harnessDatabasesCreated = _harnessDatabasesCreated.filter(name => name !== database);
    _owned.databasesCreated = [..._databasesCreated];
    _dropNotes.push((await databaseExists(maintenance(), database)) ? `NOT dropped: ${database}` : `dropped: ${database}`);
  } catch (error) {
    _dropNotes.push(`could NOT be dropped: ${database} (${(error as Error).message})`);
  }
};

const createOwnedFile = (filePath: string, content: string | Buffer): string => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { flag: "wx" });
  if (!_filesCreated.includes(filePath)) {
    _filesCreated.push(filePath);
  }

  return filePath;
};

// ---------------------------------------------------------------------------
// The synthetic catalog and the public contracts it must produce
// ---------------------------------------------------------------------------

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

type ApiPage = { items: ApiCard[]; page: number; pageSize: number; totalCount: number; totalPages: number };
type ApiDetails = ApiCard & { publicPhone?: string; images: Array<{ position: number; url: string }> };

const coverOf = (id: number): string | null => {
  const photos = orderedPhotosOf(id);
  return photos.length > 0 ? photos[0].url : fixtureListing(id).imageUrl;
};

// PostgreSQL's char(3) and the empty-string-or-null columns are compared after trimming, because that
// is the difference between a stored value and a reported one - nothing else may differ.
const text = (value: string | null | undefined): string => (value === null || value === undefined ? "" : String(value).trim());

const compareCard = (card: ApiCard, id: number): string[] => {
  const expected = fixtureListing(id);
  const problems: string[] = [];
  const check = (label: string, actual: unknown, want: unknown): void => {
    if (String(actual ?? "").trim() !== String(want ?? "").trim()) {
      problems.push(`${label} '${String(actual)}' != '${String(want)}'`);
    }
  };

  check("id", card.id, id);
  check("make", card.make, expected.make);
  check("model", card.model, expected.model);
  check("trim", card.trimOrVariant, expected.trimOrVariant);
  check("year", card.year, expected.year);
  check("price", Number(card.price).toFixed(2), expected.price);
  check("currency", card.originalCurrencyCode, expected.currency);
  check("mileage", card.mileage, expected.mileage);
  check("fuel", card.fuelType, expected.fuelType);
  check("transmission", card.transmission, expected.transmission);
  check("body", card.bodyType, expected.bodyType);
  check("location", card.location, expected.location);
  check("cover", card.imageUrl, coverOf(id));
  check("isNew", card.isNew, expected.isNew);
  return problems;
};

const compareDetails = (details: ApiDetails, id: number): string[] => {
  const problems = compareCard(details, id);
  const expectedImages = JSON.stringify(orderedPhotosOf(id).map(photo => ({ position: photo.position, url: photo.url })));
  if (JSON.stringify(details.images) !== expectedImages) {
    problems.push(`images ${JSON.stringify(details.images)} != ${expectedImages}`);
  }

  if (text(details.publicPhone) !== text(fixtureListing(id).publicPhone)) {
    problems.push(`publicPhone '${String(details.publicPhone)}' != '${String(fixtureListing(id).publicPhone)}'`);
  }

  return problems;
};

// ---------------------------------------------------------------------------
// The API: built once, started twice against two databases, stopped both times
// ---------------------------------------------------------------------------

const DENIED_API_ENV = /^(ConnectionStrings__|ASPNETCORE_|DOTNET_ENVIRONMENT|Serilog__|Observability__|Seq|PG|PSQL|LIVE_E2E_|BACKUP_E2E_|LACUNA_BACKUP_)/i;
const DENIED_SECRET_HINT = /(PASSWORD|SECRET|TOKEN|CREDENTIAL|API_KEY|ACCESS_KEY|SIGNING_KEY)/i;

const buildApi = (): string => {
  requireThat(commandExists("dotnet"), "dotnet was not found on PATH, so the API cannot be built or started.");
  const project = path.join(REPO_ROOT, "src", "LacunaAuto.Api", "LacunaAuto.Api.csproj");
  const built = runCapture("dotnet", ["build", project, "--nologo", "-v", "quiet"], REPO_ROOT, 600_000);
  requireThat(built.code === 0, `dotnet build failed (exit ${built.code}): ${built.stderr.trim() || built.stdout.trim()}`);

  const dll = path.join(REPO_ROOT, "src", "LacunaAuto.Api", "bin", "Debug", "net10.0", "LacunaAuto.Api.dll");
  requireThat(fs.existsSync(dll), `the build did not produce ${dll}.`);
  return dll;
};

// Nothing inherited - no account configuration, no connection string, no PostgreSQL client setting, no
// secret - reaches the API this verification starts.
const apiEnvironment = (database: string): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !DENIED_API_ENV.test(key) && !DENIED_SECRET_HINT.test(key)) {
      env[key] = value;
    }
  }

  env.Observability__Otlp__Endpoint = "";
  return env;
};

const readTail = (filePath: string): string =>
  fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8").split(/\r?\n/).slice(-12).join(" | ").slice(0, 800) : "";

const startApi = async (dll: string, database: string, environment: string): Promise<void> => {
  let port = BACKUP_API_PORT;
  while (port <= BACKUP_API_PORT + 10 && await isPortOpen(BACKUP_API_HOST, port)) {
    port += 1;
  }

  requireThat(port <= BACKUP_API_PORT + 10, `no free API port between ${BACKUP_API_PORT} and ${BACKUP_API_PORT + 10}; nothing is reused.`);
  _apiPort = port;

  const stdoutFile = path.join(_runDir, `api-${environment}-${port}.log`);
  const stderrFile = path.join(_runDir, `api-${environment}-${port}.err.log`);
  _apiLogFiles.push(stdoutFile, stderrFile);
  const out = fs.openSync(stdoutFile, "wx");
  const err = fs.openSync(stderrFile, "wx");

  _apiProcess = startProcess("dotnet", [dll], {
    cwd: path.dirname(dll),
    env: {
      ...apiEnvironment(database),
      ASPNETCORE_ENVIRONMENT: environment,
      ASPNETCORE_URLS: `http://${BACKUP_API_HOST}:${port}`,
      ASPNETCORE_CONTENTROOT: path.dirname(dll),
      ConnectionStrings__LacunaAuto: `Host=${BACKUP_PG_HOST};Port=${cluster().hostPort};Database=${database};Username=${_role};Password=${_password}`,
    },
    stdio: ["ignore", out, err],
  });
  fs.closeSync(out);
  fs.closeSync(err);

  try {
    await waitForHttpOk(`http://${BACKUP_API_HOST}:${port}/api/listings`, `API (${environment}) against '${database}'`, 120_000);
  } catch (error) {
    const output = readTail(stderrFile) || readTail(stdoutFile);
    throw new Error(`${(error as Error).message}${output.length > 0 ? ` | API output: ${output}` : ""}`);
  }
};

const stopApi = async (label: string): Promise<string> => {
  const running = _apiProcess;
  const port = _apiPort;
  _apiProcess = null;

  if (running === null || running.exitCode !== null) {
    return `${label}: the process had already exited`;
  }

  running.kill("SIGTERM");
  for (let attempt = 0; attempt < 40 && running.exitCode === null; attempt += 1) {
    await sleep(250);
  }

  if (running.exitCode === null) {
    running.kill("SIGKILL");
  }

  await waitForPortClosed(BACKUP_API_HOST, port, `${label}`, 30_000);
  return `${label}: stopped, port ${port} released`;
};

// ---------------------------------------------------------------------------
// Public contracts over the restored database
// ---------------------------------------------------------------------------

const verifyApi = async (): Promise<void> => {
  const published = publishedFixtureIds();
  const url = (route: string): string => `http://${BACKUP_API_HOST}:${_apiPort}${route}`;
  const body = async <T>(route: string, expectStatus = 200): Promise<T> => {
    const response = await httpGetJson<T>(url(route));
    requireThat(response.status === expectStatus, `GET ${route} returned HTTP ${response.status}, expected ${expectStatus}.`);
    if (expectStatus === 200) {
      requireThat(response.body !== null, `GET ${route} returned no JSON body.`);
      return response.body as T;
    }

    // A 404 may carry a problem document or nothing at all; only its status is asserted.
    return response.body as T;
  };

  const cards = await body<ApiCard[]>("/api/listings");
  requireThat(JSON.stringify(cards.map(card => card.id)) === JSON.stringify(published),
    `/api/listings reported ${cards.map(card => card.id).join(", ")}, the published fixtures are ${published.join(", ")}.`);
  const cardProblems = cards.flatMap(card => compareCard(card, card.id).map(problem => `#${card.id} ${problem}`));
  requireThat(cardProblems.length === 0, cardProblems.join(" | "));

  const details = new Map<number, ApiDetails>();
  for (const id of published) {
    const reported = await body<ApiDetails>(`/api/listings/${id}`);
    details.set(id, reported);
    const problems = compareDetails(reported, id);
    requireThat(problems.length === 0, `GET /api/listings/${id}: ${problems.join(" | ")}`);
  }

  for (const id of hiddenFixtureIds()) {
    await body<unknown>(`/api/listings/${id}`, 404);
  }

  const page = await body<ApiPage>("/api/listings/page?page=1&pageSize=24");
  requireThat(page.totalCount === published.length, `page totalCount ${page.totalCount} != ${published.length} published listings.`);
  requireThat(JSON.stringify(page.items.map(card => card.id)) === JSON.stringify(published),
    `page items ${page.items.map(card => card.id).join(", ")} are not the published fixtures.`);

  const makes = (await body<string[]>("/api/listings/makes")).map(make => make.toLowerCase()).sort();
  const expectedMakes = [...new Set(published.map(id => fixtureListing(id).make.toLowerCase()))].sort();
  requireThat(JSON.stringify(makes) === JSON.stringify(expectedMakes), `makes ${makes.join(", ")} != ${expectedMakes.join(", ")}.`);
  for (const hiddenMake of hiddenOnlyMakes()) {
    requireThat(!makes.includes(hiddenMake), `the makes facet reports '${hiddenMake}', which only hidden fixtures have.`);
  }

  const locations = (await body<string[]>("/api/listings/locations")).map(location => location.toLowerCase());
  for (const hiddenLocation of hiddenOnlyLocations()) {
    requireThat(!locations.includes(hiddenLocation), `the locations facet reports '${hiddenLocation}', which only hidden fixtures have.`);
  }

  requireThat(publishedFixtureWithOrderedPhotos().length > 0, "the fixture has no multi-photo listing to verify.");
  for (const row of publishedFixtureWithOrderedPhotos()) {
    const reported = details.get(row.id) as ApiDetails;
    const expected = orderedPhotosOf(row.id);
    requireThat(reported.images.length === expected.length, `listing ${row.id} reported ${reported.images.length} photos, expected ${expected.length}.`);
    requireThat(reported.images[0].url === expected[0].url, `listing ${row.id} does not put its own first photo first.`);
  }

  for (const row of publishedFixtureWithOnlyALegacyReference()) {
    const reported = details.get(row.id) as ApiDetails;
    requireThat(reported.imageUrl === row.imageUrl && reported.images.length === 0,
      `listing ${row.id} should fall back to its stored singleton reference, got '${String(reported.imageUrl)}' with ${reported.images.length} photos.`);
  }

  for (const row of publishedFixtureWithASingletonPhoto()) {
    const reported = details.get(row.id) as ApiDetails;
    requireThat(reported.imageUrl === orderedPhotosOf(row.id)[0].url && reported.images.length === 1, `listing ${row.id} should show its single photo.`);
  }

  for (const row of publishedFixtureWithNoPicture()) {
    const reported = details.get(row.id) as ApiDetails;
    requireThat(reported.imageUrl === null && reported.images.length === 0, `listing ${row.id} should show no image at all.`);
  }

  const leaked = hiddenPhotoReferences().filter(reference => cards.some(card => card.imageUrl === reference));
  requireThat(leaked.length === 0, `published cards reference hidden listings' photos: ${leaked.join(", ")}.`);
};

// ---------------------------------------------------------------------------
// Main flow
// ---------------------------------------------------------------------------

const main = async (): Promise<void> => {
  let backup: BackupResult | null = null;
  let sourceSnapshot: DatabaseSnapshot | null = null;
  let restoredSnapshot: DatabaseSnapshot | null = null;
  let fatal: string | null = null;

  fs.mkdirSync(_runDir, { recursive: true });

  try {
    _stage = "prerequisites";
    const dockerVersion = requireLocalDocker();
    const image = runCapture("docker", ["image", "inspect", "--format", "{{.Id}}", POSTGRES_IMAGE], E2E_DIR, 60_000);
    requireThat(image.code === 0, `the verification expects '${POSTGRES_IMAGE}' to be present locally: ${image.stderr.trim()}`);
    record("prerequisites", true, `docker ${dockerVersion}; image ${POSTGRES_IMAGE}; run ${_runId}`);

    _stage = "isolated cluster";
    requireThat(!containerExists(_containerName), `container '${_containerName}' already exists; this run refuses to use a container it did not create.`);
    requireThat(!volumeExists(_volumeName), `volume '${_volumeName}' already exists; this run refuses to use a volume it did not create.`);
    requireThat(!(await isPortOpen(BACKUP_PG_HOST, BACKUP_PG_PORT)), `port ${BACKUP_PG_PORT} is already in use; nothing is reused.`);

    _cluster = { containerName: _containerName, volumeName: _volumeName, runId: _runId, role: _role, password: _password, hostPort: BACKUP_PG_PORT };
    _owned.containerName = _containerName;
    _owned.volumeName = _volumeName;
    _maintenance = credentialsFor(MAINTENANCE_DATABASE_NAME);

    const envFile = path.join(_runDir, "pg.env");
    try {
      _clusterOwnership = startIsolatedCluster(_cluster, envFile);
      let version = "";
      for (let attempt = 0; attempt < 60 && version.length === 0; attempt += 1) {
        try {
          version = await serverVersionOf(maintenance());
        } catch {
          await sleep(1_000);
        }
      }

      requireThat(version.length > 0, "the isolated PostgreSQL never became reachable on the published loopback port.");
      requirePublishedPort(_containerName, cluster().hostPort);
      _tools = resolveContainerTools(_containerName);
      record("isolated cluster", true,
        `${_containerName} published 127.0.0.1:${cluster().hostPort} -> container port 5432, ${POSTGRES_IMAGE}, server ${version}, ${tools().pgDumpVersion}`);

      // The instance this run started must hold nothing but the databases PostgreSQL itself creates.
      // postgres, template0 and template1 are normal and expected here: what is refused is any other
      // database, and any of this run's own names being already taken by somebody else.
      const initialDatabases = await databasesMatchingPrefixes(maintenance(), [""]);
      requireThat(JSON.stringify(initialDatabases) === JSON.stringify([...SYSTEM_DATABASE_NAMES]),
        `the instance this run started reports ${initialDatabases.join(", ")}; this run expects exactly ` +
        `${SYSTEM_DATABASE_NAMES.join(", ")} and refuses a database it did not create.`);

      for (const planned of [_sourceDatabase, _restoredDatabase, scratchDatabaseName(_runId), takenDatabaseName(_runId)]) {
        requireThat(!initialDatabases.includes(planned), `'${planned}' already exists on the isolated instance.`);
        requireThat(!SUITE_FORBIDDEN_DATABASE_NAMES.includes(planned),
          `'${planned}' is a name this suite never uses (a cluster database or the Development database).`);
        requireThat(refuseDatabaseName(planned, [SOURCE_DATABASE_PREFIX, RESTORE_DATABASE_PREFIX], "this run's database name").length === 0,
          `'${planned}' is not an allowed database name for this run.`);
      }

      record("isolated databases", true,
        `the fresh instance holds only ${initialDatabases.join(", ")}; this run's names ${_sourceDatabase} and ${_restoredDatabase} were free`);
    } finally {
      // The password now lives in the container's own environment, not in this file.
      fs.rmSync(envFile, { force: true });
    }

    _stage = "schema from the tracked EF migrations";
    await createOwnedDatabase(_sourceDatabase);
    const dll = buildApi();
    record("api build", true, path.relative(REPO_ROOT, dll));
    await startApi(dll, _sourceDatabase, "Development");
    record("schema from the tracked EF migrations", true, await stopApi("Development API (applied the migrations)"));

    _stage = "synthetic fixture";
    await deleteAllListingRows(credentialsFor(_sourceDatabase));
    const written = await insertFixtureRows(credentialsFor(_sourceDatabase), FIXTURE_LISTINGS, FIXTURE_PHOTOS);
    await setSequenceValue(credentialsFor(_sourceDatabase), "vehicle_listings", "id", FIXTURE_LISTING_SEQUENCE_VALUE);
    await setSequenceValue(credentialsFor(_sourceDatabase), "listing_images", "id", FIXTURE_PHOTO_SEQUENCE_VALUE);
    sourceSnapshot = await snapshotDatabase(credentialsFor(_sourceDatabase));
    const listingSequence = await readSequenceStateOf(credentialsFor(_sourceDatabase), "vehicle_listings", "id");
    const photoSequence = await readSequenceStateOf(credentialsFor(_sourceDatabase), "listing_images", "id");
    requireThat(JSON.stringify(sourceSnapshot.data.listings.map(row => row.id)) === JSON.stringify(fixtureIds()), "the source listings are not the fixture ids.");
    requireThat(sourceSnapshot.data.counts.listingPhotos === FIXTURE_PHOTOS.length, `the source holds ${sourceSnapshot.data.counts.listingPhotos} photos.`);
    requireThat(listingSequence?.lastValue === String(FIXTURE_LISTING_SEQUENCE_VALUE), `the listing sequence is ${String(listingSequence?.lastValue)}.`);
    requireThat(photoSequence?.lastValue === String(FIXTURE_PHOTO_SEQUENCE_VALUE), `the photo sequence is ${String(photoSequence?.lastValue)}.`);
    requireThat(JSON.stringify(sourceSnapshot.data.migrations.map(row => row.migrationId)) === JSON.stringify(readTrackedMigrationIds()),
      "the source migration history is not the tracked migrations.");
    record("synthetic fixture", true,
      `${written.listings} listings and ${written.photos} photo references written, Development seed rows removed, sequences set to ${FIXTURE_LISTING_SEQUENCE_VALUE}/${FIXTURE_PHOTO_SEQUENCE_VALUE}`);

    _stage = "backup";
    backup = await backupListings({
      runId: _runId,
      source: credentialsFor(_sourceDatabase),
      allowedSourcePrefixes: [SOURCE_DATABASE_PREFIX],
      archivePath: path.join(_runDir, "listings.dump"),
      tools: tools(),
      staging: _staging,
      ownership: _owned,
      recordOwnership: rememberOwnership,
      expectedMigrations: readTrackedMigrationIds(),
    });
    createOwnedFile(path.join(_runDir, "archive-toc.txt"), backup.tocText);
    requireThat(sha256OfFile(backup.archivePath) === backup.manifest.archive.sha256, "the archive hash does not match the manifest.");
    record("backup", true, `${path.relative(E2E_DIR, backup.archivePath)} (${backup.manifest.archive.bytes} bytes, sha256 ${backup.manifest.archive.sha256.slice(0, 16)}..., ${backup.archiveEntries} archive records, all of them listings objects)`);

    _stage = "restore";
    // The restore creates its own destination and refuses one that already exists: pre-creating it here
    // would make the run refuse its own database and leave a database nothing owns.
    const restored = await restoreListings({
      target: credentialsFor(_restoredDatabase),
      maintenance: maintenance(),
      ownerRole: _role,
      archivePath: backup.archivePath,
      tools: tools(),
      staging: _staging,
      ownership: _owned,
      recordOwnership: rememberOwnership,
      expectedMigrations: readTrackedMigrationIds(),
    });
    restoredSnapshot = restored.restoredSnapshot;
    requireThat(restored.database === _restoredDatabase, "the restore reported a different destination.");
    record("restore", true, `into ${_restoredDatabase} on the same verified endpoint, ${restored.archiveEntries} records applied in one transaction`);

    _stage = "restored comparison";
    const differences = compareSnapshots(sourceSnapshot, restoredSnapshot);
    requireThat(differences.length === 0, `the restored database differs from the source: ${differences.join(" | ")}`);
    const sequenceNames = restoredSnapshot.data.sequences.map(sequence => sequence.name).sort();
    requireThat(JSON.stringify(sequenceNames) === JSON.stringify([...EXPECTED_SEQUENCES]), `the restored sequences are ${sequenceNames.join(", ")}.`);
    for (const expected of sourceSnapshot.data.sequences) {
      const actual = restoredSnapshot.data.sequences.find(sequence => sequence.name === expected.name);
      requireThat(JSON.stringify(actual) === JSON.stringify(expected), `sequence '${expected.name}' state differs from the source.`);
    }

    record("restored comparison", true,
      `${restoredSnapshot.data.counts.listingsTotal} listings, ${restoredSnapshot.data.counts.listingPhotos} photo references with their ids, ` +
      `${restoredSnapshot.data.migrations.length} ${MIGRATION_HISTORY_TABLE} rows, ${restoredSnapshot.schema.indexes.length} indexes, ` +
      `${restoredSnapshot.schema.constraints.length} constraints, both sequences incl. is_called, fingerprint ${restoredSnapshot.fingerprint.slice(0, 12)}...`);

    _stage = "generated ids";
    const nextListingId = await probeNextListingId(credentialsFor(_restoredDatabase), { make: "Probe", model: "Identity", year: 2026, price: "1.00", currency: "USD", mileage: 0 });
    requireThat(nextListingId === EXPECTED_NEXT_LISTING_ID, `the restored database generated listing id ${nextListingId}, expected ${EXPECTED_NEXT_LISTING_ID}.`);
    const nextPhotoId = await probeNextPhotoId(credentialsFor(_restoredDatabase), publishedProbeListingId(), PROBE_PHOTO_POSITION, PROBE_PHOTO_URL);
    requireThat(nextPhotoId === EXPECTED_NEXT_PHOTO_ID, `the restored database generated photo id ${nextPhotoId}, expected ${EXPECTED_NEXT_PHOTO_ID}.`);
    const afterProbe = await snapshotDatabase(credentialsFor(_restoredDatabase));
    const probeDifferences = compareSnapshots(sourceSnapshot, afterProbe, { includeSequences: false });
    requireThat(probeDifferences.length === 0, `after the id probes the restored data no longer matches the source: ${probeDifferences.join(" | ")}`);
    record("generated ids", true,
      `next listing id ${nextListingId} and next photo id ${nextPhotoId} came from the restored sequences; probe rows removed, all other data unchanged`);

    _stage = "API against the restored database";
    await startApi(dll, _restoredDatabase, "Production");
    await verifyApi();
    const stopped = await stopApi("Production API (read the restored database)");
    const untouched = compareSnapshots(restoredSnapshot, await snapshotDatabase(credentialsFor(_restoredDatabase)), { includeSequences: false });
    requireThat(untouched.length === 0, `the API changed the restored database: ${untouched.join(" | ")}`);
    record("API against the restored database", true, `${stopped}; the API left the restored database unchanged`);

    _stage = "source unchanged";
    const sourceDifferences = compareSnapshots(sourceSnapshot, await snapshotDatabase(credentialsFor(_sourceDatabase)));
    requireThat(sourceDifferences.length === 0, `the source changed during the verification: ${sourceDifferences.join(" | ")}`);
    record("source unchanged", true, "the source snapshot at the end is identical to the snapshot the backup was taken from, both sequences included");

    _stage = "failure paths";
    await failurePaths(backup, sourceSnapshot as DatabaseSnapshot);
  } catch (error) {
    fatal = `${_stage}: ${(error as Error).message}`;
    record(`fatal at ${_stage}`, false, (error as Error).message);
  }

  const cleanup = await cleanUp(backup);
  const cleanupProblems = (cleanup.problems as string[]) ?? [];
  record("cleanup", cleanupProblems.length === 0,
    cleanupProblems.length === 0
      ? `${cleanup.container}; ${cleanup.volume}; databases: ${(cleanup.databases as string[]).join(", ") || "none created"}; ${(cleanup.leftovers as string[]).length === 0 ? "no leftover archive, partial, manifest or staging directory" : `leftovers: ${(cleanup.leftovers as string[]).join(", ")}`}`
      : cleanupProblems.join(" | ").slice(0, 700));

  writeReport(cleanup, fatal);

  const failed = _checks.filter(check => !check.ok);
  if (fatal !== null || failed.length > 0 || cleanupProblems.length > 0) {
    console.error(
      `verification failed (${failed.length} failed check(s), ${cleanupProblems.length} cleanup problem(s)). ` +
      `Proof: ${path.join(_runDir, "run-verification.json")}`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(`verification passed (${_checks.length} checks). Proof: ${path.join(_runDir, "run-verification.json")}`);
};

// ---------------------------------------------------------------------------
// Failure paths. Each builds its own run-owned input, and none of them touches the verified backup,
// the source or anything this run does not own.
// ---------------------------------------------------------------------------

const attemptBackup = (source: Credentials, archivePath: string, extraDumpArguments: string[] = []): Promise<BackupResult> =>
  backupListings({
    runId: _runId,
    source,
    allowedSourcePrefixes: [SOURCE_DATABASE_PREFIX],
    archivePath,
    tools: tools(),
    staging: _caseStaging,
    ownership: _owned,
    recordOwnership: rememberOwnership,
    expectedMigrations: readTrackedMigrationIds(),
    extraDumpArguments,
  });

const attemptRestore = (archivePath: string, destination: string): Promise<unknown> =>
  restoreListings({
    target: credentialsFor(destination),
    maintenance: maintenance(),
    ownerRole: _role,
    archivePath,
    tools: tools(),
    staging: _caseStaging,
    ownership: _owned,
    recordOwnership: rememberOwnership,
    expectedMigrations: readTrackedMigrationIds(),
  });

let _mainArchivePath = "";

const _mainManifestPath = (): string => {
  requireThat(_mainArchivePath.length > 0, "the verified backup does not exist yet.");
  return `${_mainArchivePath}.manifest.json`;
};

// A manifest for one of this run's own case archives.
//
// A manifest is always reserved with O_EXCL, so a case that wants a second or third manifest for the same
// archive has to let go of the one it created first: writing `wx` onto a path that already exists is an
// EEXIST refusal, not a rewrite, and that refusal would stop the case before the refusal it is about ever
// happened. Only a manifest inside this run's own artifact directory is ever removed here, and only the
// exact path this case created itself.
const copyManifest = (archivePath: string, mutate?: (manifest: BackupManifest) => void): string => {
  const manifestPath = `${archivePath}.manifest.json`;
  const resolvedManifest = path.resolve(manifestPath);
  requireThat(resolvedManifest.startsWith(`${path.resolve(_runDir)}${path.sep}`),
    `${manifestPath} is outside this run's own artifact directory, so it is not this run's manifest to replace.`);

  if (fs.existsSync(resolvedManifest)) {
    fs.unlinkSync(resolvedManifest);
    requireThat(!fs.existsSync(resolvedManifest), `${resolvedManifest} is still present after this case removed its own manifest.`);
  }

  const manifest = JSON.parse(fs.readFileSync(_mainManifestPath(), "utf8")) as BackupManifest;
  manifest.archive.name = path.basename(archivePath);
  manifest.archive.sha256 = sha256OfFile(archivePath);
  manifest.archive.bytes = fs.statSync(archivePath).size;
  if (mutate !== undefined) {
    mutate(manifest);
  }

  return createOwnedFile(resolvedManifest, `${JSON.stringify(manifest, null, 2)}\n`);
};

// The largest truncation that still leaves a readable, complete archive table of contents.
//
// A PostgreSQL 17 custom-format archive is header, then the TOC, then the data blobs. Cutting the tail
// therefore destroys listing data while the TOC still lists everything - which is the case this check
// needs. Cutting too early destroys the TOC itself: a 900-byte prefix of this archive makes even
// `pg_restore --list` fail with "could not read from input file: end of file", which is a refusal for
// the wrong reason - and on the real archive even a 90% cut already destroys the TOC. The candidates are
// tried latest-first, starting just below the whole archive, and a candidate is only accepted when the
// archive's own listing still passes the contract check.
const truncationWithReadableToc = async (
  goodBackup: BackupResult,
  directory: string,
): Promise<{ bytes: Buffer; kept: number } | null> => {
  const original = fs.readFileSync(goodBackup.archivePath);
  const sizes = new Set<number>();
  for (const fraction of [0.995, 0.99, 0.98, 0.97, 0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.35]) {
    sizes.add(Math.floor(original.length * fraction));
  }

  const candidates = [...sizes]
    .filter(size => size >= 256 && size < original.length)
    .sort((left, right) => right - left);

  const probes: string[] = [];
  try {
    for (const size of candidates) {
      const probePath = path.join(directory, `probe-${size}.dump`);
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(probePath, original.subarray(0, size), { flag: "wx" });
      probes.push(probePath);

      let toc: string;
      try {
        toc = listArchive(
          { tools: tools(), target: { database: _sourceDatabase, role: _role, password: _password }, stagingDirectory: _caseStaging.directory, stagingFile: `${_caseStaging.directory}/probe.list.dump` },
          probePath,
        );
      } catch {
        continue;
      }

      const decision = decideArchive(parseArchiveToc(toc), {
        expectedSourceDatabase: _sourceDatabase,
        expectedServerMajorVersion: EXPECTED_SERVER_MAJOR,
        expectations: archiveExpectations(),
      });
      if (decision.ok) {
        return { bytes: original.subarray(0, size), kept: size };
      }
    }

    return null;
  } finally {
    for (const probePath of probes) {
      fs.rmSync(probePath, { force: true });
    }
  }
};

const failurePaths = async (goodBackup: BackupResult, goodSourceSnapshot: DatabaseSnapshot): Promise<void> => {
  _mainArchivePath = goodBackup.archivePath;
  const source = credentialsFor(_sourceDatabase);
  const caseDirectories = new Set<string>();
  const caseDir = (name: string): string => {
    const directory = path.join(_runDir, name);
    // Every case directory is named here, so the cleanup below can only ever name a directory of its own
    // inside this run's artifact directory - never a path somebody else put there.
    caseDirectories.add(directory);
    return directory;
  };
  const removeCaseDir = (directory: string): void => {
    requireThat(caseDirectories.has(directory),
      `${directory} is not a case directory this function created, so it is not this run's to remove.`);
    fs.rmSync(directory, { recursive: true, force: true });
    _filesCreated = _filesCreated.filter(file => !file.startsWith(`${directory}${path.sep}`));
  };
  // A case's temporary directory is this run's own. Naming it here and removing it in a `finally` means
  // the directory is gone after the case whether the case passed or failed - a case that failed halfway
  // cannot leave its archive, manifest or scratch file behind - and only that one directory is touched.
  const runCaseInOwnDir = (name: string, dirName: string, body: (directory: string) => Promise<string>): Promise<void> => {
    const directory = caseDir(dirName);
    return runCase(name, async () => {
      try {
        return await body(directory);
      } finally {
        removeCaseDir(directory);
      }
    });
  };

  const sentinel = "SENTINEL - a backup this run did not create\n";
  const writeSentinel = (filePath: string): void => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, sentinel, "utf8");
  };

  await runCaseInOwnDir("a pre-existing archive and manifest are left untouched", "existing", async directory => {
    const archivePath = path.join(directory, "listings.dump");
    writeSentinel(archivePath);
    writeSentinel(`${archivePath}.manifest.json`);

    const refusal = await expectRefusal("backup into an existing output", () => attemptBackup(source, archivePath),
      /The archive and manifest already exists/);
    requireThat(fs.readFileSync(archivePath, "utf8") === sentinel, "the existing archive was modified.");
    requireThat(fs.readFileSync(`${archivePath}.manifest.json`, "utf8") === sentinel, "the existing manifest was modified.");
    requireThat(fs.readdirSync(directory).sort().join(",") === "listings.dump,listings.dump.manifest.json",
      `the refused backup left extra files: ${fs.readdirSync(directory).join(", ")}`);
    return `${refusal}; both files are byte-identical to the sentinels and nothing else was written`;
  });

  await runCaseInOwnDir("a pre-existing manifest alone is refused and the archive this call reserved is removed", "existingmanifest", async directory => {
    const archivePath = path.join(directory, "listings.dump");
    writeSentinel(`${archivePath}.manifest.json`);

    const refusal = await expectRefusal("backup into an output whose manifest already exists", () => attemptBackup(source, archivePath),
      /The manifest already exists/);
    requireThat(fs.existsSync(archivePath) === false,
      "the archive this call reserved before refusing is still there: a refused backup left its own output behind.");
    requireThat(fs.readFileSync(`${archivePath}.manifest.json`, "utf8") === sentinel, "the existing manifest was modified.");
    requireThat(fs.readdirSync(directory).join(",") === "listings.dump.manifest.json",
      `the refused backup left extra files: ${fs.readdirSync(directory).join(", ")}`);
    return `${refusal}; the manifest sentinel is untouched and the archive placeholder this call created is gone`;
  });

  await runCaseInOwnDir("a pre-existing archive scratch file is refused and left untouched", "existingpartial", async directory => {
    const archivePath = path.join(directory, "listings.dump");
    const partialPath = `${archivePath}.partial`;
    writeSentinel(partialPath);

    const refusal = await expectRefusal("backup into an output whose scratch file already exists", () => attemptBackup(source, archivePath),
      /The archive scratch file already exists/);
    requireThat(fs.readFileSync(partialPath, "utf8") === sentinel, "the existing scratch file was modified or removed.");
    requireThat(fs.existsSync(archivePath) === false && fs.existsSync(`${archivePath}.manifest.json`) === false,
      "a refused backup left the archive or manifest it had already reserved behind.");
    requireThat(fs.readdirSync(directory).join(",") === "listings.dump.partial",
      `the refused backup left extra files: ${fs.readdirSync(directory).join(", ")}`);
    return `${refusal}; the scratch sentinel is byte-identical and both reserved outputs were removed`;
  });

  await runCaseInOwnDir("an incomplete archive is refused and leaves no output", "incomplete", async directory => {
    const refusal = await expectRefusal("backup of one table only", () =>
      attemptBackup(source, path.join(directory, "listings.dump"), ["--table=public.vehicle_listings"]),
      /The archive is incomplete/);
    const leftovers = fs.existsSync(directory) ? fs.readdirSync(directory) : [];
    requireThat(leftovers.length === 0, `the refused backup left files behind: ${leftovers.join(", ")}`);
    return `${refusal}; no archive, manifest or scratch file was left`;
  });

  await runCaseInOwnDir("a truncated archive cannot report success", "truncated", async directory => {
    const destination = `${RESTORE_DATABASE_PREFIX}${_runId}_trunc`;
    const truncated = await truncationWithReadableToc(goodBackup, directory);
    requireThat(truncated !== null,
      `no truncation of the ${fs.statSync(goodBackup.archivePath).size}-byte archive kept a complete, contract-valid table of contents, ` +
      "so this case cannot show that a data-truncated archive is refused by the restore rather than by the listing.");

    const archivePath = createOwnedFile(path.join(directory, "listings.dump"), truncated.bytes);
    const originalManifest = fs.readFileSync(_mainManifestPath());

    // First attempt: the verified backup's own manifest, byte for byte. It still describes the whole
    // archive, so the manifest's own hash and size checks are what have to stop this restore.
    createOwnedFile(`${archivePath}.manifest.json`, originalManifest);
    const hashRefusal = await expectRefusal("restore of a truncated archive", () => attemptRestore(archivePath, destination),
      /sha256 is .* but its manifest records/);
    requireThat((await databaseExists(maintenance(), destination)) === false, "the refused restore created a destination database.");

    // Second attempt: a manifest whose hash matches the truncated file but whose recorded byte count is
    // still the real archive's. The size check alone has to catch it.
    copyManifest(archivePath, manifest => { manifest.archive.bytes = goodBackup.manifest.archive.bytes; });
    const sizeRefusal = await expectRefusal("restore of a truncated archive with a matching hash but the wrong size",
      () => attemptRestore(archivePath, destination),
      /bytes but its manifest records \d+/);
    requireThat((await databaseExists(maintenance(), destination)) === false, "the refused restore created a destination database.");

    // Third attempt: a manifest rewritten to match the truncated file exactly. The table of contents is
    // intact (proven above), so only the restore itself can fail here - and it must.
    copyManifest(archivePath);
    const contentRefusal = await expectRefusal("restore of a truncated archive whose manifest was rewritten to match",
      () => attemptRestore(archivePath, destination),
      /restore refused and rolled back: pg_restore failed/);
    requireThat((await databaseExists(maintenance(), destination)) === false,
      `a partial destination survived: ${await databasesMatchingPrefixes(maintenance(), [RESTORE_DATABASE_PREFIX])}`);
    return `${truncated.kept} of ${goodBackup.manifest.archive.bytes} bytes kept and its full TOC still listed; ` +
      `${hashRefusal} | ${sizeRefusal} | ${contentRefusal}; no destination database survived any attempt`;
  });

  await runCaseInOwnDir("an archive without its manifest is not restorable", "nomanifest", async directory => {
    const archivePath = createOwnedFile(path.join(directory, "listings.dump"), fs.readFileSync(goodBackup.archivePath));
    const destination = `${RESTORE_DATABASE_PREFIX}${_runId}_nomanifest`;
    requireThat(sha256OfFile(archivePath) === goodBackup.manifest.archive.sha256, "the copied archive is not the verified archive.");

    const refusal = await expectRefusal("restore of an archive that has no manifest", () => attemptRestore(archivePath, destination),
      /does not exist\. An archive without its manifest is not restorable/);
    requireThat((await databaseExists(maintenance(), destination)) === false, "an archive without a manifest still created a destination.");
    return `${refusal}; the verified archive itself was copied unchanged and nothing was created`;
  });

  await runCaseInOwnDir("a file that is not an archive is refused", "notarchive", async directory => {
    const archivePath = createOwnedFile(path.join(directory, "listings.dump"), "this is not a pg_dump archive at all\n");
    copyManifest(archivePath);
    const refusal = await expectRefusal("restore of a non-archive", () => attemptRestore(archivePath, `${RESTORE_DATABASE_PREFIX}${_runId}_fake`),
      /valid archive/);
    requireThat((await databaseExists(maintenance(), `${RESTORE_DATABASE_PREFIX}${_runId}_fake`)) === false, "the refused restore created a destination database.");
    return refusal;
  });

  await runCaseInOwnDir("a malformed manifest is refused before anything is created", "manifest", async directory => {
    const archivePath = createOwnedFile(path.join(directory, "listings.dump"), fs.readFileSync(goodBackup.archivePath));
    copyManifest(archivePath, manifest => {
      manifest.formatVersion = 1;
      manifest.tables = ["vehicle_listings"];
      manifest.sequences = manifest.sequences.slice(0, 1);
      manifest.expectations = [{ description: "TABLE", name: "vehicle_listings" }];
    });

    const destination = `${RESTORE_DATABASE_PREFIX}${_runId}_badmanifest`;
    const refusal = await expectRefusal("restore with a malformed manifest", () => attemptRestore(archivePath, destination),
      /Unsupported manifest format version '1'/);
    requireThat((await databaseExists(maintenance(), destination)) === false, "a malformed manifest still created a destination.");
    return refusal;
  });

  await runCase("an existing destination database is refused and left untouched", async () => {
    const taken = takenDatabaseName(_runId);
    await createOwnedDatabase(taken);
    const marker = await connect(credentialsFor(taken), "lacunaauto-listings-sentinel");
    try {
      await marker.query("CREATE TABLE sentinel_marker (marker text not null)");
      await marker.query("INSERT INTO sentinel_marker (marker) VALUES ('not a listings database')");
    } finally {
      await marker.end().catch(() => undefined);
    }

    const refusal = await expectRefusal("restore over an existing database", () => attemptRestore(goodBackup.archivePath, taken),
      /destination database '.*_taken' already exists/);
    const check = await connect(credentialsFor(taken), "lacunaauto-listings-sentinel-check");
    try {
      const rows = await check.query("SELECT marker FROM public.sentinel_marker");
      const tables = await check.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
      requireThat(rows.rows.length === 1 && String(rows.rows[0].marker) === "not a listings database", "the refused restore changed the rows it was given.");
      requireThat(tables.rows.length === 1, `the destination gained tables: ${tables.rows.map(row => String(row.table_name)).join(", ")}`);
    } finally {
      await check.end().catch(() => undefined);
    }

    await dropOwnedDatabase(taken);
    return `${refusal}; the destination kept its own one table and one row, and this run dropped only the database it created itself`;
  });

  await runCaseInOwnDir("a source that is not the listings schema is refused, and so is its archive", "wide", async () => {
    const wideDatabase = scratchDatabaseName(_runId);
    await createOwnedDatabase(wideDatabase);
    const wide = credentialsFor(wideDatabase);
    restoreArchive({ tools: tools(), target: { database: wideDatabase, role: _role, password: _password }, stagingDirectory: _caseStaging.directory, stagingFile: `${_caseStaging.directory}/wide.restore.dump` }, goodBackup.archivePath, { cleanExistingObjects: true });

    const client = await connect(wide, "lacunaauto-listings-scope-test");
    try {
      await client.query("CREATE SCHEMA private_data");
      await client.query("CREATE TABLE private_data.private_notes (id integer, payload bytea not null)");
      await client.query("INSERT INTO private_data.private_notes (id, payload) VALUES (1, '\\xdeadbeef'::bytea)");
      await client.query("ALTER TABLE public.vehicle_listings ADD COLUMN private_payload bytea");
      // Objects a listings backup has no contract for. They would be carried by a dump of `public` and
      // recreated by a restore, so they have to be refused before the dump rather than quietly dropped.
      await client.query("CREATE VIEW public.listings_summary AS SELECT id FROM public.vehicle_listings");
      await client.query("CREATE FUNCTION public.listing_count() RETURNS integer LANGUAGE sql AS 'SELECT count(*) FROM public.vehicle_listings'");
      await client.query("CREATE FUNCTION public.noop_trigger() RETURNS trigger LANGUAGE plpgsql AS $body$ BEGIN RETURN NEW; END $body$");
      await client.query("CREATE TRIGGER notify_on_change BEFORE INSERT ON public.vehicle_listings FOR EACH ROW EXECUTE FUNCTION public.noop_trigger()");
      await client.query("CREATE TYPE public.listing_state AS enum ('draft', 'live')");
    } finally {
      await client.end().catch(() => undefined);
    }

    const contractReasons = validateSchemaContract((await inspectSchema(wide)).facts);
    requireThat(contractReasons.length > 0, "the widened source still passed the schema contract.");
    requireThat(contractReasons.some(reason => reason.includes("private_data")), `the contract did not report the private schema: ${contractReasons.join(" | ")}`);
    requireThat(contractReasons.some(reason => reason.includes("bytea")), `the contract did not report the binary columns: ${contractReasons.join(" | ")}`);
    for (const unsupported of ["listings_summary", "listing_count", "notify_on_change", "listing_state"]) {
      requireThat(contractReasons.some(reason => reason.includes(unsupported)),
        `the contract did not report the unsupported object '${unsupported}': ${contractReasons.join(" | ")}`);
    }

    const backupRefusal = await expectRefusal("backup of the widened source", () => attemptBackup(wide, path.join(caseDir("wide"), "listings.dump")),
      /holds the user schema\(s\) private_data/);

    // Build the out-of-scope archive on purpose, then prove the archive check rejects it.
    const wideArchive = path.join(caseDir("wide"), "wide.dump");
    dumpArchive({ tools: tools(), target: { database: wideDatabase, role: _role, password: _password }, stagingDirectory: _caseStaging.directory, stagingFile: `${_caseStaging.directory}/wide.dump` }, wideArchive, ["--schema=public", "--schema=private_data"]);
    _filesCreated.push(wideArchive);
    const wideToc = listArchive({ tools: tools(), target: { database: wideDatabase, role: _role, password: _password }, stagingDirectory: _caseStaging.directory, stagingFile: `${_caseStaging.directory}/wide.list.dump` }, wideArchive);
    const decision = decideArchive(parseArchiveToc(wideToc), {
      expectedSourceDatabase: wideDatabase,
      expectedServerMajorVersion: EXPECTED_SERVER_MAJOR,
      expectations: archiveExpectations(),
    });
    requireThat(decision.ok === false, "an archive carrying a private schema and table was accepted.");
    createOwnedFile(path.join(caseDir("wide"), "wide-toc.txt"), wideToc);
    copyManifest(wideArchive, manifest => { manifest.source.database = wideDatabase; });
    const restoreRefusal = await expectRefusal("restore of the widened archive", () => attemptRestore(wideArchive, `${RESTORE_DATABASE_PREFIX}${_runId}_wide`),
      /out of scope/);
    requireThat((await databaseExists(maintenance(), `${RESTORE_DATABASE_PREFIX}${_runId}_wide`)) === false, "the out-of-scope archive created a destination.");

    await dropOwnedDatabase(wideDatabase);
    return `${backupRefusal} | archive refused: ${decision.reasons.join(" ").slice(0, 300)} | ${restoreRefusal}; the widened database was dropped again`;
  });

  await runCaseInOwnDir("a non-local endpoint is refused before anything is written", "remote", async () => {
    requireThat(refuseNonLocalEndpoint({ host: "backup.internal.example.com", port: cluster().hostPort }, "backup source").length > 0, "a remote host was treated as local.");
    const refusal = await expectRefusal("backup against a remote endpoint", () =>
      attemptBackup({ ...source, host: "backup.internal.example.com" }, path.join(caseDir("remote"), "listings.dump")),
      /is not a loopback address/);
    requireThat(!fs.existsSync(caseDir("remote")), "the refused remote backup created output anyway.");
    return refusal;
  });

  await runCase("the container must publish the port being inspected", async () =>
    expectRefusal("inspection through an unmapped port", async () => requirePublishedPort(_containerName, cluster().hostPort + 4242),
      /does not publish/));

  await runCase("the source and the verified archive are unchanged by every failure path", async () => {
    const differences = compareSnapshots(goodSourceSnapshot, await snapshotDatabase(source));
    requireThat(differences.length === 0, `a failure path changed the source: ${differences.join(" | ")}`);
    requireThat(sha256OfFile(goodBackup.archivePath) === goodBackup.manifest.archive.sha256,
      "a failure path changed the verified archive.");
    requireThat(fs.statSync(goodBackup.archivePath).size === goodBackup.manifest.archive.bytes,
      "a failure path changed the verified archive's size.");
    requireThat(fs.existsSync(goodBackup.manifestPath), "a failure path removed the verified backup's manifest.");
    const untouchedSource = await databasesMatchingPrefixes(maintenance(), [SOURCE_DATABASE_PREFIX]);
    requireThat(JSON.stringify(untouchedSource) === JSON.stringify([_sourceDatabase]),
      `the source databases are now ${untouchedSource.join(", ")}.`);
    return "the source snapshot after every failure path is identical to the snapshot the backup was taken from, " +
      "the archive and its manifest still match, and only this run's source database carries the source prefix";
  });
};

// ---------------------------------------------------------------------------
// Teardown: only what this run created is removed, every removal is checked afterwards, and a removal
// that could not be checked is a failed run rather than a note.
// ---------------------------------------------------------------------------

const cleanUp = (backup: BackupResult | null): Promise<Record<string, unknown>> => {
  const problems: string[] = [];
  const apiNotes: string[] = [];
  const removedFiles: string[] = [];
  const suitePrefixes = [SOURCE_DATABASE_PREFIX, RESTORE_DATABASE_PREFIX];

  return (async () => {
    // 1. The API process this run started, and the port it held.
    if (_apiProcess !== null) {
      try {
        apiNotes.push(await stopApi("API process"));
      } catch (error) {
        problems.push(`API process: ${(error as Error).message}`);
      }
    }

    if (_apiPort > 0 && await isPortOpen(BACKUP_API_HOST, _apiPort)) {
      problems.push(`API port ${_apiPort} is still open after this run stopped its API process.`);
    }

    const removeOwnFiles = (): void => {
      for (const filePath of _filesCreated) {
        try {
          fs.rmSync(filePath, { force: true });
          if (fs.existsSync(filePath)) {
            problems.push(`${filePath} was created by this run and is still present after this run tried to remove it.`);
          } else {
            removedFiles.push(path.relative(_runDir, filePath));
          }
        } catch (error) {
          problems.push(`could not remove ${filePath}, which this run created: ${(error as Error).message}`);
        }
      }
    };

    const auditLeftovers = (): string[] => {
      if (!fs.existsSync(_runDir)) {
        return [];
      }

      const allowed = new Set(_apiLogFiles.map(filePath => path.resolve(filePath)));
      return fs.readdirSync(_runDir, { withFileTypes: true })
        .map(entry => path.resolve(_runDir, entry.name))
        .filter(resolved => !allowed.has(resolved))
        .map(resolved => path.relative(_runDir, resolved));
    };

    if (_cluster === null) {
      // This run never started a container, so there is nothing in Docker to clean. Its own files still
      // have to go, and anything left in its artifact directory is reported.
      removeOwnFiles();
      const leftovers = auditLeftovers();
      if (leftovers.length > 0) {
        problems.push(`left behind in this run's artifact directory: ${leftovers.join(", ")}`);
      }

      return {
        databases: _dropNotes, container: "never created", volume: "never created", removedFiles,
        leftovers, api: apiNotes, survivors: [], problems,
      };
    }

    // 2. Databases, while the instance they live in is still up. A database this run created that is
    //    still there at the end is a failed cleanup, and so is a database carrying a suite prefix that
    //    this run never created. The audit itself failing is a failure too: an unknown state is never
    //    reported as a clean one.
    const createdHere = [..._databasesCreated];
    for (const database of createdHere.reverse()) {
      await dropOwnedDatabase(database);
    }

    let surviving: string[];
    try {
      surviving = await databasesMatchingPrefixes(maintenance(), suitePrefixes);
    } catch (error) {
      surviving = [];
      problems.push(`pg_database could not be audited after this run dropped its databases, so it is unknown whether they are gone: ${(error as Error).message}`);
    }

    const survivors = survivingDatabaseProblems(surviving, createdHere, suitePrefixes);
    problems.push(...survivors);

    // 3. This run's own in-container staging directories, empty-only (`rmdir`, never a recursive delete).
    problems.push(...removeEmptyStagingDirectories(_containerName, [`${_stagingDirectory}/cases`, _stagingDirectory]));

    // 4. The container and the volume this run created and labelled.
    const stopped = stopIsolatedCluster(cluster(), _clusterOwnership);
    problems.push(...stopped.problems);

    if (containerExists(_containerName)) {
      problems.push(`container ${_containerName} is still present.`);
    }

    if (volumeExists(_volumeName)) {
      problems.push(`volume ${_volumeName} is still present.`);
    }

    if (await isPortOpen(BACKUP_PG_HOST, cluster().hostPort)) {
      problems.push(`port ${cluster().hostPort} is still open after the container was removed.`);
    }

    // 5. Files this run created, then an audit of its own artifact directory: no archive, no partial, no
    //    manifest, no case directory may survive the run.
    removeOwnFiles();
    const leftovers = auditLeftovers();
    if (leftovers.length > 0) {
      problems.push(`left behind in this run's artifact directory: ${leftovers.join(", ")}`);
    }

    return {
      databases: _dropNotes,
      container: stopped.containerRemoved ? `removed: ${_containerName}` : `NOT removed: ${_containerName}`,
      volume: stopped.volumeRemoved ? `removed: ${_volumeName}` : `NOT removed: ${_volumeName}`,
      removedFiles,
      leftovers,
      keptAsProof: _apiLogFiles.filter(filePath => fs.existsSync(filePath)).map(filePath => path.relative(_runDir, filePath)),
      api: apiNotes,
      survivors,
      problems,
      verifiedArchive: backup === null ? null : { name: path.basename(backup.archivePath), sha256: backup.manifest.archive.sha256, bytes: backup.manifest.archive.bytes, records: backup.archiveEntries },
    };
  })();
};

const writeReport = (cleanup: Record<string, unknown>, fatal: string | null): void => {
  const report = {
    runId: _runId,
    startedUtc: _startedUtc,
    finishedUtc: new Date().toISOString(),
    result: fatal === null && _checks.every(check => check.ok) ? "passed" : "failed",
    fatal,
    isolatedResources: {
      container: _containerName,
      volume: _volumeName,
      image: POSTGRES_IMAGE,
      role: _role,
      // null when the run never reached the point of starting its own container.
      publishedHostPort: _cluster === null ? null : cluster().hostPort,
      containerPostgresPort: 5432,
      sourceDatabase: _sourceDatabase,
      restoredDatabase: _restoredDatabase,
      apiPort: _apiPort === 0 ? null : _apiPort,
      artifactsDirectory: path.relative(REPO_ROOT, _runDir),
    },
    checks: _checks,
    cleanup,
    scopeNote: [
      "This run created and removed only its own container, volume, role, databases and files.",
      "The repository's Development PostgreSQL (container lacunaauto-postgres, database lacunaauto, port 5432) was never addressed.",
      "Every listing row is synthetic and no photo reference was ever requested from anywhere.",
      "The archive and manifest this run produced are removed at the end; their hash and record count are recorded above.",
      "This verifies a local backup and restore of the listings schema. It is not a production disaster-recovery test.",
    ],
  };

  const proofPath = path.join(_runDir, "run-verification.json");
  fs.writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`proof written: ${proofPath}`);
};

main().catch(error => {
  console.error(`verification crashed outside the flow: ${(error as Error).message}`);
  process.exitCode = 1;
});

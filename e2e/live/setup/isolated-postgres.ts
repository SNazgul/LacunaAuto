// The isolated PostgreSQL the live suite runs against, and the proof that it is gone again.
//
// Two modes, both explicit, both creating a uniquely named throwaway database:
//
//   container (default) - the harness runs `docker run postgres:17-alpine` on a loopback port
//     with its own named volume, and the teardown removes the container and the volume and then
//     re-reads `docker ps -a` and `docker volume ls` to prove both names are gone.
//   endpoint (LIVE_E2E_PG_ADMIN_HOST=...) - an already running PostgreSQL server is used only as
//     a host: the harness creates a run-unique database and role inside it and drops both, then
//     re-reads pg_database/pg_roles and retries a direct connection to prove they are gone.
//
// Neither mode reuses `lacunaauto`, the Development database, or any database it did not create:
// a name that already exists is a hard failure, not a fallback.
//
// Removal is decided only by the ownership record (live/setup/resource-ownership.ts), never by a
// target name. A creation step records what it created before the next step runs, so a run that
// refused to attach removes nothing, and a run that got half way removes exactly what it made.
import { Client } from "pg";
import { commandExists, runCapture, sleep } from "./process-tools";
import type { PostgresRunTarget } from "../live-runtime";
import {
  collidingNames,
  createdKinds,
  describeOwnership,
  markCreated,
  owns,
  unexplainedSurvivingNames,
  unownedResources,
  type ResourceKind,
  type ResourceOwnership,
} from "./resource-ownership";

const POSTGRES_IMAGE = "postgres:17-alpine";
const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]{1,62}$/;
const CONTAINER_PATTERN = /^[a-z0-9][a-z0-9_-]{1,80}$/;

export type PostgresCredentials = {
  host: string;
  port: number;
  database: string;
  role: string;
  password: string;
};

export type CleanupStep = {
  check: string;
  passed: boolean;
  detail: string;
};

export type CleanupProof = {
  mode: PostgresRunTarget["mode"];
  database: string;
  role: string;
  containerName: string | null;
  volumeName: string | null;
  // The resources this run was allowed to remove, and the names it had to leave behind.
  created: ResourceKind[];
  preexistingNames: string[];
  steps: CleanupStep[];
  allPassed: boolean;
  verifiedAtUtc: string;
};

// Called after every creation step with the ownership snapshot that is true at that moment, so the
// run descriptor on disk always says what this run really made - including when the next step fails.
export type OwnershipRecorder = (ownership: ResourceOwnership, preexistingNames: string[]) => void;

const validateIdentifier = (kind: string, value: string): string => {
  if (!IDENTIFIER_PATTERN.test(value)) {
    throw new Error(`The isolated ${kind} '${value}' is not a safe PostgreSQL identifier ([a-z][a-z0-9_]{1,62}).`);
  }

  return value;
};

const quotedIdentifier = (kind: string, value: string): string => `"${validateIdentifier(kind, value)}"`;

export const containerVolumeName = (target: PostgresRunTarget): string => {
  const name = `${target.containerName}-data`;
  if (!CONTAINER_PATTERN.test(name)) {
    throw new Error(`The isolated volume name '${name}' is not a safe Docker volume name.`);
  }

  return name;
};

const clientOptions = (credentials: PostgresCredentials): object => ({
  host: credentials.host,
  port: credentials.port,
  database: credentials.database,
  user: credentials.role,
  password: credentials.password,
  connectTimeoutMillis: 10_000,
  application_name: "lacunaauto-e2e-live",
});

export const connectPostgres = async (credentials: PostgresCredentials): Promise<Client> => {
  const client = new Client(clientOptions(credentials));
  await client.connect();
  return client;
};

export const waitForPostgres = async (
  credentials: PostgresCredentials,
  label: string,
  timeoutMs = 120_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no attempt yet";
  while (Date.now() < deadline) {
    let client: Client | null = null;
    try {
      client = await connectPostgres(credentials);
      const result = await client.query("SELECT 1 AS ready");
      if (result.rows.length === 1) {
        return;
      }

      lastError = "SELECT 1 returned no row";
    } catch (error) {
      lastError = (error as Error).message;
    } finally {
      if (client !== null) {
        await client.end().catch(() => undefined);
      }
    }

    await sleep(1_000);
  }

  throw new Error(`${label} was not ready within ${timeoutMs} ms. Last error: ${lastError}`);
};

export const startContainerTarget = (target: PostgresRunTarget, recordOwnership: OwnershipRecorder): void => {
  if (target.containerName === null) {
    throw new Error("A container target must carry its container name.");
  }

  if (!commandExists("docker")) {
    throw new Error(
      "docker was not found on PATH. The default isolated PostgreSQL is a postgres:17-alpine container. " +
      "To run against an existing isolated server instead, set LIVE_E2E_PG_ADMIN_HOST, LIVE_E2E_PG_ADMIN_PORT, " +
      "LIVE_E2E_PG_ADMIN_USER and LIVE_E2E_PG_ADMIN_PASSWORD.",
    );
  }

  const version = runCapture("docker", ["version", "--format", "{{.Server.Version}}"]);
  if (version.code !== 0) {
    throw new Error(`The Docker daemon is not reachable: ${version.stderr.trim() || version.stdout.trim()}`);
  }

  const volumeName = containerVolumeName(target);

  // Pre-flight, before anything is created: neither name this run is about to use may already
  // exist. `docker run` reuses an existing named volume silently and reports success, so the volume
  // is checked even though this run never creates one by hand - otherwise the teardown would remove
  // a volume that this run never made.
  const existingNames: Record<string, boolean> = {
    [target.containerName]: containerExists(target.containerName),
    [volumeName]: volumeExists(volumeName),
  };
  const preexistingNames = collidingNames(existingNames);
  if (preexistingNames.length > 0) {
    recordOwnership(unownedResources(), preexistingNames);
    throw new Error(
      `${preexistingNames.map(name => `'${name}'`).join(" and ")} already exist${preexistingNames.length === 1 ? "s" : ""} ` +
      `on this Docker host. The live suite creates its own container and volume and refuses to attach to ` +
      `existing ones: this run created nothing and will remove nothing. ${describeOwnership(unownedResources(), preexistingNames)}`,
    );
  }

  const runArgs = [
    "run",
    "-d",
    "--name", target.containerName,
    "--label", "lacunaauto-suite=live-e2e",
    "--volume", `${volumeName}:/var/lib/postgresql/data`,
    "--publish", `127.0.0.1:${target.port}:5432`,
    "--env", `POSTGRES_DB=${target.database}`,
    "--env", `POSTGRES_USER=${target.role}`,
    "--env", `POSTGRES_PASSWORD=${target.password}`,
    POSTGRES_IMAGE,
  ];

  const started = runCapture("docker", runArgs);

  // Ownership is what exists now. A `docker run` that fails can still have created the container or
  // its volume before it failed, and neither name existed a moment ago, so whatever is present now
  // belongs to this run.
  let ownership = unownedResources();
  if (containerExists(target.containerName)) {
    ownership = markCreated(ownership, "container");
  }

  if (volumeExists(volumeName)) {
    ownership = markCreated(ownership, "volume");
  }

  recordOwnership(ownership, []);
  if (started.code !== 0) {
    throw new Error(
      `docker run failed for '${target.containerName}': ${started.stderr.trim() || started.stdout.trim()} ` +
      `(${describeOwnership(ownership, [])})`,
    );
  }
};

const containerExists = (name: string): boolean => {
  const listed = runCapture("docker", ["ps", "-a", "-q", "--filter", `name=^${name}$`]);
  if (listed.code !== 0) {
    throw new Error(`docker ps failed while verifying cleanup: ${listed.stderr.trim()}`);
  }

  return listed.stdout.trim().length > 0;
};

const volumeExists = (name: string): boolean => {
  const listed = runCapture("docker", ["volume", "ls", "-q", "--filter", `name=^${name}$`]);
  if (listed.code !== 0) {
    throw new Error(`docker volume ls failed while verifying cleanup: ${listed.stderr.trim()}`);
  }

  return listed.stdout.trim().length > 0;
};

export const removeContainerTarget = (target: PostgresRunTarget): CleanupProof => {
  if (target.containerName === null) {
    throw new Error("A container target must carry its container name.");
  }

  const volumeName = containerVolumeName(target);
  const ownership = target.ownership;
  const preexistingNames = target.preexistingNames;
  const steps: CleanupStep[] = [
    {
      check: "ownership recorded for this run before any removal command",
      passed: true,
      detail: describeOwnership(ownership, preexistingNames),
    },
  ];

  if (createdKinds(ownership).length === 0 && preexistingNames.length === 0) {
    // Nothing to remove and nothing to protect: no Docker command is issued at all.
    steps.push({
      check: "no container or volume removal was issued because this run created nothing",
      passed: true,
      detail: `${target.containerName} / ${volumeName} were never created by this run`,
    });

    return {
      mode: "container",
      database: target.database,
      role: target.role,
      containerName: target.containerName,
      volumeName,
      created: [],
      preexistingNames,
      steps,
      allPassed: true,
      verifiedAtUtc: new Date().toISOString(),
    };
  }

  // A removal command is issued only for a name this run proved it created. A name found already
  // present at the start must survive, and a name that was never created is never touched.
  const handleNamedResource = (kind: "container" | "volume", name: string, exists: () => boolean): void => {
    const removeArgs = kind === "container" ? ["rm", "-f", name] : ["volume", "rm", name];
    const listCommand = kind === "container" ? "docker ps -a" : "docker volume ls";

    if (owns(ownership, kind)) {
      if (exists()) {
        const removed = runCapture("docker", removeArgs);
        if (removed.code !== 0) {
          throw new Error(`docker ${removeArgs.join(" ")} failed for '${name}': ${removed.stderr.trim()}`);
        }
      }

      steps.push({
        check: `${listCommand} finds no ${kind} this run created`,
        passed: !exists(),
        detail: name,
      });
      return;
    }

    if (preexistingNames.includes(name)) {
      steps.push({
        check: `the pre-existing ${kind} this run refused to attach to is still present`,
        passed: exists(),
        detail: name,
      });
      return;
    }

    steps.push({
      check: `no ${kind} was removed that this run did not create`,
      passed: !exists(),
      detail: exists()
        ? `${name} exists although this run created it in no step and found nothing at the start`
        : `${name} was never created by this run and no removal command was issued`,
    });
  };

  handleNamedResource("container", target.containerName, () => containerExists(target.containerName as string));
  handleNamedResource("volume", volumeName, () => volumeExists(volumeName));

  return {
    mode: "container",
    database: target.database,
    role: target.role,
    containerName: target.containerName,
    volumeName,
    created: createdKinds(ownership),
    preexistingNames,
    steps,
    allPassed: steps.every(step => step.passed),
    verifiedAtUtc: new Date().toISOString(),
  };
};

const adminCredentials = (): PostgresCredentials => {
  const adminHost = process.env.LIVE_E2E_PG_ADMIN_HOST;
  if (adminHost === undefined || adminHost.trim().length === 0) {
    throw new Error(
      "LIVE_E2E_PG_ADMIN_HOST is not set and docker is unavailable. Set LIVE_E2E_PG_ADMIN_HOST, " +
      "LIVE_E2E_PG_ADMIN_PORT, LIVE_E2E_PG_ADMIN_USER and LIVE_E2E_PG_ADMIN_PASSWORD to run against an " +
      "existing isolated PostgreSQL server.",
    );
  }

  const adminPort = Number(process.env.LIVE_E2E_PG_ADMIN_PORT ?? "5432");
  if (!Number.isInteger(adminPort) || adminPort < 1 || adminPort > 65535) {
    throw new Error(`LIVE_E2E_PG_ADMIN_PORT must be an integer TCP port (received '${process.env.LIVE_E2E_PG_ADMIN_PORT}').`);
  }

  const adminRole = (process.env.LIVE_E2E_PG_ADMIN_USER ?? "postgres").trim();
  return {
    host: adminHost.trim(),
    port: adminPort,
    // The admin session connects to the maintenance database, never to the isolated one.
    database: (process.env.LIVE_E2E_PG_ADMIN_DATABASE ?? "postgres").trim(),
    role: adminRole,
    password: process.env.LIVE_E2E_PG_ADMIN_PASSWORD ?? "",
  };
};

export const endpointModeRequested = (): boolean => {
  const adminHost = process.env.LIVE_E2E_PG_ADMIN_HOST;
  return adminHost !== undefined && adminHost.trim().length > 0;
};

export const createEndpointTarget = async (target: PostgresRunTarget, recordOwnership: OwnershipRecorder): Promise<void> => {
  validateIdentifier("database", target.database);
  validateIdentifier("role", target.role);
  const admin = adminCredentials();
  const client = await connectPostgres(admin);
  let ownership = unownedResources();
  try {
    const existingDatabase = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [target.database]);
    const existingRole = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [target.role]);
    const preexistingNames = collidingNames({
      [target.database]: existingDatabase.rowCount !== 0,
      [target.role]: existingRole.rowCount !== 0,
    });
    if (preexistingNames.length > 0) {
      // Nothing has been created at this point, and nothing will be: the names belong to someone
      // else, so this run records that fact and the teardown leaves them alone.
      recordOwnership(ownership, preexistingNames);
      throw new Error(
        `${preexistingNames.map(name => `'${name}'`).join(" and ")} already exist on ` +
        `${admin.host}:${admin.port}. The live suite creates its own database and role and refuses to ` +
        `attach to existing ones: this run created nothing and will remove nothing. ` +
        describeOwnership(ownership, preexistingNames),
      );
    }

    // Each creation step is recorded before the next one runs, so a failure between the two leaves
    // a descriptor that says exactly what exists.
    await client.query(`CREATE ROLE ${quotedIdentifier("role", target.role)} LOGIN PASSWORD '${target.password}'`);
    ownership = markCreated(ownership, "role");
    recordOwnership(ownership, []);

    await client.query(
      `CREATE DATABASE ${quotedIdentifier("database", target.database)} ` +
      `OWNER ${quotedIdentifier("role", target.role)} ENCODING 'UTF8'`,
    );
    ownership = markCreated(ownership, "database");
    recordOwnership(ownership, []);
  } catch (error) {
    const created = createdKinds(ownership);
    if (created.length === 0) {
      throw error;
    }

    throw new Error(
      `${(error as Error).message} (this run created ${created.join(", ")} before it failed; ` +
      `the teardown removes exactly those and nothing else)`,
    );
  } finally {
    await client.end().catch(() => undefined);
  }
};

export const removeEndpointTarget = async (target: PostgresRunTarget): Promise<CleanupProof> => {
  const ownership = target.ownership;
  const preexistingNames = target.preexistingNames;
  const ownershipStep: CleanupStep = {
    check: "ownership recorded for this run before any removal command",
    passed: true,
    detail: describeOwnership(ownership, preexistingNames),
  };

  if (createdKinds(ownership).length === 0 && preexistingNames.length === 0) {
    // Nothing to remove and nothing to protect: the admin server is not contacted at all.
    return {
      mode: "endpoint",
      database: target.database,
      role: target.role,
      containerName: null,
      volumeName: null,
      created: [],
      preexistingNames,
      steps: [
        ownershipStep,
        {
          check: "no DROP DATABASE or DROP ROLE was issued because this run created nothing",
          passed: true,
          detail: `${target.database} / ${target.role} were never created by this run`,
        },
      ],
      allPassed: true,
      verifiedAtUtc: new Date().toISOString(),
    };
  }

  const admin = adminCredentials();
  const client = await connectPostgres(admin);
  const steps: CleanupStep[] = [ownershipStep];

  try {
    if (owns(ownership, "database")) {
      await client.query(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
        [target.database],
      );
      await client.query(`DROP DATABASE IF EXISTS ${quotedIdentifier("database", target.database)}`);
    }

    if (owns(ownership, "role")) {
      await client.query(`DROP ROLE IF EXISTS ${quotedIdentifier("role", target.role)}`);
    }

    const databaseRow = await client.query("SELECT datname FROM pg_database WHERE datname = $1", [target.database]);
    steps.push({
      check: owns(ownership, "database")
        ? "pg_database holds no row for the database this run created"
        : `no DROP DATABASE was issued for '${target.database}'`,
      passed: owns(ownership, "database")
        ? databaseRow.rowCount === 0
        : preexistingNames.includes(target.database)
          ? databaseRow.rowCount !== 0
          : databaseRow.rowCount === 0,
      detail: owns(ownership, "database")
        ? target.database
        : preexistingNames.includes(target.database)
          ? `${target.database} was found before this run started and must still exist`
          : `${target.database} was never created by this run`,
    });

    const roleRow = await client.query("SELECT rolname FROM pg_roles WHERE rolname = $1", [target.role]);
    steps.push({
      check: owns(ownership, "role")
        ? "pg_roles holds no row for the role this run created"
        : `no DROP ROLE was issued for '${target.role}'`,
      passed: owns(ownership, "role")
        ? roleRow.rowCount === 0
        : preexistingNames.includes(target.role)
          ? roleRow.rowCount !== 0
          : roleRow.rowCount === 0,
      detail: owns(ownership, "role")
        ? target.role
        : preexistingNames.includes(target.role)
          ? `${target.role} was found before this run started and must still exist`
          : `${target.role} was never created by this run`,
    });

    const survivingRows = await client.query(
      "SELECT datname FROM pg_database WHERE datname LIKE 'lacunaauto_live_%' ORDER BY datname",
    );
    const surviving = survivingRows.rows.map((row: { datname: string }) => row.datname) as string[];
    const unexplained = unexplainedSurvivingNames(surviving, preexistingNames);
    steps.push({
      check: "no lacunaauto_live_* database survives that this run created or cannot account for",
      passed: unexplained.length === 0,
      detail: `surviving: ${surviving.join(", ") || "none"} | unexplained: ${unexplained.join(", ") || "none"}`,
    });
  } finally {
    await client.end().catch(() => undefined);
  }

  // A dropped database must also refuse new connections, not merely disappear from the catalog.
  // This proof only applies to a database this run created and dropped.
  if (owns(ownership, "database")) {
    let refused = false;
    let refusal = "";
    try {
      const orphan = await connectPostgres({ ...target });
      await orphan.end().catch(() => undefined);
    } catch (error) {
      refused = true;
      refusal = (error as Error).message;
    }

    steps.push({
      check: "a new connection to the dropped database is refused",
      passed: refused,
      detail: refused ? refusal : "the connection still succeeded",
    });
  }

  return {
    mode: "endpoint",
    database: target.database,
    role: target.role,
    containerName: null,
    volumeName: null,
    created: createdKinds(ownership),
    preexistingNames,
    steps,
    allPassed: steps.every(step => step.passed),
    verifiedAtUtc: new Date().toISOString(),
  };
};

export type FixtureInsertSummary = {
  insertedRows: number;
  publishedRows: number;
  unpublishedRows: number;
  totalRows: number;
  // Every ordered photo row the isolated database now holds, including the ones the API's own
  // Development seed wrote.
  photoRows: number;
  // Every listing row that carries a contact, including the ones the Development seed wrote.
  contactRows: number;
};

export type FixtureInsertRow = {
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
  bodyType: string | null;
  location: string | null;
  imageUrl: string | null;
  publicPhone: string | null;
  isNew: boolean;
  isPublished: boolean;
};

export type FixtureInsertImageRow = {
  listingId: number;
  position: number;
  url: string;
};

// The live-only rows are written straight into the isolated database after the API has applied the
// migrations and the Development seed, with explicit ids so every expectation stays deterministic.
// The photos arrive after their listing row, in the order the caller lists them - which the catalog
// deliberately does not keep sorted, so the store's own ordering is what the run then has to prove.
export const insertFixtureRows = async (
  credentials: PostgresCredentials,
  rows: FixtureInsertRow[],
  imageRows: FixtureInsertImageRow[],
): Promise<FixtureInsertSummary> => {
  const client = await connectPostgres(credentials);
  try {
    const table = await client.query(
      "SELECT 1 FROM information_schema.tables WHERE table_name = 'vehicle_listings'",
    );
    if (table.rowCount === 0) {
      throw new Error(
        "vehicle_listings does not exist yet. The API applies the migrations at startup, so the API must " +
        "answer successfully before the fixture rows are written.",
      );
    }

    for (const row of rows) {
      const inserted = await client.query(
        `INSERT INTO vehicle_listings (
            id, make, model, trim_or_variant, year, price, original_currency_code,
            mileage, fuel_type, transmission, body_type, location, image_url, public_phone,
            is_new, is_published
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          row.id, row.make, row.model, row.trimOrVariant, row.year, row.price, row.currency,
          row.mileage, row.fuelType, row.transmission, row.bodyType, row.location, row.imageUrl,
          row.publicPhone, row.isNew, row.isPublished,
        ],
      );
      if (inserted.rowCount !== 1) {
        throw new Error(`Fixture row ${row.id} inserted ${inserted.rowCount} rows, expected 1.`);
      }
    }

    // The photos of the fixture rows. A photo row is written only after its listing row exists, and a
    // duplicate (listing_id, position) is the one shape the store refuses, so a fixture that asked for
    // the same position twice fails here instead of teaching the run to expect a silent overwrite.
    for (const imageRow of imageRows) {
      const inserted = await client.query(
        `INSERT INTO listing_images (listing_id, position, url)
         VALUES ($1, $2, $3)`,
        [imageRow.listingId, imageRow.position, imageRow.url],
      );
      if (inserted.rowCount !== 1) {
        throw new Error(
          `Fixture photo ${imageRow.listingId}/${imageRow.position} inserted ${inserted.rowCount} rows, expected 1.`,
        );
      }
    }

    // Keep the identity sequence above the highest explicit id, exactly as the Development seeder does.
    await client.query(
      `SELECT setval(
          pg_get_serial_sequence('vehicle_listings', 'id'),
          GREATEST(COALESCE((SELECT MAX(id) FROM vehicle_listings), 0), 1),
          true)`,
    );

    const counts = await client.query(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE is_published) AS published,
              count(*) FILTER (WHERE NOT is_published) AS unpublished,
              count(*) FILTER (WHERE public_phone IS NOT NULL) AS contacts
         FROM vehicle_listings`,
    );
    const row = counts.rows[0];

    const photoCount = await client.query("SELECT count(*) AS photos FROM listing_images");

    return {
      insertedRows: rows.length,
      publishedRows: Number(row.published),
      unpublishedRows: Number(row.unpublished),
      totalRows: Number(row.total),
      photoRows: Number(photoCount.rows[0].photos),
      contactRows: Number(row.contacts),
    };
  } finally {
    await client.end().catch(() => undefined);
  }
};

export const readCatalogCounts = async (credentials: PostgresCredentials): Promise<FixtureInsertSummary> => {
  const client = await connectPostgres(credentials);
  try {
    const counts = await client.query(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE is_published) AS published,
              count(*) FILTER (WHERE NOT is_published) AS unpublished,
              count(*) FILTER (WHERE public_phone IS NOT NULL) AS contacts
         FROM vehicle_listings`,
    );
    const row = counts.rows[0];
    const photoCount = await client.query("SELECT count(*) AS photos FROM listing_images");
    return {
      insertedRows: 0,
      publishedRows: Number(row.published),
      unpublishedRows: Number(row.unpublished),
      totalRows: Number(row.total),
      photoRows: Number(photoCount.rows[0].photos),
      contactRows: Number(row.contacts),
    };
  } finally {
    await client.end().catch(() => undefined);
  }
};

// Every listing that really stores a contact, published or not. The unpublished rows are what make the
// publication gate a gate: the stored value is there, and only the public routes refuse to answer it.
export type StoredContactRow = {
  id: number;
  isPublished: boolean;
  publicPhone: string;
};

export const readStoredContacts = async (credentials: PostgresCredentials): Promise<StoredContactRow[]> => {
  const client = await connectPostgres(credentials);
  try {
    const rows = await client.query(
      "SELECT id, is_published, public_phone FROM vehicle_listings WHERE public_phone IS NOT NULL ORDER BY id",
    );
    return rows.rows.map(row => ({
      id: Number(row.id),
      isPublished: Boolean(row.is_published),
      publicPhone: String(row.public_phone),
    }));
  } finally {
    await client.end().catch(() => undefined);
  }
};

// The local commands an operator runs.
//
//   cd e2e
//   npm run backup:listings  -- --container lacunaauto-postgres --pg-port 5432 --database lacunaauto --role lacunaauto
//   npm run restore:listings -- --container lacunaauto-postgres --pg-port 5432 --role lacunaauto `
//       --archive e2e-artifacts-backup/operator/listings-20261214120000.dump `
//       --target-database lacunaauto_restore_20261214120000_check
//
// Nothing is defaulted onto an existing resource: the container, the port, the database and the role
// all have to be named, because a command that guessed them could back up - or restore over - something
// the operator did not mean to touch. The password comes from an environment variable only.
//
// pg_dump and pg_restore are the ones inside the container that owns the data, so no client tool has to
// be installed and no version mismatch is possible. Relative paths resolve against the current
// directory, which is `e2e` in the commands above.
import * as fs from "node:fs";
import * as path from "node:path";
import { BACKUP_PG_HOST, MAINTENANCE_DATABASE_NAME, RESTORE_DATABASE_PREFIX, SOURCE_DATABASE_PREFIX, containerStagingDirectoryFor, createRunId } from "./config.ts";
import { readTrackedMigrationIds } from "./contract.ts";
import { refuseContainerName, refuseDatabaseName, refuseNonLocalEndpoint, unownedBackupResources, type BackupOwnership } from "./guards.ts";
import { backupListings, restoreListings, type StagingPaths } from "./workflow.ts";
import { requireLocalDocker, resolveContainerTools } from "./tools.ts";

const DEFAULT_PASSWORD_ENV = "LACUNA_BACKUP_PG_PASSWORD";
const OPERATOR_OUTPUT_DIR = path.join("e2e-artifacts-backup", "operator");

// What the operator's `--database` may name: the repository's Development database, by that exact name,
// or one of this repository's own `lacunaauto_bak_…` databases. A bare `lacunaauto` prefix would accept
// `lacunaauto_account` or `lacunaauto_staging` too, and nobody here knows what those hold.
const OPERATOR_SOURCE_NAMES: readonly string[] = ["lacunaauto", SOURCE_DATABASE_PREFIX];

const USAGE = `Local listings backup and restore (loopback only, Docker only).

Backup:
  npm run backup:listings -- --container <running postgres container> --pg-port <published port> \
      --database <listings database> --role <role> [--output-dir ${OPERATOR_OUTPUT_DIR}]

Restore (the destination is always a fresh database this command creates):
  npm run restore:listings -- --container <same container> --pg-port <published port> --role <role> \
      --archive <path.dump> --target-database ${RESTORE_DATABASE_PREFIX}<name>

Both read the password from ${DEFAULT_PASSWORD_ENV} and nothing else.
Both refuse: a non-loopback host, a container that does not publish that port for PostgreSQL, a backup
source that is not exactly \`lacunaauto\` or under \`${SOURCE_DATABASE_PREFIX}\`, a restore destination
outside \`${RESTORE_DATABASE_PREFIX}\`, a database whose schema is not exactly the listings
contract, an archive whose records are not exactly the listings objects it was checked against, a
missing or mismatched manifest, an archive, manifest or scratch file that already exists at the output
path, a Docker context whose endpoint is not a local socket, and a destination that already exists.
Nothing that the command did not create is ever removed.`;

type Options = Record<string, string>;

const parseArguments = (argv: string[]): Options => {
  const options: Options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected argument '${token}'.`);
    }

    const name = token.slice(2);
    const equals = name.indexOf("=");
    if (equals >= 0) {
      options[name.slice(0, equals)] = name.slice(equals + 1);
      continue;
    }

    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`Option '--${name}' needs a value.`);
    }

    options[name] = next;
    index += 1;
  }

  return options;
};

const required = (options: Options, name: string): string => {
  const value = (options[name] ?? "").trim();
  if (value.length === 0) {
    throw new Error(`Option '--${name}' is required. Run with --help.`);
  }

  return value;
};

const optional = (options: Options, name: string, fallback: string): string => {
  const value = (options[name] ?? "").trim();
  return value.length === 0 ? fallback : value;
};

const passwordFromEnvironment = (envName: string): string => {
  const password = process.env[envName];
  if (password === undefined || password.length === 0) {
    throw new Error(
      `${envName} is not set. The password is never taken from a command-line argument, because arguments ` +
      "end up in shell history.",
    );
  }

  return password;
};

const stagingFor = (runId: string): StagingPaths => {
  const directory = containerStagingDirectoryFor(runId);
  return {
    directory,
    dumpFile: `${directory}/archive.dump`,
    listFile: `${directory}/list.dump`,
    restoreFile: `${directory}/restore.dump`,
  };
};

const main = async (): Promise<void> => {
  const command = process.argv[2];
  const argv = process.argv.slice(3);
  if (command === undefined || command === "--help" || command === "-h" || argv.includes("--help")) {
    console.log(USAGE);
    process.exitCode = command === undefined ? 1 : 0;
    return;
  }

  const options = parseArguments(argv);
  const containerName = required(options, "container");
  const pgPort = Number(optional(options, "pg-port", "0"));
  const role = required(options, "role");
  // The host is never a parameter: the tools run inside the container and the host side is reached
  // over loopback only.
  const pgHost = BACKUP_PG_HOST;

  const refusalReasons = [
    ...refuseNonLocalEndpoint({ host: pgHost, port: pgPort }, "PostgreSQL endpoint"),
    ...refuseContainerName(containerName, "container"),
  ];

  if (pgPort === 5432 && containerName === "lacunaauto-postgres") {
    // Allowed, but say it out loud: this command is about to read the repository's Development database.
    console.log(`Note: '${containerName}' on port ${pgPort} is this repository's Development PostgreSQL. The backup reads it; a restore never writes to it.`);
  }

  if (refusalReasons.length > 0) {
    throw new Error(refusalReasons.join(" "));
  }

  const password = passwordFromEnvironment(optional(options, "password-env", DEFAULT_PASSWORD_ENV));
  const runId = createRunId();
  const dockerServerVersion = requireLocalDocker();
  const tools = resolveContainerTools(containerName);
  const staging = stagingFor(runId);
  const ownership: BackupOwnership = unownedBackupResources();
  const migrations = readTrackedMigrationIds();

  console.log(`docker server ${dockerServerVersion} | ${tools.pgDumpVersion} | container ${containerName} | port ${pgPort}`);

  if (command === "backup") {
    const database = required(options, "database");
    const nameReasons = refuseDatabaseName(database, OPERATOR_SOURCE_NAMES, "backup source");
    if (nameReasons.length > 0) {
      throw new Error(nameReasons.join(" "));
    }

    const outputDir = path.resolve(process.cwd(), optional(options, "output-dir", OPERATOR_OUTPUT_DIR));
    const archivePath = path.join(outputDir, `listings-${runId}.dump`);
    const result = await backupListings({
      runId,
      source: { host: pgHost, port: pgPort, database, role, password },
      allowedSourcePrefixes: OPERATOR_SOURCE_NAMES,
      archivePath,
      tools,
      staging,
      ownership,
      recordOwnership: () => undefined,
      expectedMigrations: migrations,
    });

    console.log(
      `Backup written.\n  archive:  ${result.archivePath}\n  manifest: ${result.manifestPath}\n` +
      `  sha256:   ${result.manifest.archive.sha256}\n  bytes:    ${result.manifest.archive.bytes}\n` +
      `  records:  ${result.archiveEntries} archive records, all of them listings objects\n` +
      `  source:   ${database} (${result.manifest.counts.listingsTotal} listings, ` +
      `${result.manifest.counts.listingsPublished} published, ${result.manifest.counts.listingPhotos} photo references, ` +
      `${result.manifest.counts.migrationHistoryRows} migrations)\n` +
      `  sequences: ${result.manifest.sequences.map(sequence => `${sequence.name}=${sequence.lastValue ?? "unused"}`).join(", ")}\n` +
      `The manifest holds no listing data. The archive holds the listings data: keep it as private as the ` +
      `database, and keep it out of Git (${OPERATOR_OUTPUT_DIR} is git-ignored).`,
    );
    return;
  }

  if (command === "restore") {
    const archivePath = path.resolve(process.cwd(), required(options, "archive"));
    const targetDatabase = required(options, "target-database");
    const nameReasons = refuseDatabaseName(targetDatabase, [RESTORE_DATABASE_PREFIX], "restore destination");
    if (nameReasons.length > 0) {
      throw new Error(nameReasons.join(" "));
    }

    if (!fs.existsSync(archivePath)) {
      throw new Error(`${archivePath} does not exist. The archive path is resolved against the current directory, so run the command from 'e2e'.`);
    }

    const result = await restoreListings({
      target: { host: pgHost, port: pgPort, database: targetDatabase, role, password },
      maintenance: { host: pgHost, port: pgPort, database: MAINTENANCE_DATABASE_NAME, role, password },
      ownerRole: role,
      archivePath,
      tools,
      staging,
      ownership,
      recordOwnership: () => undefined,
      expectedMigrations: migrations,
    });

    console.log(
      `Restore complete.\n  destination: ${result.database} (created by this command)\n` +
      `  verified:    ${result.restoredSnapshot.data.counts.listingsTotal} listings, ` +
      `${result.restoredSnapshot.data.counts.listingPhotos} photo references, ` +
      `${result.restoredSnapshot.data.migrations.length} migrations, ` +
      `${result.restoredSnapshot.schema.indexes.length} indexes, ` +
      `${result.restoredSnapshot.schema.constraints.length} constraints\n` +
      `  sequences:   ${result.restoredSnapshot.data.sequences.map(sequence => `${sequence.name}=${sequence.lastValue ?? "unused"}`).join(", ")}\n` +
      `  fingerprint: ${result.restoredSnapshot.fingerprint}\n` +
      `Check it with the API (Production, so nothing is re-seeded):\n` +
      `  PowerShell: $env:ConnectionStrings__LacunaAuto = "Host=${pgHost};Port=${pgPort};Database=${result.database};Username=${role};Password=..."\n` +
      `              dotnet run --project ../src/LacunaAuto.Api\n` +
      `Then drop it: psql -h ${pgHost} -p ${pgPort} -U ${role} -d ${MAINTENANCE_DATABASE_NAME} -c 'DROP DATABASE "${result.database}"'`,
    );
    return;
  }

  throw new Error(`Unknown command '${command}'. Expected 'backup' or 'restore'. Run with --help.`);
};

main().catch(error => {
  console.error((error as Error).message);
  process.exitCode = 1;
});

// The backup and the restore themselves - the code the operator's commands and the automated
// verification both run, so what is verified is what is used.
//
// Rules that hold in every path here:
//   - loopback only, and the container whose tools run must publish the port being inspected;
//   - the source is accepted by comparing it with the schema contract, never by trusting its name;
//   - an archive and its manifest are reserved with O_EXCL before they are written: an existing file
//     is never overwritten and never unlinked, and a file is recorded as owned only once this call has
//     actually created it;
//   - the source is snapshotted before and after the dump, so a source that moved during the backup is
//     reported instead of being presented as a consistent snapshot;
//   - the restore creates a fresh database it owns, wraps every step after that in one cleanup path,
//     drops that database again if any step does not hold, and stops claiming it once it is gone;
//   - only resources this call created are ever removed, and a removal is reported only when it was
//     checked.
import * as fs from "node:fs";
import * as path from "node:path";
import { EXPECTED_SERVER_MAJOR, LISTINGS_SCHEMA, MANIFEST_FORMAT_VERSION, MANIFEST_SUFFIX, RESTORE_DATABASE_PREFIX } from "./config.ts";
import { ALLOWED_TABLES, archiveExpectations, MIGRATION_HISTORY_TABLE } from "./contract.ts";
import {
  decideArchive,
  decideOutputReservation,
  parseArchiveToc,
  refuseDatabaseName,
  refuseNonLocalEndpoint,
  validateManifest,
  validateSchemaContract,
  type BackupManifest,
  type BackupOwnership,
} from "./guards.ts";
import {
  compareSnapshots,
  createDatabase,
  databaseExists,
  dropDatabase,
  inspectSchema,
  serverVersionOf,
  sha256OfFile,
  snapshotDatabase,
  type Credentials,
  type DatabaseSnapshot,
} from "./store.ts";
import { assertToolsMatchServerMajor, dumpArchive, listArchive, restoreArchive, requirePublishedPort, type ContainerTools } from "./tools.ts";

export type StagingPaths = { directory: string; dumpFile: string; listFile: string; restoreFile: string };

export type OwnershipRecorder = (ownership: BackupOwnership) => void;

export type BackupRequest = {
  runId: string;
  source: Credentials;
  allowedSourcePrefixes: readonly string[];
  archivePath: string;
  tools: ContainerTools;
  staging: StagingPaths;
  ownership: BackupOwnership;
  recordOwnership: OwnershipRecorder;
  expectedMigrations: string[];
  // Only the verification sets this, to build an intentionally incomplete archive. The operator
  // command never passes it.
  extraDumpArguments?: string[];
};

export type RestoreRequest = {
  target: Credentials;
  maintenance: Credentials;
  ownerRole: string;
  archivePath: string;
  tools: ContainerTools;
  staging: StagingPaths;
  ownership: BackupOwnership;
  recordOwnership: OwnershipRecorder;
  expectedMigrations: string[];
};

export type BackupResult = {
  archivePath: string;
  manifestPath: string;
  manifest: BackupManifest;
  tocText: string;
  archiveEntries: number;
  sourceSnapshot: DatabaseSnapshot;
};

export type RestoreResult = {
  database: string;
  manifest: BackupManifest;
  restoredSnapshot: DatabaseSnapshot;
  archiveEntries: number;
};

const refuse = (label: string, reasons: string[]): never => {
  throw new Error(`${label} refused: ${reasons.join(" ")}`);
};

const manifestPathOf = (archivePath: string): string => `${archivePath}${MANIFEST_SUFFIX}`;

// The three outputs a backup writes, in the order it reserves them. The scratch file is renamed onto the
// archive path at the end, so the archive itself is never written in place.
type OutputFileLabel = "archive" | "manifest" | "archive scratch file";
const ARCHIVE_SCRATCH_LABEL: OutputFileLabel = "archive scratch file";

// O_EXCL: create-or-refuse. There is no window in which a file that already existed is replaced.
const reserveFreshFile = (filePath: string, label: OutputFileLabel): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    fs.writeFileSync(filePath, "", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      refuse("output", decideOutputReservation(
        label === "archive",
        label === "manifest",
        label === ARCHIVE_SCRATCH_LABEL,
      ).map(reason => `${reason} (${label}: ${filePath})`));
    }

    throw new Error(`could not create the ${label} ${filePath}: ${(error as Error).message}`);
  }
};

// Removes files this call reserved itself, and reports a removal it could not prove instead of claiming
// one. A path this call never created is never passed here.
const releaseReservedFiles = (paths: string[]): string[] => {
  const problems: string[] = [];
  for (const filePath of paths) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }

      if (fs.existsSync(filePath)) {
        problems.push(`${filePath} was created by this call and is still present after this call tried to remove it.`);
      }
    } catch (error) {
      problems.push(`${filePath} was created by this call and could NOT be removed: ${(error as Error).message}`);
    }
  }

  return problems;
};

const readManifestFile = (manifestPath: string): BackupManifest => {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`restore refused: ${manifestPath} does not exist. An archive without its manifest is not restorable.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`restore refused: ${manifestPath} is not readable JSON: ${(error as Error).message}`);
  }

  const decision = validateManifest(parsed);
  if (decision.manifest === null || decision.reasons.length > 0) {
    refuse("restore", decision.reasons);
  }

  return decision.manifest as BackupManifest;
};

const inspectAndValidate = async (credentials: Credentials, label: string): Promise<void> => {
  const inspection = await inspectSchema(credentials);
  const reasons = validateSchemaContract(inspection.facts);
  if (reasons.length > 0) {
    refuse(label, reasons);
  }
};

const verifyEndpointAndTools = async (
  endpoint: Credentials,
  tools: ContainerTools,
  label: string,
): Promise<{ serverVersion: string; major: string }> => {
  const endpointReasons = refuseNonLocalEndpoint({ host: endpoint.host, port: endpoint.port }, label);
  if (endpointReasons.length > 0) {
    refuse(label, endpointReasons);
  }

  requirePublishedPort(tools.containerName, endpoint.port);
  const serverVersion = await serverVersionOf(endpoint);
  const major = assertToolsMatchServerMajor(tools, serverMajor(serverVersion));
  if (major !== EXPECTED_SERVER_MAJOR) {
    refuse(label, [
      `the server reports '${serverVersion}'. This workflow is written and verified for PostgreSQL major version ` +
      `${EXPECTED_SERVER_MAJOR} and refuses any other server rather than guessing.`,
    ]);
  }

  return { serverVersion, major };
};

const serverMajor = (version: string): string => {
  const match = /(\d+)(?:\.\d+)?/.exec(version.trim());
  return match === null ? "" : match[1];
};

const sameEndpoint = (left: Credentials, right: Credentials): boolean =>
  left.host === right.host && left.port === right.port;

export const backupListings = async (request: BackupRequest): Promise<BackupResult> => {
  const nameReasons = refuseDatabaseName(request.source.database, request.allowedSourcePrefixes, "backup source");
  if (nameReasons.length > 0) {
    refuse("backup", nameReasons);
  }

  const { serverVersion, major } = await verifyEndpointAndTools(request.source, request.tools, "backup source");
  await inspectAndValidate(request.source, "backup source");

  const sourceSnapshot = await snapshotDatabase(request.source);
  const sourceMigrations = sourceSnapshot.data.migrations.map(row => row.migrationId);
  if (JSON.stringify(sourceMigrations) !== JSON.stringify([...request.expectedMigrations].sort())) {
    refuse("backup source", [
      `the source carries the EF migration history ${JSON.stringify(sourceMigrations)} but the tracked migrations are ` +
      `${JSON.stringify([...request.expectedMigrations].sort())}. The backup must come from a database built by these migrations.`,
    ]);
  }

  const archivePath = path.resolve(request.archivePath);
  const manifestPath = manifestPathOf(archivePath);
  const partialPath = path.join(path.dirname(archivePath), `${path.basename(archivePath)}.partial`);

  // All three outputs are named in one refusal. Looking at them together first means an operator whose
  // archive and manifest are both already there is told both at once, instead of being told about one and
  // then shown a second error after fixing the first. This only names the situation: the O_EXCL
  // reservations below are what actually decide it, so the check cannot race with another writer.
  const alreadyThere = decideOutputReservation(
    fs.existsSync(archivePath),
    fs.existsSync(manifestPath),
    fs.existsSync(partialPath),
  );
  if (alreadyThere.length > 0) {
    refuse("output", alreadyThere.map(reason => `${reason} (${archivePath}, ${manifestPath}, ${partialPath})`));
  }

  // One guarded path for everything this call writes. Each output is reserved with O_EXCL and recorded as
  // owned the moment it exists, so an ownership record never names a file this call did not create; and if
  // anything later fails - a later reservation, the dump, the archive listing, the contract check, the
  // drift check, the manifest write, the rename, or the recorder itself - exactly the files this call
  // created are removed, and only those. A file that was already there is never touched and never removed.
  const reservedFiles: string[] = [];
  const claimFreshFile = (filePath: string, label: OutputFileLabel): void => {
    reserveFreshFile(filePath, label);
    reservedFiles.push(filePath);
    request.recordOwnership({ ...request.ownership, filesWritten: [...request.ownership.filesWritten, filePath] });
  };

  try {
    claimFreshFile(archivePath, "archive");
    claimFreshFile(manifestPath, "manifest");
    claimFreshFile(partialPath, ARCHIVE_SCRATCH_LABEL);

    const dumped = dumpArchive(
      { tools: request.tools, target: request.source, stagingDirectory: request.staging.directory, stagingFile: request.staging.dumpFile },
      partialPath,
      request.extraDumpArguments ?? [],
    );

    let tocText: string;
    try {
      tocText = listArchive(
        { tools: request.tools, target: request.source, stagingDirectory: request.staging.directory, stagingFile: request.staging.listFile },
        partialPath,
      );
    } catch (error) {
      throw new Error(`backup refused: the archive it wrote could not be read back. ${(error as Error).message}`);
    }

    const decision = decideArchive(parseArchiveToc(tocText), {
      expectedSourceDatabase: request.source.database,
      expectedServerMajorVersion: major,
      expectations: archiveExpectations(),
    });
    if (!decision.ok) {
      throw new Error(`backup refused: ${decision.reasons.join(" ")}`);
    }

    // The source must not have moved while the dump ran. Nothing here can prove a live-consistent
    // snapshot; a source that changed is reported as one.
    const afterDump = await snapshotDatabase(request.source);
    const drift = compareSnapshots(sourceSnapshot, afterDump);
    if (drift.length > 0) {
      throw new Error(
        `backup refused: the source changed while it was being dumped, so the archive cannot be presented as a consistent snapshot: ` +
        `${drift.join(" | ")}. Quiesce the listings source and back it up again.`,
      );
    }

    const manifest: BackupManifest = {
      formatVersion: MANIFEST_FORMAT_VERSION,
      createdAtUtc: new Date().toISOString(),
      runId: request.runId,
      source: {
        host: request.source.host,
        port: request.source.port,
        database: request.source.database,
        role: request.source.role,
        serverVersion,
        majorVersion: major,
      },
      tools: {
        pgDumpVersion: request.tools.pgDumpVersion,
        pgRestoreVersion: request.tools.pgRestoreVersion,
        container: request.tools.containerName,
      },
      schema: LISTINGS_SCHEMA,
      tables: [...ALLOWED_TABLES],
      expectations: archiveExpectations(),
      archive: { name: path.basename(archivePath), sha256: sha256OfFile(partialPath), bytes: dumped.bytes },
      counts: sourceSnapshot.data.counts,
      migrations: sourceMigrations,
      sequences: sourceSnapshot.data.sequences,
      catalogFingerprint: sourceSnapshot.fingerprint,
    };

    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    // Rename over the placeholder this call created itself: never over a file that was already there.
    fs.renameSync(partialPath, archivePath);

    return {
      archivePath,
      manifestPath,
      manifest,
      tocText,
      archiveEntries: decision.entryCount,
      sourceSnapshot,
    };
  } catch (error) {
    const problems = releaseReservedFiles(reservedFiles);
    const note = problems.length === 0
      ? " Nothing this call created was left behind."
      : ` Cleanup of what this call created did not hold: ${problems.join(" ")}`;
    throw new Error(`${(error as Error).message}${note}`);
  }
};

export const restoreListings = async (request: RestoreRequest): Promise<RestoreResult> => {
  const targetReasons = [
    ...refuseNonLocalEndpoint({ host: request.target.host, port: request.target.port }, "restore destination"),
    ...refuseNonLocalEndpoint({ host: request.maintenance.host, port: request.maintenance.port }, "restore administration"),
    ...refuseDatabaseName(request.target.database, [RESTORE_DATABASE_PREFIX], "restore destination"),
  ];
  if (!sameEndpoint(request.target, request.maintenance)) {
    targetReasons.push(
      `the restore destination (${request.target.host}:${request.target.port}) and the administration endpoint ` +
      `(${request.maintenance.host}:${request.maintenance.port}) must be the same verified local instance: the database ` +
      "is created there and only there, and only there may it be dropped again.",
    );
  }

  if (targetReasons.length > 0) {
    refuse("restore", targetReasons);
  }

  const archivePath = path.resolve(request.archivePath);
  const manifestPath = manifestPathOf(archivePath);
  if (!fs.existsSync(archivePath)) {
    throw new Error(`restore refused: ${archivePath} does not exist.`);
  }

  const manifest = readManifestFile(manifestPath);
  const actualSha = sha256OfFile(archivePath);
  if (actualSha !== manifest.archive.sha256) {
    refuse("restore", [
      `the archive sha256 is ${actualSha} but its manifest records ${manifest.archive.sha256}; ` +
      "the archive or its manifest changed since the backup.",
    ]);
  }

  const actualBytes = fs.statSync(archivePath).size;
  if (actualBytes !== manifest.archive.bytes) {
    refuse("restore", [`the archive is ${actualBytes} bytes but its manifest records ${manifest.archive.bytes}.`]);
  }

  if (JSON.stringify(manifest.migrations) !== JSON.stringify([...request.expectedMigrations].sort())) {
    refuse("restore", [
      `the backup carries the EF migration history ${JSON.stringify(manifest.migrations)} but this working tree requires ` +
      `${JSON.stringify([...request.expectedMigrations].sort())}. Restoring it would leave a database the application cannot use.`,
    ]);
  }

  const { major } = await verifyEndpointAndTools(request.maintenance, request.tools, "restore administration");
  if (String(manifest.source.majorVersion) !== major) {
    refuse("restore", [
      `the archive was taken from a major version ${String(manifest.source.majorVersion)} server while this endpoint runs ` +
      `major version ${major}.`,
    ]);
  }

  // The archive's own table of contents, read without a server, has to describe exactly the listings
  // objects it claims to.
  const tocText = listArchive(
    { tools: request.tools, target: request.target, stagingDirectory: request.staging.directory, stagingFile: request.staging.listFile },
    archivePath,
  );
  const decision = decideArchive(parseArchiveToc(tocText), {
    expectedSourceDatabase: manifest.source.database,
    expectedServerMajorVersion: String(manifest.source.majorVersion),
    expectations: archiveExpectations(),
  });
  if (!decision.ok) {
    refuse("restore", decision.reasons);
  }

  // An existing destination is refused before anything is created, and a name this call did not create
  // is never dropped afterwards.
  if (await databaseExists(request.maintenance, request.target.database)) {
    refuse("restore", [
      `destination database '${request.target.database}' already exists. The restore command creates a fresh database ` +
      "under the restore prefix and never writes into an existing one.",
    ]);
  }

  // The database this call creates, and only this one, may be cleaned up by the restore - which is why
  // `cleanExistingObjects` is passed as an explicit decision rather than a default.
  await createDatabase(request.maintenance, request.target.database, request.ownerRole);

  // Everything after the CREATE is one cleanup path: a failure in the restore, in a query, in a
  // validation, in a comparison or in the ownership recorder itself drops the database this call created
  // and reports the failure. The ownership record is made inside the guard, so a recorder that throws
  // cannot leave a created database untracked.
  let ownershipRecorded = false;
  try {
    request.recordOwnership({ ...request.ownership, databasesCreated: [...request.ownership.databasesCreated, request.target.database] });
    ownershipRecorded = true;

    restoreArchive(
      { tools: request.tools, target: { ...request.target, database: request.target.database }, stagingDirectory: request.staging.directory, stagingFile: request.staging.restoreFile },
      archivePath,
      { cleanExistingObjects: true },
    );

    const restored = await snapshotDatabase(request.target);
    const contractReasons = validateSchemaContract((await inspectSchema(request.target)).facts);
    const problems = [...contractReasons];

    if (JSON.stringify(restored.data.counts) !== JSON.stringify(manifest.counts)) {
      problems.push(`the restored database holds ${JSON.stringify(restored.data.counts)} but the backup recorded ${JSON.stringify(manifest.counts)}`);
    }

    if (JSON.stringify(restored.data.sequences) !== JSON.stringify(manifest.sequences)) {
      problems.push("the restored identity sequences are not the values the backup recorded; the archive did not carry the ID/sequence state.");
    }

    const restoredMigrations = restored.data.migrations.map(row => row.migrationId);
    if (JSON.stringify(restoredMigrations) !== JSON.stringify(manifest.migrations)) {
      problems.push(`the restored ${MIGRATION_HISTORY_TABLE} rows are ${JSON.stringify(restoredMigrations)}, the backup recorded ${JSON.stringify(manifest.migrations)}`);
    }

    if (restored.fingerprint !== manifest.catalogFingerprint) {
      problems.push(`the restored catalog fingerprint is ${restored.fingerprint} but the source fingerprint was ${manifest.catalogFingerprint}.`);
    }

    if (problems.length > 0) {
      throw new Error(problems.join(" | "));
    }

    return { database: request.target.database, manifest, restoredSnapshot: restored, archiveEntries: decision.entryCount };
  } catch (error) {
    let cleanupNote = "";
    let provenGone = false;
    try {
      await dropDatabase(request.maintenance, request.target.database);
      provenGone = !(await databaseExists(request.maintenance, request.target.database));
      cleanupNote = provenGone
        ? `destination '${request.target.database}' was created by this command and dropped again; pg_restore ran in one transaction, so no partial restore remains.`
        : `the destination '${request.target.database}' this command created is STILL PRESENT: the drop did not remove it. Remove it yourself; nothing else was touched.`;
    } catch (cleanupError) {
      cleanupNote =
        `the destination '${request.target.database}' this command created could NOT be dropped: ` +
        `${(cleanupError as Error).message}. Remove it yourself; nothing else was touched.`;
    }

    // Ownership is updated after the rollback: a destination this call dropped is no longer this call's
    // to drop, so no later cleanup pass can be talked into dropping a database somebody else created
    // under the same name afterwards. A destination that survived is kept in the record, because it is
    // this call's own database and the caller's audit has to name it as such.
    if (ownershipRecorded && provenGone) {
      try {
        request.recordOwnership({
          ...request.ownership,
          databasesCreated: request.ownership.databasesCreated.filter(name => name !== request.target.database),
        });
      } catch (ownershipError) {
        cleanupNote += ` The ownership record could not be updated either: ${(ownershipError as Error).message}`;
      }
    }

    throw new Error(`restore refused and rolled back: ${(error as Error).message} ${cleanupNote}`);
  }
};

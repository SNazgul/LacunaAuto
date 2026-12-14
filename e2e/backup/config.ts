// Names, ports and paths. Everything this suite creates is named from a fresh per-run id, so no run
// can attach to (or remove) another run's database, container, volume, archive or artifact.
//
// Nothing here is a name a real deployment owns: the suite never uses `lacunaauto`, never uses port
// 5432, and never uses the `lacunaauto-postgres` container from docker-compose.yml.
import * as crypto from "node:crypto";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// These modules run directly under Node (`node backup/verify.ts`), so they are ES modules and there
// is no `__dirname`.
export const BACKUP_DIR = path.dirname(fileURLToPath(import.meta.url));
export const E2E_DIR = path.resolve(BACKUP_DIR, "..");
export const REPO_ROOT = path.resolve(E2E_DIR, "..");

// Run-specific artifact directory only: no shared staging directory and no permanent path that a
// later run would reuse or collide with.
export const ARTIFACTS_ROOT = path.join(E2E_DIR, "e2e-artifacts-backup");
export const artifactsDirectoryFor = (runId: string): string => path.join(ARTIFACTS_ROOT, runId);

export const LISTINGS_SCHEMA = "public";
export const MANIFEST_SUFFIX = ".manifest.json";
export const MANIFEST_FORMAT_VERSION = 2;

export const SOURCE_DATABASE_PREFIX = "lacunaauto_bak_";
export const RESTORE_DATABASE_PREFIX = "lacunaauto_restore_";
export const CONTAINER_NAME_PREFIX = "lacunaauto-bak-";
export const CONTAINER_VOLUME_SUFFIX = "-data";

// Fixed synthetic labels. A container or volume is only removed when its label carries this run's id,
// which is what makes "remove the container we think we started" impossible.
export const RUN_LABEL_KEY = "io.lacunaauto.backup-run";
export const SUITE_LABEL_KEY = "io.lacunaauto.backup-suite";
export const SUITE_LABEL_VALUE = "listings-backup-verify";

export const DATABASE_IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]{1,62}$/;
export const CONTAINER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,80}$/;
export const IDENTIFIER_WORD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

// EF applies these migrations; the tracked files in the repository are the authority on their ids.
export const MIGRATIONS_DIRECTORY = path.join(REPO_ROOT, "src", "LacunaAuto.Data", "Persistence", "Migrations");

// The maintenance database the suite addresses to create and drop its own throwaway databases. It is
// the image's own database, and it is also the only name POSTGRES_DB is ever set to for a container
// this suite starts: without it the image would also create a database named after the run's role.
export const MAINTENANCE_DATABASE_NAME = "postgres";

// The databases a fresh `postgres:17-alpine` instance holds before this run creates anything. They are
// normal and expected - they are never a reason to refuse - and they are never a listings source or a
// restore destination. Sorted, because that is how pg_catalog reports them.
export const SYSTEM_DATABASE_NAMES: readonly string[] = ["postgres", "template0", "template1"];

// Names no database this suite creates or uses may ever have, including this repository's own
// Development database.
export const SUITE_FORBIDDEN_DATABASE_NAMES: readonly string[] = [...SYSTEM_DATABASE_NAMES, "lacunaauto"];

// PostgreSQL listens on 5432 inside its own container; the host reaches it through the published port.
export const CONTAINER_PG_PORT = 5432;
export const POSTGRES_IMAGE = "postgres:17-alpine";
export const EXPECTED_SERVER_MAJOR = "17";

export const BACKUP_PG_HOST = "127.0.0.1";
export const BACKUP_API_HOST = "127.0.0.1";

const readPort = (name: string, defaultValue: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim().length === 0) {
    return defaultValue;
  }

  const port = Number(raw.trim());
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`${name} must be an integer TCP port between 1024 and 65535 (received '${raw}').`);
  }

  return port;
};

// 5432 (docker-compose PostgreSQL) and the live suite's 5333/5232/5244 stay free. The published host
// port is only ever used over loopback; inside the container PostgreSQL is always addressed on 5432.
export const BACKUP_PG_PORT = readPort("BACKUP_E2E_PG_PORT", 5443);
export const BACKUP_API_PORT = readPort("BACKUP_E2E_API_PORT", 5444);

export const createRunId = (): string => {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  return `${stamp}_${crypto.randomBytes(3).toString("hex")}`;
};

// A throwaway password for a throwaway role: passed through the environment only, never written to a
// command line, file, manifest, artifact or log.
export const createIsolatedPassword = (): string => crypto.randomBytes(18).toString("base64url");

export const sourceDatabaseName = (runId: string): string => `${SOURCE_DATABASE_PREFIX}${runId}`;
export const restoreDatabaseName = (runId: string): string => `${RESTORE_DATABASE_PREFIX}${runId}`;
export const scratchDatabaseName = (runId: string): string => `${SOURCE_DATABASE_PREFIX}${runId}_scope`;
export const takenDatabaseName = (runId: string): string => `${RESTORE_DATABASE_PREFIX}${runId}_taken`;
export const containerNameFor = (runId: string): string => `${CONTAINER_NAME_PREFIX}${runId}`;
export const volumeNameFor = (runId: string): string => `${CONTAINER_NAME_PREFIX}${runId}${CONTAINER_VOLUME_SUFFIX}`;
export const roleNameFor = (runId: string): string => `lacunaauto_${runId}`;
export const archiveFileNameFor = (runId: string): string => `listings-${runId}.dump`;

// Inside the container the archive only ever lives here, named from the run: no shared staging path
// and no basename another run could overwrite.
export const containerStagingDirectoryFor = (runId: string): string => `/tmp/lacunaauto-${runId}`;

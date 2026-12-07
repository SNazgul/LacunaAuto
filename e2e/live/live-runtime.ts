// Shared runtime values for the live suite. The config file, the global setup, the global
// teardown, and the specs all read the same values, so the origin the browser is aimed at and
// the origin the harness started are the same by construction instead of by convention.
//
// The live hosts use their own ports. A Development API on 5133 and a Web host on 5032 may
// already be running for the plain suite, and the live suite must never talk to them.
import * as fs from "node:fs";
import * as path from "node:path";
import type { ResourceOwnership } from "./setup/resource-ownership";

const LIVE_DIR = __dirname;
export const E2E_DIR = path.resolve(LIVE_DIR, "..");
export const REPO_ROOT = path.resolve(E2E_DIR, "..");

export const LIVE_ARTIFACTS_DIR = path.join(E2E_DIR, "e2e-artifacts-live");
export const LIVE_DESCRIPTOR_PATH = path.join(LIVE_DIR, ".live-run.json");
export const LIVE_CLEANUP_PROOF_PATH = path.join(LIVE_ARTIFACTS_DIR, "live-cleanup.json");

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

export const LIVE_PG_PORT = readPort("LIVE_E2E_PG_PORT", 5433);
export const LIVE_API_PORT = readPort("LIVE_E2E_API_PORT", 5333);
export const LIVE_WEB_PORT = readPort("LIVE_E2E_WEB_PORT", 5232);

// 127.0.0.1 rather than localhost: the harness binds, polls, and reports one literal host, and
// an IPv6-first 'localhost' can resolve to an address the started process is not listening on.
export const LIVE_PG_HOST = (process.env.LIVE_E2E_PG_HOST ?? "127.0.0.1").trim();
export const LIVE_API_HOST = "127.0.0.1";
export const LIVE_WEB_HOST = "127.0.0.1";

export const liveApiOrigin = (): string => `http://${LIVE_API_HOST}:${LIVE_API_PORT}/`;

export const liveWebOrigin = (): string => {
  const override = process.env.LIVE_E2E_BASE_URL;
  if (override !== undefined && override.trim().length > 0) {
    return override.trim().endsWith("/") ? override.trim() : `${override.trim()}/`;
  }

  return `http://${LIVE_WEB_HOST}:${LIVE_WEB_PORT}/`;
};

export const absoluteLiveUrl = (relativePath: string): string =>
  new URL(relativePath, liveWebOrigin()).toString();

export type PostgresRunTarget = {
  // "container": the harness runs its own throwaway PostgreSQL container.
  // "endpoint": an already running PostgreSQL server was provided, and the harness created a
  //             throwaway database plus role inside it.
  mode: "container" | "endpoint";
  host: string;
  port: number;
  database: string;
  role: string;
  password: string;
  containerName: string | null;
  adminHost: string | null;
  adminPort: number | null;
  adminRole: string | null;
  // What this run really created, recorded as it happened. The teardown removes exactly these and
  // nothing else; see live/setup/resource-ownership.ts.
  ownership: ResourceOwnership;
  // Names that already existed when this run started. Creation refuses them and the teardown must
  // leave every one of them behind.
  preexistingNames: string[];
};

export type LiveRunDescriptor = {
  runId: string;
  startedAtUtc: string;
  webOrigin: string;
  apiOrigin: string;
  postgres: PostgresRunTarget;
  // null until the setup has verified the catalog the API reports.
  catalog: Record<string, unknown> | null;
  apiProcessPid: number | null;
  webProcessPid: number | null;
};

export const writeLiveDescriptor = (descriptor: LiveRunDescriptor): void => {
  fs.writeFileSync(LIVE_DESCRIPTOR_PATH, `${JSON.stringify(descriptor, null, 2)}\n`, "utf8");
};

export const readLiveDescriptor = (): LiveRunDescriptor | null => {
  if (!fs.existsSync(LIVE_DESCRIPTOR_PATH)) {
    return null;
  }

  return JSON.parse(fs.readFileSync(LIVE_DESCRIPTOR_PATH, "utf8")) as LiveRunDescriptor;
};

// A spec may only run against a run the setup already verified. A missing or unverified descriptor
// means the harness never reached the isolated catalog, and the spec fails instead of quietly
// talking to whatever happens to be listening on the live ports.
export const readVerifiedLiveDescriptor = (): LiveRunDescriptor => {
  const descriptor = readLiveDescriptor();
  if (descriptor === null) {
    throw new Error(
      `No live run descriptor at ${LIVE_DESCRIPTOR_PATH}. The live suite must be started with ` +
      "'npm run test:live', whose global setup creates the isolated database and starts the API and Web host.",
    );
  }

  if (descriptor.catalog === null) {
    throw new Error(
      `The live run '${descriptor.runId}' never verified its isolated catalog, so no live case may run.`,
    );
  }

  return descriptor;
};

export const removeLiveDescriptor = (): void => {
  if (fs.existsSync(LIVE_DESCRIPTOR_PATH)) {
    fs.unlinkSync(LIVE_DESCRIPTOR_PATH);
  }
};

export const ensureLiveArtifactsDir = (): string => {
  fs.mkdirSync(LIVE_ARTIFACTS_DIR, { recursive: true });
  return LIVE_ARTIFACTS_DIR;
};

// Isolated names: the run id is unique per invocation, so a live run can never attach to another
// run's database or container, and every name is short enough for PostgreSQL identifiers and
// Docker names while staying inside [a-z0-9_].
export const createRunId = (): string => {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `live_${stamp}_${suffix}`;
};

export const createRolePassword = (): string => {
  const random = Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
  return `lacuna_${random}`;
};

export const isolatedDatabaseName = (runId: string): string => `lacunaauto_${runId}`;
export const isolatedRoleName = (runId: string): string => `lacunaauto_${runId}`;
export const isolatedContainerName = (runId: string): string => `lacunaauto-${runId}`;

// Playwright globalTeardown for the live suite. It stops only the processes this run started,
// removes only the database/role/container/volume this run proved it created, and then re-reads the
// real state to prove they are gone: pg_database/pg_roles, a fresh refused connection, docker ps -a
// and docker volume ls, and the ports. A name this run did not create is never removed - the proof
// records it as left behind instead. Every check lands in e2e-artifacts-live/live-cleanup.json, and
// a failed check makes the run fail instead of being logged and forgotten.
import * as fs from "node:fs";
import {
  ensureLiveArtifactsDir,
  LIVE_API_HOST,
  LIVE_API_PORT,
  LIVE_CLEANUP_PROOF_PATH,
  LIVE_WEB_HOST,
  LIVE_WEB_PORT,
  readLiveDescriptor,
  removeLiveDescriptor,
  type LiveRunDescriptor,
} from "../live-runtime";
import { isPortOpen, sleep, waitForPortClosed } from "./process-tools";
import {
  containerVolumeName,
  removeContainerTarget,
  removeEndpointTarget,
  type CleanupProof,
} from "./isolated-postgres";
import { describeOwnership, readOwnership, unownedResources } from "./resource-ownership";

const log = (message: string): void => {
  console.log(`[live-e2e] ${message}`);
};

const processIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const stopRunProcess = async (pid: number, label: string): Promise<void> => {
  if (!processIsAlive(pid)) {
    log(`${label} (pid ${pid}) is already gone`);
    return;
  }

  log(`stopping ${label} (pid ${pid})`);
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") {
      return;
    }

    throw error;
  }

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && processIsAlive(pid)) {
    await sleep(250);
  }

  if (processIsAlive(pid)) {
    log(`${label} (pid ${pid}) ignored SIGTERM; sending SIGKILL`);
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
        throw error;
      }
    }
  }

  const killedDeadline = Date.now() + 15_000;
  while (Date.now() < killedDeadline && processIsAlive(pid)) {
    await sleep(250);
  }

  if (processIsAlive(pid)) {
    throw new Error(`${label} (pid ${pid}) is still running after SIGTERM and SIGKILL.`);
  }
};

const stopRunProcesses = async (descriptor: LiveRunDescriptor): Promise<void> => {
  // Web first: it holds the browser-facing connection pool, and stopping it before the API keeps
  // the API from logging forwarded-request failures while it shuts down.
  if (descriptor.webProcessPid !== null) {
    await stopRunProcess(descriptor.webProcessPid, "Web host");
  }

  if (descriptor.apiProcessPid !== null) {
    await stopRunProcess(descriptor.apiProcessPid, "API");
  }

  await waitForPortClosed(LIVE_WEB_HOST, LIVE_WEB_PORT, "The Web host");
  await waitForPortClosed(LIVE_API_HOST, LIVE_API_PORT, "The API");
  log("the API and Web host this run started are stopped and their ports are closed");
};

const appendPortChecks = async (proof: CleanupProof, descriptor: LiveRunDescriptor): Promise<void> => {
  if (descriptor.postgres.mode !== "container" || !proof.created.includes("container")) {
    return;
  }

  const closed = !(await isPortOpen(descriptor.postgres.host, descriptor.postgres.port, 3_000));
  proof.steps.push({
    check: "the isolated PostgreSQL port this run opened is closed again",
    passed: closed,
    detail: `${descriptor.postgres.host}:${descriptor.postgres.port}`,
  });
  proof.allPassed = proof.steps.every(step => step.passed);
};

export const teardownLiveRun = async (reason: string): Promise<CleanupProof | null> => {
  const descriptor = readLiveDescriptor();
  if (descriptor === null) {
    log(`${reason}: no live run descriptor found, so there is nothing this run created to clean up`);
    return null;
  }

  log(`${reason}: tearing down run ${descriptor.runId}`);
  await stopRunProcesses(descriptor);

  const ownership = readOwnership(descriptor.postgres.ownership);
  const preexistingNames = Array.isArray(descriptor.postgres.preexistingNames) ? descriptor.postgres.preexistingNames : [];
  let volumeName: string | null;
  try {
    volumeName = descriptor.postgres.containerName === null ? null : containerVolumeName(descriptor.postgres);
  } catch (error) {
    // The name is reported as it is rather than thrown: the proof must still be written.
    volumeName = `${descriptor.postgres.containerName}-data (${(error as Error).message})`;
  }

  log(`ownership: ${describeOwnership(ownership ?? unownedResources(), preexistingNames)}`);

  let removalError: Error | null = null;
  let proof: CleanupProof;
  if (ownership === null) {
    // Fail closed: without a recorded ownership snapshot this run cannot prove that any of the names
    // in its descriptor belong to it, so it removes nothing and says so instead of guessing.
    removalError = new Error(
      "the run descriptor carries no ownership record, so no database, role, container, or volume was removed",
    );
    log(`cleanup refused: ${removalError.message}`);
    proof = {
      mode: descriptor.postgres.mode,
      database: descriptor.postgres.database,
      role: descriptor.postgres.role,
      containerName: descriptor.postgres.containerName,
      volumeName,
      created: [],
      preexistingNames,
      steps: [{
        check: "ownership recorded for this run before any removal command",
        passed: false,
        detail: removalError.message,
      }],
      allPassed: false,
      verifiedAtUtc: new Date().toISOString(),
    };
  } else {
    // A removal command that cannot even run (a missing docker binary, an unreachable admin server)
    // is a cleanup failure, not a reason to forget the run: the proof is still written, the descriptor
    // is still removed, and the run still fails with the original command error.
    try {
      const target = { ...descriptor.postgres, ownership, preexistingNames };
      proof = descriptor.postgres.mode === "container"
        ? removeContainerTarget(target)
        : await removeEndpointTarget(target);
    } catch (error) {
      removalError = error as Error;
      log(`cleanup command failed: ${removalError.message}`);
      proof = {
        mode: descriptor.postgres.mode,
        database: descriptor.postgres.database,
        role: descriptor.postgres.role,
        containerName: descriptor.postgres.containerName,
        volumeName,
        created: [],
        preexistingNames,
        steps: [{
          check: "the isolated PostgreSQL removal command completed",
          passed: false,
          detail: removalError.message,
        }],
        allPassed: false,
        verifiedAtUtc: new Date().toISOString(),
      };
    }
  }

  await appendPortChecks(proof, descriptor);

  fs.mkdirSync(ensureLiveArtifactsDir(), { recursive: true });
  fs.writeFileSync(LIVE_CLEANUP_PROOF_PATH, `${JSON.stringify({ runId: descriptor.runId, reason, ...proof }, null, 2)}\n`, "utf8");

  for (const step of proof.steps) {
    log(`cleanup check [${step.passed ? "passed" : "FAILED"}] ${step.check} (${step.detail})`);
  }

  log(`cleanup proof written to ${LIVE_CLEANUP_PROOF_PATH}`);
  removeLiveDescriptor();

  if (!proof.allPassed) {
    const cause = removalError !== null ? removalError.message : "a cleanup check failed";
    throw new Error(
      `The live run cleanup did not pass: ${cause}. ` +
      `Resources this run created: ${proof.created.join(", ") || "none"}. See ${LIVE_CLEANUP_PROOF_PATH}.`,
    );
  }

  if (proof.created.length === 0) {
    log(`this run created no isolated resource; ${preexistingNames.length > 0 ? `${preexistingNames.join(", ")} left untouched` : "nothing had to be removed"}`);
    return proof;
  }

  log(`isolated ${proof.mode === "container" ? `container ${proof.containerName} + volume ${proof.volumeName}` : `database ${proof.database} + role ${proof.role}`} is gone`);
  return proof;
};

const main = async (): Promise<void> => {
  await teardownLiveRun("global teardown");
};

export default main;

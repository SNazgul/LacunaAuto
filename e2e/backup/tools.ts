// Docker and the PostgreSQL client tools, in one mode only: the tools always run inside the container
// that owns the data.
//
// That single mode is what removes the mistake a mixed setup makes: a host `pg_dump` pointed at a
// published port while a container tool is pointed at something else. Inside the container the tools
// address the server they live in (127.0.0.1:5432 as seen there); the host reaches the same server
// through the published port, and `docker port` proves those two are the same server before anything
// reads or writes.
//
// The password never appears in a command line: `docker exec -e PGPASSWORD` without a value forwards
// it from this process's environment, and `docker run --env-file` reads it from a run-owned file that
// this run removes again.
//
// Every docker call of this run is pinned to one Docker context whose endpoint was read from the CLI and
// checked to be the local socket (unix:// or npipe://). There is no remote fallback and no second mode.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  CONTAINER_PG_PORT,
  DATABASE_IDENTIFIER_PATTERN,
  LISTINGS_SCHEMA,
  MAINTENANCE_DATABASE_NAME,
  POSTGRES_IMAGE,
  RUN_LABEL_KEY,
  SUITE_LABEL_KEY,
  SUITE_LABEL_VALUE,
} from "./config.ts";
import { decideDockerEndpoint, decideDockerEnvironment, decidePublishedPortMapping, majorVersionOf, refuseContainerName } from "./guards.ts";

export type ContainerTools = {
  containerName: string;
  pgDumpVersion: string;
  pgRestoreVersion: string;
};

export type ContainerTarget = { database: string; role: string; password: string };

type RunResult = { code: number; stdout: string; stderr: string };

const run = (command: string, args: string[], env: Record<string, string>, timeoutMs: number): RunResult => {
  const result = spawnSync(command, args, { env, encoding: "utf8", windowsHide: true, timeout: timeoutMs });
  if (result.error !== undefined) {
    throw new Error(`'${command}' could not be started: ${result.error.message}`);
  }

  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

// Only what the Docker CLI and the .NET/Node tooling need. Nothing else this process inherited -
// PostgreSQL client settings, account configuration, secrets - is passed on.
const baseEnvironment = (): Record<string, string> => {
  const allowlist = [
    "PATH", "PATHEXT", "HOME", "TMP", "TMPDIR", "TEMP", "TMPDIR", "USERPROFILE", "SYSTEMROOT", "SYSTEMDRIVE",
    "COMSPEC", "LANG", "LC_ALL", "DOTNET_ROOT", "XDG_DATA_HOME", "DOCKER_CERT_PATH", "DOCKER_MACHINE_NAME", "DOCKER_TLS_VERIFY",
  ];

  const env: Record<string, string> = {};
  for (const key of allowlist) {
    const value = process.env[key];
    if (value !== undefined && value.length > 0) {
      env[key] = value;
    }
  }

  return env;
};

const dockerEnvironment = (): Record<string, string> => {
  const reasons = decideDockerEnvironment(process.env);
  if (reasons.length > 0) {
    throw new Error(reasons.join(" "));
  }

  return baseEnvironment();
};

// The Docker context every docker call of this run is pinned to, and the endpoint it really reports.
// Resolved once, from the CLI itself, before the first container operation: an operator's environment
// can say one thing while the selected context says another, and a context on a remote daemon would put
// the published-port proof on a machine this workflow does not connect to.
type DockerContext = { name: string; endpoint: string };

let _dockerContext: DockerContext | null = null;

const parseContextLines = (output: string): Record<string, unknown>[] =>
  output.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        throw new Error(`docker context inspect reported a context this run cannot read: ${line.slice(0, 160)}`);
      }
    });

// Which context the Docker CLI itself would use. On Docker Desktop the answer is `desktop-linux`, not
// `default`, and a no-argument `docker context inspect` reports only that one record without ever saying
// that it is the selected one (it carries no `Current` property). So the name is asked for first.
const currentDockerContextName = (): string => {
  const shown = requireOk(run("docker", ["context", "show"], dockerEnvironment(), 120_000), "docker context show");
  const name = shown.stdout.trim();
  if (name.length === 0 || /\s/.test(name)) {
    throw new Error(
      `docker context show reported '${shown.stdout.trim().slice(0, 120)}'. This workflow needs exactly one Docker ` +
      "context name, because every docker call it makes is pinned to it.",
    );
  }

  return name;
};

const resolveDockerContext = (): DockerContext => {
  const name = currentDockerContextName();

  // Then exactly that name is inspected, so the record this run pins itself to is the record it named.
  const inspected = requireOk(
    run("docker", ["context", "inspect", "--format", "{{json .}}", name], dockerEnvironment(), 120_000),
    `docker context inspect ${name}`,
  );

  const contexts = parseContextLines(inspected.stdout);
  if (contexts.length !== 1) {
    throw new Error(
      `docker context inspect ${name} reported ${contexts.length} context(s) ` +
      `(${contexts.map(context => String(context.Name)).join(", ")}). This workflow pins every docker call to ` +
      `'${name}' and needs exactly that one record.`,
    );
  }

  const selected = contexts[0];
  const selectedName = String(selected.Name);
  if (selectedName !== name) {
    throw new Error(
      `docker context inspect was asked for '${name}' and reported '${selectedName}'. ` +
      "This workflow refuses to pin its docker calls to a context it cannot name exactly.",
    );
  }

  const endpoints = selected.Endpoints as Record<string, unknown> | undefined;
  const dockerEndpoint = endpoints?.docker as Record<string, unknown> | undefined;
  const endpoint = String(dockerEndpoint?.Host ?? "");

  // The endpoint the context reports, and the endpoint DOCKER_HOST would override it with, have to be
  // the same kind of thing: the local Docker socket. A context on a remote daemon is a refusal, never a
  // reason to look for another context.
  const endpointReasons = decideDockerEndpoint(endpoint);
  if (endpointReasons.length > 0) {
    throw new Error(`Docker context '${selectedName}': ${endpointReasons.join(" ")}`);
  }

  const inheritedHost = (process.env.DOCKER_HOST ?? "").trim();
  if (inheritedHost.length > 0) {
    const hostReasons = decideDockerEndpoint(inheritedHost);
    if (hostReasons.length > 0) {
      throw new Error(`DOCKER_HOST: ${hostReasons.join(" ")}`);
    }
  }

  return { name, endpoint };
};

const dockerContext = (): DockerContext => {
  if (_dockerContext === null) {
    _dockerContext = resolveDockerContext();
  }

  return _dockerContext;
};

// Every container operation is pinned to that one verified context: an option a shell alias or a later
// environment change could not move.
const docker = (args: string[], timeoutMs = 120_000, env?: Record<string, string>): RunResult =>
  run("docker", args[0] === "context" ? args : ["--context", dockerContext().name, ...args], env ?? dockerEnvironment(), timeoutMs);

const requireOk = (result: RunResult, what: string): RunResult => {
  if (result.code !== 0) {
    throw new Error(`${what} failed (exit ${result.code}): ${result.stderr.trim() || result.stdout.trim()}`);
  }

  return result;
};

export const commandExists = (command: string): boolean => {
  const probe = process.platform === "win32" ? "where" : "which";
  return run(probe, [command], baseEnvironment(), 30_000).code === 0;
};

// Docker itself, verified local, before anything is started. The returned text names the context and
// the endpoint it resolved to, so a run's proof file says which daemon it actually used.
export const requireLocalDocker = (): string => {
  if (!commandExists("docker")) {
    throw new Error(
      "docker was not found on PATH. This workflow is Docker-only: pg_dump and pg_restore run inside the " +
      "PostgreSQL container that owns the data, so no client tools have to be installed on the host.",
    );
  }

  const dockerEnvReasons = decideDockerEnvironment(process.env);
  if (dockerEnvReasons.length > 0) {
    throw new Error(dockerEnvReasons.join(" "));
  }

  const context = dockerContext();
  const version = requireOk(docker(["version", "--format", "{{.Server.Version}}"]), "docker version");
  return `${version.stdout.trim()} (context '${context.name}' at ${context.endpoint})`;
};

export const containerExists = (name: string): boolean => {
  const listed = docker(["ps", "-a", "-q", "--filter", `name=^${name}$`]);
  if (listed.code !== 0) {
    throw new Error(`docker ps failed: ${listed.stderr.trim()}`);
  }

  return listed.stdout.trim().length > 0;
};

export const volumeExists = (name: string): boolean => {
  const listed = docker(["volume", "ls", "-q", "--filter", `name=^${name}$`]);
  if (listed.code !== 0) {
    throw new Error(`docker volume ls failed: ${listed.stderr.trim()}`);
  }

  return listed.stdout.trim().length > 0;
};

// A container or volume is removed only when its own labels say this run created it. A name that
// merely matches is not ownership. A resource with no labels at all - which is what a Docker
// auto-created volume looks like - is read as unlabelled, not as owned.
export const requireOwnershipLabels = (kind: "container" | "volume", name: string, runId: string): void => {
  const args = kind === "container"
    ? ["container", "inspect", "--format", "{{json .Config.Labels}}", name]
    : ["volume", "inspect", "--format", "{{json .Labels}}", name];
  const inspected = docker(args);
  if (inspected.code !== 0) {
    throw new Error(`cannot verify ownership of the ${kind} '${name}': ${inspected.stderr.trim() || inspected.stdout.trim()}`);
  }

  const printed = inspected.stdout.trim();
  let labels: Record<string, string | null> | null;
  try {
    // `{{json .Labels}}` prints the literal `null` for a resource that carries no labels at all.
    labels = printed.length === 0 || printed === "null" ? null : JSON.parse(printed) as Record<string, string | null>;
  } catch {
    throw new Error(`the ${kind} '${name}' reports labels this run cannot read, so it is not treated as owned.`);
  }

  if (labels === null || typeof labels !== "object" || Array.isArray(labels)) {
    throw new Error(`the ${kind} '${name}' carries no labels at all, so it is not owned by run ${runId} and will not be removed.`);
  }

  if (labels[RUN_LABEL_KEY] !== runId || labels[SUITE_LABEL_KEY] !== SUITE_LABEL_VALUE) {
    throw new Error(
      `the ${kind} '${name}' is not labelled as created by run ${runId}, so it is not owned and will not be removed.`,
    );
  }
};

export const requireRunningContainer = (containerName: string): void => {
  const inspected = docker(["container", "inspect", "--format", "{{.State.Status}}", containerName]);
  if (inspected.code !== 0) {
    throw new Error(`container '${containerName}' is not present on the verified local Docker context: ${inspected.stderr.trim()}`);
  }

  const status = inspected.stdout.trim();
  if (status !== "running") {
    throw new Error(`container '${containerName}' is '${status}', not running, so its pg_dump and pg_restore are not usable.`);
  }
};

// The loopback endpoint and the container must be the same server: the published port this workflow
// connects to has to be the published mapping of the PostgreSQL port the container's own tools use.
export const requirePublishedPort = (containerName: string, hostPort: number): void => {
  const output = docker(["port", containerName, `${CONTAINER_PG_PORT}/tcp`]);
  if (output.code !== 0) {
    throw new Error(`docker port failed for '${containerName}': ${output.stderr.trim() || "the container publishes no " + CONTAINER_PG_PORT + "/tcp port"}`);
  }

  const reasons = decidePublishedPortMapping(output.stdout, containerName, hostPort);
  if (reasons.length > 0) {
    throw new Error(reasons.join(" "));
  }
};

export const resolveContainerTools = (containerName: string): ContainerTools => {
  const nameReasons = refuseContainerName(containerName, "container tool");
  if (nameReasons.length > 0) {
    throw new Error(nameReasons.join(" "));
  }

  requireRunningContainer(containerName);

  const dump = requireOk(docker(["exec", containerName, "pg_dump", "--version"]), "pg_dump --version");
  const restore = requireOk(docker(["exec", containerName, "pg_restore", "--version"]), "pg_restore --version");
  const pgDumpVersion = dump.stdout.trim();
  const pgRestoreVersion = restore.stdout.trim();
  if (majorVersionOf(pgDumpVersion) !== majorVersionOf(pgRestoreVersion)) {
    throw new Error(
      `pg_dump in '${containerName}' reports '${pgDumpVersion}' while pg_restore reports '${pgRestoreVersion}'. ` +
      "Mismatched tools are refused.",
    );
  }

  return { containerName, pgDumpVersion, pgRestoreVersion };
};

export const assertToolsMatchServerMajor = (tools: ContainerTools, serverMajorVersion: string): string => {
  const dumpMajor = majorVersionOf(tools.pgDumpVersion);
  if (dumpMajor !== serverMajorVersion) {
    throw new Error(
      `pg_dump reports '${tools.pgDumpVersion}' but the server is major version ${serverMajorVersion}. ` +
      "A mixed-version listings backup is refused.",
    );
  }

  return dumpMajor;
};

const validateTarget = (target: ContainerTarget): void => {
  for (const [kind, value] of [["database", target.database], ["role", target.role]] as const) {
    if (!DATABASE_IDENTIFIER_PATTERN.test(value)) {
      throw new Error(`The ${kind} '${value}' is not a safe PostgreSQL identifier.`);
    }
  }

  if (target.password.length === 0) {
    throw new Error("The password is empty.");
  }
};

const execEnvironment = (password: string): Record<string, string> => ({ ...baseEnvironment(), PGPASSWORD: password });

// Inside the container: the server it lives in, on the port PostgreSQL listens on there. Never the
// host's published port, which is a different address space.
const connectionArguments = (target: ContainerTarget): string[] => [
  `--host=127.0.0.1`,
  `--port=${String(CONTAINER_PG_PORT)}`,
  `--username=${target.role}`,
  `--dbname=${target.database}`,
];

const prepareStaging = (tools: ContainerTools, stagingDirectory: string): void => {
  requireOk(docker(["exec", tools.containerName, "mkdir", "-p", stagingDirectory]), "could not prepare the run's staging directory");
};

const removeStagingFile = (tools: ContainerTools, stagingFile: string): void => {
  docker(["exec", tools.containerName, "rm", "-f", stagingFile]);
};

const stagingFileOf = (stagingDirectory: string, name: string): string => `${stagingDirectory}/${name}`;

const copyOut = (tools: ContainerTools, stagingFile: string, hostPath: string): void => {
  fs.mkdirSync(path.dirname(path.resolve(hostPath)), { recursive: true });
  requireOk(docker(["cp", `${tools.containerName}:${stagingFile}`, hostPath], 300_000), `docker cp out of '${tools.containerName}'`);
};

const copyIn = (tools: ContainerTools, hostPath: string, stagingFile: string): void => {
  requireOk(docker(["cp", hostPath, `${tools.containerName}:${stagingFile}`], 300_000), `docker cp into '${tools.containerName}'`);
};

export type ArchiveToolRequest = {
  tools: ContainerTools;
  target: ContainerTarget;
  stagingDirectory: string;
  stagingFile: string;
};

// The dump this workflow uses: one schema, no owners, no privileges, no tablespaces, custom format,
// written inside the container and copied out to a run-owned path.
export const dumpArchive = (
  request: ArchiveToolRequest,
  hostArchivePath: string,
  extraArguments: string[],
): { bytes: number } => {
  validateTarget(request.target);
  prepareStaging(request.tools, request.stagingDirectory);

  const args = [
    "exec", "-e", "PGPASSWORD", request.tools.containerName, "pg_dump",
    ...connectionArguments(request.target),
    "--format=custom",
    "--no-owner",
    "--no-privileges",
    "--no-tablespaces",
    ...(extraArguments.length > 0 ? extraArguments : [`--schema=${LISTINGS_SCHEMA}`]),
    `--file=${request.stagingFile}`,
  ];

  try {
    requireOk(docker(args, 300_000, execEnvironment(request.target.password)), "pg_dump");
    copyOut(request.tools, request.stagingFile, hostArchivePath);
  } finally {
    removeStagingFile(request.tools, request.stagingFile);
  }

  const bytes = fs.existsSync(hostArchivePath) ? fs.statSync(hostArchivePath).size : 0;
  if (bytes === 0) {
    throw new Error("pg_dump produced no archive bytes.");
  }

  return { bytes };
};

// `pg_restore --list` reads the archive's own table of contents; it never executes the archive and it
// never connects to a server.
export const listArchive = (request: ArchiveToolRequest, hostArchivePath: string): string => {
  if (!fs.existsSync(hostArchivePath)) {
    throw new Error(`${hostArchivePath} does not exist.`);
  }

  prepareStaging(request.tools, request.stagingDirectory);
  copyIn(request.tools, hostArchivePath, request.stagingFile);
  try {
    const listed = requireOk(
      docker(["exec", request.tools.containerName, "pg_restore", "--list", request.stagingFile], 120_000),
      "pg_restore --list",
    );
    return listed.stdout;
  } finally {
    removeStagingFile(request.tools, request.stagingFile);
  }
};

// One transaction plus exit-on-error: either the whole archive lands or none of it does.
//
// `cleanExistingObjects` adds `--clean --if-exists`. A database created with TEMPLATE template0 already
// holds an empty `public` schema, so the archive's own `CREATE SCHEMA public` fails against it - that is
// the reason a native restore into a fresh clone needs the cleanup pass. It is therefore only ever
// allowed for a database the calling command created itself, and the caller has to say so out loud: on a
// database that already existed, `--clean` would drop someone else's objects before failing, and this
// workflow never touches a database it did not create.
export const restoreArchive = (
  request: ArchiveToolRequest,
  hostArchivePath: string,
  options: { cleanExistingObjects: boolean },
): void => {
  validateTarget(request.target);
  prepareStaging(request.tools, request.stagingDirectory);
  copyIn(request.tools, hostArchivePath, request.stagingFile);
  try {
    requireOk(docker([
      "exec", "-e", "PGPASSWORD", request.tools.containerName, "pg_restore",
      ...connectionArguments(request.target),
      "--no-owner",
      "--no-privileges",
      "--exit-on-error",
      "--single-transaction",
      ...(options.cleanExistingObjects ? ["--clean", "--if-exists"] : []),
      request.stagingFile,
    ], 300_000, execEnvironment(request.target.password)), "pg_restore");
  } finally {
    removeStagingFile(request.tools, request.stagingFile);
  }
};

// The isolated cluster this verification owns: its own container, its own explicitly created and
// labelled volume, its own role, published on a loopback port the run verified was free. The maintenance
// database is the image's own `postgres` - POSTGRES_DB is set to it explicitly, because the image would
// otherwise also create a database named after the run's role; every listings database is created by the
// run afterwards.
export type IsolatedCluster = {
  containerName: string;
  volumeName: string;
  runId: string;
  role: string;
  password: string;
  hostPort: number;
};

export type ClusterOwnership = { containerCreatedByThisRun: boolean; volumeCreatedByThisRun: boolean };

// The password reaches the container through a run-owned file, never through a command line.
//
// The volume is created by this function, with this run's labels on it. Leaving it to `docker run` would
// let Docker create an unlabelled volume that no later step can prove it owns - and a resource nobody can
// prove they own is a resource this workflow must leave behind.
export const startIsolatedCluster = (cluster: IsolatedCluster, envFilePath: string): ClusterOwnership => {
  if (containerExists(cluster.containerName)) {
    throw new Error(`container '${cluster.containerName}' already exists; this run refuses to use a container it did not create.`);
  }

  if (volumeExists(cluster.volumeName)) {
    throw new Error(`volume '${cluster.volumeName}' already exists; this run refuses to use a volume it did not create.`);
  }

  fs.writeFileSync(
    envFilePath,
    `POSTGRES_USER=${cluster.role}\nPOSTGRES_PASSWORD=${cluster.password}\nPOSTGRES_DB=${MAINTENANCE_DATABASE_NAME}\n`,
    "utf8",
  );

  let createdVolume = false;
  try {
    requireOk(docker([
      "volume", "create",
      "--label", `${RUN_LABEL_KEY}=${cluster.runId}`,
      "--label", `${SUITE_LABEL_KEY}=${SUITE_LABEL_VALUE}`,
      cluster.volumeName,
    ], 120_000), `docker volume create for '${cluster.volumeName}'`);
    createdVolume = true;

    // `docker volume create` is idempotent, so a name taken between the collision check and this call
    // would still exit 0. The labels are what decide whether the volume really belongs to this run.
    requireOwnershipLabels("volume", cluster.volumeName, cluster.runId);
  } catch (error) {
    // If the labels do not match this run, this function cannot know whether the volume is its own or
    // somebody else's, so it removes nothing and says exactly that.
    throw new Error(
      `could not start the isolated cluster for run ${cluster.runId}: ${(error as Error).message}` +
      (createdVolume
        ? ` The volume '${cluster.volumeName}' was created by this call but its labels do not prove it is this run's, ` +
          "so it was left in place for an operator to inspect."
        : ""),
    );
  }

  try {
    const started = docker([
      "run",
      "--detach",
      "--name", cluster.containerName,
      "--label", `${RUN_LABEL_KEY}=${cluster.runId}`,
      "--label", `${SUITE_LABEL_KEY}=${SUITE_LABEL_VALUE}`,
      "--volume", `${cluster.volumeName}:/var/lib/postgresql/data`,
      "--publish", `127.0.0.1:${cluster.hostPort}:${CONTAINER_PG_PORT}`,
      "--env-file", envFilePath,
      POSTGRES_IMAGE,
    ], 180_000);

    if (started.code !== 0) {
      throw new Error(`docker run failed for '${cluster.containerName}': ${started.stderr.trim() || started.stdout.trim()}`);
    }

    requireOwnershipLabels("container", cluster.containerName, cluster.runId);
  } catch (error) {
    // The container could not be started (or could not be proven to be this run's). The volume above was
    // created by this call and carries this run's labels, so cleaning it up is removal of this call's own
    // resource - and the result is checked, not claimed. A resource whose labels do not match this run is
    // left alone even though its name matches.
    const notes: string[] = [];
    try {
      requireOwnershipLabels("container", cluster.containerName, cluster.runId);
      requireOk(docker(["rm", "--force", cluster.containerName], 120_000), `docker rm for '${cluster.containerName}'`);
      notes.push(containerExists(cluster.containerName)
        ? `the container '${cluster.containerName}' is still present after this run tried to remove it`
        : `the container '${cluster.containerName}' this call created was removed again`);
    } catch (containerCleanupError) {
      notes.push(`the container '${cluster.containerName}' was not removed: ${(containerCleanupError as Error).message}`);
    }

    try {
      requireOwnershipLabels("volume", cluster.volumeName, cluster.runId);
      requireOk(docker(["volume", "rm", cluster.volumeName], 120_000), `docker volume rm for '${cluster.volumeName}'`);
      notes.push(volumeExists(cluster.volumeName)
        ? `the volume '${cluster.volumeName}' is still present after this run tried to remove it`
        : `the volume '${cluster.volumeName}' this call created was removed again`);
    } catch (volumeCleanupError) {
      notes.push(`the volume '${cluster.volumeName}' was not removed: ${(volumeCleanupError as Error).message}`);
    }

    throw new Error(`${(error as Error).message} (${notes.join("; ")}.)`);
  }

  return { containerCreatedByThisRun: true, volumeCreatedByThisRun: true };
};

// Ownership is proven by the labels before anything is removed, and every failure is reported instead of
// being turned into a quiet success. A resource this run did not create is left alone, and the result
// says `NOT removed` rather than claiming a removal it did not verify.
export const stopIsolatedCluster = (
  cluster: IsolatedCluster,
  ownership: ClusterOwnership,
): { containerRemoved: boolean; volumeRemoved: boolean; problems: string[] } => {
  const problems: string[] = [];
  let containerRemoved = false;
  let volumeRemoved = false;

  try {
    if (!ownership.containerCreatedByThisRun) {
      throw new Error(`this run never created the container '${cluster.containerName}', so it will not remove it.`);
    }

    requireOwnershipLabels("container", cluster.containerName, cluster.runId);
    const removed = docker(["rm", "--force", cluster.containerName], 120_000);
    containerRemoved = removed.code === 0 && !containerExists(cluster.containerName);
    if (!containerRemoved) {
      problems.push(`container '${cluster.containerName}' was not removed: ${removed.stderr.trim() || "it is still present"}`);
    }
  } catch (error) {
    problems.push((error as Error).message);
  }

  try {
    if (!ownership.volumeCreatedByThisRun) {
      throw new Error(`this run never created the volume '${cluster.volumeName}', so it will not remove it.`);
    }

    requireOwnershipLabels("volume", cluster.volumeName, cluster.runId);
    const removed = docker(["volume", "rm", cluster.volumeName], 120_000);
    volumeRemoved = removed.code === 0 && !volumeExists(cluster.volumeName);
    if (!volumeRemoved) {
      problems.push(`volume '${cluster.volumeName}' was not removed: ${removed.stderr.trim() || "it is still present"}`);
    }
  } catch (error) {
    problems.push((error as Error).message);
  }

  return { containerRemoved, volumeRemoved, problems };
};

// Removes the run's own in-container staging directories, and only if they are empty: `rmdir`, never
// `rm -r`. A directory that still holds something is reported rather than emptied, because the only
// thing that belongs in it is this run's own scratch archive. A directory that is not there at all is
// not a problem - a run that failed before it ever used the container never created it - so its
// absence is checked rather than assumed either way.
export const removeEmptyStagingDirectories = (containerName: string, directories: string[]): string[] => {
  const problems: string[] = [];
  for (const directory of directories) {
    const present = docker(["exec", containerName, "test", "-d", directory], 60_000);
    if (present.code !== 0) {
      continue;
    }

    const removed = docker(["exec", containerName, "rmdir", directory], 60_000);
    if (removed.code !== 0) {
      problems.push(`staging directory '${directory}' was not removed: ${removed.stderr.trim() || removed.stdout.trim() || "it is not empty"}`);
      continue;
    }

    const stillThere = docker(["exec", containerName, "test", "-d", directory], 60_000);
    if (stillThere.code === 0) {
      problems.push(`staging directory '${directory}' still exists after rmdir reported success.`);
    }
  }

  return problems;
};

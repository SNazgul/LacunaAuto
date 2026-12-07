// Ownership of every resource the live harness is allowed to destroy.
//
// The harness creates a run-unique database plus role (endpoint mode) or container plus volume
// (container mode). Removing a resource is only ever decided from this record, never from a target
// name: a name that already existed when the run started belongs to someone else, and a creation
// that stopped half way leaves behind exactly the resources that were really created.
//
//   - a refused creation (the name already existed) owns nothing, so the teardown issues no drop
//     and the pre-existing database, role, container, or volume survives;
//   - a partial creation (role created, database creation failed) owns only the role, so only the
//     role is dropped;
//   - a container run owns the container and the volume Docker created for it, and never a
//     database or role it did not create.
//
// Nothing here performs I/O: the setup observes what exists, this module decides what may be
// removed, and `live/setup/resource-ownership.test.ts` proves the decision without Docker or
// PostgreSQL.
export type ResourceKind = "database" | "role" | "container" | "volume";

export type ResourceOwnership = {
  databaseCreated: boolean;
  roleCreated: boolean;
  containerCreated: boolean;
  volumeCreated: boolean;
};

const OWNERSHIP_KEY: Record<ResourceKind, keyof ResourceOwnership> = {
  database: "databaseCreated",
  role: "roleCreated",
  container: "containerCreated",
  volume: "volumeCreated",
};

const RESOURCE_KINDS: ResourceKind[] = ["database", "role", "container", "volume"];

export const unownedResources = (): ResourceOwnership => ({
  databaseCreated: false,
  roleCreated: false,
  containerCreated: false,
  volumeCreated: false,
});

// Reads back an ownership record from a run descriptor. A descriptor written by an older harness
// has no record at all: that is reported as null so the teardown can fail closed instead of
// guessing that the names it was given belong to the run.
export const readOwnership = (
  value: Partial<ResourceOwnership> | null | undefined,
): ResourceOwnership | null => {
  if (value === null || value === undefined || typeof value !== "object") {
    return null;
  }

  return {
    databaseCreated: value.databaseCreated === true,
    roleCreated: value.roleCreated === true,
    containerCreated: value.containerCreated === true,
    volumeCreated: value.volumeCreated === true,
  };
};

// Returns a new record with one more resource owned. The previous snapshot is left untouched so a
// creation step can be recorded before the next step runs, and a failure between the two keeps the
// earlier snapshot true.
export const markCreated = (ownership: ResourceOwnership, kind: ResourceKind): ResourceOwnership => {
  const next: ResourceOwnership = { ...ownership };
  next[OWNERSHIP_KEY[kind]] = true;
  return next;
};

export const owns = (ownership: ResourceOwnership, kind: ResourceKind): boolean =>
  ownership[OWNERSHIP_KEY[kind]];

// Exactly the removal commands this run is allowed to issue.
export const createdKinds = (ownership: ResourceOwnership): ResourceKind[] =>
  RESOURCE_KINDS.filter(kind => owns(ownership, kind));

// Names that were already present when the run started. Creation refuses them, and the teardown
// must leave every one of them behind.
export const collidingNames = (existingNames: Record<string, boolean>): string[] =>
  Object.entries(existingNames)
    .filter(([, exists]) => exists === true)
    .map(([name]) => name);

// A surviving resource is explained only when this run recorded it as pre-existing. A name this run
// created that survived, and an orphan from an older crashed run, are both unexplained.
export const unexplainedSurvivingNames = (survivingNames: string[], preexistingNames: string[]): string[] =>
  survivingNames.filter(name => !preexistingNames.includes(name));

export const describeOwnership = (ownership: ResourceOwnership, preexistingNames: string[]): string => {
  const created = createdKinds(ownership);
  return `created by this run: ${created.length > 0 ? created.join(", ") : "none"}` +
    ` | pre-existing and never removed: ${preexistingNames.length > 0 ? preexistingNames.join(", ") : "none"}`;
};

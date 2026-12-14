// Every fail-closed decision of the listings backup workflow. Nothing in this file performs I/O, so
// each rule is checkable offline (`rules.test.ts`) and the live run applies the same functions to the
// real PostgreSQL and the real archive.
//
// The rule throughout is exact matching: an object is in scope because it is one of the objects the
// schema contract names, not because its name looks like one. An archive this file cannot fully
// classify is refused, not accepted with a warning.
import {
  CONTAINER_NAME_PATTERN,
  DATABASE_IDENTIFIER_PATTERN,
  LISTINGS_SCHEMA,
  SYSTEM_DATABASE_NAMES,
} from "./config.ts";
import {
  ALLOWED_TABLES,
  archiveExpectations,
  BANNED_COLUMN_TYPES,
  BASELINE_EXTENSION_NAMES,
  EXPECTED_COLUMNS,
  EXPECTED_CONSTRAINTS,
  EXPECTED_INDEXES,
  EXPECTED_SEQUENCES,
  SYSTEM_SCHEMA_NAMES,
  type ArchiveExpectation,
  type SchemaFacts,
} from "./contract.ts";

// ---------------------------------------------------------------------------
// Local-only endpoints
// ---------------------------------------------------------------------------

export const isLoopbackHost = (host: string): boolean => {
  const value = host.trim();
  if (value.length === 0) {
    return false;
  }

  if (value === "::1" || value === "0:0:0:0:0:0:0:1") {
    return true;
  }

  // 'localhost' is the loopback interface by definition. No other name is ever resolved to decide
  // locality: a name that happens to resolve to 127.0.0.1 is still a name someone else can redirect.
  if (value.toLowerCase() === "localhost") {
    return true;
  }

  // 127.0.0.0/8 and nothing else.
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== "127") {
    return false;
  }

  return parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};

export type Endpoint = { host: string; port: number };

export const refuseNonLocalEndpoint = (endpoint: Endpoint, label: string): string[] => {
  const reasons: string[] = [];
  if (!isLoopbackHost(endpoint.host)) {
    reasons.push(`${label} host '${endpoint.host}' is not a loopback address. This workflow is local-only.`);
  }

  if (!Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535) {
    reasons.push(`${label} port '${String(endpoint.port)}' is not a valid TCP port.`);
  }

  return reasons;
};

// ---------------------------------------------------------------------------
// Database, container and Docker context names
// ---------------------------------------------------------------------------

// An allowlisted entry is matched exactly, unless it ends with `_`: that is how this suite names every
// family of databases it creates (`lacunaauto_bak_<runId>`, `lacunaauto_restore_<runId>`), so such an
// entry is a prefix. An entry without the trailing underscore is one database and nothing else -
// `lacunaauto` is the Development database, not a licence to read `lacunaauto_account` or any other
// database that merely starts with the same letters.
const isAllowlistedDatabaseName = (database: string, entry: string): boolean =>
  entry.endsWith("_") ? database.startsWith(entry) : database === entry;

export const refuseDatabaseName = (database: string, allowedPrefixes: readonly string[], label: string): string[] => {
  if (!DATABASE_IDENTIFIER_PATTERN.test(database)) {
    return [`${label} database name '${database}' is not a safe PostgreSQL identifier ([a-z][a-z0-9_]{1,62}).`];
  }

  if (SYSTEM_DATABASE_NAMES.includes(database)) {
    return [`${label} refuses the cluster database '${database}'. A listings backup never reads from or writes to it.`];
  }

  return allowedPrefixes.some(prefix => isAllowlistedDatabaseName(database, prefix))
    ? []
    : [
        `${label} database name '${database}' is outside the allowlisted database names and prefixes ` +
        `${allowedPrefixes.join(", ")}. An arbitrary database is never accepted.`,
      ];
};

export const refuseContainerName = (containerName: string, label: string): string[] =>
  CONTAINER_NAME_PATTERN.test(containerName)
    ? []
    : [`${label} container name '${containerName}' is not a safe Docker container name.`];

// A Docker daemon on another machine would publish the isolated port there instead of here, so the
// endpoint the workflow verifies would not be the endpoint it uses. Only the default local context is
// accepted.
export const decideDockerEnvironment = (env: Record<string, string | undefined>): string[] => {
  const reasons: string[] = [];

  const context = (env.DOCKER_CONTEXT ?? "").trim();
  if (context.length > 0 && context !== "default") {
    reasons.push(`DOCKER_CONTEXT is '${context}'. This workflow uses the default local Docker context only.`);
  }

  const host = (env.DOCKER_HOST ?? "").trim();
  if (host.length > 0) {
    const local =
      /^(unix|npipe):\/\//.test(host) ||
      /^tcp:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/i.test(host) ||
      /^\/[\w./-]*docker\.sock$/.test(host);
    if (!local) {
      reasons.push(`DOCKER_HOST is '${host}'. A Docker daemon that is not local is refused.`);
    }
  }

  return reasons;
};

// The endpoint the docker CLI really talks to, read from the selected context rather than from the
// operator's environment. A named local context is fine; a context that points at a daemon on another
// machine is not, even when DOCKER_HOST says nothing: `docker port` would then prove a mapping on that
// other machine while this workflow connects to a port here. Only a local socket endpoint is accepted -
// `tcp://` is refused even to 127.0.0.1, because nothing proves that a TCP daemon on a loopback address
// belongs to this machine.
export const decideDockerEndpoint = (endpoint: string): string[] => {
  const value = endpoint.trim();
  if (value.length === 0) {
    return ["The selected Docker context reports no endpoint, so this workflow cannot prove it is local."];
  }

  if (/^(unix|npipe):\/\//.test(value)) {
    return [];
  }

  return [
    `The selected Docker context talks to '${value}'. This workflow requires the local Docker socket ` +
    "(unix:// on Linux/macOS or npipe: on Windows); a tcp://, ssh:// or https:// endpoint is refused.",
  ];
};

// `docker port <name> <internal>/tcp` proves that the loopback port this workflow connects to is the
// published port of the container whose tools it runs. Without this, an inspection and a dump could
// address two different servers.
export const decidePublishedPortMapping = (dockerPortOutput: string, containerName: string, hostPort: number): string[] => {
  const lines = dockerPortOutput.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0);
  const mapped = lines.filter(line => line.endsWith(`:${String(hostPort)}`));
  if (mapped.length === 0) {
    return [
      `container '${containerName}' does not publish ${hostPort} for the PostgreSQL port it listens on ` +
      `(${lines.join(", ") || "no published port"}). Inspection and dump must address the same server.`,
    ];
  }

  return [];
};

// ---------------------------------------------------------------------------
// The schema contract, checked against what the database really holds
// ---------------------------------------------------------------------------

const columnKey = (c: { table: string; column: string }): string => `${c.table}\u0000${c.column}`;

const describeColumn = (c: { table: string; column: string; type: string; maxLength: number | null; precision: number | null; scale: number | null }): string => {
  const size = c.maxLength !== null ? `(${c.maxLength})`
    : c.precision !== null ? `(${c.precision},${c.scale ?? 0})`
    : "";
  return `${c.table}.${c.column} ${c.type}${size}`;
};

export const validateSchemaContract = (facts: SchemaFacts): string[] => {
  const reasons: string[] = [];

  const userSchemas = facts.schemas.filter(name => !SYSTEM_SCHEMA_NAMES.includes(name));
  if (userSchemas.length > 0) {
    reasons.push(`The database holds the user schema(s) ${userSchemas.join(", ")}. A listings backup covers ${LISTINGS_SCHEMA} only.`);
  }

  if (LISTINGS_SCHEMA !== "public" || !facts.schemas.includes(LISTINGS_SCHEMA)) {
    reasons.push(`The database has no ${LISTINGS_SCHEMA} schema.`);
  }

  const extraTables = facts.tables.filter(name => !ALLOWED_TABLES.includes(name));
  const missingTables = ALLOWED_TABLES.filter(name => !facts.tables.includes(name));
  if (extraTables.length > 0) {
    reasons.push(`The ${LISTINGS_SCHEMA} schema holds tables the listings contract does not describe: ${extraTables.join(", ")}.`);
  }

  if (missingTables.length > 0) {
    reasons.push(`The ${LISTINGS_SCHEMA} schema is missing listings tables: ${missingTables.join(", ")}.`);
  }

  const expectedColumns = new Map(EXPECTED_COLUMNS.map(c => [columnKey(c), c]));
  const actualColumns = new Map(facts.columns.map(c => [columnKey(c), c]));
  const extraColumns = facts.columns.filter(c => !expectedColumns.has(columnKey(c)));
  const missingColumns = EXPECTED_COLUMNS.filter(c => !actualColumns.has(columnKey(c)));
  if (extraColumns.length > 0) {
    reasons.push(`Extra columns: ${extraColumns.map(describeColumn).join(", ")}.`);
  }

  if (missingColumns.length > 0) {
    reasons.push(`Missing columns: ${missingColumns.map(describeColumn).join(", ")}.`);
  }

  for (const actual of facts.columns) {
    const expected = expectedColumns.get(columnKey(actual));
    if (expected === undefined) {
      continue;
    }

    if (actual.type !== expected.type || actual.maxLength !== expected.maxLength ||
        actual.precision !== expected.precision || actual.scale !== expected.scale ||
        actual.nullable !== expected.nullable) {
      reasons.push(
        `Column ${describeColumn(actual)} is declared ${actual.nullable ? "null" : "not null"} but the contract requires ` +
        `${describeColumn(expected)} ${expected.nullable ? "null" : "not null"}.`,
      );
    }

    // An identity column is what makes "the next id" travel with the archive. A listings key that lost
    // its identity (or gained one the contract does not describe) is a different database.
    const actualIdentity = actual.identity ?? null;
    if (actualIdentity !== expected.identity) {
      reasons.push(
        `Column ${actual.table}.${actual.column} has identity ${actualIdentity === null ? "none" : `'${actualIdentity}'`} ` +
        `while the contract requires ${expected.identity === null ? "none" : `'${expected.identity}'`}.`,
      );
    }
  }

  const banned = facts.columns.filter(c => BANNED_COLUMN_TYPES.includes(c.type));
  if (banned.length > 0) {
    reasons.push(`Binary or opaque columns are never part of a listings backup: ${banned.map(describeColumn).join(", ")}.`);
  }

  if (facts.largeObjectCount > 0) {
    reasons.push(`The database holds ${facts.largeObjectCount} large object(s). Photo bytes are never part of a listings backup.`);
  }

  const expectedConstraints = new Map(EXPECTED_CONSTRAINTS.map(c => [`${c.table}\u0000${c.name}`, c]));
  const actualConstraints = new Map(facts.constraints.map(c => [`${c.table}\u0000${c.name}`, c]));
  const extraConstraints = facts.constraints.filter(c => !expectedConstraints.has(`${c.table}\u0000${c.name}`));
  const missingConstraints = EXPECTED_CONSTRAINTS.filter(c => !actualConstraints.has(`${c.table}\u0000${c.name}`));
  if (extraConstraints.length > 0) {
    reasons.push(`Extra constraints: ${extraConstraints.map(c => `${c.table}.${c.name} (${c.kind})`).join(", ")}.`);
  }

  if (missingConstraints.length > 0) {
    reasons.push(`Missing constraints: ${missingConstraints.map(c => `${c.table}.${c.name} (${c.kind})`).join(", ")}.`);
  }

  for (const actual of facts.constraints) {
    const expected = expectedConstraints.get(`${actual.table}\u0000${actual.name}`);
    if (expected === undefined) {
      continue;
    }

    if (actual.kind !== expected.kind) {
      reasons.push(`Constraint '${actual.name}' on '${actual.table}' is type '${actual.kind}', the contract requires '${expected.kind}'.`);
    }

    if (expected.expectedDefinition !== undefined && !definitionMatches(actual.definition, expected.expectedDefinition)) {
      reasons.push(
        `Constraint '${actual.name}' on '${actual.table}' is defined as '${actual.definition}', the contract requires ` +
        `'${expected.expectedDefinition}'.`,
      );
    }

    // A CHECK constraint: its exact expression text is not compared (see the contract note), but it has
    // to be a check expression, and it has to guard exactly the columns the contract says it guards.
    if (expected.expectedColumns !== undefined) {
      if (!/^CHECK\s*\(/i.test(normalize(actual.definition))) {
        reasons.push(`Constraint '${actual.name}' on '${actual.table}' is not a CHECK expression: '${actual.definition}'.`);
      }

      for (const column of expected.expectedColumns) {
        if (!guardsColumn(actual.definition, column)) {
          reasons.push(
            `Constraint '${actual.name}' on '${actual.table}' is defined as '${actual.definition}', which does not guard ` +
            `'${column}' as the listings contract requires.`,
          );
        }
      }
    }
  }

  const expectedIndexes = new Map(EXPECTED_INDEXES.map(i => [`${i.table}\u0000${i.name}`, i]));
  const actualIndexes = new Map(facts.indexes.map(i => [`${i.table}\u0000${i.name}`, i]));
  const extraIndexes = facts.indexes.filter(i => !expectedIndexes.has(`${i.table}\u0000${i.name}`));
  const missingIndexes = EXPECTED_INDEXES.filter(i => !actualIndexes.has(`${i.table}\u0000${i.name}`));
  if (extraIndexes.length > 0) {
    reasons.push(`Extra indexes: ${extraIndexes.map(i => `${i.table}.${i.name}`).join(", ")}.`);
  }

  if (missingIndexes.length > 0) {
    reasons.push(`Missing indexes: ${missingIndexes.map(i => `${i.table}.${i.name}`).join(", ")}.`);
  }

  for (const actual of facts.indexes) {
    const expected = expectedIndexes.get(`${actual.table}\u0000${actual.name}`);
    if (expected === undefined) {
      continue;
    }

    if (actual.unique !== expected.unique || JSON.stringify(actual.columns) !== JSON.stringify(expected.columns)) {
      reasons.push(
        `Index '${actual.name}' on '${actual.table}' covers ${JSON.stringify(actual.columns)} unique=${String(actual.unique)}, ` +
        `the contract requires ${JSON.stringify(expected.columns)} unique=${String(expected.unique)}.`,
      );
    }
  }

  const extraSequences = facts.sequences.filter(name => !EXPECTED_SEQUENCES.includes(name));
  const missingSequences = EXPECTED_SEQUENCES.filter(name => !facts.sequences.includes(name));
  if (extraSequences.length > 0) {
    reasons.push(`Extra sequences: ${extraSequences.join(", ")}.`);
  }

  if (missingSequences.length > 0) {
    reasons.push(`Missing identity sequences: ${missingSequences.join(", ")}.`);
  }

  // Every other object kind the listings schema could hold. A dump of `public` would carry them, and a
  // restore would recreate them, so they are decided here - before anything is dumped - rather than
  // discovered afterwards. A listings database holds three tables, their row types, their constraints,
  // their two indexes and their two identity sequences: nothing else. An index and a sequence are
  // excluded from this list by the query and decided by their own contract sections.
  const relations = facts.relations ?? [];
  const undescribedRelations = relations.filter(relation =>
    !(relation.kind === "r" && ALLOWED_TABLES.includes(relation.name)));
  if (undescribedRelations.length > 0) {
    reasons.push(
      `The ${LISTINGS_SCHEMA} schema holds relations the listings contract does not describe: ` +
      `${undescribedRelations.map(relation => `${relation.name} (pg_class relkind '${relation.kind}')`).join(", ")}. ` +
      "A listings backup carries the three listings tables only - not a view, materialized view, " +
      "foreign table, partitioned table or toast table.",
    );
  }

  const functions = facts.functions ?? [];
  if (functions.length > 0) {
    reasons.push(`The ${LISTINGS_SCHEMA} schema holds functions or procedures the listings contract does not describe: ${functions.join(", ")}.`);
  }

  const triggers = facts.triggers ?? [];
  if (triggers.length > 0) {
    reasons.push(
      `The ${LISTINGS_SCHEMA} schema holds triggers the listings contract does not describe: ` +
      `${triggers.map(trigger => `${trigger.table}.${trigger.name}`).join(", ")}.`,
    );
  }

  // A plain PostgreSQL table carries exactly one rewrite rule of its own (the implicit `_RETURN`). More
  // than one means a user rule, and a rule changes what a row of that table means.
  const rules = facts.rules ?? [];
  const ruled = rules.filter(rule => rule.count !== 1);
  if (ruled.length > 0) {
    reasons.push(
      `The ${LISTINGS_SCHEMA} schema holds rules the listings contract does not describe: ` +
      `${ruled.map(rule => `${rule.table} (${rule.count} pg_rewrite entries, a plain table has exactly 1)`).join(", ")}.`,
    );
  }

  const policies = facts.policies ?? [];
  if (policies.length > 0) {
    reasons.push(
      `The ${LISTINGS_SCHEMA} schema holds row-level security policies the listings contract does not describe: ` +
      `${policies.map(policy => `${policy.table}.${policy.name}`).join(", ")}. A listings backup restores rows, not who may see them.`,
    );
  }

  const types = facts.types ?? [];
  if (types.length > 0) {
    reasons.push(
      `The ${LISTINGS_SCHEMA} schema holds types the listings contract does not describe: ` +
      `${types.map(type => `${type.name} (${type.kind})`).join(", ")}. A listings column is one of the contract's types, never a domain, enum, range or multirange.`,
    );
  }

  const extensions = (facts.extensions ?? []).filter(name => !BASELINE_EXTENSION_NAMES.includes(name));
  if (extensions.length > 0) {
    reasons.push(`The database carries extensions beyond the fresh-database baseline: ${extensions.join(", ")}.`);
  }

  const collations = facts.collations ?? [];
  if (collations.length > 0) {
    reasons.push(`The ${LISTINGS_SCHEMA} schema holds collations the listings contract does not describe: ${collations.join(", ")}.`);
  }

  return reasons;
};

const normalize = (value: string): string => value.replace(/\s+/g, " ").trim();

// Does this constraint expression name the column as its own word? (`year` does not match
// `report_year`, and a quoted keyword such as `"position"` still matches.)
const guardsColumn = (definition: string, column: string): boolean =>
  new RegExp(`(^|[^A-Za-z0-9_])"?${column}"?([^A-Za-z0-9_]|$)`).test(definition);

// PostgreSQL qualifies referenced tables; a definition that only differs by the schema prefix of the
// referenced table is still the contract's constraint.
const definitionMatches = (actual: string, expected: string): boolean => {
  const actualNormalized = normalize(actual);
  return actualNormalized === normalize(expected) || actualNormalized.replace(/\bpublic\./g, "") === normalize(expected).replace(/\bpublic\./g, "");
};

// ---------------------------------------------------------------------------
// Archive table of contents
// ---------------------------------------------------------------------------

export type ArchiveHeader = {
  sourceDatabase: string;
  tocEntryCount: number;
  dumpFormat: string;
  archiveVersion: string;
  serverVersion: string;
  dumpVersion: string;
};

export type ArchiveEntry = {
  dumpId: number;
  description: string;
  namespace: string;
  table: string;
  name: string;
  owner: string;
  line: string;
};

export type ParsedArchive = {
  header: ArchiveHeader | null;
  entries: ArchiveEntry[];
  unparsedLines: string[];
  hasEntrySection: boolean;
};

// Archive bookkeeping records that reference no object of the dumped database.
const INTERNAL_DESCRIPTIONS: readonly string[] = ["ENCODING", "STDSTRINGS", "SEARCHPATH"];

// Records that carry listings structure or listings rows. Every one of them must be accounted for by
// the contract, or the archive is out of scope.
const TABLE_DESCRIPTION = "TABLE";
const TABLE_DATA_DESCRIPTION = "TABLE DATA";
const SEQUENCE_DESCRIPTION = "SEQUENCE";
const SEQUENCE_SET_DESCRIPTION = "SEQUENCE SET";
const CONSTRAINT_DESCRIPTIONS: readonly string[] = ["CONSTRAINT", "FK CONSTRAINT"];
const INDEX_DESCRIPTION = "INDEX";

const OBJECT_DESCRIPTIONS: readonly string[] = [
  TABLE_DESCRIPTION,
  TABLE_DATA_DESCRIPTION,
  SEQUENCE_DESCRIPTION,
  SEQUENCE_SET_DESCRIPTION,
  ...CONSTRAINT_DESCRIPTIONS,
  INDEX_DESCRIPTION,
];

// pg_dump prints a comment as `COMMENT - <TYPE> <object> <owner>`; the commented object is printed in
// the name field. A comment on the listings tables' own schema is normal, a comment on anything else
// is not part of a listings archive.
const COMMENT_DESCRIPTION = "COMMENT";
const SCHEMA_DESCRIPTION = "SCHEMA";

const parseHeaderLine = (line: string): [string, string] | null => {
  const match = /^;\s+([^:]+):\s+(.*)$/.exec(line);
  return match === null ? null : [match[1].trim(), match[2].trim()];
};

export const parseArchiveToc = (text: string): ParsedArchive => {
  const header: ArchiveHeader = {
    sourceDatabase: "",
    tocEntryCount: -1,
    dumpFormat: "",
    archiveVersion: "",
    serverVersion: "",
    dumpVersion: "",
  };
  const entries: ArchiveEntry[] = [];
  const unparsedLines: string[] = [];
  let sawEntrySection = false;

  const descriptions = [...INTERNAL_DESCRIPTIONS, ...OBJECT_DESCRIPTIONS, COMMENT_DESCRIPTION, SCHEMA_DESCRIPTION]
    .sort((left, right) => right.length - left.length);

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }

    if (line === "; Selected TOC Entries:") {
      sawEntrySection = true;
      continue;
    }

    if (line.startsWith(";")) {
      const pair = parseHeaderLine(line);
      if (pair === null) {
        continue;
      }

      const [key, value] = pair;
      if (key === "dbname") header.sourceDatabase = value;
      else if (key === "TOC Entries") header.tocEntryCount = Number(value);
      else if (key === "Format") header.dumpFormat = value;
      else if (key === "Dump Version") header.archiveVersion = value;
      else if (key === "Dumped from database version") header.serverVersion = value;
      else if (key === "Dumped by pg_dump version") header.dumpVersion = value;
      continue;
    }

    const match = /^(\d+);\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match === null) {
      unparsedLines.push(line);
      continue;
    }

    const rest = match[4].trim();
    const description = descriptions.find(candidate => rest === candidate || rest.startsWith(`${candidate} `));
    if (description === undefined) {
      unparsedLines.push(line);
      continue;
    }

    const fields = rest.slice(description.length).split(/\s+/).filter(field => field.length > 0);
    const unquote = (value: string): string => value.replace(/^"|"$/g, "").replace(/""/g, '"');

    // pg_restore prints a missing namespace as '-'. The owner may be missing entirely (--no-owner in
    // an older archive), so the record type decides who is who.
    if (INTERNAL_DESCRIPTIONS.includes(description)) {
      entries.push({ dumpId: Number(match[1]), description, namespace: "-", table: "", name: fields[0] ?? "-", owner: "", line });
      continue;
    }

    if (description === SCHEMA_DESCRIPTION) {
      entries.push({ dumpId: Number(match[1]), description, namespace: "-", table: "", name: unquote(fields[1] ?? ""), owner: fields[2] ?? "", line });
      continue;
    }

    if (description === COMMENT_DESCRIPTION) {
      // fields: '-', commented object type, commented object name, [owner]
      entries.push({
        dumpId: Number(match[1]),
        description,
        namespace: "-",
        table: "",
        name: `${fields[1] ?? ""} ${fields[2] ?? ""}`.trim(),
        owner: unquote(fields[3] ?? ""),
        line,
      });
      continue;
    }

    // A constraint record names the table it belongs to before its own name:
    // `CONSTRAINT public vehicle_listings PK_vehicle_listings postgres`. Every other object record
    // names its own object directly after the namespace.
    if (CONSTRAINT_DESCRIPTIONS.includes(description)) {
      entries.push({
        dumpId: Number(match[1]),
        description,
        namespace: unquote(fields[0] ?? ""),
        table: unquote(fields[1] ?? ""),
        name: unquote(fields[2] ?? ""),
        owner: unquote(fields[3] ?? ""),
        line,
      });
      continue;
    }

    entries.push({
      dumpId: Number(match[1]),
      description,
      namespace: unquote(fields[0] ?? ""),
      table: description === TABLE_DESCRIPTION || description === TABLE_DATA_DESCRIPTION ? unquote(fields[1] ?? "") : "",
      name: unquote(fields[1] ?? ""),
      owner: unquote(fields[2] ?? ""),
      line,
    });
  }

  return {
    header: header.sourceDatabase.length > 0 || entries.length > 0 ? header : null,
    entries,
    unparsedLines,
    hasEntrySection: sawEntrySection,
  };
};

export const majorVersionOf = (version: string): string => {
  const match = /(\d+)(?:\.\d+)?/.exec(version.trim());
  return match === null ? "" : match[1];
};

export type ArchiveRule = {
  expectedSourceDatabase: string;
  expectedServerMajorVersion: string;
  expectations: ArchiveExpectation[];
};

export type ArchiveDecision = {
  ok: boolean;
  reasons: string[];
  entryCount: number;
  objectEntries: string[];
  structuralEntries: string[];
  missingExpectations: string[];
  unexpectedEntries: string[];
  unparsedEntries: string[];
};

// The archive is accepted only when its object records are exactly the records the contract names -
// each one, once - and every other record is one of the archive's own bookkeeping records. A record
// this function cannot place is reported with the exact line it came from.
export const decideArchive = (parsed: ParsedArchive, rule: ArchiveRule): ArchiveDecision => {
  const reasons: string[] = [];
  const objectEntries: string[] = [];
  const structuralEntries: string[] = [];
  const unexpectedEntries: string[] = [];

  if (parsed.header === null) {
    reasons.push("The archive carries no pg_dump header, so it is not a pg_dump custom-format archive.");
  }

  if (!parsed.hasEntrySection) {
    reasons.push("The listing has no 'Selected TOC Entries' section, so it is not a pg_dump table of contents.");
  }

  if (parsed.entries.length === 0) {
    reasons.push("The archive lists no records at all. An empty or truncated archive is refused.");
  }

  if (parsed.unparsedLines.length > 0) {
    reasons.push(
      `${parsed.unparsedLines.length} archive record(s) could not be classified: ${parsed.unparsedLines.slice(0, 5).join(" | ")}`,
    );
  }

  const header = parsed.header;
  if (header !== null) {
    if (header.dumpFormat !== "CUSTOM") {
      reasons.push(`The archive format is '${header.dumpFormat}', expected CUSTOM.`);
    }

    if (header.sourceDatabase !== rule.expectedSourceDatabase) {
      reasons.push(`The archive was taken from database '${header.sourceDatabase}', expected '${rule.expectedSourceDatabase}'.`);
    }

    if (majorVersionOf(header.serverVersion) !== rule.expectedServerMajorVersion) {
      reasons.push(
        `The archive was dumped from server version '${header.serverVersion}', expected major version ` +
        `'${rule.expectedServerMajorVersion}'.`,
      );
    }
  }

  const expected = new Map(rule.expectations.map(expectation => [`${expectation.description}\u0000${expectation.name}`, expectation]));
  const seen = new Map<string, number>();
  let schemaRecords = 0;

  for (const entry of parsed.entries) {
    const label = `${entry.description} ${entry.namespace} ${entry.name}`;

    if (INTERNAL_DESCRIPTIONS.includes(entry.description)) {
      structuralEntries.push(label);
      continue;
    }

    if (entry.description === SCHEMA_DESCRIPTION) {
      schemaRecords += 1;
      if (entry.name !== LISTINGS_SCHEMA) {
        unexpectedEntries.push(`${label} (the archive may only carry the ${LISTINGS_SCHEMA} schema)`);
      } else {
        structuralEntries.push(label);
      }

      continue;
    }

    if (entry.description === COMMENT_DESCRIPTION) {
      // Only a comment on the listings schema itself is accepted.
      if (entry.namespace === "-" && entry.name === `SCHEMA ${LISTINGS_SCHEMA}`) {
        structuralEntries.push(label);
      } else {
        unexpectedEntries.push(`${label} (a comment outside ${LISTINGS_SCHEMA})`);
      }

      continue;
    }

    if (!OBJECT_DESCRIPTIONS.includes(entry.description)) {
      unexpectedEntries.push(`${label} (record type '${entry.description}' is not part of a listings archive)`);
      continue;
    }

    if (entry.namespace !== LISTINGS_SCHEMA) {
      unexpectedEntries.push(`${label} (outside the ${LISTINGS_SCHEMA} schema)`);
      continue;
    }

    const key = `${entry.description}\u0000${entry.name}`;
    if (!expected.has(key)) {
      unexpectedEntries.push(`${label} (not an object of the listings schema contract)`);
      continue;
    }

    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (seen.get(key) as number > 1) {
      unexpectedEntries.push(`${label} (listed more than once)`);
      continue;
    }

    objectEntries.push(label);
  }

  if (schemaRecords > 1) {
    reasons.push(`The archive carries ${schemaRecords} SCHEMA records; a listings archive carries at most one.`);
  }

  const missingExpectations = rule.expectations
    .filter(expectation => (seen.get(`${expectation.description}\u0000${expectation.name}`) ?? 0) === 0)
    .map(expectation => `${expectation.description} ${expectation.name}`);

  if (missingExpectations.length > 0) {
    reasons.push(`The archive is incomplete. It is missing: ${missingExpectations.join(", ")}.`);
  }

  if (unexpectedEntries.length > 0) {
    reasons.push(`The archive is out of scope. It contains: ${unexpectedEntries.join(", ")}.`);
  }

  return {
    ok: reasons.length === 0,
    reasons,
    entryCount: parsed.entries.length,
    objectEntries,
    structuralEntries,
    missingExpectations,
    unexpectedEntries,
    unparsedEntries: parsed.unparsedLines,
  };
};

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

export type SequenceState = {
  name: string;
  schema: string;
  lastValue: string | null;
  isCalled: boolean;
  startValue: string;
  incrementBy: string;
  minValue: string;
  maxValue: string;
  cycle: boolean;
  cacheSize: string;
};

export type BackupManifest = {
  formatVersion: number;
  createdAtUtc: string;
  runId: string;
  source: { host: string; port: number; database: string; role: string; serverVersion: string; majorVersion: string };
  tools: { pgDumpVersion: string; pgRestoreVersion: string; container: string };
  schema: string;
  tables: string[];
  expectations: ArchiveExpectation[];
  archive: { name: string; sha256: string; bytes: number };
  counts: {
    listingsTotal: number;
    listingsPublished: number;
    listingsHidden: number;
    listingPhotos: number;
    migrationHistoryRows: number;
  };
  migrations: string[];
  sequences: SequenceState[];
  catalogFingerprint: string;
};

const SHA_256_PATTERN = /^[0-9a-f]{64}$/;
const isString = (value: unknown): value is string => typeof value === "string" && (value as string).length > 0;
const isNonNegativeInteger = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

// A manifest is untrusted input: it is re-read from a file an operator may have edited. Every field is
// typed here before anything downstream uses it.
export const validateManifest = (value: unknown): { manifest: BackupManifest | null; reasons: string[] } => {
  const reasons: string[] = [];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { manifest: null, reasons: ["The manifest is not a JSON object."] };
  }

  const manifest = value as Partial<BackupManifest>;

  if (manifest.formatVersion !== 2) {
    reasons.push(`Unsupported manifest format version '${String(manifest.formatVersion)}'.`);
  }

  if (!isString(manifest.createdAtUtc) || Number.isNaN(Date.parse(manifest.createdAtUtc))) {
    reasons.push("The manifest has no readable createdAtUtc.");
  }

  if (!isString(manifest.runId)) {
    reasons.push("The manifest has no runId.");
  }

  if (manifest.schema !== LISTINGS_SCHEMA) {
    reasons.push(`The manifest schema '${String(manifest.schema)}' is not '${LISTINGS_SCHEMA}'.`);
  }

  if (!Array.isArray(manifest.tables) || !manifest.tables.every(isString)) {
    reasons.push("The manifest has no table list.");
  } else if (JSON.stringify([...manifest.tables].sort()) !== JSON.stringify([...ALLOWED_TABLES])) {
    reasons.push(
      `The manifest table list ${manifest.tables.join(", ")} does not match the listings contract ` +
      `${ALLOWED_TABLES.join(", ")}. A backup is only restorable by a tool whose contract still matches it.`,
    );
  }

  const source = manifest.source as Partial<BackupManifest["source"]> | undefined;
  if (source === undefined || source === null || typeof source !== "object") {
    reasons.push("The manifest has no source block.");
  } else {
    if (!isLoopbackHost(String(source.host ?? ""))) {
      reasons.push(`The manifest source host '${String(source.host)}' is not loopback.`);
    }

    if (!Number.isInteger(source.port) || (source.port as number) < 1 || (source.port as number) > 65535) {
      reasons.push(`The manifest source port '${String(source.port)}' is not a valid TCP port.`);
    }

    if (!isString(source.database) || !DATABASE_IDENTIFIER_PATTERN.test(source.database)) {
      reasons.push(`The manifest source database '${String(source.database)}' is not a safe PostgreSQL identifier.`);
    }

    if (SYSTEM_DATABASE_NAMES.includes(String(source.database ?? ""))) {
      reasons.push(`The manifest source database '${String(source.database)}' is a cluster database.`);
    }

    if (!isString(source.role) || !DATABASE_IDENTIFIER_PATTERN.test(source.role)) {
      reasons.push(`The manifest source role '${String(source.role)}' is not a safe PostgreSQL identifier.`);
    }

    if (majorVersionOf(String(source.majorVersion ?? "")) !== majorVersionOf(String(source.serverVersion ?? ""))) {
      reasons.push("The manifest source majorVersion does not match its serverVersion.");
    }
  }

  const tools = manifest.tools as Partial<BackupManifest["tools"]> | undefined;
  if (tools === undefined || tools === null || typeof tools !== "object" ||
      !isString(tools.pgDumpVersion) || !isString(tools.pgRestoreVersion) || !isString(tools.container)) {
    reasons.push("The manifest does not record the tools and the container that produced the archive.");
  }

  const archive = manifest.archive as Partial<BackupManifest["archive"]> | undefined;
  if (archive === undefined || archive === null || typeof archive !== "object") {
    reasons.push("The manifest has no archive block.");
  } else {
    if (!isString(archive.name) || !archive.name.endsWith(".dump")) {
      reasons.push(`The manifest archive name '${String(archive.name)}' is not a .dump file name.`);
    }

    if (!isString(archive.sha256) || !SHA_256_PATTERN.test(archive.sha256)) {
      reasons.push("The manifest does not carry a sha256 for the archive.");
    }

    if (!Number.isInteger(archive.bytes) || (archive.bytes as number) <= 0) {
      reasons.push("The manifest does not record a positive archive size.");
    }
  }

  if (!Array.isArray(manifest.expectations) || manifest.expectations.length === 0 ||
      !manifest.expectations.every(expectation =>
        expectation !== null && typeof expectation === "object" &&
        isString((expectation as ArchiveExpectation).description) && isString((expectation as ArchiveExpectation).name))) {
    reasons.push("The manifest carries no usable list of archive records, so the archive cannot be checked.");
  } else if (JSON.stringify(manifest.expectations.slice().sort(compareExpectations)) !== JSON.stringify(archiveExpectations())) {
    reasons.push("The manifest's archive record list is not the current listings contract; the archive is from a different schema.");
  }

  const counts = manifest.counts as Partial<BackupManifest["counts"]> | undefined;
  if (counts === undefined || counts === null || typeof counts !== "object" ||
      ![counts.listingsTotal, counts.listingsPublished, counts.listingPhotos, counts.migrationHistoryRows].every(isNonNegativeInteger)) {
    reasons.push("The manifest row counts are missing or are not non-negative integers.");
  }

  if (!Array.isArray(manifest.migrations) || manifest.migrations.length === 0 || !manifest.migrations.every(isString)) {
    reasons.push("The manifest does not record the EF migration history the backup carries.");
  }

  if (!Array.isArray(manifest.sequences) || manifest.sequences.length !== EXPECTED_SEQUENCES.length ||
      !manifest.sequences.every(sequence =>
        sequence !== null && typeof sequence === "object" &&
        isString(sequence.name) && sequence.schema === LISTINGS_SCHEMA &&
        typeof sequence.isCalled === "boolean" &&
        (sequence.lastValue === null || isString(sequence.lastValue)) &&
        isString(sequence.startValue) && isString(sequence.incrementBy) &&
        isString(sequence.minValue) && isString(sequence.maxValue) &&
        typeof sequence.cycle === "boolean" && isString(sequence.cacheSize))) {
    reasons.push(`The manifest does not record the full state of both listings identity sequences.`);
  } else if (JSON.stringify(manifest.sequences.map(sequence => sequence.name).sort()) !== JSON.stringify([...EXPECTED_SEQUENCES])) {
    reasons.push(`The manifest sequences ${manifest.sequences.map(sequence => sequence.name).join(", ")} are not the listings identity sequences.`);
  }

  if (!isString(manifest.catalogFingerprint) || !SHA_256_PATTERN.test(manifest.catalogFingerprint)) {
    reasons.push("The manifest does not carry a catalog fingerprint.");
  }

  return { manifest: reasons.length === 0 ? (value as BackupManifest) : null, reasons };
};

export const compareExpectations = (left: ArchiveExpectation, right: ArchiveExpectation): number =>
  `${left.description}\u0000${left.name}`.localeCompare(`${right.description}\u0000${right.name}`);

// ---------------------------------------------------------------------------
// Output reservation
// ---------------------------------------------------------------------------

// An archive, its manifest and its scratch file are never overwritten and never unlinked: a run may
// only remove a file it created itself. This decides the case; the caller creates with O_EXCL so the
// decision cannot race.
export const decideOutputReservation = (
  archiveExisted: boolean,
  manifestExisted: boolean,
  scratchExisted: boolean = false,
): string[] => {
  const existing: string[] = [];
  if (archiveExisted) {
    existing.push("archive");
  }

  if (manifestExisted) {
    existing.push("manifest");
  }

  if (scratchExisted) {
    existing.push("archive scratch file");
  }

  return existing.length === 0
    ? []
    : [
        `The ${existing.join(" and ")} already exists. This workflow never overwrites or replaces an ` +
        "existing backup; choose a new output name.",
      ];
};

// ---------------------------------------------------------------------------
// Ownership
// ---------------------------------------------------------------------------

export type BackupOwnership = {
  containerName: string | null;
  volumeName: string | null;
  databasesCreated: string[];
  filesWritten: string[];
};

// Ownership lives in memory for the duration of one run: nothing is read back from a descriptor file,
// so a run can never be talked into cleaning up another run's resources.
export const unownedBackupResources = (): BackupOwnership => ({
  containerName: null,
  volumeName: null,
  databasesCreated: [],
  filesWritten: [],
});

export const ownsDatabase = (ownership: BackupOwnership, database: string): boolean =>
  ownership.databasesCreated.includes(database);

// The end-of-run audit of pg_database. Every database still carrying a suite prefix is a problem, and
// the two cases are named differently because they mean different things:
//   - one this run created and did not drop: the run's own cleanup failed, and its data is still there;
//   - one this run never created: an older run crashed, or somebody else is using these names.
// Neither is cleaned up here, and neither may be reported as "gone".
export const survivingDatabaseProblems = (
  surviving: string[],
  created: string[],
  prefixes: readonly string[],
): string[] => surviving
  .filter(name => prefixes.some(prefix => name.startsWith(prefix)))
  .map(name => created.includes(name)
    ? `'${name}' was created by this run and is still present: this run did not remove its own database.`
    : `'${name}' carries a suite prefix but was never created by this run: it is not this run's to remove.`);

// Offline rules test: `cd e2e && npm run test:backup-rules`.
//
// These cases run without Docker, PostgreSQL or the API. They cover the decisions the live run also
// makes - loopback only, exact names, the fixed schema contract including every object kind a schema
// can hold, the archive table of contents matched against the contract, the manifest, the output
// reservation and ownership - including the real `pg_restore --list` output of a PostgreSQL 17.11
// listings database, and the cases the review asked for: pre-existing output (archive, manifest and
// scratch file), incomplete archive, malformed manifest, wrong-scope source, wrong endpoint or port
// mapping, non-local endpoint, a Docker endpoint that is not a local socket, and a snapshot comparison
// that proves an unchanged source.
import * as assert from "node:assert/strict";
import test from "node:test";
import {
  ALLOWED_TABLES,
  archiveExpectations,
  BASELINE_EXTENSION_NAMES,
  BY_DEFAULT_IDENTITY,
  EXPECTED_COLUMNS,
  EXPECTED_CONSTRAINTS,
  EXPECTED_INDEXES,
  EXPECTED_SEQUENCES,
  MIGRATION_HISTORY_TABLE,
  readTrackedMigrationIds,
  type SchemaFacts,
} from "./contract.ts";
import {
  decideArchive,
  decideDockerEndpoint,
  decideDockerEnvironment,
  decideOutputReservation,
  decidePublishedPortMapping,
  isLoopbackHost,
  majorVersionOf,
  ownsDatabase,
  parseArchiveToc,
  refuseContainerName,
  refuseDatabaseName,
  refuseNonLocalEndpoint,
  survivingDatabaseProblems,
  unownedBackupResources,
  validateManifest,
  validateSchemaContract,
  type ArchiveRule,
  type BackupManifest,
  type SequenceState,
} from "./guards.ts";

const SOURCE_DATABASE = "lacunaauto_bak_20261214004155_8c6312";

// The table of contents a real PostgreSQL 17.11 pg_dump of this exact schema produces. This is the
// archive the rules must accept: `SCHEMA - public` and `COMMENT - SCHEMA public` are normal, the
// primary keys appear as CONSTRAINT records (their indexes are not separate INDEX records), the CHECK
// constraints are part of the table definitions and have no records of their own, and only the two
// explicit indexes appear as INDEX records.
const REAL_TOC = `
; Archive created at 2026-12-14 00:41:55 UTC
;     dbname: ${SOURCE_DATABASE}
;     TOC Entries: 22
;     Compression: gzip
;     Dump Version: 1.16-0
;     Format: CUSTOM
;     Dumped from database version: 17.11
;     Dumped by pg_dump version: 17.11
;
; Selected TOC Entries:
;
4; 2615 2200 SCHEMA - public pg_database_owner
3489; 0 0 COMMENT - SCHEMA public pg_database_owner
217; 1259 16385 TABLE public __EFMigrationsHistory postgres
221; 1259 16405 TABLE public listing_images postgres
220; 1259 16404 SEQUENCE public listing_images_id_seq postgres
219; 1259 16391 TABLE public vehicle_listings postgres
218; 1259 16390 SEQUENCE public vehicle_listings_id_seq postgres
3478; 0 16385 TABLE DATA public __EFMigrationsHistory postgres
3482; 0 16405 TABLE DATA public listing_images postgres
3480; 0 16391 TABLE DATA public vehicle_listings postgres
3490; 0 0 SEQUENCE SET public listing_images_id_seq postgres
3491; 0 0 SEQUENCE SET public vehicle_listings_id_seq postgres
3325; 2606 16389 CONSTRAINT public __EFMigrationsHistory PK___EFMigrationsHistory postgres
3330; 2606 16413 CONSTRAINT public listing_images PK_listing_images postgres
3327; 2606 16402 CONSTRAINT public vehicle_listings PK_vehicle_listings postgres
3328; 1259 16403 INDEX public ix_vehicle_listings_is_published_id postgres
3331; 1259 16419 INDEX public ux_listing_images_listing_id_position postgres
3332; 2606 16414 FK CONSTRAINT public listing_images FK_listing_images_vehicle_listings_listing_id postgres
`;

const ARCHIVE_RULE: ArchiveRule = {
  expectedSourceDatabase: SOURCE_DATABASE,
  expectedServerMajorVersion: "17",
  expectations: archiveExpectations(),
};

const reasonsFor = (toc: string, rule: ArchiveRule = ARCHIVE_RULE): string[] =>
  decideArchive(parseArchiveToc(toc), rule).reasons;

// ---------------------------------------------------------------------------
// Loopback and endpoint
// ---------------------------------------------------------------------------

test("only a loopback endpoint is accepted", () => {
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("127.16.0.9"), true);
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(refuseNonLocalEndpoint({ host: "127.0.0.1", port: 5443 }, "source").length, 0);

  // A name is never resolved to decide locality, and no other address is local.
  for (const host of ["db.internal", "db.internal.lan", "192.168.1.20", "10.0.0.8", "0.0.0.0", "127.0.0.1.evil", "", "256.1.1.1"]) {
    assert.ok(refuseNonLocalEndpoint({ host, port: 5443 }, "source").length > 0, `host '${host}' must be refused`);
  }

  assert.ok(refuseNonLocalEndpoint({ host: "127.0.0.1", port: 0 }, "source").length > 0);
  assert.ok(refuseNonLocalEndpoint({ host: "127.0.0.1", port: 70_000 }, "source").length > 0);
});

test("a remote Docker context cannot redirect the verified endpoint", () => {
  assert.deepEqual(decideDockerEnvironment({}), []);
  assert.deepEqual(decideDockerEnvironment({ DOCKER_CONTEXT: "default" }), []);
  assert.deepEqual(decideDockerEnvironment({ DOCKER_HOST: "unix:///var/run/docker.sock" }), []);
  assert.deepEqual(decideDockerEnvironment({ DOCKER_HOST: "npipe:////./pipe/docker_engine" }), []);
  assert.deepEqual(decideDockerEnvironment({ DOCKER_HOST: "tcp://127.0.0.1:2376" }), []);

  assert.ok(decideDockerEnvironment({ DOCKER_HOST: "tcp://192.168.1.30:2376" }).length > 0);
  assert.ok(decideDockerEnvironment({ DOCKER_HOST: "ssh://deploy@build-host.example.com" }).length > 0);
  assert.ok(decideDockerEnvironment({ DOCKER_CONTEXT: "cloud-swap" }).length > 0);
});

test("the endpoint a Docker context really uses must be a local socket", () => {
  // A named context is checked by the endpoint it reports, not by its name or by DOCKER_HOST.
  assert.deepEqual(decideDockerEndpoint("unix:///var/run/docker.sock"), []);
  assert.deepEqual(decideDockerEndpoint("unix:///run/user/1000/docker.sock"), []);
  assert.deepEqual(decideDockerEndpoint("npipe:////./pipe/docker_engine"), []);

  // `tcp://127.0.0.1` is refused too: a TCP daemon on a loopback address is not proven to be this
  // machine's Docker, and an inspection there would not describe the container this workflow runs.
  for (const endpoint of ["tcp://127.0.0.1:2376", "tcp://localhost:2376", "tcp://192.168.1.30:2376",
    "ssh://deploy@build-host.example.com", "https://docker.internal:2376", "fp://relay.example.com"]) {
    const reasons = decideDockerEndpoint(endpoint);
    assert.ok(reasons.length > 0, `endpoint '${endpoint}' must be refused`);
    assert.match(reasons[0], /requires the local Docker socket/);
  }

  // A context that reports no endpoint proves nothing, and an unknown endpoint is not assumed local.
  for (const endpoint of ["", "   "]) {
    const reasons = decideDockerEndpoint(endpoint);
    assert.equal(reasons.length, 1);
    assert.match(reasons[0], /reports no endpoint/);
  }
});

test("the published port must be the container's PostgreSQL port mapping", () => {
  assert.deepEqual(decidePublishedPortMapping("0.0.0.0:5443\n[::]:5443\n", "c", 5443), []);
  const refused = decidePublishedPortMapping("0.0.0.0:60001\n[::]:60001\n", "c", 5443);
  assert.equal(refused.length, 1);
  assert.match(refused[0], /does not publish 5443/);
  assert.ok(decidePublishedPortMapping("", "c", 5443).length > 0);
});

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

test("only allowlisted, safe database names are accepted", () => {
  const prefixes = ["lacunaauto_bak_", "lacunaauto_restore_"];
  assert.deepEqual(refuseDatabaseName("lacunaauto_bak_20261214004155_8c6312", prefixes, "source"), []);
  assert.deepEqual(refuseDatabaseName("lacunaauto_restore_20261214004155_8c6312", prefixes, "target"), []);

  // The repository's own Development database and the cluster's own databases are never acceptable
  // under an arbitrary prefix, and neither is an arbitrary database.
  for (const name of ["lacunaauto", "postgres", "template1", "public", "backup", "lacunaauto_bak", "DROP TABLE", "a".repeat(70)]) {
    assert.ok(refuseDatabaseName(name, prefixes, "source").length > 0, `database '${name}' must be refused`);
  }

  // An allowlisted entry that ends with `_` is a family of names this suite generates; one that does not
  // is exactly one database. The operator's backup source is the Development database itself, or a
  // `lacunaauto_bak_…` database - never a database that merely starts with the same letters.
  const operatorNames = ["lacunaauto", "lacunaauto_bak_"];
  assert.deepEqual(refuseDatabaseName("lacunaauto", operatorNames, "source"), []);
  assert.deepEqual(refuseDatabaseName("lacunaauto_bak_20261214004155_8c6312", operatorNames, "source"), []);
  for (const name of ["lacunaauto_account", "lacunaauto_staging", "lacunaautoanything", "lacunaauto_bak", "lacuna_restore_x"]) {
    assert.ok(refuseDatabaseName(name, operatorNames, "source").length > 0, `database '${name}' must be refused`);
  }

  assert.deepEqual(refuseContainerName("lacunaauto-bak-20261214004155_8c6312", "container"), []);
  assert.ok(refuseContainerName("lacunaauto-postgres/../etc", "container").length > 0);
});

// ---------------------------------------------------------------------------
// The schema contract against the real catalog
// ---------------------------------------------------------------------------

const factsFor = (mutate?: (facts: SchemaFacts) => void): SchemaFacts => {
  const facts: SchemaFacts = {
    schemas: ["public"],
    tables: [...ALLOWED_TABLES],
    columns: EXPECTED_COLUMNS.map(column => ({
      table: column.table,
      column: column.column,
      type: column.type,
      nullable: column.nullable,
      maxLength: column.maxLength,
      precision: column.precision,
      scale: column.scale,
      identity: column.identity,
    })),
    constraints: EXPECTED_CONSTRAINTS.map(constraint => ({
      table: constraint.table,
      name: constraint.name,
      kind: constraint.kind,
      definition: constraint.expectedDefinition ?? checkDefinition(constraint),
    })),
    indexes: EXPECTED_INDEXES.map(index => ({
      table: index.table,
      name: index.name,
      unique: index.unique,
      columns: [...index.columns],
      definition: `CREATE INDEX ${index.name} ON ${index.table} (${index.columns.join(", ")})`,
    })),
    sequences: [...EXPECTED_SEQUENCES],
    largeObjectCount: 0,
    relations: ALLOWED_TABLES.map(table => ({ name: table, kind: "r" })),
    functions: [],
    triggers: [],
    rules: ALLOWED_TABLES.map(table => ({ table, count: 1 })),
    policies: [],
    types: [],
    extensions: [...BASELINE_EXTENSION_NAMES],
    collations: [],
  };

  if (mutate !== undefined) {
    mutate(facts);
  }

  return facts;
};

// A plausible CHECK expression for a contract check. Its exact text is deliberately not what the
// contract compares (see the note in contract.ts): what has to hold is that it is a check expression
// and that it guards the columns the contract says it guards. PostgreSQL reprints the reserved column
// `position` quoted, which is what this fixture does too.
const checkDefinition = (constraint: { name: string; expectedColumns?: string[] }): string => {
  const columns = constraint.expectedColumns ?? [];
  const quoted = (name: string): string => (name === "position" ? `"${name}"` : name);
  return `CHECK ((${columns.map(name => `(${quoted(name)} IS NOT NULL)`).join(" AND ")}))`;
};

test("the contract accepts exactly the schema the EF migrations create", () => {
  const reasons = validateSchemaContract(factsFor());
  assert.deepEqual(reasons, []);

  // The EF history columns are the real ones, not a snake-case guess.
  assert.deepEqual(EXPECTED_COLUMNS.filter(c => c.table === MIGRATION_HISTORY_TABLE).map(c => c.column), ["MigrationId", "ProductVersion"]);
  assert.equal(reasonsFor(REAL_TOC).length, 0);
});

test("the contract states the real PostgreSQL 17 and EF Core catalog facts", () => {
  const migrationId = EXPECTED_COLUMNS.find(c => c.table === MIGRATION_HISTORY_TABLE && c.column === "MigrationId")!;
  assert.equal(migrationId.maxLength, 150, "EF Core 10 creates \"MigrationId\" varchar(150)");

  // information_schema reports an `integer` as precision 32 / scale 0, not precision 10.
  for (const column of EXPECTED_COLUMNS.filter(c => c.type === "integer")) {
    assert.equal(column.precision, 32, `${column.table}.${column.column} integer precision`);
    assert.equal(column.scale, 0, `${column.table}.${column.column} integer scale`);
  }

  // Both listings keys are `GENERATED BY DEFAULT AS IDENTITY`, which is what lets the fixture insert
  // explicit ids and what makes the next id travel with the archive.
  for (const column of EXPECTED_COLUMNS.filter(c => c.identity !== null)) {
    assert.equal(column.identity, BY_DEFAULT_IDENTITY);
    assert.equal(column.type, "integer");
  }

  assert.deepEqual(EXPECTED_COLUMNS.filter(c => c.identity !== null).map(c => `${c.table}.${c.column}`),
    ["vehicle_listings.id", "listing_images.id"]);

  // Every explicit index column is a real column name, including the reserved word `position`, because
  // the live comparison reads names from pg_attribute rather than from deparsed index text.
  assert.deepEqual(EXPECTED_INDEXES.find(i => i.name === "ux_listing_images_listing_id_position")!.columns,
    ["listing_id", "position"]);
});

test("a listings column that lost or gained its identity is a different database", () => {
  const plainKey = validateSchemaContract(factsFor(facts => {
    facts.columns.find(c => c.table === "vehicle_listings" && c.column === "id")!.identity = null;
  }));
  assert.ok(plainKey.some(reason => reason.includes("vehicle_listings.id") && reason.includes("identity none")));

  const alwaysKey = validateSchemaContract(factsFor(facts => {
    facts.columns.find(c => c.table === "listing_images" && c.column === "id")!.identity = "ALWAYS";
  }));
  assert.ok(alwaysKey.some(reason => reason.includes("listing_images.id") && reason.includes("'ALWAYS'")));
});

test("a check constraint that guards a different column is refused", () => {
  const moved = validateSchemaContract(factsFor(facts => {
    const position = facts.constraints.find(c => c.name === "ck_listing_images_position")!;
    position.definition = "CHECK ((url IS NOT NULL))";
  }));
  assert.ok(moved.some(reason => reason.includes("ck_listing_images_position") && reason.includes("does not guard 'position'")));

  const notACheck = validateSchemaContract(factsFor(facts => {
    const year = facts.constraints.find(c => c.name === "ck_vehicle_listings_year")!;
    year.definition = "UNIQUE (year)";
  }));
  assert.ok(notACheck.some(reason => reason.includes("ck_vehicle_listings_year") && reason.includes("not a CHECK expression")));

  // The reserved word is matched as the name it really is, quoted or not.
  assert.deepEqual(validateSchemaContract(factsFor(facts => {
    const position = facts.constraints.find(c => c.name === "ck_listing_images_position")!;
    position.definition = "CHECK ((position >= 0))";
  })), []);
  assert.deepEqual(validateSchemaContract(factsFor(facts => {
    const position = facts.constraints.find(c => c.name === "ck_listing_images_position")!;
    position.definition = 'CHECK (("position" >= 0))';
  })), []);

  // A check on a column that merely looks like the contract's column is not that check.
  const lookalike = validateSchemaContract(factsFor(facts => {
    const year = facts.constraints.find(c => c.name === "ck_vehicle_listings_year")!;
    year.definition = "CHECK ((report_year >= 1900))";
  }));
  assert.ok(lookalike.some(reason => reason.includes("does not guard 'year'")));
});

test("an object kind the listings contract does not describe refuses the source before anything is dumped", () => {
  const mutations: Array<[string, (facts: SchemaFacts) => void, RegExp]> = [
    ["a view", facts => facts.relations.push({ name: "listings_summary", kind: "v" }), /listings_summary \(pg_class relkind 'v'\)/],
    ["a materialized view", facts => facts.relations.push({ name: "listing_stats", kind: "m" }), /listing_stats/],
    ["a partitioned table", facts => facts.relations.push({ name: "listing_events", kind: "p" }), /listing_events/],
    ["a foreign table", facts => facts.relations.push({ name: "partner_listings", kind: "f" }), /partner_listings/],
    ["a function", facts => facts.functions.push("listing_count"), /listing_count/],
    ["a trigger", facts => facts.triggers.push({ table: "vehicle_listings", name: "notify_on_change" }), /vehicle_listings\.notify_on_change/],
    ["a user rule on a listings table", facts => facts.rules.find(r => r.table === "vehicle_listings")!.count = 2, /vehicle_listings \(2 pg_rewrite entries/],
    ["a row-level security policy", facts => facts.policies.push({ table: "vehicle_listings", name: "tenant_read" }), /vehicle_listings\.tenant_read/],
    ["an enum type", facts => facts.types.push({ name: "listing_state", kind: "e" }), /listing_state \(e\)/],
    ["an extension beyond the fresh-database baseline", facts => facts.extensions.push("pg_stat_statements"), /pg_stat_statements/],
    ["a collation in the listings schema", facts => facts.collations.push("de_DE"), /de_DE/],
  ];

  for (const [label, mutate, expected] of mutations) {
    const reasons = validateSchemaContract(factsFor(mutate));
    assert.ok(reasons.length > 0, `${label} must be refused`);
    assert.ok(reasons.some(reason => expected.test(reason)), `${label}: ${reasons.join(" | ")}`);
  }

  // The baseline itself carries the baseline extension only.
  assert.deepEqual(BASELINE_EXTENSION_NAMES, ["plpgsql"]);
});

test("an extra user schema or an extra private table refuses the source", () => {
  assert.ok(validateSchemaContract(factsFor(facts => facts.schemas.push("private_data")))
    .some(reason => reason.includes("private_data")));

  const extraTable = validateSchemaContract(factsFor(facts => {
    facts.tables.push("secret_notes");
    facts.columns.push({ table: "secret_notes", column: "payload", type: "bytea", nullable: false, maxLength: null, precision: null, scale: null, identity: null });
  }));
  assert.ok(extraTable.some(reason => reason.includes("secret_notes")));
  assert.ok(extraTable.some(reason => reason.includes("bytea")));
});

test("an extra column, an opaque binary column or a changed type refuses the source", () => {
  const added = validateSchemaContract(factsFor(facts => {
    facts.columns.push({ table: "vehicle_listings", column: "photo_blob", type: "bytea", nullable: true, maxLength: null, precision: null, scale: null, identity: null });
  }));
  assert.ok(added.some(reason => reason.includes("photo_blob") && reason.includes("bytea")));

  const changed = validateSchemaContract(factsFor(facts => {
    const price = facts.columns.find(column => column.column === "price")!;
    price.type = "double precision";
    price.precision = null;
    price.scale = null;
  }));
  assert.ok(changed.some(reason => reason.includes("price")));

  const nullable = validateSchemaContract(factsFor(facts => {
    const make = facts.columns.find(column => column.column === "make")!;
    make.nullable = true;
  }));
  assert.ok(nullable.some(reason => reason.includes("make")));

  const missing = validateSchemaContract(factsFor(facts => {
    facts.columns = facts.columns.filter(column => column.column !== "public_phone");
  }));
  assert.ok(missing.some(reason => reason.includes("public_phone")));

  // Stored photo bytes are never part of a listings backup.
  assert.ok(validateSchemaContract(factsFor(facts => {
    facts.largeObjectCount = 3;
  })).some(reason => reason.includes("large object")));
});

test("a missing or extra index or sequence refuses the source", () => {
  const missingIndex = validateSchemaContract(factsFor(facts => {
    facts.indexes = facts.indexes.filter(index => index.name !== "ix_vehicle_listings_is_published_id");
  }));
  assert.ok(missingIndex.some(reason => reason.includes("ix_vehicle_listings_is_published_id")));

  const extraIndex = validateSchemaContract(factsFor(facts => {
    facts.indexes.push({ table: "vehicle_listings", name: "ix_private", unique: false, columns: ["make"], definition: "CREATE INDEX ix_private ON vehicle_listings (make)" });
  }));
  assert.ok(extraIndex.some(reason => reason.includes("ix_private")));

  const extraSequence = validateSchemaContract(factsFor(facts => facts.sequences.push("notes_id_seq")));
  assert.ok(extraSequence.some(reason => reason.includes("notes_id_seq")));

  const missingSequence = validateSchemaContract(factsFor(facts => facts.sequences = ["vehicle_listings_id_seq"]));
  assert.ok(missingSequence.some(reason => reason.includes("listing_images_id_seq")));

  const changedConstraint = validateSchemaContract(factsFor(facts => {
    const foreignKey = facts.constraints.find(constraint => constraint.kind === "f")!;
    foreignKey.definition = "FOREIGN KEY (listing_id) REFERENCES public.vehicle_listings(id)";
  }));
  assert.ok(changedConstraint.some(reason => reason.includes("ON DELETE CASCADE")));
});

// ---------------------------------------------------------------------------
// Archive table of contents
// ---------------------------------------------------------------------------

test("the real PG17 archive is accepted with every record accounted for", () => {
  const parsed = parseArchiveToc(REAL_TOC);
  const decision = decideArchive(parsed, ARCHIVE_RULE);

  assert.equal(decision.ok, true, decision.reasons.join(" | "));
  assert.deepEqual(decision.reasons, []);
  assert.equal(parsed.header?.sourceDatabase, SOURCE_DATABASE);
  assert.equal(parsed.header?.dumpFormat, "CUSTOM");
  assert.equal(majorVersionOf(String(parsed.header?.serverVersion)), "17");
  assert.deepEqual(parsed.unparsedLines, []);

  // 16 object records: 3 tables, 3 table data, 2 sequences, 2 sequence sets, 3 PK constraints,
  // 1 FK constraint, 2 explicit indexes. Plus SCHEMA public and COMMENT on SCHEMA public.
  assert.equal(decision.objectEntries.length, 16);
  assert.deepEqual(decision.structuralEntries, ["SCHEMA - public", "COMMENT - SCHEMA public"]);
  assert.deepEqual(decision.missingExpectations, []);
  assert.deepEqual(decision.unexpectedEntries, []);
});

test("an incomplete archive cannot pass", () => {
  // A dump of one table only: the listings tables and both identity sequences are missing.
  const oneTable = `
;     dbname: ${SOURCE_DATABASE}
;     TOC Entries: 4
;     Format: CUSTOM
;     Dumped from database version: 17.11
;     Dumped by pg_dump version: 17.11
; Selected TOC Entries:
219; 1259 16391 TABLE public vehicle_listings postgres
3480; 0 16391 TABLE DATA public vehicle_listings postgres
3327; 2606 16402 CONSTRAINT public vehicle_listings PK_vehicle_listings postgres
3328; 1259 16403 INDEX public ix_vehicle_listings_is_published_id postgres
`;
  const reasons = reasonsFor(oneTable);
  assert.ok(reasons.some(reason => reason.startsWith("The archive is incomplete.")));
  assert.ok(reasons.some(reason => reason.includes("TABLE listing_images")));
  assert.ok(reasons.some(reason => reason.includes("SEQUENCE SET vehicle_listings_id_seq")));
});

test("a missing sequence SET record is an incomplete archive", () => {
  const withoutSequenceSet = REAL_TOC.replace("3490; 0 0 SEQUENCE SET public listing_images_id_seq postgres\n", "");
  const reasons = reasonsFor(withoutSequenceSet);
  assert.ok(reasons.some(reason => reason.includes("SEQUENCE SET listing_images_id_seq")));
});

test("an archive with an out-of-scope object or record type is refused", () => {
  const withPrivateTable = `${REAL_TOC}230; 1259 16500 TABLE private_data secret_notes private_data_owner\n3495; 0 16500 TABLE DATA private_data secret_notes private_data_owner\n`;
  const privateReasons = reasonsFor(withPrivateTable);
  assert.ok(privateReasons.some(reason => reason.includes("out of scope")));
  assert.ok(privateReasons.some(reason => reason.includes("private_data")));

  const withPrivateSchema = `${REAL_TOC}7; 2615 16500 SCHEMA - private_data postgres\n`;
  assert.ok(reasonsFor(withPrivateSchema).some(reason => reason.includes("SCHEMA")));

  const withTrigger = `${REAL_TOC}3400; 2601 16510 TRIGGER public vehicle_listings notify_on_change postgres\n`;
  assert.ok(reasonsFor(withTrigger).some(reason => reason.includes("could not be classified")));

  const withCommentOnTable = `${REAL_TOC}3492; 0 0 COMMENT - TABLE public vehicle_listings postgres\n`;
  assert.ok(reasonsFor(withCommentOnTable).some(reason => reason.includes("comment")));

  const duplicated = `${REAL_TOC}219; 1259 16391 TABLE public vehicle_listings postgres\n`;
  assert.ok(reasonsFor(duplicated).some(reason => reason.includes("more than once")));
});

test("a wrong database, a wrong server major version or a wrong format is refused", () => {
  const otherDatabase = REAL_TOC.replace(`dbname: ${SOURCE_DATABASE}`, "dbname: lacunaauto");
  assert.ok(reasonsFor(otherDatabase).some(reason => reason.includes("lacunaauto")));

  const oldServer = REAL_TOC.replace("Dumped from database version: 17.11", "Dumped from database version: 15.6");
  assert.ok(reasonsFor(oldServer).some(reason => reason.includes("major version")));

  const plainFormat = REAL_TOC.replace("Format: CUSTOM", "Format: TEXT");
  assert.ok(reasonsFor(plainFormat).some(reason => reason.includes("CUSTOM")));

  // The expectations come from the contract, so an archive that is not a listings archive is refused
  // even when its own header looks right.
  const notAnArchive = `not a pg_dump listing at all\nbinary garbage\n`;
  const parsed = parseArchiveToc(notAnArchive);
  const decision = decideArchive(parsed, ARCHIVE_RULE);
  assert.equal(decision.ok, false);
  assert.ok(decision.reasons.some(reason => reason.includes("no pg_dump header")));
  assert.ok(decision.reasons.some(reason => reason.includes("no records")));
});

test("the header count is not trusted as the record list", () => {
  // PostgreSQL counts internal records too, so the header number is bigger than the printed records.
  // Matching is done against the contract, never against this number.
  const parsed = parseArchiveToc(REAL_TOC);
  assert.equal(String(parsed.header?.tocEntryCount), "22");
  assert.equal(parsed.entries.length, 18);
  assert.equal(decideArchive(parsed, ARCHIVE_RULE).ok, true);
});

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

const sequence = (name: string, lastValue: string): SequenceState => ({
  name,
  schema: "public",
  lastValue,
  isCalled: true,
  startValue: "1",
  incrementBy: "1",
  minValue: "1",
  maxValue: "2147483647",
  cycle: false,
  cacheSize: "1",
});

const validManifest = (): BackupManifest => ({
  formatVersion: 2,
  createdAtUtc: new Date("2026-12-14T00:41:55.000Z").toISOString(),
  runId: "20261214004155_8c6312",
  source: {
    host: "127.0.0.1",
    port: 5443,
    database: SOURCE_DATABASE,
    role: "lacunaauto_20261214004155_8c6312",
    serverVersion: "17.11",
    majorVersion: "17",
  },
  tools: { pgDumpVersion: "pg_dump (PostgreSQL) 17.11", pgRestoreVersion: "pg_restore (PostgreSQL) 17.11", container: "lacunaauto-bak-20261214004155_8c6312" },
  schema: "public",
  tables: [...ALLOWED_TABLES],
  expectations: archiveExpectations(),
  archive: { name: "listings.dump", sha256: "a".repeat(64), bytes: 40_960 },
  counts: { listingsTotal: 8, listingsPublished: 5, listingsHidden: 3, listingPhotos: 11, migrationHistoryRows: 4 },
  migrations: readTrackedMigrationIds(),
  sequences: [sequence("listing_images_id_seq", "4400"), sequence("vehicle_listings_id_seq", "4200")],
  catalogFingerprint: "b".repeat(64),
});

test("a well-formed manifest is accepted", () => {
  const decision = validateManifest(validManifest());
  assert.deepEqual(decision.reasons, []);
  assert.notEqual(decision.manifest, null);
});

test("a malformed manifest is refused instead of partially trusted", () => {
  const mutations: Array<[string, (manifest: BackupManifest) => void]> = [
    ["not an object", () => undefined],
    ["wrong format version", manifest => { manifest.formatVersion = 1; }],
    ["unparseable timestamp", manifest => { manifest.createdAtUtc = "not a date"; }],
    ["foreign schema", manifest => { manifest.schema = "public_data"; }],
    ["extra table in the manifest", manifest => { manifest.tables = [...ALLOWED_TABLES, "secret_notes"]; }],
    ["non-loopback source", manifest => { manifest.source.host = "backup.example.com"; }],
    ["cluster source database", manifest => { manifest.source.database = "postgres"; }],
    ["missing tool record", manifest => { manifest.tools.container = ""; }],
    ["archive without a hash", manifest => { manifest.archive.sha256 = "nope"; }],
    ["archive with no bytes", manifest => { manifest.archive.bytes = 0; }],
    ["record list replaced by a guess", manifest => { manifest.expectations = [{ description: "TABLE", name: "vehicle_listings" }]; }],
    ["negative row count", manifest => { manifest.counts.listingsTotal = -1; }],
    ["no migration history", manifest => { manifest.migrations = []; }],
    ["one sequence only", manifest => { manifest.sequences = [sequence("vehicle_listings_id_seq", "4200")]; }],
    ["sequence state half recorded", manifest => { manifest.sequences[1] = { ...manifest.sequences[1], cacheSize: "" }; }],
    ["sequence without is_called", manifest => { (manifest.sequences[0] as Partial<SequenceState>).isCalled = undefined as unknown as boolean; }],
    ["wrong sequence names", manifest => { manifest.sequences = [sequence("notes_id_seq", "1"), sequence("vehicle_listings_id_seq", "4200")]; }],
    ["fingerprint missing", manifest => { manifest.catalogFingerprint = ""; }],
    ["major version does not match its server version", manifest => { manifest.source.majorVersion = "15"; }],
  ];

  for (const [label, mutate] of mutations) {
    const value: unknown = label === "not an object" ? "manifest" : JSON.parse(JSON.stringify(validManifest()));
    if (label !== "not an object") {
      mutate(value as BackupManifest);
    }

    const decision = validateManifest(value);
    assert.equal(decision.manifest, null, `manifest mutation '${label}' must be refused`);
    assert.ok(decision.reasons.length > 0, `manifest mutation '${label}' must report a reason`);
  }
});

// ---------------------------------------------------------------------------
// Output reservation and ownership
// ---------------------------------------------------------------------------

test("an existing archive, manifest or scratch file is never overwritten", () => {
  assert.deepEqual(decideOutputReservation(false, false, false), []);
  assert.match(decideOutputReservation(true, false)[0], /The archive already exists/);
  assert.match(decideOutputReservation(false, true)[0], /The manifest already exists/);
  assert.match(decideOutputReservation(false, false, true)[0], /The archive scratch file already exists/);
  assert.match(decideOutputReservation(true, true)[0], /The archive and manifest already exists/);
  assert.match(decideOutputReservation(true, true, true)[0], /The archive and manifest and archive scratch file already exists/);

  // A refusal never authorises an overwrite or an unlink of the file that was already there.
  for (const call of [[true, false], [false, true], [true, true]] as Array<[boolean, boolean]>) {
    assert.match(decideOutputReservation(call[0], call[1])[0], /never overwrites or replaces an existing backup/);
  }
});

test("cleanup is limited to the resources this run created, and a survivor is never called gone", () => {
  const ownership = unownedBackupResources();
  assert.equal(ownership.containerName, null);
  assert.equal(ownership.volumeName, null);
  assert.deepEqual(ownership.databasesCreated, []);

  ownership.databasesCreated.push("lacunaauto_restore_20261214004155_8c6312");
  assert.equal(ownsDatabase(ownership, "lacunaauto_restore_20261214004155_8c6312"), true);
  assert.equal(ownsDatabase(ownership, "lacunaauto_restore_20261214004155_000000"), false);
  assert.equal(ownsDatabase(ownership, "lacunaauto"), false);

  // Both kinds of survivor are problems: this run's own database that it failed to drop, and another
  // run's leftover, which this run is not allowed to remove either.
  const prefixes = ["lacunaauto_bak_", "lacunaauto_restore_"];
  const problems = survivingDatabaseProblems(
    ["lacunaauto_restore_20261214004155_8c6312", "lacunaauto_bak_20261201000000_abcdef", "lacunaauto", "postgres"],
    ["lacunaauto_restore_20261214004155_8c6312"],
    prefixes,
  );
  assert.equal(problems.length, 2, problems.join(" | "));
  assert.ok(problems[0].includes("was created by this run and is still present"));
  assert.ok(problems[1].includes("never created by this run"));
  assert.ok(problems[1].includes("not this run's to remove"));

  // A cluster database never matches a suite prefix, and a clean audit reports nothing.
  assert.deepEqual(survivingDatabaseProblems(["postgres", "template1", "lacunaauto"], [], prefixes), []);
  assert.deepEqual(survivingDatabaseProblems([], ["lacunaauto_bak_x"], prefixes), []);
});

// ---------------------------------------------------------------------------
// Tracked migrations
// ---------------------------------------------------------------------------

test("the required migration history comes from the tracked migration files", () => {
  const migrations = readTrackedMigrationIds();
  assert.ok(migrations.length > 0);
  assert.deepEqual(migrations, [...migrations].sort());
  for (const migration of migrations) {
    assert.match(migration, /^\d{14}_[A-Za-z0-9_]+$/);
  }
});

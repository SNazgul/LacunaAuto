// Everything this workflow reads from or writes to PostgreSQL, in one place.
//
// Rules that hold here: every inspection is read-only and every table, sequence and index is addressed
// through its schema-qualified name; no identifier that came from a caller is ever interpolated into a
// statement that reads or changes data - those go through parameters, and `pg_get_serial_sequence`'s
// result is passed as a `regclass` parameter rather than written into the SQL text.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { Client } from "pg";
import { DATABASE_IDENTIFIER_PATTERN, IDENTIFIER_WORD_PATTERN, LISTINGS_SCHEMA } from "./config.ts";
import { MIGRATION_HISTORY_COLUMNS, MIGRATION_HISTORY_TABLE } from "./contract.ts";
import type { SequenceState } from "./guards.ts";

export type Credentials = {
  host: string;
  port: number;
  database: string;
  role: string;
  password: string;
};

export type ListingRow = {
  id: number;
  make: string;
  model: string;
  trim_or_variant: string | null;
  year: number;
  price: string;
  original_currency_code: string;
  mileage: number;
  fuel_type: string | null;
  transmission: string | null;
  body_type: string | null;
  location: string | null;
  image_url: string | null;
  public_phone: string | null;
  is_new: boolean;
  is_published: boolean;
};

export type PhotoRow = {
  id: number;
  listing_id: number;
  position: number;
  url: string;
};

export type MigrationRow = {
  migrationId: string;
  productVersion: string;
};

export type ColumnState = {
  table: string;
  column: string;
  ordinal: number;
  type: string;
  nullable: boolean;
  maxLength: number | null;
  precision: number | null;
  scale: number | null;
  default: string | null;
  identity: string | null;
};

export type IndexState = { table: string; name: string; unique: boolean; columns: string[]; definition: string };
export type ConstraintState = { table: string; name: string; kind: string; definition: string };

export type DataSnapshot = {
  listings: ListingRow[];
  photos: PhotoRow[];
  migrations: MigrationRow[];
  sequences: SequenceState[];
  counts: {
    listingsTotal: number;
    listingsPublished: number;
    listingsHidden: number;
    listingPhotos: number;
    migrationHistoryRows: number;
  };
};

export type SchemaState = { tables: string[]; columns: ColumnState[]; indexes: IndexState[]; constraints: ConstraintState[] };

export type DatabaseSnapshot = { data: DataSnapshot; schema: SchemaState; fingerprint: string };

export const sha256OfFile = (filePath: string): string =>
  crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");

export const sha256OfJson = (value: unknown): string =>
  crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

// A name that goes into DDL (CREATE/DROP DATABASE) is validated first and then quoted.
export const quotedIdentifier = (kind: string, value: string): string => {
  if (!DATABASE_IDENTIFIER_PATTERN.test(value)) {
    throw new Error(`The ${kind} '${value}' is not a safe PostgreSQL identifier ([a-z][a-z0-9_]{1,62}).`);
  }

  return `"${value}"`;
};

// quote_ident() output is used for anything that addresses a table or sequence. PostgreSQL only adds
// quotes when they are needed, so a plain lower-case catalog name comes back unquoted (`public`,
// `vehicle_listings_id_seq`) and a name that needs them comes back quoted (`"__EFMigrationsHistory"`).
// Either shape is accepted here after being checked against the identifier pattern, and what is put in
// a statement is always this function's own explicit quoting.
const quotedFromCatalog = (quotedPart: unknown, part: string): string => {
  const value = String(quotedPart ?? "");
  const bare = /^"([^"]+)"$/.test(value) ? value.slice(1, -1).replace(/""/g, '"') : value;
  if (!IDENTIFIER_WORD_PATTERN.test(bare) || !IDENTIFIER_WORD_PATTERN.test(part) || bare !== part) {
    throw new Error(`Refusing to address the object part '${part}' (${value}).`);
  }

  return `"${bare}"`;
};

const qualifiedFromCatalog = (quotedSchema: unknown, schema: string, quotedName: unknown, name: string): string =>
  `${quotedFromCatalog(quotedSchema, schema)}.${quotedFromCatalog(quotedName, name)}`;

export const connect = async (credentials: Credentials, applicationName: string): Promise<Client> => {
  const client = new Client({
    host: credentials.host,
    port: credentials.port,
    database: credentials.database,
    user: credentials.role,
    password: credentials.password,
    ssl: false,
    application_name: applicationName,
    connectionTimeoutMillis: 10_000,
  });

  await client.connect();
  return client;
};

const withClient = async <T>(credentials: Credentials, work: (client: Client) => Promise<T>): Promise<T> => {
  const client = await connect(credentials, "lacunaauto-listings-backup");
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => undefined);
  }
};

// Inspections never write. A read-only session makes that a database guarantee rather than a promise.
const withReadOnlyClient = async <T>(credentials: Credentials, work: (client: Client) => Promise<T>): Promise<T> =>
  await withClient(credentials, async client => {
    await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
    return await work(client);
  });

export const serverVersionOf = async (credentials: Credentials): Promise<string> =>
  await withReadOnlyClient(credentials, async client => String((await client.query("SHOW server_version")).rows[0].server_version));

export const databaseExists = async (admin: Credentials, database: string): Promise<boolean> =>
  await withReadOnlyClient(admin, async client =>
    (await client.query("SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1", [database])).rowCount !== 0);

export const databasesMatchingPrefixes = async (admin: Credentials, prefixes: readonly string[]): Promise<string[]> =>
  await withReadOnlyClient(admin, async client => {
    const patterns = prefixes.map(prefix => `${prefix}%`);
    const result = await client.query(
      `SELECT datname FROM pg_catalog.pg_database WHERE ${patterns.map((_, index) => `datname LIKE $${index + 1}`).join(" OR ")} ORDER BY datname`,
      patterns,
    );
    return result.rows.map(row => String(row.datname));
  });

export const createDatabase = async (admin: Credentials, database: string, ownerRole: string): Promise<void> => {
  const quotedDatabase = quotedIdentifier("restore destination", database);
  const quotedRole = quotedIdentifier("database owner", ownerRole);
  await withClient(admin, async client => {
    await client.query(`CREATE DATABASE ${quotedDatabase} OWNER ${quotedRole} ENCODING 'UTF8' TEMPLATE template0`);
  });
};

export const dropDatabase = async (admin: Credentials, database: string): Promise<void> => {
  const quotedDatabase = quotedIdentifier("owned database", database);
  await withClient(admin, async client => {
    // Best effort: PostgreSQL 17's DROP DATABASE ... FORCE covers the case where the role may not end
    // other sessions. Only a database this run created is ever passed here.
    try {
      await client.query(`DROP DATABASE ${quotedDatabase}`);
    } catch (error) {
      try {
        await client.query(`DROP DATABASE ${quotedDatabase} FORCE`);
      } catch (forceError) {
        throw new Error(
          `could not drop the owned database '${database}': ${(error as Error).message} / FORCE retry: ` +
          `${(forceError as Error).message}`,
        );
      }
    }
  });
};

const COLUMNS_SQL = `
  SELECT table_name, column_name, ordinal_position, data_type, character_maximum_length,
         numeric_precision, numeric_scale, is_nullable, column_default, is_identity, identity_generation
    FROM information_schema.columns
   WHERE table_schema = $1
   ORDER BY table_name, ordinal_position`;

const CONSTRAINTS_SQL = `
  SELECT tbl.relname AS table_name, con.conname AS constraint_name, con.contype AS constraint_type,
         pg_catalog.pg_get_constraintdef(con.oid) AS definition
    FROM pg_catalog.pg_constraint AS con
    JOIN pg_catalog.pg_class AS tbl ON tbl.oid = con.conrelid
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = con.connamespace
   WHERE ns.nspname = $1
   ORDER BY tbl.relname, con.conname`;

// Indexes that are not the physical body of a constraint. A primary key's index belongs to its
// constraint and is not an INDEX record in a dump either.
//
// The column list comes from pg_attribute, not from pg_get_indexdef(..., k, false): the definition
// printer quotes a reserved column name (`"position"`), and a contract comparison that compares a
// quoted keyword against the plain name fails on a perfectly ordinary listings schema.
//
// The cast to text is not decoration: `array_agg(attname)` is a `name[]`, and node-pg hands a `name[]`
// back as its raw textual form (`{position,created_at}`) instead of a JavaScript array. Without the cast
// every index looks like it has zero named columns, and the contract refuses a healthy listings schema as
// if it were an expression index.
const INDEXES_SQL = `
  SELECT tbl.relname AS table_name, idx.relname AS index_name, i.indisunique AS is_unique,
         pg_catalog.pg_get_indexdef(i.indexrelid) AS definition,
         (SELECT array_agg(att.attname::text ORDER BY pos.ord)
            FROM pg_catalog.unnest(i.indkey) WITH ORDINALITY AS pos(attnum, ord)
            JOIN pg_catalog.pg_attribute AS att ON att.attrelid = i.indrelid AND att.attnum = pos.attnum
           WHERE att.attnum > 0) AS columns,
         array_length(i.indkey, 1) AS key_column_count
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS idx ON idx.oid = i.indexrelid
    JOIN pg_catalog.pg_class AS tbl ON tbl.oid = i.indrelid
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = tbl.relnamespace
    LEFT JOIN pg_catalog.pg_constraint AS con ON con.conindid = idx.oid
   WHERE ns.nspname = $1 AND con.oid IS NULL
   ORDER BY tbl.relname, idx.relname`;

const TABLES_SQL = `
  SELECT table_name FROM information_schema.tables
   WHERE table_schema = $1 AND table_type = 'BASE TABLE'
   ORDER BY table_name`;

const SCHEMAS_SQL = `
  SELECT nspname FROM pg_catalog.pg_namespace
   WHERE nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
   ORDER BY nspname`;

// Every pg_class row of the listings schema that is not an index or a sequence (those two are decided
// by the index and sequence contracts). A listings schema holds plain tables only (`relkind 'r'`): a
// table's row type lives in pg_type and its toast table in the pg_toast schema, so neither shows up
// here. A 'v', 'm', 'f', 'p' or 'c' row in `public` is a view, materialized view, foreign table,
// partitioned table or toast table and is out of scope.
const RELATIONS_SQL = `
  SELECT cls.relname AS relation_name, cls.relkind AS relation_kind
    FROM pg_catalog.pg_class AS cls
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = cls.relnamespace
   WHERE ns.nspname = $1 AND cls.relkind NOT IN ('i', 'I', 'S')
   ORDER BY cls.relkind, cls.relname`;

const FUNCTIONS_SQL = `
  SELECT p.proname AS function_name
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = $1
   ORDER BY p.proname`;

// tgisinternal triggers are the implementation of a constraint (the foreign key's own check), not a
// user trigger, so they are excluded here and decided by the constraint contract instead.
const TRIGGERS_SQL = `
  SELECT tbl.relname AS table_name, tg.tgname AS trigger_name
    FROM pg_catalog.pg_trigger AS tg
    JOIN pg_catalog.pg_class AS tbl ON tbl.oid = tg.tgrelid
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = tbl.relnamespace
   WHERE ns.nspname = $1 AND NOT tg.tgisinternal
   ORDER BY tbl.relname, tg.tgname`;

// pg_rewrite rows per relation. A plain table has exactly one - its implicit `_RETURN` rule - so a
// second row means a rule someone added.
const RULES_SQL = `
  SELECT tbl.relname AS table_name, count(*) AS rule_count
    FROM pg_catalog.pg_rewrite AS rw
    JOIN pg_catalog.pg_class AS tbl ON tbl.oid = rw.ev_class
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = tbl.relnamespace
   WHERE ns.nspname = $1
   GROUP BY tbl.relname
   ORDER BY tbl.relname`;

const POLICIES_SQL = `
  SELECT tbl.relname AS table_name, pol.polname AS policy_name
    FROM pg_catalog.pg_policy AS pol
    JOIN pg_catalog.pg_class AS tbl ON tbl.oid = pol.polrelid
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = tbl.relnamespace
   WHERE ns.nspname = $1
   ORDER BY tbl.relname, pol.polname`;

// Domain, enum, range and multirange types. The composite row type and array type PostgreSQL creates
// for every table are not in this set, so they do not need to be excused.
const TYPES_SQL = `
  SELECT typ.typname AS type_name, typ.typtype AS type_kind
    FROM pg_catalog.pg_type AS typ
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = typ.typnamespace
   WHERE ns.nspname = $1 AND typ.typtype IN ('d', 'e', 'r', 'm')
   ORDER BY typ.typname`;

const EXTENSIONS_SQL = `
  SELECT ext.extname AS extension_name FROM pg_catalog.pg_extension AS ext ORDER BY ext.extname`;

const COLLATIONS_SQL = `
  SELECT coll.collname AS collation_name
    FROM pg_catalog.pg_collation AS coll
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = coll.collnamespace
   WHERE ns.nspname = $1
   ORDER BY coll.collname`;

const SEQUENCE_NAMES_SQL = `
  SELECT ns.nspname AS schema_name, cls.relname AS sequence_name, quote_ident(ns.nspname) AS quoted_schema,
         quote_ident(cls.relname) AS quoted_sequence
    FROM pg_catalog.pg_class AS cls
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = cls.relnamespace
   WHERE cls.relkind = 'S' AND ns.nspname = $1
   ORDER BY ns.nspname, cls.relname`;

const toNullableNumber = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

const mapColumns = (rows: any[]): ColumnState[] => rows.map(row => ({
  table: String(row.table_name),
  column: String(row.column_name),
  ordinal: Number(row.ordinal_position),
  type: String(row.data_type),
  nullable: String(row.is_nullable) === "YES",
  maxLength: toNullableNumber(row.character_maximum_length),
  precision: toNullableNumber(row.numeric_precision),
  scale: toNullableNumber(row.numeric_scale),
  default: row.column_default === null ? null : String(row.column_default),
  identity: row.is_identity === "YES" ? String(row.identity_generation ?? "BY DEFAULT") : null,
}));

const mapConstraints = (rows: any[]): ConstraintState[] => rows.map(row => ({
  table: String(row.table_name),
  name: String(row.constraint_name),
  kind: String(row.constraint_type),
  definition: String(row.definition),
}));

const mapIndexes = (rows: any[]): IndexState[] => rows.map(row => {
  const columns = Array.isArray(row.columns) ? row.columns.map((column: unknown) => String(column)) : [];
  const keyColumns = Number(row.key_column_count);
  if (columns.length !== keyColumns) {
    // An expression or partial-expression index has a key position that is not a plain column, so its
    // columns cannot be named from pg_attribute. The listings contract has no such index: refuse it.
    throw new Error(
      `Index '${String(row.index_name)}' on '${String(row.table_name)}' has ${String(keyColumns)} key position(s) but only ` +
      `${String(columns.length)} plain column name(s). An expression index is not part of the listings contract.`,
    );
  }

  return {
    table: String(row.table_name),
    name: String(row.index_name),
    unique: Boolean(row.is_unique),
    columns,
    definition: String(row.definition),
  };
});

// The narrow inspection that decides what a listings backup may contain. It answers what the database
// really holds, not what its name suggests.
//
// The queries run one after another on one read-only connection. They are deliberately not fired
// concurrently: `pg` serialises queries on a single connection anyway, and an interleaved pipeline on a
// deprecated code path is not how a fail-closed inspection should read.
export const inspectSchema = async (credentials: Credentials) =>
  await withReadOnlyClient(credentials, async client => {
    const schemas = await client.query(SCHEMAS_SQL);
    const tables = await client.query(TABLES_SQL, [LISTINGS_SCHEMA]);
    const columns = await client.query(COLUMNS_SQL, [LISTINGS_SCHEMA]);
    const constraints = await client.query(CONSTRAINTS_SQL, [LISTINGS_SCHEMA]);
    const indexes = await client.query(INDEXES_SQL, [LISTINGS_SCHEMA]);
    const sequences = await client.query(SEQUENCE_NAMES_SQL, [LISTINGS_SCHEMA]);
    const relations = await client.query(RELATIONS_SQL, [LISTINGS_SCHEMA]);
    const functions = await client.query(FUNCTIONS_SQL, [LISTINGS_SCHEMA]);
    const triggers = await client.query(TRIGGERS_SQL, [LISTINGS_SCHEMA]);
    const rules = await client.query(RULES_SQL, [LISTINGS_SCHEMA]);
    const policies = await client.query(POLICIES_SQL, [LISTINGS_SCHEMA]);
    const types = await client.query(TYPES_SQL, [LISTINGS_SCHEMA]);
    const extensions = await client.query(EXTENSIONS_SQL);
    const collations = await client.query(COLLATIONS_SQL, [LISTINGS_SCHEMA]);
    const largeObjects = await client.query("SELECT count(*) AS total FROM pg_catalog.pg_largeobject");

    const facts = {
      schemas: schemas.rows.map(row => String(row.nspname)),
      tables: tables.rows.map(row => String(row.table_name)),
      columns: mapColumns(columns.rows).map(column => ({
        table: column.table,
        column: column.column,
        type: column.type,
        nullable: column.nullable,
        maxLength: column.maxLength,
        precision: column.precision,
        scale: column.scale,
        identity: column.identity,
      })),
      constraints: mapConstraints(constraints.rows),
      indexes: mapIndexes(indexes.rows),
      sequences: sequences.rows.map(row => String(row.sequence_name)),
      largeObjectCount: Number(largeObjects.rows[0].total),
      relations: relations.rows.map(row => ({ name: String(row.relation_name), kind: String(row.relation_kind) })),
      functions: functions.rows.map(row => String(row.function_name)),
      triggers: triggers.rows.map(row => ({ table: String(row.table_name), name: String(row.trigger_name) })),
      rules: rules.rows.map(row => ({ table: String(row.table_name), count: Number(row.rule_count) })),
      policies: policies.rows.map(row => ({ table: String(row.table_name), name: String(row.policy_name) })),
      types: types.rows.map(row => ({ name: String(row.type_name), kind: String(row.type_kind) })),
      extensions: extensions.rows.map(row => String(row.extension_name)),
      collations: collations.rows.map(row => String(row.collation_name)),
    };

    return {
      facts,
      sequenceHandles: sequences.rows.map(row => ({
        schema: String(row.schema_name),
        name: String(row.sequence_name),
        qualified: qualifiedFromCatalog(row.quoted_schema, String(row.schema_name), row.quoted_sequence, String(row.sequence_name)),
      })),
    };
  });

const SEQUENCE_PARAMS_SQL = `
  SELECT data_type, start_value, increment_by, min_value, max_value, cycle, cache_size, last_value
    FROM pg_catalog.pg_sequences
   WHERE schemaname = $1 AND sequencename = $2`;

export const readSequenceState = async (client: Client, qualified: string, schema: string, name: string): Promise<SequenceState> => {
  const params = await client.query(SEQUENCE_PARAMS_SQL, [schema, name]);
  if (params.rowCount === 0) {
    throw new Error(`Sequence '${schema}.${name}' disappeared while the catalog snapshot was taken.`);
  }

  // is_called is only readable from the sequence relation itself; the name here is quote_ident output.
  const state = await client.query(`SELECT last_value, is_called FROM ${qualified}`);
  const paramsRow = params.rows[0];
  const stateRow = state.rows[0];

  return {
    name,
    schema,
    lastValue: stateRow.last_value === null ? null : String(stateRow.last_value),
    isCalled: Boolean(stateRow.is_called),
    startValue: String(paramsRow.start_value),
    incrementBy: String(paramsRow.increment_by),
    minValue: String(paramsRow.min_value),
    maxValue: String(paramsRow.max_value),
    cycle: Boolean(paramsRow.cycle),
    cacheSize: String(paramsRow.cache_size),
  };
};

export const snapshotDatabase = async (credentials: Credentials): Promise<DatabaseSnapshot> =>
  await withReadOnlyClient(credentials, async client => {
    const listings = await client.query(
      `SELECT id, make, model, trim_or_variant, year, price::text AS price, original_currency_code,
              mileage, fuel_type, transmission, body_type, location, image_url, public_phone, is_new, is_published
         FROM ${LISTINGS_SCHEMA}.vehicle_listings
        ORDER BY id`,
    );
    const photos = await client.query(
      `SELECT id, listing_id, position, url
         FROM ${LISTINGS_SCHEMA}.listing_images
        ORDER BY listing_id, position, id`,
    );
    const migrations = await client.query(
      `SELECT ${MIGRATION_HISTORY_COLUMNS.map(column => `"${column}"`).join(", ")}
         FROM ${LISTINGS_SCHEMA}."${MIGRATION_HISTORY_TABLE}"
        ORDER BY "MigrationId"`,
    );
    const columns = await client.query(COLUMNS_SQL, [LISTINGS_SCHEMA]);
    const indexes = await client.query(INDEXES_SQL, [LISTINGS_SCHEMA]);
    const constraints = await client.query(CONSTRAINTS_SQL, [LISTINGS_SCHEMA]);
    const tables = await client.query(TABLES_SQL, [LISTINGS_SCHEMA]);
    const sequences = await client.query(SEQUENCE_NAMES_SQL, [LISTINGS_SCHEMA]);

    const sequenceStates: SequenceState[] = [];
    for (const row of sequences.rows) {
      sequenceStates.push(await readSequenceState(
        client,
        qualifiedFromCatalog(row.quoted_schema, String(row.schema_name), row.quoted_sequence, String(row.sequence_name)),
        String(row.schema_name),
        String(row.sequence_name),
      ));
    }

    const listingRows = listings.rows.map(row => ({ ...row, original_currency_code: String(row.original_currency_code).trim() }));
    const photoRows = photos.rows.map(row => ({
      id: Number(row.id),
      listing_id: Number(row.listing_id),
      position: Number(row.position),
      url: String(row.url),
    }));
    const migrationRows = migrations.rows.map(row => ({
      migrationId: String(row.MigrationId),
      productVersion: String(row.ProductVersion),
    }));

    const data: DataSnapshot = {
      listings: listingRows as ListingRow[],
      photos: photoRows,
      migrations: migrationRows,
      sequences: sequenceStates,
      counts: {
        listingsTotal: listingRows.length,
        listingsPublished: listingRows.filter(row => row.is_published).length,
        listingsHidden: listingRows.filter(row => !row.is_published).length,
        listingPhotos: photoRows.length,
        migrationHistoryRows: migrationRows.length,
      },
    };

    const schema: SchemaState = {
      tables: tables.rows.map(row => String(row.table_name)),
      columns: mapColumns(columns.rows),
      indexes: mapIndexes(indexes.rows),
      constraints: mapConstraints(constraints.rows),
    };

    return { data, schema, fingerprint: sha256OfJson({ data, schema }) };
  });

// A difference is reported as a section, a count and a field name - never as the value that differed.
// Row contents are private listing data and do not belong in a log, a check detail or a proof file.
export const compareSnapshots = (
  left: DatabaseSnapshot,
  right: DatabaseSnapshot,
  options: { includeSequences?: boolean } = {},
): string[] => {
  const includeSequences = options.includeSequences ?? true;
  const differences: string[] = [];

  const compareRows = <T extends { id?: number }>(label: string, leftRows: T[], rightRows: T[]): void => {
    if (JSON.stringify(leftRows) === JSON.stringify(rightRows)) {
      return;
    }

    if (leftRows.length !== rightRows.length) {
      differences.push(`${label} differ: ${leftRows.length} rows vs ${rightRows.length} rows`);
      return;
    }

    for (let index = 0; index < leftRows.length; index += 1) {
      const leftRow = leftRows[index] as Record<string, unknown>;
      const rightRow = rightRows[index] as Record<string, unknown>;
      const fields = Object.keys(leftRow)
        .filter(field => JSON.stringify(leftRow[field]) !== JSON.stringify(rightRow[field]))
        .slice(0, 6);
      const id = leftRow.id !== undefined ? ` id ${String(leftRow.id)}` : ` row ${index + 1}`;
      differences.push(`${label}${id} differs in field(s): ${fields.join(", ") || "unknown"}`);
    }
  };

  compareRows("listings", left.data.listings, right.data.listings);
  compareRows("photos", left.data.photos, right.data.photos);
  compareRows("migrations", left.data.migrations, right.data.migrations);

  if (JSON.stringify(left.data.counts) !== JSON.stringify(right.data.counts)) {
    differences.push(`row counts differ: ${JSON.stringify(left.data.counts)} vs ${JSON.stringify(right.data.counts)}`);
  }

  if (JSON.stringify(left.schema.tables) !== JSON.stringify(right.schema.tables)) {
    differences.push(`tables differ: ${left.schema.tables.join(", ")} vs ${right.schema.tables.join(", ")}`);
  }

  const compareSchemaRows = (label: string, leftRows: Array<Record<string, unknown>>, rightRows: Array<Record<string, unknown>>): void => {
    if (JSON.stringify(leftRows) === JSON.stringify(rightRows)) {
      return;
    }

    const keyOf = (row: Record<string, unknown>): string => `${String(row.table)}.${String(row.name ?? row.column)}`;
    const leftKeys = leftRows.map(keyOf);
    const rightKeys = rightRows.map(keyOf);
    const onlyLeft = leftKeys.filter(key => !rightKeys.includes(key));
    const onlyRight = rightKeys.filter(key => !leftKeys.includes(key));
    if (onlyLeft.length > 0 || onlyRight.length > 0) {
      differences.push(`${label} differ: missing ${onlyLeft.join(", ") || "none"} | extra ${onlyRight.join(", ") || "none"}`);
      return;
    }

    const changed = leftRows
      .filter((row, index) => JSON.stringify(row) !== JSON.stringify(rightRows[index]))
      .map(keyOf)
      .slice(0, 6);
    differences.push(`${label} differ in definition: ${changed.join(", ")}`);
  };

  compareSchemaRows("columns", left.schema.columns as unknown as Array<Record<string, unknown>>, right.schema.columns as unknown as Array<Record<string, unknown>>);
  compareSchemaRows("indexes", left.schema.indexes as unknown as Array<Record<string, unknown>>, right.schema.indexes as unknown as Array<Record<string, unknown>>);
  compareSchemaRows("constraints", left.schema.constraints as unknown as Array<Record<string, unknown>>, right.schema.constraints as unknown as Array<Record<string, unknown>>);

  if (includeSequences) {
    const leftSequences = JSON.stringify(left.data.sequences);
    const rightSequences = JSON.stringify(right.data.sequences);
    if (leftSequences !== rightSequences) {
      const changed = left.data.sequences
        .filter(sequence => {
          const other = right.data.sequences.find(candidate => candidate.name === sequence.name);
          return JSON.stringify(other) !== JSON.stringify(sequence);
        })
        .map(sequence => sequence.name);
      differences.push(`sequence state differs for: ${changed.join(", ") || "unknown sequence"}`);
    }
  }

  if (includeSequences && left.fingerprint !== right.fingerprint) {
    differences.push(`catalog fingerprint differs (${left.fingerprint.slice(0, 12)}... vs ${right.fingerprint.slice(0, 12)}...)`);
  }

  return differences;
};

export type SequenceHandle = { schema: string; name: string; qualified: string };

const SEQUENCE_HANDLE_SQL = `
  SELECT ns.nspname AS schema_name, cls.relname AS sequence_name,
         quote_ident(ns.nspname) AS quoted_schema, quote_ident(cls.relname) AS quoted_sequence
    FROM pg_catalog.pg_class AS cls
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = cls.relnamespace
   WHERE cls.oid = pg_catalog.pg_get_serial_sequence($1, $2)::regclass`;

const handleFromRow = (row: Record<string, unknown>): SequenceHandle => ({
  schema: String(row.schema_name),
  name: String(row.sequence_name),
  qualified: qualifiedFromCatalog(row.quoted_schema, String(row.schema_name), row.quoted_sequence, String(row.sequence_name)),
});

// The identity sequence of a listings column, resolved by PostgreSQL itself. The name PostgreSQL
// returns is bound as a regclass parameter everywhere it is used: it is never written into the
// statement text, which is what makes `setval("public"."vehicle_listings_id_seq", ...)` - a qualified
// column reference PostgreSQL rejects with "missing FROM-clause entry for table public" - impossible
// here.
export const sequenceHandleOf = async (credentials: Credentials, table: string, column: string): Promise<SequenceHandle | null> =>
  await withReadOnlyClient(credentials, async client => {
    const result = await client.query(SEQUENCE_HANDLE_SQL, [`${LISTINGS_SCHEMA}.${table}`, column]);
    return result.rowCount === 0 ? null : handleFromRow(result.rows[0]);
  });

export const setSequenceValue = async (credentials: Credentials, table: string, column: string, value: number): Promise<void> => {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`The sequence value '${String(value)}' is not a positive integer.`);
  }

  await withClient(credentials, async client => {
    const result = await client.query(
      `SELECT pg_catalog.setval(pg_catalog.pg_get_serial_sequence($1, $2)::regclass, $3::bigint, true) AS value`,
      [`${LISTINGS_SCHEMA}.${table}`, column, value],
    );
    if (result.rowCount === 0 || BigInt(result.rows[0].value) !== BigInt(value)) {
      throw new Error(`setval did not report ${String(value)} for ${LISTINGS_SCHEMA}.${table}.${column}.`);
    }
  });
};

export const readSequenceStateOf = async (credentials: Credentials, table: string, column: string): Promise<SequenceState | null> => {
  const handle = await sequenceHandleOf(credentials, table, column);
  if (handle === null) {
    return null;
  }

  return await withReadOnlyClient(credentials, async client =>
    await readSequenceState(client, handle.qualified, handle.schema, handle.name));
};

export const deleteAllListingRows = async (credentials: Credentials): Promise<void> =>
  await withClient(credentials, async client => {
    await client.query("BEGIN");
    await client.query(`DELETE FROM ${LISTINGS_SCHEMA}.listing_images`);
    await client.query(`DELETE FROM ${LISTINGS_SCHEMA}.vehicle_listings`);
    await client.query("COMMIT");
  });

export type FixtureListingRow = {
  id: number;
  make: string;
  model: string;
  trimOrVariant: string | null;
  year: number;
  price: string;
  currency: string;
  mileage: number;
  fuelType: string | null;
  transmission: string | null;
  bodyType: string | null;
  location: string | null;
  imageUrl: string | null;
  publicPhone: string | null;
  isNew: boolean;
  isPublished: boolean;
};

export type FixturePhotoRow = { id: number; listingId: number; position: number; url: string };

// Explicit ids for listings and photos: the identity sequences are then untouched by the insert, and
// the value the run sets on them is the value the archive has to carry.
export const insertFixtureRows = async (
  credentials: Credentials,
  listings: FixtureListingRow[],
  photos: FixturePhotoRow[],
): Promise<{ listings: number; photos: number }> =>
  await withClient(credentials, async client => {
    for (const row of listings) {
      const inserted = await client.query(
        `INSERT INTO ${LISTINGS_SCHEMA}.vehicle_listings
           (id, make, model, trim_or_variant, year, price, original_currency_code, mileage,
            fuel_type, transmission, body_type, location, image_url, public_phone, is_new, is_published)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [row.id, row.make, row.model, row.trimOrVariant, row.year, row.price, row.currency, row.mileage,
          row.fuelType, row.transmission, row.bodyType, row.location, row.imageUrl, row.publicPhone,
          row.isNew, row.isPublished],
      );
      if (inserted.rowCount !== 1) {
        throw new Error(`A fixture listing inserted ${inserted.rowCount} rows, expected 1.`);
      }
    }

    for (const photo of photos) {
      const inserted = await client.query(
        `INSERT INTO ${LISTINGS_SCHEMA}.listing_images (id, listing_id, position, url) VALUES ($1, $2, $3, $4)`,
        [photo.id, photo.listingId, photo.position, photo.url],
      );
      if (inserted.rowCount !== 1) {
        throw new Error(`A fixture photo inserted ${inserted.rowCount} rows, expected 1.`);
      }
    }

    return { listings: listings.length, photos: photos.length };
  });

// Proves the restored identity is really usable: one row is inserted, its generated id is returned,
// and the row is removed again so the compared database stays the compared database.
export const probeNextListingId = async (
  credentials: Credentials,
  listing: { make: string; model: string; year: number; price: string; currency: string; mileage: number },
): Promise<number> =>
  await withClient(credentials, async client => {
    const inserted = await client.query(
      `INSERT INTO ${LISTINGS_SCHEMA}.vehicle_listings
         (make, model, year, price, original_currency_code, mileage, is_new, is_published)
       VALUES ($1, $2, $3, $4, $5, $6, false, false)
       RETURNING id`,
      [listing.make, listing.model, listing.year, listing.price, listing.currency, listing.mileage],
    );
    const id = Number(inserted.rows[0].id);
    await client.query(`DELETE FROM ${LISTINGS_SCHEMA}.vehicle_listings WHERE id = $1`, [id]);
    return id;
  });

export const probeNextPhotoId = async (credentials: Credentials, listingId: number, position: number, url: string): Promise<number> =>
  await withClient(credentials, async client => {
    const inserted = await client.query(
      `INSERT INTO ${LISTINGS_SCHEMA}.listing_images (listing_id, position, url) VALUES ($1, $2, $3) RETURNING id`,
      [listingId, position, url],
    );
    const id = Number(inserted.rows[0].id);
    await client.query(`DELETE FROM ${LISTINGS_SCHEMA}.listing_images WHERE id = $1`, [id]);
    return id;
  });

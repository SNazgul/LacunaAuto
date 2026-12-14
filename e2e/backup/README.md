# Local listings backup and restore

One narrow, **local-only** backup and restore path for the listings database, plus an automated
end-to-end verification of that same path. The commands an operator runs and the checks that verify
them call the same workflow, so what is verified is what is used.

This is **not** a production disaster-recovery design. It backs up one schema of one local PostgreSQL
17 database into one file and restores it into a fresh database on the same local instance. There is
no schedule, no off-site copy, no encryption, no WAL archiving or point-in-time recovery, and no
restore into a database that already exists. See [Limitations](#limitations-and-exclusions).

## One mode only: Docker

`pg_dump` and `pg_restore` always run **inside the PostgreSQL container that owns the data**. There is
no host-client mode and no "use an existing server" mode.

That removes a whole class of mistake. Inside the container the tools address the server they live in,
`127.0.0.1:5432` **as seen from inside that container**. The host reaches the same server through the
published loopback port. Before anything reads or writes, `docker port <container> 5432/tcp` has to
prove that the port this workflow connects to is that container's published PostgreSQL port. If it is
not, everything is refused: without that proof, an inspection and a dump could address two different
servers.

| | Address used | Who uses it |
| --- | --- | --- |
| Inside the container | `127.0.0.1:5432` | `pg_dump`, `pg_restore` (run with `docker exec`) |
| From the host | `127.0.0.1:<published port>` | snapshots, contract inspection, the API |

Also refused, because they would silently change which server is meant:

- a `DOCKER_HOST` or `DOCKER_CONTEXT` that is not the default local context;
- a selected Docker context whose real endpoint is not a local socket. Every `docker` command this
  suite runs is pinned with `docker --context <name>`, and the context is resolved once from the CLI:
  `docker context show` names the context Docker itself would use (on Docker Desktop that is
  `desktop-linux`, not `default`), that exact name is then inspected with
  `docker context inspect --format '{{json .}}' <name>`, and the single record has to name the same
  context. Its `Endpoints.docker.Host` must start with
  `unix://` (Linux/macOS) or `npipe:` (Windows). `tcp://` is refused even to `127.0.0.1`, because a TCP
  daemon on a loopback address is not proven to be this machine's Docker - and an inspection there would
  describe a container this workflow does not run. There is no fallback to another context;
- a host that is not loopback (no hostname is ever resolved to decide locality);
- inherited PostgreSQL client settings (`PGHOST`, `PGHOSTADDR`, `PGPORT`, `PGDATABASE`, `PGUSER`,
  `PGSERVICE`, `PGSERVICEFILE`, `PGCONNECT_TIMEOUT`, `PGPASSWORD`, `PGOPTIONS`) - the child processes
  get a small allowlist instead of the inherited environment;
- `pg_dump`/`pg_restore` whose major version does not match the server's.

The password is read from `LACUNA_BACKUP_PG_PASSWORD` (or `--password-env`) and never appears in a
command line, a manifest, an artifact, a log or the console: `docker exec -e PGPASSWORD` without a
value forwards it from this process's environment, and `docker run --env-file` reads it from a
run-owned file that the run deletes again.

## Layout

```
e2e/backup/
  config.ts        names, ports, paths, run-unique resource names, fixed labels
  contract.ts      the fixed listings schema contract + the archive records it implies
  guards.ts        every fail-closed decision (pure, no I/O) - checked by rules.test.ts
  store.ts         PostgreSQL reads and writes: contract inspection, snapshots, comparison, fixtures
  tools.ts         Docker, the published-port proof, in-container pg_dump / pg_restore
  workflow.ts      the backup and the restore (shared by the commands and the verification)
  fixture.ts       the synthetic listings the verification writes (no real data)
  cli.ts           the operator commands: backup / restore
  verify.ts        the automated end-to-end run and its proof file
  rules.test.ts    offline checks for the fail-closed rules (no DB, no Docker, no network)
```

## What a listings backup contains

A fixed contract, written from the tracked EF migrations in
`src/LacunaAuto.Data/Persistence/Migrations`. The source is accepted by **comparing it with the
contract**, never by trusting its name.

| Included | Contract |
| --- | --- |
| `public.vehicle_listings` (structure + all rows) | 16 columns with their exact types, lengths, nullability and identity generation |
| `public.listing_images` (id, listing_id, position, url) | 4 columns; the photo **references** and their `position` order, with their real ids |
| `public.__EFMigrationsHistory` | `"MigrationId" varchar(150)`, `"ProductVersion" varchar(32)` - EF Core 10's real columns, not 255; its rows must equal the tracked migrations |
| primary keys, check constraints, the `listing_images → vehicle_listings` foreign key | 10 named constraints, the foreign key including `ON DELETE CASCADE` |
| `ix_vehicle_listings_is_published_id`, `ux_listing_images_listing_id_position` | the only indexes that are not the body of a constraint, compared by the column names read from `pg_attribute` (`position` is a reserved word, so index text from `pg_get_indexdef` is deliberately not parsed) |
| `vehicle_listings_id_seq`, `listing_images_id_seq` | full state: `last_value`, `is_called`, start, increment, min, max, cycle, cache |

The facts are the ones a PostgreSQL 17 catalog really reports, not assumptions:

- an `integer` in `information_schema.columns` is `numeric_precision 32`, `numeric_scale 0` (not 10);
- both listings keys are `GENERATED BY DEFAULT AS IDENTITY` (`identity_generation 'BY DEFAULT'`), which
  is what EF's `IdentityByDefaultColumn` creates and what lets the verification insert explicit ids and
  prove the sequences travelled;
- the history table keeps EF's PascalCase names, so it has to be quoted: `public."__EFMigrationsHistory"`.
  A `quote_ident()` result is accepted quoted **or** unquoted - `public` and `vehicle_listings_id_seq`
  come back unquoted - and is then re-quoted by this suite after validating the identifier.

**How exact each comparison is.** Table, column, sequence and constraint membership; each column's type,
length, precision/scale, nullability and identity; primary key and foreign key definition text (after
whitespace and schema-prefix normalisation); index uniqueness and column list. A `CHECK` constraint is
compared by name, kind and the columns its expression guards - PostgreSQL reprints a check expression its
own way (paren depth, `"position"` keyword quoting, literal casts all depend on the server version), so
the **expression text itself is deliberately not claimed to be equal**. A check on the wrong columns, or
one that is not a check at all, is still refused.

Anything the contract does not describe is refused before anything is dumped - not filtered out. That
includes the object kinds a dump of `public` would quietly carry and a restore would quietly recreate: an
extra user schema, an extra table, an extra column, a changed type or nullability, a missing or extra
constraint, an extra index or sequence, a **view, materialized view, foreign table or partitioned
table**, a **function or procedure**, a **user trigger** (a constraint's own internal trigger is decided
by the constraint contract instead), a **second `pg_rewrite` rule on a listings table** (a plain table has
exactly one, the implicit `_RETURN`), a **row-level security policy**, a **domain, enum, range or
multirange type**, an **extension beyond `plpgsql`** (which every fresh database already has), a
**collation in `public`**, large objects, or a banned column type (`bytea`, `bytea[]`, `lo`, `pg_lsn`,
`xml`). A database with an opaque binary column, or with a function or a view in `public`, is not a
listings database here.

Never part of a listings backup at all: photo **bytes** (files live outside the database; nothing here
reads or stores one), accounts, sessions, roles, privileges, tablespaces, other schemas, other databases.
`pg_dump --format=custom --no-owner --no-privileges --no-tablespaces --schema=public` is the dump;
`pg_restore --no-owner --no-privileges --exit-on-error --single-transaction` is the restore, into a
database the command created itself.

### Why the restore sometimes adds `--clean --if-exists`

A restore destination is always a fresh database created with `TEMPLATE template0`, and a template0 clone
**already contains `CREATE SCHEMA public`**. Restoring the archive's own `SCHEMA public` record into it
fails with `schema "public" already exists` - even though nothing in it belongs to anyone else - so that
one restore adds `--clean --if-exists`, which drops the object the archive is about to recreate first.

That cleanup is only ever added when the caller can state that **this invocation created the destination
itself** (`restoreArchive(..., { cleanExistingObjects: true })`). It is never used against a database that
already existed: `--clean` against someone else's database would drop their objects. A destination that
already exists is refused before anything is created, so no code path here can be pointed at one.

## Archive and manifest rules

`pg_restore --list` output is parsed into records and matched against the contract: **each contract
record exactly once**, and nothing else except the archive's own bookkeeping. A listings archive
carries 16 object records - 3 `TABLE`, 3 `TABLE DATA`, 2 `SEQUENCE`, 2 `SEQUENCE SET`, 3 `CONSTRAINT`,
1 `FK CONSTRAINT`, 2 `INDEX` - plus `SCHEMA public` and its `COMMENT`.

What a real PostgreSQL 17.11 archive does, and what that means here:

- primary-key **indexes** and `CHECK` constraints have no records of their own - they are part of the
  table definition - so they are not expected as records and are verified in the restored database;
- a `CONSTRAINT` / `FK CONSTRAINT` record prints the table before the constraint name
  (`CONSTRAINT public vehicle_listings PK_vehicle_listings postgres`);
- the header's `TOC Entries: 22` is larger than the 18 printed records, because internal records are
  not printed. **No rule here compares record counts to the header.**

Refused outright: a missing `pg_dump` header, a non-`CUSTOM` format, an archive from another database
or another major version, a record for anything outside `public`, a duplicate record, a record type
that is not part of a listings archive (`TRIGGER`, `EXTENSION`, ...), and any missing contract record
("the archive is incomplete. It is missing: ...").

**How a custom-format archive is laid out, because the truncation test depends on it.** PostgreSQL 17's
`pg_dump` writes the header, then the table of contents, then the data blobs, and finally rewrites the
TOC in place (`WriteHead` → `WriteToc` → `WriteDataChunks` in `pg_backup_custom.c`). So cutting the tail
off a real archive destroys listing **data** while `pg_restore --list` still lists every record - which
is the failure this suite has to prove it catches. Cutting too early destroys the TOC instead: a
900-byte prefix of the verification archive makes even `pg_restore --list` fail with
`pg_restore: error: could not read from input file: end of file`, which is a refusal for the wrong
reason. The verification therefore searches for the largest cut that still lists a complete,
contract-valid TOC (it probes candidates latest-first, starting at 99.5% of the archive because on the
real verification archive a 90% cut already destroys the TOC, and keeps only a candidate whose own
listing passes the archive check) before it claims a truncated archive was refused by the restore rather
than by the listing.

The manifest (`<archive>.manifest.json`) records the source endpoint and server version, the tool
versions and container, the schema and table list, the expected archive records, the archive sha256
and byte count, row counts, the migration ids, both sequences with their full state, and a catalog
fingerprint. It contains **no listing rows** and no password.

## Prerequisites

| Need | Why |
| --- | --- |
| Node 22 (22.7+) | the suite runs its `.ts` files directly (`node --test`, `node file.ts`) |
| `npm ci` in `e2e/` | provides `pg` for the snapshots, inspection and comparisons |
| Docker, with the selected context's endpoint being a local `unix://` / `npipe:` socket | every dump and restore runs inside a container, and every `docker` command is pinned to that one context |
| PostgreSQL 17 in that container | the listings server. `pg_dump`/`pg_restore` come from it, so nothing has to be installed on the host and no version mix is possible |
| .NET 10 SDK (`verify.ts` only) | the verification builds `src/LacunaAuto.Api` and starts the real API |
| `postgres:17-alpine` present locally (`verify.ts` only) | the verification always starts its own container; it never uses an existing one |

## Operator commands

Run them from `e2e`; archive paths are resolved against the **current directory**.

```powershell
cd e2e
$env:LACUNA_BACKUP_PG_PASSWORD = "<the password of that database>"

# Back up a listings database you name explicitly.
npm run backup:listings -- --container lacunaauto-postgres --pg-port 5432 `
    --database lacunaauto --role lacunaauto

# Restore it into a fresh database this command creates, on the same container.
npm run restore:listings -- --container lacunaauto-postgres --pg-port 5432 --role lacunaauto `
    --archive e2e-artifacts-backup/operator/listings-20261214120000_ab12cd34.dump `
    --target-database lacunaauto_restore_20261214120000_check
```

Nothing is defaulted onto an existing resource: the container, the published port, the database and
the role all have to be named, because a command that guessed them could back up - or restore over -
something the operator did not mean to touch. A backup source has to be exactly `lacunaauto` (this
repository's Development database) or a `lacunaauto_bak_…` database - `lacunaauto_account` or any other
name that merely starts with `lacunaauto` is refused; a restore destination must be under
`lacunaauto_restore_`. `--output-dir` (default
`e2e-artifacts-backup/operator`) and `--password-env` are the only optional flags.

A restore never writes to an existing database and never writes to the source. It creates
`lacunaauto_restore_…`, restores into it, verifies it, and leaves it there for you to inspect; the
command prints how to check it with the API and how to drop it.

**Quiesce the source.** Nothing in this workflow can prove a live-consistent snapshot of a database
that is being written. It snapshots the source before the dump and again after it, and if anything
moved it refuses the backup and removes what it had written, instead of presenting an archive that
mixes two moments. Stop writes to the listings database before backing it up.

Outputs are private: the archive holds the listings data. `e2e/e2e-artifacts-backup/` and `/backups/`
are git-ignored; `--output-dir` is your responsibility if you point it somewhere else.

## Trust what you restore

Only restore an archive and manifest you produced yourself with these tools on this machine. The
sha256 in the manifest is **corruption detection, not authentication**: it shows the file is the file
the manifest describes, not that a trustworthy person made it. Anyone who can edit the manifest can
make a different file match it - which is why a manifest match is never sufficient:

- the archive's own table of contents is read and matched against the fixed contract first;
- the restore runs in one transaction with `--exit-on-error`, so a partial restore leaves nothing;
- after the restore, the destination is re-inspected against the contract and compared with the
  manifest (row counts, every row, migration history, both sequences, catalog fingerprint);
- if any of that fails, the database this call created is dropped and the failure is reported. A
  wrong, truncated or tampered archive cannot produce a "success" message.

## Automated verification

```powershell
cd e2e
npm run test:backup-rules      # fail-closed rules only: no database, no Docker, no network
npm run test:backup-restore    # the full run (needs Docker, .NET 10, postgres:17-alpine locally)
```

`test:backup-restore` always creates its own resources and never addresses existing ones. Not the
repository's Development container `lacunaauto-postgres`, not its `lacunaauto` database, not port
5432, not the live suite's ports. Every name comes from a fresh run id (`<yyyyMMddHHmmss>_<6 hex>`)
and every container and volume carries the label `io.lacunaauto.backup-run=<runId>`:

| Resource | Name |
| --- | --- |
| container / volume | `lacunaauto-bak-<runId>` / `lacunaauto-bak-<runId>-data` |
| both labels | `io.lacunaauto.backup-run=<runId>` **and** `io.lacunaauto.backup-suite=listings-backup-verify` |
| role / password | `lacunaauto_<runId>` / a random password held in the process only |
| source / restored database | `lacunaauto_bak_<runId>` / `lacunaauto_restore_<runId>` |
| in-container staging | `/tmp/lacunaauto-<runId>/` (no shared path, no name another run could reuse) |
| artifacts | `e2e/e2e-artifacts-backup/<runId>/` |

Stages, each recorded as a pass or a failure in the proof file:

1. **prerequisites** - the pinned local Docker context and its real endpoint, `postgres:17-alpine`
   present, this run's container, volume, names and port free.
2. **isolated cluster** - the volume is created **explicitly with both labels**
   (`docker volume create --label …`) before `docker run`, after collisions for the container and the
   volume have been checked; an unlabelled volume left behind by an older Docker is refused rather than
   adopted. The env file sets `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB=postgres` (without
   `POSTGRES_DB` the image would also create a database named after the run's role). The container is
   published on `127.0.0.1:5443`
   (`BACKUP_E2E_PG_PORT`) to container port 5432; `docker port` proves the mapping; the container's and
   the volume's labels are read back with `docker container inspect` / `docker volume inspect` and must
   carry this run's id; the container's `pg_dump`/`pg_restore` are read and must match the server's major
   version. The new instance's database list must be exactly `postgres, template0, template1` - the
   cluster's own databases are expected, and every name this run plans to use must still be free.
3. **schema from the tracked EF migrations** - `dotnet build` of `src/LacunaAuto.Api`, then the real
   API in Development against the fresh source database so the schema and the EF migration history are
   exactly what this repository's migrations produce; the API is stopped again.
4. **synthetic fixture** - the Development seed rows are deleted and replaced with 8 synthetic
   listings and 11 photo references (published and hidden, with and without photos, a legacy
   `image_url`, a zero price in `HUF`), written out of id order so order is really tested; both
   identity sequences are set to 4200 and 4400 and read back. Every categorical value is one the domain
   enums actually accept (`Automatic`/`Manual`, the four fuel types, the seven body types): an invented
   value such as `CVT` makes the API fail on its own enum parse, which proves nothing about the restore.
5. **backup** - the contract check, then the dump, then the archive's own records matched against the
   contract, then the after-drift snapshot; the archive, its manifest and its scratch file were each
   reserved with `O_EXCL` first, and each reservation is remembered separately.
6. **restore** - into a second fresh database on the same verified endpoint, one transaction, with the
   `--clean --if-exists` that a template0 clone needs (see above, and only because this call created
   that database).
7. **restored comparison** - every listing row, every photo row with its id, the migration history,
   the catalog (columns, constraints, indexes), both sequences including `is_called`, and the catalog
   fingerprint.
8. **generated ids** - the next listing id and the next photo id are actually generated in the
   restored database and must be 4201 and 4401, proving the sequences carried their state; the probe
   rows are removed and everything else must still match.
9. **API against the restored database** - the real API in **Production** (so nothing is re-seeded)
   on `127.0.0.1:5444` (`BACKUP_E2E_API_PORT`), checking `/api/listings`, `/api/listings/page`,
   `/api/listings/makes`, `/api/listings/locations` and `/api/listings/{id}`: published ids and every
   field, hidden ids 404, ordered photos and the cover, legacy `image_url` fallback, facets that must
   not mention hidden-only makes or locations, no hidden photo reference on a published card. The API
   inherits no connection string, no account configuration, no PostgreSQL client setting and no secret.
   Afterwards the restored database must be unchanged.
10. **source unchanged** - the source snapshot at the end is identical to the snapshot the backup was
    taken from, both sequences included.
11. **failure paths** - see below. Each one states the reason it had to be refused and fails if the
    refusal is for any other reason, so a case cannot pass by accident.
12. **cleanup** - only what this run created is removed, in a fixed order, and each removal is checked
    afterwards. A cleanup problem **fails the run**: the recorded `cleanup` check is part of the proof
    and the process exits non-zero. The order is the API process and its port, then the databases while
    the instance is still up (followed by a `pg_database` audit whose own failure is a problem, never an
    "all gone"), then this run's own empty staging directories (`rmdir`, never a recursive delete), then
    the labelled container and volume, then this run's own files, then an audit of its own artifact
    directory for a leftover archive, partial, manifest or case directory.

Proof: `e2e/e2e-artifacts-backup/<runId>/run-verification.json`, with every stage, the cleanup result
(databases dropped, container and volume removed or `NOT removed`, files removed, leftovers, survivors,
problems) and the verified archive's hash, byte count and record count. It holds no listing rows and no
password. The archive and manifest of the verification run are removed at the end; the API logs are kept
as proof. `result` is `passed` only when no stage failed **and** cleanup reported no problem.

## Refused, and what you see instead of a success

| Situation | Result |
| --- | --- |
| archive, manifest or scratch file already exists at the output path | refused before writing; whatever was already there is byte-for-byte untouched, and the placeholder this call had reserved is removed again |
| dump, archive listing, manifest write or rename fails | the files this call reserved are removed, the original error is kept, and any file that could not be removed is named in the same message |
| archive missing a contract record (e.g. one table dumped) | refused as incomplete, named record by record; no archive, manifest or scratch file is left |
| archive whose bytes were cut, with its manifest left as it was | refused by the manifest: the reported sha256 (and separately the byte count) does not match what the manifest records; no destination database is created |
| archive whose bytes were cut **and** whose manifest was rewritten to match | refused by the restore itself - `pg_restore` fails inside its single transaction - and the destination this call created is dropped and proven gone |
| archive with no manifest next to it | refused before anything is created: an archive without its manifest is not restorable |
| file that is not a `pg_dump` archive | refused before anything is created |
| manifest unreadable, wrong version, or with a field of the wrong shape | refused before anything is created |
| manifest hash/bytes/migrations do not match the archive or this working tree | refused before anything is created |
| source is not exactly the listings contract (extra schema, table, column, `bytea`, changed type or identity, a view, function, trigger, rule, policy, type, extension or collation the contract does not describe) | refused before dumping |
| archive carrying something out of scope | refused by the archive check, and refused again by the restore |
| destination database already exists | refused before creating anything; its own tables and rows are untouched afterwards |
| non-loopback endpoint, a Docker context whose endpoint is not a local socket, a container that does not publish that port | refused before anything is written |
| source changed while it was being dumped | refused; the partial output is removed |
| restore or any post-restore check fails | the destination this call created is dropped and reported; if that drop itself fails the report says `could NOT be dropped` and names the database; the ownership record is only updated once the drop is proven, so a later cleanup can never be pointed at a database this run no longer owns |
| a database still carrying a suite prefix at the end | named as a problem, in one of two ways: this run created it and did not remove it, or it was never this run's to remove. Either way the run fails |
| a container, volume, database or file this run did not create | never removed, even when its name matches |
| a removal that could not be verified, or a leftover archive / partial / manifest / case directory in this run's own artifact directory | recorded as a cleanup problem, which fails the run and makes the exit code non-zero |

Every failure-path case in `verify.ts` states the reason it expects ("the manifest already exists",
"the archive is incomplete", "sha256 is … but its manifest records …", "… already exists at the output
path") and fails when the refusal is for any other reason - including when the operation is accepted at
all. A case that merely produced some error is not a pass.

## Limitations and exclusions

- Not production disaster recovery: no schedule, no off-site copy, no encryption, no WAL archiving or
  point-in-time recovery, no failover, no restore onto an existing database.
- One schema (`public`), three tables, one local instance. A restore creates a fresh database and
  refuses any other destination.
- Photo references are backed up, photo files are not. Nothing here ever requests a photo from
  anywhere.
- A live-consistent snapshot of a database that is being written is not claimed: a source that moves
  is detected and refused, not reconciled.
- The archive is not encrypted and not compressed beyond `pg_dump`'s own custom format; treat it as
  as private as the database.
- The contract is the listings schema this repository's migrations create. A source that has drifted
  from it is refused rather than accommodated.

## Verified locally

On Windows on 2026-12-14, the actual commands in this directory passed:

- `npm run test:backup-rules`: 24/24 offline rules.
- `npm run test:backup-restore`: 26/26 stages with Docker Desktop 29.9.2 / PostgreSQL 17.11
  (run `20261214055835_560982`). Restored eight synthetic listings, eleven ordered photo
  references with IDs, four tracked migrations, ten constraints, two explicit indexes, and
  both identity sequences; the next generated listing and photo IDs were 4201 and 4401.
  The real API exposed only published listings and returned their ordered references.
- The failure cases refused corrupt and incomplete archives, including a late truncation with
  an intact TOC and matching manifest that failed the transactional restore. The newly created
  failed destination was removed. Existing outputs and destination were unchanged; the source
  and the verified archive remained unchanged through all failure cases. Cleanup proved this
  run's databases, tagged container and volume, and transient files were removed.
- A separate disposable CLI run verified the documented backup and restore commands directly
  and the refusal of its existing destination.

No actual Development database, production instance, private account data or photo files were
used. This is a local verification of the current listings schema, not production recovery
acceptance. The Linux implementation worker could not run Docker; the Windows host supplied
the live verification.

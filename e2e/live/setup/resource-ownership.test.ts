// Targeted safety check for the live fixture lifecycle: the teardown may only remove resources this
// run proved it created. These cases cover the exact shapes a failed setup can leave behind - a
// refused creation, a half-finished creation, and a Docker volume that already existed - without
// Docker, PostgreSQL, or a browser. Run with `npm run test:fixture-safety`.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  collidingNames,
  createdKinds,
  describeOwnership,
  markCreated,
  owns,
  readOwnership,
  unexplainedSurvivingNames,
  unownedResources,
} from "./resource-ownership.ts";

test("a run that created nothing is allowed to remove nothing", () => {
  const ownership = unownedResources();
  assert.deepEqual(createdKinds(ownership), []);
  assert.equal(owns(ownership, "database"), false);
  assert.equal(owns(ownership, "role"), false);
  assert.equal(owns(ownership, "container"), false);
  assert.equal(owns(ownership, "volume"), false);
});

test("a refused database or role name records no ownership and its survival is explained", () => {
  // createEndpointTarget found 'lacunaauto_live_foreign' in pg_database and threw. The run created
  // nothing, so no DROP DATABASE and no DROP ROLE may be issued for it.
  const ownership = unownedResources();
  const preexistingNames = ["lacunaauto_live_foreign"];
  assert.deepEqual(createdKinds(ownership), []);
  assert.deepEqual(unexplainedSurvivingNames(["lacunaauto_live_foreign"], preexistingNames), []);
  assert.match(describeOwnership(ownership, preexistingNames), /created by this run: none/);
  assert.match(describeOwnership(ownership, preexistingNames), /lacunaauto_live_foreign/);
});

test("a half-finished endpoint creation owns only the resource it really created", () => {
  // CREATE ROLE succeeded, CREATE DATABASE failed: only the role belongs to this run.
  const beforeDatabase = markCreated(unownedResources(), "role");
  const ownership = beforeDatabase;
  assert.deepEqual(createdKinds(ownership), ["role"]);
  assert.equal(owns(ownership, "database"), false);
  assert.deepEqual(unexplainedSurvivingNames(["lacunaauto_live_run"], []), ["lacunaauto_live_run"]);
});

test("markCreated returns a new snapshot and never rewrites the earlier one", () => {
  const beforeDatabase = markCreated(unownedResources(), "role");
  const afterDatabase = markCreated(beforeDatabase, "database");
  assert.deepEqual(createdKinds(beforeDatabase), ["role"]);
  assert.deepEqual(createdKinds(afterDatabase), ["database", "role"]);
});

test("a complete endpoint creation owns the database and role, never a container or volume", () => {
  let ownership = unownedResources();
  ownership = markCreated(ownership, "role");
  ownership = markCreated(ownership, "database");
  assert.deepEqual(createdKinds(ownership), ["database", "role"]);
  assert.equal(owns(ownership, "container"), false);
  assert.equal(owns(ownership, "volume"), false);
});

test("a complete container creation owns the container and its volume, never a database or role", () => {
  let ownership = unownedResources();
  ownership = markCreated(ownership, "container");
  ownership = markCreated(ownership, "volume");
  assert.deepEqual(createdKinds(ownership), ["container", "volume"]);
  assert.equal(owns(ownership, "database"), false);
  assert.equal(owns(ownership, "role"), false);
});

test("an existing container or volume name is a collision before anything is started", () => {
  // The volume is the silent case: docker run happily reuses an existing named volume, so a run
  // that trusted its own name would remove a volume it never created.
  assert.deepEqual(collidingNames({ "lacunaauto-live_run": true, "lacunaauto-live_run-data": true }), [
    "lacunaauto-live_run",
    "lacunaauto-live_run-data",
  ]);
  assert.deepEqual(collidingNames({ "lacunaauto-live_run": false, "lacunaauto-live_run-data": true }), [
    "lacunaauto-live_run-data",
  ]);
  assert.deepEqual(collidingNames({ "lacunaauto-live_run": false, "lacunaauto-live_run-data": false }), []);
});

test("an owned survivor and an older orphan are both unexplained", () => {
  // The database this run created must be gone; a leftover from an earlier crashed run is not this
  // run's property, so it is reported instead of silently removed.
  assert.deepEqual(unexplainedSurvivingNames(["lacunaauto_live_run"], []), ["lacunaauto_live_run"]);
  assert.deepEqual(unexplainedSurvivingNames(["lacunaauto_live_old"], []), ["lacunaauto_live_old"]);
  assert.deepEqual(unexplainedSurvivingNames([], []), []);
});

test("a descriptor without an ownership record is reported as unknown", () => {
  assert.equal(readOwnership(undefined), null);
  assert.equal(readOwnership(null), null);
  assert.deepEqual(readOwnership({ databaseCreated: true, roleCreated: true, containerCreated: false, volumeCreated: false }), {
    databaseCreated: true,
    roleCreated: true,
    containerCreated: false,
    volumeCreated: false,
  });
});

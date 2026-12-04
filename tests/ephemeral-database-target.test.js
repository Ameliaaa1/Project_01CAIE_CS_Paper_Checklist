"use strict";

const assert = require("node:assert/strict");
const {
  requireEphemeralDatabaseTarget
} = require("./helpers/ephemeral-database-target");

const valid = {
  DATABASE_URL: "postgresql://test:test@ep-example.c-11.us-east-1.aws.neon.tech/neondb?sslmode=require",
  DB_B0_R1_EPHEMERAL_PROJECT_ID: "lucky-river-45336837",
  DB_B0_R1_EPHEMERAL_BRANCH_ID: "br-example",
  DB_B0_R1_EPHEMERAL_BRANCH_NAME: "db-b0-r1-test-20260730",
  DB_B0_R1_EPHEMERAL_ENDPOINT_ID: "ep-example",
  DB_B0_R1_PARENT_BRANCH_ID: "br-silent-fog-avglbx9u",
  DB_B0_R1_DATABASE_SCOPE: "EPHEMERAL_ONLY"
};

assert.equal(requireEphemeralDatabaseTarget(valid).identity.isolatedRehearsal, true);
assert.throws(
  () => requireEphemeralDatabaseTarget({
    ...valid,
    DATABASE_URL: "postgresql://test:test@ep-small-dew-avh8e0sc.c-11.us-east-1.aws.neon.tech/neondb",
    DB_B0_R1_EPHEMERAL_BRANCH_ID: "br-silent-fog-avglbx9u",
    DB_B0_R1_EPHEMERAL_ENDPOINT_ID: "ep-small-dew-avh8e0sc"
  }),
  /Production branch is forbidden/
);
assert.throws(
  () => requireEphemeralDatabaseTarget({
    ...valid,
    DATABASE_URL: "postgresql://test:test@ep-other.c-11.us-east-1.aws.neon.tech/neondb"
  }),
  /does not match the declared ephemeral endpoint/
);
assert.throws(
  () => requireEphemeralDatabaseTarget({
    ...valid,
    DB_B0_R1_DATABASE_SCOPE: "PRODUCTION"
  }),
  /EPHEMERAL_ONLY/
);

const local = {
  NODE_ENV: "test",
  PAPERLENS_DATABASE_REHEARSAL_SCOPE: "LOCAL_EPHEMERAL_ONLY",
  PAPERLENS_DATABASE_REHEARSAL_RUN_ID: "a".repeat(24),
  PAPERLENS_DATABASE_REHEARSAL_PORT: "54321",
  DATABASE_URL: `postgresql://paperlens_rehearsal@127.0.0.1:54321/paperlens_phase3_${"a".repeat(24)}`
};
assert.equal(requireEphemeralDatabaseTarget(local).identity.provider, "LOCAL_POSTGRESQL");
assert.equal(requireEphemeralDatabaseTarget(local).identity.productionEndpointUsed, false);
assert.throws(() => requireEphemeralDatabaseTarget({ ...local, NODE_ENV: "production" }), /NODE_ENV=test/);
assert.throws(() => requireEphemeralDatabaseTarget({
  ...local, PAPERLENS_DATABASE_REHEARSAL_RUN_ID: "b".repeat(24)
}), /must match the fresh loopback-only/);
assert.throws(() => requireEphemeralDatabaseTarget({
  ...local, PAPERLENS_DATABASE_REHEARSAL_PORT: "12345"
}), /port must be ephemeral/);
for (const databaseUrl of [
  local.DATABASE_URL.replace("127.0.0.1", "postgres.example.invalid"),
  local.DATABASE_URL.replace("54321", "54322"),
  local.DATABASE_URL.replace(/paperlens_phase3_.*$/, "postgres"),
  local.DATABASE_URL + "?host=postgres.example.invalid",
  local.DATABASE_URL.replace("@", ":creds@")
]) {
  assert.throws(() => requireEphemeralDatabaseTarget({ ...local, DATABASE_URL: databaseUrl }),
    /must match the fresh loopback-only/);
}

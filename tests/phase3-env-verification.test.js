"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { test } = require("node:test");
const {
  EXPECTED_PROJECT_ID, PRODUCTION_BRANCH_ID, PRODUCTION_ENDPOINT_ID,
} = require("./helpers/ephemeral-database-target");
const { verifyPhase3Env, verifyStagingDatabase } = require("../scripts/verify-phase3-env");

const apiKey = "sk-proj-secret-fixture-7b3a9421e4fa";
const sessionSecret = "session-secret-fixture-7927fce2a48b";
const password = "postgres-password-fixture-ec469fdb";
const token = "arbitrary-token-fixture-889e7c12";
const isolatedHost = "ep-isolated-test.staging.aws.neon.tech";
const pg = host => `postgresql://rehearsal-user:${password}@${host}/paperlens`;
const approvedBundle = async () => ({ status: "PASS_PRODUCTION_DEPLOYMENT_BUNDLE_PREFLIGHT" });
const env = {
  NODE_ENV: "test",
  BILLING_PROVIDER_ENABLED: "false",
  BILLING_ENVIRONMENT: "DISABLED",
  OPENAI_API_KEY: apiKey,
  SESSION_SECRET: sessionSecret,
  PUBLIC_BASE_URL: "https://staging.example.test",
  DATABASE_URL: pg(isolatedHost) + "?sslmode=require&schema=public&channel_binding=require",
  DB_B0_R1_DATABASE_SCOPE: "EPHEMERAL_ONLY",
  DB_B0_R1_EPHEMERAL_PROJECT_ID: EXPECTED_PROJECT_ID,
  DB_B0_R1_PARENT_BRANCH_ID: PRODUCTION_BRANCH_ID,
  DB_B0_R1_EPHEMERAL_BRANCH_ID: "br-isolated-stage-123",
  DB_B0_R1_EPHEMERAL_BRANCH_NAME: "db-b0-r1-test-20261204-check",
  DB_B0_R1_EPHEMERAL_ENDPOINT_ID: "ep-isolated-test",
};

async function verify(overrides = {}, extraOptions = {}) {
  return verifyPhase3Env({ env: { ...env, ...overrides }, verifyBundle: approvedBundle, ...extraOptions });
}

function status(report, name) {
  const check = report.checks.find(check => check.name === name);
  assert(check, `Missing check ${name}`);
  return check.status;
}

function verifyReportShape(report) {
  assert.deepEqual(Object.keys(report), ["checks"]);
  for (const check of report.checks) {
    assert.deepEqual(Object.keys(check), ["name", "status", "hint"]);
    assert(["PASS", "MISSING", "INVALID", "FORBIDDEN_PRODUCTION_TARGET"].includes(check.status));
  }
  assertNoSecrets(JSON.stringify(report));
}

function assertNoSecrets(output) {
  for (const forbidden of [apiKey, sessionSecret, password, token, isolatedHost, "postgresql://", "rehearsal-user"]) {
    assert(!output.includes(forbidden), "Output contained a secret value or private database identity");
  }
}

test("approved isolated Neon parameters and legitimate runtime options pass without exposing values", async () => {
  const report = await verify();
  verifyReportShape(report);
  assert(report.checks.every(check => check.status === "PASS"));
  assert.equal(verifyStagingDatabase(env).status, "PASS");
});

test("local rehearsal requires the exact disposable database URL and permits HTTP only on loopback", async () => {
  const runId = "abcd".repeat(6);
  const local = {
    PAPERLENS_DATABASE_REHEARSAL_SCOPE: "LOCAL_EPHEMERAL_ONLY",
    PAPERLENS_DATABASE_REHEARSAL_PORT: "56182",
    PAPERLENS_DATABASE_REHEARSAL_RUN_ID: runId,
    DATABASE_URL: `postgresql://paperlens_rehearsal@127.0.0.1:56182/paperlens_phase3_${runId}`,
    PUBLIC_BASE_URL: "http://127.0.0.1:56182",
  };
  const report = await verify(local);
  verifyReportShape(report);
  assert(report.checks.every(check => check.status === "PASS"));
  assert.equal(status(await verify({ ...local, DATABASE_URL: local.DATABASE_URL + "?schema=public" }), "DATABASE_URL"), "INVALID");
  assert.equal(status(await verify({ ...local, PUBLIC_BASE_URL: "http://staging.example.test" }), "PUBLIC_BASE_URL"), "INVALID");
});

test("staging rejects production endpoints, poolers, DNS casing and production branch declarations", async () => {
  const hostnames = [
    `${PRODUCTION_ENDPOINT_ID}.neon.tech`,
    `${PRODUCTION_ENDPOINT_ID.toUpperCase()}-POOLER.neon.tech.`,
    `${PRODUCTION_ENDPOINT_ID.replace("-", "%2D")}.neon.tech`,
  ];
  for (const hostname of hostnames) {
    const report = await verify({ DATABASE_URL: pg(hostname) });
    verifyReportShape(report);
    assert.equal(status(report, "DATABASE_URL"), "FORBIDDEN_PRODUCTION_TARGET");
    assert(!JSON.stringify(report).includes(hostname));
  }
  const branch = await verify({ DB_B0_R1_EPHEMERAL_BRANCH_ID: PRODUCTION_BRANCH_ID.toUpperCase() });
  assert.equal(status(branch, "DATABASE_URL"), "FORBIDDEN_PRODUCTION_TARGET");
  assert.equal(status(branch, "DB_B0_R1_EPHEMERAL_BRANCH_ID"), "FORBIDDEN_PRODUCTION_TARGET");
  const endpoint = await verify({ DB_B0_R1_EPHEMERAL_ENDPOINT_ID: PRODUCTION_ENDPOINT_ID });
  assert.equal(status(endpoint, "DB_B0_R1_EPHEMERAL_ENDPOINT_ID"), "FORBIDDEN_PRODUCTION_TARGET");
});

test("staging rejects URL redirects, duplicate or alternate schema, wrong protocols and non-Neon authorities", async () => {
  const targets = [
    pg(isolatedHost) + `?host=${PRODUCTION_ENDPOINT_ID}.neon.tech`,
    pg(isolatedHost) + "?%68ostaddr=127.0.0.1",
    pg(isolatedHost) + `?service=${token}`,
    pg(isolatedHost) + "?schema=shared",
    pg(isolatedHost) + "?schema=public&schema=public",
    pg(isolatedHost) + "?options=-csearch_path%3Dother",
    pg("ep-foreign-test.staging.aws.neon.tech"),
    pg(isolatedHost + ".external.example.test"),
    `https://rehearsal-user:${password}@${isolatedHost}/paperlens`,
  ];
  for (const DATABASE_URL of targets) {
    const report = await verify({ DATABASE_URL });
    verifyReportShape(report);
    assert.equal(status(report, "DATABASE_URL"), "INVALID");
  }
  const productionRuntime = await verify({ VERCEL_ENV: "production" });
  assert.equal(status(productionRuntime, "RUNTIME_ENVIRONMENT"), "FORBIDDEN_PRODUCTION_TARGET");
  assert.equal(status(productionRuntime, "DATABASE_URL"), "INVALID");
});

test("required missing, placeholder and invalid values are reported separately with fixed hints", async () => {
  const report = await verify({
    OPENAI_API_KEY: "", SESSION_SECRET: "short-session-secret", PUBLIC_BASE_URL: `https://user:${password}@example.test`,
    BILLING_PROVIDER_ENABLED: "true", BILLING_ENVIRONMENT: "LIVE", DATABASE_URL: "",
    DB_B0_R1_EPHEMERAL_BRANCH_ID: "",
  });
  verifyReportShape(report);
  for (const key of ["OPENAI_API_KEY", "DATABASE_URL", "DB_B0_R1_EPHEMERAL_BRANCH_ID"]) {
    assert.equal(status(report, key), "MISSING");
  }
  for (const key of ["SESSION_SECRET", "PUBLIC_BASE_URL", "BILLING_PROVIDER_ENABLED", "BILLING_ENVIRONMENT"]) {
    assert.equal(status(report, key), "INVALID");
  }
  for (const OPENAI_API_KEY of ["sk-example", "replace-me", "<OPENAI_API_KEY>", "sk-xxx", "sk-key with-spaces"]) {
    assert.equal(status(await verify({ OPENAI_API_KEY }), "OPENAI_API_KEY"), "INVALID");
  }
  assert.equal(status(await verify({ PUBLIC_BASE_URL: "https://staging.example.test/path" }), "PUBLIC_BASE_URL"), "INVALID");
  assert.equal(status(await verify({ PUBLIC_BASE_URL: "" }), "PUBLIC_BASE_URL"), "PASS");
});

test("production preflight validates the HTTPS origin and known runtime without blocking mere inspection of production identity", async () => {
  const production = {
    NODE_ENV: "production",
    DATABASE_URL: pg(`${PRODUCTION_ENDPOINT_ID}-pooler.neon.tech`),
    VERCEL_ENV: "production",
  };
  const report = await verify(production, { mode: "production-preflight" });
  verifyReportShape(report);
  assert(report.checks.every(check => check.status === "PASS"));
  const missingOrigin = await verify({ ...production, PUBLIC_BASE_URL: "" }, { mode: "production-preflight" });
  assert.equal(status(missingOrigin, "PUBLIC_BASE_URL"), "MISSING");
  const badOrigin = await verify({ ...production, PUBLIC_BASE_URL: "http://127.0.0.1:3000" }, { mode: "production-preflight" });
  assert.equal(status(badOrigin, "PUBLIC_BASE_URL"), "INVALID");
  const conflict = await verify({ ...production, VERCEL_TARGET_ENV: "preview" }, { mode: "production-preflight" });
  assert.equal(status(conflict, "RUNTIME_ENVIRONMENT"), "INVALID");
});

test("environment preflight passes the Phase B overlay setting to bundle validation", async () => {
  const observed = [];
  const verifyBundle = async ({ phaseBMode }) => {
    observed.push(phaseBMode);
    if (phaseBMode === "enabled") throw Object.assign(new Error("missing fixture overlay"), { code: "ENOENT" });
    if (phaseBMode !== "disabled") throw new Error("invalid fixture mode");
    return approvedBundle();
  };
  for (const [mode, expected] of [["enabled", "MISSING"], ["disabled", "PASS"], ["bad", "INVALID"]]) {
    const report = await verify({ PAPERLENS_PHASE_B_OVERLAY: mode }, { verifyBundle });
    assert.equal(status(report, "DEPLOY_BUNDLE"), expected);
    verifyReportShape(report);
  }
  assert.deepEqual(observed, ["enabled", "disabled", "bad"]);
});

test("bundle and alternate index failures are classified without exposing thrown messages or paths", async () => {
  const report = await verify({ PAPERLENS_RAG_INDEX_DIR: "/tmp/" + token }, {
    verifyBundle: async () => { throw Object.assign(new Error(apiKey), { code: "ENOENT" }); },
    verifyIndex: async () => { throw new Error(password + token); },
  });
  verifyReportShape(report);
  assert.equal(status(report, "DEPLOY_BUNDLE"), "MISSING");
  assert.equal(status(report, "PAPERLENS_RAG_INDEX_DIR"), "INVALID");
  const invalid = await verify({}, { verifyBundle: async () => { throw new Error(sessionSecret); } });
  assert.equal(status(invalid, "DEPLOY_BUNDLE"), "INVALID");
  verifyReportShape(invalid);
});

test("an alternate RAG index must verify its runtime crop bytes as well as its core archive", async () => {
  const questionId = "9618-S22-QP-32-Q6";
  const visualAsset = "crops/9618/figure.png";
  const assetSha256 = "a".repeat(64);
  const nodeId = "figure";
  const index = {
    listQuestions: () => [{ questionId }],
    getQuestion: () => ({ record: { content: { subQuestionStructure: [{ semanticNodes: [{
      nodeId, visualAsset, assetSha256, visualAssetSourceIdentityVerified: true,
    }] }] } } }),
    manifest: { files: { [visualAsset]: { sha256: assetSha256 } }, summary: { questionVisualAssets: 1 } },
    getQuestionAsset: async ids => {
      assert.deepEqual(ids, { questionId, nodeId });
      return { sha256: assetSha256 };
    },
  };
  const override = { PAPERLENS_RAG_INDEX_DIR: "/tmp/" + token };
  const good = await verify(override, { verifyIndex: async () => index });
  assert.equal(status(good, "PAPERLENS_RAG_INDEX_DIR"), "PASS");
  verifyReportShape(good);
  const missing = await verify(override, { verifyIndex: async () => ({
    ...index, getQuestionAsset: async () => { throw Object.assign(new Error("missing crop " + token), { code: "ENOENT" }); },
  }) });
  assert.equal(status(missing, "PAPERLENS_RAG_INDEX_DIR"), "MISSING");
  verifyReportShape(missing);
});

test("CLI writes only redacted JSON and exits nonzero for production in staging or invalid arguments", () => {
  const cli = path.join(__dirname, "..", "scripts", "verify-phase3-env.js");
  const supplied = { ...env, DATABASE_URL: pg(`${PRODUCTION_ENDPOINT_ID}-pooler.neon.tech`) };
  for (const args of [["--mode", "staging-rehearsal"], ["--mode", token], [`--${password}`]]) {
    const child = spawnSync(process.execPath, [cli, ...args], { env: supplied, encoding: "utf8", timeout: 15000 });
    assert.equal(child.status, 1);
    const report = JSON.parse(child.stdout);
    verifyReportShape(report);
    assertNoSecrets(child.stdout + child.stderr);
    assert.equal(child.stderr, "");
    const target = args[1] === "staging-rehearsal" ? "DATABASE_URL" : "mode";
    assert.equal(status(report, target), target === "DATABASE_URL" ? "FORBIDDEN_PRODUCTION_TARGET" : "INVALID");
  }
});

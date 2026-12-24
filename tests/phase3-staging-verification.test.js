"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { runPhase3StagingVerification } = require("../scripts/run-phase3-staging-verification");

const URL_PASSWORD = "FAKE_STAGE_PASSWORD_FOR_TEST";
const OPENAI_KEY = "FAKE_OPENAI_KEY_FOR_TEST";
const SESSION_SECRET = "FAKE_SESSION_SECRET_ONLY_FOR_TEST";
const DATABASE_URL = `postgresql://tester:${URL_PASSWORD}@ep-stage-test.us-east-2.aws.neon.tech/stage?sslmode=require`;

function liveSuccess() {
  return {
    status: "PASS", transport: "LIVE_OPENAI", providerCalls: 3, refusalProviderCalls: 0,
    refusals: [
      { route: "grade-answer", status: "WITHDRAWN_BY_SCHEME" },
      { route: "explain-question", status: "WITHDRAWN_BY_SCHEME" },
      { route: "grade-answer", status: "VISUAL_MARK_SCHEME_REQUIRED" }
    ],
    cases: ["PARAGRAPH_OR_LIST", "TABLE", "PSEUDOCODE"].map(kind => ({
      kind,
      results: [
        { task: "grade", status: "VERIFIED_SOURCE_REFERENCES" },
        { task: "explain", status: "VERIFIED_SOURCE_REFERENCES", explanationSource: "precomputed", quotaConsumed: false }
      ]
    }))
  };
}

function fixture() {
  const calls = [];
  let cleaned = false;
  let preflightEnv;
  const env = {
    NODE_ENV: "test", DATABASE_URL, OPENAI_API_KEY: OPENAI_KEY, SESSION_SECRET,
    PUBLIC_BASE_URL: "https://staging-paperlens.example.test",
    DB_B0_R1_EPHEMERAL_ENDPOINT_ID: "ep-stage-test",
    BILLING_PROVIDER_ENABLED: "false", BILLING_ENVIRONMENT: "DISABLED",
    PGHOSTADDR: "127.0.0.2", PGPORT: "5439", DIRECT_URL: DATABASE_URL,
    NODE_OPTIONS: "--require DONT_RUN", PATH: "/untrusted",
    KV_REST_API_URL: "https://avoided.example.test",
    RAG_EMBEDDING_PROVIDER_MODULE: "./stub.js", HOME: "/tmp/rehearsal-home",
  };
  const inputs = {
    root: "/fixture/local-checkout", env,
    async verifyPhase3Env(request) {
      assert.equal(request.mode, "staging-rehearsal");
      assert.equal(request.root, "/fixture/local-checkout");
      assert(Object.isFrozen(request.env));
      preflightEnv = request.env;
      return { checks: [{ name: "DATABASE_URL", status: "PASS" }] };
    },
    async createPrismaWorkspace() {
      return {
        directory: "/fixture/isolated-prisma-schema",
        cli: "/fixture/local-checkout/node_modules/prisma/build/index.js",
        async cleanup() { cleaned = true; }
      };
    },
    async runStep(invocation) {
      calls.push(invocation);
      if (invocation.args.includes("verify:live-openai")) {
        return { ok: true, stdout: JSON.stringify(liveSuccess()) };
      }
      if (invocation.args[0].endsWith("/verify-phase3-staging-http.js")) {
        return { ok: true, stdout: JSON.stringify({ status: "PASS", databaseBacked: true, temporaryUserCleaned: true }) };
      }
      return { ok: true };
    }
  };
  return { calls, inputs, isCleaned: () => cleaned, preflightEnv: () => preflightEnv };
}

const forbidden = [URL_PASSWORD, OPENAI_KEY, SESSION_SECRET, DATABASE_URL];
function assertSanitized(report) {
  const serialized = JSON.stringify(report);
  for (const value of forbidden) assert(!serialized.includes(value));
}

test("missing and forbidden credentials stop staging before migrations or child processes", async () => {
  const stages = fixture();
  stages.inputs.verifyPhase3Env = async () => ({ checks: [
    { name: "DATABASE_URL", status: "FORBIDDEN_PRODUCTION_TARGET", hint: DATABASE_URL },
    { name: "OPENAI_API_KEY", status: "MISSING", hint: OPENAI_KEY }
  ] });
  stages.inputs.createPrismaWorkspace = async () => assert.fail("No temporary schema preparation on failed validation");
  const report = await runPhase3StagingVerification(stages.inputs);
  assert.equal(report.status, "BLOCKED");
  assert.equal(report.checks[0].status, "FORBIDDEN_PRODUCTION_TARGET");
  assert.equal(report.checks[1].status, "MISSING");
  assert.deepEqual(stages.calls, []);
  assertSanitized(report);
});

test("the real command boundary rechecks a production target before creating a workspace", async () => {
  const stages = fixture();
  const { PRODUCTION_ENDPOINT_ID } = require("./helpers/ephemeral-database-target");
  delete stages.inputs.runStep;
  stages.inputs.env.DATABASE_URL = DATABASE_URL.replace("ep-stage-test", PRODUCTION_ENDPOINT_ID);
  stages.inputs.createPrismaWorkspace = async () => assert.fail("The production target must never reach the write phase");
  const report = await runPhase3StagingVerification(stages.inputs);
  assert.equal(report.status, "BLOCKED");
  assert.deepEqual(report.checks, [{ name: "DATABASE_URL", status: "FORBIDDEN_PRODUCTION_TARGET" }]);
  assert.deepEqual(report.steps, []);
  assertSanitized(report);
});

test("staging runs all gates in order with only each child's necessary credentials", async () => {
  const stages = fixture();
  const result = await runPhase3StagingVerification(stages.inputs);
  assert.equal(result.status, "PASS");
  assert.deepEqual(result.steps.map(step => step.name), [
    "prisma-migrate-deploy", "prisma-migrate-status", "prisma-schema-parity",
    "database-rehearsal", "live-openai", "staging-http"
  ]);
  assert.equal(result.steps[4].verifiedReviews, 6);
  assert.equal(result.steps[4].refusalProviderCalls, 0);
  assert.equal(result.steps[5].temporaryUsersCleaned, true);
  assert(stages.isCleaned());
  assert.deepEqual(stages.calls[0].args.slice(1), ["migrate", "deploy", "--schema", "schema.prisma"]);
  assert.deepEqual(stages.calls[1].args.slice(1), ["migrate", "status", "--schema", "schema.prisma"]);
  assert.deepEqual(stages.calls[2].args.slice(1), [
    "migrate", "diff", "--from-schema-datasource", "schema.prisma", "--to-schema-datamodel", "schema.prisma", "--exit-code"
  ]);
  assert(stages.calls.slice(0, 3).every(call => call.cwd === "/fixture/isolated-prisma-schema"));
  assert(stages.calls.slice(3).every(call => call.cwd === "/fixture/local-checkout"));
  for (const call of stages.calls) {
    const isAi = call.args.includes("verify:live-openai");
    assert.equal(call.env.OPENAI_API_KEY, isAi ? OPENAI_KEY : undefined);
    assert.equal(call.env.RAG_EMBEDDING_PROVIDER_MODULE, isAi ? "./stub.js" : undefined);
    assert.equal(call.env.DATABASE_URL, isAi ? undefined : stages.preflightEnv().DATABASE_URL);
    assert.equal(call.env.SESSION_SECRET, isAi ? undefined : SESSION_SECRET);
    for (const name of ["PGHOSTADDR", "PGPORT", "DIRECT_URL", "NODE_OPTIONS", "KV_REST_API_URL", "PUBLIC_BASE_URL"]) {
      assert.equal(call.env[name], undefined, name);
    }
    assert(!call.env.PATH.includes("/untrusted"));
    for (const value of forbidden) assert(!call.args.join(" ").includes(value), "credentials must never appear in argv");
  }
  assertSanitized(result);
});

test("preflight exceptions and child failures are reported without raw errors or logs", async () => {
  const preflight = fixture();
  preflight.inputs.verifyPhase3Env = async () => { throw new Error(DATABASE_URL); };
  const failedPreflight = await runPhase3StagingVerification(preflight.inputs);
  assert.equal(failedPreflight.status, "BLOCKED");
  assert.equal(failedPreflight.steps[0].name, "environment-preflight");
  assertSanitized(failedPreflight);
  const schema = fixture();
  const runStep = schema.inputs.runStep;
  schema.inputs.runStep = async invocation => invocation.args.includes("diff")
    ? { ok: false, stdout: URL_PASSWORD, stderr: DATABASE_URL }
    : runStep(invocation);
  const failedSchema = await runPhase3StagingVerification(schema.inputs);
  assert.equal(failedSchema.status, "BLOCKED");
  assert.equal(failedSchema.steps.at(-1).name, "prisma-schema-parity");
  assert.equal(failedSchema.steps.length, 3);
  assert(schema.isCleaned());
  assertSanitized(failedSchema);
});

test("mock, incomplete live evidence and unverified HTTP cleanup do not pass staging", async () => {
  const charged = liveSuccess();
  charged.cases[0].results[1].quotaConsumed = true;
  const liveSteps = liveSuccess();
  liveSteps.cases[1].results[1].explanationSource = "live";
  for (const overrides of [{ transport: "MOCK" }, { refusalProviderCalls: 1 }, { providerCalls: 6 },
    { providerCalls: 0 }, charged, liveSteps, { cases: [] }]) {
    const stages = fixture();
    const runStep = stages.inputs.runStep;
    stages.inputs.runStep = invocation => invocation.args.includes("verify:live-openai")
      ? { ok: true, stdout: JSON.stringify({ ...liveSuccess(), ...overrides, irrelevant: OPENAI_KEY }) }
      : runStep(invocation);
    const report = await runPhase3StagingVerification(stages.inputs);
    assert.equal(report.status, "BLOCKED");
    assert.equal(report.steps.at(-1).name, "live-openai");
    assert(report.steps.every(step => step.name !== "staging-http"));
    assert(stages.isCleaned());
    assertSanitized(report);
  }
  const stages = fixture();
  const runStep = stages.inputs.runStep;
  stages.inputs.runStep = invocation => invocation.args[0].endsWith("/verify-phase3-staging-http.js")
    ? { ok: true, stdout: JSON.stringify({ status: "PASS", databaseBacked: true, temporaryUserCleaned: false }) }
    : runStep(invocation);
  const report = await runPhase3StagingVerification(stages.inputs);
  assert.equal(report.status, "BLOCKED");
  assert.equal(report.steps.at(-1).name, "staging-http");
  assert(stages.isCleaned());
  assertSanitized(report);
});

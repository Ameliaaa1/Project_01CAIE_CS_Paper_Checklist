"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const RUN_TIMEOUT_MS = 5 * 60_000;
const NODE_PATH = [
  path.dirname(process.execPath),
  "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"
].join(path.delimiter);

const TARGET_VARIABLES = [
  "NODE_ENV", "DATABASE_URL",
  "PAPERLENS_DATABASE_REHEARSAL_SCOPE", "PAPERLENS_DATABASE_REHEARSAL_RUN_ID",
  "PAPERLENS_DATABASE_REHEARSAL_PORT",
  "DB_B0_R1_DATABASE_SCOPE", "DB_B0_R1_EPHEMERAL_PROJECT_ID",
  "DB_B0_R1_EPHEMERAL_BRANCH_ID", "DB_B0_R1_EPHEMERAL_BRANCH_NAME",
  "DB_B0_R1_EPHEMERAL_ENDPOINT_ID", "DB_B0_R1_PARENT_BRANCH_ID",
  "BILLING_PROVIDER_ENABLED", "BILLING_ENVIRONMENT", "SESSION_SECRET"
];
const TOOL_VARIABLES = [
  "HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP",
  "PRISMA_QUERY_ENGINE_LIBRARY", "PRISMA_SCHEMA_ENGINE_BINARY",
];
const AI_VARIABLES = ["OPENAI_API_KEY", "OPENAI_GRADING_MODEL", "RAG_EMBEDDING_PROVIDER_MODULE"];
const CHECK_NAMES = new Set([
  ...TARGET_VARIABLES, "RUNTIME_ENVIRONMENT", "PUBLIC_BASE_URL", "OPENAI_API_KEY",
  "DEPLOY_BUNDLE", "PAPERLENS_RAG_INDEX_DIR",
]);
const CHECK_STATUSES = new Set(["PASS", "MISSING", "INVALID", "FORBIDDEN_PRODUCTION_TARGET"]);

function safeChecks(checks) {
  if (!Array.isArray(checks) || checks.filter(item => item?.name === "DATABASE_URL").length !== 1 ||
      checks.some(item => !CHECK_NAMES.has(item?.name) || !CHECK_STATUSES.has(item?.status))) {
    throw new Error("Unexpected staging preflight report");
  }
  return checks.map(({ name, status }) => ({ name, status }));
}

function selectedVariables(environment, names) {
  return Object.fromEntries(names.filter(name => typeof environment[name] === "string")
    .map(name => [name, environment[name]]));
}

function stepEnvironment(environment, needsDatabase) {
  return {
    ...selectedVariables(environment, TOOL_VARIABLES),
    ...selectedVariables(environment, ["PAPERLENS_RAG_INDEX_DIR"]),
    ...selectedVariables(environment, needsDatabase ? TARGET_VARIABLES : AI_VARIABLES),
    NODE_ENV: "test",
    PATH: NODE_PATH,
    npm_config_offline: "true",
    npm_config_script_shell: "/bin/sh",
    PRISMA_HIDE_UPDATE_MESSAGE: "1",
    PRISMA_TELEMETRY_INFORMATION: "disabled",
  };
}

function executeStep({ command, args, cwd, env, capture }) {
  return new Promise(resolve => {
    // Child output is private. Prisma and npm may include connection data in errors.
    execFile(command, args, { cwd, env, encoding: "utf8", timeout: RUN_TIMEOUT_MS, maxBuffer: 2 ** 20 },
      (error, stdout) => resolve({ ok: !error, ...(capture && !error ? { stdout } : {}) }));
  });
}

async function preparePrisma(root) {
  const requireLocal = createRequire(path.join(root, "package.json"));
  const cli = requireLocal.resolve("prisma/build/index.js");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "paperlens-staging-prisma-"));
  const cleanup = () => fs.rm(directory, { recursive: true, force: true });
  try {
    // Prisma's dotenv discovery is limited to an isolated cwd/schema tree.
    // It must use the checked DATABASE_URL injected into the child.
    await fs.copyFile(path.join(root, "prisma", "schema.prisma"), path.join(directory, "schema.prisma"));
    await fs.cp(path.join(root, "prisma", "migrations"), path.join(directory, "migrations"), { recursive: true });
    return { cli, directory, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function parsedReport(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

const AI_CASES = ["PARAGRAPH_OR_LIST", "TABLE", "PSEUDOCODE"];
const AI_REFUSALS = [
  "explain-question:WITHDRAWN_BY_SCHEME",
  "grade-answer:VISUAL_MARK_SCHEME_REQUIRED",
  "grade-answer:WITHDRAWN_BY_SCHEME",
];

function liveGroundingVerified(result) {
  const review = parsedReport(result);
  return review?.status === "PASS" && review.transport === "LIVE_OPENAI" &&
    review.providerCalls === AI_CASES.length && review.refusalProviderCalls === 0 &&
    Array.isArray(review.refusals) &&
    JSON.stringify(review.refusals.map(item => `${item?.route}:${item?.status}`).sort()) === JSON.stringify(AI_REFUSALS) &&
    Array.isArray(review.cases) && review.cases.length === AI_CASES.length &&
    new Set(review.cases.map(item => item?.kind)).size === AI_CASES.length &&
    review.cases.every(item => AI_CASES.includes(item?.kind) && Array.isArray(item.results) && item.results.length === 2 &&
      item.results.some(row => row?.task === "grade") &&
      item.results.some(row => row?.task === "explain" && row.explanationSource === "precomputed" && row.quotaConsumed === false) &&
      item.results.every(row => row?.status === "VERIFIED_SOURCE_REFERENCES"));
}

function httpVerified(result) {
  const report = parsedReport(result);
  return report?.status === "PASS" && report.databaseBacked === true && report.temporaryUserCleaned === true;
}

async function runPhase3StagingVerification({
  root = ROOT, env = process.env,
  verifyPhase3Env = require("./verify-phase3-env").verifyPhase3Env,
  runStep = executeStep, createPrismaWorkspace = preparePrisma,
} = {}) {
  const environment = Object.freeze({ ...env });
  const result = { status: "BLOCKED", checks: [], steps: [] };
  try {
    const preflight = await verifyPhase3Env({ mode: "staging-rehearsal", env: environment, root });
    result.checks = safeChecks(preflight.checks);
    if (!result.checks.every(item => item.status === "PASS")) return result;
    if (runStep === executeStep) {
      // Keep the write target check mandatory at the boundary that starts real child processes.
      const target = require("./verify-phase3-env").verifyStagingDatabase(environment);
      if (target.status !== "PASS") {
        result.checks = result.checks.map(item => item.name === "DATABASE_URL"
          ? { name: "DATABASE_URL", status: target.status } : item);
        return result;
      }
    }
  } catch {
    result.steps.push({ name: "environment-preflight", status: "BLOCKED",
      hint: "Run the staging configuration check and verify the isolated target." });
    return result;
  }

  let workspace;
  let activeStep;
  try {
    activeStep = { name: "prepare-prisma", hint: "Install the locked project dependencies and verify schema access." };
    workspace = await createPrismaWorkspace(root);
    const dbEnv = stepEnvironment(environment, true);
    const aiEnv = stepEnvironment(environment, false);
    const prisma = args => ({
      command: process.execPath,
      args: [workspace.cli, "migrate", ...args],
      cwd: workspace.directory, env: dbEnv,
    });
    const npm = (script, stepEnv, capture = false) => ({
      command: "npm", args: ["--silent", "run", script], cwd: root, env: stepEnv, capture,
    });
    const schema = "schema.prisma";
    const steps = [
      {
        name: "prisma-migrate-deploy",
        hint: "Review the isolated database permissions and migration availability.",
        invocation: prisma(["deploy", "--schema", schema]),
      },
      {
        name: "prisma-migrate-status",
        hint: "Confirm all migrations are applied to the isolated database.",
        invocation: prisma(["status", "--schema", schema]),
      },
      {
        name: "prisma-schema-parity",
        hint: "Resolve schema differences on the isolated database before continuing.",
        invocation: prisma(["diff", "--from-schema-datasource", schema, "--to-schema-datamodel", schema, "--exit-code"]),
      },
      {
        name: "database-rehearsal",
        hint: "Review the isolated database rehearsal run.",
        invocation: npm("test:database-rehearsal", dbEnv),
      },
      {
        name: "live-openai",
        hint: "Confirm the live provider returned all grounded reviews and did not receive refusal requests.",
        invocation: npm("verify:live-openai", aiEnv, true),
        accept: liveGroundingVerified, facts: { verifiedReviews: 6, refusals: 3, refusalProviderCalls: 0 },
      },
      {
        name: "staging-http",
        hint: "Review the isolated HTTP smoke and temporary-user cleanup.",
        invocation: {
          command: process.execPath, args: [path.join(root, "scripts", "verify-phase3-staging-http.js")],
          cwd: root, env: dbEnv, capture: true,
        },
        accept: httpVerified, facts: { temporaryUsersCleaned: true },
      }
    ];

    for (const step of steps) {
      activeStep = step;
      const execution = await runStep(step.invocation);
      if (!execution?.ok || (step.accept && !step.accept(execution))) {
        result.steps.push({ name: step.name, status: "BLOCKED", hint: step.hint });
        return result;
      }
      result.steps.push({ name: step.name, status: "PASS", ...step.facts });
    }
    result.status = "PASS";
    return result;
  } catch {
    result.steps.push({ name: activeStep.name, status: "BLOCKED", hint: activeStep.hint });
    return result;
  } finally {
    if (workspace) {
      try {
        await workspace.cleanup();
      } catch {
        result.status = "BLOCKED";
        result.steps.push({ name: "cleanup-prisma-workspace", status: "BLOCKED",
          hint: "Remove the private temporary staging schema workspace." });
      }
    }
  }
}

if (require.main === module) {
  runPhase3StagingVerification().then(report => {
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== "PASS") process.exitCode = 1;
  }).catch(() => {
    console.log(JSON.stringify({ status: "BLOCKED", checks: [], steps: [
      { name: "staging-verification", status: "BLOCKED", hint: "Check the local staging verifier and tool installation." }
    ] }, null, 2));
    process.exitCode = 1;
  });
}

module.exports = { runPhase3StagingVerification };

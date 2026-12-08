"use strict";

const path = require("node:path");
const { domainToASCII } = require("node:url");
const { parseArgs } = require("node:util");
const {
  EXPECTED_PROJECT_ID, PRODUCTION_BRANCH_ID, PRODUCTION_ENDPOINT_ID, requireEphemeralDatabaseTarget,
} = require("../tests/helpers/ephemeral-database-target");
const { resolveRuntimeEnvironment, requiresProductionConfiguration } = require("../src/server/runtimeEnvironment");
const { ASSET_PATH, loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const { verifyProductionDeploymentBundle } = require("./verify-production-deployment-bundle");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_RAG_DIRECTORY = "generated/production-rag-index";
const MODES = new Set(["staging-rehearsal", "production-preflight"]);
const LOCAL_SCOPE = "LOCAL_EPHEMERAL_ONLY";
const SAFE_POSTGRES_OPTIONS = new Set([
  "schema", "sslmode", "sslaccept", "channel_binding", "pgbouncer", "pool_timeout", "connect_timeout",
  "socket_timeout", "connection_limit", "statement_cache_size", "application_name",
]);
const NEON_BRANCH_ID = /^br-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NEON_BRANCH_NAME = /^db-b0-r1-test-\d{8}(?:-[a-z0-9-]+)?$/;
const NEON_ENDPOINT_ID = /^ep-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PLACEHOLDER = /^(?:<[^>]*>|\$\{[^}]*\}|your(?:[-_ ].+)?|(?:replace|change)[-_ ]?me(?:[-_ ].+)?|(?:sk-)?(?:example|dummy|placeholder|redacted|test|xxx+)(?:[-_ ]+.*)?|none|null|undefined|not[-_ ]?set)$/i;
const SNIPPET_MODE_HINT = "Select staging-rehearsal or production-preflight.";
const STAGING_DATABASE_HINT = "Use the exact isolated endpoint, database and supported connection options for this rehearsal.";
const PRODUCTION_DATABASE_HINT = "Configure a PostgreSQL URL with a hostname, database and explicit user.";

function result(name, status, hint) {
  return { name, status, hint: status === "PASS" ? "Verified locally." : hint };
}

function isSet(value) {
  return typeof value === "string" && Boolean(value.trim());
}

function isSecret(value) {
  return /^\S+$/.test(value) && !PLACEHOLDER.test(value);
}

function setting(name, value, verify, hint, optional = false) {
  if (!isSet(value)) {
    return optional ? { name, status: "PASS", hint: "Optional for staging rehearsal when unset." }
      : result(name, "MISSING", hint);
  }
  return result(name, verify(value) ? "PASS" : "INVALID", hint);
}

function parseUrl(value) {
  if (!isSet(value) || /[\s\\]/.test(value)) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function canonicalHost(url) {
  return domainToASCII(url?.hostname || "").replace(/\.+$/, "").toLowerCase();
}

function isProductionEndpoint(value) {
  const label = typeof value === "string" ? value.trim().toLowerCase().split(".")[0] : "";
  return label === PRODUCTION_ENDPOINT_ID || label === `${PRODUCTION_ENDPOINT_ID}-pooler`;
}

function isProductionBranch(value) {
  return typeof value === "string" && value.trim().toLowerCase() === PRODUCTION_BRANCH_ID;
}

function isPostgresUrl(url) {
  return url && ["postgres:", "postgresql:"].includes(url.protocol) && canonicalHost(url) &&
    url.username && url.pathname.length > 1 && !url.hash;
}

function allowedStagingOptions(url) {
  const keys = new Set();
  for (const [key, value] of url.searchParams) {
    if (keys.has(key) || !SAFE_POSTGRES_OPTIONS.has(key) || (key === "schema" && value !== "public")) {
      return false;
    }
    keys.add(key);
  }
  return true;
}

function checkRuntime(env, staging) {
  try {
    const environment = resolveRuntimeEnvironment(env);
    if (staging && requiresProductionConfiguration(environment)) {
      return result("RUNTIME_ENVIRONMENT", "FORBIDDEN_PRODUCTION_TARGET", "Use a test runtime for staging rehearsal.");
    }
    return result("RUNTIME_ENVIRONMENT", environment === "unknown" ? "INVALID" : "PASS",
      "Use a known runtime with consistent Node.js and Vercel signals.");
  } catch {
    return result("RUNTIME_ENVIRONMENT", "INVALID", "Use consistent Vercel runtime signals.");
  }
}

function verifyStagingDatabase(env = process.env) {
  const url = parseUrl(env.DATABASE_URL);
  const host = canonicalHost(url);
  if (isProductionEndpoint(host) || isProductionEndpoint(env.DB_B0_R1_EPHEMERAL_ENDPOINT_ID) ||
      isProductionBranch(env.DB_B0_R1_EPHEMERAL_BRANCH_ID)) {
    return result("DATABASE_URL", "FORBIDDEN_PRODUCTION_TARGET", "Use an isolated rehearsal database. The production target is blocked.");
  }
  if (!isSet(env.DATABASE_URL)) return result("DATABASE_URL", "MISSING", STAGING_DATABASE_HINT);
  if (!isPostgresUrl(url) || !allowedStagingOptions(url) || env.NODE_ENV !== "test" ||
      checkRuntime(env, true).status !== "PASS") {
    return result("DATABASE_URL", "INVALID", STAGING_DATABASE_HINT);
  }

  const local = env.PAPERLENS_DATABASE_REHEARSAL_SCOPE === LOCAL_SCOPE;
  if (!local && (isSet(env.PAPERLENS_DATABASE_REHEARSAL_SCOPE) || !host.endsWith(".neon.tech") ||
      !NEON_BRANCH_ID.test(env.DB_B0_R1_EPHEMERAL_BRANCH_ID || "") ||
      !NEON_ENDPOINT_ID.test(env.DB_B0_R1_EPHEMERAL_ENDPOINT_ID || ""))) {
    return result("DATABASE_URL", "INVALID", STAGING_DATABASE_HINT);
  }
  try {
    requireEphemeralDatabaseTarget(env);
  } catch {
    return result("DATABASE_URL", "INVALID", STAGING_DATABASE_HINT);
  }
  return result("DATABASE_URL", "PASS");
}

function stagingIdentityChecks(env) {
  const checks = [
    setting("NODE_ENV", env.NODE_ENV, value => value === "test", "Set NODE_ENV=test for the rehearsal."),
  ];
  if (env.PAPERLENS_DATABASE_REHEARSAL_SCOPE === LOCAL_SCOPE) {
    return [
      ...checks,
      setting("PAPERLENS_DATABASE_REHEARSAL_RUN_ID", env.PAPERLENS_DATABASE_REHEARSAL_RUN_ID,
        value => /^[a-f0-9]{24}$/.test(value), "Use the fresh 24-character hexadecimal rehearsal run identifier."),
      setting("PAPERLENS_DATABASE_REHEARSAL_PORT", env.PAPERLENS_DATABASE_REHEARSAL_PORT,
        value => /^\d{5}$/.test(value) && Number(value) >= 49152 && Number(value) <= 65535,
        "Supply the temporary loopback PostgreSQL port."),
    ];
  }
  return [
    ...checks,
    setting("DB_B0_R1_DATABASE_SCOPE", env.DB_B0_R1_DATABASE_SCOPE,
      value => value === "EPHEMERAL_ONLY", "Set the database scope to EPHEMERAL_ONLY for Neon."),
    setting("DB_B0_R1_EPHEMERAL_PROJECT_ID", env.DB_B0_R1_EPHEMERAL_PROJECT_ID,
      value => value === EXPECTED_PROJECT_ID, "Use the project identifier of the approved Neon rehearsal project."),
    setting("DB_B0_R1_PARENT_BRANCH_ID", env.DB_B0_R1_PARENT_BRANCH_ID,
      value => value === PRODUCTION_BRANCH_ID, "Supply the parent branch identifier for the isolated test branch."),
    isProductionBranch(env.DB_B0_R1_EPHEMERAL_BRANCH_ID)
      ? result("DB_B0_R1_EPHEMERAL_BRANCH_ID", "FORBIDDEN_PRODUCTION_TARGET", "Supply an isolated test branch identifier.")
      : setting("DB_B0_R1_EPHEMERAL_BRANCH_ID", env.DB_B0_R1_EPHEMERAL_BRANCH_ID,
        value => NEON_BRANCH_ID.test(value), "Supply an isolated test branch identifier."),
    setting("DB_B0_R1_EPHEMERAL_BRANCH_NAME", env.DB_B0_R1_EPHEMERAL_BRANCH_NAME,
      value => NEON_BRANCH_NAME.test(value), "Use the isolated database branch naming convention."),
    isProductionEndpoint(env.DB_B0_R1_EPHEMERAL_ENDPOINT_ID)
      ? result("DB_B0_R1_EPHEMERAL_ENDPOINT_ID", "FORBIDDEN_PRODUCTION_TARGET", "Supply an isolated test endpoint identifier.")
      : setting("DB_B0_R1_EPHEMERAL_ENDPOINT_ID", env.DB_B0_R1_EPHEMERAL_ENDPOINT_ID,
        value => NEON_ENDPOINT_ID.test(value), "Supply an isolated test endpoint identifier."),
  ];
}

function validPublicOrigin(value, staging) {
  if (!/^https?:\/\/[^/?#]+\/?$/i.test(value)) return false;
  const url = parseUrl(value);
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return false;
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(canonicalHost(url));
  return url.protocol === "https:" || (staging && loopback && url.protocol === "http:");
}

async function verifyIndexCrops(index) {
  const verified = new Set();
  for (const { questionId } of index.listQuestions({}, { includeWithdrawn: true })) {
    const scope = index.getQuestion(questionId).record.content.subQuestionStructure[0];
    for (const { nodeId, visualAsset, assetSha256, visualAssetSourceIdentityVerified } of scope.semanticNodes || []) {
      if (!visualAsset) continue;
      const binding = index.manifest.files[visualAsset];
      if (!ASSET_PATH.test(visualAsset) || !visualAssetSourceIdentityVerified || binding?.sha256 !== assetSha256) {
        throw new Error();
      }
      if (verified.has(visualAsset)) continue;
      const asset = await index.getQuestionAsset({ questionId, nodeId });
      if (asset?.sha256 !== assetSha256) throw new Error();
      verified.add(visualAsset);
    }
  }
  if (verified.size !== index.manifest.summary.questionVisualAssets ||
      Object.keys(index.manifest.files).some(file => ASSET_PATH.test(file) && !verified.has(file))) {
    throw new Error();
  }
}

async function verifyBundleChecks(env, root, verifyBundle, verifyIndex) {
  const checks = [];
  try {
    const bundle = await verifyBundle({ root, phaseBMode: env.PAPERLENS_PHASE_B_OVERLAY });
    if (bundle.status !== "PASS_PRODUCTION_DEPLOYMENT_BUNDLE_PREFLIGHT") throw new Error();
    checks.push(result("DEPLOY_BUNDLE", "PASS"));
  } catch (error) {
    checks.push(result("DEPLOY_BUNDLE", error?.code === "ENOENT" ? "MISSING" : "INVALID",
      "Verify the approved RAG index and any enabled Phase B overlay with npm run verify:deploy-bundle."));
  }

  if (isSet(env.PAPERLENS_RAG_INDEX_DIR) &&
      path.resolve(root, env.PAPERLENS_RAG_INDEX_DIR) !== path.resolve(root, DEFAULT_RAG_DIRECTORY)) {
    const hint = "Use an intact approved RAG index at the configured path or use the default path.";
    try {
      const index = await verifyIndex({
        directory: path.resolve(root, env.PAPERLENS_RAG_INDEX_DIR),
        baselinePath: path.join(root, "data/phase2-v1-r6-golden-baseline.json"),
      });
      await verifyIndexCrops(index);
      checks.push(result("PAPERLENS_RAG_INDEX_DIR", "PASS"));
    } catch (error) {
      checks.push(result("PAPERLENS_RAG_INDEX_DIR", error?.code === "ENOENT" ? "MISSING" : "INVALID", hint));
    }
  }
  return checks;
}

async function verifyPhase3Env({
  mode = "staging-rehearsal", env = process.env, root = ROOT,
  verifyBundle = verifyProductionDeploymentBundle, verifyIndex = loadProductionRagIndex,
} = {}) {
  if (!MODES.has(mode)) return { checks: [result("mode", "INVALID", SNIPPET_MODE_HINT)] };
  const staging = mode === "staging-rehearsal";
  const checks = [
    checkRuntime(env, staging),
    ...(staging ? [verifyStagingDatabase(env), ...stagingIdentityChecks(env)] :
      [setting("DATABASE_URL", env.DATABASE_URL, value => Boolean(isPostgresUrl(parseUrl(value))), PRODUCTION_DATABASE_HINT)]),
    setting("SESSION_SECRET", env.SESSION_SECRET, value => value.length >= 32 && isSecret(value),
      "Set a session secret of at least 32 characters through the environment."),
    setting("OPENAI_API_KEY", env.OPENAI_API_KEY, isSecret,
      "Supply an authorized non-placeholder OpenAI key through the environment."),
    setting("PUBLIC_BASE_URL", env.PUBLIC_BASE_URL, value => validPublicOrigin(value, staging),
      staging ? "Use an HTTPS origin or a local HTTP loopback origin." : "Set the deployed HTTPS origin.", staging),
    setting("BILLING_PROVIDER_ENABLED", env.BILLING_PROVIDER_ENABLED, value => value === "false",
      "Set BILLING_PROVIDER_ENABLED=false."),
    setting("BILLING_ENVIRONMENT", env.BILLING_ENVIRONMENT, value => value === "DISABLED",
      "Set BILLING_ENVIRONMENT=DISABLED."),
  ];
  return { checks: [...checks, ...await verifyBundleChecks(env, root, verifyBundle, verifyIndex)] };
}

async function main() {
  let options;
  try {
    ({ values: options } = parseArgs({ options: { mode: { type: "string" } } }));
  } catch {
    return { checks: [result("mode", "INVALID", SNIPPET_MODE_HINT)] };
  }
  return verifyPhase3Env(options);
}

if (require.main === module) {
  main().catch(() => ({ checks: [result("ENV_VERIFICATION", "INVALID",
    "Recheck the local environment and deployment bundle.")] })).then(report => {
    console.log(JSON.stringify(report, null, 2));
    if (report.checks.some(check => check.status !== "PASS")) process.exitCode = 1;
  });
}

module.exports = { verifyPhase3Env, verifyStagingDatabase };

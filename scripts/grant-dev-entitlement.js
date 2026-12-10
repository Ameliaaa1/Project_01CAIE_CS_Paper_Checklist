#!/usr/bin/env node
"use strict";

const path = require("node:path");
const { parseArgs } = require("node:util");
const {
  resolveRuntimeEnvironment,
  requiresProductionConfiguration
} = require("../src/server/runtimeEnvironment");

function printUsage() {
  process.stdout.write(
    [
      "Grant or revoke non-production lifetime access for a registered PaperLens account.",
      "",
      "Usage:",
      "  node scripts/grant-dev-entitlement.js --email <email> [--data-dir <dir>] [--revoke]",
      "",
      "Options:",
      "  --email <email>   Registered account email (required)",
      "  --data-dir <dir>  Local DATA_DIR containing users.json when not using DATABASE_URL",
      "  --revoke          Revoke local dev entitlement instead of granting it",
      "  -h, --help        Show this help message"
    ].join("\n") + "\n"
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      email: { type: "string" },
      "data-dir": { type: "string" },
      revoke: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false }
    },
    allowPositionals: false
  });

  if (values.help) {
    printUsage();
    return;
  }

  const runtime = resolveRuntimeEnvironment(process.env);
  if (requiresProductionConfiguration(runtime)) {
    throw new Error("Developer entitlement commands cannot run in production runtime.");
  }

  if (!values.email || !values.email.trim()) {
    throw new Error("--email is required.");
  }

  if (values["data-dir"]) {
    process.env.DATA_DIR = path.resolve(values["data-dir"]);
  }

  const { setDevPurchaseEntitlement } = require("../src/server/purchases");
  const { disconnectPrisma } = require("../src/server/db");

  try {
    const result = await setDevPurchaseEntitlement({
      email: values.email,
      revoke: Boolean(values.revoke)
    });
    process.stdout.write(
      `${JSON.stringify({
        ...result,
        target:
          result.mode === "prisma"
            ? "database"
            : process.env.DATA_DIR
              ? path.resolve(process.env.DATA_DIR, "users.json")
              : path.resolve(process.cwd(), "data", "users.json")
      })}\n`
    );
  } finally {
    await disconnectPrisma();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message || error}\n`);
  process.exitCode = 1;
});

"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const repoRoot = path.resolve(__dirname, "..");
const scriptPath = path.join(repoRoot, "scripts", "grant-dev-entitlement.js");

function runCli(args, envOverrides = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      VERCEL_ENV: "",
      VERCEL_TARGET_ENV: "",
      DATABASE_URL: "",
      ...envOverrides
    },
    encoding: "utf8"
  });
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function postJson(baseUrl, pathname, body, cookie = "") {
  const headers = { "Content-Type": "application/json" };
  if (cookie) {
    headers.Cookie = cookie;
    headers.Origin = baseUrl;
  }
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data, headers: response.headers };
}

test("dev entitlement CLI refuses production runtimes and missing files", () => {
  for (const env of [
    { NODE_ENV: "production" },
    { VERCEL_ENV: "production", VERCEL_TARGET_ENV: "production" }
  ]) {
    const blocked = runCli(["--email", "learner@example.com"], env);
    assert.notEqual(blocked.status, 0);
    assert.match(`${blocked.stderr}${blocked.stdout}`, /forbidden|cannot run in production/i);
  }

  const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), "paperlens-missing-dev-"));
  try {
    const missing = runCli(["--email", "nobody@example.com", "--data-dir", missingDir]);
    assert.notEqual(missing.status, 0);
    assert.match(`${missing.stderr}${missing.stdout}`, /No registered user/i);
    assert.equal(fs.existsSync(path.join(missingDir, "users.json")), false);
  } finally {
    fs.rmSync(missingDir, { recursive: true, force: true });
  }
});

test("granted local dev entitlement persists across server restarts and ignores production env", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "paperlens-dev-entitlement-"));
  const oldDataDir = process.env.DATA_DIR;
  const oldSecret = process.env.SESSION_SECRET;
  const oldNodeEnv = process.env.NODE_ENV;
  const oldBetaMode = process.env.PAPERLENS_PUBLIC_BETA_MODE;
  process.env.DATA_DIR = dataDir;
  process.env.SESSION_SECRET = "dev-entitlement-test-secret";
  process.env.NODE_ENV = "test";
  process.env.PAPERLENS_PUBLIC_BETA_MODE = "false";

  const handleRequest = require("../server");
  const server = http.createServer(handleRequest);
  const port = await listen(server);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const signup = await postJson(baseUrl, "/api/auth/signup", {
      email: "DevTester@example.com",
      firstName: "Dev",
      lastName: "Tester",
      password: "Password123"
    });
    assert.equal(signup.status, 201);
    assert.equal(signup.data.user.purchased, false);
    const cookie = (signup.headers.get("set-cookie") || "").split(";")[0];

    const before = await postJson(baseUrl, "/api/auth/bootstrap", {}, cookie);
    assert.equal(before.status, 200);
    assert.equal(before.data.user.purchased, false);
    assert.equal(before.data.access.purchased, false);
    assert.equal(before.data.access.trialRemaining, 2);

    const granted = runCli(["--email", "devtester@example.com", "--data-dir", dataDir]);
    assert.equal(granted.status, 0, `${granted.stderr}${granted.stdout}`);
    const grantedPayload = JSON.parse(granted.stdout);
    assert.equal(grantedPayload.purchased, true);
    assert.equal(grantedPayload.changed, true);

    const idempotent = runCli(["--email", "devtester@example.com", "--data-dir", dataDir]);
    assert.equal(idempotent.status, 0, `${idempotent.stderr}${idempotent.stdout}`);
    assert.equal(JSON.parse(idempotent.stdout).changed, false);

    // Verify a fresh process reading only disk DATA_DIR sees paid access cleanly.
    const restartProof = execFileSync(
      process.execPath,
      [
        "-e",
        `
          const assert = require("node:assert/strict");
          const http = require("node:http");
          const handleRequest = require("./server");
          (async () => {
            const srv = http.createServer(handleRequest);
            await new Promise((r) => srv.listen(0, "127.0.0.1", r));
            const base = "http://127.0.0.1:" + srv.address().port;
            try {
              const login = await fetch(base + "/api/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: "devtester@example.com", password: "Password123" })
              });
              const loginBody = await login.json();
              assert.equal(login.status, 200);
              assert.equal(loginBody.user.purchased, true);
              const c = (login.headers.get("set-cookie") || "").split(";")[0];
              const boot = await fetch(base + "/api/auth/bootstrap", {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: c, Origin: base },
                body: "{}"
              });
              const bootBody = await boot.json();
              assert.equal(boot.status, 200);
              assert.equal(bootBody.user.purchased, true);
              assert.equal(bootBody.access.purchased, true);
              assert.equal(bootBody.access.canSearch, true);
              assert.equal(bootBody.access.remaining, null);
              const finder = await fetch(base + "/api/question-search", {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: c, Origin: base },
                body: JSON.stringify({ query: "binary", syllabusIds: ["caie-igcse-0478"] })
              });
              const finderBody = await finder.json();
              assert.equal(finder.status, 200);
              assert.equal(finderBody.trialConsumed, false);
              assert.equal(finderBody.access.purchased, true);
            } finally {
              srv.close();
            }
          })().catch((err) => { console.error(err); process.exit(1); });
        `
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          DATA_DIR: dataDir,
          SESSION_SECRET: "dev-entitlement-test-secret",
          NODE_ENV: "test",
          DATABASE_URL: ""
        },
        encoding: "utf8"
      }
    );
    assert.equal(restartProof, "");

    const { getUserPurchaseStatus } = require("../src/server/purchases");
    const prodBlocked = await getUserPurchaseStatus(signup.data.user.id, {
      env: { NODE_ENV: "production" }
    });
    assert.equal(prodBlocked.hasPaidEntitlement, false);

    const revoked = runCli(["--email", "devtester@example.com", "--data-dir", dataDir, "--revoke"]);
    assert.equal(revoked.status, 0, `${revoked.stderr}${revoked.stdout}`);
    assert.equal(JSON.parse(revoked.stdout).purchased, false);
    assert.equal(JSON.parse(revoked.stdout).changed, true);

    const afterRevoke = await postJson(baseUrl, "/api/auth/bootstrap", {}, cookie);
    assert.equal(afterRevoke.status, 200);
    assert.equal(afterRevoke.data.user.purchased, false);
    assert.equal(afterRevoke.data.access.purchased, false);
    assert.equal(afterRevoke.data.access.hasFullAccess, false);
    assert.equal(afterRevoke.data.access.trialRemaining, 2);
  } finally {
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (oldDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = oldDataDir;
    if (oldSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = oldSecret;
    if (oldNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldNodeEnv;
    if (oldBetaMode === undefined) delete process.env.PAPERLENS_PUBLIC_BETA_MODE;
    else process.env.PAPERLENS_PUBLIC_BETA_MODE = oldBetaMode;
  }
});

test("setDevPurchaseEntitlement supports Prisma grant, idempotency, and revoke", async () => {
  const { setDevPurchaseEntitlement } = require("../src/server/purchases");
  const rows = [];
  const client = {
    user: {
      async findFirst({ where }) {
        if (where.email !== "prisma-dev@example.com") return null;
        return {
          id: "prisma-user-1",
          email: where.email,
          purchases: rows.filter((row) => row.status === "PAID")
        };
      }
    },
    purchase: {
      async create({ data }) {
        const record = { id: `purchase-${rows.length + 1}`, ...data };
        rows.push(record);
        return record;
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const row of rows) {
          if (row.userId === where.userId && row.status === where.status) {
            row.status = data.status;
            count += 1;
          }
        }
        return { count };
      }
    }
  };

  const first = await setDevPurchaseEntitlement(
    { email: "prisma-dev@example.com" },
    { client, env: { NODE_ENV: "development" } }
  );
  assert.equal(first.mode, "prisma");
  assert.equal(first.purchased, true);
  assert.equal(first.changed, true);

  const second = await setDevPurchaseEntitlement(
    { email: "prisma-dev@example.com" },
    { client, env: { NODE_ENV: "development" } }
  );
  assert.equal(second.changed, false);

  const revoked = await setDevPurchaseEntitlement(
    { email: "prisma-dev@example.com", revoke: true },
    { client, env: { NODE_ENV: "development" } }
  );
  assert.equal(revoked.purchased, false);
  assert.equal(revoked.changed, true);
});

"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "db-c1-remediation-"));
process.env.SESSION_SECRET = "db-c1-remediation-test-only";
const { memory, writeUsersDb } = require("../src/server/localStore");
const sessions = require("../src/server/sessions");
const purchases = require("../src/server/purchases");
const { hashToken } = require("../src/server/auth");

(async () => {
  assert.equal(sessions.MAX_ACTIVE_SESSIONS_PER_USER, 3);
  assert.equal(sessions.SESSION_OVERFLOW_POLICY, "REVOKE_OLDEST_ACTIVE");
  const userId = crypto.randomUUID();
  writeUsersDb({ users: [{ id: userId, email: `${userId}@example.invalid`, status: "ACTIVE", deletedAt: null, purchases: [], questionSearches: [] }] });
  const req = { headers: { "user-agent": "DB-C1 remediation", "x-forwarded-for": "127.0.0.1" }, socket: {} };
  const tokens = [];
  for (let index = 0; index < 4; index += 1) tokens.push(await sessions.createSession(userId, req, 3600));
  const rows = tokens.map((token) => memory.sessions.find((row) => row.tokenHash === hashToken(token)));
  assert.ok(rows[0].revokedAt, "Oldest active session must be revoked by the fourth login.");
  assert.equal(rows.slice(1).filter((row) => !row.revokedAt).length, 3);
  assert.equal(await sessions.authenticatedUserFromToken(tokens[0]), null);
  assert.equal((await sessions.authenticatedUserFromToken(tokens[3])).id, userId);

  const concurrentTokens = await Promise.all(Array.from({ length: 8 }, () => sessions.createSession(userId, req, 3600)));
  const activeRows = memory.sessions.filter((row) => row.userId === userId && !row.revokedAt && new Date(row.expiresAt) > new Date());
  assert.equal(activeRows.length, 3, "Concurrent login burst must leave exactly three active sessions.");
  assert.ok(concurrentTokens.some((token) => activeRows.some((row) => row.tokenHash === hashToken(token))));

  await assert.rejects(
    purchases.requestCustomerRefund({ userId, purchaseId: "not-used" }),
    (error) => error.status === 403 && error.code === "CUSTOMER_REFUND_NOT_ALLOWED"
  );

  memory.sessions = memory.sessions.filter((row) => row.userId !== userId);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify({ sessionLimit: 3, overflowPolicy: sessions.SESSION_OVERFLOW_POLICY, oldestSessionRevoked: true, concurrentActiveSessionCount: activeRows.length, customerRefundAllowed: false, status: "PASS" })}\n`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

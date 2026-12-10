"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

delete process.env.DATABASE_URL;
process.env.NODE_ENV = "test";
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paperlens-ai-allowance-"));

const { freeAiDailyLimit, getAiCoachQuota, reserveAiCoachCall } = require("../src/server/aiCoachQuota");
const { readUsersDb, writeUsersDb } = require("../src/server/localStore");

after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

const point = new Date("2026-12-10T23:59:59.500Z");
const options = { now: point, env: { PAPERLENS_FREE_AI_DAILY_LIMIT: "2" } };

test("free limits default safely and distinguish logged-out from eligible accounts", async () => {
  assert.equal(freeAiDailyLimit({}), 10);
  for (const limit of ["-4", "1.5", "Infinity", "10000000000000000000", "0x40"]) {
    assert.equal(freeAiDailyLimit({ PAPERLENS_FREE_AI_DAILY_LIMIT: limit }), 10);
  }
  assert.equal(freeAiDailyLimit({ PAPERLENS_FREE_AI_DAILY_LIMIT: "0" }), 0);
  assert.deepEqual(await getAiCoachQuota(null, options), { used: 0, limit: 2, remaining: 0, unlimited: false, resetsAt: "2026-12-11T00:00:00.000Z" });
  await assert.rejects(reserveAiCoachCall(null, options), { status: 401 });
});

test("local reservations are account-isolated, concurrency-safe and persisted until the UTC rollover", async () => {
  writeUsersDb({ users: [{ id: "first" }, { id: "second" }, {
    id: "paid", purchases: [{ id: "granted", status: "PAID", provider: "ACCESS_CODE" }]
  }] });
  const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => reserveAiCoachCall("first", options)));
  const allowed = attempts.filter(result => result.status === "fulfilled");
  assert.deepEqual(allowed.map(result => result.value.aiCoachQuota.remaining), [1, 0]);
  assert(allowed.every(result => result.value.quotaConsumed));
  const denied = attempts.filter(result => result.status === "rejected");
  assert.equal(denied.length, 6);
  for (const { reason } of denied) {
    assert.equal(reason.status, 429);
    assert.equal(reason.code, "AI_COACH_QUOTA_EXHAUSTED");
    assert.deepEqual(reason.aiCoachQuota, { used: 2, limit: 2, remaining: 0, unlimited: false, resetsAt: "2026-12-11T00:00:00.000Z" });
    assert.equal(reason.retryAfter, 1);
  }
  assert.deepEqual(readUsersDb().users[0].aiCoachUsage, { day: "2026-12-10", used: 2 });
  assert.deepEqual(await getAiCoachQuota("first", options), { used: 2, limit: 2, remaining: 0, unlimited: false, resetsAt: "2026-12-11T00:00:00.000Z" });
  assert.equal((await reserveAiCoachCall("second", options)).aiCoachQuota.remaining, 1);
  assert.deepEqual(await reserveAiCoachCall("paid", options), {
    quotaConsumed: false, aiCoachQuota: { used: 0, limit: null, remaining: null, unlimited: true, resetsAt: null }
  });
  assert.equal(readUsersDb().users[2].aiCoachUsage, undefined);
  const next = { ...options, now: new Date("2026-12-11T00:00:00.000Z") };
  assert.deepEqual(await getAiCoachQuota("first", next), { used: 0, limit: 2, remaining: 2,
    unlimited: false, resetsAt: "2026-12-12T00:00:00.000Z" });
  assert.equal((await reserveAiCoachCall("first", next)).aiCoachQuota.remaining, 1);
  assert.deepEqual(readUsersDb().users[0].aiCoachUsage, { day: "2026-12-11", used: 1 });
  await assert.rejects(reserveAiCoachCall("unregistered", options), { status: 401 });
});

test("Prisma reservations use a bound account and date with a conditional single-statement increment", async () => {
  const accounts = new Map();
  const client = {
    purchase: { findMany: async () => [] },
    async $queryRaw(strings, ...args) {
      const sql = strings.join("?");
      const [id, day, limit] = args;
      assert.equal(id, "bound-id");
      assert.equal(day, "2026-12-10");
      assert(sql.includes('"AiCoachDailyUsage"'));
      const row = accounts.get(id);
      if (sql.includes("INSERT")) {
        assert.match(sql, /ON CONFLICT \("userId"\) DO UPDATE/);
        assert.match(sql, /"AiCoachDailyUsage"\."day" < EXCLUDED\."day"/);
        assert.match(sql, /"AiCoachDailyUsage"\."used" < \?/);
        assert.equal(limit, 2);
        if (row?.used >= limit) return [];
        const entry = { used: (row?.used || 0) + 1 };
        accounts.set(id, entry);
        return [entry];
      }
      assert.match(sql, /"userId" = \? AND "day" = CAST\(\? AS date\)/);
      return row ? [row] : [];
    }
  };
  const withPrisma = { ...options, client };
  assert.equal((await reserveAiCoachCall("bound-id", withPrisma)).aiCoachQuota.remaining, 1);
  assert.equal((await reserveAiCoachCall("bound-id", withPrisma)).aiCoachQuota.remaining, 0);
  await assert.rejects(reserveAiCoachCall("bound-id", withPrisma), { status: 429 });
  await assert.rejects(reserveAiCoachCall("bound-id", {
    ...withPrisma, env: { PAPERLENS_FREE_AI_DAILY_LIMIT: "0" }
  }), { status: 429 });
});

"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

delete process.env.DATABASE_URL;
process.env.NODE_ENV = "test";
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paperlens-ai-allowance-"));

const { freeAiDailyLimit, getAiCoachQuota, reserveAiCoachCall, settleAiCoachCall } = require("../src/server/aiCoachQuota");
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
  const paid = await reserveAiCoachCall("paid", options);
  assert.deepEqual(paid, {
    quotaConsumed: false, aiCoachQuota: { used: 0, limit: null, remaining: null, unlimited: true, resetsAt: null }
  });
  assert.deepEqual(await settleAiCoachCall(paid, { delivered: false }), paid);
  assert.equal(readUsersDb().users[2].aiCoachUsage, undefined);
  const next = { ...options, now: new Date("2026-12-11T00:00:00.000Z") };
  assert.deepEqual(await getAiCoachQuota("first", next), { used: 0, limit: 2, remaining: 2,
    unlimited: false, resetsAt: "2026-12-12T00:00:00.000Z" });
  assert.equal((await reserveAiCoachCall("first", next)).aiCoachQuota.remaining, 1);
  const expired = await settleAiCoachCall(allowed[0].value, { delivered: false, now: next.now });
  assert.deepEqual(expired.aiCoachQuota, await getAiCoachQuota("first", next));
  await assert.rejects(reserveAiCoachCall("first", options), { status: 429 });
  assert.deepEqual(readUsersDb().users[0].aiCoachUsage, { day: "2026-12-11", used: 1 });
  await assert.rejects(reserveAiCoachCall("unregistered", options), { status: 401 });
});

test("the same failed reservation returns only one slot, even if callbacks overlap or a retry has started", async () => {
  writeUsersDb({ users: [{ id: "one" }, { id: "two" }] });
  const failed = await reserveAiCoachCall("one", options);
  const success = await reserveAiCoachCall("one", options);
  await reserveAiCoachCall("two", options);
  assert.throws(() => settleAiCoachCall({ ...failed }, { delivered: false }), /Unknown AI Coach reservation/);
  const results = await Promise.all(Array.from({ length: 5 }, () => settleAiCoachCall(failed, { delivered: false })));
  assert(results.every(result => result.quotaRefunded && result.quotaConsumed === false && result.aiCoachQuota.used === 1));
  const delivered = await settleAiCoachCall(success, { delivered: true });
  assert.equal(delivered.quotaConsumed, true);
  assert.equal(delivered.aiCoachQuota.used, 1, "success reports the balance after the other request's refund");
  await reserveAiCoachCall("one", options);
  await settleAiCoachCall(failed, { delivered: false });
  await settleAiCoachCall(success, { delivered: false });
  await assert.rejects(reserveAiCoachCall("one", options), { status: 429 });
  assert.equal((await getAiCoachQuota("two", options)).used, 1);
});

test("Prisma reservations use a bound account and date with a conditional single-statement increment", async () => {
  const accounts = new Map();
  let refunds = 0;
  const client = {
    purchase: { findMany: async () => [] },
    async $queryRaw(strings, ...args) {
      const sql = strings.join("?");
      const [id, day, limit] = args;
      assert.equal(id, "bound-id");
      assert(["2026-12-10", "2026-12-11"].includes(day));
      assert(sql.includes('"AiCoachDailyUsage"'));
      const row = accounts.get(id);
      if (sql.includes("INSERT")) {
        assert.match(sql, /ON CONFLICT \("userId"\) DO UPDATE/);
        assert.match(sql, /"AiCoachDailyUsage"\."day" < EXCLUDED\."day"/);
        assert.match(sql, /"AiCoachDailyUsage"\."used" < \?/);
        assert.equal(limit, 2);
        if (row?.day > day || (row?.day === day && row.used >= limit)) return [];
        const entry = { day, used: row?.day === day ? row.used + 1 : 1 };
        accounts.set(id, entry);
        return [entry];
      }
      assert.match(sql, /"userId" = \? AND "day" = CAST\(\? AS date\)/);
      if (sql.trim().startsWith("UPDATE")) {
        refunds++;
        assert.match(sql, /SET "used" = "used" - 1/);
        assert.match(sql, /AND "used" > 0\s+RETURNING "used"/);
        if (row?.day !== day || !row.used) return [];
        row.used -= 1;
      }
      return row?.day === day ? [row] : [];
    }
  };
  const withPrisma = { ...options, client };
  const failed = await reserveAiCoachCall("bound-id", withPrisma);
  const late = await reserveAiCoachCall("bound-id", withPrisma);
  assert.equal(failed.aiCoachQuota.remaining, 1);
  assert.equal(late.aiCoachQuota.remaining, 0);
  await assert.rejects(reserveAiCoachCall("bound-id", withPrisma), { status: 429 });
  await assert.rejects(reserveAiCoachCall("bound-id", {
    ...withPrisma, env: { PAPERLENS_FREE_AI_DAILY_LIMIT: "0" }
  }), { status: 429 });
  const refunded = await Promise.all([1, 2, 3].map(() => settleAiCoachCall(failed, { delivered: false })));
  assert.equal(refunds, 1);
  assert(refunded.every(result => result.quotaRefunded && result.aiCoachQuota.used === 1));
  assert.equal((await reserveAiCoachCall("bound-id", withPrisma)).aiCoachQuota.remaining, 0);
  const next = { ...withPrisma, now: new Date("2026-12-11T00:00:00Z") };
  await reserveAiCoachCall("bound-id", next);
  const expired = await settleAiCoachCall(late, { delivered: false, now: next.now });
  assert.equal(expired.aiCoachQuota.used, 1);
  assert.deepEqual(expired.aiCoachQuota, await getAiCoachQuota("bound-id", next));
  assert.equal(refunds, 2);
});

test("ambiguous writes are logged once without retrying, claiming a refund or inventing a balance", async t => {
  const log = t.mock.method(console, "error", () => {});
  let updates = 0;
  const client = {
    purchase: { findMany: async () => [] },
    async $queryRaw(strings) {
      if (strings[0].includes("INSERT")) return [{ used: 1 }];
      if (strings[0].includes("UPDATE")) updates++;
      throw new Error("Storage unavailable");
    }
  };
  const failed = await reserveAiCoachCall("bound-id", { ...options, client });
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(await settleAiCoachCall(failed, { delivered: false }), { quotaConsumed: true });
  }
  const success = await reserveAiCoachCall("bound-id", { ...options, client });
  assert.deepEqual(await settleAiCoachCall(success, { delivered: true }), { quotaConsumed: true });
  assert.equal(updates, 1);
  assert.equal(log.mock.callCount(), 1);
  assert.match(log.mock.calls[0].arguments[0], /quota refund/i);
});

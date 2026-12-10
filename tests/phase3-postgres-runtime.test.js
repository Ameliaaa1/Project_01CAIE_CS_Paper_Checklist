"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const { test } = require("node:test");
const { requireEphemeralDatabaseTarget } = require("./helpers/ephemeral-database-target");

requireEphemeralDatabaseTarget();
process.env.NODE_ENV = "test";
process.env.SESSION_SECRET = "paperlens-phase3-ephemeral-database-test-only";
process.env.BILLING_PROVIDER_ENABLED = "false";
process.env.PAPERLENS_PUBLIC_BETA_MODE = "false";

const handleRequest = require("../server");
const { disconnectPrisma, getPrisma } = require("../src/server/db");
const { createSyntheticPurchase } = require("../src/server/purchases");
const { getAiCoachQuota, reserveAiCoachCall } = require("../src/server/aiCoachQuota");
const { recordQuestionSearchWithQuota, TRIAL_SEARCH_SOURCE, PAID_SEARCH_SOURCE } = require("../src/server/questionSearches");

function cookie(response) {
  return (response.headers.get("set-cookie") || "").split(";")[0];
}

test("PostgreSQL serializes concurrent logins and trial searches and enforces paid and soft-deleted account state", async () => {
  const db = getPrisma();
  assert.ok(db, "A real ephemeral PostgreSQL connection is required");
  const server = http.createServer(handleRequest);
  const email = `phase3-${randomUUID()}@example.invalid`;
  const password = "Ephemeral-Only-456";
  let userId;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    async function post(path, body, session) {
      const headers = { "Content-Type": "application/json", Origin: origin };
      if (session) headers.Cookie = session;
      const response = await fetch(origin + path, {
        method: "POST", headers, body: JSON.stringify(body)
      });
      return { response, body: await response.json() };
    }

    const health = await fetch(origin + "/api/health");
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const signup = await post("/api/auth/signup", {
      email, password, firstName: "Phase Three", lastName: "Rehearsal"
    });
    assert.equal(signup.response.status, 201);
    userId = signup.body.user.id;
    const firstCookie = cookie(signup.response);
    assert.match(firstCookie, /^paperlens_session=/);

    const logins = await Promise.all(Array.from({ length: 6 }, () =>
      post("/api/auth/login", { email, password })
    ));
    const loginCookies = logins.map(({ response }) => {
      assert.equal(response.status, 200);
      const token = cookie(response);
      assert.match(token, /^paperlens_session=/);
      return token;
    });
    const active = await db.session.count({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } }
    });
    assert.equal(active, 3);
    assert.equal((await post("/api/auth/session", {}, firstCookie)).response.status, 401);
    const candidates = await Promise.all(loginCookies.map(async (session) =>
      [session, (await post("/api/auth/session", {}, session)).response.status]
    ));
    const liveCookies = candidates.filter(([, status]) => status === 200).map(([session]) => session);
    assert.equal(liveCookies.length, 3);
    const [session, secondSession] = liveCookies;

    const syllabusIds = ["caie-igcse-0478"];
    const queries = ["binary", "database", "network", "algorithm"];
    const searches = await Promise.all(queries.map((query) =>
      post("/api/question-search", { query, syllabusIds }, session)
    ));
    assert.deepEqual(searches.map(({ response }) => response.status).sort(), [200, 200, 402, 402]);
    assert.equal(searches.filter(({ body }) => body.trialConsumed === true).length, 2);
    assert.equal(await db.questionSearch.count({ where: { userId, source: TRIAL_SEARCH_SOURCE } }), 2);

    const allowance = { env: { PAPERLENS_FREE_AI_DAILY_LIMIT: "2" }, now: new Date("2026-12-10T12:00:00Z") };
    const quotaAttempts = await Promise.allSettled(Array.from({ length: 5 },
      () => reserveAiCoachCall(userId, allowance)));
    assert.equal(quotaAttempts.filter(row => row.status === "fulfilled").length, 2);
    const declined = quotaAttempts.filter(row => row.status === "rejected");
    assert.equal(declined.length, 3);
    assert(declined.every(row => row.reason.code === "AI_COACH_QUOTA_EXHAUSTED"));
    assert.deepEqual(await getAiCoachQuota(userId, allowance), { used: 2, limit: 2, remaining: 0, unlimited: false, resetsAt: "2026-12-11T00:00:00.000Z" });

    await createSyntheticPurchase({ id: `phase3-${randomUUID()}`, userId });
    const access = await post("/api/question-finder/access", {}, session);
    assert.equal(access.body.hasPaidEntitlement, true);
    const paidQuery = queries[searches.findIndex(({ response }) => response.status === 402)];
    const paid = await post("/api/question-search", { query: paidQuery, syllabusIds }, session);
    assert.equal(paid.response.status, 200);
    assert.equal(paid.body.trialConsumed, false);
    assert.equal(await db.questionSearch.count({ where: { userId, source: PAID_SEARCH_SOURCE } }), 1);

    assert.equal((await post("/api/auth/logout", {}, session)).response.status, 200);
    assert.equal((await post("/api/auth/session", {}, session)).response.status, 401);
    assert.equal((await post("/api/auth/session", {}, secondSession)).response.status, 200);
    await db.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
    assert.equal((await post("/api/auth/session", {}, secondSession)).response.status, 401);
    const deletedLogin = await post("/api/auth/login", { email, password });
    assert.equal(deletedLogin.response.status, 404);
    assert.equal(cookie(deletedLogin.response), "");
    await assert.rejects(recordQuestionSearchWithQuota({
      userId, key: "soft-deleted", query: "binary", syllabusIds, questionIds: [],
      resultCount: 0, trialLimit: 2
    }), (error) => error.code === "SEARCH_USER_NOT_FOUND");
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    try {
      if (userId) {
        await db.questionSearch.deleteMany({ where: { userId } });
        await db.purchase.deleteMany({ where: { userId } });
        await db.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      await disconnectPrisma();
    }
  }
});

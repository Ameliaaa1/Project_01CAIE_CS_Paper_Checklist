"use strict";

const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

for (const key of ["DATABASE_URL", "PUBLIC_BASE_URL", "PAPERLENS_PUBLIC_BETA_MODE", "PAPERLENS_ACCESS_CODES",
  "PAPERLENS_FREE_AI_DAILY_LIMIT", "OPENAI_API_KEY", "KV_REST_API_URL", "UPSTASH_REDIS_REST_URL",
  "PAPERLENS_UI_CANDIDATE_DIR", "PAPERLENS_PHASE_B_OVERLAY", "PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256"]) delete process.env[key];
process.env.NODE_ENV = "test";
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paperlens-beta-http-"));
process.env.SESSION_SECRET = "public-beta-local-tests";
const questionId = "0478-S26-QP-12-Q7-A";
const rootId = questionId.slice(0, -2);
const identity = {
  questionId: rootId, syllabusId: "caie-igcse-0478", syllabusCode: "0478",
  year: 2026, session: "MJ", component: "12", questionReference: "7"
};
const prompt = "Describe a storage device.";
const sourceReferences = {
  questionPaper: { url: "/textbook_syllabus/pastpaper/test_beta_qp.pdf", pages: [3] },
  markScheme: { url: "/textbook_syllabus/pastpaper/test_beta_ms.pdf", pages: [6] }
};
const synthetic = {
  identity, metadata: {}, sourceReferences,
  content: { questionText: prompt, subQuestionStructure: [
    { kind: "QUESTION", questionId: rootId, physicalPages: [3], prompt, semanticNodes: [],
      renderedFlow: { question: [{ type: "text", text: prompt }] } },
    { kind: "LEAF", questionId, physicalPages: [3], prompt, marks: 1,
      markScheme: { entries: [{ sourcePages: [6] }] } }
  ] }
};
const indexLoader = require("../src/retrieval/productionRagIndex");
const originalLoader = indexLoader.loadProductionRagIndex;
process.env.PAPERLENS_RAG_INDEX_DIR = process.env.DATA_DIR;
indexLoader.loadProductionRagIndex = async () => ({
  getQuestion: id => [rootId, questionId].includes(id) ? { record: synthetic, scopeId: id } : null,
  searchDiscovery: () => ({
    matches: [{ summary: { identity, questionText: prompt, sourceReferences, assessmentStatus: "ASSESSABLE" }, score: 1 }],
    recommendations: [], truncated: false
  })
});
const handleRequest = require("../server");
indexLoader.loadProductionRagIndex = originalLoader;
const { redeemAccessCode } = require("../src/server/purchases");

after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

test("the default public beta unlocks practice for accounts while preserving guest, origin and activation boundaries", async () => {
  const server = http.createServer(handleRequest);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    async function request(route, body, { cookie, origin = base, method = "POST" } = {}) {
      const response = await fetch(base + route, {
        method, redirect: "manual", headers: {
          "Content-Type": "application/json", ...(cookie && { Cookie: cookie }), ...(origin && { Origin: origin })
        },
        ...(method === "POST" && { body: JSON.stringify(body) })
      });
      return { response, data: await response.json().catch(() => null) };
    }
    const guest = await request("/api/auth/bootstrap", {});
    assert.equal(guest.response.status, 200);
    assert.equal(guest.data.user, null);
    const reset = guest.data.access.aiCoachQuota.resetsAt;
    assert.match(reset, /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
    assert.deepEqual(guest.data.access.aiCoachQuota, { used: 0, limit: 10, remaining: 0, unlimited: false, resetsAt: reset });
    assert.equal(guest.data.access.betaMode, true);
    assert.equal(guest.data.access.hasFullAccess, false);
    assert.equal((await request("/api/question-viewer", { questionId })).response.status, 401);
    assert.equal((await request("/api/access/redeem", { code: "" })).response.status, 401);

    const signup = await request("/api/auth/signup", {
      email: "beta-learner@example.invalid", firstName: "Beta", lastName: "Learner",
      password: "Local-password-49"
    });
    assert.equal(signup.response.status, 201);
    const cookie = signup.response.headers.get("set-cookie").split(";")[0];
    const auth = { cookie };
    const before = await request("/api/auth/bootstrap", {}, auth);
    assert.equal(before.data.access.betaMode, true);
    assert.equal(before.data.access.hasFullAccess, true);
    assert.equal(before.data.access.hasPaidEntitlement, false);
    assert.deepEqual(before.data.user.aiCoachQuota, { used: 0, limit: 10, remaining: 10, unlimited: false, resetsAt: reset });
    assert.match(before.response.headers.get("cache-control"), /no-store/);
    const session = await request("/api/auth/session", {}, auth);
    assert.equal(session.data.user.id, before.data.user.id);
    assert.deepEqual(session.data.access.aiCoachQuota, before.data.access.aiCoachQuota);

    for (const query of ["database", "lossless compression", "binary search"]) {
      const result = await request("/api/question-search", {
        query, syllabusIds: ["caie-igcse-0478", "caie-as-a-level-9618"]
      }, auth);
      assert.equal(result.response.status, 200);
      assert(result.data.matches.length > 0);
      assert.equal(result.data.trialConsumed, false);
      assert.equal(result.data.access.trialUsed, 0);
      assert.equal(result.data.access.remaining, null);
    }
    const viewer = await request("/api/question-viewer", { questionId }, auth);
    assert.equal(viewer.response.status, 200);
    assert.equal(viewer.data.question.selectedScopeId, questionId);
    const source = await request("/api/question-preview?type=ms&id=" + questionId, null, { ...auth, method: "GET" });
    assert.equal(source.response.status, 302);
    assert.match(source.response.headers.get("location"), /\.pdf#page=/);

    assert.equal((await request("/api/access/redeem", { code: "absent" }, { ...auth, origin: null })).response.status, 403);
    assert.equal((await request("/api/access/redeem", { code: "absent" }, { ...auth, origin: "https://wrong.example" })).response.status, 403);
    const disabled = await request("/api/access/redeem", { code: "absent" }, auth);
    assert.equal(disabled.response.status, 503);
    assert.equal(disabled.data.code, "ACCESS_CODES_UNAVAILABLE");
    const code = randomBytes(18).toString("hex");
    process.env.PAPERLENS_ACCESS_CODES = code;
    const invalid = await request("/api/access/redeem", { code: "invalid" }, auth);
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.data.code, "INVALID_ACCESS_CODE");
    const redemptions = await Promise.all([request("/api/access/redeem", { code }, auth),
      request("/api/access/redeem", { code }, auth)]);
    assert.deepEqual(redemptions.map(result => result.data.alreadyUnlocked).sort(), [false, true]);
    for (const redeemed of redemptions) {
      assert.equal(redeemed.response.status, 200);
      assert.equal(redeemed.data.user.hasPaidEntitlement, true);
      assert.deepEqual(redeemed.data.access.aiCoachQuota, { used: 0, limit: null, remaining: null, unlimited: true, resetsAt: null });
      assert(!JSON.stringify(redeemed.data).includes(code));
    }
    const stored = fs.readFileSync(path.join(process.env.DATA_DIR, "users.json"), "utf8");
    assert(!stored.includes(code));
    const [storedUser] = JSON.parse(stored).users;
    assert.equal(storedUser.purchases.length, 1);
    const [purchase] = storedUser.purchases;
    assert.deepEqual({ provider: purchase.provider, status: purchase.status, amount: purchase.amount },
      { provider: "ACCESS_CODE", status: "PAID", amount: 0 });
    assert(!storedUser.questionFinderSearches?.length);
    assert.equal((await request("/api/access/redeem", { code }, auth)).data.alreadyUnlocked, true);
    assert.equal((await request("/api/access/redeem", { code }, auth)).response.status, 429);
  } finally {
    delete process.env.PAPERLENS_ACCESS_CODES;
    server.close();
  }
});

test("the provider-neutral Prisma path handles a concurrent write via its deterministic purchase ID", async () => {
  const code = randomBytes(18).toString("hex");
  const data = new Map();
  const options = {
    env: { PAPERLENS_ACCESS_CODES: code }, client: { purchase: {
      findMany: async () => [],
      async create({ data: purchase }) {
        if (data.has(purchase.id)) throw Object.assign(new Error("duplicate"), { code: "P2002" });
        data.set(purchase.id, purchase);
        return purchase;
      },
      findUnique: async ({ where }) => data.get(where.id)
    } }
  };
  const results = await Promise.all([redeemAccessCode("same-account", code, options),
    redeemAccessCode("same-account", code, options)]);
  assert.deepEqual(results.map(value => value.alreadyUnlocked).sort(), [false, true]);
  assert.equal(data.size, 1);
  assert.deepEqual([...data.values()].map(purchase => [purchase.userId, purchase.provider,
    purchase.status, purchase.amount]), [["same-account", "ACCESS_CODE", "PAID", 0]]);
});

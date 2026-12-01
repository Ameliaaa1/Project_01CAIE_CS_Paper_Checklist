"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const contractPath = process.env.DB_C2_RETENTION_CONTRACT_PATH
  || path.join(root, "artifacts/db-c2-retention-completeness-final-closure/retention/db-c2-final-data-retention-contract.json");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

test("entitlement is account-bound and derived from paid purchases", async () => {
  const schema = read("prisma/schema.prisma");
  const purchasesSource = read("src/server/purchases.js");
  const usersSource = read("src/server/users.js");
  const searchesSource = read("src/server/questionSearches.js");

  assert.doesNotMatch(schema, /model\s+Entitlement\s*\{/);
  assert.match(schema, /user\s+User\s+@relation\(fields:\s*\[userId\],\s*references:\s*\[id\],\s*onDelete:\s*Restrict\)/);
  assert.match(purchasesSource, /where:\s*\{\s*userId:\s*id,\s*status:\s*"PAID"\s*\}/);
  assert.match(usersSource, /where:\s*\{\s*id:\s*String\(id\s*\|\|\s*""\),\s*deletedAt:\s*null\s*\}/);
  assert.match(searchesSource, /WHERE "id" = \$1 AND "deletedAt" IS NULL FOR UPDATE/);

  const modulePath = require.resolve("../src/server/purchases");
  const dbPath = require.resolve("../src/server/db");
  const originalDb = require.cache[dbPath];
  const paidOwners = new Set(["old-account-id"]);
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      getPrisma: () => ({
        purchase: {
          findMany: async ({ where }) => paidOwners.has(where.userId) && where.status === "PAID"
            ? [{ id: "purchase-old", provider: "TEST", purchasedAt: new Date("2026-01-01T00:00:00Z"), createdAt: new Date("2026-01-01T00:00:00Z") }]
            : []
        }
      })
    }
  };
  delete require.cache[modulePath];
  const { getUserPurchaseStatus } = require(modulePath);
  assert.equal((await getUserPurchaseStatus("old-account-id")).hasPaidEntitlement, true);
  assert.equal((await getUserPurchaseStatus("new-account-id")).hasPaidEntitlement, false);
  delete require.cache[modulePath];
  if (originalDb) require.cache[dbPath] = originalDb;
  else delete require.cache[dbPath];
});

test("retention contract explicitly closes entitlement and de-identification boundaries", () => {
  const contract = JSON.parse(fs.readFileSync(contractPath, "utf8"));
  const entitlement = contract.policies.entitlement;
  assert.equal(entitlement.lifecycle, "ACCOUNT_LIFECYCLE");
  assert.equal(entitlement.newAccountInheritanceAllowed, false);
  assert.equal(entitlement.restorationAfterAccountDeletionAllowed, false);
  assert.equal(entitlement.accessContinuationAfterAccountDeletion, false);

  const search = contract.policies.anonymousSearchAnalytics;
  assert.equal(search.retention, "LONG_TERM_AFTER_DEIDENTIFICATION");
  assert.equal(search.userIdAllowed, false);
  assert.equal(search.emailAllowed, false);
  assert.equal(search.directUserIdentifierAllowed, false);
  assert.equal(search.reidentifiableCombinationAllowed, false);

  const ai = contract.policies.aiEvaluationData;
  assert.equal(ai.retention, "LONG_TERM_AFTER_DEIDENTIFICATION");
  assert.equal(ai.userIdAllowed, false);
  assert.equal(ai.emailAllowed, false);
  assert.equal(ai.directUserIdentifierAllowed, false);
  assert.equal(ai.relinkableUserInformationAllowed, false);
  assert.equal(ai.fullPersonalConversationAllowed, false);
});

test("current schema has no anonymous analytics or AI evaluation persistence model", () => {
  const schema = read("prisma/schema.prisma");
  assert.doesNotMatch(schema, /model\s+(?:AnonymousSearchAnalytics|SearchAnalytics|AiEvaluationData|AIConversation|AiConversation)\s*\{/);
  assert.match(schema, /model\s+QuestionSearch\s*\{/);
  assert.match(schema, /userId\s+String\?/);
});

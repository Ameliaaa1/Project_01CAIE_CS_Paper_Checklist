"use strict";

const assert = require("node:assert/strict");
const {
  isTransactionConflict,
  withTransactionRetry
} = require("../src/server/questionSearches");
const { createSyntheticPurchase } = require("../src/server/purchases");

(async () => {
  let attempts = 0;
  const retryEvents = [];
  const recovered = await withTransactionRetry(async () => {
    attempts += 1;
    if (attempts < 3) {
      const error = new Error("Transaction not found. Transaction ID refers to an old closed transaction.");
      error.code = "P2028";
      throw error;
    }
    return "PASS";
  }, 4, {
    baseDelayMs: 0,
    sleep: async () => {},
    onRetry: (event) => retryEvents.push(event)
  });
  assert.equal(recovered, "PASS");
  assert.equal(attempts, 3);
  assert.deepEqual(retryEvents.map((event) => event.errorCode), ["P2028", "P2028"]);
  assert.equal(isTransactionConflict({ code: "P2028", message: "Unrelated transaction API programming error" }), false);
  assert.equal(isTransactionConflict({ code: "P1001", message: "Can't reach database" }), true);

  const purchase = {
    id: "db-c1-idempotent-purchase",
    userId: "db-c1-owner",
    provider: "TEST",
    status: "PAID"
  };
  let lookupCount = 0;
  const client = {
    purchase: {
      async findUnique() {
        lookupCount += 1;
        return lookupCount === 1 ? null : purchase;
      },
      async create() {
        const error = new Error("Unique constraint");
        error.code = "P2002";
        throw error;
      }
    }
  };
  const result = await createSyntheticPurchase(
    { id: purchase.id, userId: purchase.userId, amount: 100, currency: "cny" },
    { client, env: { NODE_ENV: "test" } }
  );
  assert.equal(result.createdNew, false);
  assert.equal(result.idempotentRecovery, true);
  assert.equal(result.purchase.id, purchase.id);

  process.stdout.write(`${JSON.stringify({ p2028Retry: "PASS", p1001Classification: "PASS", purchaseP2002Recovery: "PASS", status: "PASS" })}\n`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

"use strict";

const crypto = require("node:crypto");
const { getPrisma } = require("./db");
const { memory, readUsersDbIfExists, writeUsersDb } = require("./localStore");
const { normaliseEmail, isValidEmail } = require("./auth");
const {
  resolveRuntimeEnvironment,
  requiresProductionConfiguration
} = require("./runtimeEnvironment");

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function formatPurchaseEntitlement(userId, paidPurchases) {
  const ordered = [...paidPurchases].sort((left, right) =>
    String(right.purchasedAt || right.createdAt || "").localeCompare(
      String(left.purchasedAt || left.createdAt || "")
    )
  );
  return {
    userId,
    hasPaidEntitlement: ordered.length > 0,
    paidPurchaseCount: ordered.length,
    entitlementPurchaseId: ordered[0]?.id || null,
    entitlementProvider: ordered[0]?.provider || null
  };
}

function localStoredPurchasesForUser(userId, options = {}) {
  const runtime = resolveRuntimeEnvironment(options.env || process.env);
  if (requiresProductionConfiguration(runtime)) return [];
  const db = readUsersDbIfExists();
  const user = db?.users?.find((candidate) => candidate.id === userId);
  if (!Array.isArray(user?.purchases)) return [];
  return user.purchases.filter((purchase) => purchase && purchase.status === "PAID");
}

async function getUserPurchaseStatus(userId, options = {}) {
  const id = String(userId || "").trim();
  if (!id) throw httpError("Purchase entitlement requires a user.", 400);
  const prisma = options.client || getPrisma();
  if (prisma) {
    const paidPurchases = await prisma.purchase.findMany({
      where: { userId: id, status: "PAID" },
      select: { id: true, provider: true, purchasedAt: true, createdAt: true },
      orderBy: [{ purchasedAt: "desc" }, { createdAt: "desc" }]
    });
    return formatPurchaseEntitlement(id, paidPurchases);
  }

  const paidInMemory = memory.purchases.filter(
    (purchase) => purchase.userId === id && purchase.status === "PAID"
  );
  const paidInLocalStore = localStoredPurchasesForUser(id, options);
  return formatPurchaseEntitlement(id, [...paidInMemory, ...paidInLocalStore]);
}

async function hasPaidEntitlement(userId, options = {}) {
  return (await getUserPurchaseStatus(userId, options)).hasPaidEntitlement;
}

function accessCodeDigest(code) {
  return crypto.createHash("sha256").update(code).digest();
}

function accessCodeError(message, status, code) {
  const error = httpError(message, status);
  error.code = code;
  return error;
}

async function redeemAccessCode(userId, value, options = {}) {
  const owner = String(userId || "").trim();
  if (!owner) throw httpError("Log in before redeeming an access code.", 401);
  const env = options.env || process.env;
  const codes = String(env.PAPERLENS_ACCESS_CODES || "").split(",")
    .map(code => code.trim()).filter(code => code.length > 0 && code.length <= 128);
  if (!codes.length) throw accessCodeError(
    "Access code redemption is unavailable. Contact the creator for access.",
    503,
    "ACCESS_CODES_UNAVAILABLE"
  );
  const input = typeof value === "string" ? value.trim() : "";
  if (!input || input.length > 128) throw accessCodeError("Enter a valid access code.", 400, "INVALID_ACCESS_CODE");
  const digest = accessCodeDigest(input);
  const valid = codes.map(code => crypto.timingSafeEqual(accessCodeDigest(code), digest)).includes(true);
  if (!valid) throw accessCodeError("This access code is not valid.", 400, "INVALID_ACCESS_CODE");

  const prisma = options.client || getPrisma();
  if (await hasPaidEntitlement(owner, { client: prisma, env })) return { alreadyUnlocked: true };
  const now = new Date();
  const purchase = {
    id: "access-code-" + accessCodeDigest(owner).toString("hex"),
    userId: owner,
    provider: "ACCESS_CODE",
    status: "PAID",
    amount: 0,
    currency: "usd",
    purchasedAt: now
  };
  function existingActivation(existing) {
    if (existing?.userId !== owner || existing.provider !== "ACCESS_CODE" || existing.status !== "PAID") {
      throw accessCodeError("This account's activation is unavailable. Contact the creator.",
        403, "ACCESS_ACTIVATION_UNAVAILABLE");
    }
    return { alreadyUnlocked: true };
  }
  if (prisma) {
    try {
      await prisma.purchase.create({ data: purchase });
    } catch (error) {
      if (error?.code !== "P2002") throw error;
      return existingActivation(await prisma.purchase.findUnique({ where: { id: purchase.id } }));
    }
  } else {
    const file = readUsersDbIfExists();
    const account = file?.users.find(candidate => candidate.id === owner);
    if (!account) throw httpError("Log in before redeeming an access code.", 401);
    const purchases = Array.isArray(account.purchases) ? account.purchases : [];
    const existing = purchases.find(item => item?.id === purchase.id);
    if (existing) return existingActivation(existing);
    const timestamp = now.toISOString();
    account.purchases = [...purchases, { ...purchase, purchasedAt: timestamp, createdAt: timestamp, updatedAt: timestamp }];
    account.updatedAt = timestamp;
    writeUsersDb(file);
  }
  return { alreadyUnlocked: false };
}

async function requestCustomerRefund() {
  const error = httpError("Customer-initiated refunds are not available.", 403);
  error.code = "CUSTOMER_REFUND_NOT_ALLOWED";
  throw error;
}

async function createSyntheticPurchase(
  { id, userId, amount = 0, currency = "usd" },
  options = {}
) {
  const runtime = resolveRuntimeEnvironment(options.env || process.env);
  if (requiresProductionConfiguration(runtime)) {
    throw httpError("Synthetic purchases are forbidden in production runtime.", 403);
  }
  const purchaseId = String(id || "").trim();
  const ownerId = String(userId || "").trim();
  if (!purchaseId || !ownerId) {
    throw httpError("Synthetic purchase requires an id and owner.", 400);
  }
  const prisma = options.client || getPrisma();
  if (prisma) {
    const existing = await prisma.purchase.findUnique({ where: { id: purchaseId } });
    if (existing) {
      if (existing.userId !== ownerId) {
        throw httpError("Synthetic purchase does not belong to this account.", 403);
      }
      return { purchase: existing, createdNew: false };
    }
    try {
      const purchase = await prisma.purchase.create({
        data: {
          id: purchaseId,
          userId: ownerId,
          provider: "TEST",
          status: "PAID",
          amount,
          currency,
          purchasedAt: new Date()
        }
      });
      return { purchase, createdNew: true };
    } catch (error) {
      if (error?.code !== "P2002") throw error;
      const recovered = await prisma.purchase.findUnique({ where: { id: purchaseId } });
      if (!recovered) throw error;
      if (recovered.userId !== ownerId) {
        throw httpError("Synthetic purchase does not belong to this account.", 403);
      }
      return { purchase: recovered, createdNew: false, idempotentRecovery: true };
    }
  }

  const existing = memory.purchases.find((purchase) => purchase.id === purchaseId);
  if (existing) {
    if (existing.userId !== ownerId) {
      throw httpError("Synthetic purchase does not belong to this account.", 403);
    }
    return { purchase: existing, createdNew: false };
  }
  const purchase = {
    id: purchaseId,
    userId: ownerId,
    provider: "TEST",
    status: "PAID",
    amount,
    currency,
    purchasedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  memory.purchases.push(purchase);
  return { purchase, createdNew: true };
}

/**
 * Grant or revoke local non-production paid entitlement for a registered email.
 */
async function setDevPurchaseEntitlement(
  { email, revoke = false },
  options = {}
) {
  const runtime = resolveRuntimeEnvironment(options.env || process.env);
  if (requiresProductionConfiguration(runtime)) {
    throw httpError("Developer entitlements are forbidden in production runtime.", 403);
  }
  const normalizedEmail = normaliseEmail(email);
  if (!isValidEmail(normalizedEmail)) {
    throw httpError("Enter a valid email address.", 400);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const prisma = options.client || getPrisma();
  if (prisma) {
    const user = await prisma.user.findFirst({
      where: { email: normalizedEmail, deletedAt: null },
      include: { purchases: { where: { status: "PAID" } } }
    });
    if (!user) throw httpError(`No registered user found for ${normalizedEmail}.`, 404);
    if (revoke) {
      const updated = await prisma.purchase.updateMany({
        where: { userId: user.id, status: "PAID" },
        data: { status: "CANCELED" }
      });
      return {
        ok: true,
        mode: "prisma",
        email: normalizedEmail,
        userId: user.id,
        purchased: false,
        changed: updated.count > 0
      };
    }
    if (user.purchases.length > 0) {
      return {
        ok: true,
        mode: "prisma",
        email: normalizedEmail,
        userId: user.id,
        purchased: true,
        changed: false,
        purchaseId: user.purchases[0].id
      };
    }
    const created = await prisma.purchase.create({
      data: {
        userId: user.id,
        provider: "DEV_LOCAL",
        status: "PAID",
        amount: 0,
        currency: "usd",
        purchasedAt: now
      }
    });
    return {
      ok: true,
      mode: "prisma",
      email: normalizedEmail,
      userId: user.id,
      purchased: true,
      changed: true,
      purchaseId: created.id
    };
  }

  const db = readUsersDbIfExists();
  const user = db?.users?.find((candidate) => candidate.email === normalizedEmail);
  if (!user) {
    throw httpError(`No registered user found for ${normalizedEmail}.`, 404);
  }

  const purchases = Array.isArray(user.purchases) ? user.purchases : [];
  user.purchases = purchases;
  let changed = false;

  if (revoke) {
    for (const purchase of purchases) {
      if (purchase?.status === "PAID") {
        purchase.status = "CANCELED";
        purchase.updatedAt = nowIso;
        changed = true;
      }
    }
    for (const purchase of memory.purchases) {
      if (purchase.userId === user.id && purchase.status === "PAID") {
        purchase.status = "CANCELED";
        purchase.updatedAt = nowIso;
        changed = true;
      }
    }
    if (user.purchased) {
      user.purchased = false;
      changed = true;
    }
    if (changed) {
      user.updatedAt = nowIso;
      writeUsersDb(db);
    }
    return {
      ok: true,
      mode: "local",
      email: normalizedEmail,
      userId: user.id,
      purchased: false,
      changed
    };
  }

  let activePurchase = purchases.find((purchase) => purchase?.status === "PAID");
  if (!activePurchase) {
    activePurchase = {
      id: `dev-local-${crypto.randomUUID()}`,
      userId: user.id,
      provider: "DEV_LOCAL",
      status: "PAID",
      amount: 0,
      currency: "usd",
      purchasedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    purchases.push(activePurchase);
    changed = true;
  }
  if (!user.purchased) {
    user.purchased = true;
    changed = true;
  }
  if (changed) {
    user.updatedAt = nowIso;
    writeUsersDb(db);
  }
  return {
    ok: true,
    mode: "local",
    email: normalizedEmail,
    userId: user.id,
    purchased: true,
    changed,
    purchaseId: activePurchase.id
  };
}

module.exports = {
  createSyntheticPurchase,
  getUserPurchaseStatus,
  hasPaidEntitlement,
  redeemAccessCode,
  requestCustomerRefund,
  setDevPurchaseEntitlement
};

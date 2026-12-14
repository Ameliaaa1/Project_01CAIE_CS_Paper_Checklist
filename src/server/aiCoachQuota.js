"use strict";

const { getPrisma } = require("./db");
const { readUsersDbIfExists, writeUsersDb } = require("./localStore");
const { hasPaidEntitlement } = require("./purchases");

const DEFAULT_DAILY_LIMIT = 10;
const DAY_MS = 86_400_000;
// Each server-side reservation object identifies one in-flight provider call.
// Keep its account, UTC day and settlement private for the request's lifetime.
const reservations = new WeakMap();

function freeAiDailyLimit(env = process.env) {
  const value = String(env.PAPERLENS_FREE_AI_DAILY_LIMIT || "").trim();
  const limit = /^\d+$/.test(value) ? Number(value) : DEFAULT_DAILY_LIMIT;
  return Number.isSafeInteger(limit) && limit <= 2_147_483_647 ? limit : DEFAULT_DAILY_LIMIT;
}

function quotaView(used, limit, now, unlimited = false) {
  const nextMidnight = (Math.floor(now.getTime() / DAY_MS) + 1) * DAY_MS;
  return { used, limit: unlimited ? null : limit, remaining: unlimited ? null : Math.max(0, limit - used),
    unlimited, resetsAt: unlimited ? null : new Date(nextMidnight).toISOString() };
}

function dailyKey(now) {
  return now.toISOString().slice(0, 10);
}

function currentUsage(entry, day) {
  return entry?.day === day && Number.isInteger(entry.used) && entry.used >= 0 ? entry.used : 0;
}

function assertAvailableQuota(used, limit, now) {
  if (used < limit) return;
  const error = new Error("You have used today's free AI Coach reviews. Try again after 00:00 UTC or use Plans & Access to unlock Full Access.");
  error.status = 429;
  error.code = "AI_COACH_QUOTA_EXHAUSTED";
  error.aiCoachQuota = quotaView(used, limit, now);
  error.retryAfter = Math.ceil((DAY_MS - now.getTime() % DAY_MS) / 1000);
  throw error;
}

async function databaseUsage(prisma, userId, day) {
  const rows = await prisma.$queryRaw`
    SELECT "used" FROM "AiCoachDailyUsage" WHERE "userId" = ${userId} AND "day" = CAST(${day} AS date)
  `;
  return rows[0]?.used || 0;
}

async function getAiCoachQuota(userId, options = {}) {
  const limit = freeAiDailyLimit(options.env);
  const now = options.now || new Date();
  if (!userId) return { ...quotaView(0, limit, now), remaining: 0 };
  const prisma = options.client || getPrisma();
  const paid = options.hasPaidEntitlement ?? await hasPaidEntitlement(userId, { client: prisma });
  if (paid) return quotaView(0, limit, now, true);
  const day = dailyKey(now);
  const used = prisma ? await databaseUsage(prisma, userId, day)
    : currentUsage(readUsersDbIfExists()?.users.find(candidate => candidate.id === userId)?.aiCoachUsage, day);
  return quotaView(used, limit, now);
}

async function reserveAiCoachCall(userId, options = {}) {
  if (!userId) {
    const error = new Error("Log in to use the AI Coach.");
    error.status = 401;
    throw error;
  }
  const prisma = options.client || getPrisma();
  const limit = freeAiDailyLimit(options.env);
  const now = options.now || new Date();
  if (await hasPaidEntitlement(userId, { client: prisma })) {
    return { quotaConsumed: false, aiCoachQuota: quotaView(0, limit, now, true) };
  }
  const day = dailyKey(now);
  let used;
  if (prisma) {
    if (!limit) assertAvailableQuota(await databaseUsage(prisma, userId, day), limit, now);
    // An account has one row. The conditional update enforces the limit across
    // simultaneous requests and application instances, including at midnight UTC.
    const rows = await prisma.$queryRaw`
      INSERT INTO "AiCoachDailyUsage" ("userId", "day", "used")
      VALUES (${userId}, CAST(${day} AS date), 1)
      ON CONFLICT ("userId") DO UPDATE SET
        "day" = EXCLUDED."day",
        "used" = CASE WHEN "AiCoachDailyUsage"."day" < EXCLUDED."day" THEN 1
                      ELSE "AiCoachDailyUsage"."used" + 1 END
      WHERE "AiCoachDailyUsage"."day" < EXCLUDED."day"
         OR ("AiCoachDailyUsage"."day" = EXCLUDED."day" AND "AiCoachDailyUsage"."used" < ${limit})
      RETURNING "used"
    `;
    if (!rows.length) assertAvailableQuota(Math.max(limit, await databaseUsage(prisma, userId, day)), limit, now);
    used = rows[0].used;
  } else {
    // Keep the read, cap check and write synchronous in the local JSON store.
    const file = readUsersDbIfExists();
    const account = file?.users.find(candidate => candidate.id === userId);
    if (!account) {
      const error = new Error("Log in to use the AI Coach.");
      error.status = 401;
      throw error;
    }
    // An older request awaiting the entitlement check must not rewind a new day.
    if (account.aiCoachUsage?.day > day) assertAvailableQuota(limit, limit, now);
    used = currentUsage(account.aiCoachUsage, day);
    assertAvailableQuota(used, limit, now);
    used += 1;
    account.aiCoachUsage = { day, used };
    writeUsersDb(file);
  }
  const reservation = { quotaConsumed: true, aiCoachQuota: quotaView(used, limit, now) };
  reservations.set(reservation, { userId, day, prisma, limit, now: options.now });
  return reservation;
}

async function settleReservation({ userId, day, prisma, limit }, delivered, now) {
  const today = dailyKey(now);
  try {
    let used;
    if (prisma) {
      if (!delivered) {
        const rows = await prisma.$queryRaw`
          UPDATE "AiCoachDailyUsage" SET "used" = "used" - 1
          WHERE "userId" = ${userId} AND "day" = CAST(${day} AS date) AND "used" > 0
          RETURNING "used"
        `;
        used = rows[0]?.used;
      }
      // Other concurrent requests may have settled, or the UTC day may have changed.
      if (delivered || today !== day) used = await databaseUsage(prisma, userId, today);
    } else {
      const file = readUsersDbIfExists();
      const entry = file?.users.find(candidate => candidate.id === userId)?.aiCoachUsage;
      if (typeof entry?.day !== "string" || entry.day < day || entry.day > today ||
          !Number.isInteger(entry.used) || entry.used < 0) throw new Error("Missing AI Coach usage");
      if (!delivered && entry.day === day) {
        if (!entry.used) throw new Error("Missing AI Coach reservation");
        entry.used -= 1;
        writeUsersDb(file);
      }
      used = currentUsage(entry, today);
    }
    if (!Number.isInteger(used) || used < 0) throw new Error("Invalid AI Coach usage");
    return { quotaConsumed: delivered, ...(!delivered && { quotaRefunded: true }),
      aiCoachQuota: quotaView(used, limit, now) };
  } catch {
    // A failed balance refresh must not discard usable feedback. A failed
    // decrement has an unknown outcome, so never promise a credit or replay it.
    if (!delivered) console.error("AI Coach quota refund could not be confirmed. No retry attempted.");
    return { quotaConsumed: true };
  }
}

function settleAiCoachCall(reservation, { delivered, now }) {
  if (!reservation?.quotaConsumed) return reservation;
  const request = reservations.get(reservation);
  if (!request) throw new Error("Unknown AI Coach reservation");
  // Repeated callbacks share the first result, including an ambiguous write failure.
  return request.outcome ??= settleReservation(request, delivered, now || request.now || new Date());
}

module.exports = { freeAiDailyLimit, getAiCoachQuota, reserveAiCoachCall, settleAiCoachCall };

const crypto = require("node:crypto");
const { getPrisma } = require("./db");
const { createSecureToken, hashToken } = require("./auth");
const { memory } = require("./localStore");
const { findUserById } = require("./users");

const MAX_ACTIVE_SESSIONS_PER_USER = 3;
const SESSION_OVERFLOW_POLICY = "REVOKE_OLDEST_ACTIVE";
const SESSION_TRANSACTION_RETRY_LIMIT = 4;

function clientAddress(req) {
  return String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
}

async function createSession(userId, req, maxAgeSeconds) {
  const token = createSecureToken();
  const tokenHash = hashToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + maxAgeSeconds * 1000);
  const prisma = getPrisma();

  if (prisma) {
    await withSessionTransactionRetry(() => prisma.$transaction(async (transaction) => {
      const lockedUsers = await transaction.$queryRaw`
        SELECT "id"
        FROM "User"
        WHERE "id" = ${userId} AND "deletedAt" IS NULL
        FOR UPDATE
      `;
      if (lockedUsers.length !== 1) {
        const error = new Error("Session owner is unavailable.");
        error.status = 404;
        throw error;
      }
      const activeSessions = await transaction.session.findMany({
        where: { userId, revokedAt: null, expiresAt: { gt: now } },
        select: { id: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      });
      const revokeCount = Math.max(0, activeSessions.length - (MAX_ACTIVE_SESSIONS_PER_USER - 1));
      if (revokeCount > 0) {
        await transaction.session.updateMany({
          where: { id: { in: activeSessions.slice(0, revokeCount).map((session) => session.id) }, revokedAt: null },
          data: { revokedAt: now }
        });
      }
      await transaction.session.create({
        data: {
          userId,
          tokenHash,
          expiresAt,
          ipAddress: clientAddress(req),
          userAgent: String(req.headers["user-agent"] || "").slice(0, 512)
        }
      });
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 30000 }));
    return token;
  }

  const activeSessions = memory.sessions
    .filter((session) => session.userId === userId && !session.revokedAt && new Date(session.expiresAt) > now)
    // Preserve insertion order when multiple sessions share the same millisecond.
    .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)));
  const revokeCount = Math.max(0, activeSessions.length - (MAX_ACTIVE_SESSIONS_PER_USER - 1));
  for (const session of activeSessions.slice(0, revokeCount)) {
    session.revokedAt = now.toISOString();
    session.updatedAt = session.revokedAt;
  }
  memory.sessions.push({
    id: crypto.randomUUID(),
    userId,
    tokenHash,
    expiresAt: expiresAt.toISOString(),
    revokedAt: null,
    ipAddress: clientAddress(req),
    userAgent: String(req.headers["user-agent"] || "").slice(0, 512),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString()
  });
  return token;
}

function isRetryableSessionTransactionError(error) {
  if (["P2034", "P1001", "P1002"].includes(error?.code)) return true;
  return error?.code === "P2028" && /closed transaction|transaction.*(?:expired|not found)|old closed transaction/i.test(String(error?.message || ""));
}

async function withSessionTransactionRetry(operation, options = {}) {
  const retryLimit = options.retryLimit || SESSION_TRANSACTION_RETRY_LIMIT;
  const sleep = options.sleep || ((delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)));
  for (let attempt = 1; attempt <= retryLimit; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isRetryableSessionTransactionError(error) || attempt === retryLimit) throw error;
      await sleep(attempt * 75);
    }
  }
  throw new Error("Session transaction retry budget exhausted.");
}

async function authenticatedUserFromToken(token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const prisma = getPrisma();

  if (prisma) {
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: { purchases: true, questionSearches: true }
        }
      }
    });
    if (!session || session.revokedAt || session.expiresAt <= new Date() || session.user.deletedAt || session.user.status !== "ACTIVE") {
      return null;
    }
    return {
      ...session.user,
      purchased: session.user.purchases.some((purchase) => purchase.status === "PAID")
    };
  }

  const session = memory.sessions.find((candidate) => candidate.tokenHash === tokenHash);
  if (!session || session.revokedAt || new Date(session.expiresAt) <= new Date()) return null;
  return findUserById(session.userId);
}

async function revokeSessionToken(token) {
  if (!token) return;
  const tokenHash = hashToken(token);
  const prisma = getPrisma();

  if (prisma) {
    await prisma.session.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() }
    });
    return;
  }

  const session = memory.sessions.find((candidate) => candidate.tokenHash === tokenHash);
  if (session && !session.revokedAt) {
    session.revokedAt = new Date().toISOString();
    session.updatedAt = session.revokedAt;
  }
}

async function deleteSessionToken(token) {
  if (!token) return false;
  const tokenHash = hashToken(token);
  const prisma = getPrisma();
  if (prisma) {
    const deleted = await prisma.session.deleteMany({ where: { tokenHash } });
    return deleted.count > 0;
  }
  const index = memory.sessions.findIndex((candidate) => candidate.tokenHash === tokenHash);
  if (index < 0) return false;
  memory.sessions.splice(index, 1);
  return true;
}

module.exports = {
  MAX_ACTIVE_SESSIONS_PER_USER,
  SESSION_OVERFLOW_POLICY,
  createSession,
  authenticatedUserFromToken,
  deleteSessionToken,
  revokeSessionToken,
  isRetryableSessionTransactionError,
  withSessionTransactionRetry
};

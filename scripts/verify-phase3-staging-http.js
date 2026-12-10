"use strict";

const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { verifyStagingDatabase } = require("./verify-phase3-env");
const { loadProductionRagIndex, DEFAULT_INDEX_DIRECTORY } = require("../src/retrieval/productionRagIndex");
const withdrawal = require("../data/human-gate2-withdrawal-review.json");

const ROOT = path.resolve(__dirname, "..");
const ENV_KEYS = [
  "VERCEL_ENV", "VERCEL_TARGET_ENV", "PUBLIC_BASE_URL", "OPENAI_API_KEY", "RAG_EMBEDDING_PROVIDER_MODULE",
  "KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN",
  "BILLING_PROVIDER_ENABLED", "BILLING_ENVIRONMENT", "DATA_DIR", "PAPERLENS_RAG_INDEX_DIR", "PAPERLENS_PUBLIC_BETA_MODE",
];

function requireCheck(condition) {
  if (!condition) throw new Error("Staging HTTP smoke assertion failed");
}

function renderWithdrawalNotice(browserScript, question) {
  // Exercise the site's exact rendering helpers without initializing unrelated UI or networking.
  const helperNames = ["escapeHtml", "practicePolicyStatus", "practicePolicyMarkup", "officialSchemeMarkup"];
  const definitions = helperNames.map(name =>
    browserScript.match(new RegExp(`^function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}$`, "m"))?.[0]);
  const statusDeclarations = ["withdrawnStatus", "visualSchemeStatus"].map(name =>
    browserScript.match(new RegExp(`^const ${name} = "[A-Z_]+";$`, "m"))?.[0]);
  requireCheck([...definitions, ...statusDeclarations].every(Boolean));
  const code = [
    ...statusDeclarations, ...definitions,
    "const status = practicePolicyStatus(question);",
    'status === withdrawnStatus ? practicePolicyMarkup(status) + officialSchemeMarkup(null, question) : "";',
  ].join("\n");
  const context = { question: JSON.parse(JSON.stringify(question)) };
  return vm.runInNewContext(code, context, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
}

function noWithdrawals(matches) {
  return Array.isArray(matches) && matches.every(match =>
    match.id !== withdrawal.questionId && match.assessmentStatus !== withdrawal.assessmentStatus);
}

async function deleteTemporaryUser(db, owner) {
  const row = await db.user.findUnique({ where: { email: owner.email } });
  if (!row) return;
  // A synthetic email and owner marker must both match. Never delete an unrelated user.
  requireCheck(row.lastName === owner.marker && row.firstName === owner.firstName);
  await db.$transaction(async tx => {
    await tx.questionSearch.deleteMany({ where: { userId: row.id } });
    const result = await tx.user.deleteMany({ where: {
      id: row.id, email: owner.email, lastName: owner.marker, firstName: owner.firstName,
    } });
    requireCheck(result.count === 1);
  });
  requireCheck(!(await db.user.findUnique({ where: { email: owner.email } })));
}

async function runPhase3StagingHttpSmoke({ signal } = {}) {
  const database = verifyStagingDatabase(process.env);
  if (database.status !== "PASS") return { status: "BLOCKED", checks: [database], failure: "DATABASE_URL" };

  const checks = [database];
  const environment = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  const nativeFetch = globalThis.fetch;
  const marker = randomUUID();
  const owner = { email: `staging-smoke-${marker}@example.test`, marker, firstName: "Staging Smoke" };
  const password = `Test9!${randomUUID()}`;
  const directory = process.env.PAPERLENS_RAG_INDEX_DIR
    ? path.resolve(ROOT, process.env.PAPERLENS_RAG_INDEX_DIR)
    : DEFAULT_INDEX_DIRECTORY;
  let step = "START_LOOPBACK_APPLICATION";
  let errorStep = null;
  let temporaryUserCleaned = false;
  let ownedEmail = false;
  let server;
  let directoryForLocalData;
  let db;
  let disconnect;
  const passed = () => checks.push({ name: step, status: "PASS" });
  try {
    directoryForLocalData = await fs.mkdtemp(path.join(os.tmpdir(), "paperlens-staging-http-"));
    for (const key of ENV_KEYS) delete process.env[key];
    Object.assign(process.env, {
      DATA_DIR: directoryForLocalData, PAPERLENS_RAG_INDEX_DIR: directory,
      BILLING_PROVIDER_ENABLED: "false", BILLING_ENVIRONMENT: "DISABLED", PAPERLENS_PUBLIC_BETA_MODE: "false",
    });
    // The client only uses the private listener. Block other application fetches.
    let blockedOutbound = 0;
    globalThis.fetch = async () => {
      blockedOutbound += 1;
      throw new Error("Outbound HTTP is disabled in this smoke test");
    };
    const { getPrisma, disconnectPrisma } = require("../src/server/db");
    disconnect = disconnectPrisma;
    db = getPrisma();
    requireCheck(db);
    server = http.createServer(require("../server"));
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    passed();

    async function request(url, { cookie, payload, decode = response => response.json() } = {}) {
      requireCheck(url.startsWith("/") && !url.startsWith("//"));
      const controller = new AbortController();
      const cancel = () => controller.abort();
      const timeout = setTimeout(cancel, 20_000);
      if (signal?.aborted) cancel();
      else signal?.addEventListener("abort", cancel, { once: true });
      try {
        const response = await nativeFetch(origin + url, {
          method: payload === undefined ? "GET" : "POST",
          headers: { Origin: origin, ...(payload !== undefined && { "Content-Type": "application/json" }),
            ...(cookie && { Cookie: cookie }) },
          ...(payload !== undefined && { body: JSON.stringify(payload) }),
          redirect: "error", signal: controller.signal,
        });
        return { status: response.status, headers: response.headers, body: await decode(response) };
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
      }
    }

    async function api(route, payload, cookie, expectedStatus = 200) {
      const response = await request(`/api/${route}`, { payload, cookie });
      requireCheck(response.status === expectedStatus);
      return { body: response.body, cookie: response.headers.get("set-cookie")?.split(";", 1)[0] };
    }

    step = "APPROVED_WITHDRAWAL_SEARCH_FIXTURE";
    const index = await loadProductionRagIndex({ directory });
    const target = index.getQuestion(withdrawal.questionId);
    requireCheck(target?.withdrawn && target.officialNotice === withdrawal.sourceEvidence.markScheme.officialNotice);
    const filters = { syllabusIds: [target.record.identity.syllabusId], paperNumbers: [Number(target.record.identity.component[0])] };
    const query = target.record.content.questionText.slice(0, 500);
    // Prove the query would include the withdrawn item if the production exclusion were bypassed.
    const unfiltered = await index.search(query, { filters, includeWithdrawn: true, limit: 100 });
    requireCheck(unfiltered.some(hit => hit.questionId === withdrawal.questionId));
    passed();

    step = "ANONYMOUS_HEALTH_SEARCH_AND_ACCESS_GUARDS";
    const health = await api("health");
    requireCheck(health.body.ok === true && health.body.app === "PaperLens");
    const anonymous = await api("question-search", { query, ...filters });
    requireCheck(anonymous.body.access?.loggedIn === false && anonymous.body.trialConsumed === false &&
      anonymous.body.matches?.length > 0 && noWithdrawals(anonymous.body.matches));
    const seedQuestion = anonymous.body.matches[0].id;
    await api("question-viewer", { questionId: seedQuestion }, null, 401);
    await api("similar-questions", { questionId: seedQuestion }, null, 401);
    passed();

    step = "DATABASE_SIGNUP_LOGIN_AND_HEALTH";
    requireCheck(!(await db.user.findUnique({ where: { email: owner.email } })));
    ownedEmail = true;
    const registration = await api("auth/signup", {
      email: owner.email, password, firstName: owner.firstName, lastName: owner.marker,
    }, null, 201);
    const persisted = await db.user.findUnique({ where: { email: owner.email } });
    requireCheck(persisted?.id && persisted.id === registration.body.user?.id && persisted.lastName === owner.marker);
    const login = await api("auth/login", { email: owner.email, password });
    const cookie = login.cookie;
    requireCheck(cookie?.startsWith("paperlens_session=") && login.body.user?.id === persisted.id);
    const session = await api("auth/session", {}, cookie);
    requireCheck(session.body.user?.id === persisted.id && (await api("health", undefined, cookie)).body.ok === true);
    passed();

    step = "AUTHENTICATED_SEARCH_VIEWER_AND_RECOMMENDATIONS";
    const found = await api("question-search", { query, ...filters }, cookie);
    requireCheck(found.body.access?.loggedIn === true && found.body.trialConsumed === true &&
      found.body.matches?.length > 0 && noWithdrawals(found.body.matches));
    const activeQuestion = found.body.matches[0].id;
    const searchRow = await db.questionSearch.findFirst({ where: { id: found.body.searchId, userId: persisted.id } });
    requireCheck(searchRow && Array.isArray(searchRow.questionIds) && searchRow.questionIds.includes(activeQuestion) &&
      !searchRow.questionIds.includes(withdrawal.questionId));
    const viewer = await api("question-viewer", { questionId: activeQuestion }, cookie);
    requireCheck(viewer.body.question?.id === activeQuestion && noWithdrawals([viewer.body.question]));
    const recommendations = await api("similar-questions", { questionId: activeQuestion }, cookie);
    requireCheck(recommendations.body.matches?.length > 0 && noWithdrawals(recommendations.body.matches) &&
      recommendations.body.matches.every(match => match.id !== activeQuestion));
    passed();

    step = "EXACT_WITHDRAWN_LOOKUP_OFFICIAL_PDF_AND_UI";
    const exact = await api("question-search", { query: withdrawal.questionId, ...filters }, cookie);
    requireCheck(exact.body.trialConsumed === false && exact.body.matches?.length === 1 &&
      exact.body.matches[0].id === withdrawal.questionId &&
      exact.body.matches[0].assessmentStatus === withdrawal.assessmentStatus);
    const withdrawnViewer = await api("question-viewer", { questionId: withdrawal.questionId }, cookie);
    const question = withdrawnViewer.body.question;
    const source = question?.sourceReferences?.markScheme;
    const expected = withdrawal.sourceEvidence.markScheme;
    const officialUrl = `/${expected.path.replace(/^public\//, "")}`;
    requireCheck(question?.id === withdrawal.questionId && question.assessmentStatus === withdrawal.assessmentStatus &&
      question.officialNotice === expected.officialNotice && source?.fileHash === expected.pdfSha256 &&
      source.url === officialUrl && JSON.stringify(source.pages) === JSON.stringify(expected.pages));
    const pdf = await request(officialUrl, { decode: response => response.arrayBuffer() });
    requireCheck(pdf.status === 200 &&
      createHash("sha256").update(Buffer.from(pdf.body)).digest("hex") === expected.pdfSha256);
    const script = await request("/app.js", { decode: response => response.text() });
    requireCheck(script.status === 200);
    const notice = renderWithdrawalNotice(script.body, question);
    requireCheck(notice.includes("<strong>Withdrawn · not assessed</strong>") && notice.includes(expected.officialNotice) &&
      !/<a\b/i.test(notice));
    const withdrawnSuggestions = await api("similar-questions", { questionId: withdrawal.questionId }, cookie);
    requireCheck(Array.isArray(withdrawnSuggestions.body.matches) && withdrawnSuggestions.body.matches.length === 0);
    requireCheck((await api("auth/logout", {}, cookie)).body.ok === true && blockedOutbound === 0);
    await api("auth/session", {}, cookie, 401);
    passed();
  } catch {
    errorStep = step;
  } finally {
    if (server?.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        server.closeIdleConnections?.();
      });
    }
    try {
      if (ownedEmail) {
        await deleteTemporaryUser(db, owner);
        temporaryUserCleaned = true;
        checks.push({ name: "TEMPORARY_USER_CLEANUP", status: "PASS" });
      }
    } catch {
      errorStep = "TEMPORARY_USER_CLEANUP";
    } finally {
      try {
        if (disconnect) await disconnect();
        if (directoryForLocalData) await fs.rm(directoryForLocalData, { recursive: true, force: true });
      } catch {
        errorStep = errorStep || "LOOPBACK_TEARDOWN";
      } finally {
        globalThis.fetch = nativeFetch;
        for (const [key, value] of Object.entries(environment)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }
  }
  if (errorStep || !temporaryUserCleaned) {
    return { status: "BLOCKED", checks, failure: errorStep || "TEMPORARY_USER_CLEANUP", temporaryUserCleaned };
  }
  return { status: "PASS", databaseBacked: true, temporaryUserCleaned, checks };
}

if (require.main === module) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  runPhase3StagingHttpSmoke({ signal: abort.signal }).catch(() => ({
    status: "BLOCKED", checks: [], failure: "SMOKE_RUNTIME",
  })).then(report => {
    console.log(JSON.stringify(report));
    if (report.status !== "PASS") process.exitCode = 1;
  }).finally(() => {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  });
}

module.exports = { renderWithdrawalNotice, runPhase3StagingHttpSmoke };

"use strict";

const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { PDFDocument } = require("pdf-lib");
const {
  DEFAULT_INDEX_DIRECTORY, loadEmbeddingProvider, loadProductionRagIndex, matchesProvider
} = require("../src/retrieval/productionRagIndex");
const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");
const { precomputedExplanation } = require("../src/server/practiceExplanations");
const withdrawal = require("../data/human-gate2-withdrawal-review.json");

const ROOT = path.join(__dirname, "..");
const RESPONSES_URL = "https://api.openai.com/v1/responses";
const VISUAL_SCOPE = "9618-S21-QP-31-Q3-A";
const SAMPLES = [
  {
    scopeId: "0478-W19-QP-12-Q11-A",
    kind: "PARAGRAPH_OR_LIST",
    blockTypes: ["PARAGRAPH", "LIST"],
    answer: "RAM stores data and instructions currently in use. ROM stores boot instructions. SSD stores files and software."
  },
  {
    scopeId: "9618-S22-QP-32-Q6-A",
    kind: "TABLE",
    blockTypes: ["TABLE"],
    answer: "For A,B = 00, 01, 10, 11, the outputs E,F are 00, 10, 10, 01, respectively."
  },
  {
    scopeId: "9618-S21-QP-21-Q5",
    kind: "PSEUDOCODE",
    blockTypes: ["PSEUDOCODE"],
    answer: "REPEAT\n  FOR Row ← 1 TO 999\n    IF Result[Row, 2] > Result[Row + 1, 2] THEN\n      SWAP the two complete rows\n    ENDIF\n  NEXT Row\nUNTIL no rows change"
  }
];
const ENV_KEYS = [
  "DATABASE_URL", "VERCEL_ENV", "VERCEL_TARGET_ENV", "KV_REST_API_URL", "KV_REST_API_TOKEN",
  "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "RAG_EMBEDDING_PROVIDER_MODULE",
  "DATA_DIR", "NODE_ENV", "SESSION_SECRET", "OPENAI_API_KEY", "PUBLIC_BASE_URL", "PAPERLENS_RAG_INDEX_DIR",
  "PAPERLENS_PUBLIC_BETA_MODE", "PAPERLENS_FREE_AI_DAILY_LIMIT"
];

class SmokeFailure extends Error {}

function check(condition, message) {
  if (!condition) throw new SmokeFailure(message);
}

async function sameSourcePdf(reference, cache) {
  check(typeof reference.url === "string" && reference.url.startsWith("/textbook_syllabus/pastpaper/"),
    "Official citation is missing its local PDF path");
  const url = new URL(reference.url, "http://127.0.0.1");
  const publicRoot = await fs.realpath(path.join(ROOT, "public", "textbook_syllabus", "pastpaper"));
  const pdfPath = await fs.realpath(path.join(ROOT, "public", decodeURIComponent(url.pathname)));
  const relative = path.relative(publicRoot, pdfPath);
  check(relative && !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative) &&
    path.extname(relative).toLowerCase() === ".pdf" && !url.search && !url.hash, "Official citation PDF path is invalid");
  if (!cache.has(pdfPath)) {
    const bytes = await fs.readFile(pdfPath);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    check(sha256 === reference.fileHash, "Official citation PDF SHA-256 differs from the approved record");
    const pageCount = (await PDFDocument.load(bytes)).getPageCount();
    cache.set(pdfPath, { sha256, pageCount });
  }
  const { sha256, pageCount } = cache.get(pdfPath);
  check(sha256 === reference.fileHash && reference.pages?.length > 0 &&
    reference.pages.every(page => Number.isInteger(page) && page >= 1 && page <= pageCount),
  "Citation page or PDF SHA-256 does not match the official local PDF");
}

async function sampleEvidence(index, sample, cache) {
  const question = index.getQuestion(sample.scopeId);
  const scope = question?.record.content.subQuestionStructure.find(item => item.questionId === sample.scopeId);
  const types = new Set(scope?.markScheme?.entries?.flatMap(entry =>
    entry.parts.flatMap(part => part.blocks.map(block => block.type))));
  check(sample.blockTypes.some(type => types.has(type)), `${sample.scopeId}: approved sample structure is missing`);
  const evidence = {};
  for (const task of ["explain", "grade"]) {
    const bound = resolveEvidence(question.record, sample.scopeId, task);
    check(bound.status === "BOUND", `${sample.scopeId} ${task}: official source is not bound`);
    for (const citation of bound.citations) await sameSourcePdf(citation, cache);
    evidence[task] = bound;
  }
  return { question, evidence, ...sample };
}

function verifyReview(review, bound, sample, task) {
  check(review.ok === true && review.status === "VERIFIED_SOURCE_REFERENCES" && review.task === task &&
    review.scopeId === sample.scopeId && review.questionId === sample.question.record.identity.questionId,
  `${sample.scopeId} ${task}: expected VERIFIED_SOURCE_REFERENCES`);
  check(Array.isArray(review.citations) && review.citations.some(citation => citation.id?.startsWith("MS:")),
    `${sample.scopeId} ${task}: response is missing a Mark Scheme citation`);
  const source = new Map(bound.citations.map(citation => [citation.id, citation]));
  if (task === "explain") {
    // The response redacts quotes. Check every private line against the local
    // official evidence and the de-duplicated public references separately.
    const preset = precomputedExplanation(bound);
    check(preset && review.explanationSource === "precomputed" && review.quotaConsumed === false &&
      review.text === preset.text && review.working === preset.working && isDeepStrictEqual(review.steps, preset.steps) &&
      preset.citations.every(({ id, quote }) => quote.trim() && source.get(id)?.text.includes(quote)) &&
      isDeepStrictEqual(review.citations.map(c => c.id), [...new Set(preset.citations.map(c => c.id))]),
    `${sample.scopeId}: expected free, source-bound worked steps`);
  }
  for (const citation of review.citations) {
    const original = source.get(citation.id);
    check(original && citation.paperId === original.paperId && citation.scopeId === original.scopeId &&
      citation.fileHash === original.fileHash && citation.url === original.url && Array.isArray(citation.pages) &&
      citation.pages.length > 0 && citation.pages.length === original.pages.length &&
      citation.pages.every((value, index) => value === original.pages[index]) &&
      (task === "explain" ? !("quote" in citation || "text" in citation) :
        typeof citation.quote === "string" && citation.quote.trim() && original.text.includes(citation.quote)),
    `${sample.scopeId} ${task}: citation does not match the official source bytes, scope or pages`);
  }
  if (task === "grade") {
    const { score, maxScore } = review.grading || {};
    check(Number.isInteger(score) && score >= 0 && score <= bound.maxScore && maxScore === bound.maxScore,
      `${sample.scopeId} grade: response score does not match the official maximum`);
  }
  // Retain identifiers and approved pages without logging raw prompts, quotes, or answers.
  return {
    task, status: review.status,
    ...(task === "explain" && { explanationSource: review.explanationSource, quotaConsumed: review.quotaConsumed }),
    citations: review.citations.map(({ id, scopeId, paperId, pages, fileHash }) => ({
      id, scopeId, paperId, pages, fileHash
    })),
    ...(task === "grade" && { score: review.grading.score, officialMaximum: bound.maxScore })
  };
}

async function verifyEmbedding({ directory, modulePath, index }) {
  if (!modulePath) return { status: "NOT_REQUESTED" };
  const provider = loadEmbeddingProvider(modulePath, ROOT);
  const compatible = matchesProvider(provider, index.manifest.embeddingProvider);
  const target = compatible ? await loadProductionRagIndex({ directory, embeddingProvider: provider }) : index;
  const hits = await target.search("binary search", { algorithm: "hybrid", limit: 5 });
  const rankingSource = compatible ? "LOCAL_AND_PROVIDER_HYBRID" : "LOCAL_SPARSE";
  check(hits.length > 0 && hits.every(hit => hit.rankingSource === rankingSource),
    `Optional embedding smoke did not return ${rankingSource}`);
  return {
    status: compatible ? "PASS" : "SKIPPED_NO_COMPATIBLE_PROVIDER_VECTORS", rankingSource,
    results: hits.map(({ questionId, score, rank }) => ({ questionId, score, rank }))
  };
}

async function runSmoke({ apiKey = process.env.OPENAI_API_KEY, providerFetch } = {}) {
  check(typeof apiKey === "string" && apiKey.trim(), "Set OPENAI_API_KEY to run this explicit live OpenAI smoke test");
  const directory = process.env.PAPERLENS_RAG_INDEX_DIR
    ? path.resolve(ROOT, process.env.PAPERLENS_RAG_INDEX_DIR) : DEFAULT_INDEX_DIRECTORY;
  const optionalEmbedding = process.env.RAG_EMBEDDING_PROVIDER_MODULE;
  const nativeFetch = globalThis.fetch;
  const transport = providerFetch || nativeFetch;
  const index = await loadProductionRagIndex({ directory });
  const cache = new Map();
  const samples = [];
  for (const sample of SAMPLES) samples.push(await sampleEvidence(index, sample, cache));
  const visual = index.getQuestion(VISUAL_SCOPE);
  check(visual, "Visual refusal fixture is missing");
  const visualEvidence = resolveEvidence(visual.record, VISUAL_SCOPE, "grade");
  check(visualEvidence.status === "VISUAL_MARK_SCHEME_REQUIRED" && visualEvidence.visualEvidence.length > 0,
    "Visual refusal fixture is no longer bound to official figure evidence");
  for (const item of visualEvidence.visualEvidence) {
    await sameSourcePdf({ ...item, pages: [item.page] }, cache);
  }
  const withdrawn = index.getQuestion(withdrawal.questionId);
  check(withdrawn?.withdrawn && withdrawn.officialNotice === withdrawal.sourceEvidence.markScheme.officialNotice,
    "Official withdrawal fixture is missing or changed");
  await sameSourcePdf(withdrawn.record.sourceReferences.markScheme, cache);

  const oldEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "paperlens-live-grounding-"));
  let server;
  let authorizedCall = null;
  let providerCalls = 0;
  let blockedProviderAttempts = 0;
  const report = {
    status: "IN_PROGRESS", transport: providerFetch ? "MOCK" : "LIVE_OPENAI", refusals: [], cases: []
  };
  try {
    for (const key of ENV_KEYS) delete process.env[key];
    Object.assign(process.env, {
      NODE_ENV: "test", DATA_DIR: dataDir, SESSION_SECRET: randomBytes(32).toString("hex"),
      OPENAI_API_KEY: apiKey, PAPERLENS_RAG_INDEX_DIR: directory,
      PAPERLENS_PUBLIC_BETA_MODE: "false", PAPERLENS_FREE_AI_DAILY_LIMIT: "10"
    });
    // Direct loopback HTTP uses nativeFetch below; app-originated requests have no
    // network outlet until the exact positive request is armed.
    globalThis.fetch = async (url, options) => {
      if (url !== RESPONSES_URL || !authorizedCall) {
        blockedProviderAttempts++;
        throw new SmokeFailure("Unexpected outbound provider attempt");
      }
      const payload = JSON.parse(options.body);
      const fields = JSON.parse(payload.input.find(item => item.role === "user").content);
      if (fields.scopeId !== authorizedCall.scopeId || fields.task !== authorizedCall.task) {
        blockedProviderAttempts++;
        throw new SmokeFailure("Unexpected outbound provider scope");
      }
      authorizedCall = null;
      providerCalls++;
      return transport(url, options);
    };

    server = http.createServer(require("../server.js"));
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    async function post(route, fields, cookie, expectedStatus = 200) {
      const response = await nativeFetch(origin + "/api/" + route, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { "Content-Type": "application/json", Origin: origin, ...(cookie && { Cookie: cookie }) },
        body: JSON.stringify(fields)
      });
      const body = await response.json().catch(() => ({}));
      const status = typeof body.status === "string" && /^[A-Z_]+$/.test(body.status) ? ` (${body.status})` : "";
      check(response.status === expectedStatus, `${route}: unexpected HTTP ${response.status}${status}`);
      return { body, cookie: response.headers.get("set-cookie")?.split(";", 1)[0] };
    }
    async function signUp() {
      const { cookie } = await post("auth/signup", {
        email: `grounding-${randomBytes(8).toString("hex")}@example.test`,
        password: `Aa1!${randomBytes(20).toString("hex")}`, firstName: "Grounding", lastName: "Smoke"
      }, null, 201);
      check(cookie?.startsWith("paperlens_session="), "Smoke test did not obtain a local session");
      return cookie;
    }
    async function grantFixtureAccess(question, cookie) {
      const { questionId, syllabusId, component } = question.record.identity;
      const { body } = await post("question-search", {
        query: questionId, syllabusIds: [syllabusId], paperNumbers: [Number(component[0])]
      }, cookie);
      check(body.trialConsumed === true && body.matches?.length === 1 && body.matches[0].id === questionId,
        "Local trial did not bind to the expected official fixture");
    }

    const refusalCookie = await signUp();
    for (const route of ["grade-answer", "explain-question"]) {
      const { body } = await post(route, {
        questionId: withdrawal.questionId, userAnswer: "A synthetic answer."
      }, refusalCookie);
      check(body.status === "WITHDRAWN_BY_SCHEME" && body.officialNotice === withdrawn.officialNotice && !body.grading,
        "Withdrawn fixture did not refuse with its official notice");
      report.refusals.push({ route, scopeId: withdrawal.questionId, status: body.status });
    }
    await grantFixtureAccess(visual, refusalCookie);
    const { body: visualRefusal } = await post("grade-answer", {
      questionId: VISUAL_SCOPE, userAnswer: "A synthetic answer."
    }, refusalCookie);
    check(visualRefusal.status === "VISUAL_MARK_SCHEME_REQUIRED" && visualRefusal.scopeId === VISUAL_SCOPE &&
      !visualRefusal.grading && JSON.stringify(visualRefusal.visualEvidence) === JSON.stringify(visualEvidence.visualEvidence),
    "Visual fixture did not refuse with the official figure evidence");
    report.refusals.push({
      route: "grade-answer", scopeId: VISUAL_SCOPE, status: visualRefusal.status,
      pages: [...new Set(visualRefusal.visualEvidence.map(item => item.page))]
    });
    check(providerCalls === 0 && blockedProviderAttempts === 0, "A refusal path reached the provider");
    report.refusalProviderCalls = 0;

    for (const sample of samples) {
      const cookie = await signUp();
      await grantFixtureAccess(sample.question, cookie);
      const scope = { questionId: sample.question.record.identity.questionId, scopeId: sample.scopeId };
      // Neither hints nor worked steps may arm the provider.
      const { body: hint } = await post("explain-question", { ...scope, localOnly: true }, cookie);
      check(hint.ok && hint.hintSource === "precomputed" && hint.quotaConsumed === false &&
        hint.scopeId === sample.scopeId && hint.text?.trim() && !blockedProviderAttempts,
        `${sample.scopeId}: expected a free, precomputed hint`);
      const before = providerCalls;
      const { body: steps } = await post("explain-question", { ...scope, mode: "steps" }, cookie);
      check(providerCalls === before && !blockedProviderAttempts, `${sample.scopeId}: steps reached the provider`);
      const results = [verifyReview(steps, sample.evidence.explain, sample, "explain")];
      authorizedCall = { task: "grade", scopeId: sample.scopeId };
      const { body: grade } = await post("grade-answer", { ...scope, userAnswer: sample.answer }, cookie);
      check(providerCalls === before + 1 && !authorizedCall && blockedProviderAttempts === 0,
        `${sample.scopeId} grade: expected exactly one provider call`);
      results.push(verifyReview(grade, sample.evidence.grade, sample, "grade"));
      report.cases.push({ scopeId: sample.scopeId, kind: sample.kind, results });
    }
    globalThis.fetch = nativeFetch;
    report.embedding = await verifyEmbedding({ directory, modulePath: optionalEmbedding, index });
    return { ...report, status: "PASS", providerCalls };
  } catch (error) {
    if (error instanceof SmokeFailure) error.progress = { providerCalls, blockedProviderAttempts };
    throw error;
  } finally {
    globalThis.fetch = nativeFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (server?.listening) {
      await new Promise(resolve => {
        server.close(resolve);
        server.closeIdleConnections?.();
      });
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  runSmoke().then(report => console.log(JSON.stringify(report, null, 2))).catch(error => {
    const message = error instanceof SmokeFailure ? error.message
      : "Live grounding smoke could not complete. Verify the local approved RAG/PDF bundle, provider access and network.";
    console.error(JSON.stringify({ status: "BLOCKED", message, ...(error.progress || {}) }));
    process.exitCode = 1;
  });
}

module.exports = { runSmoke };

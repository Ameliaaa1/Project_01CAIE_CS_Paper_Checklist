const fs = require("node:fs");
const http = require("node:http");
const crypto = require("node:crypto");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");
const sharedData = require("./public/assets/9618").current(require("./public/assets/paperlens-data"));
const database = require("./src/server/db");
const userStore = require("./src/server/users");
const sessionStore = require("./src/server/sessions");
const purchaseStore = require("./src/server/purchases");
const questionSearchStore = require("./src/server/questionSearches");
const { loadProductionRagIndex, loadEmbeddingProvider } = require("./src/retrieval/productionRagIndex");
const { createQueryVocabulary, normalizeTopicText } = require("./src/retrieval/queryVocabulary");
const { SECTION_SEARCH_ALIASES } = require("./src/retrieval/questionSectionIndex");
const { searchStudyFinder } = require("./src/retrieval/studyFinder");
const { jsonDigest, loadPhaseBCandidate, loadPhaseBRelease } = require("./src/retrieval/phaseBCandidate");
const { loadSpecialQuestionOverlay, SPECIAL_OVERLAY_DIRECTORY } = require("./src/retrieval/specialQuestionOverlay");
const { resolveEvidence, reviewQuestion, VISUAL_REQUIRED } = require("./src/retrieval/groundedQuestionReview");
const { requestGroundedOpenAI } = require("./src/server/groundedQuestionProvider");
const { precomputedHint } = require("./src/server/practiceHints");
const { precomputedExplanation } = require("./src/server/practiceExplanations");
const { getAiCoachQuota, reserveAiCoachCall, settleAiCoachCall } = require("./src/server/aiCoachQuota");
const { objectivePolicy, gradeObjectiveAnswer, workedExample } = require("./src/retrieval/objectiveAnswerGrader");
const { removalNotice, removedQuestionIds } = require("./src/retrieval/scopeEvidence");
const withdrawnIds = new Set([require("./data/human-gate2-withdrawal-review.json").questionId, ...removedQuestionIds]);
const {
  getQuestionFinderAccessState
} = require("./src/server/questionFinderAccess");
const {
  resolveRuntimeEnvironment,
  requiresProductionConfiguration
} = require("./src/server/runtimeEnvironment");

const rootDir = __dirname;
const publicDir = path.join(rootDir, "public");
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(rootDir, "data");
const usersDbPath = path.join(dataDir, "users.json");
const redisRestUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
const redisRestToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
const useRemoteStore = Boolean(redisRestUrl && redisRestToken);
const usersStoreKey = process.env.PAPERLENS_USERS_KEY || "paperlens:users";
const syllabusPaperConfigs = {
  "caie-igcse-0478": {
    subjectCode: "0478",
    folder: "caie-igcse-0478",
    seasonFolderStyle: "hyphen"
  },
  "caie-as-a-level-9618": {
    subjectCode: "9618",
    folder: "caie-as-a-level-9618",
    seasonFolderStyle: "space"
  }
};
const questionFinderTrialLimit = 2;
const publicBetaMode = String(process.env.PAPERLENS_PUBLIC_BETA_MODE || "").trim().toLowerCase() !== "false";
const questionFinderResultLimit = 10;
const questionFinderIdPattern = /^(?:0478|9618)-[MSW]\d{2}-QP-[1-4][1-3]-Q[1-9]\d*(?:-[A-Z0-9]+)*$/;
const sessionCookieName = "paperlens_session";
const sessionMaxAgeSeconds = 60 * 60 * 24 * 7;
const runtimeEnvironment = resolveRuntimeEnvironment(process.env);
const isProduction = requiresProductionConfiguration(runtimeEnvironment);
const publicOrigin = resolvePublicOrigin(process.env.PUBLIC_BASE_URL);
const openaiApiKey = process.env.OPENAI_API_KEY || "";
const ragIndexDirectory = path.resolve(process.env.PAPERLENS_RAG_INDEX_DIR || path.join(rootDir, "generated/production-rag-index"));
const ragBaselinePath = path.join(rootDir, "data/phase2-v1-r6-golden-baseline.json");
let ragIndexPromise;
let localCandidatePromise;
let bundledOverlayPromise;
let specialOverlayPromise;
const passiveSectionCache = new WeakMap();
const emptySectionRows = Object.freeze([]);
const openaiGradingModel = process.env.OPENAI_GRADING_MODEL || "gpt-6.1-terra";
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "127.0.0.1";

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/vnd.microsoft.icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8"
};

const publicStaticFiles = new Set([
  "index.html",
  "login.html",
  "signup.html",
  "favicon.ico",
  "assets/paperlens-data.js",
  "assets/phase-d-notes-v1.json",
  "assets/9618.js",
  "assets/notes-2026.json",
  "assets/section-practice-notes-v1.json",
  "assets/question-index.json",
  "app.js",
  "revision.js",
  "auth.js",
  "styles.css",
  "auth.css",
  "support.js",
  "support.css",
  "assets/study-workspace.png",
  "assets/pdfjs-5.4.296/pdf.min.js",
  "assets/pdfjs-5.4.296/pdf.worker.min.js",
  "assets/pdfjs-5.4.296/LICENSE.txt"
]);

assertProductionConfiguration();

const data = loadAppData();
const rateLimitBuckets = new Map();
let knowledgeSearch;

async function handleRequest(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    await enforceRateLimit(req, url);

    if (url.pathname === "/api/health") {
      sendJson(res, { ok: true, app: "PaperLens", mode: "full-stack" });
      return;
    }

    if (url.pathname === "/api/ready" && req.method === "GET") {
      const checks = await readinessChecks();
      const ok = Object.values(checks).every(status => status === "ok");
      res.setHeader("Cache-Control", "no-store");
      sendJson(res, { ok, checks }, ok ? 200 : 503);
      return;
    }

    if (url.pathname === "/api/content") {
      sendJson(res, {
        topics: data.topicBank.length,
        sources: data.sourceLibrary.length,
        papers: data.paperSessions.length,
        syllabus: data.syllabusChecklist
      });
      return;
    }

    if (url.pathname === "/api/search") {
      const query = url.searchParams.get("q") || "";
      sendJson(res, { matches: findKnowledgeMatches(query).slice(0, 8) });
      return;
    }

    if (url.pathname === "/api/question-finder/access" && req.method === "POST") {
      markAccountResponse(res);
      const user = await optionalAuthenticatedUser(req);
      if (user) assertTrustedOrigin(req);
      sendJson(res, await questionFinderAccess(user));
      return;
    }

    if (url.pathname === "/api/question-finder/unlocked" && req.method === "GET") {
      markAccountResponse(res);
      const user = await requireAuthenticatedUser(req);
      sendJson(res, await unlockedQuestionFinder(user));
      return;
    }

    if (url.pathname === "/api/question-finder/resume" && req.method === "POST") {
      markAccountResponse(res);
      const user = await requireAuthenticatedUser(req);
      assertTrustedOrigin(req);
      const body = await readJsonBody(req);
      sendJson(res, await resumeQuestionFinder(body, user));
      return;
    }

    if (url.pathname === "/api/question-sections" && req.method === "GET") {
      const candidate = await phaseBCandidate();
      const includeExcerpt = url.searchParams.get("include") === "excerpt";
      sendJson(res, {
        schemaVersion: 1, available: Boolean(candidate),
        sections: candidate ? passiveQuestionSections(candidate, await ragIndex(), includeExcerpt) : {}
      });
      return;
    }

    if (url.pathname === "/api/question-search" && req.method === "POST") {
      const body = await readJsonBody(req);
      const user = await optionalAuthenticatedUser(req);
      if (user) assertTrustedOrigin(req);
      sendJson(res, await searchQuestionFinder(body, user));
      return;
    }

    if (url.pathname === "/api/question-preview" && req.method === "GET") {
      const user = await requireAuthenticatedUser(req);
      const questionId = url.searchParams.get("id") || "";
      const canonical = await canonicalQuestion(questionId);
      const question = canonical ? catalogueQuestion(canonical.record) : questionById(questionId);
      if (!question) throwHttpError("Question not found.", 404);
      if (!canonical?.withdrawn) await assertQuestionPreviewAccess(question.id, user);
      const type = url.searchParams.get("type") === "ms" ? "ms" : "qp";
      const sourceUrl = originalSourceUrl(canonical ? {
        ...question, sourceReferences: scopedSourceReferences(canonical.record, canonical.scopeId)
      } : question, type);
      if (!sourceUrl) throwHttpError("Original source reference is unavailable.", 404);
      res.writeHead(302, { Location: sourceUrl, "Cache-Control": "private, max-age=300" });
      res.end();
      return;
    }

    if (url.pathname === "/api/question-viewer" && req.method === "POST") {
      const user = await requireAuthenticatedUser(req);
      assertTrustedOrigin(req);
      const body = await readJsonBody(req);
      sendJson(res, { question: await viewCanonicalQuestion(String(body.questionId || ""), user) });
      return;
    }

    if (req.method === "POST" && ["/api/support-requests", "/api/question-issues"].includes(url.pathname)) {
      markAccountResponse(res);
      const issue = url.pathname === "/api/question-issues";
      const user = issue ? await requireAuthenticatedUser(req) : null;
      assertTrustedOrigin(req);
      const body = await readJsonBody(req).catch(() => throwHttpError("Invalid request.", 400));
      const request = issue ? await questionIssue(body, user) : accountSupportRequest(body);
      const reference = await saveSupportRequest(request);
      sendJson(res, { reference }, 201);
      return;
    }

    if (url.pathname === "/api/question-figure" && req.method === "GET") {
      const user = await requireAuthenticatedUser(req);
      await sendQuestionFigure(res, url.searchParams, user);
      return;
    }

    if (url.pathname === "/api/similar-questions" && req.method === "POST") {
      const user = await requireAuthenticatedUser(req);
      assertTrustedOrigin(req);
      const body = await readJsonBody(req);
      sendJson(res, { matches: await similarCanonicalQuestions(String(body.questionId || ""), user) });
      return;
    }

    if (["/api/grade-answer", "/api/explain-question"].includes(url.pathname) && req.method === "POST") {
      markAccountResponse(res);
      const user = await requireAuthenticatedUser(req);
      assertTrustedOrigin(req);
      const body = await readJsonBody(req);
      const task = url.pathname === "/api/grade-answer" ? "grade" : "explain";
      const result = await reviewCanonicalQuestion(body, user, task);
      sendJson(res, result, result.status === "UNVERIFIED_CITATION" || result.status === "INVALID_SCORE" ? 502 : 200);
      return;
    }

    if (url.pathname === "/api/auth/check-email" && req.method === "POST") {
      const body = await readJsonBody(req);
      const email = normaliseEmail(body.email);
      if (!isValidEmail(email)) {
        sendJson(res, { error: "Enter a valid email address." }, 400);
        return;
      }
      sendJson(res, { registered: Boolean(await findUserByEmail(email)) });
      return;
    }

    if (url.pathname === "/api/auth/signup" && req.method === "POST") {
      const body = await readJsonBody(req);
      const result = await createUser(body);
      await setSessionCookie(res, result.user.id, req);
      sendJson(res, result, 201);
      return;
    }

    if (url.pathname === "/api/auth/login" && req.method === "POST") {
      const body = await readJsonBody(req);
      const result = await loginUser(body);
      await setSessionCookie(res, result.user.id, req);
      sendJson(res, result);
      return;
    }

    if (url.pathname === "/api/auth/bootstrap" && req.method === "POST") {
      markAccountResponse(res);
      const user = await optionalAuthenticatedUser(req);
      if (user) assertTrustedOrigin(req);
      const access = await questionFinderAccess(user);
      sendJson(res, { user: accessAccount(user, access), access });
      return;
    }

    if (url.pathname === "/api/auth/session" && req.method === "POST") {
      markAccountResponse(res);
      const user = await requireAuthenticatedUser(req);
      assertTrustedOrigin(req);
      const access = await questionFinderAccess(user);
      sendJson(res, { ok: true, user: { ...publicUser(user), ...accessAccount(user, access) }, access });
      return;
    }

    if (url.pathname === "/api/access/redeem" && req.method === "POST") {
      markAccountResponse(res);
      const user = await requireAuthenticatedUser(req);
      assertTrustedOrigin(req);
      const body = await readJsonBody(req);
      const { alreadyUnlocked } = await purchaseStore.redeemAccessCode(user.id, body?.code);
      const access = await questionFinderAccess(user);
      sendJson(res, {
        ok: true, alreadyUnlocked, user: accessAccount(user, access), access,
        message: alreadyUnlocked ? "Full Access is already unlocked for your account." : "Full Access unlocked."
      });
      return;
    }

    if (url.pathname === "/api/auth/logout" && req.method === "POST") {
      await requireAuthenticatedUser(req);
      assertTrustedOrigin(req);
      await revokeCurrentSession(req);
      clearSessionCookie(res, req);
      sendJson(res, { ok: true });
      return;
    }

    if (url.pathname === "/api/analyze" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, analyzeMaterials(body));
      return;
    }

    if (url.pathname === "/api/export" && req.method === "POST") {
      const body = await readJsonBody(req);
      const analysis = analyzeMaterials(body);
      const format = String(body.format || "json").toLowerCase();
      const exportBody = exportChecklist(analysis.checklist, format);
      res.writeHead(200, {
        "Content-Type": exportBody.type,
        "Content-Disposition": `attachment; filename="${exportBody.filename}"`
      });
      res.end(exportBody.content);
      return;
    }

    if (url.pathname === "/api/question-pdf" && req.method === "POST") {
      const body = await readJsonBody(req);
      const user = await requireAuthenticatedUser(req);
      assertTrustedOrigin(req);
      await assertQuestionPdfAccess(body, user);
      const pdf = await buildQuestionPdf(body);
      res.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${pdf.filename}"`
      });
      res.end(Buffer.from(pdf.content));
      return;
    }

    serveStatic(url.pathname, res);
  } catch (error) {
    if (error.retryAfter) res.setHeader("Retry-After", String(error.retryAfter));
    sendJson(res, {
      error: error.status ? error.message : "Server error",
      ...(error.status && typeof error.code === "string" && { code: error.code }),
      ...(error.aiCoachQuota && { aiCoachQuota: error.aiCoachQuota }),
      ...((error.aiCoachQuota || error.quotaConsumed) && { quotaConsumed: error.quotaConsumed === true }),
      ...(error.quotaRefunded && { quotaRefunded: true })
    }, error.status || 500);
  }
}

if (require.main === module) {
  const server = http.createServer(handleRequest);
  server.listen(port, host, () => {
    console.log(`PaperLens full-stack server running at http://${host}:${port}`);
  });
}

module.exports = handleRequest;

function loadAppData() {
  const productionEntries = loadProductionWebEntries();
  const appData = {
    topicBank: sharedData.topicBank,
    sourceLibrary: sharedData.sourceLibrary,
    syllabusChecklists: sharedData.syllabusChecklists,
    syllabusChecklist: sharedData.syllabusChecklist,
    chapterOneSections: sharedData.chapterOneSections,
    paperSessions: sharedData.paperSessions,
    pastPaperQuestionBank: productionEntries
  };
  return appData;
}

function loadProductionWebEntries() {
  const indexPath = path.join(rootDir, "generated", "production-question-index.json");
  if (!fs.existsSync(indexPath)) throw new Error("Production website index is missing. Run npm run build:question-index.");
  const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  if (index.dataSource !== "PRODUCTION_CANONICAL" || !Array.isArray(index.entries)) {
    throw new Error("Website question index is not sourced from production canonical data.");
  }
  return index.entries;
}

function canonicalDisplayText(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function assertProductionConfiguration() {
  if (!isProduction) return;

  const missing = [];
  if (!process.env.DATABASE_URL) missing.push("DATABASE_URL");
  if (!process.env.SESSION_SECRET) missing.push("SESSION_SECRET");
  if (process.env.PUBLIC_BASE_URL && !publicOrigin?.startsWith("https://")) missing.push("PUBLIC_BASE_URL with an HTTPS origin");

  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length < 32) {
    missing.push("SESSION_SECRET with at least 32 characters");
  }

  if (missing.length) {
    const error = new Error(`Production configuration is incomplete: ${missing.join(", ")}`);
    error.code = "PAPERLENS_PRODUCTION_CONFIGURATION_INCOMPLETE";
    throw error;
  }
}

function analyzeMaterials(options = {}) {
  const paperFocus = options.paperFocus || "both";
  const threshold = Number(options.threshold || 70);
  const manual = String(options.manual || "").trim();
  const docs = data.sourceLibrary
    .filter((source) => source.paper === undefined || source.paper === "both" || paperFocus === "both" || source.paper === paperFocus)
    .map((source) => ({ ...source, kind: source.paper || "source" }));

  if (manual) {
    docs.push({ name: "Admin notes", kind: "manual", text: manual });
  }

  const paperText = docs.map((doc) => doc.text).join("\n");
  const syllabusText = data.sourceLibrary.map((doc) => doc.text).join("\n");
  const allText = docs.map((doc) => doc.text).join("\n");
  const totalSignals = countWords(allText);
  const results = data.topicBank
    .map((topic) => scoreTopic(topic, paperText, syllabusText, allText))
    .sort((a, b) => b.priority - a.priority);
  const checklist = buildChecklist(results, threshold);
  const coverage = results.filter((item) => item.totalHits > 0);

  return {
    docs,
    results,
    checklist,
    practicePrompts: checklist.slice(0, 6).map(practicePrompt),
    summary: {
      docCount: docs.length,
      wordCount: totalSignals,
      hotTopic: results[0] && results[0].priority ? results[0].name.split(" ")[0] : "-",
      coverageScore: coverage.length ? Math.round(coverage.reduce((sum, item) => sum + item.coverage, 0) / coverage.length) : 0
    }
  };
}

function scoreTopic(topic, paperText, syllabusText, allText) {
  const paperHits = countHits(paperText, topic.keywords);
  const syllabusHits = countHits(syllabusText, topic.keywords);
  const totalHits = countHits(allText, topic.keywords);
  const coverage = totalHits === 0 ? 0 : Math.min(100, Math.round((syllabusHits / Math.max(1, paperHits + syllabusHits)) * 150));
  const recurrenceBoost = Math.min(34, paperHits * 4);
  const priority = Math.min(100, Math.round(totalHits * 7 + recurrenceBoost));
  const matched = topic.keywords.filter((keyword) => new RegExp(`\\b${escapeRegExp(keyword)}\\b`, "i").test(allText));

  return {
    ...topic,
    paperHits,
    bookHits: syllabusHits,
    totalHits,
    coverage,
    priority,
    matched
  };
}

function buildChecklist(results, threshold) {
  return results
    .filter((topic) => topic.priority > 0)
    .slice(0, 12)
    .map((topic, index) => ({
      id: index + 1,
      topic: topic.name,
      priority: topic.priority,
      coverage: topic.coverage,
      status: topic.priority >= threshold ? "urgent" : topic.priority >= 45 ? "important" : "review",
      action: topic.focus,
      evidence: evidenceSentence(topic),
      keywords: topic.matched.slice(0, 7)
    }));
}

function knowledgeSearchIndex() {
  const syllabusEntries = Object.entries(data.syllabusChecklists).flatMap(([syllabusId, syllabus]) =>
    Object.entries(syllabus.papers).flatMap(([paper, chapters]) =>
      chapters.flatMap(chapter =>
        chapter.sections.flatMap(section => {
          const context = `${syllabus.label} · Paper ${paper.slice(-1)} · Chapter ${chapter.chapter}: ${chapter.title}`;
          const targetId = sectionId(section.code, syllabusId, paper);
          const sectionTitle = `${section.code.replace(/^\d{4}-/, "")} ${section.title}`;
          const sectionEntry = {
            title: sectionTitle,
            context,
            body: [...section.items, ...(SECTION_SEARCH_ALIASES[section.code] || [])].join(" "),
            targetId,
            matchType: "section"
          };
          const itemEntries = section.items.map((item, index) => ({
            title: item.split(":")[0],
            context: `${context} · ${sectionTitle}`,
            body: item,
            targetId,
            matchType: `knowledge-${index + 1}`
          }));
          return [sectionEntry, ...itemEntries];
        })
      )
    )
  );

  const chapterOneEntries = data.chapterOneSections.map((section) => ({
    title: section.title,
    context: `Chapter 1 extended guide - ${section.tag}`,
    body: `${section.summary} ${section.bullets.join(" ")} ${section.terms.join(" ")}`,
    targetId: chapterOneId(section.number)
  }));

  const topicEntries = data.topicBank.map((topic) => ({
    title: topic.name,
    context: "Revision analyzer topic bank",
    body: `${topic.focus} ${topic.keywords.join(" ")}`,
    targetId: "paper-1-checklist"
  }));

  return [...syllabusEntries, ...chapterOneEntries, ...topicEntries].map(entry => {
    const searchText = normalizeTopicText(`${entry.title} ${entry.context} ${entry.body}`);
    return { ...entry, searchText, tokens: [...new Set(searchText.split(" ").filter(token => token !== "."))] };
  });
}

function findKnowledgeMatches(query) {
  if (!query.trim()) return [];
  if (!knowledgeSearch) {
    const entries = knowledgeSearchIndex();
    const df = new Map();
    for (const entry of entries) for (const term of entry.tokens) df.set(term, (df.get(term) || 0) + 1);
    knowledgeSearch = { entries, vocabulary: createQueryVocabulary(df, entries, entry => [entry.searchText]) };
  }
  const { entries, vocabulary } = knowledgeSearch;
  const resolved = vocabulary.resolve(query);
  const phrase = normalizeTopicText(resolved.query);
  const terms = [...new Set(searchTokens(phrase))];
  if (!terms.length) return [];
  const groupedTerms = new Set(resolved.groups.flatMap(({ canonical }) => searchTokens(canonical)));

  return entries.flatMap(entry => {
    if (!vocabulary.matchesGroups(entry, resolved.groups)) return [];
    const overlap = terms.filter(term => groupedTerms.has(term) || entry.tokens.includes(term)).length;
    if (overlap < Math.ceil(terms.length * 2 / 3)) return [];
    const exactPhrase = ` ${entry.searchText} `.includes(` ${phrase} `);
    const titleMatch = ` ${normalizeTopicText(entry.title)} `.includes(` ${phrase} `);
    const score = (exactPhrase ? 80 : 0) + (titleMatch ? 30 : 0) +
      20 * overlap / terms.length + (entry.matchType === "section" ? 4 : 0);
    return [{ ...entry, isExact: exactPhrase || resolved.groups.length > 0, score: Math.round(score) }];
  }).sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
}

function practicePrompt(item) {
  const command = {
    "Algorithms and problem solving": "Create a trace table for a loop-based algorithm, then explain the final output.",
    "Programming constructs": "Write pseudocode for a small validation routine using selection and iteration.",
    Databases: "Design a table with suitable fields and keys, then write one query that filters the records.",
    "Boolean logic": "Draw the truth table for a compound logic statement and simplify the output pattern.",
    Networks: "Compare two network setups for a school and justify the safer option.",
    "Cyber security": "Identify threats in a login scenario and recommend controls with reasons."
  }[item.topic];

  return command || `Write an exam-style answer that explains ${item.topic.toLowerCase()} in a practical scenario, using precise technical vocabulary.`;
}

function exportChecklist(checklist, format) {
  if (format === "md" || format === "markdown") {
    return {
      filename: "paperlens-checklist.md",
      type: "text/markdown; charset=utf-8",
      content: ["# CAIE Computer Science Revision Checklist", "", ...checklist.map((item) => `- [ ] **${item.topic}** (${item.status}, ${item.priority}%) - ${item.action} Evidence: ${item.evidence}`)].join("\n")
    };
  }

  if (format === "csv") {
    const rows = [["topic", "status", "priority", "coverage", "action", "evidence"]];
    checklist.forEach((item) => rows.push([item.topic, item.status, item.priority, item.coverage, item.action, item.evidence]));
    return {
      filename: "paperlens-checklist.csv",
      type: "text/csv; charset=utf-8",
      content: rows.map((row) => row.map(csvCell).join(",")).join("\n")
    };
  }

  return {
    filename: "paperlens-checklist.json",
    type: "application/json; charset=utf-8",
    content: JSON.stringify(checklist, null, 2)
  };
}

async function questionFinderAccess(user = null) {
  if (!user) {
    return {
      loggedIn: false,
      purchased: false,
      hasPaidEntitlement: false,
      hasFullAccess: false,
      betaMode: publicBetaMode,
      aiCoachQuota: await getAiCoachQuota(null),
      trialLimit: questionFinderTrialLimit,
      used: 0,
      trialUsed: 0,
      remaining: 0,
      trialRemaining: 0,
      canSearch: false
    };
  }

  const state = await getQuestionFinderAccessState(user.id, {
    trialLimit: questionFinderTrialLimit
  });
  const hasFullAccess = state.hasPaidEntitlement || publicBetaMode;
  return {
    loggedIn: true,
    purchased: state.hasPaidEntitlement,
    hasPaidEntitlement: state.hasPaidEntitlement,
    hasFullAccess,
    betaMode: publicBetaMode,
    aiCoachQuota: await getAiCoachQuota(user.id, { hasPaidEntitlement: state.hasPaidEntitlement }),
    trialLimit: questionFinderTrialLimit,
    used: state.trialUsed,
    trialUsed: state.trialUsed,
    remaining: hasFullAccess ? null : state.trialRemaining,
    trialRemaining: state.trialRemaining,
    canSearch: hasFullAccess || state.canSearch
  };
}

function accessAccount(user, access) {
  if (!user) return null;
  const { id, username } = publicUser(user);
  const { purchased, betaMode, hasPaidEntitlement, hasFullAccess, aiCoachQuota } = access;
  return { id, username, purchased, betaMode, hasPaidEntitlement, hasFullAccess, aiCoachQuota };
}

async function questionFinderSelection(body) {
  const query = String(body.query || "").trim();
  let syllabusIds = normaliseSyllabusIds(body.syllabusIds);
  if (!query) throwHttpError("Enter a knowledge point.", 400);
  if (query.length > 500) throwHttpError("Keep the search query under 500 characters.", 400);
  if (!syllabusIds.length) throwHttpError("Select at least one syllabus.", 400);

  let paperNumbers = normalisePaperNumbers(body.paperNumbers);
  if (body.paperNumbers !== undefined && !syllabusIds.includes("caie-as-a-level-9618") &&
      paperNumbers.some(number => number > 2)) throwHttpError("Papers 3 and 4 require AS & A Level 9618.", 400);
  const questionId = canonicalQuestionIdentifier(query);
  const exact = questionFinderIdPattern.test(questionId);
  const lookup = exact ? questionId : query;
  const sectionKey = body.sectionKey;
  let sectionRows;
  if (sectionKey !== undefined) {
    if (typeof sectionKey !== "string" ||
        !/^(caie-igcse-0478|caie-as-a-level-9618):paper[1-4]:(?:9618-)?[0-9]+(?:\.[0-9]+)*$/.test(sectionKey)) {
      throwHttpError("Choose a verified chapter.", 400);
    }
    const [syllabus, paper, code] = sectionKey.split(":");
    const curriculum = sharedData.syllabusChecklists[syllabus]?.papers[paper];
    if (!curriculum?.some(chapter => chapter.sections.some(section => section.code === code))) {
      throwHttpError("No verified chapter matches this selection.", 400);
    }
    const candidate = await phaseBCandidate();
    if (!candidate) throwHttpError("Chapter practice is temporarily unavailable.", 503);
    sectionRows = candidate.sections[sectionKey] || emptySectionRows;
    syllabusIds = syllabusIds.filter(id => id === syllabus);
    paperNumbers = paperNumbers.filter(number => number === Number(paper.slice(-1)));
  }
  return {
    query, lookup, syllabusIds, paperNumbers, exact, sectionKey, sectionRows,
    key: questionFinderSearchKey(lookup, syllabusIds, paperNumbers, sectionKey)
  };
}

async function questionFinderResults(selection) {
  const { lookup, syllabusIds, paperNumbers, exact, sectionRows } = selection;
  const rag = await ragIndex();
  const candidate = rag && !exact ? await phaseBCandidate() : null;
  if (sectionRows) return findSectionMatches(rag, selection, candidate);
  const found = rag
    ? await findCanonicalMatches(rag, lookup, syllabusIds, paperNumbers, exact, candidate)
    : findLegacyFinderMatches(lookup, syllabusIds, paperNumbers, exact);
  if (rag && (found.matches.length || found.recommendations.length)) {
    const candidate = await phaseBCandidate();
    if (candidate) {
      for (const match of [...found.matches, ...found.recommendations]) {
        match.sectionKeys = candidate.sectionKeysFor(match.id, match.selectedScopeId || match.matchedScopeId);
      }
    }
  }
  return found;
}

function finderResultsPayload(found, access, searchId = null, trialConsumed = false) {
  return { ...found, trialConsumed, searchId, access };
}

function recordFinderSearch(found, { key, query, syllabusIds }, userId) {
  return questionSearchStore.recordQuestionSearchWithQuota({
    userId,
    key,
    query: normaliseSearchText(query),
    syllabusIds,
    questionIds: found.matches.map((match) => match.id),
    resultCount: found.matches.length,
    trialLimit: questionFinderTrialLimit
  });
}

async function searchQuestionFinder(body = {}, user = null) {
  const selection = await questionFinderSelection(body);
  const found = await questionFinderResults(selection);
  if (!user || publicBetaMode || !found.matches.length ||
      (found.matches.length === 1 && found.matches[0].assessmentStatus === "WITHDRAWN_BY_SCHEME")) {
    return finderResultsPayload(found, await questionFinderAccess(user));
  }

  const dbUser = await userStore.findUserById(user.id);
  if (!dbUser) throwHttpError("Log in to use your two free Question Finder searches.", 401);
  const recorded = await recordFinderSearch(found, selection, dbUser.id);
  return finderResultsPayload(found, await questionFinderAccess(dbUser), recorded.search.id, recorded.trialConsumed);
}

function trialQuestionIds(searches) {
  return [...new Set(searches.filter(search => search.source === questionSearchStore.TRIAL_SEARCH_SOURCE)
    .flatMap(search => search.questionIds || []).map(canonicalQuestionIdentifier))];
}

function finderMatchInSelection(match, { syllabusIds, paperNumbers, sectionRows }) {
  const row = sectionRows?.find(item => item.questionId === match.id && item.scopeId === match.selectedScopeId);
  return syllabusIds.includes(match.syllabusId) && paperNumbers.includes(row?.studyPaperNumber ?? match.paperNumber);
}

function historyQuestion(index, id) {
  if (!questionFinderIdPattern.test(id)) return null;
  const summary = index.getQuestionSummary(id);
  return summary && summary.scopeId === summary.questionId && !summary.withdrawn ? summaryMatch(summary) : null;
}

async function unlockedQuestionFinder(user) {
  const [searches, access] = await Promise.all([questionFinderSearches(user), questionFinderAccess(user)]);
  const ids = trialQuestionIds(searches.slice().reverse());
  if (!ids.length) return { matches: [], access };
  const index = await ragIndex();
  if (!index) throwHttpError("The verified question index is temporarily unavailable.", 503);
  const matches = ids.flatMap(id => {
    const match = historyQuestion(index, id);
    if (!match) return [];
    const { syllabusId, paper, paperNumber, ref, source, question } = match;
    return [{ id, syllabusId, paper, paperNumber, ref, source, question: String(question || "").slice(0, 240) }];
  });
  return { matches, access };
}

async function finderReplayAccess(user) {
  const [searches, access] = await Promise.all([questionFinderSearches(user), questionFinderAccess(user)]);
  return { searches, access, unlocked: new Set(trialQuestionIds(searches)) };
}

async function restoreSavedFinderSearch(saved, selection, targetMatch, { access, unlocked }) {
  const index = await ragIndex();
  const ids = [...new Set((saved.questionIds || []).map(canonicalQuestionIdentifier))];
  const matches = ids.flatMap(id => {
    if (!access.hasFullAccess && !unlocked.has(id)) return [];
    let match;
    if (id === targetMatch.id) match = targetMatch;
    else if (selection.sectionRows) {
      const scoped = index.getSectionQuestion(selection.sectionRows, id, selection.lookup);
      if (scoped && !scoped.withdrawn) match = sectionCatalogueQuestion(scoped, selection.sectionKey);
    } else match = historyQuestion(index, id);
    return match && match.assessmentStatus !== "WITHDRAWN_BY_SCHEME" && finderMatchInSelection(match, selection) ? [match] : [];
  });
  if (!matches.some(match => match.id === targetMatch.id)) {
    throwHttpError("That question is no longer available in this saved search.", 403);
  }

  const visible = matches.slice(0, questionFinderResultLimit);
  const truncated = matches.length > questionFinderResultLimit;
  // An older saved search can contain more IDs. Keep its clicked card in the
  // restored view without changing the questions that the trial unlocked.
  if (!visible.includes(targetMatch)) visible[visible.length - 1] = targetMatch;

  if (!selection.sectionRows) {
    const candidate = await phaseBCandidate();
    if (candidate) {
      for (const match of visible) match.sectionKeys = candidate.sectionKeysFor(match.id, match.selectedScopeId);
    }
  }
  return finderResultsPayload({
    matches: visible, recommendations: [], truncated,
    ...(selection.sectionKey && { sectionKey: selection.sectionKey })
  }, access, saved.id);
}

async function resumeQuestionFinder(body, user) {
  const selection = await questionFinderSelection(body);
  const scopeId = canonicalQuestionIdentifier(body.questionId || "");
  if (!questionFinderIdPattern.test(scopeId)) throwHttpError("Choose a question from your original search.", 400);
  let target;
  if (selection.sectionRows) {
    const index = await ragIndex();
    target = index.getSectionQuestion(selection.sectionRows, scopeId, selection.lookup);
    if (!target || target.withdrawn) throwHttpError("That question is no longer available in this chapter.", 403);
    if (selection.exact && index.getSectionQuestion(selection.sectionRows, selection.lookup, selection.lookup)?.scopeId !== target.scopeId) {
      throwHttpError("That question or part does not match your original search.", 403);
    }
  } else {
    if (selection.exact && selection.lookup !== scopeId) {
      throwHttpError("That question or part does not match your original search.", 403);
    }
    target = await canonicalQuestion(scopeId, true);
  }
  const targetMatch = selection.sectionRows
    ? sectionCatalogueQuestion(target, selection.sectionKey)
    : scopedCatalogueQuestion(target);
  if (!finderMatchInSelection(targetMatch, selection)) {
    throwHttpError("That question is no longer available in this search.", 403);
  }

  const replay = await finderReplayAccess(user);
  const { searches, access, unlocked } = replay;
  const saved = searches.find(search => search.key === selection.key);
  if (saved) return restoreSavedFinderSearch(saved, selection, targetMatch, replay);

  const found = await questionFinderResults(selection);
  const targetId = targetMatch.id;
  const selected = found.matches.find(match => canonicalQuestionIdentifier(match.id) === targetId);
  if (!selected || (selection.sectionRows && selected.selectedScopeId !== target.scopeId)) {
    throwHttpError("That question or part is no longer available in this search.", 403);
  }
  Object.assign(selected, targetMatch);
  if (access.hasFullAccess) return finderResultsPayload(found, access);
  if (target.withdrawn || unlocked.has(targetId)) {
    const entitled = match => match.id === targetId || unlocked.has(canonicalQuestionIdentifier(match.id));
    return finderResultsPayload({
      ...found, matches: found.matches.filter(entitled),
      recommendations: found.recommendations.filter(entitled),
      truncated: false
    }, access);
  }

  const recorded = await recordFinderSearch(found, selection, user.id);
  if (!recorded.search.createdNew) {
    return restoreSavedFinderSearch(recorded.search, selection, targetMatch, await finderReplayAccess(user));
  }
  return finderResultsPayload(found, await questionFinderAccess(user), recorded.search.id, recorded.trialConsumed);
}

async function assertQuestionPdfAccess(body = {}, user) {
  if (publicBetaMode && user) return;
  const access = await getQuestionFinderAccessState(user.id, {
    trialLimit: questionFinderTrialLimit
  });
  if (access.hasPaidEntitlement) return;

  const requestedIds = Array.isArray(body.questionIds) ? body.questionIds.map(canonicalQuestionIdentifier) : [];
  const allowedIds = new Set(trialQuestionIds(await questionFinderSearches(user)));
  if (!requestedIds.length || requestedIds.some((id) => !allowedIds.has(id))) {
    throwHttpError("These questions are not part of one of your free searches.", 403);
  }
}

async function assertQuestionPreviewAccess(questionId, user) {
  if (publicBetaMode && user) return;
  const access = await getQuestionFinderAccessState(user.id, {
    trialLimit: questionFinderTrialLimit
  });
  if (access.hasPaidEntitlement) return;
  const allowedIds = new Set(trialQuestionIds(await questionFinderSearches(user)));
  if (!allowedIds.has(canonicalQuestionIdentifier(questionId))) throwHttpError("This question is not part of one of your free searches.", 403);
}

function canonicalQuestionIdentifier(value) {
  const id = String(value).trim().toUpperCase();
  const slash = id.match(/^(0478|9618)\/([1-4][1-3])\/(F\/M|M\/J|O\/N)\/(?:20)?(\d{2})\s+(Q[1-9]\d*)((?:\s*\([A-Z0-9]+\)|-[A-Z0-9]+)*)$/);
  if (slash) {
    const [, syllabus, component, session, year, question, rawPath] = slash;
    const season = { "F/M": "M", "M/J": "S", "O/N": "W" }[session];
    const leafPath = rawPath.replace(/\s*\(([A-Z0-9]+)\)/g, "-$1");
    return `${syllabus}-${season}${year}-QP-${component}-${question}${leafPath}`;
  }
  const legacy = id.match(/^(0478|9618)-(?:19|20)([0-9]{2})-(FM|MJ|ON)-([0-9]{2})-(Q[0-9]+(?:-[A-Z0-9]+)*)$/);
  if (!legacy) return id;
  const [, syllabus, year, session, component, question] = legacy;
  const season = { FM: "M", MJ: "S", ON: "W" }[session];
  return [syllabus, season + year, "QP", component, question].join("-");
}

function questionById(id) {
  const canonical = canonicalQuestionIdentifier(id);
  return questionSearchIndex().find(question => canonicalQuestionIdentifier(question.id) === canonical) || null;
}

async function readinessChecks() {
  const index = await ragIndex().catch(() => null);
  const checks = { ragIndex: index ? "ok" : "failed" };
  // Serving can fall back to frozen content. Readiness must report a failed overlay.
  let phaseB;
  if (phaseBEnabled()) {
    phaseB = index && await phaseBCandidate().catch(() => null);
    checks.phaseB = !index ? "blocked" : phaseB ? "ok" : "failed";
  }
  if (process.env.PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256) {
    checks.special = !index || checks.phaseB === "failed" ? "blocked"
      : await specialQuestionOverlay(phaseB) ? "ok" : "failed";
  }
  try {
    const db = database.getPrisma();
    checks.database = db && (await db.$queryRaw`SELECT 1`).length ? "ok" : "failed";
  } catch {
    checks.database = "failed";
  }
  return checks;
}

async function ragIndex() {
  if (!process.env.PAPERLENS_RAG_INDEX_DIR && !isProduction && !fs.existsSync(ragIndexDirectory)) return null;
  if (!ragIndexPromise) {
    ragIndexPromise = Promise.resolve().then(() => loadProductionRagIndex({
      directory: ragIndexDirectory,
      baselinePath: ragBaselinePath,
      embeddingProvider: loadEmbeddingProvider(process.env.RAG_EMBEDDING_PROVIDER_MODULE, rootDir)
    })).catch(() => {
      ragIndexPromise = undefined;
      throwHttpError("The verified question index is temporarily unavailable.", 503);
    });
  }
  return ragIndexPromise;
}

async function canonicalQuestion(id, required = false) {
  const index = await ragIndex();
  if (required && !index) throwHttpError("The verified question index is temporarily unavailable.", 503);
  const match = await index?.getQuestion(canonicalQuestionIdentifier(id));
  if (required && !match) throwHttpError("Question not found.", 404);
  return match ?? null;
}

function phaseBEnabled() {
  const mode = process.env.PAPERLENS_PHASE_B_OVERLAY;
  return mode === "enabled" || (mode === undefined && !isProduction && Boolean(process.env.PAPERLENS_UI_CANDIDATE_DIR));
}

async function phaseBCandidate() {
  if (!phaseBEnabled()) return null;
  if (process.env.PAPERLENS_PHASE_B_OVERLAY === "enabled") {
    bundledOverlayPromise ??= loadBundledPhaseBOverlay().catch(error => {
      bundledOverlayPromise = undefined;
      throw error;
    });
    return bundledOverlayPromise;
  }
  const directory = process.env.PAPERLENS_UI_CANDIDATE_DIR;
  if (!localCandidatePromise) {
    localCandidatePromise = Promise.resolve().then(async () => loadPhaseBCandidate({
      directory, manifestSha256: process.env.PAPERLENS_UI_CANDIDATE_SHA256, index: await ragIndex(),
    })).catch(() => {
      localCandidatePromise = undefined;
      throwHttpError("The local presentation candidate could not be verified.", 503);
    });
  }
  return localCandidatePromise;
}

async function loadBundledPhaseBOverlay() {
  const index = await ragIndex();
  try {
    if (index) return await loadPhaseBRelease({ index });
  } catch {
    console.warn("Phase B bundled overlay unavailable. Using frozen question presentation.");
  }
  return null;
}

function paperCatalogueLabel({ syllabusCode, component, session, year }) {
  const season = { FM: "F/M", MJ: "M/J", ON: "O/N" }[session];
  return [syllabusCode, component, season, String(year).slice(-2)].join("/");
}

function catalogueQuestion(record) {
  const { questionId, syllabusId, syllabusCode, year, session, component, questionReference } = record.identity;
  const paper = paperCatalogueLabel({ syllabusCode, component, session, year });
  const scope = record.content.subQuestionStructure[0];
  const notice = removalNotice(record);
  const withdrawn = record.content.subQuestionStructure
    .flatMap(item => item.markScheme?.entries || []).filter(entry => entry.assessmentStatus === "WITHDRAWN_BY_SCHEME");
  return {
    id: questionId, syllabusId, syllabus: syllabusCode, year, component,
    paperNumber: Number(component[0]), source: `${paper} Q${questionReference}`, paper,
    ref: `Q${questionReference}`,
    question: scope.prompt || record.content.questionText.slice(0, 380),
    knowledge: record.metadata.topic || "Computer Science",
    sourceReferences: record.sourceReferences,
    assessmentStatus: notice || withdrawn.length ? "WITHDRAWN_BY_SCHEME" : "ASSESSABLE",
    ...(notice || withdrawn.length ? { officialNotice: notice || withdrawn.flatMap(entry => entry.answerText).join("\n") } : {})
  };
}

function summaryMatch(summary, score, detail = {}) {
  const { identity, questionText, sourceReferences, assessmentStatus, officialNotice } = summary;
  const { questionId, syllabusId, syllabusCode, component, questionReference, session, year } = identity;
  const paper = paperCatalogueLabel({ syllabusCode, component, session, year });
  return {
    id: questionId, syllabusId, paperNumber: Number(component[0]), paper, ref: `Q${questionReference}`,
    source: `${paper} Q${questionReference}`, question: questionText || "", score,
    knowledge: "Computer Science",
    sourceReferences: detail.matchedPages?.length ? {
      ...sourceReferences, questionPaper: referenceAtPages(sourceReferences.questionPaper, detail.matchedPages)
    } : sourceReferences,
    assessmentStatus, officialNotice,
    ...(detail.excerpt && {
      excerpt: detail.excerpt,
      matchedScopeId: detail.matchedScopeId,
      matchedReference: detail.matchedReference,
      matchedMarks: detail.matchedMarks
    })
  };
}

function scopedCatalogueQuestion(result) {
  const match = catalogueQuestion(result.record);
  const scope = result.record.content.subQuestionStructure.find(item => item.questionId === result.scopeId);
  return {
    ...match,
    selectedScopeId: result.scopeId,
    sourceReferences: scopedSourceReferences(result.record, result.scopeId),
    ...(scope?.prompt && { excerpt: scope.prompt, matchedReference: scope.printedReference, matchedMarks: scope.marks })
  };
}

function sectionCatalogueQuestion(result, sectionKey, excerpt) {
  const match = scopedCatalogueQuestion(result);
  const scope = result.record.content.subQuestionStructure.find(item => item.questionId === result.scopeId);
  const question = excerpt || String(scope?.prompt || "").slice(0, 420);
  return {
    ...match, question, excerpt: question, matchedScopeId: result.scopeId,
    matchedReference: scope?.printedReference, matchedMarks: scope?.marks, sectionKeys: [sectionKey]
  };
}

async function findSectionMatches(index, selection, candidate) {
  const { lookup, syllabusIds, paperNumbers, exact, sectionKey, sectionRows } = selection;
  const empty = { sectionKey, matches: [], recommendations: [], truncated: false };
  if (!sectionRows.length || !syllabusIds.length || !paperNumbers.length) return empty;
  if (exact) {
    const result = index.getSectionQuestion(sectionRows, lookup, lookup);
    if (!result || result.withdrawn) return empty;
    const match = sectionCatalogueQuestion(result, sectionKey);
    return finderMatchInSelection(match, selection) ? { ...empty, matches: [{ ...match, isExact: true }] } : empty;
  }
  const found = await searchStudyFinder(index, candidate, lookup, {
    sectionRows, sectionKey, filters: { syllabusIds, paperNumbers }, limit: questionFinderResultLimit
  });
  if (found.suggestedSections) return { ...empty, suggestedSections: found.suggestedSections };
  const display = hit => {
    const result = index.getSectionQuestion(sectionRows, hit.scopeId, lookup);
    return { ...sectionCatalogueQuestion(result, sectionKey, hit.excerpt), score: hit.score };
  };
  return { sectionKey, matches: found.matches.map(display), recommendations: found.recommendations.map(display), truncated: found.truncated };
}

async function findCanonicalMatches(index, query, syllabusIds, paperNumbers, exact, candidate) {
  if (!paperNumbers.length) return { matches: [], recommendations: [], truncated: false };
  if (exact) {
    const result = index.getQuestion(query);
    if (!result) return { matches: [], recommendations: [], truncated: false };
    const match = scopedCatalogueQuestion(result);
    const matches = finderMatchInSelection(match, { syllabusIds, paperNumbers }) ? [{ ...match, isExact: true }] : [];
    return { matches, recommendations: [], truncated: false };
  }
  const { matches, recommendations, truncated, suggestedSections } = await searchStudyFinder(index, candidate, query, {
    filters: { syllabusIds, paperNumbers }, limit: questionFinderResultLimit
  });
  const display = hit => hit.sectionKey
    ? sectionCatalogueQuestion(index.getQuestion(hit.scopeId), hit.sectionKey)
    : summaryMatch(hit.summary, hit.score, hit);
  return { matches: matches.map(display), recommendations: recommendations.map(display), truncated,
    ...(suggestedSections?.length && { suggestedSections }) };
}

function findLegacyFinderMatches(query, syllabusIds, paperNumbers, exact) {
  const eligible = entry => syllabusIds.includes(entry.syllabusId) && paperNumbers.includes(entry.paperNumber);
  const empty = { matches: [], recommendations: [], truncated: false };
  if (exact) {
    const entry = questionById(query);
    return entry && !withdrawnIds.has(canonicalQuestionIdentifier(entry.id)) && eligible(entry) ? { ...empty, matches: [{ ...entry, isExact: true }] } : empty;
  }
  const terms = [...new Set(searchTokens(query))];
  const vocabulary = new Set(questionSearchIndex().filter(eligible).flatMap(entry => entry.tokens));
  if (!terms.length || terms.filter(term => vocabulary.has(term)).length < Math.ceil(terms.length * 2 / 3)) return empty;
  const matches = findQuestionMatches(query, syllabusIds, paperNumbers);
  return { ...empty, matches: matches.slice(0, questionFinderResultLimit), truncated: matches.length > questionFinderResultLimit };
}

function referenceAtPages(reference, scopePages) {
  const pages = reference?.pages.filter(page => scopePages.includes(page));
  return pages?.length ? { ...reference, pages, pageStart: pages[0], pageEnd: pages.at(-1) } : null;
}

function scopedSourceReferences(record, scopeId) {
  const references = record.sourceReferences;
  if (!scopeId || scopeId === record.identity.questionId) return references;
  const scope = record.content.subQuestionStructure.find(item => item.questionId === scopeId);
  return {
    questionPaper: referenceAtPages(references.questionPaper, scope.physicalPages),
    markScheme: referenceAtPages(references.markScheme, (scope.markScheme?.entries || []).flatMap(entry => entry.sourcePages))
  };
}

function passiveQuestionSections(candidate, index, includeExcerpt) {
  const cached = passiveSectionCache.get(candidate) || {};
  const variant = includeExcerpt ? "withExcerpt" : "references";
  if (cached[variant]) return cached[variant];
  const chapters = Object.fromEntries(Object.entries(candidate.sections).map(([key, rows]) => [key, rows.map(row => {
    const result = index.getQuestion(row.scopeId);
    const scope = result?.record.content.subQuestionStructure.find(item => item.questionId === row.scopeId);
    if (!scope || result.record.identity.questionId !== row.questionId || result.withdrawn) {
      throw new Error("Chapter card does not bind a verified question and scope");
    }
    const prompt = includeExcerpt
      ? (scope.prompt?.trim() || result.record.content.questionText || "").replace(/\s+/g, " ").trim()
      : "";
    const characters = Array.from(prompt);
    const excerpt = characters.length <= 180 ? prompt
      : characters.slice(0, 179).join("").replace(/\s+\S*$/, "") + "…";
    const refs = scopedSourceReferences(result.record, row.scopeId);
    const source = reference => reference ? { url: reference.url, pages: reference.pages } : null;
    return {
      ...row, marks: scope.marks, printedReference: scope.printedReference,
      ...(includeExcerpt && { excerpt }),
      questionPaperPages: refs.questionPaper?.pages || [], markSchemePages: refs.markScheme?.pages || [],
      sourceReferences: { questionPaper: source(refs.questionPaper), markScheme: source(refs.markScheme) }
    };
  })]));
  cached[variant] = chapters;
  passiveSectionCache.set(candidate, cached);
  return chapters;
}

async function specialQuestionOverlay(phaseB) {
  const manifestSha256 = process.env.PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256;
  if (!manifestSha256) return null;
  specialOverlayPromise ??= Promise.resolve().then(async () => loadSpecialQuestionOverlay({
    directory: path.join(rootDir, SPECIAL_OVERLAY_DIRECTORY), manifestSha256,
    index: await ragIndex(),
    renderedFlowFor: record => phaseB?.renderedFlowFor(record) || record.content.subQuestionStructure[0].renderedFlow,
  })).catch(() => {
    console.warn("Special question overlay unavailable. Using the verified question presentation.");
    return null;
  });
  return specialOverlayPromise;
}

const figureURL = (questionId, nodeId) =>
  `/api/question-figure?${new URLSearchParams({ questionId, nodeId })}`;

async function viewCanonicalQuestion(questionId, user) {
  const { record, scopeId, withdrawn } = await canonicalQuestion(questionId, true);
  const question = catalogueQuestion(record);
  if (!withdrawn) await assertQuestionPreviewAccess(question.id, user);
  const [root, ...leaves] = record.content.subQuestionStructure;
  const presentationCandidate = await phaseBCandidate();
  const special = (await specialQuestionOverlay(presentationCandidate))?.presentationFor(question.id);
  const displayedFlow = special?.renderedFlow || presentationCandidate?.renderedFlowFor(record) || root.renderedFlow;
  const sourceStructures = special?.structures || root.semanticNodes;
  const structures = sourceStructures.map(node => node.visualAsset && node.assetSha256
    ? { ...node, visualAssetUrl: figureURL(question.id, node.nodeId) }
    : node);
  const view = {
    ...question,
    selectedScopeId: scopeId,
    selectedSourceReferences: scopedSourceReferences(record, scopeId),
    ...(presentationCandidate && { sectionKeys: presentationCandidate.sectionKeysFor(record.identity.questionId, scopeId) }),
    renderingContract: {
      renderedFlow: displayedFlow,
      structures,
      ...(special?.batch1MarkScheme?.length && { batch1MarkScheme: special.batch1MarkScheme }),
      ...(special?.batch2MarkScheme?.length && { batch2MarkScheme: special.batch2MarkScheme }),
    },
    assessmentScopes: (leaves.length ? leaves : [root]).map(({ semanticNodes, renderedFlow, ...scope }) => {
      const evidence = resolveEvidence(record, scope.questionId, "grade");
      const policy = objectivePolicy(record, displayedFlow, evidence, sourceStructures);
      return {
        ...scope,
        ...presentationCandidate?.studyScopeFor?.(scope.questionId),
        gradingStatus: evidence.status,
        ...(policy && { objectiveCheck: true, gradingMode: "local_objective" }),
        ...((policy?.hint || precomputedHint(evidence)) && { freeHint: true }),
        ...(precomputedExplanation(evidence) && { freeSteps: true }),
        ...(policy?.kind === "conversionSum" && {
          additionWorksheet: { first: policy.operands[0], denary: policy.denary }
        }),
        ...(evidence.status === VISUAL_REQUIRED && { visualEvidence: evidence.visualEvidence })
      };
    })
  };
  // Fingerprint the displayed content, independent of which part opened the viewer.
  const contentVersion = jsonDigest([question, view.renderingContract, view.assessmentScopes]).slice(0, 16);
  for (const scope of view.assessmentScopes) {
    const refs = scopedSourceReferences(record, scope.questionId);
    scope.reportSource = {
      course: question.syllabus, questionId: question.id, scopeId: scope.questionId,
      questionPages: refs.questionPaper?.pages || [], markSchemePages: refs.markScheme?.pages || [],
      contentVersion
    };
  }
  return view;
}

function accountSupportRequest(body) {
  const contactEmail = typeof body?.contactEmail === "string" && normaliseEmail(body.contactEmail);
  if (!contactEmail || contactEmail.length > 254 || !isValidEmail(contactEmail) ||
      !["recovery", "signup", "access_code"].includes(body.category) || Object.keys(body).length !== 2) {
    throwHttpError("Choose a support category and enter a valid contact email.", 400);
  }
  return { category: body.category, contactEmail };
}

async function questionIssue(body, user) {
  const { category, description, source } = body || {};
  if (!["layout", "interaction", "grading", "section", "other"].includes(category) ||
      typeof description !== "string" || !description.trim() || description.length > 500 ||
      typeof source?.questionId !== "string" || !questionFinderIdPattern.test(source.questionId) ||
      typeof source.scopeId !== "string" || Object.keys(body).length !== 3) {
    throwHttpError("Check the category, question and description.", 400);
  }
  // Reuse the viewer's access and source checks. Never store client-supplied provenance.
  const question = await viewCanonicalQuestion(source.questionId, user);
  const scope = question.assessmentScopes.find(item => item.questionId === source.scopeId);
  if (!scope || !isDeepStrictEqual(source, scope.reportSource)) {
    throwHttpError("Reopen the question to check the current source before reporting.", 409);
  }
  return { category, description: description.trim(), source: scope.reportSource };
}

async function saveSupportRequest(data) {
  if (runtimeEnvironment !== "local-development" || database.isDatabaseConfigured()) {
    const db = database.getPrisma();
    if (!db) throwHttpError("Support is temporarily unavailable.", 503);
    const request = await db.supportRequest.create({ data, select: { id: true } });
    return request.id;
  }
  const id = crypto.randomUUID();
  await fs.promises.mkdir(dataDir, { recursive: true });
  await fs.promises.appendFile(path.join(dataDir, "support-requests.jsonl"),
    JSON.stringify({ id, ...data, createdAt: new Date() }) + "\n", { mode: 0o600 });
  return id;
}

async function sendQuestionFigure(res, parameters, user) {
  const questionId = String(parameters.get("questionId") || "");
  const nodeId = String(parameters.get("nodeId") || "");
  const { record, withdrawn } = await canonicalQuestion(questionId, true);
  if (!withdrawn) await assertQuestionPreviewAccess(record.identity.questionId, user);
  const id = record.identity.questionId;
  const special = process.env.PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256
    ? await specialQuestionOverlay(await phaseBCandidate()) : null;
  const asset = special?.assetFor(id, nodeId) || await (await ragIndex()).getQuestionAsset({ questionId: id, nodeId });
  if (!asset) throwHttpError("Question image not found.", 404);
  res.writeHead(200, {
    "Content-Type": asset.contentType,
    "Cache-Control": "private, max-age=300",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(asset.bytes);
}

async function similarCanonicalQuestions(questionId, user) {
  const { record, withdrawn } = await canonicalQuestion(questionId, true);
  if (withdrawn) return [];
  await assertQuestionPreviewAccess(record.identity.questionId, user);
  return (await (await ragIndex()).search(record.content.questionText, {
    filters: { syllabusIds: [record.identity.syllabusId] },
    excludeQuestionId: record.identity.questionId,
    limit: 8
  })).map(({ summary, score }) => summaryMatch(summary, score));
}

async function reviewCanonicalQuestion(body, user, task) {
  const questionId = String(body.questionId || "");
  const { record, scopeId: originalScope, withdrawn } = await canonicalQuestion(questionId, true);
  const question = catalogueQuestion(record);
  if (withdrawn) {
    return {
      ok: false, status: "WITHDRAWN_BY_SCHEME", questionId: question.id, scopeId: originalScope,
      officialNotice: question.officialNotice, sourceReferences: question.sourceReferences
    };
  }
  await assertQuestionPreviewAccess(question.id, user);
  const leafId = canonicalQuestionIdentifier(body.scopeId || originalScope || question.id);
  const scope = { questionId: question.id, scopeId: leafId };
  if (originalScope && originalScope !== question.id && leafId !== originalScope) {
    return { ok: false, status: "UNKNOWN_SCOPE", ...scope };
  }
  // A text hint cannot use a rubric whose conclusions depend on the official figure.
  const [root, ...leaves] = record.content.subQuestionStructure;
  const guardedScopes = task === "explain" && leafId === root.questionId && leaves.length
    ? leaves.map(leaf => leaf.questionId) : [leafId];
  const visual = task === "explain" && guardedScopes.map(id => resolveEvidence(record, id, "grade"))
    .find(bound => bound.status === VISUAL_REQUIRED);
  const evidence = visual ? { ...visual, scopeId: leafId } : resolveEvidence(record, leafId, task);
  if (evidence.status === VISUAL_REQUIRED) {
    return { ok: false, questionId: question.id, sourceReferences: question.sourceReferences, ...evidence };
  }
  if (evidence.status !== "BOUND") return { ok: false, ...scope, ...evidence };
  const answer = body.userAnswer;
  if (task === "grade" && (typeof answer !== "string" || !answer.trim() || answer.length > 5000)) {
    return { ok: false, status: "INVALID_ANSWER", ...scope };
  }
  const steps = task === "explain" && body.mode === "steps";
  const preset = task === "explain" && (steps ? precomputedExplanation(evidence) : precomputedHint(evidence));
  if (preset) {
    const verified = await reviewQuestion(record, { task, leafId }, () => preset);
    if (verified.status !== "VERIFIED_SOURCE_REFERENCES") return { ok: false, ...scope, ...verified };
    // Verify every line, then expose each source only once and keep quotes private.
    const sources = new Map(verified.citations.map(({ quote, ...source }) => [source.id, source]));
    return {
      ...verified, ok: true, questionId: question.id, source: question.source,
      ...(steps ? { explanationSource: "precomputed", steps: preset.steps, working: preset.working }
        : { hintSource: "precomputed" }),
      quotaConsumed: false, citations: [...sources.values()]
    };
  }
  const candidate = await phaseBCandidate();
  const presentation = (await specialQuestionOverlay(candidate))?.presentationFor(question.id);
  const displayedFlow = presentation?.renderedFlow || candidate?.renderedFlowFor(record) || root.renderedFlow;
  const policy = objectivePolicy(record, displayedFlow, evidence, presentation?.structures || root.semanticNodes);
  if (!steps) {
    const local = task === "grade" ? gradeObjectiveAnswer(policy, answer, evidence)
      : policy?.hint && { text: policy.hint, quotaConsumed: false, citations: [{ id: policy.citation.id, quote: policy.quote }] };
    if (local) {
      const verified = await reviewQuestion(record, { task, leafId, answer }, () => local);
      if (verified.status === "VERIFIED_SOURCE_REFERENCES") return {
        ...local, ...verified, ok: true, questionId: question.id, source: question.source,
        aiCoachQuota: await getAiCoachQuota(user.id),
      };
    }
  }
  if (body.localOnly === true) return { ok: false, status: "INSTANT_CHECK_UNAVAILABLE", ...scope };

  if (!openaiApiKey) throwHttpError("Grounded AI is not configured on the server.", 503);
  let reservation;
  let response;
  try {
    let providerResult;
    const result = await reviewQuestion(record, { task, leafId, answer }, async bound => {
      providerResult = await requestGroundedOpenAI({
        record, evidence: bound, apiKey: openaiApiKey, model: openaiGradingModel,
        mode: steps ? "steps" : undefined,
        example: steps && workedExample(policy),
        beforeRequest: async () => { reservation = await reserveAiCoachCall(user.id); },
      });
      return providerResult;
    });
    response = result.status === "VERIFIED_SOURCE_REFERENCES"
      ? verifiedCoachFeedback(question, result, providerResult)
      : { ok: false, ...scope, ...result };
  } catch (error) {
    if (reservation) Object.assign(error, await settleAiCoachCall(reservation, { delivered: false }));
    throw error;
  }
  return { ...response, ...await settleAiCoachCall(reservation, { delivered: response.ok }) };
}

function verifiedCoachFeedback(question, result, providerResult) {
  return {
    ok: true, questionId: question.id, source: question.source, ...result,
    ...(result.task === "explain" && providerResult.steps && { steps: providerResult.steps }),
    ...(result.task === "grade" && {
      gradingMode: "ai_coach",
      grading: {
        score: result.score,
        maxScore: result.maxScore,
        awardedPoints: normaliseStringList(providerResult.awardedPoints),
        missedPoints: normaliseStringList(providerResult.missedPoints),
        ...(providerResult.finalAnswerCorrect === true && { finalAnswerCorrect: true })
      }
    })
  };
}

function normaliseStringList(value) {
  return Array.isArray(value)
    ? value.map(item => String(item || "").trim()).filter(Boolean)
    : [];
}

async function questionFinderSearches(user) {
  if (!user?.id) return [];
  return questionSearchStore.listQuestionSearches(user.id);
}

function normaliseSyllabusIds(value) {
  const supported = new Set(Object.keys(syllabusPaperConfigs));
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return [...new Set(values.map(String).filter((id) => supported.has(id)))];
}

function normalisePaperNumbers(value) {
  if (value === undefined) return [1, 2, 3, 4];
  if (!Array.isArray(value) || value.some(number => ![1, 2, 3, 4].includes(number))) {
    throwHttpError("Select valid Paper numbers.", 400);
  }
  return [...new Set(value)].sort();
}

function questionFinderSearchKey(query, syllabusIds, paperNumbers, sectionKey) {
  const original = `${normaliseSearchText(query)}|${[...syllabusIds].sort().join(",")}`;
  const suffix = paperNumbers.length === 4 ? "" : `|${paperNumbers.join(",")}`;
  const chapter = sectionKey ? "|chapter=" + sectionKey : "";
  return crypto.createHash("sha256").update(original + suffix + chapter).digest("hex");
}

function findQuestionMatches(query, syllabusIds, paperNumbers) {
  const normalisedQuery = normaliseSearchText(query);
  const queryTokens = searchTokens(query);
  if (!normalisedQuery || !queryTokens.length) return [];

  const allowedSyllabuses = new Set(normaliseSyllabusIds(syllabusIds));
  return groupQuestionMatches(questionSearchIndex()
    .filter((entry) => !withdrawnIds.has(canonicalQuestionIdentifier(entry.id)) && allowedSyllabuses.has(entry.syllabusId) && paperNumbers.includes(entry.paperNumber))
    .map((entry) => {
      const exactPhrase = entry.searchText.includes(normalisedQuery);
      const tokenScore = queryTokens.reduce((total, token) => {
        if (entry.tokens.includes(token)) return total + 22;
        if (entry.tokens.some((entryToken) => entryToken.includes(token) || token.includes(entryToken))) return total + 13;
        const closest = Math.max(...entry.tokens.map((entryToken) => similarityScore(token, entryToken)), 0);
        return total + closest * 11;
      }, 0);
      const titleText = normaliseSearchText(`${entry.knowledge} ${entry.sectionTitle} ${entry.chapterTitle}`);
      const titleBoost = titleText.includes(normalisedQuery) ? 34 : 0;
      const score = (exactPhrase ? 84 : 0) + titleBoost + tokenScore / queryTokens.length;
      return { ...entry, score: Math.round(score), isExact: exactPhrase || titleBoost > 0 };
    })
    .filter((entry) => entry.score >= 20)
    .sort((a, b) => b.score - a.score || b.paper.localeCompare(a.paper)));
}

function questionSearchIndex() {
  return data.pastPaperQuestionBank.map((hit, index) => {
    const questionText = canonicalDisplayText(hit.question);
    const section = syllabusSectionByCode(hit.section);
    const chapter = syllabusChapterForSection(hit.section);
    const sectionTitle = section ? `${section.code} ${section.title}` : hit.section;
    const chapterTitle = chapter ? `${chapter.chapter}. ${chapter.title}` : "";
    const tags = extractSearchTerms(`${hit.knowledge} ${questionText} ${hit.answer} ${sectionTitle} ${chapterTitle}`);
    const source = hit.ref ? `${hit.paper} ${hit.ref}` : hit.paper;
    const component = hit.component || paperParts(hit.paper)?.component || String(hit.canonicalQuestionId || "").split("-")[3];
    const searchBody = [hit.knowledge, questionText, hit.answer, sectionTitle, chapterTitle, tags.join(" ")].join(" ");

    return {
      ...hit,
      question: questionText,
      syllabusId: hit.syllabusId || paperParts(hit.paper)?.syllabusId || "caie-igcse-0478",
      id: questionId(hit, index),
      paperNumber: Number(String(component || "")[0]),
      index,
      source,
      sectionTitle,
      chapterTitle,
      qpTarget: paperChipIdFromPaper(hit.paper, "qp"),
      msTarget: paperChipIdFromPaper(hit.paper, "ms"),
      tags,
      searchText: normaliseSearchText(searchBody),
      tokens: searchTokens(searchBody)
    };
  });
}

function groupQuestionMatches(matches) {
  const groups = new Map();

  for (const match of matches) {
    const key = questionGroupKey(match);
    const group = groups.get(key) || [];
    group.push(match);
    groups.set(key, group);
  }

  return [...groups.values()]
    .map((group) => mergeQuestionGroup(group))
    .sort((a, b) => b.score - a.score || b.paper.localeCompare(a.paper));
}

function questionGroupKey(question) {
  const questionNumber = String(question.ref || "").match(/Q\s*(\d+)/i)?.[1];
  return questionNumber ? `${question.paper}:Q${questionNumber}` : `${question.paper}:${question.ref || question.id}`;
}

function mergeQuestionGroup(group) {
  const sorted = [...group].sort((a, b) => b.score - a.score || a.index - b.index);
  const primary = sorted[0];
  const sectionTitles = uniqueValues(sorted.map((item) => item.sectionTitle));
  const chapterTitles = uniqueValues(sorted.map((item) => item.chapterTitle));
  const knowledgeLabels = uniqueValues(sorted.map((item) => item.knowledge));
  const questionTexts = uniqueValues(sorted.map((item) => item.question));
  const answerTexts = uniqueValues(sorted.map((item) => String(item.answer || "").replace(/^MS:\s*/i, "").trim()).filter(Boolean));

  return {
    ...primary,
    groupedIds: sorted.map((item) => item.id),
    groupSize: sorted.length,
    knowledge: knowledgeLabels.length > 1 ? `${knowledgeLabels.slice(0, 2).join(" + ")}${knowledgeLabels.length > 2 ? ` + ${knowledgeLabels.length - 2} more` : ""}` : primary.knowledge,
    question: questionTexts.join(" "),
    answer: answerTexts.length ? `MS: ${answerTexts.join("; ")}` : primary.answer,
    sectionTitle: sectionTitles.length > 1 ? `${sectionTitles.slice(0, 2).join(" + ")}${sectionTitles.length > 2 ? ` + ${sectionTitles.length - 2} more` : ""}` : primary.sectionTitle,
    chapterTitle: chapterTitles.length > 1 ? `${chapterTitles.slice(0, 2).join(" + ")}${chapterTitles.length > 2 ? ` + ${chapterTitles.length - 2} more` : ""}` : primary.chapterTitle,
    score: Math.max(...sorted.map((item) => item.score || 0)),
    isExact: sorted.some((item) => item.isExact),
    searchText: sorted.map((item) => item.searchText).join(" "),
    tokens: uniqueValues(sorted.flatMap((item) => item.tokens || []))
  };
}

function uniqueValues(values) {
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

async function buildQuestionPdf(body = {}) {
  const requestedIds = Array.isArray(body.questionIds) ? body.questionIds.map(String) : [];
  const includeMarkScheme = body.includeMarkScheme !== false;
  const rag = await ragIndex();
  const questions = rag
    ? (await Promise.all(requestedIds.map(id => rag.getQuestion(canonicalQuestionIdentifier(id))))).filter(result => result && !result.withdrawn)
      .map(({ record }) => ({
        ...catalogueQuestion(record), question: record.content.questionText, answer: record.content.markSchemeText
      }))
    : requestedIds.filter(id => !withdrawnIds.has(canonicalQuestionIdentifier(id))).map(questionById).filter(Boolean);
  if (!questions.length) throwHttpError("Select at least one indexed question.", 400);

  const title = `${String(body.query || "Custom").trim() || "Custom"} practice set`;
  const pdf = await PDFDocument.create();
  const regularFont = await pdf.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdf.embedFont(StandardFonts.HelveticaBold);
  const writer = createCanonicalPdfWriter(pdf, regularFont, boldFont);

  writer.heading(title, 18);
  writer.paragraph("Generated from the production canonical question index.", 9, rgb(0.35, 0.35, 0.35));
  for (const [index, question] of questions.entries()) {
    writer.heading(`${index + 1}. ${question.source}`, 13);
    writer.paragraph(question.question, 11);
  }

  if (includeMarkScheme) {
    writer.pageBreak();
    writer.heading("Mark Scheme", 18);
    for (const [index, question] of questions.entries()) {
      writer.heading(`${index + 1}. ${question.source}`, 13);
      writer.paragraph(String(question.answer || "Mark scheme unavailable.").replace(/^MS:\s*/i, ""), 10);
    }
  }

  return {
    filename: `paperlens-${slugPart(title) || "custom-practice"}-questions.pdf`,
    content: await pdf.save()
  };
}

function createCanonicalPdfWriter(pdf, regularFont, boldFont) {
  const size = [595.28, 841.89];
  const margin = 48;
  const bottom = 48;
  let page;
  let y;

  function pageBreak() {
    page = pdf.addPage(size);
    y = size[1] - margin;
  }

  function ensureSpace(height) {
    if (!page || y - height < bottom) pageBreak();
  }

  function linesFor(text, font, fontSize, maxWidth) {
    const words = pdfSafeText(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = word;
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  }

  function write(text, font, fontSize, color, gap) {
    const lineHeight = fontSize * 1.38;
    for (const line of linesFor(text, font, fontSize, size[0] - margin * 2)) {
      ensureSpace(lineHeight);
      page.drawText(line, { x: margin, y, size: fontSize, font, color });
      y -= lineHeight;
    }
    y -= gap;
  }

  return {
    pageBreak,
    heading(text, fontSize = 13) {
      ensureSpace(fontSize * 2.2);
      write(text, boldFont, fontSize, rgb(0.08, 0.08, 0.08), fontSize * 0.65);
    },
    paragraph(text, fontSize = 10, color = rgb(0.12, 0.12, 0.12)) {
      write(canonicalDisplayText(text), regularFont, fontSize, color, fontSize);
    }
  };
}

function pdfSafeText(value) {
  return canonicalDisplayText(value)
    .replace(/[–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/×/g, "x")
    .replace(/÷/g, "/")
    .replace(/≤/g, "<=")
    .replace(/≥/g, ">=")
    .replace(/≠/g, "!=")
    .replace(/→/g, "->")
    .replace(/←/g, "<-")
    .replace(/[^\x20-\x7E]/g, "?");
}

function originalSourceUrl(question, type) {
  const key = type === "ms" ? "markScheme" : "questionPaper";
  const reference = question?.sourceReferences?.[key];
  const url = String(reference?.url || "").trim();
  if (!url || !/^\/textbook_syllabus\/pastpaper\/.+\.pdf$/i.test(url)) return "";
  const page = Number(reference.pageStart || reference.pages?.[0]);
  return Number.isInteger(page) && page > 0 ? `${url}#page=${page}` : url;
}

function questionId(hit, index) {
  if (hit.canonicalQuestionId) return String(hit.canonicalQuestionId);
  return `${hit.paper}-${hit.ref || index}-${hit.section}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function syllabusSectionByCode(code) {
  for (const chapters of allSyllabusChapters()) {
    for (const chapter of chapters) {
      const section = chapter.sections.find((candidate) => candidate.code === code);
      if (section) return section;
    }
  }
  return null;
}

function syllabusChapterForSection(code) {
  for (const chapters of allSyllabusChapters()) {
    for (const chapter of chapters) {
      if (chapter.sections.some((section) => section.code === code)) return chapter;
    }
  }
  return null;
}

function allSyllabusChapters() {
  return Object.values(data.syllabusChecklists || {})
    .flatMap((syllabus) => Object.values(syllabus.papers || {}));
}

function paperChipIdFromPaper(paper, type) {
  const parts = paperParts(paper);
  if (!parts) return "";
  return `paper-chip-${parts.subjectCode}-${parts.seasonCode}${parts.year}-${type}-${parts.component}`;
}

function paperParts(paper) {
  const match = String(paper).match(/^(\d{4})\/(\d{2})\/(F\/M|M\/J|O\/N)\/(\d{2})$/);
  if (!match) return null;
  const [, subjectCode, component, season, year] = match;
  const syllabusId = Object.entries(syllabusPaperConfigs).find(([, config]) => config.subjectCode === subjectCode)?.[0] || "";
  if (!syllabusId) return null;
  const seasonCode = { "F/M": "m", "M/J": "s", "O/N": "w" }[season];
  return { subjectCode, component, season, seasonCode, year, fullYear: 2000 + Number(year), syllabusId };
}

function extractSearchTerms(text) {
  const phrases = [
    "lossless",
    "lossy",
    "compression",
    "data storage",
    "file size",
    "two's complement",
    "sample rate",
    "sample resolution",
    "sql",
    "query",
    "trace table",
    "logic gate",
    "truth table"
  ];
  const lower = String(text).toLowerCase();
  const words = lower.match(/\b[a-z][a-z'-]{4,}\b/g) || [];
  return [...new Set([...phrases.filter((phrase) => lower.includes(phrase)), ...words.slice(0, 16)])];
}

function serveStatic(requestPath, res) {
  const publicPath = publicStaticPath(requestPath);
  if (!publicPath) {
    sendJson(res, { error: "Forbidden" }, 403);
    return;
  }

  const baseDir = publicDir;
  const filePath = path.normalize(path.join(baseDir, publicPath));
  const baseWithSeparator = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (filePath !== baseDir && !filePath.startsWith(baseWithSeparator)) {
    sendJson(res, { error: "Forbidden" }, 403);
    return;
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      sendJson(res, { error: "Not found" }, 404);
      return;
    }

    res.writeHead(200, { "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream" });
    res.end(content);
  });
}

function publicStaticPath(requestPath) {
  let cleanPath = "";
  try {
    cleanPath = decodeURIComponent(String(requestPath).split("?")[0]);
  } catch {
    return "";
  }

  if (cleanPath.includes("\0")) return "";
  if (cleanPath === "/login" || cleanPath === "/signup") cleanPath += ".html";
  const relativePath = path.posix.normalize(cleanPath === "/" ? "index.html" : cleanPath.replace(/^\/+/, ""));
  if (!relativePath || relativePath.startsWith("../") || relativePath === ".." || path.posix.isAbsolute(relativePath)) return "";
  if (publicStaticFiles.has(relativePath)) return relativePath;
  if (/^textbook_syllabus\/pastpaper\/.+\.pdf$/i.test(relativePath)) return relativePath;
  return "";
}

function ensureUserDatabase() {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(usersDbPath)) {
    fs.writeFileSync(usersDbPath, JSON.stringify({ users: [] }, null, 2));
  }
}

async function readUsersDb() {
  assertPersistentStoreConfigured();
  if (useRemoteStore) return readRemoteJson(usersStoreKey, { users: [] }, normaliseUsersDb);

  ensureUserDatabase();
  try {
    const db = JSON.parse(fs.readFileSync(usersDbPath, "utf8"));
    return normaliseUsersDb(db);
  } catch {
    return { users: [] };
  }
}

async function writeUsersDb(db) {
  assertPersistentStoreConfigured();
  const safeDb = normaliseUsersDb(db);
  if (useRemoteStore) {
    await writeRemoteJson(usersStoreKey, safeDb);
    return;
  }

  ensureUserDatabase();
  fs.writeFileSync(usersDbPath, JSON.stringify(safeDb, null, 2));
}

function normaliseUsersDb(db) {
  return { users: Array.isArray(db?.users) ? db.users : [] };
}

function assertPersistentStoreConfigured() {
  if (!isProduction || useRemoteStore) return;
  throwHttpError("Persistent storage is not configured. Set KV_REST_API_URL/KV_REST_API_TOKEN or UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN.", 503);
}

async function readRemoteJson(key, fallback, normalise) {
  const value = await redisCommand(["GET", key]);
  if (!value) return fallback;

  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return normalise(parsed);
  } catch {
    return fallback;
  }
}

async function writeRemoteJson(key, value) {
  await redisCommand(["SET", key, JSON.stringify(value)]);
}

async function redisCommand(command) {
  const response = await fetch(redisRestUrl, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${redisRestToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(command)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.error) {
    throwHttpError(payload.error || "Remote database request failed.", 502);
  }
  return payload.result;
}

function normaliseEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(email);
}

function isStrongPassword(password) {
  return typeof password === "string" && password.length >= 8 && /[a-z]/i.test(password) && /\d/.test(password);
}

async function findUserByEmail(email) {
  return userStore.findUserByEmail(email);
}

function publicUser(user) {
  return userStore.publicUser(user);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(password, salt, 120000, 32, "sha256").toString("hex");
  return { salt, hash };
}

async function enforceRateLimit(req, url) {
  const config = rateLimitConfig(url.pathname);
  if (!config) return;

  if (useRemoteStore) {
    await enforceRemoteRateLimit(req, config);
    return;
  }

  const now = Date.now();
  const key = `${config.name}:${clientAddress(req)}`;
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + config.windowMs });
    return;
  }

  bucket.count += 1;
  if (bucket.count > config.limit) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    const error = new Error("Too many requests. Try again later.");
    error.status = 429;
    error.retryAfter = retryAfter;
    throw error;
  }
}

async function enforceRemoteRateLimit(req, config) {
  const windowSeconds = Math.ceil(config.windowMs / 1000);
  const windowId = Math.floor(Date.now() / config.windowMs);
  const key = `paperlens:rate:${config.name}:${clientAddress(req)}:${windowId}`;
  const count = Number(await redisCommand(["INCR", key]));
  if (count === 1) await redisCommand(["EXPIRE", key, windowSeconds]);
  if (count > config.limit) {
    const error = new Error("Too many requests. Try again later.");
    error.status = 429;
    error.retryAfter = windowSeconds;
    throw error;
  }
}

function rateLimitConfig(pathname) {
  if (pathname === "/api/support-requests") return { name: "support", limit: 3, windowMs: 60_000 };
  if (pathname === "/api/question-issues") return { name: "question-issues", limit: 6, windowMs: 60_000 };
  if (pathname.startsWith("/api/auth/")) return { name: "auth", limit: 30, windowMs: 60_000 };
  if (pathname === "/api/access/redeem") return { name: "access-redeem", limit: 8, windowMs: 60_000 };
  if (pathname.startsWith("/api/billing/")) return { name: "billing", limit: 60, windowMs: 60_000 };
  if (["/api/question-search", "/api/question-finder/resume"].includes(pathname)) {
    return { name: "question-search", limit: 30, windowMs: 60_000 };
  }
  if (["/api/grade-answer", "/api/explain-question"].includes(pathname)) {
    return { name: "grounded-ai-review", limit: 12, windowMs: 60_000 };
  }
  if (["/api/question-viewer", "/api/similar-questions", "/api/question-finder/unlocked"].includes(pathname)) {
    return { name: "question-viewer", limit: 60, windowMs: 60_000 };
  }
  return null;
}

function clientAddress(req) {
  return String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
}

function resolvePublicOrigin(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function assertTrustedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) throwHttpError("Missing Origin header.", 403);

  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    throwHttpError("Invalid Origin header.", 403);
  }

  if (originUrl.origin !== (publicOrigin || requestOrigin(req))) {
    throwHttpError("Request origin is not allowed.", 403);
  }
}

function requestOrigin(req) {
  const protocol = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() || (req.socket?.encrypted ? "https" : "http");
  const hostHeader = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  return `${protocol}://${hostHeader}`;
}

function cookieHeaderValue(name, value, req, options = {}) {
  const parts = [
    `${name}=${value}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax"
  ];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (isProduction || isSecureRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

async function setSessionCookie(res, userId, req) {
  const token = await sessionStore.createSession(userId, req, sessionMaxAgeSeconds);
  res.setHeader(
    "Set-Cookie",
    cookieHeaderValue(sessionCookieName, token, req, { maxAge: sessionMaxAgeSeconds })
  );
}

function clearSessionCookie(res, req) {
  res.setHeader("Set-Cookie", cookieHeaderValue(sessionCookieName, "", req, { maxAge: 0 }));
}

async function revokeCurrentSession(req) {
  await sessionStore.revokeSessionToken(parseCookies(req)[sessionCookieName]);
}

function isSecureRequest(req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return forwardedProto === "https" || Boolean(req.socket?.encrypted);
}

function parseCookies(req) {
  return Object.fromEntries(
    String(req.headers.cookie || "")
      .split(";")
      .map((cookie) => cookie.trim())
      .filter(Boolean)
      .map((cookie) => {
        const separator = cookie.indexOf("=");
        if (separator === -1) return [cookie, ""];
        return [cookie.slice(0, separator), cookie.slice(separator + 1)];
      })
  );
}

async function optionalAuthenticatedUser(req) {
  const token = parseCookies(req)[sessionCookieName];
  return sessionStore.authenticatedUserFromToken(token);
}

async function requireAuthenticatedUser(req) {
  const user = await optionalAuthenticatedUser(req);
  if (!user) throwHttpError("Log in to continue.", 401);
  return user;
}

async function createUser(body) {
  return userStore.createUser(body);
}

async function loginUser(body) {
  return userStore.loginUser(body);
}

function throwHttpError(message, status) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Request body is too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
  });
}

function markAccountResponse(res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Vary", "Cookie");
}

function sendJson(res, payload, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function evidenceSentence(topic) {
  const words = topic.matched.length ? topic.matched.slice(0, 5).join(", ") : "no exact keywords";
  return `Found ${topic.paperHits} built-in paper signals and ${topic.bookHits} syllabus-era signals. Matched terms: ${words}.`;
}

function countHits(text, keywords) {
  const lower = text.toLowerCase();
  return keywords.reduce((total, keyword) => {
    const matches = lower.match(new RegExp(`\\b${escapeRegExp(keyword.toLowerCase())}\\b`, "g"));
    return total + (matches ? matches.length : 0);
  }, 0);
}

function countWords(text) {
  return (text.trim().match(/\b[\w'-]+\b/g) || []).length;
}

function sectionId(code, syllabusId, paper) {
  const prefix = syllabusId === "caie-igcse-0478" ? "" : `${slugPart(syllabusId)}-`;
  const paperPrefix = paper === "paper4" ? "paper-4-" : "";
  return `${prefix}${paperPrefix}section-${slugPart(code)}`;
}

function chapterOneId(number) {
  return `chapter-one-${slugPart(number)}`;
}

function slugPart(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function normaliseSearchText(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function searchTokens(value) {
  return normaliseSearchText(value)
    .split(" ")
    .filter((token) => token.length > 1);
}

function similarityScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const distance = levenshteinDistance(a, b);
  return 1 - distance / Math.max(a.length, b.length);
}

function levenshteinDistance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, index) => [index]);
  for (let column = 1; column <= b.length; column += 1) rows[0][column] = column;
  for (let row = 1; row <= a.length; row += 1) {
    for (let column = 1; column <= b.length; column += 1) {
      const cost = a[row - 1] === b[column - 1] ? 0 : 1;
      rows[row][column] = Math.min(rows[row - 1][column] + 1, rows[row][column - 1] + 1, rows[row - 1][column - 1] + cost);
    }
  }
  return rows[a.length][b.length];
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function csvCell(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

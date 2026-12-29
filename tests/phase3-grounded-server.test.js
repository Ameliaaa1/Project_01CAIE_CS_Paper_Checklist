"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { test } = require("node:test");

const WITHDRAWN = require("../data/human-gate2-withdrawal-review.json");
const NORMAL = "9618-S23-QP-41-Q1";
const VISUAL = "9618-S21-QP-31-Q3";
const OTHER = "9618-S24-QP-42-Q9";
const OBJECTIVE = "9618-S24-QP-42-Q8";
const LOCKED = "9618-S26-QP-21-Q2";
const SYLLABUS = "caie-as-a-level-9618";
const MS_POINTS = "Award one mark for an appropriate declaration.";
const nodeId = "native-print";
const fixturePng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function reference(role, pages) {
  return {
    paperId: role, fileHash: "a".repeat(64),
    url: `/textbook_syllabus/pastpaper/example_${role}.pdf`, pages
  };
}

function record(questionId, { withdrawn = false, visual = false } = {}) {
  const marks = withdrawn ? 5 : visual ? 5 : 15;
  const scopeId = questionId + (withdrawn ? "" : "-A");
  const entry = {
    id: `sample:${questionId}`, printedReference: withdrawn ? "5" : "1(a)",
    marks: withdrawn ? null : marks, sourcePages: [8],
    assessmentStatus: withdrawn ? "WITHDRAWN_BY_SCHEME" : "ASSESSABLE",
    answerText: [withdrawn ? WITHDRAWN.sourceEvidence.markScheme.officialNotice :
      visual ? "One mark for each correct line from Operating System Term to Description" : MS_POINTS],
    parts: [{
      page: 8,
      answerBbox: [1, 1, 100, 70],
      blocks: visual ? [{ type: "FIGURE", bbox: [2, 3, 53, 67], sourceImageDigest: "b".repeat(32) }]
        : [{ type: "TABLE", rows: [[{ text: "Skill" }, { text: "Mark" }], [{ text: "Declaration" }, { text: "1" }]] }]
    }]
  };
  const scope = {
    kind: "LEAF", questionId: scopeId, printedReference: "1(a)", marks,
    physicalPages: [3], prompt: visual ? "Match the terms to the descriptions." : "Declare and initialise the class.",
    markScheme: { status: "MAPPED", assessmentStatus: entry.assessmentStatus, entries: [entry] }
  };
  const root = {
    kind: "QUESTION", questionId, printedReference: "1", marks, physicalPages: [2, 3], prompt: scope.prompt,
    semanticNodes: [{ nodeId, visualAsset: "crops/figure.png", assetSha256: "c".repeat(64) }],
    renderedFlow: { preRelease: [], question: [{ type: "figure", nodeId }] },
    markScheme: withdrawn ? scope.markScheme : null
  };
  return {
    identity: {
      questionId,
      syllabusId: withdrawn ? "caie-igcse-0478" : SYLLABUS,
      syllabusCode: withdrawn ? "0478" : "9618",
      year: 2023, session: "MJ", component: questionId.split("-")[3], questionReference: withdrawn ? "5" : "1"
    },
    content: {
      questionText: root.prompt, markSchemeText: entry.answerText[0],
      subQuestionStructure: withdrawn ? [root] : [root, scope]
    },
    metadata: {},
    sourceReferences: { questionPaper: reference("qp", [2, 3]), markScheme: reference("ms", [7, 8]) }
  };
}

function objectiveFixture() {
  const result = record(OBJECTIVE);
  const [root, leaf] = result.content.subQuestionStructure;
  root.marks = leaf.marks = 1;
  leaf.markScheme.entries[0].marks = 1;
  leaf.prompt = "Tick one option.";
  leaf.markScheme.entries[0].answerText = ["A"];
  root.renderedFlow = { question: [{
    type: "choiceGroup", scope: "leaf", leafId: leaf.questionId, page: 3,
    selectionLimit: 1, options: [{ text: "A. First choice" }, { text: "B. Second choice" }],
  }] };
  const conversion = structuredClone(leaf);
  conversion.questionId = OBJECTIVE + "-B";
  conversion.printedReference = "1(b)";
  conversion.prompt = "Convert the hexadecimal code FC into denary.";
  Object.assign(conversion.markScheme.entries[0], {
    id: "sample:conversion", printedReference: "1(b)", answerText: ["252"],
    parts: [{ page: 8, blocks: [{ type: "PARAGRAPH", lines: [{ text: "252" }] }] }]
  });
  root.marks = 2;
  result.content.subQuestionStructure.push(conversion);
  root.renderedFlow.question.push({
    type: "response", leafId: conversion.questionId, responseType: "answer_line",
    areaId: conversion.questionId + "::answer-line-1", page: 3
  });
  return result;
}

function fakeIndex(onDiscovery) {
  const rows = [record(NORMAL), record(VISUAL, { visual: true }),
    record(OTHER), record(LOCKED), record(WITHDRAWN.questionId, { withdrawn: true })];
  const objective = objectiveFixture();
  return {
    getQuestion(id) {
      for (const row of [...rows, objective]) {
        const scope = row.content.subQuestionStructure.find(s => s.questionId === id);
        if (scope) return { record: row, scopeId: scope.questionId, withdrawn: row.identity.questionId === WITHDRAWN.questionId };
      }
      return null;
    },
    getQuestionSummary(id) {
      const question = this.getQuestion(id);
      if (!question) return null;
      const { record, scopeId, withdrawn } = question;
      return {
        questionId: record.identity.questionId, scopeId, withdrawn,
        identity: record.identity, questionText: record.content.questionText, sourceReferences: record.sourceReferences,
        assessmentStatus: withdrawn ? "WITHDRAWN_BY_SCHEME" : "ASSESSABLE"
      };
    },
    search(query, { filters, limit, excludeQuestionId }) {
      return rows.filter(row => row.identity.questionId !== WITHDRAWN.questionId &&
        row.identity.questionId !== excludeQuestionId &&
        (!filters.syllabusIds || filters.syllabusIds.includes(row.identity.syllabusId)) &&
        (!filters.paperNumbers || filters.paperNumbers.includes(Number(row.identity.component[0]))))
        .slice(0, limit).map(row => ({
          score: 1, summary: {
            identity: row.identity,
            questionText: row.content.questionText,
            sourceReferences: row.sourceReferences,
            assessmentStatus: "ASSESSABLE"
          }
        }));
    },
    searchDiscovery(query, options) {
      onDiscovery();
      if (query === "other only") {
        return { matches: this.search(query, { ...options, excludeQuestionId: NORMAL }), recommendations: [], truncated: false };
      }
      if (query === "zz-no-such-study-topic-418") return { matches: [], recommendations: [], truncated: false };
      return { matches: this.search(query, options), recommendations: [], truncated: false };
    },
    getSectionQuestion(sectionRows, id) {
      const row = sectionRows.find(item => item.questionId === id || item.scopeId === id);
      return row ? this.getQuestion(row.scopeId) : null;
    },
    searchSectionDiscovery(query, { sectionRows, filters, limit }) {
      if (query === "unmapped sibling wording") return { matches: [], recommendations: [], truncated: false };
      const matched = this.search(query, { filters, limit }).flatMap(hit => {
        const scoped = this.getSectionQuestion(sectionRows, hit.summary.identity.questionId);
        return scoped ? [{ scopeId: scoped.scopeId, score: hit.score }] : [];
      });
      return { matches: matched, recommendations: [], truncated: false };
    },
    getQuestionAsset({ questionId, nodeId: requested }) {
      return questionId === NORMAL && requested === nodeId ? { bytes: fixturePng, contentType: "image/png" } : null;
    }
  };
}

test("Phase 3 HTTP wiring gates grounded review and preserves trial and official evidence", async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "paperlens-grounded-test-"));
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };
  const overlayFlags = ["PAPERLENS_PHASE_B_OVERLAY", "PAPERLENS_UI_CANDIDATE_DIR", "PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256"];
  for (const key of overlayFlags) delete process.env[key];
  const calls = [];
  const providerReplies = [];
  const modelReply = answer => new Response(JSON.stringify({ output_text: JSON.stringify(answer) }));
  let discoveryCalls = 0;
  process.env.DATA_DIR = dataDir;
  process.env.PAPERLENS_RAG_INDEX_DIR = dataDir;
  delete process.env.OPENAI_GRADING_MODEL;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.PAPERLENS_PUBLIC_BETA_MODE = "false";
  process.env.PAPERLENS_FREE_AI_DAILY_LIMIT = "10";
  process.env.SESSION_SECRET = "test-grounded-session";
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.DATABASE_URL;

  const chapter = SYLLABUS + ":paper4:9618-19.1";
  const otherChapter = SYLLABUS + ":paper4:9618-20.1";
  const verifiedDirectory = path.join(dataDir, "verified-chapter-package");
  const loader = require("../src/retrieval/productionRagIndex");
  const candidateLoader = require("../src/retrieval/phaseBCandidate");
  const realLoader = loader.loadProductionRagIndex;
  const realCandidate = candidateLoader.loadPhaseBCandidate;
  const loadIndex = t.mock.fn(async () => fakeIndex(() => { discoveryCalls++; }));
  loader.loadProductionRagIndex = loadIndex;
  candidateLoader.loadPhaseBCandidate = async options => options.directory === verifiedDirectory ?
    {
      sections: {
        [chapter]: [{ questionId: NORMAL, scopeId: NORMAL + "-A" }],
        [otherChapter]: [{ questionId: OTHER, scopeId: OTHER + "-A" }]
      },
      sectionKeysFor: () => [],
      renderedFlowFor: record => record.content.subQuestionStructure[0].renderedFlow,
    } : realCandidate(options);
  const handleRequest = require("../server");
  loader.loadProductionRagIndex = realLoader;
  candidateLoader.loadPhaseBCandidate = realCandidate;
  const server = http.createServer(handleRequest);
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  t.after(async () => {
    global.fetch = originalFetch;
    for (const key of [...overlayFlags, "DATA_DIR", "PAPERLENS_RAG_INDEX_DIR", "OPENAI_API_KEY", "OPENAI_GRADING_MODEL", "SESSION_SECRET", "PUBLIC_BASE_URL", "DATABASE_URL", "PAPERLENS_PUBLIC_BETA_MODE", "PAPERLENS_FREE_AI_DAILY_LIMIT"]) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  global.fetch = async (url, config) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const payload = JSON.parse(config.body);
    assert.equal(payload.model, "gpt-6.1-terra");
    assert.deepEqual(payload.reasoning, { effort: "none" });
    assert.equal(payload.max_output_tokens, 896);
    assert.equal(payload.service_tier, "default");
    assert.equal(payload.text.format.strict, true);
    const record = JSON.parse(payload.input[1].content);
    calls.push({ record, prompt: payload.input[0].content, store: payload.store });
    const citation = record.citations.find(item => item.id.startsWith("MS:"));
    const answer = {
      text: "Use an appropriate declaration.", score: 12, maxScore: 999,
      awardedPoints: ["Declaration"],
      missedPoints: ["You declared Example, but it also needs to be initialised."],
      issues: [{ type: "Incomplete logic chain", comment: "Give Example an explicit initial value." }],
      improvedAnswer: "DECLARE Example : INTEGER\nExample ← 0",
      nextTimeTip: "After declaring a variable, check whether the instruction also asks you to initialise it.",
      citations: [{ id: citation.id, quote: citation.text }]
    };
    return (providerReplies.shift() || modelReply)(answer);
  };
  let cookie = "";
  let clientAddress;
  const base = `http://127.0.0.1:${server.address().port}`;
  async function post(route, body, { authenticated = true, origin = base } = {}) {
    const response = await originalFetch(`${base}/api/${route}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", ...(authenticated && { Cookie: cookie, Origin: origin }),
        ...(clientAddress && { "X-Forwarded-For": clientAddress })
      },
      body: JSON.stringify(body)
    });
    return { response, body: await response.json() };
  }
  async function unlocked() {
    const response = await originalFetch(base + "/api/question-finder/unlocked", { headers: { Cookie: cookie } });
    return { response, body: await response.json() };
  }
  await t.test("readiness isolates failed dependencies and leaves liveness independent", async t => {
    const query = t.mock.fn(async () => [{ value: 1 }]);
    t.mock.method(require("../src/server/db"), "getPrisma", () => ({ $queryRaw: query }));
    async function ready(status, checks) {
      const response = await originalFetch(base + "/api/ready");
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { ok: status === 200, checks });
    }

    assert.equal((await originalFetch(base + "/api/health")).status, 200);
    assert.equal(loadIndex.mock.callCount() + query.mock.callCount(), 0);
    loadIndex.mock.mockImplementationOnce(realLoader); // Empty temporary index directory.
    await ready(503, { ragIndex: "failed", database: "ok" });
    await ready(200, { ragIndex: "ok", database: "ok" });
    query.mock.mockImplementationOnce(async () => { throw new Error("private connection details"); });
    await ready(503, { ragIndex: "ok", database: "failed" });
    process.env.PAPERLENS_UI_CANDIDATE_DIR = dataDir;
    try {
      await ready(503, { ragIndex: "ok", phaseB: "failed", database: "ok" });
      delete process.env.PAPERLENS_UI_CANDIDATE_DIR;
      process.env.PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256 = "invalid";
      await ready(503, { ragIndex: "ok", special: "failed", database: "ok" });
    } finally {
      for (const key of overlayFlags) delete process.env[key];
    }
    assert.deepEqual(query.mock.calls.map(call => call.arguments[0].join("")), Array(5).fill("SELECT 1"));
  });

  const requestLog = path.join(dataDir, "support-requests.jsonl");
  const savedRequests = () => fs.readFileSync(requestLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
  await t.test("manual support accepts guest contact and category only, with origin and rate checks", async () => {
    const send = (data, options) => post("support-requests", data, options);
    const data = { category: "recovery", contactEmail: "Contact@Example.test" };
    assert.equal((await send(data, { origin: "https://other.example" })).response.status, 403);
    assert.equal((await send({ ...data, password: "not allowed" })).response.status, 400);
    assert.equal((await send({ ...data, contactEmail: "invalid" })).response.status, 400);
    const limited = await send(data);
    assert.equal(limited.response.status, 429);
    assert.ok(limited.response.headers.get("retry-after"));
    assert.equal(fs.existsSync(requestLog), false);
    clientAddress = "192.0.2.40";
    for (const category of ["recovery", "signup", "access_code"]) {
      const { response, body } = await send({ ...data, category });
      assert.equal(response.status, 201);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.deepEqual(Object.keys(body), ["reference"]);
      const { id, createdAt, ...fields } = savedRequests().at(-1);
      assert.ok(id && createdAt);
      assert.equal(id, body.reference);
      assert.deepEqual(fields, { category, contactEmail: "contact@example.test" });
    }
    clientAddress = undefined;
  });
  await t.test("configured support storage acknowledges a real insert and never falls back on failure", async t => {
    const db = require("../src/server/db");
    t.mock.method(db, "isDatabaseConfigured", () => true);
    const create = t.mock.fn(async () => ({ id: "receipt" }));
    t.mock.method(db, "getPrisma", () => ({ supportRequest: { create } }));
    const data = { category: "access_code", contactEmail: "reply@example.test" };
    clientAddress = "192.0.2.41";
    assert.deepEqual((await post("support-requests", data)).body, { reference: "receipt" });
    assert.deepEqual(create.mock.calls[0].arguments, [{ data, select: { id: true } }]);
    create.mock.mockImplementationOnce(async () => { throw new Error("private storage failure"); });
    const failed = await post("support-requests", data);
    assert.equal(failed.response.status, 500);
    assert.deepEqual(failed.body, { error: "Server error" });
    assert.equal(savedRequests().length, 3);
    clientAddress = undefined;
  });

  await t.test("health, signup and access control", async () => {
    assert.equal((await originalFetch(`${base}/api/health`)).status, 200);
    const visitor = await post("auth/bootstrap", {}, { authenticated: false });
    assert.equal(visitor.response.status, 200);
    assert.equal(visitor.body.user, null);
    assert.equal(visitor.body.access.loggedIn, false);
    assert.equal(visitor.response.headers.get("cache-control"), "private, no-store");
    assert.equal((await post("auth/session", {}, { authenticated: false })).response.status, 401);
    assert.equal((await unlocked()).response.status, 401);
    assert.equal((await post("question-viewer", { questionId: NORMAL }, { authenticated: false })).response.status, 401);
    const signup = await post("auth/signup", {
      email: "grounded@example.test", password: "Password123", firstName: "Grounded", lastName: "Test"
    }, { authenticated: false });
    assert.equal(signup.response.status, 201);
    cookie = signup.response.headers.get("set-cookie").split(";")[0];
    assert.equal((await post("question-viewer", { questionId: NORMAL })).response.status, 403);
    assert.equal((await post("question-viewer", { questionId: NORMAL }, { origin: "https://other.example" })).response.status, 403);
  });
  await t.test("A2 filter, two trials, exact withdrawn lookup and default exclusion", async () => {
    const selected = { query: "class", syllabusIds: [SYLLABUS], paperNumbers: [4] };
    const empty = await post("question-search", { ...selected, query: "zz-no-such-study-topic-418" });
    assert.deepEqual(empty.body.matches, []);
    assert.deepEqual(empty.body.recommendations, []);
    assert.equal(empty.body.trialConsumed, false);
    assert.equal(empty.body.access.used, 0);
    process.env.PAPERLENS_UI_CANDIDATE_DIR = dataDir;
    try {
      const rejected = await post("question-search", selected);
      assert.equal(rejected.response.status, 503, "an invalid viewer candidate fails before charging for search");
    } finally {
      delete process.env.PAPERLENS_UI_CANDIDATE_DIR;
    }
    const first = await post("question-search", selected);
    assert.deepEqual(first.body.matches.map(q => q.id), [NORMAL, OTHER]);
    assert.equal(first.body.access.used, 1);
    assert.equal((await post("question-search", selected)).body.trialConsumed, false);
    const usersPath = path.join(dataDir, "users.json");
    const users = JSON.parse(fs.readFileSync(usersPath, "utf8"));
    users.users[0].questionFinderSearches[0].questionIds = ["9618-2023-MJ-41-Q1", OTHER];
    fs.writeFileSync(usersPath, JSON.stringify(users));
    assert.equal((await post("question-viewer", { questionId: "9618-2023-MJ-41-Q1" })).body.question.id, NORMAL);
    const second = await post("question-search", { ...selected, paperNumbers: [3] });
    assert.deepEqual(second.body.matches.map(q => q.id), [VISUAL]);
    assert.equal(second.body.access.used, 2);
    assert.equal((await post("question-search", { ...selected, query: "third query" })).response.status, 402);
    const exact = await post("question-search", {
      query: WITHDRAWN.questionId, syllabusIds: ["caie-igcse-0478"], paperNumbers: [2]
    });
    assert.equal(exact.body.matches[0].assessmentStatus, "WITHDRAWN_BY_SCHEME");
    assert.equal(exact.body.trialConsumed, false);
    const similar = await post("similar-questions", { questionId: NORMAL });
    assert(!similar.body.matches.some(hit => [NORMAL, WITHDRAWN.questionId].includes(hit.id)));
  });
  await t.test("issue reports require the authorised leaf, current version and exact original pages", async () => {
    const viewer = await post("question-viewer", { questionId: NORMAL + "-A" });
    const { reportSource: source } = viewer.body.question.assessmentScopes[0];
    assert.match(source.contentVersion, /^[a-f0-9]{16}$/);
    assert.deepEqual(source, { course: "9618", questionId: NORMAL, scopeId: NORMAL + "-A",
      questionPages: [3], markSchemePages: [8], contentVersion: source.contentVersion });
    const report = { category: "grading", description: "Check the mark allocation.", source };
    const send = (changes, options) => post("question-issues", { ...report, ...changes }, options);
    assert.equal((await send({}, { authenticated: false })).response.status, 401);
    assert.equal((await send({}, { origin: "https://other.example" })).response.status, 403);
    assert.equal((await send({ source: { ...source, questionId: LOCKED } })).response.status, 403);
    for (const changes of [{ description: " " }, { description: "x".repeat(501) }, { category: "recovery" }]) {
      assert.equal((await send(changes)).response.status, 400);
    }
    assert.equal((await send()).response.status, 429);
    clientAddress = "192.0.2.42";
    assert.equal((await send({ userAnswer: "not allowed" })).response.status, 400);
    for (const change of [{ scopeId: OTHER + "-A" }, { contentVersion: "old" }, { questionPages: [2] },
      { markSchemePages: [7] }, { query: "private" }]) {
      assert.equal((await send({ source: { ...source, ...change } })).response.status, 409);
    }
    clientAddress = "192.0.2.43";
    const accepted = await send();
    assert.equal(accepted.response.status, 201);
    const { id, createdAt, ...fields } = savedRequests().at(-1);
    assert.equal(savedRequests().length, 4);
    assert.deepEqual(accepted.body, { reference: id });
    assert.ok(id && createdAt);
    assert.deepEqual(fields, report);
    assert.equal(calls.length, 0);
    clientAddress = undefined;
  });
  await t.test("official source, structure, score and citations come from the server", async () => {
    const viewer = await post("question-viewer", { questionId: NORMAL });
    const question = viewer.body.question;
    assert.equal(question.renderingContract.structures[0].nodeId, nodeId);
    assert.equal(question.assessmentScopes[0].marks, 15);
    const leafViewer = await post("question-viewer", { questionId: NORMAL + "-A" });
    assert.deepEqual(leafViewer.body.question.sourceReferences.questionPaper.pages, [2, 3]);
    assert.deepEqual(leafViewer.body.question.selectedSourceReferences.questionPaper.pages, [3]);
    const exactLeaf = await post("question-search", { query: NORMAL + "-A", syllabusIds: [SYLLABUS],
      paperNumbers: [4] }, { authenticated: false });
    assert.deepEqual(exactLeaf.body.matches[0].sourceReferences.questionPaper.pages, [3]);
    for (const [type, page] of [["qp", 3], ["ms", 8]]) {
      const url = new URL("/api/question-preview", base);
      url.search = new URLSearchParams({ id: NORMAL + "-A", type }).toString();
      const preview = await originalFetch(url, { headers: { Cookie: cookie }, redirect: "manual" });
      assert.equal(preview.status, 302);
      assert.match(preview.headers.get("location"), new RegExp("pdf#page=" + page + "$"));
    }
    const image = await originalFetch(base + question.renderingContract.structures[0].visualAssetUrl, { headers: { Cookie: cookie } });
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), fixturePng);
    const wrongNode = await originalFetch(base + question.renderingContract.structures[0].visualAssetUrl.replace("native-print", "other"), {
      headers: { Cookie: cookie }
    });
    assert.equal(wrongNode.status, 404);
    const grade = await post("grade-answer", {
      questionId: NORMAL, scopeId: NORMAL + "-A", userAnswer: "DECLARE Example : INTEGER",
      part: { prompt: "client substitution", markScheme: "client substitution" }, maxScore: 999
    });
    assert.equal(grade.body.status, "VERIFIED_SOURCE_REFERENCES");
    assert.equal(grade.body.grading.score, 12);
    assert.equal(grade.body.grading.maxScore, 15);
    assert.equal(grade.body.gradingMode, "ai_coach");
    assert.equal(grade.body.quotaConsumed, true);
    assert.equal(grade.body.aiCoachQuota.used, 1);
    assert.deepEqual(Object.keys(grade.body.grading).sort(), ["awardedPoints", "maxScore", "missedPoints", "score"]);
    assert.deepEqual(grade.body.grading.awardedPoints, ["Declaration"]);
    assert.match(grade.body.grading.missedPoints[0], /You declared Example/);
    assert.doesNotMatch(JSON.stringify(grade.body.grading), /Incomplete logic chain|initialise it/);
    assert.deepEqual(grade.body.citations[0].pages, [8]);
    const payload = calls[0];
    assert.equal(payload.record.officialMaxScore, 15);
    assert.equal(payload.record.assessmentRules[0].parts[0].blocks[0].rows[1][0].text, "Declaration");
    assert.doesNotMatch(JSON.stringify(payload), /client substitution/);
    assert.match(payload.prompt, /0478.*9618/);
    assert.equal(payload.store, false);
    const hint = await post("explain-question", { questionId: NORMAL });
    assert.equal(hint.body.status, "VERIFIED_SOURCE_REFERENCES");
    assert.equal(hint.body.aiCoachQuota.used, 2);
    assert.equal(hint.body.quotaConsumed, true);
    const localOnly = await post("grade-answer", { questionId: NORMAL, scopeId: NORMAL + "-A",
      userAnswer: "DECLARE Example : INTEGER", localOnly: true });
    assert.equal(localOnly.body.status, "INSTANT_CHECK_UNAVAILABLE");
    assert.equal(calls.length, 2);
    assert.equal((await post("grade-answer", { questionId: NORMAL, userAnswer: "DECLARE Example : INTEGER" })).body.status,
      "SELECT_ASSESSED_LEAF");
    assert.equal((await post("auth/bootstrap", {})).body.access.aiCoachQuota.used, 2);
  });
  await t.test("provider and validation failures restore the allowance and each valid retry costs one review", async () => {
    const input = { questionId: NORMAL, scopeId: NORMAL + "-A", userAnswer: "DECLARE Example : INTEGER" };
    const cases = [
      ["explain-question", answer => modelReply({ ...answer,
        citations: [{ ...answer.citations[0], quote: "made up quote" }] }), "UNVERIFIED_CITATION"],
      ["grade-answer", answer => modelReply({ ...answer, score: 16 }), "INVALID_SCORE"],
      ["explain-question", answer => modelReply({ ...answer, text: "  " }), "UNVERIFIED_CITATION"],
      ["grade-answer", () => { throw new DOMException("Timed out", "TimeoutError"); }],
      ["explain-question", () => new Response("Unavailable", { status: 503 })],
      ["grade-answer", () => new Response("Invalid JSON")],
      ["explain-question", () => new Response(JSON.stringify({ output_text: "{" }))]
    ];
    try {
      for (const [index, [route, reply, expectedStatus]] of cases.entries()) {
        clientAddress = "192.0.2." + (20 + index);
        const prior = (await post("auth/bootstrap", {})).body.access.aiCoachQuota;
        providerReplies.push(reply);
        const failed = await post(route, input);
        assert.equal(failed.response.status, 502);
        if (expectedStatus) assert.equal(failed.body.status, expectedStatus);
        else assert.match(failed.body.error, /provider could not complete/);
        assert.equal(failed.body.text, undefined);
        assert.equal(failed.body.grading, undefined);
        assert.equal(failed.body.quotaConsumed, false);
        assert.equal(failed.body.quotaRefunded, true);
        assert.deepEqual(failed.body.aiCoachQuota, prior);
        assert.deepEqual((await post("auth/bootstrap", {})).body.access.aiCoachQuota, prior);
        const retry = await post(route, input);
        assert.equal(retry.response.status, 200);
        assert.equal(retry.body.status, "VERIFIED_SOURCE_REFERENCES");
        assert.equal(retry.body.quotaConsumed, true);
        assert.equal(retry.body.quotaRefunded, undefined);
        assert.equal(retry.body.aiCoachQuota.used, prior.used + 1);
      }
    } finally {
      clientAddress = undefined;
    }
  });
  await t.test("a failed refund preserves the original AI error without claiming a credit or balance", async t => {
    const log = t.mock.method(console, "error", () => {});
    clientAddress = "192.0.2.30";
    const usersPath = path.join(dataDir, "users.json");
    const snapshot = fs.readFileSync(usersPath, "utf8");
    try {
      providerReplies.push(() => {
        const users = JSON.parse(snapshot);
        delete users.users[0].aiCoachUsage;
        fs.writeFileSync(usersPath, JSON.stringify(users));
        return new Response("Unavailable", { status: 503 });
      });
      const { response, body } = await post("explain-question", { questionId: NORMAL });
      assert.equal(response.status, 502);
      assert.equal(body.error, "The grounded AI provider could not complete this request.");
      assert.equal(body.code, undefined);
      assert.equal(body.quotaConsumed, true);
      assert.equal(log.mock.callCount(), 1);
      assert.equal(body.quotaRefunded, undefined);
      assert.equal(body.aiCoachQuota, undefined);
    } finally {
      fs.writeFileSync(usersPath, snapshot);
      clientAddress = undefined;
    }
  });
  await t.test("the last slot blocks a concurrent hint until the failed grade is refunded", async () => {
    const before = calls.length;
    const input = { questionId: NORMAL, scopeId: NORMAL + "-A", userAnswer: "DECLARE Example : INTEGER" };
    const prior = (await post("auth/bootstrap", {})).body.access.aiCoachQuota;
    assert.equal(prior.remaining, 1);
    let concurrent;
    providerReplies.push(async () => {
      concurrent = await post("explain-question", input);
      return new Response("Unavailable", { status: 503 });
    });
    const failure = await post("grade-answer", input);
    assert.equal(calls.length, before + 1);
    assert.equal(concurrent.response.status, 429);
    assert.equal(concurrent.body.code, "AI_COACH_QUOTA_EXHAUSTED");
    assert.equal(concurrent.body.quotaRefunded, undefined);
    assert.equal(concurrent.body.aiCoachQuota.remaining, 0);
    assert.equal(failure.response.status, 502);
    assert.deepEqual(failure.body.aiCoachQuota, prior);
    assert.equal(failure.body.quotaRefunded, true);
    const retry = await post("explain-question", input);
    assert.equal(retry.response.status, 200);
    assert.equal(retry.body.aiCoachQuota.remaining, 0);
    assert.equal(calls.length, before + 2);
  });
  await t.test("withdrawn questions and original-figure-only grading never call AI", async () => {
    const before = calls.length;
    for (const route of ["grade-answer", "explain-question"]) {
      const result = await post(route, { questionId: WITHDRAWN.questionId, userAnswer: "Here is an answer" });
      assert.equal(result.body.status, WITHDRAWN.assessmentStatus);
      assert.equal(result.body.officialNotice, WITHDRAWN.sourceEvidence.markScheme.officialNotice);
    }
    const visual = await post("grade-answer", { questionId: VISUAL, scopeId: VISUAL + "-A", userAnswer: "Matching" });
    assert.equal(visual.body.status, "VISUAL_MARK_SCHEME_REQUIRED");
    assert.equal(visual.body.visualEvidence[0].page, 8);
    assert.equal(visual.body.grading, undefined);
    for (const scopeId of [undefined, VISUAL + "-A"]) {
      const hint = await post("explain-question", { questionId: VISUAL, scopeId });
      assert.equal(hint.body.status, "VISUAL_MARK_SCHEME_REQUIRED");
      assert.equal(hint.body.quotaConsumed, undefined);
    }
    const viewer = await post("question-viewer", { questionId: VISUAL });
    assert.equal(viewer.body.question.assessmentScopes[0].gradingStatus, "VISUAL_MARK_SCHEME_REQUIRED");
    assert.equal(calls.length, before);
  });
  await t.test("guest continuation charges one verified first search and restores stored grants without re-searching", async () => {
    const selection = { query: "class", syllabusIds: [SYLLABUS], paperNumbers: [4], questionId: NORMAL + "-A" };
    const guest = await post("question-finder/resume", selection, { authenticated: false });
    assert.equal(guest.response.status, 401);
    const signup = await post("auth/signup", {
      email: "continuation@example.test", password: "Password123", firstName: "Resume", lastName: "Test"
    }, { authenticated: false });
    assert.equal(signup.response.status, 201);
    cookie = signup.response.headers.get("set-cookie").split(";")[0];
    const resumeCookie = cookie;
    const session = await post("auth/bootstrap", {});
    assert.equal(session.response.status, 200);
    assert.equal(session.body.user.id, signup.body.user.id);
    assert.equal(session.body.user.email, undefined);
    assert.equal(session.body.access.used, 0);
    assert.equal(session.response.headers.get("vary"), "Cookie");
    assert.equal((await post("auth/bootstrap", {}, { origin: "https://other.example" })).response.status, 403);
    assert.deepEqual((await unlocked()).body.matches, []);

    const rejected = await post("question-finder/resume", { ...selection, query: "other only" });
    assert.equal(rejected.response.status, 403, "candidate root must be in the actual search results");
    const wrongScope = await post("question-finder/resume", { ...selection, query: NORMAL + "-A", questionId: NORMAL });
    assert.equal(wrongScope.response.status, 403, "another part of the same parent cannot replace an exact query");
    const crossOrigin = await post("question-finder/resume", selection, { origin: "https://other.example" });
    assert.equal(crossOrigin.response.status, 403);
    assert.equal((await post("auth/bootstrap", {})).body.access.used, 0);

    const concurrent = await Promise.all([post("question-finder/resume", selection), post("question-finder/resume", selection)]);
    assert(concurrent.every(result => result.response.status === 200));
    assert.equal(concurrent.filter(result => result.body.trialConsumed).length, 1);
    assert.equal(concurrent[0].body.searchId, concurrent[1].body.searchId);
    assert.deepEqual(concurrent[0].body.matches.map(match => match.id), [NORMAL, OTHER]);
    assert.equal(concurrent[0].body.matches[0].selectedScopeId, NORMAL + "-A");
    assert.deepEqual(concurrent[0].body.matches[0].sourceReferences.questionPaper.pages, [3]);
    assert.equal((await post("question-viewer", { questionId: NORMAL + "-A" })).response.status, 200);

    const second = await post("question-search", { ...selection, paperNumbers: [3] });
    assert.equal(second.body.access.used, 2);
    assert.equal(second.body.access.canSearch, false);
    const beforeReplay = discoveryCalls;
    const replay = await post("question-finder/resume", selection);
    assert.equal(replay.response.status, 200);
    assert.equal(replay.body.trialConsumed, false);
    assert.equal(replay.body.searchId, concurrent[0].body.searchId);
    assert.equal(replay.body.access.used, 2);
    assert.equal(discoveryCalls, beforeReplay, "restoring a saved search must not re-rank");
    const exhausted = await post("question-finder/resume", { ...selection, query: "arrays", questionId: LOCKED, paperNumbers: [2] });
    assert.equal(exhausted.response.status, 402);
    assert.equal((await post("question-viewer", { questionId: LOCKED })).response.status, 403);

    const usersPath = path.join(dataDir, "users.json");
    const users = JSON.parse(fs.readFileSync(usersPath, "utf8"));
    const owned = users.users.find(user => user.id === session.body.user.id);
    owned.questionFinderSearches[0].questionIds.push("9618-S26-QP-21-Q7", WITHDRAWN.questionId, OTHER);
    fs.writeFileSync(usersPath, JSON.stringify(users));
    const history = await unlocked();
    assert.equal(history.response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(history.body.matches.map(match => match.id), [VISUAL, NORMAL, OTHER]);
    assert.deepEqual(history.body.access.remaining, 0);
    assert.equal(history.body.matches[0].sourceReferences, undefined, "history contains a minimal summary only");

    const alternate = await post("auth/signup", {
      email: "other-account@example.test", password: "Password123", firstName: "Other", lastName: "Test"
    }, { authenticated: false });
    assert.equal(alternate.response.status, 201);
    cookie = alternate.response.headers.get("set-cookie").split(";")[0];
    assert.deepEqual((await unlocked()).body.matches, []);
    assert.equal((await post("question-viewer", { questionId: NORMAL + "-A" })).response.status, 403);
    cookie = resumeCookie;
    assert.equal((await post("auth/logout", {})).response.status, 200);
    const revoked = await post("auth/bootstrap", {});
    assert.equal(revoked.response.status, 200);
    assert.equal(revoked.body.user, null);
    assert.equal((await post("auth/session", {})).response.status, 401);
    assert.equal((await unlocked()).response.status, 401);
  });
  await t.test("resume reuses persisted race winners and returns only previously unlocked siblings for a new key", async () => {
    const signup = await post("auth/signup", {
      email: "concurrent@example.test", password: "Password123", firstName: "Same key", lastName: "Test"
    }, { authenticated: false });
    assert.equal(signup.response.status, 201);
    cookie = signup.response.headers.get("set-cookie").split(";")[0];
    const selection = { query: "class", syllabusIds: [SYLLABUS], paperNumbers: [4], questionId: NORMAL + "-A" };

    const store = require("../src/server/questionSearches");
    const record = store.recordQuestionSearchWithQuota;
    store.recordQuestionSearchWithQuota = async options => {
      // Another request saves a narrower result set under this key between
      // the resume read and its quota transaction.
      assert.deepEqual(options.questionIds, [NORMAL, OTHER]);
      await record({ ...options, questionIds: [NORMAL], resultCount: 1 });
      return record(options);
    };
    try {
      const raced = await post("question-finder/resume", selection);
      assert.equal(raced.response.status, 200);
      assert.equal(raced.body.trialConsumed, false);
      assert.equal(raced.body.access.used, 1);
      assert.deepEqual(raced.body.matches.map(match => match.id), [NORMAL]);
    } finally {
      store.recordQuestionSearchWithQuota = record;
    }
    const fromAnotherSearch = await post("question-finder/resume", { ...selection, query: "a second topic" });
    assert.equal(fromAnotherSearch.response.status, 200);
    assert.equal(fromAnotherSearch.body.trialConsumed, false);
    assert.equal(fromAnotherSearch.body.access.used, 1);
    assert.deepEqual(fromAnotherSearch.body.matches.map(match => match.id), [NORMAL]);
    assert.equal((await post("question-viewer", { questionId: OTHER })).response.status, 403);
    assert.deepEqual((await unlocked()).body.matches.map(match => match.id), [NORMAL]);
  });

  await t.test("instant objective grades use official citations even when the account AI quota is exhausted", async () => {
    clientAddress = "192.0.2.9";
    const signup = await post("auth/signup", {
      email: "instant@example.test", password: "Password123", firstName: "Instant", lastName: "Test"
    }, { authenticated: false });
    assert.equal(signup.response.status, 201);
    cookie = signup.response.headers.get("set-cookie").split(";")[0];
    try {
      const access = await post("question-search", { query: OBJECTIVE, syllabusIds: [SYLLABUS], paperNumbers: [4] });
      assert.equal(access.response.status, 200);
      assert.equal(access.body.trialConsumed, true);
      process.env.PAPERLENS_FREE_AI_DAILY_LIMIT = "0";
      const scopeId = OBJECTIVE + "-A";
      const viewer = await post("question-viewer", { questionId: scopeId });
      assert.equal(viewer.body.question.assessmentScopes[0].gradingMode, "local_objective");
      const before = calls.length;
      for (const [userAnswer, score] of [["A. First choice: ✓", 1], ["B. Second choice: ✓", 0]]) {
        const { body, response } = await post("grade-answer", { questionId: OBJECTIVE, scopeId, userAnswer, localOnly: true });
        assert.equal(response.status, 200);
        assert.equal(body.gradingMode, "local_objective");
        assert.equal(body.quotaConsumed, false);
        const { used, limit, remaining, unlimited } = body.aiCoachQuota;
        assert.deepEqual({ used, limit, remaining, unlimited }, { used: 0, limit: 0, remaining: 0, unlimited: false });
        assert.equal(body.grading.score, score);
        assert.equal(body.citations[0].scopeId, scopeId);
        assert.equal(body.citations[0].quote, "A");
      }
      const malformed = await post("grade-answer", {
        questionId: OBJECTIVE, scopeId, userAnswer: "Unexpected prose", localOnly: true,
      });
      assert.equal(malformed.body.status, "INSTANT_CHECK_UNAVAILABLE");
      const hint = await post("explain-question", { questionId: OBJECTIVE, scopeId });
      assert.equal(hint.response.status, 429);
      assert.equal(hint.body.code, "AI_COACH_QUOTA_EXHAUSTED");
      assert.ok(Number(hint.response.headers.get("retry-after")) > 0);
      assert.equal(hint.body.aiCoachQuota.used, 0);
      const conversion = { questionId: OBJECTIVE, scopeId: OBJECTIVE + "-B" };
      const protectedHint = await post("explain-question", { questionId: OBJECTIVE, scopeId, localOnly: true });
      assert.equal(protectedHint.body.status, "INSTANT_CHECK_UNAVAILABLE");
      const freeHint = await post("explain-question", { ...conversion, localOnly: true });
      assert.equal(freeHint.response.status, 200);
      assert.equal(freeHint.body.quotaConsumed, false);
      assert.match(freeHint.body.text, /powers of 16/);
      assert.doesNotMatch(freeHint.body.text, /252/);
      assert.equal(freeHint.body.citations[0].quote, "252");
      const checked = await post("grade-answer", { ...conversion, userAnswer: "252", localOnly: true });
      assert.equal(checked.body.grading.officialAnswer, "252");
      assert.equal(checked.body.grading.score, 1);
      assert.equal(checked.body.quotaConsumed, false);
      assert.equal((await post("explain-question", { ...conversion, mode: "steps" })).response.status, 429);
      assert.equal(calls.length, before);
      process.env.PAPERLENS_FREE_AI_DAILY_LIMIT = "10";
      const steps = [{ kind: "text", text: "Use powers of 16." }, { kind: "text", text: "F = 15, C = 12 → 15 × 16 + 12 = 252" }];
      providerReplies.push(answer => modelReply({ steps: steps.slice(0, 1), citations: answer.citations }));
      const explanation = await post("explain-question", { ...conversion, mode: "steps" });
      assert.deepEqual(explanation.body.steps, steps);
      assert.equal(explanation.body.aiCoachQuota.used, 1);
      assert.equal(calls.length, before + 1);
    } finally {
      process.env.PAPERLENS_FREE_AI_DAILY_LIMIT = "10";
      clientAddress = undefined;
    }
  });

  await t.test("a precomputed hint verifies privately, survives zero credits and never substitutes for steps or grades", async () => {
    const { hints } = require("../src/server/practice-hints.v1.json");
    const { hintDigest } = require("../src/server/practiceHints");
    const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");
    const input = { questionId: OBJECTIVE, scopeId: OBJECTIVE + "-A" };
    const evidence = resolveEvidence(objectiveFixture(), input.scopeId, "grade");
    const entry = { line: 0, text: "Which choice matches the condition you were given?" };
    const before = calls.length;
    const prior = hints[input.scopeId];
    clientAddress = "192.0.2.80";
    process.env.PAPERLENS_FREE_AI_DAILY_LIMIT = "0";
    try {
      hints[input.scopeId] = { ...entry, sha256: hintDigest(evidence, entry) };
      const viewer = await post("question-viewer", input);
      assert.equal(viewer.body.question.assessmentScopes[0].freeHint, true);
      assert.ok(!JSON.stringify(viewer.body).includes(entry.text));
      assert.equal((await post("explain-question", input, { authenticated: false })).response.status, 401);
      for (const body of [input, { ...input, localOnly: true }]) {
        const result = await post("explain-question", body);
        assert.equal(result.response.status, 200);
        assert.equal(result.body.status, "VERIFIED_SOURCE_REFERENCES");
        assert.equal(result.body.hintSource, "precomputed");
        assert.equal(result.body.text, entry.text);
        assert.equal(result.body.quotaConsumed, false);
        assert.equal(result.body.citations[0].quote, undefined);
        assert.deepEqual(result.body.citations[0].pages, [8]);
      }
      assert.equal((await post("explain-question", { ...input, mode: "steps" })).response.status, 429);
      assert.equal((await post("grade-answer", { ...input, userAnswer: "A. First choice: ✓" })).body.grading.score, 1);
      hints[input.scopeId].text += "!";
      const stale = await post("explain-question", { ...input, localOnly: true });
      assert.equal(stale.body.status, "INSTANT_CHECK_UNAVAILABLE");
      assert.equal((await post("explain-question", input)).response.status, 429);
      assert.equal(calls.length, before);
    } finally {
      if (prior) hints[input.scopeId] = prior;
      else delete hints[input.scopeId];
      process.env.PAPERLENS_FREE_AI_DAILY_LIMIT = "10";
      clientAddress = undefined;
    }
  });

  await t.test("verified steps are private, free at zero credits and never silently upgrade a stale local request", async () => {
    const { explanations } = require("../src/server/practice-explanations.v1.json");
    const { explanationDigest } = require("../src/server/practiceExplanations");
    const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");
    const input = { questionId: OBJECTIVE, scopeId: OBJECTIVE + "-B" };
    const evidence = resolveEvidence(objectiveFixture(), input.scopeId, "grade");
    const entry = { steps: ["Read F as 15.", "Add C as 12."], working: "15 × 16 + 12\n= 252", answer: "252", lines: [0] };
    const before = calls.length;
    const prior = explanations[input.scopeId];
    clientAddress = "192.0.2.81";
    process.env.PAPERLENS_FREE_AI_DAILY_LIMIT = "0";
    try {
      explanations[input.scopeId] = { ...entry, sha256: explanationDigest(evidence, entry) };
      const viewer = (await post("question-viewer", input)).body.question;
      assert.equal(viewer.assessmentScopes.find(s => s.questionId === input.scopeId).freeSteps, true);
      assert.ok(!JSON.stringify(viewer).includes(entry.steps[0]));
      const request = { ...input, mode: "steps" };
      assert.equal((await post("explain-question", request, { authenticated: false })).response.status, 401);
      for (const body of [request, { ...request, localOnly: true }]) {
        const { response, body: help } = await post("explain-question", body);
        assert.equal(response.status, 200);
        assert.equal(help.status, "VERIFIED_SOURCE_REFERENCES");
        assert.equal(help.explanationSource, "precomputed");
        assert.equal(help.quotaConsumed, false);
        assert.equal(help.text, entry.answer);
        assert.deepEqual(help.steps.map(s => s.text), entry.steps);
        assert.equal(help.working, entry.working);
        assert.equal(help.citations[0].scopeId, input.scopeId);
        assert.equal(help.citations[0].quote, undefined);
      }
      assert.equal((await post("explain-question", input)).body.steps, undefined);
      explanations[input.scopeId].working += "!";
      const stale = await post("explain-question", { ...request, localOnly: true });
      assert.equal(stale.body.status, "INSTANT_CHECK_UNAVAILABLE");
      assert.equal((await post("explain-question", request)).response.status, 429);
      assert.equal(calls.length, before);
    } finally {
      if (prior) explanations[input.scopeId] = prior;
      else delete explanations[input.scopeId];
      process.env.PAPERLENS_FREE_AI_DAILY_LIMIT = "10";
      clientAddress = undefined;
    }
  });

  await t.test("verified chapter metadata stays passive and scoped search/resume only charge eligible hits", async () => {
    clientAddress = "192.0.2.10";
    const subject = { syllabusIds: [SYLLABUS], paperNumbers: [4] };
    const selection = { ...subject, query: "class", sectionKey: chapter };
    assert.equal((await post("question-search", selection, { authenticated: false })).response.status, 503);
    assert.equal((await post("question-search", { ...selection, sectionKey: "invalid" }, { authenticated: false })).response.status, 400);
    process.env.PAPERLENS_UI_CANDIDATE_DIR = verifiedDirectory;
    try {
      const signup = await post("auth/signup", {
        email: "chapter@example.test", password: "Password123", firstName: "Chapter", lastName: "Test"
      }, { authenticated: false });
      assert.equal(signup.response.status, 201);
      cookie = signup.response.headers.get("set-cookie").split(";")[0];

      const passive = await originalFetch(base + "/api/question-sections");
      assert.equal(passive.status, 200);
      const cards = await passive.json();
      assert.equal(cards.available, true);
      assert.deepEqual(cards.sections[chapter], [{
        questionId: NORMAL, scopeId: NORMAL + "-A", marks: 15, printedReference: "1(a)",
        questionPaperPages: [3], markSchemePages: [8],
        sourceReferences: {
          questionPaper: { url: "/textbook_syllabus/pastpaper/example_qp.pdf", pages: [3] },
          markScheme: { url: "/textbook_syllabus/pastpaper/example_ms.pdf", pages: [8] }
        }
      }]);
      assert.equal((await post("auth/bootstrap", {})).body.access.used, 0);

      const wrongChapter = await post("question-search", { ...selection, sectionKey: SYLLABUS + ":paper4:9618-99.9" });
      assert.equal(wrongChapter.response.status, 400);
      for (const body of [
        { ...selection, query: OTHER + "-A" },
        { ...selection, query: "unmapped sibling wording" },
        { ...selection, paperNumbers: [2] },
        { ...selection, sectionKey: SYLLABUS + ":paper1:9618-3.1", paperNumbers: [1] },
      ]) {
        const empty = await post("question-search", body);
        assert.equal(empty.response.status, 200);
        assert.equal(empty.body.sectionKey, body.sectionKey);
        assert.deepEqual(empty.body.matches, []);
        assert.equal(empty.body.access.used, 0);
      }

      const guest = await post("question-search", selection, { authenticated: false });
      assert.equal(guest.response.status, 200);
      assert.equal(guest.body.trialConsumed, false);
      assert.equal(guest.body.sectionKey, chapter);
      assert.deepEqual(guest.body.matches.map(match => [match.id, match.selectedScopeId]), [[NORMAL, NORMAL + "-A"]]);
      assert.deepEqual(guest.body.matches[0].sourceReferences.markScheme.pages, [8]);
      const exact = await post("question-search", { ...selection, query: NORMAL }, { authenticated: false });
      assert.equal(exact.body.matches[0].isExact, true);
      assert.equal(exact.body.matches[0].selectedScopeId, NORMAL + "-A");
      const unscoped = await post("question-search", { ...subject, query: selection.query }, { authenticated: false });
      assert.deepEqual(unscoped.body.matches.map(match => match.id), [NORMAL, OTHER]);

      const wrongIntent = await post("question-finder/resume", { ...selection, questionId: OTHER + "-A" });
      assert.equal(wrongIntent.response.status, 403);
      assert.equal((await post("auth/bootstrap", {})).body.access.used, 0);
      const first = await post("question-finder/resume", { ...selection, questionId: NORMAL + "-A" });
      assert.equal(first.response.status, 200);
      assert.equal(first.body.trialConsumed, true);
      assert.equal(first.body.access.used, 1);
      assert.equal(first.body.matches[0].selectedScopeId, NORMAL + "-A");
      assert.equal((await post("question-viewer", { questionId: NORMAL + "-A" })).response.status, 200);
      assert.equal((await post("question-viewer", { questionId: OTHER + "-A" })).response.status, 403);

      const replay = await post("question-finder/resume", { ...selection, paperNumbers: [3, 4], questionId: NORMAL + "-A" });
      assert.equal(replay.response.status, 200);
      assert.equal(replay.body.trialConsumed, false);
      assert.equal(replay.body.searchId, first.body.searchId);
      assert.equal(replay.body.access.used, 1);
      assert.deepEqual(replay.body.matches.map(match => match.selectedScopeId), [NORMAL + "-A"]);

      const next = await post("question-search", { ...selection, sectionKey: otherChapter });
      assert.equal(next.response.status, 200);
      assert.equal(next.body.access.used, 2);
      assert.equal(next.body.trialConsumed, true);
      assert.notEqual(next.body.searchId, first.body.searchId);
      assert.deepEqual(next.body.matches.map(match => match.selectedScopeId), [OTHER + "-A"]);
    } finally {
      clientAddress = undefined;
      delete process.env.PAPERLENS_UI_CANDIDATE_DIR;
    }
  });

});

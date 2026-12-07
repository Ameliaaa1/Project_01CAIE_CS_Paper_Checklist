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

function fakeIndex() {
  const rows = [record(NORMAL), record(VISUAL, { visual: true }),
    record(OTHER), record(WITHDRAWN.questionId, { withdrawn: true })];
  return {
    getQuestion(id) {
      for (const row of rows) {
        const scope = row.content.subQuestionStructure.find(s => s.questionId === id);
        if (scope) return { record: row, scopeId: scope.questionId, withdrawn: row.identity.questionId === WITHDRAWN.questionId };
      }
      return null;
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
      if (query === "zz-no-such-study-topic-418") return { matches: [], recommendations: [], truncated: false };
      return { matches: this.search(query, options), recommendations: [], truncated: false };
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
  const calls = [];
  let fabricated = false;
  process.env.DATA_DIR = dataDir;
  process.env.PAPERLENS_RAG_INDEX_DIR = dataDir;
  process.env.OPENAI_API_KEY = "test-only";
  process.env.SESSION_SECRET = "test-grounded-session";
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.DATABASE_URL;

  const loader = require("../src/retrieval/productionRagIndex");
  const realLoader = loader.loadProductionRagIndex;
  loader.loadProductionRagIndex = async () => fakeIndex();
  const handleRequest = require("../server");
  loader.loadProductionRagIndex = realLoader;
  const server = http.createServer(handleRequest);
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  t.after(async () => {
    global.fetch = originalFetch;
    for (const key of ["DATA_DIR", "PAPERLENS_RAG_INDEX_DIR", "OPENAI_API_KEY", "SESSION_SECRET", "PUBLIC_BASE_URL", "DATABASE_URL"]) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  global.fetch = async (url, config) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const payload = JSON.parse(config.body);
    const record = JSON.parse(payload.input[1].content);
    calls.push({ record, prompt: payload.input[0].content, store: payload.store });
    const citation = record.citations.find(item => item.id.startsWith("MS:"));
    const answer = {
      text: "Use an appropriate declaration.", score: 12, maxScore: 999,
      awardedPoints: ["Declaration"], missedPoints: [], issues: [], improvedAnswer: "DECLARE Value : INTEGER",
      citations: [{ id: citation.id, quote: fabricated ? "made up quote" : citation.text }]
    };
    return new Response(JSON.stringify({ output_text: JSON.stringify(answer) }));
  };
  let cookie = "";
  const base = `http://127.0.0.1:${server.address().port}`;
  async function post(route, body, { authenticated = true, origin = base } = {}) {
    const response = await originalFetch(`${base}/api/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(authenticated && { Cookie: cookie, Origin: origin }) },
      body: JSON.stringify(body)
    });
    return { response, body: await response.json() };
  }
  await t.test("health, signup and access control", async () => {
    assert.equal((await originalFetch(`${base}/api/health`)).status, 200);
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
    assert.deepEqual(grade.body.citations[0].pages, [8]);
    const payload = calls[0];
    assert.equal(payload.record.officialMaxScore, 15);
    assert.equal(payload.record.assessmentRules[0].parts[0].blocks[0].rows[1][0].text, "Declaration");
    assert.doesNotMatch(JSON.stringify(payload), /client substitution/);
    assert.match(payload.prompt, /0478.*9618/);
    assert.equal(payload.store, false);
    assert.equal((await post("explain-question", { questionId: NORMAL })).body.status, "VERIFIED_SOURCE_REFERENCES");
    assert.equal((await post("grade-answer", { questionId: NORMAL, userAnswer: "DECLARE Example : INTEGER" })).body.status,
      "SELECT_ASSESSED_LEAF");
    fabricated = true;
    const unverified = await post("explain-question", { questionId: NORMAL, scopeId: NORMAL + "-A" });
    assert.equal(unverified.response.status, 502);
    assert.equal(unverified.body.status, "UNVERIFIED_CITATION");
    assert.equal(unverified.body.text, undefined);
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
    const viewer = await post("question-viewer", { questionId: VISUAL });
    assert.equal(viewer.body.question.assessmentScopes[0].gradingStatus, "VISUAL_MARK_SCHEME_REQUIRED");
    assert.equal(calls.length, before);
  });
});

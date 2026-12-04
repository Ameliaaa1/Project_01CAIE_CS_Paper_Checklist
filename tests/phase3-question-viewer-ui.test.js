const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const publicDir = path.resolve(__dirname, "../public");
const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");

function bootBrowser(respond = () => ({})) {
  const nodes = new Map();
  const requests = [];
  const element = () => ({
    value: "", innerHTML: "", textContent: "", checked: false, hidden: false, dataset: {}, style: {},
    disabled: false, open: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, append() {}, remove() {}, focus() {}, setAttribute() {}, removeAttribute() {},
    querySelector: () => null, querySelectorAll: () => [], closest: () => null, scrollIntoView() {},
    getBoundingClientRect: () => ({ top: 0, height: 0 })
  });
  function getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  }
  const selected = [{ value: "caie-as-a-level-9618", checked: true }];
  const context = {
    console, setTimeout, clearTimeout, URLSearchParams, Blob,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: {
      body: element(), documentElement: element(), getElementById, querySelector: () => null,
      querySelectorAll: selector => selector === ".question-syllabus-input:checked" ? selected : [],
      addEventListener() {}, createElement: element
    },
    location: { protocol: "http:", search: "", hash: "", href: "http://localhost/" },
    requestAnimationFrame() {}, addEventListener() {}, removeEventListener() {},
    fetch: async (url, options) => {
      const body = options?.body ? JSON.parse(options.body) : undefined;
      requests.push({ url, body });
      const payload = url.startsWith("/assets/question-index.json")
        ? { dataSource: "PRODUCTION_CANONICAL", entries: [{ paper: "9618/31/M/J/21", section: "unknown",
          canonicalQuestionId: "9618-2021-MJ-31-Q3", question: "Past paper" }] }
        : url === "/api/analyze" ? { httpStatus: 404 } : respond(url, body);
      const status = payload?.httpStatus || 200;
      return { ok: status < 400, status, json: async () => payload };
    }
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(publicDir, "assets/paperlens-data.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(publicDir, "app.js"), "utf8"), context);
  return { nodes, getElementById, requests, context, run: script => vm.runInContext(script, context) };
}

const qp = { url: "/textbook_syllabus/pastpaper/9618_qp_31.pdf", pages: [4] };
const ms = { url: "/textbook_syllabus/pastpaper/9618_ms_31.pdf", pages: [5] };
const withdrawn = {
  id: "0478-S23-QP-22-Q5", assessmentStatus: "WITHDRAWN_BY_SCHEME",
  officialNotice: "The question has been removed from the question paper.",
  sourceReferences: { questionPaper: qp, markScheme: ms },
  assessmentScopes: [{ kind: "QUESTION", questionId: "0478-S23-QP-22-Q5", printedReference: "5", marks: 0,
    markScheme: { assessmentStatus: "WITHDRAWN_BY_SCHEME" } }]
};

function gradedQuestion(gradingStatus = "BOUND") {
  const root = "9618-S21-QP-31-Q3";
  const scope = root + "-A";
  return {
    id: root, syllabusId: "caie-as-a-level-9618", paperNumber: 3, source: "9618/31/M/J/21 Q3",
    sourceReferences: { questionPaper: qp, markScheme: ms },
    assessmentScopes: [
      { kind: "QUESTION", questionId: root, marks: 7, printedReference: "3", physicalPages: [4] },
      { kind: "LEAF", questionId: scope, printedReference: "(a)", prompt: "Compare the two values.", marks: 5,
        physicalPages: [4], gradingStatus, visualEvidence: [{ page: 5, url: ms.url }],
        markScheme: { entries: [{ id: "native-a", printedReference: "3(a)", marks: 5, parts: [
          { page: 5, blocks: [{ type: "TABLE", rows: [[{ role: "ROW_LABEL", text: "Show" },
            { text: "☑", rowSpan: 1, colSpan: 2, fill: [0.9, 0.9, 0.9] }]] },
          { type: "LIST", lines: [{ text: "Any five from:", startsItem: true }] },
          { type: "PSEUDOCODE", lines: [{ text: "   x ← y", indentPdfPoints: 17 }] },
          { type: "PARAGRAPH", lines: [{ text: "Score each correct line.", bbox: [4, 0, 15, 6],
            sourceSpans: [{ text: "Score each correct line.", bbox: [4, 0, 15, 6] }] },
            { text: "Duplicate from inside the diagram", bbox: [4, 12, 15, 17],
              sourceSpans: [{ text: "Duplicate from inside the diagram", bbox: [4, 12, 15, 17] }] }] },
          { type: "FIGURE", bbox: [1, 10, 20, 20] }] }
        ] }] } }
    ],
    renderingContract: {
      renderedFlow: { preRelease: [], question: [
        { type: "text", text: "Read the information <first>." },
        { type: "heading", label: "(a)", marks: 5, leafId: scope },
        { type: "code", lines: [{ text: '03    WRITEFILE "[BLANK_03]"', printedLineNumber: 3, indentLevel: 2 },
          { text: '04    WRITEFILE [BLANK_04]', printedLineNumber: 4, indentLevel: 2, slotIds: ["PSEUDOCODE_SLOT_04"] }] },
        { type: "table", nodeId: "table" }, { type: "figure", nodeId: "drawing", page: 4 }
      ] },
      structures: [
        { nodeId: "table", rows: [{ rowIndex: 0, cells: [{ text: "☑" }, { text: "Value" }] }] },
        { nodeId: "drawing", sourcePageNumber: 4, visualAssetUrl: "/api/question-figure?questionId=Q3&nodeId=drawing" }
      ]
    }
  };
}

test("9618 has distinct theory and practical panels, correct syllabus coverage and filtered paper archives", () => {
  const browser = bootBrowser();
  for (const paper of [3, 4]) {
    assert.match(html, new RegExp(`id="9618-paper-${paper}"`));
    assert.match(html, new RegExp(`id="paper9618Paper${paper}Checklist"`));
    assert.match(browser.getElementById("sidebarNav").innerHTML, new RegExp(`href="#9618-paper-${paper}"`));
  }
  const byPaper = browser.context.PaperLensData.asLevel9618Checklist;
  assert.equal(byPaper.paper2.map(chapter => chapter.chapter).join(","), "9,10,11,12");
  assert.equal(byPaper.paper3.map(chapter => chapter.chapter).join(","), "13,14,15,16,17,18,19,20");
  assert.equal(byPaper.paper4.map(chapter => chapter.chapter).join(","), "19,20");
  assert.match(browser.getElementById("paper9618Paper3Checklist").innerHTML, /id="caie-as-a-level-9618-section-9618-19-1"/);
  assert.match(browser.getElementById("paper9618Paper4Checklist").innerHTML, /id="caie-as-a-level-9618-paper-4-section-9618-19-1"/);
  browser.getElementById("pastPaper9618Filter").value = "4";
  browser.run('renderPastPaperArchive("pastPaperArchive9618", "caie-as-a-level-9618")');
  const archive = browser.getElementById("pastPaperArchive9618").innerHTML;
  assert.match(archive, /QP 41/);
  assert.doesNotMatch(archive, /QP 31/);
});

test("finder sends selected paper filter, hides withdrawals in discovery and allows exact lookup", async () => {
  const available = gradedQuestion();
  const browser = bootBrowser(url => {
    if (url === "/api/question-search") return { matches: [available, withdrawn] };
    if (url === "/api/question-viewer") return { question: withdrawn };
    return {};
  });
  browser.getElementById("questionFinderPaper").value = "3";
  await browser.run('renderQuestionFinderResults("protocol")');
  assert.deepEqual(browser.requests.find(row => row.url === "/api/question-search").body, {
    query: "protocol", syllabusIds: ["caie-as-a-level-9618"], paperNumbers: [3]
  });
  assert.match(browser.getElementById("questionFinderResults").innerHTML, /9618-S21-QP-31-Q3/);
  assert.doesNotMatch(browser.getElementById("questionFinderResults").innerHTML, /WITHDRAWN|0478-S23/);

  await browser.run('renderQuestionFinderResults("0478-s23-qp-22-q5")');
  assert.deepEqual(browser.requests.find(row => row.url === "/api/question-viewer").body, { questionId: withdrawn.id });
  assert.match(browser.getElementById("questionFinderResults").innerHTML, /官方已撤题\/不计分/);
});

test("historical exact lookup establishes the trial through search and opens the selected leaf", async () => {
  const question = gradedQuestion();
  const root = question.id;
  const second = root + "-B-I";
  question.assessmentScopes.push({
    kind: "LEAF", questionId: second, printedReference: "(b)(i)", marks: 2, prompt: "Trace through the loop."
  });
  question.renderingContract.renderedFlow.question.push(
    { type: "heading", label: "(b)(i)", marks: 2, leafId: second },
    { type: "text", text: "Trace through the loop." }
  );
  question.selectedScopeId = second;
  let found = false;
  const browser = bootBrowser(url => {
    if (url === "/api/question-search") {
      found = true;
      return { matches: [{ id: root, syllabusId: question.syllabusId, source: question.source }] };
    }
    if (url === "/api/question-viewer") return found ? { question } : { httpStatus: 403, error: "Not part of a trial search." };
    return {};
  });
  await browser.run('renderQuestionFinderResults("9618-2021-MJ-31-Q3-B-I")');
  assert.deepEqual(browser.requests.find(row => row.url === "/api/question-search").body, {
    query: second, syllabusIds: ["caie-as-a-level-9618"], paperNumbers: [3]
  });
  assert.match(browser.getElementById("questionFinderResults").innerHTML, /data-question-practice-id="9618-S21-QP-31-Q3-B-I"/);
  browser.context.opening = { target: { closest: () => ({ dataset: { questionPracticeId: second } }) } };
  await browser.run("handleQuestionPracticeClick(opening)");
  assert.equal(browser.getElementById("practiceQuestionLabel").textContent, "(b)(i) · 2 marks");
  assert.match(browser.getElementById("practiceCanonicalContent").innerHTML, /Trace through the loop\./);
  assert.equal(browser.getElementById("practiceQuestionText").hidden, true);
  assert.equal(browser.getElementById("practiceQuestionText").textContent, "");
});

test("canonical viewer preserves the ordered code, native tables, drawings, PDF pages and official rubric", () => {
  const browser = bootBrowser();
  browser.context.question = gradedQuestion();
  browser.run("openPracticeModal(question)");
  const canonical = browser.getElementById("practiceCanonicalContent").innerHTML;
  assert.match(canonical, /&lt;first&gt;/);
  assert.equal(browser.getElementById("practiceQuestionText").hidden, true);
  assert.match(canonical, /practice-code-number">03/);
  assert.match(canonical, /padding-inline-start:4ch">WRITEFILE &quot;\[BLANK_03\]&quot;/);
  assert.match(canonical, /practice-code-slot/);
  assert.match(canonical, /<table.*☑/);
  assert.match(canonical, /<img[^>]+\/api\/question-figure\?/);
  assert.match(canonical, /\.pdf#page=4/);
  const official = browser.getElementById("practiceSchemeContent").innerHTML;
  assert.match(official, /3\(a\) · 5 marks/);
  assert.match(official, /rowspan="1" colspan="2".*☑/);
  assert.match(official, /background-color:rgb\(230,230,230\)/);
  assert.match(official, /<ul><li>Any five from:/);
  assert.match(official, /padding-inline-start:17pt">x ← y/);
  assert.match(official, /Official scoring figure · PDF p. 5/);
  assert.match(official, /Score each correct line\./);
  assert.doesNotMatch(official, /Duplicate from inside/);
});

test("withdrawal and visual-only evidence block answer generation with official PDF links", async () => {
  const browser = bootBrowser();
  browser.context.withdrawn = withdrawn;
  browser.context.visual = gradedQuestion("VISUAL_MARK_SCHEME_REQUIRED");
  browser.run("openPracticeModal(withdrawn)");
  assert.equal(browser.getElementById("practiceAnswerFields").disabled, true);
  assert.equal(browser.getElementById("practiceRelated").hidden, true);
  assert.match(browser.getElementById("practiceAssessmentNotice").innerHTML, /官方已撤题\/不计分.*removed from the question paper/);
  await browser.run('requestPracticeReview("explain")');

  browser.run("openPracticeModal(visual)");
  assert.equal(browser.getElementById("practiceAnswerFields").disabled, true);
  assert.match(browser.getElementById("practiceAssessmentNotice").innerHTML, /需对照原评分表图形查看.*\.pdf#page=5/);
  browser.getElementById("practiceAnswer").value = "Local answer";
  await browser.run('requestPracticeReview("grade")');
  assert.ok(!browser.requests.some(({ url }) => ["/api/explain-question", "/api/grade-answer"].includes(url)));
});

test("grounded grade and explanation send the selected scope and render verified sources and related questions", async () => {
  const question = gradedQuestion();
  const scope = question.assessmentScopes[1].questionId;
  const similarity = { id: "9618-W24-QP-31-Q2", source: "9618/31/O/N/24 Q2" };
  const citations = [{ id: "MS:native-a", scopeId: scope, paperId: "9618-S21-QP-31-MS",
    url: ms.url, pages: [5], quote: "Verified rubric text" }];
  const browser = bootBrowser(url => {
    if (url === "/api/similar-questions") return { matches: [withdrawn, similarity] };
    return { status: "VERIFIED_SOURCE_REFERENCES", scopeId: scope, text: "Grounded explanation",
      grading: { score: 4, maxScore: 5, feedback: "Grounded grade" }, citations };
  });
  browser.context.question = question;
  browser.run("openPracticeModal(question)");
  browser.getElementById("practiceAnswer").value = "Answer with input";
  await browser.run('requestPracticeReview("grade")');
  assert.deepEqual(browser.requests.find(row => row.url === "/api/grade-answer").body,
    { questionId: question.id, scopeId: scope, userAnswer: "Answer with input" });
  const grade = browser.getElementById("practiceFeedback").innerHTML;
  assert.match(grade, /4\/5/);
  assert.match(grade, /PDF p. 5.*MS:native-a.*Verified rubric text/);
  await browser.run('requestPracticeReview("explain")');
  assert.ok(browser.requests.some(row => row.url === "/api/explain-question" && row.body.scopeId === scope));
  assert.match(browser.getElementById("practiceFeedback").innerHTML, /Grounded explanation.*Official sources/);

  browser.getElementById("practiceRelated").open = true;
  await browser.run("loadSimilarQuestions()");
  const matches = browser.getElementById("practiceRelatedContent").innerHTML;
  assert.match(matches, /9618-W24-QP-31-Q2/);
  assert.doesNotMatch(matches, /0478-S23-QP-22-Q5/);
});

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
  const storage = new Map();
  const element = () => ({
    value: "", innerHTML: "", textContent: "", checked: false, hidden: false, dataset: {}, style: {},
    disabled: false, open: false, isConnected: true,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, append() {}, remove() {}, focus() {}, setAttribute() {}, removeAttribute() {},
    replaceChildren() { this.innerHTML = ""; this.textContent = ""; },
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
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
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
        : url === "/api/analyze" ? { httpStatus: 404 } : await respond(url, body);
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
  const browser = bootBrowser((url, body) => {
    if (url === "/api/question-search") return { matches: body.query === withdrawn.id ? [withdrawn] : [available, withdrawn] };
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
  assert.deepEqual(browser.requests.filter(row => row.url === "/api/question-search").at(-1).body, {
    query: withdrawn.id, syllabusIds: ["caie-igcse-0478"], paperNumbers: [2]
  });
  assert.equal(browser.requests.some(row => row.url === "/api/question-viewer"), false);
  assert.match(browser.getElementById("questionFinderResults").innerHTML, /Withdrawn · not assessed/);
});

test("finder keeps only successful history, shows truncation and switches to a matching exact scope", async () => {
  const question = gradedQuestion();
  const browser = bootBrowser((url, body) => {
    if (url === "/api/question-search") return body.query === "class"
      ? { matches: [question], truncated: true }
      : { matches: body.query === withdrawn.id ? [withdrawn] : [] };
    return {};
  });

  browser.getElementById("questionFinderInput").value = "zz-no-such-study-topic-418";
  await browser.run('renderQuestionFinderResults("zz-no-such-study-topic-418")');
  assert.match(browser.getElementById("questionFinderStatus").textContent, /No matching/);
  assert.equal(browser.run("loadQuestionSearchHistory().length"), 0);
  await browser.run('renderQuestionFinderResults("class")');
  assert.match(browser.getElementById("questionFinderStatus").textContent, /Showing the first 1/);
  assert.equal(browser.run("loadQuestionSearchHistory().join()"), "class");

  browser.getElementById("questionFinderPaper").value = "4";
  await browser.run('renderQuestionFinderResults("0478/22/M/J/23 Q5")');
  const request = browser.requests.filter(entry => entry.url === "/api/question-search").at(-1);
  assert.equal(request.body.query, withdrawn.id);
  assert.equal(browser.getElementById("questionFinderPaper").value, "2");
  assert.match(browser.getElementById("questionFinderStatus").textContent, /Search scope changed to 0478 · Paper 2/);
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
    if (url === "/api/auth/bootstrap") return { user: { id: "verified-student", username: "Local test" } };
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

test("restored result cards reopen the official selected leaf", () => {
  const browser = bootBrowser();
  browser.context.match = { ...gradedQuestion(), selectedScopeId: "9618-S21-QP-31-Q3-A" };
  assert.match(browser.run("questionResultMarkup(match)"), /data-question-practice-id="9618-S21-QP-31-Q3-A"/);
});

test("a late return response cannot open practice after the learner navigates away", async () => {
  let finishReturn;
  const result = new Promise(resolve => { finishReturn = resolve; });
  const browser = bootBrowser(url => {
    if (url === "/api/auth/bootstrap") return { user: { id: "verified-student" } };
    if (url === "/api/question-finder/resume") return result;
    return {};
  });
  await browser.run("practiceAccountReady");
  const question = gradedQuestion();
  browser.context.location.hash = "#question-finder";
  browser.context.sessionStorage.setItem("paperlensFinderReturnV1", JSON.stringify({
    version: 1, createdAt: Date.now(), returnTo: "/index.html#question-finder",
    query: "trace table", syllabusIds: [question.syllabusId], paper: "3", questionId: question.id, scopeId: question.id + "-A"
  }));
  const resuming = browser.run("restoreFinderReturn()");
  assert(browser.requests.some(({ url }) => url === "/api/question-finder/resume"));
  browser.context.location.hash = "#as-a-level-9618";
  finishReturn({ matches: [question] });
  await resuming;
  assert.equal(browser.requests.some(({ url }) => url === "/api/question-viewer"), false);
  assert.equal(browser.run("questionFinderLoading"), false);
  assert.equal(browser.run("state.activePracticeQuestion"), null);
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

test("the source-bound code view keeps the original editable response keys and indentation", () => {
  const question = gradedQuestion();
  const scopeId = question.id + "-A";
  const binding = { leafId: scopeId, scope: "leaf", page: 4 };
  const blank = name => ({ ...binding, type: "response", responseType: "answer_line", areaId: scopeId + "::" + name });
  const firstBlank = blank("first");
  const secondBlank = blank("second");
  const print = text => ({ ...binding, type: "text", text });
  const browser = bootBrowser();
  browser.context.question = question;
  browser.context.scope = { scopeId, gradingStatus: "BOUND" };
  browser.context.baseline = [
    { ...binding, type: "inlineResponse", parts: [print("IF Count = "), firstBlank, print(" THEN")] },
    { ...binding, type: "inlineResponse", parts: [print("RETURN "), secondBlank] }
  ];
  browser.run("question.renderingContract.renderedFlow.question.push(...baseline)");
  browser.run("canonicalQuestionMarkup(question, { scope, fullQuestion: false })");
  const originalKeys = browser.run("JSON.stringify([...practiceSourceFields.keys()])");
  const sameRows = browser.run(`
    question.renderingContract.renderedFlow.question = [{
      ...baseline[0], type: "code",
      lines: [
        { text: "FUNCTION Example()", indentColumns: 0 },
        { text: "IF Count = THEN", indentColumns: 2, parts: baseline[0].parts },
        { text: "RETURN", indentColumns: 4, parts: baseline[1].parts },
        { text: "ENDFUNCTION", indentColumns: 0 }
      ]
    }];
    canonicalQuestionMarkup(question, { scope, fullQuestion: false });
  `);
  assert.equal(browser.run("JSON.stringify([...practiceSourceFields.keys()])"), originalKeys);
  assert.equal((sameRows.match(/class="practice-code"/g) || []).length, 1);
  assert.equal((sameRows.match(/data-practice-field=/g) || []).length, 2);
  assert.match(sameRows, /padding-inline-start:2ch"><span>IF Count = <\/span><input[^>]*><span> THEN<\/span>/);
  assert.match(sameRows, /padding-inline-start:4ch"><span>RETURN <\/span><input/);
  assert.doesNotMatch(sameRows, /practice-flow-inline/);
  assert.equal(browser.run('questionRichText("Use a form()", [{ text: "Use a " }, { text: "form()", code: true }])'),
    "Use a <code>form()</code>");
});

test("current-part view retains first-child group context without exposing sibling inputs", () => {
  const question = gradedQuestion();
  const first = question.id + "-B-I";
  const second = question.id + "-B-II";
  question.assessmentScopes.push(
    { kind: "LEAF", questionId: first, hierarchyPath: ["b", "i"], gradingStatus: "BOUND" },
    { kind: "LEAF", questionId: second, hierarchyPath: ["b", "ii"], gradingStatus: "BOUND" }
  );
  question.renderingContract.renderedFlow.question.push(
    { type: "groupHeading", label: "(b)", page: 4 },
    { type: "text", text: "Shared first-child introduction", leafId: first, page: 4 },
    { type: "table", nodeId: "table", canonicalOwnerId: question.id, scope: "sharedContext", page: 4 },
    { type: "code", text: "GIVEN fixed-code", leafId: first, page: 4 },
    { type: "heading", label: "(i)", leafId: first, page: 4 },
    { type: "text", text: "Sibling-specific body", leafId: first, scope: "leaf", page: 4 },
    { type: "response", responseType: "answer_line", areaId: first + "::slot", leafId: first, page: 4 },
    { type: "heading", label: "(ii)", leafId: second, page: 4 },
    { type: "response", responseType: "answer_line", areaId: second + "::slot", leafId: second, page: 4 }
  );
  const browser = bootBrowser();
  browser.context.question = question;
  browser.context.scope = { scopeId: second, gradingStatus: "BOUND" };
  const markup = browser.run("canonicalQuestionMarkup(question, { scope, fullQuestion: false })");
  assert.match(markup, /Shared first-child introduction/);
  assert.match(markup, /practice-native-table.*Value/);
  assert.match(markup, /GIVEN fixed-code/);
  assert.match(markup, /data-practice-field="[^"]*Q3-B-II::slot/);
  assert.doesNotMatch(markup, /Sibling-specific body|Q3-B-I::slot/);
  assert.equal((markup.match(/data-practice-field=/g) || []).length, 1);
});

test("the workbench waits for account identity before enabling draft entry", async () => {
  const question = gradedQuestion();
  let confirmSession;
  const session = new Promise(resolve => { confirmSession = resolve; });
  const browser = bootBrowser(url => {
    if (url === "/api/auth/bootstrap") return session;
    if (url === "/api/question-viewer") return { question };
    return {};
  });
  browser.context.opening = { target: { closest: () => ({ dataset: { questionPracticeId: question.id } }) } };
  const opened = browser.run("handleQuestionPracticeClick(opening)");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(browser.getElementById("practiceAnswerFields").disabled, true);
  assert.equal(browser.run("state.activePracticeQuestion"), null);

  confirmSession({ user: { id: "verified-student", username: "Verified student" } });
  await opened;
  assert.equal(browser.getElementById("practiceAnswerFields").disabled, false);
  assert.match(browser.run("practiceDraftKey().key"), /user:verified-student/);
});

test("withdrawal and visual-only evidence block answer generation with official PDF links", async () => {
  const browser = bootBrowser();
  browser.context.withdrawn = withdrawn;
  browser.context.visual = gradedQuestion("VISUAL_MARK_SCHEME_REQUIRED");
  browser.run("openPracticeModal(withdrawn)");
  assert.equal(browser.getElementById("practiceAnswerFields").disabled, true);
  assert.equal(browser.getElementById("practiceRelated").hidden, true);
  assert.match(browser.getElementById("practiceAssessmentNotice").innerHTML, /Withdrawn · not assessed.*removed from the question paper/);
  await browser.run('requestPracticeReview("explain")');

  browser.run("openPracticeModal(visual)");
  assert.equal(browser.getElementById("practiceAnswerFields").disabled, true);
  assert.match(browser.getElementById("practiceAssessmentNotice").innerHTML, /Use the official scoring figure.*\.pdf#page=5/);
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

test("completion is account-bound and requires every gradable part", async () => {
  const question = gradedQuestion();
  const first = question.assessmentScopes[1];
  const second = { ...first, questionId: question.id + "-B", printedReference: "(b)" };
  question.assessmentScopes.push(second, {
    ...first, questionId: question.id + "-C", printedReference: "(c)", gradingStatus: "VISUAL_MARK_SCHEME_REQUIRED"
  });
  const browser = bootBrowser((url, body) => url === "/api/auth/bootstrap"
    ? { user: { id: "test-first", username: "Local test" } }
    : {
      status: "VERIFIED_SOURCE_REFERENCES", scopeId: body?.scopeId,
      grading: { score: 1, maxScore: 5, feedback: "Verified grade" },
    });
  browser.context.question = question;
  await browser.run("syncAuthStateFromServer()");
  browser.run("openPracticeModal(question)");
  browser.getElementById("practiceAnswer").value = "First attempt";
  await browser.run('requestPracticeReview("grade")');
  assert.equal(browser.run("isQuestionCompleted(question.id)"), false);

  browser.run("state.activePracticePartIndex = 1; renderActivePracticePart()");
  browser.getElementById("practiceAnswer").value = "Second attempt";
  await browser.run('requestPracticeReview("grade")');
  assert.equal(browser.run("isQuestionCompleted(question.id)"), true);
  assert.equal(browser.run('practiceAccountScope = "user:test-second"; isQuestionCompleted(question.id)'), false);
  assert.equal(browser.run('practiceAccountScope = "user:test-first"; isQuestionCompleted(question.id)'), true);
});

test("an expired viewer request opens a fresh sign-in gate for the same question", async () => {
  const question = gradedQuestion();
  const browser = bootBrowser(url => {
    if (url === "/api/auth/bootstrap") return { user: { id: "expired-student" } };
    if (url === "/api/question-viewer") return { httpStatus: 401 };
    return {};
  });
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.context.trigger = browser.getElementById("questionFinderInput");
  await browser.run("openPracticeQuestion(question.id, trigger)");
  assert.equal(browser.getElementById("practiceModal").hidden, false);
  assert.equal(browser.getElementById("practiceAuthGate").hidden, false);
  assert.match(browser.getElementById("practiceAuthMessage").textContent, /Your session ended/);
  assert.equal(browser.run("practiceAuthQuestionId"), question.id);
  assert.equal(browser.run("practiceAccountScope"), "guest");
});

test("changing accounts closes the previous practice view and clears its displayed answer", async () => {
  const question = gradedQuestion();
  const browser = bootBrowser(url => {
    if (url === "/api/auth/bootstrap") return { user: { id: "first-learner" } };
    if (url === "/api/question-viewer") return { question };
    return {};
  });
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.context.trigger = browser.getElementById("questionFinderInput");
  await browser.run("openPracticeQuestion(question.id, trigger)");
  browser.getElementById("practiceAnswer").value = "First account only.";
  browser.getElementById("practiceFeedback").innerHTML = "Private feedback";
  browser.run('acceptAccount({ id: "second-learner" });');
  assert.equal(browser.getElementById("practiceModal").hidden, true);
  assert.equal(browser.getElementById("practiceAnswer").value, "");
  assert.equal(browser.getElementById("practiceFeedback").innerHTML, "");
  assert.equal(browser.run("state.activePracticeQuestion"), null);
  assert.equal(browser.run("practiceAccountScope"), "user:second-learner");
});

test("keyword checking preserves the positions of omitted answers", async () => {
  const browser = bootBrowser();
  browser.context.question = gradedQuestion();
  browser.run("openPracticeModal(question)");
  const querySelectorAll = browser.context.document.querySelectorAll;
  browser.context.document.querySelectorAll = selector => selector === "[data-keyword-input]"
    ? [{ dataset: { keywordInput: "1" }, value: "algorithm" }, { dataset: { keywordInput: "2" }, value: "" }]
    : querySelectorAll(selector);
  browser.run('state.activePracticeMode = "template"; state.activeTemplateKeywords = ["compression", "algorithm", "binary"]');
  await browser.run('requestPracticeReview("grade")');
  const feedback = browser.getElementById("practiceFeedback").innerHTML;
  assert.match(feedback, /<strong>1\/3<\/strong>/);
  assert.match(feedback, /2\. algorithm<\/span>\s*<em>Correct<\/em>/);
  assert.ok(!browser.requests.some(({ url }) => url === "/api/grade-answer"));
});

test("a failed review leaves the draft and gives direct access to the official scheme", async () => {
  const browser = bootBrowser(url => url === "/api/grade-answer"
    ? { httpStatus: 503, error: "Raw provider configuration detail" } : {});
  browser.context.question = gradedQuestion();
  browser.run("openPracticeModal(question)");
  browser.getElementById("practiceAnswer").value = "An answer to keep";
  await browser.run('requestPracticeReview("grade")');
  assert.equal(browser.getElementById("practiceAnswer").value, "An answer to keep");
  assert.match(browser.getElementById("practiceStatus").textContent, /draft is still here/i);
  assert.match(browser.getElementById("practiceFeedback").innerHTML, /data-practice-show-scheme/);
  assert.doesNotMatch(browser.getElementById("practiceStatus").textContent, /configuration/);

  browser.getElementById("practiceAnswer").value = "a".repeat(5001);
  await browser.run('requestPracticeReview("grade")');
  assert.match(browser.getElementById("practiceStatus").textContent, /5,000 characters/);
  assert.equal(browser.requests.filter(({ url }) => url === "/api/grade-answer").length, 1);
});

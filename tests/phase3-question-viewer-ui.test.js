const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const publicDir = path.resolve(__dirname, "../public");
const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");

function bootBrowser(respond = () => ({}), storage = new Map()) {
  const nodes = new Map();
  const requests = [];
  const session = new Map();
  const listeners = new Map();
  const element = () => ({
    value: "", innerHTML: "", textContent: "", checked: false, hidden: false, dataset: {}, style: {},
    disabled: false, open: false, isConnected: true,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener(type, handler) { this[type] = handler; }, append() {}, remove() {}, focus() {}, setAttribute() {}, removeAttribute() {},
    replaceChildren() { this.innerHTML = ""; this.textContent = ""; },
    querySelector: () => null, querySelectorAll: () => [], closest: () => null, scrollIntoView() {},
    getBoundingClientRect: () => ({ top: 0, height: 0 })
  });
  function getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  }
  const syllabuses = [
    { ...element(), value: "caie-igcse-0478" },
    { ...element(), value: "caie-as-a-level-9618", checked: true }
  ];
  const selectSyllabuses = (...ids) => {
    syllabuses.forEach(input => { input.checked = ids.includes(input.value); });
  };
  const context = {
    console, setTimeout, clearTimeout, URLSearchParams, Blob,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    sessionStorage: { getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, value) },
    document: {
      body: element(), documentElement: element(), getElementById, querySelector: () => null,
      querySelectorAll: selector => selector === ".question-syllabus-input:checked"
        ? syllabuses.filter(input => input.checked)
        : selector === ".question-syllabus-input" ? syllabuses : [],
      addEventListener() {}, createElement: element
    },
    location: { protocol: "http:", search: "", hash: "", href: "http://localhost/" },
    requestAnimationFrame() {}, addEventListener(type, handler) { listeners.set(type, handler); }, removeEventListener() {},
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
  vm.runInContext(fs.readFileSync(path.join(publicDir, "assets/9618.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(publicDir, "app.js"), "utf8"), context);
  return { nodes, getElementById, requests, context, selectSyllabuses, listeners, run: script => vm.runInContext(script, context) };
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

test("home opens Checklist and Notes, honours a Finder link and restores the checklist on Back", () => {
  assert.match(html, /data-workspace-tab="study" aria-current="page"[\s\S]*data-workspace-tab="find">[\s\S]*data-workspace-tab="archive"/);
  assert.match(html, /id="igcse-0478" data-workspace-view="study" data-workspace-syllabus="0478">/);
  assert.match(html, /id="question-finder" data-workspace-view="find" hidden>/);

  const { getElementById, listeners, context } = bootBrowser();
  const study = getElementById("igcse-0478");
  const finder = getElementById("question-finder");
  study.dataset.workspaceView = "study";
  finder.dataset.workspaceView = "find";
  finder.closest = selector => selector === "[data-workspace-view]" ? finder : null;
  const queryAll = context.document.querySelectorAll;
  context.document.querySelectorAll = selector => selector === "[data-workspace-view]" ? [study, finder] : queryAll(selector);

  listeners.get("load")();
  assert.deepEqual([study.hidden, finder.hidden], [false, true]);
  context.location.hash = "#question-finder";
  listeners.get("hashchange")();
  assert.deepEqual([study.hidden, finder.hidden], [true, false]);
  context.location.hash = "";
  listeners.get("hashchange")();
  assert.deepEqual([study.hidden, finder.hidden], [false, true]);
});

test("course links reveal only the selected outline path, with the checklist anchor selecting its paper", () => {
  const browser = bootBrowser();
  const rendered = browser.getElementById("sidebarNav").innerHTML;
  assert.doesNotMatch(html + rendered, /checklist-nav-branch/);
  assert.match(rendered, /class="nav-branch paper-nav-branch">\s*<div class="nav-branch-row">\s*<a class="nav-link level-1" href="#paper-1">/);

  function outlineBranch(parent = null) {
    const node = { expanded: false, children: [], ariaExpanded: "false" };
    node.parentElement = { closest: () => parent };
    node.classList = {
      toggle: (_name, expanded) => { node.expanded = expanded; },
      contains: () => node.expanded
    };
    node.querySelector = () => ({ setAttribute: (_name, value) => { node.ariaExpanded = value; } });
    node.querySelectorAll = () => node.children.filter(child => child.expanded);
    if (parent) parent.children.push(node);
    return node;
  }
  const course = outlineBranch();
  const paper = outlineBranch(course);
  const chapter = outlineBranch(paper);
  const otherChapter = outlineBranch(paper);
  const link = (hash, branch) => ({ hash, closest: () => branch });
  const paperLink = {
    ...link("#paper-1", paper),
    setAttribute: (_name, value) => { paper.current = value; }
  };
  const nav = browser.getElementById("sidebarNav");
  browser.context.links = [link("#igcse-0478", course), paperLink, link("#section-1-1", chapter)];
  nav.querySelectorAll = () => browser.context.links;
  browser.context.checklist = { closest: () => ({ id: "paper-1" }) };

  browser.run('openSidebarBranch("#igcse-0478")');
  assert.equal(course.expanded, true);
  assert.equal(paper.expanded, false);
  browser.run('openSidebarBranch("#section-1-1")');
  assert.equal(paper.expanded, true);
  assert.equal(chapter.ariaExpanded, "true");
  assert.equal(otherChapter.expanded, false);
  browser.run('openSidebarBranch("#paper-1-checklist", checklist); setCurrentNavLink(links, checklist, "#paper-1-checklist")');
  assert.equal(paper.current, "location");
  assert.equal(paper.expanded, true);
  assert.equal(chapter.ariaExpanded, "false");
  assert.equal(otherChapter.expanded, false);
});

test("the PaperLens logo opens the same Checklist and Notes entry as the Study tab", () => {
  const browser = bootBrowser();
  assert.match(html, /class="brand" href="#paper-1-checklist"/);
  const brand = { setAttribute: (_name, href) => { brand.href = href; } };
  const studyTab = { dataset: { workspaceTab: "study" }, setAttribute() {}, removeAttribute() {} };
  browser.context.document.querySelector = selector => selector === ".topbar .brand" ? brand : null;
  browser.context.document.querySelectorAll = selector => selector === "[data-workspace-tab]" ? [studyTab] : [];
  browser.context.target = { closest: () => ({
    dataset: { workspaceSyllabus: "9618", workspaceView: "study" }, querySelectorAll: () => []
  }) };
  browser.run("showWorkspace(target)");
  assert.equal(brand.href, "#9618-paper-1-checklist");
  assert.equal(brand.href, studyTab.href);
  const finder = browser.getElementById("question-finder");
  finder.dataset.workspaceView = "find";
  finder.closest = () => finder;
  browser.run('showWorkspace($("question-finder"))');
  assert.equal(brand.href, "#9618-paper-1-checklist");
});

test("Finder access shows the real trial balance and leaves free replay available", () => {
  const browser = bootBrowser();
  const title = browser.getElementById("questionFinderAccessTitle");
  const detail = browser.getElementById("questionFinderAccessDetail");
  const badge = browser.getElementById("questionFinderAccessQuota");
  const signIn = browser.getElementById("questionFinderLoginLink");
  const search = browser.getElementById("questionFinderSubmit");
  const render = access => {
    browser.context.access = access;
    browser.run("renderQuestionFinderAccess(access)");
  };

  assert.match(html, /Guest preview · 2 free searches after log in/);
  render({ loggedIn: false, purchased: false, remaining: 0, trialLimit: 2, canSearch: false });
  assert.equal(title.textContent, "Guest preview · 2 free searches after log in");
  assert.match(detail.textContent, /Log in or sign up to open questions.*Only distinct searches with results/);
  assert.equal(signIn.hidden, false);
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "");

  for (const remaining of [2, 1, 0]) {
    render({ loggedIn: true, purchased: false, remaining, trialLimit: 2, canSearch: remaining > 0 });
    assert.equal(title.textContent, remaining + " / 2 free searches remaining");
    assert.equal(badge.textContent, remaining + " / 2 left");
    assert.equal(badge.hidden, false);
    assert.equal(signIn.hidden, true);
    assert.match(detail.textContent, /Repeat .*search.*unlock.*question ID.*free/i);
    assert.equal(search.disabled, false, "Keep replay and unlocked question lookup available");
  }

  render({ loggedIn: true, purchased: true, remaining: null, trialLimit: 2, canSearch: true });
  assert.equal(title.textContent, "Full Access · Unlimited searches");
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "");
  assert.equal(signIn.hidden, true);
});

test("finder searches all papers in the selected syllabus and keeps exact withdrawals discoverable", async () => {
  const available = gradedQuestion();
  const browser = bootBrowser((url, body) => {
    if (url === "/api/question-search") return { matches: body.query === withdrawn.id ? [withdrawn] : [available, withdrawn] };
    return {};
  });
  assert.doesNotMatch(html, /questionFinderPaper|questionFinderUnlocked|questionFinderResultsLink|question-finder-hint|question-finder-topics|topic-suggestion-row|workspaceProgress|workspace-context/);
  assert.match(html, /placeholder="e\.g\. AI, IP, OS, 0478\/11\/M\/J\/25 Q1"/);
  await browser.run('renderQuestionFinderResults("protocol")');
  assert.deepEqual(browser.requests.find(row => row.url === "/api/question-search").body, {
    query: "protocol", syllabusIds: ["caie-as-a-level-9618"]
  });
  assert.match(browser.getElementById("questionFinderResults").innerHTML, /9618-S21-QP-31-Q3/);
  assert.doesNotMatch(browser.getElementById("questionFinderResults").innerHTML, /WITHDRAWN|0478-S23/);

  browser.selectSyllabuses("caie-igcse-0478");
  await browser.run('renderQuestionFinderResults("0478-s23-qp-22-q5")');
  assert.deepEqual(browser.requests.filter(row => row.url === "/api/question-search").at(-1).body, {
    query: withdrawn.id, syllabusIds: ["caie-igcse-0478"], paperNumbers: [2]
  });
  assert.equal(browser.requests.some(row => row.url === "/api/question-viewer"), false);
  assert.match(browser.getElementById("questionFinderResults").innerHTML, /Withdrawn · not assessed/);
});

test("finder keeps successful history and requires the exact question’s syllabus to be selected", async () => {
  const question = gradedQuestion();
  const topTen = Array.from({ length: 10 }, (_, index) => ({
    ...question, id: "9618-S21-QP-31-Q" + (index + 1),
  }));
  const browser = bootBrowser((url, body) => {
    if (url === "/api/question-search") return body.query === "class"
      ? { matches: topTen, truncated: true }
      : { matches: body.query === withdrawn.id ? [withdrawn] : [] };
    return {};
  });

  browser.getElementById("questionFinderInput").value = "zz-no-such-study-topic-418";
  await browser.run('renderQuestionFinderResults("zz-no-such-study-topic-418")');
  assert.match(browser.getElementById("questionFinderStatus").textContent, /No matching/);
  assert.equal(browser.run("loadQuestionSearchHistory().length"), 0);
  await browser.run('renderQuestionFinderResults("class")');
  assert.equal(browser.getElementById("questionFinderStatus").textContent,
    "Showing the first 10 matching questions. Narrow your topic or change the selected syllabuses to see more specific matches.");
  assert.equal(browser.run("loadQuestionSearchHistory().join()"), "class");

  const searchCount = browser.requests.filter(entry => entry.url === "/api/question-search").length;
  await browser.run('renderQuestionFinderResults("0478/22/M/J/23 Q5")');
  assert.equal(browser.requests.filter(entry => entry.url === "/api/question-search").length, searchCount);
  assert.match(browser.getElementById("questionFinderStatus").textContent, /Select syllabus 0478/);
  assert.equal(browser.getElementById("questionFinderResetScope").hidden, false);

  browser.selectSyllabuses("caie-igcse-0478", "caie-as-a-level-9618");
  await browser.run('renderQuestionFinderResults("0478/22/M/J/23 Q5")');
  const request = browser.requests.filter(entry => entry.url === "/api/question-search").at(-1);
  assert.deepEqual(request.body, { query: withdrawn.id, syllabusIds: ["caie-igcse-0478"], paperNumbers: [2] });
  assert.deepEqual([...browser.run("selectedQuestionSyllabusIds()")], ["caie-igcse-0478", "caie-as-a-level-9618"]);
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
  assert.doesNotMatch(html, /practiceQuestionLabel|practice-current-question/);
  assert.match(browser.getElementById("practiceCanonicalContent").innerHTML, /aria-current="true">\(b\)\(i\) <small>\[2\]<\/small>/);
  assert.match(browser.getElementById("practiceCanonicalContent").innerHTML, /Trace through the loop\./);
  assert.equal(browser.getElementById("practiceQuestionText").hidden, true);
  assert.equal(browser.getElementById("practiceQuestionText").textContent, "");
});

test("Finder result text and the Open question button share the exact selected leaf while preview stays independent", () => {
  const browser = bootBrowser();
  browser.context.match = { ...gradedQuestion(), selectedScopeId: "9618-S21-QP-31-Q3-A",
    matchedReference: "(a)", selectedSourceReferences: { questionPaper: qp }, matchedText: "Compare the two values." };
  const markup = browser.run("questionResultMarkup(match)");
  assert.match(markup, /<button class="question-card-open" type="button" data-question-practice-id="9618-S21-QP-31-Q3-A"[^>]*>\s*<span class="question-title-line">[\s\S]*?<strong>Q3\(a\)<\/strong>[\s\S]*?<span class="question-card-prompt">[\s\S]*?<\/button>/);
  assert.match(markup, /<button class="question-practice-button" type="button" data-question-practice-id="9618-S21-QP-31-Q3-A">Open question<\/button>/);
  assert.match(markup, /<button class="question-preview-button" type="button" data-question-preview-pdf-url="[^"]+\.pdf#page=4">/);
});

test("Finder highlights whole search tokens and escapes the original prompt", () => {
  const browser = bootBrowser();
  browser.context.highlightText = "AI and main use ai, éai, AI2 and <code>&amp;";
  assert.equal(browser.run('highlightSearchTerm(highlightText, "ai ai code amp")'),
    "<mark>AI</mark> and main use <mark>ai</mark>, éai, AI2 and &lt;<mark>code</mark>&gt;&amp;<mark>amp</mark>;");
});

test("Finder describes equivalent variant papers clearly", () => {
  const browser = bootBrowser();
  const question = "Read the scenario and explain two ways the system can check the numbers before it stores the results for future reference.";
  browser.context.matches = [1, 2, 3].map(variant => ({
    id: `0478-S25-QP-1${variant}-Q4`, question,
  }));
  assert.match(browser.run("questionFinderResultGroups(matches.slice(0, 2))"), /Same question in 1 other variant paper<\/summary>/);
  assert.match(browser.run("questionFinderResultGroups(matches)"), /Same question in 2 other variant papers<\/summary>/);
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
  assert.deepEqual(browser.requests.find(({ url }) => url === "/api/question-finder/resume").body.paperNumbers, [3]);
  browser.context.location.hash = "#as-a-level-9618";
  finishReturn({ matches: [question] });
  await resuming;
  assert.equal(browser.requests.some(({ url }) => url === "/api/question-viewer"), false);
  assert.equal(browser.run("questionFinderLoading"), false);
  assert.equal(browser.run("state.activePracticeQuestion"), null);
});

test("a section login return opens the exact practice card without searching or replacing a newer viewer", async () => {
  const browser = bootBrowser();
  await browser.run("practiceAccountReady");
  const section = browser.getElementById("section-1-2");
  section.id = "section-1-2";
  const bank = browser.getElementById("section-bank");
  bank.dataset.sectionQuestionIndex = "caie-igcse-0478:paper1:1.2";
  const notes = browser.getElementById("section-notes");
  const list = browser.getElementById("section-practice-list");
  const button = browser.getElementById("section-practice-card");
  button.dataset.questionPracticeId = "0478-W23-QP-12-Q5-C";
  section.querySelector = selector => selector === "[data-section-question-index]" ? bank : null;
  bank.closest = selector => selector === "[data-notes-section]" ? notes : null;
  bank.querySelector = selector => selector === "[data-section-question-results]" ? list : null;
  list.querySelectorAll = selector => selector === "[data-question-practice-id]" ? [button] : [];

  const calls = [];
  browser.context.openedSections = calls;
  browser.context.sectionIntent = {
    sectionAnchor: section.id, sectionKey: bank.dataset.sectionQuestionIndex, scopeId: button.dataset.questionPracticeId,
  };
  let loaded;
  browser.context.sectionLoaded = new Promise(resolve => { loaded = resolve; });
  browser.run(`
    state.auth.loggedIn = true;
    scrollToAnchorTarget = hash => { window.location.hash = hash; };
    renderSectionQuestionResults = () => sectionLoaded;
    openPracticeQuestion = (scopeId, trigger) => openedSections.push({ scopeId, trigger });
  `);

  const returning = browser.run("restoreSectionFinderReturn(sectionIntent)");
  assert.equal(notes.open, true);
  browser.run("practiceOpenRequest++");
  loaded();
  await returning;
  assert.equal(calls.length, 0, "a pending return must not replace a newer viewer");

  await browser.run("restoreSectionFinderReturn(sectionIntent)");
  assert.equal(browser.context.location.hash, "#section-1-2");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].scopeId, "0478-W23-QP-12-Q5-C");
  assert.equal(calls[0].trigger, button);
  assert.equal(browser.requests.some(({ url }) =>
    url === "/api/question-search" || url === "/api/question-finder/resume"), false);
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
  assert.doesNotMatch(official, /3\(a\) · 5 marks/);
  assert.match(official, /rowspan="1" colspan="2".*☑/);
  assert.match(official, /background-color:rgb\(230,230,230\)/);
  assert.match(official, /<ul><li>Any five from:/);
  assert.match(official, /padding-inline-start:17pt">x ← y/);
  assert.match(official, /data-scheme-figure data-page="5"/);
  assert.doesNotMatch(official, /\.pdf|PDF p\./);
  assert.equal(browser.getElementById("practiceOfficialScheme").hidden, true);
  assert.equal(browser.getElementById("practiceShowAnswerButton").hidden, false);
  const form = browser.getElementById("practiceFallbackControls").innerHTML;
  assert.match(form, /class="practice-scheme-heading">\s*<h3 id="practiceSchemeTitle">Official mark scheme<\/h3>\s*<span class="practice-scheme-meta">3\(a\) · 5 marks<\/span>/);
  assert.doesNotMatch(form, /Your practice|practiceVisualComparison|data-practice-comparison/);
  assert.ok(form.indexOf('id="practiceOfficialScheme"') > form.indexOf('id="practiceFeedback"'));
  assert.doesNotMatch(form, /practice-mode-tabs|practiceStructuredFields|practiceTemplate|keywordInputGrid|practiceRelated|practiceExplainButton/);
  assert.match(official, /Score each correct line\./);
  assert.doesNotMatch(official, /Duplicate from inside/);
});

test("the viewer displays a plain prompt only when the structured question is unavailable", () => {
  const browser = bootBrowser();
  browser.context.question = gradedQuestion();
  browser.context.question.renderingContract = undefined;
  browser.run("openPracticeModal(question)");
  assert.equal(browser.getElementById("practiceCanonicalContent").innerHTML, "");
  const fallback = browser.getElementById("practiceQuestionText");
  assert.equal(fallback.hidden, false);
  assert.equal(fallback.textContent, "Compare the two values.");
  assert.match(html, /class="practice-question-pane">\s*<div[^>]+id="practiceCanonicalContent"><\/div>\s*<p[^>]+id="practiceQuestionText" hidden>/);
});

function viewerTableQuestion() {
  const question = gradedQuestion();
  const scope = question.assessmentScopes[1];
  const cell = (rowIndex, columnIndex, text, style = {}) =>
    ({ rowIndex, columnIndex, text, ...style });
  const node = {
    nodeId: "source-table", ownerQuestionId: scope.questionId, responseAreaId: "choice-area-1",
    rows: [
      { rowIndex: 0, cells: [cell(0, 0, "Statement", { textAlign: "center" }),
        cell(0, 1, "MAR\n(✓)", { textAlign: "center" }), cell(0, 2, "Value")] },
      { rowIndex: 1, cells: [cell(1, 0, "it is a register in the CPU"), cell(1, 1, "", { editable: true }),
        cell(1, 2, "", { editable: true })] },
      { rowIndex: 2, cells: [
        cell(2, 0, "it holds the address of the next instruction to be processed", { textAlign: "center" }),
        cell(2, 1, "", { editable: true }), cell(2, 2, "", { editable: true })] }
    ]
  };
  question.renderingContract.structures = [node];
  question.renderingContract.renderedFlow.question = [{ type: "table", nodeId: node.nodeId, leafId: scope.questionId }];
  return { question, scope, node };
}

test("question tables use tick evidence per column and align mixed long body statements without changing headings", () => {
  const browser = bootBrowser();
  const { question, scope, node } = viewerTableQuestion();
  Object.assign(browser.context, { question, scope: { ...scope, scopeId: scope.questionId }, node });
  const render = () => browser.run("canonicalQuestionMarkup(question, { scope })");
  const inputs = (markup, type) => (markup.match(new RegExp('<input type="' + type + '"', "g")) || []).length;
  const markup = render();
  assert.equal(inputs(markup, "checkbox"), 2);
  assert.equal(inputs(markup, "text"), 2);
  assert.match(markup, /<th[^>]*style="text-align:center">Statement<\/th>/);
  assert.match(markup, /<td[^>]*style="text-align:left">it holds the address/);
  assert.match(markup, /aria-label="Table 1, row 3, column 2 \(MAR\)"/);
  assert.match(browser.run("nativeTableMarkup(node.rows, cell => cell.text)"),
    /<td[^>]*style="text-align:center">it holds the address/,
    "official and other read-only table renderers preserve the supplied alignment");

  node.rows[1].cells[0].textAlign = "center";
  assert.match(render(), /<td[^>]*style="text-align:center">it holds the address/,
    "consistently centered statements preserve their center alignment");

  node.rows[0].cells[1].text = "MAR";
  browser.context.scope.prompt = "Tick one box in each row.";
  assert.equal(inputs(render(), "checkbox"), 4);
  browser.context.scope.prompt = "Circle one box in each row.";
  assert.equal(inputs(render(), "text"), 4, "a broad choice area alone is insufficient tick evidence");
  node.responseAreaId = "table-response-1";
  browser.context.scope.prompt = "Complete the trace table. Use a clock tick as a unit.";
  assert.equal(inputs(render(), "text"), 4);
});

test("native table checkboxes keep cell keys and persist checked and cleared values through grading", async () => {
  const { question, scope } = viewerTableQuestion();
  const browser = bootBrowser((url, body) => url === "/api/auth/bootstrap"
    ? { user: { id: "table-test" } } : ({
    status: "VERIFIED_SOURCE_REFERENCES", scopeId: body?.scopeId,
    grading: { score: 1, maxScore: 5, feedback: "Grounded grade" }
  }));
  browser.context.question = question;
  await browser.run("practiceAccountReady");
  browser.run("openPracticeModal(question)");
  const cellKey = row => JSON.stringify(["cell", ["source-table", row, 1]]);
  const checkbox = row => ({
    type: "checkbox", value: "✓", checked: false, dataset: { practiceField: cellKey(row), practiceScope: scope.questionId }
  });
  const first = checkbox(1);
  const second = checkbox(2);
  browser.getElementById("practiceCanonicalContent").querySelectorAll = selector =>
    selector === "[data-practice-field]" ? [first, second] : [];
  let onInput;
  browser.getElementById("practiceModal").addEventListener = (event, handler) => {
    if (event === "input") onInput = handler;
  };
  browser.run("bindPracticeDraftInputs()");

  first.checked = second.checked = true;
  onInput({ target: first });
  onInput({ target: second });
  second.checked = false;
  onInput({ target: second });
  const persisted = browser.run("JSON.parse(sessionStorage.getItem(practiceDraftKey().key)).fields");
  assert.equal(persisted[first.dataset.practiceField], "✓");
  assert.equal(persisted[second.dataset.practiceField], "");
  first.checked = false;
  second.checked = true;
  browser.run("practiceDrafts.clear(); syncPracticeDraftInputs()");
  assert.equal(first.checked, true);
  assert.equal(second.checked, false);
  assert.equal(second.value, "✓", "restoration changes checked, not the control's value attribute");

  browser.context.legacyKey = second.dataset.practiceField;
  browser.run('loadPracticeDraft(practiceDraftKey()).fields[legacyKey] = "not-a-tick"; syncPracticeDraftInputs()');
  assert.equal(second.checked, false, "a legacy non-tick string does not appear selected");
  await browser.run("requestPracticeReview()");
  const grade = browser.requests.find(row => row.url === "/api/grade-answer").body;
  assert.equal(grade.scopeId, scope.questionId);
  assert.match(grade.userAnswer, /Table 1, row 2, column 2 \(MAR\): ✓/);
  assert.match(grade.userAnswer, /Table 1, row 3, column 2 \(MAR\):\s*\n/);
  assert.equal((grade.userAnswer.match(/✓/g) || []).length, 1, "printed header ticks do not enter the answer");
  assert.doesNotMatch(grade.userAnswer, /not-a-tick/);
});

test("contiguous scoring-image strips are rendered as one crop without joining separate figures", () => {
  const browser = bootBrowser();
  const strip = bbox => ({ type: "FIGURE", bbox });
  browser.context.part = { page: 8, blocks: [
    strip([12, 24, 112, 64]), strip([12, 64, 112, 104]), strip([12, 109, 112, 149]),
  ] };
  const markup = browser.run("markSchemeBlocksMarkup(part)");
  assert.equal((markup.match(/data-scheme-figure/g) || []).length, 2);
  assert.match(markup, /data-bbox="\[12,24,112,104\]"/);
  assert.match(markup, /data-bbox="\[12,109,112,149\]"/);
  assert.deepEqual(browser.context.part.blocks[0].bbox, [12, 24, 112, 64]);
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
  browser.run("canonicalQuestionMarkup(question, { scope })");
  const originalKeys = browser.run("JSON.stringify([...practiceScopeViews.get(scope.scopeId).fields.keys()])");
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
    canonicalQuestionMarkup(question, { scope });
  `);
  assert.equal(browser.run("JSON.stringify([...practiceScopeViews.get(scope.scopeId).fields.keys()])"), originalKeys);
  assert.equal((sameRows.match(/class="practice-code"/g) || []).length, 1);
  assert.equal((sameRows.match(/data-practice-field=/g) || []).length, 2);
  assert.match(sameRows, /padding-inline-start:2ch"><span>IF Count = <\/span><input[^>]*><span> THEN<\/span>/);
  assert.match(sameRows, /padding-inline-start:4ch"><span>RETURN <\/span><input/);
  assert.doesNotMatch(sameRows, /practice-flow-inline/);
  assert.equal(browser.run('questionRichText("Use a form()", [{ text: "Use a " }, { text: "form()", code: true }])'),
    "Use a <code>form()</code>");
});

test("full question preserves both adjacent parts and anchors the active part to its source-bound group", () => {
  const question = gradedQuestion();
  const first = question.id + "-B-I";
  const second = question.id + "-B-II";
  const later = question.id + "-C";
  question.assessmentScopes.push(
    { kind: "LEAF", questionId: first, hierarchyPath: ["b", "i"], gradingStatus: "BOUND" },
    { kind: "LEAF", questionId: second, hierarchyPath: ["b", "ii"], gradingStatus: "BOUND" },
    { kind: "LEAF", questionId: later, hierarchyPath: ["c"], gradingStatus: "BOUND" }
  );
  question.renderingContract.renderedFlow.question.push(
    { type: "groupHeading", label: "(b)", page: 4 },
    { type: "text", text: "Shared first-child introduction", leafId: first, page: 4 },
    { type: "table", nodeId: "table", canonicalOwnerId: question.id, scope: "sharedContext", page: 4 },
    { type: "code", text: "GIVEN fixed-code", leafId: first, page: 4 },
    { type: "heading", label: "(i)", leafId: first, page: 4 },
    { type: "text", text: "Sibling-specific body", leafId: first, scope: "leaf", page: 4 },
    { type: "response", label: "Discarded scratch space", responseType: "answer_line",
      purpose: "working_space", leafId: second, areaId: second + "::working", page: 4 },
    { type: "response", responseType: "answer_line", areaId: first + "::slot", leafId: first, page: 4 },
    { type: "heading", label: "(ii)", leafId: second, page: 4 },
    { type: "response", responseType: "answer_line", areaId: second + "::slot", leafId: second, page: 4 },
    { type: "heading", label: "(c)", leafId: later, page: 4 },
    { type: "text", text: "Later part remains readable", leafId: later, page: 4 },
    { type: "response", responseType: "answer_line", areaId: later + "::slot", leafId: later, page: 4 }
  );
  const browser = bootBrowser();
  browser.context.question = question;
  browser.context.scope = { scopeId: second, gradingStatus: "BOUND" };
  const markup = browser.run("canonicalQuestionMarkup(question, { scope })");
  assert.match(markup, /Shared first-child introduction/);
  assert.match(markup, /practice-native-table.*Value/);
  assert.match(markup, /GIVEN fixed-code/);
  assert.match(markup, /data-practice-field="[^"]*Q3-B-II::slot/);
  assert.match(markup, /Read the information.*\(b\).*Shared first-child introduction/s);
  assert.match(markup, /<h3 class="practice-flow-heading" data-practice-current-group data-practice-group-preface>\(b\)<\/h3>/);
  assert.match(markup, /Sibling-specific body.*aria-current="true">\(ii\).*Later part remains readable/s);
  assert.doesNotMatch(markup, /practice-earlier-parts|Earlier parts|Working space|Discarded scratch space/);
  assert.doesNotMatch(html, /practiceFullQuestionButton/);
  assert.match(markup, /practice-flow-heading is-current-part[^>]*aria-current="true">\(ii\)/);
  assert.match(markup, /data-practice-flow-part="9618-S21-QP-31-Q3-B-I"[^>]*>\(i\)<\/h3>/);
  assert.match(markup, /data-practice-field="[^"]+" data-practice-scope="9618-S21-QP-31-Q3-C"/);
  assert.equal((markup.match(/class="practice-answer-block"/g) || []).length, 3);
  assert.doesNotMatch(markup, /class="practice-answer-placeholder"/);
  assert.equal((markup.match(/data-practice-form /g) || []).length, 4);
  assert.equal((markup.match(/data-practice-field=/g) || []).length, 3);
});

test("standalone answer lines group by printed label and prompt while retaining legacy drafts", async () => {
  const question = gradedQuestion();
  const scopeId = question.assessmentScopes[1].questionId;
  const otherId = question.id + "-B";
  question.assessmentScopes.push({ kind: "LEAF", questionId: otherId, printedReference: "(b)", gradingStatus: "BOUND" });
  const line = (suffix, label, owner = scopeId) => ({
    type: "response", responseType: "answer_line", leafId: owner, areaId: owner + "::" + suffix, label
  });
  question.renderingContract.renderedFlow.question = [
    { type: "heading", label: "(a)", leafId: scopeId },
    line("first", "Example 1"), line("second"),
    line("third", "Example 2"), line("fourth"),
    { type: "text", text: "Give a reason.", leafId: scopeId },
    line("reason"), line("reason-continuation"),
    line("next", null, otherId)
  ];
  const browser = bootBrowser((url, body) => url === "/api/auth/bootstrap"
    ? { user: { id: "line-test" } } : ({
    status: "VERIFIED_SOURCE_REFERENCES", scopeId: body?.scopeId,
    grading: { score: 4, maxScore: 5, feedback: "Grounded grade" }
  }));
  browser.context.question = question;
  browser.context.firstKey = JSON.stringify(["line", scopeId + "::first"]);
  browser.context.secondKey = JSON.stringify(["line", scopeId + "::second"]);
  await browser.run("practiceAccountReady");
  browser.run("openPracticeModal(question)");
  const markup = browser.getElementById("practiceCanonicalContent").innerHTML;
  assert.equal((markup.match(/<textarea rows="1"/g) || []).length, 4);
  assert.match(markup, /Example 1<\/span>\s*<textarea[^>]+aria-label="Example 1"/);
  assert.match(markup, /Example 2<\/span>\s*<textarea[^>]+aria-label="Example 2"/);
  assert.match(markup, /Give a reason\.<\/p>.*practice-answer-block/s);
  assert.match(markup, /data-practice-field="[^"]+" data-practice-scope="9618-S21-QP-31-Q3-B"/);

  browser.run('loadPracticeDraft(practiceDraftKey()).fields[firstKey] = "Legacy line one"');
  browser.run('loadPracticeDraft(practiceDraftKey()).fields[secondKey] = "Legacy line two"');
  assert.match(browser.run("practiceAnswerValue()"), /^Example 1: Legacy line one\nLegacy line two/);

  let onInput;
  browser.getElementById("practiceModal").addEventListener = (event, handler) => {
    if (event === "input") onInput = handler;
  };
  browser.run("bindPracticeDraftInputs()");
  onInput({ target: { dataset: { practiceField: browser.context.firstKey, practiceScope: scopeId }, value: "Edited one\nEdited two" } });
  browser.run("selectPracticePart(1)");
  assert.equal(browser.run("practiceAnswerValue()"), "");
  browser.run("selectPracticePart(0)");
  assert.equal(browser.run("loadPracticeDraft(practiceDraftKey()).fields[secondKey]"), undefined);
  assert.equal(browser.run("practiceFieldDraftValue(activePracticeView().fields.get(firstKey), loadPracticeDraft(practiceDraftKey()).fields)"),
    "Edited one\nEdited two");
  await browser.run("requestPracticeReview()");
  const gradeRequest = browser.requests.find(row => row.url === "/api/grade-answer");
  assert.equal(gradeRequest.body.scopeId, scopeId);
  assert.match(gradeRequest.body.userAnswer, /^Example 1: Edited one\nEdited two/);
  assert.doesNotMatch(gradeRequest.body.userAnswer, /Legacy/);
});

test("proved choice controls restore drafts, keep single selections exclusive, and submit only marked options with written work", async () => {
  const question = gradedQuestion();
  const scopeId = question.assessmentScopes[1].questionId;
  const choices = (suffix, selectionLimit, labels) => ({
    type: "choiceGroup", leafId: scopeId, scope: "leaf", areaId: scopeId + "::" + suffix, selectionLimit,
    options: labels.map((text, index) => ({ text, optionId: `option-${index}` })),
  });
  question.renderingContract.renderedFlow.question = [
    { type: "heading", label: "(a)", leafId: scopeId },
    choices("single", 1, ["Serial <data>", "Parallel data"]),
    choices("multiple", null, ["Input", "Output"]),
    { type: "response", responseType: "answer_line", areaId: scopeId + "::reasons", leafId: scopeId, label: "Reasons" },
  ];
  const browser = bootBrowser((url, body) => url === "/api/auth/bootstrap" ? { user: { id: "choice-test" } } : ({
    status: "VERIFIED_SOURCE_REFERENCES", scopeId: body?.scopeId, grading: { score: 4, maxScore: 5, feedback: "Grounded grade" }
  }));
  browser.context.question = question;
  await browser.run("practiceAccountReady");
  browser.run("openPracticeModal(question)");
  const markup = browser.getElementById("practiceCanonicalContent").innerHTML;
  assert.equal((markup.match(/type="radio"/g) || []).length, 2);
  assert.equal((markup.match(/type="checkbox"/g) || []).length, 2);
  assert.equal((markup.match(/name="9618-S21-QP-31-Q3-A::single"/g) || []).length, 2);
  assert.match(markup, /Serial &lt;data&gt;/);
  assert.match(markup, /Reasons<\/span>\s*<textarea rows="1"/);

  let onInput;
  browser.getElementById("practiceModal").addEventListener = (event, handler) => {
    if (event === "input") onInput = handler;
  };
  browser.run("bindPracticeDraftInputs()");
  const [serial, parallel, input, output, reason] = browser.run("[...activePracticeView().fields.keys()]");
  const check = (key, checked) => onInput({ target: { dataset: { practiceField: key, practiceScope: scopeId }, checked } });
  check(serial, true);
  check(parallel, true);
  check(input, true);
  check(output, true);
  check(input, false);
  onInput({ target: { dataset: { practiceField: reason, practiceScope: scopeId }, value: "A reason" } });
  browser.run("practiceDrafts.clear(); syncPracticeDraftInputs()");
  assert.equal(browser.run("practiceAnswerValue()"), "Parallel data: ✓\nOutput: ✓\n\nReasons: A reason");
  await browser.run("requestPracticeReview()");
  const gradeRequest = browser.requests.find(row => row.url === "/api/grade-answer");
  assert.equal(gradeRequest.body.scopeId, scopeId);
  assert.equal(gradeRequest.body.userAnswer, "Parallel data: ✓\nOutput: ✓\n\nReasons: A reason");
});

test("choice compiler preserves handwritten fields and requires stable PDF and flow bindings", () => {
  const { compileChoicePatches } = require("../src/ingestion/specialQuestionChoices");
  const questionId = "0478-S23-QP-11-Q1";
  const scopeId = questionId + "-A";
  const hash = "f".repeat(64);
  const labels = [
    { text: "Serial data", bbox: { xMin: 95, yMin: 120, xMax: 145, yMax: 132 }, sourceSpanIds: ["1:2:3:4"] },
    { text: "Parallel data", bbox: { xMin: 95, yMin: 150, xMax: 155, yMax: 162 }, sourceSpanIds: ["1:4:3:4"] },
  ];
  const record = {
    identity: { questionId }, sourceReferences: { questionPaper: { pages: [1], fileHash: hash, url: qp.url } },
    content: { subQuestionStructure: [{ questionId, semanticNodes: [] }, { questionId: scopeId, physicalPages: [1] }] },
  };
  const flow = { question: [
    ...labels.map(item => ({ ...item, type: "text", page: 1, scope: "leaf", leafId: scopeId })),
    { type: "response", responseType: "answer_line", page: 1, leafId: scopeId, areaId: scopeId + "::reason" },
  ] };
  const row = {
    status: "CONFIRMED_STANDALONE_BOXES_MISSING", questionId, scopeId, pages: [1], pdfSha256: hash,
    questionPdf: qp.url, explicitSelectionLimit: 1, choiceMetadata: [],
    sourceBoxGroups: [{ page: 1, boxes: labels.map((item, n) => ({
      bbox: [170, 115 + n * 30, 192, 137 + n * 30], seqno: 1 + n, label: item.text,
      labelFragments: [{ flowIndex: n, label: item.text, labelBbox: Object.values(item.bbox), sourceSpanIds: item.sourceSpanIds }],
    })) }],
  };
  const [patch] = compileChoicePatches([row], flow, record);
  assert.deepEqual(patch.remove, [0, 1]);
  assert.equal(flow.question[2].areaId, scopeId + "::reason");
  assert.equal(patch.items[0].selectionLimit, 1);
  assert.deepEqual(patch.items[0].options.map(option => option.text), labels.map(item => item.text));
  assert.throws(() => compileChoicePatches([{ ...row, pdfSha256: "0".repeat(64) }], flow, record), /PDF binding changed/);
  assert.throws(() => compileChoicePatches([row], { question: [flow.question[1], flow.question[0]] }, record), /scoped flow/);
});

test("proved lined grid cells wrap in place without giving compact or unsupported cells a textarea", async () => {
  const question = gradedQuestion();
  const scopeId = question.assessmentScopes[1].questionId;
  const head = text => ({ text });
  const cell = (columnIndex, width, attrs = {}) => ({
    rowIndex: 1, columnIndex, text: "", editable: true, bbox: { xMin: 0, xMax: width }, ...attrs,
  });
  const dotted = { answerLines: [{ y: 40 }], printedAnswerLineInput: true, sourceSpanIds: ["printed:dotted:1"] };
  const node = {
    nodeId: scopeId + "::GRID::1", ownerQuestionId: scopeId, responseAreaId: "printed-grid",
    printedAnswerLinesOnly: true, displayGrid: true, displayColumnWidths: [180, 110, 45, 60],
    rows: [
      { rowIndex: 0, cells: ["Name of device", "Incorrect statement number", "Bit", "Unsupported"]
        .map((label, columnIndex) => ({ ...head(label), columnIndex })) },
      { rowIndex: 1, cells: [cell(0, 180, dotted), cell(1, 110, dotted),
        cell(2, 45, dotted), cell(3, 60)] },
    ],
  };
  question.renderingContract.structures.push(node);
  question.renderingContract.renderedFlow.question = [
    { type: "heading", label: "(a)", leafId: scopeId },
    { type: "table", nodeId: node.nodeId, leafId: scopeId },
  ];
  const browser = bootBrowser(url => url === "/api/auth/bootstrap" ? { user: { id: "lined-grid" } } : {});
  browser.context.question = question;
  await browser.run("practiceAccountReady");
  browser.run("openPracticeModal(question)");
  const markup = browser.getElementById("practiceCanonicalContent").innerHTML;
  assert.match(markup, /class="practice-native-table practice-source-grid practice-narrative-grid"/);
  assert.match(markup, /<col style="width:[\d.]+%">/);
  assert.match(markup, /<textarea rows="1" class="practice-answer-textarea practice-grid-textarea" aria-label="Table 1, row 2, column 1 \(Name of device\)"/);
  assert.match(markup, /<input type="text" class="practice-grid-input" aria-label="Table 1, row 2, column 2 \(Incorrect statement number\)"/);
  assert.match(markup, /<input type="text" class="practice-grid-input" aria-label="Table 1, row 2, column 3 \(Bit\)"/);
  assert.equal((markup.match(/data-practice-field=/g) || []).length, 3);

  let onInput;
  browser.getElementById("practiceModal").addEventListener = (event, handler) => {
    if (event === "input") onInput = handler;
  };
  browser.run("bindPracticeDraftInputs()");
  const [first] = browser.run("[...activePracticeView().fields.keys()]");
  const input = { dataset: { practiceField: first, practiceScope: scopeId }, value: "First answer line\nSecond answer line",
    matches: selector => selector === ".practice-answer-textarea", style: {}, scrollHeight: 66,
    offsetHeight: 42, clientHeight: 40,
  };
  onInput({ target: input });
  assert.equal(input.style.height, "68px");
  browser.run("practiceDrafts.clear(); syncPracticeDraftInputs()");
  assert.match(browser.run("practiceAnswerValue()"),
    /Table 1, row 2, column 1 \(Name of device\): First answer line\nSecond answer line/);
});

test("mixed printed cells keep punctuation and bind each gap to its own draft and grading value", async () => {
  const question = gradedQuestion();
  const scopeId = question.assessmentScopes[1].questionId;
  const siblingId = question.id + "-B";
  const nodeId = scopeId + "::GRID::printed";
  const slot = (slotId, widthPoints = 60) => ({ slotId, widthPoints });
  const node = {
    nodeId, ownerQuestionId: scopeId, responseAreaId: "printed-grid",
    printedAnswerLinesOnly: true, rows: [
      { rowIndex: 0, cells: [{ columnIndex: 0, text: "Answer" }] },
      { rowIndex: 1, cells: [{
        rowIndex: 1, columnIndex: 0, text: 'INPUT (, "word")\n1\n2', editable: true,
        sourceSpanIds: ["fixed", "dots-1", "dots-2", "dots-3", "dots-4"],
        printedAnswerRows: [
          { code: true, parts: [{ text: "INPUT (" }, slot("p1:gap1"), { text: ", " }, slot("p1:gap2"), { text: ', "word")' }] },
          { code: false, numbered: true, parts: [{ text: "1 " }, slot("p1:gap3")] },
          { code: false, numbered: true, parts: [{ text: "2 " }, slot("p1:gap4")] },
        ],
      }] },
    ],
  };
  question.assessmentScopes.push({ kind: "LEAF", questionId: siblingId, printedReference: "(b)", gradingStatus: "BOUND" });
  question.renderingContract.structures.push(node);
  question.renderingContract.renderedFlow.question = [
    { type: "heading", label: "(a)", leafId: scopeId },
    { type: "table", nodeId, leafId: scopeId },
    { type: "heading", label: "(b)", leafId: siblingId },
  ];
  const browser = bootBrowser((url, body) => url === "/api/auth/bootstrap" ? { user: { id: "mixed-grid" } } : ({
    status: "VERIFIED_SOURCE_REFERENCES", scopeId: body?.scopeId,
    grading: { score: 3, maxScore: 5, feedback: "Grounded grade" },
  }));
  browser.context.question = question;
  await browser.run("practiceAccountReady");
  browser.run("openPracticeModal(question)");
  const markup = browser.getElementById("practiceCanonicalContent").innerHTML;
  assert.match(markup, /<div class="practice-grid-answer-row is-code"><span>INPUT \(<\/span><input[^>]*><span>, <\/span><input[^>]*><span>, &quot;word&quot;\)<\/span>/);
  assert.match(markup, /<div class="practice-grid-answer-row is-numbered"><span>1 <\/span><textarea rows="1"/);
  assert.match(markup, /<div class="practice-grid-answer-row is-numbered"><span>2 <\/span><textarea rows="1"/);
  const keys = Array.from(browser.run("[...activePracticeView().fields.keys()]"));
  assert.deepEqual(keys, [1, 2, 3, 4].map(index => JSON.stringify(["cell", [nodeId, 1, 0, "p1:gap" + index]])));

  let onInput;
  browser.getElementById("practiceModal").addEventListener = (event, handler) => {
    if (event === "input") onInput = handler;
  };
  browser.run("bindPracticeDraftInputs()");
  ["x", "y", "first line\nsecond line", "last answer"].forEach((value, index) =>
    onInput({ target: { dataset: { practiceField: keys[index], practiceScope: scopeId }, value } }));
  browser.run("selectPracticePart(1)");
  const inactive = browser.getElementById("practiceCanonicalContent").innerHTML;
  assert.equal(inactive, markup, "navigating does not replace the original editable grid");
  assert.equal((inactive.match(/data-practice-field=/g) || []).length, 4);

  browser.run("selectPracticePart(0)");
  await browser.run("requestPracticeReview()");
  const gradeRequest = browser.requests.find(row => row.url === "/api/grade-answer");
  assert.equal(gradeRequest.body.scopeId, scopeId);
  assert.match(gradeRequest.body.userAnswer, /blank 1: x\n.*blank 2: y\n.*blank 3: first line\nsecond line\n.*blank 4: last answer/);
});

test("the single reading pane keeps the group and selected heading together when they fit", () => {
  const browser = bootBrowser();
  const workArea = browser.getElementById("practiceWorkArea");
  workArea.clientHeight = 600;
  workArea.getBoundingClientRect = () => ({ top: 150 });
  const group = { getBoundingClientRect: () => ({ top: 450 }) };
  const active = { getBoundingClientRect: () => ({ top: 535, bottom: 575 }) };
  workArea.querySelector = selector => selector === "[data-practice-current-group]" ? group : active;
  browser.run("resetPracticeScroll()");
  assert.equal(workArea.scrollTop, 284);

  active.getBoundingClientRect = () => ({ top: 1080, bottom: 1120 });
  browser.run("resetPracticeScroll()");
  assert.equal(workArea.scrollTop, 914, "a group without a premise may scroll to its selected part");

  group.hasAttribute = name => name === "data-practice-group-preface";
  browser.run("resetPracticeScroll()");
  assert.equal(workArea.scrollTop, 284, "a source-bound premise stays at the start of the viewport");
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
  assert.equal(browser.getElementById("practiceFallbackControls").innerHTML, "");
  assert.equal(browser.run("state.activePracticeQuestion"), null);

  confirmSession({ user: { id: "verified-student", username: "Verified student" } });
  await opened;
  assert.equal(browser.getElementById("practiceAnswerFields").disabled, false);
  assert.match(browser.run("practiceDraftKey().key"), /user:verified-student/);
});

test("withdrawal and visual-only parts keep Show answer available with grading blocked", async () => {
  const browser = bootBrowser();
  browser.context.withdrawn = withdrawn;
  browser.context.visual = gradedQuestion("VISUAL_MARK_SCHEME_REQUIRED");
  for (const [fixture, content, notice] of [
    ["withdrawn", /removed from the question paper/, /Withdrawn · not assessed/],
    ["visual", /data-scheme-figure data-page="5"/, /^$/],
  ]) {
    browser.run(`openPracticeModal(${fixture})`);
    assert.equal(browser.getElementById("practiceAnswerFields").disabled, fixture === "withdrawn");
    assert.equal(browser.getElementById("practiceSubmitButton").disabled, true);
    assert.equal(browser.getElementById("practiceShowAnswerButton").hidden, false);
    assert.match(browser.getElementById("practiceAssessmentNotice").innerHTML, notice);
    assert.match(browser.getElementById("practiceSchemeContent").innerHTML, content);
    assert.doesNotMatch(browser.getElementById("practiceSchemeContent").innerHTML, /\.pdf/);
    browser.run("setPracticeAnswerVisible(true, { focus: false })");
    assert.equal(browser.getElementById("practiceOfficialScheme").hidden, false);
    assert.equal(browser.getElementById("practiceShowAnswerButton").textContent, "Hide answer");
    await browser.run("requestPracticeReview()");
  }
  assert.ok(!browser.requests.some(({ url }) => ["/api/explain-question", "/api/grade-answer"].includes(url)));
});

function visualPracticeQuestion(type, policy = "BOUND") {
  const question = gradedQuestion(policy);
  const scope = question.assessmentScopes[1].questionId;
  const area = {
    type, areaId: scope + "::visual", scope: "leaf", leafId: scope,
    page: 4, bbox: { xMin: 10, yMin: 10, xMax: 300, yMax: 170 }
  };
  if (type === "matchingResponse") {
    area.sides = [
      { heading: "Term", options: [{ id: "l1", text: "First term" }, { id: "l2", text: "Second term" }] },
      { heading: "Meaning", options: [{ id: "r1", text: "First meaning" }, { id: "r2", text: "Second meaning" }] },
    ];
    area.limit = 1;
    area.limitSide = "left";
  } else {
    area.nodeId = "drawing";
  }
  question.renderingContract.renderedFlow.question.splice(2, 3, area);
  return question;
}

test("visual-only drawing retains its draft above one official figure without a copy or grading", async () => {
  const browser = bootBrowser();
  await browser.run("practiceAccountReady");
  browser.context.question = visualPracticeQuestion("drawingResponse", "VISUAL_MARK_SCHEME_REQUIRED");
  browser.run("openPracticeModal(question)");
  assert.match(browser.getElementById("practiceCanonicalContent").innerHTML, /data-drawing-tool="text"/);
  assert.equal(browser.getElementById("practiceSubmitButton").hidden, true);
  assert.equal(browser.getElementById("practiceSubmitButton").disabled, true);
  assert.match(browser.getElementById("practiceShowAnswerButton").textContent, /Compare with official answer/);
  browser.run(`{
    const key = practiceDraftKey();
    const id = activePracticePart().scopeId + "::visual";
    updateVisualDraft(key, id, [{ kind: "label", x: 100, y: 200, text: "START" }]);
    practiceDrafts.delete(key.key);
  }`);
  browser.run("setPracticeAnswerVisible(true, { focus: false })");
  assert.equal(browser.getElementById("practiceOfficialScheme").hidden, false);
  assert.match(browser.getElementById("practiceSchemeContent").innerHTML, /data-scheme-figure/);
  assert.doesNotMatch(browser.getElementById("practiceFallbackControls").innerHTML,
    /Your practice|Your saved drawing|data-practice-comparison|<canvas/);
  assert.match(browser.getElementById("practiceCanonicalContent").innerHTML, /<canvas/);
  browser.run("setPracticeAnswerVisible(false); setPracticeAnswerVisible(true, { focus: false })");
  assert.equal(browser.run(`loadPracticeDraft(practiceDraftKey()).visuals[activePracticePart().scopeId + "::visual"][0].text`), "START");
  await browser.run("requestPracticeReview()");
  assert.ok(!browser.requests.some(({ url }) => url === "/api/grade-answer"));
});

test("the visual comparison coalesces only the original scope's bound official answer cell", async () => {
  const browser = bootBrowser();
  await browser.run("practiceAccountReady");
  const question = visualPracticeQuestion("matchingResponse", "VISUAL_MARK_SCHEME_REQUIRED");
  const scope = question.assessmentScopes[1];
  const answer = scope.markScheme.entries[0];
  const [part] = answer.parts;
  const box = [2, 0, 300, 300];
  const fileHash = "f".repeat(64);
  question.sourceReferences.markScheme = { ...ms, fileHash };
  answer.sourcePages = [5];
  part.bbox = [0, 0, 400, 300];
  part.answerBbox = box;
  scope.visualEvidence = [[4, 1, 60, 50], [66, 61, 140, 150]].map(bbox => ({
    entryId: answer.id, scopeId: scope.questionId, page: 5, fileHash, url: ms.url, bbox, answerBbox: box,
  }));
  browser.context.question = question;
  browser.run("openPracticeModal(question)");
  const scheme = browser.getElementById("practiceSchemeContent");
  assert.match(scheme.innerHTML, /data-bbox="\[2,0,300,300\]"/);
  assert.equal(scheme.innerHTML.match(/data-scheme-figure/g).length, 1);
  question.assessmentScopes[1].visualEvidence[1].bbox = [310, 61, 330, 150];
  browser.run("openPracticeModal(question)");
  assert.doesNotMatch(scheme.innerHTML, /data-bbox="\[2,0,300,300\]"/);
  assert.match(scheme.innerHTML, /data-bbox="\[1,10,20,20\]"/);
});

test("only matching labels and explicit drawing explanation are sent for bound visual grading", async () => {
  const browser = bootBrowser((url, body) => ({
    status: "VERIFIED_SOURCE_REFERENCES", scopeId: body?.scopeId,
    grading: { score: 1, maxScore: 5, feedback: "Verified" },
  }));
  await browser.run("practiceAccountReady");
  browser.context.question = visualPracticeQuestion("matchingResponse");
  browser.run("openPracticeModal(question)");
  assert.match(browser.getElementById("practiceCanonicalContent").innerHTML, /data-match-option="l1"/);
  assert.equal(browser.getElementById("practiceAnswerText").hidden, true);
  browser.run(`updateVisualDraft(practiceDraftKey(), activePracticePart().scopeId + "::visual", [["l1","r2"], ["l2","unknown"]])`);
  await browser.run("requestPracticeReview()");
  browser.context.question = visualPracticeQuestion("drawingResponse");
  browser.run("openPracticeModal(question)");
  assert.equal(browser.getElementById("practiceAnswerText").hidden, false);
  browser.run(`updateVisualDraft(practiceDraftKey(), activePracticePart().scopeId + "::visual", [{ kind: "stroke", points: [3, 4, 6, 7] }])`);
  browser.getElementById("practiceAnswer").value = "The transition occurs ten seconds later.";
  await browser.run("requestPracticeReview()");
  assert.deepEqual(browser.requests.filter(row => row.url === "/api/grade-answer").map(row => row.body.userAnswer), [
    "First term -> Second meaning", "The transition occurs ten seconds later.",
  ]);
});

test("grounded grading submits the selected scope and reduces duplicate citations to one pair of official page links", async () => {
  const question = gradedQuestion();
  const scope = question.assessmentScopes[1].questionId;
  const citations = [{ id: "MS:native-a", scopeId: scope, paperId: "9618-S21-QP-31-MS",
    url: ms.url, pages: [5], quote: "Verified rubric text" }];
  const browser = bootBrowser(() => ({
    status: "VERIFIED_SOURCE_REFERENCES", scopeId: scope,
    grading: { score: 4, maxScore: 5, feedback: "Grounded grade" }, citations: Array(4).fill(citations[0])
  }));
  browser.context.question = question;
  browser.run("openPracticeModal(question)");
  assert.equal(browser.getElementById("practiceAnswerText").hidden, false);
  browser.getElementById("practiceAnswer").value = "Answer with input";
  await browser.run("requestPracticeReview()");
  assert.deepEqual(browser.requests.find(row => row.url === "/api/grade-answer").body,
    { questionId: question.id, scopeId: scope, userAnswer: "Answer with input" });
  const grade = browser.getElementById("practiceFeedback").innerHTML;
  assert.match(grade, /4 \/ 5/);
  assert.match(grade, /Source: .*#page=4.*Question paper p\. 4.*#page=5.*Mark scheme p\. 5/);
  assert.equal(grade.match(/Mark scheme p\. 5/g).length, 1);
  assert.doesNotMatch(grade, /Official sources|MS:native-a|Verified rubric text|blockquote/);
  assert.ok(!browser.requests.some(({ url }) => ["/api/explain-question", "/api/similar-questions"].includes(url)));
});

test("completion is account-bound and requires all grades and an explicit visual self-review", async () => {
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
  browser.getElementById("practiceAnswer-" + first.questionId).value = "First attempt";
  await browser.run('requestPracticeReview()');
  assert.equal(browser.run("isQuestionCompleted(question.id)"), false);

  browser.run("selectPracticePart(1)");
  browser.getElementById("practiceAnswer-" + second.questionId).value = "Second attempt";
  await browser.run('requestPracticeReview()');
  assert.equal(browser.run("isQuestionCompleted(question.id)"), false);
  assert.equal(browser.run("questionProgress(question.id).label"), "Self-review required · Needs revision");
  browser.run('selectPracticePart(2); setPracticeAnswerVisible(true, { focus: false })');
  assert.equal(browser.run("isQuestionCompleted(question.id)"), false);
  browser.run('recordSelfReview(activePracticeView(), "correct")');
  assert.equal(browser.run("isQuestionCompleted(question.id)"), false, "missing figure cannot be assessed");
  readyOfficialFigure(browser);
  browser.run('recordSelfReview(activePracticeView(), "correct")');
  assert.equal(browser.run("isQuestionCompleted(question.id)"), true);
  assert.equal(browser.run("questionProgress(question.id).label"), "Completed · Needs revision");
  assert.equal(browser.run('sortQuestionMatches([question, {id:"other"}])[0].id'), question.id);
  assert.equal(browser.run('practiceAccountScope = "user:test-second"; isQuestionCompleted(question.id)'), false);
  assert.equal(browser.run('practiceAccountScope = "user:test-first"; isQuestionCompleted(question.id)'), true);
});

test("a guest sign-in gate clears the question loader without requesting protected content", async () => {
  const browser = bootBrowser(() => ({}));
  await browser.run("practiceAccountReady");
  browser.context.question = gradedQuestion();
  await browser.run("openPracticeQuestion(question.id)");
  assert.equal(browser.getElementById("practiceAuthGate").hidden, false);
  assert.equal(browser.getElementById("practiceViewerStatus").textContent, "");
  assert.equal(browser.requests.some(row => row.url === "/api/question-viewer"), false);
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
  assert.equal(browser.getElementById("practiceViewerStatus").textContent, "");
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

test("source inputs are shown only once and are the exclusive submitted answer when present", async () => {
  const question = gradedQuestion();
  const scopeId = question.assessmentScopes[1].questionId;
  question.renderingContract.renderedFlow.question.push(...["first", "second"].map(name => ({
    type: "response", responseType: "inline_blank", leafId: scopeId, areaId: scopeId + "::" + name
  })));
  const browser = bootBrowser(() => ({
    status: "VERIFIED_SOURCE_REFERENCES", scopeId,
    grading: { score: 4, maxScore: 5 }
  }));
  browser.context.question = question;
  browser.run("openPracticeModal(question)");
  assert.equal(browser.getElementById("practiceAnswerText").hidden, true);
  assert.equal(browser.getElementById("practiceInlineInstructions").hidden, false);
  assert.equal((browser.getElementById("practiceCanonicalContent").innerHTML.match(/data-practice-field=/g) || []).length, 2);
  browser.getElementById("practiceAnswer").value = "Stale free-form draft";
  await browser.run("requestPracticeReview()");
  assert.equal(browser.requests.some(row => row.url === "/api/grade-answer"), false);

  browser.run('loadPracticeDraft(practiceDraftKey()).fields[[...activePracticeView().fields.keys()][1]] = "typed in the second blank"');
  await browser.run("requestPracticeReview()");
  assert.deepEqual(browser.requests.find(row => row.url === "/api/grade-answer").body,
    { questionId: question.id, scopeId, userAnswer: "Blank 1: \nBlank 2: typed in the second blank" });
});

test("a failed review leaves the draft and gives direct access to the official scheme", async () => {
  const browser = bootBrowser(url => url === "/api/grade-answer"
    ? { httpStatus: 503, error: "Raw provider configuration detail" } : {});
  browser.context.question = gradedQuestion();
  browser.run("openPracticeModal(question)");
  browser.getElementById("practiceAnswer").value = "An answer to keep";
  await browser.run('requestPracticeReview()');
  assert.equal(browser.getElementById("practiceAnswer").value, "An answer to keep");
  assert.match(browser.getElementById("practiceStatus").textContent, /draft is still here/i);
  assert.equal(browser.getElementById("practiceShowAnswerButton").hidden, false);
  assert.equal(browser.getElementById("practiceShowAnswerButton").textContent, "Show answer");
  assert.doesNotMatch(browser.getElementById("practiceStatus").textContent, /configuration/);

  browser.getElementById("practiceAnswer").value = "a".repeat(5001);
  await browser.run('requestPracticeReview()');
  assert.match(browser.getElementById("practiceStatus").textContent, /5,000 characters/);
  assert.equal(browser.requests.filter(({ url }) => url === "/api/grade-answer").length, 1);
});

test("responses completing out of order update only their own scope and keep both draft keys", async () => {
  const question = gradedQuestion();
  const first = question.assessmentScopes[1];
  const second = { ...first, questionId: question.id + "-B", printedReference: "(b)" };
  question.assessmentScopes.push(second);
  question.renderingContract.renderedFlow.question = [first, second].flatMap(scope => [
    { type: "heading", label: scope.printedReference, leafId: scope.questionId },
    { type: "response", responseType: "inferred_text_response_area", leafId: scope.questionId,
      areaId: scope.questionId + "::written" },
  ]);
  const replies = new Map();
  const browser = bootBrowser((url, body) => url === "/api/grade-answer" ? new Promise(resolve => {
    replies.set(body.scopeId, () => resolve({
      status: "VERIFIED_SOURCE_REFERENCES", scopeId: body.scopeId,
      grading: { score: 1, maxScore: 5, awardedPoints: ["Feedback for " + body.scopeId] },
    }));
  }) : {});
  await browser.run("practiceAccountReady");
  Object.assign(browser.context, { question, first, second });
  browser.run(`openPracticeModal(question);
    loadPracticeDraft(practiceDraftKey(first.questionId)).answer = "Legacy first";
    loadPracticeDraft(practiceDraftKey(second.questionId)).answer = "Legacy second";`);
  const original = browser.getElementById("practiceCanonicalContent").innerHTML;
  assert.equal((original.match(/data-practice-form /g) || []).length, 2);
  assert.equal((original.match(/data-practice-field=/g) || []).length, 2);
  const a = browser.run("requestPracticeReview(first.questionId)");
  const b = browser.run("selectPracticePart(1); requestPracticeReview(second.questionId)");
  await new Promise(resolve => setImmediate(resolve));
  replies.get(second.questionId)();
  await b;
  assert.match(browser.getElementById("practiceFeedback-" + second.questionId).innerHTML, /Feedback for .*Q3-B/);
  assert.equal(browser.getElementById("practiceFeedback-" + first.questionId).hidden, true);
  replies.get(first.questionId)();
  await a;
  assert.match(browser.getElementById("practiceFeedback-" + first.questionId).innerHTML, /Feedback for .*Q3-A/);
  assert.doesNotMatch(browser.getElementById("practiceFeedback-" + first.questionId).innerHTML, /Q3-B/);
  assert.equal(browser.getElementById("practiceCanonicalContent").innerHTML, original);
  assert.deepEqual(browser.requests.filter(row => row.url === "/api/grade-answer").map(row => row.body.userAnswer),
    ["Legacy first", "Legacy second"]);
});

test("generic answer areas render once, use the prior free draft, and yield to proved companion controls", async () => {
  const question = visualPracticeQuestion("matchingResponse");
  const first = question.assessmentScopes[1];
  const second = { ...first, questionId: question.id + "-B", printedReference: "(b)" };
  question.assessmentScopes.push(second);
  const flow = question.renderingContract.renderedFlow.question;
  const area = (scope, responseType) => ({
    type: "response", responseType, scope: "leaf", leafId: scope.questionId,
    areaId: scope.questionId + "::inferred", page: 4,
  });
  flow.push(area(first, "inferred_text_response_area"),
    { type: "heading", leafId: second.questionId, label: "(b)", page: 4 },
    { type: "text", leafId: second.questionId, text: "Complete the function.", page: 4 },
    area(second, "structured_response_area"));
  const browser = bootBrowser();
  await browser.run("practiceAccountReady");
  Object.assign(browser.context, { question, first, second });
  browser.run("openPracticeModal(question)");
  const markup = browser.getElementById("practiceCanonicalContent").innerHTML;
  assert.match(markup, /data-visual-match/);
  assert.doesNotMatch(markup, /Q3-A::inferred/);
  assert.match(markup, /practice-answer-textarea practice-code-answer[^>]*data-practice-field="[^"]*Q3-B::inferred/);
  browser.run(`loadPracticeDraft(practiceDraftKey(second.questionId)).answer = "RETURN 1";
    selectPracticePart(1);`);
  assert.equal(browser.run("practiceAnswerValue()"), "RETURN 1");
});

test("nested source bullets preserve formatted ranges and physically aligned continuation sentences", () => {
  const browser = bootBrowser();
  const list = { type: "list", page: 2, leafId: "Q1-A", scope: "leaf",
    bbox: { xMin: 72, yMax: 110 }, items: [{ text: "Take parameters: ○ String1 ○ String2",
      runs: [{ text: "Take parameters: ○ " }, { text: "String1", code: true },
        { text: " ○ " }, { text: "String2", bold: true }] }] };
  const continued = { type: "text", page: 2, leafId: "Q1-A", scope: "leaf",
    bbox: { xMin: 117, yMin: 111, yMax: 121 }, text: "from the user." };
  const next = { ...continued, leafId: "Q1-B", text: "Other part.",
    bbox: { xMin: 117, yMin: 122, yMax: 133 } };
  browser.context.flow = [list, continued, next];
  const { html: markup, end } = browser.run("practiceListBlock(flow, 0)");
  assert.equal(end, 1);
  assert.match(markup, /<li>Take parameters:<ul class="practice-sublist"><li><code>String1<\/code><\/li><li><strong>String2<\/strong> from the user/);
  assert.doesNotMatch(markup, /Other part|○/);
});

test("long prefixed answer lines reuse both existing draft keys in one full-width response", async () => {
  const question = gradedQuestion();
  const scopeId = question.assessmentScopes[1].questionId;
  const terminal = {
    type: "response", responseType: "answer_line", leafId: scopeId, page: 4, scope: "leaf",
    areaId: scopeId + "::first", bbox: { xMin: 117, xMax: 520, yMin: 200, yMax: 211 },
  };
  const inline = { type: "inlineResponse", leafId: scopeId, page: 4, scope: "leaf", parts: [
    { type: "text", text: "Z =", runs: [{ text: "Z =", code: true }] }, terminal,
  ] };
  const continuation = { ...terminal, areaId: scopeId + "::continuation",
    bbox: { xMin: 94, xMax: 520, yMin: 226, yMax: 237 } };
  question.renderingContract.renderedFlow.question = [inline, continuation];
  const browser = bootBrowser();
  await browser.run("practiceAccountReady");
  Object.assign(browser.context, { question, inline, terminal, continuation, scopeId });
  browser.run(`openPracticeModal(question);
    const draft = loadPracticeDraft(practiceDraftKey());
    draft.fields[JSON.stringify(["blank", terminal.areaId])] = "A.B";
    draft.fields[JSON.stringify(["line", continuation.areaId])] = "+ C";`);
  const workbench = browser.getElementById("practiceCanonicalContent");
  assert.equal((workbench.innerHTML.match(/data-practice-field=/g) || []).length, 1);
  assert.match(workbench.innerHTML, /<label class="practice-answer-block is-inline-prefix"[^>]*><span[^>]*><code>Z =<\/code><\/span>\s*<textarea rows="1"/);
  assert.equal(browser.run("practiceAnswerValue()"), "Z = A.B\n+ C");

  continuation.label = "Purpose";
  browser.run("openPracticeModal(question)");
  assert.equal((workbench.innerHTML.match(/data-practice-field=/g) || []).length, 2);
  assert.match(workbench.innerHTML, /practice-inline-long-answer/);
  assert.match(workbench.innerHTML, /Purpose<\/span>/);
  assert.doesNotMatch(workbench.innerHTML, /is-inline-prefix/);

  continuation.label = null;
  terminal.bbox.xMax = 170;
  browser.run("openPracticeModal(question)");
  assert.match(workbench.innerHTML, /<input type="text"[^>]+practice-inline-input/);
  assert.equal((workbench.innerHTML.match(/data-practice-field=/g) || []).length, 2);

  terminal.bbox.xMax = 520;
  inline.parts.unshift({ ...terminal, areaId: scopeId + "::separate", bbox: { ...terminal.bbox, xMax: 180 } });
  browser.run("openPracticeModal(question)");
  assert.equal((workbench.innerHTML.match(/data-practice-field=/g) || []).length, 3);
});

function kmapQuestion(prefilled = false) {
  const id = "9618-KMAP-Q";
  const fill = id + "-A";
  const loop = id + "-B";
  const nodeId = id + "::KMAP";
  const rowLabels = prefilled ? ["00", "01", "11", "10"] : ["0", "1"];
  const columnLabels = ["00", "01", "11", "10"];
  const fillAreaId = fill + "::grid";
  const loopAreaId = loop + "::loop";
  return {
    id,
    assessmentScopes: [
      { kind: "QUESTION", questionId: id },
      ...(!prefilled ? [{ kind: "LEAF", questionId: fill, printedReference: "(a)", gradingStatus: "BOUND" }] : []),
      { kind: "LEAF", questionId: loop, printedReference: "(b)", gradingStatus: "VISUAL_MARK_SCHEME_REQUIRED" },
    ],
    renderingContract: {
      structures: [{
        nodeId, nodeType: "KMAP_PRACTICE", ownerQuestionId: prefilled ? id : fill,
        prefilled, rowLabels, columnLabels, rowAxis: prefilled ? "AB" : "A", columnAxis: prefilled ? "CD" : "BC",
        fillScopeId: prefilled ? null : fill, loopScopeId: loop, fillAreaId, loopAreaId,
        cells: rowLabels.flatMap((_, rowIndex) => columnLabels.map((__, columnIndex) => ({
          rowIndex, columnIndex, editable: !prefilled, value: prefilled ? String(columnIndex % 2) : "",
        }))),
      }],
      renderedFlow: { question: [
        ...(!prefilled ? [{ type: "heading", leafId: fill, label: "(a)" }] : []),
        { type: "kmapGrid", nodeId, ...(prefilled ? { scope: "sharedContext" } : { leafId: fill, areaId: fillAreaId }) },
        { type: "heading", leafId: loop, label: "(b)" },
        { type: "kmapLoop", nodeId, leafId: loop, areaId: loopAreaId },
      ] },
    },
  };
}

test("K-map uses one table at the fill placement and keeps the two assessment scopes independent", () => {
  const browser = bootBrowser();
  const question = kmapQuestion();
  browser.context.question = question;
  const markup = browser.run("state.activePracticeQuestion = question; canonicalQuestionMarkup(question, { scope: { scopeId: '9618-KMAP-Q-A' } })");
  assert.equal((markup.match(/<table class="practice-kmap"/g) || []).length, 1);
  assert.equal((markup.match(/class="practice-kmap-input"/g) || []).length, 8);
  assert.match(markup, /data-kmap-main="9618-KMAP-Q::KMAP" data-kmap-mode="fill"/);
  assert.match(markup, /data-kmap-step="fill" aria-pressed="true"/);
  assert.match(markup, /data-kmap-step="loop" aria-pressed="false"/);
  assert.match(markup, /data-drawing-tool="loop" data-visual-entry aria-pressed="true"/);
  assert.doesNotMatch(markup, /data-loop-wrap="(?:rows|both)"/);
  assert.match(markup, /data-kmap-review="9618-KMAP-Q::KMAP"[^>]+data-practice-scope="9618-KMAP-Q-B"/);
  assert.match(markup, /data-kmap-review=[\s\S]*data-practice-check hidden disabled/);
  assert.equal(browser.run("practiceScopeViews.get('9618-KMAP-Q-A').fields.size"), 8);
  assert.equal(browser.run("practiceScopeViews.get('9618-KMAP-Q-A').visuals.size"), 0);
  assert.equal(browser.run("practiceScopeViews.get('9618-KMAP-Q-B').fields.size"), 0);
  assert.equal(browser.run("practiceScopeViews.get('9618-KMAP-Q-B').visuals.get('9618-KMAP-Q-B::loop').kmap.nodeId"), "9618-KMAP-Q::KMAP");

  const directLoop = browser.run("canonicalQuestionMarkup(question, { scope: { scopeId: '9618-KMAP-Q-B' } })");
  assert.match(directLoop, /data-kmap-mode="loop"/);
  assert.equal((directLoop.match(/ readonly tabindex="-1"/g) || []).length, 8);
});

test("prefilled K-map opens in Loop with its printed values and one editable canvas", () => {
  const browser = bootBrowser();
  browser.context.question = kmapQuestion(true);
  const markup = browser.run("state.activePracticeQuestion = question; canonicalQuestionMarkup(question)");
  assert.equal((markup.match(/<table class="practice-kmap"/g) || []).length, 1);
  assert.equal((markup.match(/<canvas/g) || []).length, 1);
  assert.equal((markup.match(/data-kmap-value="\d+">[01]/g) || []).length, 16);
  assert.match(markup, /data-kmap-mode="loop"/);
  assert.match(markup, /data-loop-wrap="both"/);
  assert.doesNotMatch(markup, /data-kmap-step|class="practice-kmap-input"/);
});

test("the loop tab and edit button center the shared map, while review returns to the loop response", () => {
  const browser = bootBrowser();
  browser.context.question = kmapQuestion();
  const content = browser.getElementById("practiceCanonicalContent");
  const canvas = browser.getElementById("shared-canvas");
  const input = browser.getElementById("shared-input");
  const steps = [browser.getElementById("fill-step"), browser.getElementById("loop-step")];
  steps[0].dataset.kmapStep = "fill";
  steps[1].dataset.kmapStep = "loop";
  steps.forEach(step => {
    step.setAttribute = (_name, value) => { step.pressed = value; };
  });
  const scrolled = [];
  const surface = { scrollIntoView: values => { scrolled.push(["map", values.block]); } };
  const widget = browser.getElementById("shared-map");
  widget.dataset = { kmapMain: "9618-KMAP-Q::KMAP", kmapMode: "fill", kmapLoopScope: "9618-KMAP-Q-B" };
  widget.querySelector = selector => ({
    canvas, ".practice-kmap-drawing": surface, '[data-kmap-step="fill"]': steps[0],
  })[selector];
  widget.querySelectorAll = selector => ({
    "[data-kmap-step]": steps, "[data-kmap-loop-only]": [], ".practice-kmap-input": [input],
  })[selector];

  const review = browser.getElementById("loop-review");
  review.dataset = { kmapReview: "9618-KMAP-Q::KMAP", practiceScope: "9618-KMAP-Q-B" };
  review.scrollIntoView = values => { scrolled.push(["review", values.block]); };
  const edit = { dataset: { kmapJump: "loop" }, focus() {},
    closest: selector => selector === "[data-practice-scope]" ? review : null };
  review.querySelector = () => edit;
  content.querySelectorAll = selector => ({
    "[data-kmap-main]": [widget], "[data-kmap-review]": [review], "[data-practice-flow-part]": [],
  })[selector];
  browser.context.loopTab = { target: { closest: () => ({ dataset: { practicePart: "1" } }) } };
  browser.context.fillTab = { target: { closest: () => ({ dataset: { practicePart: "0" } }) } };
  browser.context.reviewClick = { target: { closest: () => ({
    dataset: { kmapJump: "review" }, closest: () => widget,
  }) } };
  browser.context.editClick = { target: { closest: selector => selector === "button" ? edit : review } };

  browser.run("state.activePracticeQuestion = question; state.activePracticeParts = practicePartsForQuestion(question); canonicalQuestionMarkup(question)");
  browser.run("handlePracticePartClick(loopTab)");
  assert.equal(widget.dataset.kmapMode, "loop");
  assert.equal(input.readOnly, true);
  assert.equal(input.tabIndex, -1);
  assert.equal(canvas.tabIndex, 0);
  assert.equal(steps[1].pressed, "true");
  browser.run("handlePracticeWorkspaceClick(reviewClick); handlePracticePartClick(fillTab)");
  assert.equal(widget.dataset.kmapMode, "fill");
  assert.equal(input.readOnly, false);
  assert.equal(canvas.tabIndex, -1);
  browser.run("handlePracticeWorkspaceClick(editClick)");
  assert.equal(browser.run("activePracticePart().scopeId"), "9618-KMAP-Q-B");
  assert.deepEqual(scrolled, [["map", "center"], ["review", "start"], ["map", "center"], ["map", "center"]]);
});

test("snapped loops cover power-of-two rectangles and split only at the wrapped edges", () => {
  const browser = bootBrowser();
  browser.context.map = kmapQuestion(true).renderingContract.structures[0];
  const result = JSON.parse(browser.run('JSON.stringify((() => {' +
    'const shapes = [1, 2, 4].flatMap(rows => [1, 2, 4].map(columns => ' +
      'newKmapLoop(map, [0, 0], [rows - 1, columns - 1], "", 1)));' +
    'const intervals = [[10, 20], [20, 30], [30, 40], [40, 50]];' +
    'const grid = { rows: intervals, columns: intervals };' +
    'const wraps = ["columns", "rows", "both"].map(axis => newKmapLoop(map, [0, 0], [3, 3], axis, 3));' +
    'return { shapes: shapes.map(loop => [loop.rows, loop.columns]),' +
      'pieces: wraps.map(loop => kmapLoopPieces(grid, loop).length),' +
      'description: kmapLoopText(map, wraps[2]),' +
      'invalid: newKmapLoop(map, [0, 0], [2, 3], "", 0),' +
      'moved: shiftKmapLoop(map, shapes[4], [1, 1], null),' +
      'resized: shiftKmapLoop(map, shapes[4], [2, 2], [1, 1]) };' +
  '})())'));
  assert.deepEqual(result.shapes, [[1, 1], [1, 2], [1, 4], [2, 1], [2, 2], [2, 4], [4, 1], [4, 2], [4, 4]]);
  assert.deepEqual(result.pieces, [2, 2, 4]);
  assert.match(result.description, /AB rows 10, 00.*CD columns 10, 00.*Wraps left to right and top to bottom/);
  assert.equal(result.invalid, null);
  assert.deepEqual(result.moved, { kind: "loop", row: 1, column: 1, rows: 2, columns: 2, color: 1 });
  assert.deepEqual(result.resized, { kind: "loop", row: 0, column: 0, rows: 4, columns: 4, color: 1 });
});

test("loop drafts reject invalid coordinates while preserving source-axis wraps, legacy strokes and labels", () => {
  const browser = bootBrowser();
  browser.context.grid = kmapQuestion().renderingContract.structures[0];
  const valid = { kind: "loop", row: 0, column: 3, rows: 2, columns: 2, color: 2 };
  const stroke = { kind: "stroke", points: [1, 2, 3, 4] };
  const label = { kind: "label", x: 1, y: 2, text: "A" };
  browser.context.draft = [
    { ...valid, injected: "ignored" }, stroke, label,
    { ...valid, row: -1 }, { ...valid, rows: 3 }, { ...valid, rows: 4 },
    { ...valid, color: Infinity }, { ...valid, columns: 4 },
  ];
  assert.deepEqual(JSON.parse(browser.run("JSON.stringify(drawingEntries(draft, grid))")), [valid, stroke, label]);
  assert.deepEqual(JSON.parse(browser.run("JSON.stringify(drawingEntries(draft))")), [stroke, label]);
});

test("Paper 4 keeps complete program separate from existing sample code slots", () => {
  const browser = bootBrowser();
  const question = gradedQuestion();
  question.paperNumber = 4;
  const part = question.assessmentScopes[1];
  part.prompt = "Fill the blanks in the pseudocode. Write program code to implement the steps.";
  question.renderingContract.renderedFlow.question.find(item => item.type === "code").leafId = part.questionId;
  browser.context.question = question;
  browser.run("state.activePracticeQuestion = question; canonicalQuestionMarkup(question)");
  const scopeId = part.questionId;
  browser.context.scopeId = scopeId;
  const answer = browser.getElementById("practiceAnswer");
  browser.run("initializePracticeControls(practiceScopeViews.get(scopeId), question)");
  assert.equal(answer.disabled, false);
  assert.equal(answer.rows, 7);
  assert.equal(browser.getElementById("practiceAnswerLabel").textContent, "Complete program");
  browser.run(`
    const view = practiceScopeViews.get(scopeId);
    const key = practiceDraftKey(scopeId);
    const draft = loadPracticeDraft(key);
    const field = [...view.fields.values()][0];
    draft.fields[field.key] = "Data";
    practiceControl(view, "practiceAnswer").value = "  CALL Demo()\\n    RETURN";
  `);
  assert.match(browser.run("practiceAnswerValue(view)"), /Reference pseudocode blanks\nBlank 1: Data\n\nComplete program\n {2}CALL Demo\(\)\n {4}RETURN/);
});

test("choice migration clears contradictory legacy selections without deleting other draft fields", () => {
  const browser = bootBrowser();
  browser.context.saved = { fields: { a: "✓", b: "✓", separate: "✓", written: "answer" } };
  browser.run(`
    const migrated = { fields: new Map([
      ["a", { key: "a", radioGroup: "single" }],
      ["b", { key: "b", radioGroup: "single" }],
      ["separate", { key: "separate", radioGroup: "other" }],
      ["written", { key: "written" }],
    ]) };
    clearConflictingPracticeRadioDrafts(migrated, saved);
  `);
  assert.deepEqual(browser.context.saved.fields, { separate: "✓", written: "answer" });
});

test("parity rows preserve all printed digits and only the data bytes accept one position", () => {
  const browser = bootBrowser();
  const question = gradedQuestion();
  const id = question.assessmentScopes[1].questionId;
  question.renderingContract.renderedFlow.question = [{type:"bitGrid", page:4, leafId:id, areaId:id+"::choice-area-1",
    rows:["10110111","01110000","00011011","01110100","10100000"],selectableRows:4,columnLabel:"parity bit",rowLabel:"parity byte"}];
  browser.context.question = question;
  browser.context.id = id;
  const markup = browser.run("state.activePracticeQuestion = question; canonicalQuestionMarkup(question)");
  assert.equal((markup.match(/type="radio"/g) || []).length, 32);
  assert.equal((markup.match(/<td>/g) || []).length, 40);
  assert.match(markup, /parity byte →/);
  assert.match(markup, /Data byte 4, column 8 from the left/);
  const answer = browser.run(`
    const parity = practiceScopeViews.get(id);
    const draft = loadPracticeDraft(practiceDraftKey(id));
    const [field] = parity.fields.values();
    draft.fields[field.key] = "✓";
    practiceAnswerValue(parity);
  `);
  assert.equal(answer, "Data byte 1, column 1 from the left (printed 1): ✓");
  assert.match(browser.run("bitGridMarkup(parity.bitGrid, id)"), /class="is-chosen"/);
});

test("truth-table matching preserves matrix content and uses the same connection draft format", () => {
  const browser = bootBrowser();
  browser.context.widget = { item: { type: "matchingResponse", areaId: "scope::match", sides: [
    { heading: "Truth table", options: [{ id: "table-1", text: "Truth table 1", grid: [["A","B","C","X"],["0","0","1","1"]] }] },
    { heading: "Logic expression", options: [{ id: "expression-1", text: "NOT (A XOR B) AND C" }] },
  ] } };
  const markup = browser.run("visualMatchingMarkup(widget, true)");
  assert.match(markup, /role="columnheader">X/);
  assert.match(markup, /aria-label="Truth table 1\. Inputs 001, output 1"/);
  assert.match(markup, /NOT \(A XOR B\) AND C/);
  assert.equal(browser.run('matchingPairText(widget.item, ["table-1", "expression-1"])'),
    "Truth table 1 -> NOT (A XOR B) AND C");
});

test("official formula crop replaces only the bound answer lines", () => {
  const browser = bootBrowser();
  browser.context.source = { page: 12, blocks: [{ type: "PARAGRAPH", lines: [
    { text: "Other instruction" }, { text: "lost bars" }, { text: "plain expression" }, { text: "Following text" },
  ] }] };
  browser.context.crop = { blockIndex:0, firstLine:1,lastLine:2,bbox:[5,10,40,30],alt:"Nested complement" };
  const html = browser.run("markSchemeBlocksMarkup(source, [crop])");
  assert.match(html, /Other instruction[\s\S]*data-scheme-figure data-page="12"[\s\S]*Nested complement[\s\S]*Following text/);
  assert.doesNotMatch(html, /lost bars|plain expression/);
  assert.equal(browser.context.source.blocks[0].lines[1].text, "lost bars");
});

test("matching instructions expose the limited side, quantity and replacement rule", () => {
  const browser = bootBrowser();
  assert.match(browser.run('matchingInstruction({ limit: 1, limitSide: "left" })'),
    /left column allows up to 1 connection\. A new connection at the limit replaces the oldest one/);
  assert.match(browser.run('matchingInstruction({ limit: 2, limitSide: "right" })'),
    /right column allows up to 2 connections/);
  assert.match(browser.run("matchingInstruction({ limit: null })"), /more than one option/);
});

test("official scheme deduplicates a printed list marker without stripping math or emphasis", () => {
  const browser = bootBrowser();
  browser.context.source = {
    text: "• Correct application A.B", startsItem: true,
    sourceSpans: [{ text: "• Correct application A.B", flags: 16 }],
  };
  assert.match(browser.run('markSchemeBlocksMarkup({ blocks: [{ type: "LIST", lines: [source] }] })'),
    /^<ul><li><strong>Correct application A\.B<\/strong><\/li><\/ul>$/);
  assert.equal(browser.run('markSchemeLine({ text: ". is a decimal point" }, { listItem: true })'), ". is a decimal point");
  assert.equal(browser.run('markSchemeLine(source)'), "<strong>• Correct application A.B</strong>");
  const excluded = {
    text: "Marks are available for: to",
    sourceSpans: [{ text: "Marks are available for:", spanIndex: 0 }, { text: "to", spanIndex: 0 }],
    displayExclusions: [{ spanIndex: 1 }],
  };
  browser.context.excluded = excluded;
  assert.equal(browser.run("markSchemeLine(excluded).trim()"), "Marks are available for:");
});

test("the printed scoring gutter is not a minus and the original mark split stays intact", () => {
  const render = bootBrowser().run("markSchemeBlocksMarkup");
  const source = { blocks: [
    { type: "LIST", lines: [{ startsItem: true, text: "− 000000100111", sourceSpans: [
      { text: "−", bbox: [121, 80, 128, 94] }, { text: "000000100111 ", bbox: [143, 81, 219, 94] }
    ] }] },
    { type: "PARAGRAPH", lines: [{ text: "1 mark 1 mark" }] }
  ] };
  assert.equal(render(source), '<ul><li><code class="practice-scheme-value">000000100111</code></li></ul>' +
    '<p class="practice-scheme-allocation">Mark split · 1 + 1</p>');
  assert.equal(source.blocks[0].lines[0].text, "− 000000100111");
  const markup = render({ blocks: [
    { type: "LIST", lines: [
      { startsItem: true, text: "– C0" }, { startsItem: true, text: "•" },
      { startsItem: true, text: "- Check the bit" },
      { startsItem: true, text: "– 51", sourceSpans: [
        { text: "–", bbox: [0, 0, 6, 12] }, { text: "51", bbox: [7, 0, 17, 12] }
      ] },
      { startsItem: true, text: "– 0001 0111", sourceSpans: [{ text: "– 0001 0111", underline: true }] }
    ] },
    { type: "PARAGRAPH", lines: [{ text: "1 mark for working 1 mark for answer." }] }
  ] });
  assert.match(markup, /<li><code class="practice-scheme-value">C0<\/code><\/li><li>Check the bit<\/li>/);
  assert.match(markup, /– 51/);
  assert.match(markup, /<u>– 0001 0111<\/u>/);
  assert.match(markup, /1 mark for working 1 mark for answer\./);
});

test("the scheme isolates SQL from rubric prose and preserves numeric table cells", () => {
  const render = bootBrowser().run("markSchemeBlocksMarkup");
  const lines = ["SELECT lists the fields", "FROM identifies the table", "Example:",
    "SELECT COUNT(ItemName)", "FROM Items", "WHERE Price < 5;", "One mark per clause."];
  const cell = font => ({ text: "9", lines: [{ text: "9", sourceSpans: [{ font, text: "9" }] }] });
  const markup = render({ blocks: [
    { type: "PARAGRAPH", lines: lines.map(text => ({ text })) },
    { type: "TABLE", rows: [[cell("Wingdings"), cell("Arial")]] }
  ] });
  assert.match(markup, /<p>SELECT lists the fields<\/p><p>FROM identifies the table<\/p><p>Example:<\/p>/);
  assert.match(markup, /<pre [^>]+><code>SELECT COUNT\(ItemName\)\nFROM Items\nWHERE Price &lt; 5;<\/code><\/pre><p>One mark per clause\.<\/p>/);
  assert.match(markup, /<td [^>]*>✓<\/td><td [^>]*>9<\/td>/);
});

test("a whole withdrawn question shows its official notice without rendering the printed exercise", () => {
  const browser = bootBrowser();
  browser.context.retired = {
    ...withdrawn, question: "Retired printable prompt.",
    renderingContract: { renderedFlow: { question: [{ type: "text", text: "Retired printable prompt." }] } },
  };
  browser.run("openPracticeModal(retired)");
  assert.equal(browser.getElementById("practiceCanonicalContent").innerHTML, "");
  assert.equal(browser.getElementById("practiceQuestionText").hidden, true);
  assert.equal(browser.getElementById("practicePreviewButton").hidden, true);
  assert.equal(browser.getElementById("practiceSubmitButton").disabled, true);
  assert.match(browser.getElementById("practiceSchemeContent").innerHTML, /removed from the question paper/);
  assert.match(browser.getElementById("practiceFallbackControls").innerHTML, /5 · Not assessed<\/span>/);
});

test("public beta unlocks study for signed-in users while preserving the guest and regular preview modes", () => {
  const browser = bootBrowser();
  browser.context.betaAccess = { betaMode: true, loggedIn: false, hasFullAccess: false, canSearch: false };
  browser.run("acceptAccount(null, betaAccess)");
  assert.equal(browser.run("hasFullAccess()"), false);
  assert.equal(browser.getElementById("questionFinderAccessTitle").textContent, "Guest preview · Join the free public beta");
  browser.context.betaAccess = { ...browser.context.betaAccess, loggedIn: true, hasFullAccess: true, canSearch: true,
    aiCoachQuota: { used: 2, limit: 10, remaining: 8, unlimited: false } };
  browser.run('acceptAccount({id:"student",username:"Student"}, betaAccess)');
  assert.equal(browser.getElementById("accountStatus").textContent, "Free Beta · AI Coach 8/10 left");
  assert.equal(browser.getElementById("accountPlansButton").textContent, "Plans & Redeem");
  assert.equal(browser.getElementById("questionFinderAccessTitle").textContent, "Free Beta · Unlimited searches");
  assert.equal(browser.run('isLockedChapter({chapter: 3})'), false);
  browser.context.betaAccess = { betaMode: false, loggedIn: true, hasFullAccess: false, canSearch: true, remaining: 2 };
  browser.run('acceptAccount({id:"student",username:"Student"}, betaAccess)');
  assert.equal(browser.run('isLockedChapter({chapter: 3})'), true);
  assert.equal(browser.getElementById("accountPlansButton").textContent, "Unlock full access");
  assert.match(browser.run('lockedOverlay("Explore access")'), /<button[^>]+data-access-plans>Unlock full access/);
  assert.match(browser.run('pastPaperCatalogMarkup()'), /data-access-plans>Unlock older papers/);
});

test("activation uses the authenticated account response and updates its access status without retaining the code", async () => {
  const access = { betaMode: true, loggedIn: true, hasFullAccess: true, canSearch: true, hasPaidEntitlement: true,
    aiCoachQuota: { used: 1, limit: null, remaining: null, unlimited: true } };
  const user = { id: "student", username: "Student" };
  const browser = bootBrowser(url => url === "/api/access/redeem"
    ? { ok: true, user, access, message: "Full Access activated." } : {});
  await browser.run("practiceAccountReady");
  browser.context.user = user;
  browser.run('acceptAccount(user, {betaMode: true})');
  browser.getElementById("accessRedeemCode").value = "  fixture-code  ";
  browser.context.redeemEvent = { preventDefault() {}, currentTarget: { querySelector: () => browser.getElementById("redeemButton") } };
  await browser.run("redeemAccessCode(redeemEvent)");
  assert.deepEqual(browser.requests.find(row => row.url === "/api/access/redeem").body, { code: "fixture-code" });
  assert.equal(browser.getElementById("accountStatus").textContent, "Full Access");
  assert.equal(browser.getElementById("accessRedeemStatus").textContent, "Full Access activated.");
  assert.equal(browser.getElementById("accessRedeemForm").hidden, true);
  assert.equal(browser.getElementById("accessRedeemCode").value, "");
});

test("instant check asks for a no-spend result and stays available at the AI Coach limit", async () => {
  const question = gradedQuestion();
  const part = question.assessmentScopes[1];
  part.gradingMode = "local_objective";
  const browser = bootBrowser(url => url === "/api/grade-answer"
    ? { status: "VERIFIED_SOURCE_REFERENCES", scopeId: part.questionId, gradingMode: "local_objective",
      quotaConsumed: false, grading: { score: 1, maxScore: 1, officialAnswer: "252" } } : {});
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.run('acceptAccount({id:"student", betaMode:true, aiCoachQuota:{ used:10, limit:10, remaining:0, unlimited:false }}); openPracticeModal(question)');
  assert.equal(browser.getElementById("practiceSubmitButton").textContent, "Instant check (Free)");
  assert.equal(browser.getElementById("practiceSubmitButton").disabled, false);
  assert.equal(browser.getElementById("practiceHintButton").disabled, true);
  browser.getElementById("practiceAnswer").value = "Bound answer";
  await browser.run("requestPracticeReview()");
  assert.equal(browser.requests.find(row => row.url === "/api/grade-answer").body.localOnly, true);
  const card = browser.getElementById("practiceFeedback").innerHTML;
  assert.match(card, /1 \/ 1 · Correct.*Official mark scheme answer <strong>252</s);
  assert.ok(browser.getElementById("practiceStepsButton").disabled);
  assert.doesNotMatch(card, /practice-points|Next-time tip|Feedback<\/h/);
  assert.equal(browser.requests.filter(r => r.url === "/api/explain-question").length, 0);
  assert.match(browser.getElementById("accountStatus").textContent, /0\/10 left/);
});

test("an unavailable instant check shows its dedicated message and preserves the response", async () => {
  const question = gradedQuestion();
  const part = question.assessmentScopes[1];
  part.gradingMode = "local_objective";
  const browser = bootBrowser(url => url === "/api/grade-answer"
    ? { ok: false, status: "INSTANT_CHECK_UNAVAILABLE", scopeId: part.questionId } : {});
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.run("openPracticeModal(question)");
  const answer = browser.getElementById("practiceAnswer");
  answer.value = "My answer";
  await browser.run("requestPracticeReview()");

  const requests = browser.requests.filter(row => row.url === "/api/grade-answer");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.localOnly, true);
  assert.equal(browser.getElementById("practiceStatus").textContent,
    "An instant check couldn't verify this response. Review your entries or view the official answer.");
  assert.equal(answer.value, "My answer");
  assert.equal(browser.getElementById("practiceSubmitButton").disabled, false);
  assert.equal(browser.getElementById("practiceCoachRetry").hidden, false);
  await browser.run("requestPracticeReview(activePracticePart().scopeId, true)");
  const retry = browser.requests.filter(row => row.url === "/api/grade-answer");
  assert.equal(retry.length, 2);
  assert.equal(retry[1].body.localOnly, undefined);
  assert.equal(retry[1].body.userAnswer, "My answer");
});

test("a correct result with no working invites two paper steps, and worked code loads once on demand", async () => {
  const question = gradedQuestion();
  const scopeId = question.assessmentScopes[1].questionId;
  const browser = bootBrowser(url => {
    if (url === "/api/grade-answer") return {
      status: "VERIFIED_SOURCE_REFERENCES", scopeId, gradingMode: "local_objective",
      grading: { score: 1, maxScore: 3, awardedPoints: ["Your final answer is 00110010."],
        missedPoints: ["Show the conversion.", "Show the carries."], finalAnswerCorrect: true }
    };
    if (url === "/api/explain-question") return {
      status: "VERIFIED_SOURCE_REFERENCES", scopeId, text: "Add the bits.",
      steps: [{ kind: "text", text: "Add the bits." }, { kind: "code", text: "  01\n+ 01\n  10 < 11" }]
    };
    return {};
  });
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.run("openPracticeModal(question)");
  const calls = () => browser.requests.filter(row => row.url === "/api/explain-question");
  await browser.run("requestPracticeHint(activePracticeView(), true)");
  browser.getElementById("practiceAnswer").value = "00110010";
  await browser.run("requestPracticeReview()");
  const card = browser.getElementById("practiceFeedback").innerHTML;
  assert.match(card, /Final answer correct · 1 \/ 3 shown.*On paper.*Show the conversion.*Show the carries/s);
  assert.equal(calls().length, 0);
  const toggle = () => browser.run("requestPracticeHint(activePracticeView(), true)");
  await Promise.all([toggle(), toggle()]);
  const panel = browser.getElementById("practiceStepsPanel");
  assert.match(panel.innerHTML, /<pre><code>  01\n\+ 01\n  10 &lt; 11<\/code><\/pre>/);
  assert.equal(panel.hidden, false);
  await toggle();
  assert.equal(panel.hidden, true);
  await toggle();
  assert.equal(panel.hidden, false);
  assert.deepEqual(calls().map(c => c.body), [{ questionId: question.id, scopeId, mode: "steps" }]);
});

test("free worked steps stay opt-in at zero credits, use localOnly and escape working and result text", async () => {
  const question = gradedQuestion();
  const part = question.assessmentScopes[1];
  part.freeSteps = true;
  part.gradingMode = "local_objective";
  const scopeId = part.questionId;
  const browser = bootBrowser(url => url === "/api/explain-question" ? {
    status: "VERIFIED_SOURCE_REFERENCES", scopeId, text: "x < y", explanationSource: "precomputed", quotaConsumed: false,
    steps: [{ kind: "text", text: "Compare <x>." }, { kind: "text", text: "Read the output." }],
    working: "  01\n+ 01\n  10 < 11"
  } : url === "/api/grade-answer" ? {
    status: "VERIFIED_SOURCE_REFERENCES", scopeId, gradingMode: "local_objective", quotaConsumed: false,
    grading: { score: 1, maxScore: 1, officialAnswer: "10" }
  } : {});
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.run('acceptAccount({id:"student",betaMode:true,aiCoachQuota:{used:10,limit:10,remaining:0}}); openPracticeModal(question)');
  const calls = () => browser.requests.filter(r => r.url === "/api/explain-question");
  const toggle = () => browser.run("requestPracticeHint(activePracticeView(), true)");
  await toggle();
  browser.run("setPracticeAnswerVisible(true, {focus:false})");
  assert.equal(calls().length, 0);
  const el = browser.getElementById;
  assert.match(el("practiceSchemeSteps").innerHTML, /Explain step by step.*Free/);
  assert.equal(el("practiceStepsButton").disabled, false);
  await Promise.all([toggle(), toggle()]);
  assert.deepEqual(calls().map(r => r.body), [{ questionId: question.id, scopeId, mode: "steps", localOnly: true }]);
  const panel = el("practiceStepsPanel");
  assert.match(panel.innerHTML, /Compare &lt;x&gt;/);
  assert.match(panel.innerHTML, /<pre><code>  01\n\+ 01\n  10 &lt; 11<\/code><\/pre>/);
  assert.match(panel.innerHTML, /Result<\/strong> x &lt; y/);
  el("practiceAnswer").value = "10";
  await browser.run("requestPracticeReview()");
  assert.equal(el("practiceSchemeSteps").innerHTML, "");
  assert.match(el("practiceFeedback").innerHTML, /Explain step by step.*Free/);
  assert.doesNotMatch(el("practiceFeedback").innerHTML, /AI credit/);
  await toggle();
  assert.equal(calls().length, 1);
});

test("a part report previews the exact fields, keeps the draft private and ignores a late receipt", async () => {
  const question = gradedQuestion();
  const part = question.assessmentScopes[1];
  const source = { course: "9618", questionId: question.id, scopeId: part.questionId,
    questionPages: [4], markSchemePages: [5], contentVersion: "0123456789abcdef" };
  part.reportSource = source;
  let confirm;
  const browser = bootBrowser(url => url === "/api/question-issues" ? new Promise(resolve => { confirm = resolve; }) : {});
  const el = browser.getElementById;
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.run('acceptAccount({id:"student", betaMode:true}); openPracticeModal(question)');
  el("issueForm").reset = () => {};
  el("issueCategory").selectedOptions = [{ textContent: "Marking or feedback" }];
  el("practiceAnswer").value = "My private answer";
  const open = 'openIssue(activePracticePart().reportSource, {dataset: {reportIssue: "grading"}})';
  browser.run(open);
  assert.equal(el("issueScope").textContent, part.questionId);
  assert.equal(el("issueCategory").value, "grading");
  const send = () => el("issueForm").submit({ preventDefault() {} });
  const reports = () => browser.requests.filter(row => row.url === "/api/question-issues");
  el("issueDescription").value = "   ";
  await send();
  assert.ok(el("issuePreview").hidden);
  el("issueDescription").value = "Check <em>this</em>";
  await send();
  assert.equal(el("issuePreviewText").textContent, "Check <em>this</em>");
  el("issueEdit").click();
  el("issueDescription").value = "  Check the wording.  ";
  await send();
  assert.equal(reports().length, 0);
  const pending = send();
  await send();
  assert.deepEqual(reports().map(row => row.body), [{ source, category: "grading", description: "Check the wording." }]);
  browser.run('handleModalKeys({key:"Escape", preventDefault(){}})');
  assert.equal(el("practiceModal").hidden, false);
  browser.run(open);
  confirm({ reference: "old-receipt" });
  await pending;
  assert.equal(el("issueForm").hidden, false);
  assert.equal(el("issueStatus").textContent, "");
  assert.equal(el("practiceAnswer").value, "My private answer");
});

test("AI Coach shows one card with earned and missing criteria, updates quota and retains the editable draft", async () => {
  const question = gradedQuestion();
  const part = question.assessmentScopes[1];
  const browser = bootBrowser(url => url === "/api/grade-answer" ? {
    status: "VERIFIED_SOURCE_REFERENCES", scopeId: part.questionId, gradingMode: "ai_coach", quotaConsumed: true,
    aiCoachQuota: { used: 3, limit: 10, remaining: 7, unlimited: false },
    grading: { score: 2, maxScore: 5, feedback: "The student's answer", awardedPoints: ["Explained <cause>."],
      missedPoints: ["You omitted the resulting change."],
      issues: [{ type: "missing_step", comment: "Add the result." }],
      nextTimeTip: "Name the cause, then the result.", improvedAnswer: "Cause leads to the result." }
  } : {});
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.run('acceptAccount({id:"student", betaMode:true, aiCoachQuota:{ used:2, limit:10, remaining:8, unlimited:false }}); openPracticeModal(question)');
  assert.equal(browser.getElementById("practiceSubmitButton").textContent, "AI Coach Review (8 left)");
  const input = browser.getElementById("practiceAnswer");
  input.value = "My original answer.";
  await browser.run("requestPracticeReview()");
  const feedback = browser.getElementById("practiceFeedback").innerHTML;
  assert.equal(feedback.match(/class="practice-result"/g).length, 1);
  assert.match(feedback, /2 \/ 5 · Partly correct/);
  assert.match(feedback, /practice-points earned.*Explained &lt;cause&gt;.*practice-points missed.*You omitted/s);
  assert.match(feedback, /Explain step by step.*data-practice-revise/s);
  assert.doesNotMatch(feedback, /The student|missing_step|Next-time tip|Upgraded answer|Lost-mark patterns|Cause leads/);
  let focused = false;
  input.focus = () => { focused = true; };
  browser.run("focusPracticeRevision(activePracticeView())");
  assert.equal(focused, true);
  assert.equal(input.value, "My original answer.");
  assert.equal(browser.getElementById("accountStatus").textContent, "Free Beta · AI Coach 7/10 left");
});

test("a long one-mark code example has a compact preview and preserves the complete source safely", () => {
  const browser = bootBrowser(() => ({}));
  browser.context.source = "1 mark for the loop\n" + "  IF A < B THEN\n    OUTPUT A\n  ENDIF\n".repeat(8);
  const markup = browser.run("practiceKeyMarkup(source)");
  assert.match(markup, /<details class="practice-long-key">\s*<summary>Official mark scheme answer.*…/);
  assert.equal(markup.split("<pre><code>")[1].split("</code>")[0], browser.context.source.replaceAll("<", "&lt;"));
});

test("an advertised free hint stays local with no remaining credits", async () => {
  const question = gradedQuestion();
  const part = question.assessmentScopes[1];
  part.freeHint = true;
  const browser = bootBrowser(url => url === "/api/explain-question" ? {
    status: "VERIFIED_SOURCE_REFERENCES", scopeId: part.questionId, text: "Use place values.", quotaConsumed: false
  } : {});
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.run('acceptAccount({id:"student", betaMode:true, aiCoachQuota:{ used:10, limit:10, remaining:0, unlimited:false }}); openPracticeModal(question)');
  assert.equal(browser.getElementById("practiceHintButton").disabled, false);
  await browser.run("requestPracticeHint()");
  assert.equal(browser.requests.find(r => r.url === "/api/explain-question").body.localOnly, true);
  assert.match(browser.getElementById("practiceHintPanel").innerHTML, /Use place values/);
});

test("a verified hint uses its bound scope once and is unavailable for visual or withdrawn questions", async () => {
  const question = gradedQuestion();
  const scope = question.assessmentScopes[1].questionId;
  const browser = bootBrowser(url => url === "/api/explain-question" ? {
    status: "VERIFIED_SOURCE_REFERENCES", scopeId: scope, text: "Start from the <condition>.",
    aiCoachQuota: { used: 10, limit: 10, remaining: 0, unlimited: false }
  } : {});
  await browser.run("practiceAccountReady");
  browser.context.question = question;
  browser.context.visual = gradedQuestion("VISUAL_MARK_SCHEME_REQUIRED");
  browser.context.withdrawn = withdrawn;
  browser.run('acceptAccount({id:"student", betaMode:true, aiCoachQuota:{ used:9, limit:10, remaining:1, unlimited:false }}); openPracticeModal(question)');
  await browser.run("requestPracticeHint()");
  assert.deepEqual(browser.requests.find(row => row.url === "/api/explain-question").body,
    { questionId: question.id, scopeId: scope });
  assert.match(browser.getElementById("practiceHintPanel").innerHTML, /Start from the &lt;condition&gt;./);
  assert.equal(browser.getElementById("practiceSubmitButton").disabled, true);
  assert.equal(browser.getElementById("practiceHintButton").disabled, false);
  await browser.run("requestPracticeHint()");
  assert.equal(browser.getElementById("practiceHintPanel").hidden, true);
  for (const fixture of ["visual", "withdrawn"]) {
    browser.run(`openPracticeModal(${fixture})`);
    assert.equal(browser.getElementById("practiceHintButton").hidden, true);
    await browser.run("requestPracticeHint()");
  }
  assert.equal(browser.requests.filter(row => row.url === "/api/explain-question").length, 1);
});

function readyOfficialFigure(browser) {
  const viewControl = browser.run('practiceControl(activePracticeView(), "practiceSchemeContent")');
  viewControl.querySelectorAll = selector => selector === "figure"
    ? [{ querySelector: () => ({ complete: true, naturalWidth: 240 }) }] : [];
}

function editAnswer(browser, text) {
  const target = browser.run('practiceControl(activePracticeView(), "practiceAnswer")');
  target.dataset = { practiceScope: browser.run("activePracticePart().scopeId") };
  target.hasAttribute = name => name === "data-practice-answer";
  target.value = text;
  browser.getElementById("practiceModal").input({ target });
}

function checkedGrade(scopeId, score = 5) {
  return { status: "VERIFIED_SOURCE_REFERENCES", scopeId, grading: { score, maxScore: 5, feedback: "Checked" } };
}

test("a failed first check keeps the draft without a progress badge until a successful retry", async () => {
  for (const failure of [502, 429, "offline"]) {
    let retry = false;
    const browser = bootBrowser((url, body) => {
      if (url !== "/api/grade-answer") return {};
      if (retry) return checkedGrade(body.scopeId);
      if (failure === "offline") throw new Error("Network unavailable");
      return { httpStatus: failure };
    });
    await browser.run("practiceAccountReady");
    const question = gradedQuestion();
    const mixed = failure === 429;
    if (mixed) question.assessmentScopes.push({
      ...question.assessmentScopes[1], questionId: question.id + "-B", printedReference: "(b)",
      gradingStatus: "VISUAL_MARK_SCHEME_REQUIRED"
    });
    browser.context.question = question;
    browser.run("openPracticeModal(question)");
    editAnswer(browser, "My first answer");
    await browser.run("requestPracticeReview()");
    assert.equal(browser.requests.filter(row => row.url === "/api/grade-answer").length, 1);
    assert.equal(browser.run("loadPracticeDraft(practiceDraftKey()).answer"), "My first answer");
    assert.equal(browser.run("readPracticeProgress(progressKey(question.id))"), null);
    assert.doesNotMatch(browser.run("questionResultMarkup(question)"), /question-complete-badge/);
    retry = true;
    await browser.run("requestPracticeReview()");
    assert.match(browser.run("questionResultMarkup(question)"), mixed ? /Self-review required/ : /Completed/);
  }
});

test("a late review or a later edit cannot grade the revised draft, and a fresh check clears the warning", async () => {
  let release;
  const browser = bootBrowser((url, body) => url === "/api/grade-answer"
    ? new Promise(resolve => { release = () => resolve(checkedGrade(body.scopeId)); }) : {});
  await browser.run("practiceAccountReady");
  browser.context.question = gradedQuestion();
  browser.run("openPracticeModal(question)");
  editAnswer(browser, "First <answer>");
  const pending = browser.run("requestPracticeReview()");
  await new Promise(resolve => setImmediate(resolve));
  editAnswer(browser, "My next answer");
  release();
  await pending;
  const feedback = browser.getElementById("practiceFeedback");
  assert.match(feedback.innerHTML, /Re-check.*<details><summary>Previous attempt<\/summary>.*First &lt;answer&gt;.*5 \/ 5.*<\/details>/s);
  assert.equal(browser.run("isQuestionCompleted(question.id)"), false);
  assert.equal(browser.getElementById("practiceAnswer").value, "My next answer");
  const next = browser.run("requestPracticeReview()");
  await new Promise(resolve => setImmediate(resolve));
  release();
  await next;
  assert.equal(browser.run("questionProgress(question.id).label"), "Completed");
  assert.doesNotMatch(feedback.innerHTML, /Previous attempt/);
  assert.equal(browser.run('sortQuestionMatches([question, {id:"other"}])[0].id'), "other");
  editAnswer(browser, "A third version");
  assert.match(feedback.innerHTML, /Previous attempt.*My next answer.*5 \/ 5/s);
  assert.equal(browser.run("isQuestionCompleted(question.id)"), false);
  assert.equal(browser.run("loadPracticeDraft(practiceDraftKey()).answer"), "A third version");
});

test("an inline cell edit invalidates its review even if a learner types the same value back", async () => {
  const browser = bootBrowser((url, body) => url === "/api/grade-answer" ? checkedGrade(body.scopeId) : {});
  await browser.run("practiceAccountReady");
  const question = gradedQuestion();
  const part = question.assessmentScopes[1];
  question.renderingContract.renderedFlow.question.push({
    type: "response", responseType: "inline_blank", leafId: part.questionId, areaId: part.questionId + "::blank"
  });
  browser.context.question = question;
  browser.run("openPracticeModal(question)");
  const fieldKey = browser.run("[...activePracticeView().fields.keys()][0]");
  const target = browser.getElementById("inline");
  target.dataset = { practiceScope: part.questionId, practiceField: fieldKey };
  const input = browser.getElementById("practiceModal").input;
  target.value = "alpha";
  input({ target });
  await browser.run("requestPracticeReview()");
  assert.equal(browser.run("isQuestionCompleted(question.id)"), true);
  for (const value of ["beta", "alpha"]) { target.value = value; input({ target }); }
  assert.equal(browser.run("isQuestionCompleted(question.id)"), false);
  assert.match(browser.getElementById("practiceFeedback").innerHTML, /Previous attempt/);
});

test("visual self-review is explicit, stored without a score, and reset when the drawing changes", async () => {
  const storage = new Map();
  const question = visualPracticeQuestion("drawingResponse", "VISUAL_MARK_SCHEME_REQUIRED");
  for (const step of [1, 2]) {
    const browser = bootBrowser(() => ({}), storage);
    await browser.run("practiceAccountReady");
    browser.context.question = question;
    browser.run("openPracticeModal(question)");
    assert.match(browser.getElementById("practiceFallbackControls").innerHTML, /data-self-review="partial"/);
    readyOfficialFigure(browser);
    if (step === 1) {
      browser.run('recordSelfReview(activePracticeView(), "correct")');
      assert.equal(browser.run("isQuestionCompleted(question.id)"), false);
      browser.run('setPracticeAnswerVisible(true, {focus:false}); recordSelfReview(activePracticeView(), "retry")');
      assert.equal(browser.run("questionProgress(question.id).label"), "Completed · Needs revision");
      browser.run('recordSelfReview(activePracticeView(), "partial")');
      assert.equal(browser.run("partProgress(activePracticeView()).last.score"), undefined);
    } else {
      assert.equal(browser.run("partProgress(activePracticeView()).last.self"), "partial");
      browser.run('setPracticeAnswerVisible(true, {focus:false}); recordSelfReview(activePracticeView(), "correct")');
      assert.equal(browser.run("questionProgress(question.id).label"), "Completed");
      browser.run('updateVisualDraft(practiceDraftKey(), activePracticePart().scopeId + "::visual", [{kind:"label",x:100,y:200,text:"Changed"}])');
      assert.equal(browser.run("questionProgress(question.id).label"), "Self-review required");
    }
    await browser.run("requestPracticeReview()");
    assert.equal(browser.requests.some(row => row.url === "/api/grade-answer"), false);
  }
});

test("two tabs finish different questions and parts without overwriting each other or trusting a V2 Done flag", async () => {
  const q3 = gradedQuestion();
  const q4 = gradedQuestion();
  q4.id = q4.id.replace("Q3", "Q4");
  q4.assessmentScopes[1].questionId = q4.id + "-A";
  const storage = new Map([["paperlensPracticeProgressV2:user:alice",
    JSON.stringify([[q3.id, { scopes: [q3.id + "-A"], done: [q3.id + "-A"] }]])]]);
  const load = async () => {
    const browser = bootBrowser((url, body) => url === "/api/grade-answer"
      ? checkedGrade(body.scopeId) : { user: { id: "alice" } }, storage);
    await browser.run("practiceAccountReady");
    Object.assign(browser.context, { q3, q4 });
    browser.run("sortQuestionMatches([q3,q4])");
    return browser;
  };
  const a = await load();
  const b = await load();
  assert.equal(a.run("questionProgress(q3.id).label"), "Previously checked");
  assert.equal(a.run("isQuestionCompleted(q3.id)"), false);
  a.run("openPracticeModal(q3)");
  b.run("openPracticeModal(q4)");
  for (const tab of [a,b]) {
    editAnswer(tab, "private response");
    await tab.run("requestPracticeReview()");
  }
  const fresh = await load();
  assert.ok(fresh.run("isQuestionCompleted(q3.id) && isQuestionCompleted(q4.id)"));
  q3.assessmentScopes.push({ ...q3.assessmentScopes[1], questionId: q3.id + "-B", printedReference: "(b)" });
  for (const [i, tab] of [a,b].entries()) {
    tab.run("openPracticeModal(q3)");
    tab.getElementById("practiceAnswer-" + q3.id + (i ? "-B" : "-A")).value = "private response";
    await tab.run("requestPracticeReview(q3.assessmentScopes[" + (i+1) + "].questionId)");
  }
  assert.ok((await load()).run("isQuestionCompleted(q3.id) && isQuestionCompleted(q4.id)"));
  assert.doesNotMatch([...storage.values()].join(), /private response/);
});

test("an earlier tab's delayed score cannot replace a newer attempt for the same part", async () => {
  let release;
  const storage = new Map();
  const first = bootBrowser((url, body) => url === "/api/grade-answer"
    ? new Promise(resolve => { release = () => resolve(checkedGrade(body.scopeId)); }) : {}, storage);
  const second = bootBrowser((url, body) => url === "/api/grade-answer" ? checkedGrade(body.scopeId, 0) : {}, storage);
  for (const tab of [first, second]) {
    await tab.run("practiceAccountReady");
    tab.context.question = gradedQuestion();
    tab.run("openPracticeModal(question)");
  }
  editAnswer(first, "A");
  const pending = first.run("requestPracticeReview()");
  await new Promise(resolve => setImmediate(resolve));
  editAnswer(second, "B");
  await second.run("requestPracticeReview()");
  release();
  await pending;
  assert.equal(first.run("partProgress(activePracticeView()).last.score"), 0);
  assert.match(first.getElementById("practiceFeedback").innerHTML, /Previous attempt/);
  assert.equal(second.run("questionProgress(question.id).label"), "Completed · Needs revision");
});

test("search chips use separate verified owners, ignore unowned V2 history and follow cross-tab removal", async () => {
  const storage = new Map([["paperlensSuccessfulQuestionSearchHistoryV2", '["private"]']]);
  const browser = bootBrowser(() => ({}), storage);
  await browser.run("practiceAccountReady");
  const history = browser.getElementById("questionFinderHistory");
  const row = browser.getElementById("row");
  history.querySelector = () => row;
  assert.equal(browser.run("loadQuestionSearchHistory().length"), 0);
  browser.run('saveQuestionSearchHistory("guest"); acceptAccount({id:"alice"}); saveQuestionSearchHistory("class")');
  browser.getElementById("questionFinderInput").value = "class";
  browser.run("acceptAccount(null)");
  assert.match(row.innerHTML, /guest/);
  assert.doesNotMatch(row.innerHTML, /data-question-history-query="class"/);
  assert.equal(browser.getElementById("questionFinderInput").value, "");
  browser.run('acceptAccount({id:"bob"}); saveQuestionSearchHistory("array"); acceptAccount({id:"alice"})');
  assert.equal(browser.run("loadQuestionSearchHistory().join()"), "class");
  assert.doesNotMatch(row.innerHTML, /array/);
  browser.run('["one","two","three","four","five","six","ONE"].forEach(saveQuestionSearchHistory)');
  assert.equal(browser.run("loadQuestionSearchHistory().join()"), "ONE,six,five,four,three,two");
  const key = browser.run("searchHistoryKey()");
  storage.delete(key);
  browser.listeners.get("storage")({ key });
  assert.equal(history.hidden, true);
  assert.equal(row.innerHTML, "");
  browser.run('acceptAccount(null, undefined, {verified:false}); saveQuestionSearchHistory("unverified"); acceptAccount(null)');
  assert.equal(browser.run("loadQuestionSearchHistory().join()"), "guest");
});

test("a confirmed refund restores AI balance on grading and hints without promising credit on an uncertain settlement", async () => {
  const resetsAt = "2026-12-13T00:00:00.000Z";
  const browser = bootBrowser(url => url === "/api/auth/bootstrap" ? {
    user: { id: "alice", aiCoachQuota: { used: 9, limit: 10, remaining: 1, resetsAt } }
  } : { httpStatus: 502, quotaRefunded: true, quotaConsumed: false,
    aiCoachQuota: { used: 8, remaining: 2, limit: 10, resetsAt } });
  await browser.run("practiceAccountReady");
  browser.context.question = gradedQuestion();
  browser.run("openPracticeModal(question)");
  editAnswer(browser, "my answer");
  await browser.run("requestPracticeReview()");
  assert.match(browser.getElementById("practiceStatus").textContent, /No AI credit was used/);
  assert.equal(browser.getElementById("practiceSubmitButton").textContent, "AI Coach Review (2 left)");
  await browser.run("requestPracticeHint()");
  assert.match(browser.getElementById("practiceStatus").textContent, /No AI credit was used/);
  assert.equal(browser.run('coachFailureMessage({quotaConsumed:true}, "failed")'), "failed");
  assert.equal(browser.getElementById("practiceAnswer").value, "my answer");
});

test("editing in an older tab invalidates a newer grade even when the older tab had unsent changes", async () => {
  const storage = new Map();
  const open = async () => {
    const tab = bootBrowser((url, body) => url === "/api/grade-answer" ? checkedGrade(body.scopeId) : {}, storage);
    await tab.run("practiceAccountReady");
    tab.context.question = gradedQuestion();
    tab.run("openPracticeModal(question)");
    return tab;
  };
  const first = await open();
  const second = await open();
  editAnswer(first, "unsent");
  editAnswer(second, "checked");
  await second.run("requestPracticeReview()");
  assert.equal(first.run("isQuestionCompleted(question.id)"), true);
  editAnswer(first, "more unsent changes");
  assert.equal(second.run("questionProgress(question.id).label"), "In progress");
});

test("a grading response that requires a scoring image switches the scope to explicit self-review only", async () => {
  const browser = bootBrowser(url => url === "/api/grade-answer" ? { status: "VISUAL_MARK_SCHEME_REQUIRED" } : {});
  await browser.run("practiceAccountReady");
  browser.context.question = gradedQuestion();
  browser.run("openPracticeModal(question)");
  editAnswer(browser, "my work");
  await browser.run("requestPracticeReview()");
  assert.equal(browser.run("questionProgress(question.id).label"), "Self-review required");
  browser.run('setPracticeAnswerVisible(true, {focus:false}); recordSelfReview(activePracticeView(), "correct")');
  assert.equal(browser.run("isQuestionCompleted(question.id)"), false);
  readyOfficialFigure(browser);
  browser.run('recordSelfReview(activePracticeView(), "correct")');
  assert.equal(browser.run("questionProgress(question.id).label"), "Completed");
  await browser.run("requestPracticeReview()");
  assert.equal(browser.requests.filter(row => row.url === "/api/grade-answer").length, 1);
});

test("a session notification clears private content before a slow account refresh returns", async () => {
  let delay = false, release;
  const browser = bootBrowser(url => url === "/api/auth/bootstrap" && delay
    ? new Promise(resolve => { release = resolve; }) : { user: { id: "alice" } });
  await browser.run("practiceAccountReady");
  browser.context.question = gradedQuestion();
  browser.run('openPracticeModal(question); saveQuestionSearchHistory("class"); renderQuestionFinderHistory()');
  browser.getElementById("questionFinderInput").value = "private query";
  delay = true;
  browser.listeners.get("storage")({ key: "paperlensSessionChangedV1" });
  assert.equal(browser.getElementById("questionFinderInput").value, "");
  assert.equal(browser.getElementById("questionFinderHistory").hidden, true);
  assert.equal(browser.run("state.activePracticeQuestion"), null);
  release({ user: null });
  await browser.run("practiceAccountReady");
  assert.equal(browser.run("practiceUserScope()"), "guest");
  assert.equal(browser.run("loadQuestionSearchHistory().length"), 0);
});

test("overlapping hint and grade reconcile a late pre-refund quota snapshot without re-requesting AI", async () => {
  let release;
  const quota = used => ({ used, limit: 10, remaining: 10 - used, resetsAt: "2026-12-13T00:00:00.000Z" });
  const browser = bootBrowser((url, body) => {
    if (url === "/api/auth/bootstrap") return { user: { id: "alice", aiCoachQuota: quota(8) } };
    if (url === "/api/grade-answer") return new Promise(resolve => {
      release = () => resolve({ ...checkedGrade(body.scopeId), aiCoachQuota: quota(10) });
    });
    if (url === "/api/explain-question") return {
      httpStatus: 502, quotaRefunded: true, quotaConsumed: false, aiCoachQuota: quota(9)
    };
    if (url === "/api/question-finder/access") return { loggedIn: true, aiCoachQuota: quota(9) };
    return {};
  });
  await browser.run("practiceAccountReady");
  browser.context.question = gradedQuestion();
  browser.run("openPracticeModal(question)");
  editAnswer(browser, "my answer");
  const pending = browser.run("requestPracticeReview()");
  await new Promise(resolve => setImmediate(resolve));
  await browser.run("requestPracticeHint()");
  release();
  await pending;
  assert.equal(browser.getElementById("practiceSubmitButton").disabled, false);
  assert.equal(browser.getElementById("practiceSubmitButton").textContent, "AI Coach Review (1 left)");
  for (const route of ["grade-answer", "explain-question", "question-finder/access"]) {
    assert.equal(browser.requests.filter(row => row.url === "/api/" + route).length, 1);
  }
});

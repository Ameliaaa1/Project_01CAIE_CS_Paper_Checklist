const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const rootDir = path.resolve(__dirname, "..");

const element = () => {
  const node = {
    value: "",
    checked: false,
    hidden: false,
    dataset: {},
    style: {},
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() {
        return false;
      }
    },
    addEventListener() {},
    append() {},
    remove() {},
    setAttribute() {},
    removeAttribute() {},
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    closest() {
      return null;
    },
    getBoundingClientRect() {
      return { top: 0, height: 0 };
    },
    scrollIntoView() {}
  };
  return node;
};

const sectionKey = "caie-igcse-0478:paper2:7.3";
const sectionEndpoint = "/api/question-sections?include=excerpt";
const sectionMatches = Array.from({ length: 7 }, (_, index) => {
  const id = "0478-M24-QP-22-Q" + (8 + index);
  if (index !== 0) return { questionId: id, scopeId: id };
  return {
    questionId: id, scopeId: id + "-A-I", excerpt: "8 Trace the <algorithm>.", marks: 1, printedReference: "8(a)(i)",
    questionPaperPages: [5], markSchemePages: [7],
    sourceReferences: {
      questionPaper: { url: "/textbook_syllabus/pastpaper/0478_m24_qp_22.pdf", pages: [5] },
      markScheme: { url: "/textbook_syllabus/pastpaper/0478_m24_ms_22.pdf", pages: [7] },
    },
  };
});
const requests = [];
const sessionValues = new Map();
const returnKey = "paperlensFinderReturnV1";
const noteAsset = "/assets/notes-2026.json";
const notes = require("../public/assets/notes-2026.json");
let notesResponse = notes;
const practiceAsset = "/assets/section-practice-notes-v1.json";
let practiceNotes = null;
let bootstrapFails = false;
const localValues = new Map();
let sectionResponse = { ok: true, json: async () => ({
  schemaVersion: 1,
  sections: { [sectionKey]: sectionMatches },
}) };

const context = {
  console,
  setTimeout,
  clearTimeout,
  URLSearchParams,
  Blob,
  NodeFilter: { SHOW_TEXT: 4 },
  localStorage: {
    getItem: key => localValues.get(key) ?? null,
    setItem: (key, value) => localValues.set(key, value),
    removeItem: key => localValues.delete(key),
  },
  sessionStorage: {
    getItem: key => sessionValues.get(key) ?? null,
    setItem: (key, value) => sessionValues.set(key, value),
    removeItem: key => sessionValues.delete(key),
  },
  fetch: async (url) => {
    requests.push(url);
    if (url === practiceAsset) return { ok: !!practiceNotes, json: async () => practiceNotes };
    if (url === noteAsset) return { ok: true, json: async () => notesResponse };
    if (url === "/api/auth/bootstrap") {
      if (bootstrapFails) return { ok: false, status: 503 };
      return { ok: true, json: async () => ({
        user: null,
        access: { loggedIn: false, purchased: false, remaining: 0, canSearch: false },
      }) };
    }
    return url === sectionEndpoint ? sectionResponse : { ok: false, json: async () => ({}) };
  },
  getComputedStyle: () => ({ getPropertyValue: () => "0" }),
  document: {
    body: element(),
    documentElement: element(),
    getElementById() {
      return element();
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    createElement: element,
    createTextNode: (text) => ({ nodeValue: text, textContent: text }),
    createDocumentFragment: element,
    createTreeWalker() {
      return { nextNode: () => null };
    }
  }
};
context.window = context;
context.globalThis = context;
context.location = { protocol: "http:", search: "", hash: "", href: "http://localhost/" };
context.history = { pushState() {}, replaceState() {} };
context.requestAnimationFrame = () => {};
context.addEventListener = () => {};
context.removeEventListener = () => {};

vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(rootDir, "public", "assets", "paperlens-data.js"), "utf8"), context, {
  filename: "paperlens-data.js"
});

assert.ok(context.PaperLensData, "paperlens-data.js should define globalThis.PaperLensData");
assert.ok(Array.isArray(context.PaperLensData.topicBank), "PaperLensData should include topicBank");

vm.runInContext(fs.readFileSync(path.join(rootDir, "public", "assets", "9618.js"), "utf8"), context);
vm.runInContext(fs.readFileSync(path.join(rootDir, "public", "app.js"), "utf8"), context, {
  filename: "app.js"
});

assert.ok(context.PaperLensData, "app.js should run after PaperLensData is defined");


async function verifyLazyQuestionSections() {
  assert.equal(requests.some((url) => url.includes("/assets/question-index.json")), false,
    "startup should skip the frozen browser index");
  assert.equal(requests.includes(sectionEndpoint), false, "startup should skip section links");
  await vm.runInContext("practiceAccountReady", context);
  assert.equal(requests.filter(url => url === "/api/auth/bootstrap").length, 1);
  assert.equal(requests.includes("/api/auth/session"), false, "guest initialization avoids protected session checks");
  assert.equal(requests.includes("/api/question-finder/unlocked"), false, "never read history as a visitor");

  const renderSectionQuestionResults = vm.runInContext("renderSectionQuestionResults", context);
  const sectionBank = (key) => {
    const results = element();
    const bank = {
      dataset: { sectionQuestionIndex: key, sectionTitle: "Trace tables" },
      querySelector: selector => selector === "[data-section-question-results]" ? results : null,
    };
    return { bank, results };
  };

  const { bank, results } = sectionBank(sectionKey);
  const other = sectionBank("caie-igcse-0478:paper1:3.1");
  await Promise.all([renderSectionQuestionResults(bank), renderSectionQuestionResults(other.bank)]);
  assert.equal(requests.filter((url) => url === sectionEndpoint).length, 1,
    "two open sections share one lazy request");
  assert.match(results.innerHTML, /data-section-question-scope="0478-M24-QP-22-Q8-A-I"/);
  assert.match(results.innerHTML, /data-question-practice-id="0478-M24-QP-22-Q8-A-I"/);
  assert.match(results.innerHTML, /<strong>Q8\(a\)\(i\)<\/strong>/);
  assert.match(results.innerHTML, /0478\/22\/F\/M\/24 · 1 mark/);
  assert.doesNotMatch(results.innerHTML, /Question paper p\.|Mark scheme p\./);
  assert.match(results.innerHTML, /0478_m24_qp_22\.pdf#page=5">Question paper/);
  assert.match(results.innerHTML, /0478_m24_ms_22\.pdf#page=7">Mark scheme/);
  assert.match(results.innerHTML, /section-practice-preview">Trace the &lt;algorithm&gt;\./);
  assert.equal((results.innerHTML.match(/section-practice-preview">Trace tables</g) || []).length, 2);
  const cardCount = list => Array.from(list.innerHTML.matchAll(/data-section-question-scope=/g)).length;
  const clickAction = (attribute, list) => {
    const button = {
      hasAttribute: name => name === attribute,
      closest: selector => selector === "[data-section-question-index]" ? bank : list,
    };
    vm.runInContext("handleSectionQuestionClick", context)({ target: { closest: () => button } });
  };
  assert.equal(cardCount(results), 3, "only the first passive batch is in the DOM");
  assert.match(results.innerHTML, /data-section-question-more/);
  clickAction("data-section-question-more", results);
  assert.equal(cardCount(results), 6);
  clickAction("data-section-question-more", results);
  assert.equal(cardCount(results), 7);
  assert.doesNotMatch(results.innerHTML, /data-section-question-more/);

  const restored = sectionBank(sectionKey);
  await renderSectionQuestionResults(restored.bank);
  vm.runInContext("revealSectionPracticeQuestion", context)(restored.results, sectionMatches[4].scopeId);
  assert.equal(cardCount(restored.results), 6, "a card from a later batch is visible when restored");
  assert.ok(restored.results.innerHTML.includes(sectionMatches[4].scopeId));

  assert.equal(requests.includes("/api/question-search"), false, "display, expansion and restoration do not search");
  assert.match(other.results.innerHTML, /No mapped questions for this section yet/);
  assert.match(other.results.innerHTML, /href="#question-finder"/);
  await renderSectionQuestionResults(bank);
  assert.equal(requests.filter((url) => url === sectionEndpoint).length, 1);

  vm.runInContext("sectionQuestionIndexRequest = undefined", context);
  sectionResponse = { ok: false, status: 502 };
  const unavailable = sectionBank(sectionKey);
  await renderSectionQuestionResults(unavailable.bank);
  assert.match(unavailable.results.innerHTML, /data-section-question-retry/);
  sectionResponse = { ok: true, json: async () => ({ schemaVersion: 1, available: false, sections: {} }) };
  await renderSectionQuestionResults(unavailable.bank);
  assert.match(unavailable.results.innerHTML, /Section links are unavailable/);
}

async function verifyFinderReturn() {
  const read = vm.runInContext("readFinderReturn", context);
  const title = vm.runInContext("questionCardTitle", context);
  assert.equal(title({ id: "9618-S22-QP-41-Q3", matchedReference: "3(b)" }), "Q3(b)");
  const intent = {
    version: 1, returnTo: "/index.html#question-finder", createdAt: Date.now(), query: "circular queue",
    syllabusIds: ["caie-as-a-level-9618"], paper: "4",
    questionId: "9618-S22-QP-41-Q3", scopeId: "9618-S22-QP-41-Q3-B", cardTop: 200,
  };
  const supply = overrides => sessionValues.set(returnKey, JSON.stringify({ ...intent, ...overrides }));
  supply({});
  assert.equal(read().scopeId, intent.scopeId);
  assert.equal(sessionValues.has(returnKey), false, "read only once");
  assert.equal(read(), null);
  supply({ createdAt: Date.now() - 11 * 60 * 1000 });
  assert.equal(read().expired, true);
  supply({ returnTo: "https://external.example/" });
  assert.equal(read(), null);
  supply({ scopeId: "9618-S22-QP-41-Q30-B" });
  assert.equal(read(), null, "a different question's scope must be rejected");
  supply({});
  await vm.runInContext("syncAuthStateFromServer()", context);
  assert.equal(read(), null, "returning to the site while still a guest abandons the auth continuation");
}

async function verifyRevisionNotes() {
  assert.equal(requests.includes(noteAsset), false, "notes load on first use");
  const populate = vm.runInContext("populateRevisionNotes", context);
  const expected = vm.runInContext("[...syllabusChecklistIndex.sections]", context);
  assert.equal(expected.length, 74);
  assert.equal(vm.runInContext("syllabusChecklistIndex.allItems.size", context), 383);
  // Every original item, including assembly formerly numbered 3.2, keeps its
  // exact progress identity across the syllabus change.
  const all = new Set(vm.runInContext("[...syllabusChecklistIndex.allItems]", context));
  let preserved = 0;
  for (const [id, syllabus] of Object.entries(context.PaperLensData.syllabusChecklists)) {
    for (const [paper, chapters] of Object.entries(syllabus.papers)) {
      for (const section of chapters.flatMap(chapter => chapter.sections)) {
        for (const item of section.items) {
          const stable = JSON.stringify([id + ":" + paper + ":" + section.code, item.normalize("NFC").replace(/\s+/g, " ").trim()]);
          assert.ok(all.has(stable), stable);
          preserved++;
        }
      }
    }
  }
  assert.equal(preserved, 366);
  assert.deepEqual(Object.keys(notes.sections).sort(), Array.from(expected).sort());
  assert.deepEqual(Object.values(notes.sections).reduce((counts, note) => {
    counts[note.coverage]++;
    return counts;
  }, { PERSONAL: 0, REFERENCE: 0, PENDING: 0 }), { PERSONAL: 7, REFERENCE: 67, PENDING: 0 });

  function panel(key) {
    const content = element();
    return { content, node: { dataset: { notesSection: key, notesTopic: "Topic" }, querySelector: () => content } };
  }
  const first = panel("caie-igcse-0478:paper1:1.2");
  const web = panel("caie-igcse-0478:paper1:5.1");
  const programming = panel("caie-igcse-0478:paper2:8.1");
  const personal = panel("caie-as-a-level-9618:paper1:9618-4.3");
  const multimedia = panel("caie-as-a-level-9618:paper1:9618-1.2");
  const thinking = panel("caie-as-a-level-9618:paper2:9618-9.1");
  const types = panel("caie-as-a-level-9618:paper3:9618-13.1");
  const translation = panel("caie-as-a-level-9618:paper3:9618-16.2");
  const algorithms = panel("caie-as-a-level-9618:paper4:9618-19.1");
  await Promise.all([first, web, programming, personal, multimedia, thinking, types, translation, algorithms].map(({ node }) => populate(node)));
  assert.equal(requests.filter(url => url === noteAsset).length, 1);
  assert.match(first.content.innerHTML, /class="note-blocks"/);
  assert.match(first.content.innerHTML, /Sample rate[\s\S]*Sample resolution[\s\S]*32 000 bytes/);
  assert.doesNotMatch(first.content.innerHTML, /Mark-scheme keywords|notes-key-points|note-formula/);
  assert.match(web.content.innerHTML, /class="note-blocks"/);
  assert.match(web.content.innerHTML, /<mark>IP address<\/mark>/);
  assert.match(web.content.innerHTML, /Session cookie[\s\S]*Persistent cookie/);
  assert.doesNotMatch(web.content.innerHTML, /notes-key-points|Mark-scheme keywords|note-sources|data-notes-finder/);
  assert.match(programming.content.innerHTML, /class="note-blocks"/);
  assert.match(programming.content.innerHTML, /<mark>returns a value<\/mark>/);
  assert.match(programming.content.innerHTML, /IF Score &gt;= PassMark THEN\n +Count ← Count \+ 1/);
  assert.doesNotMatch(programming.content.innerHTML, /notes-key-points|Mark-scheme keywords|note-sources|data-notes-finder/);
  assert.equal(vm.runInContext("notesStatus.PERSONAL", context), "Based on personal exam notes");
  assert.match(personal.content.innerHTML, /Cambridge syllabus · 4\.3 Bit manipulation/);
  assert.match(personal.content.innerHTML, /class="note-blocks"[\s\S]*<mark>sign bit<\/mark>/);
  assert.match(personal.content.innerHTML, /AND\s+00001111 → 00000101\nOR\s+00001000 → 00001101/);
  assert.doesNotMatch(personal.content.innerHTML, /notes-key-points|Mark-scheme keywords|note-sources|data-notes-finder/);
  assert.equal(vm.runInContext("notesStatus.REFERENCE", context), "Based on course references");
  assert.match(multimedia.content.innerHTML, /class="note-blocks"[\s\S]*<mark>pixel<\/mark>[\s\S]*120,000 bytes/);
  assert.match(multimedia.content.innerHTML, /<mark>samples per second<\/mark>[\s\S]*64,000 bytes/);
  assert.doesNotMatch(multimedia.content.innerHTML, /notes-key-points|Mark-scheme keywords|note-formula/);
  assert.match(thinking.content.innerHTML, /class="note-blocks"[\s\S]*<mark>Abstraction<\/mark>/);
  assert.match(thinking.content.innerHTML, /<mark>Decomposition<\/mark>/);
  assert.doesNotMatch(thinking.content.innerHTML, /notes-key-points|Mark-scheme keywords|note-formula/);
  assert.match(types.content.innerHTML, /class="note-blocks"[\s\S]*TYPE OrderState[\s\S]*P\^ ← 12/);
  assert.match(types.content.innerHTML, /<mark>dereference<\/mark>/);
  assert.doesNotMatch(types.content.innerHTML, /notes-key-points|Mark-scheme keywords|note-formula/);
  assert.match(translation.content.innerHTML, /class="note-blocks"[\s\S]*<mark>symbol table<\/mark>/);
  assert.match(translation.content.innerHTML, /&lt;bits&gt; ::= &lt;bit&gt; \| &lt;bit&gt;&lt;bits&gt;/);
  assert.doesNotMatch(translation.content.innerHTML, /notes-key-points|Mark-scheme keywords|note-formula/);
  assert.match(first.content.innerHTML, /<mark>character set<\/mark>/);
  for (const { content } of [first, translation]) {
    assert.match(content.innerHTML, /Common mistakes/);
    assert.doesNotMatch(content.innerHTML, /note-sources|data-notes-finder/);
  }
  // The lesson must remain usable when its optional practice card fails to load.
  assert.match(algorithms.content.innerHTML, /19\.1 Implementing algorithms[\s\S]*class="note-blocks"/);
  assert.match(algorithms.content.innerHTML, /<pre[^>]*><code>def insertion_sort/);
  assert.match(algorithms.content.innerHTML, /Circular queue/);
  assert.doesNotMatch(algorithms.content.innerHTML, /notes are pending|class="note-exam"|note-sources|data-notes-finder/i);
  // A later successful request is shared across all 30 paper-specific cards.
  practiceNotes = require("../public/assets/section-practice-notes-v1.json");
  const start = requests.length;
  for (const [key, card] of Object.entries(practiceNotes.sections)) {
    const [destination, record] = Object.entries(notes.sections).find(([, value]) => value.practiceKeys?.includes(key));
    const example = panel(destination);
    await populate(example.node);
    assert.doesNotMatch(example.content.innerHTML, /notes are pending/i);
    assert.ok(example.content.innerHTML.includes(record.official), destination);
    const bodyIndex = example.content.innerHTML.indexOf('class="note-blocks"');
    assert.ok(bodyIndex >= 0 && bodyIndex < example.content.innerHTML.indexOf('class="note-exam"'));
    assert.match(example.content.innerHTML, /Mark-scheme keywords/);
    assert.ok(example.content.innerHTML.includes(`data-question-practice-id="${card.scopeId}"`), key);
  }
  assert.deepEqual(requests.slice(start), [practiceAsset], "Passive study must not trigger searches or grading");
  const sectionMarkup = vm.runInContext(`chapterSectionList(
    syllabusPapers(defaultSyllabusId).paper1[0], defaultSyllabusId, "paper1", false
  )`, context);
  assert.match(sectionMarkup, /<details class="section-notes"[\s\S]*?<h4>Practice questions<\/h4>[\s\S]*?<\/details>\s*<section class="section-checklist-block"/);
  assert.match(sectionMarkup, /id="section-1-1" open>/);
  assert.equal((sectionMarkup.match(/class="syllabus-section"[^>]+ open>/g) || []).length, 1);
  const locked = flag => vm.runInContext(`chapterSectionList(
    syllabusPapers(defaultSyllabusId).paper1[1], defaultSyllabusId, "paper1", ${flag}
  )`, context);
  assert.doesNotMatch(locked(true), /class="syllabus-section"[^>]+ open>/);
  assert.match(locked(false), /id="section-2-1">/);
  assert.doesNotMatch(locked(false), /class="syllabus-section"[^>]+ open>/);
  assert.doesNotMatch(sectionMarkup, /<mark>|section-finder|data-section-search-results|revision-signals/);
  assert.match(notes.sections["caie-as-a-level-9618:paper1:9618-3.1"].official, /^3\.1 /);
  assert.match(notes.sections["caie-as-a-level-9618:paper1:9618-4.2"].official, /^4\.2 /);
  const logic = panel("caie-as-a-level-9618:paper1:9618-3.2");
  await populate(logic.node);
  assert.match(logic.content.innerHTML, /3\.2 Logic gates/);
  assert.match(logic.content.innerHTML, /XOR/);
  assert.equal(vm.runInContext('markNoteKeywords("I/O and Unicode <example>", ["I/O"])', context),
    "<strong>I/O</strong> and Unicode &lt;example&gt;");
  assert.equal(vm.runInContext('syllabusPointMarkup("Binary representation: Explain <conversion>")', context),
    "<strong>Binary representation:</strong> Explain &lt;conversion&gt;");
  vm.runInContext("revisionNotesRequest = undefined", context);
  notesResponse = { ...notes, sections: { ...notes.sections, "caie-as-a-level-9618:paper1:9618-3.2": undefined } };
  const retry = panel("caie-as-a-level-9618:paper1:9618-3.2");
  await populate(retry.node);
  assert.match(retry.content.innerHTML, /Try again/);
  notesResponse = notes;
  await populate(retry.node);
  assert.match(retry.content.innerHTML, /3\.2 Logic gates/);
  assert.equal(requests.filter(url => url === noteAsset).length, 3);
}

async function verifyStudyWorkspaceLoads() {
  const run = script => vm.runInContext(script, context);
  const find = { ...element(), dataset: { workspaceView: "find" } };
  const study = { ...element(), dataset: { workspaceView: "study" }, hidden: true };
  const otherStudy = { ...element(), dataset: { workspaceView: "study" }, hidden: true };
  for (const view of [find, study, otherStudy]) view.closest = () => view;
  const lookup = (view, locked = false, open = true) => {
    const content = element();
    const notes = {
      ...element(), dataset: { notesSection: sectionKey }, querySelector: () => content,
      open: true, matches: selector => selector === "details[data-notes-section]",
    };
    const results = element();
    const bank = {
      dataset: { sectionQuestionIndex: sectionKey, sectionTitle: "Trace tables" },
      querySelector: () => results,
    };
    const section = {
      ...element(), open, matches: selector => selector === "details.syllabus-section",
      closest: selector => selector === '[data-workspace-view="study"]' ? view : locked ? {} : null,
      querySelector: selector => selector === "[data-notes-section]" ? notes : bank,
    };
    notes.closest = selector => selector === ".syllabus-section" ? section : section.closest(selector);
    return { section, notes, content, results };
  };
  const visible = lookup(study);
  const locked = lookup(study, true);
  const closed = lookup(study, false, false);
  const other = lookup(otherStudy);
  study.querySelectorAll = () => [visible.section, locked.section];
  const querySelectorAll = context.document.querySelectorAll;
  context.document.querySelectorAll = selector =>
    selector === "[data-workspace-view]" ? [find, study, otherStudy] : [];
  try {
    run("revisionNotesRequest = undefined; sectionQuestionIndexRequest = undefined");
    const before = requests.length;
    const show = run("showWorkspace");
    const toggleSection = run("handleSectionQuestionToggle");
    const toggleNotes = run("handleRevisionNotesToggle");
    show(find);
    toggleSection({ target: visible.section });
    toggleNotes({ target: visible.notes });
    assert.equal(requests.length, before, "open details in hidden study views cannot load data");

    show(study);
    toggleSection({ target: other.section });
    toggleNotes({ target: other.notes });
    toggleNotes({ target: locked.notes });
    toggleNotes({ target: closed.notes });
    await Promise.all([run("revisionNotesRequest"), run("sectionQuestionIndexRequest")]);
    assert.deepEqual(requests.slice(before), [noteAsset, sectionEndpoint]);
    assert.equal(visible.notes.dataset.notesState, "ready");
    assert.ok(visible.results.innerHTML);
    for (const inactive of [other, locked, closed]) {
      assert.equal(inactive.notes.dataset.notesState, undefined);
      assert.equal(inactive.results.innerHTML, undefined);
    }
  } finally {
    context.document.querySelectorAll = querySelectorAll;
  }
}

async function verifyChecklistProgress() {
  const run = script => vm.runInContext(script, context);
  const id = run('syllabusChecklistIndex.groups.get("caie-igcse-0478:paper1:1.2")[0]');
  const second = run('syllabusChecklistIndex.groups.get("caie-igcse-0478:paper1:1.2")[1]');
  const stale = run('syllabusItemId("caie-igcse-0478:paper1:1.2", "Superseded syllabus statement")');
  localValues.set("paperlensChecklistProgress:v1:guest:" + stale, "1");
  localValues.set("paperlensChecklistProgress:v1:guest:" + id, "1");
  run("loadedChecklistOwner = undefined; confirmedChecklistOwner = 'guest'");
  assert.equal(run("syllabusProgressItems().size"), 1);
  assert.equal(run('syllabusProgressCount("caie-igcse-0478:paper1:1.2").done'), 1);
  assert.equal(run('syllabusProgressCount("caie-igcse-0478:paper1").done'), 1);
  run("confirmedChecklistOwner = 'user:student-a'");
  assert.equal(run("syllabusProgressItems().size"), 0);
  localValues.set("paperlensChecklistProgress:v1:user:student-a:" + second, "1");
  context.tick = { checked: true, dataset: { syllabusItem: id }, matches: () => true, closest: () => null };
  run("handleSyllabusChecklistChange({ target: tick })");
  assert.equal(localValues.get("paperlensChecklistProgress:v1:user:student-a:" + id), "1");
  assert.equal(localValues.get("paperlensChecklistProgress:v1:user:student-a:" + second), "1",
    "another tab's item remains saved");
  run("confirmedChecklistOwner = 'user:student-b'");
  assert.equal(run("syllabusProgressItems().size"), 0);
  run("confirmedChecklistOwner = 'guest'");
  assert.equal(run("syllabusProgressItems().size"), 1);
  assert.notEqual(
    run('syllabusItemId("caie-as-a-level-9618:paper3:9618-19.1", "Shared wording")'),
    run('syllabusItemId("caie-as-a-level-9618:paper4:9618-19.1", "Shared wording")')
  );

  const keys = ["caie-igcse-0478:paper1:1.2", "caie-igcse-0478:paper1:chapter-1", "caie-igcse-0478:paper1"];
  const units = ["Section", "Chapter", "Paper"];
  const progressNodes = keys.map((key, index) => {
    const complete = { hidden: true };
    const count = {};
    const progress = {};
    const classes = new Set();
    return {
      key, unit: units[index], complete, count, progress, classes, dataset: { studyProgress: key },
      querySelector: selector => ({
        progress, "[data-checklist-count]": count, "[data-checklist-completion]": complete,
      })[selector],
      classList: { toggle: (name, active) => active ? classes.add(name) : classes.delete(name) },
    };
  });
  const showProgress = run("syllabusProgressMarkup");
  const paperItems = run("syllabusChecklistIndex.groups").get(keys.at(-1));
  const checked = run("syllabusProgressItems()");
  paperItems.forEach(item => checked.add(item));
  const querySelectorAll = context.document.querySelectorAll;
  context.document.querySelectorAll = selector => selector === "[data-study-progress]"
    ? [...progressNodes, { ...element(), dataset: { studyProgress: "missing" } }] : [];
  try {
    run("fillSyllabusProgress()");
    for (const { key, unit, complete, count, progress, classes } of progressNodes) {
      assert.match(showProgress(key, unit), new RegExp("is-complete[\\s\\S]+Congratulations![\\s\\S]+" + unit + " checklist complete"));
      assert.equal(complete.hidden, false);
      assert.ok(classes.has("is-complete"));
      assert.equal(progress.value, run("syllabusChecklistIndex.groups").get(key).length);
      assert.equal(count.textContent, `${progress.value} / ${progress.value} checked`);
    }

    context.tick.checked = false;
    run("handleSyllabusChecklistChange({ target: tick })");
    for (const { key, unit, complete, classes } of progressNodes) {
      assert.doesNotMatch(showProgress(key, unit), /is-complete/);
      assert.equal(complete.hidden, true);
      assert.equal(classes.has("is-complete"), false);
    }
  } finally {
    context.document.querySelectorAll = querySelectorAll;
  }

  bootstrapFails = true;
  await run("syncAuthStateFromServer()");
  assert.equal(run("confirmedChecklistOwner"), null);
  context.tick.dataset.syllabusItem = second;
  context.tick.checked = true;
  run("handleSyllabusChecklistChange({ target: tick })");
  assert.equal(localValues.has("paperlensChecklistProgress:v1:guest:" + second), false,
    "a temporary account verification failure cannot write to guest progress");
}

verifyLazyQuestionSections().then(verifyFinderReturn).then(verifyRevisionNotes)
  .then(verifyStudyWorkspaceLoads).then(verifyChecklistProgress).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

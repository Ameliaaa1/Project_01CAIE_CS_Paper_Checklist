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
const requests = [];
const sessionValues = new Map();
const returnKey = "paperlensFinderReturnV1";
const noteAsset = "/assets/phase-d-notes-v1.json";
const notes = require("../public/assets/phase-d-notes-v1.json");
let notesResponse = notes;
let bootstrapFails = false;
const localValues = new Map();
let sectionResponse = { ok: true, json: async () => ({
  schemaVersion: 1,
  sections: { [sectionKey]: [{ questionId: "0478-M24-QP-22-Q8", scopeId: "0478-M24-QP-22-Q8" }] },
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
    if (url === noteAsset) return { ok: true, json: async () => notesResponse };
    if (url === "/api/auth/bootstrap") {
      if (bootstrapFails) return { ok: false, status: 503 };
      return { ok: true, json: async () => ({
        user: null,
        access: { loggedIn: false, purchased: false, remaining: 0, canSearch: false },
      }) };
    }
    return url === "/api/question-sections" ? sectionResponse : { ok: false, json: async () => ({}) };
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

vm.runInContext(fs.readFileSync(path.join(rootDir, "public", "app.js"), "utf8"), context, {
  filename: "app.js"
});

assert.ok(context.PaperLensData, "app.js should run after PaperLensData is defined");


async function verifyLazyQuestionSections() {
  assert.equal(requests.some((url) => url.includes("/assets/question-index.json")), false,
    "startup should skip the frozen browser index");
  assert.equal(requests.includes("/api/question-sections"), false, "startup should skip section links");
  await vm.runInContext("practiceAccountReady", context);
  assert.equal(requests.filter(url => url === "/api/auth/bootstrap").length, 1);
  assert.equal(requests.includes("/api/auth/session"), false, "guest initialization avoids protected session checks");
  assert.equal(requests.includes("/api/question-finder/unlocked"), false, "never read history as a visitor");

  const renderSectionQuestionResults = vm.runInContext("renderSectionQuestionResults", context);
  const sectionBank = (key) => {
    const results = element();
    const bank = { dataset: { sectionQuestionIndex: key }, querySelector: () => results };
    return { bank, results };
  };

  const { bank, results } = sectionBank(sectionKey);
  const other = sectionBank("caie-igcse-0478:paper1:3.1");
  await Promise.all([renderSectionQuestionResults(bank), renderSectionQuestionResults(other.bank)]);
  assert.equal(requests.filter((url) => url === "/api/question-sections").length, 1,
    "two open sections share one lazy request");
  assert.match(results.innerHTML, /data-section-question-scope="0478-M24-QP-22-Q8"/);
  assert.match(other.results.innerHTML, /No mapped questions for this section yet/);
  assert.match(other.results.innerHTML, /href="#question-finder"/);
  await renderSectionQuestionResults(bank);
  assert.equal(requests.filter((url) => url === "/api/question-sections").length, 1);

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
  assert.equal(expected.length, 75);
  assert.equal(vm.runInContext("syllabusChecklistIndex.allItems.size", context), 366);
  assert.deepEqual(Object.keys(notes.sections).sort(), Array.from(expected).sort());
  assert.deepEqual(Object.values(notes.sections).reduce((counts, note) => {
    counts[note.coverage]++;
    return counts;
  }, { PERSONAL: 0, REFERENCE: 0, PENDING: 0 }), { PERSONAL: 10, REFERENCE: 35, PENDING: 30 });

  function panel(key) {
    const content = element();
    return { content, node: { dataset: { notesSection: key, notesTopic: "Topic" }, querySelector: () => content } };
  }
  const first = panel("caie-igcse-0478:paper1:1.2");
  const pending = panel("caie-as-a-level-9618:paper4:9618-19.1");
  await Promise.all([populate(first.node), populate(pending.node)]);
  assert.equal(requests.filter(url => url === noteAsset).length, 1);
  assert.match(first.content.innerHTML, /<mark>/);
  assert.match(first.content.innerHTML, /Mark-scheme keywords/);
  assert.match(first.content.innerHTML, /note-formula/);
  assert.match(first.content.innerHTML, /Common mistakes/);
  assert.match(pending.content.innerHTML, /Section notes are pending.*syntax only/);
  assert.doesNotMatch(pending.content.innerHTML, /<table|notes-key-points/);
  assert.match(notes.sections["caie-as-a-level-9618:paper1:9618-3.3"].official, /^3\.1 /);
  assert.match(notes.sections["caie-as-a-level-9618:paper1:9618-3.2"].official, /^4\.2 /);
  const logic = panel("caie-as-a-level-9618:paper1:official-as-3.2");
  await populate(logic.node);
  assert.match(logic.content.innerHTML, /3\.2 Logic gates/);
  assert.match(logic.content.innerHTML, /XOR/);
  assert.equal(vm.runInContext('markNoteKeywords("I/O and Unicode <example>", ["I/O"])', context),
    "<mark>I/O</mark> and Unicode &lt;example&gt;");
  vm.runInContext("revisionNotesRequest = undefined", context);
  notesResponse = { ...notes, supplements: undefined };
  const retry = panel("caie-as-a-level-9618:paper1:official-as-3.2");
  await populate(retry.node);
  assert.match(retry.content.innerHTML, /Try again/);
  notesResponse = notes;
  await populate(retry.node);
  assert.match(retry.content.innerHTML, /3\.2 Logic gates/);
  assert.equal(requests.filter(url => url === noteAsset).length, 3);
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

  bootstrapFails = true;
  await run("syncAuthStateFromServer()");
  assert.equal(run("confirmedChecklistOwner"), null);
  context.tick.dataset.syllabusItem = second;
  context.tick.checked = true;
  run("handleSyllabusChecklistChange({ target: tick })");
  assert.equal(localValues.has("paperlensChecklistProgress:v1:guest:" + second), false,
    "a temporary account verification failure cannot write to guest progress");
}

verifyLazyQuestionSections().then(verifyFinderReturn).then(verifyRevisionNotes).then(verifyChecklistProgress).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

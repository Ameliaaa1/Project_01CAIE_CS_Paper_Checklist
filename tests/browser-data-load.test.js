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
    getItem() {
      return null;
    },
    setItem() {},
    removeItem() {}
  },
  fetch: async (url) => {
    requests.push(url);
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

verifyLazyQuestionSections().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

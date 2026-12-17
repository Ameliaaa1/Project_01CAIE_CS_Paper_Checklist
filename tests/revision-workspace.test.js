"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

const topic = "caie-igcse-0478:paper1:1.3";
const first = "0478-S19-QP-11-Q5", other = "0478-S19-QP-12-Q5";
const next = "0478-M19-QP-12-Q4-C";
const part = (scope = first, gradingStatus = "BOUND", primarySectionKey = topic, variantKey = "parallel") => ({
  id: scope.match(/^.+-Q\d+/)[0], assessmentScopes: [{
    questionId: scope, primarySectionKey, variantKey, gradingStatus, sectionKeys: [topic, "secondary"],
    markScheme: { entries: [{ id: "MS:1", sourcePages: [3, 3] }] }
  }]
});
function storage() {
  const values = new Map();
  return { key: i => [...values.keys()][i], get length() { return values.size; },
    setItem: (k, v) => values.set(k, v), getItem: k => values.get(k) ?? null,
    removeItem: k => values.delete(k), values };
}
function setup() {
  const env = { localStorage: storage(), sessionStorage: storage() };
  vm.runInNewContext(fs.readFileSync(require.resolve("../public/revision.js"), "utf8"), env);
  const sections = { [topic]: [
    { primary: false, scopeId: "0478-S21-QP-11-Q2" },
    { primary: true, scopeId: "0478-S23-QP-22-Q5", assessmentStatus: "WITHDRAWN_BY_SCHEME" },
    { primary: true, scopeId: other, variantKey: "parallel" },
    { primary: true, scopeId: next }
  ] };
  let clock = 1700000000000;
  const state = { owner: "alice", calls: 0, bank: async () => { state.calls++; return sections; } };
  const sidebar = {}, panel = { querySelector: () => sidebar };
  const { create, topicStats } = env.PaperLensRevision;
  const app = create({
    owner: () => state.owner, now: () => ++clock,
    bank: () => state.bank(),
    escape: text => String(text).replaceAll("<", "&lt;"),
    sectionFor: key => key === topic && { anchor: "section-1-3", title: "Compression", course: "0478" }
  });
  return { app, env, panel, sidebar, state, stats: () => topicStats(app.history()) };
}

test("retry starts with hidden prior answer, first and latest scores, source, conversion and separate local lifetimes", async () => {
  const { app, env, panel, sidebar, stats, state } = setup();
  await app.render(panel);
  assert.match(panel.innerHTML, /Start with a topic/);
  assert.equal(state.calls, 0);
  app.draft(part(), first, true);
  await app.render(panel);
  assert.match(panel.innerHTML, /Continue practising/);
  app.start(first, "resume");
  app.record(part(), first, { score: 1, maxScore: 5 }, {
    answer: "original private answer", grading: { missedPoints: ["<img onerror>"] }
  });
  assert.equal(app.hasDraft(first), false);
  assert.doesNotMatch([...env.localStorage.values.values()].join(" "), /original private answer/);
  assert.equal(app.history()[0][0].from, "resume");
  await app.render(panel);
  assert.match(panel.innerHTML, /&lt;img onerror>/);
  assert.doesNotMatch(panel.innerHTML, /<img onerror>/);
  assert.equal(app.history()[0][0].sources[0], "MS:1");
  assert.match(panel.innerHTML, /Mark scheme p\. 3</);
  assert.doesNotMatch(panel.innerHTML, /MS:1/);
  assert.match(panel.innerHTML, /Not enough evidence/);
  assert.match(sidebar.innerHTML, /data-review-notes/);
  assert.match(sidebar.innerHTML, new RegExp(next));
  assert.doesNotMatch(sidebar.innerHTML, /S23-QP-22|S21-QP-11|S19-QP-12/);
  assert.equal(app.previous(first), "");
  app.start(first, "retry");
  assert.match(app.previous(first), /original private answer/);
  assert.doesNotMatch(app.previous(first), /<details[^>]* open/);
  app.record(part(), first, { score: 5, maxScore: 5 });
  const [result] = stats();
  assert.equal(result.count, 1);
  assert.equal(result.score, 1);
  assert.equal(result.gained, 4);
  assert.equal(result.retry, 0);
  assert.equal(app.history()[0][0].from, "retry");
  await app.render(panel);
  assert.match(panel.innerHTML, /1\/5 → 5\/5/);
  assert.match(panel.innerHTML, /today · 2/);
  assert.doesNotMatch(panel.innerHTML, /class="rev-task"/);
});

test("distinct first tries exclude help, answer views, visual self-review and parallel repeats", async () => {
  const { app, panel, stats } = setup();
  app.record(part(), first, { score: 0, maxScore: 3 }, { mode: "local_objective" });
  app.record(part(other), other, { score: 3, maxScore: 3 });
  for (const [kind, suffix] of [["hint","A"], ["seen","B"]]) {
    const scope = first + "-" + suffix;
    app.help(scope, kind);
    app.record(part(scope, "BOUND", topic, suffix), scope, { score: 3, maxScore: 3 });
  }
  app.record(part(next, "VISUAL_MARK_SCHEME_REQUIRED", topic, "visual"), next, { self: "partial" });
  const [result] = stats();
  assert.equal(stats().length, 1);
  assert.equal(result.count, 4);
  assert.equal(result.independent, 1);
  assert.equal(result.score, 0);
  assert.equal(result.total, 3);
  assert.equal(result.visual, 1);
  assert.equal(result.assisted, 2);
  assert.equal(result.retry, 1);
  await app.render(panel);
  assert.match(panel.innerHTML, /Instant check/);
  assert.match(panel.innerHTML, /Self-review/);
  assert.match(panel.innerHTML, /Answer viewed/);
  assert.match(panel.innerHTML, /Hint used/);
  assert.equal((panel.innerHTML.match(/class="rev-task"/g) || []).length, 1);
});

test("no assessment, stale scope, withdrawal, visual auto-grade, corrupt data and unknown topics fail closed", async () => {
  const { app, env, stats, panel, state } = setup();
  const withheld = { ...part(), assessmentStatus: "WITHDRAWN_BY_SCHEME" };
  for (const q of [withheld, part(other), part(first, "MISSING")]) {
    app.record(q, first, { score: 3, maxScore: 3 });
    app.draft(q, first, true);
  }
  app.record(part(first, "VISUAL_MARK_SCHEME_REQUIRED"), first, { score: 3, maxScore: 3 });
  app.record(part(), first, { self: "correct" });
  app.record(part(), first, { score: 6, maxScore: 5 });
  assert.equal(app.history().length + app.drafts().length, 0);
  app.record(part(first, "BOUND", ""), first, { score: 1, maxScore: 2 });
  const key = [...env.localStorage.values.keys()].find(k => k.includes("score:"));
  env.localStorage.setItem(key + "junk", "{invalid");
  env.localStorage.setItem(key.replace(":v1:", ":v0:"), env.localStorage.getItem(key));
  await app.render(panel);
  assert.equal(app.history().length, 1);
  assert.equal(stats().length + state.calls, 0);
});

test("account and tab boundaries isolate private drafts, deletion and a delayed recommendation", async () => {
  const { app, env, panel, sidebar, state } = setup();
  app.record(part(), first, { score: 1, maxScore: 3 }, { answer: "my response" });
  app.draft(part(next), next, true);
  let release;
  state.bank = () => new Promise(resolve => { release = resolve; });
  const before = app.render(panel);
  state.owner = "bob";
  release({ [topic]: [{ primary: true, scopeId: next }] });
  await before;
  assert.equal(sidebar.innerHTML, undefined);
  assert.equal(app.history().length + app.drafts().length, 0);
  app.record(part(), first, { score: 3, maxScore: 3 });
  state.owner = null;
  await app.render(panel);
  assert.equal(panel.innerHTML, "");
  state.owner = "alice";
  app.clear(first);
  assert.equal(app.history().length, 0);
  assert.equal(app.drafts().length, 1);
  assert.doesNotMatch([...env.sessionStorage.values.values()].join(" "), /my response/);
  state.owner = "bob";
  assert.equal(app.history()[0][0].score, 3);
  app.clear("");
  assert.equal(app.history().length, 0);
  env.localStorage.setItem = () => { throw new Error("Quota"); };
  app.record(part(), first, { score: 3, maxScore: 3 });
  await app.render(panel);
  assert.match(panel.innerHTML, /could not be saved/);
});

test("topic marks appear only after three independent first tries", async () => {
  const { app, panel, sidebar } = setup();
  const add = (scope, variant) => app.record(part(scope, "BOUND", topic, variant), scope, { score: 2, maxScore: 3 });
  add(first, "parallel");
  add(other, "parallel");
  add(first, "parallel");
  add(next, "second");
  await app.render(panel);
  assert.match(sidebar.innerHTML, /Not enough evidence · 2\/3/);
  assert.doesNotMatch(sidebar.innerHTML, /4\/6 marks|67%/);
  add("0478-W21-QP-11-Q3", "third");
  await app.render(panel);
  assert.match(sidebar.innerHTML, /6\/9 marks \(67%\).*3 independent first tries/);
  assert.doesNotMatch(sidebar.innerHTML, /Not enough evidence/);
});

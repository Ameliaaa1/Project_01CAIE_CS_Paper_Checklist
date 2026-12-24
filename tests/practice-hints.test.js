"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { hintDigest, precomputedHint } = require("../src/server/practiceHints");
const { verifyPracticeHints, hintIssues } = require("../scripts/verify-practice-hints");
const { resolveEvidence, reviewQuestion } = require("../src/retrieval/groundedQuestionReview");

const evidence = {
  scopeId: "S-A", status: "BOUND", maxScore: 2,
  citations: [
    { id: "QP", text: "Describe cloud storage.", pages: [1] },
    { id: "MS:x", text: "One mark per point.\n• Data can be accessed from any location.", pages: [2] }
  ]
};
const entry = { line: 1, text: "Think about how your team could work while away from the main office." };
entry.sha256 = hintDigest(evidence, entry);
const asset = { version: 1, hints: { "S-A": entry } };

test("hints are lazy, versioned and bound to the exact scope, question, scheme and selected line", () => {
  const file = require.resolve("../src/server/practice-hints.v1.json");
  assert.equal(require.cache[file], undefined);
  const hint = precomputedHint(evidence, asset);
  assert.deepEqual(hint.citations, [{ id: "MS:x", quote: "• Data can be accessed from any location." }]);
  assert.equal(precomputedHint(evidence, { ...asset, version: 2 }), null);
  assert.equal(precomputedHint({ ...evidence, scopeId: "S-B" }, asset), null);
  for (const status of ["VISUAL_MARK_SCHEME_REQUIRED", "WITHDRAWN_BY_SCHEME"]) {
    assert.equal(precomputedHint({ ...evidence, status }, asset), null);
  }
  for (const source of evidence.citations) {
    const changed = structuredClone(evidence);
    changed.citations.find(row => row.id === source.id).text += "!";
    assert.equal(precomputedHint(changed, asset), null);
  }
  for (const delta of [{ text: "tampered" }, { line: 0 }, { line: 100 }]) {
    assert.equal(precomputedHint(evidence, { ...asset, hints: { "S-A": { ...entry, ...delta } } }), null);
  }
  assert.equal(require.cache[file], undefined);
});

test("offline screening rejects answer leakage, code, copied MS, filler and impersonal hints", () => {
  assert.deepEqual(hintIssues(entry.text, evidence), []);
  assert.deepEqual(hintIssues(entry.text, evidence, "Working space"), ["empty-working-area"]);
  assert.deepEqual(hintIssues(entry.text, evidence, "One mark for correct working"), []);
  for (const [text, issue] of [
    ["Your final answer in denary should be 252.", "numeric-result"],
    ["Write your result as SELECT SUM(Stock) FROM Products.", "non-prose-or-code"],
    ["You can use SELECT Name FROM Products WHERE Stock IS NULL.", "non-prose-or-code"],
    ["Your loop should be IF Valid THEN RETURN Value.", "non-prose-or-code"],
    ["Check your response. Data CAN be accessed from any location!", "copied-answer"],
    ["You should check the internal ID MS:sample and MP1.", "meta-or-filler"],
    ["Trace the expression as you go. How would you write it without using digits?", "meta-or-filler"],
    ["Consider your goal.", "length-or-voice"],
    ["Identify which values you need to compare before deciding whether the next record should be included in the result.", "length-or-voice"],
    ["Think about what might happen in a different location.", "length-or-voice"],
    ["Start your list. Add another point. Check it again.", "length-or-voice"]
  ]) assert.ok(hintIssues(text, evidence).includes(issue), text);
  const gate = { ...evidence, citations: [{ id: "MS:x", text: "• NAND" }] };
  assert.ok(hintIssues("You could draw a NAND gate to solve this.", gate).includes("copied-answer"));
});

test("the full hint bank preserves the signed pilot and contains short English hints for both courses", () => {
  const { version, hints } = require("../src/server/practice-hints.v1.json");
  assert.equal(version, 1);
  const ids = Object.keys(hints);
  assert.equal(ids.length, 4966);
  assert.equal(ids.filter(id => id.startsWith("0478-")).length, 2143);
  assert.equal(ids.filter(id => id.startsWith("9618-")).length, 2823);
  // The first 40 entries are the reviewed v1 pilot, kept verbatim.
  const pilot = Object.fromEntries(Object.entries(hints).slice(0, 40));
  assert.equal(createHash("sha256").update(JSON.stringify(pilot)).digest("hex"),
    "2556186c64aef0cc37219c40555d557bd20efed81765ba967e722fdb180a4f19");
  assert.equal(new Set(Object.values(pilot).map(item => item.text)).size, 40);
  for (const item of Object.values(hints)) {
    assert.deepEqual(hintIssues(item.text, { citations: [] }), []);
    assert.match(item.sha256, /^[0-9a-f]{64}$/);
  }
});

const directory = process.env.PAPERLENS_RAG_INDEX_DIR || path.resolve(__dirname, "../generated/production-rag-index");
const needsIndex = { skip: !process.env.PAPERLENS_RAG_INDEX_DIR && !fs.existsSync(directory) &&
  "Git-only checkout without controlled RAG" };
test("every assessed scope has exactly one hint verified against its own production evidence", needsIndex, async () => {
  const index = await require("../src/retrieval/productionRagIndex").loadProductionRagIndex({ directory });
  const bank = require("../src/server/practice-hints.v1.json");
  assert.equal(verifyPracticeHints(index, bank).count, 4966);
  for (const [leafId, item] of Object.entries(bank.hints)) {
    const { record } = index.getQuestion(leafId);
    const evidence = resolveEvidence(record, leafId, "grade");
    const hint = precomputedHint(evidence);
    const verified = await reviewQuestion(record, { task: "explain", leafId }, () => hint);
    assert.equal(verified.status, "VERIFIED_SOURCE_REFERENCES", leafId);
    assert.equal(verified.text, item.text);
    assert.equal(verified.citations[0].scopeId, leafId);
  }
});

test("grounding smoke keeps hints and steps free and calls the provider only for grading", needsIndex, async () => {
  const { runSmoke } = require("../scripts/verify-live-openai-grounding");
  const calls = [];
  const report = await runSmoke({ apiKey: "mock-only", providerFetch: async (_url, options) => {
    const payload = JSON.parse(options.body);
    const request = JSON.parse(payload.input[1].content);
    calls.push(request.mode || request.task);
    const source = request.citations.find(c => c.id.startsWith("MS:"));
    const citations = [{ id: source.id, quote: source.text.split("\n")[0] }];
    assert.equal(request.task, "grade");
    const result = { score: 0, awardedPoints: [], missedPoints: ["Review the method."] };
    return Response.json({ output_text: JSON.stringify({ ...result, citations }) });
  } });
  assert.equal(report.status, "PASS");
  assert.equal(report.transport, "MOCK");
  assert.equal(report.refusalProviderCalls, 0);
  assert.equal(report.providerCalls, 3);
  assert.deepEqual(calls, ["grade", "grade", "grade"]);
  for (const sample of report.cases) {
    const steps = sample.results.find(result => result.task === "explain");
    assert.equal(steps.explanationSource, "precomputed");
    assert.equal(steps.quotaConsumed, false);
  }
});

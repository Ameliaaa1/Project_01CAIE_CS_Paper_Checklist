"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const benchmark = require("./fixtures/grading-benchmark.json");
const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");
const {
  checkFixture, bind, inputs, templates, indexDecisions, adjudicate, compare, summarize
} = require("../scripts/evaluate-grading-benchmark");

test("candidate bank is balanced by paper across whole exam families and mark quality", () => {
  const distribution = checkFixture(benchmark);
  assert.equal(Object.values(distribution).reduce((total, group) => total + group.holdout, 0), 25);
  assert.equal(new Set(benchmark.cases.map(t => t.type)).size, 7);
  const bound = benchmark.cases.map(task => ({ task, evidence: { maxScore: task.maxScore, citations: [] } }));
  const development = inputs(bound, "development"), holdout = inputs(bound, "holdout");
  assert.equal(development.length, 125);
  assert.equal(holdout.length, 125);
  assert.equal(new Set([...development, ...holdout].map(s => s.sampleId)).size, 250);
  for (const row of [...development, ...holdout]) assert.deepEqual(Object.keys(row).sort(),
    ["citations", "maxScore", "questionId", "sampleId", "scopeId", "userAnswer"]);
  const copy = structuredClone(benchmark);
  copy.cases[0].samples[0].proposedScore = 0;
  assert.throws(() => checkFixture(copy));
  const leaked = structuredClone(benchmark);
  leaked.cases[0].scopeId = leaked.cases[1].scopeId.slice(0, 13) + "3-Q99-A";
  assert.throws(() => checkFixture(leaked), /variants/);
});

// Small, entirely synthetic stand-in for a local production package. The CLI
// separately checks all scopes against the immutable index and overlays.
function fixture() {
  const scopeId = "0478-S20-QP-12-Q1", sampleId = "sample";
  const qp = { paperId: "QP", fileHash: "a".repeat(64), pages: [2] };
  const ms = { paperId: "MS", fileHash: "b".repeat(64), pages: [8] };
  const entry = { id: "example", sourcePages: [8], marks: 2, answerText: ["First", "Second", "Third"] };
  const record = {
    sourceReferences: { questionPaper: qp, markScheme: ms },
    content: { subQuestionStructure: [{ questionId: scopeId, physicalPages: [2], prompt: "Give two", marks: 2,
      markScheme: { status: "MAPPED", entries: [entry] } }] }
  };
  const evidence = resolveEvidence(record, scopeId, "grade");
  const task = {
    scopeId, maxScore: 2, split: "development", type: "identification",
    evidenceSha256: createHash("sha256").update(JSON.stringify(evidence)).digest("hex"),
    question: { fileHash: qp.fileHash, pages: [2] }, scheme: { fileHash: ms.fileHash, pages: [8], id: "MS:example" },
    criteria: entry.answerText.map((quote, i) => ({ key: "P" + (i + 1), quote })),
    samples: [{ kind: "partial", answer: "First", points: ["P1"] }]
  };
  const item = { record, task, evidence };
  const row = { sampleId, scopeId, userAnswer: "First" };
  const result = {
    status: "VERIFIED_SOURCE_REFERENCES", scopeId, gradingMode: "ai_coach",
    grading: { score: 1, maxScore: 2, feedback: "One point." },
    citations: [{ id: "MS:example", quote: "First" }]
  };
  return { item, row, decision: { sampleId, scopeId, result, points: ["P1"] } };
}

test("source binding rejects wrong scope, fabricated excerpts, wrong source or local objective", () => {
  const { item } = fixture();
  const task = item.task;
  assert.deepEqual(bind(task, () => item), item);
  assert.throws(() => bind(task, () => ({ ...item, local: {} })), /local objective/);
  assert.throws(() => bind({ ...task, scopeId: "other" }, () => item));
  assert.throws(() => bind({ ...task, evidenceSha256: "0".repeat(64) }, () => item));
  assert.throws(() => bind({ ...task, criteria: [{ key: "P1", quote: " first " }] }, () => item), /Unverified/);
  assert.throws(() => bind({ ...task, scheme: { ...task.scheme, pages: [9] } }, () => item));
});

test("only complete, independent, versioned reviews can be scored and disagreements require arbitration", () => {
  const { item } = fixture();
  const header = { benchmarkSha256: "digest", split: "development" };
  const forms = templates([item], header.split, header.benchmarkSha256);
  const scopes = new Map([[item.task.scopeId, item]]);
  const sampleId = forms.inputs[0].sampleId;
  const mark = (reviewer, points) => ({
    ...header, reviewer, signedAt: "2026-12-01T00:00:00Z", decisions: [{ sampleId, points }]
  });
  const first = mark("Test A", ["P1"]), second = mark("Test B", ["P2"]);
  const decide = (...args) => adjudicate(scopes, header, forms.inputs, ...args);
  assert.throws(() => decide(first, forms["review-b"]), /Unsigned/);
  assert.throws(() => decide(first, mark(" test a ", [])), /Separate reviewers/);
  assert.throws(() => decide(first, { ...second, split: "holdout" }), /partition/);
  assert.throws(() => decide(first, { ...second, benchmarkSha256: "old" }), /digest/);
  assert.throws(() => decide(first, { ...second, decisions: [] }), /Incomplete/);
  assert.throws(() => indexDecisions({ ...first, decisions: [...first.decisions, ...first.decisions] }, header, [sampleId]), /Duplicate/);
  assert.throws(() => decide(first, mark("Test B", ["P4"])), /Unknown/);
  assert.throws(() => decide(first, mark("Test B", ["P1", "P1"])), /distinct/);
  assert.equal(decide(first, second).unresolved.decisions.length, 1);
  const arbitration = mark("Test C", ["P1"]);
  assert.throws(() => decide(first, second, arbitration), /rationale/);
  arbitration.decisions[0].rationale = "The answer contains only the first criterion.";
  assert.throws(() => decide(first, second, { ...arbitration, reviewer: first.reviewer }), /independent/);
  assert.throws(() => decide(first, second, arbitration, "test c"), /Independent point mapper/);
  assert.deepEqual(decide(first, second, arbitration).accepted.get(sampleId), ["P1"]);
  assert.equal(decide(first, mark("Test B", ["P1"])).adjudicated, 0);
});

test("recheck provider outputs, distinguish wrong points at equal score and keep refusals separate", async () => {
  const { item, row, decision } = fixture();
  const judge = (expected, overrides) => compare(item, row, expected, { ...decision, ...overrides });
  const wrong = await judge(["P2"]);
  const missed = await judge(["P1", "P2"]);
  const refusal = await judge([], { result: { status: "UNAVAILABLE" }, points: null });
  const invalid = await judge(["P1"], { result: { ...decision.result, citations: [{ id: "MS:example", quote: " First " }] } });
  assert.equal(invalid.refusal, "UNVERIFIED_CITATION");
  const summary = summarize([wrong, missed, refusal, invalid]);
  assert.deepEqual(summary.overall, {
    samples: 4, graded: 2, refused: 2, exactAgreement: 0.5, meanAbsoluteError: 0.5,
    extra: 1, negative: 3, falseAwardRate: 1 / 3, missed: 2, positive: 3, missedPointRate: 2 / 3, refusalRate: 0.5
  });
  assert.deepEqual(summary.byPaper["0478-P1"], summary.overall);
  assert.deepEqual(summary.bySyllabus["0478"], summary.byType.identification);
  assert.equal(summary.differences.length, 4);
  assert.equal(summarize([refusal]).overall.exactAgreement, null);
  await assert.rejects(judge([], { result: { status: "UNAVAILABLE", scopeId: "wrong" }, points: null }));
  await assert.rejects(judge([], { result: { status: "UNAVAILABLE", gradingMode: "local_objective" }, points: null }), /grading mode/);
  await assert.rejects(judge([], { result: null }), /missing prediction/);
  await assert.rejects(judge([], { result: { status: "UNAVAILABLE", score: 0 } }), /Refusal/);
  await assert.rejects(judge([], { points: [] }), /support/);
  await assert.rejects(judge([], { result: { ...decision.result, gradingMode: "local_objective" } }), /grading mode/);
  await assert.rejects(judge([], { result: { ...decision.result, citations: [{ id: "MS:example", quote: "First", pages: [9] }] } }), /metadata/);
  const capped = await judge(["P1", "P2", "P3"], {
    result: { ...decision.result, grading: { ...decision.result.grading, score: 2 } }, points: ["P1", "P2", "P3"]
  });
  assert.equal(capped.expected, 2);
  assert.equal(capped.actual, 2);
});

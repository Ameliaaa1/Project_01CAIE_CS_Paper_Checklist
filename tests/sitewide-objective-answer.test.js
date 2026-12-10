"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { objectivePolicy, gradeObjectiveAnswer } = require("../src/retrieval/objectiveAnswerGrader");
const targets = require("./fixtures/objective-answers.json");

function setup(scopeId) {
  const fixture = structuredClone(targets.find(row => row.goal === scopeId));
  const { entry, source, marks, questionId, control } = fixture;
  const scope = {
    questionId: scopeId, marks, physicalPages: [control.page],
    markScheme: { entries: [{ ...entry, sourcePages: source.pages, answerText: source.text.split("\n") }] },
  };
  const record = {
    identity: { questionId }, sourceReferences: fixture.references,
    content: { subQuestionStructure: [scope] },
  };
  const flow = { question: [control] };
  const evidence = { status: "BOUND", scopeId, maxScore: marks, citations: [source] };
  const policy = () => objectivePolicy(record, flow, evidence);
  const grade = value => gradeObjectiveAnswer(policy(), value, evidence);
  function expectScore(value, expected) {
    const result = grade(value);
    assert.ok(result, scopeId);
    assert.equal(result.score, expected, scopeId);
    assert.equal(result.grading.score, expected, scopeId);
    assert.equal(result.gradingMode, "local_objective", scopeId);
    assert.equal(result.quotaConsumed, false, scopeId);
    assert.equal(result.status, "VERIFIED_SOURCE_REFERENCES", scopeId);
    assert.deepEqual(result.citations.map(({ id, pages, fileHash, scopeId }) => ({ id, pages, fileHash, scopeId })), [
      { id: source.id, pages: source.pages, fileHash: source.fileHash, scopeId },
    ]);
    assert.ok(source.text.includes(result.citations[0].quote), scopeId);
  }
  return { control, record, evidence, flow, grade, expectScore, policy, source };
}

function matchingLine(policy, [left, right]) {
  return policy.sides[0][left] + " -> " + policy.sides[1][right];
}

test("an exact official MCQ letter maps to the visible label and ignores no other written answer", () => {
  const { expectScore, grade } = setup("0478-S24-QP-23-Q1");
  expectScore("A represents a subroutine.: ✓", 1);
  expectScore("B represents a decision.: ✓", 0);
  assert.equal(grade("A because this looks like a subroutine"), null);
  assert.equal(grade("A represents a subroutine.: ✓\nB represents a decision.: ✓"), null);
});

test("circle scoring matches the exact selected set up to the printed limit", () => {
  const { expectScore, grade } = setup("0478-S23-QP-11-Q3-A");
  expectScore("Circled: hard disk drive (HDD)\nCircled: solid-state drive (SSD)\nCircled: compact disk (CD)", 3);
  expectScore("Circled: compact disk (CD)\nCircled: register\nCircled: sensor", 1);
  expectScore("Circled: register", 0);
  assert.equal(grade("Circled: register\nCircled: register"), null);
  assert.equal(grade("Circled: register\nCircled: sensor\nCircled: compact disk (CD)\nCircled: hard disk drive (HDD)"), null);
  const shortLabels = setup("0478-S25-QP-13-Q3-C");
  shortLabels.expectScore("Circled: control\nCircled: data", 2);
  shortLabels.expectScore("Circled: binary\nCircled: data", 1);
});

test("choices with contradictory counts, extra scored writing, or a changed source do not use local grading", () => {
  assert.equal(setup("0478-M25-QP-12-Q3-A").policy(), null);
  assert.equal(setup("0478-W20-QP-13-Q5-A").policy(), null);
  const known = setup("0478-S24-QP-23-Q1");
  known.flow.question.push({ type: "response", responseType: "answer_line" });
  assert.equal(known.policy(), null);
  known.flow.question.pop();
  known.source.fileHash = "0".repeat(64);
  assert.equal(known.policy(), null);
});

test("matching answers use exact links and retain official thresholds", () => {
  const { expectScore, grade, policy } = setup("0478-M20-QP-12-Q1-A");
  const key = policy();
  expectScore(key.correct.map(pair => matchingLine(key, pair)).reverse().join("\n"), 3);
  expectScore(matchingLine(key, [0, 1]), 0);
  expectScore(matchingLine(key, [0, 2]), 1);
  assert.equal(grade(matchingLine(key, [0, 2]) + "\n" + matchingLine(key, [0, 1])), null);
  const incompleteRubric = setup("0478-M21-QP-12-Q2-B");
  const map = incompleteRubric.policy();
  assert.equal(incompleteRubric.grade(map.correct.slice(0, 2).map(pair => matchingLine(map, pair)).join("\n")), null);
});

test("multi-link answers apply one criterion per officially grouped source", () => {
  const { expectScore, grade, policy } = setup("0478-W19-QP-11-Q1-A");
  const key = policy();
  expectScore(key.correct.map(pair => matchingLine(key, pair)).join("\n"), 2);
  expectScore(key.correct.slice(0, 2).map(pair => matchingLine(key, pair)).join("\n"), 1);
  expectScore(matchingLine(key, [0, 0]), 0);
  assert.equal(grade(key.correct.map(pair => matchingLine(key, pair)).concat(matchingLine(key, [0, 2])).join("\n")), null);
});

test("all eight bound worksheets grade the published result with correct carry and overflow credit", () => {
  const reviewed = targets.filter(target => target.control.binaryWorksheet);
  assert.equal(reviewed.length, 8);
  for (const target of reviewed) {
    const { expectScore, policy } = setup(target.goal);
    const key = policy();
    const [first, second] = key.operands.map(row => parseInt(row, 2));
    const carries = Array.from({ length: 9 }, (_, index) => {
      const bits = (1 << (8 - index)) - 1;
      return Number((first & bits) + (second & bits) > bits);
    }).join("");
    expectScore(`Carry bits: ${carries}\nBinary result: ${key.result}`, target.marks);
    expectScore("Binary result: " + key.result, target.marks - 1);
  }
  const overflow = setup("0478-W24-QP-13-Q1-D");
  overflow.expectScore("Binary result: 10101111", 2);
  overflow.expectScore("Binary result: 00000000", 0);
  assert.equal(overflow.grade("Binary result: 1101011110"), null);
  assert.equal(overflow.grade("Binary result: 110101111\nAn alternative account of my method"), null);
});

test("parity grades exact data coordinates, rejects nonselectable values, and preserves the official source", () => {
  const { expectScore, grade, control, policy } = setup("9618-W25-QP-12-Q6-C-II");
  expectScore("Data byte 2, column 5 from the left (printed 0): ✓", 1);
  expectScore("Data byte 2, column 6 from the left (printed 0): ✓", 0);
  assert.equal(grade("Data byte 2, column 5 from the left (printed 1): ✓"), null);
  assert.equal(grade("Data byte 5, column 5 from the left (printed 0): ✓"), null);
  control.rows[1] = "01111000";
  assert.equal(policy(), null);
});

test("official visual and withdrawn results never resolve to a local scoring policy", () => {
  const candidate = setup("0478-M20-QP-12-Q1-A");
  for (const status of ["VISUAL_MARK_SCHEME_REQUIRED", "WITHDRAWN_BY_SCHEME"]) {
    candidate.evidence.status = status;
    assert.equal(candidate.policy(), null);
  }
});

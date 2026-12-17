"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { objectivePolicy, gradeObjectiveAnswer, workedExample } = require("../src/retrieval/objectiveAnswerGrader");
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

function written(prompt, ms, labels = [null]) {
  const fixture = setup("0478-M20-QP-12-Q1-A");
  const { record, evidence, source, flow, control } = fixture;
  const scope = record.content.subQuestionStructure[0];
  const entry = scope.markScheme.entries[0];
  scope.prompt = prompt;
  scope.marks = entry.marks = evidence.maxScore = labels.length === 1 ? 1 : 3;
  entry.answerText = ms.split("\n");
  entry.parts = [{ blocks: [{ type: "PARAGRAPH" }] }];
  source.text = ms;
  flow.question = labels.map((label, index) => ({
    type: "response", responseType: "answer_line", label, leafId: scope.questionId,
    page: control.page, areaId: scope.questionId + "::answer-line-" + index
  }));
  return fixture;
}

test("single results are checked against the exact bound answer, without guessing alternative wording", () => {
  const fc = written("Convert the hexadecimal code FC into denary.", "252");
  fc.expectScore("252", 1);
  assert.deepEqual(workedExample(fc.policy()), { kind: "text", text: "F = 15, C = 12 → 15 × 16 + 12 = 252" });
  assert.equal(workedExample(written("Convert the binary number to denary.", "85").policy()).text,
    "64 + 16 + 4 + 1 = 85");
  fc.expectScore("251", 0);
  assert.equal(fc.grade("252").grading.officialAnswer, "252");
  assert.match(fc.policy().hint, /powers of 16/);
  assert.doesNotMatch(fc.policy().hint, /252/);
  for (const value of ["252 or 253", "252\n251", "2.52e2", "0xFC"]) assert.equal(fc.grade(value), null);
  written("Convert the two’s complement integer into denary.", "–106").expectScore("-106", 1);
  written("Convert this to hexadecimal.", "C0").expectScore("c0", 1);
  const byte = written("Give the 8-bit binary number.", "• 0111 0000");
  byte.expectScore("01110000", 1);
  byte.expectScore("00110000", 0);
  assert.equal(byte.grade("1110000"), null);
  const term = written("Name this device.", "− Router");
  term.expectScore("router", 1);
  assert.equal(term.grade("network router"), null);
  assert.equal(written("Explain your answer.", "252").policy(), null);
  assert.equal(written("Give a value.", "252\nAllow 253").policy(), null);
  fc.flow.question[0].areaId = "other::answer-line-0";
  assert.equal(fc.policy(), null);
  term.source.text = "Switch";
  assert.equal(term.policy(), null);
});

test("a verified conversion and binary sum earns only the marks shown, with carries aligned by column", () => {
  const prompt = "Add the denary number 15 to the binary number 00100011 and give your answer in binary.";
  const scheme = "1 mark per bullet point\n• Converting 15 to binary 0000 1111\n• Method for addition\n• Final answer\n0010 0011\n + 0000 1111\n0011 0010\n   1  111";
  const labels = ["Working", null, "Answer (in binary)"];
  const sum = written(prompt, scheme, labels);
  const answer = "Working: \nAnswer (in binary): 00110010";
  const converted = answer + "\n\nBinary addend: 00001111";
  sum.expectScore(answer, 1);
  assert.equal(sum.grade(answer).grading.finalAnswerCorrect, true);
  assert.equal(sum.grade(answer).grading.missedPoints.length, 2);
  sum.expectScore(answer.replace("10", "11"), 0);
  sum.expectScore(converted, 2);
  sum.expectScore(converted + "\nCarry bits: 1111_", 3);
  assert.equal(sum.grade(converted + "\nCarry bits: 0101_"), null);
  assert.equal(sum.grade(answer.replace("Working:", "Working: 35 + 15 = 50")), null);
  const [carry, first, second, , result] = workedExample(sum.policy()).text.split("\n");
  assert.equal(result.trim(), "00110010");
  for (let i = 9; i >= 2; i--) {
    const n = Number(first[i]) + Number(second[i]) + Number(carry[i]);
    assert.equal(n % 2, Number(result[i]));
    assert.equal(n >> 1, Number(carry[i - 1]));
  }
  for (const invalid of [scheme.replace("0011 0010", "0011 0011"), scheme.replace("1  111", "1  110"),
    scheme.replace("Final answer", "Final answer only if working shown")]) {
    assert.equal(written(prompt, invalid, labels).policy(), null);
  }
});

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

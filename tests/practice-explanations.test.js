"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { explanationDigest, precomputedExplanation } = require("../src/server/practiceExplanations");
const { resolveEvidence, reviewQuestion } = require("../src/retrieval/groundedQuestionReview");

const file = require.resolve("../src/server/practice-explanations.v1.json");
const fc = "9618-S21-QP-11-Q1-C-I";

test("worked solutions load lazily and bind the method, result and literal MS lines to the same question", () => {
  assert.equal(require.cache[file], undefined);
  const evidence = { status: "BOUND", scopeId: "A", maxScore: 1, citations: [
    { id: "QP", scopeId: "A", text: "Add.", pages: [1] },
    { id: "MS:1", scopeId: "A", text: "A method\n\n  2", pages: [2] }
  ] };
  const item = { steps: ["Align the digits.", "Add the units."], working: "1 + 1", answer: "2", lines: [0, 1] };
  const asset = { version: 1, explanations: { A: { ...item, sha256: explanationDigest(evidence, item) } } };
  assert.deepEqual(precomputedExplanation(evidence, asset).citations, [
    { id: "MS:1", quote: "A method" }, { id: "MS:1", quote: "  2" }
  ]);
  assert.equal(precomputedExplanation(evidence, { ...asset, version: 2 }), null);
  for (const delta of [
    { status: "VISUAL_MARK_SCHEME_REQUIRED" }, { status: "WITHDRAWN_BY_SCHEME" }, { scopeId: "B" }, { maxScore: 2 }
  ]) assert.equal(precomputedExplanation({ ...evidence, ...delta }, asset), null);
  for (const i of [0, 1]) {
    const changed = structuredClone(evidence);
    changed.citations[i].text += "!";
    assert.equal(precomputedExplanation(changed, asset), null);
  }
  for (const delta of [{ steps: [...item.steps].reverse() }, { answer: "3" }, { working: "2 + 1" }, { lines: [1] }]) {
    assert.equal(precomputedExplanation(evidence, { ...asset, explanations: { A: { ...asset.explanations.A, ...delta } } }), null);
  }
  for (const delta of [{ lines: [] }, { lines: [2] }, { steps: ["One"] }, { steps: ["1", "2", "3", "4"] },
    { answer: " " }, { working: [] }, { steps: ["A", ""] }]) {
    const value = { ...item, ...delta };
    const entry = { ...value, sha256: explanationDigest(evidence, value) };
    assert.equal(precomputedExplanation(evidence, { version: 1, explanations: { A: entry } }), null);
  }
  assert.equal(require.cache[file], undefined);
});

test("the full solution bank preserves the reviewed pilot, short steps and separate working", () => {
  const { version, count, explanations } = require(file);
  const ids = Object.keys(explanations);
  assert.equal(version, 1);
  assert.equal(count, 4966);
  assert.equal(ids.length, count);
  assert.deepEqual(ids.sort(), Object.keys(require("../src/server/practice-hints.v1.json").hints).sort());
  const pilot = Object.fromEntries(Object.entries(explanations).slice(0, 40));
  const original = JSON.stringify({ version, count: 40, explanations: pilot }) + "\n";
  assert.equal(createHash("sha256").update(original).digest("hex"),
    "cf7424a29ee64235783b5459ebe66282d3b1afbcf529f43d06478ed4a25746c0");
  for (const { steps, answer, working, lines } of Object.values(explanations)) {
    assert.ok(steps.length >= 2 && steps.length <= 5);
    assert.equal(new Set(lines).size, lines.length);
    assert.ok(lines.length > 0 && lines.length <= 8);
    for (const text of [...steps, answer]) {
      assert.ok(text.trim().length > 0 && text.length <= 150);
      assert.doesNotMatch(text, /[\r\n]|(?:0478|9618)-[MSW]\d\d-QP-|MS:|scopeId|\b(?:the student|student['’]s answer|mark scheme|great question)\b/i);
    }
    if (working) assert.doesNotMatch(working, /\t|```/);
  }
  assert.equal(explanations[fc].answer, String(parseInt("FC", 16)));
  const sum = explanations[fc + "I"];
  const a = 0b00100011, b = 15;
  const bits = n => n.toString(2).padStart(8, "0");
  assert.equal(sum.answer, bits(a + b));
  const [carries, first, second, , result] = sum.working.split("\n");
  assert.equal(carries.slice(2, 10), bits(a ^ b ^ (a + b)));
  assert.deepEqual([first, second, result], ["  " + bits(a), "+ " + bits(b), "  " + bits(a + b)]);
});

test("incoming carries align with the receiving bit, separate from overflow", () => {
  const { working, answer } = require(file).explanations["0478-W25-QP-12-Q2-A"];
  const [incoming, first, second, , result, overflow] = working.split("\n");
  assert.equal(first, "  11110101");
  assert.equal(second, "+ 00111001");
  assert.match(incoming, /^  [01]{8} +carry in$/);
  let carry = 0;
  for (let column = 9; column >= 2; column--) {
    assert.equal(Number(incoming[column]), carry);
    const total = Number(first[column]) + Number(second[column]) + carry;
    assert.equal(Number(result[column]), total % 2);
    carry = Math.floor(total / 2);
  }
  assert.equal(overflow, "Overflow: " + carry);
  assert.ok(answer.includes(result.trim()));
});

test("recursive trace records the array change before advancing to the next call", () => {
  const { working } = require(file).explanations["9618-S25-QP-33-Q13"];
  const [, ...rows] = working.split("\n");
  const values = [2, 3, 7, 11, 15, 17, 19, 23, 0, 0];
  const expected = [];
  for (let i = 0; i < values.length; i++) {
    const current = values[i];
    if (current >= 15) values[i] = values[i + 1];
    expected.push([i + 1, 15, ...values]);
    if (current === 0) break;
  }
  assert.deepEqual(rows.map(row => row.trim().split(/\s+/).map(Number)), expected);
});

test("a gate identification answer needs names only, without invented working", () => {
  const { answer, working } = require(file).explanations["0478-M21-QP-12-Q5-A"];
  assert.deepEqual(answer.split(/,\s*/), ["NAND", "XOR", "NOR"]);
  assert.equal(working, undefined);
});

const directory = process.env.PAPERLENS_RAG_INDEX_DIR || path.resolve(__dirname, "../generated/production-rag-index");
test("every BOUND solution passes the citation guard and protected parts remain unclaimed", {
  skip: !process.env.PAPERLENS_RAG_INDEX_DIR && !fs.existsSync(directory) && "Git-only checkout without controlled RAG"
}, async () => {
  const index = await require("../src/retrieval/productionRagIndex").loadProductionRagIndex({ directory });
  const { explanations } = require(file);
  const counts = {};
  for (const { questionId } of index.listQuestions({}, { includeWithdrawn: true })) {
    const { record } = index.getQuestion(questionId);
    const [root, ...parts] = record.content.subQuestionStructure;
    for (const { questionId: leafId } of parts.length ? parts : [root]) {
      const evidence = resolveEvidence(record, leafId, "grade");
      counts[evidence.status] = (counts[evidence.status] || 0) + 1;
      const solution = precomputedExplanation(evidence);
      if (evidence.status !== "BOUND") {
        assert.equal(solution, null, leafId);
        assert.equal(Object.hasOwn(explanations, leafId), false, leafId);
        continue;
      }
      assert.ok(solution, leafId);
      assert.deepEqual(resolveEvidence(record, leafId, "explain"), evidence);
      const verified = await reviewQuestion(record, { task: "explain", leafId }, () => solution);
      assert.equal(verified.status, "VERIFIED_SOURCE_REFERENCES", leafId);
      assert.ok(verified.citations.every(c => c.scopeId === leafId && c.id.startsWith("MS:")));
    }
  }
  assert.deepEqual(counts, { BOUND: 4966, VISUAL_MARK_SCHEME_REQUIRED: 212, WITHDRAWN_BY_SCHEME: 2 });
});

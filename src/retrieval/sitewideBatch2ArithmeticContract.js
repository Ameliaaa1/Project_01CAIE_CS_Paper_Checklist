"use strict";

const assert = require("node:assert/strict");

const scopeIds = [
  "0478-S23-QP-11-Q1-D",
  "0478-S25-QP-12-Q1-E",
  "0478-W24-QP-13-Q1-D",
  "0478-W25-QP-11-Q1-E",
  "0478-W25-QP-12-Q2-A",
  "9618-S23-QP-11-Q3-D-V",
  "9618-W21-QP-11-Q1-B-I",
  "9618-W21-QP-13-Q1-B-I",
];
const legacyStructuredScope = "0478-S25-QP-12-Q1-E";
const bounds = ({ xMin, yMin, xMax, yMax } = {}) => [xMin, yMin, xMax, yMax];
const owner = (item, root) => item.leafId || item.canonicalOwnerId || root;
const rootOf = scope => scope.match(/^.+-Q\d+/)[0];

function binaryArithmeticPlacement(record, prior) {
  const questionId = record.identity.questionId;
  const scopeId = scopeIds.find(scope => rootOf(scope) === questionId);
  if (!scopeId) return null;
  const qp = record.sourceReferences.questionPaper;
  const scope = record.content.subQuestionStructure.find(row => row.questionId === scopeId);
  assert.ok(scope, "Binary addition changed source scope");
  const scoped = prior.renderedFlow.question.map((item, index) => ({ item, index }))
    .filter(({ item }) => owner(item, questionId) === scopeId);
  const arithmetic = scoped.filter(({ item }) => item.type === "arithmetic");
  assert.equal(arithmetic.length, 1, "Expected exactly one original binary addition");
  const [{ item, index }] = arithmetic;
  const { page } = item;
  const node = prior.structures.find(value => value.nodeId === item.nodeId);
  assert.ok(qp.pages.includes(page) && scope.physicalPages.includes(page) &&
    node?.ownerQuestionId === scopeId && node.sourcePageNumbers?.length === 1 &&
    node.sourcePageNumbers[0] === page && node.sourcePdfSha256 === qp.fileHash &&
    node.semanticBlockType === "BINARY_ARITHMETIC" && !node.operands && node.operator === "+" &&
    /^[01]{8}$/.test(node.operandA) && /^[01]{8}$/.test(node.operandB) &&
    node.sourceDrawingIds?.length === 1 && node.sourceDrawingIds[0].startsWith(page + ":drawing:"),
  "Original arithmetic identity, operands or divider changed");
  assert.deepEqual(bounds(item.bbox), bounds(node.sourceBbox), "Original arithmetic bounds changed");
  const answerBounds = bounds(node.responseBbox);
  assert.ok(answerBounds.every(Number.isFinite) && answerBounds[2] > answerBounds[0] && answerBounds[3] > answerBounds[1],
    "Missing original binary working area");
  const responses = scoped.filter(({ item }) => item.type === "response");
  assert.equal(responses.length, Number(scopeId === legacyStructuredScope), "Unexpected response next to the printed addition");
  const legacy = responses[0];
  if (legacy) {
    assert.ok(legacy.index === index + 1 && legacy.item.page === page &&
      legacy.item.responseType === "structured_response_area" && legacy.item.areaId.startsWith(scopeId + "::"),
    "Original structured binary working area moved");
    assert.deepEqual(bounds(legacy.item.bbox), answerBounds, "Original structured binary working geometry changed");
  }
  return {
    page, scopeId, node, answerBounds, at: index, item, remove: [index, ...(legacy ? [legacy.index] : [])],
    legacyResponseAreaId: legacy?.item.areaId,
  };
}

function binaryArithmeticPatch({ page, scopeId, node, at, item, remove, legacyResponseAreaId }) {
  return {
    kind: "binary-arithmetic", scopeId, page, at, remove, structures: [],
    items: [{ ...item, binaryWorksheet: {
      operands: [node.operandA, node.operandB], operator: node.operator,
      columns: 8, carryColumns: 9, resultColumns: 9,
      responseAreaId: legacyResponseAreaId || scopeId + "::binary-arithmetic",
      sourceRuleId: node.sourceDrawingIds[0],
      ...(legacyResponseAreaId && { legacyResponseAreaId }),
    } }],
  };
}

function validateBatch2ArithmeticPatch(record, prior, patch) {
  const placed = binaryArithmeticPlacement(record, prior);
  assert.ok(placed, "Unreviewed binary worksheet");
  const { removeBindings: _bindings, ...payload } = patch;
  assert.deepEqual(payload, binaryArithmeticPatch(placed), "Binary worksheet projection changed original content or scope");
}

module.exports = { binaryArithmeticPlacement, binaryArithmeticPatch, validateBatch2ArithmeticPatch };

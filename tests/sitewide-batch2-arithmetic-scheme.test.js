"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { compileBatch2ArithmeticPatches } = require("../src/ingestion/sitewideBatch2Arithmetic");
const { compileBatch2SchemePatches } = require("../src/ingestion/sitewideBatch2Scheme");
const { validateBatch2ArithmeticPatch } = require("../src/retrieval/sitewideBatch2ArithmeticContract");
const { validateBatch2SchemeLayout } = require("../src/retrieval/sitewideBatch2SchemeContract");
const fixtures = require("./fixtures/sitewide-batch2-arithmetic-scheme.json");

const schemeId = "0478-M23-QP-22-Q11";
const structuredId = "0478-S25-QP-12-Q1-E";

for (const [scopeId, fixture] of Object.entries(fixtures)) {
  if (scopeId === schemeId) continue;
  test(`${scopeId} binds one 8-bit worksheet to the printed operands, divider and answer area`, async () => {
    const { record, prior } = fixture;
    const original = JSON.stringify(prior);
    const { patches } = await compileBatch2ArithmeticPatches(record, prior);
    assert.equal(patches.length, 1);
    const [patch] = patches;
    const [first] = prior.renderedFlow.question;
    assert.equal(patch.items[0].nodeId, first.nodeId);
    assert.equal(patch.page, first.page);
    assert.equal(patch.kind, "binary-arithmetic");
    assert.deepEqual(patch.structures, []);
    const worksheet = patch.items[0].binaryWorksheet;
    const { operandA, operandB, sourceDrawingIds } = prior.structures[0];
    assert.deepEqual(worksheet.operands, [operandA, operandB]);
    assert.equal(worksheet.operator, "+");
    assert.equal(worksheet.sourceRuleId, sourceDrawingIds[0]);
    assert.deepEqual([worksheet.columns, worksheet.carryColumns, worksheet.resultColumns], [8, 9, 9]);
    if (scopeId === structuredId) {
      assert.deepEqual(patch.remove, [0, 1]);
      assert.equal(worksheet.legacyResponseAreaId, prior.renderedFlow.question[1].areaId);
      assert.equal(worksheet.responseAreaId, worksheet.legacyResponseAreaId);
    } else {
      assert.deepEqual(patch.remove, [0]);
      assert.equal(worksheet.legacyResponseAreaId, undefined);
      assert.equal(worksheet.responseAreaId, scopeId + "::binary-arithmetic");
    }
    validateBatch2ArithmeticPatch(record, prior, patch);
    assert.equal(JSON.stringify(prior), original);
  });
}

test("binary worksheets fail closed when the original bits, rule, draft binding or PDF bytes change", async () => {
  const fixture = fixtures[structuredId];
  const { patches: [patch] } = await compileBatch2ArithmeticPatches(fixture.record, fixture.prior);
  const bad = structuredClone(patch);
  bad.items[0].binaryWorksheet.responseAreaId = "unrelated";
  assert.throws(() => validateBatch2ArithmeticPatch(fixture.record, fixture.prior, bad), /original content or scope/);
  const forged = structuredClone(fixture);
  forged.prior.structures[0].operandA = "00000000";
  await assert.rejects(compileBatch2ArithmeticPatches(forged.record, forged.prior), /Printed arithmetic bits differ/);
  forged.prior.structures[0].operandA = fixture.prior.structures[0].operandA;
  forged.prior.structures[0].sourceDrawingIds[0] = "3:drawing:50";
  await assert.rejects(compileBatch2ArithmeticPatches(forged.record, forged.prior), /empty answer region/);
  forged.prior.structures[0].sourceDrawingIds[0] = fixture.prior.structures[0].sourceDrawingIds[0];
  const wrongHash = "f".repeat(64);
  forged.record.sourceReferences.questionPaper.fileHash = wrongHash;
  forged.prior.structures[0].sourcePdfSha256 = wrongHash;
  await assert.rejects(compileBatch2ArithmeticPatches(forged.record, forged.prior), /Original Batch 2 PDF SHA-256/);
});

test("Q11 preserves the reference and marks and places R1–R3 before the source-bound three-column mark allocation", async () => {
  const { record } = fixtures[schemeId];
  const frozen = JSON.stringify(record);
  const { markScheme: [layout] } = await compileBatch2SchemePatches(record);
  assert.equal(layout.page, 12);
  assert.equal(layout.scopeId, schemeId);
  assert.equal(layout.partSha256, "9743d8efc884281e6a77a6b70d5388fac8070a03700d1e583781764b1e7a24c9");
  assert.deepEqual(layout.layout.map(step => step.type), ["lines", "figure", "lines", "columns", "block"]);
  assert.deepEqual(layout.layout[1].blockIndices, [1]);
  const [points, assessment, ticks] = layout.layout[3].columns;
  assert.deepEqual(points.map(step => [step.type, step.blockIndex]), [["lines", 0], ["block", 4]]);
  assert.deepEqual(assessment[0].blockIndices, [3]);
  assert.deepEqual(ticks[0].blockIndices, [2, 5]);
  const { markScheme } = record.content.subQuestionStructure[0];
  const part = markScheme.entries[0].parts[0];
  assert.deepEqual(part.blocks[4].lines.map(row => row.text), ["• AO2 (maximum 9 marks)", "• AO3 (maximum 6 marks)"]);
  assert.equal(part.blocks[0].lines[6].sourceSpans[1].text.trim(), "to");
  assert.equal(part.blocks[0].lines[6].displayText, "Marks are available for:");
  validateBatch2SchemeLayout(record, layout);
  assert.equal(JSON.stringify(record), frozen);
});

test("mark-scheme layout rejects shifted crop, removed requirements and a mismatching source PDF", async () => {
  const { record } = fixtures[schemeId];
  const { markScheme: [layout] } = await compileBatch2SchemePatches(record);
  const bad = structuredClone(layout);
  bad.layout[3].columns[2][0].bbox[2] -= 30;
  assert.throws(() => validateBatch2SchemeLayout(record, bad), /changed the source layout/);
  bad.layout[3].columns[2][0].bbox[2] += 30;
  bad.layout.pop();
  assert.throws(() => validateBatch2SchemeLayout(record, bad), /changed the source layout/);
  const wrong = structuredClone(record);
  wrong.sourceReferences.markScheme.fileHash = "0".repeat(64);
  await assert.rejects(compileBatch2SchemePatches(wrong), /Original Batch 2 PDF SHA-256/);
});

test("Batch 2 arithmetic and scheme compilation leave every other scope alone, including Batch 1 three-operand arithmetic", async () => {
  const record = { identity: { questionId: "9618-S24-QP-11-Q7" } };
  assert.deepEqual(await compileBatch2ArithmeticPatches(record), { patches: [] });
  assert.deepEqual(await compileBatch2SchemePatches(record), { markScheme: [] });
});

"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { compileBatch1TablePatches, validateBatch1TableNode } = require("../src/ingestion/sitewideBatch1Tables");

const questionId = "0478-S20-QP-23-Q7";
const scopeId = questionId + "-A";
const page = 12;
const pdfSha256 = "a".repeat(64);
const responseAreaId = scopeId + "::table-response-1";

function fixture() {
  const cell = (row, column, text) => ({
    text, columnIndex: column, rowSpan: 1, colSpan: 1,
    bbox: [100 + column * 200, 377 + row * 19, 300 + column * 200, 396 + row * 19],
  });
  return {
    record: { identity: { questionId },
      content: { subQuestionStructure: [{ questionId, physicalPages: [page] }, { questionId: scopeId, physicalPages: [page] }] },
      sourceReferences: { questionPaper: { fileHash: pdfSha256, pages: [page] } },
    },
    flow: { question: [
      { type: "text", page, text: "The database table STOCK." },
      { type: "heading", page, leafId: scopeId, label: "a" },
      { type: "text", page, leafId: scopeId, text: "Complete the table to identify the fields." },
      { type: "text", page, leafId: scopeId, text: "Field name Purpose of field contents", bbox: { xMin: 120, yMin: 380, xMax: 470, yMax: 392 } },
      { type: "response", page, leafId: scopeId, responseType: "structured_response_area", areaId: responseAreaId, bbox: null },
      { type: "heading", page, leafId: questionId + "-B", label: "b" },
    ] },
    structures: [],
    sourceProof: { page, pdfSha256, tables: [{
      bbox: [100, 377, 500, 472], cols: 2, widths: [200, 200], drawings: [3, 5, 7, 8, 9, 12, 13, 14],
      thickSeparators: [],
      rows: [[cell(0, 0, "Field name"), cell(0, 1, "Purpose of field contents")],
        ...Array.from({ length: 4 }, (_, i) => [cell(i + 1, 0, ""), cell(i + 1, 1, "")])],
    }] },
  };
}

test("Batch 1 grid binds each blank to the assessed physical table and preserves printed headers", () => {
  const input = fixture();
  const snapshot = structuredClone(input);
  const [patch] = compileBatch1TablePatches(input);
  const [node] = patch.structures;
  assert.deepEqual(input, snapshot);
  assert.equal(patch.kind, "table");
  assert.equal(patch.scopeId, scopeId);
  assert.deepEqual(patch.remove, [3, 4]);
  assert.equal(node.responseAreaId, responseAreaId);
  assert.equal(node.ownerQuestionId, scopeId);
  assert.equal(node.sourceOwning, false);
  assert.equal(node.rows.flatMap(row => row.cells).filter(cell => cell.editable).length, 8);
  assert.ok(node.rows[0].cells.every(cell => !cell.editable && cell.isHeader));
  assert.deepEqual(node.rows[0].cells.map(cell => cell.text), ["Field name", "Purpose of field contents"]);
  assert.ok(patch.removeBindings.every(binding => /^[a-f0-9]{64}$/.test(binding.sha256)));
  assert.equal(validateBatch1TableNode(node), true);
});

test("Batch 1 grid fails closed on a changed PDF, a borrowed scope, or a freeform answer region", () => {
  const wrongPdf = fixture();
  wrongPdf.sourceProof.pdfSha256 = "e".repeat(64);
  assert.throws(() => compileBatch1TablePatches(wrongPdf), /source SHA/);

  const wrongPart = fixture();
  wrongPart.flow.question[4].leafId = questionId + "-B";
  assert.throws(() => compileBatch1TablePatches(wrongPart), /prior assessment/);

  const printedAnswer = fixture();
  printedAnswer.flow.question[4].bbox = { xMin: 100, yMin: 450, xMax: 500, yMax: 468 };
  assert.throws(() => compileBatch1TablePatches(printedAnswer), /inferred response/);
});

test("Batch 1 grid rejects relocated headers, overlapping cells and incorrect editable counts", () => {
  const relocated = fixture();
  relocated.sourceProof.tables[0].rows[1][0].bbox[3] += 110;
  assert.throws(() => compileBatch1TablePatches(relocated), /editable cells/);

  const overlap = fixture();
  overlap.sourceProof.tables[0].rows[1][0].columnIndex = 1;
  assert.throws(() => compileBatch1TablePatches(overlap), /editable cells/);

  const printedValue = fixture();
  printedValue.sourceProof.tables[0].rows[1][1].text = "printed";
  assert.throws(() => compileBatch1TablePatches(printedValue), /editable cells/);
});

test("Unrelated questions never request the Batch 1 table geometry observer", () => {
  assert.deepEqual(compileBatch1TablePatches({ record: { identity: { questionId: "0478-W24-QP-11-Q2" } } }), []);
});

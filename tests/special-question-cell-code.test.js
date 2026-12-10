"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const { compileCellCodeFormats, applyCellCodeFormats } = require("../src/ingestion/specialQuestionCellCode");

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function fixture() {
  const questionId = "0478-M19-QP-22-Q4";
  const scopeId = questionId + "-A";
  const page = 12;
  const source = { url: "/papers/qp.pdf", fileHash: "a".repeat(64), pages: [page] };
  const nodeId = questionId + "::GRID::12";
  const bbox = { xMin: 10, yMin: 9, xMax: 180, yMax: 70 };
  const cell = {
    rowIndex: 1, columnIndex: 0, bbox, editable: false, text: "FOR X ← 1 TO 10\n\nSUM ← SUM + 1\nNEXT X",
    runs: [{ text: "FOR X ← 1 TO 10", code: true }, { text: "\n\n" }, { text: "SUM ← SUM + 1", code: true },
      { text: "\n" }, { text: "NEXT X", code: true }], sourceSpanIds: ["12:3:0:0:0", "12:3:1:0:0", "12:3:2:0:0"],
  };
  const input = { rowIndex: 1, columnIndex: 1, editable: true, text: "", sourceSpanIds: [] };
  const node = { nodeId, sourcePageNumbers: [page], ownerQuestionId: questionId, responseAreaId: "base", rows: [
    { rowIndex: 1, cells: [cell, input] },
  ] };
  const prior = [{ ...node, ownerQuestionId: scopeId, responseAreaId: scopeId + "::display-grid" }];
  const record = { identity: { questionId }, sourceReferences: { questionPaper: source }, content: { subQuestionStructure: [
    { questionId, physicalPages: [page], semanticNodes: [node] }, { questionId: scopeId, physicalPages: [page] },
  ] } };
  const flow = { preRelease: [], question: [{ type: "table", nodeId, page, leafId: scopeId }] };
  const proof = {
    questionId, page, source, nodeId, sourceFlowSha256: digest(flow),
    cells: [{ rowIndex: 1, columnIndex: 0, bbox, text: cell.text, sourceSpanIds: cell.sourceSpanIds,
      status: "VERIFIED_LOST_INDENT", pitchPt: 6.6, indentPt: [0, 0, 13.2, 0],
      nativeLines: [12, 25.2, 12].map((xMin, i) => ({
        xMin, xMax: xMin + 85, y: 20 + i * 13, text: cell.text.split("\n").filter(Boolean)[i],
        mono: true, horizontalGaps: [], glyphSources: [[3,i,0]],
      })),
    }],
  };
  return { proof, record, flow, cell, prior, input };
}

test("native indent adds one display property while preserving old owner, runs, answer-cell contract and blank lines", () => {
  const { proof, record, flow, prior, input, cell } = fixture();
  const format = compileCellCodeFormats([proof], flow, record, { renderedFlow: flow, structures: prior });
  assert.equal(format.formats.length, 1);
  assert.deepEqual(format.formats[0].indentCh, [0,0,2,0]);
  const [node] = applyCellCodeFormats(record, flow, prior, format);
  const { printedCodeIndentCh, ...rest } = node.rows[0].cells[0];
  assert.deepEqual(rest, cell);
  assert.deepEqual(printedCodeIndentCh, [0,0,2,0]);
  assert.equal(node.rows[0].cells[1], input);
  assert.equal(node.ownerQuestionId, prior[0].ownerQuestionId);
  assert.equal(node.responseAreaId, prior[0].responseAreaId);
  assert.equal(prior[0].rows[0].cells[0].printedCodeIndentCh, undefined);
});

test("code indent compiler and runtime fail closed on cell drift, incorrect source geometry, and wrong scope", () => {
  const { proof, record, flow, prior } = fixture();
  const valid = compileCellCodeFormats([proof], flow, record, { structures: prior });
  const corrupted = structuredClone(prior);
  corrupted[0].rows[0].cells[0].text += "!";
  assert.throws(() => applyCellCodeFormats(record, flow, corrupted, valid), /changed or ambiguous/);
  const wrongScope = { ...valid, formats: [{ ...valid.formats[0], scopeId: record.identity.questionId }] };
  assert.throws(() => applyCellCodeFormats(record, flow, prior, wrongScope), /scope/);
  proof.cells[0].nativeLines[1].xMin = -999;
  assert.throws(() => compileCellCodeFormats([proof], flow, record, { structures: prior }), /source text and geometry/);
});

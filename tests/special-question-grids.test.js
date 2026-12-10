"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { compileGridPatches } = require("../src/ingestion/specialQuestionGrids");

const rootId = "0478-M23-QP-12-Q5";
const active = rootId + "-C-I";
const sibling = rootId + "-C-II";
const sha = "a".repeat(64);
const storageKey = "pastpaper/canonical/verified.pdf";
const box = ([xMin, yMin, xMax, yMax]) => ({ xMin, yMin, xMax, yMax });

function fixture() {
  const grid = {
    nodeType: "TABLE", nodeId: "native-table-1", ownerQuestionId: rootId, sourceOwning: true,
    sourceBbox: box([200, 100, 260, 160]), rowCount: 2, columnCount: 2,
    rows: [
      { rowIndex: 0, cells: [
        { rowIndex: 0, columnIndex: 0, bbox: box([200, 100, 230, 130]), text: "", editable: false },
        { rowIndex: 0, columnIndex: 1, bbox: box([230, 100, 260, 130]), text: "1", sourceSpanIds: ["bit:1"] },
      ] },
      { rowIndex: 1, cells: [
        { rowIndex: 1, columnIndex: 0, bbox: box([200, 130, 230, 160]), text: "", editable: false },
        { rowIndex: 1, columnIndex: 1, bbox: box([230, 130, 260, 160]), text: "0", sourceSpanIds: ["bit:2"] },
      ] },
    ],
  };
  const text = (text, bbox, leafId = active) => ({ type: "text", text, bbox: box(bbox), page: 10, leafId });
  const flow = [
    { type: "groupHeading", label: "(c)", page: 10 },
    text("Complete the parity bit for each byte.", [100, 65, 280, 78]),
    text("Parity", [205, 81, 225, 89]),
    text("bit", [209, 90, 221, 98]),
    { type: "table", nodeId: grid.nodeId, canonicalOwnerId: rootId, bbox: grid.sourceBbox, page: 10, leafId: active },
    text("Byte A", [163, 110, 194, 120]),
    text("Byte B", [163, 140, 194, 150]),
    { type: "response", responseType: "inferred_text_response_area", areaId: active + "::inferred-response-1",
      leafId: active, page: 10 },
    { type: "response", responseType: "answer_line", areaId: sibling + "::answer-line-1", leafId: sibling, page: 10 },
  ];
  const record = { identity: { questionId: rootId }, sourceReferences: { questionPaper: { storageKey, fileHash: sha } },
    content: { subQuestionStructure: [
      { questionId: rootId, physicalPages: [10], semanticNodes: [grid] },
      { questionId: active, physicalPages: [10] },
      { questionId: sibling, physicalPages: [10] },
    ] } };
  const bound = { questionId: rootId, scopeId: active, pdfPage: 10, pdfStorageKey: storageKey,
    expectedPdfSha256: sha, actualPdfSha256: sha };
  const proof = {
    ...bound, nativeFrame: true, shape: [2, 2], nodeId: grid.nodeId, tableFlowIndex: 4, tableBbox: [200, 100, 260, 160],
    nativeAlignedXEdges: [200, 230, 260],
    outsideLeftLabels: [
      { rowIndex: 0, flowIndex: 5, text: "Byte A", bbox: [163, 110, 194, 120] },
      { rowIndex: 1, flowIndex: 6, text: "Byte B", bbox: [163, 140, 194, 150] },
    ],
    outsideTopLabels: [
      { columnIndex: 0, flowIndex: 2, text: "Parity", bbox: [205, 81, 225, 89] },
      { columnIndex: 0, flowIndex: 3, text: "bit", bbox: [209, 90, 221, 98] },
    ],
    nativeAnswerCellCandidates: [
      { rowIndex: 0, columnIndex: 0, bbox: [200, 100, 230, 130], editable: false },
      { rowIndex: 1, columnIndex: 0, bbox: [200, 130, 230, 160], editable: false },
    ],
    issues: ["OUTSIDE_ROW_OR_COLUMN_LABEL_RENDERED_AS_FREE_TEXT", "NATIVE_PARITY_CELLS_NOT_EDITABLE",
      "INFERRED_TEXT_PLACEHOLDER_FOR_GRID_ONLY_ANSWER"],
    editableEvidence: "PARITY_COLUMN", printedTask: flow[1].text, inferredResponseFlow: [[7, flow[7].areaId]],
  };
  return { proof, flow, record, bound, text };
}

test("derived parity table restores source labels and exactly two editable cells without changing frozen bindings", () => {
  const { proof, flow, record } = fixture();
  const frozen = structuredClone({ flow, record });
  const [patch] = compileGridPatches({ BConfirmed: [proof] }, flow, record);
  assert.deepEqual(patch.remove, [2, 3, 4, 5, 6, 7]);
  assert.equal(patch.at, 2);
  assert.equal(patch.items[0].canonicalOwnerId, active);
  const [grid] = patch.structures;
  assert.equal(grid.nodeId, "native-table-1");
  assert.equal(grid.ownerQuestionId, active);
  assert.equal(grid.rows[0].cells[1].text, "Parity\nbit");
  assert.ok(grid.rows[0].cells[1].borderless);
  assert.deepEqual(grid.rows.slice(1).map(row => row.cells[0].text), ["Byte A", "Byte B"]);
  assert.ok(grid.rows.slice(1).every(row => !row.isHeader && row.cells[0].role === "ROW_LABEL"));
  assert.deepEqual(grid.rows.flatMap(row => row.cells).filter(cell => cell.editable)
    .map(cell => [cell.rowIndex, cell.columnIndex]), [[0, 0], [1, 0]]);
  assert.deepEqual({ flow, record }, frozen);
});

test("grid compiler rejects displaced cells, mismatched source bytes and conflicting real answers", () => {
  const { proof, flow, record } = fixture();
  assert.throws(() => compileGridPatches({ BConfirmed: [{ ...proof, actualPdfSha256: "b".repeat(64) }] }, flow, record));
  const moved = structuredClone(proof);
  moved.nativeAnswerCellCandidates[0].bbox[0] = 199.5;
  assert.throws(() => compileGridPatches({ BConfirmed: [moved] }, flow, record), /ceased to be/);
  flow.push({ type: "response", responseType: "answer_line", leafId: active, page: 10 });
  assert.throws(() => compileGridPatches({ BConfirmed: [proof] }, flow, record), /Unproved removal/);
});

test("detached native strips preserve exact bits, printed first-column shading and intervening prose", () => {
  const { record, bound, text } = fixture();
  const flow = [
    text("Register A 1010", [130, 90, 300, 111]),
    text("This printed instruction remains between the strips.", [110, 135, 350, 148]),
    text("Register B 0011", [130, 161, 300, 181]),
  ];
  flow[0].text = "Register A 1 0 1 0";
  flow[2].text = "Register B 0 0 1 1";
  const strip = (flowIndex, bits, bbox, name, y) => ({
    flowIndex, printedText: flow[flowIndex].text, xEdges: [200, 230, 260, 290, 320], bbox, bits,
    pymupdfDrawingIndexes: [10 + flowIndex, 13 + flowIndex],
    rowLabel: { text: name, bbox: [130, y, 175, y + 13] },
    fillRectangles: [{ bbox: [200, bbox[1], 230, bbox[3]], color: [.82, .83, .84] }],
  });
  const proof = {
    ...bound, orderedStripPairStarts: [0], outsideTopLabels: [],
    nativeIndependentStrips: [strip(0, ["1", "0", "1", "0"], [200, 85, 320, 116], "Register A", 90),
      strip(2, ["0", "0", "1", "1"], [200, 155, 320, 186], "Register B", 161)],
  };
  const patches = compileGridPatches({ CConfirmed: [proof] }, flow, record);
  assert.deepEqual(patches.map(patch => patch.remove), [[0], [2]]);
  for (const patch of patches) {
    const [grid] = patch.structures;
    assert.equal(grid.sourceOwning, false);
    assert.equal(grid.responseAreaId, undefined);
    assert.equal(grid.rows[0].cells[0].role, "ROW_LABEL");
    assert.deepEqual(grid.rows[0].cells[1].fill, [.82, .83, .84]);
    assert.ok(grid.rows[0].cells.every(cell => cell.editable === false));
  }
});


function linedFixture() {
  const questionId = "0478-M22-QP-12-Q5";
  const scopeId = questionId + "-B";
  const nodeId = questionId + "::GRID::8:grid:0";
  const fileHash = "b".repeat(64);
  const bounds = (xMin, yMin, xMax, yMax) => ({xMin, yMin, xMax, yMax});
  const tableBbox = bounds(0, 0, 140, 80);
  const lineId = "8:13:0:0:0";
  const cell = {rowIndex: 1, columnIndex: 0, text: "", editable: true, bbox: bounds(0, 20, 140, 80),
    sourceSpanIds: [lineId], answerLines: [{sourceSpanId: lineId, bbox: bounds(8, 45, 132, 55)}]};
  const table = {nodeId, nodeType: "TABLE", sourceBbox: tableBbox, sourcePageNumbers: [8],
    sourcePdfSha256: fileHash, ownerQuestionId: questionId, columnCount: 1,
    rows: [{rowIndex: 0, cells: [{rowIndex: 0, columnIndex: 0, text: "Features", bbox: bounds(0, 0, 140, 20)}]},
      {rowIndex: 1, cells: [cell]}]};
  const flow = {preRelease: [], question: [{type: "table", nodeId, page: 8, scope: "leaf", leafId: scopeId,
    canonicalOwnerId: questionId, bbox: tableBbox}]};
  const record = {identity: {questionId}, sourceReferences: {questionPaper: {pages: [8], fileHash}},
    content: {subQuestionStructure: [{questionId, physicalPages: [8], semanticNodes: [table]},
      {questionId: scopeId, physicalPages: [8]}]}};
  const proofs = {[nodeId]: {page: 8, pdfSha256: fileHash, cells: [{rowIndex: 1, columnIndex: 0, lineCount: 1}]}};
  return {scopeId, nodeId, cell, table, flow, record, proofs};
}

test("lined grid rebinds the uniquely placed table to its leaf and preserves original cells", () => {
  const { linedGridRequests, compileLinedGridPatches } = require("../src/ingestion/specialQuestionLinedGrids");
  const {scopeId, nodeId, cell, table, flow, record, proofs} = linedFixture();
  const before = structuredClone({flow, record});
  const requests = linedGridRequests(record, flow);
  assert.equal(requests.length, 1);
  const [patch] = compileLinedGridPatches(requests, proofs, flow, record);
  assert.equal(patch.scopeId, scopeId);
  assert.equal(patch.items[0].canonicalOwnerId, scopeId);
  assert.deepEqual(patch.remove, [0]);
  const [derived] = patch.structures;
  assert.equal(derived.nodeId, nodeId);
  assert.equal(derived.ownerQuestionId, scopeId);
  assert.equal(derived.printedAnswerLinesOnly, true);
  assert.deepEqual(derived.rows[0], table.rows[0]);
  assert.deepEqual(derived.rows[1].cells[0], {...cell, printedAnswerLineInput: true});
  assert.deepEqual({flow, record}, before);
});

test("lined grid rejects header, displaced lines, overlapping scope placements and unproved cell coordinates", () => {
  const { linedGridRequests, compileLinedGridPatches } = require("../src/ingestion/specialQuestionLinedGrids");
  const good = linedFixture();
  for (const breakBinding of [
    ({table}) => { table.rows[1].isHeader = true; },
    ({cell}) => { cell.answerLines[0].bbox.xMax = 145; },
    ({cell}) => { cell.sourceSpanIds = ["8:77:0:0:0"]; },
    ({flow}) => { flow.question.push({...flow.question[0], scope: "sharedContext"}); },
  ]) {
    const broken = linedFixture();
    breakBinding(broken);
    assert.throws(() => linedGridRequests(broken.record, broken.flow), /ambiguous/);
  }
  good.proofs[good.nodeId].cells[0].columnIndex = 7;
  assert.throws(() => compileLinedGridPatches(linedGridRequests(good.record, good.flow),
    good.proofs, good.flow, good.record), /changed cell coordinates/);
});

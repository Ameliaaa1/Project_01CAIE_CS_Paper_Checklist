"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { compileParallelTablePatches } = require("../src/ingestion/specialQuestionParallelTables");
const { applyPatches, flowDigest } = require("../src/retrieval/specialQuestionOverlay");

const box = ([xMin, yMin, xMax, yMax]) => ({ xMin, yMin, xMax, yMax });
const questionId = "SOURCE-EXAMPLE";
const scopeId = questionId + "-A";
const otherScope = questionId + "-B";
const fileHash = "a".repeat(64);
const storageKey = "pastpaper/paper.pdf";
const url = "/textbook_syllabus/" + storageKey;
const page = 2;
const assetSha256 = "b".repeat(64);
const writeCrop = async () => ({ visualAsset: `crops/${assetSha256}.png`, assetSha256 });

function fixture() {
  const record = {
    identity: { questionId },
    sourceReferences: { questionPaper: { fileHash, storageKey, url, pages: [page] } },
    content: { subQuestionStructure: [
      { questionId, physicalPages: [page], semanticNodes: [] },
      { questionId: scopeId, physicalPages: [page] },
      { questionId: otherScope, physicalPages: [page] },
    ] },
  };
  const add = (item, coordinates) => ({ ...item, bbox: box(coordinates), leafId: scopeId, scope: "leaf", page });
  const proof = { questionId, scopeId, page, url, pdfStorageKey: storageKey, sourcePdfSha256: fileHash };
  return { record, add, proof };
}

function cropFixture() {
  const { record, add, proof } = fixture();
  const prompt = add({ type: "text", text: "The diagram illustrates the calculation." }, [25, 48, 230, 55]);
  const printed = add({ type: "code", text: "Result: 20", sourceSpanIds: ["2:4:0:0:0"], lines: [
    { text: "Result: 20", bbox: box([40, 95, 104, 108]) },
  ] }, [40, 95, 104, 108]);
  const response = add({ type: "response", responseType: "answer_line", areaId: `${scopeId}::answer-line-1` },
    [42, 132, 210, 143]);
  const geometry = { bbox: [35, 90, 110, 112], contentBbox: [40, 95, 104, 108], pathIndexes: [5] };
  const sourceWords = [
    { text: "Result:", bbox: [40, 95, 75, 108], location: [4, 0, 0] },
    { text: "20", bbox: [90, 95, 104, 108], location: [4, 0, 1] },
  ];
  const row = { ...proof, kind: "SOURCE_FIGURE", figureMode: "SAMPLE_DIAGRAM", label: "Printed array result", geometry,
    bindings: [{ index: 1, item: printed, mode: "EXACT", sourceWords }] };
  return { record, flow: { question: [prompt, printed, response] }, row };
}

const envelope = (flow, patch) => ({ questionId, pdfSha256: fileHash, baseFlowSha256: flowDigest(flow), patches: [patch] });

test("a source-bound code crop preserves its leaf and the original editable response placement", async () => {
  const { record, flow, row } = cropFixture();
  const [patch] = await compileParallelTablePatches([row], flow, record, { writeCrop });
  const result = applyPatches(record, flow, envelope(flow, patch));
  assert.deepEqual(patch.remove, [1]);
  assert.equal(result.renderedFlow.question[1].type, "figure");
  assert.equal(result.renderedFlow.question[1].leafId, scopeId);
  assert.deepEqual(patch.structures[0].nativeParallelPresentation.sourcePlacements[0].sourceSpanIds,
    flow.question[1].sourceSpanIds);
  assert.deepEqual(result.renderedFlow.question[2], flow.question[2]);
});

test("a code crop rejects a forged root owner or sibling owner despite an exact glyph receipt", async () => {
  const { record, flow, row } = cropFixture();
  const [patch] = await compileParallelTablePatches([row], flow, record, { writeCrop });
  for (const forgedScope of [questionId, otherScope]) {
    const forged = structuredClone(patch);
    forged.scopeId = forgedScope;
    forged.structures[0].ownerQuestionId = forgedScope;
    forged.items[0].canonicalOwnerId = forgedScope;
    if (forgedScope === questionId) delete forged.items[0].leafId;
    else forged.items[0].leafId = forgedScope;
    assert.throws(() => applyPatches(record, flow, envelope(flow, forged)), /protected source position/);
  }
});

test("a code crop refuses printed line numbers, inline slots and embedded response segments", async () => {
  for (const protectedLine of [
    { printedLineNumber: 1 },
    { slotIds: ["PSEUDOCODE_SLOT_03"] },
    { parts: [{ type: "response", areaId: `${scopeId}::inline-blank-1` }] },
  ]) {
    const { record, flow, row } = cropFixture();
    const [patch] = await compileParallelTablePatches([row], flow, record, { writeCrop });
    Object.assign(flow.question[1].lines[0], protectedLine);
    assert.throws(() => applyPatches(record, flow, envelope(flow, patch)), /protected source position/);
    await assert.rejects(compileParallelTablePatches([row], flow, record, { writeCrop }), /editable or numbered code/);
  }
});

function tableFixture() {
  const { record, add, proof } = fixture();
  const nodeId = questionId + "::GRID::2:grid:0";
  const node = {
    nodeId, nodeType: "TABLE", ownerQuestionId: scopeId, sourcePdfSha256: fileHash, sourcePageNumbers: [page], sourceBbox: box([30, 30, 110, 90]),
    rowCount: 2, columnCount: 2, responseAreaId: `${scopeId}::grid-1`,
    rows: [
      { rowIndex: 0, cells: [
        { rowIndex: 0, columnIndex: 0, rowSpan: 1, colSpan: 1, editable: false, text: "Score", bbox: box([30, 30, 70, 60]) },
        { rowIndex: 0, columnIndex: 1, rowSpan: 1, colSpan: 1, editable: false, text: "Name", bbox: box([70, 30, 110, 60]) },
      ] },
      { rowIndex: 1, cells: [
        { rowIndex: 1, columnIndex: 0, rowSpan: 1, colSpan: 1, editable: true, text: "", bbox: box([30, 60, 70, 90]),
          responseAreaId: `${scopeId}::grid-1`, sourceSpanIds: [] },
        { rowIndex: 1, columnIndex: 1, rowSpan: 1, colSpan: 1, editable: false, text: "", bbox: box([70, 60, 110, 90]) },
      ] },
    ],
  };
  record.content.subQuestionStructure[0].semanticNodes.push(node);
  const table = add({ nodeId, type: "table" }, [30, 30, 110, 90]);
  const label = add({ type: "text", text: "Index" }, [10, 40, 27, 50]);
  const number = add({ type: "text", text: "1" }, [10, 72, 17, 82]);
  const flow = { question: [table, label, number] };
  const texts = (item, index) => [{
    item, index, sourceWords: [{ text: item.text, bbox: Object.values(item.bbox), location: [1, index, 0] }],
  }];
  const row = { ...proof, kind: "ROW_LABELS", table: { index: 0, item: table },
    nativePathIndexes: [1, 2], rows: [{ rowIndex: 0, texts: texts(label, 1) }, { rowIndex: 1, texts: texts(number, 2) }] };
  return { record, flow, row, node };
}

test("outside index labels preserve every fixed value, blank cell and editable field flag", async () => {
  const { record, flow, row, node } = tableFixture();
  const [patch] = await compileParallelTablePatches([row], flow, record);
  const derived = patch.structures[0];
  assert.equal(derived.responseAreaId, node.responseAreaId);
  assert.deepEqual(derived.rows.map(row => row.cells.slice(1)), node.rows.map(row => row.cells));
  assert.deepEqual(derived.rows.map(row => [row.cells[0].text, row.cells[0].borderless, row.cells[0].editable]),
    [["Index", true, false], ["1", true, false]]);
  assert.doesNotThrow(() => applyPatches(record, flow, envelope(flow, patch)));
});

test("a static crop cannot hide a source table's editable blank", async () => {
  const { record, flow, row } = tableFixture();
  const proof = { ...row, kind: "SOURCE_FIGURE", figureMode: "POINTER_WITH_TABLE", label: "Printed array",
    bindings: [row.table], geometry: { bbox: [29, 29, 112, 92], contentBbox: [30, 30, 110, 90], pathIndexes: [2] } };
  await assert.rejects(compileParallelTablePatches([proof], flow, record, { writeCrop }), /cannot absorb table response fields/);
});

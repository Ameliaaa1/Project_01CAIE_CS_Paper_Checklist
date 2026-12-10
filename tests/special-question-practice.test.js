"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { applyPracticePatches, digest } = require("../src/retrieval/specialQuestionPractice");

const questionId = "PRACTICE-FIXTURE";
const fillScopeId = questionId + "-A";
const loopScopeId = questionId + "-B";
const otherScopeId = questionId + "-C";
const nodeId = fillScopeId + "::KMAP::4:2";
const sourceHash = "a".repeat(64);
const page = 4;
const box = (xMin, yMin, xMax, yMax) => ({ xMin, yMin, xMax, yMax });

function fixture({ legacy = false, prefilled = false } = {}) {
  const record = {
    identity: { questionId },
    sourceReferences: { questionPaper: { fileHash: sourceHash, pages: [page] } },
    content: { subQuestionStructure: [
      { questionId, physicalPages: [page] },
      { questionId: fillScopeId, physicalPages: [page], hierarchyPath: ["a"] },
      { questionId: loopScopeId, physicalPages: [page], hierarchyPath: ["b"] },
      { questionId: otherScopeId, physicalPages: [page], hierarchyPath: ["c"] },
    ] },
  };
  const fillOwner = prefilled ? questionId : fillScopeId;
  const fillArea = prefilled ? null : legacy ? "table-response-1" : fillScopeId + "::inferred-response-1";
  const loopAreaId = loopScopeId + "::visual-response-1";
  const gridBox = box(72, 72, 230, 153);
  const bodyBox = box(110, 97, 230, 153);
  const sourceTableId = questionId + "::GRID::4:grid:0";
  const sourceCropId = questionId + "::VISUAL_PRACTICE_PDF::4:old";
  const identifier = prefilled ? questionId + "::KMAP::4:2" : nodeId;
  const item = (leaf, type, extras = {}) => ({ leafId: leaf, scope: "leaf", type, page, ...extras });
  const owned = (type, extras) => item(prefilled ? loopScopeId : fillScopeId, type,
    { ...(prefilled && { scope: "sharedContext" }), ...extras });
  const cells = Array.from({ length: 8 }, (_, index) => {
    const r = Math.floor(index / 4), c = index % 4;
    return { rowIndex: r, columnIndex: c, value: prefilled ? String(index % 2) : "", editable: !prefilled,
      bbox: box(110 + 30 * c, 97 + 28 * r, 140 + 30 * c, 125 + 28 * r),
      ...(legacy && { draftIdentity: [sourceTableId, r + 1, c + 1] }) };
  });
  const table = {
    nodeId: sourceTableId, nodeType: "TABLE", projectionRole: "SOURCE_GRID", ownerQuestionId: fillOwner,
    sourceOwning: false, sourcePdfSha256: sourceHash, sourcePageNumbers: [page], sourceBbox: bodyBox,
    rowCount: 3, columnCount: 5, ...(legacy && { responseAreaId: fillArea }),
    rows: [{ rowIndex: 0, cells: [{ rowIndex: 0, columnIndex: 0, editable: false, text: "00 01 11 10" }] },
      ...[1, 2].map(n => ({ rowIndex: n, cells: cells.slice((n - 1) * 4, n * 4).map(c => ({
        rowIndex: c.rowIndex + 1, columnIndex: c.columnIndex + 1, editable: legacy, text: c.value, bbox: { ...c.bbox },
      })) }))],
  };
  const priorDrawing = {
    nodeId: sourceCropId, nodeType: "VISUAL_PRACTICE_PDF", projectionRole: "NATIVE_DRAWING_SCAFFOLD",
    ownerQuestionId: loopScopeId, sourceOwning: false, sourcePdfSha256: sourceHash, sourcePageNumbers: [page],
    sourceBbox: gridBox, nativeGridReference: { nodeId: sourceTableId },
  };
  const flow = { question: [
    owned("text", { text: prefilled ? "The Karnaugh map (K-map) represents a logic circuit with three inputs."
      : "Complete the Karnaugh map (K-map) for the given truth table.", bbox: box(72, 39, 390, 54) }),
    item(fillScopeId, "code", { text: "A.B.C", bbox: box(115, 55, 151, 66), lines: [{ text: "A.B.C" }] }),
    owned("text", { text: "BC", sourceSpanIds: ["4:3:0:0:0"], bbox: box(95, 76, 108, 86) }),
    prefilled ? { type: "table", canonicalOwnerId: questionId, scope: "sharedContext", page,
      nodeId: sourceTableId, bbox: bodyBox } : item(fillScopeId, "table", { nodeId: sourceTableId, bbox: bodyBox }),
    ...(!legacy && !prefilled ? [item(fillScopeId, "response", { responseType: "inferred_text_response_area",
      areaId: fillArea, bbox: null })] : []),
    item(loopScopeId, "heading", { label: "(b)", marks: 2, bbox: box(72, 164, 86, 176) }),
    item(loopScopeId, "text", { text: "Draw loop(s) around appropriate group(s) in the K-map to produce an optimal sum-of-products.",
      bbox: box(92, 164, 525, 181) }),
    prefilled ? item(loopScopeId, "drawingResponse", { nodeId: sourceCropId, bbox: gridBox, areaId: loopAreaId })
      : item(loopScopeId, "response", { responseType: "visual_response_area", areaId: loopAreaId, bbox: null }),
    item(otherScopeId, "response", { responseType: "answer_line", bbox: box(94, 204, 500, 217),
      areaId: otherScopeId + "::answer-line-1" }),
  ] };
  const prior = { renderedFlow: flow, structures: [table, ...(prefilled ? [priorDrawing] : [])], changedStructures: [] };
  const grid = { nodeId: identifier, nodeType: "KMAP_PRACTICE", projectionRole: "NATIVE_KARNAUGH_MAP",
    sourceOwning: false, ownerQuestionId: fillOwner, sourcePdfSha256: sourceHash,
    sourcePageNumbers: [page], sourcePageNumber: page, sourceBbox: gridBox, sourceBodyBbox: bodyBox,
    nativePdfDrawingIndexes: [7, 8, 9, 10, 11], prefilled, fillScopeId: prefilled ? null : fillScopeId,
    loopScopeId, fillAreaId: fillArea, loopAreaId, rowAxis: "A", columnAxis: "BC",
    rowLabels: ["0", "1"], columnLabels: ["00", "01", "11", "10"], cells };
  const loopHeadingIndex = legacy || prefilled ? 4 : 5;
  const loopCueIndex = loopHeadingIndex + 1;
  const loopIndex = loopCueIndex + 1;
  const base = { nodeId: identifier, fillCueIndex: 0, loopHeadingIndex, loopCueIndex };
  const mainItem = prefilled ? { type: "kmapGrid", scope: "sharedContext", nodeId: identifier,
    canonicalOwnerId: questionId, bbox: gridBox, page }
    : item(fillScopeId, "kmapGrid", { nodeId: identifier, bbox: gridBox, areaId: fillArea });
  const loopItem = item(loopScopeId, "kmapLoop", { nodeId: identifier, bbox: gridBox, areaId: loopAreaId,
    fillScopeId: grid.fillScopeId });
  const bind = (patch, role) => {
    patch.removeBindings = patch.remove.map(index => ({ index, sha256: digest(flow.question[index]) }));
    patch.kmapBinding = { ...base, role, sourcePlacements: patch.removeBindings.map(b => ({
      ...b, type: flow.question[b.index].type,
    })) };
    return patch;
  };
  const gridPatch = bind({
    scopeId: fillOwner, page, at: 2, remove: legacy || prefilled ? [2, 3] : [2, 3, 4],
    items: [mainItem], structures: [grid],
  }, "GRID");
  const loopPatch = bind({ scopeId: loopScopeId, page, at: loopIndex, remove: [loopIndex],
    items: [loopItem], structures: [] }, "LOOP");
  const row = { questionId, pdfSha256: sourceHash, baseFlowSha256: digest(flow), patches: [gridPatch, loopPatch] };
  return { record, prior, row, grid, gridPatch, loopPatch, bind, loopHeadingIndex, loopCueIndex };
}

test("practice overlay preserves prior nodes and exact unedited flow while installing both K-map peers", () => {
  const { record, prior, row, grid } = fixture();
  const before = JSON.stringify({ record, prior, row });
  const result = applyPracticePatches(record, prior, row);
  assert.equal(JSON.stringify({ record, prior, row }), before);
  assert.equal(result.structures.length, prior.structures.length + 1);
  assert.equal(result.structures[0], prior.structures[0]);
  assert.deepEqual(result.changedStructures, [grid]);
  assert.deepEqual(result.renderedFlow.question.filter(item => !item.type.startsWith("kmap")),
    prior.renderedFlow.question.filter((_, index) => !row.patches.some(patch => patch.remove.includes(index))));
  const [fill, loop] = result.renderedFlow.question.filter(item => item.type.startsWith("kmap"));
  assert.equal(fill.areaId, fillScopeId + "::inferred-response-1");
  assert.equal(loop.areaId, loopScopeId + "::visual-response-1");
  assert.equal(fill.nodeId, loop.nodeId);
  assert.deepEqual(grid.cells.map(cell => [cell.rowIndex, cell.columnIndex, cell.value, cell.editable]),
    [[0, 0, "", true], [0, 1, "", true], [0, 2, "", true], [0, 3, "", true],
     [1, 0, "", true], [1, 1, "", true], [1, 2, "", true], [1, 3, "", true]]);
});

test("the given map retains fixed values and the editable prior-table variant retains its draft identities", () => {
  for (const variant of [{ legacy: true }, { prefilled: true }]) {
    const { record, prior, row, grid } = fixture(variant);
    assert.doesNotThrow(() => applyPracticePatches(record, prior, row));
    if (variant.legacy) {
      assert.equal(grid.fillAreaId, "table-response-1");
      assert.deepEqual(grid.cells.map(cell => cell.draftIdentity.slice(1)),
        [[1, 1], [1, 2], [1, 3], [1, 4], [2, 1], [2, 2], [2, 3], [2, 4]]);
    } else {
      assert.equal(grid.fillScopeId, null);
      assert.equal(grid.fillAreaId, null);
      assert.deepEqual(grid.cells.map(cell => cell.value), ["0", "1", "0", "1", "0", "1", "0", "1"]);
      assert.ok(grid.cells.every(cell => !cell.editable));
    }
  }
});

test("practice extension rejects stale baseline, PDF and independent source-placement hashes", () => {
  for (const mutate of [
    ({ row }) => { row.baseFlowSha256 = "0".repeat(64); },
    ({ row }) => { row.pdfSha256 = "0".repeat(64); },
    ({ gridPatch }) => { gridPatch.removeBindings[0].sha256 = "0".repeat(64); },
    ({ gridPatch }) => { gridPatch.kmapBinding.sourcePlacements[0].sha256 = "0".repeat(64); },
  ]) {
    const context = fixture();
    mutate(context);
    assert.throws(() => applyPracticePatches(context.record, context.prior, context.row),
      /source identity|source placement changed|invalid linked Karnaugh map/);
  }
});

test("K-map patches reject unrelated code, invalid cue ordering and loop responses borrowed from another leaf", () => {
  for (const mutate of [
    ({ gridPatch, bind }) => {
      gridPatch.remove.unshift(1);
      bind(gridPatch, "GRID");
    },
    ({ loopPatch, loopCueIndex }) => { loopPatch.kmapBinding.fillCueIndex = loopCueIndex; },
    ({ row, prior, loopPatch, bind }) => {
      prior.renderedFlow.question[loopPatch.at].leafId = otherScopeId;
      row.baseFlowSha256 = digest(prior.renderedFlow);
      bind(loopPatch, "LOOP");
    },
    ({ loopPatch, grid }) => {
      grid.loopAreaId = loopScopeId + "::another-visual-response";
      loopPatch.items[0].areaId = grid.loopAreaId;
    },
  ]) {
    const context = fixture();
    mutate(context);
    assert.throws(() => applyPracticePatches(context.record, context.prior, context.row),
      /protected source|invalid linked Karnaugh map/);
  }
});

test("K-map editable cells cannot migrate to duplicate or out-of-grid positions", () => {
  for (const mutate of [
    ({ grid }) => { grid.cells[0].columnIndex = grid.cells[1].columnIndex; },
    ({ grid }) => { grid.cells[0].bbox = box(1, 1, 20, 19); },
    ({ grid }) => { grid.cells[0].value = "2"; },
  ]) {
    const { record, prior, row, grid } = fixture();
    mutate({ grid });
    assert.throws(() => applyPracticePatches(record, prior, row), /invalid linked Karnaugh map/);
  }
});

test("a fill grid must replace its exact original response and preserve any already editable source table", () => {
  for (const mutate of [
    ({ gridPatch, bind }) => {
      gridPatch.remove.pop();
      bind(gridPatch, "GRID");
    },
    ({ grid, gridPatch }) => {
      grid.fillAreaId = fillScopeId + "::different-inferred-response";
      gridPatch.items[0].areaId = grid.fillAreaId;
    },
    ({ prior }) => { prior.structures[0].rows[1].cells[0].editable = true; },
  ]) {
    const context = fixture();
    mutate(context);
    assert.throws(() => applyPracticePatches(context.record, context.prior, context.row));
  }
});

test("an editable map requires wholly editable rectangular data cells and proved legacy draft keys", () => {
  for (const mutate of [
    ({ grid }) => { grid.prefilled = true; },
    ({ grid }) => { grid.cells[0].editable = false; grid.cells[0].value = "0"; },
    ({ grid }) => { grid.cells[0].bbox = grid.cells[1].bbox; },
    ({ grid }) => { grid.cells[0].draftIdentity = ["unknown-grid", 1, 1]; },
    ({ grid }) => { grid.nativePdfDrawingIndexes = []; },
  ]) {
    const context = fixture();
    mutate(context);
    assert.throws(() => applyPracticePatches(context.record, context.prior, context.row));
  }
  const preserved = fixture({ legacy: true });
  preserved.grid.cells[0].draftIdentity = [...preserved.grid.cells[1].draftIdentity];
  assert.throws(() => applyPracticePatches(preserved.record, preserved.prior, preserved.row));
});

test("the filled original map must retain the printed fixed grid and its exact previous drawing reference", () => {
  for (const mutate of [
    ({ grid }) => { grid.cells[0].value = "1"; },
    ({ prior }) => { prior.structures[1].nativeGridReference.nodeId = questionId + "::OTHER::5:0"; },
    ({ prior }) => { prior.structures[0].sourcePdfSha256 = "0".repeat(64); },
  ]) {
    const context = fixture({ prefilled: true });
    mutate(context);
    assert.throws(() => applyPracticePatches(context.record, context.prior, context.row));
  }
});

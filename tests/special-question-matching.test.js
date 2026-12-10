"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { applyPatches, flowDigest } = require("../src/retrieval/specialQuestionOverlay");
const { compileMatchingPatches } = require("../src/ingestion/specialQuestionMatching");

const bbox = ([xMin, yMin, xMax, yMax]) => ({ xMin, yMin, xMax, yMax });
const questionId = "0478-M20-QP-12-Q1";
const scopeId = questionId + "-A";
const questionPdf = "/textbook_syllabus/pastpaper/paper.pdf";
const pdfSha256 = "a".repeat(64);

function fixture() {
  const record = {
    identity: { questionId },
    sourceReferences: { questionPaper: { url: questionPdf, fileHash: pdfSha256, pages: [2] } },
    content: { subQuestionStructure: [{ questionId, semanticNodes: [] }, { questionId: scopeId, physicalPages: [2] }] },
  };
  const add = (item, coordinates) => ({
    ...item, bbox: bbox(coordinates), leafId: scopeId, scope: "leaf", page: 2,
  });
  const instruction = add({ type: "text", text: "Draw one line from each expression to its result.",
    sourceSpanIds: ["2:1:0:0:0"] }, [30, 5, 200, 17]);
  const header = add({ type: "text", text: "Expression Result" }, [45, 26, 252, 38]);
  const option = (side, order, text, coordinates, code = false) => ({
    id: `p2:${side}:${order}`, order, text, code, bbox: coordinates,
    drawingSeqnos: [order + 4], lines: [{ text }],
    anchor: [coordinates[side === "left" ? 2 : 0], (coordinates[1] + coordinates[3]) / 2],
  });
  const options = {
    left: [
      option("left", 0, "Number ← Number + 1", [36, 45, 136, 80], true),
      option("left", 1, "Second expression", [36, 91, 136, 126]),
    ],
    right: [
      option("right", 0, "1", [185, 45, 252, 80]),
      option("right", 1, "2", [185, 91, 252, 126]),
    ],
  };
  const labels = [...options.left, ...options.right].map(item => add({ type: "text", text: item.text }, item.bbox));
  const response = add({ type: "response", responseType: "visual_response_area", areaId: scopeId + "::visual-response-1" },
    [32, 40, 256, 130]);
  const flow = { question: [instruction, header, ...labels, response] };
  const row = {
    status: "CONFIRMED_SOURCE_OPTIONS", questionId, scopeId, questionPdf, pdfSha256, pages: [2], page: 2,
    instruction, instructionIndex: 0, sourceBbox: [36, 45, 252, 126], printedConnectors: [],
    sourceAreas: [{ ...response, at: 6 }], headings: ["Expression", "Result"], options,
    cardinality: { side: "left", limit: 1 },
  };
  return { record, flow, row };
}

test("matching keeps the printed prompt, order, vector glyphs, and original visual area identity", () => {
  const { record, flow, row } = fixture();
  const [patch] = compileMatchingPatches([row], flow, record);
  assert.equal(patch.at, 1);
  assert.deepEqual(patch.remove, [1, 2, 3, 4, 5, 6]);
  assert.equal(patch.items[0].areaId, row.sourceAreas[0].areaId);
  assert.equal(patch.items[0].type, "matchingResponse");
  assert.deepEqual(patch.items[0].sides.map(side => side.options.map(option => option.text)), [
    ["Number ← Number + 1", "Second expression"], ["1", "2"],
  ]);
  assert.equal(patch.items[0].limit, 1);
  assert.equal(patch.items[0].limitSide, "left");
  assert.equal(patch.items[0].sides[0].options[0].code, true);
});

test("matching preserves written-answer lines below the separately proved option geometry", () => {
  const { record, flow, row } = fixture();
  row.sourceAreas = [];
  flow.question[6] = {
    ...flow.question[6], responseType: "answer_line", areaId: scopeId + "::answer-line-1",
    bbox: bbox([36, 153, 252, 167]),
  };
  row.otherResponses = [{ ...flow.question[6], at: 6 }];
  const [patch] = compileMatchingPatches([row], flow, record);
  assert.deepEqual(patch.remove, [1, 2, 3, 4, 5]);
  assert.match(patch.items[0].areaId, /::matching:2:45$/);
  assert.equal(flow.question[6].areaId, scopeId + "::answer-line-1");
});

test("matching fails closed on changed source identity, label bounds, and replacement scope", () => {
  const { record, flow, row } = fixture();
  assert.throws(() => compileMatchingPatches([{ ...row, pdfSha256: "0".repeat(64) }], flow, record), /source PDF/);
  assert.throws(() => compileMatchingPatches([{ ...row, sourceBbox: [36, 45, 205, 126] }], flow, record), /source box/);
  flow.question[6] = { ...flow.question[6], leafId: questionId + "-B" };
  assert.throws(() => compileMatchingPatches([row], flow, record), /another scope/);
});

test("the runtime whitelist preserves the genuine response and rejects cross-scope matching or drawing", () => {
  const { record, flow, row } = fixture();
  const [patch] = compileMatchingPatches([row], flow, record);
  const candidate = { questionId, pdfSha256, baseFlowSha256: flowDigest(flow), patches: [patch] };
  assert.doesNotThrow(() => applyPatches(record, flow, candidate));
  const changed = mutate => {
    const copy = structuredClone(candidate);
    mutate(copy.patches[0]);
    return copy;
  };
  assert.throws(() => applyPatches(record, flow, changed(p => { p.items[0].areaId = scopeId + "::other"; })), /original response ID/);
  assert.throws(() => applyPatches(record, flow, changed(p => { p.at = 0; p.remove.push(0); })), /protected source position/);
  assert.throws(() => applyPatches(record, flow, changed(p => { p.items[0].sides[0].options[0].bbox.xMin = -500; })), /matching options/);
  const drawing = changed(p => {
    p.at = 6;
    p.remove = [6];
    const area = p.items[0];
    p.items = [{ ...area, type: "drawingResponse", nodeId: scopeId + "::scaffold" }];
    p.structures = [{
      nodeId: scopeId + "::scaffold", nodeType: "VISUAL_PRACTICE_PDF", ownerQuestionId: scopeId,
      sourcePdfSha256: "0".repeat(64), sourcePageNumbers: [2], sourceBbox: area.bbox,
      nativePdfDrawingIndexes: [2], visualAsset: `crops/${pdfSha256}.png`, assetSha256: pdfSha256,
    }];
  });
  assert.throws(() => applyPatches(record, flow, drawing), /bound drawing scaffold/);
  drawing.patches[0].structures[0].sourcePdfSha256 = pdfSha256;
  assert.doesNotThrow(() => applyPatches(record, flow, drawing));
});

"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { compileBatch1FormulaCodePatches } = require("../src/ingestion/sitewideBatch1FormulaCode");
const { applySitewideBatch1Patches, digest } = require("../src/retrieval/sitewideBatch1Overlay");

const box = (xMin, yMin, xMax, yMax) => ({ xMin, yMin, xMax, yMax });
const pdf = (storageKey, page, fileHash) => ({ storageKey, url: "/textbook_syllabus/" + storageKey, pages: [page], fileHash });
const qp = (season, filename, page, hash) => pdf("pastpaper/caie-as-a-level-9618/" + season + "/" + filename, page, hash);

function fixture(questionId, scopeId, source, question, structures = [], markScheme) {
  return {
    record: {
      identity: { questionId },
      sourceReferences: { questionPaper: source, ...(markScheme && { markScheme: markScheme.source }) },
      content: { subQuestionStructure: [{ questionId: scopeId, physicalPages: source.pages, ...(markScheme && { markScheme: markScheme.bound }) }] },
    },
    prior: { renderedFlow: { question }, structures, changedStructures: [] },
  };
}

async function build({ record, prior }, options = {}) {
  const compiled = await compileBatch1FormulaCodePatches(record, prior, options);
  const row = {
    questionId: record.identity.questionId, pdfSha256: record.sourceReferences.questionPaper.fileHash,
    baseFlowSha256: digest(prior.renderedFlow), ...compiled,
    patches: compiled.patches.map(patch => ({ ...patch, removeBindings: patch.remove.map(index => ({
      index, sha256: digest(prior.renderedFlow.question[index]),
    })) })),
  };
  return { row, updated: applySitewideBatch1Patches(record, prior, row) };
}

test("filled Q8 overlines and separately bound mark-scheme working keep the source arguments and scopes", async () => {
  const id = "9618-W22-QP-32-Q8";
  const scope = id + "-C";
  const source = qp("2022 Oct Nov", "9618_w22_qp_32.pdf", 7, "16771c5c9910deb8f5d4691fed5df35a75d582016ae2ccd5a2b97733a75519dd");
  const ms = qp("2022 Oct Nov", "9618_w22_ms_32.pdf", 12, "0101b4e01cd790f81329b7c1e65662f5586fb729edaabcf4c62b9ad9586e0125");
  const proofText = "(A.B).(A.C).(B.D)";
  const sourceItem = { type: "text", scope: "leaf", leafId: scope, page: 7, text: proofText,
    bbox: box(255.18, 585.21, 340.1, 600.46), sourceSpanIds: ["7:12:0:0:0"] };
  const working = { type: "PARAGRAPH", bbox: [127.14, 171.343, 246.912, 272.166],
    lines: [proofText, "(A.B) + (A.C) + (B.D) [1]", " _  _       _", "(A.B) + (A.C) + (B.D) [1]", " _    _", " A. (B + C) + B.D [1]"]
      .map(text => ({ text })) };
  const marks = { source: ms, bound: { entries: [{ normalizedReference: "8(c)", id: "native-entry",
    parts: [{ page: 12, answerBbox: [121.793, 74.28, 734.573, 278.29], blocks: [working] }] }] } };
  const input = fixture(id, scope, source, [sourceItem], [], marks);
  const assetSha256 = "a".repeat(64);
  const { row, updated } = await build(input, { writeCrop: async () => ({ visualAsset: "crops/" + assetSha256 + ".png", assetSha256 }) });
  const overlines = updated.structures[0].nativeFormula.physicalLines[0].overlines;
  assert.equal(overlines.length, 7);
  assert.ok(overlines.every(bar => bar.kind === "FILLED_RECT_OVERLINE"));
  assert.deepEqual(overlines.map(bar => bar.pathIndex).sort((a, b) => a - b), [7, 8, 9, 10, 11, 12, 13]);
  assert.equal(updated.renderedFlow.question[0].type, "formulaFigure");
  assert.equal(updated.batch1MarkScheme[0].page, 12);
  assert.equal(updated.batch1MarkScheme[0].partBlockSha256, digest(working));
  const bad = structuredClone(row);
  bad.markScheme[0].bbox[0] = 10;
  assert.throws(() => applySitewideBatch1Patches(input.record, input.prior, bad), /official scheme crop/);
  assert.equal(input.record.content.subQuestionStructure[0].markScheme, marks.bound);
});

test("SearchValue restores only the fixed comma and leaves the original slot object and owner intact", async () => {
  const id = "9618-W22-QP-41-Q3";
  const scope = id + "-C";
  const source = qp("2022 Oct Nov", "9618_w22_qp_41.pdf", 9, "9d89d836ed79f2a1714c3c035a8d3a8059b881c79bf2e4eb0dd7437623850746");
  const slot = { type: "response", areaId: scope + "::pseudocode-slot-3", bbox: box(333, 490, 369, 505) };
  const target = { text: "RETURN SearchValue(ArrayNodes[ 0], ValueToFind)", bbox: box(134.55, 490, 488.06, 509.18),
    parts: [{ type: "text", text: "RETURN SearchValue(ArrayNodes[" }, slot,
      { type: "text", text: "0], ValueToFind)", bbox: box(382.46, 490.47, 488.06, 509.18) }] };
  const header = { text: "FUNCTION SearchValue(Root: INTEGER,", bbox: box(94.96, 139.42, 332.59, 158.13) };
  const item = { type: "code", scope: "leaf", leafId: scope, page: 9, text: [header.text, target.text].join("\n"),
    bbox: box(94.94, 139.42, 497.97, 639.2), lines: [header, target] };
  const input = fixture(id, scope, source, [item]);
  const { updated } = await build(input);
  const [, line] = updated.renderedFlow.question[0].lines;
  assert.equal(line.indentPdfPoints, 39.6);
  assert.equal(line.parts[1], slot);
  assert.equal(line.parts[2].text, ", 0], ValueToFind)");
  assert.equal(line.restoredFixedPunctuation.text, ",");
  const bad = structuredClone(input);
  bad.record.sourceReferences.questionPaper.fileHash = "0".repeat(64);
  await assert.rejects(compileBatch1FormulaCodePatches(bad.record, bad.prior), /Original PDF does not match/);
});

test("Dequeue binds merged lines to the existing draft node and only the source-proved full-line slot widens", async () => {
  const id = "9618-S23-QP-31-Q11";
  const scope = id + "-B";
  const source = qp("2023 May June", "9618_s23_qp_31.pdf", 11, "bf8defaaaca6593f2e2ff3091793d2582a7db9e6ba5578f819c1ddf39e37e0c3");
  const nodeId = id + "::PSEUDOCODE_AST::00132";
  const header = { type: "code", scope: "leaf", leafId: scope, page: 11, bbox: box(94.97, 100.41, 299.57, 132.13),
    lines: [{ bbox: box(94.97, 100.41, 299.57, 119.12), text: "FUNCTION Dequeue RETURNS STRING" },
      { bbox: box(114.77, 113.42, 253.37, 132.13), text: "DECLARE Item: STRING" }] };
  const editor = { type: "codeEditor", scope: "leaf", leafId: scope, nodeId, page: 11, bbox: box(116.849, 139.21, 545.387, 158.13) };
  const slot = "PSEUDOCODE_SLOT_03";
  const start = { text: "[BLANK_01] > 0 THEN", slotIds: ["PSEUDOCODE_SLOT_01"], bbox: editor.bbox };
  const full = { text: "[BLANK_03]", slotIds: [slot], bbox: box(135.1863, 191.2184, 544.8855, 206.2334),
    sourceTrace: [{ regionType: "answer_line", sourceGeometryVerified: true, width: 409.6992, bbox: box(135.1863, 191.2184, 544.8855, 206.2334) }] };
  const original = { nodeId, ownerQuestionId: scope, nodeType: "PSEUDOCODE_AST",
    orderedLines: [start, { text: "Item ← [BLANK_02]", bbox: box(134.57, 165.21, 544.85, 184.13) }, full,
      { text: "ENDFUNCTION", bbox: box(94.95, 373.45, 167.56, 392.17) }] };
  const input = fixture(id, scope, source, [header, editor], [original]);
  const { updated } = await build(input);
  const replacement = updated.structures.at(-1);
  assert.equal(replacement.draftNodeId, nodeId);
  assert.equal(updated.structures[0], original);
  assert.equal(updated.renderedFlow.question.length, 1);
  assert.equal(replacement.orderedLines[0].text, "FUNCTION Dequeue RETURNS STRING");
  assert.deepEqual(replacement.orderedLines[4].slotWidthsPt, { [slot]: 409.7 });
  assert.equal(replacement.orderedLines[2].slotWidthsPt, undefined);
});

test("three arithmetic operands are matched to the original digit columns", async () => {
  const id = "9618-S24-QP-11-Q7";
  const source = qp("2024 May June", "9618_s24_qp_11.pdf", 15, "2e39e6c2ee1e65d621df71b4b7fbe41a16f1e4ed8e252fb1612a6d14b13de063");
  const text = { type: "text", leafId: id, page: 15, text: "1 0 0 1 1 1 1 0", bbox: box(164.55, 95.83, 279.65, 119.79) };
  const prepared = { type: "arithmetic", scope: "parent", canonicalOwnerId: id, page: 15,
    nodeId: id + "::ARITHMETIC_WORKING::15", bbox: box(149.0387, 121.8269, 279.6466, 254.8769) };
  const original = { nodeId: prepared.nodeId, ownerQuestionId: id, sourceBbox: prepared.bbox,
    operandA: "01100001", operandB: "00011001", operator: "+" };
  const input = fixture(id, id, source, [text, prepared], [original]);
  const { updated } = await build(input);
  assert.equal(updated.renderedFlow.question.length, 1);
  assert.deepEqual(updated.structures.at(-1).operands, ["10011110", "01100001", "00011001"]);
});

test("private-use bullets restore original distinct lines while retaining bold source words", async () => {
  const id = "9618-S25-QP-23-Q7";
  const source = qp("2025 May June", "9618_s25_qp_23.pdf", 14, "598eed30b0b8138239f5173655d0579126227ea4d371402c9220e9b020c716ea");
  const prepared = { type: "table", scope: "parent", canonicalOwnerId: id, page: 14,
    nodeId: id + "::GRID::14:grid:1", bbox: box(72.5087, 246.082, 545.5195, 407.2514) };
  const rich = [
    { text: "• called with two parameters:\n1. loyalty points of type INTEGER 2. last visit date of type DATE\n• change the loyalty points:\n\uF0A1 increase by " },
    { text: "four", bold: true },
    { text: " if the last visit date and the current date are in the same month \uF0A1 otherwise increase by one\n• change the last visit date to the current date\n• the changed values must be available to the code that follows the call to UpdateVisit()" },
  ];
  const cell = { text: rich.map(run => run.text).join(""), runs: rich, editable: false,
    bbox: box(171.7838, 268.7592, 545.5195, 407.2514) };
  const original = { nodeId: prepared.nodeId, ownerQuestionId: id, sourceBbox: prepared.bbox, rows: [{ cells: [cell] }] };
  const input = fixture(id, id, source, [prepared], [original]);
  const { updated } = await build(input);
  const result = updated.structures.at(-1).rows[0].cells[0];
  assert.equal(result.inlineList.length, 8);
  assert.equal(result.inlineList.filter(row => row.text.startsWith("○") && row.depth === 1).length, 2);
  assert.ok(result.inlineList[4].runs.some(run => run.bold && run.text === "four"));
  assert.doesNotMatch(result.text, /\uF0A1/u);
});

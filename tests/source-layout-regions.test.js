"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { nativeResponseBounds, questionPresentationRegions } = require("../src/ingestion/sourceLayoutRegions");

function item(text, xMin, yMin, xMax, yMax, tokenIndex, regionType = "content") {
  return { text, bboxTopLeft: [xMin, yMin, xMax, yMax], pageNumber: 1, blockIndex: 1,
    lineIndex: 0, spanIndex: 0, tokenIndex, regionType, x: xMin, y: 842 - yMax };
}
const cell = (rowIndex, columnIndex, bbox, properties = {}) => ({
  rowIndex, columnIndex, bbox, rowSpan: 1, colSpan: 1, ...properties,
});
const grid = (regionId, yMin) => ({
  regionId, rowCount: 2, columnCount: 3, bbox: [100, yMin, 400, yMin + 60], drawingIds: ["1:drawing:2"],
  cells: [
    cell(0, 0, [100, yMin, 200, yMin + 30]),
    cell(0, 1, [200, yMin, 400, yMin + 30], { colSpan: 2 }),
    cell(1, 0, [100, yMin + 30, 200, yMin + 60]),
    cell(1, 1, [200, yMin + 30, 300, yMin + 60], { crossed: true }),
    cell(1, 2, [300, yMin + 30, 400, yMin + 60]),
  ],
});

test("a source-backed answer table does not absorb the printed reference grid", () => {
  const items = [
    item("Use the reference table to complete the answer table.", 85, 70, 400, 87, 0),
    item("Label", 118, 407, 155, 420, 1),
    item("Numbers", 220, 407, 265, 420, 2),
    item("[7]", 160, 438, 182, 450, 3),
    item("[7]", 532, 470, 548, 485, 4),
  ];
  const geometry = { pages: [{
    pageNumber: 1, width: 595, height: 842, items,
    nativeTables: [grid("1:grid:reference", 100), grid("1:grid:answer", 400)],
  }] };
  const region = nativeResponseBounds(items, geometry, "structured_response_area");
  assert.equal(region.nativeRegionId, "1:grid:answer");
  assert.deepEqual([region.xMin, region.yMin, region.xMax, region.yMax], [100, 400, 400, 460]);
  const q = {
    id: "Q", pageStart: 1, pageEnd: 1, marker: { sourceSpanId: "1:1:0:0:0" },
    leafQuestions: [{ id: "Q-A", responseAreas: [{ id: "table", pageNumber: 1, source: { nativeRegionId: region.nativeRegionId } }] }],
  };
  const [answer] = questionPresentationRegions(q, null, geometry, "a".repeat(64));
  assert.equal(answer.ownerQuestionId, "Q-A");
  assert.equal(answer.projectionRole, "SOURCE_GRID");
  assert.equal(answer.sourceOwning, false);
  assert.equal(answer.rows[0].cells[1].colSpan, 2);
  assert.equal(answer.rows[1].cells[0].text, "[7]");
  assert.equal(answer.rows[1].cells[1].crossed, true);
  assert.equal(answer.rows[1].cells[1].editable, false);
  assert.equal(answer.rows[1].cells[2].editable, true);
});

test("the drawing response starts after its own prompt and ends above its score", () => {
  const items = [
    item("Draw a syntax diagram.", 110, 445, 310, 464, 0),
    item("[3]", 520, 600, 545, 615, 1),
  ];
  const geometry = { pages: [{ pageNumber: 1, width: 595, height: 842, items }] };
  const area = nativeResponseBounds(items, geometry, "visual_response_area");
  assert.equal(area.yMin, 467);
  assert.equal(area.yMax, 597);
  assert.equal(nativeResponseBounds(items.slice(0, 1), geometry, "visual_response_area"), null);
});

test("a blank drawing frame includes its printed terminal labels without consuming any prompt or score", () => {
  const items = [
    item("Draw a logic circuit.", 90, 405, 225, 421, 0),
    item("A", 66, 490, 77, 504, 1),
    item("B", 66, 630, 77, 644, 2),
    item("Y", 515, 537, 526, 551, 3),
    item("[5]", 525, 757, 546, 769, 4),
  ];
  const line = (drawingId, start, end) => ({
    drawingId, color: [0, 0, 0], items: [{ kind: "line", start, end }],
  });
  const frame = {
    drawingId: "1:drawing:0", color: [0, 0, 0], rect: [103, 459, 493, 729],
    items: [{ kind: "rect" }],
  };
  const page = {
    pageNumber: 1, width: 595, height: 842, items,
    drawings: [frame, line("1:drawing:1", [79, 497], [103, 497]),
      line("1:drawing:2", [79, 637], [103, 637]),
      line("1:drawing:3", [493, 544], [513, 544])],
  };
  const native = nativeResponseBounds(items, { pages: [page] }, "visual_response_area");
  assert.equal(native.detection, "native_drawing_canvas");
  assert.deepEqual([native.xMin, native.yMin, native.xMax, native.yMax], [64, 457, 528, 731]);
  assert.deepEqual(native.canvasPortLabels.map(({ text, side }) => [text, side]), [["A", "left"], ["B", "left"], ["Y", "right"]]);
  assert.ok(native.promptBottomY < native.yMin && native.yMax < native.scoreTopY);
  assert.deepEqual(native.sourceDrawingIds, ["1:drawing:0", "1:drawing:1", "1:drawing:2", "1:drawing:3"]);
  const labelledPrintedFigure = [...items, item("Printed content", 115, 525, 207, 540, 5)];
  const writtenFrame = nativeResponseBounds(labelledPrintedFigure, { pages: [{ ...page, items: labelledPrintedFigure }] }, "visual_response_area");
  assert.notEqual(writtenFrame?.detection, "native_drawing_canvas");
});

test("a drawing scaffold covers the printed entity boxes and carries source text spans", () => {
  const items = [
    { ...item("Complete the entity-relationship diagram.", 68, 291, 291, 307, 0), blockIndex: 1 },
    { ...item("PERSON", 112, 352, 154, 367, 0), blockIndex: 2 },
    { ...item("REGISTRATION", 392, 352, 439, 367, 0), blockIndex: 3 },
    { ...item("TEAM", 280, 425, 303, 440, 0), blockIndex: 4 },
    { ...item("[3]", 525, 486, 546, 501, 0), blockIndex: 5 },
  ];
  const drawings = [[82, 329, 213, 387], [361, 329, 488, 387], [242, 406, 352, 460]].map((rect, index) => ({
    drawingId: "1:drawing:" + index, color: [0, 0, 0], rect,
    items: [{ kind: "rect" }],
  }));
  const page = { pageNumber: 1, width: 595, height: 842, items, drawings };
  const area = nativeResponseBounds(items, { pages: [page] }, "visual_response_area");
  assert.equal(area.detection, "native_drawing_canvas");
  assert.equal(area.canvasKind, "ENTITY_RELATIONSHIP");
  assert.equal(area.sourceDrawingIds.length, 3);
  assert.deepEqual(area.canvasLabelSourceSpanIds, ["1:2:0:0:0", "1:3:0:0:0", "1:4:0:0:0"]);
  assert.equal(area.sourceSpanIds, undefined, "The canvas must not claim ownership of existing source text");
  assert.ok(area.yMax - area.yMin > 120);
  assert.ok(area.promptBottomY < area.yMin && area.yMax < area.scoreTopY);
  assert.equal(nativeResponseBounds(items, { pages: [{ ...page, drawings: [] }] }, "visual_response_area")?.canvasKind, undefined);
});

test("a compact labelled gate is cropped independently of the ruled answer table", async () => {
  const path = require("node:path");
  const { extractPdfGeometry } = require("../src/ingestion/pdfGeometry");
  const { sliceQuestionPaper } = require("../src/ingestion/questionSlicer");
  const source = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2019-Oct-Nov/0478_w19_qp_11.pdf");
  const geometry = await extractPdfGeometry(source, { presentationRegions: true });
  const questions = sliceQuestionPaper(geometry, { paperId: "0478_w19_qp_11" });
  const index = questions.findIndex(question => question.questionNumber === "7");
  assert.ok(index >= 0);
  const question = questions[index];
  const regions = questionPresentationRegions(question, questions[index + 1], geometry, "a".repeat(64));
  const gate = regions.find(node => node.semanticKind === "LOGIC_GATE");
  assert.equal(gate.ownerQuestionId, question.id + "-A");
  assert.equal(gate.sourceOwning, false);
  assert.equal(gate.sourceDrawingIds.length, 5);
  const table = regions.find(node => node.projectionRole === "SOURCE_GRID" && node.ownerQuestionId === gate.ownerQuestionId);
  assert.ok(gate.sourceBbox.yMax < table.sourceBbox.yMin);
  const canvas = regions.find(node => node.projectionRole === "NATIVE_DRAWING_CANVAS");
  const area = question.leafQuestions.find(leaf => leaf.id === question.id + "-C").responseAreas[0];
  assert.deepEqual(canvas.sourceBbox, area.bbox);
  assert.deepEqual([...area.source.canvasPortLabels.map(port => port.text)].sort(), ["P", "S", "T", "X"]);
  assert.ok(canvas.sourceBbox.yMax - canvas.sourceBbox.yMin > 275);
});

test("a vector component backed solely by an observed table cannot replace surrounding pre-release prose", () => {
  const items = [
    item("Task heading", 75, 60, 133, 74, 1),
    item("Reference", 112, 105, 155, 120, 2),
    item("Follow the instructions below.", 75, 300, 255, 314, 3),
  ];
  const page = {
    pageNumber: 1, width: 595, height: 842, items,
    nativeTables: [grid("1:grid:one", 100)],
    nativeVectorRegions: [
      { bbox: [40, 42, 505, 405], drawingIds: ["1:drawing:2"] },
      { bbox: [75, 450, 332, 600], drawingIds: ["1:drawing:3"] },
    ],
  };
  const question = {
    id: "Q", text: "Write a flowchart.", pageStart: 2, pageEnd: 2, marker: {},
    preReleaseContext: { sourcePages: [1] },
  };
  const regions = questionPresentationRegions(question, null, { pages: [page] }, "b".repeat(64));
  assert.deepEqual(regions.map(region => region.projectionRole), ["SOURCE_GRID"]);
});

test("an algorithm introduced without the word flowchart keeps its connected source diagram", async () => {
  const path = require("node:path");
  const { extractPdfGeometry } = require("../src/ingestion/pdfGeometry");
  const { sliceQuestionPaper } = require("../src/ingestion/questionSlicer");
  const source = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2022-Oct-Nov/0478_w22_qp_21.pdf");
  const geometry = await extractPdfGeometry(source, { presentationRegions: true });
  const questions = sliceQuestionPaper(geometry, { paperId: "0478_w22_qp_21" });
  const index = questions.findIndex(question => question.questionNumber === "4");
  assert.ok(index >= 0);
  const question = questions[index];
  const regions = questionPresentationRegions(question, questions[index + 1], geometry, "a".repeat(64));
  const diagram = regions.find(node => node.semanticKind === "FLOWCHART");
  assert.equal(diagram.sourcePageNumber, 12);
  assert.ok(diagram.sourceDrawingIds.length >= 30);
  assert.ok(regions.some(node => node.projectionRole === "SOURCE_GRID" && !node.sourcePageNumbers.includes(12)));
  assert.ok(!regions.some(node => node.projectionRole === "SOURCE_GRID" && node.sourcePageNumbers.includes(12)));
});

test("linked arrays remain one illustration between the printed introduction and instruction", async () => {
  const path = require("node:path");
  const { extractPdfGeometry } = require("../src/ingestion/pdfGeometry");
  const { sliceQuestionPaper } = require("../src/ingestion/questionSlicer");
  const source = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2022 Oct Nov/9618_w22_qp_21.pdf");
  const geometry = await extractPdfGeometry(source, { presentationRegions: true });
  const questions = sliceQuestionPaper(geometry, { paperId: "9618_w22_qp_21" });
  const index = questions.findIndex(question => question.questionNumber === "5");
  assert.ok(index >= 0);
  const question = questions[index];
  const regions = questionPresentationRegions(question, questions[index + 1], geometry, "a".repeat(64));
  const diagram = regions.find(node => node.semanticKind === "LINKED_ILLUSTRATION");
  const page = geometry.pages[diagram.sourcePageNumber - 1];
  const ids = new Set(diagram.sourceSpanIds);
  const labels = page.items.filter(token => ids.has([token.pageNumber, token.blockIndex, token.lineIndex, token.spanIndex, token.tokenIndex].join(":")))
    .map(token => token.text);
  assert.deepEqual(["Array1", "Array2", "Comment", "41", "42"].filter(label => !labels.includes(label)), []);
  assert.equal(labels.includes("Write"), false);
  assert.equal(labels.includes("illustrates"), false);
  assert.equal(regions.some(r => r.projectionRole === "SOURCE_GRID" && r.sourcePageNumbers.includes(diagram.sourcePageNumber)), false);
});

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

test("indexed native grid binds external headers and sequential index rail without consuming the first data row", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const path = require("node:path");
  const pdf = path.join(__dirname, "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2021 May June/9618_s21_qp_41.pdf");
  const geometry = await extractPdfGeometry(pdf);
  const questions = sliceQuestionPaper(geometry, { paperId: "9618_s21_qp_41" });
  const table = questionPresentationRegions(questions[0], questions[1], geometry, "source").find(
    node => node.projectionRole === "SOURCE_GRID" && node.nativeGridBbox && node.sourcePageNumbers[0] === 2);
  assert.ok(table);
  assert.deepEqual(table.rows[0].cells.map(cell => cell.text), ["Index", "data", "nextNode"]);
  assert.deepEqual(table.rows[1].cells.map(cell => cell.text), ["0", "1", "1"]);
  assert.equal(table.rows[0].isHeader, true);
  assert.deepEqual(table.rows.slice(1).map(row => row.cells[0].text), Array.from({ length: 10 }, (_, i) => String(i)));
  assert.ok(table.rows.slice(1).every(row => row.isHeader === false && row.cells[0].borderless));
});

test("native cell flow unwraps tight source prose while retaining gaps between descriptive entries", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const path = require("node:path");
  const pdf = path.join(__dirname, "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2024 Oct Nov/9618_w24_qp_41.pdf");
  const geometry = await extractPdfGeometry(pdf);
  const questions = sliceQuestionPaper(geometry, { paperId: "9618_w24_qp_41" });
  const q2 = questions.findIndex(q => q.questionNumber === "2");
  const regions = questionPresentationRegions(questions[q2], questions[q2 + 1], geometry, "source");
  const cell = regions.filter(node => node.projectionRole === "SOURCE_GRID")
    .flatMap(node => node.rows.flatMap(row => row.cells)).find(cell => /horse can jump/.test(cell.text));
  assert.ok(cell);
  assert.match(cell.text, /horse\n\nstores the maximum height/);
  assert.match(cell.text, /132\n\nstores the percentage chance/);
});

test("QBE grids bind the six side labels, original checkboxes, and the blank editable lattice", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const path = require("node:path");
  const pdf = path.join(__dirname, "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2019-May-June/0478_s19_qp_21.pdf");
  const geometry = await extractPdfGeometry(pdf);
  const paperId = "0478_s19_qp_21";
  const questions = sliceQuestionPaper(geometry, { paperId });
  const index = questions.findIndex(question => question.questionNumber === "5");
  assert.ok(index >= 0);
  const grids = questionPresentationRegions(questions[index], questions[index + 1], geometry, "source")
    .filter(node => node.projectionRole === "SOURCE_GRID" && node.sourcePageNumbers[0] === 13);
  assert.equal(grids.length, 2);
  const [reference, answer] = grids;
  const labels = ["Field:", "Table:", "Sort:", "Show:", "Criteria:", "or:"];
  for (const table of grids) {
    assert.equal(table.rowCount, 6);
    assert.equal(table.columnCount, 7);
    assert.deepEqual(table.rows.map(row => row.cells[0].text), labels);
    assert.equal(table.sourceDrawingIds.length, 90);
    assert.ok(table.rows.every(row => !row.isHeader && row.cells[0].rowHeader
      && row.cells[0].borderless && !row.cells[0].editable && row.cells[0].sourceSpanIds.length === 1
      && table.sourceSpanIds.includes(row.cells[0].sourceSpanIds[0])));
    assert.ok(table.sourceBbox.xMin < table.nativeGridBbox.xMin);
    assert.deepEqual(table.rows[3].cells.slice(1).map(cell => cell.controlType), Array(6).fill("checkbox"));
  }
  assert.equal(new Set([...reference.sourceSpanIds, ...answer.sourceSpanIds]).size,
    reference.sourceSpanIds.length + answer.sourceSpanIds.length);
  assert.equal(reference.rows.flatMap(row => row.cells).filter(cell => cell.text === "✓").length, 2);
  assert.ok(reference.rows.every(row => row.cells.every(cell => !cell.editable)));
  assert.equal(answer.ownerQuestionId, questions[index].leafQuestions.at(-1).id);
  assert.equal(answer.responseAreaId, questions[index].leafQuestions.at(-1).responseAreas[0].id);
  assert.ok(answer.rows.every(row => row.cells.slice(1).every(cell => cell.editable && cell.text === "")));

  // Removing a top-rail segment leaves a real opening in the source lattice.
  const page = geometry.pages[12];
  const incomplete = { ...geometry, pages: geometry.pages.map(current => current === page
    ? { ...page, drawings: page.drawings.filter(drawing => drawing.drawingId !== "13:drawing:90") } : current) };
  const broken = sliceQuestionPaper(incomplete, { paperId });
  assert.ok(questionPresentationRegions(broken[index], broken[index + 1], incomplete, "source")
    .every(node => node.projectionRole !== "SOURCE_GRID" || node.ownerQuestionId !== answer.ownerQuestionId));
});

test("real declaration and prose cells stay left while independently centered physical rows remain centered", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const path = require("node:path");
  async function grids(session, paper, q) {
    const geometry = await extractPdfGeometry(path.join(__dirname,
      "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618", session, paper + ".pdf"));
    const questions = sliceQuestionPaper(geometry, { paperId: paper });
    const index = questions.findIndex(question => question.questionNumber === q);
    assert.ok(index >= 0);
    return questionPresentationRegions(questions[index], questions[index + 1], geometry, "source")
      .filter(node => node.projectionRole === "SOURCE_GRID");
  }

  const horseGrids = await grids("2024 Oct Nov", "9618_w24_qp_41", "2");
  const horse = horseGrids.find(table => table.rows[0].cells[0].text === "Horse");
  assert.equal(horse.rows[0].cells[0].textAlign, "center");
  for (const [row, column] of [[1, 0], [1, 1], [2, 1]]) {
    assert.notEqual(horse.rows[row].cells[column].textAlign, "center");
  }
  for (const text of ["Risk", "Modifier", "0.6"]) {
    const value = horseGrids.flatMap(table => table.rows.flatMap(row => row.cells)).find(cell => cell.text === text);
    assert.equal(value.textAlign, "center");
  }

  const boardGrids = await grids("2025 Oct Nov", "9618_w25_qp_43", "1");
  const board = boardGrids.find(table => table.rows[0].cells[0].text === "Board");
  assert.equal(board.rows[0].cells[0].textAlign, "center");
  assert.notEqual(board.rows[1].cells[0].textAlign, "center");
  assert.notEqual(board.rows[2].cells[1].textAlign, "center");
  assert.ok(boardGrids.some(table => table.rows[0].cells.some(cell =>
    cell.text === "Variable identifier" && cell.textAlign === "center")));
});

test("QBE source geometry retains a single-column rewrite and preserves preceding explanation lines", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const path = require("node:path");
  async function extract(session, paperId, questionNumber) {
    const source = path.join(__dirname, "../public/textbook_syllabus/pastpaper/caie-igcse-0478", session, paperId + ".pdf");
    const geometry = await extractPdfGeometry(source);
    const questions = sliceQuestionPaper(geometry, { paperId });
    const index = questions.findIndex(question => question.questionNumber === questionNumber);
    assert.ok(index >= 0);
    return {
      leaves: questions[index].leafQuestions,
      grids: questionPresentationRegions(questions[index], questions[index + 1], geometry, "source")
        .filter(node => node.projectionRole === "SOURCE_GRID" && node.rows[0].cells[0].text === "Field:"),
    };
  }

  const walnut = await extract("2020-March", "0478_m20_qp_22", "5");
  assert.deepEqual(walnut.grids.map(grid => grid.columnCount), [5, 2]);
  const rewrite = walnut.grids[1];
  assert.equal(rewrite.ownerQuestionId, walnut.leaves.at(-1).id);
  assert.equal(rewrite.rows.length, 6);
  assert.ok(rewrite.rows.every(row => !row.cells[0].editable && row.cells[1].editable));

  const flights = await extract("2019-May-June", "0478_s19_qp_22", "6");
  assert.equal(flights.grids.length, 2);
  const [reference, answer] = flights.grids;
  assert.ok(reference.rows.every(row => row.cells.every(cell => !cell.editable)));
  const explanationAndGrid = flights.leaves.find(leaf => leaf.id === answer.ownerQuestionId);
  assert.equal(explanationAndGrid.responseAreas.filter(area => area.type === "answer_line").length, 5);
  const designated = explanationAndGrid.responseAreas.find(area => area.id === answer.responseAreaId);
  assert.equal(designated.type, "structured_response_area");
  assert.equal(designated.marks, null);
  assert.ok(answer.rows.every(row => row.cells.slice(1).every(cell => cell.editable)));
});

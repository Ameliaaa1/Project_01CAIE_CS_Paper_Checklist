"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { applyCandidatePresentationMetadata, bindCandidatePageReferences } = require("../src/ingestion/candidatePresentationMetadata");

const coords = ([xMin, yMin, xMax, yMax]) => ({ xMin, yMin, xMax, yMax });
const item = (text, pageNumber, blockIndex, bboxTopLeft, regionType = "content") => ({
  text, sourceSpanText: text, bboxTopLeft, regionType, pageNumber, blockIndex, lineIndex: 0, spanIndex: 0, tokenIndex: 0,
});
const block = span => ({
  page: span.pageNumber, type: "paragraph", text: span.text, bbox: coords(span.bboxTopLeft), sourceTrace: [span],
});
const area = (id, pageNumber, y, leadingLabel = null) => ({
  id, type: "answer_line", pageNumber, marks: 2, bbox: coords([95, y, 545, y + 10]), leadingLabel,
});
const paper = (children, structures = [], syllabus = "0478", paperNumber = "2") => ({
  paper: { syllabus, paperNumber }, parent: {}, children, structures,
  sourceTrace: { questionPaper: { sourcePages: [1, 2] } },
});

test("native score and heading distinguish scratch lines from labelled scored response areas", () => {
  const page = { pageNumber: 1, width: 595, drawings: [], items: [
    item("[2]", 1, 3, [531, 130, 547, 151]),
    item("Working space", 1, 4, [95, 150, 140, 160], "response_area_label"),
    item("Describe the next component.", 1, 8, [95, 220, 200, 230]),
  ] };
  const leaf = { layoutBlocks: [], responseAreas: [
    area("scored", 1, 110, "35"), area("draft", 1, 180), area("next", 1, 235),
  ] };
  applyCandidatePresentationMetadata(paper([leaf]), null, { pages: [page] });
  assert.equal(leaf.responseAreas[0].leadingLabel, "35");
  assert.equal(leaf.responseAreas[0].marks, 2);
  assert.equal(leaf.responseAreas[1].purpose, "working_space");
  assert.equal(leaf.responseAreas[1].marks, null);
  assert.equal(leaf.responseAreas[1].workingSpaceScoreBoundarySpanId, "1:3:0:0:0");
  assert.equal(leaf.responseAreas[2].purpose, undefined);
});

test("framed Paper 4 administrative instructions retain source and stay out of task wording", () => {
  const prompt = item("Test the procedure.", 2, 1, [55, 55, 200, 69]);
  const save = item("Save your program as question 1.", 2, 2, [55, 110, 250, 125]);
  const paste = item("Copy and paste the screenshot(s) into part 1(b)(ii) in the evidence document.", 2, 3, [55, 135, 420, 150]);
  const pages = [{ pageNumber: 2, width: 595, items: [prompt, save, paste], drawings: [
    { drawingId: "2:drawing:7", rect: [49, 105, 546, 155], items: [{ kind: "rect" }] },
  ] }];
  const leaf = { text: [prompt, save, paste].map(s => s.text).join(" "), layoutBlocks: [prompt, save, paste].map(block) };
  const unframed = { text: save.text, layoutBlocks: [block(save)] };
  const screenshotOnly = item("Copy and paste the screenshot into part 1(c) in the evidence document.", 2, 7, [55, 225, 420, 240]);
  pages[0].items.push(screenshotOnly);
  pages[0].drawings.push({ drawingId: "2:drawing:9", rect: [49, 220, 546, 245], items: [{ kind: "rect" }] });
  const screenshotLeaf = { text: screenshotOnly.text, layoutBlocks: [block(screenshotOnly)] };
  const entry = paper([leaf, unframed, screenshotLeaf], [], "9618", "4");
  applyCandidatePresentationMetadata(entry, null, { pages });
  assert.equal(leaf.text, prompt.text);
  assert.deepEqual(leaf.layoutBlocks, [block(prompt)]);
  assert.equal(leaf.submissionBox.programName, "question 1");
  assert.equal(leaf.submissionBox.targetPart, "1(b)(ii)");
  assert.equal(leaf.submissionBox.requiresScreenshot, true);
  assert.equal(leaf.submissionBox.drawingId, "2:drawing:7");
  assert.deepEqual(entry.presentationExcludedSpanIds, ["2:2:0:0:0", "2:3:0:0:0", "2:7:0:0:0"]);
  assert.equal(unframed.submissionBox, undefined);
  assert.equal(screenshotLeaf.submissionBox.programName, null);
  assert.equal(screenshotLeaf.submissionBox.targetPart, "1(c)");
  assert.equal(screenshotLeaf.submissionBox.requiresScreenshot, true);
});

test("section navigation spans are preserved in metadata and unambiguous page references are bound", () => {
  const text = item("Describe the algorithm on page 2.", 1, 5, [55, 110, 250, 125]);
  const notice = item("Section B starts on page 3", 1, 6, [55, 150, 250, 165]);
  const leaf = { text: text.text + " " + notice.text, layoutBlocks: [text, notice].map(block) };
  const figure = { nodeId: "figure-2", projectionRole: "NATIVE_PRINTED_FIGURE", sourcePageNumbers: [2] };
  const table = { nodeId: "table-2", projectionRole: "SOURCE_GRID", sourcePageNumbers: [2] };
  const entry = paper([leaf], [figure, table]);
  applyCandidatePresentationMetadata(entry, null, { pages: [] });
  bindCandidatePageReferences(entry);
  assert.equal(leaf.text, text.text);
  assert.deepEqual(leaf.sectionNavigation, [{ text: notice.text, pageNumber: 1, sourceSpanIds: ["1:6:0:0:0"] }]);
  assert.deepEqual(leaf.pageReferences, [{ printedText: "on page 2", pageNumber: 2, nodeId: "figure-2" }]);
  bindCandidatePageReferences(paper([leaf], [figure, { ...figure, nodeId: "another-figure" }]));
  assert.equal(leaf.pageReferences, undefined);
  const plainCode = { ...paper([leaf], []), renderedFlow: { question: [{ page: 2, type: "code", anchorId: "printed-code-2" }] } };
  bindCandidatePageReferences(plainCode);
  assert.deepEqual(leaf.pageReferences, [{ printedText: "on page 2", pageNumber: 2, nodeId: "printed-code-2" }]);
  const inventory = { text: "The contents of memory and selected ASCII values are given on page 2." };
  bindCandidatePageReferences(paper([inventory], [table, { ...table, nodeId: "table-2b" }]));
  assert.deepEqual(inventory.pageReferences.map(ref => ref.nodeId), ["table-2", "table-2b"]);
});

test("inline working space starts a draft group without a preceding score and ends at a named field", () => {
  const page = { pageNumber: 1, width: 595, drawings: [], items: [
    item("Working space ...........", 1, 3, [95, 150, 140, 160], "response_area_label"),
    item("Final answer ...........", 1, 4, [95, 202, 140, 212], "response_area_label"),
    item("[2]", 1, 5, [530, 215, 547, 227]),
  ] };
  const leaf = { layoutBlocks: [], responseAreas: [
    area("inline", 1, 150, "Working space"),
    area("continuation", 1, 176),
    area("result", 1, 202, "Final answer"),
  ] };
  applyCandidatePresentationMetadata(paper([leaf]), null, { pages: [page] });
  assert.deepEqual(leaf.responseAreas.map(a => [a.purpose || null, a.marks]), [
    ["working_space", null], ["working_space", null], [null, 2],
  ]);
});

test("offline table width, column proportions, headers, and cell alignment follow source geometry", () => {
  const { renderCandidate } = require("../scripts/build-human-gate1-r2");
  const cell = (text, rowIndex, columnIndex, xMin, xMax) => ({
    rowIndex, columnIndex, text, bbox: coords([xMin, 99 + rowIndex * 20, xMax, 119 + rowIndex * 20]),
    colSpan: 1, rowSpan: 1, textAlign: "center", verticalAlign: "middle",
  });
  const table = {
    nodeId: "table", ownerQuestionId: "question", sourcePageNumbers: [3], sourcePageWidth: 600,
    sourceBbox: coords([95, 99, 335, 139]), columnCount: 2, rows: [
      { rowIndex: 0, isHeader: true, cells: [cell("Index", 0, 0, 95, 155), cell("data", 0, 1, 155, 335)] },
      { rowIndex: 1, isHeader: false, cells: [cell("0", 1, 0, 95, 155), cell("5", 1, 1, 155, 335)] },
    ],
  };
  const output = renderCandidate({
    questionId: "question", children: [], parent: {}, markScheme: { entries: [] }, structures: [table],
    renderedFlow: { preRelease: [], question: [{ type: "table", nodeId: table.nodeId }] },
  });
  assert.match(output, /<table style="width:50\.000%"/);
  assert.match(output, /<colgroup><col style="width:25\.000%"><col style="width:75\.000%"><\/colgroup>/);
  assert.match(output, /<th [^>]*text-align:center;vertical-align:middle[^>]*>Index<\/th>/);
  assert.match(output, /<td [^>]*>5<\/td>/);
});

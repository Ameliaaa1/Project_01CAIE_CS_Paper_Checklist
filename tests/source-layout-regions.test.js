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

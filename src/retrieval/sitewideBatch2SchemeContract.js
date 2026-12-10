"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

const scopeId = "0478-M23-QP-22-Q11";
const page = 12;
const partIndex = 0;
const entryId = "0478_m_23_22:12:MS_GRID:1:74.300";

const within = (outer, inner) => inner.length === 4 && inner.every(Number.isFinite) &&
  inner[0] < inner[2] && inner[1] < inner[3] && outer.every((value, index) => index < 2 ?
    value <= inner[index] : value >= inner[index]);

function schemePage(record) {
  if (record.identity.questionId !== scopeId) return null;
  const scope = record.content.subQuestionStructure.find(item => item.questionId === scopeId);
  const entry = scope?.markScheme?.entries?.find(item => item.id === entryId);
  const part = entry?.parts[partIndex];
  const source = record.sourceReferences.markScheme;
  assert.ok(entry?.normalizedReference === "11" && entry.marks === 15 &&
    /^[a-f0-9]{64}$/.test(source?.fileHash || "") && source.pages.includes(page) &&
    entry.sourcePages.includes(page) && part?.page === page && !part.guidance &&
    Array.isArray(part.answerBbox) && part.answerBbox.length === 4,
  "Official Q11 mark scheme identity, marks or physical page changed");
  assert.deepEqual(part.blocks.map(block => block.type), [
    "PARAGRAPH", "FIGURE", "FIGURE", "FIGURE", "LIST", "FIGURE", "PARAGRAPH",
  ], "Mark-scheme source block roles changed");
  return { part, source };
}

function cropFor(blocks, blockIndices, alt) {
  const regions = blockIndices.map(index => blocks[index].bbox);
  const bbox = [Math.min(...regions.map(box => box[0])), Math.min(...regions.map(box => box[1])),
    Math.max(...regions.map(box => box[2])), Math.max(...regions.map(box => box[3]))];
  return { type: "figure", blockIndices, bbox, alt };
}

function prepareBatch2SchemeLayout(record) {
  const bound = schemePage(record);
  if (!bound) return null;
  const { part, source } = bound;
  const blocks = part.blocks;
  const paragraph = blocks[0].lines;
  assert.ok(paragraph.length === 7 &&
    /^On script if requirement met/u.test(paragraph[4].text) &&
    /^Use the tables/u.test(paragraph[5].text) &&
    paragraph[6].displayText === "Marks are available for:" &&
    paragraph[6].displayExclusions?.length === 1 &&
    paragraph[6].displayExclusions[0].spanIndex === 1 &&
    paragraph[6].sourceSpans?.[1]?.text.trim() === "to",
  "Printed main text and detached legend fragment changed");
  assert.deepEqual(blocks[4].lines.map(line => line.text), ["• AO2 (maximum 9 marks)", "• AO3 (maximum 6 marks)"],
    "Printed AO2 and AO3 totals changed");
  assert.ok(/^Data Structures required/u.test(blocks[6].lines[0].text) &&
    blocks[6].lines.some(line => line.text === "Requirements (techniques)"),
  "Printed requirements disappeared");
  const [requirementLegend, tickOne, assessmentLegend, tickNine] = [1, 2, 3, 5].map(index => blocks[index].bbox);
  assert.ok(paragraph[4].bbox[1] < requirementLegend[1] && paragraph[5].bbox[1] > requirementLegend[3] &&
    paragraph[6].sourceSpans[0].bbox[2] < assessmentLegend[0] && blocks[4].bbox[2] < assessmentLegend[0] &&
    assessmentLegend[2] < tickOne[0] && assessmentLegend[2] < tickNine[0] &&
    tickOne[3] < tickNine[1] && tickNine[3] < blocks[6].bbox[1],
  "Printed page no longer has ordered and separated rubric columns");
  const rLegend = cropFor(blocks, [1], "Requirements annotation legend: R1, R2 and R3");
  const aLegend = cropFor(blocks, [3], "Assessment objective annotation legend: A2 and A3");
  const ticks = cropFor(blocks, [2, 5], "Mark annotation legend: Tick 1 and Tick 9");
  assert.ok([rLegend, aLegend, ticks].every(figure => within(part.answerBbox, figure.bbox)),
    "Legend crop exceeds the bound official answer");
  const lines = (firstLine, lastLine) => ({ type: "lines", blockIndex: 0, firstLine, lastLine });
  return {
    scopeId, entryId, page, partIndex, sourcePdfSha256: source.fileHash,
    partSha256: createHash("sha256").update(JSON.stringify(part)).digest("hex"),
    layout: [
      lines(0, 4),
      rLegend,
      lines(5, 5),
      { type: "columns", columns: [[lines(6, 6), { type: "block", blockIndex: 4 }], [aLegend], [ticks]] },
      { type: "block", blockIndex: 6 },
    ],
  };
}

function validateBatch2SchemeLayout(record, layout) {
  const expected = prepareBatch2SchemeLayout(record);
  assert.ok(expected, "Unreviewed official mark-scheme display patch");
  assert.deepEqual(layout, expected, "Official mark-scheme display patch changed the source layout");
}

module.exports = { schemePage, prepareBatch2SchemeLayout, validateBatch2SchemeLayout };

"use strict";

const assert = require("node:assert/strict");
const { binaryArithmeticPlacement, binaryArithmeticPatch } = require("../retrieval/sitewideBatch2ArithmeticContract");
const { observeBatch2Pdf } = require("./sitewideBatch2PdfGeometry");

function inBox([x, y], [xMin, yMin, xMax, yMax]) {
  return x >= xMin && x <= xMax && y >= yMin && y <= yMax;
}

async function compileBatch2ArithmeticPatches(record, prior) {
  const placement = binaryArithmeticPlacement(record, prior);
  if (!placement) return { patches: [] };
  const { page, node, answerBounds } = placement;
  const { xMin, yMin, xMax, yMax } = node.sourceBbox;
  const box = [Math.min(xMin, answerBounds[0]) - 1, yMin - 2,
    Math.max(xMax, answerBounds[2]) + 1, Math.max(yMax, answerBounds[3]) + 1];
  const native = await observeBatch2Pdf(record.sourceReferences.questionPaper, page, box);
  const sourceLines = native.physicalLines.map(line =>
    line.glyphs.filter(glyph => glyph.text.trim() && inBox(glyph.origin, box)));
  const glyphs = sourceLines.flat();
  const operands = sourceLines.filter(line => line.some(glyph => /^[01]$/.test(glyph.text)))
    .map(line => line.filter(glyph => glyph.text !== "+"))
    .sort((left, right) => left[0].origin[1] - right[0].origin[1]);
  assert.deepEqual(operands.map(line => line.map(glyph => glyph.text).join("")), [node.operandA, node.operandB],
    "Printed arithmetic bits differ from the exact bound source");
  const operators = glyphs.filter(glyph => glyph.text === "+");
  assert.ok(glyphs.length === 17 && operators.length === 1 &&
    operators[0].origin[0] < operands[1][0].origin[0] &&
    Math.abs(operators[0].origin[1] - operands[1][0].origin[1]) < 1.5 &&
    Math.abs(operands[0][7].origin[0] - operands[1][7].origin[0]) < .5,
  "Printed plus sign or right-aligned arithmetic count changed");

  const [left, responseY, right] = answerBounds;
  const divider = native.horizontalSegments.filter(line => page + ":drawing:" + line.drawingIndex === node.sourceDrawingIds[0]);
  assert.ok(divider.length === 1 && Math.abs(divider[0].left[0] - left) < .05 &&
    Math.abs(divider[0].right[0] - right) < .05 && Math.abs(divider[0].left[1] - (responseY - 4)) < .05 &&
    !glyphs.some(glyph => inBox(glyph.origin, answerBounds)),
  "Native binary work area no longer has an empty answer region below the printed rule");
  return { patches: [binaryArithmeticPatch(placement)] };
}

module.exports = { compileBatch2ArithmeticPatches };

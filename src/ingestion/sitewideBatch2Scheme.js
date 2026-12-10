"use strict";

const assert = require("node:assert/strict");
const { schemePage, prepareBatch2SchemeLayout } = require("../retrieval/sitewideBatch2SchemeContract");
const { observeBatch2Pdf } = require("./sitewideBatch2PdfGeometry");

const normalize = text => text.replace(/\s+/gu, " ").trim();
const sameNativeBox = (left, right) => left.every((value, index) => Math.abs(value - right[index]) < .02);

async function compileBatch2SchemePatches(record) {
  const bound = schemePage(record);
  if (!bound) return { markScheme: [] };
  const { source, part } = bound;
  const layout = prepareBatch2SchemeLayout(record);
  const native = await observeBatch2Pdf(source, part.page, part.answerBbox);
  const figures = part.blocks.filter(block => block.type === "FIGURE");
  assert.ok(native.images.length === figures.length && figures.every(figure =>
    native.images.filter(image => sameNativeBox(image.bbox, figure.bbox)).length === 1),
  "Official legend image geometry does not match the physical PDF");
  const heading = part.blocks[0].lines[6];
  const [main, detached] = heading.sourceSpans;
  const matchesNativeLine = span => native.physicalLines.filter(({ glyphs, bbox }) =>
    sameNativeBox(span.bbox, bbox) && normalize(glyphs.map(glyph => glyph.text).join("")) === normalize(span.sourceText));
  const detachedProof = heading.displayExclusions[0];
  assert.ok(matchesNativeLine(main).length === 1 && matchesNativeLine(detached).length === 1 &&
    main.lineIndex !== detached.lineIndex && detachedProof.sourceText === detached.sourceText &&
    Math.abs(detachedProof.gapPdfPoints - (detached.bbox[0] - main.bbox[2])) < .002 &&
    detachedProof.gapPdfPoints > 300,
  "Rubric heading no longer has two independently located source lines");
  return { markScheme: [layout] };
}

module.exports = { compileBatch2SchemePatches };

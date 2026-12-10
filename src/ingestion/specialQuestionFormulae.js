"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

const edges = ["xMin", "yMin", "xMax", "yMax"];
const formulaKinds = new Set(["BOOLEAN_OVERLINE", "POSITIONED_SCRIPT"]);

const box = points => Object.fromEntries(edges.map((edge, index) => [edge, points[index]]));
const coords = item => item ? edges.map(edge => item[edge]) : null;
const boxValid = bounds => Array.isArray(bounds) && bounds.length === 4 &&
  bounds.every(Number.isFinite) && bounds[0] < bounds[2] && bounds[1] < bounds[3];
const contains = (outer, inner, tolerance = .08) => boxValid(outer) && boxValid(inner) &&
  inner[0] >= outer[0] - tolerance && inner[1] >= outer[1] - tolerance &&
  inner[2] <= outer[2] + tolerance && inner[3] <= outer[3] + tolerance;
const common = (a, b) => [
  Math.min(a[2], b[2]) - Math.max(a[0], b[0]),
  Math.min(a[3], b[3]) - Math.max(a[1], b[1]),
];

function fixedPrint(item) {
  return ["text", "code"].includes(item.type) && typeof item.text === "string" && item.text.trim() &&
    !item.nodeId && !item.areaId && !item.responseAreaId &&
    !item.parts?.some(part => part.type !== "text") &&
    !item.lines?.some(line => line.slotIds?.length || line.parts?.some(part => part.type === "response"));
}

function verifyNativeLines(row, bounds) {
  assert.ok(Array.isArray(row.physicalLines) && row.physicalLines.length > 0 &&
    row.physicalLines.length <= row.items.length,
  "A formula crop must contain its proved physical lines");
  const lineIds = new Set();
  let positioned = 0;
  for (const line of row.physicalLines) {
    const { physicalLine, bbox, baseline, majorSize, overlines, scripts, sourceText } = line;
    assert.ok(Array.isArray(physicalLine) && physicalLine.length === 2 && physicalLine.every(Number.isInteger) &&
      !lineIds.has(physicalLine.join(":")) && contains(bounds, bbox) && Number.isFinite(baseline) &&
      Number.isFinite(majorSize) && majorSize >= 5 && majorSize <= 32 && baseline >= bbox[1] &&
      baseline <= bbox[3] && typeof sourceText === "string" && sourceText.trim() &&
      Array.isArray(overlines) && Array.isArray(scripts), "Formula line lacks native geometry or original text");
    lineIds.add(physicalLine.join(":"));
    const glyphId = id => Array.isArray(id) && id.length === 4 && id.every(Number.isInteger) &&
      isDeepStrictEqual(id.slice(0, 2), physicalLine);
    for (const bar of overlines) {
      assert.ok(row.sourceKind === "BOOLEAN_OVERLINE" && bar.glyphIds?.length &&
        bar.glyphIds.every(glyphId), "Boolean overline does not bind to original variables");
      if (bar.kind === "VECTOR_OVERLINE") {
        const lineBox = bar.lineBbox;
        assert.ok(Number.isInteger(bar.pathIndex) && bar.pathIndex >= 0 &&
          Array.isArray(lineBox) && lineBox.length === 4 && lineBox.every(Number.isFinite) &&
          lineBox[2] > lineBox[0] && Math.abs(lineBox[3] - lineBox[1]) < .12 &&
          Number.isFinite(bar.width) && bar.width > 0 && bar.width <= 1.85 &&
          contains(bounds, [lineBox[0], lineBox[1] - bar.width / 2, lineBox[2], lineBox[3] + bar.width / 2]) &&
          baseline - lineBox[1] >= majorSize * .6 && baseline - lineBox[1] <= majorSize * 1.4,
        "Boolean overline stroke is absent from its formula crop");
      } else if (bar.kind === "FILLED_RECT_OVERLINE") {
        const mark = bar.lineBbox;
        const fill = bar.fill;
        assert.ok(Number.isInteger(bar.pathIndex) && bar.pathIndex >= 0 && boxValid(mark) &&
          mark[2] - mark[0] >= 3 && mark[3] - mark[1] >= .25 && mark[3] - mark[1] <= 2.2 &&
          Array.isArray(fill) && fill.length === 3 && fill.every(value => Number.isFinite(value) && value >= 0 && value <= .22) &&
          contains(bounds, mark) && baseline - mark[1] <= majorSize * 2.1 && baseline - mark[3] >= majorSize * .56,
        "Boolean overline fill is absent from its formula crop");
      } else {
        assert.ok(bar.kind === "GLYPH_OVERLINE" && glyphId(bar.glyph?.id) &&
          /^[-‐‑‒–—−̄¯‾]$/u.test(bar.glyph.text) && contains(bounds, bar.glyph.bbox) &&
          bar.glyph.baseline < baseline - 2.9,
        "Raised Boolean overline glyph is absent from its formula crop");
      }
      positioned++;
    }
    for (const script of scripts) {
      const { glyph } = script;
      assert.ok(row.sourceKind === "POSITIONED_SCRIPT" && ["SUPER", "SUB"].includes(script.kind) &&
        glyphId(script.anchor) && glyphId(glyph?.id) && contains(bounds, glyph.bbox) &&
        glyph.size <= majorSize * .86 &&
        (script.kind === "SUPER" ? baseline - glyph.baseline : glyph.baseline - baseline) >= majorSize * .16,
      "Formula superscript or subscript does not match the original baseline");
      positioned++;
    }
  }
  assert.ok(positioned > 0, "A formula crop needs original positioned glyphs or marks");
}

async function compileFormulaPatches(rows, renderedFlow, record, { writeCrop }) {
  const flow = Array.isArray(renderedFlow) ? renderedFlow : renderedFlow.question;
  const source = record.sourceReferences.questionPaper;
  const questionId = record.identity.questionId;
  const occupied = new Set();
  const patches = [];
  for (const row of rows) {
    const { page, geometry, sourceKind, scopeId, alt } = row;
    const scope = record.content.subQuestionStructure.find(part => part.questionId === scopeId);
    const bounds = geometry?.bbox;
    assert.ok(row.questionId === questionId && source.url === row.url && source.storageKey === row.pdfStorageKey &&
      source.fileHash === row.sourcePdfSha256 && source.pages.includes(page) && scope?.physicalPages.includes(page) &&
      formulaKinds.has(sourceKind) && boxValid(bounds) && Array.isArray(geometry.pageSize) &&
      geometry.pageSize.length === 2 && contains([0, 0, ...geometry.pageSize], bounds) &&
      typeof alt === "string" && alt.trim() && alt.length <= 1200,
    "Formula evidence does not bind to the original question paper, scope, and crop");
    assert.ok(Array.isArray(row.items) && row.items.length > 0 && row.items.length <= 12, "Formula crop lacks original flow items");
    const remove = row.items.map((binding, offset) => {
      const { index, item } = binding;
      assert.ok(Number.isInteger(index) && index === row.items[0].index + offset && !occupied.has(index) &&
        flow[index] && isDeepStrictEqual(flow[index], item) && item.page === page && fixedPrint(item) &&
        (item.leafId || item.canonicalOwnerId || questionId) === scopeId &&
        contains(bounds, coords(item.bbox), .25) && Array.isArray(item.sourceSpanIds) &&
        item.sourceSpanIds.length > 0 && item.sourceSpanIds.every(id => typeof id === "string" && id.length > 0),
      "Formula crop would replace unresolved source text or a learner response");
      occupied.add(index);
      return index;
    });
    verifyNativeLines(row, bounds);
    for (const item of flow) {
      if (item.page !== page || !["response", "inlineResponse", "codeEditor", "matchingResponse", "drawingResponse", "kmapResponse"].includes(item.type))
        continue;
      const other = coords(item.bbox);
      if (!boxValid(other)) continue;
      const [x, y] = common(bounds, other);
      assert.ok(x <= .25 || y <= .25, "Formula crop touches an independently editable source region");
    }

    const at = remove[0];
    const nodeId = scopeId + "::FORMULA_PDF_REGION::" + page + ":" + at;
    const bbox = box(bounds);
    const { visualAsset, assetSha256 } = await writeCrop(row);
    const spans = [...new Set(row.items.flatMap(entry => entry.item.sourceSpanIds))];
    const region = {
      type: "formulaFigure", nodeId, page, bbox, alt, sourceSpanIds: spans,
      ...(row.items[0].item.scope !== undefined ? { scope: row.items[0].item.scope } : {}),
      ...(scopeId === questionId ? {} : { leafId: scopeId }),
    };
    const nativeFormula = {
      kind: sourceKind,
      itemBindings: row.items.map(({ index, item }) => ({
        index, sha256: createHash("sha256").update(JSON.stringify(item)).digest("hex"),
      })),
      physicalLines: row.physicalLines,
    };
    patches.push({
      scopeId, page, at, remove, items: [region],
      structures: [{
        nodeId, nodeType: "FORMULA_PDF_REGION", projectionRole: "NATIVE_FORMULA_CROP",
        ownerQuestionId: scopeId, sourceOwning: false, sourcePdfSha256: source.fileHash,
        sourcePageNumber: page, sourcePageNumbers: [page], sourceBbox: bbox,
        sourceSpanIds: spans, nativeFormula, visualAsset, assetSha256,
      }],
    });
  }
  return patches;
}

module.exports = { compileFormulaPatches };

"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

const edges = ["xMin", "yMin", "xMax", "yMax"];
const coord = value => value && edges.map(key => value[key]);
const rect = values => Object.fromEntries(edges.map((key, index) => [key, values[index]]));
const validRect = bounds => Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite) &&
  bounds[0] < bounds[2] && bounds[1] < bounds[3];
const contains = (outer, inner, tolerance = .15) => validRect(outer) && validRect(inner) &&
  outer[0] - tolerance <= inner[0] && outer[1] - tolerance <= inner[1] &&
  inner[2] <= outer[2] + tolerance && inner[3] <= outer[3] + tolerance;
const extent = bounds => (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]);
const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const midpoint = (bbox, axis) => (bbox[axis] + bbox[axis + 2]) / 2;
const owns = (item, root) => item.leafId || item.canonicalOwnerId || root;
const text = value => value.normalize("NFKC").replace(/[\u00ad]/g, "").replace(/[\u2010\u2011]/g, "-").replace(/\s+/g, " ").trim();
const expectedColumns = ["00", "01", "11", "10"];
const fillAreaTypes = new Set(["structured_response_area", "inferred_text_response_area"]);
const loopInstruction = /\bdraw loop(?:\(s\)|s)?\b.*\bin the k-map\b/i;
const fillInstruction = /\bcomplete the karnaugh map\b/i;

function sameItem(entry, items, proof) {
  assert.ok(Number.isInteger(entry.index) && entry.index >= 0 && entry.index < items.length);
  const original = items[entry.index];
  assert.ok(original.page === proof.page && isDeepStrictEqual(original, entry.item),
    "K-map placement no longer matches the pinned prior view");
  return original;
}

function nativeWord(word, outer) {
  return word && typeof word.text === "string" && word.text && Array.isArray(word.location) &&
    word.location.length === 3 && word.location.every(index => Number.isInteger(index) && index >= 0) &&
    contains(outer, word.bbox, .8);
}

function verifyWords(words, original, message) {
  const bbox = coord(original.bbox);
  assert.ok(words.length > 0 && words.every(word => nativeWord(word, bbox)), message);
  const expected = text(original.text).split(" ").sort();
  const actual = words.flatMap(word => text(word.text).split(" ")).sort();
  assert.deepEqual(actual, expected, message);
}

function verifyRails(rules, count, drawingIndexes) {
  assert.ok(rules.length === count && rules.every((rule, index) =>
    Number.isFinite(rule.coordinate) && (index === 0 || rule.coordinate - rules[index - 1].coordinate > 12) &&
    Array.isArray(rule.drawingIndexes) && rule.drawingIndexes.length > 0 &&
    new Set(rule.drawingIndexes).size === rule.drawingIndexes.length &&
    rule.drawingIndexes.every(drawing => drawingIndexes.includes(drawing))), "Incomplete native map rails");
  return rules.map(rule => rule.coordinate);
}

function verifyNativeGrid(grid, filled) {
  const { geometry, columnAxis, rowAxis, columnLabels, rowLabels, cells } = grid;
  const { bbox, bodyBbox, verticalRules, horizontalRules, diagonal, drawingIndexes } = geometry;
  assert.ok(validRect(bodyBbox) && contains(bbox, bodyBbox) && drawingIndexes.length > 0 &&
    new Set(drawingIndexes).size === drawingIndexes.length &&
    drawingIndexes.every(index => Number.isInteger(index) && index >= 0), "K-map lacks unique source drawings");
  const fourRows = rowLabels.length === 4;
  assert.ok(fourRows ? columnAxis.text === "AB" && rowAxis.text === "CD" :
    rowLabels.length === 2 && columnAxis.text === "BC" && rowAxis.text === "A", "K-map variable axes changed");
  assert.deepEqual(columnLabels.map(label => label.text), expectedColumns);
  assert.deepEqual(rowLabels.map(label => label.text), fourRows ? expectedColumns : ["0", "1"]);
  const x = verifyRails(verticalRules, 5, drawingIndexes);
  const y = verifyRails(horizontalRules, rowLabels.length + 1, drawingIndexes);
  assert.deepEqual(bodyBbox, [x[0], y[0], x.at(-1), y.at(-1)]);
  assert.ok(drawingIndexes.includes(diagonal.index) && Number.isInteger(diagonal.itemIndex) && diagonal.itemIndex >= 0 &&
    [diagonal.start, diagonal.end].every(point => point.length === 2 && point.every(Number.isFinite)) &&
    diagonal.end[0] - diagonal.start[0] > 13 && diagonal.end[1] - diagonal.start[1] > 9 &&
    Math.hypot(diagonal.end[0] - x[0], diagonal.end[1] - y[0]) < 1.35,
  "Native divider does not meet the printed grid corner");
  const labelY = axis => diagonal.start[1] + (diagonal.end[1] - diagonal.start[1]) *
    ((midpoint(axis.bbox, 0) - diagonal.start[0]) / (diagonal.end[0] - diagonal.start[0]));
  assert.ok(nativeWord(columnAxis, bbox) && midpoint(columnAxis.bbox, 1) < labelY(columnAxis) - 1 &&
    nativeWord(rowAxis, bbox) && midpoint(rowAxis.bbox, 1) > labelY(rowAxis) + 1 &&
    columnLabels.every((label, i) => nativeWord(label, bbox) &&
      x[i] < midpoint(label.bbox, 0) && midpoint(label.bbox, 0) < x[i + 1] && label.bbox[3] < y[0] + 1) &&
    rowLabels.every((label, i) => nativeWord(label, bbox) &&
      y[i] < midpoint(label.bbox, 1) && midpoint(label.bbox, 1) < y[i + 1] && label.bbox[2] < x[0]),
  "A printed variable label or Gray code lies outside its native header band");
  assert.equal(cells.length, rowLabels.length * columnLabels.length);
  for (const [index, cell] of cells.entries()) {
    const yIndex = Math.floor(index / 4);
    const xIndex = index % 4;
    const wanted = [x[xIndex], y[yIndex], x[xIndex + 1], y[yIndex + 1]];
    assert.ok(cell.rowIndex === yIndex && cell.columnIndex === xIndex && isDeepStrictEqual(cell.bbox, wanted),
      "K-map cell rectangle or order changed");
    assert.ok(filled ? /^[01X]$/.test(cell.value) && cell.sourceGlyphs.length === 1 &&
      cell.sourceGlyphs[0].text === cell.value && nativeWord(cell.sourceGlyphs[0], wanted) :
      cell.value === "" && cell.sourceGlyphs.length === 0, "A K-map cell has changed printed occupancy");
  }
}

function verifyLeafPair(proof, record, items) {
  const fill = sameItem(proof.fillCue, items, proof);
  const loop = sameItem(proof.loopCue, items, proof);
  const heading = sameItem(proof.loopHeading, items, proof);
  const root = record.identity.questionId;
  const scopes = record.content.subQuestionStructure;
  const actualFillScope = proof.prefilled ? proof.loopScopeId : proof.fillScopeId;
  const fillScope = scopes.find(scope => scope.questionId === actualFillScope);
  const loopScope = scopes.find(scope => scope.questionId === proof.loopScopeId);
  assert.ok(fillScope?.physicalPages.includes(proof.page) && loopScope?.physicalPages.includes(proof.page) &&
    fill.type === "text" && loop.type === "text" && heading.type === "heading" &&
    fill.leafId === actualFillScope && loop.leafId === proof.loopScopeId && heading.leafId === proof.loopScopeId &&
    proof.fillCue.index < proof.loopHeading.index && proof.loopHeading.index < proof.loopCue.index,
  "K-map cue, source page and leaf ownership disagree");
  assert.ok(loopInstruction.test(text(loop.text)));
  verifyWords(proof.loopCue.sourceGlyphs, loop, "Printed loop cue changed");
  verifyWords(proof.fillCue.sourceGlyphs, fill, "Printed fill cue changed");
  if (proof.prefilled) {
    assert.ok(proof.scopeId === root && proof.fillScopeId === null && proof.fillAreaId === null &&
      fill.scope === "sharedContext" && /\bkarnaugh map\b.*\brepresents a logic circuit\b/i.test(text(fill.text)),
    "Only a fully given original grid can have no fill scope");
  } else {
    const a = fillScope.hierarchyPath;
    const b = loopScope.hierarchyPath;
    const relationship = a.at(-1) + ":" + b.at(-1);
    assert.ok(fillInstruction.test(text(fill.text)) && proof.scopeId === proof.fillScopeId &&
      isDeepStrictEqual(a.slice(0, -1), b.slice(0, -1)) && ["i:ii", "a:b", "b:c"].includes(relationship),
    "K-map fill and loop instructions are not consecutive original sibling parts");
  }
  const { fill: fillMarks, loop: loopMarks } = proof.marksEvidence;
  const printedMark = (marks, owner) => marks.length === 1 && Number.isFinite(owner.marks) &&
    marks[0].text === `[${owner.marks}]` && validRect(marks[0].bbox) && marks[0].bbox[0] >= 510;
  assert.ok(printedMark(loopMarks, loopScope) && (proof.prefilled ? fillMarks.length === 0 : printedMark(fillMarks, fillScope)),
    "K-map source mark ownership changed");
  return { actualFillScope, fill, loop };
}

function validateLegacyGrid(table, node, proof) {
  assert.ok(table?.type === "table" && node?.nodeType === "TABLE" && node.ownerQuestionId === proof.fillScopeId &&
    node.responseAreaId === proof.fillAreaId && /^table-response-\d+$/.test(proof.fillAreaId));
  for (const cell of proof.nativeGrid.cells) {
    const r = cell.rowIndex + 1;
    const c = cell.columnIndex + 1;
    const oldCell = node.rows.find(row => row.rowIndex === r)?.cells.find(cell => cell.columnIndex === c);
    assert.ok(oldCell?.editable && !oldCell.text && contains(coord(oldCell.bbox), cell.bbox, .3) &&
      isDeepStrictEqual(cell.draftIdentity, [node.nodeId, r, c]), "An editable K-map cell lost its original draft identity");
  }
}

function verifyGridPlacements(proof, record, items, structures, actualFillScope) {
  const root = record.identity.questionId;
  const { bbox, bodyBbox } = proof.nativeGrid.geometry;
  const found = new Map();
  let response = null;
  let table = null;
  let oldTable = null;
  let sourceStructureCount = 0;
  for (const entry of proof.gridPlacements) {
    const item = sameItem(entry, items, proof);
    const scoped = owns(item, root) === actualFillScope || proof.prefilled && owns(item, root) === root;
    assert.ok(scoped && !found.has(entry.index) && entry.index > proof.fillCue.index &&
      entry.index < proof.loopHeading.index && (!proof.prefilled || item.scope === "sharedContext"),
    "Grid replacement crossed the printed source context");
    found.set(entry.index, item);
    const b = coord(item.bbox);
    if (item.type === "response") {
      assert.ok(!response && !proof.prefilled && fillAreaTypes.has(item.responseType) && !item.nodeId &&
        item.areaId === proof.fillAreaId && item.areaId.startsWith(actualFillScope + "::") &&
        (!b || validRect(b) && overlap(b, bodyBbox) > .45 * extent(bodyBbox)),
      "Grid response is not the original same-leaf placeholder");
      response = item;
    } else if (item.type === "table" || item.type === "figure") {
      const node = structures.find(candidate => candidate.nodeId === item.nodeId);
      assert.ok(sourceStructureCount++ === 0 && node && isDeepStrictEqual(node, entry.originalStructure) &&
        node.sourcePageNumbers?.includes(proof.page) && node.sourcePdfSha256 === proof.sourcePdfSha256 &&
        contains(bbox, b, 1.4) && overlap(b, bodyBbox) > .90 * extent(bodyBbox) &&
        (item.type === "table" ? node.nodeType === "TABLE" : node.nodeType === "VISUAL_SEMANTIC_REGION"),
      "Prior structure does not correspond to the printed map");
      if (item.type === "table") {
        table = item;
        oldTable = node;
      }
    } else {
      assert.ok(item.type === "text" && item.sourceSpanIds?.length && validRect(b) &&
        (contains(bbox, b) || overlap(bbox, b) > .9 * extent(b)), "Only printed map labels may be removed");
      verifyWords(entry.sourceGlyphs, item, "Detached map label changed");
    }
  }
  assert.ok(found.size > 0);
  for (let i = proof.fillCue.index + 1; i < proof.loopHeading.index; i++) {
    if (found.has(i)) continue;
    const item = items[i];
    const b = coord(item.bbox);
    assert.ok(item.page === proof.page && item.type !== "response" && (!validRect(b) || b[3] <= bbox[1] + 1),
      "Grid proof leaves unresolved content within the map boundary");
  }
  if (proof.prefilled) {
    assert.ok(table && !response && oldTable.rows.flatMap(row => row.cells).every(cell => !cell.editable));
  } else if (!response) {
    validateLegacyGrid(table, oldTable, proof);
  } else {
    const existingEditable = oldTable?.rows.flatMap(row => row.cells).some(cell => cell.editable);
    assert.ok(!existingEditable && proof.nativeGrid.cells.every(cell => !cell.draftIdentity),
      "A replacement cannot silently discard prior independently editable cell fields");
  }
  return { oldTable, indexes: [...found.keys()].sort((a, b) => a - b) };
}

function verifyLoopPlacement(proof, items, structures, oldTable) {
  const response = sameItem(proof.loopPlacement, items, proof);
  assert.ok(proof.loopPlacement.index === proof.loopCue.index + 1 && response.leafId === proof.loopScopeId &&
    response.areaId === proof.loopAreaId && response.areaId.startsWith(proof.loopScopeId + "::"),
  "Loop placement changed its original leaf or answer area");
  if (proof.prefilled) {
    const old = structures.find(node => node.nodeId === response.nodeId);
    assert.ok(response.type === "drawingResponse" && old?.nativeGridReference?.nodeId === oldTable?.nodeId &&
      old.sourcePdfSha256 === proof.sourcePdfSha256 && old.ownerQuestionId === proof.loopScopeId &&
      old.sourcePageNumbers?.includes(proof.page), "Prior fixed map crop no longer binds to the same original figure");
  } else {
    assert.ok(response.type === "response" && response.responseType === "visual_response_area" && !response.nodeId,
      "Only the original unbound loop drawing response can be replaced");
  }
  return response;
}

function signedPlacement(item, index) {
  return { index, type: item.type, sha256: createHash("sha256").update(JSON.stringify(item)).digest("hex") };
}

function compileKmapPatches(rows, renderedFlow, record, { structures } = {}) {
  const items = Array.isArray(renderedFlow) ? renderedFlow : renderedFlow.question;
  const qp = record.sourceReferences.questionPaper;
  const baseStructures = structures || record.content.subQuestionStructure[0].semanticNodes;
  const result = [];
  const used = new Set();
  for (const proof of rows) {
    assert.ok(proof.questionId === record.identity.questionId && proof.url === qp.url &&
      proof.pdfStorageKey === qp.storageKey && proof.sourcePdfSha256 === qp.fileHash && qp.pages.includes(proof.page),
    "K-map proof PDF identity changed");
    verifyNativeGrid(proof.nativeGrid, proof.prefilled);
    const { actualFillScope } = verifyLeafPair(proof, record, items);
    const { indexes, oldTable } = verifyGridPlacements(proof, record, items, baseStructures, actualFillScope);
    const loopSource = verifyLoopPlacement(proof, items, baseStructures, oldTable);
    const section = proof.page;
    const id = `${proof.scopeId}::KMAP::${section}:${indexes[0]}`;
    assert.ok([...indexes, proof.loopPlacement.index].every(index => !used.has(index)) &&
      !baseStructures.some(node => node.nodeId === id), "Conflicting K-map source placements");
    for (const index of [...indexes, proof.loopPlacement.index]) used.add(index);
    const { nativeGrid: native } = proof;
    const sourceBbox = rect(native.geometry.bbox);
    const node = {
      nodeId: id, nodeType: "KMAP_PRACTICE", projectionRole: "NATIVE_KARNAUGH_MAP",
      sourceOwning: false, ownerQuestionId: proof.scopeId, sourcePdfSha256: proof.sourcePdfSha256,
      sourcePageNumbers: [section], sourcePageNumber: section, sourceBbox,
      sourceBodyBbox: rect(native.geometry.bodyBbox),
      nativePdfDrawingIndexes: native.geometry.drawingIndexes,
      prefilled: proof.prefilled, fillScopeId: proof.fillScopeId, loopScopeId: proof.loopScopeId,
      fillAreaId: proof.fillAreaId, loopAreaId: proof.loopAreaId,
      rowAxis: native.rowAxis.text, columnAxis: native.columnAxis.text,
      rowLabels: native.rowLabels.map(label => label.text), columnLabels: native.columnLabels.map(label => label.text),
      cells: native.cells.map(({ rowIndex, columnIndex, value, bbox, draftIdentity }) => ({
        rowIndex, columnIndex, value, editable: !value, bbox: rect(bbox), ...(draftIdentity ? { draftIdentity } : {}),
      })),
    };
    const common = { nodeId: id, fillCueIndex: proof.fillCue.index, loopCueIndex: proof.loopCue.index,
      loopHeadingIndex: proof.loopHeading.index };
    result.push({
      scopeId: proof.scopeId, page: section, at: indexes[0], remove: indexes,
      items: [{ type: "kmapGrid", nodeId: id, page: section, bbox: sourceBbox, canonicalOwnerId: proof.scopeId,
        ...(proof.prefilled ? { scope: "sharedContext" } : { leafId: proof.fillScopeId, scope: "leaf", areaId: proof.fillAreaId }) }],
      structures: [node],
      kmapBinding: { role: "GRID", ...common, sourcePlacements: indexes.map(index => signedPlacement(items[index], index)) },
    }, {
      scopeId: proof.loopScopeId, page: section, at: proof.loopPlacement.index, remove: [proof.loopPlacement.index],
      items: [{ type: "kmapLoop", nodeId: id, page: section, bbox: sourceBbox, canonicalOwnerId: proof.loopScopeId,
        leafId: proof.loopScopeId, scope: loopSource.scope ?? "leaf", fillScopeId: proof.fillScopeId, areaId: proof.loopAreaId }],
      structures: [],
      kmapBinding: { role: "LOOP", ...common,
        sourcePlacements: [signedPlacement(loopSource, proof.loopPlacement.index)] },
    });
  }
  return result;
}

module.exports = { compileKmapPatches };

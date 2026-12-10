"use strict";

const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");

const edges = ["xMin", "yMin", "xMax", "yMax"];
const validBounds = values => Array.isArray(values) && values.length === 4 && values.every(Number.isFinite)
  && values[0] < values[2] && values[1] < values[3];
const bbox = value => {
  const points = edges.map(key => value?.[key]);
  return validBounds(points) ? points : null;
};
const box = points => Object.fromEntries(edges.map((edge, index) => [edge, points[index]]));
const owner = (item, questionId) => item.leafId || item.canonicalOwnerId || questionId;
const overlaps = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const contains = (a, b) => a[0] - .02 <= b[0] && a[1] - .02 <= b[1] &&
  b[2] <= a[2] + .02 && b[3] <= a[3] + .02;
const responseTypes = new Set(["visual_response_area", "structured_response_area", "inferred_text_response_area"]);

function exactItem(placement, items, scopeId, questionId, page) {
  const matches = items.flatMap((item, index) =>
    item.page === page && owner(item, questionId) === scopeId && isDeepStrictEqual(item, placement?.item) ? [index] : []);
  assert.equal(matches.length, 1, "Drawing proof item does not bind exactly one original scope placement");
  return matches[0];
}

function verifyGraphicLabel(item, proof, crop, drawingIndexes) {
  const sourceIds = item.sourceSpanIds;
  const itemBounds = bbox(item.bbox);
  const line = item.lines?.[0];
  const text = String(item.text || "").replace(/\s+/g, " ").trim();
  assert.ok(item.type === "code" && !item.nodeId && itemBounds && item.lines?.length === 1 &&
    !line.slotIds?.length && line.printedLineNumber == null && !line.parts?.some(part => part.type === "response") &&
    line.text === text && isDeepStrictEqual(bbox(line.bbox), itemBounds) && isDeepStrictEqual(proof.sourceSpanIds, sourceIds) &&
    proof.text === text && validBounds(proof.bbox) && contains(proof.bbox, itemBounds) && contains(itemBounds, proof.bbox),
  "Graphic label does not bind a single fixed line and its source spans");
  assert.ok(Array.isArray(proof.spans) && proof.spans.length > 0 && Array.isArray(sourceIds) &&
    isDeepStrictEqual(proof.spans.map(span => span.id).sort(), [...sourceIds].sort()) &&
    proof.spans.map(span => span.text).join(" ") === text &&
    new Set(proof.spans.map(span => span.pathIndex)).size === proof.spans.length,
  "Graphic label has no distinct native spans and paths");
  for (const span of proof.spans) {
    assert.ok(validBounds(span.bbox) && validBounds(span.pathBbox) && contains(itemBounds, span.bbox) &&
      contains(span.pathBbox, span.bbox) && contains(crop, span.pathBbox) && drawingIndexes.includes(span.pathIndex),
    "Graphic label glyphs are outside their printed shape");
  }
  return { ...proof, bbox: box(proof.bbox),
    spans: proof.spans.map(span => ({ ...span, bbox: box(span.bbox), pathBbox: box(span.pathBbox) })) };
}

function verifyGraphicLabelTopology(labels, cue) {
  if (!labels.length) return;
  const spans = labels.flatMap(label => label.spans);
  assert.equal(new Set(spans.map(span => span.pathIndex)).size, spans.length, "Graphic labels share a native shape");
  const flowchartPair = /\bcomplete\b.*\bflowchart\b/i.test(cue) && labels.length === 2 &&
    labels.every(label => label.spans.length === 1 && label.spans[0].role === "FLOWCHART_TERMINATOR") &&
    labels[0].text === "START" && labels[1].text === "STOP" && spans[0].pathBbox.yMax < spans[1].pathBbox.yMin;
  const syntaxPair = /\bcomplete\b.*\bsyntax diagram\b/i.test(cue) && labels.length === 1 && spans.length === 2 &&
    spans[0].role === "SYNTAX_NONTERMINAL" && /^[A-Za-z][A-Za-z0-9_-]{0,29}$/.test(spans[0].text) &&
    spans[1].role === "SYNTAX_TERMINAL" && /^[=+*/(),.:<>|^!?-]{1,3}$/.test(spans[1].text) &&
    spans[0].pathBbox.xMax < spans[1].pathBbox.xMin;
  assert.ok(flowchartPair || syntaxPair, "Graphic label topology does not match its original instruction");
}

function verifySourceGrid(proof, row, node, item, crop) {
  const drawingIds = row.geometry.pathIndexes.map(index => `${row.page}:drawing:${index}`);
  assert.ok(node?.nodeType === "TABLE" && node.projectionRole === "SOURCE_GRID" && node.sourceOwning === false &&
    node.sourcePdfSha256 === row.sourcePdfSha256 && node.ownerQuestionId === row.questionId &&
    isDeepStrictEqual(node.sourcePageNumbers, [row.page]) && isDeepStrictEqual(node.sourceBbox, item.bbox) &&
    isDeepStrictEqual(proof.sourceSpanIds, node.sourceSpanIds) &&
    isDeepStrictEqual(proof.sourceDrawingIds, node.sourceDrawingIds) &&
    isDeepStrictEqual(proof.sourceDrawingIds, drawingIds) && validBounds(proof.bbox) &&
    contains(proof.bbox, bbox(item.bbox)) && contains(bbox(item.bbox), proof.bbox) &&
    contains(crop, proof.bbox) && node.rows.flatMap(row => row.cells).every(cell =>
      cell.editable === false && !cell.responseAreaId && !cell.answerLines?.length),
  "Drawing cannot change the original source grid or editable cells");
}

function verifyChart(proof, node, cue, chartIndex, cueIndex, responseIndex, crop, drawingIndexes) {
  assert.ok(/\bcomplete\b.*\bstructure chart\b/i.test(cue.text) &&
    chartIndex === cueIndex + 1 && responseIndex === chartIndex + 1);
  const modules = new Map(proof.moduleBoxes.map(module => [module.pathIndex, module.bbox]));
  assert.ok(modules.size === 6 && proof.moduleBoxes.length === modules.size && [...modules].every(([index, bounds]) =>
    drawingIndexes.includes(index) && validBounds(bounds) && contains(crop, bounds)),
  "Structure chart does not have six distinct original modules");
  const edges = proof.branchEdges;
  assert.ok(edges.length === modules.size - 1 && new Set(edges.map(edge => edge.to)).size === edges.length &&
    new Set(edges.map(edge => edge.pathIndex)).size === edges.length && edges.every(edge => {
      const from = modules.get(edge.from);
      const to = modules.get(edge.to);
      return from && to && drawingIndexes.includes(edge.pathIndex) && !modules.has(edge.pathIndex) &&
        edge.start.length === 2 && edge.end.length === 2 && edge.start.every(Number.isFinite) &&
        edge.end.every(Number.isFinite) && Math.abs(edge.start[1] - from[3]) < .2 &&
        Math.abs(edge.end[1] - to[1]) < .2 && edge.start[1] + 4 < edge.end[1] &&
        from[0] < edge.start[0] && edge.start[0] < from[2] && to[0] < edge.end[0] && edge.end[0] < to[2];
    }), "Structure chart modules are not joined by their original branches");
  const labels = proof.labels;
  const normalize = value => value.replace(/\s+/g, " ").trim();
  assert.ok(isDeepStrictEqual(labels.map(label => label.id), proof.sourceSpanIds) &&
    labels.every(label => /^[A-Za-z][A-Za-z0-9_]{0,29}$/.test(label.text) && validBounds(label.bbox) &&
      contains(proof.bbox, label.bbox)) &&
    normalize(labels.map(label => label.text).join(" ")) ===
      normalize(node.rows.flatMap(row => row.cells).map(cell => cell.text).join(" ")),
  "Structure chart labels do not match the source grid spans");
  const { placement, ...recorded } = proof;
  return { ...recorded, bbox: box(proof.bbox),
    moduleBoxes: proof.moduleBoxes.map(module => ({ ...module, bbox: box(module.bbox) })),
    labels: labels.map(label => ({ ...label, bbox: box(label.bbox) })) };
}

function verifyGridReference(proof, node, row, flow, cue, crop) {
  const grid = node.rows.slice(1).map(row => row.cells);
  assert.ok(/\bdraw loop\(s\).*\bin the k.map\b/i.test(cue.text) && node.rowCount === 5 && node.columnCount === 5 &&
    grid.length === 4 && grid.every((cells, index) => cells.length === 4 && cells.every((cell, column) =>
      /^[01]$/.test(cell.text) && cell.sourceSpanIds?.length === 1 && cell.rowIndex === index + 1 &&
      cell.columnIndex === column + 1 && cell.rowSpan === 1 && cell.colSpan === 1)) &&
    new Set(grid.flatMap(cells => cells.flatMap(cell => cell.sourceSpanIds))).size === 16 &&
    isDeepStrictEqual(grid.map(cells => cells.map(cell => cell.text)), proof.rows),
  "Annotation requires a fully printed 4 × 4 original K-map");
  assert.ok(proof.axisLabels.length === 2 && proof.axisPlacements.length === 2);
  const axisIndexes = proof.axisPlacements.map((placement, index) => {
    const position = exactItem(placement, flow, row.scopeId, row.questionId, row.page);
    const axis = flow[position];
    const label = proof.axisLabels[index];
    const itemBounds = bbox(axis.bbox);
    assert.ok(axis.scope === "sharedContext" && axis.type === "text" && /^[A-Z]{2}$/.test(axis.text) &&
      axis.text === label.text && isDeepStrictEqual(axis.sourceSpanIds, [label.id]) &&
      itemBounds && validBounds(label.bbox) && contains(crop, label.bbox) &&
      contains(label.bbox, itemBounds) && contains(itemBounds, label.bbox),
    "K-map axis is not the preserved original printed label");
    return position;
  });
  const { placement, axisPlacements, ...recorded } = proof;
  const receipt = { ...recorded, bbox: box(proof.bbox),
    axisLabels: proof.axisLabels.map(label => ({ ...label, bbox: box(label.bbox) })) };
  return { axisIndexes, receipt };
}

function verifyContinuation(proof, row, cue, cueIndex, response, scope, qp, crop, sourceInk, mark, paths) {
  const { sourcePage, instructionIndex, sourceSpanIds, frame, pageSize } = proof;
  assert.ok(sourcePage === row.page + 1 && scope.physicalPages.includes(sourcePage) && qp.pages.includes(sourcePage) &&
    instructionIndex === cueIndex && /\bdraw\b.*\bflowchart on the following page\b/i.test(cue.text) &&
    Array.isArray(sourceSpanIds) && sourceSpanIds.length > 0 && isDeepStrictEqual(sourceSpanIds, cue.sourceSpanIds) &&
    response.responseType === "visual_response_area" && !response.bbox,
  "Next-page frame does not bind its original instruction and answer area");
  assert.ok(Array.isArray(pageSize) && pageSize.length === 2 && pageSize.every(length => Number.isFinite(length) && length > 0) &&
    validBounds(frame.bbox) && isDeepStrictEqual(frame.bbox, sourceInk) &&
    (frame.bbox[2] - frame.bbox[0]) > .7 * pageSize[0] && (frame.bbox[3] - frame.bbox[1]) > .7 * pageSize[1] &&
    contains(crop, frame.bbox) && frame.bbox[3] < mark[1] &&
    isDeepStrictEqual(paths, [frame.pathIndex]),
  "Next-page drawing frame and score are not independently bounded");
  return { ...proof, frame: { ...frame, bbox: box(frame.bbox) } };
}

function verifyDrawing(row, flow, record) {
  const questionId = record.identity.questionId;
  const scopes = record.content.subQuestionStructure;
  const scope = scopes.find(item => item.questionId === row.scopeId);
  const qp = record.sourceReferences.questionPaper;
  const crop = row.geometry?.bbox;
  const paths = row.geometry?.pathIndexes;
  const sourceInk = row.geometry?.contentBbox;
  const mark = row.boundMark?.bbox;
  assert.equal(row.questionId, questionId);
  assert.equal(row.url, qp.url);
  assert.equal(row.pdfStorageKey, qp.storageKey);
  assert.equal(row.sourcePdfSha256, qp.fileHash);
  assert.ok(scope?.physicalPages.includes(row.page) && qp.pages.includes(row.page), "Drawing is outside the original question pages");
  assert.ok(validBounds(crop) && validBounds(mark) && validBounds(sourceInk) &&
    contains(crop, sourceInk) && !overlaps(crop, mark) && Number.isFinite(scope.marks) &&
    scope.marks === row.boundMark.value, "Drawing crop conflicts with the source score or visible scaffold");
  assert.ok(Array.isArray(paths) && paths.length && new Set(paths).size === paths.length &&
    paths.every(index => Number.isInteger(index) && index >= 0), "Drawing has no unique native PDF vector observations");

  const cueIndex = exactItem(row.cue, flow, row.scopeId, questionId, row.page);
  const cue = flow[cueIndex];
  const cueBounds = bbox(cue.bbox);
  const gridProof = row.nativeGridReference;
  const chartProof = row.nativeStructureChart;
  assert.ok(!gridProof || !chartProof, "A drawing cannot replace and preserve the same source structure");
  const continuation = row.nativeContinuation;
  const validCuePosition = continuation || (gridProof ? cueBounds?.[1] >= crop[3] : cueBounds?.[3] <= crop[1]);
  const drawingCue = gridProof ? /\bk.map\b/i : /\b(?:flowchart|diagram|circuit|lines?|chart)\b/i;
  assert.ok(cue.type === "text" && /\b(?:draw|complete|annotate|connect|link|join)\b/i.test(cue.text) &&
    drawingCue.test(cue.text) && validCuePosition, "Drawing does not follow its original printed instruction");

  const responseIndex = exactItem(row.response, flow, row.scopeId, questionId, row.page);
  const response = flow[responseIndex];
  assert.ok(responseIndex > cueIndex && response.type === "response" && responseTypes.has(response.responseType) &&
    response.responseType === row.response.responseType && response.areaId === row.response.areaId &&
    response.areaId?.startsWith(row.scopeId + "::") && !response.nodeId &&
    (response.responseType === "visual_response_area" || !response.bbox),
  "Source response is not the original, unbound drawing placement");

  const protectedLabels = [];
  const captions = (row.absorbed || []).map(entry => {
    const index = exactItem(entry, flow, row.scopeId, questionId, row.page);
    const item = flow[index];
    assert.ok(index > cueIndex && index < responseIndex && item.text?.trim() &&
      bbox(item.bbox) && contains(crop, bbox(item.bbox)), "Drawing can only absorb its printed labels");
    if (entry.graphicLabel) protectedLabels.push(verifyGraphicLabel(item, entry.graphicLabel, crop, paths));
    else assert.equal(item.type, "text", "A non-text label requires independent native shape and span evidence");
    return index;
  });
  verifyGraphicLabelTopology(protectedLabels, cue.text);
  const remove = [responseIndex, ...captions];
  const permittedOverlap = [];
  let nativeGridReference;
  let nativeStructureChart;
  const structureProof = gridProof || chartProof;
  let nativeContinuation;
  if (continuation) {
    assert.ok(!structureProof && captions.length === 0 && !flow.some(item => item.page === continuation.sourcePage),
      "Next-page drawing must not consume other presentation content");
    nativeContinuation = verifyContinuation(continuation, row, cue, cueIndex, response, scope, qp, crop, sourceInk, mark, paths);
  }
  if (structureProof) {
    assert.equal(captions.length, 0, "A drawing structure cannot also remove unrelated labels");
    const ownerId = gridProof ? questionId : row.scopeId;
    const i = exactItem(structureProof.placement, flow, ownerId, questionId, row.page);
    const item = flow[i];
    const node = scopes[0].semanticNodes.find(node => node.nodeId === structureProof.nodeId);
    assert.ok(item.type === "table" && item.nodeId === structureProof.nodeId &&
      flow.filter(item => item.nodeId === structureProof.nodeId).length === 1);
    verifySourceGrid(structureProof, row, node, item, crop);
    if (gridProof) {
      assert.ok(i < cueIndex && item.scope === "sharedContext");
      const { axisIndexes, receipt } = verifyGridReference(gridProof, node, row, flow, cue, crop);
      assert.ok(axisIndexes.every(index => index < cueIndex));
      nativeGridReference = receipt;
      permittedOverlap.push(i, ...axisIndexes);
    } else {
      assert.ok(item.scope === "leaf");
      nativeStructureChart = verifyChart(chartProof, node, cue, i, cueIndex, responseIndex, crop, paths);
      remove.push(i);
    }
  }
  remove.sort((a, b) => a - b);
  const used = new Set(remove);
  assert.equal(used.size, remove.length, "Drawing proof repeats a source placement");
  for (const [index, item] of flow.entries()) {
    if (item.page !== (nativeContinuation?.sourcePage || row.page) || used.has(index) || permittedOverlap.includes(index)) continue;
    const bounds = bbox(item.bbox);
    assert.ok(!bounds || overlaps(crop, bounds) <= .5, "Drawing crop overlaps unrelated question content");
  }
  return { remove, response, protectedLabels, nativeGridReference, nativeStructureChart, nativeContinuation };
}

function compileExistingDrawing(row, flow, record) {
  const { questionId } = record.identity;
  const [root, ...children] = record.content.subQuestionStructure;
  const scope = [root, ...children].find(item => item.questionId === row.scopeId);
  const qp = record.sourceReferences.questionPaper;
  assert.ok(row.disposition === "REUSE_PROVED_CROP_AS_WRITABLE_BACKGROUND" &&
    row.questionId === questionId && row.sourcePdfSha256 === qp.fileHash && row.pdfStorageKey === qp.storageKey &&
    isDeepStrictEqual(row.scopePhysicalPages, scope?.physicalPages) && qp.pages.includes(row.sourcePage),
  "Existing scaffold is not bound to the original paper and scope");
  const confirmed = proof => {
    const { flowIndex, ...item } = proof;
    assert.equal(flowIndex, exactItem({ item }, flow, row.scopeId, questionId, item.page));
    return flowIndex;
  };
  const figureIndex = confirmed(row.originalFigureItem);
  const responseIndex = confirmed(row.originalResponseItem);
  const instructionIndex = confirmed(row.originalInstruction);
  const figure = flow[figureIndex], response = flow[responseIndex], cue = flow[instructionIndex];
  const original = root.semanticNodes.find(node => node.nodeId === figure.nodeId);
  assert.ok(original && original.sourcePdfSha256 === qp.fileHash && original.assetSha256 === row.originalCrop.assetSha256 &&
    original.visualAsset === row.originalCrop.visualAsset &&
    isDeepStrictEqual(row.originalCrop.sourceBbox, original.sourceBbox) &&
    isDeepStrictEqual(figure.bbox, original.sourceBbox), "Existing scaffold changed original crop bytes or bounds");
  return {
    scopeId: row.scopeId, page: figure.page, at: figureIndex, remove: [figureIndex, responseIndex],
    items: [{
      type: "drawingResponse", leafId: row.scopeId, scope: response.scope, areaId: response.areaId,
      page: figure.page, nodeId: figure.nodeId, bbox: original.sourceBbox,
      sourceFigure: { figureIndex, responseIndex, instructionIndex, assetSha256: original.assetSha256,
        sourceSpanIds: cue.sourceSpanIds },
    }],
    structures: [],
  };
}

async function compileDrawingPatches(rows, renderedFlow, record, { writeCrop }) {
  const flow = Array.isArray(renderedFlow) ? renderedFlow : renderedFlow.question;
  const patches = [];
  const taken = new Set();
  for (const row of rows) {
    if (row.originalCrop) {
      patches.push(compileExistingDrawing(row, flow, record));
      continue;
    }
    const { remove, response, protectedLabels, nativeGridReference, nativeStructureChart, nativeContinuation } =
      verifyDrawing(row, flow, record);
    const sourcePage = nativeContinuation?.sourcePage || row.page;
    assert.ok(remove.every(index => !taken.has(index)), "Drawing proofs overlap");
    for (const index of remove) taken.add(index);
    const crop = await writeCrop(nativeContinuation ? { ...row, page: sourcePage } : row);
    const nodeId = row.scopeId + "::VISUAL_PRACTICE_PDF::" + sourcePage + ":" + response.areaId.split("::").at(-1);
    const bounds = box(row.geometry.bbox);
    patches.push({
      scopeId: row.scopeId, page: row.page, remove, at: remove[0], evidenceOrdinal: row.ordinal,
      items: [{ type: "drawingResponse", leafId: row.scopeId, canonicalOwnerId: row.scopeId,
        scope: response.scope, areaId: response.areaId, page: row.page, nodeId, bbox: bounds }],
      structures: [{
        nodeId, nodeType: "VISUAL_PRACTICE_PDF", projectionRole: "NATIVE_DRAWING_SCAFFOLD",
        ownerQuestionId: row.scopeId, sourceOwning: false,
        sourcePdfSha256: row.sourcePdfSha256, sourcePageNumbers: [sourcePage], sourcePageNumber: sourcePage,
        sourceBbox: bounds, nativePdfDrawingIndexes: row.geometry.pathIndexes,
        ...(protectedLabels.length ? { nativeGraphicLabels: protectedLabels } : {}),
        ...(nativeGridReference ? { nativeGridReference } : {}),
        ...(nativeStructureChart ? { nativeStructureChart } : {}),
        ...(nativeContinuation ? { nativeContinuation } : {}),
        visualAsset: crop.visualAsset, assetSha256: crop.assetSha256,
      }],
    });
  }
  return patches;
}

module.exports = { compileDrawingPatches };

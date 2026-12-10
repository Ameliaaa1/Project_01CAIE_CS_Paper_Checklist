"use strict";

const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");

const edges = ["xMin", "yMin", "xMax", "yMax"];
const validBounds = values => Array.isArray(values) && values.length === 4 && values.every(Number.isFinite) &&
  values[0] < values[2] && values[1] < values[3];
const coords = box => box && edges.map(key => box[key]);
const pdfBox = values => Object.fromEntries(edges.map((key, index) => [key, values[index]]));
const inside = (a, b, delta = .12) => validBounds(a) && validBounds(b) &&
  a[0] >= b[0] - delta && a[1] >= b[1] - delta && a[2] <= b[2] + delta && a[3] <= b[3] + delta;
const text = value => String(value ?? "").replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();
const own = (item, questionId) => item.leafId || item.canonicalOwnerId || questionId;
const boxUnion = boxes => [
  Math.min(...boxes.map(box => box[0])), Math.min(...boxes.map(box => box[1])),
  Math.max(...boxes.map(box => box[2])), Math.max(...boxes.map(box => box[3])),
];
const pathIndexes = paths => Array.isArray(paths) && paths.length > 0 &&
  new Set(paths).size === paths.length && paths.every(value => Number.isInteger(value) && value >= 0);
const edgeWidths = values => values.slice(1).map((value, index) => value - values[index]);
const staticTable = node => node.rows.every(row => row.cells.every(cell =>
  !cell.editable && !cell.responseAreaId && !cell.answerLines?.length));

function boundEvidence(row, record) {
  const questionId = record.identity.questionId;
  const qp = record.sourceReferences.questionPaper;
  const root = record.content.subQuestionStructure[0];
  const scope = record.content.subQuestionStructure.find(scope => scope.questionId === row.scopeId);
  assert.equal(row.questionId, questionId);
  assert.equal(row.url, qp.url);
  assert.equal(row.pdfStorageKey, qp.storageKey);
  assert.equal(row.sourcePdfSha256, qp.fileHash);
  assert.ok(scope?.physicalPages.includes(row.page) && qp.pages.includes(row.page), "Table proof does not match physical source scope");
  return root;
}

function binding(entry, row, flow, allowShared = false) {
  const item = flow[entry.index];
  const baseScope = row.scopeId === row.questionId && item?.scope === "sharedContext";
  assert.ok(Number.isInteger(entry.index) && item && item.page === row.page &&
    isDeepStrictEqual(entry.item, item) && (own(item, row.questionId) === row.scopeId || allowShared && baseScope),
  "Source placement changed its content, physical page, or owner");
  return item;
}

function originalTable(entry, row, flow, root) {
  const item = binding(entry, row, flow);
  const node = root.semanticNodes.find(node => node.nodeId === item.nodeId);
  assert.ok(item.type === "table" && node?.nodeType === "TABLE" &&
    node.sourcePdfSha256 === row.sourcePdfSha256 && isDeepStrictEqual(node.sourceBbox, item.bbox) &&
    node.sourcePageNumbers?.includes(row.page) && flow.filter(candidate => candidate.nodeId === item.nodeId).length === 1,
  "Table does not match its unique original node");
  return { item, node };
}

function verifyWords(words, bounds, expected) {
  assert.ok(Array.isArray(words) && words.every(w => text(w.text) && inside(w.bbox, bounds, 1.2) &&
    Array.isArray(w.location) && w.location.length === 3 && w.location.every(Number.isInteger)),
  "Printed text lacks local original PDF word bounds");
  const sorted = [...words].sort((a, b) => {
    const y = (a.bbox[1] + a.bbox[3] - b.bbox[1] - b.bbox[3]) / 2;
    return Math.abs(y) > 3 ? y : a.bbox[0] - b.bbox[0];
  });
  assert.equal(text(sorted.map(word => word.text).join(" ")), text(expected), "Original printed text no longer matches its proof");
}

function labelCell(parts, rowIndex, columnIndex, extras = {}) {
  const labels = parts.map(part => part.text);
  return {
    rowIndex, columnIndex, rowSpan: 1, colSpan: 1, text: labels.join("\n"),
    role: "ROW_LABEL", borderless: true, editable: false, textAlign: "left", verticalAlign: "middle",
    sourceSpanIds: parts.flatMap(part => part.sourceSpanIds || []),
    ...(parts.length ? { bbox: pdfBox(boxUnion(parts.map(part => coords(part.bbox)))) } : {}),
    runs: parts.flatMap((part, index) => [
      ...(index ? [{ text: "\n" }] : []),
      ...(part.runs?.map(run => run.text).join("") === part.text ? part.runs : [{ text: part.text, bold: true }]),
    ]),
    ...extras,
  };
}

function attachRowLabels(row, flow, root) {
  const { item, node } = originalTable(row.table, row, flow, root);
  const gridBounds = coords(item.bbox);
  const labels = new Map();
  const remove = [row.table.index];
  assert.ok(pathIndexes(row.nativePathIndexes) && row.rows.length === node.rowCount);
  for (const rowProof of row.rows) {
    const matching = node.rows.find(candidate => candidate.rowIndex === rowProof.rowIndex);
    assert.ok(matching && !labels.has(rowProof.rowIndex) && rowProof.texts.length >= 1 && rowProof.texts.length <= 2);
    const parts = rowProof.texts.map(proof => {
      const original = binding(proof, row, flow, item.scope === "sharedContext");
      const b = coords(original.bbox);
      const y = (b[1] + b[3]) / 2;
      assert.ok(original.type === "text" && b[2] <= gridBounds[0] + .2 &&
        matching.cells.some(cell => cell.rowSpan === 1 && cell.bbox && cell.bbox.yMin < y && y < cell.bbox.yMax),
      "Printed label no longer aligns with its table row");
      verifyWords(proof.sourceWords, b, original.text);
      remove.push(proof.index);
      return original;
    });
    labels.set(rowProof.rowIndex, labelCell(parts, rowProof.rowIndex, -1));
  }
  const changed = {
    ...node, displayGrid: true,
    rows: node.rows.map(gridRow => ({
      ...gridRow, isHeader: row.columnHeader ? false : gridRow.isHeader ?? gridRow.rowIndex === 0,
      cells: [labels.get(gridRow.rowIndex), ...gridRow.cells],
    })),
  };
  if (row.framedLeadingColumn) {
    const frame = row.framedLeadingColumn;
    assert.ok(staticTable(node) && validBounds(frame.bbox) &&
      Math.abs(frame.bbox[2] - gridBounds[0]) <= .1 && Math.abs(frame.bbox[1] - gridBounds[1]) <= .1 &&
      Math.abs(frame.bbox[3] - gridBounds[3]) <= .1 && pathIndexes(frame.nativePathIndexes) &&
      Number.isInteger(frame.fillPathIndex) && frame.fillPathIndex >= 0 &&
      isDeepStrictEqual(frame.headerFill, node.rows[0].cells[0].fill));
    assert.equal(frame.yEdges.length, changed.rows.length + 1);
    for (const [index, gridRow] of changed.rows.entries()) {
      const cell = gridRow.cells[0];
      const cellBox = [frame.bbox[0], frame.yEdges[index], frame.bbox[2], frame.yEdges[index + 1]];
      assert.ok(inside(coords(cell.bbox), cellBox));
      cell.bbox = pdfBox(cellBox);
      cell.borderless = false;
      if (gridRow.isHeader) {
        cell.role = "COLUMN_HEADER";
        cell.fill = frame.headerFill;
      }
    }
    changed.sourceBbox = pdfBox([frame.bbox[0], ...gridBounds.slice(1)]);
  }
  if (row.columnHeader) {
    const { binding: proof, cells } = row.columnHeader;
    const heading = binding(proof, row, flow, item.scope === "sharedContext");
    const b = coords(heading.bbox);
    assert.ok(heading.type === "text" && b[3] <= gridBounds[1] + .2 && cells.length === node.columnCount);
    verifyWords(proof.sourceWords, b, heading.text);
    assert.equal(text(cells.flat().map(word => word.text).join(" ")), text(heading.text));
    const heads = [labelCell([], -1, -1, { role: "COLUMN_HEADER" }), ...cells.map((words, index) => {
      const bounds = coords(node.rows[0].cells[index].bbox);
      assert.ok(words.every(word => word.bbox[0] >= bounds[0] - .15 && word.bbox[2] <= bounds[2] + .15));
      const printed = { text: words.map(word => word.text).join(" "), bbox: pdfBox(boxUnion(words.map(word => word.bbox))) };
      return labelCell([printed], -1, index, { role: "COLUMN_HEADER", textAlign: "center" });
    })];
    changed.rows.unshift({ rowIndex: -1, isHeader: true, cells: heads });
    remove.push(proof.index);
  }
  return { scopeId: row.scopeId, page: row.page, at: Math.min(...remove), remove, items: [{ ...item, ...(row.framedLeadingColumn && { bbox: changed.sourceBbox }) }], structures: [changed] };
}

function fixedGrid(proof, row, id) {
  const { bbox, xEdges, yEdges, rows, nativePathIndexes, outsideLeftBoundary } = proof;
  assert.ok(validBounds(bbox) && pathIndexes(nativePathIndexes) && xEdges.length >= 2 && yEdges.length >= 3 &&
    edgeWidths(xEdges).every(x => Number.isFinite(x) && x > 0) && edgeWidths(yEdges).every(x => Number.isFinite(x) && x > 0) &&
    rows.length === yEdges.length - 1);
  const colCount = xEdges.length - 1;
  const outside = typeof outsideLeftBoundary === "number";
  const projectedRows = rows.map((gridRow, r) => {
    assert.equal(gridRow.rowIndex, r);
    const total = gridRow.cells.reduce((width, c) => {
      assert.ok(Number.isInteger(c.colSpan) && c.colSpan >= 1 && c.columnIndex === width);
      return width + c.colSpan;
    }, 0);
    assert.equal(total, colCount);
    const cells = gridRow.cells.map(c => {
      const cBounds = [xEdges[c.columnIndex], yEdges[r], xEdges[c.columnIndex + c.colSpan], yEdges[r + 1]];
      assert.ok(isDeepStrictEqual(c.bbox, cBounds) && inside(c.bbox, bbox, .6), "Fixed grid cell has mismatched rule geometry");
      verifyWords(c.sourceWords, c.bbox, c.text);
      assert.ok(Array.isArray(c.continuationPaths) && c.continuationPaths.every(pathink =>
        !c.text && nativePathIndexes.includes(pathink.pathIndex) && Array.isArray(pathink.points) &&
        pathink.points.length === 4 && pathink.points.every(point => point.length === 2 &&
          point.every(value => Number.isFinite(value) && value >= 0 && value <= 1))));
      return {
        rowIndex: r, columnIndex: c.columnIndex, rowSpan: 1, colSpan: c.colSpan,
        bbox: pdfBox(c.bbox), text: c.text, textAlign: c.isHeader ? "center" : "left",
        isHeader: c.isHeader, editable: false, borderless: false,
        ...(c.continuationPaths.length ? { sourceContinuation: true,
          sourceContinuationPaths: c.continuationPaths.map(path => path.points) } : {}),
      };
    });
    if (outside) {
      const label = gridRow.outsideLabel;
      if (label) {
        assert.ok(label.bbox[2] < xEdges[0] && label.bbox[0] >= outsideLeftBoundary && /^(\d+|…|\.\.\.)$/.test(label.text));
        verifyWords(label.sourceWords, label.bbox, label.text);
      }
      cells.unshift(labelCell(label ? [{ text: label.text, bbox: pdfBox(label.bbox) }] : [], r, -1));
    }
    return { rowIndex: r, isHeader: gridRow.isHeader, cells };
  });
  return {
    nodeId: id, nodeType: "TABLE", projectionRole: "NATIVE_PARALLEL_GRID", ownerQuestionId: row.scopeId,
    sourcePdfSha256: row.sourcePdfSha256, sourceOwning: false, sourcePageNumbers: [row.page],
    sourceBbox: pdfBox(bbox), rowCount: projectedRows.length, columnCount: colCount,
    sourceDrawingIds: nativePathIndexes.map(index => `${row.page}:drawing:${index}`),
    rows: projectedRows, displayGrid: true,
    displayColumnWidths: [...(outside ? [xEdges[0] - outsideLeftBoundary] : []), ...edgeWidths(xEdges)],
  };
}

function parallelFixedTables(row, flow, root) {
  const [existing, ...captions] = row.bindings;
  const { item, node } = originalTable(existing, row, flow, root);

  assert.ok(staticTable(node) && row.grids.length === (row.retainExisting ? 1 : 2),
    "Parallel source tables must not claim editable cells");
  const remove = [existing.index, ...captions.map(proof => {
    const caption = binding(proof, row, flow);
    assert.equal(caption.type, "text");
    verifyWords(proof.sourceWords, coords(caption.bbox), caption.text);
    return proof.index;
  })];
  const gridBounds = row.grids.map(grid => grid.bbox);
  if (row.retainExisting) {
    assert.equal(row.companionSide, "RIGHT");
    gridBounds.unshift(coords(node.sourceBbox));
    assert.deepEqual(row.grids[0].rows.map(r => text(r.cells[0].text)), captions.map(p => text(p.item.text)));
  } else {
    const retained = row.grids.find(grid => inside(grid.bbox, coords(node.sourceBbox)) && inside(coords(node.sourceBbox), grid.bbox));
    assert.ok(retained && isDeepStrictEqual(
      retained.rows.map(row => row.cells.map(cell => text(cell.text))),
      node.rows.map(row => row.cells.map(cell => text(cell.text)))),
    "Existing printed table data changed");
  }
  const [left, right] = gridBounds;
  assert.ok(left[2] < right[0] && Math.abs(left[1] - right[1]) <= 1 && Math.abs(left[3] - right[3]) <= 1,
    "Native grids must be distinct and share physical row bands");
  const anchor = Math.min(...remove);
  const group = `${row.scopeId}::parallel:${row.page}:${anchor}`;
  const structures = row.grids.map((grid, index) => fixedGrid(grid, row, `${group}::GRID::${index}`));
  const items = structures.map(node => ({
    ...item, nodeId: node.nodeId, bbox: node.sourceBbox, parallelGroupId: group,
  }));
  if (row.retainExisting) items.unshift({ ...item, parallelGroupId: group });
  return { scopeId: row.scopeId, page: row.page, at: anchor, remove, items, structures };
}

function compileStageCaption(row, flow, root) {
  const { item, node } = originalTable(row.table, row, flow, root);
  const area = coords(item.bbox);
  const clock = binding(row.clockTitle, row, flow);
  assert.ok(clock.type === "text" && clock.text === "Clock cycles" && clock.bbox.yMax <= area[1] &&
    row.verticalParts.length === 2 && validBounds(row.verticalBox) && row.verticalBox[2] < area[0] &&
    node.columnCount === 13 && node.rows.length === 6 && pathIndexes(row.nativePathIndexes));
  verifyWords(row.clockTitle.sourceWords, coords(clock.bbox), clock.text);
  const vertical = row.verticalParts.map(proof => {
    const item = binding(proof, row, flow);
    assert.ok(item.type === "text" && inside(coords(item.bbox), row.verticalBox));
    verifyWords(proof.sourceWords, coords(item.bbox), item.text);
    return item;
  }).sort((a, b) => b.bbox.yMax - a.bbox.yMax);
  assert.equal(text(vertical.map(part => part.text).join(" ")), row.verticalText);
  const title = labelCell([clock], -1, 1, { role: "COLUMN_HEADER", colSpan: 12, textAlign: "center" });
  const side = labelCell([{ text: row.verticalText, bbox: pdfBox(row.verticalBox),
    sourceSpanIds: vertical.flatMap(part => part.sourceSpanIds || []) }], 1, -1,
  { rowSpan: 5, sourceVerticalLabel: true });
  const rows = node.rows.map(gridRow => ({
    ...gridRow,
    cells: gridRow.rowIndex === 0
      ? [labelCell([], 0, -1), { ...gridRow.cells[0], borderless: true }, ...gridRow.cells.slice(1)]
      : gridRow.rowIndex === 1 ? [side, ...gridRow.cells] : gridRow.cells,
  }));
  rows.unshift({ rowIndex: -1, isHeader: true, cells: [labelCell([], -1, -1), labelCell([], -1, 0), title] });
  const remove = [row.table.index, row.clockTitle.index, ...row.verticalParts.map(proof => proof.index)];
  return { scopeId: row.scopeId, page: row.page, at: Math.min(...remove), remove,
    items: [{ ...item }], structures: [{ ...node, rows, displayGrid: true }] };
}

function matchingTokens(actual, expected) {
  const tokens = value => text(value).replace(/…/g, "...").match(/[\p{L}\p{N}_#<>]+|[^\p{L}\p{N}_\s]/gu) || [];
  const available = tokens(actual);
  for (const value of tokens(expected)) {
    const index = available.indexOf(value);
    if (index < 0) return false;
    available.splice(index, 1);
  }
  return true;
}

function sourceFigureBinding(proof, row, flow, root) {
  const item = binding(proof, row, flow, row.scopeId === row.questionId &&
    row.bindings.every(entry => entry.item.scope === "sharedContext"));
  assert.ok(inside(coords(item.bbox), row.geometry.bbox) && ["text", "code", "table", "figure"].includes(item.type));
  if (item.type === "table" || item.type === "figure") {
    const node = root.semanticNodes.find(node => node.nodeId === item.nodeId);
    assert.ok(node?.sourcePdfSha256 === row.sourcePdfSha256 && node.sourcePageNumbers?.includes(row.page));
    if (item.type === "table") {
      assert.ok(node.nodeType === "TABLE" && staticTable(node), "Crop cannot absorb table response fields");
    } else {
      assert.ok(node.nodeType === "VISUAL_SEMANTIC_REGION" && node.sourceOwning === false);
    }
  } else {
    const expected = item.text;
    if (proof.mode === "EXACT") verifyWords(proof.sourceWords, coords(item.bbox), expected);
    else {
      assert.ok(proof.mode === "SAME_LOCATED_TOKENS" && proof.sourceWords.length &&
        proof.sourceWords.every(word => inside(word.bbox, coords(item.bbox), 1.2) &&
          Array.isArray(word.location) && word.location.length === 3 && word.location.every(Number.isInteger)) &&
        matchingTokens(proof.sourceWords.map(word => word.text).join(" "), expected));
    }
    if (item.type === "code") {
      assert.ok(!item.nodeId && item.lines?.length && item.sourceSpanIds?.length &&
        item.lines.every(line => !line.slotIds?.length && line.printedLineNumber == null &&
          !line.parts?.some(part => part.type === "response")), "Crop cannot absorb editable or numbered code");
    }
  }
  return item;
}

async function compileSourceFigure(row, flow, root, writeCrop) {
  const { bbox, contentBbox, pathIndexes: indexes } = row.geometry;
  const modes = ["MEMORY_SIDE_BY_SIDE", "GATE_WITH_TABLE", "POINTER_WITH_TABLE", "MEMORY_WITH_TRACE",
    "SAMPLE_DIAGRAM", "COORDINATE_DIAGRAM", "CIRCUIT_DIAGRAM"];
  assert.ok(modes.includes(row.figureMode) && pathIndexes(indexes) && inside(contentBbox, bbox) && row.bindings.length &&
    typeof row.label === "string" && row.label);
  const sources = row.bindings.map(proof => sourceFigureBinding(proof, row, flow, root));
  const remove = row.bindings.map(proof => proof.index);
  const paired = ["GATE_WITH_TABLE", "MEMORY_WITH_TRACE"].includes(row.figureMode);
  assert.equal(Boolean(row.existingTable), paired);
  let retained;
  if (paired) {
    retained = originalTable(row.existingTable, row, flow, root).item;
    assert.ok(bbox[2] < retained.bbox.xMin && bbox[1] < retained.bbox.yMax && bbox[3] > retained.bbox.yMin);
    remove.push(row.existingTable.index);
  }
  const unrelated = flow.filter((item, index) => item.page === row.page && item.bbox && !remove.includes(index));
  for (const item of unrelated) {
    const [a, b, c, d] = coords(item.bbox);
    const overlap = Math.max(0, Math.min(c, bbox[2]) - Math.max(a, bbox[0])) *
      Math.max(0, Math.min(d, bbox[3]) - Math.max(b, bbox[1]));
    assert.ok(overlap <= 1.2, "Printed region overlaps neighboring original content");
  }
  const at = Math.min(...remove);
  const primary = retained || sources.find(item => item.type === "table" || item.type === "figure") || sources[0];
  const group = `${row.scopeId}::parallel:${row.page}:${at}`;
  const nodeId = `${group}::FIGURE`;
  const crop = await writeCrop(row);
  assert.ok(/^crops\/[a-f0-9]{64}\.png$/.test(crop.visualAsset) && /^[a-f0-9]{64}$/.test(crop.assetSha256),
    "Printed region crop was not bound to its bytes");
  const placement = {
    type: "figure", nodeId, bbox: pdfBox(bbox), page: row.page, label: row.label,
    ...(primary.scope && { scope: primary.scope }),
    ...(row.scopeId !== row.questionId && { leafId: row.scopeId }),
    canonicalOwnerId: row.scopeId, ...(paired && { parallelGroupId: group }),
  };
  const structure = {
    nodeId, nodeType: "VISUAL_SEMANTIC_REGION", projectionRole: "NATIVE_PRINTED_FIGURE", semanticKind: "VECTOR_FIGURE",
    sourceOwning: false, sourcePdfSha256: row.sourcePdfSha256, sourceBbox: placement.bbox,
    sourcePageNumbers: [row.page], sourcePageNumber: row.page, ownerQuestionId: row.scopeId,
    nativePdfDrawingIndexes: indexes, ...crop,
    nativeParallelPresentation: { mode: row.figureMode, sourcePlacements: sources.map(({ type, bbox, nodeId, sourceSpanIds, text }) =>
      ({ type, bbox, ...(nodeId ? { nodeId } : {}), ...(sourceSpanIds ? { sourceSpanIds } : {}), ...(text ? { text } : {}) })) },
  };
  return { scopeId: row.scopeId, page: row.page, at, remove, items: [placement,
    ...(paired ? [{ ...retained, parallelGroupId: group }] : [])], structures: [structure] };
}

async function compileParallelTablePatches(rows, renderedFlow, record, { writeCrop } = {}) {
  const flow = Array.isArray(renderedFlow) ? renderedFlow : renderedFlow.question;
  const result = [];
  const used = new Set();
  for (const row of rows) {
    const root = boundEvidence(row, record);
    let patch;
    switch (row.kind) {
      case "ROW_LABELS": patch = attachRowLabels(row, flow, root); break;
      case "FIXED_TABLES": patch = parallelFixedTables(row, flow, root); break;
      case "STAGE_CAPTION": patch = compileStageCaption(row, flow, root); break;
      case "SOURCE_FIGURE": patch = await compileSourceFigure(row, flow, root, writeCrop); break;
      default: assert.fail("Unknown parallel-table proof type");
    }
    patch.remove.sort((a, b) => a - b);
    assert.ok(new Set(patch.remove).size === patch.remove.length && patch.remove.every(index => !used.has(index)),
      "Parallel-table proofs repeat a source placement");
    patch.remove.forEach(index => used.add(index));
    result.push(patch);
  }
  return result;
}

module.exports = { compileParallelTablePatches };

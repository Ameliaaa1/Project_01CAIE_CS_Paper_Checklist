"use strict";

const assert = require("node:assert/strict");

const coords = bbox => bbox && [bbox.xMin, bbox.yMin, bbox.xMax, bbox.yMax];
const nativeBox = ([xMin, yMin, xMax, yMax]) => ({ xMin, yMin, xMax, yMax });
const sameBox = (bbox, candidate) => bbox && candidate?.length === 4 &&
  coords(bbox).every((value, index) => Number.isFinite(value) && Math.abs(value - candidate[index]) <= .02);
const position = (row, column) => row + ":" + column;
const flowOwner = (item, rootId) => item?.leafId || item?.canonicalOwnerId || rootId;
const positiveWidths = edges => edges.slice(1).flatMap((value, index) => {
  const width = value - edges[index];
  return Number.isFinite(width) && width > 0 ? [width] : [];
});

function bindEvidence(row, record) {
  const source = record.sourceReferences.questionPaper;
  const scope = record.content.subQuestionStructure.find(scope => scope.questionId === row.scopeId);
  assert.equal(row.questionId, record.identity.questionId);
  assert.ok(scope?.physicalPages.includes(row.pdfPage), "Grid proof does not bind the assessment page");
  assert.equal(row.pdfStorageKey, source.storageKey);
  assert.equal(row.expectedPdfSha256, source.fileHash);
  assert.equal(row.actualPdfSha256, source.fileHash);
}

function sourceTextItem(entry, row, flow, rootId) {
  const item = flow[entry.flowIndex];
  assert.ok(item?.type === "text" && flowOwner(item, rootId) === row.scopeId && item.page === row.pdfPage &&
    item.text === entry.text && sameBox(item.bbox, entry.bbox), "Grid label no longer matches its source flow line");
  return item;
}

function labelCell(items, rowIndex, columnIndex, role, { borderless = true, colSpan = 1 } = {}) {
  const text = items.map(item => item.text).join("\n");
  const bbox = items.length ? {
    xMin: Math.min(...items.map(item => item.bbox.xMin)), yMin: Math.min(...items.map(item => item.bbox.yMin)),
    xMax: Math.max(...items.map(item => item.bbox.xMax)), yMax: Math.max(...items.map(item => item.bbox.yMax)),
  } : undefined;
  return {
    rowIndex, columnIndex, rowSpan: 1, colSpan, role, borderless, text, ...(bbox && { bbox }),
    textAlign: role === "ROW_LABEL" ? "left" : "center", verticalAlign: "middle", editable: false,
    sourceSpanIds: items.flatMap(item => item.sourceSpanIds || []),
    runs: items.flatMap((item, index) => [
      ...(index ? [{ text: "\n" }] : []),
      ...(item.runs?.map(run => run.text).join("") === item.text ? item.runs : [{ text: item.text }]),
    ]),
  };
}

function outsideColumns(labels, columnCount, rowIndex, withLeft) {
  const headers = [];
  if (withLeft) headers.push(labelCell(labels.get(-1) || [], rowIndex, -1, "COLUMN_HEADER"));
  for (let column = 0; column < columnCount; column++) {
    headers.push(labelCell(labels.get(column) || [], rowIndex, column, "COLUMN_HEADER"));
  }
  return headers;
}

function gutterCell(rowIndex) {
  return { rowIndex, columnIndex: -2, rowSpan: 1, colSpan: 1, text: "", borderless: true, blankGutter: true };
}

function splitHeaderText(proof, parts, original) {
  assert.equal(parts.map(part => part.text).join(" "), proof.text, "Printed header fragments lost source words");
  return parts.map(part => ({
    text: part.text, bbox: nativeBox(part.bbox),
    runs: [{ text: part.text, bold: original.runs?.every(run => run.bold || !run.text.trim()) }],
  }));
}

function borderedCompanionRows(proof, flow, rootId, cols) {
  const group = proof.outsideGroupHeader;
  const numbers = proof.outsideNumberHeader;
  assert.ok(group && numbers && numbers.columns.length === cols && group.flowIndex < numbers.flowIndex &&
    numbers.flowIndex < proof.tableFlowIndex && proof.outsideLeftFrame[2] < proof.tableBbox[0],
    "Companion table title or column number evidence is missing");
  const originalGroup = sourceTextItem(group, proof, flow, rootId);
  const originalNumbers = sourceTextItem(numbers, proof, flow, rootId);
  const [left, right] = splitHeaderText(group, [group.left, group.right], originalGroup);
  const columns = splitHeaderText(numbers, numbers.columns, originalNumbers);
  return {
    remove: [group.flowIndex, numbers.flowIndex],
    rows: [
      { rowIndex: -2, isHeader: true, cells: [
        labelCell([left], -2, -1, "COLUMN_HEADER"), gutterCell(-2),
        labelCell([right], -2, 0, "COLUMN_HEADER", { colSpan: cols }),
      ] },
      { rowIndex: -1, isHeader: true, cells: [
        labelCell([], -1, -1, "COLUMN_HEADER"), gutterCell(-1),
        ...columns.map((item, column) => labelCell([item], -1, column, "COLUMN_HEADER")),
      ] },
    ],
  };
}

function bindNativeCells(node, row, scopeId) {
  const targets = new Map(row.nativeAnswerCellCandidates.map(cell => [position(cell.rowIndex, cell.columnIndex), cell]));
  assert.equal(targets.size, row.nativeAnswerCellCandidates.length, "Repeated answer cell proof");
  const allowed = new Set(["PARITY_COLUMN", "NAMED_COLUMN", "WHOLE_TABLE_INSTRUCTION"]);
  if (targets.size) {
    assert.ok(allowed.has(row.editableEvidence) && row.nativeFrame && row.printedTask && !node.responseAreaId,
      "Missing or conflicting source proof for answer cells");
  }
  const rows = node.rows.map(gridRow => ({
    ...gridRow,
    cells: gridRow.cells.map(cell => {
      const key = position(cell.rowIndex, cell.columnIndex);
      const proof = targets.get(key);
      if (!proof) return { ...cell };
      assert.ok(sameBox(cell.bbox, proof.bbox) && !cell.text.trim() && !cell.sourceSpanIds?.length && !cell.editable &&
        !proof.editable && (cell.rowSpan ?? 1) === 1 && (cell.colSpan ?? 1) === 1,
      "Answer cell ceased to be a closed, unoccupied source cell");
      targets.delete(key);
      return { ...cell, editable: true };
    }),
  }));
  assert.equal(targets.size, 0, "Missing native answer cells");
  return {
    ...node, rows,
    ...(row.nativeAnswerCellCandidates.length && {
      ownerQuestionId: scopeId,
      responseAreaId: scopeId + "::display-grid:" + row.pdfPage + ":" + row.tableFlowIndex,
    }),
  };
}

function patchExistingGrid(proof, flow, record, removals) {
  bindEvidence(proof, record);
  const root = record.content.subQuestionStructure[0];
  const table = flow[proof.tableFlowIndex];
  const node = root.semanticNodes.find(item => item.nodeId === proof.nodeId);
  assert.ok(node?.nodeType === "TABLE" && proof.nativeFrame && table?.type === "table" &&
    table.nodeId === node.nodeId && table.page === proof.pdfPage &&
    flowOwner(table, root.questionId) === proof.scopeId && sameBox(node.sourceBbox, proof.tableBbox),
  "Grid proof does not match the source table");
  assert.equal(flow.filter(item => item.type === "table" && item.nodeId === node.nodeId).length, 1);
  assert.deepEqual([node.rowCount, node.columnCount], proof.shape, "Grid shape differs from the native audit");
  const patch = { scopeId: proof.scopeId, page: proof.pdfPage, at: proof.tableFlowIndex, remove: [proof.tableFlowIndex],
    items: [{ ...table }], structures: [] };
  const derived = bindNativeCells(node, proof, proof.scopeId);
  if (derived.responseAreaId && !node.responseAreaId) {
    patch.items[0].canonicalOwnerId = proof.scopeId;
  }

  if (proof.issues.includes("OUTSIDE_ROW_OR_COLUMN_LABEL_RENDERED_AS_FREE_TEXT")) {
    const left = new Map();
    for (const entry of proof.outsideLeftLabels) {
      const item = sourceTextItem(entry, proof, flow, root.questionId);
      assert.ok(derived.rows.some(row => row.rowIndex === entry.rowIndex) && !left.has(entry.rowIndex));
      left.set(entry.rowIndex, item);
      patch.remove.push(entry.flowIndex);
    }
    const top = new Map();
    for (const entry of proof.outsideTopLabels) {
      const item = sourceTextItem(entry, proof, flow, root.questionId);
      assert.ok(Number.isInteger(entry.columnIndex) && entry.columnIndex >= 0 && entry.columnIndex < derived.columnCount);
      if (!top.has(entry.columnIndex)) top.set(entry.columnIndex, []);
      top.get(entry.columnIndex).push(item);
      patch.remove.push(entry.flowIndex);
    }
    if (left.size) {
      derived.rows.forEach(row => {
        const item = left.get(row.rowIndex);
        row.cells.unshift(labelCell(item ? [item] : [], row.rowIndex, -1, "ROW_LABEL",
          { borderless: !proof.outsideLeftFrame }));
        if (proof.outsideLeftFrame) row.cells.splice(1, 0, gutterCell(row.rowIndex));
      });
    }
    if (top.size || left.size === derived.rows.length) {
      // A native grid with a separately printed legend starts with its first data row.
      derived.rows[0].isHeader = false;
    }
    const widths = positiveWidths(proof.nativeAlignedXEdges);
    if (proof.outsideLeftFrame) {
      assert.equal(left.size, derived.rows.length, "Companion frame has an unbound row");
      assert.equal(top.size, 0, "Companion frame has conflicting top labels");
      const columns = borderedCompanionRows(proof, flow, root.questionId, derived.columnCount);
      derived.rows.unshift(...columns.rows);
      patch.remove.push(...columns.remove);
      derived.displayColumnWidths = [proof.outsideLeftFrame[2] - proof.outsideLeftFrame[0],
        proof.tableBbox[0] - proof.outsideLeftFrame[2], ...widths];
    } else {
      if (top.size) derived.rows.unshift({ rowIndex: -1, isHeader: true, cells: outsideColumns(top, derived.columnCount, -1, left.size > 0) });
      if (widths.length === derived.columnCount) {
        const leftWidth = left.size ? proof.tableBbox[0] - Math.min(...[...left.values()].map(item => item.bbox.xMin)) : 0;
        derived.displayColumnWidths = [...(left.size ? [leftWidth] : []), ...widths];
      }
    }
  } else {
    const widths = positiveWidths(proof.nativeAlignedXEdges);
    if (widths.length === derived.columnCount) derived.displayColumnWidths = widths;
  }

  if (proof.issues.includes("INFERRED_TEXT_PLACEHOLDER_FOR_GRID_ONLY_ANSWER")) {
    const scopeResponses = flow.flatMap((item, index) =>
      item.type === "response" && item.leafId === proof.scopeId ? [[index, item]] :
        item.parts?.some(part => part.type === "response" && part.leafId === proof.scopeId) ? [[index, item]] : []);
    assert.ok(proof.nativeAnswerCellCandidates.length && scopeResponses.length &&
      scopeResponses.every(([, item]) => item.type === "response" && item.responseType === "inferred_text_response_area"),
    "Unproved removal of the only available non-grid response area");
    for (const [index, areaId] of proof.inferredResponseFlow) {
      const item = flow[index];
      assert.ok(item?.type === "response" && item.responseType === "inferred_text_response_area" &&
        item.leafId === proof.scopeId && item.page === proof.pdfPage && item.areaId === areaId,
      "Inferred response proof does not match the source representation");
      if (!removals.has(index)) {
        patch.remove.push(index);
        removals.add(index);
      }
    }
  }

  patch.at = Math.min(...patch.remove);
  patch.remove.sort((a, b) => a - b);
  patch.structures.push({ ...derived, displayGrid: true, rowCount: derived.rows.length });
  return patch;
}

function placedFill(strip, left, right) {
  const fills = strip.fillRectangles.filter(fill => Math.abs(fill.bbox[0] - left) <= 1 &&
    Math.abs(fill.bbox[2] - right) <= 1 && Math.abs(fill.bbox[1] - strip.bbox[1]) <= 1 &&
    Math.abs(fill.bbox[3] - strip.bbox[3]) <= 1);
  if (fills.length !== 1) return {};
  assert.ok(fills[0].color.length === 3 && fills[0].color.every(value => value >= 0 && value <= 1));
  return { fill: fills[0].color };
}

function patchBitStrips(proof, flow, record) {
  bindEvidence(proof, record);
  const rootId = record.identity.questionId;
  const source = record.sourceReferences.questionPaper;
  const strips = proof.nativeIndependentStrips;
  const leftWidths = strips.filter(strip => strip.rowLabel).map(strip => strip.xEdges[0] - strip.rowLabel.bbox[0]);
  const withLeft = leftWidths.length > 0;
  const provedPairs = new Set(proof.orderedStripPairStarts);
  const provedStrips = new Set();
  strips.forEach((strip, index) => {
    if (!provedPairs.has(strip.flowIndex)) return;
    const next = strips[index + 1];
    assert.ok(next && next.bbox[1] - strip.bbox[3] > 2 && next.xEdges.length === strip.xEdges.length &&
      strip.xEdges.every((edge, column) => Math.abs(edge - next.xEdges[column]) <= 2), "Detached source strips lack matching framed columns");
    provedStrips.add(strip.flowIndex);
    provedStrips.add(next.flowIndex);
  });

  return strips.filter(strip => provedStrips.has(strip.flowIndex)).map((strip, index) => {
    const item = flow[strip.flowIndex];
    const cols = strip.xEdges.length - 1;
    const rowLabel = strip.rowLabel;
    assert.ok(item?.type === "text" && item.page === proof.pdfPage && flowOwner(item, rootId) === proof.scopeId &&
      item.text === strip.printedText && Array.isArray(strip.pymupdfDrawingIndexes) && strip.pymupdfDrawingIndexes.length &&
      strip.bits.length === cols && strip.bits.every(bit => bit === "0" || bit === "1") &&
      [rowLabel?.text, ...strip.bits].filter(Boolean).join(" ") === strip.printedText,
    "Detached source strip no longer binds the printed row");

    const columns = positiveWidths(strip.xEdges);
    assert.equal(columns.length, cols, "Detached source strip bbox ordering changed");
    const cells = strip.bits.map((bit, column) => ({
      rowIndex: 0, columnIndex: column, text: bit, rowSpan: 1, colSpan: 1,
      bbox: nativeBox([strip.xEdges[column], strip.bbox[1], strip.xEdges[column+1], strip.bbox[3]]), editable: false,
      textAlign: "center", verticalAlign: "middle",
      ...placedFill(strip, strip.xEdges[column], strip.xEdges[column+1]),
    }));
    if (withLeft) {
      cells.unshift(labelCell(rowLabel ? [{ text: rowLabel.text, bbox: nativeBox(rowLabel.bbox) }] : [], 0, -1, "ROW_LABEL"));
    }
    const rows = [{ rowIndex: 0, isHeader: false, cells }];
    const remove = [strip.flowIndex];
    if (index === 0 && proof.outsideTopLabels?.length) {
      const headers = new Map();
      for (const label of proof.outsideTopLabels) {
        const block = sourceTextItem(label, proof, flow, rootId);
        assert.ok(label.columnIndex >= 0 && label.columnIndex < cols);
        if (!headers.has(label.columnIndex)) headers.set(label.columnIndex, []);
        headers.get(label.columnIndex).push(block);
        remove.push(label.flowIndex);
      }
      rows.unshift({ rowIndex: -1, isHeader: true, cells: outsideColumns(headers, cols, -1, withLeft) });
    }

    const nodeId = proof.scopeId + "::DISPLAY_BIT_STRIP::" + proof.pdfPage + ":" + strip.flowIndex;
    const bbox = nativeBox(strip.bbox);
    return {
      scopeId: proof.scopeId, page: proof.pdfPage, at: Math.min(...remove), remove: remove.sort((a, b) => a - b),
      items: [{ type: "table", nodeId, leafId: proof.scopeId, scope: item.scope || "leaf", page: proof.pdfPage, bbox }],
      structures: [{
        nodeType: "TABLE", nodeId, ownerQuestionId: proof.scopeId, sourceOwning: false, sourceBbox: bbox,
        sourcePageNumbers: [proof.pdfPage], sourcePdfSha256: source.fileHash, sourceSpanIds: item.sourceSpanIds,
        displayGrid: true, displayColumnWidths: [...(withLeft ? [Math.max(...leftWidths)] : []), ...columns],
        rows, rowCount: rows.length, columnCount: cols,
      }],
    };
  });
}

function compileGridPatches(evidence, renderedFlow, record) {
  const flow = Array.isArray(renderedFlow) ? renderedFlow : renderedFlow.question;
  const results = evidence.results ?? evidence;
  const id = record.identity.questionId;
  const removedInferred = new Set();
  const confirmed = (results.BConfirmed || []).filter(row => row.questionId === id);
  const continuation = (results.BContinuations || []).filter(row => row.questionId === id);
  for (const row of continuation) {
    const first = confirmed.find(table => table.nodeId === row.continuationOfNodeId);
    assert.ok(first && first.scopeId === row.scopeId && first.pdfPage < row.pdfPage &&
      first.tableFlowIndex < row.tableFlowIndex && first.editableEvidence === "WHOLE_TABLE_INSTRUCTION" &&
      first.printedTask === row.printedTask, "Continuation lacks its original trace-table instruction");
    assert.deepEqual(first.shape, row.shape);
    assert.equal(first.nativeAnswerCellCandidates.length, row.nativeAnswerCellCandidates.length);
  }
  const tables = [...confirmed, ...continuation];
  const strips = (results.CConfirmed || []).filter(row => row.questionId === id);
  return [
    ...tables.map(row => patchExistingGrid(row, flow, record, removedInferred)),
    ...strips.flatMap(row => patchBitStrips(row, flow, record)),
  ];
}

module.exports = { compileGridPatches };

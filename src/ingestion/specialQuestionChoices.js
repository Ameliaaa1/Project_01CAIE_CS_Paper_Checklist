"use strict";

const { isDeepStrictEqual } = require("node:util");

const STANDALONE = "CONFIRMED_STANDALONE_BOXES_MISSING";
const SMALL_GRID = "CONFIRMED_SMALL_CHOICE_GRID_MISSING";
const CLASSIFICATION = "TABLE_TICK_CONTROL_IS_TEXT_INPUT";
const supported = new Set([STANDALONE, SMALL_GRID, CLASSIFICATION]);
const labelText = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
const validBox = box => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) &&
  box[0] < box[2] && box[1] < box[3];
const coordinates = box => [box?.xMin, box?.yMin, box?.xMax, box?.yMax];
const flowBox = ([xMin, yMin, xMax, yMax]) => ({ xMin, yMin, xMax, yMax });
const closeBox = (left, right, tolerance = 2) => validBox(left) && validBox(right) &&
  left.every((position, index) => Math.abs(position - right[index]) <= tolerance);
const enclosedBy = (inner, outer) => validBox(inner) &&
  inner[0] >= outer[0] - 3 && inner[1] >= outer[1] - 3 && inner[2] <= outer[2] + 3 && inner[3] <= outer[3] + 3;

function boundToScope(item, scopeId, page) {
  return item?.page === page && item.scope !== "sharedContext" &&
    (item.leafId || item.canonicalOwnerId) === scopeId;
}

function scopeProof(row, record) {
  const scope = record.content.subQuestionStructure.find(item => item.questionId === row.scopeId);
  const source = record.sourceReferences.questionPaper;
  if (!scope || row.questionId !== record.identity.questionId || row.pdfSha256 !== source.fileHash ||
      row.questionPdf !== source.url || !isDeepStrictEqual(row.pages, scope.physicalPages) ||
      ![1, null].includes(row.explicitSelectionLimit)) {
    throw new Error(`Choice scope or PDF binding changed: ${row.scopeId}`);
  }
  return (page) => {
    if (!scope.physicalPages.includes(page) || !source.pages.includes(page)) {
      throw new Error(`Choice page outside verified scope: ${row.scopeId}`);
    }
  };
}

function scopePatch(row, page, indices, item, structures = []) {
  const remove = [...new Set(indices)].sort((a, b) => a - b);
  if (!remove.length || !Number.isInteger(remove[0]) || remove[0] < 0) {
    throw new Error(`Choice source flow is missing: ${row.scopeId}`);
  }
  return { scopeId: row.scopeId, page, at: remove[0], remove, items: [item], structures };
}

function choiceGroup(row, page, bbox, layout, boxSide, options) {
  if (!validBox(bbox) || options.length < 2 || new Set(options.map(option => option.optionId)).size !== options.length ||
      new Set(options.map(option => option.text)).size !== options.length) {
    throw new Error(`Choice geometry or options are ambiguous: ${row.scopeId}`);
  }
  return {
    type: "choiceGroup", scope: "leaf", leafId: row.scopeId, page,
    areaId: `${row.scopeId}::pdf-choice:${page}:${bbox[0]}:${bbox[1]}`,
    bbox: flowBox(bbox), selectionLimit: row.explicitSelectionLimit,
    layout, boxSide, options,
  };
}

function compileStandalone(row, flow, checkPage) {
  if (row.sourceBoxGroups?.length !== 1) throw new Error(`Expected one standalone group: ${row.scopeId}`);
  const { page, boxes } = row.sourceBoxGroups[0];
  checkPage(page);
  const used = new Set();
  const sides = new Set();
  const options = boxes.map(box => {
    if (!validBox(box.bbox) || !Number.isInteger(box.seqno) || !box.labelFragments?.length) {
      throw new Error(`Invalid printed choice box: ${row.scopeId}`);
    }
    const fragments = box.labelFragments.map(fragment => {
      const index = fragment.flowIndex;
      const item = flow.question[index];
      if (!boundToScope(item, row.scopeId, page) || item.type !== "text" ||
          !closeBox(coordinates(item.bbox), fragment.labelBbox, 0) ||
          !isDeepStrictEqual(item.sourceSpanIds, fragment.sourceSpanIds) || !item.sourceSpanIds?.length ||
          item.text !== fragment.label || used.has(index)) {
        throw new Error(`Choice option text does not match the scoped flow: ${row.scopeId}`);
      }
      const [left, top, right, bottom] = box.bbox;
      const midY = (top + bottom) / 2;
      const label = item.bbox;
      const side = right <= label.xMin + 1 ? "left" : left >= label.xMax - 1 ? "right" : null;
      if (!side || midY < label.yMin - 3 || midY > label.yMax + 3) {
        throw new Error(`Choice box does not align with printed option: ${row.scopeId}`);
      }
      used.add(index);
      sides.add(side);
      return item;
    });
    if (labelText(box.label) !== labelText(fragments.map(item => item.text).join(" "))) {
      throw new Error(`Choice text changed after source matching: ${row.scopeId}`);
    }
    return {
      optionId: `p${page}:drawing${box.seqno}:${box.bbox[0]}:${box.bbox[1]}`,
      text: labelText(box.label), bbox: flowBox(box.bbox),
      sourceSpanIds: fragments.flatMap(item => item.sourceSpanIds),
      ...(fragments.length === 1 && { runs: fragments[0].runs }),
    };
  });
  if (sides.size !== 1) throw new Error(`Choice box positions disagree: ${row.scopeId}`);
  const response = flow.question.flatMap((item, index) => boundToScope(item, row.scopeId, page) &&
    item.type === "response" && item.responseType === "choice_area" && row.choiceMetadata.includes(item.areaId) ? [index] : []);
  if (response.length !== row.choiceMetadata.length) throw new Error(`Choice area placeholder changed: ${row.scopeId}`);
  const anchors = [...used].map(index => coordinates(flow.question[index].bbox)).concat(boxes.map(box => box.bbox));
  const bbox = [Math.min(...anchors.map(r => r[0])), Math.min(...anchors.map(r => r[1])),
    Math.max(...anchors.map(r => r[2])), Math.max(...anchors.map(r => r[3]))];
  return scopePatch(row, page, [...used, ...response], choiceGroup(row, page, bbox, "list", [...sides][0], options));
}

function proofTable(row, kind, checkPage) {
  const [table] = row.sourceChoiceTables || [];
  if (row.sourceChoiceTables?.length !== 1 || table.kind !== kind || !validBox(table.bbox)) {
    throw new Error(`Choice table geometry is ambiguous: ${row.scopeId}`);
  }
  checkPage(table.page);
  return table;
}

function boundTableIndex(row, flow, table) {
  const indices = flow.question.flatMap((item, index) => boundToScope(item, row.scopeId, table.page) &&
    item.type === "table" && item.nodeId === table.nodeIds[0] && closeBox(coordinates(item.bbox), table.bbox) ? [index] : []);
  if (table.nodeIds.length !== 1 || indices.length !== 1) {
    throw new Error(`Choice table flow binding changed: ${row.scopeId}`);
  }
  return indices[0];
}

function compileSmallGrid(row, flow, nodes, checkPage) {
  const table = proofTable(row, "SINGLE_CHOICE_2X2", checkPage);
  const { page, cells, cellBounds, selectionCells } = table;
  const byRow = isDeepStrictEqual(selectionCells, [[0, 1], [1, 1]]);
  if (row.explicitSelectionLimit !== 1 || cells.length !== 2 || cells.some(item => item.length !== 2) ||
      (!byRow && !isDeepStrictEqual(selectionCells, [[1, 0], [1, 1]]))) {
    throw new Error(`Expected a proved two-option grid with one choice: ${row.scopeId}`);
  }
  const labels = byRow ? [cells[0][0], cells[1][0]] : cells[0];
  let binding;
  let indices;
  if (table.nodeIds.length) {
    const index = boundTableIndex(row, flow, table);
    const node = nodes.get(table.nodeIds[0]);
    if (!node || node.rows?.length !== 2 ||
        !isDeepStrictEqual(node.rows.map(row => row.cells.map(cell => labelText(cell.text))), cells.map(row => row.map(labelText)))) {
      throw new Error(`Existing table does not match printed choices: ${row.scopeId}`);
    }
    indices = [index];
    binding = labels.map((_, n) => byRow ? node.rows[n].cells[0] : node.rows[0].cells[n]);
  } else {
    indices = flow.question.flatMap((item, index) => boundToScope(item, row.scopeId, page) &&
      item.type === "text" && enclosedBy(coordinates(item.bbox), table.bbox) ? [index] : []);
    const items = indices.map(index => flow.question[index]);
    if (!items.length || labelText(items.map(item => item.text).join(" ")) !== labelText(labels.join(" "))) {
      throw new Error(`Missing-grid labels do not match scoped PDF text: ${row.scopeId}`);
    }
    binding = labels.map((_, n) => items.length === labels.length ? items[n] : {
      sourceSpanIds: items.flatMap(item => item.sourceSpanIds || []),
    });
  }
  const options = selectionCells.map(([r, c], i) => {
    if (!validBox(cellBounds[r]?.[c]) || !enclosedBy(cellBounds[r][c], table.bbox) ||
        labelText(cells[r][c]) || !labelText(labels[i])) {
      throw new Error(`Choice grid does not contain the specified empty slot: ${row.scopeId}`);
    }
    return {
      optionId: `p${page}:cell${r}:${c}`,
      text: labelText(labels[i]), bbox: flowBox(cellBounds[r][c]),
      sourceSpanIds: binding[i].sourceSpanIds || [],
      ...(binding[i].text === labels[i] && { runs: binding[i].runs }),
    };
  });
  return scopePatch(row, page, indices, choiceGroup(row, page, table.bbox, byRow ? "rows" : "columns", "right", options));
}

function compileClassification(row, flow, nodes, checkPage) {
  const table = proofTable(row, "CLASSIFICATION_TABLE", checkPage);
  const index = boundTableIndex(row, flow, table);
  const node = nodes.get(table.nodeIds[0]);
  const headers = node?.rows?.[0]?.cells || [];
  if (!node?.responseAreaId || node.ownerQuestionId !== row.scopeId || node.rows.length !== table.cells.length ||
      !isDeepStrictEqual(headers.map(cell => labelText(cell.text)), table.cells[0].map(labelText))) {
    throw new Error(`Tick table heading or input scope changed: ${row.scopeId}`);
  }
  const columns = new Set();
  node.rows.slice(1).forEach((sourceRow, n) => {
    for (const cell of sourceRow.cells) {
      if (!cell.editable) continue;
      const column = cell.columnIndex;
      if (!Number.isInteger(column) || column <= 0 || !headers[column] || !validBox(table.cellBounds[n + 1]?.[column]) ||
          table.cells[n + 1]?.[column] !== "" || labelText(cell.text) || cell.sourceSpanIds?.length) {
        throw new Error(`Tick table editable cell is not independently blank: ${row.scopeId}`);
      }
      columns.add(column);
    }
  });
  if (!columns.size) throw new Error(`Tick table has no editable choice columns: ${row.scopeId}`);
  return scopePatch(row, table.page, [index], flow.question[index], [{
    ...node, sourcePageNumbers: node.sourcePageNumbers || [table.page], tickChoiceColumnIndices: [...columns].sort((a, b) => a - b),
  }]);
}

function compileChoicePatches(evidence, flow, record) {
  const nodes = new Map(record.content.subQuestionStructure[0].semanticNodes.map(node => [node.nodeId, node]));
  return evidence.filter(row => supported.has(row.status)).map(row => {
    const checkPage = scopeProof(row, record);
    if (row.status === STANDALONE) return compileStandalone(row, flow, checkPage);
    if (row.status === SMALL_GRID) return compileSmallGrid(row, flow, nodes, checkPage);
    return compileClassification(row, flow, nodes, checkPage);
  });
}

module.exports = { compileChoicePatches };

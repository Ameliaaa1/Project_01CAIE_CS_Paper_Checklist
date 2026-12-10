"use strict";

const boxKeys = ["xMin", "yMin", "xMax", "yMax"];
const printedRegionDecisions = new Set([
  "CONFIRMED_LOST_PRINTED_VECTOR_DIAGRAM",
  "CONFIRMED_INCOMPLETE_EXISTING_FIGURE",
  "CONFIRMED_LOST_PRINTED_ILLUSTRATION",
]);
const normalizedLabel = text => String(text ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();

function points(box) {
  const values = Array.isArray(box) ? box : boxKeys.map(key => box?.[key]);
  return values.length === 4 && values.every(Number.isFinite) &&
    values[0] < values[2] && values[1] < values[3] ? values : null;
}

function rect(values) {
  return Object.fromEntries(boxKeys.map((key, index) => [key, values[index]]));
}

function overlap(a, b) {
  return Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
}

function area(bounds) {
  return (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]);
}

function centerIn(bounds, container) {
  const x = (bounds[0] + bounds[2]) / 2;
  const y = (bounds[1] + bounds[3]) / 2;
  return x >= container[0] && x <= container[2] && y >= container[1] && y <= container[3];
}

function layoutNode(row, bbox, nodeId, fields) {
  return {
    nodeId,
    ownerQuestionId: row.scopeId,
    sourceOwning: false,
    sourcePageNumber: row.page,
    sourcePageNumbers: [row.page],
    pageNumber: row.page,
    sourcePdfSha256: row.sourcePdfSha256,
    sourceBbox: rect(bbox),
    geometry: { bbox: rect(bbox), origin: "TOP_LEFT", coordinateSpace: "PDF_POINTS" },
    sourceDrawingIds: row.geometry.pathIndexes.map(index => `${row.page}:drawing:${index}`),
    ...fields,
  };
}

function flowBlock(type, row, bbox, nodeId) {
  return {
    type,
    nodeId,
    page: row.page,
    bbox: rect(bbox),
    scope: row.scopeId === row.questionId ? "question" : "leaf",
    ...(row.scopeId === row.questionId ? {} : { leafId: row.scopeId }),
    canonicalOwnerId: row.scopeId,
  };
}

function presentOnPage(flow, nodes, row) {
  return flow.flatMap((item, index) => {
    if (item.page !== row.page) return [];
    const bbox = points(item.bbox || nodes.get(item.nodeId)?.sourceBbox);
    return bbox ? [{ item, index, bbox }] : [];
  });
}

function coordinateOrder(rails) {
  return Array.isArray(rails) && rails.every((value, i) =>
    Number.isFinite(value) && (i === 0 || value > rails[i - 1] + 2));
}

function answerGridPatch(row, present, bbox, ordinal) {
  const x = row.geometry.xTrackCoordinates;
  const y = row.geometry.yTrackCoordinates;
  const labels = (row.printedLabelAnchors || []).map(normalizedLabel);
  // The audited pattern is a ruled header and one answer row. A text row
  // repeating the original labels must be available for an exact substitution.
  if (!coordinateOrder(x) || !coordinateOrder(y) || y.length !== 3 ||
      x.length !== labels.length + 1 || labels.length < 4 ||
      labels.some(label => !label) || new Set(labels).size !== labels.length) return null;
  if (present.some(block => block.item.type === "table" && overlap(block.bbox, bbox) > area(bbox) * .1)) return null;
  const priorHeader = present.filter(block => block.item.type === "text" &&
    centerIn(block.bbox, [bbox[0] - 4, y[0] - 4, bbox[2] + 4, y[1] + 4]));
  if (priorHeader.map(block => normalizedLabel(block.item.text)).join(" ") !== labels.join(" ")) return null;

  const nodeId = `${row.questionId}::GRID::special:${row.page}:${ordinal}`;
  const structures = [
    layoutNode(row, bbox, nodeId, {
      nodeType: "VISUAL_SEMANTIC_REGION",
      projectionRole: "NATIVE_PRINTED_GRID",
      semanticKind: "STRUCTURED_TABLE",
      responseAreaId: `${row.scopeId}::special-answer-grid-${row.page}-${ordinal}`,
      rowCount: 2,
      columnCount: labels.length,
      rows: y.slice(0,-1).map((top, rowIndex) => ({
        rowIndex,
        isHeader: rowIndex === 0,
        cells: labels.map((text, columnIndex) => ({
          rowIndex,
          columnIndex,
          text: rowIndex === 0 ? text : "",
          editable: rowIndex === 1,
          isHeader: rowIndex === 0,
          textAlign: "center",
          bbox: rect([x[columnIndex], top, x[columnIndex + 1], y[rowIndex + 1]]),
          rowSpan: 1,
          colSpan: 1,
        })),
      })),
    }),
  ];
  return {
    scopeId: row.scopeId,
    page: row.page,
    evidenceOrdinal: row.candidateOrdinal,
    remove: priorHeader.map(block => block.index),
    at: priorHeader[0].index,
    items: [flowBlock("table", row, bbox, nodeId)],
    structures,
  };
}

function routeLabelsInCode(item, category) {
  if (category !== "ROUTE_GRAPH" || item.type !== "code" || item.nodeId || !item.text) return false;
  const lines = item.lines || [];
  return !lines.some(line => line.slotIds?.length || line.parts?.some(part => part.type === "response")) &&
    /^\s*(?:[ghf]\s*=\s*\d+|\d+|\s+)+$/i.test(item.text);
}

function printedFigureLayout(row, present, measured, nodes) {
  const window = points(row.questionWindow);
  if (!window || !centerIn(measured, window)) return null;
  const [x0, y0, x1, y1] = measured;
  // Stroke bounds stop before the printed terminal labels. Leave space for
  // those glyphs and stop at the nearest verified question, table or answer.
  const proposed = [Math.max(window[0], x0 - 24), Math.max(window[1], y0 - 18),
    Math.min(window[2], x1 + 24), Math.min(window[3], y1 + 18)];
  const label = block => {
    const text = normalizedLabel(block.item.text);
    const b = block.bbox;
    return (block.item.leafId || row.questionId) === row.scopeId &&
      (block.item.type === "text" || routeLabelsInCode(block.item,row.category)) &&
      text && text.length <= 84 && text.split(" ").length <= 10 &&
      !/\b(?:complete|consider|identify|explain|write|figure shows|diagram shows|using the|the following)\b/i.test(text) &&
      b[1] >= y0 - 24 && b[3] <= y1 + 20 && b[1] <= y1 &&
      (b[0] < x1 + 13 && b[2] > x0 - 13);
  };
  const decorativeTable = block => {
    if (block.item.type !== "table") return false;
    const n = nodes.get(block.item.nodeId);
    if (!n || n.responseAreaId || !Array.isArray(n.rows) ||
        n.rows.some(line => (line.cells || line).some(cell => cell.editable))) return false;
    const shared = overlap(block.bbox, measured);
    return shared >= area(measured)*.96 && shared >= area(block.bbox)*.96;
  };
  const blockAddsToCrop = block => label(block) && (centerIn(block.bbox,proposed) ||
    (["STATE_TRANSITION","LOGIC_CIRCUIT","STRUCTURE_CHART"].includes(row.category) &&
      block.bbox[0] < x1+13 && block.bbox[2] > x0-13));
  const attached = present.filter(blockAddsToCrop);
  for (const block of attached) {
    proposed[0] = Math.max(window[0], Math.min(proposed[0], block.bbox[0] - 3));
    proposed[2] = Math.min(window[2], Math.max(proposed[2], block.bbox[2] + 3));
  }
  const within = present.filter(block => overlap(block.bbox, proposed) > 0);
  const anchorOutside = within.filter(block => !attached.includes(block) && !decorativeTable(block) &&
    !(block.item.type === "figure" && overlap(block.bbox, measured) >= area(block.bbox) * .8));
  for (const block of anchorOutside) {
    const b = block.bbox;
    if (b[3] <= y0 + 5) proposed[1] = Math.max(proposed[1], b[3] + 2);
    else if (b[1] >= y0 + 24) proposed[3] = Math.min(proposed[3], b[1] - 2);
    else if (b[2] <= x0 + 3) proposed[0] = Math.max(proposed[0], b[2] + 2);
    else if (b[0] >= x1 - 3) proposed[2] = Math.min(proposed[2], b[0] - 2);
    else return null;
  }
  // A connected component can touch a separate, already-rendered answer
  // table. Preserve that block and decline any crop that would fragment it.
  if (!points(proposed) || area(proposed) < 800 ||
      anchorOutside.some(block => overlap(block.bbox, proposed) > 1)) return null;
  if (proposed[3] < y1 - 8 &&
      !anchorOutside.some(block => block.item.type === "table" && block.bbox[1] >= proposed[3])) return null;
  const remove = within.filter(block => {
    const coveredArea = overlap(block.bbox, proposed);
    return ((attached.includes(block) || decorativeTable(block)) && coveredArea >= area(block.bbox)*.93) ||
      (block.item.type === "figure" && coveredArea >= area(block.bbox)*.98 &&
        row.decision === "CONFIRMED_INCOMPLETE_EXISTING_FIGURE");
  }).map(block => block.index);
  if (within.some(block => block.item.type === "figure" && !remove.includes(block.index) &&
    overlap(block.bbox, proposed) >= area(block.bbox) * .25)) return null;
  const after = present.find(block => block.bbox[1] >= proposed[3] - 1.5);
  const at = remove.length ? Math.min(...remove) : after?.index;
  return Number.isInteger(at) ? { bbox: proposed, at, remove } : null;
}

async function printedRegionPatch(row, present, measured, ordinal, writeCrop, nodes) {
  const layout = printedFigureLayout(row, present, measured, nodes);
  if (!layout) return null;
  const { bbox, at, remove } = layout;
  const projectedRow = remove.some(index => {
    const item = present.find(block => block.index === index)?.item;
    return item?.type === "table" && !item.leafId && nodes.get(item.nodeId)?.ownerQuestionId === row.questionId;
  }) ? { ...row, scopeId: row.questionId } : row;
  const { visualAsset, assetSha256 } = await writeCrop({
    ...row,
    geometry: { ...row.geometry, bbox },
  });
  if (typeof visualAsset !== "string" || !/^[0-9a-f]{64}$/.test(assetSha256 || "")) {
    throw new Error("Diagram crop did not return a bound asset");
  }
  const nodeId = `${row.questionId}::PRINTED_REGION::special:${row.page}:${ordinal}`;
  return {
    scopeId: projectedRow.scopeId,
    page: row.page,
    evidenceOrdinal: row.candidateOrdinal,
    remove,
    at,
    items: [flowBlock("figure", projectedRow, bbox, nodeId)],
    structures: [layoutNode(projectedRow, bbox, nodeId, {
      nodeType: "VISUAL_SEMANTIC_REGION",
      projectionRole: "NATIVE_PRINTED_FIGURE",
      semanticKind: "VECTOR_FIGURE",
      visualAsset,
      assetSha256,
    })],
  };
}

async function compileDiagramPatches(evidence, flow, record, { writeCrop }) {
  const entries = Array.isArray(flow) ? flow : flow.question;
  const [root, ...children] = record.content.subQuestionStructure;
  const scopes = new Map([root,...children].map(scope => [scope.questionId, scope]));
  const nodes = new Map((root.semanticNodes || []).map(node => [node.nodeId, node]));
  const source = record.sourceReferences.questionPaper;
  const patches = [];
  for (const [ordinal, row] of evidence.entries()) {
    const grid = row.decision === "CONFIRMED_LOST_LINKED_ANSWER_GRID";
    if (!grid && !printedRegionDecisions.has(row.decision)) continue;
    const bbox = points(row.geometry?.bbox);
    if (row.questionId !== root.questionId || row.sourcePdfSha256 !== source.fileHash ||
        row.url !== source.url || !scopes.get(row.scopeId)?.physicalPages?.includes(row.page) || !bbox ||
        !Array.isArray(row.geometry?.pathIndexes) || row.geometry.pathIndexes.length < 3 ||
        !row.geometry.pathIndexes.every(index => Number.isInteger(index) && index >= 0)) {
      throw new Error("Diagram audit evidence disagrees with its bound question source");
    }
    const present = presentOnPage(entries,nodes,row);
    const patch = grid
      ? answerGridPatch(row,present,bbox,ordinal)
      : await printedRegionPatch(row,present,bbox,ordinal,writeCrop,nodes);
    if (patch) patches.push(patch);
  }
  return patches;
}

module.exports = { compileDiagramPatches };

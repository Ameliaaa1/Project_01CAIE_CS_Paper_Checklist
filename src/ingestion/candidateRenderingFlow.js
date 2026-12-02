"use strict";

const number = Number.isFinite;
const inlineResponseTypes = new Set(["answer_line", "inline_blank", "structured_response_field"]);
const itemId = item => [item.page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":");
const verticalOverlap = (a, b) => Math.min(a.yMax, b.yMax) - Math.max(a.yMin, b.yMin);

function bounds(value) {
  const [xMin, yMin, xMax, yMax] = Array.isArray(value) ? value
    : [value?.xMin, value?.yMin, value?.xMax, value?.yMax];
  return [xMin, yMin, xMax, yMax].every(number) ? { xMin, yMin, xMax, yMax } : null;
}

function combinedBounds(boxes) {
  const available = boxes.map(bounds).filter(Boolean);
  if (!available.length) return null;
  return {
    xMin: Math.min(...available.map(box => box.xMin)),
    yMin: Math.min(...available.map(box => box.yMin)),
    xMax: Math.max(...available.map(box => box.xMax)),
    yMax: Math.max(...available.map(box => box.yMax)),
  };
}

function isWithin(box, container, tolerance = 1) {
  return box && container && box.xMin >= container.xMin - tolerance && box.xMax <= container.xMax + tolerance
    && box.yMin >= container.yMin - tolerance && box.yMax <= container.yMax + tolerance;
}

function inSameLine(a, b) {
  return a && b && Math.abs((a.yMin + a.yMax - b.yMin - b.yMax) / 2) <= 4
    && verticalOverlap(a, b) >= .5 * Math.min(a.yMax - a.yMin, b.yMax - b.yMin);
}

function positionFromTrace(trace) {
  const page = trace[0]?.page;
  if (!Number.isInteger(page)) return {};
  return { page, bbox: combinedBounds(trace.filter(item => item.page === page).map(item => item.bbox)) };
}

function physicalLines(items) {
  const lines = [];
  for (const item of [...items].sort((a, b) => a.page - b.page || a.bbox.yMin - b.bbox.yMin || a.bbox.xMin - b.bbox.xMin)) {
    let line = lines.at(-1);
    if (!line || line.page !== item.page || !inSameLine(line.bbox, item.bbox)) {
      line = { page: item.page, bbox: item.bbox, items: [] };
      lines.push(line);
    }
    line.items.push(item);
  }
  return lines.map(line => ({ ...line, items: line.items.sort((a, b) => a.bbox.xMin - b.bbox.xMin) }));
}

function tokenRuns(items) {
  let previous = "";
  return items.map(item => {
    const text = String(item.text || "");
    const leftSpace = previous && !/^[,.;:?!%)\]}]/.test(text) && !/[([{]$/.test(previous) ? " " : "";
    previous = text;
    return {
      text: leftSpace + text,
      ...(item.bold ? { bold: true } : {}),
      ...(item.italic ? { italic: true } : {}),
      ...(item.code || item.monospace ? { code: true } : {}),
    };
  });
}

function fromTextTrace(trace) {
  const runs = tokenRuns(trace);
  return { text: runs.map(run => run.text).join(""), runs };
}

function regionsFor(entry) {
  const native = entry.structures.filter(node => ["SOURCE_GRID", "NATIVE_PRINTED_FIGURE", "NATIVE_VERTICAL_ARITHMETIC"].includes(node.projectionRole));
  const canvases = entry.structures.filter(node => node.projectionRole === "NATIVE_DRAWING_CANVAS");
  return native.filter(node => !(node.projectionRole === "SOURCE_GRID" && canvases.some(canvas =>
    canvas.sourcePageNumbers[0] === node.sourcePageNumbers[0] && isWithin(bounds(node.sourceBbox), bounds(canvas.sourceBbox), 2))))
    .filter(node => node.semanticKind !== "BOARD_GRID" || !native.some(table =>
    table.projectionRole === "SOURCE_GRID" && table.sourcePageNumbers[0] === node.sourcePageNumbers[0]
      && isWithin(bounds(table.sourceBbox), bounds(node.sourceBbox), 2)
      && isWithin(bounds(node.sourceBbox), bounds(table.sourceBbox), 2)
  )).map(node => ({
    type: node.projectionRole === "SOURCE_GRID" ? "table" : node.projectionRole === "NATIVE_PRINTED_FIGURE" ? "figure" : "arithmetic",
    nodeId: node.nodeId,
    sourceSpanIds: new Set(node.sourceSpanIds || []),
    canonicalOwnerId: node.ownerQuestionId,
    page: node.sourcePageNumbers[0],
    bbox: bounds(node.sourceBbox),
  }));
}

function typedResponseAreas(entry, native) {
  const owned = entry.children.length ? entry.children : [{
    id: entry.questionId, layoutBlocks: entry.parent.layoutBlocks, sourcePages: entry.parent.sourcePages,
    responseAreas: entry.responseAreas || [],
  }];
  const grids = native.filter(region => region.type === "table" || region.type === "arithmetic");
  const astSlotIds = new Set(entry.structures.filter(node => node.nodeType === "PSEUDOCODE_AST")
    .flatMap(node => (node.orderedLines || []).flatMap(line => (line.sourceTrace || []).filter(trace =>
      trace.regionType === "answer_line" && line.slotIds?.length).map(itemId))));
  return owned.flatMap(leaf => (leaf.responseAreas || []).flatMap(area => {
    const bbox = area.type === "inferred_text_response_area" ? null : bounds(area.bbox);
    const page = area.pageNumber ?? leaf.sourcePages?.at(-1);
    const positionY = bbox ? undefined : Math.max(0, ...(leaf.layoutBlocks || [])
      .filter(block => block.page === page).map(block => bounds(block.bbox)?.yMax || 0)) + 1;
    const spanIds = area.source?.sourceSpanIds || [];
    if (spanIds.length && spanIds.every(id => astSlotIds.has(id))) return [];
    if (grids.some(grid => grid.page === page && isWithin(bbox, grid.bbox))) return [];
    const background = entry.structures.find(node => node.projectionRole === "NATIVE_DRAWING_CANVAS"
      && node.ownerQuestionId === leaf.id && (node.responseAreaId === area.id || area.id === leaf.id + "::" + node.responseAreaId));
    return [{
      type: "response", areaId: area.id, responseType: area.type, leafId: leaf.id,
      purpose: area.purpose || null, label: area.leadingLabel || null,
      ...(background ? { nodeId: background.nodeId } : {}),
      labelSpanIds: new Set(area.type === "structured_response_field" ? spanIds : area.source?.leadingLabel?.sourceSpanIds || []),
      page, bbox, ...(positionY === undefined ? {} : { positionY }),
    }];
  }));
}

function markerComponents(question, entry) {
  const childById = new Map(entry.children.map(child => [child.id, child]));
  const seenParts = new Set();
  const markers = [];
  for (const leaf of question.leafQuestions || []) {
    const child = childById.get(leaf.id);
    if (!child) continue;
    const { part, subpart } = leaf.hierarchyLabels || {};
    const partKey = part?.sourceSpanIds?.[0];
    const source = subpart || part;
    if (subpart && partKey && !seenParts.has(partKey)) {
      markers.push({ type: "groupHeading", label: part.text, page: part.pageNumber, bbox: bounds(part.bbox) });
      seenParts.add(partKey);
    }
    markers.push({
      type: "heading", label: source?.text || child.normalizedLabel, marks: child.marks, leafId: child.id,
      page: source?.pageNumber ?? child.sourcePages?.[0], bbox: bounds(source?.bbox),
    });
  }
  return markers;
}

function createAstComponents(structures) {
  return structures.filter(node => node.nodeType === "PSEUDOCODE_AST" && node.orderedLines?.length && !node.expressionGrid)
    .map(node => ({
      type: "codeEditor",
      leafId: node.ownerQuestionId, nodeId: node.nodeId,
      sourceSpanIds: new Set(node.orderedLines.flatMap(line => (line.sourceTrace || []).map(itemId))),
      ...positionFromTrace(node.orderedLines[0].sourceTrace || []),
    }));
}

function exactTextRuns(text, runs) {
  if (!text || !runs?.length) return undefined;
  const full = runs.map(run => run.text).join("");
  const start = full.indexOf(text);
  if (start < 0 || full.indexOf(text, start + 1) >= 0) return undefined;
  const end = start + text.length;
  let offset = 0;
  return runs.flatMap(run => {
    const intersection = run.text.slice(Math.max(start - offset, 0), Math.max(end - offset, 0));
    offset += run.text.length;
    return intersection ? [{ ...run, text: intersection }] : [];
  });
}

function printedLabelValue(block, trace, pages) {
  if (block.type !== "code" || block.role !== "context" || block.lines?.length !== 1 || trace.length !== 2) return null;
  const [label, value] = trace;
  const labelBox = bounds(label.bbox);
  const valueBox = bounds(value.bbox);
  if (!/^[A-Za-z_][\w]*$/.test(label.text) || !/^(?:[+-]?\d+(?:\.\d+)?|TRUE|FALSE)$/i.test(value.text)
    || label.page !== value.page || !inSameLine(labelBox, valueBox)) return null;
  const frame = (pages.get(value.page)?.drawings || []).find(drawing => {
    const box = bounds(drawing.rect);
    return drawing.items?.length === 1 && drawing.items[0].kind === "rect" && !drawing.fill
      && isWithin(valueBox, box, 1) && labelBox.xMax <= box.xMin + 1 && box.xMin - labelBox.xMax <= 10;
  });
  return frame ? { type: "text", ...positionFromTrace(trace), ...fromTextTrace(trace), sourceDrawingId: frame.drawingId } : null;
}

function componentForBlock(block, trace, pages) {
  const position = { page: block.page, bbox: bounds(block.bbox), ...positionFromTrace(trace) };
  if (block.type === "list") {
    const valid = trace.length !== (block.sourceTrace || []).length
      ? (block.itemEvidence || []).filter(item => item.sourceTrace?.some(token => trace.includes(token))) : null;
    const items = (valid || block.itemEvidence || block.items || []).map(item =>
      typeof item === "string" ? { text: item } : { text: item.text, ...(item.runs ? { runs: item.runs } : {}) });
    return items.length ? { type: "list", ...position, items } : null;
  }
  if (block.type === "code") {
    const labelValue = printedLabelValue(block, trace, pages);
    if (labelValue) return labelValue;
    const lines = (block.lines || []).map(line => ({
      text: line.text, indentLevel: line.indentLevel || 0,
      ...(Number.isInteger(line.printedLineNumber) && { printedLineNumber: line.printedLineNumber }),
    }));
    return { type: "code", ...position, text: block.text, lines };
  }
  if (!block.text && !trace.length) return null;
  const runs = exactTextRuns(block.text, block.runs);
  return { type: "text", ...position, text: block.text, ...(runs && { runs }) };
}

function layoutComponents(blocks, { coveredSpans, seenSpans, responses, interruptions, pages }) {
  const components = [];
  for (const { block, leafId } of blocks) {
    const allTrace = block.sourceTrace || [];
    const trace = allTrace.filter(token => !coveredSpans.has(itemId(token)) && !seenSpans.has(itemId(token)));
    for (const token of trace) seenSpans.add(itemId(token));
    if (block.type === "table_reference" || block.sourceGridId || (allTrace.length && !trace.length)) continue;
    const bbox = bounds(block.bbox) ?? positionFromTrace(trace).bbox;
    const inline = responses.filter(response => response.type === "response" && inlineResponseTypes.has(response.responseType)
      && trace.some(token => token.page === response.page && inSameLine(bounds(token.bbox), response.bbox)));
    const split = inline.length || trace.length !== allTrace.length || (bbox && interruptions.some(item =>
      item.page === block.page && item.bbox && item.bbox.yMin > bbox.yMin + 4 && item.bbox.yMax < bbox.yMax - 4));
    if (!split || !trace.length || block.type === "list" || (block.type === "code" && !inline.length)
      || !trace.every(item => bounds(item.bbox))) {
      const node = componentForBlock(block, trace, pages);
      if (node) components.push({ ...node, sourceSpanIds: trace.map(itemId), leafId });
      continue;
    }
    for (const line of physicalLines(trace)) {
      const areas = inline.filter(area => area.page === line.page && inSameLine(area.bbox, line.bbox));
      const groups = [];
      for (const token of line.items) {
        const splitAfter = areas.filter(area => area.bbox.xMin <= token.bbox.xMin);
        const index = splitAfter.length;
        if (!groups[index]) groups[index] = [];
        groups[index].push(token);
      }
      for (const tokens of groups.filter(Boolean)) {
        const styled = block.type === "code" ? tokens.map(token => ({ ...token, code: true })) : tokens;
        components.push({ type: "text", ...positionFromTrace(tokens), ...fromTextTrace(styled),
          sourceSpanIds: tokens.map(itemId), leafId });
      }
    }
  }
  return components;
}

function combineInlineResponses(components) {
  const available = new Set(components);
  const rows = [];
  for (const response of components) {
    if (!available.has(response) || response.type !== "response" || !inlineResponseTypes.has(response.responseType) || !response.bbox) continue;
    const parts = components.filter(item => available.has(item) && item.page === response.page && item.leafId === response.leafId
      && inSameLine(item.bbox, response.bbox) && (item.type === "text" || item.type === "response" && inlineResponseTypes.has(item.responseType)));
    if (!parts.some(part => part.type === "text")) continue;
    for (const item of parts) available.delete(item);
    rows.push({
      type: "inlineResponse", leafId: response.leafId, page: response.page,
      bbox: combinedBounds(parts.map(item => item.bbox)),
      parts: parts.sort((a, b) => a.bbox.xMin - b.bbox.xMin),
    });
  }
  return [...available, ...rows];
}

function readingOrder(a, b) {
  if (a.page !== b.page) return (a.page ?? Infinity) - (b.page ?? Infinity);
  const headingA = ["heading", "groupHeading"].includes(a.type);
  const headingB = ["heading", "groupHeading"].includes(b.type);
  if (inSameLine(a.bbox, b.bbox) && headingA !== headingB) return headingA ? -1 : 1;
  return (a.bbox?.yMin ?? a.positionY ?? Infinity) - (b.bbox?.yMin ?? b.positionY ?? Infinity) || (a.bbox?.xMin ?? Infinity) - (b.bbox?.xMin ?? Infinity);
}

function publicComponent(item) {
  const { sourceSpanIds, labelSpanIds, parts, ...result } = item;
  if (parts) result.parts = parts.map(publicComponent);
  if (Array.isArray(sourceSpanIds)) result.sourceSpanIds = sourceSpanIds;
  return result;
}

function buildCandidateRenderingFlow(entry, question, geometry = null) {
  const pages = new Map((geometry?.pages || []).map(page => [page.pageNumber, page]));
  const native = regionsFor(entry);
  const responses = typedResponseAreas(entry, native);
  const editors = createAstComponents(entry.structures);
  const markers = markerComponents(question, entry).sort(readingOrder);
  const preBlocks = entry.preReleaseContext?.layoutBlocks || [];
  const preSpanIds = new Set(entry.preReleaseContext?.sourceSpanIds || []);
  const prePages = new Set(entry.preReleaseContext?.sourcePages || []);
  const questionMarker = question.marker;
  const preNative = new Set(native.filter(item => prePages.has(item.page) && (item.page < questionMarker?.pageNumber
    || item.sourceSpanIds.size && [...item.sourceSpanIds].every(id => preSpanIds.has(id)))));
  const coveredSpans = new Set([...native, ...editors].flatMap(item => [...item.sourceSpanIds]));
  for (const response of responses) for (const spanId of response.labelSpanIds) coveredSpans.add(spanId);
  for (const node of entry.structures.filter(node => node.projectionRole === "NATIVE_DRAWING_CANVAS")) {
    for (const spanId of node.sourceSpanIds || []) coveredSpans.add(spanId);
  }
  for (const spanId of entry.presentationExcludedSpanIds || []) coveredSpans.add(spanId);
  const seenSpans = new Set();
  const blocks = [];
  const childById = new Map(entry.children.map(leaf => [leaf.id, leaf]));
  const parentLeafId = entry.children.length ? null : entry.questionId;
  for (const block of entry.parent.layoutBlocks || []) blocks.push({ block, leafId: parentLeafId });
  for (const leaf of question.leafQuestions || []) {
    for (const block of leaf.contextLayoutBlocks || []) blocks.push({ block, leafId: leaf.id });
    for (const block of childById.get(leaf.id)?.layoutBlocks || []) blocks.push({ block, leafId: leaf.id });
  }
  const preRelease = [
    ...[...preNative].map(item => ({ ...item, scope: "preRelease" })),
    ...layoutComponents(preBlocks.map(block => ({ block, leafId: null })), {
      coveredSpans, seenSpans, responses: [], interruptions: [...preNative], pages,
    }),
  ];
  const mainNative = native.filter(item => !preNative.has(item)).map(item => {
    const explicit = markers.find(marker => marker.leafId === item.canonicalOwnerId);
    const preceding = explicit || markers.findLast(marker => readingOrder(marker, item) <= 0);
    return { ...item, scope: preceding?.leafId ? "leaf" : preceding ? "sharedContext" : "parent",
      ...(preceding?.leafId && { leafId: preceding.leafId }) };
  });
  const questionFlow = combineInlineResponses([
    ...markers, ...mainNative, ...responses, ...editors,
    ...layoutComponents(blocks, { coveredSpans, seenSpans, responses, interruptions: mainNative, pages }),
  ]);
  return {
    version: 1,
    preRelease: preRelease.sort(readingOrder).map(publicComponent),
    question: questionFlow.sort(readingOrder).map(publicComponent),
  };
}

module.exports = { buildCandidateRenderingFlow };

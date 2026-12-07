"use strict";

const { isSourceMarkAllocation } = require("./sourceMarkAllocation");
const { leftAssignmentDrawing, normalizePunctuation } = require("./sourceLayoutSemanticLinearization");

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

function rawBlockKey(trace) {
  if (!trace?.length || !trace.every(item => Number.isInteger(item.page) && Number.isInteger(item.blockIndex))) return null;
  const key = `${trace[0].page}:${trace[0].blockIndex}`;
  return trace.every(item => `${item.page}:${item.blockIndex}` === key) ? key : null;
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
  return lines.map(line => ({
    ...line,
    bbox: combinedBounds(line.items.map(item => item.bbox)),
    items: line.items.sort((a, b) => a.bbox.xMin - b.bbox.xMin),
  }));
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
      ...(entry.children.length && { scope: "leaf", afterMarker: leaf.id }),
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
      markers.push({
        type: "groupHeading", label: part.text, page: part.pageNumber, bbox: bounds(part.bbox), markerId: partKey,
      });
      seenParts.add(partKey);
    }
    markers.push({
      type: "heading", label: source?.text || child.normalizedLabel, marks: child.marks, leafId: child.id,
      markerId: child.id, ...(subpart && partKey && { afterMarker: partKey }),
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

function scalarFrame(page, labelBox, valueBox) {
  const accepts = frame => frame && isWithin(valueBox, frame, 1)
    && labelBox.xMax <= frame.xMin + 1 && frame.xMin - labelBox.xMax <= 10
    && frame.xMax - frame.xMin <= 60 && frame.yMax - frame.yMin <= 32
    && (page.items || []).filter(item => item.regionType === "content" && isWithin(bounds(item.bboxTopLeft), frame, 1)).length === 1;
  const outlines = (page.drawings || []).filter(drawing => !drawing.fill && drawing.items?.length === 1);
  const rects = outlines.filter(drawing => drawing.items[0].kind === "rect" && accepts(bounds(drawing.rect)));
  if (rects.length === 1) return { box: bounds(rects[0].rect), drawingIds: [rects[0].drawingId] };
  if (rects.length) return null;
  const near = outlines.filter(drawing => drawing.items[0].kind === "line"
    && isWithin(bounds(drawing.rect), {
      xMin: labelBox.xMax - 1, yMin: valueBox.yMin - 8, xMax: valueBox.xMax + 28, yMax: valueBox.yMax + 8,
    }));
  const groups = [];
  const horizontal = near.filter(drawing => Math.abs(drawing.rect[1] - drawing.rect[3]) < .3);
  const vertical = near.filter(drawing => Math.abs(drawing.rect[0] - drawing.rect[2]) < .3);
  for (const top of horizontal.filter(drawing => drawing.rect[1] <= valueBox.yMin + 1)) {
    for (const bottom of horizontal.filter(drawing => drawing.rect[3] >= valueBox.yMax - 1)) {
      const box = bounds([top.rect[0], top.rect[1], top.rect[2], bottom.rect[3]]);
      const matches = x => vertical.filter(drawing => Math.abs(x - drawing.rect[0]) <= 1
        && Math.abs(box.yMin - drawing.rect[1]) <= 1 && Math.abs(box.yMax - drawing.rect[3]) <= 1);
      if (!accepts(box) || Math.abs(bottom.rect[0] - box.xMin) > 1 || Math.abs(bottom.rect[2] - box.xMax) > 1) continue;
      const left = matches(box.xMin);
      const right = matches(box.xMax);
      if (left.length === 1 && right.length === 1) {
        groups.push({ box, drawingIds: [top, left[0], right[0], bottom].map(drawing => drawing.drawingId) });
      }
    }
  }
  return groups.length === 1 ? groups[0] : null;
}

function printedLabelValues(block, trace, pages) {
  if (block.role !== "context" || trace.length < 2 || !trace.every(item => bounds(item.bbox))) return [];
  return physicalLines(trace).flatMap(({ items }) => items.flatMap((label, index) => {
    const value = items[index + 1];
    if (!/^[A-Za-z_][\w]*$/.test(label.text) || !/^(?:[+-]?\d+(?:\.\d+)?|TRUE|FALSE)$/i.test(value?.text || "")) return [];
    const page = pages.get(label.page);
    const pair = [label, value];
    if (!page || !pair.every(token => page.items?.filter(native => native.sourceGeometryVerified === true
      && native.text === token.text && itemId({ ...native, page: native.pageNumber }) === itemId(token)).length === 1)) return [];
    const frame = scalarFrame(page, bounds(label.bbox), bounds(value.bbox));
    if (!frame) return [];
    const position = positionFromTrace(pair);
    return [{
      type: "text", ...position, ...fromTextTrace(pair), bbox: combinedBounds([position.bbox, frame.box]),
      boxedValue: { label: label.text, value: value.text }, sourceSpanIds: pair.map(itemId), sourceDrawingIds: frame.drawingIds,
    }];
  }));
}

function filteredCodeLines(block, trace) {
  const allTrace = block.sourceTrace || [];
  if (trace.length === allTrace.length || !allTrace.length) return block.lines || [];
  const ids = new Set(trace.map(itemId));
  const lines = (block.lines || []).filter(line => line.sourceTrace?.length);
  if (!lines.length) return physicalLines(trace.filter(item => bounds(item.bbox)))
    .map(line => ({ text: normalizePunctuation(fromTextTrace(line.items).text), sourceTrace: line.items, bbox: line.bbox }));
  return lines.flatMap(line => {
    const retained = line.sourceTrace.filter(item => ids.has(itemId(item)));
    if (!retained.length) return [];
    if (retained.length === line.sourceTrace.length) return [line];
    return [{
      text: normalizePunctuation(fromTextTrace(retained).text), sourceTrace: retained,
      bbox: combinedBounds(retained.map(item => item.bbox)), indentLevel: line.indentLevel,
    }];
  });
}

function componentForBlock(block, trace) {
  const position = { page: block.page, bbox: bounds(block.bbox), ...positionFromTrace(trace) };
  if (block.type === "list") {
    const valid = trace.length !== (block.sourceTrace || []).length
      ? (block.itemEvidence || []).filter(item => item.sourceTrace?.some(token => trace.includes(token))) : null;
    const items = (valid || block.itemEvidence || block.items || []).map(item =>
      typeof item === "string" ? { text: item } : { text: item.text, ...(item.runs ? { runs: item.runs } : {}) });
    return items.length ? { type: "list", ...position, items } : null;
  }
  if (block.type === "code") {
    const lines = filteredCodeLines(block, trace).map(line => {
      const first = line.sourceTrace?.find(token => /^[A-Za-z_][A-Za-z_0-9]*$/.test(token.text));
      const glyphBox = bounds(first?.bbox);
      return {
        text: line.text, indentLevel: line.indentLevel || 0, bbox: bounds(line.bbox),
        rawBlock: rawBlockKey(line.sourceTrace), sourceSpanIds: line.sourceTrace?.map(itemId) || [],
        ...(glyphBox && { characterWidth: (glyphBox.xMax - glyphBox.xMin) / first.text.length }),
        ...(line.drawingOperator?.drawingId && { reconstructedArrow: true }),
        ...(Number.isInteger(line.printedLineNumber) && { printedLineNumber: line.printedLineNumber }),
      };
    });
    if (trace.length < (block.sourceTrace || []).length && !lines.length) return null;
    const text = trace.length < (block.sourceTrace || []).length ? lines.map(line => line.text).join("\n") : block.text;
    return { type: "code", ...position, text, lines };
  }
  if (!block.text && !trace.length) return null;
  const runs = exactTextRuns(block.text, block.runs);
  return { type: "text", ...position, text: block.text, ...(runs && { runs }) };
}

function nativeCodeGroups(question) {
  const groups = new Map();
  const layout = [
    ...(question.parentContext?.layoutBlocks || []),
    ...(question.preReleaseContext?.layoutBlocks || []),
    ...(question.leafQuestions || []).flatMap(leaf => [
      ...(leaf.contextLayoutBlocks || []), ...(leaf.questionLayoutBlocks || []),
    ]),
  ];
  for (const block of layout.filter(block => block.type === "code" && block.sourceTrace?.length)) {
    const seam = itemId(block.sourceTrace[0]);
    for (const token of block.sourceTrace) {
      const span = itemId(token);
      if (!groups.has(span)) groups.set(span, new Set());
      groups.get(span).add(seam);
    }
  }
  return groups;
}

function originalCodeGroup(trace, groups) {
  const matches = trace.map(token => groups.get(itemId(token))).filter(Boolean);
  if (!matches.length) return null;
  const shared = [...matches[0]].filter(group => matches.every(other => other.has(group)));
  return shared.length === 1 ? shared[0] : null;
}

function layoutComponents(blocks, { coveredSpans, seenSpans, responses, interruptions, pages, codeGroups }) {
  const components = [];
  for (const { block, leafId, scope, afterMarker, transitionIntro } of blocks) {
    const allTrace = block.sourceTrace || [];
    let trace = allTrace.filter(token => !coveredSpans.has(itemId(token)) && !seenSpans.has(itemId(token)));
    for (const token of trace) seenSpans.add(itemId(token));
    if (block.type === "table_reference" || block.sourceGridId || (allTrace.length && !trace.length)) continue;
    const binding = { leafId, ...(scope && { scope }), ...(afterMarker && { afterMarker }), ...(transitionIntro && { transitionIntro }) };
    const values = printedLabelValues(block, trace, pages);
    if (values.length) {
      components.push(...values.map(value => ({ ...value, ...binding })));
      const consumed = new Set(values.flatMap(value => value.sourceSpanIds));
      trace = trace.filter(token => !consumed.has(itemId(token)));
      if (!trace.length) continue;
    }
    const bbox = bounds(block.bbox) ?? positionFromTrace(trace).bbox;
    const inline = responses.filter(response => response.type === "response" && inlineResponseTypes.has(response.responseType)
      && trace.some(token => token.page === response.page && inSameLine(bounds(token.bbox), response.bbox)));
    const split = inline.length || trace.length !== allTrace.length || (bbox && interruptions.some(item =>
      item.page === block.page && item.bbox && item.bbox.yMin > bbox.yMin + 4 && item.bbox.yMax < bbox.yMax - 4));
    if (!split || !trace.length || block.type === "list" || (block.type === "code" && !inline.length)
      || !trace.every(item => bounds(item.bbox))) {
      const node = componentForBlock(block, trace);
      if (node) components.push({
        ...node, ...binding, sourceSpanIds: trace.map(itemId),
        firstLineBbox: physicalLines(trace.filter(item => bounds(item.bbox)))[0]?.bbox,
        ...(node.type === "code" && { originalCodeGroup: originalCodeGroup(trace, codeGroups) }),
      });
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
        components.push({ type: "text", ...positionFromTrace(tokens), ...fromTextTrace(styled), ...binding,
          sourceSpanIds: tokens.map(itemId) });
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
      scope: response.scope, afterMarker: response.afterMarker,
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
  if (headingA !== headingB) {
    const [marker, body] = headingA ? [a, b] : [b, a];
    const first = body.firstLineBbox || body.bbox;
    if (inSameLine(marker.bbox, first) && marker.bbox.xMin < first.xMin) return headingA ? -1 : 1;
  }
  return (a.bbox?.yMin ?? a.positionY ?? Infinity) - (b.bbox?.yMin ?? b.positionY ?? Infinity) || (a.bbox?.xMin ?? Infinity) - (b.bbox?.xMin ?? Infinity);
}

function orderByMarker(components) {
  const knownMarkers = new Set(components.map(component => component.markerId).filter(Boolean));
  const emitted = new Set();
  const waiting = new Map();
  const result = [];
  function emit(component) {
    const anchor = component.afterMarker;
    if (knownMarkers.has(anchor) && !emitted.has(anchor)) {
      if (!waiting.has(anchor)) waiting.set(anchor, []);
      waiting.get(anchor).push(component);
      return;
    }
    result.push(component);
    if (!component.markerId) return;
    emitted.add(component.markerId);
    for (const follower of waiting.get(component.markerId) || []) emit(follower);
    waiting.delete(component.markerId);
  }
  for (const component of components.sort(readingOrder)) emit(component);
  return result;
}

function completedSibling(previous, source, pages) {
  if (!previous || !Number.isInteger(previous.marks) || !source.bbox) return false;
  const terminal = [
    ...(previous.questionLayoutBlocks || []).map(block => [block.page, bounds(block.bbox)]),
    ...(previous.responseAreas || []).filter(area => area.type !== "inferred_text_response_area")
      .map(area => [area.pageNumber, bounds(area.bbox)]),
  ].filter(([page, box]) => Number.isInteger(page) && box)
    .sort((a, b) => a[0] - b[0] || a[1].yMax - b[1].yMax).at(-1);
  if (!terminal) return false;
  const [pageNumber, last] = terminal;
  const page = pages.get(pageNumber);
  if (!page || source.page < pageNumber) return false;
  return page.items.some(item => {
    const score = bounds(item.bboxTopLeft);
    return item.sourceGeometryVerified === true && score && score.yMin >= last.yMin - 1 && item.text === `[${previous.marks}]`
      && isSourceMarkAllocation(item, page.items, page.width)
      && (source.page > pageNumber || source.bbox.yMin > score.yMax);
  });
}

function markerBindingForContext(block, leaf, previous, groups, pages) {
  const trace = block.sourceTrace || [];
  if (!trace.length) return {};
  const { part, subpart } = leaf.hierarchyLabels || {};
  const group = groups.find(group => group.members.has(leaf.id) && trace.every(item => group.spans.has(itemId(item))));
  const partId = part?.sourceSpanIds?.[0];
  if (group && subpart && partId) return { scope: "sharedContext", afterMarker: partId };
  if (subpart || !part?.bbox) return {};
  const source = positionFromTrace(trace);
  if (source.page !== part.pageNumber || !source.bbox || source.bbox.yMax > part.bbox.yMin) return {};
  return completedSibling(previous, source, pages) ? { scope: "leaf", afterMarker: leaf.id, transitionIntro: true } : {};
}

function applyTextPosition(components, pages) {
  const key = item => `${item.page}:${item.scope === "sharedContext" ? item.afterMarker : item.leafId || ""}`;
  const rails = new Map();
  for (const item of components) {
    if (item.type !== "text" || !item.bbox || item.boxedValue || item.transitionIntro) continue;
    const x = (item.firstLineBbox || item.bbox).xMin;
    const rail = key(item);
    rails.set(rail, Math.min(rails.get(rail) ?? x, x));
  }
  for (const item of components) {
    if (item.type !== "text" || !item.bbox || item.transitionIntro) continue;
    const width = pages.get(item.page)?.width;
    const rail = rails.get(key(item));
    const start = (item.firstLineBbox || item.bbox).xMin;
    if (!width || !number(rail) || width - rail <= 45 || start - rail < 9) continue;
    const middle = (item.bbox.xMin + item.bbox.xMax) / 2;
    if (start - rail >= 19 && Math.abs(middle - width / 2) <= 8
      && item.bbox.xMax - item.bbox.xMin <= width * .76) {
      item.textAlign = "center";
    } else {
      item.indentRatio = Math.min(.45, Number(((start - rail) / (width - rail - 45)).toFixed(3)));
    }
  }
  return components;
}

function sameFlowOwner(left, right, questionId = null) {
  const leaf = item => item.leafId === questionId ? null : item.leafId ?? null;
  const scope = item => item.scope ?? (leaf(item) ? "leaf" : "parent");
  return left.page === right.page && leaf(left) === leaf(right) && scope(left) === scope(right)
    && left.afterMarker === right.afterMarker;
}

function groupSideScalars(components, questionId) {
  const groups = new Map();
  const matches = new Map();
  for (const [index, table] of components.entries()) {
    if (table.type !== "table" || !table.bbox || table.canonicalOwnerId !== (table.leafId ?? questionId)) continue;
    const side = item => {
      if (!item?.boxedValue || !item.bbox || !item.sourceSpanIds.length || !item.sourceDrawingIds.length
        || !sameFlowOwner(item, table, questionId) || item.bbox.yMin < table.bbox.yMin - 3
        || item.bbox.yMax > table.bbox.yMax + 3) return null;
      const leftGap = table.bbox.xMin - item.bbox.xMax;
      const rightGap = item.bbox.xMin - table.bbox.xMax;
      const maxGap = (table.bbox.xMax - table.bbox.xMin) / 2;
      if (leftGap >= 0 && leftGap <= maxGap) return "left";
      if (rightGap >= 0 && rightGap <= maxGap) return "right";
      return null;
    };
    const firstSide = side(components[index - 1]);
    if (!firstSide || side(components[index + 1]) !== firstSide) continue;
    let first = index - 1;
    let last = index + 1;
    while (side(components[first - 1]) === firstSide) first--;
    while (side(components[last + 1]) === firstSide) last++;
    const parts = components.slice(first, last + 1).filter(item => item !== table);
    const spans = parts.flatMap(item => item.sourceSpanIds);
    const drawings = parts.flatMap(item => item.sourceDrawingIds);
    if (new Set(spans).size !== spans.length || new Set(drawings).size !== drawings.length) continue;
    for (const part of parts) matches.set(part, (matches.get(part) ?? 0) + 1);
    groups.set(table, {
      type: "scalarGroup", parts, tableNodeId: table.nodeId, page: table.page,
      bbox: combinedBounds(parts.map(item => item.bbox)), leafId: table.leafId, scope: table.scope,
    });
  }
  const claimed = new Set();
  for (const [table, group] of groups) {
    if (group.parts.some(part => matches.get(part) !== 1)) groups.delete(table);
    else for (const part of group.parts) claimed.add(part);
  }
  return components.flatMap(item => claimed.has(item) ? [] : groups.has(item) ? [groups.get(item), item] : [item]);
}

function compatibleCodeRail(left, right) {
  if (/^[.…\s]+$/.test(left.text) || /^[.…\s]+$/.test(right.text)) return false;
  const a = left.printedLineNumber;
  const b = right.printedLineNumber;
  if (Number.isInteger(a) || Number.isInteger(b)) return Number.isInteger(a) && b === a + 1;
  return true;
}

function sameCodePitch(a, b) {
  return Math.abs(a - b) <= Math.max(1, a * .12);
}

function regularCodePitch(blocks, withinNativeBlock = false) {
  const rows = blocks.flatMap(block => block.lines);
  const gaps = rows.slice(1).map((row, index) => {
    const previous = rows[index];
    if (!row.bbox || !previous.bbox || !compatibleCodeRail(previous, row)
      || withinNativeBlock && (!row.rawBlock || row.rawBlock !== previous.rawBlock)) return null;
    const gap = codeGap(previous, row);
    const maxHeight = Math.max(row.bbox.yMax - row.bbox.yMin, previous.bbox.yMax - previous.bbox.yMin);
    return gap >= 6 && gap <= maxHeight * 1.55 + 1 ? gap : null;
  }).filter(number);
  for (const pitch of [...gaps].sort((a, b) => a - b)) {
    if (gaps.filter(gap => sameCodePitch(pitch, gap)).length >= 2) return pitch;
  }
  return null;
}

function nativeCodeStyles(page) {
  let byId;
  const styles = new Map();
  return row => {
    if (styles.has(row)) return styles.get(row);
    if (!byId) {
      byId = new Map();
      for (const native of page.items || []) {
        const id = itemId({ ...native, page: page.pageNumber });
        byId.set(id, byId.has(id) ? null : native);
      }
    }
    const source = (row.sourceSpanIds || []).map(id => byId.get(id));
    const samePhysicalRow = source.length > 0 && source.every(item => item?.sourceGeometryVerified === true
      && item.monospace === true && item.font && number(item.size) && item.size > 0 && item.regionType === "content"
      && inSameLine(row.bbox, bounds(item.bboxTopLeft)));
    const faces = new Set(samePhysicalRow ? source.map(item => JSON.stringify([item.font, item.size.toFixed(2)])) : []);
    const style = faces.size === 1 ? faces.values().next().value : null;
    styles.set(row, style);
    return style;
  };
}

function codeGap(left, right) {
  return left?.bbox && right?.bbox ? right.bbox.yMin - left.bbox.yMin : NaN;
}

function routineBoundary(row) {
  const text = Number.isInteger(row.printedLineNumber) ? row.text.replace(/^\s*(?:\d|O)\d\s+/, "") : row.text.trimStart();
  const close = text.match(/^END(PROCEDURE|FUNCTION)\s*$/i);
  const open = close ? null : text.match(/^(PROCEDURE|FUNCTION)\s+[A-Za-z_]\w*\s*\(/i);
  return close || open ? { kind: (close || open)[1].toUpperCase(), close: Boolean(close) } : null;
}

function routineParagraphSeams(run, style) {
  const seams = new Set();
  if (!style) return seams;
  // A repeated two-pitch paragraph gap can be internal to a single printed
  // routine. Other wider gaps continue to separate independent snippets.
  let start = -1;
  let kind = null;
  for (const [index, block] of run.entries()) {
    const opening = routineBoundary(block.lines[0]);
    if (opening && !opening.close) {
      start = index;
      kind = opening.kind;
    }
    const closing = routineBoundary(block.lines.at(-1));
    if (!closing?.close || closing.kind !== kind || start < 0) continue;
    const blocks = run.slice(start, index + 1);
    const pitch = regularCodePitch(blocks, true);
    const face = pitch !== null && style(blocks[0].lines[0]);
    const rows = blocks.flatMap(item => item.lines);
    const nestedBoundary = rows.slice(1, -1).some(routineBoundary);
    if (!face || nestedBoundary || !rows.every(row => style(row) === face)) {
      start = -1;
      continue;
    }
    const wider = [];
    const boundaries = new Map(blocks.map((item, boundary) => [item.lines[0], boundary]));
    const continuous = rows.slice(1).every((row, offset) => {
      const left = rows[offset];
      const gap = codeGap(left, row);
      if (!compatibleCodeRail(left, row)) return false;
      if (sameCodePitch(pitch, gap)) return true;
      const boundary = boundaries.get(row);
      if (!boundary || !left.rawBlock || !row.rawBlock || left.rawBlock === row.rawBlock
        || !sameCodePitch(pitch * 2, gap)) return false;
      wider.push(start + boundary);
      return true;
    });
    if (continuous && wider.length >= 2) for (const seam of wider) seams.add(seam);
    start = -1;
  }
  return seams;
}

function mergePrintedCode(run, result, page) {
  const pitch = regularCodePitch(run);
  const style = page && nativeCodeStyles(page);
  const paragraphSeams = routineParagraphSeams(run, style);
  const groups = [];
  let previousBlock = null;
  for (const [index, block] of run.entries()) {
    const previous = groups.at(-1);
    const lastRow = previous?.lines.at(-1);
    const nextRow = block.lines[0];
    const gap = codeGap(lastRow, nextRow);
    const sameNativeBlock = Boolean(lastRow?.rawBlock && lastRow.rawBlock === nextRow.rawBlock);
    const boundTogether = sameNativeBlock
      || Boolean(previousBlock?.originalCodeGroup && previousBlock.originalCodeGroup === block.originalCodeGroup)
      || lastRow?.reconstructedArrow || nextRow.reconstructedArrow;
    const adjacent = pitch === null ? sameNativeBlock && gap >= 6 && gap <= 20 : sameCodePitch(pitch, gap);
    const leftFace = lastRow && !sameNativeBlock && adjacent && style?.(lastRow);
    const leftBoundary = lastRow && routineBoundary(lastRow);
    const rightBoundary = routineBoundary(nextRow);
    const verifiedNativeSeam = Boolean(leftFace && lastRow.rawBlock && nextRow.rawBlock && style(nextRow) === leftFace
      && !leftBoundary?.close && (!rightBoundary || rightBoundary.close));
    if (lastRow && compatibleCodeRail(lastRow, nextRow)
      && ((boundTogether || verifiedNativeSeam) && adjacent || paragraphSeams.has(index))) {
      previous.lines.push(...block.lines);
      previous.sourceSpanIds = [...previous.sourceSpanIds, ...block.sourceSpanIds];
      previous.bbox = combinedBounds([previous.bbox, block.bbox]);
    } else {
      groups.push({ ...block, lines: [...block.lines] });
    }
    previousBlock = block;
  }
  for (const block of groups) {
    const widths = block.lines.map(line => line.characterWidth).filter(width => width >= 3 && width <= 14).sort((a, b) => a - b);
    if (!block.lines.some(line => Number.isInteger(line.printedLineNumber)) && widths.length >= 2 && block.lines.every(line => line.bbox)) {
      const rail = Math.min(...block.lines.map(line => line.bbox.xMin));
      const step = widths[Math.floor(widths.length / 2)] * 2;
      block.lines = block.lines.map(line => ({ ...line, indentLevel: Math.round((line.bbox.xMin - rail) / step) }));
    }
    block.text = block.lines.map(line => {
      const spaces = "  ".repeat(line.indentLevel);
      if (!Number.isInteger(line.printedLineNumber)) return spaces + line.text.trimStart();
      return line.text.replace(/^((?:\d|O)\d)\s+/, `$1 ${spaces}`);
    }).join("\n");
    block.lines = block.lines.map(({ characterWidth, reconstructedArrow, rawBlock, sourceSpanIds, ...line }) => line);
    result.push(block);
  }
}

function caseSourceWindows(items) {
  const windows = new Map();
  const openings = new Map();
  for (const item of items) for (const row of item.type === "code" ? item.lines : []) {
    const key = row.rawBlock;
    if (!key || !row.bbox) continue;
    if (/^CASE\s+OF\b/i.test(row.text.trim())) {
      if (!openings.has(key)) openings.set(key, []);
      openings.get(key).push(row.bbox.yMin);
    }
    if (!/^ENDCASE$/i.test(row.text.trim()) || !openings.get(key)?.length) continue;
    if (!windows.has(key)) windows.set(key, []);
    windows.get(key).push([openings.get(key).pop(), row.bbox.yMax]);
  }
  return windows;
}

const bareCaseLabel = /^(?:\d+|OTHERWISE)$/i;
const quotedCaseLabel = /^(?:'[^'\r\n]+'|"[^"\r\n]+")$/;

function caseAssignment(row, page, windows, labelPattern = bareCaseLabel) {
  const items = row.items;
  const [label, colon, destination] = items;
  const block = rawBlockKey(items);
  if (!windows.get(block)?.some(([top, bottom]) => row.bbox.yMin > top && row.bbox.yMax < bottom)
    || !labelPattern.test(label.text) || colon?.text !== ":" || !destination
    || !/^[A-Za-z_]\w*(?:\[[^\]\r\n]+\])?$/.test(destination.text) || !items[3]) return null;
  const arrows = (page.drawings || []).filter(drawing => {
    if (!leftAssignmentDrawing(drawing)) return false;
    const [left, top, right, bottom] = drawing.rect;
    const center = (top + bottom) / 2;
    return center >= row.bbox.yMin && center <= row.bbox.yMax
      && left >= destination.bbox.xMax - 1 && left <= destination.bbox.xMax + 24
      && right <= items[3].bbox.xMin + 1 && right >= items[3].bbox.xMin - 24;
  });
  if (arrows.length !== 1) return null;
  return { text: normalizePunctuation([...items.slice(0, 3).map(item => item.text), "←", ...items.slice(3).map(item => item.text)].join(" ")),
    drawingId: arrows[0].drawingId };
}

function sourceCodeRows(components, pages) {
  const windows = caseSourceWindows(components);
  const candidates = new Set(components.filter(item => item.type === "text" && item.sourceSpanIds?.length
    && (/^\s*\/\//.test(item.text) || windows.size > 0 && /^\s*(?:\d+|OTHERWISE)\s*:/i.test(item.text))));
  if (!candidates.size) return components;
  const byId = new Map();
  const requested = new Set([...candidates].flatMap(item => item.sourceSpanIds));
  const candidatePages = new Set([...candidates].map(item => item.page));
  for (const [pageNumber, page] of pages) {
    if (!candidatePages.has(pageNumber)) continue;
    for (const item of page.items || []) {
      const id = itemId({ ...item, page: pageNumber });
      if (!requested.has(id)) continue;
      byId.set(id, byId.has(id) || item.sourceGeometryVerified !== true ? null
        : { ...item, page: pageNumber, bbox: bounds(item.bboxTopLeft) });
    }
  }
  return components.flatMap((item, index) => {
    if (!candidates.has(item)) return [item];
    const traces = item.sourceSpanIds.map(id => byId.get(id));
    if (!traces.every(trace => trace?.bbox && trace.regionType === "content")) return [item];
    const rows = physicalLines(traces);
    const previous = components[index - 1];
    const next = components[index + 1];
    const nativeBlock = rawBlockKey(traces);
    const left = previous?.lines?.at(-1);
    const right = next?.lines?.[0];
    const leftGap = rows[0].bbox.yMin - (left?.bbox?.yMin ?? Infinity);
    const rightGap = (right?.bbox?.yMin ?? Infinity) - rows[0].bbox.yMin;
    const comment = nativeBlock && rows.length === 1 && /^\/\//.test(rows[0].items[0].text)
      && previous?.type === "code" && next?.type === "code" && previous.leafId === item.leafId && next.leafId === item.leafId
      && left?.rawBlock === nativeBlock && right?.rawBlock === nativeBlock
      && leftGap >= 6 && leftGap <= 20 && Math.abs(leftGap - rightGap) <= 2;
    const assignments = comment ? [] : rows.map(row => caseAssignment(row, pages.get(row.page), windows));
    if (!comment && !assignments.every(Boolean)) return [item];
    return rows.map((row, index) => {
      const token = row.items.find(item => /^[A-Za-z_][A-Za-z_0-9]*$/.test(item.text));
      const text = comment ? item.text : assignments[index].text;
      return {
        type: "code", leafId: item.leafId, scope: item.scope, afterMarker: item.afterMarker,
        page: row.page, bbox: combinedBounds(row.items.map(item => item.bbox)), text, sourceSpanIds: row.items.map(itemId),
        lines: [{
          text, indentLevel: 0, bbox: combinedBounds(row.items.map(item => item.bbox)), rawBlock: rawBlockKey(row.items),
          sourceSpanIds: row.items.map(itemId),
          ...(token && { characterWidth: (token.bbox.xMax - token.bbox.xMin) / token.text.length }),
          ...(assignments[index] && { reconstructedArrow: true, sourceDrawingId: assignments[index].drawingId }),
        }],
      };
    });
  });
}

function quotedCaseRows(components, pages) {
  const windows = caseSourceWindows(components);
  if (!windows.size) return components;
  const lineBySpan = new Map();
  for (const component of components.filter(item => item.type === "code")) {
    for (const line of component.lines) for (const id of line.sourceSpanIds || []) {
      lineBySpan.set(id, lineBySpan.has(id) ? null : { line, component });
    }
  }
  const replaced = new Map();
  const recovered = [];
  for (const [pageNumber, page] of pages) {
    const byBlock = new Map();
    for (const item of page.items || []) {
      const block = `${pageNumber}:${item.blockIndex}`;
      if (!windows.has(block) || item.regionType !== "content") continue;
      const box = bounds(item.bboxTopLeft);
      if (!box) continue;
      if (!byBlock.has(block)) byBlock.set(block, []);
      byBlock.get(block).push({ ...item, page: pageNumber, bbox: box });
    }
    for (const items of byBlock.values()) {
      for (const row of physicalLines(items)) {
        if (!quotedCaseLabel.test(row.items[0].text) || row.items.some(item => item.sourceGeometryVerified !== true)) continue;
        const spanIds = row.items.map(itemId);
        const allowed = new Set(spanIds);
        const bindings = spanIds.map(id => lineBySpan.get(id));
        if (bindings.some(item => !item)) continue;
        const first = bindings[0].component;
        if (new Set(bindings.map(binding => binding.line)).size < 2
          || bindings.some(({ line, component }) => component.leafId !== first.leafId
            || component.scope !== first.scope || !line.sourceSpanIds.every(id => allowed.has(id))
            || replaced.get(component)?.has(line))) continue;
        const assignment = caseAssignment(row, page, windows, quotedCaseLabel);
        if (!assignment) continue;
        for (const { line, component } of bindings) {
          if (!replaced.has(component)) replaced.set(component, new Set());
          replaced.get(component).add(line);
        }
        const label = row.items[0];
        recovered.push({
          ...first, bbox: row.bbox, text: assignment.text, sourceSpanIds: spanIds,
          lines: [{
            text: assignment.text, indentLevel: 0, bbox: row.bbox, rawBlock: rawBlockKey(row.items),
            characterWidth: (label.bbox.xMax - label.bbox.xMin) / label.text.length,
            reconstructedArrow: true, sourceDrawingId: assignment.drawingId, sourceSpanIds: spanIds,
          }],
        });
      }
    }
  }
  if (!recovered.length) return components;
  const retained = components.flatMap(component => {
    const remove = replaced.get(component);
    if (!remove) return [component];
    const lines = component.lines.filter(line => !remove.has(line));
    return lines.length ? [{
      ...component, lines, bbox: combinedBounds(lines.map(line => line.bbox)), firstLineBbox: lines[0].bbox,
      text: lines.map(line => line.text).join("\n"), sourceSpanIds: lines.flatMap(line => line.sourceSpanIds || []),
    }] : [];
  });
  return [...retained, ...recovered];
}

function continuousCodeFlow(components, questionId, pages) {
  const result = [];
  let run = [];
  const positioned = applyTextPosition(components, pages);
  for (const item of sourceCodeRows(orderByMarker(quotedCaseRows(positioned, pages)), pages)) {
    const first = run[0];
    if (first && (item.type !== "code" || !sameFlowOwner(first, item) || !item.lines.length)) {
      mergePrintedCode(run, result, pages.get(first.page));
      run = [];
    }
    if (item.type === "code" && item.lines.length) run.push(item);
    else result.push(item);
  }
  if (run.length) mergePrintedCode(run, result, pages.get(run[0].page));
  for (const [index, item] of result.entries()) {
    if (item.type !== "code") continue;
    const firstSpan = item.sourceSpanIds?.[0];
    item.anchorId = `${questionId}::CODE_FLOW::${firstSpan || `${item.page}:${index}`}`;
  }
  return result;
}

function publicComponent(item) {
  const { sourceSpanIds, labelSpanIds, originalCodeGroup, firstLineBbox, markerId, afterMarker, transitionIntro, parts, ...result } = item;
  if (parts) result.parts = parts.map(publicComponent);
  if (Array.isArray(sourceSpanIds)) result.sourceSpanIds = sourceSpanIds;
  return result;
}

function buildCandidateRenderingFlow(entry, question, geometry = null) {
  const pages = new Map((geometry?.pages || []).map(page => [page.pageNumber, page]));
  const codeGroups = nativeCodeGroups(question);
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
  const groups = (question.nestedSharedContexts || []).map(group => ({
    members: new Set(group.memberChildIds), spans: new Set(group.sourceSpanIds),
  }));
  const leaves = question.leafQuestions || [];
  for (const [index, leaf] of leaves.entries()) {
    for (const block of leaf.contextLayoutBlocks || []) {
      blocks.push({ block, leafId: leaf.id, ...markerBindingForContext(block, leaf, leaves[index - 1], groups, pages) });
    }
    for (const block of childById.get(leaf.id)?.layoutBlocks || []) {
      blocks.push({ block, leafId: leaf.id, scope: "leaf", afterMarker: leaf.id });
    }
  }
  const preRelease = [
    ...[...preNative].map(item => ({ ...item, scope: "preRelease" })),
    ...layoutComponents(preBlocks.map(block => ({ block, leafId: null })), {
      coveredSpans, seenSpans, responses: [], interruptions: [...preNative], pages, codeGroups,
    }),
  ];
  const mainNative = native.filter(item => !preNative.has(item)).map(item => {
    const explicit = markers.find(marker => marker.leafId === item.canonicalOwnerId);
    const preceding = explicit || markers.findLast(marker => readingOrder(marker, item) <= 0);
    return { ...item, scope: preceding?.leafId ? "leaf" : preceding ? "sharedContext" : "parent",
      ...(preceding?.leafId && { leafId: preceding.leafId, afterMarker: preceding.leafId }) };
  });
  const questionFlow = combineInlineResponses([
    ...markers, ...mainNative, ...responses, ...editors.map(item => ({ ...item, scope: "leaf", afterMarker: item.leafId })),
    ...layoutComponents(blocks, { coveredSpans, seenSpans, responses, interruptions: mainNative, pages, codeGroups }),
  ]);
  return {
    version: 1,
    preRelease: continuousCodeFlow(preRelease, entry.questionId, pages).map(publicComponent),
    question: groupSideScalars(continuousCodeFlow(questionFlow, entry.questionId, pages), entry.questionId).map(publicComponent),
  };
}

function sourceTokens(page) {
  const tokens = new Map();
  for (const item of page.items || []) {
    const id = itemId({ ...item, page: page.pageNumber });
    const bbox = bounds(item.bboxTopLeft);
    tokens.set(id, tokens.has(id) || !bbox || item.sourceGeometryVerified !== true || item.regionType !== "content"
      ? null : { ...item, bbox, id });
  }
  return tokens;
}

const codeCharacters = text => String(text ?? "").replace(/\s+/g, "");
const asciiCodeCommand = /^(?:DECLARE|CONSTANT|TYPE|ENDTYPE|PROCEDURE|ENDPROCEDURE|FUNCTION|ENDFUNCTION|FOR|NEXT|WHILE|ENDWHILE|REPEAT|UNTIL|IF|ELSE|ENDIF|CASE|ENDCASE|RETURN|CALL|INPUT|OUTPUT|OPENFILE|READFILE|WRITEFILE|CLOSEFILE)\b/;
const printedCodeNumber = /^\s*((?:\d|O)\d)\s+(\S[\s\S]*)$/;
const verticalMidpoint = box => (box.yMin + box.yMax) / 2;
const recordField = /^DECLARE\s+[A-Za-z_][A-Za-z_0-9, ]*:\s*\S/i;
const recordEnd = /^ENDTYPE\s*$/i;
const glyphWidth = token => (token.bbox.xMax - token.bbox.xMin) / [...token.text].length;

function provePrintedRow(line, tokens, parts = null, nativeRecordBody = false) {
  if (!line.bbox || !tokens.length || !tokens.every(token => token && inSameLine(line.bbox, token.bbox))) return null;
  const ordered = [...tokens].sort((a, b) => a.bbox.xMin - b.bbox.xMin);
  const nativeText = codeCharacters(ordered.map(token => token.text).join(""));
  const shown = codeCharacters(line.text);
  if (shown !== nativeText && !(line.sourceDrawingId && shown.replace("←", "") === nativeText)) return null;
  const widths = ordered.filter(token => /[A-Za-z0-9]/.test(token.text)).map(glyphWidth).sort((a, b) => a - b);
  const width = widths[Math.floor(widths.length / 2)] || null;
  const fits = (token, tolerance) => token.text.length && Math.abs(glyphWidth(token) - width) <= width * tolerance;
  // A previously certified DECLARE/ENDTYPE body may use an embedded font
  // whose monospace flag is missing on some spans. Require measured glyph
  // pitch there; ordinary text and response fragments still need the flag.
  const measuredRecord = nativeRecordBody && width && ordered.every(token => token.font
    && token.font === ordered[0].font && fits(token, .04));
  if (!measuredRecord && !ordered.every(token => token.monospace === true)) return null;
  const ordinary = width ? ordered.filter(token => fits(token, .16)) : ordered;
  const rail = combinedBounds(ordinary.map(token => token.bbox));
  if (!rail) return null;
  return {
    ...line,
    ...(parts && { parts }),
    sourceSpanIds: ordered.map(token => token.id),
    rail,
    width,
  };
}

function sourceBoundRows(component, tokens) {
  if (!component?.bbox || !tokens || component.scope === "sharedContext" || component.scope === "preRelease") return null;
  const source = item => (item.sourceSpanIds || []).map(id => tokens.get(id));
  if (component.type === "text" && !component.boxedValue) {
    const row = provePrintedRow({
      text: component.text, bbox: component.bbox, ...(component.runs && { runs: component.runs }),
    }, source(component));
    return row ? [row] : null;
  }
  if (component.type === "inlineResponse") {
    const parts = component.parts || [];
    const answers = parts.filter(part => part.type === "response");
    if (!answers.length || !parts.every((part, index) => part.bbox && part.page === component.page
      && part.leafId === component.leafId && part.scope === component.scope
      && inSameLine(part.bbox, component.bbox)
      && (!index || part.bbox.xMin >= parts[index - 1].bbox.xMax - 1)
      && (part.type === "text" && !part.boxedValue || part.type === "response"
        && inlineResponseTypes.has(part.responseType) && part.purpose !== "working_space"
        && part.areaId?.startsWith(`${component.leafId}::`)))) return null;
    const fragments = parts.filter(part => part.type === "text");
    if (!fragments.length || fragments.some(part => !provePrintedRow(part, source(part)))) return null;
    const row = provePrintedRow({
      text: fragments.map(part => part.text).join(" "), bbox: component.bbox,
    }, fragments.flatMap(source), parts);
    return row ? [row] : null;
  }
  if (component.type !== "code" || !component.lines?.length) return null;
  const all = source(component);
  if (all.some(token => !token)) return null;
  const taken = new Set();
  const rows = [];
  const nativeRecordBody = component.lines.every(line => {
    const text = line.text.trimStart();
    return recordField.test(text) || recordEnd.test(text);
  });
  for (const line of component.lines) {
    if (!isWithin(line.bbox, component.bbox)) return null;
    const matches = all.filter(token => inSameLine(line.bbox, token.bbox));
    if (matches.some(token => taken.has(token.id))) return null;
    const row = provePrintedRow(line, matches, null, nativeRecordBody);
    if (!row) return null;
    for (const token of matches) taken.add(token.id);
    rows.push(row);
  }
  return taken.size === all.length ? rows : null;
}

function numberedCode(rows) {
  const numbers = rows.map(row => Number(row.text.match(printedCodeNumber)?.[1].replace(/^O/, "0")));
  return numbers.every((number, index) => Number.isInteger(number) && (index === 0 || number === numbers[index - 1] + 1));
}

function presentationCodeBoundary(row) {
  const routine = routineBoundary(row);
  if (routine) return routine;
  if (/^TYPE\s+[A-Za-z_]\w*\s*$/i.test(row.text)) return { kind: "TYPE", close: false };
  return recordEnd.test(row.text) ? { kind: "TYPE", close: true } : null;
}

function codeSpanPitch(rows, routine) {
  const gaps = rows.slice(1).map((row, index) => verticalMidpoint(row.rail) - verticalMidpoint(rows[index].rail));
  const spaced = (gaps, allowDoublePitch) => gaps.some(pitch => pitch >= 6 && pitch <= 30 && gaps.every(gap =>
    sameCodePitch(pitch, gap) || allowDoublePitch && sameCodePitch(2 * pitch, gap)));
  if (spaced(gaps, routine)) return true;
  if (routine !== "FUNCTION") return false;
  // A continued function signature can use its own line pitch. Test the short
  // signature and the body separately, and bind their seam to the body pitch.
  const returns = rows.slice(1, 5).findIndex(row => /(?:^|\))\s*RETURNS\s+[A-Za-z_]\w*\s*$/i.test(row.text));
  if (returns < 0 || !rows.slice(1, returns + 2).every(row => row.rail.xMin > rows[0].rail.xMin)) return false;
  const signature = gaps.slice(0, returns + 1);
  const body = gaps.slice(returns + 1);
  return body.length >= 3 && spaced(signature, false) && spaced(body, false);
}

function joinSourceBoundCode(group, questionId) {
  const rows = group.flatMap(({ rows }) => rows);
  const responseAreaIds = rows.flatMap(row => (row.parts || []).filter(part => part.type === "response").map(part => part.areaId));
  if (group.length < 2 || new Set(responseAreaIds).size !== responseAreaIds.length) return null;
  const spanIds = rows.flatMap(row => row.sourceSpanIds);
  if (new Set(spanIds).size !== spanIds.length) return null;

  const opening = presentationCodeBoundary(rows[0]);
  const closing = presentationCodeBoundary(rows.at(-1));
  const body = rows.slice(1, -1);
  const complete = opening && !opening.close && closing?.close && opening.kind === closing.kind
    && !body.some(presentationCodeBoundary);
  if (!complete && rows.some(presentationCodeBoundary)) return null;
  const declaration = complete && opening.kind === "TYPE" && body.length && !responseAreaIds.length
    && body.every(row => recordField.test(row.text.trimStart()));
  if (!declaration && !responseAreaIds.length) return null;
  const routine = complete && opening.kind !== "TYPE" ? opening.kind : null;
  const numbered = numberedCode(rows);
  const commands = rows.filter(row => asciiCodeCommand.test(row.text.replace(printedCodeNumber, "$2").trimStart()));
  if (!declaration && !routine && !numbered && (commands.length < 2 || !group.some(({ component }) => component.type === "code"))) return null;
  if (!codeSpanPitch(rows, routine)) return null;

  const widths = rows.map(row => row.width).filter(width => width >= 3 && width <= 14).sort((a, b) => a - b);
  const width = widths[Math.floor(widths.length / 2)];
  if (!width || widths.some(item => Math.abs(item - width) > width * .16)) return null;
  const rail = Math.min(...rows.map(row => row.rail.xMin));
  const positions = rows.map(row => (row.rail.xMin - rail) / width);
  if (positions.some(position => Math.abs(position - Math.round(position)) > .33)) return null;
  const lines = rows.map(({ rail, width, ...row }, index) => ({
    ...row, indentColumns: Math.round(positions[index]),
  }));
  const { component } = group[0];
  return {
    type: "code", page: component.page, leafId: component.leafId,
    ...(component.scope && { scope: component.scope }),
    bbox: combinedBounds(group.map(row => row.component.bbox)),
    anchorId: `${questionId}::CODE_FLOW::${spanIds[0]}`,
    sourceSpanIds: spanIds,
    text: lines.map(line => " ".repeat(line.indentColumns) + line.text.trimStart()).join("\n"),
    lines,
  };
}

function deriveQuestionCode(components, pages, questionId) {
  const native = new Map();
  const changes = [];
  const ordinary = new Set();
  const result = [];
  let group = [];
  function flush() {
    if (!group.length) return;
    const joined = joinSourceBoundCode(group, questionId);
    if (joined) {
      const first = group[0];
      result.push(joined);
      const proseIndices = [];
      for (const { component } of group) {
        if (component.type === "text") ordinary.add(component);
      }
      const text = components.flatMap((component, index) => component.type === "text" && component.bbox
        && sameFlowOwner(component, joined) && !ordinary.has(component) && !component.boxedValue
        && component.sourceSpanIds?.some(id => {
          const token = native.get(component.page)?.get(id);
          return token && token.monospace !== true;
        })
        ? [{ component, index }] : []);
      const proseRail = Math.min(...text.map(({ component }) => component.bbox.xMin));
      const oldRail = Math.min(...group.filter(({ component }) => component.type === "text").map(({ component }) => component.bbox.xMin));
      if (oldRail <= proseRail - 9) {
        for (const { component, index } of text) {
          if (component.indentRatio && Math.abs(component.bbox.xMin - proseRail) <= 2) proseIndices.push(index);
        }
      }
      changes.push({
        anchorId: joined.anchorId, page: joined.page, leafId: joined.leafId,
        firstComponentIndex: first.index, lastComponentIndex: group.at(-1).index,
        rowCount: joined.lines.length, sourceSpanCount: joined.sourceSpanIds.length, proseIndices,
        responseAreaIds: joined.lines.flatMap(line => (line.parts || []).filter(part => part.type === "response").map(part => part.areaId)),
      });
    } else {
      result.push(...group.map(item => item.component));
    }
    group = [];
  }
  for (const [index, component] of components.entries()) {
    if (pages.has(component.page) && !native.has(component.page)) {
      native.set(component.page, sourceTokens(pages.get(component.page)));
    }
    const rows = sourceBoundRows(component, native.get(component.page));
    const previous = group.at(-1);
    if (previous) {
      const left = previous.rows.at(-1);
      const right = rows?.[0];
      const gap = right && verticalMidpoint(right.rail) - verticalMidpoint(left.rail);
      const nextBoundary = right && presentationCodeBoundary(right);
      if (!rows || !sameFlowOwner(previous.component, component) || gap < 6 || gap > 60
        || presentationCodeBoundary(left)?.close || nextBoundary && !nextBoundary.close) flush();
    }
    if (rows) group.push({ component, index, rows });
    else result.push(component);
  }
  flush();

  const leftAligned = new Set(changes.flatMap(change => change.proseIndices.map(index => components[index])));
  return {
    components: result.map(component => {
      if (!leftAligned.has(component)) return component;
      const { indentRatio, ...prose } = component;
      return prose;
    }),
    changes,
  };
}

function deriveCandidatePresentationCodeFlow(renderedFlow, geometry, questionId) {
  const pages = new Map((geometry?.pages || []).map(page => [page.pageNumber, page]));
  const { components, changes } = deriveQuestionCode(renderedFlow.question, pages, questionId);
  return { renderedFlow: changes.length ? { ...renderedFlow, question: components } : renderedFlow, changes };
}

module.exports = { buildCandidateRenderingFlow, deriveCandidatePresentationCodeFlow };

"use strict";

// Path strokes terminate half a line width from adjoining strokes in some
// PDFs. Join these small gaps without inferring rails from text alignment.
const railTolerance = 1;

function mergeRail(rails, position, start, end, drawingId) {
  const rail = rails.find((entry) => Math.abs(entry.position - position) <= railTolerance);
  if (rail) rail.sections.push({ start, end, drawingId });
  else rails.push({ position, sections: [{ start, end, drawingId }] });
}

function strokeRails(drawings) {
  const horizontal = [];
  const vertical = [];
  for (const drawing of drawings) {
    if (!drawing.drawingId || !["s", "fs"].includes(drawing.type)
      || !(drawing.width > 0) || !drawing.color) continue;
    for (const item of drawing.items || []) {
      if (item.kind !== "line" || !item.start?.every(Number.isFinite) || !item.end?.every(Number.isFinite)) continue;
      const [x1, y1] = item.start;
      const [x2, y2] = item.end;
      if (Math.abs(y2 - y1) <= 0.1 && Math.abs(x2 - x1) > railTolerance) {
        mergeRail(horizontal, (y1 + y2) / 2, Math.min(x1, x2), Math.max(x1, x2), drawing.drawingId);
      }
      if (Math.abs(x2 - x1) <= 0.1 && Math.abs(y2 - y1) > railTolerance) {
        mergeRail(vertical, (x1 + x2) / 2, Math.min(y1, y2), Math.max(y1, y2), drawing.drawingId);
      }
    }
  }
  for (const rail of [...horizontal, ...vertical]) rail.sections.sort((a, b) => a.start - b.start);
  return { horizontal: horizontal.sort((a, b) => a.position - b.position), vertical };
}

function supportingStrokes(rail, first, last) {
  let end = first;
  const drawingIds = [];
  for (const section of rail.sections) {
    if (section.end <= end) continue;
    if (section.start > end + railTolerance) break;
    drawingIds.push(section.drawingId);
    end = section.end;
    if (end >= last - railTolerance) return drawingIds;
  }
  return null;
}

function sourceSpanId(pageNumber, item) {
  return [pageNumber, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex ?? 0].join(":");
}

function cellFromSource(items, pageNumber, xMin, xMax, yMin, yMax) {
  const traces = items.filter(({ bbox: [left, top, right, bottom] }) =>
    left > xMin && top > yMin && right < xMax && bottom < yMax
  ).sort((a, b) => a.bbox[3] - b.bbox[3] || a.bbox[0] - b.bbox[0]);
  return {
    text: traces.map(({ item }) => item.text).join(" ").trim(),
    sourceSpanIds: traces.map(({ id }) => id),
    answerSpanIds: traces.filter(({ item }) => item.regionType === "answer_line").map(({ id }) => id),
    bbox: { xMin, xMax, yMin, yMax },
    pageNumber,
  };
}

function expressionGridFromGeometry(geometry, responseAreas, scopedSpanIds) {
  const pageNumber = Number(responseAreas[0]?.pageNumber);
  if (responseAreas.length < 2 || !responseAreas.every((area) =>
    Number(area.pageNumber) === pageNumber && area.source?.sourceSpanIds?.length === 1
      && area.source?.sourceGeometryVerified === true && area.source?.regionType === "answer_line")) return null;

  const page = geometry.pages?.find((candidate) => Number(candidate.pageNumber) === pageNumber);
  if (!page?.drawings?.length) return null;
  const items = (page.items || [])
    .filter((item) => ["content", "answer_line"].includes(item.regionType) && item.bboxTopLeft?.length === 4)
    .map((item) => ({ item, id: sourceSpanId(pageNumber, item), bbox: item.bboxTopLeft }));
  const areasBySpan = new Map(responseAreas.map((area) => [String(area.source.sourceSpanIds[0]), area.id]));
  const anchors = items.filter(({ id, item }) => areasBySpan.has(id)
    && item.sourceGeometryVerified === true && item.regionType === "answer_line");
  if (anchors.length !== responseAreas.length || new Set(anchors.map(({ id }) => id)).size !== anchors.length) return null;
  anchors.sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
  const firstX = Math.min(...anchors.map(({ bbox }) => bbox[0]));
  const lastX = Math.max(...anchors.map(({ bbox }) => bbox[2]));
  const { horizontal, vertical } = strokeRails(page.drawings);
  const slotRails = horizontal.filter((rail) => supportingStrokes(rail, firstX, lastX));
  const boundaries = [];
  const rowAnswerSpans = [];
  for (const { id, bbox } of anchors) {
    const top = slotRails.findLast((rail) => rail.position < bbox[1]);
    const bottom = slotRails.find((rail) => rail.position > bbox[3]);
    if (!top || !bottom || slotRails.indexOf(bottom) !== slotRails.indexOf(top) + 1) return null;
    if (boundaries.at(-2) === top && boundaries.at(-1) === bottom) {
      rowAnswerSpans.at(-1).add(id);
      continue;
    }
    if (boundaries.length && boundaries.at(-1) !== top) return null;
    if (!boundaries.length) boundaries.push(top);
    boundaries.push(bottom);
    rowAnswerSpans.push(new Set([id]));
  }
  const headerTop = slotRails.findLast((rail) => rail.position < boundaries[0].position);
  if (!headerTop) return null;
  boundaries.unshift(headerTop);
  const top = boundaries[0].position;
  const bottom = boundaries.at(-1).position;
  const firstRail = boundaries[0];
  const outerLeft = Math.min(...firstRail.sections.filter((section) => section.start < firstX && section.end > firstX)
    .map((section) => section.start));
  const columns = vertical.filter((rail) => rail.position >= outerLeft - railTolerance
    && boundaries.every((edge) => edge.sections.some(({ start, end }) =>
      rail.position >= start - railTolerance && rail.position <= end + railTolerance))
    && supportingStrokes(rail, top, bottom)).sort((a, b) => a.position - b.position);
  // A complete two-column frame is required. Nearby filled shapes and
  // unverified dividers cannot give text a new owner.
  if (columns.length !== 3) return null;
  const [left, divider, right] = columns.map((rail) => rail.position);
  if (firstX <= left || lastX >= divider || !(divider < right)) return null;
  if (boundaries.some((rail) => !supportingStrokes(rail, left, right))) return null;
  const contained = items.filter(({ bbox: [x0, y0, x1, y1] }) =>
    x1 > left && x0 < right && y1 > top && y0 < bottom);
  if (contained.some(({ id, item }) => !scopedSpanIds.has(id) || item.sourceGeometryVerified !== true)
    || new Set(contained.map(({ id }) => id)).size !== contained.length) return null;

  const pairs = boundaries.slice(1).map((edge, index) => ({
    expression: cellFromSource(contained, pageNumber, left, divider, boundaries[index].position, edge.position),
    result: cellFromSource(contained, pageNumber, divider, right, boundaries[index].position, edge.position),
  }));
  if (pairs.some(({ expression, result }) => !expression.text || !result.text || result.answerSpanIds.length)
    || pairs[0].expression.answerSpanIds.length
    || pairs.slice(1).some(({ expression }, index) => expression.answerSpanIds.length !== rowAnswerSpans[index].size
      || expression.answerSpanIds.some((span) => !rowAnswerSpans[index].has(span)))) return null;
  const cellSpanIds = pairs.flatMap(({ expression, result }) => [...expression.sourceSpanIds, ...result.sourceSpanIds]);
  if (cellSpanIds.length !== contained.length) return null;

  return {
    pageNumber,
    header: pairs[0],
    rows: pairs.slice(1).map((pair) => ({
      ...pair,
      sourceResponseAreaIds: pair.expression.answerSpanIds.map((span) => areasBySpan.get(span)),
    })),
    boundaryDrawingIds: [...new Set(boundaries.flatMap((rail) => supportingStrokes(rail, left, right))
      .concat(columns.flatMap((rail) => supportingStrokes(rail, top, bottom))))],
  };
}

function pseudocodeDisplayText(completion) {
  const grid = completion.expressionGrid;
  if (!grid) return completion.semanticText;
  return [
    `${grid.header.expression.text} | ${grid.header.result.text}`,
    ...grid.rows.map((row, index) => `${completion.orderedLines[index].text} | ${row.result.text}`),
  ].join("\n");
}

module.exports = { expressionGridFromGeometry, pseudocodeDisplayText };

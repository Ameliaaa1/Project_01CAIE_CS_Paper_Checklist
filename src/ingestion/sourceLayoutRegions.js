"use strict";

const { isSourceMarkAllocation } = require("./sourceMarkAllocation");

const areaTypesForGrids = new Set(["choice_area", "structured_response_area"]);

function normalizedBox(box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= box[0] || box[3] <= box[1]) {
    return null;
  }
  const [xMin, yMin, xMax, yMax] = box;
  return { xMin, yMin, xMax, yMax };
}

function topBox(item) {
  return normalizedBox(item?.bboxTopLeft);
}

function overlapArea(a, b) {
  return Math.max(0, Math.min(a.xMax, b.xMax) - Math.max(a.xMin, b.xMin))
    * Math.max(0, Math.min(a.yMax, b.yMax) - Math.max(a.yMin, b.yMin));
}

function containsCenter(box, itemBox) {
  if (!itemBox) return false;
  const x = (itemBox.xMin + itemBox.xMax) / 2;
  const y = (itemBox.yMin + itemBox.yMax) / 2;
  return x >= box.xMin && x < box.xMax && y >= box.yMin && y < box.yMax;
}

function nativeDrawingCanvas(page, body, scoreBox) {
  const drawings = page.drawings || [];
  const candidates = [];
  for (const frame of drawings) {
    const box = normalizedBox(frame.rect);
    if (!box || !frame.drawingId || frame.fill || frame.color == null || frame.strokeOpacity === 0
      || frame.items?.length !== 1 || frame.items[0].kind !== "rect"
      || box.xMax - box.xMin < 100 || box.yMax - box.yMin < 64 || box.yMax > scoreBox.yMin - 1
      || body.some(item => item.regionType === "content" && containsCenter(box, topBox(item)))) continue;
    const preceding = body.filter(item => item.regionType === "content" && topBox(item).yMax <= box.yMin
      && box.yMin - topBox(item).yMax <= 80);
    const prompt = preceding.map(item => item.text).join(" ");
    if (!/\b(?:draw|sketch|construct|plot|annotate|shade)\b/i.test(prompt)) continue;
    const promptBottomY = Math.max(...preceding.map(item => topBox(item).yMax));
    const leads = drawings.flatMap(drawing => {
      if (!drawing.drawingId || drawing.items?.length !== 1 || drawing.color == null || drawing.strokeOpacity === 0) return [];
      const segment = drawing.items[0];
      if (segment.kind !== "line" || !segment.start || !segment.end) return [];
      const [left, right] = [segment.start, segment.end].sort((a, b) => a[0] - b[0]);
      const y = left[1];
      if (Math.abs(left[1] - right[1]) > 1.5 || y <= box.yMin + 2 || y >= box.yMax - 2
        || right[0] - left[0] < 6 || right[0] - left[0] > 70) return [];
      if (Math.abs(right[0] - box.xMin) <= 2 && left[0] < box.xMin) {
        return [{ side: "left", end: left, drawingId: drawing.drawingId }];
      }
      if (Math.abs(left[0] - box.xMax) <= 2 && right[0] > box.xMax) {
        return [{ side: "right", end: right, drawingId: drawing.drawingId }];
      }
      return [];
    });
    const portLabels = [];
    for (const lead of leads) {
      const [x, y] = lead.end;
      const matches = body.filter(item => {
        const label = topBox(item);
        if (item.regionType !== "content" || !/^[A-Za-z][A-Za-z0-9_]{0,7}$/.test(item.text || "")
          || y < label.yMin - 1 || y > label.yMax + 1) return false;
        const gap = lead.side === "left" ? x - label.xMax : label.xMin - x;
        return gap >= -1.5 && gap <= 15;
      });
      if (matches.length === 1) {
        const label = matches[0];
        portLabels.push({ text: label.text, bbox: topBox(label), spanId: sourceIdentity(label), side: lead.side });
      }
    }
    const canvas = {
      xMin: Math.max(0, Math.min(box.xMin, ...leads.map(lead => lead.end[0]), ...portLabels.map(port => port.bbox.xMin)) - 2),
      yMin: Math.max(promptBottomY + .25, Math.min(box.yMin, ...portLabels.map(port => port.bbox.yMin)) - 2),
      xMax: Math.min(page.width, Math.max(box.xMax, ...leads.map(lead => lead.end[0]), ...portLabels.map(port => port.bbox.xMax)) + 2),
      yMax: Math.min(scoreBox.yMin - .25, Math.max(box.yMax, ...portLabels.map(port => port.bbox.yMax)) + 2),
      pageNumber: page.pageNumber, detection: "native_drawing_canvas",
      promptBottomY, scoreTopY: scoreBox.yMin, frameDrawingId: frame.drawingId,
      sourceDrawingIds: [frame.drawingId, ...leads.map(lead => lead.drawingId)],
      canvasPortLabels: portLabels,
    };
    // All later content below the frame's top must be either a proven native
    // terminal or geometry noise. A nearby printed figure is then never
    // replaced by a supposed blank response.
    const portIds = new Set(portLabels.map(port => port.spanId));
    if (!body.some(item => item.regionType === "content" && topBox(item).yMin >= canvas.yMin
      && !portIds.has(sourceIdentity(item)))) candidates.push(canvas);
  }
  return candidates.length === 1 ? candidates[0] : null;
}

function nativeDrawingScaffold(page, body, scoreBox) {
  const textLines = new Map();
  for (const item of body) {
    if (item.regionType !== "content") continue;
    const key = `${item.blockIndex}:${item.lineIndex}`;
    if (!textLines.has(key)) textLines.set(key, []);
    textLines.get(key).push(item);
  }
  const lines = [...textLines.values()].map(line => {
    const sorted = line.sort((a, b) => topBox(a).xMin - topBox(b).xMin);
    return {
      items: sorted, text: sorted.map(item => item.text).join(" "),
      yMin: Math.min(...sorted.map(item => topBox(item).yMin)),
      yMax: Math.max(...sorted.map(item => topBox(item).yMax)),
    };
  }).sort((a, b) => a.yMin - b.yMin);
  const prompts = [
    ["MATCHING", /\bdraw (?:one|a) line (?:from|to|between)\b/i],
    ["ENTITY_RELATIONSHIP", /\b(?:draw|complete) (?:the |an? )?entity[-‑– ]relationship\b/i],
    ["FLOWCHART", /\bdraw (?:the |an? )?(?:(?:most appropriate|program) )?flowchart\b/i],
    ["DIAGRAM_COMPLETION", /\bcomplete (?:the |this |an? )?(?:following )?diagram\b/i],
  ];
  const anchor = lines.map((line, index) => ({ line, index, mode: prompts.find(([, pattern]) => pattern.test(line.text))?.[0] }))
    .filter(row => row.mode).at(-1);
  if (!anchor) return null;
  const following = lines.slice(anchor.index + 1).filter(line => line.yMin >= anchor.line.yMax - 1);
  const drawings = (page.drawings || []).flatMap(drawing => {
    if (!drawing.drawingId || !drawing.rect || !drawing.items?.length
      || (drawing.color == null && drawing.fill == null)
      || (drawing.strokeOpacity === 0 && (!drawing.fill || drawing.fillOpacity === 0))) return [];
    const [left, top, right, bottom] = drawing.rect;
    if (left < 27 || right > page.width - 27 || top < anchor.line.yMax - 1 || bottom > scoreBox.yMin
      || right - left > page.width * .90) return [];
    const box = normalizedBox([left - .5, top - .5, right + .5, bottom + .5]);
    return box ? [{ drawing, box }] : [];
  });
  if (drawings.length < 3) return null;
  const view = {
    xMin: Math.min(...drawings.map(row => row.box.xMin)),
    yMin: Math.min(...drawings.map(row => row.box.yMin)),
    xMax: Math.max(...drawings.map(row => row.box.xMax)),
    yMax: Math.max(...drawings.map(row => row.box.yMax)),
  };
  if (view.xMax - view.xMin < 90 || view.yMax - view.yMin < 12) return null;
  // The documents sometimes print column or device labels just outside the
  // painted objects. Include paired short headings aligned with the objects.
  // A prose continuation between the command and the graphic remains above it.
  const headerLines = following.filter(line => line.yMax <= view.yMin + 1 && view.yMin - line.yMax <= 95
    && /^(?:[A-Za-z][A-Za-z0-9_]*(?:\s+[A-Za-z][A-Za-z0-9_]*){0,2})$/.test(line.text));
  const headers = headerLines.filter(line => headerLines.some(other => other !== line
    && Math.abs(line.yMin - other.yMin) <= 3 && Math.abs(topBox(line.items[0]).xMin - topBox(other.items[0]).xMin) >= 50));
  for (const line of headers) {
    view.yMin = Math.min(view.yMin, line.yMin);
    view.xMin = Math.min(view.xMin, topBox(line.items[0]).xMin);
    view.xMax = Math.max(view.xMax, topBox(line.items.at(-1)).xMax);
  }
  const xTolerance = anchor.mode === "DIAGRAM_COMPLETION" ? 35 : 9;
  const labels = following.flatMap(line => line.items).filter(item => {
    const b = topBox(item);
    return b.yMin >= view.yMin - 1 && b.yMax <= view.yMax + 34
      && b.xMin >= view.xMin - xTolerance && b.xMax <= view.xMax + xTolerance;
  });
  const labelIds = new Set(labels.map(sourceIdentity));
  if (following.some(line => line.yMin > view.yMin - 2 && line.items.some(item => !labelIds.has(sourceIdentity(item)))) &&
    anchor.mode !== "DIAGRAM_COMPLETION") return null;
  const preceding = following.filter(line => line.yMax <= view.yMin - 1);
  const promptBottomY = Math.max(anchor.line.yMax, ...preceding.map(line => line.yMax));
  const yMin = Math.max(promptBottomY + .25, view.yMin - 2);
  const yMax = Math.min(scoreBox.yMin - .25, Math.max(view.yMax, ...labels.map(item => topBox(item).yMax)) + 2);
  if (yMax - yMin < 40) return null;
  return {
    xMin: Math.max(0, Math.min(view.xMin, ...labels.map(item => topBox(item).xMin)) - 2),
    yMin,
    xMax: Math.min(page.width, Math.max(view.xMax, ...labels.map(item => topBox(item).xMax)) + 2),
    yMax,
    pageNumber: page.pageNumber, detection: "native_drawing_canvas", canvasKind: anchor.mode,
    promptBottomY, scoreTopY: scoreBox.yMin,
    canvasLabelSourceSpanIds: Array.from(labelIds), sourceDrawingIds: drawings.map(row => row.drawing.drawingId),
    canvasPortLabels: [],
  };
}

const qbeLabelNames = ["field:", "table:", "sort:", "show:", "criteria:", "or:"];
const tablesByPage = new WeakMap();

function verticalCenter(box) {
  return (box.yMin + box.yMax) / 2;
}

function layoutLabels(page) {
  return (page.items || []).filter(item => item.regionType === "content" && item.sourceGeometryVerified === true
    && /^[A-Za-z][A-Za-z0-9_]{0,18}:$/.test(item.text) && topBox(item));
}

function ruledAxes(page) {
  const horizontal = [];
  const vertical = [];
  for (const drawing of page.drawings || []) {
    if (!drawing.drawingId || !drawing.color || drawing.color.every(channel => channel > .95)
      || drawing.strokeOpacity === 0) continue;
    for (const item of drawing.items || []) {
      if (item.kind !== "line" || !item.start || !item.end) continue;
      const [x1, y1] = item.start;
      const [x2, y2] = item.end;
      if (Math.abs(y1 - y2) <= .2 && Math.abs(x1 - x2) >= 8) {
        horizontal.push({ rail: (y1 + y2) / 2, from: Math.min(x1, x2), to: Math.max(x1, x2), id: drawing.drawingId });
      } else if (Math.abs(x1 - x2) <= .2 && Math.abs(y1 - y2) >= 8) {
        vertical.push({ rail: (x1 + x2) / 2, from: Math.min(y1, y2), to: Math.max(y1, y2), id: drawing.drawingId });
      }
    }
  }
  return { horizontal, vertical };
}

function ruleRails(segments) {
  const rails = [];
  for (const segment of segments.sort((a, b) => a.rail - b.rail || a.from - b.from)) {
    const previous = rails.at(-1);
    if (previous && segment.rail - previous.position <= .4) previous.segments.push(segment);
    else rails.push({ position: segment.rail, segments: [segment] });
  }
  return rails;
}

function spanIsRuled(segments, from, to) {
  let end = from;
  for (const segment of segments.slice().sort((a, b) => a.from - b.from)) {
    // PDF authors often paint cell borders separately, leaving tiny joins.
    if (segment.from > end + .55) return false;
    end = Math.max(end, segment.to);
  }
  return end >= to - .55;
}

function blankQbeTable(page, labelItems, axes, existingTables) {
  const labels = labelItems.map(topBox);
  const right = Math.max(...labels.map(box => box.xMax));
  const centers = labels.map(verticalCenter);
  if (labels.some(box => right - box.xMax > 1.5)
    || centers.slice(1).some((y, index) => y - centers[index] < 12 || y - centers[index] > 46)) return null;

  const horizontal = ruleRails(axes.horizontal.filter(segment => segment.from >= right
    && segment.rail >= centers[0] - 40 && segment.rail <= centers.at(-1) + 40)).flatMap(rail => {
    const left = Math.min(...rail.segments.map(segment => segment.from));
    const rightEdge = Math.max(...rail.segments.map(segment => segment.to));
    return left - right >= 1.5 && left - right <= 18 && rightEdge - left >= 65
      && spanIsRuled(rail.segments, left, rightEdge) ? [{ ...rail, left, rightEdge }] : [];
  });
  const lattices = [];
  for (const first of horizontal.filter(rail => rail.position < centers[0])) {
    const matching = horizontal.filter(rail => rail.position >= first.position
      && Math.abs(rail.left - first.left) <= .55 && Math.abs(rail.rightEdge - first.rightEdge) <= .55);
    const afterLastLabel = matching.findIndex(rail => rail.position > centers.at(-1));
    if (afterLastLabel !== centers.length) continue;
    const rows = matching.slice(0, afterLastLabel + 1);
    if (centers.every((y, index) => Math.abs(y - (rows[index].position + rows[index + 1].position) / 2) <= 4)) {
      lattices.push(rows);
    }
  }
  if (lattices.length !== 1) return null;
  const [rowRails] = lattices;
  const { left, rightEdge } = rowRails[0];
  const top = rowRails[0].position;
  const bottom = rowRails.at(-1).position;
  const columns = ruleRails(axes.vertical.filter(segment => segment.rail >= left - .55
    && segment.rail <= rightEdge + .55 && segment.from >= top - .55 && segment.to <= bottom + .55));
  if (columns.length < 2 || Math.abs(columns[0].position - left) > .55 || Math.abs(columns.at(-1).position - rightEdge) > .55
    || columns.some(rail => !spanIsRuled(rail.segments, top, bottom))
    || columns.slice(1).some((rail, index) => rail.position - columns[index].position < 12)) return null;

  const bounds = [columns[0].position, top, columns.at(-1).position, bottom];
  const bbox = normalizedBox(bounds);
  if (existingTables.some(table => {
    const existing = normalizedBox(table.bbox);
    return existing && overlapArea(existing, bbox) > 0;
  }) || (page.items || []).some(item => item.regionType === "content" && containsCenter(bbox, topBox(item)))) return null;
  const cells = rowRails.slice(1).flatMap((row, rowIndex) => columns.slice(1).map((column, columnIndex) => ({
    rowIndex, columnIndex, rowSpan: 1, colSpan: 1,
    bbox: [columns[columnIndex].position, rowRails[rowIndex].position, column.position, row.position],
  })));
  return {
    regionId: `${page.pageNumber}:grid:blank:${Math.round(top)}`,
    bbox: bounds, rowCount: rowRails.length - 1, columnCount: columns.length - 1, cells,
    qbeLabelSourceSpanIds: labelItems.map(sourceIdentity),
    drawingIds: [...new Set([...rowRails, ...columns].flatMap(rail => rail.segments.map(segment => segment.id)))],
  };
}

function sourceTables(page) {
  if (tablesByPage.has(page)) return tablesByPage.get(page);
  const native = [...(page.nativeTables || [])];
  // Word-based table extraction can omit a table whose cells are all empty.
  // Only recover a blank QBE grid when both the label rail and the full ruled
  // topology are present. The result keeps the original drawing identities.
  const labels = layoutLabels(page).filter(item => qbeLabelNames.includes(item.text.toLowerCase()))
    .sort((a, b) => verticalCenter(topBox(a)) - verticalCenter(topBox(b)));
  if (labels.length >= qbeLabelNames.length) {
    const axes = ruledAxes(page);
    for (let index = 0; index + qbeLabelNames.length <= labels.length; index += 1) {
      const group = labels.slice(index, index + qbeLabelNames.length);
      if (!group.every((item, ordinal) => item.text.toLowerCase() === qbeLabelNames[ordinal])) continue;
      const table = blankQbeTable(page, group, axes, native);
      if (table) native.push(table);
    }
  }
  tablesByPage.set(page, native);
  return native;
}

function nativeQbeResponseBounds(items, geometry) {
  if (!items.some(item => item.regionType === "content" && /^criteria:$/i.test(item.text))) return [];
  const sourceIds = new Set(items.map(sourceIdentity));
  return (geometry?.pages || []).flatMap(page => {
    const body = items.filter(item => item.pageNumber === page.pageNumber && topBox(item));
    if (!body.length) return [];
    const scores = body.filter(item => isSourceMarkAllocation(item, page.items, page.width));
    return sourceTables(page).flatMap(table => {
      if (!table.qbeLabelSourceSpanIds?.every(id => sourceIds.has(id))) return [];
      const bbox = normalizedBox(table.bbox);
      if (!scores.some(item => {
        const box = topBox(item);
        return box.yMax >= bbox.yMax && box.yMax - bbox.yMax <= 80;
      })) return [];
      const prompt = body.filter(item => item.regionType === "content"
        && topBox(item).yMax <= bbox.yMin && topBox(item).yMax >= bbox.yMin - 200)
        .sort((a, b) => topBox(a).yMin - topBox(b).yMin || topBox(a).xMin - topBox(b).xMin)
        .map(item => item.text).join(" ");
      const mentionsQbe = /\bquery[- ‑–]by[- ‑–]example\b/i.test(prompt);
      const requestsEntry = /\b(?:complete|fill(?: in)?|write|rewrite|enter|construct)\b[^.!?]*\b(?:grid|column|query[- ‑–]by[- ‑–]example)\b/i.test(prompt);
      return mentionsQbe && requestsEntry ? [{
        ...bbox, pageNumber: page.pageNumber, detection: "native_answer_grid",
        nativeRegionId: table.regionId, sourceDrawingIds: table.drawingIds,
        labelSourceSpanIds: table.qbeLabelSourceSpanIds,
      }] : [];
    });
  });
}

function nativeResponseBounds(items, geometry, type) {
  const pages = (geometry?.pages || []).filter(page => items.some(item => item.pageNumber === page.pageNumber));
  for (const page of pages.slice().reverse()) {
    const pageItems = items.filter(item => item.pageNumber === page.pageNumber && topBox(item));
    const score = pageItems.filter(item => isSourceMarkAllocation(item, page.items, page.width)).at(-1);
    if (!score) continue;
    const scoreBox = topBox(score);
    const body = pageItems.filter(item => item !== score && topBox(item).yMax < scoreBox.yMin + 6);
    if (!body.length) continue;
    const bodyBoxes = body.map(topBox);
    const start = Math.min(...bodyBoxes.map(box => box.yMin));
    const bottom = Math.max(...bodyBoxes.map(box => box.yMax));
    if (areaTypesForGrids.has(type)) {
      const ranked = sourceTables(page).filter(table => {
        const box = normalizedBox(table.bbox);
        if (!box || box.yMin < start + 5 || box.yMax > scoreBox.yMax + 5) return false;
        const blankCount = table.cells.filter(cell => {
          const cellBox = normalizedBox(cell.bbox);
          return cellBox && !cell.crossed && !(page.items || []).some(candidate => containsCenter(cellBox, topBox(candidate))
            && candidate.regionType === "content");
        }).length;
        return blankCount > 0;
      }).sort((a, b) => b.bbox[3] - a.bbox[3]);
      const selected = ranked[0];
      if (!selected || scoreBox.yMax - selected.bbox[3] > 80) continue;
      return {
        ...normalizedBox(selected.bbox),
        pageNumber: page.pageNumber, detection: "native_answer_grid",
        nativeRegionId: selected.regionId, sourceDrawingIds: selected.drawingIds,
      };
    }
    if (type === "visual_response_area") {
      const canvas = nativeDrawingCanvas(page, body, scoreBox);
      if (canvas) return canvas;
      const scaffold = nativeDrawingScaffold(page, body, scoreBox);
      if (scaffold) return scaffold;
    }
    // Take only the visibly empty corridor below the final prompt item and
    // above the printed right-rail score. Earlier-leaf or reference material
    // cannot be part of this interval, even on the same page.
    if (type === "visual_response_area" && scoreBox.yMin - bottom >= 22) {
      const xMin = Math.min(...bodyBoxes.map(box => box.xMin));
      return {
        xMin, yMin: bottom + 3, xMax: Math.min(page.width - 24, Math.max(scoreBox.xMax, ...bodyBoxes.map(box => box.xMax))),
        yMax: scoreBox.yMin - 3, pageNumber: page.pageNumber, detection: "native_prompt_to_score_gap",
        promptBottomY: bottom, scoreTopY: scoreBox.yMin,
      };
    }
  }
  return null;
}

function sourceIdentity(item) {
  return [item.pageNumber, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":");
}

function sortedCellRows(items) {
  const lines = new Map();
  for (const item of items) {
    const key = `${item.blockIndex}:${item.lineIndex}`;
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push(item);
  }
  const physical = [...lines.values()].map(items => ({
    items,
    midY: items.reduce((sum, item) => sum + (topBox(item).yMin + topBox(item).yMax) / 2, 0) / items.length,
  })).sort((a, b) => a.midY - b.midY);
  const rows = [];
  for (const row of physical) {
    const previous = rows.at(-1);
    if (previous && row.midY - previous.midY <= 4) previous.items.push(...row.items);
    else rows.push(row);
  }
  return rows.map(row => row.items.sort((a, b) => topBox(a).xMin - topBox(b).xMin));
}

function cellLineBox(row) {
  if (!row.length) return null;
  const boxes = row.map(topBox);
  return {
    xMin: Math.min(...boxes.map(box => box.xMin)), yMin: Math.min(...boxes.map(box => box.yMin)),
    xMax: Math.max(...boxes.map(box => box.xMax)), yMax: Math.max(...boxes.map(box => box.yMax)),
  };
}

function cellSeparator(previous, next) {
  const earlier = cellLineBox(previous);
  const later = cellLineBox(next);
  const baseline = (row, fallback) => row.find(item => Number.isFinite(item.baselineY))?.baselineY ?? fallback;
  const gap = later.yMin - earlier.yMax;
  const pitch = baseline(next, later.yMin) - baseline(previous, earlier.yMin);
  if (gap >= 8 || pitch >= 22) return "\n\n";
  const declaration = row => /^\s*[A-Za-z_]\w*\s*:\s*(?:ARRAY|INTEGER|STRING|REAL|BOOLEAN|CHAR|DATE|RECORD)\b/i
    .test(row.map(item => item.text).join(" "));
  if (declaration(previous) || declaration(next)
    || previous.every(item => item.monospace) && next.every(item => item.monospace)) return "\n";
  const prose = row => row.some(item => /\p{L}{2}/u.test(item.text) && !item.monospace);
  return gap <= 4 && prose(previous) && prose(next)
    && !/[.!?:;]$/.test(previous.at(-1).text) && !/^[•●▪]/.test(next[0].text) ? " " : "\n";
}

function cellAlignment(items, frame) {
  const rows = sortedCellRows(items);
  if (!rows.length) return {};
  const centered = rows.every(row => {
    const bounds = cellLineBox(row);
    const left = bounds.xMin - frame.xMin;
    const right = frame.xMax - bounds.xMax;
    // A line reaching both ordinary padding rails is flush-left evidence,
    // even when the remaining space is symmetric.
    const fillsBodyRail = left <= 6.5 && right <= 7.5
      && bounds.xMax - bounds.xMin >= (frame.xMax - frame.xMin) * .82;
    return left >= 3 && right >= 3 && Math.abs(left - right) <= 4 && !fillsBodyRail;
  });
  const content = cellLineBox(items);
  return {
    ...(centered && { textAlign: "center" }),
    ...(Math.abs((content.yMin - frame.yMin) - (frame.yMax - content.yMax)) <= 5 && { verticalAlign: "middle" }),
  };
}

function indexedArrayExtension(table, box, page) {
  if (table.rowCount < 3 || table.columnCount < 2 || table.columnCount > 5) return null;
  const printed = page.items.filter(item => item.regionType === "content" && item.sourceGeometryVerified === true && topBox(item));
  const centerX = bbox => (bbox.xMin + bbox.xMax) / 2;
  const centerY = bbox => (bbox.yMin + bbox.yMax) / 2;
  const headers = printed.filter(item => /^index$/i.test(item.text) && topBox(item).xMax <= box.xMin
    && box.xMin - topBox(item).xMax < 22 && Math.abs(topBox(item).yMax - box.yMin) <= 6);
  if (headers.length !== 1) return null;
  const indexHeader = headers[0];
  const headBox = topBox(indexHeader);
  const first = table.cells.filter(cell => cell.rowIndex === 0 && cell.rowSpan === 1 && cell.colSpan === 1)
    .sort((a, b) => a.columnIndex - b.columnIndex).map(cell => normalizedBox(cell.bbox));
  if (first.length !== table.columnCount || first.some(cell => !cell)) return null;
  const alignedHeaders = first.map(cell => printed.filter(item => /^[A-Za-z_]\w*$/.test(item.text)
    && Math.abs(centerX(topBox(item)) - centerX(cell)) <= 4
    && Math.abs(centerY(topBox(item)) - centerY(headBox)) <= 4));
  if (alignedHeaders.some(row => row.length !== 1) || new Set(alignedHeaders.flat().map(sourceIdentity)).size !== first.length) return null;
  const indexRows = [];
  for (let index = 0; index < table.rowCount; index += 1) {
    const band = normalizedBox(table.cells.find(cell => cell.rowIndex === index && cell.columnIndex === 0)?.bbox);
    if (!band) return null;
    const items = printed.filter(item => /^\d+$/.test(item.text) && topBox(item).xMax < box.xMin
      && Math.abs(centerX(topBox(item)) - centerX(headBox)) <= 5
      && centerY(topBox(item)) >= band.yMin && centerY(topBox(item)) < band.yMax);
    if (items.length !== 1) return null;
    indexRows.push({ item: items[0], band });
  }
  const start = Number(indexRows[0].item.text);
  if (![0, 1].includes(start) || indexRows.some(({ item }, index) => Number(item.text) !== start + index)) return null;
  const left = headBox.xMin - 5;
  const top = Math.min(headBox.yMin, ...alignedHeaders.flat().map(item => topBox(item).yMin));
  const labelCell = (item, rowIndex, columnIndex, bbox) => ({
    rowIndex, columnIndex, rowSpan: 1, colSpan: 1, bbox, ...cellDisplay([item]), sourceSpanIds: [sourceIdentity(item)],
    textAlign: "center", verticalAlign: "middle", editable: false, borderless: true,
  });
  const header = (item, column, xMin, xMax) => labelCell(item, 0, column, { xMin, xMax, yMin: top, yMax: box.yMin });
  return {
    bbox: { ...box, xMin: left, yMin: top },
    header: { rowIndex: 0, isHeader: true, cells: [
      header(indexHeader, 0, left, box.xMin),
      ...alignedHeaders.map(([item], index) => header(item, index + 1, first[index].xMin, first[index].xMax)),
    ] },
    rows: indexRows.map(({ item, band }, index) => labelCell(item, index + 1, 0, { ...band, xMin: left, xMax: box.xMin })),
    sourceSpanIds: [indexHeader, ...alignedHeaders.flat(), ...indexRows.map(row => row.item)].map(sourceIdentity),
  };
}

function borderlessRowLabelExtension(table, box, page) {
  if (table.rowCount < 3 || !table.drawingIds?.length) return null;
  const labels = layoutLabels(page).filter(item => {
    const gap = box.xMin - topBox(item).xMax;
    return gap >= 1.5 && gap <= 18;
  });
  const rows = [];
  for (let rowIndex = 0; rowIndex < table.rowCount; rowIndex += 1) {
    const band = normalizedBox(table.cells.find(cell =>
      cell.rowIndex === rowIndex && cell.columnIndex === 0 && cell.rowSpan === 1)?.bbox);
    if (!band) return null;
    const aligned = labels.filter(item => Math.abs(verticalCenter(topBox(item)) - verticalCenter(band)) <= 4);
    if (aligned.length !== 1) return null;
    rows.push({ item: aligned[0], band });
  }
  const labelBoxes = rows.map(row => topBox(row.item));
  const right = Math.max(...labelBoxes.map(bounds => bounds.xMax));
  if (labelBoxes.some(bounds => right - bounds.xMax > 1.5)
    || new Set(rows.map(row => row.item.text.toLowerCase())).size !== rows.length) return null;
  const left = Math.min(...labelBoxes.map(bounds => bounds.xMin));
  const entries = rows.map(({ item, band }, rowIndex) => ({
    rowIndex, columnIndex: 0, rowSpan: 1, colSpan: 1,
    bbox: { ...band, xMin: left, xMax: box.xMin }, ...cellDisplay([item]), sourceSpanIds: [sourceIdentity(item)],
    textAlign: "right", verticalAlign: "middle", editable: false, borderless: true, rowHeader: true,
  }));
  return { bbox: { ...box, xMin: left }, rows: entries, sourceSpanIds: entries.flatMap(cell => cell.sourceSpanIds) };
}

function qbeCheckboxes(table, rowLabels, page) {
  if (!rowLabels || rowLabels.rows.length !== qbeLabelNames.length
    || !rowLabels.rows.every((cell, index) => cell.text.toLowerCase() === qbeLabelNames[index])) return new Map();
  const rowIndex = qbeLabelNames.indexOf("show:");
  const cells = table.cells.filter(cell => cell.rowIndex === rowIndex);
  const boxes = new Map();
  if (cells.length !== table.columnCount) return boxes;
  for (const cell of cells) {
    const frame = normalizedBox(cell.bbox);
    if (!frame) return new Map();
    const matches = (page.drawings || []).filter(drawing => {
      if (!drawing.drawingId || !drawing.color || drawing.color.every(channel => channel > .95)
        || drawing.fill || drawing.strokeOpacity === 0
        || drawing.items?.length !== 1 || drawing.items[0].kind !== "rect") return false;
      const box = normalizedBox(drawing.rect);
      if (!box || box.xMin <= frame.xMin || box.xMax >= frame.xMax
        || box.yMin <= frame.yMin || box.yMax >= frame.yMax) return false;
      const width = box.xMax - box.xMin;
      const height = box.yMax - box.yMin;
      return width >= 8 && width <= 20 && Math.abs(width - height) <= 1
        && Math.abs((box.xMin + box.xMax - frame.xMin - frame.xMax) / 2) <= 3
        && Math.abs(verticalCenter(box) - verticalCenter(frame)) <= 3;
    });
    if (matches.length !== 1) return new Map();
    boxes.set(cell, matches[0].drawingId);
  }
  return boxes;
}

function cellDisplay(items) {
  const runs = [];
  const rows = sortedCellRows(items);
  for (const [lineNumber, row] of rows.entries()) {
    if (lineNumber) runs.push({ text: cellSeparator(rows[lineNumber - 1], row) });
    for (const [index, item] of row.entries()) {
      const prefix = index > 0 && !row[index - 1].text.endsWith("(") && !/^[),.;]/.test(item.text) ? " " : "";
      runs.push({
        text: prefix + item.text,
        ...(item.bold && { bold: true }),
        ...(item.italic && { italic: true }),
        ...(item.monospace && { code: true }),
      });
    }
  }
  return {
    text: runs.map(run => run.text).join(""),
    ...(runs.some(run => run.bold || run.italic || run.code) && { runs }),
  };
}

function labelledGridFields(table, page, leaf) {
  if (!leaf) return [];
  const grid = normalizedBox(table.bbox);
  const leafScope = new Set((leaf.questionLayoutBlocks || []).flatMap(block => block.sourceTrace || [])
    .map(trace => [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex].join(":")));
  return (page.drawings || []).flatMap(drawing => {
    const box = normalizedBox(drawing.rect);
    const items = drawing.items || [];
    if (!box || drawing.fill || items.length !== 1 || items[0].kind !== "rect"
      || box.yMax > grid.yMin - 2 || grid.yMin - box.yMax > 42 || box.xMin < grid.xMin || box.xMax > grid.xMax
      || box.xMax - box.xMin < 12 || box.xMax - box.xMin > 145 || box.yMax - box.yMin < 12 || box.yMax - box.yMin > 45
      || page.items.some(item => item.regionType === "content" && containsCenter(box, topBox(item)))) return [];
    const labelItems = page.items.filter(item => {
      const label = topBox(item);
      return label && item.regionType === "content" && leafScope.has(sourceIdentity(item))
        && label.xMax <= box.xMin && box.xMin - label.xMax <= 65
        && (label.yMin + label.yMax) / 2 >= box.yMin && (label.yMin + label.yMax) / 2 < box.yMax;
    });
    if (!labelItems.length) return [];
    return [{
      label: cellDisplay(labelItems).text, bbox: box, sourceDrawingIds: [drawing.drawingId],
      sourceSpanIds: labelItems.map(sourceIdentity),
    }];
  });
}

function gridProjection(table, page, ownerQuestionId, area, sourcePdfSha256, leaf) {
  const bbox = normalizedBox(table.bbox);
  const sideLabels = borderlessRowLabelExtension(table, bbox, page);
  const checkboxes = qbeCheckboxes(table, sideLabels, page);
  const tableItems = (page.items || []).filter(item => containsCenter(bbox, topBox(item))
    && ["content", "answer_line", "answer_line_label", "response_area_label"].includes(item.regionType));
  const rows = Array.from({ length: table.rowCount }, (_, rowIndex) => ({ rowIndex, cells: [] }));
  for (const cell of table.cells) {
    const cellBox = normalizedBox(cell.bbox);
    if (!cellBox || !rows[cell.rowIndex]) continue;
    const items = tableItems.filter(item => containsCenter(cellBox, topBox(item)));
    const printed = items.filter(item => item.regionType !== "answer_line");
    const inlineLines = items.filter(item => item.regionType === "answer_line").map(item => ({
      sourceSpanId: sourceIdentity(item), bbox: topBox(item),
    }));
    const fill = cell.fill || null;
    const masked = fill !== null && fill.every(value => value < .94);
    rows[cell.rowIndex].cells.push({
      rowIndex: cell.rowIndex, columnIndex: cell.columnIndex, rowSpan: cell.rowSpan, colSpan: cell.colSpan,
      bbox: cellBox, ...cellDisplay(printed), ...cellAlignment(printed, cellBox), sourceSpanIds: items.map(sourceIdentity),
      ...(fill ? { fill } : {}),
      ...(cell.crossed ? { crossed: true } : {}),
      ...(inlineLines.length ? { answerLines: inlineLines } : {}),
      ...(checkboxes.has(cell) && { controlType: "checkbox", controlSourceDrawingId: checkboxes.get(cell) }),
      editable: !cell.crossed && !masked && (
        inlineLines.length > 0 || Boolean(area && !printed.length && (cell.rowIndex > 0 || sideLabels))
      ),
    });
  }
  for (const row of rows) row.cells.sort((a, b) => a.columnIndex - b.columnIndex);
  const extension = sideLabels || indexedArrayExtension(table, bbox, page);
  if (extension) {
    const rowOffset = Number(Boolean(extension.header));
    for (const row of rows) {
      const label = extension.rows[row.rowIndex];
      row.rowIndex += rowOffset;
      row.isHeader = false;
      for (const cell of row.cells) {
        cell.rowIndex += rowOffset;
        cell.columnIndex += 1;
      }
      row.cells.unshift(label);
    }
    if (extension.header) rows.unshift(extension.header);
  }
  const sourceBbox = extension?.bbox || bbox;
  return {
    nodeId: `${ownerQuestionId}::GRID::${table.regionId}`, nodeType: "TABLE",
    projectionRole: "SOURCE_GRID", ownerQuestionId, sourceOwning: false,
    sourcePageNumbers: [page.pageNumber], sourcePdfSha256,
    sourceSpanIds: [...tableItems.map(sourceIdentity), ...(extension?.sourceSpanIds || [])],
    sourceDrawingIds: [...new Set([...table.drawingIds, ...checkboxes.values()])],
    sourceBbox, geometry: { bbox: sourceBbox, origin: "TOP_LEFT", coordinateSpace: "PDF_POINTS" },
    ...(extension && { nativeGridBbox: bbox }),
    rowCount: rows.length, columnCount: table.columnCount + Number(Boolean(extension)), sourcePageWidth: page.width, rows,
    ...(area ? { responseAreaId: area.id, supplementalFields: labelledGridFields(table, page, leaf) } : {}),
  };
}

function syntaxDiagramPlate(question, page, vectorRegions, bounds) {
  if (vectorRegions.length < 2 || !/\bsyntax diagrams?\b/i.test(question.parentContext?.text || question.text || "")) return null;
  const firstPartY = Math.min(bounds.yMax, ...(question.leafQuestions || [])
    .flatMap(leaf => [leaf.hierarchyLabels?.part?.sourceSpanIds?.[0]])
    .map(id => page.items.find(item => sourceIdentity(item) === id))
    .filter(Boolean).map(item => topBox(item).yMin));
  const boundBoxes = vectorRegions.map(region => normalizedBox(region.bbox)).filter(
    box => box && box.yMin >= bounds.yMin && box.yMax <= firstPartY
  );
  if (boundBoxes.length < 2) return null;
  const native = (page.drawings || []).flatMap(drawing => {
    const bbox = drawing.rect;
    if (!Array.isArray(bbox) || bbox.length !== 4) return [];
    const box = normalizedBox([bbox[0] - .5, bbox[1] - .5, bbox[2] + .5, bbox[3] + .5]);
    if (!box || box.xMin < 24 || box.xMax > page.width - 24 || box.yMin < bounds.yMin + 20 || box.yMax > firstPartY
      || box.xMax - box.xMin > page.width * .85 || !drawing.items?.length) return [];
    return [{ id: drawing.drawingId, box }];
  });
  if (!native.length) return null;
  const xMin = Math.min(...native.map(row => row.box.xMin));
  const yMin = Math.min(...native.map(row => row.box.yMin));
  const xMax = Math.max(...native.map(row => row.box.xMax));
  const yMax = Math.max(...native.map(row => row.box.yMax));
  const labelBand = { xMin: xMin - 5, yMin: Math.max(yMin - 10, bounds.yMin), xMax: xMax + 5, yMax: Math.min(yMax + 10, firstPartY) };
  const nearby = page.items.filter(item => item.regionType === "content" && containsCenter(labelBand, topBox(item))
    && topBox(item).yMax <= firstPartY).map(topBox);
  return {
    bbox: [Math.min(xMin, ...nearby.map(row => row.xMin)), Math.min(yMin, ...nearby.map(row => row.yMin)),
      Math.max(xMax, ...nearby.map(row => row.xMax)), Math.max(yMax, ...nearby.map(row => row.yMax))],
    drawingIds: native.map(row => row.id), syntaxPlate: true,
  };
}

function scopedDiagramLines(page, bounds) {
  const byLine = new Map();
  for (const item of page.items) {
    const box = topBox(item);
    if (!box || item.regionType !== "content" || box.yMin < bounds.yMin || box.yMax > bounds.yMax) continue;
    const key = `${item.blockIndex}:${item.lineIndex}`;
    if (!byLine.has(key)) byLine.set(key, []);
    byLine.get(key).push(item);
  }
  return [...byLine.values()].map(items => {
    const row = items.sort((a, b) => topBox(a).xMin - topBox(b).xMin);
    return {
      text: row.map(item => item.text).join(" "),
      yMin: Math.min(...row.map(item => topBox(item).yMin)),
      yMax: Math.max(...row.map(item => topBox(item).yMax)),
    };
  }).sort((a, b) => a.yMin - b.yMin);
}

function printedFlowchart(page, region, lines) {
  const box = normalizedBox(region.bbox);
  if (!box || !region.drawingIds?.length) return null;
  const introduced = lines.some(line => /\b(?:algorithm|flowchart)\b/i.test(line.text)
    && line.yMax <= box.yMin + 1 && box.yMin - line.yMax < 105);
  if (!introduced) return null;
  const labels = page.items.filter(item => /^(?:START|END|STOP)$/.test(item.text)
    && item.regionType === "content" && containsCenter(box, topBox(item)));
  const drawingIds = new Set(region.drawingIds);
  const drawings = (page.drawings || []).filter(drawing => drawingIds.has(drawing.drawingId));
  const terminalShapes = drawings.filter(drawing => drawing.items?.filter(item => item.kind === "curve").length >= 2)
    .map(drawing => normalizedBox(drawing.rect)).filter(Boolean);
  const insideTerminal = item => terminalShapes.some(shape => containsCenter(shape, topBox(item)));
  if (!labels.some(item => item.text === "START" && insideTerminal(item))
    || !labels.some(item => item.text !== "START" && insideTerminal(item))
    || drawings.filter(drawing => drawing.items?.some(item => item.kind === "line")).length < 8) return null;
  return { ...region, diagramKind: "FLOWCHART" };
}

function linkedIllustration(page, regions, lines, bounds) {
  const introduction = lines.find(line => /\bdiagram (?:below|following) (?:illustrates?|shows?|represents?)\b/i.test(line.text));
  if (!introduction) return null;
  const instruction = lines.find(line => line.yMin > introduction.yMax && /^(?:\([a-z]+\)\s*)?(?:write|explain|describe|complete|draw|state|give|identify|use)\b/i.test(line.text));
  if (!instruction) return null;
  const drawing = (page.drawings || []).flatMap(item => {
    const raw = item.rect;
    if (!raw || !item.drawingId || !item.items?.length || item.strokeOpacity === 0
      || raw[0] < 26 || raw[2] > page.width - 26 || raw[1] < introduction.yMax
      || raw[3] > instruction.yMin || raw[2] - raw[0] > page.width * .85) return [];
    const box = normalizedBox([raw[0] - .5, raw[1] - .5, raw[2] + .5, raw[3] + .5]);
    return box ? [{ item, box }] : [];
  });
  const hasConnector = drawing.some(row => row.item.items.some(segment => segment.kind === "line"
    && segment.start && segment.end && Math.abs(segment.start[0] - segment.end[0]) > 30
    && Math.abs(segment.start[1] - segment.end[1]) > 8));
  const nearbyVectors = regions.some(region => region.bbox[1] >= introduction.yMax && region.bbox[3] <= instruction.yMin);
  if (!hasConnector || !nearbyVectors || drawing.length < 10) return null;
  const vectorBoxes = drawing.map(row => row.box);
  const labels = page.items.map(topBox).filter(box => box && box.yMin >= introduction.yMax
    && box.yMax <= instruction.yMin);
  const relevant = [...vectorBoxes, ...labels];
  const rect = [
    Math.max(bounds.xMin, Math.min(...relevant.map(box => box.xMin)) - 1),
    Math.max(bounds.yMin, introduction.yMax + .25, Math.min(...relevant.map(box => box.yMin)) - 1),
    Math.min(bounds.xMax, Math.max(...relevant.map(box => box.xMax)) + 1),
    Math.min(bounds.yMax, instruction.yMin - .25, Math.max(...relevant.map(box => box.yMax)) + 1),
  ];
  return normalizedBox(rect)
    ? { bbox: rect, drawingIds: drawing.map(row => row.item.drawingId), diagramKind: "LINKED_ILLUSTRATION" }
    : null;
}

function binaryArithmeticPresentation(leaf, page, sourcePdfSha256) {
  const prompt = leaf.questionText || leaf.text || "";
  if (!/\bbinary (?:addition|subtraction)\b/i.test(prompt) || !/\bworking\b/i.test(prompt)) return null;
  const scopedIds = new Set((leaf.questionLayoutBlocks || []).flatMap(block => block.sourceTrace || [])
    .map(trace => [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex].join(":")));
  const items = page.items.filter(item => scopedIds.has(sourceIdentity(item)) && item.regionType === "content" && topBox(item));
  const rows = [];
  for (const item of items.slice().sort((a, b) => topBox(a).yMin - topBox(b).yMin || topBox(a).xMin - topBox(b).xMin)) {
    const box = topBox(item);
    const prior = rows.at(-1);
    if (prior && Math.abs(box.yMin - prior.yMin) <= 4) prior.items.push(item);
    else rows.push({ yMin: box.yMin, items: [item] });
  }
  const operands = rows.flatMap(row => {
    const bits = row.items.filter(item => /^[01]+$/.test(item.text)).sort((a, b) => topBox(a).xMin - topBox(b).xMin);
    const signs = row.items.filter(item => /^[+−–-]$/.test(item.text));
    const value = bits.map(item => item.text).join("");
    if (value.length < 4 || bits.length + signs.length !== row.items.length || signs.length > 1) return [];
    return [{ bits, value, sign: signs[0], yMin: row.yMin,
      xMin: topBox(bits[0]).xMin, xMax: topBox(bits.at(-1)).xMax,
      yMax: Math.max(...bits.map(item => topBox(item).yMax)) }];
  });
  for (const [index, upper] of operands.entries()) {
    const lower = operands[index + 1];
    if (!lower || upper.sign || !lower.sign || topBox(lower.sign).xMax > lower.xMin || lower.yMin - upper.yMin > 50
      || Math.abs(lower.xMax - upper.xMax) > 7) continue;
    const rule = page.drawings.find(drawing => {
      const box = drawing.rect;
      return Array.isArray(box) && box[3] - box[1] <= 3 && box[1] >= lower.yMax - 6 && box[1] <= lower.yMax + 16
        && box[0] <= lower.xMin + 5 && box[2] >= lower.xMax - 5;
    });
    const scopeY = Math.max(...items.map(item => topBox(item).yMax));
    const score = page.items.find(item => isSourceMarkAllocation(item, page.items, page.width) && topBox(item)
      && topBox(item).yMin > lower.yMax + 16 && topBox(item).yMin < scopeY + 100);
    if (!rule || !score || topBox(score).yMin < rule.rect[3] + 15) continue;
    const sourceBbox = { xMin: topBox(lower.sign).xMin, yMin: upper.yMin, xMax: lower.xMax, yMax: topBox(score).yMin - 4 };
    return {
      nodeId: `${leaf.id}::ARITHMETIC_WORKING::${page.pageNumber}`, nodeType: "SEMANTIC_BLOCK",
      projectionRole: "NATIVE_VERTICAL_ARITHMETIC", semanticBlockType: "BINARY_ARITHMETIC",
      ownerQuestionId: leaf.id, sourceOwning: false, sourcePageNumbers: [page.pageNumber], sourcePdfSha256,
      operandA: upper.value, operandB: lower.value, operator: lower.sign.text, sourceBbox,
      sourceSpanIds: [...upper.bits, lower.sign, ...lower.bits].map(sourceIdentity),
      sourceDrawingIds: [rule.drawingId], scoreSourceSpanId: sourceIdentity(score),
      responseBbox: { ...sourceBbox, xMin: rule.rect[0], yMin: rule.rect[3] + 4, xMax: rule.rect[2] },
    };
  }
  return null;
}

function questionPresentationRegions(question, following, geometry, sourcePdfSha256) {
  const regions = [];
  const leaves = question.leafQuestions || [];
  const printedDiagramPrompt = /\b(?:flowchart|syntax diagrams?|logic circuit|logic gate diagram|state transition diagram|diagram shows|figure shows)\b/i;
  const diagramContext = printedDiagramPrompt.test(question.text || "");
  const gateContext = /\blogic gates?\b/i.test(question.text || "");
  for (const page of geometry.pages) {
    const preReleasePage = question.preReleaseContext?.sourcePages?.includes(page.pageNumber);
    if (!preReleasePage && (page.pageNumber < question.pageStart || page.pageNumber > question.pageEnd)) continue;
    const marker = page.items.find(item => sourceIdentity(item) === question.marker.sourceSpanId);
    const next = following && page.items.find(item => sourceIdentity(item) === following.marker.sourceSpanId);
    const bounds = {
      xMin: 0, xMax: page.width,
      yMin: marker ? topBox(marker).yMin - 2 : 18,
      yMax: next ? topBox(next).yMin - 2 : page.height - 22,
    };
    const contained = box => box && box.xMin >= bounds.xMin && box.xMax <= bounds.xMax
      && box.yMin >= bounds.yMin && box.yMax <= bounds.yMax;
    const observedVectors = page.nativeVectorRegions || [];
    const lines = observedVectors.length ? scopedDiagramLines(page, bounds) : [];
    const flowcharts = observedVectors.map(region => printedFlowchart(page, region, lines)).filter(Boolean);
    const illustration = linkedIllustration(page, observedVectors, lines, bounds);
    const verifiedDiagrams = [...flowcharts, ...(illustration ? [illustration] : [])];
    const vector = observedVectors.filter(region => !flowcharts.some(flowchart => flowchart.bbox === region.bbox)
      && (region.compactCircuit ? gateContext : diagramContext));
    const plate = syntaxDiagramPlate(question, page, vector, bounds);
    const plateBox = normalizedBox(plate?.bbox);
    const diagramBoxes = [plateBox, ...verifiedDiagrams.map(region => normalizedBox(region.bbox))].filter(Boolean);
    const grids = sourceTables(page).filter(table => {
      const box = normalizedBox(table.bbox);
      return contained(box) && !diagramBoxes.some(diagram => overlapArea(diagram, box) >= (box.xMax - box.xMin) * (box.yMax - box.yMin) * .98);
    });
    for (const table of grids) {
      const matching = leaves.flatMap(leaf => (leaf.responseAreas || []).filter(
        area => area.pageNumber === page.pageNumber && area.source?.nativeRegionId === table.regionId
      ).map(area => ({ area, id: leaf.id, leaf })));
      // Drawing bounds can be referenced by both a question and a leaf. The
      // presentation derives one record, without asserting a new IR owner.
      const owner = matching.length === 1 ? matching[0] : null;
      const layout = gridProjection(table, page, owner?.id || question.id, owner?.area, sourcePdfSha256, owner?.leaf);
      if (layout.sourceSpanIds.length || owner) regions.push(layout);
    }

    const canvasBoxes = [];
    for (const leaf of leaves) {
      const binary = binaryArithmeticPresentation(leaf, page, sourcePdfSha256);
      if (binary) regions.push(binary);
      for (const area of leaf.responseAreas || []) {
        if (area.pageNumber !== page.pageNumber || area.source?.detection !== "native_drawing_canvas") continue;
        canvasBoxes.push(area.bbox);
        regions.push({
          nodeId: `${leaf.id}::DRAWING_CANVAS::${area.id}`, nodeType: "VISUAL_SEMANTIC_REGION",
          projectionRole: "NATIVE_DRAWING_CANVAS", semanticKind: "DRAWING_CANVAS",
          ownerQuestionId: leaf.id, sourceOwning: false, sourcePageNumbers: [page.pageNumber],
          sourcePageNumber: page.pageNumber, pageNumber: page.pageNumber, sourcePdfSha256,
          sourceBbox: area.bbox, geometry: { bbox: area.bbox, origin: "TOP_LEFT", coordinateSpace: "PDF_POINTS" },
          sourceSpanIds: area.source.canvasLabelSourceSpanIds || area.source.canvasPortLabels.map(port => port.spanId),
          sourceDrawingIds: area.source.sourceDrawingIds, responseAreaId: area.id,
        });
      }
    }
    const images = page.nativeImageRegions || [];
    const boardGrids = /\b(?:board|grid)\b/i.test(question.text || "") ? grids.filter(table => table.rowCount >= 5
      && table.columnCount >= 5 && table.cells.some(cell => cell.fill)) : [];
    const gridDrawingSets = grids.map(table => new Set(table.drawingIds));
    for (const [ordinal, region] of [...images, ...verifiedDiagrams,
      ...(plate ? [plate, ...vector.filter(region => region.compactCircuit)] : vector),
      ...boardGrids.map(table => ({ bbox: table.bbox, drawingIds: table.drawingIds, boardGrid: true }))].entries()) {
      const box = normalizedBox(region.bbox);
      if (!contained(box)) continue;
      const area = (box.xMax - box.xMin) * (box.yMax - box.yMin);
      if (canvasBoxes.some(canvas => overlapArea(canvas, box) >= area * .96)) continue;
      if (!region.diagramKind && region.drawingIds && verifiedDiagrams.some(diagram =>
        overlapArea(normalizedBox(diagram.bbox), box) >= area * .98)) continue;
      const allDrawingsAlreadyInGrid = region.drawingIds?.length
        && gridDrawingSets.some(ids => region.drawingIds.every(id => ids.has(id)));
      if (!region.boardGrid && (allDrawingsAlreadyInGrid
        || grids.some(table => overlapArea(normalizedBox(table.bbox), box) / area > .85))) continue;
      const sourceSpanIds = page.items.filter(item => containsCenter(box, topBox(item)) && item.regionType === "content").map(sourceIdentity);
      if (region.drawingIds && !sourceSpanIds.length && !region.compactCircuit) continue;
      const spanIds = new Set(sourceSpanIds);
      const matchingLeaves = leaves.filter(leaf => leaf.questionLayoutBlocks?.some(block => block.sourceTrace?.some(trace =>
        spanIds.has([trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex].join(":")))));
      const ownerQuestionId = region.compactCircuit && matchingLeaves.length === 1 ? matchingLeaves[0].id : question.id;
      regions.push({
        nodeId: `${question.id}::PRINTED_REGION::${page.pageNumber}:${ordinal}`,
        nodeType: "VISUAL_SEMANTIC_REGION", projectionRole: "NATIVE_PRINTED_FIGURE",
        ownerQuestionId, sourceOwning: false, sourcePageNumbers: [page.pageNumber],
        sourcePageNumber: page.pageNumber, pageNumber: page.pageNumber, sourcePdfSha256,
        sourceBbox: box, geometry: { bbox: box, origin: "TOP_LEFT", coordinateSpace: "PDF_POINTS" },
        sourceSpanIds, sourceDrawingIds: region.drawingIds || [],
        semanticKind: region.diagramKind || (region.compactCircuit ? "LOGIC_GATE" : region.syntaxPlate ? "SYNTAX_DIAGRAMS" : region.boardGrid ? "BOARD_GRID"
          : region.drawingIds ? "VECTOR_FIGURE" : "RASTER_FIGURE"),
      });
    }
  }
  return regions;
}

module.exports = { nativeResponseBounds, nativeQbeResponseBounds, questionPresentationRegions };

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
      const ranked = (page.nativeTables || []).filter(table => {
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

function sortedCellText(items) {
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
  return rows.map(row => row.items.sort((a, b) => topBox(a).xMin - topBox(b).xMin)
    .map(item => item.text).join(" ").replace(/\( +/g, "(").replace(/ +([),.;])/g, "$1")).join("\n");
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
      label: sortedCellText(labelItems), bbox: box, sourceDrawingIds: [drawing.drawingId],
      sourceSpanIds: labelItems.map(sourceIdentity),
    }];
  });
}

function gridProjection(table, page, ownerQuestionId, area, sourcePdfSha256, leaf) {
  const bbox = normalizedBox(table.bbox);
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
      bbox: cellBox, text: sortedCellText(printed), sourceSpanIds: items.map(sourceIdentity),
      ...(fill ? { fill } : {}),
      ...(cell.crossed ? { crossed: true } : {}),
      ...(inlineLines.length ? { answerLines: inlineLines } : {}),
      editable: !cell.crossed && !masked && (
        inlineLines.length > 0 || Boolean(area && !printed.length && cell.rowIndex > 0)
      ),
    });
  }
  for (const row of rows) row.cells.sort((a, b) => a.columnIndex - b.columnIndex);
  return {
    nodeId: `${ownerQuestionId}::GRID::${table.regionId}`, nodeType: "TABLE",
    projectionRole: "SOURCE_GRID", ownerQuestionId, sourceOwning: false,
    sourcePageNumbers: [page.pageNumber], sourcePdfSha256,
    sourceSpanIds: tableItems.map(sourceIdentity), sourceDrawingIds: table.drawingIds,
    sourceBbox: bbox, geometry: { bbox, origin: "TOP_LEFT", coordinateSpace: "PDF_POINTS" },
    rowCount: table.rowCount, columnCount: table.columnCount, rows,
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
    const vector = diagramContext ? page.nativeVectorRegions || [] : [];
    const plate = syntaxDiagramPlate(question, page, vector, bounds);
    const plateBox = normalizedBox(plate?.bbox);
    const grids = (page.nativeTables || []).filter(table => {
      const box = normalizedBox(table.bbox);
      return contained(box) && !(plateBox && overlapArea(plateBox, box) >= (box.xMax - box.xMin) * (box.yMax - box.yMin) * .98);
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

    for (const leaf of leaves) {
      const binary = binaryArithmeticPresentation(leaf, page, sourcePdfSha256);
      if (binary) regions.push(binary);
    }
    const images = page.nativeImageRegions || [];
    const boardGrids = /\b(?:board|grid)\b/i.test(question.text || "") ? grids.filter(table => table.rowCount >= 5
      && table.columnCount >= 5 && table.cells.some(cell => cell.fill)) : [];
    for (const [ordinal, region] of [...images, ...(plate ? [plate] : vector),
      ...boardGrids.map(table => ({ bbox: table.bbox, drawingIds: table.drawingIds, boardGrid: true }))].entries()) {
      const box = normalizedBox(region.bbox);
      if (!contained(box)) continue;
      if (!region.boardGrid && grids.some(table => overlapArea(normalizedBox(table.bbox), box) / ((box.xMax - box.xMin) * (box.yMax - box.yMin)) > .85)) continue;
      const sourceSpanIds = page.items.filter(item => containsCenter(box, topBox(item)) && item.regionType === "content").map(sourceIdentity);
      if (region.drawingIds && !sourceSpanIds.length) continue;
      regions.push({
        nodeId: `${question.id}::PRINTED_REGION::${page.pageNumber}:${ordinal}`,
        nodeType: "VISUAL_SEMANTIC_REGION", projectionRole: "NATIVE_PRINTED_FIGURE",
        ownerQuestionId: question.id, sourceOwning: false, sourcePageNumbers: [page.pageNumber],
        sourcePageNumber: page.pageNumber, pageNumber: page.pageNumber, sourcePdfSha256,
        sourceBbox: box, geometry: { bbox: box, origin: "TOP_LEFT", coordinateSpace: "PDF_POINTS" },
        sourceSpanIds, sourceDrawingIds: region.drawingIds || [],
        semanticKind: region.syntaxPlate ? "SYNTAX_DIAGRAMS" : region.boardGrid ? "BOARD_GRID"
          : region.drawingIds ? "VECTOR_FIGURE" : "RASTER_FIGURE",
      });
    }
  }
  return regions;
}

module.exports = { nativeResponseBounds, questionPresentationRegions };

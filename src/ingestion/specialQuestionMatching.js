"use strict";

const { isDeepStrictEqual } = require("node:util");

const allowed = "CONFIRMED_SOURCE_OPTIONS";
const normalize = text => String(text || "").replace(/\s+/gu, " ").trim();
const box = value => value && [value.xMin, value.yMin, value.xMax, value.yMax];
const asBox = ([xMin, yMin, xMax, yMax]) => ({ xMin, yMin, xMax, yMax });
const valid = bounds => Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite) &&
  bounds[0] < bounds[2] && bounds[1] < bounds[3];
const inside = (bounds, frame, tolerance = 2) => valid(bounds) && valid(frame) &&
  bounds[0] >= frame[0] - tolerance && bounds[1] >= frame[1] - tolerance &&
  bounds[2] <= frame[2] + tolerance && bounds[3] <= frame[3] + tolerance;
const owns = (item, row) => item?.page === row.page && item.scope !== "sharedContext" &&
  (item.leafId === row.scopeId || !item.leafId && row.scopeId === row.questionId);

function boundOptions(row) {
  const { sourceBbox, options, headings, cardinality } = row;
  if (!valid(sourceBbox) || !Array.isArray(headings) || headings.length !== 2 ||
      headings.some(heading => typeof heading !== "string") || !options || !cardinality ||
      ![null, 1, 2].includes(cardinality.limit) ||
      (cardinality.limit !== null && !["left", "right"].includes(cardinality.side))) {
    throw new Error(`Invalid matching geometry or cardinality for ${row.scopeId}`);
  }
  const allIds = new Set();
  const sides = ["left", "right"].map((side, index) => {
    const optionsOnSide = options[side];
    if (!Array.isArray(optionsOnSide) || optionsOnSide.length < 2) {
      throw new Error(`Matching exercise does not have two proved columns: ${row.scopeId}`);
    }
    const rendered = optionsOnSide.map((option, order) => {
      if (!option.id || allIds.has(option.id) || !normalize(option.text) || option.order !== order ||
          !inside(option.bbox, sourceBbox) || !option.drawingSeqnos?.length ||
          !option.drawingSeqnos.every(Number.isInteger) || !option.lines?.length ||
          !Array.isArray(option.anchor) || option.anchor.length !== 2 ||
          option.anchor.some(coord => !Number.isFinite(coord)) ||
          (order > 0 && option.bbox[1] < optionsOnSide[order - 1].bbox[3] - .5)) {
        throw new Error(`Matching option has no unique source box: ${row.scopeId}`);
      }
      allIds.add(option.id);
      return { id: option.id, text: option.text, bbox: asBox(option.bbox), code: option.code === true };
    });
    return { heading: headings[index], options: rendered };
  });
  const leftEdge = Math.max(...options.left.map(item => item.bbox[2]));
  const rightEdge = Math.min(...options.right.map(item => item.bbox[0]));
  if (rightEdge - leftEdge < 15 || row.printedConnectors?.length) {
    throw new Error(`Matching columns or printed connector conflict: ${row.scopeId}`);
  }
  return sides;
}

function optionFlowIndex(item, row) {
  if (!owns(item, row) || !valid(box(item.bbox)) || !["text", "code"].includes(item.type) || !normalize(item.text)) {
    return false;
  }
  const options = [...row.options.left, ...row.options.right];
  if (item.type === "text") {
    return options.filter(option => inside(box(item.bbox), option.bbox, 3) &&
      normalize(option.text).includes(normalize(item.text))).length === 1;
  }
  if (item.nodeId || !item.lines?.length || item.lines.some(line => line.slotIds?.length ||
      line.printedLineNumber != null || line.parts?.some(part => part.type === "response")) ||
      normalize(item.text) !== normalize(item.lines.map(line => line.text).join(" "))) return false;
  return item.lines.every(line => options.filter(option =>
    inside(box(line.bbox), option.bbox, 3) && normalize(option.text) === normalize(line.text)).length === 1);
}

function headerFlowIndex(item, row, instruction) {
  if (!owns(item, row) || item.type !== "text" || !valid(box(item.bbox))) return false;
  const y = item.bbox;
  const above = y.yMin >= instruction.bbox.yMax - 2 && y.yMax <= row.sourceBbox[1] + 2;
  const inColumns = y.xMin >= row.sourceBbox[0] - 12 && y.xMax <= row.sourceBbox[2] + 12;
  const text = normalize(item.text);
  return above && inColumns && Boolean(text) &&
    [row.headings[0], row.headings[1], row.headings.join(" ")].map(normalize).includes(text);
}


function verifiedArea(row, flow, area, expectedType) {
  const item = flow.question[area.at];
  if (!Number.isInteger(area.at) || area.at <= row.instructionIndex ||
      !owns(item, row) || item.type !== "response" || item.responseType !== expectedType ||
      item.areaId !== area.areaId || item.nodeId !== area.nodeId || !isDeepStrictEqual(item.bbox, area.bbox)) {
    throw new Error(`Matching area moved or belongs to another scope: ${row.scopeId}`);
  }
  return item;
}

function matchingArea(row, flow) {
  if (row.sourceAreas.length === 1) {
    const [area] = row.sourceAreas;
    const old = verifiedArea(row, flow, area, "visual_response_area");
    if (old.bbox && !inside(row.sourceBbox, box(old.bbox), 4)) {
      throw new Error(`Matching geometry escaped its visual area: ${row.scopeId}`);
    }
    return { id: area.areaId, at: area.at };
  }
  const responses = row.otherResponses || [];
  if (!row.sourceAreas.length && responses.length === 1 && responses[0].responseType === "structured_response_area") {
    const [area] = responses;
    const old = verifiedArea(row, flow, area, "structured_response_area");
    if (!old.nodeId && (!old.bbox || inside(row.sourceBbox, box(old.bbox), 4))) return { id: area.areaId, at: area.at };
  }
  if (!row.sourceAreas.length && responses.length &&
      responses.every(area => area.responseType === "answer_line" && area.bbox?.yMin > row.sourceBbox[3])) {
    for (const area of responses) verifiedArea(row, flow, area, "answer_line");
    return { id: `${row.scopeId}::matching:${row.page}:${row.sourceBbox[1]}`, at: null };
  }
  throw new Error(`Matching exercise lacks an unambiguous response placement: ${row.scopeId}`);
}

function compileMatchingPatch(row, flow, record) {
  const scope = record.content.subQuestionStructure.find(item => item.questionId === row.scopeId);
  const source = record.sourceReferences.questionPaper;
  if (row.questionId !== record.identity.questionId || row.questionPdf !== source.url ||
      row.pdfSha256 !== source.fileHash || !scope || !source.pages.includes(row.page) ||
      !scope.physicalPages.includes(row.page) || !isDeepStrictEqual(scope.physicalPages, row.pages)) {
    throw new Error(`Matching scope or source PDF changed: ${row.scopeId}`);
  }

  const instruction = flow.question[row.instructionIndex];
  if (!owns(instruction, row) || instruction.type !== "text" || instruction.text !== row.instruction?.text ||
      !isDeepStrictEqual(instruction.sourceSpanIds, row.instruction?.sourceSpanIds) ||
      !instruction.bbox || instruction.bbox.yMax > row.sourceBbox[1] + 3) {
    throw new Error(`Matching instruction is no longer source-bound: ${row.scopeId}`);
  }
  const area = matchingArea(row, flow);
  const remove = flow.question.flatMap((item, index) => index > row.instructionIndex &&
    (index === area.at || optionFlowIndex(item, row) || headerFlowIndex(item, row, instruction)) ? [index] : []);
  if (!remove.length || (area.at !== null && !remove.includes(area.at))) {
    throw new Error(`Matching area has no removable source frame: ${row.scopeId}`);
  }

  const sides = boundOptions(row);
  const item = {
    type: "matchingResponse", scope: "leaf", leafId: row.scopeId, page: row.page,
    areaId: area.id, bbox: asBox(row.sourceBbox), sides,
    limitSide: row.cardinality.side || "left", limit: row.cardinality.limit,
  };
  return { scopeId: row.scopeId, page: row.page, at: remove[0], remove, items: [item], structures: [] };
}

function compileMatchingPatches(rows, flow, record) {
  return rows.filter(row => row.status === allowed)
    .map(row => compileMatchingPatch(row, flow, record));
}

module.exports = { compileMatchingPatches };

"use strict";

const SUBMISSION_SAVE = /^Save your program(?:\s+as\s+([^.]+?(?:\.[A-Za-z0-9]+)?))?\./i;
const SUBMISSION_COPY = /^Copy and paste (?:the |your )?(program code|code|screenshot(?:\(s\)|s)?) (?:into|in) part\s+([\d]+(?:\s*\([a-zivx]+\))*)\s+(?:in|of) (?:the|your) evidence document\./i;
const SECTION_NAVIGATION = /^Section\s+[A-Z]\s+starts\s+on\s+page\s+\d+\.$/i;
const PAGE_REFERENCE = /\bon page (\d+)\b/gi;
const POSITIONED_ROLES = new Set(["SOURCE_GRID", "NATIVE_PRINTED_FIGURE", "NATIVE_DRAWING_CANVAS"]);

function bounds(value) {
  if (Array.isArray(value) && value.length === 4 && value.every(Number.isFinite)) return value;
  if (!value) return null;
  const coords = [value.xMin, value.yMin, value.xMax, value.yMax];
  return coords.every(Number.isFinite) ? coords : null;
}

function sourceId(item) {
  return [item.pageNumber ?? item.page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":");
}

function itemBounds(item) {
  return bounds(item.bboxTopLeft || item.bbox);
}

function inside(point, frame, margin = 0) {
  return point[0] >= frame[0] - margin && point[0] <= frame[2] + margin
    && point[1] >= frame[1] - margin && point[1] <= frame[3] + margin;
}

function fits(box, frame) {
  return box && inside([box[0], box[1]], frame, 1) && inside([box[2], box[3]], frame, 1);
}

function rowItems(page, item) {
  return page.items.filter(other => other.blockIndex === item.blockIndex && other.lineIndex === item.lineIndex);
}

function sourceLines(traces) {
  const rows = new Map();
  for (const item of traces) {
    const id = [item.pageNumber ?? item.page, item.blockIndex, item.lineIndex].join(":");
    if (!rows.has(id)) rows.set(id, []);
    rows.get(id).push(item);
  }
  return [...rows.values()];
}

function removeSectionNavigation(scope) {
  const omitted = [];
  scope.layoutBlocks = (scope.layoutBlocks || []).flatMap(block => {
    const sourceTrace = block.sourceTrace || [];
    if (SECTION_NAVIGATION.test(block.text?.trim() || "") && sourceTrace.length) {
      omitted.push({ text: block.text, pageNumber: block.page, sourceSpanIds: sourceTrace.map(sourceId) });
      return [];
    }
    const matching = sourceLines(sourceTrace).filter(line => SECTION_NAVIGATION.test(line.map(t => t.text).join(" ").trim()));
    for (const line of matching) {
      const text = line.map(t => t.text).join(" ");
      if (!block.text?.includes(text)) continue;
      omitted.push({ text, pageNumber: block.page, sourceSpanIds: line.map(sourceId) });
    }
    if (!matching.length || !omitted.some(row => row.pageNumber === block.page && block.text?.includes(row.text))) return [block];
    const removed = omitted.filter(row => row.pageNumber === block.page && block.text.includes(row.text));
    const ids = new Set(removed.flatMap(row => row.sourceSpanIds));
    const remainingText = removed.reduce((text, row) => text.replace(row.text, "").trim(), block.text);
    return remainingText ? [{ ...block, text: remainingText, runs: undefined,
      sourceTrace: sourceTrace.filter(item => !ids.has(sourceId(item))) }] : [];
  });
  for (const row of omitted) {
    if (typeof scope.text === "string") scope.text = scope.text.replace(row.text, "").trim();
    if (typeof scope.questionText === "string") scope.questionText = scope.questionText.replace(row.text, "").trim();
  }
  if (omitted.length) scope.sectionNavigation = omitted;
}

function classifyWorkingSpace(scope, pages) {
  const responses = scope.responseAreas || [];
  for (const response of responses) {
    if (response.type !== "answer_line" || response.leadingLabel || response.source?.leadingLabel) continue;
    const page = pages.get(response.pageNumber);
    const responseBounds = bounds(response.bbox);
    if (!page || !responseBounds) continue;
    const title = page.items.findLast(item => item.regionType === "response_area_label" && item.tokenIndex === 0
      && /^Working space:?$/i.test((item.sourceSpanText || "").trim()) && (itemBounds(item)?.[3] ?? Infinity) < responseBounds[1]);
    if (!title) continue;
    const precedingScore = page.items.findLast(item => /^\[\d+\]$/.test(item.sourceSpanText?.trim() || "")
      && (itemBounds(item)?.[2] ?? 0) >= page.width * 0.84 && itemBounds(item)[3] <= itemBounds(title)[1]);
    const scoreBounds = precedingScore && itemBounds(precedingScore);
    if (!scoreBounds || !responses.some(area => area.type === "answer_line" && area.pageNumber === response.pageNumber
      && (bounds(area.bbox)?.[3] ?? Infinity) <= scoreBounds[1] + 1)) continue;
    const interveningContent = page.items.some(item => item.regionType === "content" && /[\p{L}\d]/u.test(item.text)
      && (itemBounds(item)?.[1] ?? -1) > itemBounds(title)[3] + 1 && itemBounds(item)[3] < responseBounds[1] - 1);
    if (interveningContent) continue;
    response.purpose = "working_space";
    response.marks = null;
    response.workingSpaceSourceSpanIds = rowItems(page, title).map(sourceId);
    response.workingSpaceScoreBoundarySpanId = sourceId(precedingScore);
  }
}

function submissionBox(scope, pages) {
  const layouts = scope.layoutBlocks || [];
  const blocks = new Set();
  const entries = [];
  for (const pageNumber of new Set(layouts.map(b => b.page))) {
    const page = pages.get(pageNumber);
    if (!page) continue;
    const matches = layouts.filter(b => b.page === pageNumber && b.sourceTrace?.length
      && (SUBMISSION_SAVE.test(b.text || "") || SUBMISSION_COPY.test(b.text || "")));
    for (const frame of page.drawings.filter(d => d.items?.length === 1 && d.items[0].kind === "rect")) {
      const rect = bounds(frame.rect);
      if (!rect || rect[2] - rect[0] < page.width * 0.35 || rect[3] - rect[1] < 20) continue;
      const insideFrame = matches.filter(b => fits(bounds(b.bbox), rect));
      if (!insideFrame.length) continue;
      const text = insideFrame.map(b => b.text).join(" ");
      const save = SUBMISSION_SAVE.exec(text);
      const evidenceInstruction = save ? text.slice(save[0].length).trim() : text;
      const copy = SUBMISSION_COPY.exec(evidenceInstruction);
      if (!copy || evidenceInstruction.slice(copy[0].length).trim()) continue;
      const citedSpans = insideFrame.flatMap(b => b.sourceTrace.map(sourceId));
      const cited = new Set(citedSpans);
      if (page.items.some(item => item.regionType === "content" && /[\p{L}\d]/u.test(item.text)
        && fits(itemBounds(item), rect) && !cited.has(sourceId(item)))) continue;
      for (const block of insideFrame) blocks.add(block);
      entries.push({
        programName: save?.[1]?.trim() ?? null,
        targetPart: copy[2].replace(/\s+/g, ""),
        requiresScreenshot: /^screenshot/i.test(copy[1]),
        text,
        pageNumber,
        bbox: rect,
        sourceSpanIds: citedSpans,
        drawingId: frame.drawingId,
      });
    }
  }
  if (entries.length !== 1) return;
  scope.submissionBox = entries[0];
  for (const block of blocks) {
    if (typeof scope.text === "string") scope.text = scope.text.replace(block.text, "").trim();
    if (typeof scope.questionText === "string") scope.questionText = scope.questionText.replace(block.text, "").trim();
  }
  scope.layoutBlocks = layouts.filter(block => !blocks.has(block));
}

function pageReferences(scope, nodes, entry) {
  const text = scope.text || scope.questionText || "";
  const references = [];
  const printPages = new Set(entry.sourceTrace?.questionPaper?.sourcePages || []);
  for (const match of text.matchAll(PAGE_REFERENCE)) {
    const pageNumber = Number(match[1]);
    if (!printPages.has(pageNumber)) continue;
    const unique = nodes.filter(node => node.sourcePageNumbers?.includes(pageNumber)
      && (POSITIONED_ROLES.has(node.projectionRole) || node.nodeType === "PSEUDOCODE_AST"));
    const cue = text.slice(Math.max(0, match.index - 90), match.index);
    const kind = /(?:flowchart|diagram|algorithm)\s*$/i.test(cue) ? "algorithm"
      : /(?:code|pseudocode)\s*$/i.test(cue) ? "code"
      : /table\s*$/i.test(cue) ? "table" : null;
    const candidates = kind === "algorithm" ? unique.filter(node => node.projectionRole === "NATIVE_PRINTED_FIGURE"
      || node.nodeType === "PSEUDOCODE_AST")
      : kind === "code" ? unique.filter(node => node.nodeType === "PSEUDOCODE_AST")
      : kind === "table" ? unique.filter(node => node.projectionRole === "SOURCE_GRID") : unique;
    if (candidates.length !== 1 || references.some(ref => ref.nodeId === candidates[0].nodeId)) continue;
    references.push({ printedText: match[0], pageNumber, nodeId: candidates[0].nodeId });
  }
  if (references.length) scope.pageReferences = references;
}

function applyCandidatePresentationMetadata(entry, _question, geometry) {
  const pages = new Map(geometry.pages.map(page => [page.pageNumber, page]));
  if (!entry.children.length && entry.responseAreas) entry.parent.responseAreas = entry.responseAreas;
  for (const scope of [entry.parent, ...entry.children]) {
    removeSectionNavigation(scope);
    classifyWorkingSpace(scope, pages);
    if (entry.paper.syllabus === "9618" && String(entry.paper.paperNumber) === "4") submissionBox(scope, pages);
    pageReferences(scope, entry.structures, entry);
  }
  const excludedIds = [entry.parent, ...entry.children].flatMap(scope => [
    ...(scope.submissionBox?.sourceSpanIds || []),
    ...(scope.sectionNavigation || []).flatMap(row => row.sourceSpanIds),
  ]);
  if (excludedIds.length) entry.presentationExcludedSpanIds = [...new Set(excludedIds)];
}

module.exports = { applyCandidatePresentationMetadata };

const { expressionGridFromGeometry, pseudocodeDisplayText } = require("./pseudocodeExpressionGrid");

function compact(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function normalizePunctuation(value) {
  return compact(value)
    .replace(/\(\s*""\s*\)/g, '("")')
    .replace(/\(\)\s+([.,;:!?])/g, "()$1")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
}

function mergeBbox(left, right) {
  if (!left) return right ? { ...right } : null;
  if (!right) return { ...left };
  return {
    xMin: Math.min(left.xMin, right.xMin),
    yMin: Math.min(left.yMin, right.yMin),
    xMax: Math.max(left.xMax, right.xMax),
    yMax: Math.max(left.yMax, right.yMax),
  };
}

function geometryTraceBbox(page, item) {
  const pageHeight = Number(page?.height);
  const y = Number(item?.y);
  const height = Number(item?.height || 0);
  return {
    xMin: Number(item?.x),
    yMin: pageHeight - (y + height),
    xMax: Number(item?.x) + Number(item?.width || 0),
    yMax: pageHeight - y,
  };
}

function traceIdsForLine(line) {
  return (line?.sourceTrace || []).map((trace) => [
    trace.page,
    trace.blockIndex,
    trace.lineIndex,
    trace.spanIndex,
    trace.tokenIndex,
  ].join(":"));
}

function structuredRegionExtent(blocks, headerIndex) {
  const header = blocks?.[headerIndex];
  if (!header?.bbox) return null;
  const page = Number(header.page);
  const pageBlocks = (blocks || []).filter((block) => Number(block.page) === page && block?.bbox);
  const ownerLeft = Math.min(...pageBlocks.map((block) => Number(block.bbox.xMin)));
  let bbox = { ...header.bbox };
  for (let index = headerIndex + 1; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (Number(block?.page) !== page || !block?.bbox) break;
    const returnedToOwnerLeft = block.type === "paragraph"
      && Number(block.bbox.xMin) <= ownerLeft + 6
      && Number(block.bbox.yMin) > Number(header.bbox.yMax) + 8;
    if (returnedToOwnerLeft) break;
    bbox = mergeBbox(bbox, block.bbox);
  }
  return bbox;
}

function geometryLineGroups(geometry, pageNumber, { includeAnswerLines = false } = {}) {
  const page = (geometry?.pages || []).find((entry) => Number(entry.pageNumber) === Number(pageNumber));
  if (!page) return { page: null, lines: [] };
  const groups = new Map();
  for (const item of page.items || []) {
    if (["answer_line_label", "response_area_label", "footer", "header", "barcode", "margin"].includes(item.regionType)) continue;
    if (!includeAnswerLines && item.regionType === "answer_line") continue;
    // A verified allocation at the paper's mark rail can share a native
    // line with an answer slot. Its text and span belong to mark attribution.
    if (item.regionType === "content" && item.sourceGeometryVerified === true
      && item.x >= 0.82 * page.width && /^\[\d{1,2}\]$/.test(item.text)) continue;
    const key = `${item.blockIndex}:${item.lineIndex}`;
    const group = groups.get(key) || [];
    group.push(item);
    groups.set(key, group);
  }
  const lines = [...groups.values()].map((items) => {
    items.sort((left, right) => Number(left.x) - Number(right.x)
      || Number(left.spanIndex) - Number(right.spanIndex)
      || Number(left.tokenIndex) - Number(right.tokenIndex));
    return {
      pageNumber: Number(pageNumber),
      blockIndex: Number(items[0].blockIndex),
      lineIndex: Number(items[0].lineIndex),
      xMin: Math.min(...items.map((item) => Number(item.x))),
      xMax: Math.max(...items.map((item) => Number(item.x) + Number(item.width || 0))),
      sourceY: Math.min(...items.map((item) => Number(item.y))),
      text: normalizePunctuation(items.map((item) => item.text).join(" ")),
      sourceTrace: items.map((item) => ({
        page: Number(pageNumber),
        blockIndex: item.blockIndex,
        lineIndex: item.lineIndex,
        spanIndex: item.spanIndex,
        tokenIndex: item.tokenIndex,
        text: item.text,
        // Preserve the verified layout classification on every trace item.
        // Formal IR reconstruction uses this to keep editable answer-line
        // evidence separate from fixed pseudocode tokens.  Without the
        // region type, a line-level bbox silently reintroduces blank spans
        // into the fixed-token representation.
        regionType: item.regionType || null,
        sourceGeometryVerified: item.sourceGeometryVerified !== false,
        x: Number(item.x),
        y: Number(item.y),
        width: Number(item.width || 0),
        height: Number(item.height || 0),
        bbox: geometryTraceBbox(page, item),
      })),
      bbox: items.reduce((bbox, item) => {
        return mergeBbox(bbox, geometryTraceBbox(page, item));
      }, null),
    };
  });
  return { page, lines };
}

function traceLineKey(trace) {
  return [trace?.page, trace?.blockIndex, trace?.lineIndex].join(":");
}

function traceSpanKey(trace) {
  return [traceLineKey(trace), trace.spanIndex, trace.tokenIndex ?? 0].join(":");
}

function hasPseudocodeCompletionPrompt(text, maxDistance = 80) {
  const nonCodeObject = /^\s+(?:in\s+)?(?:(?:the|a|this|given|following)\s+)*(?:(?:trace\s+)?table|(?:program\s+)?flowchart)\b/i;
  for (const action of text.matchAll(/\b(?:complete|fill)\b/gi)) {
    // The object of a completion instruction must be in the same sentence.
    // A later reference to printed pseudocode can describe a choice instead.
    const remainder = text.slice(action.index + action[0].length).split(/[.!?](?=\s|$)/, 1)[0];
    const codeIndex = remainder.search(/\b(?:pseudocode|algorithm)\b/i);
    if (codeIndex >= 0 && codeIndex <= maxDistance && !nonCodeObject.test(remainder)) return true;
  }
  return false;
}

// A filled arrow outline has two narrow shaft edges, a square tail and
// a left tip. Use its native vectors, not the proximity of an arbitrary box.
function leftAssignmentDrawing(drawing) {
  const [left, top, right, bottom] = drawing.rect || [];
  const width = right - left;
  const height = bottom - top;
  if (drawing.type !== "f" || !drawing.drawingId || width < 6 || width > 20 || height < 3 || height > 10) return false;
  const near = (a, b) => Math.abs(a - b) <= 0.15;
  const center = (top + bottom) / 2;
  const lines = (drawing.items || []).filter(item => item.kind === "line");
  const shaft = lines.filter(({ start, end }) => near(start[1], end[1])
    && Math.abs(start[0] - end[0]) >= width * 0.65 && near(Math.max(start[0], end[0]), right)
    && Math.abs(start[1] - center) < height * 0.2);
  return shaft.length === 2 && !near(shaft[0].start[1], shaft[1].start[1])
    && lines.some(({ start, end }) => near(start[0], right) && near(end[0], right)
      && shaft.every(edge => near(start[1], edge.start[1]) || near(end[1], edge.start[1])))
    && lines.some(({ start, end }) => near(start[0], left) && near(end[0], left)
      && Math.abs(start[1] - center) < height * 0.2 && Math.abs(end[1] - center) < height * 0.2)
    && [top, bottom].every(y => lines.some(({ start, end }) => near(start[1], y) && near(end[1], y)
      && Math.max(start[0], end[0]) < left + width * 0.5));
}

function assignmentTarget(traces, sourceAreaIds) {
  const isBoundSlot = trace => trace.regionType === "answer_line" && sourceAreaIds.has(traceSpanKey(trace));
  if (traces.length === 1 && isBoundSlot(traces[0])) return true;
  const tokens = traces.map(trace => isBoundSlot(trace) ? "_" : trace.text).join(" ").trim();
  if (traces.some(trace => trace.regionType === "answer_line" && !isBoundSlot(trace))) return false;
  return /^(?:\d+\s+)?(?:FOR\s+)?[A-Za-z_]\w*(?:\s*(?:\.\s*[A-Za-z_]\w*|\[[^\]]+\]))*$/i.test(tokens);
}

function verifiedCompletionOwnership(orderedLines, responseAreas, geometry) {
  const writableSpanIds = new Set(responseAreas.filter(area => area.source?.sourceGeometryVerified === true)
    .flatMap(area => area.source.sourceSpanIds || []));
  const uniqueNativeSpans = new Map();
  for (const page of geometry.pages || []) {
    for (const item of page.items || []) {
      const spanId = traceSpanKey({ ...item, page: page.pageNumber });
      uniqueNativeSpans.set(spanId, uniqueNativeSpans.has(spanId) || item.sourceGeometryVerified !== true ? false : true);
    }
  }
  const boundTraces = trace => {
    const spanId = traceSpanKey(trace);
    return uniqueNativeSpans.get(spanId) === true
      && (trace.regionType === "content" || (trace.regionType === "answer_line" && writableSpanIds.has(spanId)));
  };
  const ownership = new Set();
  const claim = traces => traces.filter(trace => trace.regionType === "content")
    .forEach(trace => ownership.add(traceSpanKey(trace)));

  for (const line of orderedLines) {
    const traces = line.sourceTrace;
    if (!traces.length || !traces.every(boundTraces)) continue;
    const arrows = traces.filter(trace => trace.text === "←");
    if (arrows.length === 1) {
      const index = traces.indexOf(arrows[0]);
      if (index < traces.length - 1 && assignmentTarget(traces.slice(0, index), writableSpanIds)) claim(traces);
    }
    const leadingSlot = traces[0].regionType === "answer_line" && line.slotIds.length === 1;
    // A condition suffix or printed file arguments can follow a writable
    // prefix on the same native line. The slot must own the original dots.
    if (leadingSlot && /^\[BLANK_\d+\]\s+(?:THEN|"[^"]+"\s*,\s*[A-Za-z_]\w*)$/i.test(line.text)) claim(traces);
  }

  for (const page of geometry.pages || []) {
    const pageTraces = orderedLines.flatMap(line => line.sourceTrace).filter(trace => trace.page === page.pageNumber && boundTraces(trace));
    if (!pageTraces.length) continue;
    const arrows = (page.drawings || []).filter(leftAssignmentDrawing);
    for (const drawing of arrows) {
      const [left, top, right, bottom] = drawing.rect;
      const y = (top + bottom) / 2;
      if (arrows.some(other => other !== drawing && Math.abs((other.rect[1] + other.rect[3]) / 2 - y) < 3)) continue;
      const row = pageTraces.filter(trace => y >= trace.bbox.yMin + 1 && y <= trace.bbox.yMax - 1)
        .sort((a, b) => a.bbox.xMin - b.bbox.xMin);
      if (row.some(trace => trace.bbox.xMin < right - 1 && trace.bbox.xMax > left + 1)) continue;
      const lhs = row.filter(trace => trace.bbox.xMax <= left + 1);
      const rhs = row.filter(trace => trace.bbox.xMin >= right - 1);
      if (!lhs.length || !rhs.length || left - lhs.at(-1).bbox.xMax > 24 || rhs[0].bbox.xMin - right > 24) continue;
      if (assignmentTarget(lhs, writableSpanIds)) claim(row);
    }
  }
  return [...ownership];
}

function verifiedListBeforeCode(blocks, lines, apparentStart, responseAreaByKey, geometry) {
  const firstLine = lines[apparentStart];
  const firstLineSpans = traceIdsForLine(firstLine);
  const apparentListIndex = blocks.findIndex(block => block.type === "list"
    && firstLineSpans.length > 0
    && firstLineSpans.every(span => block.sourceTrace?.some(trace => traceSpanKey(trace) === span)));
  if (apparentListIndex < 0) return null;
  const firstCodeBlock = blocks.findIndex((block, index) => index > apparentListIndex && block.type === "code");
  if (firstCodeBlock < 0) return null;
  // The matching word may be on a later list item. Include preceding items
  // and their hanging continuations only while the same layout is continuous.
  const firstListIndex = blocks.findIndex((block, index) => index <= apparentListIndex && block.type === "list"
    && blocks.slice(index, firstCodeBlock).every((item, offset, group) => item.page === block.page
      && (item.type === "list" || (item.type === "paragraph"
        && item.bbox?.xMin > block.bbox?.xMin + 10
        && item.bbox?.yMin <= group[offset - 1]?.bbox?.yMax + 20))));
  if (firstListIndex < 0) return null;

  const preamble = blocks.slice(firstListIndex, firstCodeBlock);
  const preambleIds = new Set(preamble.flatMap(block => (block.sourceTrace || []).map(traceSpanKey)));
  const codeIds = new Set((blocks[firstCodeBlock].sourceTrace || []).map(traceSpanKey));
  const verifiedIds = new Set((geometry.pages || []).flatMap(page => (page.items || [])
    .filter(item => item.sourceGeometryVerified === true)
    .map(item => traceSpanKey({ ...item, page: page.pageNumber }))));
  const isProvedLine = (line, sourceIds) => {
    const ids = traceIdsForLine(line);
    return ids.length > 0 && ids.every(id => sourceIds.has(id) && verifiedIds.has(id));
  };
  const preambleStart = lines.findIndex(line => isProvedLine(line, preambleIds));
  const codeStart = lines.findIndex((line, index) => index > apparentStart && isProvedLine(line, codeIds));
  if (preambleStart < 0 || codeStart < 0
    || !lines.slice(preambleStart, codeStart).every(line => isProvedLine(line, preambleIds))
    || !lines.slice(codeStart).some(line => isProvedLine(line, codeIds)
      && /^(?:OUTPUT|INPUT|REPEAT|IF|ENDIF|FOR|WHILE|DECLARE)\b|←/.test(line.text))
    || !lines.slice(codeStart).some(line => {
      const area = responseAreaByKey.get(traceLineKey({
        page: line.pageNumber, blockIndex: line.blockIndex, lineIndex: line.lineIndex,
      }));
      return area?.source?.sourceGeometryVerified === true
        && line.sourceTrace.some(trace => trace.regionType === "answer_line"
          && verifiedIds.has(traceSpanKey(trace)) && area.source.sourceSpanIds?.includes(traceSpanKey(trace)));
    })) return null;

  return {
    preambleStart,
    codeStart,
    introSourceSpanIds: blocks.slice(0, firstListIndex)
      .flatMap(block => (block.sourceTrace || []).map(traceSpanKey)),
    listPreambleText: preamble.map(block => block.type === "list"
      ? (block.items || []).map(item => `• ${item}`).join(" ")
      : block.text).join(" "),
  };
}

function pseudocodeCompletionFromGeometry({ blocks = [], responseAreas = [], geometry = null } = {}) {
  const blockText = compact(blocks.map((block) => block.text || "").join(" "));
  const promptDetected = hasPseudocodeCompletionPrompt(blockText);
  if (!promptDetected || !responseAreas.length || !geometry) return null;

  const traceKeys = new Set((blocks || []).flatMap((block) => block.sourceTrace || []).map(traceLineKey));
  for (const area of responseAreas) {
    traceKeys.add(traceLineKey({
      page: area.source?.pageNumber || area.pageNumber,
      blockIndex: area.source?.blockIndex,
      lineIndex: area.source?.lineIndex,
    }));
  }
  const pages = [...new Set([...traceKeys].map((key) => Number(key.split(":")[0])).filter(Number.isFinite))];
  const sourceAreaByKey = new Map(responseAreas.map((area) => [traceLineKey({
    page: area.source?.pageNumber || area.pageNumber,
    blockIndex: area.source?.blockIndex,
    lineIndex: area.source?.lineIndex,
  }), area]));
  const selectedLines = pages.flatMap((pageNumber) => geometryLineGroups(geometry, pageNumber, { includeAnswerLines: true }).lines)
    .filter((line) => traceKeys.has(traceLineKey({ page: line.pageNumber, blockIndex: line.blockIndex, lineIndex: line.lineIndex })))
    .sort((left, right) => Number(left.pageNumber) - Number(right.pageNumber)
      || Number(right.sourceY) - Number(left.sourceY)
      || Number(left.xMin) - Number(right.xMin));

  const scopedSpanIds = new Set([
    ...blocks.flatMap((block) => (block.sourceTrace || []).map(traceSpanKey)),
    ...responseAreas.flatMap((area) => area.source?.sourceSpanIds || []),
  ]);
  const grid = expressionGridFromGeometry(geometry, responseAreas, scopedSpanIds);
  const expressionLines = grid?.rows.map(({ expression }) => selectedLines.find((line) =>
    line.sourceTrace.length === expression.sourceSpanIds.length
      && line.sourceTrace.every((trace) => expression.sourceSpanIds.includes(traceSpanKey(trace)))
  ));
  // Retain the ordinary line model when a cell spans multiple native lines.
  // Each accepted row must have an exact, ordered expression source line.
  const expressionGrid = expressionLines?.every(Boolean) ? grid : null;
  const promptLineIndex = selectedLines.findIndex((line) => hasPseudocodeCompletionPrompt(line.text));
  const codeCandidateLines = selectedLines.slice(promptLineIndex >= 0 ? promptLineIndex + 1 : 0);
  let firstCodeIndex = codeCandidateLines.findIndex((line) => /←|\b(?:OUTPUT|INPUT|REPEAT|IF|ENDIF|THEN)\b/i.test(line.text)
    || sourceAreaByKey.has(traceLineKey({ page: line.pageNumber, blockIndex: line.blockIndex, lineIndex: line.lineIndex })));
  if (firstCodeIndex < 0) return null;
  const hasRoutineHeader = codeCandidateLines.slice(0, firstCodeIndex)
    .some(line => /^(?:FUNCTION|PROCEDURE)\b/i.test(line.text));
  if (promptLineIndex >= 0 && !hasRoutineHeader) {
    const declaration = /^DECLARE\s+[A-Za-z_]\w*\s*:\s*(?:ARRAY\s*\[\s*[+-]?\d+\s*:\s*[+-]?\d+\s*\]\s+OF\s+)?(?:INTEGER|BOOLEAN|STRING)$/i;
    const ownedSpanIds = new Set(blocks.flatMap(block => (block.sourceTrace || []).map(traceSpanKey)));
    const body = codeCandidateLines[firstCodeIndex];
    while (firstCodeIndex > 0) {
      const prior = codeCandidateLines[firstCodeIndex - 1];
      if (prior.pageNumber !== body.pageNumber || !declaration.test(prior.text)
        || !prior.sourceTrace.every(trace => trace.regionType === "content"
          && trace.sourceGeometryVerified && ownedSpanIds.has(traceSpanKey(trace)))) break;
      firstCodeIndex--;
    }
  }
  const absoluteCodeIndex = (promptLineIndex >= 0 ? promptLineIndex + 1 : 0) + firstCodeIndex;
  const listBoundary = !expressionGrid && verifiedListBeforeCode(blocks, selectedLines, absoluteCodeIndex, sourceAreaByKey, geometry);
  const introLines = expressionGrid
    ? selectedLines.filter(line => line.pageNumber < expressionGrid.pageNumber
      || (line.pageNumber === expressionGrid.pageNumber && line.bbox.yMax < expressionGrid.header.expression.bbox.yMin))
    : selectedLines.slice(0, listBoundary?.preambleStart ?? absoluteCodeIndex);
  const introText = normalizePunctuation(introLines.map(line => line.text).join(" "))
    .replace(/^\d+\s+(?:\([a-z]+\)\s+)?/i, "")
    .replace(/^\([a-z]+\)\s+/i, "")
    .trim();
  const codeLines = expressionGrid ? expressionLines : selectedLines.slice(listBoundary?.codeStart ?? absoluteCodeIndex);
  const codeLeft = Math.min(...codeLines.flatMap((line) => line.sourceTrace
    .filter((trace) => trace.text !== "←")
    .map(() => line.xMin)));
  let slotNumber = 0;
  const responseSlots = [];
  const orderedLines = codeLines.map((line, index) => {
    const key = traceLineKey({ page: line.pageNumber, blockIndex: line.blockIndex, lineIndex: line.lineIndex });
    const sourceArea = sourceAreaByKey.get(key) || null;
    const items = line.sourceTrace.filter(item => ["content", "answer_line"].includes(item.regionType));
    const tokens = [];
    for (const item of items) {
      if (item.regionType === "answer_line") {
        slotNumber += 1;
        const slotId = `PSEUDOCODE_SLOT_${String(slotNumber).padStart(2, "0")}`;
        tokens.push(slotId.replace("PSEUDOCODE_SLOT_", "[BLANK_").concat("]"));
        responseSlots.push({
          slotId,
          ordinal: slotNumber,
          semanticType: "PSEUDOCODE_INLINE_COMPLETION",
          sourceResponseAreaId: sourceArea?.id || null,
          pageNumber: Number(line.pageNumber),
          sourceAnchor: {
            blockIndex: item.blockIndex,
            lineIndex: item.lineIndex,
            spanIndex: item.spanIndex,
            // Keep the PDF-native bottom-left anchor for the Formal IR
            // transform. The public response-area bbox is renderer-facing
            // top-left geometry and must not be reused as the raw anchor.
            bbox: sourceArea?.source?.bboxBottomLeft || sourceArea?.bbox || null,
            coordinateSpace: "PDF_POINTS",
            origin: sourceArea?.source?.bboxBottomLeft
              ? "BOTTOM_LEFT"
              : (sourceArea?.source?.geometryOrigin || "TOP_LEFT"),
          },
        });
      } else {
        tokens.push(item.text);
      }
    }
    const text = normalizePunctuation(tokens.join(" "));
    return {
      lineNumber: index + 1,
      indentLevel: Math.max(0, Math.round((Number(line.xMin) - Number(codeLeft)) / 13)),
      text,
      fixedText: text.replace(/\[BLANK_\d+\]/g, "").replace(/\s+/g, " ").trim(),
      slotIds: responseSlots.filter((slot) => slot.pageNumber === Number(line.pageNumber)
        && slot.sourceAnchor.blockIndex === line.blockIndex
        && slot.sourceAnchor.lineIndex === line.lineIndex).map((slot) => slot.slotId),
      sourceTrace: line.sourceTrace,
      bbox: line.bbox,
    };
  }).filter((line) => line.text);
  const semanticText = orderedLines.map((line) => line.text).join("\n");
  const assignmentOperatorOrderValid = orderedLines.every((line) => !/^←\b/.test(line.text)
    && !/\bOUTPUT\b[^\n]*←/.test(line.text));
  const slotOwnershipValid = responseSlots.length === responseAreas.length
    && responseSlots.every((slot, index) => slot.ordinal === index + 1 && slot.sourceResponseAreaId);
  const lineStructureValid = orderedLines.length > 0
    && orderedLines.some((line) => /^REPEAT\b/.test(line.text))
    && orderedLines.filter((line) => /^ENDIF\b/.test(line.text)).length >= 2;
  return {
    kind: "PSEUDOCODE_COMPLETION_BLOCK",
    promptDetected,
    pageNumbers: pages.sort((a, b) => a - b),
    orderedLines,
    lineCount: orderedLines.length,
    responseSlots,
    slotCount: responseSlots.length,
    verifiedOwnershipSpanIds: verifiedCompletionOwnership(orderedLines, responseAreas, geometry),
    expectedSlotCount: responseAreas.length,
    introText,
    ...(expressionGrid ? { expressionGrid, introSourceSpanIds: introLines.flatMap(traceIdsForLine) } : {}),
    ...(listBoundary ? { introSourceSpanIds: listBoundary.introSourceSpanIds, listPreambleText: listBoundary.listPreambleText } : {}),
    semanticText,
    assignmentOperatorOrderValid,
    spuriousOperatorCount: orderedLines.filter((line) => /\bOUTPUT\b[^\n]*←/.test(line.text)).length,
    slotOwnershipValid,
    lineStructureValid,
    status: assignmentOperatorOrderValid && slotOwnershipValid && lineStructureValid
      ? "PASS_SOURCE_BOUND_PSEUDOCODE_COMPLETION"
      : "BLOCKED_PSEUDOCODE_COMPLETION_RECONSTRUCTION",
  };
}

function nestedMultipartSharedContexts({ question = null, geometry = null } = {}) {
  if (!question || !geometry) return [];
  const leaves = question.leafQuestions || [];
  const labelSpanIds = new Set(leaves.flatMap(leaf =>
    [leaf.hierarchyLabels?.part, leaf.hierarchyLabels?.subpart].flatMap(label => label?.sourceSpanIds || [])
  ));
  const groups = new Map();
  for (const leaf of leaves) {
    const match = String(leaf.id || "").match(/^(.*)-([A-Z])-([IVX]+)$/);
    if (!match) continue;
    const contextId = `${match[1]}-${match[2]}`;
    const group = groups.get(contextId) || { contextId, major: match[2], members: [] };
    group.members.push(leaf);
    groups.set(contextId, group);
  }
  return [...groups.values()].filter((group) => group.members.length >= 2).map((group) => {
    const memberTrace = group.members.flatMap((leaf) => leaf.questionLayoutBlocks || []).flatMap((block) => block.sourceTrace || []);
    const firstMemberPage = Math.min(...memberTrace.map((trace) => Number(trace.page)).filter(Number.isFinite));
    const firstMemberBlock = Math.min(...memberTrace.filter((trace) => Number(trace.page) === firstMemberPage).map((trace) => Number(trace.blockIndex)));
    const precedingLeaves = leaves.filter((leaf) => !group.members.includes(leaf)).map((leaf) => ({
      leaf,
      maxBlock: Math.max(-1, ...(leaf.questionLayoutBlocks || []).flatMap((block) => block.sourceTrace || [])
        .filter((trace) => Number(trace.page) === firstMemberPage).map((trace) => Number(trace.blockIndex))),
    })).filter((entry) => entry.maxBlock < firstMemberBlock);
    const previousBlock = Math.max(-1, ...precedingLeaves.map((entry) => entry.maxBlock));
    const page = (geometry.pages || []).find((entry) => Number(entry.pageNumber) === firstMemberPage);
    const items = (page?.items || []).filter((item) => Number(item.blockIndex) > previousBlock
      && Number(item.blockIndex) < firstMemberBlock
      && item.regionType === "content"
      && !labelSpanIds.has([firstMemberPage, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":"))
      && !/^\[\d+\]$/.test(compact(item.text))
      && compact(item.text).toLowerCase() !== `(${group.major.toLowerCase()})`);
    const lineGroups = new Map();
    for (const item of items) {
      const key = `${item.blockIndex}:${item.lineIndex}`;
      const line = lineGroups.get(key) || [];
      line.push(item);
      lineGroups.set(key, line);
    }
    const lines = [...lineGroups.values()].map((lineItems) => {
      lineItems.sort((left, right) => Number(left.x) - Number(right.x));
      return {
        pageNumber: firstMemberPage,
        blockIndex: Number(lineItems[0].blockIndex),
        lineIndex: Number(lineItems[0].lineIndex),
        sourceY: Math.max(...lineItems.map((item) => Number(item.y))),
        text: normalizePunctuation(lineItems.map((item) => item.text).join(" ")),
        sourceTrace: lineItems.map((item) => ({
          page: firstMemberPage,
          blockIndex: item.blockIndex,
          lineIndex: item.lineIndex,
          spanIndex: item.spanIndex,
          tokenIndex: item.tokenIndex,
          text: item.text,
        })),
      };
    }).sort((left, right) => Number(right.sourceY) - Number(left.sourceY));
    const text = normalizePunctuation(lines.map((line) => line.text).join(" "));
    return {
      contextId: group.contextId,
      normalizedLabel: `(${group.major.toLowerCase()})`,
      text,
      memberChildIds: group.members.map((leaf) => leaf.id),
      sourcePages: text ? [firstMemberPage] : [],
      sourceSpanIds: lines.flatMap((line) => line.sourceTrace.map((trace) => [
        trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex,
      ].join(":"))),
      sourceBoundary: { previousLeafMaxBlockIndex: previousBlock, firstNestedChildBlockIndex: firstMemberBlock },
      sourceOwnedTextCoverageValid: Boolean(text),
      status: text ? "PASS_SOURCE_BOUND_SHARED_CONTEXT" : "BLOCKED_SHARED_CONTEXT_NOT_FOUND",
    };
  }).filter((context) => context.text);
}

function moduleTableFromGeometry(geometry, headerBlock) {
  const { lines } = geometryLineGroups(geometry, headerBlock.page);
  const headerTrace = headerBlock.sourceTrace?.[0];
  const headerLine = lines.find((line) => line.blockIndex === Number(headerTrace?.blockIndex)
    && /\bmodule\b/i.test(line.text)) || null;
  if (!headerLine) return null;
  const descriptionHeader = lines.find((line) => line.blockIndex === headerLine.blockIndex
    && /\bdescription\b/i.test(line.text));
  const headerLines = lines.filter((line) => line.blockIndex === headerLine.blockIndex);
  const header = {
    labels: ["Module", "Description"],
    text: normalizePunctuation(headerLines.map((line) => line.text).join(" ")),
    sourceSpanIds: headerLines.flatMap(traceIdsForLine),
    bbox: headerLines.reduce((bbox, line) => mergeBbox(bbox, line.bbox), null),
  };
  const descriptionHeaderX = descriptionHeader?.xMin || headerLine.xMax;
  const headerTraces = headerLines.flatMap((line) => line.sourceTrace || []);
  const headerColumnTraces = [
    headerTraces.filter((trace) => Number(trace.x) < Number(descriptionHeaderX)),
    headerTraces.filter((trace) => Number(trace.x) >= Number(descriptionHeaderX)),
  ];
  header.columnSourceSpanIds = headerColumnTraces.map((traces) => [
    ...new Set(traces.map((trace) => [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex].join(":"))),
  ]);
  header.columnBboxes = headerColumnTraces.map((traces) => traces.reduce((bbox, trace) => mergeBbox(bbox, trace.bbox), null));
  const names = lines.filter((line) => {
    const match = line.text.match(/^([A-Za-z][A-Za-z0-9_]*)\(\)/);
    return match && line.sourceY < headerLine.sourceY && line.xMin < descriptionHeaderX - 30;
  }).map((line) => ({ ...line, name: line.text.match(/^([A-Za-z][A-Za-z0-9_]*\(\))/)[1] }))
    .sort((left, right) => right.sourceY - left.sourceY);
  if (!names.length) return null;
  const descriptionLeft = Math.max(...names.map((name) => name.xMin)) + 40;
  const descriptionLines = lines.filter((line) => line.sourceY < headerLine.sourceY
    && line.xMin >= descriptionLeft
    && line.blockIndex !== headerLine.blockIndex);
  const rows = names.map((name, index) => {
    const nextNameBlockIndex = names[index + 1]?.blockIndex;
    const lastOwnedBlockIndex = nextNameBlockIndex === undefined ? name.blockIndex + 1 : nextNameBlockIndex - 1;
    const ownedLines = descriptionLines.filter((line) => line.blockIndex >= name.blockIndex && line.blockIndex <= lastOwnedBlockIndex)
      .sort((left, right) => right.sourceY - left.sourceY);
    const items = [];
    for (const line of ownedLines) {
      const bullet = line.text.match(/^([•○])\s*(.*)$/u);
      if (bullet) {
        items.push({ marker: bullet[1], text: bullet[2] });
      } else if (items.length) {
        items.at(-1).text = normalizePunctuation(`${items.at(-1).text} ${line.text}`);
      } else {
        items.push({ marker: null, text: line.text });
      }
    }
    const rowBbox = [name, ...ownedLines].reduce((bbox, line) => mergeBbox(bbox, line.bbox), null);
    const moduleSourceSpanIds = traceIdsForLine(name);
    const descriptionSourceSpanIds = ownedLines.flatMap(traceIdsForLine);
    const moduleBbox = name.bbox || null;
    const descriptionBbox = ownedLines.reduce((bbox, line) => mergeBbox(bbox, line.bbox), null);
    const descriptionText = items.map((item) => `${item.marker || ""} ${item.text}`.trim()).join(" ");
    return {
      moduleName: name.name,
      items,
      cells: [
        { role: "MODULE", text: name.name, sourceSpanIds: moduleSourceSpanIds, bbox: moduleBbox },
        { role: "DESCRIPTION", text: descriptionText, sourceSpanIds: descriptionSourceSpanIds, bbox: descriptionBbox, nestedItems: items },
      ],
      moduleSourceSpanIds,
      descriptionSourceSpanIds,
      moduleBbox,
      descriptionBbox,
      sourceSpanIds: [...moduleSourceSpanIds, ...descriptionSourceSpanIds],
      bbox: rowBbox,
      semanticText: `${name.name}: ${descriptionText}`,
    };
  });
  const regionBbox = [headerLine, descriptionHeader, ...rows.map((row) => ({ bbox: row.bbox }))]
    .reduce((bbox, line) => mergeBbox(bbox, line?.bbox), null);
  return {
    kind: "MODULE_DESCRIPTION_TABLE",
    pageNumber: Number(headerBlock.page),
    headerText: header.text || "Module Description",
    header,
    rows,
    rowCount: rows.length,
    sourceSpanIds: [...header.sourceSpanIds, ...rows.flatMap((row) => row.sourceSpanIds || [])],
    regionBbox,
    cropBbox: regionBbox,
    semanticText: `Module Description. ${rows.map((row) => row.semanticText).join(" ")}`,
    rowOwnershipValid: rows.every((row) => row.moduleName && row.items.length > 0),
  };
}

function blockCenterInsideRegion(block, region) {
  if (!block?.bbox || !region?.regionBbox || Number(block.page) !== Number(region.pageNumber)) return false;
  const centerY = (Number(block.bbox.yMin) + Number(block.bbox.yMax)) / 2;
  return centerY >= Number(region.regionBbox.yMin) - 2 && centerY <= Number(region.regionBbox.yMax) + 2;
}

function linearizeSourceLayout({ blocks = [], responseAreas = [], geometry = null } = {}) {
  const pseudocodeCompletion = pseudocodeCompletionFromGeometry({
    blocks,
    responseAreas,
    geometry,
  });
  const moduleTables = [];
  blocks.forEach((block) => {
    if (/\bmodule\s+description\b/i.test(compact(block.text))) {
      const table = moduleTableFromGeometry(geometry, block);
      if (table) moduleTables.push(table);
    }
  });
  const output = [];
  let listItemCount = 0;
  let orphanContinuationCount = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const table = moduleTables.find((candidate) => blockCenterInsideRegion(block, candidate));
    if (table) {
      if (!output.includes(table.semanticText)) output.push(table.semanticText);
      continue;
    }
    if (block.type === "list") {
      const items = (block.items || []).map((item) => normalizePunctuation(item)).filter(Boolean);
      let consumed = 0;
      while (index + consumed + 1 < blocks.length) {
        const continuation = blocks[index + consumed + 1];
        const indentedContinuation = continuation?.type === "paragraph"
          && Number(continuation.page) === Number(block.page)
          && Number(continuation.bbox?.xMin) > Number(block.bbox?.xMin) + 10
          && Number(continuation.bbox?.yMin) <= Number(block.bbox?.yMax) + 20;
        if (!indentedContinuation) break;
        if (!items.length) orphanContinuationCount += 1;
        else items[items.length - 1] = normalizePunctuation(`${items.at(-1)} ${continuation.text}`);
        consumed += 1;
      }
      index += consumed;
      listItemCount += items.length;
      output.push(items.map((item) => `• ${item}`).join(" "));
      continue;
    }
    const text = normalizePunctuation(block.text || (block.lines || []).map((line) => line.text).join(" "));
    if (text) output.push(text);
  }
  const unresolvedModuleTableCount = blocks.filter((block) => /\bmodule\s+description\b/i.test(compact(block.text))).length - moduleTables.length;
  const tableRowOwnershipValid = unresolvedModuleTableCount === 0 && moduleTables.every((table) => table.rowOwnershipValid);
  const nonCodeText = normalizePunctuation((blocks || []).filter((block) => block.type !== "code")
    .map((block) => block.text || (block.lines || []).map((line) => line.text).join(" ")).join(" "));
  const text = pseudocodeCompletion
    ? normalizePunctuation([
      pseudocodeCompletion.introText || nonCodeText,
      pseudocodeCompletion.listPreambleText,
      pseudocodeDisplayText(pseudocodeCompletion),
    ].filter(Boolean).join(" "))
    : normalizePunctuation(output.join(" "));
  const pseudocodeCompletionValid = !pseudocodeCompletion || pseudocodeCompletion.status === "PASS_SOURCE_BOUND_PSEUDOCODE_COMPLETION";
  return {
    text,
    listItemCount,
    orphanContinuationCount,
    moduleTables,
    moduleTableCount: moduleTables.length,
    moduleRowCount: moduleTables.reduce((sum, table) => sum + table.rowCount, 0),
    unresolvedModuleTableCount,
    listItemReadingOrderValid: orphanContinuationCount === 0,
    tableRowOwnershipValid,
    pseudocodeCompletion,
    pseudocodeCompletionCount: pseudocodeCompletion ? 1 : 0,
    pseudocodeCompletionValid,
    textSemanticStatus: tableRowOwnershipValid && orphanContinuationCount === 0 && pseudocodeCompletionValid
      ? "TEXT_SEMANTICALLY_SAFE_BUT_STRUCTURE_LOSSY"
      : "TEXT_SEMANTICALLY_CORRUPTED_USE_VISUAL_SOURCE",
  };
}

module.exports = {
  hasPseudocodeCompletionPrompt,
  linearizeSourceLayout,
  moduleTableFromGeometry,
  nestedMultipartSharedContexts,
  normalizePunctuation,
  pseudocodeCompletionFromGeometry,
  structuredRegionExtent,
};

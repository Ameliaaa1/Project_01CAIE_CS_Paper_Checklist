const { isSourceMarkAllocation } = require("./sourceMarkAllocation");
const { expressionGridFromGeometry, pseudocodeDisplayText } = require("./pseudocodeExpressionGrid");
const { isPrintedPseudocodeSlotPrefix } = require("./pdfGeometry");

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
      && isSourceMarkAllocation(item, page.items, page.width)) continue;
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

function physicalY(trace) {
  return (trace.bbox.yMin + trace.bbox.yMax) / 2;
}

function codeRowCenter(traces) {
  const centers = traces.filter(trace => trace.text !== "←").map(physicalY).sort((a, b) => a - b);
  return centers[Math.floor(centers.length / 2)] ?? physicalY(traces[0]);
}

function numberedRowPrefix(line) {
  const [number, body] = line?.sourceTrace || [];
  if (!/^(?:\d|O)\d$/.test(number?.text || "") || !body
    || !Number.isFinite(number.width) || number.width <= 0
    || body.bbox.xMin - number.bbox.xMax < number.width * 0.35) return null;
  return { number: Number(number.text.replace(/^O/, "0")), rail: number.x, x: body.x, width: number.width };
}

function codeIndentation(lines) {
  const prefixes = lines.map(numberedRowPrefix);
  const numbered = prefixes.filter(Boolean);
  const numberedCode = numbered.length >= 3 && numbered.every((prefix, index) => index === 0
    || prefix.number === numbered[index - 1].number + 1 && Math.abs(prefix.rail - numbered[index - 1].rail) <= 3);
  const base = Math.min(...(numberedCode ? numbered.map(prefix => prefix.x) : lines.map(line => line.xMin)));
  return lines.map((line, index) => {
    const prefix = numberedCode ? prefixes[index] : null;
    const charPairWidth = numberedCode ? numbered[0].width : 13;
    return {
      indentLevel: Math.max(0, Math.round(((prefix?.x ?? line.xMin) - base) / charPairWidth)),
      ...(prefix && { printedLineNumber: prefix.number }),
    };
  });
}

function formattedCodeText(line) {
  const indent = "  ".repeat(line.indentLevel || 0);
  if (!Number.isInteger(line.printedLineNumber)) return `${indent}${line.text}`;
  return line.text.replace(/^((?:\d|O)\d)\s+/, `$1 ${indent}`);
}

function assignmentDrawingForRow(traces, drawings, writableIds) {
  if (!traces.length || traces.some(trace => trace.text === "←")) return null;
  const candidates = (drawings || []).filter(drawing => {
    if (!leftAssignmentDrawing(drawing)) return false;
    const [left, top, right, bottom] = drawing.rect;
    const y = (top + bottom) / 2;
    const row = traces.filter(trace => y >= trace.bbox.yMin + 1 && y <= trace.bbox.yMax - 1
      && ["content", "answer_line"].includes(trace.regionType));
    if (row.some(trace => trace.bbox.xMin < right - 1 && trace.bbox.xMax > left + 1)) return false;
    const lhs = row.filter(trace => trace.bbox.xMax <= left + 1);
    const rhs = row.filter(trace => trace.bbox.xMin >= right - 1);
    return lhs.length > 0 && rhs.length > 0 && lhs.at(-1).sourceGeometryVerified === true
      && rhs[0].sourceGeometryVerified === true
      && left - lhs.at(-1).bbox.xMax <= 24 && rhs[0].bbox.xMin - right <= 24
      && assignmentTarget(lhs, writableIds);
  });
  return candidates.length === 1 ? candidates[0] : null;
}

function coalesceCodeRows(codeLines, geometry, writableIds) {
  const byPage = new Map((geometry.pages || []).map(page => [Number(page.pageNumber), page.drawings]));
  const groups = [];
  for (const line of codeLines) {
    if (!line.sourceTrace?.length) continue;
    const center = codeRowCenter(line.sourceTrace);
    const sameRow = groups.find(group => group.page === line.pageNumber && Math.abs(group.center - center) <= 2.5
      && group.lines.every(entry => entry.sourceTrace.every(trace => trace.sourceGeometryVerified === true))
      && line.sourceTrace.every(trace => trace.sourceGeometryVerified === true)
      && group.lines.some(entry => {
        const gap = Math.max(entry.xMin - line.xMax, line.xMin - entry.xMax);
        return gap >= -0.75 && gap <= 32;
      }));
    if (sameRow) sameRow.lines.push(line);
    else groups.push({ page: line.pageNumber, center, lines: [line] });
  }
  return groups.sort((a, b) => a.page - b.page || a.center - b.center).map(({ page, lines }) => {
    if (lines.length === 1 && lines[0].sourceTrace.some(trace => trace.sourceGeometryVerified !== true)) return lines[0];
    const sourceTrace = lines.flatMap(line => line.sourceTrace).sort((a, b) => a.x - b.x);
    const drawing = assignmentDrawingForRow(sourceTrace, byPage.get(page), writableIds);
    const drawingOperator = drawing ? {
      drawingId: drawing.drawingId,
      pageNumber: page,
      text: "←",
      bbox: { xMin: drawing.rect[0], yMin: drawing.rect[1], xMax: drawing.rect[2], yMax: drawing.rect[3] },
    } : null;
    const starts = sourceTrace.map(trace => trace.bbox.xMin);
    return {
      ...lines[0], sourceTrace,
      xMin: Math.min(...starts),
      xMax: Math.max(...sourceTrace.map(trace => trace.bbox.xMax)),
      bbox: sourceTrace.reduce((bounds, trace) => mergeBbox(bounds, trace.bbox), null),
      ...(drawingOperator ? { drawingOperator } : {}),
    };
  });
}

function verifiedCompletionOwnership(orderedLines, responseAreas, geometry) {
  const writableSpanIds = new Set(responseAreas.filter(area => area.source?.sourceGeometryVerified === true)
    .flatMap(area => area.source.sourceSpanIds || []));
  const uniqueNativeSpans = new Map();
  for (const page of geometry.pages || []) {
    for (const item of page.items || []) {
      const spanId = traceSpanKey({ ...item, page: page.pageNumber });
      uniqueNativeSpans.set(spanId, uniqueNativeSpans.has(spanId) || item.sourceGeometryVerified !== true ? null : item);
    }
  }
  const boundTraces = trace => {
    const spanId = traceSpanKey(trace);
    const native = uniqueNativeSpans.get(spanId);
    return native != null && native.text === trace.text && native.regionType === trace.regionType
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
    const terminal = traces.at(-1);
    if (terminal.regionType === "answer_line" && line.slotIds.length === 1) {
      const prefix = traces.slice(0, -1);
      if (isPrintedPseudocodeSlotPrefix(
        prefix.map(trace => uniqueNativeSpans.get(traceSpanKey(trace))),
        uniqueNativeSpans.get(traceSpanKey(terminal)),
      )) claim(prefix);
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

function boundPseudocodeIntroduction(blocks, lines, geometry) {
  const layoutIds = new Set(blocks.flatMap(block => (block.sourceTrace || []).map(traceSpanKey)));
  const selectedPages = new Set(lines.map(line => line.pageNumber));
  const verifiedIds = new Set((geometry.pages || []).filter(page => selectedPages.has(page.pageNumber))
    .flatMap(page => (page.items || []).filter(item => item.sourceGeometryVerified === true)
      .map(item => traceSpanKey({ ...item, page: page.pageNumber }))));
  const listIds = new Set();
  let list = null;
  let previous = null;
  for (const block of blocks) {
    const continuation = list && block.type === "paragraph" && block.page === list.page
      && block.bbox?.xMin > list.bbox?.xMin + 8
      && block.bbox?.yMin <= previous?.bbox?.yMax + 28;
    if (block.type === "list" || continuation) {
      if (block.type === "list") list = block;
      for (const trace of block.sourceTrace || []) listIds.add(traceSpanKey(trace));
    } else list = null;
    previous = block;
  }
  const sourceRows = [];
  const displayRows = [];
  const introSourceSpanIds = [];
  for (const line of lines) {
    const prose = [];
    const display = [];
    for (const item of line.sourceTrace) {
      const spanId = traceSpanKey(item);
      if (item.regionType === "answer_line" || !verifiedIds.has(spanId)) return null;
      if (!layoutIds.has(spanId)) {
        // The leaf layout excludes its printed hierarchy markers. A marker
        // may fall midway through the native reading order on a shared row.
        if (/^\d{1,2}$|^\([a-zivx]{1,4}\)$/i.test(item.text) && item.x <= line.xMin + 2) continue;
        if (!/[a-z0-9]/i.test(item.text)) continue;
        return null;
      }
      display.push(item.text);
      if (listIds.has(spanId)) continue;
      prose.push(item.text);
      introSourceSpanIds.push(spanId);
    }
    if (prose.length) sourceRows.push(prose.join(" "));
    if (display.length) displayRows.push(display.join(" "));
  }
  if (!introSourceSpanIds.length) return null;
  return {
    introText: normalizePunctuation(sourceRows.join(" ")),
    introSourceSpanIds,
    introDisplayText: normalizePunctuation(displayRows.join(" ")),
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
  const sourceAreaBySpan = new Map(responseAreas.flatMap(area => (
    area.source?.sourceSpanIds || []).map(id => [id, area])));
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
  const expressionLines = grid?.rows.map(({ expression }) => selectedLines.find((line) => {
    const { xMin, xMax, yMin, yMax } = expression.bbox;
    const visible = line.sourceTrace.filter((trace) => trace.regionType === "content" || trace.regionType === "answer_line");
    return visible.length === expression.sourceSpanIds.length
      && visible.every((trace) => expression.sourceSpanIds.includes(traceSpanKey(trace)))
      && line.sourceTrace.every((trace) => trace.bbox.xMin > xMin && trace.bbox.xMax < xMax
        && trace.bbox.yMin > yMin && trace.bbox.yMax < yMax);
  }));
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
  if (!expressionGrid && promptLineIndex >= 0) {
    const codeSpans = new Set(blocks.filter(block => block.type === "code")
      .flatMap(block => (block.sourceTrace || []).map(traceSpanKey)));
    const printedCodeStart = /^(?:\d+\s+(?:FOR|DECLARE|INPUT|OUTPUT)\b|(?:FUNCTION|PROCEDURE)\s+[A-Za-z_]\w*\s*\(|DECLARE\s+[A-Za-z_]\w*\s*:)/;
    const printedStart = codeCandidateLines.slice(0, firstCodeIndex).findIndex(line => printedCodeStart.test(line.text)
      && (!hasRoutineHeader || /^(?:FUNCTION|PROCEDURE)\s+[A-Za-z_]\w*\s*\(/.test(line.text))
      && line.sourceTrace.every(trace => trace.sourceGeometryVerified && (codeSpans.has(traceSpanKey(trace)) || trace.regionType === "answer_line")));
    if (printedStart >= 0) firstCodeIndex = printedStart;
  }
  const absoluteCodeIndex = (promptLineIndex >= 0 ? promptLineIndex + 1 : 0) + firstCodeIndex;
  const listBoundary = !expressionGrid && verifiedListBeforeCode(blocks, selectedLines, absoluteCodeIndex, sourceAreaByKey, geometry);
  const introLines = expressionGrid
    ? selectedLines.filter(line => line.pageNumber < expressionGrid.pageNumber
      || (line.pageNumber === expressionGrid.pageNumber && line.bbox.yMax < expressionGrid.header.expression.bbox.yMin))
    : selectedLines.slice(0, listBoundary?.preambleStart ?? absoluteCodeIndex);
  const boundIntroduction = boundPseudocodeIntroduction(blocks, introLines, geometry);
  const introText = normalizePunctuation(introLines.map(line => line.text).join(" "))
    .replace(/^\d+\s+(?:\([a-z]+\)\s+)?/i, "")
    .replace(/^\([a-z]+\)\s+/i, "")
    .trim();
  const codeLines = expressionGrid ? expressionLines : coalesceCodeRows(
    selectedLines.slice(listBoundary?.codeStart ?? absoluteCodeIndex), geometry, sourceAreaBySpan,
  );
  const indentByLine = codeIndentation(codeLines);
  let slotNumber = 0;
  const responseSlots = [];
  const orderedLines = codeLines.map((line, index) => {
    const key = traceLineKey({ page: line.pageNumber, blockIndex: line.blockIndex, lineIndex: line.lineIndex });
    const sourceArea = sourceAreaByKey.get(key) || null;
    // Classify separators against the printed line. Keep offsets separate from
    // the projected tokens so this check cannot change spacing or slot text.
    function printedSeparators() {
      const admitted = new Set();
      const traces = line.sourceTrace;
      if (!traces.some((t) => t.regionType === "glyph_noise" && t.text === ",")) return admitted;
      if (traces.some((t) => !t.sourceGeometryVerified || !Number.isFinite(t.x) || !Number.isFinite(t.width))) return admitted;
      let source = "";
      const commaAt = new Map();
      for (const [i, trace] of traces.entries()) {
        const previous = traces[i - 1];
        if (previous && Math.abs(trace.x - previous.bbox.xMax) > 0.25) source += " ";
        if (trace.text === "," && trace.regionType === "glyph_noise") {
          const { spanIndex, tokenIndex } = trace;
          const id = traceSpanKey(trace);
          if (Number.isInteger(spanIndex) && Number.isInteger(tokenIndex)
            && traces.filter((t) => traceSpanKey(t) === id).length === 1) {
            commaAt.set(source.length, id);
          }
        }
        source += trace.regionType === "answer_line" ? " _ " : trace.text;
      }

      // Quoted strings and comments each occupy one lexical token, even
      // when the PDF divides their printed characters across several traces.
      const lexeme = /\/\/.*|"(?:\\.|""|[^"\\])*"|'(?:\\.|''|[^'\\])*'|(["'].*)|[A-Za-z_]\w*|\d+(?:\.\d+)?|<>|!=|<=|>=|<-|\S/g;
      const words = [...source.matchAll(lexeme)];
      const comment = words.findIndex(([word]) => word.startsWith("//"));
      if (comment >= 0) words.length = comment;
      if (/^\d+$/.test(words[0]?.[0]) && /^\w/.test(words[1]?.[0] || "")) words.shift();
      const identifier = /^[A-Za-z_]\w*$/;
      const listCommand = /^(?:OUTPUT|INPUT|READFILE|WRITEFILE|GETRECORD|PUTRECORD|SEEK)$/i;
      const keyword = /^(?:IF|THEN|ELSE|ELSEIF|ENDIF|WHILE|ENDWHILE|DO|REPEAT|UNTIL|FOR|TO|STEP|NEXT|CASE|OF|OTHERWISE|ENDCASE|DECLARE|CONSTANT|CALL|RETURN|RETURNS|PROCEDURE|ENDPROCEDURE|FUNCTION|ENDFUNCTION|PUBLIC|PRIVATE|OPENFILE|CLOSEFILE|BYREF|BYVAL|NOT)$/i;
      const binary = /^(?:[+−–*/%&=<>:^.←⇐-]|<>|!=|<=|>=|<-|DIV|MOD|AND|OR)$/i;
      const isName = (word) => identifier.test(word) && !keyword.test(word) && !listCommand.test(word) && !binary.test(word);

      // Examine one statement list or one bracketed argument list. A return
      // type or a loop clause after its closing bracket belongs to its caller.
      function inspectList(start, close) {
        const delimiters = [];
        const nested = [];
        let allowsComma = true;
        let needsOperand = true;
        let previousWord = "";
        for (let i = start; i < words.length; i += 1) {
          const match = words[i];
          // An unterminated literal owns the rest of this physical line.
          if (match[1] !== undefined) return [];
          const word = match[0];
          if (word === ")" || word === "]") {
            if (needsOperand && !(allowsComma && previousWord === "(")) return [];
            if (!nested.length) return word === close ? delimiters : [];
            const frame = nested.pop();
            if (word !== frame.close) return [];
            allowsComma = frame.allowsComma;
            needsOperand = false;
          } else if (word === "(" || word === "[") {
            if (!needsOperand && !isName(previousWord) && previousWord !== ")" && previousWord !== "]") return [];
            nested.push({ close: word === "(" ? ")" : "]", allowsComma });
            allowsComma = !needsOperand;
            needsOperand = true;
          } else if (word === ",") {
            if (needsOperand || !allowsComma) return [];
            if (!nested.length && commaAt.has(match.index)) delimiters.push(commaAt.get(match.index));
            needsOperand = true;
          } else if (needsOperand && /^(?:[+−–-]|NOT|BYREF|BYVAL)$/i.test(word)) {
            continue;
          } else if (binary.test(word)) {
            if (needsOperand) return [];
            needsOperand = true;
          } else {
            if (!needsOperand || !(isName(word) || /^(?:\d+(?:\.\d+)?|".*"|'.*')$/.test(word))) return [];
            needsOperand = false;
          }
          previousWord = word;
        }
        // The frozen line may end at a printed continuation comma.
        if (words.at(-1)?.[0] === "," && comment < 0) return delimiters;
        return !close && !nested.length && !needsOperand ? delimiters : [];
      }

      if (words.length && listCommand.test(words[0][0])) {
        for (const id of inspectList(1, null)) admitted.add(id);
      }
      for (let i = 1; i < words.length; i += 1) {
        const opening = words[i][0];
        if (opening !== "(" && opening !== "[") continue;
        const callee = words[i - 1][0];
        const lead = words[i - 2]?.[0];
        if (!isName(callee)) continue;
        if (lead && !binary.test(lead) && !listCommand.test(lead)
          && !/^(?:[(\[,]|IF|ELSEIF|WHILE|UNTIL|RETURN|CALL|PROCEDURE|FUNCTION|TO|STEP|CASE|OF|NOT)$/i.test(lead)) continue;
        for (const id of inspectList(i + 1, opening === "(" ? ")" : "]")) admitted.add(id);
      }
      return admitted;
    }
    const separatorIds = printedSeparators();
    const items = line.sourceTrace.filter(item => ["content", "answer_line"].includes(item.regionType)
      || (item.regionType === "glyph_noise" && item.text === "," && item.sourceGeometryVerified === true
        && separatorIds.has(traceSpanKey(item))));
    const tokens = [];
    const slotIds = [];
    let drawingInserted = false;
    for (const item of items) {
      if (!drawingInserted && line.drawingOperator && item.bbox.xMin >= line.drawingOperator.bbox.xMax - 1) {
        tokens.push(line.drawingOperator.text);
        drawingInserted = true;
      }
      if (item.regionType === "answer_line") {
        slotNumber += 1;
        const slotId = `PSEUDOCODE_SLOT_${String(slotNumber).padStart(2, "0")}`;
        slotIds.push(slotId);
        tokens.push(slotId.replace("PSEUDOCODE_SLOT_", "[BLANK_").concat("]"));
        const slotArea = sourceAreaBySpan.get(traceSpanKey(item)) || sourceArea;
        responseSlots.push({
          slotId,
          ordinal: slotNumber,
          semanticType: "PSEUDOCODE_INLINE_COMPLETION",
          sourceResponseAreaId: slotArea?.id || null,
          pageNumber: Number(line.pageNumber),
          sourceAnchor: {
            blockIndex: item.blockIndex,
            lineIndex: item.lineIndex,
            spanIndex: item.spanIndex,
            ...(expressionGrid ? { sourceSpanId: traceSpanKey(item) } : {}),
            // Keep the PDF-native bottom-left anchor for the Formal IR
            // transform. The public response-area bbox is renderer-facing
            // top-left geometry and must not be reused as the raw anchor.
            bbox: slotArea?.source?.bboxBottomLeft || slotArea?.bbox || null,
            coordinateSpace: "PDF_POINTS",
            origin: slotArea?.source?.bboxBottomLeft
              ? "BOTTOM_LEFT"
              : (slotArea?.source?.geometryOrigin || "TOP_LEFT"),
          },
        });
      } else {
        tokens.push(item.text);
      }
    }
    const text = normalizePunctuation(tokens.join(" "));
    return {
      lineNumber: index + 1,
      ...indentByLine[index],
      text,
      fixedText: text.replace(/\[BLANK_\d+\]/g, "").replace(/\s+/g, " ").trim(),
      slotIds,
      ...(drawingInserted ? { drawingOperator: line.drawingOperator } : {}),
      sourceTrace: line.sourceTrace,
      bbox: line.bbox,
    };
  }).filter((line) => line.text);
  const semanticText = orderedLines.map(formattedCodeText).join("\n");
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
    ...(boundIntroduction || {}),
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
      && !isSourceMarkAllocation(item, page.items, Number(page.width))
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

function candidateCodeBlock(lines, page) {
  const sourceTrace = lines.flatMap(line => line.sourceTrace || []);
  return {
    type: "code",
    role: "SOURCE_BOUND_PSEUDOCODE",
    page,
    sourceTrace,
    bbox: lines.reduce((box, line) => mergeBbox(box, line.bbox), null),
    text: lines.map(formattedCodeText).join("\n"),
    lines: lines.map(line => ({ ...line, page })),
    classificationReason: "VERIFIED_PHYSICAL_PSEUDOCODE_ROWS",
  };
}

function candidateLayoutText(blocks) {
  return (blocks || []).map(block => block.type === "list"
    ? (block.items || []).map(item => `• ${item}`).join("\n")
    : block.text || "").filter(Boolean).join("\n");
}

function replaceProvenCodeBlocks(blocks, replacements) {
  const sourceReplacement = new Map();
  for (const code of replacements) {
    for (const trace of code.sourceTrace) sourceReplacement.set(traceSpanKey(trace), code);
  }
  const present = new Set();
  const rebuilt = blocks.flatMap(block => {
    const traces = block.sourceTrace || [];
    if (!traces.some(trace => sourceReplacement.has(traceSpanKey(trace)))) return [block];
    const groups = [];
    for (const trace of traces) {
      const replacement = sourceReplacement.get(traceSpanKey(trace)) || null;
      const key = replacement || traceLineKey(trace);
      const previous = groups.at(-1);
      if (key === previous?.key) previous.traces.push(trace);
      else groups.push({ key, replacement, traces: [trace] });
    }
    return groups.flatMap(({ replacement, traces: sourceTrace }) => {
      if (replacement) {
        if (present.has(replacement)) return [];
        present.add(replacement);
        return [replacement];
      }
      const sourceText = normalizePunctuation(sourceTrace.map(trace => trace.text).join(" "));
      const bbox = sourceTrace.reduce((bounds, trace) => mergeBbox(bounds, trace.bbox), null);
      if (block.type === "code") {
        const originalLine = block.lines?.find(line => line.sourceTrace?.some(trace => traceLineKey(trace) === traceLineKey(sourceTrace[0])));
        return [candidateCodeBlock([{ ...originalLine, text: sourceText, sourceTrace, bbox }], block.page)];
      }
      return [{ ...block, sourceTrace, text: sourceText, bbox }];
    });
  });
  if (present.size !== replacements.length) return null;
  const grouped = [];
  for (const block of rebuilt) {
    const previous = grouped.at(-1);
    const previousNumber = previous?.lines?.at(-1)?.printedLineNumber;
    const nextNumber = block.lines?.[0]?.printedLineNumber;
    if (previous?.type === "code" && block.type === "code" && previous.page === block.page
      && Number.isInteger(previousNumber) && nextNumber === previousNumber + 1) {
      grouped[grouped.length - 1] = candidateCodeBlock([...previous.lines, ...block.lines], block.page);
    } else grouped.push(block);
  }
  return grouped;
}

function projectCandidatePseudocode({ blocks = [], ast = null, geometry = null } = {}) {
  if (!Array.isArray(blocks) || !blocks.length || !geometry || ast?.expressionGrid) return null;
  const replacements = [];
  if (ast?.orderedLines?.length) {
    const perPage = new Map();
    for (const line of ast.orderedLines) {
      const page = line.sourceTrace?.[0]?.page;
      if (!Number.isInteger(page) || !line.sourceTrace.every(trace => trace.page === page)) return null;
      const rows = perPage.get(page) || [];
      rows.push(line);
      perPage.set(page, rows);
    }
    for (const [page, rows] of perPage) replacements.push(candidateCodeBlock(rows, page));
  } else {
    const codeBlocks = blocks.filter(block => block.type === "code");
    if (!codeBlocks.length) return null;
    const traces = blocks.filter(block => ["code", "paragraph"].includes(block.type)).flatMap(block => block.sourceTrace || []);
    const scopes = new Set(traces.map(traceSpanKey));
    const originalRows = new Map(codeBlocks.flatMap(block => block.lines || []).flatMap(line =>
      (line.sourceTrace || []).map(trace => [traceSpanKey(trace), line])));
    const pages = [...new Set(traces.map(trace => trace.page))];
    const sourceLines = pages.flatMap(pageNumber => geometryLineGroups(geometry, pageNumber).lines)
      .map(line => {
        const sourceTrace = line.sourceTrace.filter(trace => scopes.has(traceSpanKey(trace)));
        const bbox = sourceTrace.reduce((bounds, trace) => mergeBbox(bounds, trace.bbox), null);
        return { ...line, sourceTrace, bbox, xMin: bbox?.xMin, xMax: bbox?.xMax };
      }).filter(line => line.sourceTrace.length);
    for (const row of coalesceCodeRows(sourceLines, geometry, new Set())) {
      // A verified native assignment may be inside a flowchart box or a
      // branch far from the nearest text block classified as code.
      if (!row.drawingOperator) continue;
      const traces = row.sourceTrace;
      const drawing = row.drawingOperator;
      const next = traces.findIndex(trace => trace.bbox.xMin >= drawing.bbox.xMax - 1);
      if (next <= 0) continue;
      const text = normalizePunctuation([
        ...traces.slice(0, next).map(trace => trace.text), drawing.text, ...traces.slice(next).map(trace => trace.text),
      ].join(" "));
      const originalLine = row.sourceTrace.map(trace => originalRows.get(traceSpanKey(trace))).find(Boolean);
      replacements.push(candidateCodeBlock([{ ...originalLine, ...row, text }], row.pageNumber));
    }
  }
  if (!replacements.length) return null;
  const layout = replaceProvenCodeBlocks(blocks, replacements);
  return layout ? { text: candidateLayoutText(layout), blocks: layout } : null;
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
      pseudocodeCompletion.introDisplayText || pseudocodeCompletion.introText || nonCodeText,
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
  leftAssignmentDrawing,
  linearizeSourceLayout,
  moduleTableFromGeometry,
  nestedMultipartSharedContexts,
  normalizePunctuation,
  projectCandidatePseudocode,
  pseudocodeCompletionFromGeometry,
  structuredRegionExtent,
};

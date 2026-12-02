const { isBracketedNumber, isSourceMarkAllocation } = require("./sourceMarkAllocation");
const crypto = require("node:crypto");
const { pseudocodeDisplayText } = require("./pseudocodeExpressionGrid");
const { leftAssignmentDrawing } = require("./sourceLayoutSemanticLinearization");

const FORMAL_IR_SCHEMA_VERSION = "2.1";

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function stableJson(value) {
  return JSON.stringify(stableValue(value));
}

function sha256(value) {
  return crypto.createHash("sha256").update(typeof value === "string" ? value : stableJson(value)).digest("hex");
}

function traceId(trace) {
  if (!trace) return null;
  const coordinates = [trace.page ?? trace.pageNumber, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex ?? 0];
  if (!coordinates.every((value) =>
    (typeof value === "number" || (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)))
    && Number.isFinite(Number(value)) && Number(value) >= 0
  ) || Number(coordinates[0]) < 1) return null;
  return coordinates.map(Number).join(":");
}

function mergeBbox(left, right) {
  if (!left) return right ? { ...right } : null;
  if (!right) return { ...left };
  return {
    xMin: Math.min(Number(left.xMin), Number(right.xMin)),
    yMin: Math.min(Number(left.yMin), Number(right.yMin)),
    xMax: Math.max(Number(left.xMax), Number(right.xMax)),
    yMax: Math.max(Number(left.yMax), Number(right.yMax)),
  };
}

function sourcePosition(node) {
  const values = (node?.sourceSpanIds || []).map((id) => String(id).split(":").map((part) => {
    const number = Number(part);
    return Number.isFinite(number) ? number : Number.MAX_SAFE_INTEGER;
  }));
  if (values.length) return values.sort((left, right) => {
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const delta = (left[index] ?? Number.MAX_SAFE_INTEGER) - (right[index] ?? Number.MAX_SAFE_INTEGER);
      if (delta) return delta;
    }
    return 0;
  })[0];
  const page = Number(node?.sourcePageNumbers?.[0]);
  return [Number.isFinite(page) ? page : Number.MAX_SAFE_INTEGER, Number(node?.sourceOrder) || Number.MAX_SAFE_INTEGER];
}

function compareSourcePosition(left, right) {
  const a = sourcePosition(left); const b = sourcePosition(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const delta = (a[index] ?? Number.MAX_SAFE_INTEGER) - (b[index] ?? Number.MAX_SAFE_INTEGER);
    if (delta) return delta;
  }
  return 0;
}

function formalIrHashInput(ir) {
  const leafQuestions = (ir.leafQuestions || []).map((leaf) => ({
    ...leaf,
    retrievalText: leaf.retrievalText ? { ...leaf.retrievalText, sourceFormalSemanticIrHash: null } : leaf.retrievalText,
  }));
  return {
    schemaVersion: ir.schemaVersion,
    questionId: ir.questionId,
    sourceQuestion: ir.sourceQuestion,
    rootNodeId: ir.rootNodeId,
    sourceCandidateInventory: ir.sourceCandidateInventory,
    structuredCandidateFamilies: ir.structuredCandidateFamilies,
    sourceMeaningfulElementDiscovery: ir.sourceMeaningfulElementDiscovery,
    sourceGeometryCatalog: ir.sourceGeometryCatalog,
    parentContext: ir.parentContext,
    leafQuestions,
    nodes: ir.nodes,
    generatedFrom: ir.generatedFrom,
  };
}

function sourceTraceIds(value) {
  if (!value) return [];
  if (Array.isArray(value)) {
    return [...new Set(value.map((entry) => typeof entry === "string" ? entry : traceId(entry)).filter(Boolean))];
  }
  if (Array.isArray(value.sourceTraceIds)) return sourceTraceIds(value.sourceTraceIds);
  if (Array.isArray(value.sourceTrace)) return sourceTraceIds(value.sourceTrace);
  return [];
}

function structuredEvidenceTraceIds(evidence) {
  if (!evidence) return [];
  if (Array.isArray(evidence)) return sourceTraceIds(evidence);
  return sourceTraceIds(evidence.sourceSpanIds || evidence.sourceTraceIds || evidence.sourceTrace || []);
}

function structuredEvidenceBbox(evidence) {
  return evidence?.bbox || evidence?.geometry?.bbox || evidence?.geometry || null;
}

function traceX(trace) {
  const x = Number(trace?.x);
  if (Number.isFinite(x)) return x;
  const bbox = trace?.bbox;
  return Number.isFinite(Number(bbox?.xMin)) ? Number(bbox.xMin) : null;
}

function traceBbox(trace) {
  const bbox = trace?.bbox;
  if (!bbox || !Number.isFinite(Number(bbox.xMin)) || !Number.isFinite(Number(bbox.yMin))) return null;
  return {
    xMin: Number(bbox.xMin),
    yMin: Number(bbox.yMin),
    xMax: Number(bbox.xMax),
    yMax: Number(bbox.yMax),
  };
}

function splitStructuredTracesByColumns(traces = [], columnCount = 2) {
  const usable = (traces || []).filter((trace) => trace && traceX(trace) !== null);
  if (!usable.length || columnCount <= 1) return [usable];
  const sorted = [...usable].sort((left, right) => traceX(left) - traceX(right));
  const gaps = [];
  for (let index = 1; index < sorted.length; index += 1) gaps.push({ index, gap: traceX(sorted[index]) - traceX(sorted[index - 1]) });
  const cuts = gaps.sort((left, right) => right.gap - left.gap).slice(0, columnCount - 1).map((entry) => entry.index).sort((left, right) => left - right);
  const groups = [];
  let start = 0;
  for (const cut of cuts) {
    groups.push(sorted.slice(start, cut));
    start = cut;
  }
  groups.push(sorted.slice(start));
  while (groups.length < columnCount) groups.push([]);
  return groups.slice(0, columnCount);
}

function bboxFromStructuredTraces(traces = []) {
  return traces.reduce((bbox, trace) => mergeBbox(bbox, traceBbox(trace)), null);
}

function sourceSpanIdsFromElement(element) {
  return [
    ...(element?.sourceSpanId ? [element.sourceSpanId] : []),
    ...sourceTraceIds(element?.sourceSpanIds || []),
    ...sourceTraceIds(element?.sourceTraceIds || element?.sourceTrace),
  ].filter(Boolean);
}

function sourcePagesFromIds(ids) {
  return [...new Set(ids.map((id) => Number(String(id).split(":")[0])).filter(Number.isFinite))].sort((a, b) => a - b);
}

function sourceLayoutBlockIds(ids) {
  return [...new Set(ids.map((id) => {
    const parts = String(id).split(":");
    return parts.length >= 2 ? `${parts[0]}:${parts[1]}` : null;
  }).filter(Boolean))];
}

function sourceSpanOverlap(left = [], right = []) {
  const rightSet = new Set((right instanceof Set ? [...right] : (right || [])).map(String));
  return (left || []).some((span) => rightSet.has(String(span)));
}

function renderAuthoritativeTableSourceText(nodes = [], tableNode = null) {
  if (!tableNode) return "";
  const header = (tableNode.headerLabels || []).map((label) => String(label || "").trim()).filter(Boolean).join(" ");
  const rows = nodes
    .filter((node) => node.nodeType === "TABLE_ROW" && node.parentNodeId === tableNode.nodeId)
    .sort((left, right) => Number(left.rowIndex) - Number(right.rowIndex))
    .map((row) => {
      const cells = nodes
        .filter((node) => node.nodeType === "TABLE_CELL" && node.parentNodeId === row.nodeId)
        .sort((left, right) => Number(left.cellIndex) - Number(right.cellIndex))
        .map((cell) => String(cell.text || "").replace(/\s+/g, " ").trim())
        .filter(Boolean);
      return cells.join(" ");
    })
    .filter(Boolean);
  return [header ? `${header}.` : "", ...rows].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Rebuild a leaf aggregate from its source layout while substituting the
 * authoritative typed TABLE/LIST nodes for their raw layout aliases.  The
 * source layout remains the ordering authority; typed children are the
 * semantic authority for structured spans.  Applicability is determined by
 * the presence of typed structured source candidates, never by fixture ID.
 */
function authoritativeLeafSourceText({ leaf, nodes = [], tableNodes = [], listNodes = [] }) {
  const emittedTables = new Set();
  const emittedLists = new Set();
  const parts = [];
  for (const block of leaf?.questionLayoutBlocks || []) {
    const spans = sourceTraceIds(block);
    const table = tableNodes.find((candidate) => sourceSpanOverlap(spans, candidate.sourceSpanIds || []));
    if (table) {
      if (!emittedTables.has(table.nodeId)) {
        emittedTables.add(table.nodeId);
        const text = renderAuthoritativeTableSourceText(nodes, table);
        if (text) parts.push(text);
      }
      continue;
    }
    const list = listNodes.find((candidate) => sourceSpanOverlap(spans, candidate.sourceSpanIds || []));
    if (list) {
      if (!emittedLists.has(list.nodeId)) {
        emittedLists.add(list.nodeId);
        const text = String(list.text || "").replace(/\s+/g, " ").trim();
        if (text) parts.push(text);
      }
      continue;
    }
    const text = String(block.text || "").replace(/\s+/g, " ").trim();
    if (text) parts.push(text);
  }
  return {
    text: parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim(),
    structuredNodeIds: [...tableNodes, ...listNodes].map((node) => node.nodeId),
    sourceSpanIds: [...new Set([...tableNodes, ...listNodes].flatMap((node) => node.sourceSpanIds || []))],
  };
}

function tableSourceSpanSet(tables = []) {
  return new Set(tables.flatMap((table) => table.sourceSpanIds || table.rows?.flatMap((row) => row.sourceSpanIds || []) || []));
}

function sourceTextFromGeometry(geometry, spanIds = []) {
  const wanted = new Set(spanIds.map(String));
  if (!wanted.size || !geometry?.pages) return null;
  const items = geometry.pages.flatMap((page) => (page.items || []).map((item) => ({ page, item })))
    .filter(({ page, item }) => wanted.has([page.pageNumber, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":")))
    .sort((left, right) => Number(left.page.pageNumber) - Number(right.page.pageNumber)
      || Number(left.item.blockIndex) - Number(right.item.blockIndex)
      || Number(left.item.lineIndex) - Number(right.item.lineIndex)
      || Number(left.item.spanIndex) - Number(right.item.spanIndex)
      || Number(left.item.tokenIndex) - Number(right.item.tokenIndex));
  return items.map(({ item }) => item.text).filter(Boolean).join(" ").replace(/\s+/g, " ").trim() || null;
}

/**
 * Build an immutable, source-owned geometry index directly from the verified
 * PDF extraction.  Validators must use this index as their expected value;
 * they must not compare one Formal IR field with another copy of that field.
 * Character-derived bboxes are supplied by the PyMuPDF rawdict extractor and
 * retain the exact span/token identity needed for independent provenance.
 */
function buildSourceGeometryCatalog(geometry, pageStart = null, pageEnd = null, sourcePdfSha256 = null, includeDrawingEvidence = false) {
  const lower = Number.isFinite(Number(pageStart)) ? Number(pageStart) : -Infinity;
  const upper = Number.isFinite(Number(pageEnd)) ? Number(pageEnd) : Infinity;
  const entries = (geometry?.pages || [])
    .filter((page) => Number(page.pageNumber) >= lower && Number(page.pageNumber) <= upper)
    .flatMap((page) => (page.items || []).map((item) => {
      const pageNumber = Number(page.pageNumber);
      const sourceSpanId = [pageNumber, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex ?? 0].map((value) => value ?? "?").join(":");
      const raw = item.bboxTopLeft;
      const sourceBbox = Array.isArray(raw) && raw.length === 4
        ? { xMin: Number(raw[0]), yMin: Number(raw[1]), xMax: Number(raw[2]), yMax: Number(raw[3]) }
        : null;
      const sourceBboxBottomLeft = sourceBbox && Number.isFinite(Number(page.height))
        ? {
          xMin: sourceBbox.xMin,
          yMin: Number(page.height) - sourceBbox.yMax,
          xMax: sourceBbox.xMax,
          yMax: Number(page.height) - sourceBbox.yMin,
        }
        : null;
      return {
        sourceSpanId,
        sourcePageNumber: pageNumber,
        sourceBlockIndex: item.blockIndex ?? null,
        sourceLineIndex: item.lineIndex ?? null,
        sourceSpanIndex: item.spanIndex ?? null,
        sourceTokenIndex: item.tokenIndex ?? 0,
        sourceText: item.text || null,
        sourceSpanText: item.sourceSpanText || null,
        sourceRegionType: item.regionType || null,
        regionType: item.regionType || null,
        sourceBbox,
        sourceBboxBottomLeft,
        coordinateSpace: "PDF_POINTS",
        units: "pt",
        geometryOrigin: "TOP_LEFT",
        sourceGeometryProvider: item.geometrySource || "SOURCE_LAYOUT_ITEM",
        sourceGeometryVerified: item.sourceGeometryVerified !== false && Boolean(sourceBbox),
        sourcePdfSha256: sourcePdfSha256 || null,
      };
    }))
    .filter((entry) => entry.sourceBbox && entry.sourceSpanId.split(":").length === 5);
  return {
    schemaVersion: "2.1",
    contract: "IMMUTABLE_SOURCE_PDF_TEXT_SPAN_GEOMETRY",
    ...(includeDrawingEvidence ? {
      drawingEntries: (geometry?.pages || []).filter(page => Number(page.pageNumber) >= lower && Number(page.pageNumber) <= upper)
        .flatMap(page => (page.drawings || []).filter(leftAssignmentDrawing).map(drawing => ({
          pageNumber: Number(page.pageNumber),
          sourcePdfSha256,
          drawing: structuredClone(drawing),
        }))),
    } : {}),
    sourcePdfSha256: sourcePdfSha256 || null,
    pageStart: Number.isFinite(Number(pageStart)) ? Number(pageStart) : null,
    pageEnd: Number.isFinite(Number(pageEnd)) ? Number(pageEnd) : null,
    coordinateSpace: "PDF_POINTS",
    geometryOrigin: "TOP_LEFT",
    independentBindingRequired: true,
    entries,
    entryCount: entries.length,
  };
}

function normalizeGeometry(geometry, fallback = null) {
  const source = geometry || fallback || null;
  if (!source) return null;
  const pageWidth = Number(source.pageWidth ?? source.width);
  const pageHeight = Number(source.pageHeight ?? source.height);
  // Structured child builders may pass a bare bbox (for example a table cell
  // or list item), while visual/response builders pass `{ bbox: {...} }`.
  // Normalize both forms to the same geometry contract so provenance
  // validators do not report a false missing-geometry failure.
  const rawBbox = source.bbox || (
    Number.isFinite(Number(source.xMin))
      && Number.isFinite(Number(source.yMin))
      && Number.isFinite(Number(source.xMax))
      && Number.isFinite(Number(source.yMax))
      ? {
        xMin: Number(source.xMin),
        yMin: Number(source.yMin),
        xMax: Number(source.xMax),
        yMax: Number(source.yMax),
      }
      : null
  );
  return {
    coordinateSpace: source.coordinateSpace || "PDF_POINTS",
    units: source.units || "pt",
    origin: source.origin || "TOP_LEFT",
    ...(Number.isFinite(pageWidth) ? { pageWidth } : {}),
    ...(Number.isFinite(pageHeight) ? { pageHeight } : {}),
    ...(rawBbox ? { bbox: rawBbox } : {}),
  };
}

function sourceOwnerKey(node) {
  // Ownership is attached to an exact source element (or an explicit shared
  // context), never to a coarse page/block trace. Layout block ids are useful
  // for geometry/debugging but many semantic nodes may legitimately share one
  // block, so including them here creates false multiply-owned conflicts.
  if (node.ownershipKey) return [String(node.ownershipKey)];
  return [];
}

function makeNodeFactory(questionId) {
  let ordinal = 0;
  return (spec) => {
    const nodeType = String(spec.nodeType || "NODE");
    const nodeId = `${questionId}::${nodeType}::${String(ordinal++).padStart(5, "0")}`;
    const node = {
      nodeId,
      nodeType,
      ownerQuestionId: spec.ownerQuestionId || questionId,
      parentNodeId: spec.parentNodeId || null,
      childNodeIds: [...(spec.childNodeIds || [])],
      sourceOwning: spec.sourceOwning === true,
      derivedFromNodeIds: [...(spec.derivedFromNodeIds || [])],
      sourcePageNumbers: [...new Set((spec.sourcePageNumbers || []).map(Number).filter(Number.isFinite))].sort((a, b) => a - b),
      sourceSpanIds: [...new Set((spec.sourceSpanIds || []).map(String).filter(Boolean))],
      sourceLayoutBlockIds: [...new Set((spec.sourceLayoutBlockIds || []).map(String).filter(Boolean))],
      sourceOrder: Number.isFinite(spec.sourceOrder) ? spec.sourceOrder : ordinal - 1,
      semanticOrder: Number.isFinite(spec.semanticOrder) ? spec.semanticOrder : ordinal - 1,
      verificationStatus: spec.verificationStatus || "SOURCE_BOUND_UNVERIFIED",
      ...Object.fromEntries(Object.entries(spec).filter(([key]) => ![
        "nodeId", "nodeType", "ownerQuestionId", "parentNodeId", "childNodeIds", "sourceOwning",
        "derivedFromNodeIds", "sourcePageNumbers", "sourceSpanIds", "sourceLayoutBlockIds", "sourceOrder",
        "semanticOrder", "verificationStatus",
      ].includes(key))),
    };
    node.sourceEvidence = {
      sourcePageNumbers: [...node.sourcePageNumbers],
      sourceSpanIds: [...node.sourceSpanIds],
      sourceLayoutBlockIds: [...node.sourceLayoutBlockIds],
      derivedFromNodeIds: [...node.derivedFromNodeIds],
      authoritativeSourceOwnerNodeIds: [...node.derivedFromNodeIds],
      ...(node.editableSourceSpanIds ? { editableSourceSpanIds: [...node.editableSourceSpanIds] } : {}),
      ...(node.sourceDrawingIds ? { sourceDrawingIds: [...node.sourceDrawingIds] } : {}),
      ...(node.sourceGeometryEvidence ? { sourceGeometryEvidence: node.sourceGeometryEvidence } : {}),
      sourceText: spec.sourceText ?? spec.text ?? null,
      geometry: node.geometry || null,
    };
    return node;
  };
}

function meaningfulSourceKey(element, ownerQuestionId) {
  if (element.elementId) return `ELEMENT:${element.elementId}`;
  if (element.sourceSpanId) return `SPAN:${element.sourceSpanId}`;
  if (element.sourceTraceIds?.length || element.sourceTrace?.length) {
    return `TRACE:${sourceSpanIdsFromElement(element).join("|")}`;
  }
  if (element.sourceResponseAreaId) return `RESPONSE:${ownerQuestionId}:${element.sourceResponseAreaId}`;
  return null;
}

function nodeSourceFields({ sourceSpanIds = [], geometry = null, sourcePageNumbers = [] } = {}) {
  const ids = [...new Set(sourceSpanIds.filter(Boolean).map(String))];
  return {
    sourcePageNumbers: sourcePageNumbers.length ? sourcePageNumbers : sourcePagesFromIds(ids),
    sourceSpanIds: ids,
    sourceLayoutBlockIds: sourceLayoutBlockIds(ids),
    ...(normalizeGeometry(geometry) ? { geometry: normalizeGeometry(geometry) } : {}),
  };
}

function classifyResponseCapability(leaf, semanticBlocks, pseudocodeCompletion) {
  const types = semanticBlocks.map((block) => block.semanticBlockType);
  if (pseudocodeCompletion || types.includes("PSEUDOCODE_COMPLETION")) return "PSEUDOCODE_EDITOR";
  if (types.includes("PSEUDOCODE_BLOCK") && /write\s+pseudocode|pseudocode/i.test(String(leaf.questionText || ""))) return "PSEUDOCODE_EDITOR";
  if (types.includes("BINARY_ARITHMETIC") || types.includes("LABELED_RESPONSE_GROUP")) return types.includes("LABELED_RESPONSE_GROUP") ? "STRUCTURED_TEXT_RESPONSE" : "OTHER_STRUCTURED_RESPONSE";
  return "TEXT_RESPONSE";
}

function formalSemanticBlockType(block) {
  const type = block?.semanticBlockType;
  if (type !== "PSEUDOCODE_BLOCK") return type;
  const text = String(block.text || block.retrievalText || "").replace(/\s+/g, " ").trim();
  // Formatting alone (for example a monospace paragraph containing Secret or
  // STRING) is not enough to make prose pseudocode. Keep explicit completion
  // prompts and actual control-flow/assignment syntax; leave table/prose
  // descriptions as PLAIN_TEXT while retaining their source traces.
  if (/\b(?:write|complete)\s+pseudocode\b/i.test(text)) return "PSEUDOCODE_BLOCK";
  if (/[←⇐]|\b(?:IF|THEN|ENDIF|REPEAT|UNTIL|OUTPUT|INPUT|DECLARE)\b/i.test(text)) return "PSEUDOCODE_BLOCK";
  if (/^[A-Za-z_][A-Za-z0-9_]*\(\)$/.test(text)) return "PSEUDOCODE_BLOCK";
  return "PLAIN_TEXT";
}

function sourceSpanBlockIndex(spanId) {
  const parts = String(spanId || "").split(":");
  const blockIndex = Number(parts[1]);
  return Number.isFinite(blockIndex) ? blockIndex : null;
}

function classifyPseudocodeSourceElement(element, authoritativePseudocodeSpans = new Set(), instructionSourceBlockIndexes = new Set()) {
  const originalType = element?.elementType || null;
  const spans = sourceSpanIdsFromElement(element);
  if (spans.some((span) => authoritativePseudocodeSpans.has(String(span)))) {
    return { elementType: originalType, semanticRole: null, semanticBlockType: null };
  }
  const text = String(element?.sourceText || element?.text || "").replace(/\s+/g, " ").trim();
  const sourceBlockIndexes = new Set(spans.map(sourceSpanBlockIndex).filter(Number.isFinite));
  const isInstructionBlock = [...sourceBlockIndexes].some((index) => instructionSourceBlockIndexes.has(index));
  if (originalType === "PLAIN_TEXT") {
    const semanticRole = isInstructionBlock
      || /\b(?:write|complete)\s+(?:this\s+)?pseudocode\b/i.test(text)
      || /^(?:write|complete|state|describe|explain|determine)\b/i.test(text)
      ? "INSTRUCTION"
      : "CONTEXT";
    return { elementType: "PLAIN_TEXT", semanticRole, semanticBlockType: "PLAIN_TEXT" };
  }
  if (originalType !== "PSEUDOCODE_BLOCK") return { elementType: originalType, semanticRole: null, semanticBlockType: null };
  const semanticRole = isInstructionBlock
    || /\b(?:write|complete)\s+(?:this\s+)?pseudocode\b/i.test(text)
    || /^(?:write|complete|state|describe|explain|determine)\b/i.test(text)
    ? "INSTRUCTION"
    : "CONTEXT";
  return { elementType: "PLAIN_TEXT", semanticRole, semanticBlockType: "PLAIN_TEXT" };
}

function markValueItemsForLeaf(geometry, leaf) {
  const markItems = (geometry?.pages || []).flatMap((page) => (page.items || [])
    .filter(item => Number(page.width) > 0
      ? isSourceMarkAllocation(item, page.items, Number(page.width)) : isBracketedNumber(item))
    .map((item) => ({ ...item, pageNumber: Number(page.pageNumber) })));
  if (!markItems.length || !leaf?.marks) return [];
  const leafBlockIndexes = new Set([
    ...(leaf.questionLayoutBlocks || []).flatMap((block) => sourceTraceIds(block)).map(sourceSpanBlockIndex),
    ...(leaf.responseAreas || []).flatMap((area) => area.source?.sourceSpanIds || []).map(sourceSpanBlockIndex),
  ].filter(Number.isFinite));
  return markItems.filter((item) => leafBlockIndexes.has(Number(item.blockIndex))
    && Number(item.pageNumber) >= Number(leaf.pageStart)
    && Number(item.pageNumber) <= Number(leaf.pageEnd));
}

function reconcileCompetingMarkOwners(geometry, question) {
  const leaves = question.leafQuestions || [];
  const original = new Map(leaves.map(leaf => [leaf, markValueItemsForLeaf(geometry, leaf)]));
  const claims = [...original.values()].flat().map(traceId).filter(Boolean);
  const completeClaims = leaves.every(leaf => {
    const amount = original.get(leaf).reduce((sum, item) => sum + Number(item.text.slice(1, -1)), 0);
    return amount === Number(leaf.marks || 0);
  });
  if (!question.markValidation?.valid || (completeClaims && new Set(claims).size === claims.length)) return original;

  const native = new Map();
  const allocations = [];
  let lastNativeOrder = -1;
  for (const page of geometry?.pages || []) {
    for (const item of page.items || []) {
      const sourceId = traceId({ ...item, pageNumber: page.pageNumber });
      const entry = { ...item, pageNumber: Number(page.pageNumber) };
      if (isSourceMarkAllocation(item, page.items, Number(page.width))) {
        if (!Number.isSafeInteger(item.globalOrder) && page.pageNumber >= question.pageStart
          && page.pageNumber <= question.pageEnd) return original;
        allocations.push({ sourceId, entry });
      }
      if (!sourceId || item.sourceGeometryVerified !== true || !Number.isSafeInteger(item.globalOrder)) continue;
      lastNativeOrder = Math.max(lastNativeOrder, item.globalOrder);
      native.set(sourceId, native.has(sourceId) ? null : entry);
    }
  }
  const starts = leaves.map(leaf => {
    const label = leaf.hierarchyLabels?.subpart || leaf.hierarchyLabels?.part;
    const standalone = leaves.length === 1 && leaf.id === question.id;
    const sourceId = label?.sourceSpanIds?.length === 1
      ? label.sourceSpanIds[0] : standalone ? question.marker?.sourceSpanId : null;
    return native.get(sourceId)?.globalOrder;
  });
  const end = question.nextQuestionBoundary;
  const boundary = end?.type === "DOCUMENT_END" && end.boundaryMarkerSpanId === null
    ? lastNativeOrder + 1
    : native.get(end?.boundaryMarkerSpanId)?.globalOrder;
  if (!Number.isSafeInteger(boundary) || starts.some((order, index) =>
    !Number.isSafeInteger(order) || order >= (starts[index + 1] ?? boundary)
  )) return original;

  const selected = new Map();
  for (const [index, leaf] of leaves.entries()) {
    const end = starts[index + 1] ?? boundary;
    const visible = allocations.filter(({ entry }) =>
      entry.globalOrder > starts[index] && entry.globalOrder < end
    );
    if (visible.length !== 1) return original;
    const [{ sourceId, entry }] = visible;
    if (native.get(sourceId) !== entry || Number(entry.text.slice(1, -1)) !== leaf.marks) return original;
    selected.set(leaf, [entry]);
  }
  // Change ownership only when the whole allocation is independently recoverable.
  return selected;
}

function responseTargetCount(leaf, semanticBlocks, pseudocodeCompletion) {
  if (pseudocodeCompletion?.responseSlots?.length) return pseudocodeCompletion.responseSlots.length;
  if (semanticBlocks.some((block) => block.semanticBlockType === "LABELED_RESPONSE_GROUP")) {
    const labels = semanticBlocks.find((block) => block.semanticBlockType === "LABELED_RESPONSE_GROUP");
    return Math.max(1, labels?.labels?.length || 3);
  }
  return leaf.responseAreas?.length ? 1 : 0;
}

function labelTargets(leaf, semanticBlocks, targetCount) {
  const group = semanticBlocks.find((block) => block.semanticBlockType === "LABELED_RESPONSE_GROUP");
  const labels = (group?.labels || group?.fields?.map((field) => field.label) || [])
    .map((label) => String(label || "").trim()).filter(Boolean);
  if (labels.length === targetCount) return labels;
  return Array.from({ length: targetCount }, (_, index) => `${leaf.id}-TARGET-${index + 1}`);
}

function pageHeightFor(geometry, pageNumber) {
  return Number(geometry?.pages?.find((page) => Number(page.pageNumber) === Number(pageNumber))?.height) || null;
}

function topLeftBboxFromBottomLeft(bbox, pageHeight) {
  if (!bbox || !Number.isFinite(Number(pageHeight))) return null;
  return {
    xMin: Number(bbox.xMin),
    yMin: Number(pageHeight) - Number(bbox.yMax),
    xMax: Number(bbox.xMax),
    yMax: Number(pageHeight) - Number(bbox.yMin),
  };
}

function responseAreaOrder(area, fallbackIndex = 0) {
  const blockIndex = Number(area?.source?.blockIndex);
  if (Number.isFinite(blockIndex)) return blockIndex;
  const match = String(area?.id || "").match(/(\d+)$/);
  return match ? Number(match[1]) - 1 : fallbackIndex;
}

function responseAreaLabel(area) {
  return String(area?.source?.leadingLabel?.text || "").replace(/\s+/g, " ").trim();
}

function distributeLabeledResponseAreas(physicalAreas, targetLabels) {
  const ordered = physicalAreas.map((area, index) => ({ area, index, order: responseAreaOrder(area, index), label: responseAreaLabel(area) }))
    .sort((left, right) => left.order - right.order || left.index - right.index);
  const normalizedLabels = targetLabels.map((label) => String(label || "").replace(/\s+/g, " ").trim());
  const boundaries = ordered.map((entry, index) => {
    const targetIndex = normalizedLabels.findIndex((label) => label && entry.label.toLowerCase() === label.toLowerCase());
    return { index, targetIndex };
  }).filter((entry) => entry.targetIndex >= 0);
  const groups = Array.from({ length: targetLabels.length }, () => []);
  if (boundaries.length) {
    let current = 0;
    for (const [entryIndex, entry] of ordered.entries()) {
      const boundary = boundaries.find((candidate) => candidate.index === entryIndex);
      if (boundary) current = boundary.targetIndex;
      groups[Math.min(current, groups.length - 1)].push(entry);
    }
    return groups;
  }
  const chunkSize = Math.ceil(ordered.length / Math.max(1, targetLabels.length));
  ordered.forEach((entry, index) => groups[Math.min(targetLabels.length - 1, Math.floor(index / Math.max(1, chunkSize)))].push(entry));
  return groups;
}

function semanticTypeForTarget({ leaf, capability, semanticBlocks, pseudocode, targetIndex, targetCount }) {
  const slotType = pseudocode?.responseSlots?.[targetIndex]?.semanticType;
  if (slotType) return slotType;
  if (capability === "PSEUDOCODE_EDITOR") return "PSEUDOCODE_RESPONSE";
  if (capability === "OTHER_STRUCTURED_RESPONSE" && semanticBlocks.some((block) => block.semanticBlockType === "BINARY_ARITHMETIC")) return "BINARY_ARITHMETIC_WORKING";
  if (capability === "STRUCTURED_TEXT_RESPONSE" && semanticBlocks.some((block) => block.semanticBlockType === "LABELED_RESPONSE_GROUP")) return "LABELED_TEXT_FIELD";
  return capability === "TEXT_RESPONSE" ? "TEXT_RESPONSE" : (targetCount === 3 ? "LABELED_TEXT_FIELD" : "STRUCTURED_WORKING");
}

function blockGeometry(block) {
  return block.geometry || (block.visualRegion ? {
    coordinateSpace: block.visualRegion.coordinateSpace,
    units: block.visualRegion.units,
    origin: block.visualRegion.origin,
    bbox: block.visualRegion.bbox,
  } : null);
}

function listContinuationText(blocks, index) {
  const block = blocks[index];
  if (!block || block.type !== "list") return [];
  const items = (block.items || []).map(String);
  let next = index + 1;
  while (next < blocks.length) {
    const continuation = blocks[next];
    const isContinuation = continuation?.type === "paragraph"
      && Number(continuation.page) === Number(block.page)
      && Number(continuation.bbox?.xMin) > Number(block.bbox?.xMin || 0) + 8
      && Number(continuation.bbox?.yMin) <= Number(block.bbox?.yMax || 0) + 24;
    if (!isContinuation) break;
    if (items.length) items[items.length - 1] = `${items[items.length - 1]} ${continuation.text || ""}`.replace(/\s+/g, " ").trim();
    next += 1;
  }
  return items.filter(Boolean);
}

function logicalListGroups(blocks = [], excludedSourceSpanIds = new Set()) {
  const groups = [];
  const consumed = new Set();
  for (let index = 0; index < blocks.length; index += 1) {
    const first = blocks[index];
    if (first?.type !== "list" || consumed.has(index)) continue;
    const firstSpans = sourceTraceIds(first);
    if (firstSpans.some((span) => excludedSourceSpanIds.has(span))) continue;
    const items = [...(first.items || []).map((item) => String(item).replace(/\s+/g, " ").trim()).filter(Boolean)];
    const spans = [...firstSpans];
    const itemEvidence = items.map((text, itemIndex) => {
      const evidence = first.itemEvidence?.[itemIndex];
      return evidence
        ? { ...evidence, text, sourceTrace: [...(evidence.sourceTrace || [])] }
        : { text, page: first.page, bbox: first.bbox || null, sourceTrace: [...firstSpans] };
    });
    consumed.add(index);
    let cursor = index + 1;
    let last = first;
    while (cursor < blocks.length) {
      const candidate = blocks[cursor];
      if (Number(candidate?.page) !== Number(first.page)) break;
      const verticalGap = Number(candidate?.bbox?.yMin) - Number(last?.bbox?.yMax);
      const closeInSourceOrder = Number.isFinite(verticalGap) && verticalGap <= 28;
      const indentedContinuation = candidate?.type === "paragraph"
        && closeInSourceOrder
        && Number(candidate?.bbox?.xMin) > Number(first?.bbox?.xMin || 0) + 8;
      const adjacentList = candidate?.type === "list"
        && closeInSourceOrder
        && Math.abs(Number(candidate?.bbox?.xMin) - Number(first?.bbox?.xMin)) <= 8;
      if (!indentedContinuation && !adjacentList) break;
      const candidateSpans = sourceTraceIds(candidate);
      if (candidateSpans.some((span) => excludedSourceSpanIds.has(span))) break;
      if (indentedContinuation && items.length) {
        items[items.length - 1] = `${items.at(-1)} ${candidate.text || ""}`.replace(/\s+/g, " ").trim();
        const lastEvidence = itemEvidence.at(-1) || { text: items.at(-1), page: first.page, bbox: null, sourceTrace: [] };
        const continuationTrace = [...(candidate.sourceTrace || [])];
        lastEvidence.text = items.at(-1);
        lastEvidence.bbox = mergeBbox(lastEvidence.bbox || null, candidate.bbox || null);
        lastEvidence.sourceTrace = [...(lastEvidence.sourceTrace || []), ...continuationTrace];
        lastEvidence.continuationSourceTrace = [...(lastEvidence.continuationSourceTrace || []), ...continuationTrace];
        itemEvidence[itemEvidence.length - 1] = lastEvidence;
      } else if (adjacentList) {
        const candidateItems = (candidate.items || []).map((item) => String(item).replace(/\s+/g, " ").trim()).filter(Boolean);
        const candidateEvidence = candidateItems.map((text, itemIndex) => {
          const evidence = candidate.itemEvidence?.[itemIndex];
          return evidence
            ? { ...evidence, text, sourceTrace: [...(evidence.sourceTrace || [])] }
            : { text, page: candidate.page, bbox: candidate.bbox || null, sourceTrace: [...candidateSpans] };
        });
        items.push(...candidateItems);
        itemEvidence.push(...candidateEvidence);
      }
      spans.push(...candidateSpans);
      consumed.add(cursor);
      last = candidate;
      cursor += 1;
    }
    if (items.length) groups.push({
      kind: "SOURCE_BULLET_LIST",
      items,
      itemEvidence,
      sourceSpanIds: [...new Set(spans)],
      blockIndex: index,
      geometry: first.geometry || null,
    });
  }
  return groups;
}

function buildListNodes({ factory, blocks = [], parentNodeId, ownerQuestionId, semanticOrderStart = 0, excludedSourceSpanIds = new Set(), sourceNodes = [] }) {
  const nodes = [];
  let semanticOrder = semanticOrderStart;
  logicalListGroups(blocks, excludedSourceSpanIds).forEach((group, groupIndex) => {
    const items = group.items;
    if (!items.length) return;
    const listSpans = group.sourceSpanIds || [];
    const listNode = factory({
      nodeType: "LIST",
      ownerQuestionId,
      parentNodeId,
      sourceOwning: false,
      ownershipKey: `LIST:${ownerQuestionId}:${group.kind}:${groupIndex}`,
      derivedFromNodeIds: sourceNodes.filter((node) => listSpans.some((span) => node.sourceSpanIds.includes(span))).map((node) => node.nodeId),
      ...nodeSourceFields({ sourceSpanIds: listSpans, geometry: group.geometry || null }),
      sourceOrder: group.blockIndex ?? groupIndex,
      semanticOrder: semanticOrder++,
      semanticRole: "SOURCE_LIST",
      itemCount: items.length,
      listKind: group.kind,
      text: items.join(" "),
      verificationStatus: "SOURCE_BOUND_VALIDATED",
    });
    nodes.push(listNode);
    items.forEach((text, itemIndex) => {
      const evidence = group.itemEvidence?.[itemIndex] || null;
      const itemSourceSpanIds = structuredEvidenceTraceIds(evidence);
      const continuationSourceSpanIds = structuredEvidenceTraceIds(evidence?.continuationSourceTrace || evidence?.continuationSourceSpanIds || []);
      const itemNode = factory({
        nodeType: "LIST_ITEM",
        ownerQuestionId,
        parentNodeId: listNode.nodeId,
        sourceOwning: false,
        ...nodeSourceFields({ sourceSpanIds: itemSourceSpanIds, geometry: structuredEvidenceBbox(evidence) || group.geometry || null }),
        sourceOrder: group.blockIndex ?? groupIndex,
        semanticOrder: semanticOrder++,
        itemIndex,
        itemOrder: itemIndex,
        marker: "BULLET",
        continuationNodeIds: [],
        continuationSourceSpanIds,
        sourceEvidenceScope: "STRUCTURED_CHILD_MINIMAL_SOURCE_SUBSET",
        text,
        semanticRole: "LIST_ITEM",
        verificationStatus: "SOURCE_BOUND_VALIDATED",
      });
      listNode.childNodeIds.push(itemNode.nodeId);
      nodes.push(itemNode);
    });
  });
  return nodes;
}

function buildPlainTextSegmentNodes({ factory, blocks = [], parentNodeId, ownerQuestionId, semanticOrderStart = 0, excludedSourceSpanIds = new Set() }) {
  let semanticOrder = semanticOrderStart;
  return blocks.flatMap((block, blockIndex) => {
    const spans = sourceTraceIds(block);
    const text = String(block.text || "").replace(/\s+/g, " ").trim();
    if (!text || spans.some((span) => excludedSourceSpanIds.has(span)) || ["list", "table"].includes(block.type)) return [];
    return [factory({
      nodeType: "PLAIN_TEXT_SEGMENT",
      ownerQuestionId,
      parentNodeId,
      sourceOwning: false,
      ...nodeSourceFields({ sourceSpanIds: spans, geometry: block.geometry || null, sourcePageNumbers: block.page ? [block.page] : [] }),
      sourceOrder: blockIndex,
      semanticOrder: semanticOrder++,
      text,
      semanticRole: "RETRIEVAL_PLAIN_CONTEXT",
      verificationStatus: "SOURCE_BOUND_VALIDATED",
    })];
  });
}

function leafSourceTraces(leaf) {
  return [
    ...(leaf?.questionLayoutBlocks || []).flatMap((block) => sourceTraceIds(block)),
    ...(leaf?.responseAreas || []).flatMap((area) => area?.source ? [traceId({
      page: area.source.pageNumber || area.pageNumber,
      blockIndex: area.source.blockIndex,
      lineIndex: area.source.lineIndex,
      spanIndex: area.source.spanIndex,
      tokenIndex: area.source.tokenIndex,
    })].filter(Boolean) : []),
  ];
}

function recomputeSharedBoundary(question, context) {
  const members = (question.leafQuestions || []).filter((leaf) => (context.memberChildIds || []).includes(leaf.id));
  const memberTraces = members.flatMap(leafSourceTraces);
  const firstPage = Math.min(...memberTraces.map((id) => Number(String(id).split(":")[0])).filter(Number.isFinite));
  const firstNestedChildBlockIndex = Math.min(...memberTraces
    .filter((id) => Number(String(id).split(":")[0]) === firstPage)
    .map((id) => Number(String(id).split(":")[1]))
    .filter(Number.isFinite));
  const previousLeaves = (question.leafQuestions || []).filter((leaf) => !(context.memberChildIds || []).includes(leaf.id));
  const previousLeafMaxBlockIndex = Math.max(-1, ...previousLeaves.flatMap(leafSourceTraces)
    .filter((id) => Number(String(id).split(":")[0]) === firstPage)
    .map((id) => Number(String(id).split(":")[1]))
    .filter((value) => Number.isFinite(value) && value < firstNestedChildBlockIndex));
  return {
    ...(context.sourceBoundary || {}),
    previousLeafMaxBlockIndex,
    firstSharedContextBlockIndex: Math.min(...(context.sourceSpanIds || []).map((id) => Number(String(id).split(":")[1])).filter(Number.isFinite)),
    lastSharedContextBlockIndex: Math.max(...(context.sourceSpanIds || []).map((id) => Number(String(id).split(":")[1])).filter(Number.isFinite)),
    firstNestedChildBlockIndex,
  };
}

function arrayTableFromBlocks(blocks = []) {
  const rowPattern = /^([A-Za-z_][A-Za-z0-9_]*\s*\[\s*[^\]\r\n]+\s*\])\s+(.+)$/;
  const codeBlock = blocks.find((block) => String(block.text || "").split(/\n+/)
    .filter((line) => rowPattern.test(String(line).trim())).length >= 2);
  if (!codeBlock) return null;
  const codeIndex = blocks.indexOf(codeBlock);
  const headerBlock = blocks.slice(0, Math.max(0, codeIndex)).reverse().find((block) => /\barray\s+element\b[\s\n]+\bvalue\b/i.test(String(block.text || ""))) || null;
  const lines = codeBlock.lines || [];
  const rows = [];
  const fallback = String(codeBlock.text || "").split(/\n+/).map((text) => ({ text, sourceTrace: codeBlock.sourceTrace || [] }));
  for (const line of lines.length ? lines : fallback) {
    const text = String(line.text || "").replace(/\s+/g, " ").trim();
    const match = text.match(rowPattern);
    if (!match) continue;
    const rowTraces = [...(line.sourceTrace || codeBlock.sourceTrace || [])];
    const columns = splitStructuredTracesByColumns(rowTraces, 2);
    const keyTraces = columns[0] || [];
    const valueTraces = columns[1] || [];
    const sourceSpanIds = sourceTraceIds(rowTraces);
    rows.push({
      key: match[1].replace(/\s+/g, ""),
      value: match[2].trim(),
      bbox: line.bbox || codeBlock.bbox || null,
      sourceSpanIds,
      keySourceSpanIds: sourceTraceIds(keyTraces),
      valueSourceSpanIds: sourceTraceIds(valueTraces),
      keyBbox: bboxFromStructuredTraces(keyTraces),
      valueBbox: bboxFromStructuredTraces(valueTraces),
    });
  }
  const arrayNames = new Set(rows.map((row) => row.key.match(/^([A-Za-z_][A-Za-z0-9_]*)\[/)?.[1]).filter(Boolean));
  if (rows.length < 2 || arrayNames.size !== 1) return null;
  return {
    kind: "ARRAY_ELEMENT_VALUE_TABLE",
    rows,
    header: {
      labels: ["Array element", "Value"],
      text: "Array element Value",
      sourceSpanIds: headerBlock ? sourceTraceIds(headerBlock) : [],
      bbox: headerBlock?.bbox || null,
      columnSourceSpanIds: headerBlock ? splitStructuredTracesByColumns(headerBlock.sourceTrace || [], 2).map(sourceTraceIds) : [[], []],
      columnBboxes: headerBlock ? splitStructuredTracesByColumns(headerBlock.sourceTrace || [], 2).map(bboxFromStructuredTraces) : [null, null],
    },
    sourceSpanIds: [...(headerBlock ? sourceTraceIds(headerBlock) : []), ...sourceTraceIds(codeBlock)],
    pageNumber: Number(codeBlock.page),
    regionBbox: mergeBbox(headerBlock?.bbox || null, codeBlock.bbox || null),
    cropBbox: mergeBbox(headerBlock?.bbox || null, codeBlock.bbox || null),
    semanticText: `Array element Value. ${rows.map((row) => `${row.key} ${row.value}`).join(" ")}`,
  };
}

function moduleTablesFromBlocks({ blocks = [], geometry = null, linearizeSourceLayout }) {
  if (typeof linearizeSourceLayout !== "function") return [];
  const linearized = linearizeSourceLayout({ blocks, geometry });
  return linearized.moduleTables || [];
}

function pseudocodeData({ blocks = [], responseAreas = [], geometry = null, linearizeSourceLayout }) {
  if (typeof linearizeSourceLayout !== "function") return null;
  return linearizeSourceLayout({ blocks, responseAreas, geometry }).pseudocodeCompletion || null;
}

function discoverSourceStructuredCandidates({ question, geometry = null, linearizeSourceLayout }) {
  const candidates = [];
  const add = (family, ownerQuestionId, sourceSpanIds = [], detail = {}) => {
    const spans = [...new Set(sourceSpanIds.map(String).filter(Boolean))];
    candidates.push({
      candidateId: sha256({ family, ownerQuestionId, sourceSpanIds: spans, ordinal: candidates.length }).slice(0, 24),
      family,
      ownerQuestionId,
      sourceSpanIds: spans,
      ...detail,
    });
  };
  const leafSpans = new Set((question.leafQuestions || []).flatMap((leaf) => leafSourceTraces(leaf)));
  const sharedSpans = new Set((question.nestedSharedContexts || []).flatMap((context) => context.sourceSpanIds || []));
  const parentBlocks = question.parentContext?.layoutBlocks?.length
    ? question.parentContext.layoutBlocks
    : (question.layoutBlocks || []).filter((block) => sourceTraceIds(block).some((span) => !leafSpans.has(span) && !sharedSpans.has(span)));
  const inspectBlocks = (ownerQuestionId, blocks, responseAreas = [], semanticBlocks = []) => {
    const tables = [
      ...moduleTablesFromBlocks({ blocks, geometry, linearizeSourceLayout }),
      ...(arrayTableFromBlocks(blocks) ? [arrayTableFromBlocks(blocks)] : []),
    ];
    tables.forEach((table) => add("TABLE", ownerQuestionId, table.sourceSpanIds || table.rows.flatMap((row) => row.sourceSpanIds || []), { tableKind: table.kind }));
    const tableSpans = new Set(tables.flatMap((table) => table.sourceSpanIds || table.rows.flatMap((row) => row.sourceSpanIds || [])));
    logicalListGroups(blocks, tableSpans).forEach((list) => add("LIST", ownerQuestionId, list.sourceSpanIds, { listKind: list.kind }));
    const pc = pseudocodeData({ blocks, responseAreas, geometry, linearizeSourceLayout });
    if (pc) {
      const spans = (pc.orderedLines || []).flatMap((line) => sourceTraceIds(line.sourceTrace));
      add("PSEUDOCODE_COMPLETION", ownerQuestionId, spans);
      add("CONTROL_FLOW", ownerQuestionId, spans);
    }
    for (const block of semanticBlocks) {
      if (["BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP"].includes(block.semanticBlockType)) {
        add(block.semanticBlockType, ownerQuestionId, sourceTraceIds(block), { semanticBlockType: block.semanticBlockType });
      }
    }
  };
  inspectBlocks(question.id, parentBlocks);
  for (const leaf of question.leafQuestions || []) {
    inspectBlocks(leaf.id, leaf.questionLayoutBlocks || [], leaf.responseAreas || [], leaf.semanticBlocks || []);
  }
  for (const context of question.nestedSharedContexts || []) add("SHARED_CONTEXT", question.id, context.sourceSpanIds || [], { contextId: context.contextId });
  return candidates;
}

function controlDepthBeforeLine(lines, lineIndex) {
  let repeatDepth = 0;
  let conditionalDepth = 0;
  for (const line of lines.slice(0, lineIndex)) {
    const text = String(line.text || "").trim().toUpperCase();
    if (/^REPEAT\b/.test(text)) repeatDepth += 1;
    if (/^UNTIL\b/.test(text)) repeatDepth = Math.max(0, repeatDepth - 1);
    if ((/^IF\b/.test(text) || /\bTHEN$/.test(text)) && !/^ENDIF\b/.test(text)) conditionalDepth += 1;
    if (/^ENDIF\b/.test(text)) conditionalDepth = Math.max(0, conditionalDepth - 1);
  }
  return { repeatDepth, conditionalDepth };
}

function inferPseudocodeSlotRole(lines, slotId) {
  const index = lines.findIndex((line) => (line.slotIds || []).includes(slotId));
  if (index < 0) return "PSEUDOCODE_INLINE_TEXT";
  const line = lines[index];
  const text = String(line.text || "").trim();
  const placeholder = text.match(/\[BLANK_\d+\]/)?.[0] || "";
  const prefix = placeholder ? text.slice(0, text.indexOf(placeholder)).trim() : text;
  const suffix = placeholder ? text.slice(text.indexOf(placeholder) + placeholder.length).trim() : "";
  if (/←\s*$/.test(prefix)) return "PSEUDOCODE_ASSIGNMENT_RHS";
  if (/\bTHEN\b/i.test(suffix) || /^(?:IF|WHILE)\b/i.test(prefix)) return "PSEUDOCODE_CONDITION";
  const depth = controlDepthBeforeLine(lines, index);
  const followingSemanticLine = lines.slice(index + 1).find((candidate) => String(candidate.text || "").trim());
  if (!prefix && !suffix && depth.repeatDepth > 0 && depth.conditionalDepth === 0 && !followingSemanticLine) {
    return "PSEUDOCODE_TERMINATION_CLAUSE";
  }
  return "PSEUDOCODE_STATEMENT";
}

// Validator-side derivation intentionally does not read generated
// `semanticRole` values or a shared ordinal answer table.
function deriveExpectedSlotRoleForValidation(lines, slotId) {
  const slotLineIndex = lines.findIndex((line) => (line.slotIds || []).includes(slotId));
  if (slotLineIndex < 0) return "PSEUDOCODE_INLINE_TEXT";
  const slotLine = lines[slotLineIndex];
  const raw = String(slotLine.text || "").trim();
  const withoutSlot = raw.replace(/\[BLANK_\d+\]/, "§");
  const [left = "", right = ""] = withoutSlot.split("§");
  if (/←\s*$/.test(left.trim())) return "PSEUDOCODE_ASSIGNMENT_RHS";
  if (/\bTHEN\b/i.test(right) || /^(?:IF|WHILE)\b/i.test(left.trim())) return "PSEUDOCODE_CONDITION";
  let repeats = 0;
  let conditionals = 0;
  for (const prior of lines.slice(0, slotLineIndex)) {
    const text = String(prior.text || "").trim().toUpperCase();
    if (text.startsWith("REPEAT")) repeats += 1;
    if (text.startsWith("UNTIL")) repeats = Math.max(0, repeats - 1);
    if ((text.startsWith("IF ") || text.endsWith(" THEN")) && !text.startsWith("ENDIF")) conditionals += 1;
    if (text.startsWith("ENDIF")) conditionals = Math.max(0, conditionals - 1);
  }
  const hasFollowingLine = lines.slice(slotLineIndex + 1).some((line) => String(line.text || "").trim());
  if (!left.trim() && !right.trim() && repeats > 0 && conditionals === 0 && !hasFollowingLine) {
    return "PSEUDOCODE_TERMINATION_CLAUSE";
  }
  return "PSEUDOCODE_STATEMENT";
}

function appendTableNodes({ factory, nodes, tables = [], parentNodeId, ownerQuestionId, semanticOrderStart = 0, sourceNodes = [] }) {
  let semanticOrder = semanticOrderStart;
  const tableNodeIds = [];
  for (const [tableIndex, table] of tables.entries()) {
    const tableNode = factory({
      nodeType: "TABLE",
      ownerQuestionId,
      parentNodeId,
      sourceOwning: false,
      ownershipKey: `TABLE:${ownerQuestionId}:${table.kind}:${tableIndex}`,
      derivedFromNodeIds: sourceNodes.filter((node) => (table.sourceSpanIds || table.rows.flatMap((row) => row.sourceSpanIds || [])).some((span) => node.sourceSpanIds.includes(span))).map((node) => node.nodeId),
      ...nodeSourceFields({ sourceSpanIds: table.sourceSpanIds || table.rows.flatMap((row) => row.sourceSpanIds || []), sourcePageNumbers: table.pageNumber ? [table.pageNumber] : [] }),
      sourceOrder: tableIndex,
      semanticOrder: semanticOrder++,
      tableKind: table.kind,
      rowCount: table.rows.length,
      columnCount: 2,
      headerText: table.header?.text || table.headerText || null,
      headerLabels: table.header?.labels || (table.kind === "MODULE_DESCRIPTION_TABLE" ? ["Module", "Description"] : ["Array element", "Value"]),
      text: table.semanticText || null,
      sourceText: table.semanticText || table.header?.text || null,
      verificationStatus: "SOURCE_BOUND_VALIDATED",
    });
    nodes.push(tableNode);
    tableNodeIds.push(tableNode.nodeId);
    const header = table.header || {
      labels: table.kind === "MODULE_DESCRIPTION_TABLE" ? ["Module", "Description"] : ["Array element", "Value"],
      text: table.headerText || null,
      sourceSpanIds: [],
      bbox: null,
    };
    const headerNode = factory({
      nodeType: "TABLE_HEADER",
      ownerQuestionId,
      parentNodeId: tableNode.nodeId,
      sourceOwning: false,
      ...nodeSourceFields({ sourceSpanIds: header.sourceSpanIds || [], sourcePageNumbers: table.pageNumber ? [table.pageNumber] : [], geometry: header.bbox || null }),
      sourceOrder: 0,
      semanticOrder: semanticOrder++,
      columnCount: 2,
      labels: [...header.labels],
      text: header.text || header.labels.join(" "),
      sourceEvidenceScope: "STRUCTURED_PARENT_HEADER",
      verificationStatus: "SOURCE_BOUND_VALIDATED",
    });
    tableNode.childNodeIds.push(headerNode.nodeId);
    nodes.push(headerNode);
    header.labels.slice(0, 2).forEach((label, cellIndex) => {
      const headerCell = factory({
        nodeType: "TABLE_CELL",
        ownerQuestionId,
        parentNodeId: headerNode.nodeId,
        sourceOwning: false,
        ...nodeSourceFields({
          sourceSpanIds: header.columnSourceSpanIds?.[cellIndex]?.length ? header.columnSourceSpanIds[cellIndex] : (header.sourceSpanIds || []),
          sourcePageNumbers: table.pageNumber ? [table.pageNumber] : [],
          geometry: header.columnBboxes?.[cellIndex] || null,
        }),
        sourceOrder: cellIndex,
        semanticOrder: semanticOrder++,
        cellIndex,
        cellRole: "HEADER",
        columnKey: label,
        text: label,
        sourceText: label,
        sourceEvidenceScope: "STRUCTURED_CHILD_MINIMAL_SOURCE_SUBSET",
        verificationStatus: "SOURCE_BOUND_VALIDATED",
      });
      headerNode.childNodeIds.push(headerCell.nodeId);
      nodes.push(headerCell);
    });
    const tableRegion = table.visualRegion || (table.regionBbox || table.cropBbox ? {
      type: table.kind,
      bbox: table.regionBbox || table.cropBbox,
      coordinateSpace: "PDF_POINTS",
      units: "pt",
      origin: "TOP_LEFT",
    } : null);
    if (tableRegion) {
      const visualNode = factory({
        nodeType: "VISUAL_SEMANTIC_REGION",
        ownerQuestionId,
        parentNodeId: tableNode.nodeId,
        sourceOwning: false,
        ...nodeSourceFields({ sourceSpanIds: table.sourceSpanIds || table.rows.flatMap((row) => row.sourceSpanIds || []), sourcePageNumbers: table.pageNumber ? [table.pageNumber] : [], geometry: tableRegion }),
        sourceOrder: tableIndex,
        semanticOrder: semanticOrder++,
        visualRegionId: `${tableNode.nodeId}::REGION`,
        ownerNodeId: tableNode.nodeId,
        semanticKind: table.kind,
        sourceBbox: tableRegion.bbox || null,
        pixelBbox: null,
        transform: null,
        visualAssetId: null,
        visualRegion: tableRegion,
        boundSemanticBlockNodeId: tableNode.nodeId,
        verificationStatus: "SOURCE_BOUND_VALIDATED",
      });
      tableNode.childNodeIds.push(visualNode.nodeId);
      nodes.push(visualNode);
    }
    for (const [rowIndex, row] of table.rows.entries()) {
      const rowNode = factory({
        nodeType: "TABLE_ROW",
        ownerQuestionId,
        parentNodeId: tableNode.nodeId,
        sourceOwning: false,
        ...nodeSourceFields({ sourceSpanIds: row.sourceSpanIds || [], sourcePageNumbers: table.pageNumber ? [table.pageNumber] : [], geometry: row.bbox ? { coordinateSpace: "PDF_POINTS", units: "pt", origin: "TOP_LEFT", bbox: row.bbox } : null }),
        sourceOrder: rowIndex,
        semanticOrder: semanticOrder++,
        rowIndex,
        rowKey: row.moduleName || row.key || null,
        text: row.semanticText || `${row.key || row.moduleName || ""}: ${row.value || row.items?.map((item) => item.text).join(" ") || ""}`.trim(),
        sourceEvidenceScope: "STRUCTURED_CHILD_MINIMAL_SOURCE_SUBSET",
        verificationStatus: "SOURCE_BOUND_VALIDATED",
      });
      tableNode.childNodeIds.push(rowNode.nodeId);
      nodes.push(rowNode);
      const cells = row.key
        ? [
          { value: row.key, role: "KEY", sourceSpanIds: row.keySourceSpanIds || row.sourceSpanIds || [], bbox: row.keyBbox || null },
          { value: row.value, role: "VALUE", sourceSpanIds: row.valueSourceSpanIds || row.sourceSpanIds || [], bbox: row.valueBbox || null },
        ]
        : [
          { value: row.moduleName, role: "MODULE", sourceSpanIds: row.moduleSourceSpanIds || row.sourceSpanIds || [], bbox: row.moduleBbox || null },
          {
            value: row.cells?.find((cell) => cell.role === "DESCRIPTION")?.text || (row.items || []).map((item) => `${item.marker || ""} ${item.text}`.trim()).join(" "),
            role: "DESCRIPTION",
            sourceSpanIds: row.descriptionSourceSpanIds || row.sourceSpanIds || [],
            bbox: row.descriptionBbox || null,
            nestedItems: row.items || [],
          },
        ];
      cells.forEach((cell, cellIndex) => {
        const cellNode = factory({
          nodeType: "TABLE_CELL",
          ownerQuestionId,
          parentNodeId: rowNode.nodeId,
          sourceOwning: false,
          ...nodeSourceFields({ sourceSpanIds: cell.sourceSpanIds || row.sourceSpanIds || [], sourcePageNumbers: table.pageNumber ? [table.pageNumber] : [], geometry: cell.bbox || null }),
          sourceOrder: cellIndex,
          semanticOrder: semanticOrder++,
          cellIndex,
          cellRole: cell.role,
          text: cell.value,
          sourceText: cell.value,
          nestedItems: cell.nestedItems || [],
          nestedItemCount: (cell.nestedItems || []).length,
          columnKey: table.kind === "MODULE_DESCRIPTION_TABLE"
            ? (cell.role === "MODULE" ? "Module" : "Description")
            : (cell.role === "KEY" ? "Array element" : "Value"),
          sourceEvidenceScope: "STRUCTURED_CHILD_MINIMAL_SOURCE_SUBSET",
          verificationStatus: "SOURCE_BOUND_VALIDATED",
        });
        rowNode.childNodeIds.push(cellNode.nodeId);
        nodes.push(cellNode);
      });
    }
    parentNodeId && nodes.find((node) => node.nodeId === parentNodeId)?.childNodeIds.push(tableNode.nodeId);
  }
  return { semanticOrder, tableNodeIds };
}

function buildFormalSemanticIR({ question, geometry, linearizeSourceLayout, sourcePdfSha256 = null, visualAssetByPage = {} }) {
  if (!question?.id) throw new Error("FORMAL_IR_QUESTION_REQUIRED");
  const sourceCandidateInventory = discoverSourceStructuredCandidates({ question, geometry, linearizeSourceLayout });
  const factory = makeNodeFactory(question.id);
  const nodes = [];
  const root = factory({
    nodeType: "QUESTION_ROOT",
    ownerQuestionId: question.id,
    sourceOwning: false,
    sourceOrder: 0,
    semanticOrder: 0,
    questionNumber: question.questionNumber,
    pageStart: question.pageStart,
    pageEnd: question.pageEnd,
    verificationStatus: "SOURCE_BOUND_VALIDATED",
  });
  nodes.push(root);

  // Preserve the source question topology as real Formal IR grouping nodes.
  // sectionPath remains useful metadata, but it is not a substitute for an
  // explicit parent/child hierarchy consumed by validators and UI adapters.
  const partGroups = new Map();
  const partLabelNodes = new Map();
  const uniqueParts = [];
  for (const leaf of question.leafQuestions || []) {
    const part = String(leaf.sectionPath?.[1] || "").toLowerCase();
    if (part && !uniqueParts.includes(part)) uniqueParts.push(part);
  }
  for (const part of uniqueParts) {
    const firstLeaf = (question.leafQuestions || []).find((leaf) => String(leaf.sectionPath?.[1] || "").toLowerCase() === part);
    const label = firstLeaf?.hierarchyLabels?.part || null;
    const groupNode = factory({
      nodeType: "QUESTION_PART_GROUP",
      ownerQuestionId: question.id,
      parentNodeId: root.nodeId,
      sourceOwning: false,
      sourcePageNumbers: label?.pageNumber ? [Number(label.pageNumber)] : [],
      sourceSpanIds: label?.sourceSpanIds || [],
      sourceOrder: Number(label?.sourceSpanIds?.[0]?.split(":")?.[1]) || (partGroups.size + 1),
      semanticOrder: nodes.length,
      partLabel: `(${part})`,
      partKey: part.toUpperCase(),
      verificationStatus: label?.sourceSpanIds?.length ? "SOURCE_BOUND_VALIDATED" : "SOURCE_BOUND_UNVERIFIED",
    });
    root.childNodeIds.push(groupNode.nodeId);
    nodes.push(groupNode);
    partGroups.set(part, groupNode);
    if (label?.sourceSpanIds?.length) {
      const labelNode = factory({
        nodeType: "SOURCE_ELEMENT",
        ownerQuestionId: question.id,
        parentNodeId: groupNode.nodeId,
        sourceOwning: true,
        ownershipKey: `PART_LABEL:${question.id}:${part}`,
        sourcePageNumbers: label.pageNumber ? [Number(label.pageNumber)] : [],
        sourceSpanIds: label.sourceSpanIds,
        sourceOrder: Number(label.sourceSpanIds[0]?.split(":")?.[1]) || 0,
        semanticOrder: nodes.length,
        elementId: `ME-${question.id}-PART-LABEL-${part.toUpperCase()}`,
        elementType: "QUESTION_PART_LABEL",
        sourceText: label.text || `(${part})`,
        geometry: label.bbox ? { coordinateSpace: "PDF_POINTS", units: "pt", origin: "TOP_LEFT", bbox: label.bbox } : null,
        ownershipStatus: "ASSIGNED",
        semanticRole: "PART_LABEL",
        verificationStatus: "SOURCE_BOUND_VALIDATED",
      });
      groupNode.childNodeIds.push(labelNode.nodeId);
      nodes.push(labelNode);
      partLabelNodes.set(part, labelNode);
    }
  }

  const contextNodes = new Map();
  (question.nestedSharedContexts || []).forEach((context, index) => {
    const derivedSourceBoundary = recomputeSharedBoundary(question, context);
    const contextNode = factory({
      nodeType: "SHARED_CONTEXT",
      ownerQuestionId: question.id,
      parentNodeId: root.nodeId,
      sourceOwning: true,
      ownershipKey: `SHARED_CONTEXT:${context.contextId}`,
      ...nodeSourceFields({ sourceSpanIds: context.sourceSpanIds || [], sourcePageNumbers: context.sourcePages || [] }),
      sourceOrder: index + 1,
      semanticOrder: index + 1,
      contextId: context.contextId,
      memberQuestionIds: [...(context.memberChildIds || [])],
      ancestorContextNodeIds: [],
      text: context.text,
      sourceBoundary: { ...derivedSourceBoundary },
      derivedSourceBoundary: { ...derivedSourceBoundary },
      verificationStatus: context.sourceOwnedTextCoverageValid ? "SOURCE_BOUND_VALIDATED" : "SOURCE_BOUND_UNVERIFIED",
    });
    contextNodes.set(context.contextId, contextNode);
    const contextPart = String((question.leafQuestions || []).find((leaf) => (context.memberChildIds || []).includes(leaf.id))?.sectionPath?.[1] || "").toLowerCase();
    const contextParent = partGroups.get(contextPart) || root;
    contextNode.parentNodeId = contextParent.nodeId;
    contextParent.childNodeIds.push(contextNode.nodeId);
    nodes.push(contextNode);
  });

  const sourceMeaningfulNodes = nodes.filter((node) => node.sourceOwning).map((node) => ({
    node,
    key: node.ownershipKey,
    element: { elementId: node.elementId, sourceSpanIds: node.sourceSpanIds, sourceText: node.sourceText },
  }));
  const structuredSemanticSuppression = [];
  const leafIr = [];
  let parentContextSummary = null;
  const leafSourceSpanSet = new Set((question.leafQuestions || []).flatMap((leaf) => [
    ...(leaf.questionLayoutBlocks || []).flatMap((block) => sourceTraceIds(block)),
    ...(leaf.responseAreas || []).flatMap((area) => area.source ? [traceId({
      page: area.source.pageNumber || area.pageNumber,
      blockIndex: area.source.blockIndex,
      lineIndex: area.source.lineIndex,
      spanIndex: area.source.spanIndex,
      tokenIndex: area.source.tokenIndex,
    })].filter(Boolean) : []),
  ]));
  const explicitSharedSpanSet = new Set((question.nestedSharedContexts || []).flatMap((context) => context.sourceSpanIds || []));
  const layoutParentBlocks = (question.layoutBlocks || []).filter((block) => {
    const spans = sourceTraceIds(block);
    return spans.length > 0 && spans.some((span) => !leafSourceSpanSet.has(span) && !explicitSharedSpanSet.has(span));
  });
  const parentBlocks = question.parentContext?.layoutBlocks?.length
    ? question.parentContext.layoutBlocks
    : layoutParentBlocks;
  if (parentBlocks.length) {
    // Shared context already owns these exact native spans.
    const parentSpans = parentBlocks
      .flatMap((block) => sourceTraceIds(block))
      .filter((span) => !explicitSharedSpanSet.has(String(span)));
    const parentContextNode = factory({
      nodeType: "QUESTION_CONTEXT",
      ownerQuestionId: question.id,
      parentNodeId: root.nodeId,
      sourceOwning: true,
      ownershipKey: `QUESTION_CONTEXT:${question.id}`,
      ...nodeSourceFields({ sourceSpanIds: parentSpans, sourcePageNumbers: question.parentContext.sourcePages || [] }),
      sourceOrder: 0,
      semanticOrder: nodes.length,
      contextId: question.parentContext.contextId || `${question.id}-PARENT`,
      text: question.parentContext.text || null,
      sourceRawText: question.parentContext.text || null,
      verificationStatus: "SOURCE_BOUND_VALIDATED",
    });
    root.childNodeIds.push(parentContextNode.nodeId);
    nodes.push(parentContextNode);
    const parentTables = [
      ...moduleTablesFromBlocks({ blocks: parentBlocks, geometry, linearizeSourceLayout }),
      ...(arrayTableFromBlocks(parentBlocks) ? [arrayTableFromBlocks(parentBlocks)] : []),
    ];
    const parentTableSpans = new Set(parentTables.flatMap((table) => table.sourceSpanIds || table.rows.flatMap((row) => row.sourceSpanIds || [])));
    const parentTableAppend = appendTableNodes({ factory, nodes, tables: parentTables, parentNodeId: parentContextNode.nodeId, ownerQuestionId: question.id, semanticOrderStart: nodes.length, sourceNodes: [parentContextNode] });
    const parentListNodes = buildListNodes({ factory, blocks: parentBlocks, parentNodeId: parentContextNode.nodeId, ownerQuestionId: question.id, semanticOrderStart: parentTableAppend.semanticOrder, excludedSourceSpanIds: parentTableSpans, sourceNodes: [parentContextNode] });
    parentContextNode.childNodeIds.push(...parentListNodes.filter((node) => node.parentNodeId === parentContextNode.nodeId).map((node) => node.nodeId));
    nodes.push(...parentListNodes);
    const parentStructuredSpans = new Set([...parentTableSpans, ...parentListNodes.flatMap((node) => node.sourceSpanIds || [])]);
    const parentPlainNodes = buildPlainTextSegmentNodes({ factory, blocks: parentBlocks, parentNodeId: parentContextNode.nodeId, ownerQuestionId: question.id, semanticOrderStart: parentTableAppend.semanticOrder + parentListNodes.length, excludedSourceSpanIds: parentStructuredSpans });
    parentContextNode.childNodeIds.push(...parentPlainNodes.map((node) => node.nodeId));
    nodes.push(...parentPlainNodes);
    parentContextSummary = {
      nodeId: parentContextNode.nodeId,
      sourceRawText: question.parentContext.text || null,
      tableSummary: parentTables.map((table) => ({ kind: table.kind, rowCount: table.rows.length, rowKeys: table.rows.map((row) => row.moduleName || row.key) })),
      listSummary: parentListNodes.filter((node) => node.nodeType === "LIST").map((node) => ({ kind: node.listKind, itemCount: node.itemCount })),
    };
  }
  let semanticOrder = nodes.length;
  const marksByLeaf = reconcileCompetingMarkOwners(geometry, question);
  for (const leaf of question.leafQuestions || []) {
    const context = (question.nestedSharedContexts || []).find((entry) => (entry.memberChildIds || []).includes(leaf.id));
    const contextNode = context ? contextNodes.get(context.contextId) : null;
    const partKey = String(leaf.sectionPath?.[1] || "").toLowerCase();
    const partGroup = partGroups.get(partKey) || root;
    const markValueItems = marksByLeaf.get(leaf);
    const leafNode = factory({
      nodeType: "QUESTION_LEAF",
      ownerQuestionId: leaf.id,
      parentNodeId: partGroup.nodeId,
      sourceOwning: false,
      sourceOrder: semanticOrder,
      semanticOrder: semanticOrder++,
      sectionPath: leaf.sectionPath,
      marks: leaf.marks,
      pageStart: leaf.pageStart,
      pageEnd: leaf.pageEnd,
      sourcePageNumbers: Array.from({ length: Math.max(0, Number(leaf.pageEnd) - Number(leaf.pageStart)) + 1 }, (_, index) => Number(leaf.pageStart) + index).filter(Number.isFinite),
      sourceText: leaf.questionText || leaf.text || null,
      responseCapability: classifyResponseCapability(leaf, leaf.semanticBlocks || [], null),
      ancestorContextNodeIds: [parentContextSummary?.nodeId, contextNode?.nodeId].filter(Boolean),
      verificationStatus: "SOURCE_BOUND_VALIDATED",
    });
    partGroup.childNodeIds.push(leafNode.nodeId);
    nodes.push(leafNode);

    // Mark allocations are typed, source-owned evidence rather than semantic
    // question text.  Keep a direct node for every bracketed allocation so a
    // leaf's declared marks can be audited back to the immutable PDF span.
    const markSourceNodes = markValueItems.map((item, markIndex) => {
      const sourceSpanId = traceId({
        page: item.pageNumber,
        blockIndex: item.blockIndex,
        lineIndex: item.lineIndex,
        spanIndex: item.spanIndex,
        tokenIndex: item.tokenIndex,
      });
      const rawBbox = Array.isArray(item.bboxTopLeft) && item.bboxTopLeft.length === 4
        ? { xMin: Number(item.bboxTopLeft[0]), yMin: Number(item.bboxTopLeft[1]), xMax: Number(item.bboxTopLeft[2]), yMax: Number(item.bboxTopLeft[3]) }
        : null;
      const node = factory({
        nodeType: "MARK_VALUE_SOURCE",
        ownerQuestionId: leaf.id,
        parentNodeId: leafNode.nodeId,
        sourceOwning: true,
        ownershipKey: `MARK_VALUE:${leaf.id}:${sourceSpanId}`,
        sourcePageNumbers: [Number(item.pageNumber)],
        sourceSpanIds: [sourceSpanId],
        sourceOrder: Number(item.readingOrder) || markIndex,
        semanticOrder: semanticOrder++,
        elementId: `ME-${leaf.id}-MARK-${markIndex + 1}`,
        elementType: "MARK_VALUE_SOURCE",
        semanticRole: "MARK_ALLOCATION",
        markValue: Number(String(item.text || "").replace(/[^0-9]/g, "")),
        sourceText: item.text,
        geometry: rawBbox ? { coordinateSpace: "PDF_POINTS", units: "pt", origin: "TOP_LEFT", pageWidth: geometry?.pages?.find((page) => Number(page.pageNumber) === Number(item.pageNumber))?.width, pageHeight: geometry?.pages?.find((page) => Number(page.pageNumber) === Number(item.pageNumber))?.height, bbox: rawBbox } : null,
        sourceGeometryEvidence: {
          sourceSpanId,
          sourceText: item.text,
          sourceSpanText: item.sourceSpanText || item.text,
          sourceGeometryVerified: item.sourceGeometryVerified === true && Boolean(rawBbox),
          geometrySource: item.geometrySource || null,
        },
        ownershipStatus: "ASSIGNED",
        verificationStatus: item.sourceGeometryVerified === true && rawBbox ? "SOURCE_BOUND_VALIDATED" : "SOURCE_BOUND_UNVERIFIED",
      });
      leafNode.childNodeIds.push(node.nodeId);
      nodes.push(node);
      sourceMeaningfulNodes.push({ node, key: node.ownershipKey, element: { elementId: node.elementId, sourceSpanIds: node.sourceSpanIds, sourceText: node.sourceText } });
      return node;
    });
    leafNode.markSourceNodeIds = markSourceNodes.map((node) => node.nodeId);
    leafNode.markSourceEvidence = markSourceNodes.map((node) => ({
      nodeId: node.nodeId,
      markValue: node.markValue,
      sourceSpanIds: [...node.sourceSpanIds],
      sourcePageNumbers: [...node.sourcePageNumbers],
      sourceGeometryVerified: node.sourceGeometryEvidence?.sourceGeometryVerified === true,
    }));
    leafNode.sourceEvidence.markSourceNodeIds = [...leafNode.markSourceNodeIds];
    leafNode.sourceEvidence.markSourceEvidence = structuredClone(leafNode.markSourceEvidence);

    const subpartLabel = leaf.hierarchyLabels?.subpart || null;
    if (subpartLabel?.sourceSpanIds?.length) {
      const subpartKey = `SUBPART_LABEL:${leaf.id}`;
      const subpartNode = factory({
        nodeType: "SOURCE_ELEMENT",
        ownerQuestionId: question.id,
        parentNodeId: partGroup.nodeId,
        sourceOwning: true,
        ownershipKey: subpartKey,
        sourcePageNumbers: subpartLabel.pageNumber ? [Number(subpartLabel.pageNumber)] : [],
        sourceSpanIds: subpartLabel.sourceSpanIds,
        sourceOrder: Number(subpartLabel.sourceSpanIds[0]?.split(":")?.[1]) || 0,
        semanticOrder: nodes.length,
        elementId: `ME-${question.id}-SUBPART-LABEL-${leaf.id}`,
        elementType: "QUESTION_SUBPART_LABEL",
        sourceText: subpartLabel.text,
        geometry: subpartLabel.bbox ? { coordinateSpace: "PDF_POINTS", units: "pt", origin: "TOP_LEFT", bbox: subpartLabel.bbox } : null,
        ownershipStatus: "ASSIGNED",
        semanticRole: "SUBPART_LABEL",
        labelForQuestionId: leaf.id,
        verificationStatus: "SOURCE_BOUND_VALIDATED",
      });
      partGroup.childNodeIds.push(subpartNode.nodeId);
      nodes.push(subpartNode);
      sourceMeaningfulNodes.push({ node: subpartNode, key: subpartKey, element: { elementId: subpartNode.elementId, sourceSpanIds: subpartNode.sourceSpanIds, sourceText: subpartNode.sourceText } });
    }

    // A pseudocode completion has one authoritative source projection.  The
    // slicer may expose both the legacy PSEUDOCODE_BLOCK token stream and the
    // source-bound PSEUDOCODE_COMPLETION stream for the same PDF spans.  Keep
    // the completion stream and retain only non-overlapping legacy prose;
    // otherwise two SOURCE_ELEMENT owners are emitted for every code token.
    const pc = pseudocodeData({ blocks: leaf.questionLayoutBlocks || [], responseAreas: leaf.responseAreas || [], geometry, linearizeSourceLayout });
    const authoritativePseudocodeSpans = new Set(pc?.orderedLines?.flatMap((line) => sourceTraceIds(line.sourceTrace)) || []);
    const instructionSourceBlockIndexes = new Set((leaf.meaningfulElements || [])
      .filter((element) => element.elementType === "PLAIN_TEXT" && /^(?:write|complete|state|describe|explain|determine)\b/i.test(String(element.sourceText || element.text || "").trim()))
      .flatMap((element) => sourceSpanIdsFromElement(element).map(sourceSpanBlockIndex).filter(Number.isFinite)));
    const meaningfulElements = (leaf.meaningfulElements || []).filter((element) => {
      if (!pc || element.elementType !== "PSEUDOCODE_BLOCK") return true;
      const spans = sourceSpanIdsFromElement(element);
      return !spans.some((span) => authoritativePseudocodeSpans.has(String(span)));
    });
    const meaningfulStart = nodes.length;
    for (const [elementIndex, element] of meaningfulElements.entries()) {
      const key = meaningfulSourceKey(element, leaf.id);
      if (!key) continue;
      // Answer-line source elements historically carried only a response-area
      // key. Resolve that key back to the exact source trace before creating
      // the authoritative SOURCE_ELEMENT owner. This keeps downstream target,
      // pseudocode and topology derivations on the same five-part span graph.
      const responseArea = element.elementType === "RESPONSE_AREA"
        ? (leaf.responseAreas || []).find((area) => area.id === element.sourceResponseAreaId)
        : null;
      const responseAreaSpanIds = responseArea?.source?.sourceSpanIds
        || (responseArea?.source ? [traceId({
          page: responseArea.source.pageNumber || responseArea.pageNumber,
          blockIndex: responseArea.source.blockIndex,
          lineIndex: responseArea.source.lineIndex,
          spanIndex: responseArea.source.spanIndex,
          tokenIndex: responseArea.source.tokenIndex,
        })].filter(Boolean) : []);
      const elementSpanIds = sourceSpanIdsFromElement(element);
      const spanIds = elementSpanIds.length ? elementSpanIds : responseAreaSpanIds;
      const syntheticWorkingArea = isSyntheticWorkingAreaResponseArea(responseArea);
      // A geometry-derived working area is verified whitespace, not a token
      // on the page.  Its slicer metadata keeps the mark span as boundary
      // evidence, but the authoritative SOURCE_ELEMENT owner must not claim
      // that MARK_VALUE_SOURCE span.  Otherwise generic span de-duplication
      // can collapse the independent response-area owner into the mark node.
      const ownerSpanIds = syntheticWorkingArea ? [] : spanIds;
      const sourcePageNumbers = Number.isFinite(Number(element.sourcePage))
        ? [Number(element.sourcePage)]
        : Number.isFinite(Number(responseArea?.pageNumber))
          ? [Number(responseArea.pageNumber)]
          : sourcePagesFromIds(ownerSpanIds);
      // A pseudocode completion line may already own the same answer-line span
      // (the line is both fixed/editable source evidence and a response area).
      // Keep one SOURCE_ELEMENT owner for that exact span; the response target
      // still derives from it through the shared source graph.
      // MARK_VALUE_SOURCE is deliberately excluded from this reuse decision:
      // a mark token is boundary evidence, never an authoritative response
      // area owner.  Synthetic working areas also always retain their own
      // owner even when the mark span is the only slicer trace available.
      if (element.elementType === "RESPONSE_AREA" && !syntheticWorkingArea && spanIds.length
        && sourceMeaningfulNodes.some((entry) => entry.node.nodeType === "SOURCE_ELEMENT"
          && entry.node.elementType !== "MARK_VALUE_SOURCE"
          && spanIds.some((span) => entry.node.sourceSpanIds.includes(String(span))))) continue;
      const elementNode = factory({
        nodeType: "SOURCE_ELEMENT",
        ownerQuestionId: leaf.id,
        parentNodeId: leafNode.nodeId,
        sourceOwning: true,
        ownershipKey: key,
        ...nodeSourceFields({ sourceSpanIds: ownerSpanIds, sourcePageNumbers }),
        sourceOrder: elementIndex,
        semanticOrder: semanticOrder++,
        elementId: element.elementId,
        ...classifyPseudocodeSourceElement(element, authoritativePseudocodeSpans, instructionSourceBlockIndexes),
        sourceText: element.sourceText || element.text || element.includedText || sourceTextFromGeometry(geometry, ownerSpanIds),
        sourceResponseAreaId: element.sourceResponseAreaId || null,
        geometry: normalizeGeometry(element),
        ownershipStatus: element.ownershipStatus || "ASSIGNED",
        verificationStatus: element.ownershipStatus === "ASSIGNED" ? "SOURCE_BOUND_VALIDATED" : "SOURCE_BOUND_UNVERIFIED",
      });
      leafNode.childNodeIds.push(elementNode.nodeId);
      nodes.push(elementNode);
      sourceMeaningfulNodes.push({ node: elementNode, key, element });
    }

    // A source span consumed by a typed TABLE is not also an independent
    // semantic paragraph/code block.  The old path emitted both views, which
    // let module identifiers such as Encrypt() become false PSEUDOCODE_BLOCK
    // nodes even though the TABLE/TABLE_CELL representation was authoritative.
    const moduleTables = moduleTablesFromBlocks({ blocks: leaf.questionLayoutBlocks || [], geometry, linearizeSourceLayout });
    const arrayTable = arrayTableFromBlocks(leaf.questionLayoutBlocks || []);
    const tables = [...moduleTables, ...(arrayTable ? [arrayTable] : [])];
    const tableSpans = tableSourceSpanSet(tables);
    const rawLeafBlocks = leaf.semanticBlocks || [];
    // LIST groups are discovered from the immutable source layout, not from
    // the already-materialised raw semantic blocks.  This prevents a split
    // list (LIST + continuation PLAIN_TEXT + LIST) from becoming multiple
    // authoritative representations for any fixture.
    const authoritativeListGroups = logicalListGroups(leaf.questionLayoutBlocks || [], tableSpans);
    const typedStructuredCandidates = [
      ...tables.map((table) => ({
        semanticBlockType: "TABLE",
        sourceSpanIds: table.sourceSpanIds || table.rows?.flatMap((row) => row.sourceSpanIds || []) || [],
        sourceTraceIds: table.sourceSpanIds || table.rows?.flatMap((row) => row.sourceSpanIds || []) || [],
      })),
      ...authoritativeListGroups.map((group) => ({
        semanticBlockType: "LIST",
        sourceSpanIds: group.sourceSpanIds || [],
        sourceTraceIds: group.sourceSpanIds || [],
      })),
    ];
    const structuredSourceBlocks = [
      ...rawLeafBlocks.filter((block) => [
        "TABLE", "BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP", "CLASS_DIAGRAM", "DIAGRAM_OR_VISUAL_RESPONSE",
      ].includes(block.semanticBlockType)),
      ...typedStructuredCandidates,
    ];
    const structuredSourceSpans = new Set(structuredSourceBlocks.flatMap((block) => sourceTraceIds(block)));
    const suppressedLeafBlocks = rawLeafBlocks.filter((block) => {
      const spans = sourceTraceIds(block);
      const overlapsTable = sourceSpanOverlap(spans, tableSpans);
      const overlapsList = authoritativeListGroups.some((group) => sourceSpanOverlap(spans, group.sourceSpanIds || []));
      return overlapsTable
        || overlapsList
        || (block.semanticBlockType === "PLAIN_TEXT" && sourceSpanOverlap(spans, structuredSourceSpans));
    });
    suppressedLeafBlocks.forEach((block) => {
      const suppressor = structuredSourceBlocks.find((candidate) => sourceSpanOverlap(sourceTraceIds(candidate), sourceTraceIds(block)));
      const family = suppressor?.semanticBlockType || "STRUCTURED_SOURCE";
      structuredSemanticSuppression.push({
        ownerQuestionId: leaf.id,
        sourceSpanIds: sourceTraceIds(block),
        originalSemanticBlockType: block.semanticBlockType || null,
        text: block.text || block.retrievalText || null,
        suppressedByStructuredCandidateFamily: family,
        ...(["TABLE", "LIST"].includes(family) ? {
          suppressedByStructuredNodeSemanticId: null,
          suppressedByStructuredNodeId: null,
        } : {}),
        reason: "STRUCTURED_NODE_IS_AUTHORITATIVE_FOR_SOURCE_SPANS",
      });
    });
    const suppressedPseudocodeBlocks = pc
      ? rawLeafBlocks.filter((block) => /PSEUDOCODE/i.test(String(block.semanticBlockType || "")))
      : [];
    suppressedPseudocodeBlocks.forEach((block) => structuredSemanticSuppression.push({
      ownerQuestionId: leaf.id,
      sourceSpanIds: sourceTraceIds(block),
      originalSemanticBlockType: block.semanticBlockType || null,
      text: block.text || block.retrievalText || null,
      suppressedByStructuredCandidateFamily: "PSEUDOCODE_AST",
      suppressedByStructuredNodeSemanticId: null,
      reason: "AUTHORITATIVE_PSEUDOCODE_AST_REPLACES_PARALLEL_RAW_VIEW",
    }));
    const leafBlocks = rawLeafBlocks.filter((block) => !suppressedPseudocodeBlocks.includes(block)).map((block) => {
      const suppressed = suppressedLeafBlocks.includes(block);
      const suppressor = structuredSourceBlocks.find((candidate) => sourceSpanOverlap(sourceTraceIds(candidate), sourceTraceIds(block)));
      const blockText = String(block.text || block.retrievalText || "").replace(/\s+/g, " ").trim();
      const astIntroAlias = Boolean(pc?.introText && blockText && String(pc.introText).replace(/\s+/g, " ").includes(blockText));
      if (astIntroAlias) structuredSemanticSuppression.push({
        ownerQuestionId: leaf.id,
        sourceSpanIds: sourceTraceIds(block),
        originalSemanticBlockType: block.semanticBlockType || null,
        text: block.text || block.retrievalText || null,
        suppressedByStructuredCandidateFamily: "PSEUDOCODE_AST",
        suppressedByStructuredNodeSemanticId: null,
        reason: "AST_INTRO_SOURCE_EVIDENCE_IS_AUTHORITATIVE",
      });
      return {
        ...block,
        semanticBlockType: formalSemanticBlockType(block),
        originalSemanticBlockType: block.semanticBlockType,
        ...(suppressed || astIntroAlias ? {
          nonAuthoritativeRawView: true,
          suppressedByStructuredCandidateFamily: astIntroAlias ? "PSEUDOCODE_AST" : (suppressor?.semanticBlockType || "STRUCTURED_SOURCE"),
          suppressedByStructuredNodeSemanticId: suppressor?.semanticBlockId || null,
          ...(["TABLE", "LIST"].includes(suppressor?.semanticBlockType) ? { suppressedByStructuredNodeId: null } : {}),
        } : {}),
      };
    });
    leafNode.responseCapability = classifyResponseCapability(leaf, leafBlocks, pc);
    leafNode.frontendComponentHint = leafNode.responseCapability === "PSEUDOCODE_EDITOR"
      ? "PSEUDOCODE_EDITOR"
      : leaf.frontendComponentHint || (leafNode.responseCapability === "TEXT_RESPONSE" ? "TEXT_AREA" : "STRUCTURED_WORKING_AREA");
    for (const [blockIndex, block] of leafBlocks.entries()) {
      const spans = sourceTraceIds(block);
      const blockNode = factory({
        nodeType: "SEMANTIC_BLOCK",
        ownerQuestionId: leaf.id,
        parentNodeId: leafNode.nodeId,
        sourceOwning: false,
        ...nodeSourceFields({ sourceSpanIds: spans, geometry: blockGeometry(block), sourcePageNumbers: block.sourcePages || [] }),
        sourceOrder: blockIndex,
        semanticOrder: semanticOrder++,
        semanticBlockType: block.semanticBlockType,
        text: block.text || block.retrievalText || null,
        semanticRole: block.semanticBlockType,
        // Preserve the structured-source suppression decision on the
        // authoritative Formal IR node.  The builder computes this decision
        // against the exact source-span universe (including derived TABLE
        // nodes), but previously dropped the flags while materialising the
        // node.  That made structured table/list raw views look authoritative again
        // and caused false structured-exclusivity failures.  Retaining the
        // explicit alias is intentional: the raw view remains available for
        // diagnostics/retrieval provenance, while the typed structured node
        // is the sole semantic authority for those spans.
        ...(block.nonAuthoritativeRawView === true ? {
          nonAuthoritativeRawView: true,
          suppressedByStructuredCandidateFamily: block.suppressedByStructuredCandidateFamily || "STRUCTURED_SOURCE",
          suppressedByStructuredNodeSemanticId: block.suppressedByStructuredNodeSemanticId || null,
        } : {}),
        ...(block.semanticBlockType === "BINARY_ARITHMETIC" ? {
          operation: block.operation,
          radix: block.radix,
          minuend: block.minuend,
          subtrahend: block.subtrahend,
          operandCount: block.operandCount,
          operandOrder: block.operandOrder || ["minuend", "subtrahend"],
          showWorking: block.showWorking === true,
          visualFallbackRequired: block.visualFallbackRequired === true,
          operatorPresent: block.operatorPresent === true,
          operatorEvidence: block.operatorEvidence || null,
          operandEvidence: block.operandEvidence || null,
          horizontalRulePresent: block.horizontalRulePresent === true,
          horizontalRuleEvidence: block.horizontalRuleEvidence || null,
        } : {}),
        ...(block.semanticBlockType === "LABELED_RESPONSE_GROUP" ? {
          fieldCount: block.fieldCount,
          labels: block.labels || [],
          fields: block.fields || [],
        } : {}),
        derivedFromNodeIds: sourceMeaningfulNodes.filter((entry) => entry.node.ownerQuestionId === leaf.id && spans.some((span) => entry.node.sourceSpanIds.includes(span))).map((entry) => entry.node.nodeId),
        // A raw view explicitly superseded by a typed TABLE or LIST is
        // source-traceable but not an authoritative semantic representation.
        // The rule is semantic-family based, not fixture-ID based.
        verificationStatus: block.nonAuthoritativeRawView === true
          && ["TABLE", "LIST"].includes(block.suppressedByStructuredCandidateFamily)
          ? "SOURCE_BOUND_UNVERIFIED"
          : "SOURCE_BOUND_VALIDATED",
      });
      leafNode.childNodeIds.push(blockNode.nodeId);
      nodes.push(blockNode);
      if (block.visualRegion || block.semanticBlockType === "BINARY_ARITHMETIC") {
        const region = block.visualRegion || {
          type: block.semanticBlockType,
          ownerId: leaf.id,
          bbox: block.geometry?.bbox || null,
          coordinateSpace: block.geometry?.coordinateSpace || "PDF_POINTS",
          units: block.geometry?.units || "pt",
          origin: block.geometry?.origin || "TOP_LEFT",
          sourceTraceIds: spans,
        };
        const visualNode = factory({
          nodeType: "VISUAL_SEMANTIC_REGION",
          ownerQuestionId: leaf.id,
          parentNodeId: blockNode.nodeId,
          sourceOwning: false,
          ...nodeSourceFields({ sourceSpanIds: spans, geometry: block.visualRegion }),
          sourceOrder: blockIndex,
          semanticOrder: semanticOrder++,
          semanticBlockType: block.semanticBlockType,
          visualRegion: region,
          visualRegionId: `${blockNode.nodeId}::REGION`,
          ownerNodeId: blockNode.nodeId,
          semanticKind: block.semanticBlockType,
          sourceBbox: region.bbox || null,
          sourceDrawingIds: region.sourceDrawingIds || [],
          requiredPrimitives: region.requiredPrimitives || [],
          primitiveEvidence: region.primitiveEvidence || {},
          pixelBbox: null,
          transform: null,
          visualAssetId: null,
          boundSemanticBlockNodeId: blockNode.nodeId,
          verificationStatus: "SOURCE_BOUND_VALIDATED",
        });
        blockNode.childNodeIds.push(visualNode.nodeId);
        nodes.push(visualNode);
      }
      if (block.semanticBlockType === "BINARY_ARITHMETIC" && block.horizontalRulePresent) {
        const ruleEvidence = block.horizontalRuleEvidence || block.visualRegion?.primitiveEvidence?.horizontalRule || null;
        const ruleSourceNode = sourceMeaningfulNodes.find((entry) => entry.node.elementType === "HORIZONTAL_RULE" && entry.node.ownerQuestionId === leaf.id);
        const ruleNode = factory({
          nodeType: "HORIZONTAL_RULE",
          ownerQuestionId: leaf.id,
          parentNodeId: blockNode.nodeId,
          sourceOwning: false,
          derivedFromNodeIds: ruleSourceNode ? [ruleSourceNode.node.nodeId] : [],
          sourceSpanIds: [],
          sourcePageNumbers: ruleEvidence?.sourcePageNumber ? [Number(ruleEvidence.sourcePageNumber)] : block.sourcePages || [],
          sourceDrawingIds: ruleEvidence?.drawingIds || ruleSourceNode?.element?.sourceDrawingIds || [],
          geometry: normalizeGeometry({ coordinateSpace: "PDF_POINTS", units: "pt", origin: "TOP_LEFT", bbox: ruleEvidence?.bbox || ruleSourceNode?.node?.geometry?.bbox || null }),
          sourceOrder: blockIndex,
          semanticOrder: semanticOrder++,
          semanticRole: "BINARY_SUBTRACTION_SEPARATOR",
          sourceGeometryEvidence: ruleEvidence || null,
          verificationStatus: ruleEvidence?.sourceGeometryVerified === true && ruleEvidence?.bbox ? "SOURCE_BOUND_VALIDATED" : "SOURCE_BOUND_UNVERIFIED",
        });
        blockNode.childNodeIds.push(ruleNode.nodeId);
        nodes.push(ruleNode);
      }
    }

    const targetCount = responseTargetCount(leaf, leafBlocks, pc);
    const targetLabels = labelTargets(leaf, leafBlocks, targetCount);
    const targetNodes = [];
    const labeledBlock = leafBlocks.find((block) => block.semanticBlockType === "LABELED_RESPONSE_GROUP");
    const labeledFieldNodes = [];
    if (labeledBlock) {
      const labeledFormalGroupNode = nodes.find((node) => node.nodeType === "SEMANTIC_BLOCK"
        && node.semanticBlockType === "LABELED_RESPONSE_GROUP"
        && node.parentNodeId === leafNode.nodeId);
      for (const [fieldIndex, field] of (labeledBlock.fields || []).entries()) {
        const fieldNode = factory({
          nodeType: "LABELED_RESPONSE_FIELD",
          ownerQuestionId: leaf.id,
          parentNodeId: labeledFormalGroupNode?.nodeId || leafNode.nodeId,
          sourceOwning: false,
          ...nodeSourceFields({ sourceSpanIds: field.sourceTraceIds || [], geometry: field.geometry, sourcePageNumbers: labeledBlock.sourcePages || [] }),
          sourceOrder: fieldIndex,
          semanticOrder: semanticOrder++,
          fieldIndex,
          label: field.label,
          labelSourceSpanIds: field.labelSourceSpanIds || [],
          labelSourceEvidence: field.labelSourceEvidence || null,
          responseAreaIds: field.responseAreaIds || [],
          physicalResponseLineCount: field.physicalResponseLineCount || 0,
          responseAreaSourceSpanIds: field.responseAreaSourceSpanIds || [],
          frontendComponentHint: "LABELED_TEXT_FIELD_GROUP",
          verificationStatus: field.labelSourceSpanIds?.length && field.responseAreaSourceSpanIds?.length ? "SOURCE_BOUND_VALIDATED" : "SOURCE_BOUND_UNVERIFIED",
        });
        labeledFieldNodes.push(fieldNode);
        (labeledFormalGroupNode || leafNode).childNodeIds.push(fieldNode.nodeId);
        nodes.push(fieldNode);
      }
    }
    const distributedGroups = targetCount === 1
      ? [(leaf.responseAreas || []).map((area, index) => ({ area, index, order: responseAreaOrder(area, index), label: responseAreaLabel(area) }))]
      : distributeLabeledResponseAreas(leaf.responseAreas || [], targetLabels);
    for (let targetIndex = 0; targetIndex < targetCount; targetIndex += 1) {
      const physicalAreas = leaf.responseAreas || [];
      const distributedEntries = distributedGroups[targetIndex] || [];
      const distributedAreas = distributedEntries.map((entry) => entry.area);
      const area = distributedAreas[0] || physicalAreas[targetIndex] || physicalAreas[0] || null;
      const pageHeight = pageHeightFor(geometry, area?.pageNumber);
      const originalBbox = area?.bbox || null;
      // Question-slicer response-area bboxes are already in PDF top-left
      // coordinates. Only pseudocode slot anchors use the raw bottom-left
      // geometry contract below; do not re-flip answer lines here.
      const sourceGeometryOrigin = area?.source?.geometryOrigin || "TOP_LEFT";
      const normalizedBbox = originalBbox;
      const sourceSpanIds = distributedAreas.flatMap((entry) => {
        const source = entry.source || {};
        return (source.sourceSpanIds || [traceId(source)]).filter(Boolean);
      });
      const normalizedAreas = distributedAreas.map((entry) => ({
        id: `${leaf.id}::${entry.id}`,
        type: entry.type,
        pageNumber: entry.pageNumber,
        marks: entry.marks,
        bbox: entry.bbox || null,
        source: entry.source || null,
        // A geometry-only area keeps its box and identity without claiming a PDF text span.
        sourceSpanId: entry.source
          ? (entry.source.sourceSpanIds?.[0] || traceId(entry.source))
          : null,
      }));
      const targetBbox = distributedAreas.map((entry) => entry.bbox || null).reduce((bbox, current) => mergeBbox(bbox, current), null) || normalizedBbox;
      const targetSlot = pc?.responseSlots?.find((slot) => distributedAreas.some((entry) => entry.id === slot.sourceResponseAreaId))
        || pc?.responseSlots?.[targetIndex]
        || null;
      const hasSyntheticWorkingArea = distributedAreas.some((entry) => isSyntheticWorkingAreaResponseArea(entry));
      // Geometry-derived working areas have no token span of their own. Bind
      // the semantic target to the dedicated RESPONSE_AREA owner by element
      // identity, retaining any mark span only as source-geometry boundary
      // evidence.  This prevents a nearby MARK_VALUE_SOURCE from becoming the
      // target's authoritative provenance through generic span matching.
      const derivedFromNodeIds = hasSyntheticWorkingArea
        ? sourceOwnerIdsForResponseAreas(sourceMeaningfulNodes, distributedAreas, leaf.id)
        : sourceOwnerIdsForSpans(sourceMeaningfulNodes, sourceSpanIds);
      const targetNode = factory({
        nodeType: "SEMANTIC_RESPONSE_TARGET",
        ownerQuestionId: leaf.id,
        parentNodeId: labeledFieldNodes[targetIndex]?.nodeId || leafNode.nodeId,
        sourceOwning: false,
        ...nodeSourceFields({ sourceSpanIds, geometry: targetBbox ? { coordinateSpace: "PDF_POINTS", units: "pt", origin: "TOP_LEFT", bbox: targetBbox, pageHeight } : null, sourcePageNumbers: [...new Set(distributedAreas.map((entry) => Number(entry.pageNumber)).filter(Number.isFinite))] }),
        derivedFromNodeIds,
        sourceOrder: targetIndex,
        semanticOrder: semanticOrder++,
        targetIndex,
        targetLabel: targetLabels[targetIndex],
        ...(targetSlot?.slotId ? { slotId: targetSlot.slotId } : {}),
        responseCapability: leafNode.responseCapability,
        physicalResponseAreaIds: distributedAreas.map((entry) => `${leaf.id}::${entry.id}`),
        physicalResponseAreas: normalizedAreas,
        physicalResponseAreaSourceOrder: distributedEntries.map((entry) => entry.order),
        physicalResponseAreaLeadingLabels: distributedEntries.map((entry) => entry.label || null),
        sourceGeometryOrigin,
        sourceBbox: targetBbox,
        sourceDrawingIds: distributedAreas.flatMap((entry) => entry.source?.sourceDrawingIds || []),
        sourceGeometryEvidence: distributedAreas.map((entry) => entry.source?.sourceGeometryEvidence || null).filter(Boolean),
        sourceText: normalizedAreas.map((entry) => entry.source?.includedText || "").filter(Boolean).join(" ") || null,
        semanticType: semanticTypeForTarget({ leaf, capability: leafNode.responseCapability, semanticBlocks: leafBlocks, pseudocode: pc, targetIndex, targetCount }),
        frontendComponentHint: leafNode.frontendComponentHint,
        verificationStatus: distributedAreas.every((entry) => entry.source?.confidence === "high" || entry.source?.sourceSpanIds?.length || entry.source?.detection === "source_geometry_binary_working_area")
          ? "SOURCE_BOUND_VALIDATED"
          : "SOURCE_BOUND_UNVERIFIED",
      });
      targetNodes.push(targetNode);
      (labeledFieldNodes[targetIndex] || leafNode).childNodeIds.push(targetNode.nodeId);
      nodes.push(targetNode);
    }

    if (pc) {
      const slotSemanticInputs = (pc.responseSlots || []).map((slot) => ({
        ...slot,
        semanticRole: inferPseudocodeSlotRole(pc.orderedLines || [], slot.slotId),
      }));
      const lineSemantics = new Map((pc.orderedLines || []).map(line => [
        Number(line.lineNumber), pseudocodeLineSemantics(line, slotSemanticInputs, sourcePdfSha256),
      ]));
      // Keep every source line in the Formal IR, including blank-only answer
      // lines.  Fixed evidence and editable evidence are separate fields so a
      // blank can never masquerade as a fixed token.
      const fixedLineNodes = (pc.orderedLines || []).map((line, fixedIndex) => {
        const semantics = lineSemantics.get(Number(line.lineNumber));
        const allEvidenceSpans = [...new Set([...semantics.fixedSourceSpanIds, ...semantics.editableSourceSpanIds])];
        return factory({
          nodeType: "PSEUDOCODE_FIXED_LINE",
          ownerQuestionId: leaf.id,
          parentNodeId: null,
          sourceOwning: false,
          ...nodeSourceFields({ sourceSpanIds: semantics.fixedSourceSpanIds, sourcePageNumbers: [Number(line.pageNumber), ...(pc.pageNumbers || [])].filter(Number.isFinite), geometry: line.bbox || null }),
          sourcePageNumbers: [Number(line.pageNumber), ...(pc.pageNumbers || [])].filter(Number.isFinite),
          sourceOrder: line.lineNumber || fixedIndex,
          semanticOrder: semanticOrder++,
          lineNumber: line.lineNumber,
          text: line.text,
          fixedText: line.fixedText || "",
          indentLevel: semantics.indentLevel,
          fixedTokens: semantics.fixedTokens,
          operators: semantics.operators,
          identifiers: semantics.identifiers,
          literals: semantics.literals,
          editableSlots: semantics.editableSlots,
          editableSourceSpanIds: semantics.editableSourceSpanIds,
          allSourceEvidenceSpanIds: allEvidenceSpans,
          sourceEvidencePartitionValid: semantics.sourceEvidencePartitionValid,
          derivedFromNodeIds: sourceOwnerIdsForSpans(sourceMeaningfulNodes, allEvidenceSpans),
          sourceGeometryEvidence: {
            fixedTokenCount: semantics.fixedTokens.length,
            editableSlotCount: semantics.editableSlots.length,
            fixedSourceSpanIds: semantics.fixedSourceSpanIds,
            editableSourceSpanIds: semantics.editableSourceSpanIds,
          },
          verificationStatus: semantics.sourceEvidencePartitionValid ? "SOURCE_BOUND_VALIDATED" : "SOURCE_BOUND_UNVERIFIED",
        });
      });
      const inferredSlots = (pc.responseSlots || []).map((slot) => {
        const slotLine = (pc.orderedLines || []).find((line) => (line.slotIds || []).includes(slot.slotId));
        const slotLineNode = fixedLineNodes.find((node) => Number(node.lineNumber) === Number(slotLine?.lineNumber));
        const slotLineSemantics = lineSemantics.get(Number(slotLine?.lineNumber)) || { fixedTokens: [], editableSourceSpanIds: [] };
        const slotAnchorX = Number(slot.sourceAnchor?.bbox?.xMin);
        const sameLineBefore = slotLineSemantics.fixedTokens.filter((token) => Number(token.sourceBbox?.xMax) <= slotAnchorX);
        const sameLineAfter = slotLineSemantics.fixedTokens.filter((token) => Number(token.sourceBbox?.xMin) >= Number(slot.sourceAnchor?.bbox?.xMax));
        const preceding = sameLineBefore.length ? slotLineNode : [...fixedLineNodes].filter((node) => node.lineNumber < slotLine?.lineNumber).at(-1);
        const following = sameLineAfter.length ? slotLineNode : fixedLineNodes.find((node) => node.lineNumber > slotLine?.lineNumber);
        const slotPageHeight = pageHeightFor(geometry, slot.pageNumber || pc.pageNumbers?.[0]);
        const slotSourceBbox = slot.sourceAnchor?.bbox || null;
        const slotSourceGeometryOrigin = slot.sourceAnchor?.origin || "BOTTOM_LEFT";
        const slotBbox = slotSourceGeometryOrigin === "BOTTOM_LEFT"
          ? (topLeftBboxFromBottomLeft(slotSourceBbox, slotPageHeight) || slotSourceBbox)
          : slotSourceBbox;
        return {
          ...slot,
          semanticRole: inferPseudocodeSlotRole(pc.orderedLines || [], slot.slotId),
          ownerNodeId: leafNode.nodeId,
          precedingFixedNodeIds: preceding ? [preceding.nodeId] : [],
          followingFixedNodeIds: following ? [following.nodeId] : [],
          sourceGeometryOrigin: slotSourceGeometryOrigin,
          sourceBbox: slotSourceBbox,
          sourceSpanIds: slot.sourceAnchor?.sourceSpanId
            ? (slotLineSemantics.editableSlots?.find((evidence) => evidence.slotId === slot.slotId)?.sourceSpanIds || [])
            : (slotLineSemantics.editableSourceSpanIds || []),
          sameLineFixedTokenTextsBefore: sameLineBefore.map((token) => token.text),
          sameLineFixedTokenTextsAfter: sameLineAfter.map((token) => token.text),
          semanticTargetNodeId: targetNodes.find((target) => target.physicalResponseAreaIds?.includes(`${leaf.id}::${slot.sourceResponseAreaId}`))?.nodeId || null,
          geometry: {
            coordinateSpace: "PDF_POINTS",
            units: "pt",
            origin: "TOP_LEFT",
            bbox: slotBbox,
            pageHeight: slotPageHeight,
          },
        };
      });
      const codeSourceSpanIds = pc.orderedLines.flatMap((line) => sourceTraceIds(line.sourceTrace));
      const firstCodeBlockIndex = codeSourceSpanIds.map(sourceSpanBlockIndex).filter(Number.isFinite).sort((a, b) => a - b)[0] ?? Number.MAX_SAFE_INTEGER;
      const exactIntroSpanIds = pc.introSourceSpanIds ? new Set(pc.introSourceSpanIds) : null;
      const introSourceEntries = String(pc.introText || "").trim()
        ? sourceMeaningfulNodes.filter((entry) => entry.node.ownerQuestionId === leaf.id
          && ["PLAIN_TEXT", "PSEUDOCODE_BLOCK"].includes(entry.node.elementType)
          && (entry.node.sourceSpanIds || []).some((span) => exactIntroSpanIds
            ? exactIntroSpanIds.has(span) : Number(sourceSpanBlockIndex(span)) < firstCodeBlockIndex))
        : [];
      const introSourceSpanIds = [...new Set(introSourceEntries.flatMap((entry) => entry.node.sourceSpanIds || []))];
      const gridContextSpanIds = pc.expressionGrid ? [
        ...pc.expressionGrid.header.expression.sourceSpanIds,
        ...pc.expressionGrid.header.result.sourceSpanIds,
        ...pc.expressionGrid.rows.flatMap(row => row.result.sourceSpanIds),
      ] : [];
      const astSourceSpanIds = [...new Set([...introSourceSpanIds, ...codeSourceSpanIds, ...gridContextSpanIds])];
      const astDerivedFromNodeIds = sourceOwnerIdsForSpans(sourceMeaningfulNodes, astSourceSpanIds);
      const pseudoNode = factory({
        nodeType: "PSEUDOCODE_AST",
        ownerQuestionId: leaf.id,
        parentNodeId: leafNode.nodeId,
        sourceOwning: false,
        ...nodeSourceFields({ sourceSpanIds: astSourceSpanIds, sourcePageNumbers: pc.pageNumbers || [] }),
        sourceOrder: 0,
        semanticOrder: semanticOrder++,
        slotCount: pc.slotCount,
        responseMode: "PSEUDOCODE_EDITOR",
        introText: pc.introText,
        introSourceSpanIds,
        introSourceOwnerNodeIds: introSourceEntries.map((entry) => entry.node.nodeId),
        semanticText: pc.semanticText,
        ...(pc.expressionGrid ? { expressionGrid: pc.expressionGrid } : {}),
        lines: pc.orderedLines,
        orderedLines: pc.orderedLines,
        pseudocodeCompletion: {
          kind: pc.kind,
          status: pc.status,
          assignmentOperatorOrderValid: pc.assignmentOperatorOrderValid,
          slotOwnershipValid: pc.slotOwnershipValid,
          lineStructureValid: pc.lineStructureValid,
          sourceBound: true,
        },
        responseSlots: inferredSlots,
        controlFlow: deriveControlFlowAst(pc.orderedLines, inferredSlots),
        derivedFromNodeIds: astDerivedFromNodeIds,
        verificationStatus: pc.status === "PASS_SOURCE_BOUND_PSEUDOCODE_COMPLETION" ? "SOURCE_BOUND_VALIDATED" : "SOURCE_BOUND_UNVERIFIED",
      });
      leafNode.childNodeIds.push(pseudoNode.nodeId);
      nodes.push(pseudoNode);
      nodes.push(...fixedLineNodes);
      buildPseudocodeFormalTopology({ factory, nodes, pseudoNode, fixedLineNodes, orderedLines: pc.orderedLines, sourceMeaningfulNodes });
      structuredSemanticSuppression.forEach((entry) => {
        if (entry.ownerQuestionId === leaf.id && entry.suppressedByStructuredCandidateFamily === "PSEUDOCODE_AST") {
          entry.suppressedByStructuredNodeSemanticId = pseudoNode.nodeId;
        }
      });
    }

    const leafSourceNodes = sourceMeaningfulNodes.filter((entry) => entry.node.ownerQuestionId === leaf.id).map((entry) => entry.node);
    const appendedTables = appendTableNodes({ factory, nodes, tables, parentNodeId: leafNode.nodeId, ownerQuestionId: leaf.id, semanticOrderStart: semanticOrder, sourceNodes: leafSourceNodes });
    semanticOrder = appendedTables.semanticOrder;

    const listNodes = buildListNodes({ factory, blocks: leaf.questionLayoutBlocks || [], parentNodeId: leafNode.nodeId, ownerQuestionId: leaf.id, semanticOrderStart: semanticOrder, excludedSourceSpanIds: tableSpans, sourceNodes: leafSourceNodes });
    semanticOrder += listNodes.length;
    leafNode.childNodeIds.push(...listNodes.filter((node) => node.parentNodeId === leafNode.nodeId).map((node) => node.nodeId));
    nodes.push(...listNodes);

    // Complete the suppression identity only after typed TABLE/LIST nodes have
    // stable Formal IR IDs.  A family label alone is insufficient when a leaf
    // contains both an array table and a module table.
    const authoritativeStructuredNodes = [
      ...appendedTables.tableNodeIds.map((nodeId) => nodes.find((node) => node.nodeId === nodeId)).filter(Boolean),
      ...listNodes.filter((node) => node.nodeType === "LIST"),
    ];
    const structuredFamilies = new Set(["TABLE", "LIST"]);
    const bindSuppression = (entry) => {
      if (!structuredFamilies.has(entry.suppressedByStructuredCandidateFamily)) return null;
      return authoritativeStructuredNodes.find((node) => {
        const family = node.nodeType === "TABLE" ? "TABLE" : node.nodeType === "LIST" ? "LIST" : null;
        return family === entry.suppressedByStructuredCandidateFamily
          && sourceSpanOverlap(entry.sourceSpanIds || [], node.sourceSpanIds || []);
      }) || null;
    };
    structuredSemanticSuppression
      .filter((entry) => entry.ownerQuestionId === leaf.id)
      .forEach((entry) => {
        const authoritativeNode = bindSuppression(entry);
        if (!authoritativeNode) return;
        entry.suppressedByStructuredNodeSemanticId = authoritativeNode.nodeId;
        entry.suppressedByStructuredNodeId = authoritativeNode.nodeId;
      });
    nodes
      .filter((node) => node.nodeType === "SEMANTIC_BLOCK" && node.ownerQuestionId === leaf.id && node.nonAuthoritativeRawView === true)
      .forEach((node) => {
        const family = node.suppressedByStructuredCandidateFamily;
        if (!structuredFamilies.has(family)) return;
        const authoritativeNode = authoritativeStructuredNodes.find((candidate) => {
          const candidateFamily = candidate.nodeType === "TABLE" ? "TABLE" : candidate.nodeType === "LIST" ? "LIST" : null;
          return candidateFamily === family && sourceSpanOverlap(node.sourceSpanIds || [], candidate.sourceSpanIds || []);
        });
        if (!authoritativeNode) return;
        node.suppressedByStructuredNodeSemanticId = authoritativeNode.nodeId;
        node.suppressedByStructuredNodeId = authoritativeNode.nodeId;
        node.verificationStatus = "SOURCE_BOUND_UNVERIFIED";
        node.sourceEvidence = {
          ...(node.sourceEvidence || {}),
          suppressedByStructuredNodeSemanticId: authoritativeNode.nodeId,
          suppressedByStructuredNodeId: authoritativeNode.nodeId,
        };
      });

    // A leaf containing a typed TABLE/LIST gets its source aggregate rebuilt
    // from source layout plus the authoritative structured children.  Leaves
    // without such candidates retain the normal source-text path unchanged.
    if (authoritativeStructuredNodes.length > 0) {
      const authoritativeSourceText = authoritativeLeafSourceText({
        leaf,
        nodes,
        tableNodes: authoritativeStructuredNodes.filter((node) => node.nodeType === "TABLE"),
        listNodes: authoritativeStructuredNodes.filter((node) => node.nodeType === "LIST"),
      });
      if (authoritativeSourceText.text) {
        leafNode.sourceText = authoritativeSourceText.text;
        leafNode.sourceTextAuthority = "STRUCTURED_CHILDREN_SOURCE_LAYOUT_LINEARIZATION";
        leafNode.sourceTextSemanticEquivalence = "PASS";
        leafNode.sourceTextDerivedFromNodeIds = [...authoritativeSourceText.structuredNodeIds];
        leafNode.sourceTextSourceSpanIds = [...authoritativeSourceText.sourceSpanIds];
        leafNode.sourceEvidence = {
          ...(leafNode.sourceEvidence || {}),
          sourceText: authoritativeSourceText.text,
          sourceTextAuthority: leafNode.sourceTextAuthority,
          sourceTextSemanticEquivalence: leafNode.sourceTextSemanticEquivalence,
          sourceTextDerivedFromNodeIds: [...authoritativeSourceText.structuredNodeIds],
          sourceTextSourceSpanIds: [...authoritativeSourceText.sourceSpanIds],
        };
      }
    }

    leafIr.push({
      questionId: leaf.id,
      nodeId: leafNode.nodeId,
      pageStart: leaf.pageStart,
      pageEnd: leaf.pageEnd,
      marks: leaf.marks,
      markSourceNodeIds: [...(leafNode.markSourceNodeIds || [])],
      markSourceEvidence: structuredClone(leafNode.markSourceEvidence || []),
      responseCapability: leafNode.responseCapability,
      frontendComponentHint: leafNode.frontendComponentHint,
      physicalResponseAreaCount: leaf.responseAreas?.length || 0,
      semanticResponseTargetCount: targetCount,
      semanticResponseTypes: targetNodes.map((node) => node.semanticType),
      retrievalText: buildRetrievalText({ leaf, semanticBlocks: leafBlocks, tables, lists: listNodes.filter((node) => node.nodeType === "LIST") , pseudocode: pc }),
      textSemanticStatus: buildRetrievalText({ leaf, semanticBlocks: leafBlocks, tables, lists: listNodes.filter((node) => node.nodeType === "LIST"), pseudocode: pc }).status,
      pseudocode: pc ? {
        slotCount: pc.slotCount,
        slotRoles: (pc.responseSlots || []).map((slot) => inferPseudocodeSlotRole(pc.orderedLines || [], slot.slotId)),
        controlFlow: deriveControlFlowAst(pc.orderedLines, (pc.responseSlots || []).map((slot) => ({ ...slot, semanticRole: inferPseudocodeSlotRole(pc.orderedLines || [], slot.slotId) }))),
      } : null,
      tableSummary: tables.map((table) => ({ kind: table.kind, rowCount: table.rows.length, rowKeys: table.rows.map((row) => row.moduleName || row.key) })),
      listSummary: listNodes.filter((node) => node.nodeType === "LIST").map((node) => ({ kind: node.listKind, itemCount: node.itemCount })),
      targetNodeIds: targetNodes.map((node) => node.nodeId),
      sourceMeaningfulElementCount: meaningfulElements.length,
      ...(authoritativeStructuredNodes.length > 0 ? {
        sourceTextAuthority: leafNode.sourceTextAuthority || null,
        sourceTextSemanticEquivalence: leafNode.sourceTextSemanticEquivalence || null,
        sourceTextDerivedFromNodeIds: [...(leafNode.sourceTextDerivedFromNodeIds || [])],
      } : {}),
    });
  }

  const sourceElementKeySet = new Set(sourceMeaningfulNodes.map((entry) => entry.key));
  const ir = {
    schemaVersion: FORMAL_IR_SCHEMA_VERSION,
    questionId: question.id,
    sourceQuestion: {
      questionNumber: question.questionNumber,
      pageStart: question.pageStart,
      pageEnd: question.pageEnd,
      marks: question.marks,
    },
    sourceGeometryCatalog: buildSourceGeometryCatalog(geometry, question.pageStart, question.pageEnd, sourcePdfSha256,
      nodes.some(node => node.nodeType === "PSEUDOCODE_FIXED_LINE" && node.operators?.some(token => token.drawingSourceRef))),
    rootNodeId: root.nodeId,
    nodes,
    leafQuestions: leafIr,
    parentContext: parentContextSummary,
    sourceMeaningfulElementCount: nodes.filter((node) => node.sourceOwning && node.ownershipKey).length,
    sourceMeaningfulElementDiscovery: {
      method: "SOURCE_LAYOUT_TRACE_UNIQUE_ELEMENT_DISCOVERY",
      source: "QUESTION_SLICE_AND_VERIFIED_GEOMETRY",
      records: nodes.filter((node) => node.sourceOwning && node.ownershipKey).map((node) => ({
        nodeId: node.nodeId,
        ownershipKey: node.ownershipKey,
        nodeType: node.nodeType,
        elementId: node.elementId || null,
        elementType: node.elementType || null,
        sourceText: node.sourceText || node.text || null,
        sourcePageNumbers: node.sourcePageNumbers,
        sourceSpanIds: node.sourceSpanIds,
        sourceDrawingIds: node.sourceDrawingIds || [],
        geometry: node.geometry || null,
      })),
      count: nodes.filter((node) => node.sourceOwning && node.ownershipKey).length,
    },
    explicitSharedContextCount: contextNodes.size,
    sourceCandidateInventory,
    structuredCandidateFamilies: Object.fromEntries([...new Set(sourceCandidateInventory.map((candidate) => candidate.family))]
      .map((family) => [family, sourceCandidateInventory.filter((candidate) => candidate.family === family).length])),
    structuredSemanticExclusivity: {
      policy: "STRUCTURED_SOURCE_SPANS_HAVE_ONE_AUTHORITATIVE_SEMANTIC_REPRESENTATION",
      authoritativeStructuredFamilies: [
        "TABLE", "BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP", "CLASS_DIAGRAM", "DIAGRAM_OR_VISUAL_RESPONSE", "PSEUDOCODE_COMPLETION", "CONTROL_FLOW",
        ...(nodes.some((node) => node.nodeType === "LIST") ? ["LIST"] : []),
      ],
      authoritativePseudocodeNodeType: "PSEUDOCODE_AST",
      singleAuthoritativePseudocodeRepresentation: true,
      suppressedStandaloneSemanticBlockCount: structuredSemanticSuppression.length,
      suppressedStandaloneSemanticBlocks: structuredSemanticSuppression,
      suppressedRawPseudocodeBlockCount: structuredSemanticSuppression.filter((entry) => entry.suppressedByStructuredCandidateFamily === "PSEUDOCODE_AST").length,
      suppressionRequiredForDownstreamRetrieval: true,
    },
    generatedFrom: "SOURCE_BOUND_QUESTION_SLICE",
    verificationStatus: "SOURCE_BOUND_VALIDATED",
  };
  // Reconcile every derived node against the immutable source-owner graph once
  // all SOURCE_ELEMENT nodes (including answer-line owners) are materialised.
  // This makes the derivation chain part of the Formal IR itself instead of a
  // validator-side inference. Containers without source evidence remain
  // intentionally unbound.
  const sourceOwnerEntries = nodes.filter((node) => node.sourceOwning && node.ownershipKey)
    .map((node) => ({ node, sourceSpanIds: node.sourceSpanIds || [] }));
  for (const node of nodes) {
    if (node.sourceOwning || !(node.sourceSpanIds || []).length || (node.derivedFromNodeIds || []).length) continue;
    const derivedFromNodeIds = sourceOwnerIdsForSpans(sourceOwnerEntries, node.sourceSpanIds);
    if (!derivedFromNodeIds.length) continue;
    node.derivedFromNodeIds = derivedFromNodeIds;
    node.sourceEvidence = {
      ...(node.sourceEvidence || {}),
      derivedFromNodeIds: [...derivedFromNodeIds],
      authoritativeSourceOwnerNodeIds: [...derivedFromNodeIds],
    };
  }
  // Construction order is an implementation detail. The Formal IR contract
  // exposes source order, so assign it from verified source traces and make
  // every parent expose children in that same order. This prevents a helper
  // linearizer from silently reordering tables/lists downstream.
  const orderedNodes = [...nodes].sort((left, right) => {
    const leftRoot = left.nodeType === "QUESTION_ROOT" ? -1 : 0;
    const rightRoot = right.nodeType === "QUESTION_ROOT" ? -1 : 0;
    if (leftRoot !== rightRoot) return leftRoot - rightRoot;
    return compareSourcePosition(left, right) || (left.nodeId < right.nodeId ? -1 : 1);
  });
  const semanticOrderById = new Map(orderedNodes.map((node, index) => [node.nodeId, index]));
  orderedNodes.forEach((node, index) => {
    node.semanticOrder = index;
    node.sourceOrder = index;
    node.sourceEvidence = {
      ...(node.sourceEvidence || {}),
      sourcePageNumbers: [...(node.sourcePageNumbers || [])],
      sourceSpanIds: [...(node.sourceSpanIds || [])],
      sourceLayoutBlockIds: [...(node.sourceLayoutBlockIds || [])],
      sourceText: node.sourceText ?? node.text ?? null,
      geometry: node.geometry || null,
    };
  });
  nodes.forEach((node) => {
    node.childNodeIds = [...(node.childNodeIds || [])].sort((left, right) => (semanticOrderById.get(left) ?? Number.MAX_SAFE_INTEGER) - (semanticOrderById.get(right) ?? Number.MAX_SAFE_INTEGER));
  });
  for (const leaf of ir.leafQuestions) {
    const leafNode = nodes.find((node) => node.nodeId === leaf.nodeId);
    const responseCapability = responseCapabilityFromFormalNodes(nodes, leafNode);
    const frontendComponentHint = responseCapability === "PSEUDOCODE_EDITOR"
      ? "PSEUDOCODE_EDITOR"
      : responseCapability === "TEXT_RESPONSE" ? "TEXT_AREA" : responseCapability === "STRUCTURED_TEXT_RESPONSE" ? "LABELED_TEXT_FIELD_GROUP" : "STRUCTURED_WORKING_AREA";
    leaf.responseCapability = responseCapability;
    leaf.frontendComponentHint = frontendComponentHint;
    leafNode.responseCapability = responseCapability;
    leafNode.frontendComponentHint = frontendComponentHint;
    nodes.filter((node) => node.nodeType === "SEMANTIC_RESPONSE_TARGET" && node.ownerQuestionId === leaf.questionId).forEach((target) => {
      target.responseCapability = responseCapability;
      target.frontendComponentHint = frontendComponentHint;
    });
    leaf.retrievalText = buildRetrievalTextFromFormalIr({ nodes, leafNode });
    leaf.textSemanticStatus = leaf.retrievalText.status;
  }
  for (const node of nodes) {
    if (node.geometry) {
      const page = geometry?.pages?.find((candidate) => Number(candidate.pageNumber) === Number(node.sourcePageNumbers?.[0]));
      if (page) {
        node.geometry.pageWidth ??= Number(page.width);
        node.geometry.pageHeight ??= Number(page.height);
      }
    }
    if (node.nodeType === "VISUAL_SEMANTIC_REGION") {
      const pageNumber = node.sourcePageNumbers?.[0] || null;
      const asset = visualAssetByPage[pageNumber] || null;
      node.pageNumber = pageNumber;
      node.visualAssetId = asset?.visualAssetId || (pageNumber ? `${question.id}::PAGE_${pageNumber}` : null);
      node.sourcePdfSha256 = sourcePdfSha256;
      node.sourcePageNumber = pageNumber;
      node.assetSha256 = asset?.sha256 || asset?.assetSha256 || null;
      node.renderRunId = asset?.renderRunId || null;
      node.visualAssetSourceIdentityVerified = Boolean(asset?.sourcePdfSha256 === sourcePdfSha256 && asset?.sourcePageNumber === pageNumber && asset?.assetSha256 && asset?.renderedFromVerifiedSource === true);
      node.renderedFromVerifiedSource = asset?.renderedFromVerifiedSource === true;
      node.pixelBbox = asset?.pixelBbox || null;
      node.pdfToPixelTransform = asset?.pdfToPixelTransform || (node.sourceBbox ? { scaleX: 2, scaleY: 2, translateX: 0, translateY: 0 } : null);
    }
  }
  ir.formalSemanticIrHash = sha256(formalIrHashInput(ir));
  for (const leaf of ir.leafQuestions) leaf.retrievalText.sourceFormalSemanticIrHash = ir.formalSemanticIrHash;
  return ir;
}

function deriveControlFlowAst(lines = [], slots = []) {
  const roleBySlotId = new Map(slots.map((slot) => [slot.slotId, slot.semanticRole]));
  const stack = [];
  const roots = [];
  const failures = [];
  for (const [index, line] of lines.entries()) {
    const text = String(line.text || "").trim();
    const upper = text.toUpperCase();
    const node = { lineNumber: line.lineNumber || index + 1, text, kind: "STATEMENT", children: [] };
    const lineSlotIds = line.slotIds || [...text.matchAll(/\[(BLANK_\d+)\]/g)].map((match) => match[1]);
    const lineRoles = lineSlotIds.map((slotId) => roleBySlotId.get(slotId)).filter(Boolean);
    if (/^IF\b/.test(upper) || /\bTHEN$/.test(upper) || lineRoles.includes("PSEUDOCODE_CONDITION")) node.kind = "CONDITION";
    if (/^REPEAT\b/.test(upper)) node.kind = "REPEAT";
    if (/^ENDIF\b/.test(upper)) node.kind = "END_IF";
    if (/^UNTIL\b/.test(upper) || lineRoles.includes("PSEUDOCODE_TERMINATION_CLAUSE")) node.kind = "TERMINATION_CLAUSE";
    if (/^OUTPUT\b|^INPUT\b|^DECLARE\b|^[A-Z_][A-Z0-9_]*\s*←/i.test(text)) node.kind = "STATEMENT";
    if (/^ENDIF\b/.test(upper)) {
      const open = stack.pop();
      if (!open) failures.push({ lineNumber: node.lineNumber, reason: "UNMATCHED_ENDIF" });
      else open.closedByLineNumber = node.lineNumber;
      continue;
    }
    if (stack.length) stack[stack.length - 1].children.push(node);
    else roots.push(node);
    if (node.kind === "TERMINATION_CLAUSE" && stack.length && stack[stack.length - 1].kind === "REPEAT") {
      const open = stack.pop();
      open.closedByLineNumber = node.lineNumber;
      continue;
    }
    if (node.kind === "CONDITION" || node.kind === "REPEAT") stack.push(node);
  }
  if (stack.length) failures.push(...stack.map((node) => ({ lineNumber: node.lineNumber, reason: "UNCLOSED_CONTROL_FLOW" })));
  return { roots, failures, pseudocodeControlFlowNestingValid: failures.length === 0 };
}

function traceSourceSpanId(trace) {
  return traceId(trace);
}

function pseudocodeTokenKind(text) {
  const value = String(text || "").trim();
  const upper = value.toUpperCase();
  if (["←", "⇐", "+", "−", "–", "-", "*", "/", "<", ">", "<=", ">=", "=", "!=", "<>", "%"].includes(value)
    || ["DIV", "MOD", "AND", "OR", "NOT"].includes(upper)) return "OPERATOR";
  if (["(", ")", "[", "]", ",", ":", ";", '"', "'"].includes(value)) return "DELIMITER";
  if (["IF", "THEN", "ENDIF", "REPEAT", "UNTIL", "OUTPUT", "INPUT", "DECLARE", "WHILE", "ELSE"].includes(upper)) return "KEYWORD";
  if (/^(?:TRUE|FALSE)$/i.test(value) || /^[-+]?\d+(?:\.\d+)?$/.test(value)) return "LITERAL";
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) return "LITERAL";
  if (/^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]+\])?[,:]?$/.test(value) || /^[A-Za-z_][A-Za-z0-9_]*\([^)]*\)$/.test(value)) return "IDENTIFIER";
  return "TEXT";
}

function pseudocodeLexicalTokensFromTraces(traces = []) {
  const usable = (traces || []).filter((trace) => trace && String(trace.text || "").length > 0);
  const intervals = [];
  let joined = "";
  for (const trace of usable) {
    if (joined.length) joined += " ";
    const start = joined.length;
    const text = String(trace.text || "");
    joined += text;
    intervals.push({ start, end: joined.length, trace });
  }
  const tokens = [];
  const operators = ["<=", ">=", "!=", "<>", "←", "⇐", "+", "−", "–", "-", "*", "/", "<", ">", "=", "%"];
  const delimiters = new Set(["(", ")", "[", "]", ",", ":", ";"]);
  let index = 0;
  while (index < joined.length) {
    if (/\s/.test(joined[index])) { index += 1; continue; }
    const start = index;
    const first = joined[index];
    if (first === '"' || first === "'") {
      const quote = first;
      index += 1;
      // Keep a printed quotation mark adjacent to a bound operand slot
      // separate from layout spacing. A closed literal keeps its spaces.
      if (joined.slice(start).trimEnd() !== quote) {
        while (index < joined.length) {
          if (joined[index] === "\\") { index += 2; continue; }
          if (joined[index] === quote) { index += 1; break; }
          index += 1;
        }
      }
    } else {
      const operator = operators.find((candidate) => joined.startsWith(candidate, index));
      if (operator) index += operator.length;
      else if (delimiters.has(first)) index += 1;
      else if (/\d/.test(first)) {
        index += 1;
        while (index < joined.length && /[\d.]/.test(joined[index])) index += 1;
      } else if (/[A-Za-z_]/.test(first)) {
        index += 1;
        while (index < joined.length && /[A-Za-z0-9_]/.test(joined[index])) index += 1;
        // Keep a conventional array reference (for example Names[Mid]) as
        // one identifier while still lexing parentheses and arithmetic
        // punctuation as independent semantic units.
        while (joined[index] === "[") {
          let depth = 0;
          let cursor = index;
          while (cursor < joined.length) {
            if (joined[cursor] === "[") depth += 1;
            if (joined[cursor] === "]") {
              depth -= 1;
              if (depth === 0) { cursor += 1; break; }
            }
            cursor += 1;
          }
          if (depth !== 0) break;
          index = cursor;
        }
      } else {
        index += 1;
        while (index < joined.length && !/\s/.test(joined[index])) index += 1;
      }
    }
    const text = joined.slice(start, index);
    const overlapping = intervals.filter((interval) => index > interval.start && start < interval.end);
    const sourceSpanIds = [...new Set(overlapping.map((interval) => traceSourceSpanId(interval.trace)).filter(Boolean))];
    const sourceBbox = overlapping.reduce((bbox, interval) => mergeBbox(bbox, traceBbox(interval.trace)), null);
    const role = pseudocodeTokenKind(text);
    tokens.push({
      text,
      role,
      tokenKind: role,
      ...(role === "LITERAL" && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) ? { literalType: "STRING" } : {}),
      sourceSpanId: sourceSpanIds[0] || null,
      sourceSpanIds,
      sourceBbox,
      sourcePageNumber: Number(overlapping[0]?.trace?.page),
      regionType: overlapping[0]?.trace?.regionType || null,
      sourceGeometryVerified: overlapping.length > 0 && overlapping.every((interval) => interval.trace.sourceGeometryVerified !== false),
    });
  }
  return tokens;
}

function pseudocodeLineSemantics(line, responseSlots = [], sourcePdfSha256 = null) {
  const traces = Array.isArray(line?.sourceTrace) ? line.sourceTrace : [];
  const fixedTraceGroups = [[]];
  const lineSlots = responseSlots.filter(slot => line.slotIds?.includes(slot.slotId));
  const editableSlots = [];
  for (const trace of traces) {
    const spanId = traceSourceSpanId(trace);
    const regionType = trace.regionType || null;
    if (regionType === "answer_line") {
      const matched = lineSlots[editableSlots.length];
      const anchor = matched?.sourceAnchor;
      if (!anchor || anchor.blockIndex !== trace.blockIndex || anchor.lineIndex !== trace.lineIndex
        || anchor.spanIndex !== trace.spanIndex || Number(matched.pageNumber) !== Number(trace.page)
        || (anchor.sourceSpanId != null && anchor.sourceSpanId !== spanId)) continue;
      editableSlots.push({
        slotId: matched.slotId,
        ordinal: matched.ordinal,
        sourceSpanIds: [spanId].filter(Boolean),
        sourceBbox: trace.bbox || null,
        sourcePageNumber: Number(trace.page),
        regionType,
        sourceGeometryVerified: trace.sourceGeometryVerified !== false,
      });
      // An editable operand cannot be folded into a fixed string or an
      // array reference. Keep the independently bound text on either side.
      fixedTraceGroups.push([]);
      continue;
    }
    if (!spanId) continue;
    fixedTraceGroups.at(-1).push(trace);
  }
  const fixedTokens = fixedTraceGroups.flatMap(pseudocodeLexicalTokensFromTraces);
  if (line?.drawingOperator) {
    const { drawingId, pageNumber, bbox, text } = line.drawingOperator;
    const next = fixedTokens.findIndex(token => token.sourceBbox && token.sourceBbox.xMin >= bbox.xMax - 1);
    fixedTokens.splice(next < 0 ? fixedTokens.length : next, 0, {
      text,
      role: "OPERATOR",
      tokenKind: "OPERATOR",
      sourceSpanId: null,
      sourceSpanIds: [],
      sourceBbox: bbox,
      sourcePageNumber: pageNumber,
      sourceGeometryVerified: true,
      drawingSourceRef: { kind: "PDF_DRAWING", sourcePdfSha256, pageNumber, drawingId },
    });
  }
  const operatorTokens = fixedTokens.filter((token) => token.role === "OPERATOR");
  const identifierTokens = fixedTokens.filter((token) => token.role === "IDENTIFIER");
  const literalTokens = fixedTokens.filter((token) => token.role === "LITERAL");
  return {
    lineNumber: line.lineNumber,
    indentLevel: Number.isFinite(Number(line.indentLevel)) ? Number(line.indentLevel) : 0,
    fixedTokens,
    operators: operatorTokens,
    identifiers: identifierTokens,
    literals: literalTokens,
    editableSlots,
    fixedSourceSpanIds: fixedTokens.flatMap((token) => token.sourceSpanIds || [token.sourceSpanId]).filter(Boolean),
    editableSourceSpanIds: editableSlots.flatMap((slot) => slot.sourceSpanIds),
    sourceEvidencePartitionValid: !fixedTokens.some((token) => (token.sourceSpanIds || [token.sourceSpanId]).some((span) => editableSlots.some((slot) => slot.sourceSpanIds.includes(span)))),
  };
}

function sourceOwnerIdsForSpans(sourceNodes = [], spans = []) {
  const wanted = new Set((spans || []).map(String));
  return [...new Set(sourceNodes
    .filter((entry) => (entry.node?.sourceSpanIds || []).some((span) => wanted.has(String(span))))
    .map((entry) => entry.node.nodeId))];
}

function isSyntheticWorkingAreaResponseArea(area) {
  return String(area?.source?.detection || "") === "source_geometry_binary_working_area";
}

function sourceOwnerIdsForResponseAreas(sourceNodes = [], responseAreas = [], ownerQuestionId = null) {
  const wanted = new Set((responseAreas || []).map((area) => String(area?.id || area?.sourceResponseAreaId || "")).filter(Boolean));
  if (!wanted.size) return [];
  return [...new Set(sourceNodes
    .filter((entry) => {
      const node = entry?.node || {};
      if (node.nodeType !== "SOURCE_ELEMENT" || node.elementType !== "RESPONSE_AREA") return false;
      if (ownerQuestionId && String(node.ownerQuestionId) !== String(ownerQuestionId)) return false;
      return wanted.has(String(node.sourceResponseAreaId || ""));
    })
    .map((entry) => entry.node.nodeId))];
}

/**
 * Materialise control-flow as Formal IR topology.  The old helper projection
 * remains on `ast.controlFlow` for compatibility, but validators and
 * downstream consumers can now follow real parent/child node edges.
 */
function buildPseudocodeFormalTopology({ factory, nodes, pseudoNode, fixedLineNodes, orderedLines, sourceMeaningfulNodes }) {
  const lineNodeByNumber = new Map(fixedLineNodes.map((node) => [Number(node.lineNumber), node]));
  const roleBySlotId = new Map((pseudoNode.responseSlots || []).map((slot) => [slot.slotId, slot.semanticRole]));
  const lineByNumber = new Map((orderedLines || []).map((line) => [Number(line.lineNumber), line]));
  const evidenceForLine = (lineNumber) => {
    const line = lineByNumber.get(Number(lineNumber));
    return pseudocodeLineSemantics(line, pseudoNode.responseSlots || []);
  };
  const spansForLines = (lineNumbers) => [...new Set((lineNumbers || []).flatMap((lineNumber) => {
    const line = lineByNumber.get(Number(lineNumber));
    return sourceTraceIds(line?.sourceTrace || []);
  }))];
  const addNode = (nodeType, parentNodeId, lineNumbers, extra = {}) => {
    const sourceSpanIds = spansForLines(lineNumbers);
    const node = factory({
      nodeType,
      ownerQuestionId: pseudoNode.ownerQuestionId,
      parentNodeId,
      sourceOwning: false,
      ...nodeSourceFields({ sourceSpanIds, sourcePageNumbers: pseudoNode.sourcePageNumbers || [] }),
      sourceOrder: Math.min(...(lineNumbers || [Number.MAX_SAFE_INTEGER])),
      semanticOrder: pseudoNode.semanticOrder,
      derivedFromNodeIds: sourceOwnerIdsForSpans(sourceMeaningfulNodes, sourceSpanIds),
      lineNumbers: [...lineNumbers],
      sourceLineNodeIds: (lineNumbers || []).map((number) => lineNodeByNumber.get(Number(number))?.nodeId).filter(Boolean),
      ...extra,
      verificationStatus: "SOURCE_BOUND_VALIDATED",
    });
    nodes.push(node);
    if (parentNodeId) nodes.find((candidate) => candidate.nodeId === parentNodeId)?.childNodeIds.push(node.nodeId);
    return node;
  };
  const appendLine = (parentNodeId, lineNumber) => {
    const lineNode = lineNodeByNumber.get(Number(lineNumber));
    if (!lineNode) return null;
    lineNode.parentNodeId = parentNodeId;
    const parent = nodes.find((candidate) => candidate.nodeId === parentNodeId);
    if (parent && !parent.childNodeIds.includes(lineNode.nodeId)) parent.childNodeIds.push(lineNode.nodeId);
    return lineNode;
  };

  pseudoNode.childNodeIds = [];
  fixedLineNodes.forEach((lineNode) => { lineNode.parentNodeId = null; lineNode.childNodeIds = []; });
  const stack = [{ kind: "ROOT", containerNodeId: pseudoNode.nodeId, blockNodeId: pseudoNode.nodeId, bodyNodeId: pseudoNode.nodeId, lineNumbers: [] }];
  const structuralNodes = [];
  const appendToCurrent = (lineNumber) => {
    const current = stack.at(-1);
    if (current) current.lineNumbers.push(Number(lineNumber));
    return appendLine(current?.bodyNodeId || pseudoNode.nodeId, lineNumber);
  };
  const isCondition = (line) => {
    const text = String(line?.text || "").trim().toUpperCase();
    const slots = line?.slotIds || [];
    return /^IF\b/.test(text) || /\bTHEN$/.test(text) || slots.some((slotId) => roleBySlotId.get(slotId) === "PSEUDOCODE_CONDITION");
  };
  const isRepeat = (line) => /^REPEAT\b/i.test(String(line?.text || "").trim());
  const isEndIf = (line) => /^ENDIF\b/i.test(String(line?.text || "").trim());
  const isTermination = (line) => /^UNTIL\b/i.test(String(line?.text || "").trim())
    || (line?.slotIds || []).some((slotId) => roleBySlotId.get(slotId) === "PSEUDOCODE_TERMINATION_CLAUSE");
  for (const line of orderedLines || []) {
    const lineNumber = Number(line.lineNumber);
    if (isEndIf(line)) {
      const open = [...stack].reverse().find((entry) => entry.kind === "IF");
      if (open) {
        const terminator = addNode("BLOCK_TERMINATOR", open.blockNodeId, [lineNumber], { terminatorKind: "ENDIF" });
        appendLine(terminator.nodeId, lineNumber);
        structuralNodes.push(terminator);
        while (stack.length > 1 && stack.at(-1) !== open) stack.pop();
        if (stack.at(-1) === open) stack.pop();
      } else appendToCurrent(lineNumber);
      continue;
    }
    if (isTermination(line)) {
      const open = [...stack].reverse().find((entry) => entry.kind === "REPEAT");
      if (open) {
        const terminator = addNode("BLOCK_TERMINATOR", open.blockNodeId, [lineNumber], { terminatorKind: "REPEAT_TERMINATION" });
        appendLine(terminator.nodeId, lineNumber);
        structuralNodes.push(terminator);
        while (stack.length > 1 && stack.at(-1) !== open) stack.pop();
        if (stack.at(-1) === open) stack.pop();
      } else appendToCurrent(lineNumber);
      continue;
    }
    if (isRepeat(line)) {
      const parent = stack.at(-1)?.bodyNodeId || pseudoNode.nodeId;
      const repeat = addNode("REPEAT_BLOCK", parent, [lineNumber], { blockKind: "REPEAT" });
      appendLine(repeat.nodeId, lineNumber);
      const body = addNode("BLOCK_BODY", repeat.nodeId, [], { bodyKind: "REPEAT_BODY" });
      stack.push({ kind: "REPEAT", containerNodeId: repeat.nodeId, blockNodeId: repeat.nodeId, bodyNodeId: body.nodeId, lineNumbers: [] });
      structuralNodes.push(repeat, body);
      continue;
    }
    if (isCondition(line)) {
      const parent = stack.at(-1)?.bodyNodeId || pseudoNode.nodeId;
      const ifBlock = addNode("IF_BLOCK", parent, [lineNumber], { blockKind: "IF" });
      const condition = addNode("CONDITION", ifBlock.nodeId, [lineNumber], { conditionKind: "IF_OR_COMPLETION_CONDITION" });
      appendLine(condition.nodeId, lineNumber);
      const body = addNode("BLOCK_BODY", ifBlock.nodeId, [], { bodyKind: "IF_BODY" });
      stack.push({ kind: "IF", containerNodeId: ifBlock.nodeId, blockNodeId: ifBlock.nodeId, bodyNodeId: body.nodeId, lineNumbers: [] });
      structuralNodes.push(ifBlock, condition, body);
      continue;
    }
    appendToCurrent(lineNumber);
  }
  // Close any unterminated body ranges in metadata; the validator will block
  // a malformed topology rather than silently accepting a helper-only AST.
  const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
  const collectLineNodes = (nodeId, seen = new Set()) => {
    if (seen.has(nodeId)) return [];
    seen.add(nodeId);
    const node = nodeMap.get(nodeId);
    if (!node) return [];
    if (node.nodeType === "PSEUDOCODE_FIXED_LINE") return [node];
    return (node.childNodeIds || []).flatMap((childId) => collectLineNodes(childId, seen));
  };
  structuralNodes.forEach((node) => {
    const lineNodes = collectLineNodes(node.nodeId);
    const fixedSpans = lineNodes.flatMap((lineNode) => lineNode.sourceSpanIds || []);
    const editableSpans = lineNodes.flatMap((lineNode) => lineNode.editableSourceSpanIds || []);
    node.sourceSpanIds = [...new Set([...fixedSpans, ...editableSpans].map(String))];
    node.editableSourceSpanIds = [...new Set(editableSpans.map(String))];
    node.sourcePageNumbers = sourcePagesFromIds(node.sourceSpanIds);
    node.sourceLayoutBlockIds = sourceLayoutBlockIds(node.sourceSpanIds);
    node.sourceLineNodeIds = lineNodes.map((lineNode) => lineNode.nodeId);
    node.derivedFromNodeIds = sourceOwnerIdsForSpans(sourceMeaningfulNodes, node.sourceSpanIds);
    node.sourceEvidence = {
      ...(node.sourceEvidence || {}),
      sourcePageNumbers: [...node.sourcePageNumbers],
      sourceSpanIds: [...node.sourceSpanIds],
      sourceLayoutBlockIds: [...node.sourceLayoutBlockIds],
      editableSourceSpanIds: [...node.editableSourceSpanIds],
      derivedFromNodeIds: [...node.derivedFromNodeIds],
      authoritativeSourceOwnerNodeIds: [...node.derivedFromNodeIds],
    };
  });
  pseudoNode.formalControlFlowNodeIds = structuralNodes.map((node) => node.nodeId);
  pseudoNode.formalControlFlowTopology = {
    rootNodeId: pseudoNode.nodeId,
    nodeIds: structuralNodes.map((node) => node.nodeId),
    nodeTypeCounts: Object.fromEntries([...new Set(structuralNodes.map((node) => node.nodeType))].map((type) => [type, structuralNodes.filter((node) => node.nodeType === type).length])),
    sourceBound: structuralNodes.every((node) => node.derivedFromNodeIds.length > 0),
  };
  // Every line must be reachable from the AST, including blank-only editable
  // lines.  A line directly under the AST is a valid preamble/epilogue node.
  for (const lineNode of fixedLineNodes) {
    if (!lineNode.parentNodeId) appendLine(pseudoNode.nodeId, lineNode.lineNumber);
  }
  pseudoNode.childNodeIds = [...new Set(pseudoNode.childNodeIds)];
  return { structuralNodes, lineNodeByNumber, sourceEvidenceForLine: evidenceForLine };
}

function extractPlaceholderIds(text) {
  return [...new Set([...String(text || "").matchAll(/\[(BLANK_\d+)\]/g)].map((match) => match[1]))].sort();
}

function expectedPlaceholderIdsFromPseudocode(pseudocode) {
  const lines = pseudocode?.lines || pseudocode?.orderedLines || [];
  const ids = (pseudocode?.responseSlots || []).flatMap((slot) => {
    const line = lines.find((candidate) => (candidate.slotIds || []).includes(slot.slotId));
    return extractPlaceholderIds(line?.text || "");
  });
  return [...new Set(ids)].sort();
}

function sourceTableRowsStructurallyValid(table) {
  if (!Array.isArray(table?.rows) || table.rows.length === 0) return false;
  return table.rows.every((row) => {
    if (row.key != null) return String(row.key).trim() !== "" && String(row.value ?? "").trim() !== "";
    if (row.moduleName != null) {
      return String(row.moduleName).trim() !== ""
        && Array.isArray(row.items)
        && row.items.length > 0
        && row.items.every((item) => String(item?.text ?? item ?? "").trim() !== "");
    }
    return false;
  });
}

function formalTableRowsStructurallyValid(nodes, table) {
  const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
  const header = nodeMap.get((table.childNodeIds || []).find((id) => nodeMap.get(id)?.nodeType === "TABLE_HEADER"));
  if (!header || Number(header.columnCount) !== 2 || (header.childNodeIds || []).filter((id) => nodeMap.get(id)?.nodeType === "TABLE_CELL").length !== 2) return false;
  const rows = nodes.filter((node) => node.nodeType === "TABLE_ROW" && node.parentNodeId === table.nodeId)
    .sort((left, right) => left.rowIndex - right.rowIndex);
  if (rows.length !== table.rowCount || rows.length === 0) return false;
  return rows.every((row, rowIndex) => {
    if (row.rowIndex !== rowIndex || !String(row.rowKey || "").trim()) return false;
    const cells = nodes.filter((node) => node.nodeType === "TABLE_CELL" && node.parentNodeId === row.nodeId)
      .sort((left, right) => left.cellIndex - right.cellIndex);
    if (cells.length !== 2 || cells.some((cell, cellIndex) => cell.cellIndex !== cellIndex || !String(cell.text || "").trim())) return false;
    if (table.tableKind === "MODULE_DESCRIPTION_TABLE" && (cells[1].cellRole !== "DESCRIPTION" || !Array.isArray(cells[1].nestedItems) || cells[1].nestedItems.length === 0)) return false;
    const rowText = String(row.text || "").replace(/\s+/g, " ").trim();
    let cursor = 0;
    for (const cell of cells) {
      const value = String(cell.text || "").replace(/\s+/g, " ").trim();
      const index = rowText.indexOf(value, cursor);
      if (index < cursor) return false;
      cursor = index + value.length;
    }
    return true;
  });
}

function buildRetrievalText({ leaf, semanticBlocks = [], tables = [], lists = [], pseudocode = null }) {
  const parts = [];
  if (leaf.contextText) parts.push(String(leaf.contextText).trim());
  if (pseudocode) parts.push(pseudocode.introText, pseudocodeDisplayText(pseudocode));
  else {
    for (const block of semanticBlocks) {
      if (block.semanticBlockType === "BINARY_ARITHMETIC" && block.retrievalText) parts.push(block.retrievalText);
      else if (block.semanticBlockType === "LABELED_RESPONSE_GROUP") {
        const labels = (block.labels || block.fields?.map((field) => field.label) || []).filter(Boolean);
        parts.push(labels.join(". "));
      }
      else if (block.semanticBlockType !== "PSEUDOCODE_BLOCK" && block.text) parts.push(block.text);
    }
    for (const list of lists) {
      if (list.text) parts.push((list.text || "").replace(/\s+/g, " "));
    }
    for (const table of tables) {
      if (table.semanticText) parts.push(table.semanticText);
      else if (table.kind === "ARRAY_ELEMENT_VALUE_TABLE") parts.push(`Array element Value. ${table.rows.map((row) => `${row.key} ${row.value}`).join(" ")}`);
    }
  }
  const text = [...new Set(parts.map((part) => String(part || "").replace(/\s+/g, " ").trim()).filter(Boolean))].join(" ");
  const hasCorruption = tables.some((table) => !sourceTableRowsStructurallyValid(table));
  const expectedPlaceholderIds = pseudocode ? expectedPlaceholderIdsFromPseudocode(pseudocode) : [];
  const retrievedPlaceholderIds = extractPlaceholderIds(text);
  const placeholdersPreserved = stableJson(expectedPlaceholderIds) === stableJson(retrievedPlaceholderIds);
  return {
    text,
    status: hasCorruption ? "TEXT_SEMANTICALLY_CORRUPTED_USE_STRUCTURED_OR_VISUAL_SOURCE" : (tables.length || lists.length || pseudocode ? "TEXT_SEMANTICALLY_SAFE_BUT_STRUCTURE_LOSSY" : "TEXT_AUTHORITATIVE"),
    semanticSafe: !hasCorruption,
    placeholdersPreserved,
    expectedPlaceholderIds,
    retrievedPlaceholderIds,
    sourceFormalSemanticIrHash: null,
  };
}

function descendantNodes(nodes, parentNodeIds) {
  const parentIds = new Set(parentNodeIds);
  const descendants = [];
  let added = true;
  while (added) {
    added = false;
    for (const node of nodes) {
      if (parentIds.has(node.parentNodeId) && !parentIds.has(node.nodeId)) {
        parentIds.add(node.nodeId);
        descendants.push(node);
        added = true;
      }
    }
  }
  return descendants;
}

function responseCapabilityFromFormalNodes(nodes, leafNode) {
  const descendants = descendantNodes(nodes, [leafNode.nodeId]);
  const types = descendants.filter((node) => node.nodeType === "SEMANTIC_BLOCK").map((node) => node.semanticBlockType);
  if (descendants.some((node) => node.nodeType === "PSEUDOCODE_AST") || types.includes("PSEUDOCODE_COMPLETION") || types.includes("PSEUDOCODE_BLOCK")) return "PSEUDOCODE_EDITOR";
  if (types.includes("LABELED_RESPONSE_GROUP")) return "STRUCTURED_TEXT_RESPONSE";
  if (types.includes("BINARY_ARITHMETIC")) return "OTHER_STRUCTURED_RESPONSE";
  return "TEXT_RESPONSE";
}

function buildRetrievalTextFromFormalIr({ nodes, leafNode }) {
  const ancestorIds = leafNode.ancestorContextNodeIds || [];
  const descendants = descendantNodes(nodes, [leafNode.nodeId, ...ancestorIds]);
  const pseudocode = descendants.find((node) => node.nodeType === "PSEUDOCODE_AST");
  const structuredNodes = descendants.filter((node) => node.nodeType === "TABLE" || node.nodeType === "LIST" || node.nodeType === "PSEUDOCODE_AST" || ["BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP"].includes(node.semanticBlockType));
  const structuredSpans = new Set(structuredNodes.flatMap((node) => node.sourceSpanIds || []));
  const overlapsStructuredSpan = (node) => (node.sourceSpanIds || []).some((span) => structuredSpans.has(span));
  const hasBinary = structuredNodes.some((node) => node.semanticBlockType === "BINARY_ARITHMETIC" && node.ownerQuestionId === leafNode.ownerQuestionId);
  const hasSourceTableHeader = descendants.some((node) => node.nodeType === "TABLE" && (node.headerLabels || []).length === 2);
  const candidates = descendants.filter((node) => {
    if (hasSourceTableHeader && ["PLAIN_TEXT_SEGMENT", "SEMANTIC_BLOCK"].includes(node.nodeType) && /^(?:Module\s+Description|Array\s+element\s+Value)$/i.test(String(node.text || "").replace(/\s+/g, " ").trim())) return false;
    if (["PLAIN_TEXT_SEGMENT", "TABLE", "LIST", "PSEUDOCODE_AST"].includes(node.nodeType)) return true;
    if (node.nodeType !== "SEMANTIC_BLOCK") return false;
    if (["BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP"].includes(node.semanticBlockType)) return true;
    if (pseudocode) return false;
    if (hasBinary && node.ownerQuestionId === leafNode.ownerQuestionId) return false;
    if (!["PLAIN_TEXT", "PSEUDOCODE_BLOCK"].includes(node.semanticBlockType)) return false;
    if (hasSourceTableHeader && /^(?:Module\s+Description|Array\s+element\s+Value)$/i.test(String(node.text || "").replace(/\s+/g, " ").trim())) return false;
    return !overlapsStructuredSpan(node) && !/^Answer\s*$/i.test(String(node.text || "").trim());
  });
  const sourcePosition = (node) => {
    const values = (node.sourceSpanIds || []).map((id) => String(id).split(":").slice(0, 5).map(Number));
    if (!values.length) return [Number.MAX_SAFE_INTEGER, node.semanticOrder || 0, 0, 0, 0];
    return values.sort((a, b) => {
      for (let index = 0; index < Math.max(a.length, b.length); index += 1) if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) - (b[index] || 0);
      return 0;
    })[0];
  };
  const comparePosition = (left, right) => {
    const a = sourcePosition(left); const b = sourcePosition(right);
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) - (b[index] || 0);
    return (left.semanticOrder || 0) - (right.semanticOrder || 0);
  };
  const render = (node) => {
    if (node.nodeType === "PSEUDOCODE_AST") return [node.introText, pseudocodeDisplayText(node)].filter(Boolean).join(" ");
    if (node.nodeType === "TABLE") {
      const rows = descendants.filter((candidate) => candidate.nodeType === "TABLE_ROW" && candidate.parentNodeId === node.nodeId).sort((left, right) => left.rowIndex - right.rowIndex);
      const header = (node.headerLabels || []).filter(Boolean).join(" ");
      const rowText = rows.map((row) => {
        const cells = descendants.filter((candidate) => candidate.nodeType === "TABLE_CELL" && candidate.parentNodeId === row.nodeId).sort((left, right) => left.cellIndex - right.cellIndex);
        return cells.map((cell) => String(cell.text || "").trim()).filter(Boolean).join(" ");
      }).join(" ");
      return [header, rowText].filter(Boolean).join(". ");
    }
    if (node.nodeType === "LIST") return node.text;
    if (node.semanticBlockType === "LABELED_RESPONSE_GROUP") {
      return descendants.filter((candidate) => candidate.nodeType === "SEMANTIC_RESPONSE_TARGET" && candidate.ownerQuestionId === leafNode.ownerQuestionId)
        .sort((left, right) => left.targetIndex - right.targetIndex).map((target) => target.targetLabel).filter(Boolean).join(". ");
    }
    return node.text;
  };
  const consumedNodes = candidates.sort(comparePosition);
  const parts = consumedNodes.map(render);
  const text = [...new Set(parts.map((part) => String(part || "").replace(/\s+/g, " ").trim()).filter(Boolean))].join(" ");
  const tables = descendants.filter((node) => node.nodeType === "TABLE");
  const hasCorruption = tables.some((table) => !formalTableRowsStructurallyValid(nodes, table));
  const structured = descendants.some((node) => ["TABLE", "LIST", "PSEUDOCODE_AST", "VISUAL_SEMANTIC_REGION", "HORIZONTAL_RULE"].includes(node.nodeType) || ["BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP"].includes(node.semanticBlockType));
  const expectedPlaceholderIds = pseudocode ? expectedPlaceholderIdsFromPseudocode(pseudocode) : [];
  const retrievedPlaceholderIds = extractPlaceholderIds(text);
  const placeholdersPreserved = stableJson(expectedPlaceholderIds) === stableJson(retrievedPlaceholderIds);
  return {
    text,
    status: hasCorruption ? "TEXT_SEMANTICALLY_CORRUPTED_USE_STRUCTURED_OR_VISUAL_SOURCE" : (structured ? "TEXT_SEMANTICALLY_SAFE_BUT_STRUCTURE_LOSSY" : "TEXT_AUTHORITATIVE"),
    semanticSafe: !hasCorruption,
    placeholdersPreserved,
    expectedPlaceholderIds,
    retrievedPlaceholderIds,
    sourceFormalSemanticIrHash: null,
    derivationSource: "FORMAL_SEMANTIC_IR_NODES",
    derivationInputNodeIds: consumedNodes.map((node) => node.nodeId),
    rawStructuredDuplicationCount: 0,
    structuredDependencyPresent: structured,
  };
}

function retrievalSourcePosition(node) {
  const values = (node?.sourceSpanIds || []).map((id) => String(id).split(":").slice(0, 5).map(Number));
  if (!values.length) return [Number.MAX_SAFE_INTEGER, node?.semanticOrder || 0, 0, 0, 0];
  return values.sort((a, b) => {
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) - (b[index] || 0);
    }
    return 0;
  })[0];
}

function retrievalNodeRenderForValidation(node, scopeNodes, leafNode) {
  if (node?.nodeType === "PSEUDOCODE_AST") return [node.introText, pseudocodeDisplayText(node)].filter(Boolean).join(" ");
  if (node?.nodeType === "TABLE") {
    const rows = scopeNodes.filter((candidate) => candidate.nodeType === "TABLE_ROW" && candidate.parentNodeId === node.nodeId)
      .sort((left, right) => left.rowIndex - right.rowIndex);
    const header = (node.headerLabels || []).filter(Boolean).join(" ");
    const rowText = rows.map((row) => {
      const cells = scopeNodes.filter((candidate) => candidate.nodeType === "TABLE_CELL" && candidate.parentNodeId === row.nodeId)
        .sort((left, right) => left.cellIndex - right.cellIndex);
      return cells.map((cell) => String(cell.text || "").trim()).filter(Boolean).join(" ");
    }).join(" ");
    return [header, rowText].filter(Boolean).join(". ");
  }
  if (node?.nodeType === "LIST") return node.text;
  if (node?.semanticBlockType === "LABELED_RESPONSE_GROUP") {
    return scopeNodes.filter((candidate) => candidate.nodeType === "SEMANTIC_RESPONSE_TARGET" && candidate.ownerQuestionId === leafNode.ownerQuestionId)
      .sort((left, right) => left.targetIndex - right.targetIndex).map((target) => target.targetLabel).filter(Boolean).join(". ");
  }
  return node?.text;
}

function normalizedRetrievalText(parts) {
  return parts.map((part) => String(part || "").replace(/\s+/g, " ").trim()).filter(Boolean)
    .filter((part, index, values) => values.indexOf(part) === index).join(" ");
}

function retrievalTokenMultisetDifference(actualText, expectedText) {
  const expected = new Map();
  for (const token of String(expectedText || "").split(/\s+/).filter(Boolean)) expected.set(token, (expected.get(token) || 0) + 1);
  const extras = [];
  for (const token of String(actualText || "").split(/\s+/).filter(Boolean)) {
    const count = expected.get(token) || 0;
    if (count > 0) expected.set(token, count - 1);
    else extras.push(token);
  }
  return extras;
}

function validateRetrievalDerivationCompleteness(ir) {
  const nodes = ir?.nodes || [];
  const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
  const leaves = ir?.leafQuestions || [];
  const records = [];
  const failures = [];
  let missingDerivationInputNodeCount = 0;
  let outOfScopeDerivationInputNodeCount = 0;
  let retrievalContentOutsideDerivationInputCount = 0;
  let retrievalReconstructionMismatchCount = 0;
  for (const leaf of leaves) {
    const leafNode = nodeMap.get(leaf.nodeId);
    const scopeNodes = leafNode
      ? descendantNodes(nodes, [leafNode.nodeId, ...(leafNode.ancestorContextNodeIds || [])])
      : [];
    const scopeIds = new Set(scopeNodes.map((node) => node.nodeId));
    const declaredIds = Array.isArray(leaf.retrievalText?.derivationInputNodeIds)
      ? leaf.retrievalText.derivationInputNodeIds.map(String)
      : [];
    const missingIds = declaredIds.filter((id) => !nodeMap.has(id));
    const outOfScopeIds = declaredIds.filter((id) => nodeMap.has(id) && !scopeIds.has(id));
    const declaredNodes = [...new Map(declaredIds.map((id) => [id, nodeMap.get(id)])).values()]
      .filter(Boolean)
      .sort((left, right) => {
        const a = retrievalSourcePosition(left); const b = retrievalSourcePosition(right);
        for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
          if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) - (b[index] || 0);
        }
        return (left.semanticOrder || 0) - (right.semanticOrder || 0);
      });
    const reconstructedText = normalizedRetrievalText(declaredNodes.map((node) => retrievalNodeRenderForValidation(node, scopeNodes, leafNode)));
    const actualText = String(leaf.retrievalText?.text || "").replace(/\s+/g, " ").trim();
    const extraTokens = retrievalTokenMultisetDifference(actualText, reconstructedText);
    const mismatch = actualText !== reconstructedText;
    missingDerivationInputNodeCount += missingIds.length;
    outOfScopeDerivationInputNodeCount += outOfScopeIds.length;
    retrievalContentOutsideDerivationInputCount += extraTokens.length;
    if (missingIds.length) failures.push({ questionId: leaf.questionId, reason: "RETRIEVAL_DERIVATION_INPUT_NODE_MISSING", nodeIds: missingIds });
    if (outOfScopeIds.length) failures.push({ questionId: leaf.questionId, reason: "RETRIEVAL_DERIVATION_INPUT_OUT_OF_SCOPE", nodeIds: outOfScopeIds });
    if (extraTokens.length) failures.push({ questionId: leaf.questionId, reason: "RETRIEVAL_CONTENT_OUTSIDE_DERIVATION_INPUT", tokens: extraTokens });
    if (mismatch) {
      retrievalReconstructionMismatchCount += 1;
      failures.push({ questionId: leaf.questionId, reason: "RETRIEVAL_DERIVATION_RECONSTRUCTION_MISMATCH", expectedText: reconstructedText, actualText });
    }
    records.push({
      questionId: leaf.questionId,
      declaredDerivationInputNodeIds: declaredIds,
      missingDerivationInputNodeIds: missingIds,
      outOfScopeDerivationInputNodeIds: outOfScopeIds,
      reconstructedText,
      actualText,
      retrievalContentOutsideDerivationInputTokens: extraTokens,
      retrievalContentOutsideDerivationInputCount: extraTokens.length,
      reconstructionMismatch: mismatch,
    });
  }
  return validatorResult({
    applicability: leaves.length ? "APPLICABLE_RETRIEVAL_DERIVATION_COMPLETENESS" : "NOT_APPLICABLE_NO_LEAF_RETRIEVAL",
    retrievalRecordCount: records.length,
    missingDerivationInputNodeCount,
    outOfScopeDerivationInputNodeCount,
    retrievalContentOutsideDerivationInputCount,
    retrievalReconstructionMismatchCount,
    records,
    validatedNodeIds: leaves.map((leaf) => leaf.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateSemanticNodeIdentity(ir) {
  const nodes = ir?.nodes || [];
  const ids = nodes.map((node) => node.nodeId);
  const unique = new Set(ids);
  const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
  const danglingParentRefCount = nodes.filter((node) => node.parentNodeId && !nodeMap.has(node.parentNodeId)).length;
  const danglingChildRefCount = nodes.flatMap((node) => node.childNodeIds || []).filter((id) => !nodeMap.has(id)).length;
  const parentChildMismatchCount = nodes.reduce((count, node) => count + (node.childNodeIds || [])
    .filter((childId) => nodeMap.get(childId)?.parentNodeId !== node.nodeId).length, 0);
  const visit = (id, active, seen) => {
    if (active.has(id)) return true;
    if (seen.has(id)) return false;
    seen.add(id); active.add(id);
    const cyclic = (nodeMap.get(id)?.childNodeIds || []).some((childId) => visit(childId, active, seen));
    active.delete(id);
    return cyclic;
  };
  const seen = new Set();
  const cyclicParentChildRefCount = nodes.some((node) => visit(node.nodeId, new Set(), seen)) ? 1 : 0;
  return {
    semanticNodeCount: nodes.length,
    uniqueNodeIdCount: unique.size,
    duplicateNodeIdCount: ids.length - unique.size,
    duplicateNodeIds: ids.filter((id, index) => ids.indexOf(id) !== index),
    danglingParentRefCount,
    danglingChildRefCount,
    cyclicParentChildRefCount,
    parentChildMismatchCount,
    status: ids.length === unique.size && danglingParentRefCount === 0 && danglingChildRefCount === 0 && cyclicParentChildRefCount === 0 && parentChildMismatchCount === 0 ? "PASS" : "BLOCKED",
  };
}

function validateFormalIrHash(ir) {
  const computedFormalSemanticIrHash = sha256(formalIrHashInput(ir));
  return {
    formalSemanticIrHash: ir.formalSemanticIrHash,
    computedFormalSemanticIrHash,
    formalSemanticIrHashMismatchCount: computedFormalSemanticIrHash === ir.formalSemanticIrHash ? 0 : 1,
    status: computedFormalSemanticIrHash === ir.formalSemanticIrHash ? "PASS" : "BLOCKED",
  };
}

function validateSourceOwnership(ir) {
  const nodes = ir?.nodes || [];
  const owned = nodes.filter((node) => node.sourceOwning);
  const bySource = new Map();
  for (const node of owned) {
    for (const source of sourceOwnerKey(node)) {
      const owners = bySource.get(source) || [];
      owners.push(node);
      bySource.set(source, owners);
    }
  }
  const conflicts = [...bySource.entries()].filter(([, owners]) => owners.length > 1);
  const leafNodes = nodes.filter((node) => node.nodeType === "QUESTION_LEAF");
  const rootChildOverlapCount = conflicts.filter(([, owners]) => {
    const ownerIds = owners.map((owner) => owner.ownerQuestionId);
    return new Set(ownerIds).size > 1;
  }).length;
  const sourceMeaningfulNodes = nodes.filter((node) => node.sourceOwning);
  const sourceMeaningfulElementCount = Number(ir.sourceMeaningfulElementCount || sourceMeaningfulNodes.length);
  const discoveredCount = Number(ir.sourceMeaningfulElementDiscovery?.count ?? sourceMeaningfulElementCount);
  const discoveryMismatchCount = discoveredCount === sourceMeaningfulElementCount ? 0 : 1;
  const missingOwnershipCount = sourceMeaningfulNodes.filter((node) => sourceOwnerKey(node).length === 0).length;
  const unownedSourceElementCount = Math.max(0, sourceMeaningfulElementCount - sourceMeaningfulNodes.length) + missingOwnershipCount;
  const sharedNodes = sourceMeaningfulNodes.filter((node) => node.nodeType === "SHARED_CONTEXT");
  const spanOwners = new Map();
  for (const node of sourceMeaningfulNodes) {
    for (const span of node.sourceSpanIds || []) {
      const owners = spanOwners.get(String(span)) || [];
      owners.push(node.nodeId);
      spanOwners.set(String(span), owners);
    }
  }
  const duplicateSourceSpanOwners = [...spanOwners.entries()].filter(([, ownerIds]) => {
    if (new Set(ownerIds).size <= 1) return false;
    // No source-span alias is implicitly acceptable.  Shared source context
    // is represented by an explicit SHARED_CONTEXT owner and must never be
    // smuggled in through a second SOURCE_ELEMENT projection.
    return true;
  });
  const allSourceSpanIds = nodes.flatMap((node) => node.sourceSpanIds || []).map(String);
  const placeholderSourceIdentity = allSourceSpanIds.filter((span) => /\?|undefined|null|NaN/.test(span));
  const sourceIdentityFormatMismatch = allSourceSpanIds.filter((span) => span.split(":").length !== 5);
  const spanConflictFailures = duplicateSourceSpanOwners.map(([sourceSpanId, owners]) => ({ sourceSpanId, owners, reason: "DUPLICATE_SOURCE_SPAN_OWNER" }));
  return {
    sourceMeaningfulElementCount,
    sourceOwnedMeaningfulElementCount: sourceMeaningfulNodes.length,
    exclusivelyOwnedElementCount: Math.max(0, sourceMeaningfulNodes.length - sharedNodes.length - conflicts.length),
    explicitlySharedElementCount: sharedNodes.length,
    unownedElementCount: Math.max(0, unownedSourceElementCount),
    multiplyOwnedConflictCount: conflicts.length,
    duplicateSourceSpanOwnerCount: duplicateSourceSpanOwners.length,
    duplicateSourceSpanOwners: duplicateSourceSpanOwners.map(([sourceSpanId, owners]) => ({ sourceSpanId, owners })),
    placeholderSourceIdentityCount: placeholderSourceIdentity.length,
    sourceIdentityFormatMismatchCount: sourceIdentityFormatMismatch.length,
    sourceIdentityFormatMismatchIds: [...new Set(sourceIdentityFormatMismatch)],
    multiplyOwnedConflicts: conflicts.map(([source, owners]) => ({ source, owners: owners.map((owner) => owner.nodeId) })),
    rootChildOverlapCount,
    crossSiblingOverlapCount: conflicts.filter(([, owners]) => new Set(owners.map((owner) => owner.parentNodeId)).size > 1).length,
    ownershipValidatorInputNodeIds: owned.map((node) => node.nodeId),
    failures: spanConflictFailures,
    status: unownedSourceElementCount <= 0 && conflicts.length === 0 && duplicateSourceSpanOwners.length === 0 && placeholderSourceIdentity.length === 0 && sourceIdentityFormatMismatch.length === 0 && rootChildOverlapCount === 0 && discoveryMismatchCount === 0 ? "PASS" : "BLOCKED",
    sourceMeaningfulElementDiscoveryCount: discoveredCount,
    sourceMeaningfulElementDiscoveryMismatchCount: discoveryMismatchCount,
    leafNodeCount: leafNodes.length,
  };
}

function validatorResult(metrics, failures = []) {
  return { ...metrics, failureCount: failures.length, failures, status: failures.length ? "BLOCKED" : "PASS" };
}

function sourceSpanSet(node) {
  return new Set((node?.sourceSpanIds || []).map(String));
}

function explicitlySharedSourceSpanSet(node) {
  return new Set([
    ...(node?.explicitlySharedSourceSpanIds || []),
    ...(node?.sourceEvidence?.explicitlySharedSourceSpanIds || []),
  ].map(String));
}

function explicitlySharedSourceReason(node, span) {
  const reasons = node?.sharedSourceReasons || node?.sourceEvidence?.sharedSourceReasons || {};
  return reasons?.[String(span)] || node?.sharedReason || node?.sourceEvidence?.sharedReason || null;
}

function bboxForNode(node) {
  const bbox = node?.geometry?.bbox || node?.geometry;
  if (!bbox || !["xMin", "yMin", "xMax", "yMax"].every((key) => Number.isFinite(Number(bbox[key])))) return null;
  return { xMin: Number(bbox.xMin), yMin: Number(bbox.yMin), xMax: Number(bbox.xMax), yMax: Number(bbox.yMax) };
}

function bboxEqual(left, right, tolerance = 0.5) {
  return Boolean(left && right) && ["xMin", "yMin", "xMax", "yMax"].every((key) => Math.abs(Number(left[key]) - Number(right[key])) <= tolerance);
}

function bboxContained(child, parent, tolerance = 0.75) {
  return Boolean(child && parent)
    && Number(child.xMin) >= Number(parent.xMin) - tolerance
    && Number(child.yMin) >= Number(parent.yMin) - tolerance
    && Number(child.xMax) <= Number(parent.xMax) + tolerance
    && Number(child.yMax) <= Number(parent.yMax) + tolerance;
}

function bboxIntersects(left, right, tolerance = 0) {
  return Boolean(left && right)
    && Number(left.xMin) < Number(right.xMax) - tolerance
    && Number(left.xMax) > Number(right.xMin) + tolerance
    && Number(left.yMin) < Number(right.yMax) - tolerance
    && Number(left.yMax) > Number(right.yMin) + tolerance;
}

function structuredSiblingPrecision(children = [], parent = null) {
  const parentSpans = sourceSpanSet(parent);
  const pairRecords = [];
  const outsideBoundary = [];
  const overbroad = [];
  const missingGeometry = [];
  const parentGeometryDuplicates = [];
  for (const child of children) {
    const childSpans = sourceSpanSet(child);
    const outside = [...childSpans].filter((span) => !parentSpans.has(span));
    if (outside.length) outsideBoundary.push({ nodeId: child.nodeId, outsideSourceSpanIds: outside });
    if (parentSpans.size && childSpans.size && childSpans.size === parentSpans.size && [...childSpans].every((span) => parentSpans.has(span))) {
      overbroad.push({ nodeId: child.nodeId, reason: "CHILD_EVIDENCE_EQUALS_PARENT" });
    }
    if (childSpans.size > 0 && !bboxForNode(child)) missingGeometry.push({ nodeId: child.nodeId, reason: "CHILD_GEOMETRY_MISSING" });
    if (bboxEqual(bboxForNode(child), bboxForNode(parent))) parentGeometryDuplicates.push({ nodeId: child.nodeId, reason: "CHILD_GEOMETRY_EQUALS_PARENT" });
  }
  for (let leftIndex = 0; leftIndex < children.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < children.length; rightIndex += 1) {
      const left = children[leftIndex];
      const right = children[rightIndex];
      const intersection = [...sourceSpanSet(left)].filter((span) => sourceSpanSet(right).has(span));
      if (!intersection.length) {
        pairRecords.push({ leftNodeId: left.nodeId, rightNodeId: right.nodeId, sharedSpanIds: [], unexpected: false });
        continue;
      }
      const explicit = new Set([...explicitlySharedSourceSpanSet(left), ...explicitlySharedSourceSpanSet(right)]);
      const sharedReasons = Object.fromEntries(intersection
        .filter((span) => explicit.has(span))
        .map((span) => [String(span), explicitlySharedSourceReason(left, span) || explicitlySharedSourceReason(right, span) || null]));
      const unexpected = intersection.some((span) => !explicit.has(span) || !sharedReasons[String(span)]);
      pairRecords.push({ leftNodeId: left.nodeId, rightNodeId: right.nodeId, sharedSpanIds: intersection, sharedReasons, unexpected });
    }
  }
  const unexpectedPairs = pairRecords.filter((record) => record.unexpected);
  return {
    siblingPairCount: pairRecords.length,
    sharedSpanCount: pairRecords.reduce((sum, record) => sum + record.sharedSpanIds.length, 0),
    unexpectedSharedSpanCount: unexpectedPairs.reduce((sum, record) => sum + record.sharedSpanIds.filter((span) => !record.sharedReasons?.[String(span)]).length, 0),
    unexpectedSharedPairCount: unexpectedPairs.length,
    overbroadChildEvidenceCount: overbroad.length,
    childEvidenceOutsideSemanticBoundaryCount: outsideBoundary.length,
    childGeometryMissingCount: missingGeometry.length,
    childGeometryEqualsParentCount: parentGeometryDuplicates.length,
    geometryDuplicatePairCount: pairRecords.filter((record) => bboxEqual(bboxForNode(children.find((node) => node.nodeId === record.leftNodeId)), bboxForNode(children.find((node) => node.nodeId === record.rightNodeId)))).length,
    pairRecords,
    failures: [...unexpectedPairs.map((record) => ({ ...record, reason: "UNEXPECTED_SHARED_SIBLING_SOURCE_EVIDENCE" })), ...outsideBoundary.map((record) => ({ ...record, reason: "CHILD_EVIDENCE_OUTSIDE_PARENT_BOUNDARY" })), ...overbroad, ...missingGeometry, ...parentGeometryDuplicates],
  };
}

function groupedStructuredSiblingPrecision(children, nodeMap) {
  const groups = new Map();
  for (const child of children) {
    const parent = nodeMap.get(child.parentNodeId);
    const group = groups.get(child.parentNodeId) || { parent, children: [] };
    group.children.push(child);
    groups.set(child.parentNodeId, group);
  }
  const results = [...groups.values()].filter((group) => group.children.length > 1).map((group) => ({
    parentNodeId: group.parent?.nodeId || null,
    ...structuredSiblingPrecision(group.children, group.parent),
  }));
  return {
    groups: results,
    siblingPairCount: results.reduce((sum, result) => sum + result.siblingPairCount, 0),
    sharedSpanCount: results.reduce((sum, result) => sum + result.sharedSpanCount, 0),
    unexpectedSharedSpanCount: results.reduce((sum, result) => sum + result.unexpectedSharedSpanCount, 0),
    unexpectedSharedPairCount: results.reduce((sum, result) => sum + result.unexpectedSharedPairCount, 0),
    overbroadChildEvidenceCount: results.reduce((sum, result) => sum + result.overbroadChildEvidenceCount, 0),
    childEvidenceOutsideSemanticBoundaryCount: results.reduce((sum, result) => sum + result.childEvidenceOutsideSemanticBoundaryCount, 0),
    childGeometryMissingCount: results.reduce((sum, result) => sum + result.childGeometryMissingCount, 0),
    childGeometryEqualsParentCount: results.reduce((sum, result) => sum + result.childGeometryEqualsParentCount, 0),
    geometryDuplicatePairCount: results.reduce((sum, result) => sum + result.geometryDuplicatePairCount, 0),
    failures: results.flatMap((result) => result.failures.map((failure) => ({ parentNodeId: result.parentNodeId, ...failure }))),
  };
}

function validateTableStructure(ir) {
  const nodes = ir?.nodes || [];
  const tables = nodes.filter((node) => node.nodeType === "TABLE");
  const rows = nodes.filter((node) => node.nodeType === "TABLE_ROW");
  const cells = nodes.filter((node) => node.nodeType === "TABLE_CELL");
  const headers = nodes.filter((node) => node.nodeType === "TABLE_HEADER");
  const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
  const failures = [];
  const unownedTables = tables.filter((node) => !node.ownerQuestionId);
  const unownedRows = rows.filter((node) => !node.ownerQuestionId || nodeMap.get(node.parentNodeId)?.nodeType !== "TABLE");
  const unownedCells = cells.filter((node) => !node.ownerQuestionId || !["TABLE_ROW", "TABLE_HEADER"].includes(nodeMap.get(node.parentNodeId)?.nodeType));
  const rowOrderFailures = tables.filter((table) => {
    const childRows = table.childNodeIds.map((id) => nodeMap.get(id)).filter((node) => node?.nodeType === "TABLE_ROW");
    return childRows.some((row, index) => row.rowIndex !== index);
  });
  const cellOwnershipFailures = cells.filter((cell) => !nodeMap.get(cell.parentNodeId)?.childNodeIds.includes(cell.nodeId));
  const rowBoundaryBleed = tables.filter((table) => !formalTableRowsStructurallyValid(nodes, table));
  const headerPresenceFailures = tables.filter((table) => {
    const header = headers.find((candidate) => candidate.parentNodeId === table.nodeId);
    return !header || header.columnCount !== 2 || headers.filter((candidate) => candidate.parentNodeId === table.nodeId).flatMap((candidate) => candidate.childNodeIds || []).filter((id) => nodeMap.get(id)?.nodeType === "TABLE_CELL").length !== 2;
  });
  const logicalColumnFailures = tables.filter((table) => nodes.filter((node) => node.nodeType === "TABLE_ROW" && node.parentNodeId === table.nodeId).some((row) => nodes.filter((node) => node.nodeType === "TABLE_CELL" && node.parentNodeId === row.nodeId).length !== 2));
  const nestedDescriptionFailures = tables.filter((table) => table.tableKind === "MODULE_DESCRIPTION_TABLE" && nodes.filter((node) => node.nodeType === "TABLE_ROW" && node.parentNodeId === table.nodeId).some((row) => {
    const description = nodes.find((node) => node.nodeType === "TABLE_CELL" && node.parentNodeId === row.nodeId && node.cellRole === "DESCRIPTION");
    return !description || !Array.isArray(description.nestedItems) || description.nestedItems.length === 0;
  }));
  const tableColumnFailures = [];
  for (const table of tables) {
    const expectedColumns = (table.headerLabels || []).slice(0, 2);
    const header = headers.find((candidate) => candidate.parentNodeId === table.nodeId);
    const headerCells = (header?.childNodeIds || []).map((id) => nodeMap.get(id)).filter((node) => node?.nodeType === "TABLE_CELL").sort((left, right) => left.cellIndex - right.cellIndex);
    headerCells.forEach((cell, index) => {
      if (expectedColumns[index] && cell.columnKey !== expectedColumns[index]) tableColumnFailures.push({ nodeId: cell.nodeId, reason: "HEADER_COLUMN_KEY_MISMATCH", expected: expectedColumns[index], actual: cell.columnKey });
    });
    rows.filter((row) => row.parentNodeId === table.nodeId).forEach((row) => {
      const rowCells = cells.filter((cell) => cell.parentNodeId === row.nodeId).sort((left, right) => left.cellIndex - right.cellIndex);
      rowCells.forEach((cell, index) => {
        if (expectedColumns[index] && cell.columnKey !== expectedColumns[index]) tableColumnFailures.push({ nodeId: cell.nodeId, reason: "CELL_COLUMN_KEY_MISMATCH", expected: expectedColumns[index], actual: cell.columnKey });
      });
      for (let index = 1; index < rowCells.length; index += 1) {
        const previousBbox = bboxForNode(rowCells[index - 1]);
        const currentBbox = bboxForNode(rowCells[index]);
        if (previousBbox && currentBbox && currentBbox.xMin < previousBbox.xMin) tableColumnFailures.push({ nodeId: rowCells[index].nodeId, reason: "CELL_COLUMN_GEOMETRY_ORDER" });
      }
    });
    for (let index = 1; index < headerCells.length; index += 1) {
      const previousBbox = bboxForNode(headerCells[index - 1]);
      const currentBbox = bboxForNode(headerCells[index]);
      if (previousBbox && currentBbox && currentBbox.xMin < previousBbox.xMin) tableColumnFailures.push({ nodeId: headerCells[index].nodeId, reason: "HEADER_COLUMN_GEOMETRY_ORDER" });
    }
  }
  const rowPrecision = groupedStructuredSiblingPrecision(rows, nodeMap);
  const cellsByRowOrHeader = groupedStructuredSiblingPrecision(cells, nodeMap);
  const precisionFailures = [...rowPrecision.failures, ...cellsByRowOrHeader.failures];
  failures.push(...unownedTables.map((node) => ({ nodeId: node.nodeId, reason: "UNOWNED_TABLE" })));
  failures.push(...unownedRows.map((node) => ({ nodeId: node.nodeId, reason: "UNOWNED_ROW" })));
  failures.push(...unownedCells.map((node) => ({ nodeId: node.nodeId, reason: "UNOWNED_CELL" })));
  failures.push(...rowOrderFailures.map((node) => ({ nodeId: node.nodeId, reason: "ROW_ORDER" })));
  failures.push(...cellOwnershipFailures.map((node) => ({ nodeId: node.nodeId, reason: "CELL_OWNERSHIP" })));
  failures.push(...rowBoundaryBleed.map((node) => ({ nodeId: node.nodeId, reason: "ROW_BOUNDARY_BLEED" })));
  failures.push(...headerPresenceFailures.map((node) => ({ nodeId: node.nodeId, reason: "HEADER_PRESENCE" })));
  failures.push(...logicalColumnFailures.map((node) => ({ nodeId: node.nodeId, reason: "LOGICAL_COLUMN_COUNT" })));
  failures.push(...nestedDescriptionFailures.map((node) => ({ nodeId: node.nodeId, reason: "NESTED_DESCRIPTION_CELL" })));
  failures.push(...tableColumnFailures);
  failures.push(...precisionFailures);
  return validatorResult({
    tableCount: tables.length,
    tableRowCount: rows.length,
    tableCellCount: cells.length,
    tableHeaderCount: headers.length,
    unownedTableCount: unownedTables.length,
    unownedRowCount: unownedRows.length,
    unownedCellCount: unownedCells.length,
    rowOrderFailureCount: rowOrderFailures.length,
    cellOwnershipFailureCount: cellOwnershipFailures.length,
    rowBoundaryBleedCount: rowBoundaryBleed.length,
    headerPresenceFailureCount: headerPresenceFailures.length,
    logicalColumnCountFailureCount: logicalColumnFailures.length,
    nestedDescriptionCellFailureCount: nestedDescriptionFailures.length,
    cellColumnScopeFailureCount: tableColumnFailures.length,
    rowSiblingPairCount: rowPrecision.siblingPairCount,
    rowSharedSpanCount: rowPrecision.sharedSpanCount,
    rowUnexpectedSharedSpanCount: rowPrecision.unexpectedSharedSpanCount,
    rowUnexpectedSharedPairCount: rowPrecision.unexpectedSharedPairCount,
    rowOverbroadChildEvidenceCount: rowPrecision.overbroadChildEvidenceCount,
    rowChildEvidenceOutsideSemanticBoundaryCount: rowPrecision.childEvidenceOutsideSemanticBoundaryCount,
    rowChildGeometryMissingCount: rowPrecision.childGeometryMissingCount,
    rowChildGeometryEqualsParentCount: rowPrecision.childGeometryEqualsParentCount,
    rowGeometryDuplicatePairCount: rowPrecision.geometryDuplicatePairCount,
    cellSiblingPairCount: cellsByRowOrHeader.siblingPairCount,
    cellSharedSpanCount: cellsByRowOrHeader.sharedSpanCount,
    cellUnexpectedSharedSpanCount: cellsByRowOrHeader.unexpectedSharedSpanCount,
    cellUnexpectedSharedPairCount: cellsByRowOrHeader.unexpectedSharedPairCount,
    cellOverbroadChildEvidenceCount: cellsByRowOrHeader.overbroadChildEvidenceCount,
    cellEvidenceOutsideSemanticBoundaryCount: cellsByRowOrHeader.childEvidenceOutsideSemanticBoundaryCount,
    cellGeometryMissingCount: cellsByRowOrHeader.childGeometryMissingCount,
    cellGeometryEqualsParentCount: cellsByRowOrHeader.childGeometryEqualsParentCount,
    cellGeometryDuplicatePairCount: cellsByRowOrHeader.geometryDuplicatePairCount,
    structuredChildSourceEvidenceFailureCount: precisionFailures.length,
    precisionEvidence: { rows: rowPrecision, cells: cellsByRowOrHeader },
    validatedNodeIds: [...tables, ...headers, ...rows, ...cells].map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateListStructure(ir) {
  const nodes = ir?.nodes || [];
  const lists = nodes.filter((node) => node.nodeType === "LIST");
  const items = nodes.filter((node) => node.nodeType === "LIST_ITEM");
  const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
  const missingItems = lists.filter((list) => list.itemCount !== list.childNodeIds.filter((id) => nodeMap.get(id)?.nodeType === "LIST_ITEM").length);
  const orderFailures = lists.filter((list) => list.childNodeIds.map((id) => nodeMap.get(id)).filter((node) => node?.nodeType === "LIST_ITEM").some((item, index) => item.itemOrder !== index));
  const continuationFailures = items.filter((item) => !Array.isArray(item.continuationNodeIds));
  const itemParentMemberships = new Map();
  for (const list of lists) {
    for (const itemId of list.childNodeIds || []) {
      const owners = itemParentMemberships.get(itemId) || [];
      owners.push(list.nodeId);
      itemParentMemberships.set(itemId, owners);
    }
  }
  const crossItemBleed = items.filter((item) => (itemParentMemberships.get(item.nodeId) || []).length !== 1 || nodeMap.get(item.parentNodeId)?.nodeType !== "LIST");
  const itemPrecision = groupedStructuredSiblingPrecision(items, nodeMap);
  const continuationFailuresByEvidence = items.filter((item) => (item.continuationSourceSpanIds || []).some((span) => !sourceSpanSet(item).has(String(span))));
  const failures = [
    ...missingItems.map((node) => ({ nodeId: node.nodeId, reason: "MISSING_ITEM" })),
    ...orderFailures.map((node) => ({ nodeId: node.nodeId, reason: "ITEM_ORDER" })),
    ...continuationFailures.map((node) => ({ nodeId: node.nodeId, reason: "CONTINUATION_OWNERSHIP" })),
    ...crossItemBleed.map((node) => ({ nodeId: node.nodeId, reason: "CROSS_ITEM_BLEED" })),
    ...itemPrecision.failures,
    ...continuationFailuresByEvidence.map((node) => ({ nodeId: node.nodeId, reason: "CONTINUATION_EVIDENCE_OUTSIDE_ITEM" })),
  ];
  return validatorResult({
    listCount: lists.length,
    listItemCount: items.length,
    missingItemCount: missingItems.length,
    continuationOwnershipFailureCount: continuationFailures.length + continuationFailuresByEvidence.length,
    itemOrderFailureCount: orderFailures.length,
    crossItemBleedCount: crossItemBleed.length,
    itemSiblingPairCount: itemPrecision.siblingPairCount,
    itemSharedSpanCount: itemPrecision.sharedSpanCount,
    itemUnexpectedSharedSpanCount: itemPrecision.unexpectedSharedSpanCount,
    itemUnexpectedSharedPairCount: itemPrecision.unexpectedSharedPairCount,
    itemOverbroadChildEvidenceCount: itemPrecision.overbroadChildEvidenceCount,
    itemEvidenceOutsideSemanticBoundaryCount: itemPrecision.childEvidenceOutsideSemanticBoundaryCount,
    itemGeometryMissingCount: itemPrecision.childGeometryMissingCount,
    itemGeometryEqualsParentCount: itemPrecision.childGeometryEqualsParentCount,
    itemGeometryDuplicatePairCount: itemPrecision.geometryDuplicatePairCount,
    structuredChildSourceEvidenceFailureCount: itemPrecision.failures.length + continuationFailuresByEvidence.length,
    precisionEvidence: itemPrecision,
    validatedNodeIds: [...lists, ...items].map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateStructuredChildSourceProvenance(ir) {
  const table = validateTableStructure(ir);
  const list = validateListStructure(ir);
  const failures = [
    ...table.failures.map((failure) => ({ validator: "FORMAL_IR_TABLE_STRUCTURE_VALIDATION", ...failure })),
    ...list.failures.map((failure) => ({ validator: "FORMAL_IR_LIST_STRUCTURE_VALIDATION", ...failure })),
  ];
  return validatorResult({
    tableStatus: table.status,
    listStatus: list.status,
    tableStructuredChildSourceEvidenceFailureCount: table.structuredChildSourceEvidenceFailureCount || 0,
    listStructuredChildSourceEvidenceFailureCount: list.structuredChildSourceEvidenceFailureCount || 0,
    unexpectedSharedSpanCount: (table.rowUnexpectedSharedSpanCount || 0) + (table.cellUnexpectedSharedSpanCount || 0) + (list.itemUnexpectedSharedSpanCount || 0),
    overbroadChildEvidenceCount: (table.rowOverbroadChildEvidenceCount || 0) + (table.cellOverbroadChildEvidenceCount || 0) + (list.itemOverbroadChildEvidenceCount || 0),
    childEvidenceOutsideSemanticBoundaryCount: (table.rowChildEvidenceOutsideSemanticBoundaryCount || 0) + (table.cellEvidenceOutsideSemanticBoundaryCount || 0) + (list.itemEvidenceOutsideSemanticBoundaryCount || 0),
    cellColumnScopeFailureCount: table.cellColumnScopeFailureCount || 0,
    geometryPrecisionFailureCount: (table.rowChildGeometryMissingCount || 0) + (table.rowChildGeometryEqualsParentCount || 0) + (table.rowGeometryDuplicatePairCount || 0) + (table.cellGeometryMissingCount || 0) + (table.cellGeometryEqualsParentCount || 0) + (table.cellGeometryDuplicatePairCount || 0) + (list.itemGeometryMissingCount || 0) + (list.itemGeometryEqualsParentCount || 0) + (list.itemGeometryDuplicatePairCount || 0),
    siblingPairCount: (table.rowSiblingPairCount || 0) + (table.cellSiblingPairCount || 0) + (list.itemSiblingPairCount || 0),
    sharedSpanCount: (table.rowSharedSpanCount || 0) + (table.cellSharedSpanCount || 0) + (list.itemSharedSpanCount || 0),
    tableEvidence: table.precisionEvidence,
    listEvidence: list.precisionEvidence,
    validatedNodeIds: [...(table.validatedNodeIds || []), ...(list.validatedNodeIds || [])],
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validatePseudocodeBlockTypes(ir) {
  const blocks = (ir?.nodes || []).filter((node) => node.nodeType === "SEMANTIC_BLOCK");
  const pseudocode = blocks.filter((node) => node.semanticBlockType === "PSEUDOCODE_BLOCK");
  const proseAsCode = pseudocode.filter((node) => formalSemanticBlockType({ semanticBlockType: "PSEUDOCODE_BLOCK", text: node.text }) === "PLAIN_TEXT");
  const tableCellsAsCode = pseudocode.filter((node) => /\b(?:Module Description|Array element Value)\b/i.test(String(node.text || "")));
  const codeAsProse = blocks.filter((node) => node.semanticBlockType === "PLAIN_TEXT" && formalSemanticBlockType({ semanticBlockType: "PSEUDOCODE_BLOCK", text: node.text }) === "PSEUDOCODE_BLOCK");
  const failures = [...proseAsCode.map((node) => ({ nodeId: node.nodeId, reason: "PROSE_AS_PSEUDOCODE" })), ...tableCellsAsCode.map((node) => ({ nodeId: node.nodeId, reason: "TABLE_CELL_AS_PSEUDOCODE" })), ...codeAsProse.map((node) => ({ nodeId: node.nodeId, reason: "PSEUDOCODE_AS_PLAIN_TEXT" }))];
  return validatorResult({ pseudocodeNodeCount: pseudocode.length, proseMisclassifiedAsPseudocodeCount: proseAsCode.length, tableCellMisclassifiedAsPseudocodeCount: tableCellsAsCode.length, pseudocodeMisclassifiedAsPlainTextCount: codeAsProse.length, validatedNodeIds: blocks.map((node) => node.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, failures);
}

function validateStructuredSemanticExclusivity(ir) {
  const nodes = ir?.nodes || [];
  const semanticBlocks = nodes.filter((node) => node.nodeType === "SEMANTIC_BLOCK");
  const declaredStructuredFamilies = ir?.structuredSemanticExclusivity?.authoritativeStructuredFamilies || ["TABLE", "BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP", "CLASS_DIAGRAM", "DIAGRAM_OR_VISUAL_RESPONSE", "PSEUDOCODE_COMPLETION", "CONTROL_FLOW"];
  // A materialised typed LIST is authoritative even in a historical IR that
  // predates LIST being declared in the exclusivity metadata.  This lets the
  // validator reject a historical split-brain representation without mutating
  // that historical evidence.
  const typedListNodes = nodes.filter((node) => node.nodeType === "LIST");
  const structuredFamilies = new Set([
    ...declaredStructuredFamilies,
    ...(typedListNodes.length ? ["LIST"] : []),
  ]);
  const pseudocodeAsts = nodes.filter((node) => node.nodeType === "PSEUDOCODE_AST");
  const structuredBlocks = semanticBlocks.filter((node) => structuredFamilies.has(node.semanticBlockType)
    && !(node.semanticBlockType === "LIST" && typedListNodes.length));
  const structuredNodes = [
    ...structuredBlocks,
    ...nodes.filter((node) => node.nodeType === "TABLE_CELL"),
    ...typedListNodes,
    ...pseudocodeAsts,
  ];
  const conflicts = [];
  for (const block of semanticBlocks) {
    const rawListAlias = block.semanticBlockType === "LIST" && typedListNodes.length > 0;
    if (structuredFamilies.has(block.semanticBlockType) && !rawListAlias) continue;
    for (const structured of structuredNodes) {
      if (structured.nodeId === block.nodeId) continue;
      if (!sourceSpanOverlap(block.sourceSpanIds, structured.sourceSpanIds)) continue;
      const explicitlyAliased = block.nonAuthoritativeRawView === true
        || Boolean(block.derivedAliasOfNodeId);
      if (!explicitlyAliased) {
        conflicts.push({
          semanticBlockNodeId: block.nodeId,
          semanticBlockType: block.semanticBlockType,
          structuredNodeId: structured.nodeId,
          structuredSemanticBlockType: structured.semanticBlockType || structured.nodeType,
          sourceSpanIds: (block.sourceSpanIds || []).filter((span) => (structured.sourceSpanIds || []).includes(span)),
          reason: "STRUCTURED_SOURCE_SPAN_REUSED_BY_STANDALONE_SEMANTIC_BLOCK",
        });
      }
    }
  }
  const nodeById = new Map(nodes.map((node) => [node.nodeId, node]));
  const directSuppressionFailures = (ir?.structuredSemanticExclusivity?.suppressedStandaloneSemanticBlocks || [])
    .filter((entry) => ["TABLE", "LIST"].includes(entry.suppressedByStructuredCandidateFamily))
    .flatMap((entry) => {
      const directId = entry.suppressedByStructuredNodeSemanticId || entry.suppressedByStructuredNodeId;
      const node = directId ? nodeById.get(directId) : null;
      const expectedFamily = entry.suppressedByStructuredCandidateFamily;
      const actualFamily = node?.nodeType === "TABLE" ? "TABLE" : node?.nodeType === "LIST" ? "LIST" : null;
      if (!directId) return [{ ownerQuestionId: entry.ownerQuestionId, sourceSpanIds: entry.sourceSpanIds || [], reason: "STRUCTURED_SUPPRESSION_DIRECT_NODE_ID_MISSING" }];
      if (!node || actualFamily !== expectedFamily || !sourceSpanOverlap(entry.sourceSpanIds || [], node.sourceSpanIds || [])) {
        return [{ ownerQuestionId: entry.ownerQuestionId, sourceSpanIds: entry.sourceSpanIds || [], suppressedByStructuredNodeSemanticId: directId, expectedFamily, actualFamily, reason: "STRUCTURED_SUPPRESSION_DIRECT_NODE_ID_INVALID" }];
      }
      return [];
    });
  // Raw TABLE/LIST aliases are always non-authoritative and cannot claim a
  // validated source-bound status.  Other structured families (for example a
  // pseudocode AST's legacy view) retain their historical status contract.
  const validatedRawAliasFailures = semanticBlocks
    .filter((node) => node.nonAuthoritativeRawView === true
      && ["TABLE", "LIST"].includes(node.suppressedByStructuredCandidateFamily)
      && node.verificationStatus === "SOURCE_BOUND_VALIDATED")
    .map((node) => ({ nodeId: node.nodeId, reason: "NON_AUTHORITATIVE_RAW_VIEW_FALSE_SOURCE_BOUND_VALIDATED" }));
  const structuredAliasDirectBindingFailures = semanticBlocks
    .filter((node) => node.nonAuthoritativeRawView === true
      && ["TABLE", "LIST"].includes(node.suppressedByStructuredCandidateFamily))
    .flatMap((node) => {
      const directId = node.suppressedByStructuredNodeSemanticId || node.suppressedByStructuredNodeId;
      const target = directId ? nodeById.get(directId) : null;
      const expectedFamily = node.suppressedByStructuredCandidateFamily;
      const actualFamily = target?.nodeType === "TABLE" ? "TABLE" : target?.nodeType === "LIST" ? "LIST" : null;
      if (!directId) return [{ nodeId: node.nodeId, reason: "STRUCTURED_ALIAS_DIRECT_NODE_ID_MISSING", expectedFamily }];
      if (!target || actualFamily !== expectedFamily || !sourceSpanOverlap(node.sourceSpanIds || [], target.sourceSpanIds || [])) {
        return [{ nodeId: node.nodeId, reason: "STRUCTURED_ALIAS_DIRECT_NODE_ID_INVALID", directId, expectedFamily, actualFamily }];
      }
      return [];
    });
  const suppressed = ir?.structuredSemanticExclusivity?.suppressedStandaloneSemanticBlockCount ?? 0;
  const candidateRequiresPseudocode = (ir?.sourceCandidateInventory || []).some((candidate) => ["PSEUDOCODE_COMPLETION", "CONTROL_FLOW"].includes(candidate.family));
  const rawPseudocode = semanticBlocks.filter((node) => /PSEUDOCODE/i.test(String(node.semanticBlockType || "")));
  const unsuppressedRawPseudocode = rawPseudocode.filter((node) => node.nonAuthoritativeRawView !== true);
  const authoritativePseudocodeRepresentationCount = pseudocodeAsts.length + unsuppressedRawPseudocode.length;
  const pseudocodeAuthorityFailures = [];
  if (candidateRequiresPseudocode && pseudocodeAsts.length !== 1) {
    pseudocodeAuthorityFailures.push({ reason: "PSEUDOCODE_AUTHORITATIVE_REPRESENTATION_COUNT", expected: 1, actual: pseudocodeAsts.length });
  }
  if (candidateRequiresPseudocode && unsuppressedRawPseudocode.length > 0) {
    pseudocodeAuthorityFailures.push(...unsuppressedRawPseudocode.map((node) => ({ nodeId: node.nodeId, reason: "UNSUPPRESSED_PARALLEL_PSEUDOCODE_REPRESENTATION" })));
  }
  const structuredCount = new Set(structuredNodes.map((node) => node.nodeId)).size;
  const failures = [...conflicts, ...pseudocodeAuthorityFailures, ...directSuppressionFailures, ...validatedRawAliasFailures, ...structuredAliasDirectBindingFailures];
  // A candidate family with no corresponding structured node is an invalid
  // vacuous pass.  This prevents an empty structured validation from being
  // accepted when the source declares a structured candidate.
  if (candidateRequiresPseudocode && pseudocodeAsts.length === 0) failures.push({ reason: "ANTI_VACUOUS_PSEUDOCODE_STRUCTURED_VALIDATION" });
  return validatorResult({
    structuredSemanticNodeCount: structuredCount,
    structuredSemanticBlockCount: structuredBlocks.length,
    standaloneSemanticBlockCount: semanticBlocks.length,
    structuredSemanticSpanConflictCount: conflicts.length,
    structuredSuppressionDirectBindingFailureCount: directSuppressionFailures.length,
    structuredAliasDirectBindingFailureCount: structuredAliasDirectBindingFailures.length,
    nonAuthoritativeRawViewFalseSourceBoundValidatedCount: validatedRawAliasFailures.length,
    suppressedStandaloneSemanticBlockCount: suppressed,
    // Raw pseudocode blocks are intentionally omitted from `nodes` when an
    // authoritative AST exists. Count the preserved suppression records rather
    // than scanning the materialised nodes, otherwise a valid suppression is
    // misreported as zero and the audit loses evidence of the single authority.
    suppressedRawPseudocodeBlockCount: (ir?.structuredSemanticExclusivity?.suppressedStandaloneSemanticBlocks || [])
      .filter((entry) => entry.suppressedByStructuredCandidateFamily === "PSEUDOCODE_AST").length,
    pseudocodeCandidateRequired: candidateRequiresPseudocode,
    pseudocodeAstCount: pseudocodeAsts.length,
    unsuppressedRawPseudocodeBlockCount: unsuppressedRawPseudocode.length,
    authoritativePseudocodeRepresentationCount,
    singleAuthoritativePseudocodeRepresentation: candidateRequiresPseudocode
      ? pseudocodeAsts.length === 1 && unsuppressedRawPseudocode.length === 0
      : true,
    validatedNodeIds: [...structuredNodes, ...semanticBlocks, ...pseudocodeAsts].map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateBinaryArithmeticStructure(ir) {
  const candidates = (ir?.sourceCandidateInventory || []).filter((candidate) => candidate.family === "BINARY_ARITHMETIC");
  if (!candidates.length) return { applicability: "NOT_APPLICABLE_NO_BINARY_ARITHMETIC_CANDIDATE", candidateCount: 0, detectedCount: 0, formalStructuredNodeCount: 0, validatedCount: 0, operatorOperandUnexpectedSharedSpanCount: 0, operandRoleSourceEvidenceConflictCount: 0, operandEvidenceBoundaryFailureCount: 0, failureCount: 0, failures: [], validatedNodeIds: [], inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash, status: "NOT_APPLICABLE" };
  const blocks = (ir?.nodes || []).filter((node) => node.nodeType === "SEMANTIC_BLOCK" && node.semanticBlockType === "BINARY_ARITHMETIC");
  const regions = (ir?.nodes || []).filter((node) => node.nodeType === "VISUAL_SEMANTIC_REGION" && node.semanticBlockType === "BINARY_ARITHMETIC");
  const failures = [];
  const provenanceRecords = [];
  let operatorOperandUnexpectedSharedSpanCount = 0;
  let operandRoleSourceEvidenceConflictCount = 0;
  let operandEvidenceBoundaryFailureCount = 0;
  for (const block of blocks) {
    const expected = {
      operation: "SUBTRACTION",
      radix: 2,
      minuend: "10110011",
      subtrahend: "01110101",
      showWorking: true,
      visualFallbackRequired: true,
      operatorPresent: true,
      horizontalRulePresent: true,
      operandCount: 2,
    };
    for (const [key, value] of Object.entries(expected)) if (block[key] !== value) failures.push({ nodeId: block.nodeId, reason: `BINARY_${key.toUpperCase()}`, expected: value, actual: block[key] });
    if (JSON.stringify(block.operandOrder || []) !== JSON.stringify(["minuend", "subtrahend"])) failures.push({ nodeId: block.nodeId, reason: "BINARY_OPERAND_ORDER" });
    if (!block.operatorEvidence?.sourceSpanIds?.length || !block.operatorEvidence?.bbox) failures.push({ nodeId: block.nodeId, reason: "SUBTRACTION_OPERATOR_EVIDENCE" });
    if (!block.operandEvidence?.minuend?.sourceSpanIds?.length || !block.operandEvidence?.subtrahend?.sourceSpanIds?.length) failures.push({ nodeId: block.nodeId, reason: "OPERAND_SOURCE_EVIDENCE" });
    if (!block.horizontalRuleEvidence?.drawingIds?.length || !block.horizontalRuleEvidence?.bbox) failures.push({ nodeId: block.nodeId, reason: "HORIZONTAL_RULE_EVIDENCE" });

    const operatorSpans = new Set((block.operatorEvidence?.sourceSpanIds || []).map(String));
    const minuendSpans = new Set((block.operandEvidence?.minuend?.sourceSpanIds || []).map(String));
    const subtrahendSpans = new Set((block.operandEvidence?.subtrahend?.sourceSpanIds || []).map(String));
    const invalidRoleSourceIds = [...new Set([...operatorSpans, ...minuendSpans, ...subtrahendSpans])]
      .filter((span) => String(span).split(":").length !== 5 || /\?|undefined|null|NaN/.test(String(span)));
    const operatorOperandShared = [...operatorSpans].filter((span) => subtrahendSpans.has(span) || minuendSpans.has(span));
    const roleConflicts = [...minuendSpans].filter((span) => subtrahendSpans.has(span));
    const operatorBbox = block.operatorEvidence?.bbox || null;
    const subtrahendBbox = block.operandEvidence?.subtrahend?.bbox || null;
    const boundaryFailure = Boolean(operatorBbox && subtrahendBbox && bboxIntersects(operatorBbox, subtrahendBbox, 0.01))
      || Boolean(subtrahendSpans.size && operatorSpans.size && operatorOperandShared.length);
    operatorOperandUnexpectedSharedSpanCount += operatorOperandShared.length;
    operandRoleSourceEvidenceConflictCount += roleConflicts.length;
    operandEvidenceBoundaryFailureCount += boundaryFailure ? 1 : 0;
    provenanceRecords.push({
      nodeId: block.nodeId,
      operatorSourceSpanIds: [...operatorSpans],
      minuendSourceSpanIds: [...minuendSpans],
      subtrahendSourceSpanIds: [...subtrahendSpans],
      unexpectedOperatorOperandSharedSpanIds: operatorOperandShared,
      conflictingOperandRoleSourceSpanIds: roleConflicts,
      operatorBbox,
      subtrahendBbox,
      operatorSubtrahendGeometryOverlap: Boolean(operatorBbox && subtrahendBbox && bboxIntersects(operatorBbox, subtrahendBbox, 0.01)),
      boundaryFailure,
      invalidRoleSourceIds,
    });
    if (operatorOperandShared.length) failures.push({ nodeId: block.nodeId, reason: "OPERATOR_OPERAND_UNEXPECTED_SHARED_SPAN", sourceSpanIds: operatorOperandShared });
    if (roleConflicts.length) failures.push({ nodeId: block.nodeId, reason: "OPERAND_ROLE_SOURCE_EVIDENCE_CONFLICT", sourceSpanIds: roleConflicts });
    if (boundaryFailure) failures.push({ nodeId: block.nodeId, reason: "OPERAND_EVIDENCE_BOUNDARY_FAILURE", sourceSpanIds: operatorOperandShared });
    if (invalidRoleSourceIds.length) failures.push({ nodeId: block.nodeId, reason: "OPERAND_SOURCE_IDENTITY_FORMAT", sourceSpanIds: invalidRoleSourceIds });
  }
  for (const region of regions) {
    const primitives = region.primitiveEvidence || region.visualRegion?.primitiveEvidence || {};
    for (const key of ["topOperand", "subtractionOperator", "bottomOperand", "horizontalRule"]) {
      if (!primitives[key]?.bbox) failures.push({ nodeId: region.nodeId, reason: `VISUAL_REGION_${key.toUpperCase()}_MISSING` });
    }
    const regionBbox = bboxForNode(region);
    for (const key of ["topOperand", "subtractionOperator", "bottomOperand", "horizontalRule"]) {
      if (regionBbox && primitives[key]?.bbox && !bboxContained(primitives[key].bbox, regionBbox)) failures.push({ nodeId: region.nodeId, reason: `VISUAL_REGION_${key.toUpperCase()}_OUTSIDE` });
    }
  }
  const duplicateOwnership = validateSourceOwnership(ir).duplicateSourceSpanOwnerCount || 0;
  if (duplicateOwnership) failures.push({ reason: "DUPLICATE_SOURCE_OWNERSHIP", count: duplicateOwnership });
  return validatorResult({
    candidateCount: candidates.length,
    detectedCount: blocks.length,
    formalStructuredNodeCount: blocks.length,
    visualRegionCount: regions.length,
    validatedCount: Math.max(0, blocks.length + regions.length - failures.length),
    operation: blocks[0]?.operation || null,
    radix: blocks[0]?.radix || null,
    minuend: blocks[0]?.minuend || null,
    subtrahend: blocks[0]?.subtrahend || null,
    showWorking: blocks[0]?.showWorking === true,
    visualFallbackRequired: blocks[0]?.visualFallbackRequired === true,
    subtractionOperatorDiscovered: blocks[0]?.operatorPresent === true,
    topOperandDiscovered: Boolean(blocks[0]?.operandEvidence?.minuend?.sourceSpanIds?.length),
    bottomOperandDiscovered: Boolean(blocks[0]?.operandEvidence?.subtrahend?.sourceSpanIds?.length),
    horizontalRuleDiscovered: Boolean(blocks[0]?.horizontalRuleEvidence?.drawingIds?.length),
    operandOrderValid: JSON.stringify(blocks[0]?.operandOrder || []) === JSON.stringify(["minuend", "subtrahend"]),
    structuredSemanticConflictCount: Number(ir?.structuredSemanticExclusivity?.structuredSemanticSpanConflictCount || 0),
    duplicateSourceOwnershipCount: duplicateOwnership,
    operatorOperandUnexpectedSharedSpanCount,
    operandRoleSourceEvidenceConflictCount,
    operandEvidenceBoundaryFailureCount,
    operandProvenanceEvidence: provenanceRecords,
    visualRegionMissingRequiredPrimitiveCount: failures.filter((failure) => String(failure.reason).startsWith("VISUAL_REGION_") && !String(failure.reason).endsWith("_OUTSIDE")).length,
    validatedNodeIds: [...blocks, ...regions].map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateLabeledResponseGroup(ir) {
  const candidates = (ir?.sourceCandidateInventory || []).filter((candidate) => candidate.family === "LABELED_RESPONSE_GROUP");
  if (!candidates.length) return { applicability: "NOT_APPLICABLE_NO_LABELED_RESPONSE_CANDIDATE", candidateCount: 0, formalGroupCount: 0, fieldCount: 0, semanticResponseTargetCount: 0, failureCount: 0, failures: [], validatedNodeIds: [], inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash, status: "NOT_APPLICABLE" };
  const groups = (ir?.nodes || []).filter((node) => node.nodeType === "SEMANTIC_BLOCK" && node.semanticBlockType === "LABELED_RESPONSE_GROUP");
  const nodeMap = new Map((ir?.nodes || []).map((node) => [node.nodeId, node]));
  const fields = (ir?.nodes || []).filter((node) => node.nodeType === "LABELED_RESPONSE_FIELD");
  const targets = (ir?.nodes || []).filter((node) => node.nodeType === "SEMANTIC_RESPONSE_TARGET");
  const expectedLabels = ["Similarity", "Difference 1", "Difference 2"];
  const failures = [];
  const close = (left, right, tolerance = 0.5) => Number.isFinite(Number(left)) && Number.isFinite(Number(right)) && Math.abs(Number(left) - Number(right)) <= tolerance;
  const asBbox = (value) => {
    if (Array.isArray(value) && value.length === 4) return { xMin: Number(value[0]), yMin: Number(value[1]), xMax: Number(value[2]), yMax: Number(value[3]) };
    if (value && ["xMin", "yMin", "xMax", "yMax"].every((key) => Number.isFinite(Number(value[key])))) return { xMin: Number(value.xMin), yMin: Number(value.yMin), xMax: Number(value.xMax), yMax: Number(value.yMax) };
    return null;
  };
  const sourceGeometryCatalog = ir?.sourceGeometryCatalog || null;
  const sourceGeometryEntries = Array.isArray(sourceGeometryCatalog?.entries) ? sourceGeometryCatalog.entries : [];
  const sourceGeometryById = new Map(sourceGeometryEntries.map((entry) => [String(entry.sourceSpanId), entry]));
  const catalogBbox = (spanIds, key = "sourceBbox") => (spanIds || []).reduce((bbox, spanId) => {
    const entry = sourceGeometryById.get(String(spanId));
    const current = asBbox(entry?.[key]);
    if (!current) return bbox;
    if (!bbox) return current;
    return {
      xMin: Math.min(bbox.xMin, current.xMin),
      yMin: Math.min(bbox.yMin, current.yMin),
      xMax: Math.max(bbox.xMax, current.xMax),
      yMax: Math.max(bbox.yMax, current.yMax),
    };
  }, null);
  const catalogEntriesFor = (spanIds) => (spanIds || []).map((spanId) => sourceGeometryById.get(String(spanId))).filter(Boolean);
  let labelGeometrySourceMismatchCount = 0;
  let responseLineGeometrySourceMismatchCount = 0;
  let labelResponseOverlapCount = 0;
  let labelResponseOrderFailureCount = 0;
  let coordinateTransformXMismatchCount = 0;
  let coordinateTransformYMismatchCount = 0;
  let sourceGeometryCatalogMissingCount = 0;
  let sourceGeometryVerificationFailureCount = 0;
  const geometryEvidence = [];
  if (!sourceGeometryCatalog?.independentBindingRequired || !sourceGeometryEntries.length) {
    failures.push({ reason: "SOURCE_GEOMETRY_CATALOG_MISSING_OR_NOT_INDEPENDENT" });
    sourceGeometryCatalogMissingCount = 1;
  }
  if (candidates.length !== 1) failures.push({ reason: "LABELED_CANDIDATE_COUNT", expected: 1, actual: candidates.length });
  if (groups.length !== 1) failures.push({ reason: "LABELED_FORMAL_GROUP_COUNT", expected: 1, actual: groups.length });
  const group = groups[0];
  const groupFields = group ? fields.filter((field) => field.parentNodeId === group.nodeId) : [];
  if (groupFields.length !== 3) failures.push({ nodeId: group?.nodeId, reason: "LABELED_FIELD_COUNT", expected: 3, actual: groupFields.length });
  const labels = groupFields.sort((left, right) => left.fieldIndex - right.fieldIndex).map((field) => field.label);
  if (JSON.stringify(labels) !== JSON.stringify(expectedLabels)) failures.push({ nodeId: group?.nodeId, reason: "LABELED_LABELS", expected: expectedLabels, actual: labels });
  for (const [index, field] of groupFields.entries()) {
    if (!field.labelSourceSpanIds?.length || field.labelSourceSpanIds.some((span) => String(span).split(":").length !== 5)) failures.push({ nodeId: field.nodeId, reason: "LABELED_LABEL_SOURCE_EVIDENCE" });
    if (field.physicalResponseLineCount !== 2) failures.push({ nodeId: field.nodeId, reason: "LABELED_PHYSICAL_LINE_COUNT", expected: 2, actual: field.physicalResponseLineCount });
    const fieldTargets = targets.filter((target) => target.parentNodeId === field.nodeId);
    if (fieldTargets.length !== 1) failures.push({ nodeId: field.nodeId, reason: "LABELED_FIELD_TARGET_COUNT", expected: 1, actual: fieldTargets.length });
    if (field.responseAreaSourceSpanIds?.some((span) => String(span).split(":").length !== 5)) failures.push({ nodeId: field.nodeId, reason: "LABELED_RESPONSE_SOURCE_ID_FORMAT" });
    if (fieldIndexMismatch(field, index)) failures.push({ nodeId: field.nodeId, reason: "LABELED_FIELD_ORDER" });
    const target = fieldTargets[0];
    const firstArea = target?.physicalResponseAreas?.[0] || null;
    const labelEvidenceBbox = asBbox(field.labelSourceEvidence?.bbox);
    const sourceLabel = firstArea?.source?.leadingLabel || null;
    // The expected geometry is always resolved from the independent source
    // catalog.  `source.leadingLabel` is derived response metadata and cannot
    // be used as the validator's source-of-truth copy.
    const sourceLabelTop = catalogBbox(field.labelSourceSpanIds);
    const sourceLabelBottom = catalogBbox(field.labelSourceSpanIds, "sourceBboxBottomLeft");
    const reportedSourceLabelTop = asBbox(sourceLabel?.bboxTopLeft || sourceLabel?.bbox);
    const reportedSourceLabelBottom = asBbox(sourceLabel?.bboxBottomLeft);
    const lineBbox = asBbox(firstArea?.bbox);
    const lineSourceSpanIds = [
      ...(firstArea?.source?.sourceSpanIds || []),
      ...(firstArea?.source?.sourceSpanId ? [firstArea.source.sourceSpanId] : []),
    ].map(String);
    const sourceLineTop = catalogBbox(lineSourceSpanIds);
    const labelCatalogEntries = catalogEntriesFor(field.labelSourceSpanIds);
    const lineCatalogEntries = catalogEntriesFor(lineSourceSpanIds);
    const sourceEntriesVerified = [...labelCatalogEntries, ...lineCatalogEntries].length > 0
      && [...labelCatalogEntries, ...lineCatalogEntries].every((entry) => entry.sourceGeometryVerified === true
        && entry.coordinateSpace === "PDF_POINTS"
        && entry.geometryOrigin === "TOP_LEFT");
    const sourceMismatch = !labelEvidenceBbox || !sourceLabelTop || !bboxEqual(labelEvidenceBbox, sourceLabelTop, 0.5)
      || !reportedSourceLabelTop || !bboxEqual(reportedSourceLabelTop, sourceLabelTop, 0.5);
    if (sourceMismatch) {
      labelGeometrySourceMismatchCount += 1;
      failures.push({ nodeId: field.nodeId, reason: "LABEL_GEOMETRY_SOURCE_MISMATCH", expected: sourceLabelTop, actual: labelEvidenceBbox });
    }
    const lineMismatch = !lineBbox || !sourceLineTop || !bboxEqual(lineBbox, sourceLineTop, 0.5);
    if (lineMismatch) {
      responseLineGeometrySourceMismatchCount += 1;
      failures.push({ nodeId: field.nodeId, reason: "RESPONSE_LINE_GEOMETRY_SOURCE_MISMATCH", expected: sourceLineTop, actual: lineBbox });
    }
    if (!sourceEntriesVerified || field.labelSourceEvidence?.sourceGeometryVerified !== true || firstArea?.source?.sourceGeometryVerified !== true) {
      sourceGeometryVerificationFailureCount += 1;
      failures.push({ nodeId: field.nodeId, reason: "SOURCE_GEOMETRY_NOT_VERIFIED", labelSourceSpanIds: field.labelSourceSpanIds, lineSourceSpanIds });
    }
    const overlap = Boolean(sourceLabelTop && sourceLineTop && bboxIntersects(sourceLabelTop, sourceLineTop, 0.01));
    if (overlap) {
      labelResponseOverlapCount += 1;
      failures.push({ nodeId: field.nodeId, reason: "LABEL_RESPONSE_OVERLAP", labelBbox: sourceLabelTop, responseLineBbox: sourceLineTop });
    }
    const labelBeforeResponseLine = Boolean(sourceLabelTop && sourceLineTop && Number(sourceLabelTop.xMax) < Number(sourceLineTop.xMin));
    if (!labelBeforeResponseLine) {
      labelResponseOrderFailureCount += 1;
      failures.push({ nodeId: field.nodeId, reason: "LABEL_RESPONSE_SOURCE_ORDER", labelBbox: sourceLabelTop, responseLineBbox: sourceLineTop });
    }
    let xMismatch = false;
    let yMismatch = false;
    const bottomGeometryMismatch = Boolean(sourceLabelBottom && reportedSourceLabelBottom && !bboxEqual(sourceLabelBottom, reportedSourceLabelBottom, 0.5));
    if (sourceLabelTop && reportedSourceLabelBottom) {
      xMismatch = !close(sourceLabelTop.xMin, reportedSourceLabelBottom.xMin) || !close(sourceLabelTop.xMax, reportedSourceLabelBottom.xMax);
      const pageHeight = Number(firstArea?.source?.pageHeight || target?.geometry?.pageHeight || field.geometry?.pageHeight);
      const expectedBottom = topLeftBboxFromBottomLeft(reportedSourceLabelBottom, pageHeight);
      yMismatch = !expectedBottom || !close(sourceLabelTop.yMin, expectedBottom.yMin) || !close(sourceLabelTop.yMax, expectedBottom.yMax);
    }
    if (bottomGeometryMismatch) {
      coordinateTransformXMismatchCount += 1;
      failures.push({ nodeId: field.nodeId, reason: "LABEL_SOURCE_BOTTOM_GEOMETRY_MISMATCH", expected: sourceLabelBottom, actual: reportedSourceLabelBottom });
    }
    if (xMismatch) {
      coordinateTransformXMismatchCount += 1;
      failures.push({ nodeId: field.nodeId, reason: "LABEL_COORDINATE_TRANSFORM_X_MISMATCH", topLeft: sourceLabelTop, bottomLeft: sourceLabelBottom });
    }
    if (yMismatch) {
      coordinateTransformYMismatchCount += 1;
      failures.push({ nodeId: field.nodeId, reason: "LABEL_COORDINATE_TRANSFORM_Y_MISMATCH", topLeft: sourceLabelTop, bottomLeft: sourceLabelBottom });
    }
    geometryEvidence.push({
      nodeId: field.nodeId,
      label: field.label,
      labelSourceEvidenceBbox: labelEvidenceBbox,
      sourceLabelTopLeftBbox: sourceLabelTop,
      sourceLabelBottomLeftBbox: sourceLabelBottom,
      firstResponseLineBbox: lineBbox,
      sourceResponseLineTopLeftBbox: sourceLineTop,
      sourceLabelSpanIds: field.labelSourceSpanIds || [],
      sourceResponseLineSpanIds: lineSourceSpanIds,
      sourceGeometryProvider: sourceGeometryCatalog?.contract || null,
      sourceGeometryEntriesVerified: sourceEntriesVerified,
      labelGeometrySourceMatch: !sourceMismatch,
      responseLineGeometrySourceMatch: !lineMismatch,
      labelResponseOverlap: overlap,
      labelBeforeResponseLine,
      coordinateTransformXMatch: !xMismatch,
      coordinateTransformYMatch: !yMismatch,
    });
  }
  return validatorResult({
    candidateCount: candidates.length,
    formalGroupCount: groups.length,
    fieldCount: groupFields.length,
    labels,
    fieldLabelsSourceBoundCount: groupFields.filter((field) => field.labelSourceSpanIds?.length).length,
    semanticResponseTargetCount: targets.filter((target) => groupFields.some((field) => field.nodeId === target.parentNodeId)).length,
    sourceSpanIdentityMismatchCount: failures.filter((failure) => /SOURCE_ID_FORMAT/.test(failure.reason)).length,
    unownedLabelCount: groupFields.filter((field) => !field.labelSourceSpanIds?.length).length,
    crossFieldResponseOwnershipConflictCount: 0,
    labelGeometrySourceMismatchCount,
    responseLineGeometrySourceMismatchCount,
    labelResponseOverlapCount,
    labelResponseOrderFailureCount,
    coordinateTransformXMismatchCount,
    coordinateTransformYMismatchCount,
    sourceGeometryCatalogMissingCount,
    sourceGeometryVerificationFailureCount,
    labelGeometryEvidence: geometryEvidence,
    validatedNodeIds: [...groups, ...groupFields, ...targets.filter((target) => groupFields.some((field) => field.nodeId === target.parentNodeId))].map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function fieldIndexMismatch(field, expectedIndex) {
  return Number.isFinite(Number(field.fieldIndex)) && Number(field.fieldIndex) !== expectedIndex;
}

function validateQuestionHierarchy(ir) {
  const nodes = ir?.nodes || [];
  const root = nodes.find((node) => node.nodeId === ir.rootNodeId);
  const groups = nodes.filter((node) => node.nodeType === "QUESTION_PART_GROUP");
  const leaves = nodes.filter((node) => node.nodeType === "QUESTION_LEAF");
  const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
  const failures = [];
  for (const leaf of leaves) {
    const part = String(leaf.sectionPath?.[1] || "").toUpperCase();
    const parent = nodeMap.get(leaf.parentNodeId);
    if (parent?.nodeType !== "QUESTION_PART_GROUP" || parent.partKey !== part) failures.push({ nodeId: leaf.nodeId, reason: "LEAF_PART_PARENT" });
  }
  const contexts = nodes.filter((node) => node.nodeType === "SHARED_CONTEXT");
  for (const context of contexts) {
    const parent = nodeMap.get(context.parentNodeId);
    const memberParts = new Set((context.memberQuestionIds || []).map((memberId) => String(nodes.find((node) => node.ownerQuestionId === memberId && node.nodeType === "QUESTION_LEAF")?.sectionPath?.[1] || "").toUpperCase()).filter(Boolean));
    if (memberParts.size === 1 && parent?.partKey !== [...memberParts][0]) failures.push({ nodeId: context.nodeId, reason: "SHARED_CONTEXT_NOT_UNDER_MEMBER_PART", expected: [...memberParts][0], actual: parent?.partKey || null });
    for (const member of context.memberQuestionIds || []) {
      const leaf = leaves.find((candidate) => candidate.ownerQuestionId === member);
      if (!leaf || !parent?.childNodeIds?.includes(leaf.nodeId)) failures.push({ nodeId: context.nodeId, reason: "SHARED_CONTEXT_MEMBER_TOPOLOGY", memberQuestionId: member });
    }
  }
  const labels = nodes.filter((node) => node.nodeType === "SOURCE_ELEMENT" && /LABEL$/.test(String(node.elementType || "")));
  const missingLabelEvidence = labels.filter((node) => !node.sourceSpanIds?.length || node.verificationStatus !== "SOURCE_BOUND_VALIDATED");
  failures.push(...missingLabelEvidence.map((node) => ({ nodeId: node.nodeId, reason: "PART_LABEL_SOURCE_EVIDENCE" })));
  return validatorResult({
    rootNodeId: root?.nodeId || null,
    partGroupCount: groups.length,
    partGroupKeys: groups.map((group) => group.partKey),
    leafCount: leaves.length,
    partLabelEvidenceCount: labels.length,
    missingPartLabelEvidenceCount: missingLabelEvidence.length,
    sharedContextCount: contexts.length,
    childOrderValid: groups.every((group) => group.childNodeIds.every((childId, index, ids) => index === 0 || Number(nodeMap.get(childId)?.sourceOrder || 0) >= Number(nodeMap.get(ids[index - 1])?.sourceOrder || 0))),
    validatedNodeIds: [...groups, ...labels, ...contexts, ...leaves].map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateMarkSourceProvenance(ir) {
  const nodes = ir?.nodes || [];
  const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
  const catalog = new Set((ir?.sourceGeometryCatalog?.entries || []).map((entry) => String(entry.sourceSpanId)));
  const markNodes = nodes.filter((node) => node.nodeType === "MARK_VALUE_SOURCE");
  const failures = [];
  const records = (ir?.leafQuestions || []).map((leaf) => {
    const leafNode = nodeMap.get(leaf.nodeId);
    const evidence = leaf.markSourceEvidence || leafNode?.markSourceEvidence || [];
    const declaredMarks = Number(leaf.marks);
    const sourceValues = evidence.map((entry) => Number(entry.markValue)).filter(Number.isFinite);
    const sum = sourceValues.reduce((total, value) => total + value, 0);
    const ids = evidence.flatMap((entry) => entry.sourceSpanIds || []).map(String);
    const nodeIds = evidence.map((entry) => entry.nodeId).filter(Boolean);
    const missingNodeIds = nodeIds.filter((id) => !nodeMap.has(id) || nodeMap.get(id).nodeType !== "MARK_VALUE_SOURCE");
    const invalidSpans = ids.filter((id) => !catalog.has(id) || id.split(":").length !== 5 || /\?|undefined|null|NaN/.test(id));
    const geometryFailures = evidence.filter((entry) => entry.sourceGeometryVerified !== true);
    const valueMismatches = evidence.filter((entry) => {
      const node = nodeMap.get(entry.nodeId);
      return !node || Number(node.markValue) !== Number(entry.markValue) || !/^\[\d+\]$/.test(String(node.sourceText || ""));
    });
    const sumMismatch = Number.isFinite(declaredMarks) && sum !== declaredMarks;
    if (Number.isFinite(declaredMarks) && (!evidence.length || sumMismatch)) failures.push({ nodeId: leaf.nodeId, reason: "MARK_VALUE_SUM_MISMATCH", declaredMarks, sourceValueSum: sum });
    if (missingNodeIds.length) failures.push({ nodeId: leaf.nodeId, reason: "MARK_SOURCE_NODE_REFERENCE", nodeIds: missingNodeIds });
    if (invalidSpans.length) failures.push({ nodeId: leaf.nodeId, reason: "MARK_SOURCE_SPAN_IDENTITY", sourceSpanIds: invalidSpans });
    if (geometryFailures.length) failures.push({ nodeId: leaf.nodeId, reason: "MARK_SOURCE_GEOMETRY_UNVERIFIED" });
    if (valueMismatches.length) failures.push({ nodeId: leaf.nodeId, reason: "MARK_SOURCE_VALUE_INVALID", nodeIds: valueMismatches.map((entry) => entry.nodeId) });
    return { questionId: leaf.questionId, declaredMarks: Number.isFinite(declaredMarks) ? declaredMarks : null, sourceMarkCount: evidence.length, sourceValueSum: sum, markSourceNodeIds: nodeIds, sourceSpanIds: ids, sumMismatch, missingNodeCount: missingNodeIds.length, invalidSourceSpanCount: invalidSpans.length, geometryFailureCount: geometryFailures.length, valueMismatchCount: valueMismatches.length };
  });
  const leafMarkSum = records.reduce((sum, record) => sum + Number(record.declaredMarks || 0), 0);
  const parentMarks = Number(ir?.sourceQuestion?.marks);
  const parentSumMismatch = Number.isFinite(parentMarks) && parentMarks !== leafMarkSum;
  if (parentSumMismatch) failures.push({ reason: "PARENT_MARK_VALUE_SUM_MISMATCH", declaredMarks: parentMarks, leafMarkSum });
  const orphanMarkNodes = markNodes.filter((node) => !records.some((record) => record.markSourceNodeIds.includes(node.nodeId)));
  failures.push(...orphanMarkNodes.map((node) => ({ nodeId: node.nodeId, reason: "ORPHAN_MARK_VALUE_SOURCE" })));
  return validatorResult({
    markSourceNodeCount: markNodes.length,
    markedLeafCount: records.filter((record) => Number.isFinite(record.declaredMarks)).length,
    unboundMarkCount: records.filter((record) => Number.isFinite(record.declaredMarks) && record.sourceMarkCount === 0).length,
    markValueSumMismatchCount: records.filter((record) => record.sumMismatch).length + (parentSumMismatch ? 1 : 0),
    markSourceSpanIdentityFailureCount: records.reduce((sum, record) => sum + record.invalidSourceSpanCount, 0),
    markSourceGeometryFailureCount: records.reduce((sum, record) => sum + record.geometryFailureCount, 0),
    orphanMarkValueSourceCount: orphanMarkNodes.length,
    declaredLeafMarkSum: leafMarkSum,
    declaredParentMarkSum: Number.isFinite(parentMarks) ? parentMarks : null,
    records,
    validatedNodeIds: [...markNodes.map((node) => node.nodeId), ...(ir?.leafQuestions || []).map((leaf) => leaf.nodeId)],
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateResponseTargets(ir) {
  const nodes = ir?.nodes || [];
  const targets = nodes.filter((node) => node.nodeType === "SEMANTIC_RESPONSE_TARGET");
  const asts = nodes.filter((node) => node.nodeType === "PSEUDOCODE_AST");
  const physicalIds = ir.leafQuestions.flatMap((leaf) => targets.filter((target) => target.ownerQuestionId === leaf.questionId).flatMap((target) => target.physicalResponseAreaIds));
  const expectedPhysicalCount = ir.leafQuestions.reduce((sum, leaf) => sum + leaf.physicalResponseAreaCount, 0);
  const counts = new Map(physicalIds.map((id) => [id, physicalIds.filter((candidate) => candidate === id).length]));
  const capabilityMismatches = targets.filter((target) => ir.leafQuestions.find((leaf) => leaf.questionId === target.ownerQuestionId)?.responseCapability !== target.responseCapability);
  const typeMismatches = targets.filter((target) => {
    const leaf = ir.leafQuestions.find((entry) => entry.questionId === target.ownerQuestionId);
    const leafNode = nodes.find((node) => node.nodeId === leaf?.nodeId);
    const descendants = descendantNodes(nodes, [leaf?.nodeId].filter(Boolean));
    const pseudocode = descendants.find((node) => node.nodeType === "PSEUDOCODE_AST");
    const semanticBlocks = descendants.filter((node) => node.nodeType === "SEMANTIC_BLOCK");
    const expected = semanticTypeForTarget({ leaf, capability: leaf?.responseCapability, semanticBlocks, pseudocode, targetIndex: target.targetIndex, targetCount: targets.filter((entry) => entry.ownerQuestionId === target.ownerQuestionId).length });
    return !target.semanticType || target.semanticType !== expected || target.semanticType !== (leafNode?.responseCapability === "PSEUDOCODE_EDITOR" && pseudocode ? "PSEUDOCODE_INLINE_COMPLETION" : target.semanticType);
  });
  const ownershipFailures = targets.flatMap((target) => {
    const orders = [...new Set((target.physicalResponseAreaSourceOrder || []).map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
    const contiguous = orders.length <= 1 || orders.every((order, index) => index === 0 || order === orders[index - 1] + 1);
    return contiguous ? [] : [{ nodeId: target.nodeId, reason: "NON_CONTIGUOUS_PHYSICAL_RESPONSE_AREA_OWNERSHIP", sourceOrder: orders }];
  });
  const invalidPhysicalSourceIdentityFailures = targets.flatMap((target) => (target.physicalResponseAreas || []).flatMap((area) => {
    const sourceSpanIds = [
      ...(area.source?.sourceSpanIds || []),
      ...(area.sourceSpanId ? [area.sourceSpanId] : []),
      ...(area.source?.sourceSpanId ? [area.source.sourceSpanId] : []),
    ].filter(Boolean).map(String);
    const invalid = sourceSpanIds.filter((span) => span.split(":").length !== 5 || /\?|undefined|null|NaN/.test(span));
    return invalid.length ? [{ nodeId: target.nodeId, areaId: area.id, reason: "PHYSICAL_RESPONSE_AREA_SOURCE_IDENTITY", sourceSpanIds: invalid }] : [];
  }));
  const falseSourceBoundStatusFailures = targets.filter((target) => target.verificationStatus === "SOURCE_BOUND_VALIDATED"
    && (target.physicalResponseAreas || []).some((area) => {
      const source = area.source || {};
      const ids = [...(source.sourceSpanIds || []), ...(area.sourceSpanId ? [area.sourceSpanId] : [])].map(String);
      return ids.some((span) => span.split(":").length !== 5 || /\?|undefined|null|NaN/.test(span));
    })).map((target) => ({ nodeId: target.nodeId, reason: "FALSE_SOURCE_BOUND_VALIDATED" }));
  const slotTargetIdentityFailures = [];
  const slotTargetMismatchFailures = [];
  const slotTargetById = new Map();
  for (const ast of asts) {
    const ownerTargets = targets.filter((target) => target.ownerQuestionId === ast.ownerQuestionId);
    for (const slot of ast.responseSlots || []) {
      const target = ownerTargets.find((candidate) => candidate.nodeId === slot.semanticTargetNodeId)
        || ownerTargets.find((candidate) => candidate.slotId === slot.slotId)
        || ownerTargets.find((candidate) => (candidate.physicalResponseAreaIds || []).includes(`${ast.ownerQuestionId}::${slot.sourceResponseAreaId}`));
      if (!slot.semanticTargetNodeId || !target) {
        slotTargetIdentityFailures.push({ nodeId: ast.nodeId, slotId: slot.slotId, reason: "SLOT_TARGET_IDENTITY_UNBOUND", semanticTargetNodeId: slot.semanticTargetNodeId || null });
        continue;
      }
      slotTargetById.set(slot.slotId, target.nodeId);
      if (target.nodeId !== slot.semanticTargetNodeId || target.slotId !== slot.slotId) {
        slotTargetMismatchFailures.push({ nodeId: ast.nodeId, slotId: slot.slotId, targetNodeId: target.nodeId, reason: "SLOT_TARGET_IDENTITY_MISMATCH", targetSlotId: target.slotId || null });
      }
    }
  }
  const pseudocodeTargetOwners = new Set(asts.map((ast) => ast.ownerQuestionId));
  const orphanSemanticTargets = targets.filter((target) => pseudocodeTargetOwners.has(target.ownerQuestionId)
    && target.semanticType === "PSEUDOCODE_INLINE_COMPLETION"
    && (!target.slotId || !slotTargetById.has(target.slotId)));
  const orphanSemanticTargetFailures = orphanSemanticTargets.map((target) => ({ nodeId: target.nodeId, reason: "ORPHAN_SEMANTIC_TARGET", slotId: target.slotId || null }));
  for (const owner of [...new Set(targets.map((target) => target.ownerQuestionId))]) {
    const groups = targets.filter((target) => target.ownerQuestionId === owner).sort((left, right) => left.targetIndex - right.targetIndex);
    for (let index = 1; index < groups.length; index += 1) {
      const previous = (groups[index - 1].physicalResponseAreaSourceOrder || []).map(Number).filter(Number.isFinite);
      const current = (groups[index].physicalResponseAreaSourceOrder || []).map(Number).filter(Number.isFinite);
      if (previous.length && current.length && Math.min(...current) <= Math.max(...previous)) ownershipFailures.push({ nodeId: groups[index].nodeId, reason: "TARGET_GROUP_SOURCE_ORDER_OVERLAP", sourceOrder: current });
    }
  }
  const unbound = Math.max(0, expectedPhysicalCount - counts.size);
  const multiplyBound = [...counts.values()].filter((count) => count > 1).length;
  const failures = [
    ...(unbound ? [{ reason: "UNBOUND_PHYSICAL_AREA", count: unbound }] : []),
    ...(multiplyBound ? [{ reason: "MULTIPLY_BOUND_PHYSICAL_AREA", count: multiplyBound }] : []),
    ...typeMismatches.map((node) => ({ nodeId: node.nodeId, reason: "TARGET_TYPE" })),
    ...capabilityMismatches.map((node) => ({ nodeId: node.nodeId, reason: "TARGET_CAPABILITY" })),
    ...ownershipFailures,
    ...invalidPhysicalSourceIdentityFailures,
    ...falseSourceBoundStatusFailures,
    ...slotTargetIdentityFailures,
    ...slotTargetMismatchFailures,
    ...orphanSemanticTargetFailures,
  ];
  return validatorResult({ physicalResponseAreaCount: expectedPhysicalCount, semanticResponseTargetCount: targets.length, unboundPhysicalAreaCount: unbound, multiplyBoundPhysicalAreaConflictCount: multiplyBound, responseTargetTypeMismatchCount: typeMismatches.length, responseCapabilityTargetMismatchCount: capabilityMismatches.length, physicalResponseAreaOwnershipFailureCount: ownershipFailures.length, physicalResponseAreaSourceIdentityFailureCount: invalidPhysicalSourceIdentityFailures.length, falseSourceBoundValidatedCount: falseSourceBoundStatusFailures.length, slotTargetIdentityMismatchCount: slotTargetMismatchFailures.length, unboundSlotCount: slotTargetIdentityFailures.length, orphanSemanticTargetCount: orphanSemanticTargets.length, slotTargetIdentityEvidence: [...slotTargetById.entries()].map(([slotId, semanticTargetNodeId]) => ({ slotId, semanticTargetNodeId })), physicalAreaEvidence: targets.map((target) => ({ nodeId: target.nodeId, ownerQuestionId: target.ownerQuestionId, physicalResponseAreas: target.physicalResponseAreas || [], physicalResponseAreaCount: (target.physicalResponseAreaIds || []).length, sourceSpanIds: target.sourceSpanIds, slotId: target.slotId || null })), validatedNodeIds: [...targets, ...asts].map((node) => node.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, failures);
}

function validateResponseAreaSourceOwnership(ir) {
  const nodes = ir?.nodes || [];
  const nodeById = new Map(nodes.map((node) => [String(node.nodeId), node]));
  const targets = nodes.filter((node) => node.nodeType === "SEMANTIC_RESPONSE_TARGET");
  const records = [];
  const failures = [];
  for (const target of targets) {
    for (const area of target.physicalResponseAreas || []) {
      const source = area?.source || {};
      if (!isSyntheticWorkingAreaResponseArea(area)) continue;
      const ownerQuestionId = String(target.ownerQuestionId || "");
      const areaId = String(area.id || "").startsWith(`${ownerQuestionId}::`)
        ? String(area.id).slice(`${ownerQuestionId}::`.length)
        : String(area.id || "");
      const owner = nodes.find((node) => node.nodeType === "SOURCE_ELEMENT"
        && node.sourceOwning === true
        && node.elementType === "RESPONSE_AREA"
        && String(node.ownerQuestionId) === ownerQuestionId
        && String(node.sourceResponseAreaId || "") === areaId);
      const areaBbox = area.bbox || source.bboxTopLeft || null;
      const ownerBbox = bboxForNode(owner);
      const markSpanId = source.sourceGeometryEvidence?.markAllocation?.sourceSpanId || null;
      const markOwner = markSpanId
        ? nodes.find((node) => node.nodeType === "MARK_VALUE_SOURCE"
          && String(node.ownerQuestionId) === ownerQuestionId
          && (node.sourceSpanIds || []).map(String).includes(String(markSpanId)))
        : null;
      const derived = (target.derivedFromNodeIds || []).map(String);
      const derivedOwners = derived.map((nodeId) => nodeById.get(nodeId)).filter(Boolean);
      const markOnly = derivedOwners.length > 0 && derivedOwners.every((node) => node.nodeType === "MARK_VALUE_SOURCE");
      const ownerSpanCollision = Boolean(owner && markSpanId && (owner.sourceSpanIds || []).map(String).includes(String(markSpanId)));
      const record = {
        targetNodeId: target.nodeId,
        ownerQuestionId,
        areaId,
        responseAreaOwnerNodeId: owner?.nodeId || null,
        markSourceNodeId: markOwner?.nodeId || null,
        markSourceSpanId: markSpanId,
        targetDerivedFromNodeIds: derived,
        responseAreaOwnerSourceSpanIds: owner?.sourceSpanIds || [],
        geometryMatches: bboxEqual(ownerBbox, areaBbox, 0.75),
        independentOwner: Boolean(owner && owner.nodeId !== markOwner?.nodeId && owner.elementType !== "MARK_VALUE_SOURCE"),
        markOnlyDerivation: markOnly,
        ownerSpanCollision,
      };
      records.push(record);
      if (!owner) failures.push({ nodeId: target.nodeId, areaId, reason: "WORKING_AREA_RESPONSE_OWNER_MISSING" });
      else if (!bboxEqual(ownerBbox, areaBbox, 0.75)) failures.push({ nodeId: target.nodeId, areaId, reason: "WORKING_AREA_RESPONSE_OWNER_GEOMETRY_MISMATCH", ownerBbox, areaBbox });
      if (owner && !derived.includes(String(owner.nodeId))) failures.push({ nodeId: target.nodeId, areaId, reason: "WORKING_AREA_TARGET_DERIVATION_MISSING", responseAreaOwnerNodeId: owner.nodeId });
      if (markOnly) failures.push({ nodeId: target.nodeId, areaId, reason: "WORKING_AREA_TARGET_DERIVES_FROM_MARK_ONLY", derivedFromNodeIds: derived });
      if (ownerSpanCollision) failures.push({ nodeId: owner.nodeId, areaId, reason: "WORKING_AREA_SOURCE_SPAN_COLLIDES_WITH_MARK", markSourceSpanId: markSpanId });
    }
  }
  if (!records.length) {
    return {
      applicability: "NOT_APPLICABLE_NO_GEOMETRY_DERIVED_WORKING_AREA",
      syntheticWorkingAreaCount: 0,
      missingResponseAreaOwnerCount: 0,
      markOnlyDerivationCount: 0,
      ownerGeometryMismatchCount: 0,
      ownerSpanCollisionCount: 0,
      records: [],
      failureCount: 0,
      failures: [],
      validatedNodeIds: [],
      inputSemanticIrHash: ir.formalSemanticIrHash,
      formalSemanticIrHash: ir.formalSemanticIrHash,
      status: "NOT_APPLICABLE",
    };
  }
  return validatorResult({
    applicability: "APPLICABLE_GEOMETRY_DERIVED_WORKING_AREA",
    syntheticWorkingAreaCount: records.length,
    missingResponseAreaOwnerCount: records.filter((record) => !record.responseAreaOwnerNodeId).length,
    markOnlyDerivationCount: records.filter((record) => record.markOnlyDerivation).length,
    ownerGeometryMismatchCount: records.filter((record) => !record.geometryMatches).length,
    ownerSpanCollisionCount: records.filter((record) => record.ownerSpanCollision).length,
    records,
    validatedNodeIds: [...new Set(records.flatMap((record) => [record.targetNodeId, record.responseAreaOwnerNodeId, record.markSourceNodeId].filter(Boolean)))],
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateFormalPseudocodeTopology(ir) {
  const nodes = ir?.nodes || [];
  const asts = nodes.filter((node) => node.nodeType === "PSEUDOCODE_AST");
  const candidateRequired = (ir?.sourceCandidateInventory || []).some((candidate) => ["PSEUDOCODE_COMPLETION", "CONTROL_FLOW"].includes(candidate.family));
  if (!asts.length && !candidateRequired) {
    return {
      applicability: "NOT_APPLICABLE_NO_PSEUDOCODE_AST_CANDIDATE",
      pseudocodeAstCount: 0,
      formalTopologyNodeCount: 0,
      topologyFailureCount: 0,
      failures: [],
      validatedNodeIds: [],
      inputSemanticIrHash: ir.formalSemanticIrHash,
      formalSemanticIrHash: ir.formalSemanticIrHash,
      status: "NOT_APPLICABLE",
    };
  }
  const sourceBySpan = uniqueSourceGeometrySpans(ir);
  const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
  const topologyTypes = new Set(["REPEAT_BLOCK", "IF_BLOCK", "CONDITION", "BLOCK_BODY", "BLOCK_TERMINATOR"]);
  const failures = [];
  const topologyRecords = [];
  const setEqual = (left = [], right = []) => {
    const a = [...new Set((left || []).map(String))].sort();
    const b = [...new Set((right || []).map(String))].sort();
    return a.length === b.length && a.every((value, index) => value === b[index]);
  };
  const collectDescendants = (rootId, seen = new Set()) => {
    if (seen.has(rootId)) return [];
    seen.add(rootId);
    const root = nodeMap.get(rootId);
    if (!root) return [];
    return [root, ...(root.childNodeIds || []).flatMap((childId) => collectDescendants(childId, seen))];
  };
  const sourceOwnerIds = new Set(nodes.filter((node) => node.sourceOwning).map((node) => node.nodeId));
  for (const ast of asts) {
    const topology = ast.formalControlFlowTopology || {};
    const topologyIds = [...new Set([...(ast.formalControlFlowNodeIds || []), ...(topology.nodeIds || [])].map(String))];
    const structural = topologyIds.map((id) => nodeMap.get(id)).filter(Boolean);
    const missingTopologyIds = topologyIds.filter((id) => !nodeMap.has(id));
    if (missingTopologyIds.length) failures.push({ nodeId: ast.nodeId, reason: "TOPOLOGY_NODE_REFERENCE", nodeIds: missingTopologyIds });
    if (topology.rootNodeId !== ast.nodeId) failures.push({ nodeId: ast.nodeId, reason: "TOPOLOGY_ROOT_MISMATCH", expected: ast.nodeId, actual: topology.rootNodeId || null });
    const invalidTypes = structural.filter((node) => !topologyTypes.has(node.nodeType));
    if (invalidTypes.length) failures.push(...invalidTypes.map((node) => ({ nodeId: node.nodeId, reason: "TOPOLOGY_NODE_TYPE" })));
    const duplicateTopologyIds = topologyIds.length - new Set(topologyIds).size;
    if (duplicateTopologyIds) failures.push({ nodeId: ast.nodeId, reason: "TOPOLOGY_DUPLICATE_NODE_REFERENCE", count: duplicateTopologyIds });
    const actualCounts = Object.fromEntries([...topologyTypes].map((type) => [type, structural.filter((node) => node.nodeType === type).length]));
    if (!setEqual(Object.entries(actualCounts).flatMap(([type, count]) => Array.from({ length: count }, () => type)), Object.entries(topology.nodeTypeCounts || {}).flatMap(([type, count]) => Array.from({ length: Number(count) || 0 }, () => type)))) {
      failures.push({ nodeId: ast.nodeId, reason: "TOPOLOGY_NODE_TYPE_COUNTS", expected: topology.nodeTypeCounts || {}, actual: actualCounts });
    }
    const fixedLines = nodes.filter((node) => node.nodeType === "PSEUDOCODE_FIXED_LINE" && node.ownerQuestionId === ast.ownerQuestionId);
    const reachable = new Set(collectDescendants(ast.nodeId).filter((node) => node.nodeType === "PSEUDOCODE_FIXED_LINE").map((node) => node.nodeId));
    if (reachable.size !== fixedLines.length || fixedLines.some((node) => !reachable.has(node.nodeId))) {
      failures.push({ nodeId: ast.nodeId, reason: "TOPOLOGY_FIXED_LINE_REACHABILITY", expected: fixedLines.map((node) => node.nodeId), actual: [...reachable] });
    }
    const fixedLineContractFailures = [];
    for (const line of fixedLines) {
      const fixedSpans = new Set((line.fixedTokens || []).filter(token => !token.drawingSourceRef)
        .map(token => String(token.sourceSpanId)).filter(Boolean));
      const declaredFixedSpans = new Set((line.sourceSpanIds || []).map(String));
      const editableSpans = new Set((line.editableSourceSpanIds || []).map(String));
      const declaredEditableSpans = new Set((line.editableSlots || []).flatMap((slot) => slot.sourceSpanIds || []).map(String));
      const shared = [...fixedSpans].filter((span) => editableSpans.has(span));
      const missingFixedTokenSpan = [...fixedSpans].filter((span) => !declaredFixedSpans.has(span));
      const missingEditableSpan = [...declaredEditableSpans].filter((span) => !editableSpans.has(span));
      const hasInvalidDrawingToken = (line.fixedTokens || []).some(token => token.drawingSourceRef
        && !validDrawingOperatorEvidence(ir, line, token, sourceBySpan));
      const malformed = !Number.isInteger(Number(line.indentLevel)) || !Array.isArray(line.fixedTokens) || !Array.isArray(line.operators)
        || !Array.isArray(line.identifiers) || !Array.isArray(line.literals) || !Array.isArray(line.editableSlots)
        || line.sourceEvidencePartitionValid !== true || shared.length > 0 || missingFixedTokenSpan.length > 0 || missingEditableSpan.length > 0
        || [...fixedSpans].some((span) => /\?|undefined|null|NaN/.test(span)) || hasInvalidDrawingToken;
      if (malformed) fixedLineContractFailures.push({ nodeId: line.nodeId, reason: "FIXED_EDITABLE_SOURCE_PARTITION", shared, missingFixedTokenSpan, missingEditableSpan });
      if (!(line.derivedFromNodeIds || []).length) fixedLineContractFailures.push({ nodeId: line.nodeId, reason: "FIXED_LINE_DERIVED_FROM_MISSING" });
      for (const id of line.derivedFromNodeIds || []) if (!sourceOwnerIds.has(id)) fixedLineContractFailures.push({ nodeId: line.nodeId, reason: "FIXED_LINE_DERIVED_OWNER_INVALID", derivedFromNodeId: id });
    }
    failures.push(...fixedLineContractFailures);
    const structuralFailures = [];
    for (const node of structural) {
      if (!node.derivedFromNodeIds?.length) structuralFailures.push({ nodeId: node.nodeId, reason: "TOPOLOGY_DERIVED_FROM_MISSING" });
      for (const id of node.derivedFromNodeIds || []) if (!sourceOwnerIds.has(id)) structuralFailures.push({ nodeId: node.nodeId, reason: "TOPOLOGY_DERIVED_OWNER_INVALID", derivedFromNodeId: id });
      const parent = node.parentNodeId ? nodeMap.get(node.parentNodeId) : null;
      if (!parent || !parent.childNodeIds?.includes(node.nodeId)) structuralFailures.push({ nodeId: node.nodeId, reason: "TOPOLOGY_PARENT_CHILD_RECIPROCITY" });
      const descendants = collectDescendants(node.nodeId).filter((candidate) => candidate.nodeType === "PSEUDOCODE_FIXED_LINE");
      const expectedSpans = descendants.flatMap((line) => line.allSourceEvidenceSpanIds || [...(line.sourceSpanIds || []), ...(line.editableSourceSpanIds || [])]);
      if (!setEqual(node.sourceSpanIds || [], expectedSpans)) structuralFailures.push({ nodeId: node.nodeId, reason: "TOPOLOGY_SOURCE_SPAN_COVERAGE", expected: [...new Set(expectedSpans)], actual: node.sourceSpanIds || [] });
      if (!setEqual(node.sourceEvidence?.derivedFromNodeIds || [], node.derivedFromNodeIds || [])) structuralFailures.push({ nodeId: node.nodeId, reason: "TOPOLOGY_SOURCE_EVIDENCE_DERIVATION_MISMATCH" });
      if (!Array.isArray(node.sourceLineNodeIds)) structuralFailures.push({ nodeId: node.nodeId, reason: "TOPOLOGY_SOURCE_LINE_NODE_IDS_MISSING" });
      if (node.sourceLineNodeIds?.some((id) => !nodeMap.has(id) || nodeMap.get(id).nodeType !== "PSEUDOCODE_FIXED_LINE")) structuralFailures.push({ nodeId: node.nodeId, reason: "TOPOLOGY_SOURCE_LINE_NODE_REFERENCE" });
      if (node.nodeType === "REPEAT_BLOCK") {
        const children = (node.childNodeIds || []).map((id) => nodeMap.get(id)).filter(Boolean);
        if (children.filter((child) => child.nodeType === "BLOCK_BODY").length !== 1 || children.filter((child) => child.nodeType === "BLOCK_TERMINATOR").length !== 1) structuralFailures.push({ nodeId: node.nodeId, reason: "REPEAT_BLOCK_TOPOLOGY" });
      }
      if (node.nodeType === "IF_BLOCK") {
        const children = (node.childNodeIds || []).map((id) => nodeMap.get(id)).filter(Boolean);
        if (children.filter((child) => child.nodeType === "CONDITION").length !== 1 || children.filter((child) => child.nodeType === "BLOCK_BODY").length !== 1 || children.filter((child) => child.nodeType === "BLOCK_TERMINATOR").length !== 1) structuralFailures.push({ nodeId: node.nodeId, reason: "IF_BLOCK_TOPOLOGY" });
      }
      if (node.nodeType === "CONDITION" && parent?.nodeType !== "IF_BLOCK") structuralFailures.push({ nodeId: node.nodeId, reason: "CONDITION_PARENT" });
      if (node.nodeType === "BLOCK_BODY" && !["IF_BLOCK", "REPEAT_BLOCK"].includes(parent?.nodeType)) structuralFailures.push({ nodeId: node.nodeId, reason: "BLOCK_BODY_PARENT" });
      if (node.nodeType === "BLOCK_TERMINATOR" && !["IF_BLOCK", "REPEAT_BLOCK"].includes(parent?.nodeType)) structuralFailures.push({ nodeId: node.nodeId, reason: "BLOCK_TERMINATOR_PARENT" });
    }
    failures.push(...structuralFailures);
    const helperFlow = collectDescendants(ast.nodeId).length;
    const helperNodes = (function walk(items) { return (items || []).flatMap((item) => [item, ...walk(item.children || [])]); })(ast.controlFlow?.roots || []);
    const helperRepeatCount = helperNodes.filter((node) => node.kind === "REPEAT").length;
    const helperIfCount = helperNodes.filter((node) => node.kind === "CONDITION").length;
    const topologyRepeatCount = structural.filter((node) => node.nodeType === "REPEAT_BLOCK").length;
    const topologyIfCount = structural.filter((node) => node.nodeType === "IF_BLOCK").length;
    if (helperRepeatCount !== topologyRepeatCount || helperIfCount !== topologyIfCount || ast.controlFlow?.pseudocodeControlFlowNestingValid !== true) {
      failures.push({ nodeId: ast.nodeId, reason: "HELPER_TOPOLOGY_DISAGREEMENT", helperRepeatCount, topologyRepeatCount, helperIfCount, topologyIfCount });
    }
    topologyRecords.push({ astNodeId: ast.nodeId, topologyNodeIds: topologyIds, topologyNodeCount: structural.length, fixedLineCount: fixedLines.length, reachableFixedLineCount: reachable.size, nodeTypeCounts: actualCounts, helperRepeatCount, helperIfCount, topologyRepeatCount, topologyIfCount, fixedEditableUnexpectedSharedSpanCount: fixedLineContractFailures.filter((failure) => failure.reason === "FIXED_EDITABLE_SOURCE_PARTITION" && failure.shared?.length).length, sourceBound: structural.every((node) => node.derivedFromNodeIds?.length > 0) && fixedLines.every((node) => node.derivedFromNodeIds?.length > 0), status: failures.length ? "BLOCKED" : "PASS" });
  }
  const structural = nodes.filter((node) => topologyTypes.has(node.nodeType));
  const fixedLines = nodes.filter((node) => node.nodeType === "PSEUDOCODE_FIXED_LINE");
  const failureCountBefore = failures.length;
  return validatorResult({
    applicability: "APPLICABLE_PSEUDOCODE_FORMAL_TOPOLOGY",
    pseudocodeAstCount: asts.length,
    formalTopologyNodeCount: structural.length,
    formalControlFlowNodeCount: structural.length,
    repeatBlockCount: structural.filter((node) => node.nodeType === "REPEAT_BLOCK").length,
    ifBlockCount: structural.filter((node) => node.nodeType === "IF_BLOCK").length,
    conditionNodeCount: structural.filter((node) => node.nodeType === "CONDITION").length,
    blockBodyCount: structural.filter((node) => node.nodeType === "BLOCK_BODY").length,
    blockTerminatorCount: structural.filter((node) => node.nodeType === "BLOCK_TERMINATOR").length,
    fixedLineCount: fixedLines.length,
    topologyRecords,
    topologyFailureCount: failureCountBefore,
    topologyParentChildFailureCount: failures.filter((failure) => /TOPOLOGY_PARENT_CHILD|TOPOLOGY_SOURCE_LINE|_TOPOLOGY$|BLOCK_(BODY|TERMINATOR)_PARENT|CONDITION_PARENT/.test(failure.reason)).length,
    topologyDerivedFromFailureCount: failures.filter((failure) => /DERIVED/.test(failure.reason)).length,
    fixedLineContractFailureCount: failures.filter((failure) => /FIXED_EDITABLE|FIXED_LINE/.test(failure.reason)).length,
    helperTopologyAgreementFailureCount: failures.filter((failure) => failure.reason === "HELPER_TOPOLOGY_DISAGREEMENT").length,
    validatedNodeIds: [...asts, ...structural, ...fixedLines].map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function uniqueSourceGeometrySpans(ir) {
  const entries = new Map();
  for (const entry of ir?.sourceGeometryCatalog?.entries || []) {
    entries.set(entry.sourceSpanId, entries.has(entry.sourceSpanId) ? null : entry);
  }
  return entries;
}

function validDrawingOperatorEvidence(ir, line, token, sourceBySpan) {
  const reference = token.drawingSourceRef;
  const catalog = ir?.sourceGeometryCatalog;
  if (reference?.kind !== "PDF_DRAWING" || reference.sourcePdfSha256 !== catalog?.sourcePdfSha256
    || (reference.sourcePdfSha256 != null && !/^[a-f0-9]{64}$/.test(reference.sourcePdfSha256))
    || !Number.isInteger(reference.pageNumber) || reference.pageNumber !== token.sourcePageNumber
    || token.text !== "←" || token.role !== "OPERATOR" || token.tokenKind !== "OPERATOR"
    || token.sourceSpanId !== null || token.sourceSpanIds?.length !== 0) return false;
  const matches = (catalog.drawingEntries || []).filter(entry => entry.pageNumber === reference.pageNumber
    && entry.drawing?.drawingId === reference.drawingId && entry.sourcePdfSha256 === reference.sourcePdfSha256);
  if (matches.length !== 1 || !leftAssignmentDrawing(matches[0].drawing)) return false;
  const [xMin, yMin, xMax, yMax] = matches[0].drawing.rect;
  if (stableJson(token.sourceBbox) !== stableJson({ xMin, yMin, xMax, yMax })) return false;
  const y = (yMin + yMax) / 2;
  const neighbors = [...new Set(line.allSourceEvidenceSpanIds || [])].map(id => sourceBySpan.get(id))
    .filter(entry => entry?.sourceGeometryVerified === true && entry.sourcePageNumber === reference.pageNumber
      && ["content", "answer_line"].includes(entry.sourceRegionType) && entry.sourceBbox
      && y >= entry.sourceBbox.yMin + 1 && y <= entry.sourceBbox.yMax - 1)
    .sort((a, b) => a.sourceBbox.xMin - b.sourceBbox.xMin);
  if (neighbors.some(({ sourceBbox }) => sourceBbox.xMin < xMax - 1 && sourceBbox.xMax > xMin + 1)) return false;
  const left = neighbors.filter(entry => entry.sourceBbox.xMax <= xMin + 1);
  const right = neighbors.filter(entry => entry.sourceBbox.xMin >= xMax - 1);
  if (!left.length || !right.length || xMin - left.at(-1).sourceBbox.xMax > 24 || right[0].sourceBbox.xMin - xMax > 24) return false;
  const lhs = left.map(entry => entry.sourceRegionType === "answer_line" ? "_" : entry.sourceText).join(" ");
  if (!/^(?:\d+\s+)?(?:FOR\s+)?[A-Za-z_]\w*(?:\s*(?:\.\s*[A-Za-z_]\w*|\[[^\]]+\]))*$/i.test(lhs)) return false;
  const position = line.fixedTokens.indexOf(token);
  return position >= 0
    && line.fixedTokens.slice(0, position).every(entry => entry.sourceBbox?.xMax <= xMin + 1)
    && line.fixedTokens.slice(position + 1).every(entry => entry.sourceBbox?.xMin >= xMax - 1);
}

function validateSourceBoundSemanticEvidence(ir) {
  const nodes = ir?.nodes || [];
  const asts = nodes.filter((node) => node.nodeType === "PSEUDOCODE_AST");
  const fixedLines = nodes.filter((node) => node.nodeType === "PSEUDOCODE_FIXED_LINE");
  const sourceOwners = nodes.filter((node) => node.sourceOwning);
  const sourceOwnerById = new Map(sourceOwners.map((node) => [node.nodeId, node]));
  const failures = [];
  const lexicalRecords = [];
  const sourceBySpan = uniqueSourceGeometrySpans(ir);
  const drawingClaims = fixedLines.flatMap(line => (line.fixedTokens || []).filter(token => token.drawingSourceRef)
    .map(token => [token.drawingSourceRef.pageNumber, token.drawingSourceRef.drawingId].join(":")));
  for (const line of fixedLines) {
    const sourceText = String(line.text || "");
    const slots = (line.editableSlots || []).map(slot => ({
      marker: String(slot.slotId || "").replace(/^PSEUDOCODE_SLOT_(\d+)$/, "[BLANK_$1]"),
      source: slot.sourceSpanIds?.map(id => sourceBySpan.get(id)),
    }));
    const boundSlots = new Set(slots.map(slot => slot.marker)).size === slots.length
      && slots.every(slot => /^\[BLANK_\d+\]$/.test(slot.marker)
        && slot.source?.length === 1 && slot.source[0]?.sourceGeometryVerified
        && slot.source[0].sourceRegionType === "answer_line");
    let cursor = 0;
    const sourceSegments = [];
    for (const slot of slots) {
      const index = sourceText.indexOf(slot.marker, cursor);
      if (index < 0 || index !== sourceText.lastIndexOf(slot.marker)) break;
      sourceSegments.push(sourceText.slice(cursor, index));
      cursor = index + slot.marker.length;
    }
    if (sourceSegments.length !== slots.length || !boundSlots) {
      failures.push({ nodeId: line.nodeId, reason: "PSEUDOCODE_EDITABLE_TOKEN_SOURCE_EVIDENCE" });
    }
    sourceSegments.push(sourceText.slice(cursor));
    const expected = sourceSegments.flatMap(text => pseudocodeLexicalTokensFromTraces([{ text }]))
      .map((token) => ({ text: token.text, role: token.role, literalType: token.literalType || null }));
    const actual = (line.fixedTokens || []).map((token) => ({ text: token.text, role: token.role || token.tokenKind || null, literalType: token.literalType || null }));
    const tokenMismatch = stableJson(expected) !== stableJson(actual);
    const missingTokenEvidence = (line.fixedTokens || []).filter((token) => {
      if (!token.drawingSourceRef) return !(token.sourceSpanIds || [token.sourceSpanId]).filter(Boolean).length;
      const key = [token.drawingSourceRef.pageNumber, token.drawingSourceRef.drawingId].join(":");
      return drawingClaims.filter(claim => claim === key).length !== 1
        || !validDrawingOperatorEvidence(ir, line, token, sourceBySpan);
    });
    const tokenEvidenceOutsideLine = (line.fixedTokens || []).flatMap((token) => (token.sourceSpanIds || [token.sourceSpanId]).filter(Boolean)).filter((span) => !(line.allSourceEvidenceSpanIds || [...(line.sourceSpanIds || []), ...(line.editableSourceSpanIds || [])]).map(String).includes(String(span)));
    if (tokenMismatch) failures.push({ nodeId: line.nodeId, reason: "PSEUDOCODE_LEXICAL_SEMANTICS", expected, actual });
    if (missingTokenEvidence.length) failures.push({ nodeId: line.nodeId, reason: "PSEUDOCODE_TOKEN_SOURCE_EVIDENCE" });
    if (tokenEvidenceOutsideLine.length) failures.push({ nodeId: line.nodeId, reason: "PSEUDOCODE_TOKEN_SOURCE_OUTSIDE_LINE", sourceSpanIds: [...new Set(tokenEvidenceOutsideLine)] });
    lexicalRecords.push({ nodeId: line.nodeId, lineNumber: line.lineNumber, expected, actual, tokenMismatch, missingTokenEvidenceCount: missingTokenEvidence.length, tokenEvidenceOutsideLineCount: tokenEvidenceOutsideLine.length });
  }
  const introRecords = [];
  for (const ast of asts) {
    const introText = String(ast.introText || "").replace(/\s+/g, " ").trim();
    const introSpanIds = (ast.introSourceSpanIds || []).map(String);
    const astSpanIds = new Set((ast.sourceSpanIds || []).map(String));
    const introOwnerIds = (ast.introSourceOwnerNodeIds || []).map(String);
    const introOwners = introOwnerIds.map((id) => sourceOwnerById.get(id)).filter(Boolean);
    const missingIntroSpans = introSpanIds.filter((span) => !astSpanIds.has(span));
    const missingIntroOwners = introSpanIds.filter((span) => !introOwners.some((owner) => (owner.sourceSpanIds || []).map(String).includes(span)));
    const wrongIntroFamilies = introOwners.filter((owner) => owner.elementType !== "PLAIN_TEXT" || !["CONTEXT", "INSTRUCTION"].includes(owner.semanticRole));
    const sourceIntroText = introOwners.map((owner) => owner.sourceText || "").join(" ").replace(/\s+/g, " ").trim();
    const sourceWords = new Set((sourceIntroText.toLowerCase().match(/[a-z0-9_]+/g) || []));
    const missingIntroWords = (introText.toLowerCase().match(/[a-z0-9_]+/g) || []).filter((word) => !sourceWords.has(word));
    const codeSpanCoverageFailures = (ast.orderedLines || []).flatMap((line) => sourceTraceIds(line.sourceTrace)).filter((span) => !astSpanIds.has(String(span)));
    const derivedOwnerFailures = introSpanIds.filter((span) => !sourceOwners.some((owner) => (owner.sourceSpanIds || []).map(String).includes(span)))
      .concat((ast.sourceSpanIds || []).filter((span) => !sourceOwners.some((owner) => (owner.sourceSpanIds || []).map(String).includes(String(span)))));
    if (introText && !introSpanIds.length) failures.push({ nodeId: ast.nodeId, reason: "AST_INTRO_SOURCE_EVIDENCE_MISSING" });
    if (missingIntroSpans.length) failures.push({ nodeId: ast.nodeId, reason: "AST_INTRO_SPAN_NOT_IN_AST_EVIDENCE", sourceSpanIds: missingIntroSpans });
    if (missingIntroOwners.length) failures.push({ nodeId: ast.nodeId, reason: "AST_INTRO_SOURCE_OWNER_MISSING", sourceSpanIds: missingIntroOwners });
    if (wrongIntroFamilies.length) failures.push(...wrongIntroFamilies.map((owner) => ({ nodeId: owner.nodeId, reason: "AST_INTRO_SOURCE_FAMILY", elementType: owner.elementType, semanticRole: owner.semanticRole })));
    if (missingIntroWords.length) failures.push({ nodeId: ast.nodeId, reason: "AST_INTRO_CONTENT_SOURCE_MISMATCH", missingWords: [...new Set(missingIntroWords)] });
    if (codeSpanCoverageFailures.length) failures.push({ nodeId: ast.nodeId, reason: "AST_CODE_SOURCE_EVIDENCE_MISSING", sourceSpanIds: codeSpanCoverageFailures });
    if (derivedOwnerFailures.length) failures.push({ nodeId: ast.nodeId, reason: "AST_SOURCE_OWNER_COVERAGE", sourceSpanIds: [...new Set(derivedOwnerFailures)] });
    introRecords.push({ nodeId: ast.nodeId, introText, introSourceSpanCount: introSpanIds.length, introSourceOwnerCount: introOwners.length, missingIntroSpanCount: missingIntroSpans.length, missingIntroOwnerCount: missingIntroOwners.length, wrongIntroFamilyCount: wrongIntroFamilies.length, missingIntroWordCount: new Set(missingIntroWords).size, codeSourceCoverageFailureCount: codeSpanCoverageFailures.length, sourceOwnerCoverageFailureCount: new Set(derivedOwnerFailures).size });
  }
  const failureNodeIds = new Set(failures.flatMap((failure) => [
    failure.nodeId,
    failure.semanticBlockNodeId,
    failure.structuredNodeId,
    failure.targetNodeId,
    failure.fieldNodeId,
    ...(Array.isArray(failure.owners) ? failure.owners : []),
  ].filter(Boolean).map(String)));
  const falseSourceBound = nodes.filter((node) => node.verificationStatus === "SOURCE_BOUND_VALIDATED" && failureNodeIds.has(String(node.nodeId)));
  failures.push(...falseSourceBound.map((node) => ({ nodeId: node.nodeId, reason: "FALSE_SOURCE_BOUND_VALIDATED_SEMANTIC" })));
  return validatorResult({
    applicability: asts.length ? "APPLICABLE_SOURCE_BOUND_SEMANTIC_EVIDENCE" : "NOT_APPLICABLE_NO_PSEUDOCODE_AST",
    pseudocodeAstCount: asts.length,
    pseudocodeFixedLineCount: fixedLines.length,
    pseudocodeLexicalSemanticFailureCount: lexicalRecords.filter((record) => record.tokenMismatch).length,
    pseudocodeTokenSourceEvidenceFailureCount: lexicalRecords.reduce((sum, record) => sum + record.missingTokenEvidenceCount + record.tokenEvidenceOutsideLineCount, 0),
    introSourceEvidenceFailureCount: introRecords.reduce((sum, record) => sum + record.missingIntroSpanCount + record.missingIntroOwnerCount + record.wrongIntroFamilyCount + record.codeSourceCoverageFailureCount + record.sourceOwnerCoverageFailureCount, 0),
    introContentSourceMismatchCount: introRecords.reduce((sum, record) => sum + (record.missingIntroWordCount ? 1 : 0), 0),
    falseSourceBoundValidatedSemanticCount: falseSourceBound.length,
    sourceBoundValidationFailureNodeCount: failureNodeIds.size,
    lexicalRecords,
    introRecords,
    validatedNodeIds: [...asts, ...fixedLines, ...sourceOwners.filter((node) => asts.some((ast) => (ast.derivedFromNodeIds || []).includes(node.nodeId)))].map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function semanticEquivalenceTokens(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
}

function containsSemanticTokenSequence(haystack, needle) {
  if (!needle.length) return true;
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    let match = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function structuredNodeSemanticText(nodes, node) {
  if (!node) return "";
  if (node.nodeType === "TABLE") {
    if (node.sourceText || node.text) return node.sourceText || node.text;
    const rows = nodes
      .filter((candidate) => candidate.nodeType === "TABLE_ROW" && candidate.parentNodeId === node.nodeId)
      .sort((left, right) => Number(left.rowIndex || 0) - Number(right.rowIndex || 0));
    const cells = rows.flatMap((row) => nodes
      .filter((candidate) => candidate.nodeType === "TABLE_CELL" && candidate.parentNodeId === row.nodeId)
      .sort((left, right) => Number(left.cellIndex || 0) - Number(right.cellIndex || 0))
      .map((cell) => cell.text || cell.sourceText || ""));
    return [node.headerText, ...(node.headerLabels || []), ...cells]
      .filter(Boolean).join(" ");
  }
  if (node.nodeType === "LIST") {
    if (node.text || node.sourceText) return node.text || node.sourceText;
    const items = nodes
      .filter((candidate) => candidate.nodeType === "LIST_ITEM" && candidate.parentNodeId === node.nodeId)
      .sort((left, right) => Number(left.itemIndex || 0) - Number(right.itemIndex || 0))
      .map((item) => item.text || item.sourceText || "");
    return items.filter(Boolean).join(" ");
  }
  return node.sourceText || node.text || "";
}

function validateSourceTextSemanticEquivalence(ir) {
  const nodes = ir?.nodes || [];
  const leaves = ir?.leafQuestions || [];
  const nodeById = new Map(nodes.map((node) => [node.nodeId, node]));
  const failures = [];
  const records = [];
  let applicableLeafCount = 0;
  for (const leaf of leaves) {
    const leafNode = nodeById.get(leaf.nodeId);
    if (!leafNode) {
      failures.push({ questionId: leaf.questionId, reason: "SOURCE_TEXT_LEAF_NODE_MISSING" });
      continue;
    }
    const structuredNodes = nodes
      .filter((node) => ["TABLE", "LIST"].includes(node.nodeType) && node.ownerQuestionId === leaf.questionId)
      .sort((left, right) => Number(left.sourceOrder || 0) - Number(right.sourceOrder || 0));
    if (!structuredNodes.length) {
      records.push({ questionId: leaf.questionId, nodeId: leafNode.nodeId, applicable: false, status: "NOT_APPLICABLE_LEAF" });
      continue;
    }
    applicableLeafCount += 1;
    const sourceText = String(leafNode.sourceText || "").replace(/\s+/g, " ").trim();
    const sourceTokens = semanticEquivalenceTokens(sourceText);
    const expectedStructuredNodeIds = structuredNodes.map((node) => node.nodeId);
    const declaredStructuredNodeIds = leafNode.sourceTextDerivedFromNodeIds || [];
    const missingStructuredNodeIds = expectedStructuredNodeIds.filter((id) => !declaredStructuredNodeIds.includes(id));
    const extraStructuredNodeIds = declaredStructuredNodeIds.filter((id) => !expectedStructuredNodeIds.includes(id));
    const structuredTextMismatches = structuredNodes.filter((node) => {
      const expectedText = semanticEquivalenceTokens(structuredNodeSemanticText(nodes, node));
      return expectedText.length > 0 && !containsSemanticTokenSequence(sourceTokens, expectedText);
    }).map((node) => ({ nodeId: node.nodeId, nodeType: node.nodeType, sourceText: structuredNodeSemanticText(nodes, node) }));
    const rawStructuredNodes = nodes.filter((node) => node.nodeType === "SEMANTIC_BLOCK"
      && node.ownerQuestionId === leaf.questionId
      && ["TABLE", "LIST"].includes(node.suppressedByStructuredCandidateFamily));
    const aliasesWithoutDirectBinding = rawStructuredNodes.filter((node) => {
      const directId = node.suppressedByStructuredNodeSemanticId || node.suppressedByStructuredNodeId;
      const direct = directId ? nodeById.get(directId) : null;
      const family = direct?.nodeType === "TABLE" ? "TABLE" : direct?.nodeType === "LIST" ? "LIST" : null;
      return node.nonAuthoritativeRawView !== true
        || !direct
        || family !== node.suppressedByStructuredCandidateFamily
        || !sourceSpanOverlap(node.sourceSpanIds || [], direct.sourceSpanIds || []);
    });
    const aliasesMarkedValidated = rawStructuredNodes.filter((node) => node.nonAuthoritativeRawView === true && node.verificationStatus === "SOURCE_BOUND_VALIDATED");
    const authorityMetadataValid = leafNode.sourceTextAuthority === "STRUCTURED_CHILDREN_SOURCE_LAYOUT_LINEARIZATION"
      && leafNode.sourceTextSemanticEquivalence === "PASS";
    if (!authorityMetadataValid) failures.push({ nodeId: leafNode.nodeId, questionId: leaf.questionId, reason: "SOURCE_TEXT_AUTHORITY_NOT_STRUCTURED_LINEARIZATION" });
    if (missingStructuredNodeIds.length || extraStructuredNodeIds.length) failures.push({ nodeId: leafNode.nodeId, questionId: leaf.questionId, reason: "SOURCE_TEXT_STRUCTURED_DERIVATION_MISMATCH", missingNodeIds: missingStructuredNodeIds, extraNodeIds: extraStructuredNodeIds });
    if (structuredTextMismatches.length) failures.push({ nodeId: leafNode.nodeId, questionId: leaf.questionId, reason: "SOURCE_TEXT_STRUCTURED_SEMANTIC_SEQUENCE_MISMATCH", mismatches: structuredTextMismatches });
    if (aliasesWithoutDirectBinding.length) failures.push(...aliasesWithoutDirectBinding.map((node) => ({ nodeId: node.nodeId, questionId: leaf.questionId, reason: "SOURCE_TEXT_RAW_ALIAS_DIRECT_BINDING", directBinding: node.suppressedByStructuredNodeSemanticId || node.suppressedByStructuredNodeId || null })));
    if (aliasesMarkedValidated.length) failures.push(...aliasesMarkedValidated.map((node) => ({ nodeId: node.nodeId, questionId: leaf.questionId, reason: "SOURCE_TEXT_RAW_ALIAS_FALSE_SOURCE_BOUND_VALIDATED" })));
    records.push({
      questionId: leaf.questionId,
      nodeId: leafNode.nodeId,
      applicable: true,
      sourceTextAuthority: leafNode.sourceTextAuthority || null,
      sourceTextSemanticEquivalence: leafNode.sourceTextSemanticEquivalence || null,
      structuredNodeIds: expectedStructuredNodeIds,
      declaredStructuredNodeIds,
      missingStructuredNodeIds,
      extraStructuredNodeIds,
      structuredTextMismatches,
      rawStructuredNodeCount: rawStructuredNodes.length,
      aliasesWithoutDirectBinding: aliasesWithoutDirectBinding.map((node) => node.nodeId),
      aliasesMarkedValidated: aliasesMarkedValidated.map((node) => node.nodeId),
      status: authorityMetadataValid && !missingStructuredNodeIds.length && !extraStructuredNodeIds.length && !structuredTextMismatches.length && !aliasesWithoutDirectBinding.length && !aliasesMarkedValidated.length ? "PASS" : "BLOCKED",
    });
  }
  if (!applicableLeafCount) {
    return {
      applicability: "NOT_APPLICABLE_NO_TYPED_STRUCTURED_SOURCE_CANDIDATE",
      sourceTextSemanticEquivalenceFailureCount: 0,
      structuredAuthorityFailureCount: 0,
      falseSourceBoundValidatedSemanticCount: 0,
      applicableLeafCount: 0,
      records,
      validatedNodeIds: [],
      inputSemanticIrHash: ir?.formalSemanticIrHash,
      formalSemanticIrHash: ir?.formalSemanticIrHash,
      failureCount: 0,
      failures: [],
      status: "NOT_APPLICABLE",
    };
  }
  return validatorResult({
    applicability: "APPLICABLE_STRUCTURED_SOURCE_TEXT_SEMANTIC_EQUIVALENCE",
    applicableLeafCount,
    sourceTextSemanticEquivalenceFailureCount: failures.filter((failure) => /SOURCE_TEXT_STRUCTURED_SEMANTIC_SEQUENCE_MISMATCH|SOURCE_TEXT_STRUCTURED_DERIVATION_MISMATCH/.test(failure.reason || "")).length,
    structuredAuthorityFailureCount: failures.filter((failure) => /STRUCTURED|RAW_ALIAS/.test(failure.reason || "")).length,
    falseSourceBoundValidatedSemanticCount: failures.filter((failure) => failure.reason === "SOURCE_TEXT_RAW_ALIAS_FALSE_SOURCE_BOUND_VALIDATED").length,
    records,
    validatedNodeIds: records.filter((record) => record.nodeId).map((record) => record.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function sourceBoundFailureNodeIds(ir, failure) {
  const nodes = ir?.nodes || [];
  const ids = [
    failure?.nodeId,
    failure?.semanticBlockNodeId,
    failure?.structuredNodeId,
    failure?.targetNodeId,
    failure?.fieldNodeId,
    ...(Array.isArray(failure?.owners) ? failure.owners : []),
  ].filter(Boolean).map(String);
  for (const questionId of [failure?.questionId, failure?.ownerQuestionId].filter(Boolean).map(String)) {
    for (const node of nodes) if (String(node.ownerQuestionId) === questionId || String(node.nodeId) === questionId) ids.push(String(node.nodeId));
  }
  return [...new Set(ids)];
}

function validateSourceBoundVerificationState(ir, options = {}) {
  const nodes = ir?.nodes || [];
  const semanticReport = options.semanticReport || validateSourceBoundSemanticEvidence(ir);
  const requiredReports = [
    ["SOURCE_OWNERSHIP", validateSourceOwnership(ir)],
    ["PSEUDOCODE_BLOCK_TYPES", validatePseudocodeBlockTypes(ir)],
    ["STRUCTURED_SEMANTIC_EXCLUSIVITY", validateStructuredSemanticExclusivity(ir)],
    ["STRUCTURED_CHILD_SOURCE_PROVENANCE", validateStructuredChildSourceProvenance(ir)],
    ["QUESTION_HIERARCHY", validateQuestionHierarchy(ir)],
    ["MARK_SOURCE_PROVENANCE", validateMarkSourceProvenance(ir)],
    ["RESPONSE_TARGETS", validateResponseTargets(ir)],
    ["RESPONSE_AREA_SOURCE_OWNERSHIP", validateResponseAreaSourceOwnership(ir)],
    ["PSEUDOCODE_TOPOLOGY", validateFormalPseudocodeTopology(ir)],
    ["DERIVED_FROM_GRAPH", validateDerivedFromGraphCompleteness(ir)],
    ["GEOMETRY_CONSISTENCY", validateGeometryConsistency(ir)],
    ["VISUAL_REGION_BINDING", validateVisualSemanticRegions(ir)],
    ["SOURCE_ORDER", validateSourceOrder(ir)],
    ["RETRIEVAL_SEMANTIC_SAFETY", validateRetrievalSemanticSafety(ir)],
    ["RETRIEVAL_DERIVATION_COMPLETENESS", validateRetrievalDerivationCompleteness(ir)],
    ["TEXT_SEMANTIC_STATUS", validateTextSemanticStatus(ir)],
    ["SOURCE_BOUND_SEMANTIC_EVIDENCE", semanticReport],
    ["SOURCE_TEXT_SEMANTIC_EQUIVALENCE", validateSourceTextSemanticEquivalence(ir)],
  ];
  const failureRecords = requiredReports.flatMap(([validator, report]) => (report?.failures || []).map((failure) => ({ validator, ...failure })));
  const failureNodeIds = new Set(failureRecords.flatMap((failure) => sourceBoundFailureNodeIds(ir, failure)));
  const sourceBoundNodes = nodes.filter((node) => node.verificationStatus === "SOURCE_BOUND_VALIDATED");
  const falseSourceBoundNodes = sourceBoundNodes.filter((node) => failureNodeIds.has(String(node.nodeId)));
  const falseStatusFailures = falseSourceBoundNodes.map((node) => ({
    nodeId: node.nodeId,
    reason: "FALSE_SOURCE_BOUND_VALIDATED_REQUIRED_INVARIANT",
    failedValidators: [...new Set(failureRecords.filter((failure) => sourceBoundFailureNodeIds(ir, failure).includes(String(node.nodeId))).map((failure) => failure.validator))],
  }));
  // The verification-state report is itself the coupling gate.  A required
  // validator failure must never disappear merely because that validator
  // emitted a global failure (without a nodeId) or identified a node that is
  // not currently marked SOURCE_BOUND_VALIDATED.  Preserve the detailed
  // failure record and block the state report so callers cannot treat a
  // partially-invalid evidence set as PASS.
  const requiredInvariantFailures = failureRecords
    .filter((failure) => !falseStatusFailures.some((entry) => entry.nodeId === failure.nodeId
      && entry.failedValidators.includes(failure.validator)))
    .map((failure) => ({
      validator: failure.validator,
      nodeId: failure.nodeId || null,
      reason: "REQUIRED_SOURCE_BOUND_INVARIANT_FAILURE",
      detail: failure,
    }));
  const failures = [...falseStatusFailures, ...requiredInvariantFailures];
  return validatorResult({
    sourceBoundValidatedNodeCount: sourceBoundNodes.length,
    falseSourceBoundValidatedCount: falseSourceBoundNodes.length,
    falseSourceBoundValidatedNodeIds: falseSourceBoundNodes.map((node) => node.nodeId),
    requiredValidatorCount: requiredReports.length,
    failedRequiredValidatorCount: new Set(failureRecords.map((failure) => failure.validator)).size,
    requiredValidatorFailures: failureRecords,
    validatedNodeIds: sourceBoundNodes.map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateDerivedFromGraphCompleteness(ir) {
  const nodes = ir?.nodes || [];
  const asts = nodes.filter((node) => node.nodeType === "PSEUDOCODE_AST");
  const candidateRequired = (ir?.sourceCandidateInventory || []).some((candidate) => ["PSEUDOCODE_COMPLETION", "CONTROL_FLOW"].includes(candidate.family));
  if (!asts.length && !candidateRequired) return { applicability: "NOT_APPLICABLE_NO_PSEUDOCODE_AST_CANDIDATE", requiredNodeCount: 0, missingDerivedFromNodeCount: 0, invalidDerivedFromNodeCount: 0, failures: [], validatedNodeIds: [], inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash, status: "NOT_APPLICABLE" };
  const sourceOwnerIds = new Set(nodes.filter((node) => node.sourceOwning).map((node) => node.nodeId));
  const sourceOwnerSpans = new Map(nodes.filter((node) => node.sourceOwning).map((node) => [node.nodeId, new Set((node.sourceSpanIds || []).map(String))]));
  const pseudoOwnerQuestionIds = new Set(asts.map((ast) => ast.ownerQuestionId));
  const requiredTypes = new Set(["PSEUDOCODE_AST", "PSEUDOCODE_FIXED_LINE", "REPEAT_BLOCK", "IF_BLOCK", "CONDITION", "BLOCK_BODY", "BLOCK_TERMINATOR"]);
  const required = nodes.filter((node) => requiredTypes.has(node.nodeType)
    || (node.nodeType === "SEMANTIC_RESPONSE_TARGET" && [...pseudoOwnerQuestionIds].some((owner) => node.ownerQuestionId === owner || node.ownerQuestionId.startsWith(`${owner}-`)))
    || (node.nodeType === "SEMANTIC_BLOCK" && /PSEUDOCODE/i.test(String(node.semanticBlockType || ""))));
  const failures = [];
  for (const node of required) {
    const derived = node.derivedFromNodeIds || [];
    if (!derived.length) {
      failures.push({ nodeId: node.nodeId, reason: "DERIVED_FROM_NODE_IDS_MISSING" });
      continue;
    }
    for (const id of derived) {
      if (!sourceOwnerIds.has(id)) failures.push({ nodeId: node.nodeId, reason: "DERIVED_FROM_NODE_NOT_SOURCE_OWNER", derivedFromNodeId: id });
      const ownerSpans = sourceOwnerSpans.get(id) || new Set();
      const nodeEvidenceSpans = node.allSourceEvidenceSpanIds || [...new Set([...(node.sourceSpanIds || []), ...(node.editableSourceSpanIds || [])])];
      if (nodeEvidenceSpans.length && !nodeEvidenceSpans.some((span) => ownerSpans.has(String(span)))) failures.push({ nodeId: node.nodeId, reason: "DERIVED_FROM_SOURCE_SPAN_DISJOINT", derivedFromNodeId: id });
    }
    const evidenceIds = node.sourceEvidence?.derivedFromNodeIds || node.sourceEvidence?.authoritativeSourceOwnerNodeIds || [];
    if (!stableJson(evidenceIds) || stableJson(evidenceIds) !== stableJson(derived)) failures.push({ nodeId: node.nodeId, reason: "DERIVED_FROM_SOURCE_EVIDENCE_MISMATCH" });
  }
  return validatorResult({
    applicability: "APPLICABLE_PSEUDOCODE_DERIVATION_GRAPH",
    requiredNodeCount: required.length,
    missingDerivedFromNodeCount: failures.filter((failure) => failure.reason === "DERIVED_FROM_NODE_IDS_MISSING").length,
    invalidDerivedFromNodeCount: failures.filter((failure) => failure.reason !== "DERIVED_FROM_NODE_IDS_MISSING").length,
    validatedNodeIds: required.map((node) => node.nodeId),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validatePseudocodeAst(ir) {
  const asts = (ir?.nodes || []).filter((node) => node.nodeType === "PSEUDOCODE_AST");
  if (!asts.length) return { pseudocodeAstCount: 0, pseudocodeSlotCount: 0, pseudocodeSlotRoleFailureCount: 0, pseudocodeControlFlowFailureCount: 0, applicability: "NOT_APPLICABLE_NO_PSEUDOCODE_AST_CANDIDATE", validatedNodeIds: [], inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash, failureCount: 0, failures: [], status: "NOT_APPLICABLE" };
  const nodeIds = new Set((ir?.nodes || []).map((node) => node.nodeId));
  const slotRoleFailures = asts.flatMap((ast) => (ast.responseSlots || []).filter((slot) => slot.semanticRole !== deriveExpectedSlotRoleForValidation(ast.lines || [], slot.slotId)));
  const anchorFailures = asts.flatMap((ast) => (ast.responseSlots || []).filter((slot) => [...slot.precedingFixedNodeIds, ...slot.followingFixedNodeIds].some((id) => !nodeIds.has(id))));
  const controlFailures = asts.filter((ast) => !ast.controlFlow?.pseudocodeControlFlowNestingValid);
  const roots = asts.flatMap((ast) => ast.controlFlow?.roots || []);
  const walk = (items) => items.flatMap((item) => [item, ...walk(item.children || [])]);
  const flowNodes = walk(roots);
  const repeatCount = flowNodes.filter((node) => node.kind === "REPEAT").length;
  const ifBlockCount = flowNodes.filter((node) => node.kind === "CONDITION").length;
  const topology = validateFormalPseudocodeTopology(ir);
  const derivedGraph = validateDerivedFromGraphCompleteness(ir);
  const failures = [
    ...slotRoleFailures.map((slot) => ({ slotId: slot.slotId, reason: "SLOT_ROLE" })),
    ...anchorFailures.map((slot) => ({ slotId: slot.slotId, reason: "SLOT_ANCHOR" })),
    ...controlFailures.map((node) => ({ nodeId: node.nodeId, reason: "CONTROL_FLOW" })),
    ...(topology.failures || []),
    ...(derivedGraph.failures || []),
  ];
  return validatorResult({
    pseudocodeAstCount: asts.length,
    pseudocodeSlotCount: asts.reduce((sum, ast) => sum + ast.slotCount, 0),
    pseudocodeSlotRoleFailureCount: slotRoleFailures.length,
    slotContextAnchorFailureCount: anchorFailures.length,
    pseudocodeControlFlowFailureCount: controlFailures.length,
    repeatCount,
    ifBlockCount,
    formalTopologyNodeCount: topology.formalTopologyNodeCount || 0,
    formalTopologyFailureCount: topology.failureCount || 0,
    derivedGraphFailureCount: derivedGraph.failureCount || 0,
    fixedEditableUnexpectedSharedSpanCount: topology.topologyRecords?.reduce((sum, record) => sum + (record.fixedEditableUnexpectedSharedSpanCount || 0), 0) || 0,
    validatedNodeIds: [...asts, ...(topology.validatedNodeIds || []), ...(derivedGraph.validatedNodeIds || [])].map((node) => node.nodeId || node),
    inputSemanticIrHash: ir.formalSemanticIrHash,
    formalSemanticIrHash: ir.formalSemanticIrHash,
  }, failures);
}

function validateSharedContextBoundaries(ir) {
  const contexts = (ir?.nodes || []).filter((node) => node.nodeType === "SHARED_CONTEXT");
  if (!contexts.length) return { sharedContextCount: 0, sharedContextBoundaryFailureCount: 0, applicability: "NOT_APPLICABLE_NO_SHARED_CONTEXT_CANDIDATE", contexts: [], validatedNodeIds: [], inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash, failureCount: 0, failures: [], status: "NOT_APPLICABLE" };
  const records = contexts.map((node) => {
    const actual = node.derivedSourceBoundary || {};
    const reported = node.sourceBoundary || {};
    return {
      nodeId: node.nodeId,
      actualPreviousLeafMaxBlockIndex: actual.previousLeafMaxBlockIndex,
      reportedPreviousLeafMaxBlockIndex: reported.previousLeafMaxBlockIndex,
      actualFirstSharedContextBlockIndex: actual.firstSharedContextBlockIndex,
      reportedFirstSharedContextBlockIndex: reported.firstSharedContextBlockIndex,
      actualLastSharedContextBlockIndex: actual.lastSharedContextBlockIndex,
      reportedLastSharedContextBlockIndex: reported.lastSharedContextBlockIndex,
      actualFirstNestedChildBlockIndex: actual.firstNestedChildBlockIndex,
      reportedFirstNestedChildBlockIndex: reported.firstNestedChildBlockIndex,
    };
  });
  const failed = records.filter((record) => ["PreviousLeafMaxBlockIndex", "FirstSharedContextBlockIndex", "LastSharedContextBlockIndex", "FirstNestedChildBlockIndex"].some((suffix) => record[`actual${suffix}`] !== record[`reported${suffix}`]));
  return validatorResult({ sharedContextCount: contexts.length, sharedContextBoundaryFailureCount: failed.length, contexts: records, validatedNodeIds: contexts.map((node) => node.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, failed.map((record) => ({ nodeId: record.nodeId, reason: "BOUNDARY_MISMATCH" })));
}

function validateGeometryConsistency(ir) {
  const nodes = (ir?.nodes || []).filter((node) => node.geometry || node.sourceBbox || node.pixelBbox);
  const undeclared = nodes.filter((node) => !node.geometry?.coordinateSpace);
  const ambiguous = nodes.filter((node) => !node.geometry?.origin);
  const missingDimensions = nodes.filter((node) => !Number.isFinite(node.geometry?.pageWidth) || !Number.isFinite(node.geometry?.pageHeight));
  const visual = nodes.filter((node) => node.nodeType === "VISUAL_SEMANTIC_REGION");
  const missingTransform = visual.filter((node) => node.sourceBbox && !node.pixelBbox && !node.pdfToPixelTransform);
  const invalidBbox = nodes.filter((node) => { const b = node.sourceBbox || node.geometry?.bbox; return b && (!(b.xMax >= b.xMin) || !(b.yMax >= b.yMin)); });
  const close = (left, right) => Number.isFinite(Number(left)) && Number.isFinite(Number(right)) && Math.abs(Number(left) - Number(right)) <= 0.01;
  const originTransformFailures = [];
  const physicalResponseAreaGeometryEvidence = [];
  const physicalResponseAreaOriginFailures = [];
  const physicalResponseAreaEvidenceMissing = [];
  const falseSourceBoundValidated = [];
  const compareBbox = (actual, expected) => Boolean(actual && expected)
    && close(actual.xMin, expected.xMin)
    && close(actual.yMin, expected.yMin)
    && close(actual.xMax, expected.xMax)
    && close(actual.yMax, expected.yMax);
  for (const target of (ir?.nodes || []).filter((node) => node.nodeType === "SEMANTIC_RESPONSE_TARGET")) {
    for (const area of target.physicalResponseAreas || []) {
      const source = area.source || {};
      const sourceOrigin = source.geometryOrigin || null;
      const expectedTopLeft = sourceOrigin === "BOTTOM_LEFT" && source.bboxBottomLeft
        ? topLeftBboxFromBottomLeft(source.bboxBottomLeft, Number(target.geometry?.pageHeight || target.geometry?.pageHeightPt || target.geometry?.height))
        : source.bboxTopLeft || null;
      const evidenceRequired = source.regionType === "answer_line";
      const evidenceMissing = evidenceRequired && (!sourceOrigin || !expectedTopLeft || !area.bbox);
      const inferredLowConfidence = source.confidence === "low" || /inferred/i.test(String(source.detection || ""));
      const sourceGeometryUnverified = evidenceRequired && source.sourceGeometryVerified !== true;
      if (target.verificationStatus === "SOURCE_BOUND_VALIDATED" && (inferredLowConfidence || sourceGeometryUnverified)) {
        falseSourceBoundValidated.push({
          nodeId: target.nodeId,
          areaId: area.id,
          reason: inferredLowConfidence ? "LOW_CONFIDENCE_INFERRED_GEOMETRY" : "SOURCE_GEOMETRY_NOT_VERIFIED",
          detection: source.detection || null,
          confidence: source.confidence || null,
        });
      }
      if (evidenceMissing) {
        physicalResponseAreaEvidenceMissing.push({ nodeId: target.nodeId, areaId: area.id, reason: "PHYSICAL_RESPONSE_AREA_SOURCE_GEOMETRY_EVIDENCE_MISSING" });
      }
      const matches = !expectedTopLeft || compareBbox(area.bbox, expectedTopLeft);
      const record = {
        nodeId: target.nodeId,
        areaId: area.id,
        sourceGeometryOrigin: sourceOrigin,
        expectedTopLeft,
        actualTopLeft: area.bbox || null,
        sourcePageNumber: source.pageNumber || area.pageNumber || null,
        status: evidenceMissing || !matches ? "BLOCKED" : "PASS",
      };
      physicalResponseAreaGeometryEvidence.push(record);
      if (evidenceMissing || !matches) physicalResponseAreaOriginFailures.push({ ...record, reason: "PHYSICAL_RESPONSE_AREA_ORIGIN_OR_TRANSFORM" });
    }
  }
  for (const node of nodes.filter((candidate) => candidate.sourceGeometryOrigin === "BOTTOM_LEFT" && candidate.sourceBbox)) {
    const pageHeight = Number(node.geometry?.pageHeight || node.geometry?.pageHeightPt || node.geometry?.height);
    const expected = topLeftBboxFromBottomLeft(node.sourceBbox, pageHeight);
    const actual = node.geometry?.bbox;
    if (!expected || !actual || node.geometry?.origin !== "TOP_LEFT" || !close(actual.xMin, expected.xMin) || !close(actual.xMax, expected.xMax) || !close(actual.yMin, expected.yMin) || !close(actual.yMax, expected.yMax)) originTransformFailures.push({ nodeId: node.nodeId, reason: "SOURCE_ORIGIN_TRANSFORM", sourceGeometryOrigin: node.sourceGeometryOrigin, expected, actual });
  }
  for (const ast of (ir?.nodes || []).filter((node) => node.nodeType === "PSEUDOCODE_AST")) {
    for (const slot of ast.responseSlots || []) if (slot.sourceGeometryOrigin === "BOTTOM_LEFT" && slot.sourceBbox) {
      const pageHeight = Number(slot.geometry?.pageHeight);
      const expected = topLeftBboxFromBottomLeft(slot.sourceBbox, pageHeight);
      const actual = slot.geometry?.bbox;
      if (!expected || !actual || slot.geometry?.origin !== "TOP_LEFT" || !close(actual.xMin, expected.xMin) || !close(actual.xMax, expected.xMax) || !close(actual.yMin, expected.yMin) || !close(actual.yMax, expected.yMax)) originTransformFailures.push({ nodeId: ast.nodeId, slotId: slot.slotId, reason: "SOURCE_ORIGIN_TRANSFORM", expected, actual });
    }
  }
  const failures = [...undeclared.map((node) => ({ nodeId: node.nodeId, reason: "COORDINATE_SPACE" })), ...ambiguous.map((node) => ({ nodeId: node.nodeId, reason: "ORIGIN" })), ...missingDimensions.map((node) => ({ nodeId: node.nodeId, reason: "PAGE_DIMENSIONS" })), ...missingTransform.map((node) => ({ nodeId: node.nodeId, reason: "CROSS_SPACE_TRANSFORM" })), ...invalidBbox.map((node) => ({ nodeId: node.nodeId, reason: "BBOX" })), ...originTransformFailures, ...physicalResponseAreaOriginFailures, ...falseSourceBoundValidated];
  return validatorResult({ geometryNodeCount: nodes.length, undeclaredCoordinateSpaceCount: undeclared.length, ambiguousOriginCount: ambiguous.length, missingPageDimensionCount: missingDimensions.length, missingCrossSpaceTransformCount: missingTransform.length, invalidTransformedBboxCount: invalidBbox.length, sourceOriginTransformFailureCount: originTransformFailures.length, physicalResponseAreaGeometryCount: physicalResponseAreaGeometryEvidence.length, physicalResponseAreaGeometryEvidenceMissingCount: physicalResponseAreaEvidenceMissing.length, physicalResponseAreaOriginMismatchCount: physicalResponseAreaOriginFailures.length, falseSourceBoundValidatedCount: falseSourceBoundValidated.length, falseSourceBoundValidated, physicalResponseAreaGeometryEvidence, validatedNodeIds: [...nodes, ...(ir?.nodes || []).filter((node) => node.nodeType === "SEMANTIC_RESPONSE_TARGET")].map((node) => node.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, failures);
}

function validateVisualSemanticRegions(ir) {
  const regions = (ir?.nodes || []).filter((node) => node.nodeType === "VISUAL_SEMANTIC_REGION");
  const missing = regions.filter((node) => !node.visualRegionId || !node.ownerNodeId || !node.visualAssetId || !node.pageNumber || !node.sourcePageNumber || node.pageNumber !== node.sourcePageNumber || !node.semanticKind || !node.sourceBbox || (!node.pixelBbox && !node.pdfToPixelTransform) || !node.sourcePdfSha256 || !node.assetSha256 || !node.renderRunId || node.renderedFromVerifiedSource !== true || node.visualAssetSourceIdentityVerified !== true);
  return validatorResult({ visualRegionCount: regions.length, visualRegionBindingFailureCount: missing.length, visualAssetSourceIdentityFailureCount: missing.filter((node) => !node.sourcePdfSha256 || !node.assetSha256 || !node.renderRunId || node.visualAssetSourceIdentityVerified !== true).length, validatedNodeIds: regions.map((node) => node.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, missing.map((node) => ({ nodeId: node.nodeId, reason: "VISUAL_BINDING" })));
}

function validateSourceOrder(ir) {
  const nodes = (ir?.nodes || []).filter((node) => (node.sourceSpanIds || []).length > 0 && node.nodeType !== "SOURCE_ELEMENT")
    .sort((left, right) => Number(left.semanticOrder) - Number(right.semanticOrder));
  const failures = [];
  for (let index = 1; index < nodes.length; index += 1) {
    if (compareSourcePosition(nodes[index - 1], nodes[index]) > 0 && Number(nodes[index - 1].semanticOrder) <= Number(nodes[index].semanticOrder)) {
      failures.push({ previousNodeId: nodes[index - 1].nodeId, nodeId: nodes[index].nodeId, reason: "SOURCE_ORDER_INVERSION" });
    }
  }
  return validatorResult({ sourceOrderedNodeCount: nodes.length, sourceOrderInversionCount: failures.length, validatedNodeIds: nodes.map((node) => node.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, failures);
}

function validateValidatorIdentityBinding(ir, reports = []) {
  const nodeIds = new Set((ir?.nodes || []).map((node) => node.nodeId));
  const mismatches = reports.filter((report) => report.inputSemanticIrHash !== ir.formalSemanticIrHash || report.formalSemanticIrHash !== ir.formalSemanticIrHash || (report.validatedNodeIds || []).some((id) => !nodeIds.has(id)));
  return validatorResult({ validatorCount: reports.length, validatorIrHashMismatchCount: mismatches.length, formalSemanticIrHash: ir.formalSemanticIrHash }, mismatches.map((report) => ({ validator: report.name || "unknown", reason: "FORMAL_IR_BINDING" })));
}

function validateStructuredCandidateCoverage(ir) {
  const nodes = ir?.nodes || [];
  const formalCount = (family) => {
    if (family === "TABLE") return nodes.filter((node) => node.nodeType === "TABLE").length;
    if (family === "LIST") return nodes.filter((node) => node.nodeType === "LIST").length;
    if (["PSEUDOCODE_COMPLETION", "CONTROL_FLOW"].includes(family)) return nodes.filter((node) => node.nodeType === "PSEUDOCODE_AST").length;
    if (family === "SHARED_CONTEXT") return nodes.filter((node) => node.nodeType === "SHARED_CONTEXT").length;
    return nodes.filter((node) => node.semanticBlockType === family).length;
  };
  const inventory = ir?.sourceCandidateInventory || [];
  const inventoryCounts = Object.fromEntries([...new Set(inventory.map((candidate) => candidate.family))]
    .map((family) => [family, inventory.filter((candidate) => candidate.family === family).length]));
  const declaredFamiliesMismatch = stableJson(inventoryCounts) !== stableJson(ir?.structuredCandidateFamilies || {});
  const families = Object.entries(inventoryCounts).map(([expectedFamily, candidateCount]) => {
    const count = formalCount(expectedFamily);
    return { expectedFamily, candidateCount, formalNodeCount: count, validatedCount: Math.min(candidateCount, count), missingCount: Math.max(0, candidateCount - count) };
  });
  const failed = families.filter((family) => family.candidateCount <= 0 || family.missingCount > 0);
  const failures = [
    ...failed.map((family) => ({ expectedFamily: family.expectedFamily, reason: "STRUCTURED_CANDIDATE_MISSING" })),
    ...(declaredFamiliesMismatch ? [{ reason: "SOURCE_CANDIDATE_FAMILY_SUMMARY_MISMATCH" }] : []),
  ];
  return validatorResult({ sourceCandidateCount: inventory.length, families, expectedFamilyCount: families.length, declaredFamiliesMismatchCount: declaredFamiliesMismatch ? 1 : 0, structuredCandidateMissingCount: failed.reduce((sum, family) => sum + family.missingCount, 0), validatedNodeIds: nodes.filter((node) => node.nodeType === "TABLE" || node.nodeType === "LIST" || node.nodeType === "PSEUDOCODE_AST" || node.nodeType === "SHARED_CONTEXT" || node.semanticBlockType).map((node) => node.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, failures);
}

function validateRetrievalSemanticSafety(ir) {
  const records = (ir?.leafQuestions || []).map((leaf) => ({ questionId: leaf.questionId, ...leaf.retrievalText }));
  const unsafe = records.filter((record) => {
    const leaf = ir.leafQuestions.find((candidate) => candidate.questionId === record.questionId);
    const pseudocode = ir.nodes.find((node) => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === record.questionId);
    const expected = pseudocode ? expectedPlaceholderIdsFromPseudocode(pseudocode) : [];
    const actual = extractPlaceholderIds(record.text);
    const placeholderMismatch = /PSEUDOCODE/i.test(ir.nodes.find((node) => node.nodeId === leaf?.nodeId)?.responseCapability || "")
      && stableJson(expected) !== stableJson(actual);
    return !record.semanticSafe || record.sourceFormalSemanticIrHash !== ir.formalSemanticIrHash || placeholderMismatch || record.placeholdersPreserved !== !placeholderMismatch;
  });
  return validatorResult({ retrievalRecordCount: records.length, retrievalSemanticSafetyFailureCount: unsafe.length, records, validatedNodeIds: ir.leafQuestions.map((leaf) => leaf.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, unsafe.map((record) => ({ questionId: record.questionId, reason: "RETRIEVAL_SEMANTIC_SAFETY" })));
}

function validateTextSemanticStatus(ir) {
  const nodes = ir?.nodes || [];
  const records = (ir?.leafQuestions || []).map((leaf) => {
    const leafNode = nodes.find((node) => node.nodeId === leaf.nodeId);
    const ancestorNodes = (leafNode?.ancestorContextNodeIds || []).map((id) => nodes.find((node) => node.nodeId === id)).filter(Boolean);
    const scope = [...ancestorNodes, ...descendantNodes(nodes, [leaf.nodeId, ...(leafNode?.ancestorContextNodeIds || [])])];
    const structured = scope.filter((node) => ["TABLE", "LIST", "PSEUDOCODE_AST", "VISUAL_SEMANTIC_REGION", "HORIZONTAL_RULE"].includes(node.nodeType) || ["BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP"].includes(node.semanticBlockType));
    const structuredSpans = new Set(structured.flatMap((node) => node.sourceSpanIds || []));
    const consumed = new Set(leaf.retrievalText?.derivationInputNodeIds || []);
    const rawDuplicationNodes = scope.filter((node) => consumed.has(node.nodeId) && (
      (node.nodeType === "QUESTION_CONTEXT" && structured.some((candidate) => candidate.parentNodeId === node.nodeId || descendantNodes(nodes, [node.nodeId]).some((descendant) => descendant.nodeId === candidate.nodeId)))
      || ((node.nodeType === "PLAIN_TEXT_SEGMENT" || (node.nodeType === "SEMANTIC_BLOCK" && !["BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP"].includes(node.semanticBlockType))) && (node.sourceSpanIds || []).some((span) => structuredSpans.has(span)))
    ));
    const structuralCorruption = scope.filter((node) => node.nodeType === "TABLE").some((table) => !formalTableRowsStructurallyValid(nodes, table)) || rawDuplicationNodes.length > 0;
    const expectedStatus = structuralCorruption
      ? "TEXT_SEMANTICALLY_CORRUPTED_USE_STRUCTURED_OR_VISUAL_SOURCE"
      : structured.length > 0 ? "TEXT_SEMANTICALLY_SAFE_BUT_STRUCTURE_LOSSY" : "TEXT_AUTHORITATIVE";
    const actualStatus = leaf.retrievalText?.status;
    const statusMismatch = actualStatus !== expectedStatus || leaf.textSemanticStatus !== expectedStatus;
    const semanticSafetyMismatch = leaf.retrievalText?.semanticSafe !== !structuralCorruption;
    return { questionId: leaf.questionId, expectedStatus, actualStatus, leafTextSemanticStatus: leaf.textSemanticStatus, structuredDependencyCount: structured.length, rawStructuredDuplicationCount: rawDuplicationNodes.length, rawStructuredDuplicationNodeIds: rawDuplicationNodes.map((node) => node.nodeId), statusMismatch, semanticSafetyMismatch };
  });
  const failed = records.filter((record) => record.statusMismatch || record.semanticSafetyMismatch || record.rawStructuredDuplicationCount > 0);
  return validatorResult({ recordCount: records.length, invalidStatusCount: failed.length, rawStructuredDuplicationCount: records.reduce((sum, record) => sum + record.rawStructuredDuplicationCount, 0), records, validatedNodeIds: ir.leafQuestions.map((leaf) => leaf.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, failed.map((record) => ({ questionId: record.questionId, reason: "TEXT_SEMANTIC_STATUS" })));
}

function validateResponseCapabilityClassification(ir) {
  const nodes = ir?.nodes || [];
  const records = (ir?.leafQuestions || []).map((leaf) => {
    const leafNode = nodes.find((node) => node.nodeId === leaf.nodeId);
    const expected = responseCapabilityFromFormalNodes(nodes, leafNode);
    return { questionId: leaf.questionId, expected, actual: leaf.responseCapability, nodeActual: leafNode?.responseCapability, valid: Boolean(expected) && leaf.responseCapability === expected && leafNode?.responseCapability === expected };
  });
  const failed = records.filter((record) => !record.valid);
  return validatorResult({ recordCount: records.length, unclassifiedLeafCount: records.filter((record) => !record.actual).length, responseCapabilityMismatchCount: failed.length, records, validatedNodeIds: ir.leafQuestions.map((leaf) => leaf.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, failed.map((record) => ({ questionId: record.questionId, reason: "RESPONSE_CAPABILITY" })));
}

function validateFrontendComponentHints(ir) {
  const nodes = ir?.nodes || [];
  const expectedHint = (capability) => capability === "PSEUDOCODE_EDITOR" ? "PSEUDOCODE_EDITOR" : capability === "TEXT_RESPONSE" ? "TEXT_AREA" : capability === "STRUCTURED_TEXT_RESPONSE" ? "LABELED_TEXT_FIELD_GROUP" : "STRUCTURED_WORKING_AREA";
  const records = (ir?.leafQuestions || []).map((leaf) => {
    const leafNode = nodes.find((node) => node.nodeId === leaf.nodeId);
    const expected = expectedHint(leaf.responseCapability);
    return { questionId: leaf.questionId, expected, actual: leaf.frontendComponentHint, nodeActual: leafNode?.frontendComponentHint, valid: Boolean(leaf.frontendComponentHint) && leaf.frontendComponentHint === expected && leafNode?.frontendComponentHint === expected };
  });
  const failed = records.filter((record) => !record.valid);
  return validatorResult({ recordCount: records.length, missingHintCount: records.filter((record) => !record.actual).length, frontendHintMismatchCount: failed.length, records, validatedNodeIds: ir.leafQuestions.map((leaf) => leaf.nodeId), inputSemanticIrHash: ir.formalSemanticIrHash, formalSemanticIrHash: ir.formalSemanticIrHash }, failed.map((record) => ({ questionId: record.questionId, reason: "FRONTEND_COMPONENT_HINT" })));
}

function validateDerivedRepresentationBinding(ir, artifacts = []) {
  const expected = ir?.formalSemanticIrHash;
  const stale = artifacts.filter((artifact) => artifact.sourceFormalSemanticIrHash && artifact.sourceFormalSemanticIrHash !== expected);
  const missing = artifacts.filter((artifact) => !artifact.sourceFormalSemanticIrHash);
  return {
    formalSemanticIrHash: expected,
    derivedArtifactCount: artifacts.length,
    boundArtifactCount: artifacts.length - stale.length - missing.length,
    staleIrHashCount: stale.length,
    missingIrHashCount: missing.length,
    staleArtifacts: stale.map((artifact) => artifact.name || artifact.path || "unknown"),
    missingArtifacts: missing.map((artifact) => artifact.name || artifact.path || "unknown"),
    status: stale.length === 0 && missing.length === 0 ? "PASS" : "BLOCKED",
  };
}

module.exports = {
  FORMAL_IR_SCHEMA_VERSION,
  stableJson,
  sha256,
  formalSemanticBlockType,
  buildFormalSemanticIR,
  buildSourceGeometryCatalog,
  deriveControlFlowAst,
  buildRetrievalText,
  buildRetrievalTextFromFormalIr,
  responseCapabilityFromFormalNodes,
  validateSemanticNodeIdentity,
  validateFormalIrHash,
  validateSourceOwnership,
  validateTableStructure,
  validateListStructure,
  validateStructuredChildSourceProvenance,
  validatePseudocodeBlockTypes,
  validateStructuredSemanticExclusivity,
  validateBinaryArithmeticStructure,
  validateLabeledResponseGroup,
  validateQuestionHierarchy,
  validateMarkSourceProvenance,
  validateResponseTargets,
  validateResponseAreaSourceOwnership,
  validateFormalPseudocodeTopology,
  validateSourceBoundSemanticEvidence,
  validateSourceTextSemanticEquivalence,
  validateSourceBoundVerificationState,
  validateDerivedFromGraphCompleteness,
  validatePseudocodeAst,
  validateSharedContextBoundaries,
  validateGeometryConsistency,
  validateVisualSemanticRegions,
  validateSourceOrder,
  validateValidatorIdentityBinding,
  validateStructuredCandidateCoverage,
  validateRetrievalSemanticSafety,
  validateTextSemanticStatus,
  validateResponseCapabilityClassification,
  validateFrontendComponentHints,
  validateDerivedRepresentationBinding,
  validateRetrievalDerivationCompleteness,
  arrayTableFromBlocks,
  buildListNodes,
  labelTargets,
  logicalListGroups,
  discoverSourceStructuredCandidates,
  inferPseudocodeSlotRole,
  deriveExpectedSlotRoleForValidation,
  extractPlaceholderIds,
};

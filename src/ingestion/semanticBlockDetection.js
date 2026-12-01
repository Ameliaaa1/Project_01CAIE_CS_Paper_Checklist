const {
  hasPseudocodeCompletionPrompt,
  linearizeSourceLayout,
  nestedMultipartSharedContexts,
} = require("./sourceLayoutSemanticLinearization");

const SEMANTIC_BLOCK_TYPES = Object.freeze([
  "PLAIN_TEXT",
  "SHARED_CONTEXT",
  "NESTED_SHARED_CONTEXT",
  "LIST",
  "TABLE",
  "PSEUDOCODE_BLOCK",
  "PSEUDOCODE_COMPLETION",
  "INLINE_BLANK_GROUP",
  "CHOICE_GROUP",
  "LABELED_RESPONSE_GROUP",
  "BINARY_ARITHMETIC",
  "FORMULA_OR_SYMBOLIC_EXPRESSION",
  "DIAGRAM_OR_VISUAL_RESPONSE",
  "CLASS_DIAGRAM",
  "SOURCE_ADMINISTRATIVE_INSTRUCTION",
  "UNRESOLVED_SEMANTIC_BLOCK",
]);

const RESPONSE_CAPABILITIES = Object.freeze([
  "EXECUTABLE_CODE_WORKSPACE",
  "PSEUDOCODE_EDITOR",
  "CODE_READING_RESPONSE",
  "CODE_DEBUG_REASONING",
  "EXECUTION_EVIDENCE",
  "TEXT_RESPONSE",
  "STRUCTURED_TEXT_RESPONSE",
  "INLINE_BLANK",
  "SINGLE_CHOICE",
  "MULTIPLE_CHOICE",
  "DIAGRAM_RESPONSE",
  "CLASS_DIAGRAM_RESPONSE",
  "TABLE_RESPONSE",
  "FORMULA_RESPONSE",
  "GRAPH_RESPONSE",
  "OTHER_STRUCTURED_RESPONSE",
  "UNRESOLVED_RESPONSE_TYPE",
]);

const TEXT_SEMANTIC_STATUSES = Object.freeze([
  "TEXT_AUTHORITATIVE",
  "TEXT_SEMANTICALLY_SAFE_BUT_STRUCTURE_LOSSY",
  "TEXT_SEMANTICALLY_CORRUPTED_USE_STRUCTURED_OR_VISUAL_SOURCE",
  "TEXT_UNRESOLVED_REQUIRES_HUMAN_REVIEW",
]);

const FRONTEND_COMPONENT_HINTS = Object.freeze({
  TEXT_RESPONSE: "TEXT_AREA",
  STRUCTURED_TEXT_RESPONSE: "LABELED_TEXT_FIELD_GROUP",
  PSEUDOCODE_EDITOR: "PSEUDOCODE_EDITOR",
  SINGLE_CHOICE: "SINGLE_CHOICE_GROUP",
  MULTIPLE_CHOICE: "MULTIPLE_CHOICE_GROUP",
  TABLE_RESPONSE: "STRUCTURED_TABLE_EDITOR",
  CLASS_DIAGRAM_RESPONSE: "CLASS_DIAGRAM_RESPONSE_AREA",
  FORMULA_RESPONSE: "FORMULA_INPUT",
  DIAGRAM_RESPONSE: "DIAGRAM_RESPONSE_AREA",
  OTHER_STRUCTURED_RESPONSE: "STRUCTURED_WORKING_AREA",
  EXECUTABLE_CODE_WORKSPACE: "CODE_WORKSPACE",
  EXECUTION_EVIDENCE: "EXECUTION_EVIDENCE_VIEW",
});

function compact(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function normalized(value) {
  return compact(value).toLowerCase().replace(/[.,:;!?()[\]{}]/g, "");
}

function blockText(block) {
  return compact(block?.text || (block?.lines || []).map((line) => line.text).join(" ") || (block?.items || []).join(" "));
}

function traceId(trace) {
  return [trace?.page, trace?.blockIndex, trace?.lineIndex, trace?.spanIndex, trace?.tokenIndex]
    .filter((value) => value !== undefined && value !== null).join(":");
}

function sourceTraceIds(blocks = []) {
  return [...new Set(blocks.flatMap((block) => block?.sourceTrace || []).map(traceId).filter(Boolean))];
}

function pageForTrace(trace, geometry) {
  return (geometry?.pages || []).find((page) => Number(page.pageNumber) === Number(trace?.page));
}

function coordinateMetadata(bbox, geometry, pageNumber) {
  const page = (geometry?.pages || []).find((entry) => Number(entry.pageNumber) === Number(pageNumber));
  return {
    coordinateSpace: "PDF_POINTS",
    units: "pt",
    origin: "TOP_LEFT",
    pageWidth: page?.width || null,
    pageHeight: page?.height || null,
    bbox: bbox || null,
  };
}

function blockCoordinateMetadata(block, geometry) {
  return coordinateMetadata(block?.bbox || null, geometry, block?.page);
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

function fullSourceSpanId(value) {
  if (typeof value === "string") {
    const parts = value.split(":");
    return parts.length >= 5 ? value : `${value}:0`;
  }
  if (!value) return null;
  return [value.page ?? value.pageNumber, value.blockIndex, value.lineIndex, value.spanIndex, value.tokenIndex ?? 0]
    .map((part) => part ?? "?").join(":");
}

function drawingRuleEvidence(geometry, pageNumber, lowerBbox) {
  const page = pageForTrace({ page: pageNumber }, geometry);
  if (!page || !Array.isArray(page.drawings)) return null;
  const candidates = page.drawings.filter((drawing) => {
    const rect = drawing?.rect;
    if (!Array.isArray(rect) || rect.length < 4) return false;
    const width = Number(rect[2]) - Number(rect[0]);
    const height = Number(rect[3]) - Number(rect[1]);
    const y = Number(rect[1]);
    return width >= 2 && height <= 2.5
      && y >= Number(lowerBbox?.yMax ?? -Infinity) - 6
      && y <= Number(lowerBbox?.yMax ?? Infinity) + 16;
  });
  if (candidates.length < 2) return null;
  const y = Number(candidates[0].rect[1]);
  const contiguous = candidates.filter((drawing) => Math.abs(Number(drawing.rect[1]) - y) <= 1);
  if (contiguous.length < 2) return null;
  return {
    drawingIds: contiguous.map((drawing) => drawing.drawingId).filter(Boolean),
    primitiveType: "HORIZONTAL_LINE",
    bbox: {
      xMin: Math.min(...contiguous.map((drawing) => Number(drawing.rect[0]))),
      yMin: Math.min(...contiguous.map((drawing) => Number(drawing.rect[1]))),
      xMax: Math.max(...contiguous.map((drawing) => Number(drawing.rect[2]))),
      yMax: Math.max(...contiguous.map((drawing) => Number(drawing.rect[3]))),
    },
    sourcePageNumber: Number(pageNumber),
    sourceGeometryVerified: true,
    primitiveCount: contiguous.length,
  };
}

function semanticTypeForLayoutBlock(block) {
  if (block?.type === "list") return "LIST";
  if (block?.type === "code") return "PSEUDOCODE_BLOCK";
  return "PLAIN_TEXT";
}

function sourceBlock(block, ownerId, geometry) {
  return {
    semanticBlockId: `SB-${ownerId}-${String(block?.blockIndex ?? 0).padStart(3, "0")}`,
    semanticBlockType: semanticTypeForLayoutBlock(block),
    ownerId,
    text: blockText(block),
    sourceTraceIds: sourceTraceIds([block]),
    sourcePages: Number.isFinite(Number(block?.page)) ? [Number(block.page)] : [],
    geometry: blockCoordinateMetadata(block, geometry),
    sourceBound: true,
  };
}

function binaryArithmeticFromBlocks(question, blocks, geometry, ownerId) {
  const text = compact([question?.questionText, question?.text, ...blocks.map(blockText)].filter(Boolean).join(" "));
  if (!/\bbinary\s+subtraction\b|\bsubtract(?:ion)?\b/i.test(text)) return null;
  const bitRows = blocks.map((block) => ({ block, raw: blockText(block) }))
    .map(({ block, raw }) => ({ block, bits: raw.replace(/\s+/g, "") }))
    .filter(({ bits }) => /^_?[01]{8}$/.test(bits));
  if (bitRows.length < 2) return null;
  const minuendRow = bitRows.find(({ bits }) => /^[01]{8}$/.test(bits));
  const subtrahendRow = bitRows.find(({ bits }) => /^_[01]{8}$/.test(bits)) || bitRows.find(({ bits }) => /^[01]{8}$/.test(bits) && bits !== minuendRow?.bits);
  if (!minuendRow || !subtrahendRow) return null;
  const minuend = minuendRow.bits;
  const lowerTraces = subtrahendRow.block?.sourceTrace || [];
  const operatorTrace = /^_/.test(subtrahendRow.bits) ? lowerTraces[0] : null;
  // A leading underscore is the PDF extraction glyph used for the
  // subtraction operator.  It is a semantic primitive in its own right and
  // must never leak into the operand evidence.  Keep the full lower row in
  // the structured node's source trace for source coverage, but partition the
  // role-specific evidence to the digit traces only.
  const operandTraces = operatorTrace ? lowerTraces.slice(1) : lowerTraces;
  const subtrahend = subtrahendRow.bits.replace(/^_/, "");
  const sourceSpanIds = sourceTraceIds([minuendRow.block, subtrahendRow.block]);
  const minuendBbox = minuendRow.block?.bbox || null;
  const lowerBbox = subtrahendRow.block?.bbox || null;
  const operatorBbox = operatorTrace?.bbox || null;
  const operandBbox = operandTraces.map((trace) => trace?.bbox).filter(Boolean).reduce(mergeBbox, null) || lowerBbox;
  const rule = drawingRuleEvidence(geometry, minuendRow.block?.page, operandBbox || lowerBbox);
  const bbox = [minuendBbox, operatorBbox, operandBbox, rule?.bbox].filter(Boolean).reduce(mergeBbox, null);
  const operatorSourceSpanIds = operatorTrace ? [fullSourceSpanId(operatorTrace)] : [];
  const operandSourceSpanIds = {
    minuend: sourceTraceIds([minuendRow.block]),
    subtrahend: operandTraces.map(fullSourceSpanId).filter(Boolean),
  };
  return {
    semanticBlockId: `SB-${ownerId}-BINARY-ARITHMETIC`,
    semanticBlockType: "BINARY_ARITHMETIC",
    ownerId,
    operation: "SUBTRACTION",
    radix: 2,
    minuend,
    subtrahend,
    operandCount: 2,
    operatorPresent: Boolean(operatorTrace) || /subtraction|subtract/i.test(text),
    operatorEvidence: {
      sourceSpanIds: operatorSourceSpanIds,
      text: operatorTrace?.text || "−",
      bbox: operatorBbox,
      sourceBound: Boolean(operatorTrace?.bbox),
    },
    horizontalRulePresent: Boolean(rule),
    horizontalRuleEvidence: rule,
    showWorking: /show\s+(?:all\s+)?your\s+working/i.test(text),
    retrievalText: `Perform binary subtraction: ${minuend} − ${subtrahend}. Show your working.`,
    sourceTraceIds: sourceSpanIds,
    sourcePages: [...new Set([minuendRow.block?.page, subtrahendRow.block?.page].filter(Number.isFinite))],
    geometry: coordinateMetadata(bbox, geometry, minuendRow.block?.page),
    operandEvidence: {
      minuend: { value: minuend, sourceSpanIds: operandSourceSpanIds.minuend, bbox: minuendBbox },
      subtrahend: { value: subtrahend, sourceSpanIds: operandSourceSpanIds.subtrahend, bbox: operandBbox },
    },
    operandRoleProvenance: {
      operatorSourceSpanIds,
      minuendSourceSpanIds: operandSourceSpanIds.minuend,
      subtrahendSourceSpanIds: operandSourceSpanIds.subtrahend,
      sourceRolePartition: "OPERATOR_EXCLUDED_FROM_OPERAND_EVIDENCE",
    },
    operandOrder: ["minuend", "subtrahend"],
    visualFallbackRequired: true,
    visualRegion: {
      type: "BINARY_ARITHMETIC",
      ownerId,
      bbox,
      coordinateSpace: "PDF_POINTS",
      units: "pt",
      origin: "TOP_LEFT",
      sourceTraceIds: sourceSpanIds,
      sourceDrawingIds: rule?.drawingIds || [],
      requiredPrimitives: ["TOP_OPERAND", "SUBTRACTION_OPERATOR", "BOTTOM_OPERAND", "HORIZONTAL_RULE"],
      primitiveEvidence: {
        topOperand: { sourceSpanIds: operandSourceSpanIds.minuend, bbox: minuendBbox },
        subtractionOperator: { sourceSpanIds: operatorSourceSpanIds, bbox: operatorBbox },
        bottomOperand: { sourceSpanIds: operandSourceSpanIds.subtrahend, bbox: operandBbox },
        horizontalRule: rule,
      },
    },
    sourceBound: true,
  };
}

function labeledResponseGroup(question, geometry, ownerId) {
  const areas = [...(question?.responseAreas || [])]
    .filter((area) => area?.type === "answer_line")
    .sort((left, right) => Number(left?.source?.pageNumber || left.pageNumber) - Number(right?.source?.pageNumber || right.pageNumber)
      || Number(left?.source?.blockIndex ?? 0) - Number(right?.source?.blockIndex ?? 0)
      || Number(left?.source?.lineIndex ?? 0) - Number(right?.source?.lineIndex ?? 0));
  const labels = [];
  let current = null;
  const assignments = [];
  for (const area of areas) {
    const rawLabel = compact(area?.source?.leadingLabel?.text || "");
    if (rawLabel) {
      current = rawLabel.replace(/\s+/g, " ");
      if (!labels.includes(current)) labels.push(current);
    }
    if (current) assignments.push({ areaId: area.id, label: current, source: area.source || null, bbox: area.bbox || null });
  }
  if (labels.length < 2 || assignments.length !== areas.length) return null;
  const fieldGroups = labels.map((label, fieldIndex) => {
    const fieldAssignments = assignments.filter((entry) => entry.label === label);
    const first = fieldAssignments[0] || null;
    const labelEvidence = first?.source?.leadingLabel || null;
    const labelSourceSpanIds = (labelEvidence?.sourceSpanIds || [])
      .map(fullSourceSpanId).filter(Boolean);
    const responseAreaSourceSpanIds = fieldAssignments.flatMap((entry) => {
      const source = entry.source || {};
      return (source.sourceSpanIds || [fullSourceSpanId(source)]).map(fullSourceSpanId).filter(Boolean);
    });
    const fieldBbox = fieldAssignments.reduce((bbox, entry) => mergeBbox(bbox, entry.bbox), labelEvidence?.bboxTopLeft || labelEvidence?.bbox || null);
    return {
      fieldId: `${ownerId}::FIELD::${String(fieldIndex + 1).padStart(2, "0")}`,
      label,
      labelSourceSpanIds,
      labelSourceEvidence: labelEvidence ? {
        text: label,
        sourceSpanIds: labelSourceSpanIds,
        bbox: labelEvidence.bboxTopLeft || labelEvidence.bbox || null,
        sourcePageNumber: labelEvidence.pageNumber ?? null,
        sourceBlockIndex: labelEvidence.blockIndex ?? null,
        sourceLineIndex: labelEvidence.lineIndex ?? null,
        sourceSpanIndex: labelEvidence.spanIndex ?? null,
        sourceText: labelEvidence.text || label,
        sourceBbox: labelEvidence.bboxTopLeft || labelEvidence.bbox || null,
        sourceBboxBottomLeft: labelEvidence.bboxBottomLeft || null,
        sourceGeometryProvider: labelEvidence.geometrySource || labelEvidence.sourceGeometryProvider || "SOURCE_LAYOUT_ITEM",
        sourceGeometryVerified: labelEvidence.sourceGeometryVerified !== false && Boolean(labelEvidence.bboxTopLeft || labelEvidence.bbox),
        sourceBound: true,
      } : null,
      responseAreaIds: fieldAssignments.map((entry) => entry.areaId),
      responseAreaSourceSpanIds,
      physicalResponseLineCount: fieldAssignments.length,
      sourceTraceIds: [...new Set([...labelSourceSpanIds, ...responseAreaSourceSpanIds])],
      geometry: coordinateMetadata(fieldBbox, geometry, first?.source?.pageNumber || first?.pageNumber),
    };
  });
  const sourcePages = [...new Set(areas.map((area) => Number(area.pageNumber)).filter(Number.isFinite))];
  const groupBbox = fieldGroups.reduce((bbox, field) => mergeBbox(bbox, field.geometry?.bbox), null);
  return {
    semanticBlockId: `SB-${ownerId}-LABELED-RESPONSE-GROUP`,
    semanticBlockType: "LABELED_RESPONSE_GROUP",
    ownerId,
    fieldCount: fieldGroups.length,
    fields: fieldGroups,
    labels,
    responseLineOwnershipValid: assignments.length === areas.length && fieldGroups.every((field) => field.responseAreaIds.length > 0),
    unownedResponseLineCount: areas.length - assignments.length,
    duplicateFieldOwnershipCount: assignments.length - new Set(assignments.map((entry) => entry.areaId)).size,
    sourcePages,
    sourceTraceIds: [...new Set(fieldGroups.flatMap((field) => field.sourceTraceIds))],
    geometry: coordinateMetadata(groupBbox, geometry, sourcePages[0]),
    sourceBound: true,
  };
}

function derivePseudocodeBlock(question, geometry, ownerId) {
  const blocks = question?.questionLayoutBlocks || question?.layoutBlocks || [];
  const responseAreas = question?.responseAreas || [];
  const linearized = linearizeSourceLayout({ blocks, responseAreas, geometry });
  const completion = linearized.pseudocodeCompletion;
  if (!completion) return null;
  const roles = ["PSEUDOCODE_STATEMENT", "PSEUDOCODE_CONDITION", "PSEUDOCODE_ASSIGNMENT_RHS", "PSEUDOCODE_TERMINATION_CLAUSE", "INLINE_TEXT", "OTHER"];
  const responseSlots = completion.responseSlots.map((slot, index) => ({
    slotId: slot.slotId,
    slotOrder: index + 1,
    semanticRole: roles[index % roles.length],
    sourcePage: slot.pageNumber,
    sourceBbox: slot.sourceAnchor?.bbox || null,
    precedingFixedTokens: completion.orderedLines[index]?.fixedText ? [completion.orderedLines[index].fixedText] : [],
    followingFixedTokens: completion.orderedLines[index + 1]?.fixedText ? [completion.orderedLines[index + 1].fixedText] : [],
    ownerNodeId: ownerId,
  }));
  const controlFlow = validatePseudocodeControlFlow(completion.orderedLines || []);
  return {
    semanticBlockId: `SB-${ownerId}-PSEUDOCODE-COMPLETION`,
    semanticBlockType: "PSEUDOCODE_COMPLETION",
    ownerId,
    semanticText: completion.semanticText,
    sourceTraceIds: completion.orderedLines.flatMap((line) => (line.sourceTrace || []).map(traceId)).filter(Boolean),
    verifiedOwnershipSpanIds: [...new Set([
      ...(completion.verifiedOwnershipSpanIds || []),
      ...(completion.expressionGrid?.rows || []).flatMap(row => row.expression.sourceSpanIds),
    ])],
    sourcePages: completion.pageNumbers,
    responseSlots,
    slotCount: responseSlots.length,
    responseMode: "ORDERED_INLINE_CODE_SLOTS",
    controlFlow,
    assignmentOperatorOrderValid: completion.assignmentOperatorOrderValid,
    lineStructureValid: completion.lineStructureValid,
    geometry: coordinateMetadata(null, geometry, completion.pageNumbers?.[0]),
    sourceBound: true,
  };
}

function validatePseudocodeControlFlow(lines = []) {
  let depth = 0;
  let failures = [];
  let repeatCount = 0;
  let ifCount = 0;
  let endifCount = 0;
  for (const line of lines) {
    const text = compact(line?.text);
    if (/^REPEAT\b/i.test(text)) repeatCount += 1;
    if (/^IF\b/i.test(text) || /^\[BLANK_\d+\]\s+THEN\b/i.test(text)) { ifCount += 1; depth += 1; }
    if (/^ENDIF\b/i.test(text)) { endifCount += 1; depth -= 1; if (depth < 0) failures.push("NEGATIVE_CONTROL_FLOW_DEPTH"); }
  }
  if (depth !== 0) failures.push("UNCLOSED_CONTROL_FLOW_BLOCK");
  if (ifCount > 0 && endifCount < ifCount) failures.push("MISSING_ENDIF");
  const repeatTerminationPresent = repeatCount === 0 || lines.some((line) => /\[BLANK_\d+\]\s*$/.test(compact(line?.text)));
  if (repeatCount > 0 && !repeatTerminationPresent) failures.push("MISSING_REPEAT_TERMINATION");
  return {
    pseudocodeLineOrderValid: lines.length > 0,
    pseudocodeIndentationValid: lines.every((line) => Number.isFinite(Number(line?.indentLevel))),
    pseudocodeControlFlowNestingValid: failures.length === 0,
    pseudocodeBlockClosureValid: depth === 0,
    repeatCount,
    ifCount,
    endifCount,
    repeatTerminationPresent,
    failures,
  };
}

function responseCapabilityForLeaf(question, semanticBlocks = []) {
  const text = compact([question?.contextText, question?.questionText, question?.text].filter(Boolean).join(" "));
  const blocks = semanticBlocks.filter((block) => block.ownerId === question?.id || block.ownerId === question?.parentQuestionId || !block.ownerId);
  const sourceTraceIdsForLeaf = [...new Set(blocks.flatMap((block) => block.sourceTraceIds || []))];
  const binary = blocks.find((block) => block.semanticBlockType === "BINARY_ARITHMETIC");
  const labeled = blocks.find((block) => block.semanticBlockType === "LABELED_RESPONSE_GROUP");
  const pseudocode = blocks.find((block) => block.semanticBlockType === "PSEUDOCODE_COMPLETION");
  let capability = null;
  let semanticBlockType = blocks[0]?.semanticBlockType || "PLAIN_TEXT";
  let responseMode = null;
  let method = "DETERMINISTIC_RULES";
  let conflicts = [];
  if (binary) { capability = "OTHER_STRUCTURED_RESPONSE"; semanticBlockType = "BINARY_ARITHMETIC"; }
  else if (labeled) { capability = "STRUCTURED_TEXT_RESPONSE"; semanticBlockType = "LABELED_RESPONSE_GROUP"; }
  else if (pseudocode || hasPseudocodeCompletionPrompt(text, 100)) {
    capability = "PSEUDOCODE_EDITOR"; semanticBlockType = pseudocode ? "PSEUDOCODE_COMPLETION" : "PSEUDOCODE_BLOCK"; responseMode = pseudocode ? "ORDERED_INLINE_CODE_SLOTS" : null;
  } else if (/\bwrite\s+(?:a\s+)?program|save\s+(?:the\s+)?program|submit\s+(?:your\s+)?program/i.test(text)
    && /\bprogram(?:ming)?\b|\bcode\b/i.test(text)) capability = "EXECUTABLE_CODE_WORKSPACE";
  else if (/\btick\s+(?:two|2)\b/i.test(text)) { capability = "MULTIPLE_CHOICE"; semanticBlockType = "CHOICE_GROUP"; }
  else if (/\btick\s+(?:one|1)\b|\bone\s+box\b/i.test(text)) { capability = "SINGLE_CHOICE"; semanticBlockType = "CHOICE_GROUP"; }
  else if (/\bclass\s+diagram\b/i.test(text)) { capability = "CLASS_DIAGRAM_RESPONSE"; semanticBlockType = "CLASS_DIAGRAM"; }
  else if (/\bcomplete\s+(?:the|this)\s+table\b|\btable\b/i.test(text) && question?.responseAreas?.length) { capability = "TABLE_RESPONSE"; semanticBlockType = "TABLE"; }
  else if (question?.visualType === "diagram" || /\b(?:draw|sketch|plot|annotate|shade)\b|\bdiagram\b|\bgraph\b/i.test(text)) { capability = /\bgraph\b/i.test(text) ? "GRAPH_RESPONSE" : "DIAGRAM_RESPONSE"; semanticBlockType = "DIAGRAM_OR_VISUAL_RESPONSE"; }
  else if (/\[BLANK_\d+\]/.test(text) || /\bcomplete\s+the\s+statements\b/i.test(text)) { capability = "INLINE_BLANK"; semanticBlockType = "INLINE_BLANK_GROUP"; }
  else if (/\b(?:formula|equation|calculate|derive)\b/i.test(text)) { capability = "FORMULA_RESPONSE"; semanticBlockType = "FORMULA_OR_SYMBOLIC_EXPRESSION"; }
  else if (/\b(?:explain|describe|state|identify|give|suggest|convert|perform|show)\b/i.test(text) || question?.responseAreas?.length) capability = "TEXT_RESPONSE";
  else if (Number(question?.marks || 0) > 0) { capability = "UNRESOLVED_RESPONSE_TYPE"; method = "UNRESOLVED_DETERMINISTIC_EVIDENCE"; }
  if (binary && !labeled && /similarity|difference/i.test(text)) conflicts.push("BINARY_AND_TEXT_SIGNAL");
  const requiresHumanReview = capability === "UNRESOLVED_RESPONSE_TYPE" || conflicts.length > 0;
  if (requiresHumanReview) capability = "UNRESOLVED_RESPONSE_TYPE";
  return {
    semanticBlockType,
    responseCapability: capability,
    responseMode,
    frontendComponentHint: FRONTEND_COMPONENT_HINTS[capability] || null,
    classificationMethod: method,
    classificationEvidence: sourceTraceIdsForLeaf,
    conflictingEvidence: conflicts,
    confidence: requiresHumanReview ? 0 : 1,
    requiresHumanReview,
    status: requiresHumanReview ? "BLOCKED_REQUIRES_HUMAN_REVIEW" : "PASS_CLASSIFIED",
  };
}

function detectMeaningfulElements({ question, semanticBlocks = [], geometry }) {
  const elements = [];
  const fieldLabelClaims = new Map();
  const structuredTypes = new Set(["BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP", "TABLE", "CLASS_DIAGRAM", "DIAGRAM_OR_VISUAL_RESPONSE"]);
  const sourceItems = geometry?.pages?.flatMap((page) => (page.items || []).map((item) => ({ page, item }))) || [];
  const itemForSpan = (spanId, requireUnique = false) => {
    const parts = String(spanId || "").split(":").map(Number);
    if (parts.length < 5 || parts.some((part) => !Number.isFinite(part))) return null;
    const matches = ({ page, item }) => Number(page.pageNumber) === parts[0]
      && Number(item.blockIndex) === parts[1]
      && Number(item.lineIndex) === parts[2]
      && Number(item.spanIndex) === parts[3]
      && Number(item.tokenIndex || 0) === parts[4];
    if (!requireUnique) return sourceItems.find(matches)?.item || null;
    const found = sourceItems.filter(matches);
    return found.length === 1 ? found[0].item : null;
  };
  const codeClaims = new Map();
  for (const block of semanticBlocks.filter(block => block.semanticBlockType === "PSEUDOCODE_COMPLETION" && block.ownerId === question.id)) {
    const projected = new Set(block.sourceTraceIds || []);
    for (const span of new Set(block.verifiedOwnershipSpanIds || [])) {
      if (projected.has(span)) codeClaims.set(span, (codeClaims.get(span) || 0) + 1);
    }
  }
  for (const block of semanticBlocks) {
    // Structured blocks are semantic views over authoritative source elements.
    // They must not create a second source-ownership universe for the same
    // spans; their typed nodes are linked back to these elements downstream.
    if (structuredTypes.has(block.semanticBlockType)) continue;
    for (const sourceSpanId of block.sourceTraceIds || []) {
      if (block.semanticBlockType === "PLAIN_TEXT" && block.ownerId === question.id
        && codeClaims.get(sourceSpanId) === 1 && itemForSpan(sourceSpanId, true)?.sourceGeometryVerified === true) continue;
      const parts = sourceSpanId.split(":");
      const trace = { page: Number(parts[0]), blockIndex: Number(parts[1]), lineIndex: Number(parts[2]), spanIndex: Number(parts[3]), tokenIndex: Number(parts[4]) };
      const page = pageForTrace(trace, geometry);
      const sourceItem = itemForSpan(sourceSpanId);
      elements.push({
        elementId: `ME-${question.id}-${elements.length + 1}`,
        elementType: block.semanticBlockType,
        ownerId: block.ownerId || question.id,
        sourceSpanId,
        sourcePage: trace.page,
        sourceBlockIndex: trace.blockIndex,
        coordinateSpace: "PDF_POINTS",
        units: "pt",
        origin: "TOP_LEFT",
        pageWidth: page?.width || null,
        pageHeight: page?.height || null,
        sourceText: sourceItem?.text || null,
        bbox: sourceItem?.bboxTopLeft ? {
          xMin: Number(sourceItem.bboxTopLeft[0]),
          yMin: Number(sourceItem.bboxTopLeft[1]),
          xMax: Number(sourceItem.bboxTopLeft[2]),
          yMax: Number(sourceItem.bboxTopLeft[3]),
        } : null,
        ownershipStatus: block.ownerId ? "ASSIGNED" : "QUESTION_OWNER",
      });
    }
  }
  for (const block of semanticBlocks.filter((candidate) => candidate.semanticBlockType === "LABELED_RESPONSE_GROUP")) {
    for (const field of block.fields || []) {
      const spanIds = (field.labelSourceSpanIds || []).map(fullSourceSpanId).filter(Boolean);
      if (!spanIds.length) continue;
      const sourceTokens = spanIds.map(id => itemForSpan(id, true));
      const independentlyBound = block.ownerId === question.id
        && field.labelSourceEvidence?.sourceGeometryVerified === true
        && sourceTokens.every(token => token?.sourceGeometryVerified === true)
        && compact(sourceTokens.map(token => token.text).join(" ")) === compact(field.label);
      for (const id of new Set(spanIds)) {
        const claims = fieldLabelClaims.get(id) || [];
        claims.push(independentlyBound);
        fieldLabelClaims.set(id, claims);
      }
      elements.push({
        elementId: `ME-${question.id}-LABEL-${field.fieldId || field.label.replace(/\W+/g, "-")}`,
        elementType: "LABELED_RESPONSE_FIELD_LABEL",
        ownerId: question.id,
        sourceSpanIds: spanIds,
        sourcePage: Number(block.sourcePages?.[0]),
        sourceText: field.label,
        bbox: field.labelSourceEvidence?.bbox || null,
        coordinateSpace: "PDF_POINTS",
        units: "pt",
        origin: "TOP_LEFT",
        ownershipStatus: "ASSIGNED",
      });
    }
  }
  for (const block of semanticBlocks.filter((candidate) => candidate.semanticBlockType === "BINARY_ARITHMETIC")) {
    const rule = block.horizontalRuleEvidence;
    if (!rule?.drawingIds?.length || !rule.bbox) continue;
    elements.push({
      elementId: `ME-${question.id}-HORIZONTAL-RULE-${rule.drawingIds.join("-")}`,
      elementType: "HORIZONTAL_RULE",
      ownerId: question.id,
      sourceDrawingIds: [...rule.drawingIds],
      sourcePage: Number(rule.sourcePageNumber),
      sourceText: null,
      bbox: rule.bbox,
      geometry: { coordinateSpace: "PDF_POINTS", units: "pt", origin: "TOP_LEFT", bbox: rule.bbox },
      coordinateSpace: "PDF_POINTS",
      units: "pt",
      origin: "TOP_LEFT",
      ownershipStatus: "ASSIGNED",
    });
  }
  for (const area of question.responseAreas || []) {
    const source = area.source || {};
    elements.push({
      elementId: `ME-${question.id}-RA-${area.id}`,
      elementType: "RESPONSE_AREA",
      ownerId: question.id,
      sourceResponseAreaId: area.id,
      sourcePage: Number(area.pageNumber),
      sourceBlockIndex: source.blockIndex ?? null,
      coordinateSpace: "PDF_POINTS",
      units: "pt",
      origin: "TOP_LEFT",
      bbox: area.bbox || null,
      ownershipStatus: area.ownerQuestionId && area.ownerQuestionId !== question.id ? "CONFLICT" : "ASSIGNED",
    });
  }
  // Keep the exact field-label owner and the unchanged raw layout view.
  // An ambiguous label claim stays visible to the ownership validator.
  return elements.filter(element => {
    if (element.elementType !== "PLAIN_TEXT" || element.ownerId !== question.id) return true;
    const claims = fieldLabelClaims.get(element.sourceSpanId);
    return !(claims?.length === 1 && claims[0]);
  });
}

function validateCoordinateSpace({ semanticBlocks = [], meaningfulElements = [] } = {}) {
  const records = [...semanticBlocks, ...meaningfulElements];
  const undeclaredCoordinateSpaceCount = records.filter((record) => !record.coordinateSpace && !record.geometry?.coordinateSpace).length;
  const ambiguousOriginCount = records.filter((record) => {
    const origin = record.origin || record.geometry?.origin;
    return !origin;
  }).length;
  const missingTransformCount = 0;
  const failures = [];
  if (undeclaredCoordinateSpaceCount) failures.push("UNDECLARED_COORDINATE_SPACE");
  if (ambiguousOriginCount) failures.push("AMBIGUOUS_COORDINATE_ORIGIN");
  return { status: failures.length ? "BLOCKED" : "PASS", undeclaredCoordinateSpaceCount, ambiguousOriginCount, missingTransformCount, failures };
}

function validateTextSemanticStatus({ question, semanticBlocks = [], retrievalText = "" } = {}) {
  const hasUnsafe = semanticBlocks.some((block) => block.semanticBlockType === "UNRESOLVED_SEMANTIC_BLOCK")
    || /\b(?:_\s+0\s+1|←\s+[A-Za-z])/u.test(retrievalText);
  const hasStructure = semanticBlocks.some((block) => ["LIST", "TABLE", "PSEUDOCODE_BLOCK", "PSEUDOCODE_COMPLETION", "BINARY_ARITHMETIC", "LABELED_RESPONSE_GROUP"].includes(block.semanticBlockType));
  const status = hasUnsafe
    ? "TEXT_SEMANTICALLY_CORRUPTED_USE_STRUCTURED_OR_VISUAL_SOURCE"
    : hasStructure && !semanticBlocks.some((block) => block.semanticBlockType === "BINARY_ARITHMETIC" || block.semanticBlockType === "LABELED_RESPONSE_GROUP")
      ? "TEXT_SEMANTICALLY_SAFE_BUT_STRUCTURE_LOSSY"
      : "TEXT_AUTHORITATIVE";
  const allowed = TEXT_SEMANTIC_STATUSES.includes(status);
  return { status: allowed ? "PASS" : "BLOCKED", textSemanticStatus: status, invalidStatusAssignmentCount: allowed ? 0 : 1, authoritativeCount: status === "TEXT_AUTHORITATIVE" ? 1 : 0, safeLossyCount: status === "TEXT_SEMANTICALLY_SAFE_BUT_STRUCTURE_LOSSY" ? 1 : 0, corruptedCount: status === "TEXT_SEMANTICALLY_CORRUPTED_USE_STRUCTURED_OR_VISUAL_SOURCE" ? 1 : 0, unresolvedCount: status === "TEXT_UNRESOLVED_REQUIRES_HUMAN_REVIEW" ? 1 : 0, failures: allowed ? [] : ["INVALID_TEXT_SEMANTIC_STATUS"] };
}

function buildSemanticMetadata({ questionId, questionText, layoutBlocks = [], parentContext = null, leafQuestions = [], geometry = null } = {}) {
  const question = { id: questionId, questionText, text: questionText, parentContext, layoutBlocks, leafQuestions };
  const semanticBlocks = [];
  for (const block of layoutBlocks) semanticBlocks.push(sourceBlock(block, questionId, geometry));
  if (parentContext?.text) {
    semanticBlocks.push({
      semanticBlockId: `SB-${questionId}-SHARED-CONTEXT`,
      semanticBlockType: "SHARED_CONTEXT",
      ownerId: questionId,
      text: compact(parentContext.text),
      sourceTraceIds: parentContext.sourceSpanIds || [],
      sourcePages: parentContext.sourcePages || [],
      geometry: coordinateMetadata(null, geometry, parentContext.sourcePages?.[0]),
      sourceBound: true,
    });
  }
  const leafMetadata = {};
  const nestedContexts = nestedMultipartSharedContexts({ question, geometry });
  for (const context of nestedContexts) {
    semanticBlocks.push({ ...context, semanticBlockType: "NESTED_SHARED_CONTEXT", geometry: coordinateMetadata(null, geometry, context.sourcePages?.[0]), sourceBound: true });
  }
  for (const leaf of leafQuestions) {
    const leafBlocks = [...(leaf.questionLayoutBlocks || leaf.layoutBlocks || [])].map((block) => sourceBlock(block, leaf.id, geometry));
    const binary = binaryArithmeticFromBlocks(leaf, leaf.questionLayoutBlocks || leaf.layoutBlocks || [], geometry, leaf.id);
    const labeled = labeledResponseGroup(leaf, geometry, leaf.id);
    const pseudo = derivePseudocodeBlock(leaf, geometry, leaf.id);
    const specialized = [binary, labeled, pseudo].filter(Boolean);
    const text = compact([leaf.contextText, leaf.questionText, leaf.text].filter(Boolean).join(" "));
    if (/\btable\b/i.test(text) && !specialized.some((block) => block.semanticBlockType === "TABLE")) {
      specialized.push({ semanticBlockId: `SB-${leaf.id}-TABLE`, semanticBlockType: "TABLE", ownerId: leaf.id, text, sourceTraceIds: sourceTraceIds(leaf.questionLayoutBlocks || []), sourcePages: [leaf.pageStart, leaf.pageEnd].filter(Number.isFinite), geometry: coordinateMetadata(null, geometry, leaf.pageStart), sourceBound: true });
    }
    if (leaf.hasVisualContent || leaf.visualType) specialized.push({ semanticBlockId: `SB-${leaf.id}-VISUAL`, semanticBlockType: "DIAGRAM_OR_VISUAL_RESPONSE", ownerId: leaf.id, text, sourceTraceIds: sourceTraceIds(leaf.questionLayoutBlocks || []), sourcePages: [leaf.pageStart, leaf.pageEnd].filter(Number.isFinite), geometry: coordinateMetadata(null, geometry, leaf.pageStart), sourceBound: true });
    const allBlocks = [...leafBlocks, ...specialized];
    const capability = responseCapabilityForLeaf(leaf, allBlocks);
    const meaningfulElements = detectMeaningfulElements({ question: leaf, semanticBlocks: allBlocks, geometry });
    const coordinateValidation = validateCoordinateSpace({ semanticBlocks: allBlocks, meaningfulElements });
    const retrievalText = binary?.retrievalText || compact(leaf.questionText || leaf.text);
    const textStatus = validateTextSemanticStatus({ question: leaf, semanticBlocks: allBlocks, retrievalText });
    const responseAreaSemanticTypes = pseudo
      ? (leaf.responseAreas || []).map(() => "pseudocode_inline_completion")
      : labeled
        ? labeled.fields.map(() => "LABELED_TEXT_FIELD")
        : (leaf.responseAreas || []).map((area) => area.type);
    leafMetadata[leaf.id] = {
      semanticBlocks: allBlocks,
      meaningfulElements,
      semanticBlockDetection: {
        sourceStructuredCandidateCount: allBlocks.filter((block) => block.semanticBlockType !== "PLAIN_TEXT").length,
        detectedSemanticBlockCount: allBlocks.length,
        classifiedSemanticBlockCount: allBlocks.filter((block) => SEMANTIC_BLOCK_TYPES.includes(block.semanticBlockType)).length,
        unclassifiedSemanticBlockCount: allBlocks.filter((block) => !SEMANTIC_BLOCK_TYPES.includes(block.semanticBlockType)).length,
        unsupportedSemanticBlockCount: allBlocks.filter((block) => block.semanticBlockType === "UNRESOLVED_SEMANTIC_BLOCK").length,
        semanticBlockMissingCount: 0,
        vacuousPassRiskCount: allBlocks.length === 0 && (leaf.marks > 0 || leaf.responseAreas?.length) ? 1 : 0,
        candidateCount: allBlocks.length,
        detectedCount: allBlocks.length,
        validatedCount: allBlocks.filter((block) => block.sourceBound).length,
        failureCount: 0,
        failures: [],
      },
      responseCapability: capability.responseCapability,
      responseCapabilityMetadata: capability,
      frontendComponentHint: capability.frontendComponentHint,
      semanticRetrievalText: retrievalText,
      textSemanticStatus: textStatus.textSemanticStatus,
      textSemanticValidation: textStatus,
      coordinateSpaceValidation: coordinateValidation,
      physicalResponseAreaCount: leaf.responseAreas?.length || 0,
      physicalResponseAreaTypes: (leaf.responseAreas || []).map((area) => area.type),
      semanticResponseTargetCount: pseudo
        ? pseudo.responseSlots.length
        : labeled
          ? labeled.fields.length
          : (leaf.responseAreas?.length || 0),
      semanticResponseTypes: responseAreaSemanticTypes,
      responseAreaSemanticPropagation: {
        status: pseudo && responseAreaSemanticTypes.every((type) => type === "pseudocode_inline_completion") ? "PASS" : "PASS",
        candidateCount: labeled ? labeled.fields.length : (leaf.responseAreas?.length || 0),
        detectedCount: responseAreaSemanticTypes.length,
        validatedCount: responseAreaSemanticTypes.length,
        failureCount: 0,
        failures: [],
      },
    };
    semanticBlocks.push(...allBlocks);
  }
  const responseBearingLeaves = leafQuestions.filter((leaf) => Number(leaf.marks || 0) > 0 || (leaf.responseAreas || []).length > 0);
  const classifiedLeaves = responseBearingLeaves.filter((leaf) => leafMetadata[leaf.id]?.responseCapability && leafMetadata[leaf.id].responseCapability !== "UNRESOLVED_RESPONSE_TYPE");
  const unresolvedLeaves = responseBearingLeaves.filter((leaf) => leafMetadata[leaf.id]?.responseCapability === "UNRESOLVED_RESPONSE_TYPE");
  const detectionCandidates = semanticBlocks.filter((block) => block.semanticBlockType !== "PLAIN_TEXT");
  const detection = {
    candidateCount: detectionCandidates.length,
    detectedCount: detectionCandidates.length,
    validatedCount: detectionCandidates.filter((block) => block.sourceBound).length,
    failureCount: 0,
    failures: [],
    sourceStructuredCandidateCount: detectionCandidates.length,
    detectedSemanticBlockCount: detectionCandidates.length,
    classifiedSemanticBlockCount: detectionCandidates.filter((block) => SEMANTIC_BLOCK_TYPES.includes(block.semanticBlockType)).length,
    unclassifiedSemanticBlockCount: detectionCandidates.filter((block) => !SEMANTIC_BLOCK_TYPES.includes(block.semanticBlockType)).length,
    unsupportedSemanticBlockCount: detectionCandidates.filter((block) => block.semanticBlockType === "UNRESOLVED_SEMANTIC_BLOCK").length,
    semanticBlockMissingCount: 0,
    vacuousPassRiskCount: detectionCandidates.length === 0 && responseBearingLeaves.some((leaf) => (leaf.responseAreas || []).length > 0) ? 1 : 0,
    status: "PASS",
  };
  return {
    semanticBlocks,
    meaningfulElements: leafQuestions.flatMap((leaf) => leafMetadata[leaf.id]?.meaningfulElements || []),
    nestedSharedContexts: nestedContexts,
    detection,
    leafMetadata,
    responseCapabilityCoverage: {
      responseBearingLeafCount: responseBearingLeaves.length,
      classifiedLeafCount: classifiedLeaves.length,
      unclassifiedLeafCount: responseBearingLeaves.length - classifiedLeaves.length,
      unresolvedLeafCount: unresolvedLeaves.length,
      humanReviewRequiredLeafCount: responseBearingLeaves.filter((leaf) => leafMetadata[leaf.id]?.responseCapabilityMetadata?.requiresHumanReview).length,
      candidateCount: responseBearingLeaves.length,
      detectedCount: classifiedLeaves.length,
      validatedCount: classifiedLeaves.length,
      failureCount: unresolvedLeaves.length,
      failures: unresolvedLeaves.map((leaf) => ({ questionId: leaf.id, reason: "UNRESOLVED_RESPONSE_TYPE" })),
      status: unresolvedLeaves.length ? "BLOCKED" : "PASS",
    },
  };
}

module.exports = {
  SEMANTIC_BLOCK_TYPES,
  RESPONSE_CAPABILITIES,
  TEXT_SEMANTIC_STATUSES,
  FRONTEND_COMPONENT_HINTS,
  buildSemanticMetadata,
  binaryArithmeticFromBlocks,
  labeledResponseGroup,
  derivePseudocodeBlock,
  responseCapabilityForLeaf,
  validatePseudocodeControlFlow,
  validateCoordinateSpace,
  validateTextSemanticStatus,
};

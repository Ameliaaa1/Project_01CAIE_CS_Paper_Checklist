const VALID_PARENT_STATUSES = new Set(["PRESENT", "NOT_APPLICABLE", "MISSING", "CONFLICT"]);
const NON_SEMANTIC_REGIONS = new Set(["barcode", "header", "footer", "margin", "answer_line", "answer_line_label", "response_area", "response_area_label", "back_matter"]);

function classifyParentApplicability({ question = {}, children = [], canonicalParent = {} } = {}) {
  const canonicalText = normalizeDisplayText(canonicalParent.text || layoutPlainText(canonicalParent.layoutBlocks));
  if (!children.length) {
    const text = canonicalText || normalizeDisplayText(question.displayText || question.questionText);
    return result(text ? "PRESENT" : "NOT_APPLICABLE", {
      hasSemanticContent: Boolean(text),
      candidateSpans: [],
      candidateText: text,
      sourcePages: pageRange(question.pageStart, question.pageEnd),
      ownershipConfidence: 1,
      classificationReason: text ? "SINGLE_PART_QUESTION_MODEL" : "EMPTY_SINGLE_PART_STRUCTURAL_CONTAINER"
    }, []);
  }

  const evidence = collectParentCandidateSpans(question, children);
  const semantic = filterNonSemanticParentSpans(evidence.candidateSpans);
  const candidateText = normalizeDisplayText(semantic.map((span) => span.text).join(" "));
  const parentSpanIds = new Set((canonicalParent.sourceSpanIds || []).map(String));
  const overlap = detectParentChildOverlap({ parentText: canonicalText, parentSpanIds, children });
  const { candidateSpans: _candidateSpans, ...markerEvidence } = evidence;
  const baseEvidence = {
    ...markerEvidence,
    candidateSpanIds: unique(semantic.map(sourceSpanId)),
    candidateSpanCount: unique(semantic.map(sourceSpanId)).length,
    candidateText,
    hasSemanticContent: hasSemanticText(candidateText),
    sourcePages: unique([...evidence.sourcePages, ...semantic.map((span) => Number(span.page || span.pageNumber)).filter(Number.isInteger)]).sort((a, b) => a - b),
    ownershipConfidence: 1
  };

  if (!evidence.questionMarkerSpanId || !evidence.firstChildMarkerSpanId) {
    return result("CONFLICT", {
      ...baseEvidence,
      ownershipConfidence: 0,
      classificationReason: "SOURCE_MARKER_EVIDENCE_INCOMPLETE",
      overlap
    }, ["PARENT_PREAMBLE_OWNERSHIP_CONFLICT", "PARENT_CLASSIFICATION_EVIDENCE_MISSING"]);
  }
  if (overlap.overlap) {
    return result("CONFLICT", {
      ...baseEvidence,
      ownershipConfidence: 0,
      classificationReason: "PARENT_CHILD_CONTENT_OVERLAP",
      overlap
    }, ["PARENT_PREAMBLE_OWNERSHIP_CONFLICT", "PARENT_CHILD_CONTENT_OVERLAP", "PARENT_CHILD_DUPLICATED_CONTEXT"]);
  }
  if (!canonicalText && canonicalParent.status === "NOT_APPLICABLE" && structuralOnlyCandidate(candidateText)) {
    return result("NOT_APPLICABLE", {
      ...baseEvidence,
      classificationReason: "STRUCTURAL_LABELS_BEFORE_DIRECT_CHILD"
    }, []);
  }
  if (!baseEvidence.hasSemanticContent) {
    if (canonicalText) {
      return result("CONFLICT", {
        ...baseEvidence,
        ownershipConfidence: 0,
        classificationReason: "CANONICAL_PARENT_WITHOUT_SOURCE_CANDIDATE"
      }, ["PARENT_PREAMBLE_OWNERSHIP_CONFLICT"]);
    }
    return result("NOT_APPLICABLE", {
      ...baseEvidence,
      classificationReason: "NO_SEMANTIC_CONTENT_BEFORE_FIRST_CHILD"
    }, []);
  }
  if (!canonicalText) {
    return result("MISSING", {
      ...baseEvidence,
      classificationReason: "SEMANTIC_SOURCE_CONTENT_MISSING_FROM_CANONICAL"
    }, ["PARENT_PREAMBLE_MISSING"]);
  }
  if (!semanticTextMatches(candidateText, canonicalText)) {
    return result("CONFLICT", {
      ...baseEvidence,
      ownershipConfidence: 0,
      classificationReason: "SOURCE_AND_CANONICAL_PARENT_DISAGREE"
    }, ["PARENT_PREAMBLE_OWNERSHIP_CONFLICT"]);
  }
  return result("PRESENT", {
    ...baseEvidence,
    classificationReason: "SEMANTIC_CONTENT_BEFORE_FIRST_CHILD"
  }, []);
}

function collectParentCandidateSpans(question = {}, children = []) {
  const spans = orderedSourceSpans(question.sourceSpans || question.sourceTrace || []);
  const explicit = question.canonicalBoundary?.boundaryEvidence;
  if (explicit?.questionMarkerSpanId && explicit?.firstChildMarkerSpanId) {
    const semanticIds = new Set((explicit.semanticSpanIds || []).map(String));
    const candidateSpans = spans.filter((span) => {
      const id = sourceSpanId(span);
      return semanticIds.has(id) && id !== String(explicit.questionMarkerSpanId);
    });
    return {
      questionMarkerSpanId: String(explicit.questionMarkerSpanId),
      firstChildMarkerSpanId: String(explicit.firstChildMarkerSpanId),
      candidateSpans,
      sourcePages: unique(spans.map((span) => Number(span.page || span.pageNumber))
        .filter(Number.isInteger)).sort((a, b) => a - b),
      childCount: children.length,
      evidenceSource: "CANONICAL_BOUNDARY_EVIDENCE",
    };
  }
  const questionNumber = String(question.questionNumber || question.sectionPath?.[0] || "").trim();
  let questionMarkerIndex = spans.findIndex((span) => isQuestionMarker(span.text, questionNumber));
  let firstChildIndex = -1;
  if (questionMarkerIndex >= 0 && hasCombinedQuestionAndChildMarker(spans[questionMarkerIndex].text, questionNumber)) {
    firstChildIndex = questionMarkerIndex;
  } else if (questionMarkerIndex >= 0) {
    firstChildIndex = spans.findIndex((span, index) => index > questionMarkerIndex && isDirectChildMarker(span.text));
  }
  if (questionMarkerIndex < 0) {
    firstChildIndex = spans.findIndex((span) => isDirectChildMarker(span.text));
  }
  const candidateSpans = questionMarkerIndex >= 0 && firstChildIndex >= questionMarkerIndex
    ? spans.slice(questionMarkerIndex + 1, firstChildIndex)
    : [];
  const pages = unique(spans.slice(Math.max(0, questionMarkerIndex), firstChildIndex >= 0 ? firstChildIndex + 1 : undefined)
    .map((span) => Number(span.page || span.pageNumber)).filter(Number.isInteger)).sort((a, b) => a - b);
  return {
    questionMarkerSpanId: questionMarkerIndex >= 0 ? sourceSpanId(spans[questionMarkerIndex]) : null,
    firstChildMarkerSpanId: firstChildIndex >= 0 ? sourceSpanId(spans[firstChildIndex]) : null,
    candidateSpans,
    sourcePages: pages,
    childCount: children.length
  };
}

function filterNonSemanticParentSpans(spans = []) {
  return spans.filter((span) => {
    const region = String(span.regionType || span.region || "content").toLowerCase();
    const text = normalizeDisplayText(span.text);
    if (!text || NON_SEMANTIC_REGIONS.has(region)) return false;
    if (/^(?:\[\d{1,2}\]|©|turn over|blank page|working space|do not write in this margin)$/i.test(text)) return false;
    if (/^(?:uc|ucles)\b/i.test(text) || /^\d{4}\/\d{2}\/[a-z]\/[a-z]\/(?:\d{2})$/i.test(text)) return false;
    return /[\p{L}\p{N}]/u.test(text);
  });
}

function detectParentChildOverlap({ parentText = "", parentSpanIds = new Set(), children = [] } = {}) {
  const normalizedParent = normalizeText(parentText);
  const textOverlapChildIds = normalizedParent.length >= 12
    ? children.filter((child) => normalizeText(child.questionText || child.text).startsWith(normalizedParent)).map((child) => child.id).filter(Boolean)
    : [];
  const overlappingSpanIds = [];
  const spanOverlapChildIds = [];
  if (parentSpanIds.size) {
    for (const child of children) {
      const childIds = explicitChildSpanIds(child);
      const shared = childIds.filter((id) => parentSpanIds.has(id));
      if (shared.length) {
        spanOverlapChildIds.push(child.id);
        overlappingSpanIds.push(...shared);
      }
    }
  }
  return {
    overlap: textOverlapChildIds.length > 0 || overlappingSpanIds.length > 0,
    textOverlapChildIds: unique(textOverlapChildIds),
    spanOverlapChildIds: unique(spanOverlapChildIds),
    overlappingSpanIds: unique(overlappingSpanIds)
  };
}

function canonicalParentCandidate(children = []) {
  const blockSequences = children.map((child) => canonicalLayoutBlocks(child.contextLayoutBlocks));
  const commonBlocks = exactCommonBlocks(blockSequences);
  if (commonBlocks.length) {
    return {
      text: layoutPlainText(commonBlocks),
      layoutBlocks: commonBlocks,
      sourcePages: unique(commonBlocks.map((block) => Number(block.page)).filter(Number.isInteger)).sort((a, b) => a - b),
      sourceSpanIds: unique(commonBlocks.flatMap((block) => (block.sourceTrace || []).map(sourceSpanId)))
    };
  }
  const contexts = children.map(contextTextForChild);
  const text = contexts.length && contexts.every(Boolean) ? longestCommonWordPrefix(contexts) : "";
  return { text, layoutBlocks: [], sourcePages: [], sourceSpanIds: [] };
}

function reconstructCanonicalParent(question = {}, children = []) {
  const fallback = canonicalParentCandidate(children);
  const evidence = collectParentCandidateSpans(question, children);
  const semantic = filterNonSemanticParentSpans(evidence.candidateSpans);
  const sourceText = normalizeDisplayText(semantic.map((span) => span.text).join(" "));
  const sourceSpanIds = unique(semantic.map(sourceSpanId));
  const sourcePages = unique([
    ...evidence.sourcePages,
    ...semantic.map((span) => Number(span.page || span.pageNumber)).filter(Number.isInteger)
  ]).sort((a, b) => a - b);
  const markerEvidenceComplete = Boolean(evidence.questionMarkerSpanId && evidence.firstChildMarkerSpanId);
  const reliability = evaluateSourceParentReliability(sourceText);
  const overlap = detectParentChildOverlap({
    parentText: sourceText,
    parentSpanIds: new Set(sourceSpanIds),
    children
  });
  const accepted = markerEvidenceComplete && reliability.reliable && !overlap.overlap;
  return {
    candidate: accepted ? {
      text: sourceText,
      layoutBlocks: [],
      sourcePages,
      sourceSpanIds
    } : fallback,
    decision: {
      accepted,
      source: accepted ? "SOURCE_PREAMBLE" : "CHILD_CONTEXT_FALLBACK",
      reason: !markerEvidenceComplete
        ? "SOURCE_MARKER_EVIDENCE_INCOMPLETE"
        : !reliability.reliable
          ? reliability.reason
          : overlap.overlap
            ? "PARENT_CHILD_CONTENT_OVERLAP"
            : "SOURCE_PREAMBLE_ACCEPTED",
      sourceText,
      sourcePages,
      sourceSpanIds,
      questionMarkerSpanId: evidence.questionMarkerSpanId,
      firstChildMarkerSpanId: evidence.firstChildMarkerSpanId,
      markerEvidenceComplete,
      reliability,
      overlap
    }
  };
}

function evaluateSourceParentReliability(value) {
  const text = normalizeDisplayText(value);
  const words = text.match(/[\p{L}\p{N}]+/gu) || [];
  if (/\b(?:working space|line number correction)\b/i.test(text)) {
    return { reliable: false, reason: "SOURCE_PREAMBLE_LAYOUT_NOISE", wordCount: words.length };
  }
  if (/^(?:register\s+\d+|(?:mebi|pebi)bytes?\b)/i.test(text)) {
    return { reliable: false, reason: "SOURCE_PREAMBLE_FRAGMENT", wordCount: words.length };
  }
  if (words.length < 4) return { reliable: false, reason: "SOURCE_PREAMBLE_TOO_SHORT", wordCount: words.length };
  if (words.length === 4 && !/[.!?]$/.test(text)) {
    return { reliable: false, reason: "SOURCE_PREAMBLE_SHORT_FRAGMENT", wordCount: words.length };
  }
  return { reliable: true, reason: "SEMANTIC_SOURCE_PREAMBLE", wordCount: words.length };
}

function contextTextForChild(child) {
  if (normalizeDisplayText(child.contextText)) return normalizeDisplayText(child.contextText);
  const fromBlocks = layoutPlainText(child.contextLayoutBlocks);
  if (fromBlocks) return fromBlocks;
  const display = normalizeDisplayText(child.displayText);
  const question = normalizeDisplayText(child.questionText || child.text);
  if (!display || !question) return "";
  const index = display.lastIndexOf(question);
  return index > 0 ? display.slice(0, index).trim() : "";
}

function longestCommonWordPrefix(values) {
  const tokenized = values.map((value) => normalizeDisplayText(value).split(/\s+/));
  const limit = Math.min(...tokenized.map((tokens) => tokens.length));
  let length = 0;
  while (length < limit && normalizeText(tokenized[0][length]) && tokenized.every((tokens) => normalizeText(tokens[length]) === normalizeText(tokenized[0][length]))) length += 1;
  if (length < 2) return "";
  return tokenized[0].slice(0, length).join(" ").trim();
}

function explicitChildSpanIds(child) {
  const traces = (child.questionLayoutBlocks || child.layoutBlocks || []).flatMap((block) => block.sourceTrace || []);
  return unique([...(child.questionSourceSpanIds || []), ...traces.map(sourceSpanId)].map(String));
}

function semanticTextMatches(candidate, canonical) {
  const first = normalizeText(candidate);
  const second = normalizeText(canonical);
  if (!first || !second) return false;
  if (first === second || first.includes(second) || second.includes(first)) return true;
  const firstTokens = first.split(" ").filter(Boolean);
  const secondTokens = second.split(" ").filter(Boolean);
  if (Math.min(firstTokens.length, secondTokens.length) < 8) return false;
  const firstCounts = tokenCounts(firstTokens);
  const secondCounts = tokenCounts(secondTokens);
  let shared = 0;
  for (const [token, count] of firstCounts) shared += Math.min(count, secondCounts.get(token) || 0);
  return shared / Math.min(firstTokens.length, secondTokens.length) >= 0.88;
}

function structuralOnlyCandidate(value) {
  const text = normalizeDisplayText(value);
  return Boolean(text) && !/\p{L}/u.test(text) && /^[\d\s|/\\()[\]{}.,:;+-]+$/u.test(text);
}

function tokenCounts(tokens) {
  const counts = new Map();
  tokens.forEach((token) => counts.set(token, (counts.get(token) || 0) + 1));
  return counts;
}

function orderedSourceSpans(spans) {
  return spans.map((span, index) => ({ ...span, __sourceIndex: index })).sort((a, b) => {
    if (Number.isFinite(a.globalOrder) && Number.isFinite(b.globalOrder)) return a.globalOrder - b.globalOrder || a.__sourceIndex - b.__sourceIndex;
    return Number(a.page || a.pageNumber || 0) - Number(b.page || b.pageNumber || 0)
      || Number(a.blockIndex || 0) - Number(b.blockIndex || 0)
      || Number(a.lineIndex || 0) - Number(b.lineIndex || 0)
      || Number(a.spanIndex || 0) - Number(b.spanIndex || 0)
      || a.__sourceIndex - b.__sourceIndex;
  }).map(({ __sourceIndex, ...span }) => span);
}

function sourceSpanId(span = {}) {
  return String(span.id || span.spanId || [span.page || span.pageNumber, span.blockIndex, span.lineIndex, span.spanIndex].map((value) => value ?? "?").join(":"));
}
function isQuestionMarker(text, number) { return new RegExp(`^(?:Q(?:uestion)?\\s*)?${escapeRegExp(number)}(?:\\s*\\([a-z]\\))?$`, "i").test(String(text || "").trim()); }
function hasCombinedQuestionAndChildMarker(text, number) { return new RegExp(`^(?:Q(?:uestion)?\\s*)?${escapeRegExp(number)}\\s*\\([a-z]\\)$`, "i").test(String(text || "").trim()); }
function isDirectChildMarker(text) { return /^\([a-z]\)$/i.test(String(text || "").trim()); }
function hasSemanticText(text) { return /[\p{L}\p{N}]/u.test(String(text || "")); }
function normalizeText(value) { return normalizeDisplayText(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(); }
function normalizeDisplayText(value) { return String(value || "").replace(/\s+/g, " ").trim(); }
function layoutPlainText(blocks) { return (blocks || []).flatMap((block) => block.type === "list" ? (block.items || []).map((item) => typeof item === "string" ? item : item?.text) : [block.text || block.formula || block.reference || ""]).filter(Boolean).join("\n").trim(); }
function canonicalLayoutBlocks(blocks) { return Array.isArray(blocks) ? blocks.filter((block) => block && block.type).map((block) => ({ ...block })) : []; }
function exactCommonBlocks(sequences) { if (!sequences.length || sequences.some((sequence) => !sequence.length)) return []; const value = JSON.stringify(sequences[0]); return sequences.every((sequence) => JSON.stringify(sequence) === value) ? sequences[0] : []; }
function pageRange(start, end) { const first = Number(start); const last = Number(end); if (!Number.isInteger(first)) return []; if (!Number.isInteger(last) || last < first) return [first]; return Array.from({ length: last - first + 1 }, (_, index) => first + index); }
function unique(values) { return [...new Set(values)]; }
function escapeRegExp(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function result(status, evidence, issueCodes) { if (!VALID_PARENT_STATUSES.has(status)) throw new Error(`Invalid parent status: ${status}`); return { status, evidence, issueCodes: unique(issueCodes) }; }

module.exports = {
  VALID_PARENT_STATUSES,
  canonicalParentCandidate,
  classifyParentApplicability,
  collectParentCandidateSpans,
  detectParentChildOverlap,
  evaluateSourceParentReliability,
  filterNonSemanticParentSpans,
  reconstructCanonicalParent
};

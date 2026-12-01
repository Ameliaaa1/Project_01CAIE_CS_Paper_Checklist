const CONFLICT_SUBTYPES = Object.freeze([
  "NORMALIZATION_ONLY",
  "PARENT_TRUNCATED",
  "PARENT_CONTAINS_CHILD",
  "CHILD_CONTAINS_PARENT",
  "SIBLING_TEXT_SHIFT",
  "SOURCE_CONTAINS_RESPONSE_AREA",
  "CANONICAL_CONTAINS_RESPONSE_AREA",
  "CROSS_PAGE_BOUNDARY_ERROR",
  "READING_ORDER_ERROR",
  "NEXT_QUESTION_LEAKAGE",
  "CANONICAL_PARENT_WITHOUT_SOURCE_CANDIDATE",
  "UNKNOWN"
]);

const FIRST_FAILING_LAYERS = Object.freeze([
  "RAW_EXTRACTION",
  "GLYPH_NORMALIZATION",
  "READING_ORDER",
  "REGION_CLASSIFICATION",
  "RESPONSE_AREA_OWNERSHIP",
  "QUESTION_BOUNDARY",
  "PARENT_CHILD_SLICER",
  "CANONICAL_MAPPER",
  "SOURCE_TRACE_PROJECTION",
  "UNKNOWN"
]);

function classifyOwnershipConflict(record = {}) {
  const source = compact(record.sourceText || record.parentEvidence?.candidateText);
  const canonical = compact(record.canonicalText || record.parentText);
  const children = record.children || [];
  const sourcePages = unique(record.sourcePages || record.parentEvidence?.sourcePages || []);
  const nextQuestion = String(Number(record.questionNumber || topLevelNumber(record.questionId)) + 1);
  const evidence = {
    sourceText: source,
    canonicalText: canonical,
    sourcePages,
    sourceTokenCount: words(source).length,
    canonicalTokenCount: words(canonical).length
  };

  if (!source && canonical) return classification("CANONICAL_PARENT_WITHOUT_SOURCE_CANDIDATE", "SOURCE_TRACE_PROJECTION", evidence);
  if (sameNormalizedText(source, canonical) && source !== canonical) return classification("NORMALIZATION_ONLY", "GLYPH_NORMALIZATION", evidence);
  if (containsNextQuestion(canonical, nextQuestion) || children.some((child) => containsNextQuestion(child.questionText || child.text, nextQuestion))) {
    return classification("NEXT_QUESTION_LEAKAGE", "QUESTION_BOUNDARY", { ...evidence, nextQuestion });
  }
  if (looksLikeResponseArea(canonical) && !looksLikeResponseArea(source)) {
    return classification("CANONICAL_CONTAINS_RESPONSE_AREA", "RESPONSE_AREA_OWNERSHIP", evidence);
  }
  if (looksLikeResponseArea(source)) return classification("SOURCE_CONTAINS_RESPONSE_AREA", "REGION_CLASSIFICATION", evidence);

  const sourceNorm = normalized(source);
  const canonicalNorm = normalized(canonical);
  if (sourceNorm && canonicalNorm && sourceNorm.includes(canonicalNorm) && sourceNorm !== canonicalNorm) {
    return classification("PARENT_TRUNCATED", "CANONICAL_MAPPER", evidence);
  }
  if (sourceNorm && canonicalNorm && canonicalNorm.includes(sourceNorm) && sourceNorm !== canonicalNorm) {
    return classification("PARENT_CONTAINS_CHILD", "PARENT_CHILD_SLICER", evidence);
  }
  if (sourcePages.length > 1) return classification("CROSS_PAGE_BOUNDARY_ERROR", "QUESTION_BOUNDARY", evidence);
  if (sameTokenMultiset(source, canonical)) return classification("READING_ORDER_ERROR", "READING_ORDER", evidence);
  const sourceCanonicalSimilarity = tokenSimilarity(source, canonical);
  const childSimilarity = Math.max(0, ...children.map((child) => tokenSimilarity(canonical, child.questionText || child.text)));
  evidence.sourceCanonicalSimilarity = sourceCanonicalSimilarity;
  evidence.canonicalChildSimilarity = childSimilarity;
  if (children.some((child) => textOverlap(source, child.questionText || child.text))) {
    return classification("CHILD_CONTAINS_PARENT", "PARENT_CHILD_SLICER", evidence);
  }
  if (childSimilarity >= 0.55) return classification("PARENT_CONTAINS_CHILD", "PARENT_CHILD_SLICER", evidence);
  if (sourceCanonicalSimilarity >= 0.45) {
    return classification(words(canonical).length >= words(source).length ? "PARENT_CONTAINS_CHILD" : "PARENT_TRUNCATED", "PARENT_CHILD_SLICER", evidence);
  }
  if (children.some((child) => markerSequenceBroken(child.questionText || child.text, child.questionNumber))) {
    return classification("SIBLING_TEXT_SHIFT", "PARENT_CHILD_SLICER", evidence);
  }
  if (source && canonical && children.length) return classification("SIBLING_TEXT_SHIFT", "PARENT_CHILD_SLICER", evidence);
  return classification("UNKNOWN", "UNKNOWN", evidence);
}

function buildSemanticSpanOwnership({ parentSpanIds = [], children = [], responseAreas = [] } = {}) {
  const owners = new Map();
  const conflicts = [];
  const assign = (spanId, owner) => {
    const id = String(spanId || "");
    if (!id) return;
    const existing = owners.get(id);
    if (existing && existing.semanticOwner !== owner) {
      conflicts.push({ spanId: id, existingOwner: existing.semanticOwner, attemptedOwner: owner });
      return;
    }
    owners.set(id, { spanId: id, semanticOwner: owner, responseAreaOwners: existing?.responseAreaOwners || [] });
  };
  parentSpanIds.forEach((id) => assign(id, "PARENT"));
  for (const child of children) (child.sourceSpanIds || []).forEach((id) => assign(id, `CHILD:${child.id}`));
  for (const area of responseAreas) {
    for (const id of area.sourceSpanIds || []) {
      const key = String(id || "");
      if (!key) continue;
      const entry = owners.get(key) || { spanId: key, semanticOwner: "UNOWNED", responseAreaOwners: [] };
      entry.responseAreaOwners = unique([...entry.responseAreaOwners, `RESPONSE_AREA:${area.id}`]);
      owners.set(key, entry);
    }
  }
  return { assignments: [...owners.values()], conflicts, valid: conflicts.length === 0 };
}

function classification(conflictSubtype, firstFailingLayer, evidence) {
  return { conflictSubtype, firstFailingLayer, evidence };
}
function compact(value) { return String(value || "").replace(/\s+/g, " ").trim(); }
function normalized(value) { return compact(value).normalize("NFKC").toLowerCase().replace(/[“”‘’]/g, "'").replace(/[^\p{L}\p{N}]+/gu, " ").trim(); }
function sameNormalizedText(a, b) { return Boolean(a && b && normalized(a) === normalized(b)); }
function words(value) { return normalized(value).split(/\s+/).filter(Boolean); }
function sameTokenMultiset(a, b) { const first = words(a).sort(); const second = words(b).sort(); return first.length > 3 && first.length === second.length && first.every((word, index) => word === second[index]); }
function textOverlap(a, b) { const first = normalized(a); const second = normalized(b); return first.length >= 12 && second.length >= 12 && (first.includes(second) || second.includes(first)); }
function tokenSimilarity(a, b) { const first = new Set(words(a)); const second = new Set(words(b)); if (!first.size || !second.size) return 0; const intersection = [...first].filter((word) => second.has(word)).length; return intersection / Math.min(first.size, second.size); }
function topLevelNumber(id) { return String(id || "").match(/-Q(\d+)/i)?.[1] || "0"; }
function containsNextQuestion(text, number) { return new RegExp(`(?:^|\\s)${number}\\s+(?=[A-Z])`).test(compact(text)); }
function markerSequenceBroken(text, number) { const expected = String(number || "").match(/\(([a-z]|[ivx]+)\)$/i)?.[1]; return Boolean(expected && !compact(text).toLowerCase().startsWith(`(${expected.toLowerCase()})`)); }
function looksLikeResponseArea(text) { return /\bWorking space\b|\bReason\s+[12]\b|\bDifference\s+[12]\b|(?:^|\s)(?:14B|97A)(?:\s|$)|(?:^|\s)(?:Parking cost displayed)\s*\$/i.test(compact(text)); }
function unique(values) { return [...new Set(values.map((value) => Number.isFinite(Number(value)) ? Number(value) : value))]; }

module.exports = { CONFLICT_SUBTYPES, FIRST_FAILING_LAYERS, buildSemanticSpanOwnership, classifyOwnershipConflict };

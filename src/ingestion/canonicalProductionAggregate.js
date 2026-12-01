"use strict";

function compactText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function normalizeSearchText(value) {
  return compactText(value).toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function canonicalSourceTrace(canonical, sourceSpans) {
  const wanted = new Set(canonical.semanticSpanIds || []);
  return sourceSpans
    .filter((span) => wanted.has(span.spanId))
    .sort((left, right) => left.globalOrder - right.globalOrder
      || left.tokenIndex - right.tokenIndex)
    .map((span) => ({
      spanId: span.spanId,
      page: span.page,
      blockIndex: span.blockIndex,
      lineIndex: span.lineIndex,
      spanIndex: span.spanIndex,
      tokenIndex: span.tokenIndex,
      text: span.text,
    }));
}

function buildCanonicalAggregatePatch(question, canonical, sourceSpans, options = {}) {
  if (!question || !canonical) throw new TypeError("Question and canonical record are required.");
  if (question.id !== canonical.canonicalQuestionId) {
    throw new Error(`Canonical identity mismatch: ${question.id} != ${canonical.canonicalQuestionId}`);
  }
  if (question.paperId !== canonical.paperId) {
    throw new Error(`Canonical paper mismatch for ${question.id}.`);
  }
  const text = compactText(canonical.canonicalText);
  if (!text) throw new Error(`Canonical aggregate text is empty for ${question.id}.`);
  const sourceTrace = canonicalSourceTrace(canonical, sourceSpans);
  if (sourceTrace.length !== (canonical.semanticSpanIds || []).length) {
    throw new Error(`Canonical source trace is incomplete for ${question.id}.`);
  }
  return {
    questionText: text,
    displayText: text,
    searchText: normalizeSearchText(text),
    pageStart: canonical.pageStart,
    pageEnd: canonical.pageEnd,
    sourceTrace,
    canonicalBoundary: {
      ...(question.canonicalBoundary || {}),
      contractVersion: options.contractVersion || "1.1.0",
      nodeRole: "SEMANTIC_QUESTION",
      renderable: true,
      searchable: true,
      semanticText: text,
      anchorId: canonical.anchorId,
      childQuestionIds: [...canonical.canonicalChildIds],
      sourceSpanIds: [...canonical.sourceSpanIds],
      ownershipEvidence: {
        semanticSpanIds: [...canonical.semanticSpanIds],
        markSpanIds: [...canonical.markSpanIds],
        responseAreaSpanIds: [...canonical.responseAreaSpanIds],
        excludedSpanIds: [...canonical.excludedSpanIds],
      },
      boundaryEvidence: {
        questionMarkerSpanId: canonical.anchorSpanIds?.[0] || null,
        firstChildMarkerSpanId: options.firstChildMarkerSpanId || null,
        semanticSpanIds: [...canonical.semanticSpanIds],
        source: "CANONICAL_OWNERSHIP_ASSIGNMENTS",
      },
      repairStage: options.stage || null,
      productionWrite: false,
    },
  };
}

function applyCanonicalAggregate(question, canonical, sourceSpans, options = {}) {
  return {
    ...question,
    ...buildCanonicalAggregatePatch(question, canonical, sourceSpans, options),
  };
}

module.exports = {
  applyCanonicalAggregate,
  buildCanonicalAggregatePatch,
  canonicalSourceTrace,
  compactText,
  normalizeSearchText,
};

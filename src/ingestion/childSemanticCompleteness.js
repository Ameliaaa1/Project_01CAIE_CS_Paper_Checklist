const PLACEHOLDER_BOUNDARY_PATTERN = /(?:^|:|\b)(?:\?|unknown|placeholder)(?:$|:|\b)/i;

function validateChildSemanticCompleteness(child = {}) {
  const issues = [];
  const sourceSpanIds = unique(child.sourceSpanIds || []);
  const layoutBlocks = validOwnedLayoutBlocks(child);
  const semanticText = semanticContent(child.text || child.semanticText || "");
  const semanticMode = child.semanticMode || semanticModeForChild({ semanticText, layoutBlocks });
  const layoutOnly = semanticMode === "LAYOUT" && layoutBlocks.length > 0;

  if (Number(child.marks || 0) > 0 && sourceSpanIds.length === 0 && layoutBlocks.length === 0) {
    issues.push(issue("BLOCKING", "CHILD_MARKS_WITHOUT_SEMANTIC_SOURCE", "A marked child has neither semantic source spans nor an owned semantic layout block."));
  }
  if (!semanticText && layoutBlocks.length === 0) {
    issues.push(issue("BLOCKING", "CHILD_PROMPT_SEMANTICALLY_EMPTY", "The child prompt contains only structural labels, marks, whitespace, or punctuation."));
  }
  if ((!child.firstOwnedSpanId || !child.lastOwnedSpanId) && !layoutOnly) {
    issues.push(issue("BLOCKING", "CHILD_SOURCE_BOUNDARY_MISSING", "The first or last owned semantic source span is missing."));
  }
  if (fragmentSuspected(child.text || child.semanticText || "")) {
    issues.push(issue("WARNING", "CHILD_PROMPT_FRAGMENT_SUSPECTED", "The prompt has a source-order or incomplete-fragment pattern and requires PDF review."));
  }

  return {
    status: issues.some((entry) => entry.severity === "BLOCKING") ? "BLOCKED" : "PASS",
    semanticMode,
    semanticTextComplete: Boolean(semanticText || layoutBlocks.length),
    sourceSpanCount: sourceSpanIds.length,
    layoutBlockCount: layoutBlocks.length,
    boundaryComplete: layoutOnly || Boolean(child.firstOwnedSpanId && child.lastOwnedSpanId),
    issues
  };
}

function validateNextQuestionBoundary(boundary = {}) {
  const issues = [];
  if (boundary.type === "DOCUMENT_END") {
    if (boundary.nextQuestionId !== null || boundary.boundaryMarkerSpanId !== null) {
      issues.push(issue("BLOCKING", "QUESTION_BOUNDARY_PLACEHOLDER", "A document-end boundary must have null next-question and marker values."));
    }
  } else if (boundary.type === "NEXT_QUESTION_MARKER") {
    if (!boundary.nextQuestionId || !isRealSourceSpanId(boundary.boundaryMarkerSpanId)) {
      issues.push(issue("BLOCKING", "QUESTION_BOUNDARY_PLACEHOLDER", "The next-question boundary must reference a real source marker span ID."));
    }
  } else {
    issues.push(issue("BLOCKING", "QUESTION_BOUNDARY_PLACEHOLDER", "The question boundary type is missing or unsupported."));
  }
  return { status: issues.length ? "BLOCKED" : "PASS", issues };
}

function semanticContent(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/^\s*(?:(?:\([a-zivx]+\))\s*)+/i, " ")
    .replace(/\[\d{1,2}\]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function semanticModeForChild({ semanticText = "", layoutBlocks = [] } = {}) {
  const hasText = Boolean(semanticContent(semanticText));
  const hasLayout = Array.isArray(layoutBlocks) && layoutBlocks.length > 0;
  if (hasText && hasLayout) return "HYBRID";
  if (hasLayout) return "LAYOUT";
  return "TEXT";
}

function validOwnedLayoutBlocks(child) {
  return (child.layoutBlocks || []).filter((block) => block
    && block.id
    && block.ownerChildId === child.id
    && block.type
    && (Array.isArray(block.sourceSpanIds) || Number.isInteger(block.sourcePage)));
}

function isRealSourceSpanId(value) {
  const id = String(value || "");
  return /^\d+:\d+:\d+:\d+:\d+$/.test(id) && !PLACEHOLDER_BOUNDARY_PATTERN.test(id);
}

function fragmentSuspected(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return /\bIdentify\s+describe\b/i.test(text)
    || /\band one additional\b/i.test(text)
    || /\bSuggest suitable[^.]*for:\s*The array\s+The variables\b/i.test(text)
    || /\bGive example\.\s*one other\b/i.test(text);
}

function issue(severity, code, message) {
  return { severity, code, message };
}

function unique(values) {
  return [...new Set(values.map(String).filter(Boolean))];
}

module.exports = {
  fragmentSuspected,
  isRealSourceSpanId,
  semanticContent,
  semanticModeForChild,
  validateChildSemanticCompleteness,
  validateNextQuestionBoundary
};

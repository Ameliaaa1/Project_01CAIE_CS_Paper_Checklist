const CONTRACT = "CANONICAL_QUESTION_BOUNDARY_CONTRACT";
const CONTRACT_VERSION = "1.1.0";
const LINE_VERTICAL_OVERLAP_MIN = 0.50;
const LINE_CENTER_DISTANCE_FACTOR = 0.35;

const OWNER_TYPES = Object.freeze(["PARENT_PREAMBLE", "CHILD_QUESTION", "NESTED_CHILD_QUESTION", "RESPONSE_AREA", "MARK_ALLOCATION", "NEXT_TOP_LEVEL_QUESTION", "EXCLUDED_PAGE_MATERIAL", "UNRESOLVED"]);
const ISSUE_CODES = Object.freeze({
  CHILD_SPAN_OVERLAP: "CHILD_SPAN_OVERLAP", CHILD_SUCCESSOR_LEAKAGE: "CHILD_SUCCESSOR_LEAKAGE", NEXT_QUESTION_LEAKAGE: "NEXT_QUESTION_LEAKAGE", MARK_ALLOCATION_IN_TEXT: "MARK_ALLOCATION_IN_TEXT", STRUCTURAL_LABEL_IN_TEXT: "STRUCTURAL_LABEL_IN_TEXT", UNOWNED_SEMANTIC_SPAN: "UNOWNED_SEMANTIC_SPAN", AMBIGUOUS_SPAN_OWNERSHIP: "AMBIGUOUS_SPAN_OWNERSHIP", TOPOLOGY_CHANGE_UNREVIEWED: "TOPOLOGY_CHANGE_UNREVIEWED", SOURCE_TRACE_INCOMPLETE: "SOURCE_TRACE_INCOMPLETE", INVALID_HIERARCHY_TRANSITION: "INVALID_HIERARCHY_TRANSITION", DUPLICATE_SPAN_OWNER: "DUPLICATE_SPAN_OWNER", EXCLUDED_MATERIAL_IN_TEXT: "EXCLUDED_MATERIAL_IN_TEXT"
});
const STRUCTURAL_PREFIX = /^\s*(?:\([a-z]+\)\s*)+/i;
const ALLOCATION_TOKEN = /(?:^|\s)\[(\d{1,2})\](?=\s|$)/g;

function serializeCanonicalQuestionText(value, options = {}) {
  const original = String(value || "").trim();
  const expectedLabel = canonicalLabel(options.hierarchyPath || options.label || options.normalizedLabel);
  const labelResult = removeOwnedStructuralLabel(original, expectedLabel);
  // The slicer may already have excluded allocation spans using native coordinates.
  // In that case an equal numeral printed in a table or program is still content.
  const allocationResult = Array.isArray(options.sourceMarkAllocations)
    ? { text: labelResult.text, removed: options.sourceMarkAllocations, ambiguous: false }
    : removeOwnedMarkAllocations(labelResult.text, options);
  const text = compactText(allocationResult.text);
  return { text, original, removedLabel: labelResult.removedLabel, removedMarkAllocations: allocationResult.removed, issues: allocationResult.ambiguous ? [ISSUE_CODES.AMBIGUOUS_SPAN_OWNERSHIP] : [], status: text ? "PASS" : "REVIEW_REQUIRED" };
}

function validateCanonicalQuestionBoundary(input = {}) {
  // Legacy child-only calls remain valid; full Contract input enables all checks.
  const normalized = normalizeInput(input);
  const issues = [];
  const add = (code, values = {}) => issues.push(createIssue(code, normalized, values));
  const spans = normalized.sourceSpans;
  const spanIds = new Set();
  for (const span of spans) {
    if (!span.spanId || spanIds.has(span.spanId)) add(ISSUE_CODES.SOURCE_TRACE_INCOMPLETE, { sourceSpanIds: span.spanId ? [span.spanId] : [] });
    spanIds.add(span.spanId);
    if (semanticSpan(span) && !validBbox(span.bbox)) add(ISSUE_CODES.AMBIGUOUS_SPAN_OWNERSHIP, { sourceSpanIds: [span.spanId], message: "Semantic source span has no complete bbox." });
  }
  const visualLines = normalized.visualLines.length ? normalized.visualLines : groupVisualLines(spans);
  if (!monotonicVisualOrder(visualLines)) add(ISSUE_CODES.AMBIGUOUS_SPAN_OWNERSHIP, { message: "Visual order is not monotonic." });
  const assignmentMap = new Map();
  for (const assignment of normalized.ownershipAssignments) {
    if (!OWNER_TYPES.includes(assignment.ownerType)) add(ISSUE_CODES.AMBIGUOUS_SPAN_OWNERSHIP, { sourceSpanIds: assignment.spanId ? [assignment.spanId] : [], message: "Unknown owner type." });
    const prior = assignmentMap.get(assignment.spanId);
    if (prior) add(ISSUE_CODES.DUPLICATE_SPAN_OWNER, { sourceSpanIds: [assignment.spanId], childId: assignment.childId || null });
    assignmentMap.set(assignment.spanId, assignment);
  }
  for (const span of spans.filter(semanticSpan)) if (!assignmentMap.has(span.spanId)) add(ISSUE_CODES.UNOWNED_SEMANTIC_SPAN, { sourceSpanIds: [span.spanId] });
  for (const assignment of normalized.ownershipAssignments) if (assignment.ownerType === "UNRESOLVED") add(ISSUE_CODES.AMBIGUOUS_SPAN_OWNERSHIP, { sourceSpanIds: [assignment.spanId], childId: assignment.childId || null });
  const children = [...normalized.children].sort(compareHierarchy);
  validateHierarchy(children, add);
  validateChildText(children, add);
  validateAssignmentsAgainstText(normalized, assignmentMap, add);
  if (normalized.nextQuestion && children.some((child) => containsSemanticExcerpt(textOf(child), textOf(normalized.nextQuestion)))) add(ISSUE_CODES.NEXT_QUESTION_LEAKAGE);
  if (normalized.parent?.text && children.some((child) => normalize(normalized.parent.text) === normalize(textOf(child)))) add(ISSUE_CODES.CHILD_SPAN_OVERLAP);
  if (!normalized.topologyState.reviewed) add(ISSUE_CODES.TOPOLOGY_CHANGE_UNREVIEWED);
  const orderedIssues = stableIssues(issues);
  const hasAmbiguity = orderedIssues.some((entry) => [ISSUE_CODES.AMBIGUOUS_SPAN_OWNERSHIP, ISSUE_CODES.TOPOLOGY_CHANGE_UNREVIEWED].includes(entry.code));
  const blocking = orderedIssues.length > 0;
  const status = !blocking ? "PASS" : hasAmbiguity ? "REVIEW_REQUIRED" : "BLOCKED";
  const checks = checksFor(normalized, orderedIssues, visualLines);
  return { contract: CONTRACT, contractVersion: CONTRACT_VERSION, status, canonicalPublishable: status === "PASS", summary: { blockingIssues: orderedIssues.filter((entry) => entry.severity === "BLOCKING").length, warningIssues: 0 }, checks, issues: orderedIssues, issueCodes: [...new Set(orderedIssues.map((entry) => entry.code))], visualLines };
}

function normalizeInput(input) {
  const children = Array.isArray(input.children) ? input.children : [];
  const sourceSpans = Array.isArray(input.sourceSpans) ? input.sourceSpans : [];
  const ownershipAssignments = Array.isArray(input.ownershipAssignments) ? input.ownershipAssignments : inferLegacyAssignments(children);
  return { contractVersion: input.contractVersion || CONTRACT_VERSION, paper: input.paper || {}, sourceSpans, visualLines: Array.isArray(input.visualLines) ? input.visualLines : [], anchors: Array.isArray(input.anchors) ? input.anchors : [], ownershipAssignments, canonicalQuestion: input.canonicalQuestion || {}, topologyState: { reviewed: input.topologyState?.reviewed ?? input.topologyReviewed ?? true }, children, parent: input.parent || null, nextQuestion: input.nextQuestion || null };
}

function inferLegacyAssignments(children) { return children.flatMap((child) => (child.sourceTrace?.spans || (Array.isArray(child.sourceTrace) ? child.sourceTrace : [])).map((span) => ({ spanId: span.spanId || traceKey(span), ownerType: child.hierarchyPath?.length > 1 ? "NESTED_CHILD_QUESTION" : "CHILD_QUESTION", childId: child.id, ownerPath: child.hierarchyPath || [] }))); }
function validateChildText(children, add) {
  for (const child of children) {
    const text = textOf(child); const label = canonicalLabel(child.hierarchyPath || child.label || child.normalizedLabel);
    if (label && labelsCompatible(canonicalLabel(text.match(STRUCTURAL_PREFIX)?.[0]), label)) add(ISSUE_CODES.STRUCTURAL_LABEL_IN_TEXT, { childId: child.id, candidateEvidence: { questionText: text, marks: child.marks ?? null } });
    if ([...text.matchAll(ALLOCATION_TOKEN)].length) add(ISSUE_CODES.MARK_ALLOCATION_IN_TEXT, { childId: child.id, candidateEvidence: { questionText: text, marks: child.marks ?? null } });
    const traces = child.sourceTrace?.spans || (Array.isArray(child.sourceTrace) ? child.sourceTrace : []);
    if ((!Array.isArray(traces) || traces.length === 0) && !child.sourceTrace?.questionPaper) add(ISSUE_CODES.SOURCE_TRACE_INCOMPLETE, { childId: child.id });
  }
  const siblingGroups = new Map();
  for (const child of children) {
    const path = child.hierarchyPath || child.sectionPath || [];
    const parentPath = JSON.stringify(path.slice(0, -1));
    const siblings = siblingGroups.get(parentPath) || [];
    siblings.push(child);
    siblingGroups.set(parentPath, siblings);
  }
  for (const siblings of siblingGroups.values()) {
    siblings.sort(compareHierarchy);
    for (let index = 0; index < siblings.length - 1; index += 1) {
      const child = siblings[index];
      const successor = siblings[index + 1];
      const childTraceIds = sourceTraceSpanIds(child);
      const successorTraceIds = sourceTraceSpanIds(successor);
      const hasTraceEvidence = childTraceIds.size > 0
        && successorTraceIds.size > 0;
      const sourceOwnershipLeakage = hasTraceEvidence
        && [...successorTraceIds].some((spanId) => childTraceIds.has(spanId));
      const legacyTextLeakage = !hasTraceEvidence
        && containsSemanticExcerpt(textOf(child), textOf(successor));
      if (sourceOwnershipLeakage || legacyTextLeakage) {
        add(ISSUE_CODES.CHILD_SUCCESSOR_LEAKAGE, {
          childId: child.id,
          sourceSpanIds: sourceOwnershipLeakage
            ? [...successorTraceIds].filter((spanId) => childTraceIds.has(spanId))
            : [],
        });
      }
    }
  }
}
function sourceTraceSpanIds(child) {
  const traces = child?.sourceTrace?.spans
    || (Array.isArray(child?.sourceTrace) ? child.sourceTrace : []);
  return new Set(
    (Array.isArray(traces) ? traces : [])
      .map((trace) => trace?.spanId || traceKey(trace))
      .filter(Boolean),
  );
}
function validateHierarchy(children, add) {
  const paths = new Set();
  for (const child of children) {
    const path = child.hierarchyPath || child.sectionPath || []; const key = JSON.stringify(path);
    if (!path.length || paths.has(key) || (path.length > 1 && !children.some((candidate) => candidate !== child && JSON.stringify(candidate.hierarchyPath || candidate.sectionPath || []) === JSON.stringify(path.slice(0, -1))))) add(ISSUE_CODES.INVALID_HIERARCHY_TRANSITION, { childId: child.id, ownerPath: path });
    paths.add(key);
  }
}
function validateAssignmentsAgainstText(input, assignments, add) {
  for (const assignment of input.ownershipAssignments) {
    const span = input.sourceSpans.find((candidate) => candidate.spanId === assignment.spanId);
    if (!span) { add(ISSUE_CODES.SOURCE_TRACE_INCOMPLETE, { sourceSpanIds: [assignment.spanId] }); continue; }
    const child = input.children.find((candidate) => candidate.id === assignment.childId);
    if (["MARK_ALLOCATION", "RESPONSE_AREA", "EXCLUDED_PAGE_MATERIAL"].includes(assignment.ownerType) && child && normalize(textOf(child)).includes(normalize(span.text))) add(assignment.ownerType === "MARK_ALLOCATION" ? ISSUE_CODES.MARK_ALLOCATION_IN_TEXT : ISSUE_CODES.EXCLUDED_MATERIAL_IN_TEXT, { childId: child.id, sourceSpanIds: [span.spanId] });
  }
}
function groupVisualLines(spans) {
  const byPage = new Map(); for (const span of spans.filter((span) => validBbox(span.bbox))) { const list = byPage.get(span.page) || []; list.push(span); byPage.set(span.page, list); }
  return [...byPage.entries()].sort(([a], [b]) => a - b).flatMap(([page, pageSpans]) => {
    const heights = pageSpans.map((span) => span.bbox.y1 - span.bbox.y0).sort((a, b) => a - b); const median = heights[Math.floor(heights.length / 2)] || 1;
    const lines = []; for (const span of [...pageSpans].sort(compareVisualSpan)) { const line = lines.find((candidate) => sameVisualLine(candidate.spans[0], span, median)); if (line) line.spans.push(span); else lines.push({ page, spans: [span] }); }
    return lines.map((line) => ({ page, spanIds: line.spans.sort(compareVisualSpan).map((span) => span.spanId), top: Math.min(...line.spans.map((span) => span.bbox.y0)), left: Math.min(...line.spans.map((span) => span.bbox.x0)) })).sort((a, b) => a.top - b.top || a.left - b.left || a.spanIds[0].localeCompare(b.spanIds[0]));
  });
}
function sameVisualLine(left, right, median) { const overlap = Math.max(0, Math.min(left.bbox.y1, right.bbox.y1) - Math.max(left.bbox.y0, right.bbox.y0)); const minHeight = Math.min(left.bbox.y1 - left.bbox.y0, right.bbox.y1 - right.bbox.y0); const centers = Math.abs((left.bbox.y0 + left.bbox.y1) / 2 - (right.bbox.y0 + right.bbox.y1) / 2); return overlap / minHeight >= LINE_VERTICAL_OVERLAP_MIN || centers <= LINE_CENTER_DISTANCE_FACTOR * median; }
function compareVisualSpan(a, b) { return a.bbox.x0 - b.bbox.x0 || a.bbox.x1 - b.bbox.x1 || a.blockIndex - b.blockIndex || a.lineIndex - b.lineIndex || a.spanIndex - b.spanIndex || String(a.spanId).localeCompare(String(b.spanId)); }
function monotonicVisualOrder(lines) { return lines.every((line, index) => index === 0 || line.page > lines[index - 1].page || (line.page === lines[index - 1].page && (line.top > lines[index - 1].top || (line.top === lines[index - 1].top && line.left >= lines[index - 1].left)))); }
function checksFor(input, issues, visualLines) { const has = (code) => issues.some((item) => item.code === code); return { singleOwnerValid: !has(ISSUE_CODES.DUPLICATE_SPAN_OWNER), visualOrderValid: monotonicVisualOrder(visualLines), hierarchyValid: !has(ISSUE_CODES.INVALID_HIERARCHY_TRANSITION), childBoundariesValid: !has(ISSUE_CODES.CHILD_SUCCESSOR_LEAKAGE), marksSeparated: !has(ISSUE_CODES.MARK_ALLOCATION_IN_TEXT), labelsSeparated: !has(ISSUE_CODES.STRUCTURAL_LABEL_IN_TEXT), responseAreasSeparated: !has(ISSUE_CODES.EXCLUDED_MATERIAL_IN_TEXT), nextQuestionIsolationValid: !has(ISSUE_CODES.NEXT_QUESTION_LEAKAGE), sourceTraceComplete: !has(ISSUE_CODES.SOURCE_TRACE_INCOMPLETE), topologyReviewed: input.topologyState.reviewed === true }; }
function createIssue(code, input, values = {}) { const child = input.children.find((entry) => entry.id === values.childId); return { issueId: `${code}:${input.paper.id || input.paper.paperId || "unknown"}:${values.childId || "none"}:${(values.sourceSpanIds || [])[0] || "none"}`, code, severity: "BLOCKING", paperId: input.paper.id || input.paper.paperId || null, questionId: input.canonicalQuestion.id || input.canonicalQuestion.questionId || null, childId: values.childId || null, ownerPath: values.ownerPath || child?.hierarchyPath || [], message: values.message || code.replaceAll("_", " "), failedInvariant: invariantFor(code), sourceSpanIds: values.sourceSpanIds || [], sourceEvidence: values.sourceEvidence || null, candidateEvidence: values.candidateEvidence || (child ? { questionText: textOf(child), marks: child.marks ?? null } : null), detectedBy: "validateCanonicalQuestionBoundary", responsibleStage: "CONTRACT_VALIDATION", publishBlocking: true }; }
function invariantFor(code) { const map = { [ISSUE_CODES.DUPLICATE_SPAN_OWNER]: "§4.3 exactly one owner", [ISSUE_CODES.INVALID_HIERARCHY_TRANSITION]: "§4.8 hierarchy state machine", [ISSUE_CODES.MARK_ALLOCATION_IN_TEXT]: "§4.10 mark allocation separation", [ISSUE_CODES.TOPOLOGY_CHANGE_UNREVIEWED]: "§4.12 ambiguity policy" }; return map[code] || "§4.12 ambiguity policy"; }
function stableIssues(issues) { const unique = new Map(); for (const item of issues) unique.set(`${item.issueId}:${item.message}`, item); return [...unique.values()].sort((a, b) => [a.paperId, a.questionId, a.childId, a.sourceEvidence?.page, a.sourceSpanIds[0], a.code].map((v) => String(v || "")).join("\u0000").localeCompare([b.paperId, b.questionId, b.childId, b.sourceEvidence?.page, b.sourceSpanIds[0], b.code].map((v) => String(v || "")).join("\u0000"))); }
function removeOwnedStructuralLabel(value, expectedLabel) { const match = String(value || "").match(STRUCTURAL_PREFIX); if (!match) return { text: String(value || ""), removedLabel: null }; const sourceLabel = canonicalLabel(match[0]); if (!expectedLabel || !sourceLabel || !labelsCompatible(sourceLabel, expectedLabel)) return { text: String(value || ""), removedLabel: null }; return { text: String(value || "").slice(match[0].length), removedLabel: match[0].replace(/\s+/g, "") }; }
function removeOwnedMarkAllocations(value, options = {}) { const expectedMarks = Number.isInteger(options.marks) ? options.marks : null; const text = String(value || ""); const matches = [...text.matchAll(ALLOCATION_TOKEN)]; if (!matches.length) return { text, removed: [], ambiguous: false }; const terminal = matches.at(-1); const terminalAllocation = options.removeTerminalAllocation === true && terminal && terminal.index + terminal[0].length >= text.length - 1; const removable = matches.filter((match) => (expectedMarks !== null && Number(match[1]) === expectedMarks) || (terminalAllocation && match === terminal)); const ambiguous = matches.some((match) => !removable.includes(match) && (expectedMarks === null || Number(match[1]) !== expectedMarks)); let next = text; for (const match of removable.reverse()) next = `${next.slice(0, match.index)} ${next.slice(match.index + match[0].length)}`; return { text: next, removed: removable.map((match) => match[0].trim()), ambiguous }; }
function canonicalLabel(value) { if (Array.isArray(value)) return value.map((part) => `(${String(part).toLowerCase()})`).join(""); return String(value || "").match(/\([^)]+\)/g)?.map((part) => `(${part.slice(1, -1).toLowerCase()})`).join("") || ""; }
function labelsCompatible(source, expected) { return Boolean(source && expected && (source === expected || source.startsWith(expected) || expected.startsWith(source) || expected.endsWith(source))); }
function containsSemanticExcerpt(haystack, needle) { const sample = normalize(needle).replace(/^\d+\s+/, "").trim(); return sample.length >= 18 && normalize(haystack).includes(sample); }
function compareHierarchy(left, right) { return JSON.stringify(left.hierarchyPath || left.sectionPath || []).localeCompare(JSON.stringify(right.hierarchyPath || right.sectionPath || []), undefined, { numeric: true }); }
function traceKey(trace) { if (!trace || typeof trace !== "object") return null; const values = [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex]; return values.some((value) => value === undefined || value === null) ? null : values.join(":"); }
function validBbox(bbox) { return Boolean(bbox && [bbox.x0, bbox.y0, bbox.x1, bbox.y1].every(Number.isFinite)); }
function semanticSpan(span) { return Boolean(String(span?.text || "").trim()); }
function textOf(record) { return String(record?.text || record?.questionText || record?.displayText || ""); }
function compactText(value) { return String(value || "").replace(/\s+/g, " ").trim(); }
function normalize(value) { return compactText(value).toLowerCase(); }
module.exports = { CONTRACT, CONTRACT_VERSION, CANONICAL_QUESTION_BOUNDARY_CONTRACT_VERSION: CONTRACT_VERSION, LINE_VERTICAL_OVERLAP_MIN, LINE_CENTER_DISTANCE_FACTOR, OWNER_TYPES, ISSUE_CODES, canonicalLabel, groupVisualLines, serializeCanonicalQuestionText, validateCanonicalQuestionBoundary };

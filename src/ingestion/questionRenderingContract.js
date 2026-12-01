const crypto = require("node:crypto");
const {
  classifyParentApplicability,
  reconstructCanonicalParent
} = require("./parentPreambleApplicability");
const { normalizeQuestionLayoutBlocks, normalizeQuestionText } = require("./questionTextNormalization");

const CONTRACT_NAME = "CAIE_QUESTION_RENDERING_CONTRACT";
const CONTRACT_VERSION = "1.0.0";
const SUPPORTED_CONTRACT_MAJOR = 1;
const PARENT_STATUSES = new Set(["PRESENT", "NOT_APPLICABLE", "MISSING", "CONFLICT"]);
const MARK_SCHEME_STATUSES = new Set(["PRESENT", "NOT_APPLICABLE", "NO_MAPPING_PRESENT", "MISSING", "BROKEN", "CONFLICT"]);
const LAYOUT_BLOCK_TYPES = new Set(["paragraph", "list", "list_item", "code", "table_reference", "formula", "line_break", "emphasis"]);

function buildQuestionRenderingContract(options) {
  const question = options.question || {};
  const paper = options.paper || {};
  const leaves = [...(options.children || [])].sort(compareHierarchy);
  const responseAreasByQuestion = groupBy(options.responseAreas || [], (area) => area.questionId);
  const markSchemeByLeafId = options.markSchemeByLeafId || new Map();
  const parent = buildParent(question, leaves);
  const children = leaves.map((leaf) => buildChild({
    leaf,
    parentQuestionId: question.id,
    paper,
    markSchemePaper: options.markSchemePaper,
    responseAreas: responseAreasByQuestion.get(leaf.id) || [],
    markScheme: markSchemeByLeafId.get(leaf.id) || emptyMarkSchemeMapping(leaf)
  }));
  const declaredMarks = integerOrNull(question.marks);
  const leafMarks = children.map((child) => child.marks);
  const leafSum = children.length && leafMarks.every(Number.isInteger) ? leafMarks.reduce((sum, marks) => sum + marks, 0) : null;
  const marks = {
    declared: declaredMarks,
    leafSum,
    valid: children.length === 0 ? declaredMarks !== null : declaredMarks !== null && leafSum !== null && declaredMarks === leafSum
  };
  const payload = {
    contractName: CONTRACT_NAME,
    contractVersion: CONTRACT_VERSION,
    questionId: question.id || null,
    syllabusId: options.syllabusId || null,
    paperId: question.paperId || paper.id || null,
    questionNumber: String(question.questionNumber || ""),
    parent,
    children,
    marks,
    markScheme: aggregateMarkScheme(children),
    sourceTrace: buildSourceTrace(question, paper, options.markSchemePaper),
    renderingQuality: { status: "BLOCKED", issues: [], checks: {} }
  };
  payload.approvedExceptions = approvedRenderingExceptions(question);
  payload.renderingQuality = evaluateRenderingQuality(payload, { nextQuestion: options.nextQuestion });
  payload.validationStatus = options.validationStatus || "PASS";
  payload.canonicalCompletenessStatus = options.canonicalCompletenessStatus || "PASS";
  payload.renderingContractStatus = payload.renderingQuality.status === "BLOCKED" ? "FAIL" : "PASS";
  payload.canonicalPublishable = payload.validationStatus === "PASS"
    && payload.canonicalCompletenessStatus === "PASS"
    && payload.renderingContractStatus === "PASS";
  return payload;
}

function validateQuestionRenderingContract(payload) {
  const issues = [];
  if (payload?.contractName !== CONTRACT_NAME) issues.push(issue("UNSUPPORTED_CONTRACT_NAME", "Contract name is not supported."));
  if (!isSupportedContractVersion(payload?.contractVersion)) issues.push(issue("UNSUPPORTED_CONTRACT_VERSION", "Contract major version is not supported."));
  if (!nonEmpty(payload?.questionId) || !nonEmpty(payload?.paperId)) issues.push(issue("INVALID_QUESTION_ID", "Question and paper IDs are required."));
  if (!PARENT_STATUSES.has(payload?.parent?.status)) issues.push(issue("INVALID_PARENT_STATUS", "Parent status is invalid."));
  if (payload?.parent?.status === "PRESENT" && !nonEmpty(payload.parent.text) && !validLayoutBlocks(payload.parent.layoutBlocks, true)) {
    issues.push(issue("PARENT_CONTENT_MISSING", "A PRESENT parent requires text or layout blocks."));
  }
  const children = Array.isArray(payload?.children) ? payload.children : [];
  const ids = new Set();
  children.forEach((child) => {
    if (!nonEmpty(child.id) || ids.has(child.id) || child.parentQuestionId !== payload.questionId) issues.push(issue("INVALID_CHILD_IDS", "Child IDs must be unique and owned by the question.", child.id));
    ids.add(child.id);
    if (!validNormalizedLabel(child.normalizedLabel) || !Array.isArray(child.hierarchyPath) || child.hierarchyPath.length === 0) issues.push(issue("INVALID_CHILD_LABEL", "Child labels and hierarchy paths must be explicit.", child.id));
    if (!nonEmpty(child.text) && !validLayoutBlocks(child.layoutBlocks, true) && child.textNormalization?.status !== "LABEL_ONLY_SOURCE") {
      issues.push(issue("CHILD_CONTENT_MISSING", "Child text or layout blocks are required.", child.id));
    }
    if (!validLayoutBlocks(child.layoutBlocks)) issues.push(issue("INVALID_LAYOUT_BLOCK", "Child layout blocks contain an unsupported shape.", child.id));
    if (!MARK_SCHEME_STATUSES.has(child.markScheme?.status)) issues.push(issue("INVALID_MARK_SCHEME_STATUS", "Child mark-scheme status is invalid.", child.id));
    if (child.markScheme?.status === "PRESENT" && !(child.markScheme.entries || []).every((entry) => entry.leafQuestionId === child.id)) {
      issues.push(issue("MARK_SCHEME_ID_MISMATCH", "Mark-scheme entries must map through stable leaf IDs.", child.id));
    }
    if ((child.responseAreas || []).some((area) => area.includeInQuestionText !== false)) issues.push(issue("RESPONSE_AREA_POLLUTION", "Response areas must explicitly be excluded from semantic text.", child.id));
  });
  if (!validLayoutBlocks(payload?.parent?.layoutBlocks)) issues.push(issue("INVALID_LAYOUT_BLOCK", "Parent layout blocks contain an unsupported shape."));
  const quality = payload?.renderingQuality;
  if (!quality || !["PASS", "WARNING", "BLOCKED"].includes(quality.status)) issues.push(issue("INVALID_RENDERING_QUALITY", "Rendering quality status is required."));
  return { status: issues.length ? "FAIL" : "PASS", issues };
}

function evaluateRenderingContractGate(payload, context = {}) {
  const checks = payload?.renderingQuality?.checks || {};
  const requirements = {
    validationStatus: payload?.validationStatus === "PASS",
    canonicalCompletenessStatus: payload?.canonicalCompletenessStatus === "PASS",
    renderingContractStatus: payload?.renderingContractStatus === "PASS",
    canonicalPublishable: payload?.canonicalPublishable === true,
    p0Clear: Number(context.p0Count || 0) === 0,
    p1Clear: Number(context.p1Count || 0) === 0,
    parentOwnershipValid: checks.parentOwnershipValid === true,
    childBoundariesValid: checks.childBoundariesValid === true,
    responseAreaExcluded: checks.responseAreaExcluded === true,
    labelsNormalized: checks.labelsNormalized === true,
    marksMapped: checks.marksMapped === true,
    markSchemeMapped: checks.markSchemeMapped === true,
    nextQuestionLeakageDetected: checks.nextQuestionLeakageDetected === false,
    nextQuestionIsolationValid: checks.nextQuestionIsolationValid === true
  };
  const blockedReasons = Object.entries(requirements).filter(([, passed]) => !passed).map(([name]) => name);
  return { status: blockedReasons.length ? "BLOCKED" : "PASS", requirements, blockedReasons };
}

function evaluateRenderingQuality(payload, options = {}) {
  const children = Array.isArray(payload.children) ? payload.children : [];
  const issues = [];
  const parentOwnershipValid = payload.parent?.status !== "CONFLICT"
    && !(payload.parent?.status === "PRESENT" && children.some((child) => normalizeText(child.text) === normalizeText(payload.parent.text)));
  const childBoundariesValid = unique(children.map((child) => child.id))
    && children.every((child) => child.parentQuestionId === payload.questionId)
    && !hasSiblingLeakage(children);
  const responseAreaExcluded = children.every((child) => (child.responseAreas || []).every((area) => area.includeInQuestionText === false));
  const labelsNormalized = children.every((child) => validNormalizedLabel(child.normalizedLabel) && child.normalizedLabel === normalizedLabel(child.hierarchyPath));
  const marksMapped = payload.marks?.valid === true && children.every((child) => child.marks === null || Number.isInteger(child.marks));
  const markSchemeMapped = children.every((child) => ["PRESENT", "NOT_APPLICABLE", "NO_MAPPING_PRESENT"].includes(child.markScheme?.status)
    && (child.markScheme.status !== "PRESENT" || child.markScheme.entries.every((entry) => entry.leafQuestionId === child.id)));
  const layoutValid = validLayoutBlocks(payload.parent?.layoutBlocks) && children.every((child) => validLayoutBlocks(child.layoutBlocks));
  const nextQuestionLeakageDetected = detectNextQuestionLeakage(children, options.nextQuestion);
  const nextQuestionIsolationValid = !nextQuestionLeakageDetected;
  const sourceTracePresent = hasSourceReference(payload.sourceTrace?.questionPaper)
    && children.every((child) => hasSourceReference(child.sourceTrace?.questionPaper));
  const rawChecks = { parentOwnershipValid, childBoundariesValid, responseAreaExcluded, labelsNormalized, marksMapped, markSchemeMapped, layoutValid, nextQuestionLeakageDetected, nextQuestionIsolationValid, sourceTracePresent };
  const approved = new Set((payload.approvedExceptions || [])
    .filter(validApprovedRenderingException).map((entry) => entry.code));
  const checks = { ...rawChecks };
  for (const [name, passed] of Object.entries(rawChecks)) {
    const failed = name === "nextQuestionLeakageDetected" ? passed : !passed;
    if (!failed) continue;
    const code = qualityCode(name);
    if (approved.has(code)) {
      issues.push(issue(code,
        `Approved R2.6 rendering policy: ${qualityMessage(name)}`,
        null, "WARNING"));
      if (name === "nextQuestionLeakageDetected") checks[name] = false;
      else checks[name] = true;
      continue;
    }
    issues.push(issue(code, qualityMessage(name)));
  }
  for (const code of payload.parent?.issueCodes || []) {
    if (issues.some((entry) => entry.code === code)) continue;
    const severity = code === "PARENT_PREAMBLE_MISSING" || approved.has(code)
      ? "WARNING" : "BLOCKING";
    issues.push(issue(code, parentIssueMessage(code), null, severity));
  }
  const blocking = issues.some((entry) => entry.severity === "BLOCKING");
  return {
    status: blocking ? "BLOCKED" : issues.length ? "WARNING" : "PASS",
    issues,
    checks,
    rawChecks,
    approvedExceptionsApplied: [...approved],
  };
}

function approvedRenderingExceptions(question) {
  return (question?.renderingContract?.approvedExceptions || [])
    .filter(validApprovedRenderingException).map((entry) => ({ ...entry }));
}

function validApprovedRenderingException(entry) {
  return Boolean(entry
    && typeof entry.code === "string"
    && entry.decisionId
    && entry.typedClassification
    && entry.renderingPolicy === "CANONICAL_CHILDREN_ONLY"
    && entry.blankCardPrevented === true
    && entry.marksDoubleCountPrevented === true
    && entry.ordinarySearchSafe === true);
}

function buildParent(question, leaves) {
  const explicit = question.renderingContract?.parent || question.parent;
  const canonicalBoundary = question.canonicalBoundary;
  const canonicalBoundaryCandidate = canonicalBoundary
    && typeof canonicalBoundary.semanticText === "string"
    && canonicalBoundary.boundaryEvidence?.questionMarkerSpanId
    && (!leaves.length || canonicalBoundary.boundaryEvidence?.firstChildMarkerSpanId)
    ? {
        text: canonicalBoundary.semanticText.trim(),
        layoutBlocks: canonicalLayoutBlocks(question.layoutBlocks),
        sourcePages: pageRange(question.pageStart, question.pageEnd),
        sourceSpanIds: [...(canonicalBoundary.ownershipEvidence?.semanticSpanIds || [])],
      }
    : null;
  const candidate = canonicalBoundaryCandidate
    ? canonicalBoundaryCandidate
    : explicit && PARENT_STATUSES.has(explicit.status)
      ? sanitizeParent(explicit)
    : leaves.length
      ? reconstructCanonicalParent(question, leaves).candidate
      : {
          text: String(question.displayText || question.questionText || "").trim(),
          layoutBlocks: canonicalLayoutBlocks(question.layoutBlocks),
          sourcePages: pageRange(question.pageStart, question.pageEnd),
          sourceSpanIds: sourceSpanIds(question.sourceTrace)
        };
  const classification = classifyParentApplicability({ question, children: leaves, canonicalParent: candidate });
  return {
    status: classification.status,
    text: candidate.text || "",
    layoutBlocks: canonicalLayoutBlocks(candidate.layoutBlocks),
    sourcePages: candidate.sourcePages?.length ? candidate.sourcePages : classification.evidence.sourcePages,
    sourceSpanIds: Array.isArray(candidate.sourceSpanIds) ? candidate.sourceSpanIds : [],
    confidence: classification.evidence.ownershipConfidence,
    issueCodes: classification.issueCodes,
    evidence: classification.evidence
  };
}

function buildChild({ leaf, parentQuestionId, paper, markSchemePaper, responseAreas, markScheme }) {
  const hierarchyPath = (Array.isArray(leaf.sectionPath) ? leaf.sectionPath : []).slice(1).map((part) => String(part).toLowerCase());
  const label = normalizedLabel(hierarchyPath);
  const normalization = { normalizedLabel: label, rawLabelText: leaf.rawLabelText };
  const textResult = normalizeQuestionText(leaf.displayText || leaf.questionText || "", normalization);
  const text = textResult.text.trim();
  const textNormalization = leaf.textNormalization || {
    contract: "QUESTION_TEXT_NORMALIZATION_CONTRACT",
    status: textResult.contentStatus,
    removedLabel: textResult.removedLabel
  };
  const blockResult = normalizeQuestionLayoutBlocks(canonicalLayoutBlocks(leaf.questionLayoutBlocks?.length ? leaf.questionLayoutBlocks : leaf.layoutBlocks), normalization);
  const blocks = blockResult.blocks;
  const sourcePages = pageRange(leaf.pageStart, leaf.pageEnd);
  const entries = (markScheme.entries || []).map((entry) => ({
    id: entry.id,
    leafQuestionId: leaf.id,
    questionId: parentQuestionId,
    printedRef: entry.printedRef || entry.questionId || leaf.questionNumber,
    answerText: Array.isArray(entry.answerText) ? entry.answerText.map(String) : [],
    marks: integerOrNull(entry.marks),
    sourcePages: entry.sourcePages || markSchemePages([entry]),
    sourceTrace: entry.sourceTrace || null
  }));
  const markSchemeStatus = markScheme.status || (entries.length ? "PRESENT" : "NO_MAPPING_PRESENT");
  return {
    id: leaf.id,
    label,
    normalizedLabel: label,
    rawLabelText: leaf.rawLabelText || null,
    hierarchyPath,
    parentQuestionId,
    parentChildId: hierarchyPath.length > 1 ? parentChildId(parentQuestionId, hierarchyPath.slice(0, -1)) : null,
    text,
    textNormalization,
    layoutBlocks: blocks,
    marks: integerOrNull(leaf.marks),
    sourcePages,
    responseAreas: responseAreas.map(normalizeResponseArea),
    markSchemeEntryIds: entries.map((entry) => entry.id),
    markScheme: { status: markSchemeStatus, entries },
    sourceTrace: buildSourceTrace(leaf, paper, markSchemePaper, markSchemePages(entries)),
    quality: textNormalization.status === "LABEL_ONLY_SOURCE"
      ? { status: "WARNING", issues: [issue("CONTENT_MISSING_AFTER_LABEL_NORMALIZATION", "The source leaf contained only its structural label.", leaf.id, "WARNING")] }
      : { status: "PASS", issues: [] }
  };
}

function createMarkSchemeMapping(entries, leaf) {
  const mapped = (entries || []).map((entry) => ({ ...entry, leafQuestionId: leaf.id }));
  return { status: mapped.length ? "PRESENT" : "NO_MAPPING_PRESENT", entries: mapped };
}

function emptyMarkSchemeMapping() {
  return { status: "NO_MAPPING_PRESENT", entries: [] };
}

function normalizeResponseArea(area) {
  return {
    ...area,
    page: area.page || area.pageNumber || null,
    leadingLabel: area.leadingLabel || area.source?.leadingLabel?.text || null,
    preserveGeometry: area.preserveGeometry !== false,
    includeInQuestionText: false
  };
}

function buildSourceTrace(record, paper, markSchemePaper, markSchemePagesOverride) {
  return {
    questionPaper: sourceReference(paper, pageRange(record.pageStart, record.pageEnd)),
    markScheme: sourceReference(markSchemePaper, markSchemePagesOverride || []),
    sourceSpanCount: Array.isArray(record.sourceTrace) ? record.sourceTrace.length : 0
  };
}

function sourceReference(paper, pages) {
  if (!paper?.id) return null;
  return {
    paperId: paper.id,
    sourcePages: pages,
    storageKey: paper.storageKey || null,
    originalPdfUrl: paper.storageKey ? `/textbook_syllabus/${String(paper.storageKey).replace(/^\/+/, "")}` : null,
    fileHash: paper.fileHash || null
  };
}

function aggregateMarkScheme(children) {
  const entries = children.flatMap((child) => child.markScheme.entries || []);
  const statuses = new Set(children.map((child) => child.markScheme.status));
  const status = statuses.has("CONFLICT") || statuses.has("BROKEN") ? "CONFLICT" : statuses.has("MISSING") ? "INCOMPLETE" : entries.length ? "COMPLETE" : statuses.has("NO_MAPPING_PRESENT") ? "NO_MAPPING_PRESENT" : "NOT_APPLICABLE";
  return { status, entries };
}

function canonicalLayoutBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];
  return blocks.filter((block) => block && LAYOUT_BLOCK_TYPES.has(block.type)).map((block) => ({ ...block }));
}

function validLayoutBlocks(blocks, requireContent = false) {
  if (!Array.isArray(blocks)) return false;
  if (requireContent && blocks.length === 0) return false;
  return blocks.every((block) => {
    if (!block || !LAYOUT_BLOCK_TYPES.has(block.type)) return false;
    if (block.type === "line_break") return true;
    if (block.type === "list") return Array.isArray(block.items) && block.items.every((item) => nonEmpty(typeof item === "string" ? item : item?.text));
    return nonEmpty(block.text || block.reference || block.formula);
  });
}

function isSupportedContractVersion(version) {
  const match = String(version || "").match(/^(\d+)\.(\d+)\.(\d+)$/);
  return Boolean(match && Number(match[1]) === SUPPORTED_CONTRACT_MAJOR);
}

function normalizedLabel(path) {
  return (path || []).map((part) => `(${String(part).toLowerCase()})`).join("");
}

function validNormalizedLabel(value) {
  return /^(?:\([a-z]+\)|\([ivxlcdm]+\))+$/i.test(String(value || ""));
}

function exactCommonBlocks(sequences) {
  if (!sequences.length || sequences.some((sequence) => !sequence.length)) return [];
  const fingerprint = stableStringify(sequences[0]);
  return sequences.every((sequence) => stableStringify(sequence) === fingerprint) ? sequences[0] : [];
}

function hasSiblingLeakage(children) {
  return children.some((child, index) => {
    const next = children[index + 1];
    if (!next) return false;
    const nextText = layoutPlainText(next.layoutBlocks) || next.text;
    return significantTextIncluded(child.text, nextText) && !independentRepeatedSource(child, next);
  });
}

function independentRepeatedSource(child, next) {
  const leftReference = child.sourceTrace?.questionPaper;
  const rightReference = next.sourceTrace?.questionPaper;
  if (!hasSourceReference(leftReference) || !hasSourceReference(rightReference)
    || leftReference.paperId !== rightReference.paperId || leftReference.fileHash !== rightReference.fileHash) return false;

  // The display projection can reorder a native table's cells. Verify
  // every printed token occurrence; the original layout trace still
  // carries cell order. A text addition or repeated token is unsupported.
  const tokenMultiset = text => (normalizeText(text).match(/[\p{L}\p{N}_]+/gu) || []).sort().join(" ");
  const bodySpans = (candidate, reference) => {
    const blocks = candidate.layoutBlocks || [];
    const traces = blocks.flatMap(block => block.sourceTrace || []);
    const nativeText = tokenMultiset(traces.map(trace => trace.text).join(" "));
    if (!nativeText || tokenMultiset(candidate.text) !== nativeText
      || tokenMultiset(layoutPlainText(blocks)) !== nativeText) return null;
    const ids = new Set();
    for (const trace of traces) {
      const tuple = [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex];
      const box = trace.bbox;
      if (trace.sourceGeometryVerified !== true || !tuple.every(Number.isInteger)
        || !reference.sourcePages.includes(trace.page) || !box
        || ![box.xMin, box.xMax, box.yMin, box.yMax].every(Number.isFinite)) return null;
      const id = tuple.join(":");
      if (ids.has(id)) return null;
      ids.add(id);
    }
    return ids;
  };

  // Identical words can be printed twice. Require two fully traceable text
  // bodies with disjoint PDF token identities before rejecting a textual
  // prefix hit as a false positive. Partial traces still fail closed.
  const left = bodySpans(child, leftReference);
  const right = bodySpans(next, rightReference);
  return Boolean(left && right && [...left].every(id => !right.has(id)));
}

function detectNextQuestionLeakage(children, nextQuestion) {
  if (!nextQuestion) return false;
  const candidate = layoutPlainText(nextQuestion.layoutBlocks) || nextQuestion.displayText || nextQuestion.questionText || "";
  return children.some((child) => significantTextIncluded(child.text, candidate));
}

function significantTextIncluded(haystack, needle) {
  const normalizedNeedle = normalizeText(needle).replace(/^\d+\s+/, "");
  const sample = normalizedNeedle.slice(0, 48).trim();
  return sample.length >= 18 && normalizeText(haystack).includes(sample);
}

function deepRenderingContractProjection(entry) {
  return {
    contractName: entry.contractName,
    contractVersion: entry.contractVersion,
    questionId: entry.questionId,
    parent: entry.parent,
    children: entry.children,
    marks: entry.marks,
    markScheme: entry.markScheme,
    sourceTrace: entry.sourceTrace,
    renderingQuality: entry.renderingQuality,
    renderingContractStatus: entry.renderingContractStatus,
    canonicalPublishable: entry.canonicalPublishable
  };
}

function renderingContractSemanticHash(entries) {
  const hash = crypto.createHash("sha256").update("[");
  for (const [index, entry] of (entries || []).entries()) {
    if (index > 0) hash.update(",");
    hash.update(stableStringify(deepRenderingContractProjection(entry)));
  }
  return hash.update("]").digest("hex");
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function sanitizeParent(parent) {
  return {
    status: parent.status,
    text: String(parent.text || "").trim(),
    layoutBlocks: canonicalLayoutBlocks(parent.layoutBlocks),
    sourcePages: Array.isArray(parent.sourcePages) ? parent.sourcePages : [],
    sourceSpanIds: Array.isArray(parent.sourceSpanIds) ? parent.sourceSpanIds : [],
    confidence: Number.isFinite(parent.confidence) ? parent.confidence : null,
    issueCodes: Array.isArray(parent.issueCodes) ? parent.issueCodes : [],
    evidence: parent.evidence || null
  };
}

function layoutPlainText(blocks) {
  return (blocks || []).flatMap((block) => block.type === "list" ? block.items.map((item) => typeof item === "string" ? item : item.text) : [block.text || block.formula || block.reference || ""]).filter(Boolean).join("\n").trim();
}

function blockPages(blocks) {
  return [...new Set((blocks || []).map((block) => Number(block.page)).filter(Number.isInteger))].sort((a, b) => a - b);
}

function sourceSpanIds(traces) {
  return (traces || []).map((trace) => [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex].join(":"));
}

function markSchemePages(entries) {
  return [...new Set((entries || []).flatMap((entry) => entry.sourcePages || [entry.sourceTrace?.page]).map(Number).filter(Number.isInteger))].sort((a, b) => a - b);
}

function pageRange(start, end) {
  const first = Number(start);
  const last = Number(end);
  if (!Number.isInteger(first)) return [];
  if (!Number.isInteger(last) || last < first) return [first];
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

function parentChildId(parentQuestionId, path) {
  return `${parentQuestionId}-${path.map((part) => String(part).toUpperCase()).join("-")}`;
}

function compareHierarchy(a, b) {
  return String(a.questionNumber || "").localeCompare(String(b.questionNumber || ""), undefined, { numeric: true });
}

function groupBy(values, key) {
  const result = new Map();
  values.forEach((value) => {
    const name = key(value);
    const current = result.get(name) || [];
    current.push(value);
    result.set(name, current);
  });
  return result;
}

function integerOrNull(value) {
  return value !== null && value !== undefined && Number.isInteger(Number(value)) ? Number(value) : null;
}

function hasSourceReference(reference) {
  return Boolean(reference?.paperId && reference?.storageKey && reference?.fileHash && Array.isArray(reference?.sourcePages));
}

function unique(values) {
  return values.every((value, index) => nonEmpty(value) && values.indexOf(value) === index);
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function issue(code, message, childId = null, severity = "BLOCKING") {
  return { code, severity, message, childId };
}

function qualityCode(name) {
  return ({
    parentOwnershipValid: "PARENT_PREAMBLE_OWNERSHIP_CONFLICT",
    childBoundariesValid: "CHILD_BOUNDARY_CONFLICT",
    responseAreaExcluded: "RESPONSE_AREA_POLLUTION",
    labelsNormalized: "LABEL_NORMALIZATION_INVALID",
    marksMapped: "MARKS_MISMATCH",
    markSchemeMapped: "MARK_SCHEME_MAPPING_MISSING",
    layoutValid: "LAYOUT_INVALID",
    nextQuestionLeakageDetected: "NEXT_QUESTION_LEAKAGE",
    nextQuestionIsolationValid: "NEXT_QUESTION_LEAKAGE",
    sourceTracePresent: "SOURCE_TRACE_MISSING"
  })[name] || "RENDERING_CONTRACT_INVALID";
}

function parentIssueMessage(code) {
  return ({
    PARENT_PREAMBLE_MISSING: "Source evidence contains a parent preamble that is absent from Canonical parent content.",
    PARENT_PREAMBLE_OWNERSHIP_CONFLICT: "Parent preamble ownership is ambiguous.",
    PARENT_CHILD_CONTENT_OVERLAP: "Parent content overlaps child-owned content.",
    PARENT_CLASSIFICATION_EVIDENCE_MISSING: "Required source marker evidence is unavailable."
  })[code] || "Parent applicability classification failed.";
}

function qualityMessage(name) {
  return `${name} rendering-contract check failed.`;
}

module.exports = {
  CONTRACT_NAME,
  CONTRACT_VERSION,
  LAYOUT_BLOCK_TYPES,
  buildQuestionRenderingContract,
  createMarkSchemeMapping,
  deepRenderingContractProjection,
  evaluateRenderingQuality,
  evaluateRenderingContractGate,
  isSupportedContractVersion,
  renderingContractSemanticHash,
  stableStringify,
  validateQuestionRenderingContract
};

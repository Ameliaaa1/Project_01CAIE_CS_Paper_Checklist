"use strict";

const BOOLEAN_FIELDS = Object.freeze([
  "textMismatch",
  "displayTextMismatch",
  "searchTextMismatch",
  "semanticMetadataMismatch",
  "repairRequired",
  "approvedDifference",
]);
const NODE_ROLES = new Set([
  "PARENT",
  "STRUCTURAL_CONTAINER",
  "LEAF_CHILD",
  "LEGACY_EXTENSION",
  "LEGACY_CONTAINER",
]);

function compactText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function normalizeSearchText(value) {
  return compactText(value).toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyNodeRole(question, canonicalRecord, actualChildIds = []) {
  const explicitRole = question?.canonicalBoundary?.nodeRole || "";
  if (explicitRole === "APPROVED_LEGACY_EXTENSION") return "LEGACY_EXTENSION";
  if (explicitRole === "LEGACY_STRUCTURAL_CONTAINER") return "LEGACY_CONTAINER";
  if (/STRUCTURAL_CONTAINER/.test(explicitRole)) return "STRUCTURAL_CONTAINER";
  const childIds = new Set([
    ...actualChildIds,
    ...(canonicalRecord?.canonicalChildIds || []),
  ]);
  if (childIds.size || question?.isLeaf === false) return "PARENT";
  return "LEAF_CHILD";
}

function auditSemanticAggregates(store, canonicalRecords, target = {}) {
  const questionById = new Map(store.questions.map((question) => [question.id, question]));
  const canonicalById = new Map(
    canonicalRecords.map((record) => [record.canonicalQuestionId, record]),
  );
  const actualChildrenByParent = new Map();
  for (const question of store.questions) {
    if (!question.parentQuestionId) continue;
    const children = actualChildrenByParent.get(question.parentQuestionId) || [];
    children.push(question.id);
    actualChildrenByParent.set(question.parentQuestionId, children);
  }
  const records = [];
  for (const canonical of canonicalRecords) {
    const question = questionById.get(canonical.canonicalQuestionId);
    const actualChildren = actualChildrenByParent.get(canonical.canonicalQuestionId) || [];
    const nodeRole = classifyNodeRole(question, canonical, actualChildren);
    const canonicalText = compactText(canonical.canonicalText);
    const expectedSearchText = canonicalText ? normalizeSearchText(canonicalText) : null;
    const isExplicitContainer = ["STRUCTURAL_CONTAINER", "LEGACY_CONTAINER"].includes(nodeRole);
    const isNestedEmptyParent = nodeRole === "PARENT" && canonical.depth > 0
      && !canonicalText && (actualChildren.length || canonical.canonicalChildIds.length);
    const isTopLevelAggregateFallback = nodeRole === "PARENT" && canonical.depth === 0
      && !canonicalText && (actualChildren.length || canonical.canonicalChildIds.length);
    const expectedText = isExplicitContainer || isNestedEmptyParent ? "" : canonicalText;
    const expectedDisplayText = expectedText;
    const expectedSearch = isExplicitContainer || isNestedEmptyParent ? null : expectedSearchText;
    const expectedSemanticIds = new Set(canonical.semanticSpanIds || []);
    const actualSemanticIds = new Set(
      question?.canonicalBoundary?.ownershipEvidence?.semanticSpanIds || [],
    );
    const expectedFirstChildMarker = canonical.canonicalChildIds.length
      ? canonicalById.get(canonical.canonicalChildIds[0])?.anchorSpanIds?.[0] || null
      : null;
    const boundaryEvidence = question?.canonicalBoundary?.boundaryEvidence || {};
    const semanticMetadataMismatch = Boolean(canonicalText && (
      expectedSemanticIds.size !== actualSemanticIds.size
      || [...expectedSemanticIds].some((spanId) => !actualSemanticIds.has(spanId))
      || (canonical.canonicalChildIds.length && (
        boundaryEvidence.questionMarkerSpanId !== canonical.anchorSpanIds?.[0]
        || boundaryEvidence.firstChildMarkerSpanId !== expectedFirstChildMarker
      ))
    ));
    const textMismatch = compactText(question?.questionText) !== expectedText;
    const displayTextMismatch = compactText(question?.displayText) !== expectedDisplayText;
    const searchTextMismatch = expectedSearch === null
      ? question?.searchText !== null
      : compactText(question?.searchText) !== expectedSearch;
    const approvedDifference = Boolean(isTopLevelAggregateFallback);
    const mismatch = Boolean(textMismatch || displayTextMismatch || searchTextMismatch
      || semanticMetadataMismatch);
    const repairRequired = Boolean(mismatch && !approvedDifference);
    const classificationCodes = [];
    if (approvedDifference) classificationCodes.push("APPROVED_TOP_LEVEL_SUBTREE_FALLBACK");
    if (isNestedEmptyParent) classificationCodes.push("NESTED_PARENT_WITHOUT_OWNED_PREAMBLE");
    if (textMismatch) classificationCodes.push("QUESTION_TEXT_MISMATCH");
    if (displayTextMismatch) classificationCodes.push("DISPLAY_TEXT_MISMATCH");
    if (searchTextMismatch) classificationCodes.push("SEARCH_TEXT_MISMATCH");
    if (semanticMetadataMismatch) classificationCodes.push("SEMANTIC_METADATA_MISMATCH");
    records.push({
      questionId: canonical.canonicalQuestionId,
      paperId: canonical.paperId,
      nodeRole,
      textMismatch: Boolean(textMismatch),
      displayTextMismatch: Boolean(displayTextMismatch),
      searchTextMismatch: Boolean(searchTextMismatch),
      semanticMetadataMismatch,
      repairRequired,
      approvedDifference,
      classificationCodes,
      canonicalText,
      expectedQuestionText: expectedText,
      expectedDisplayText,
      expectedSearchText: expectedSearch,
      productionQuestionText: question?.questionText ?? null,
      productionDisplayText: question?.displayText ?? null,
      productionSearchText: question?.searchText ?? null,
      canonicalEvidenceIds: [...(canonical.semanticSpanIds || [])],
      actualChildIds: [...actualChildren].sort(),
      canonicalChildIds: [...(canonical.canonicalChildIds || [])],
      isLeaf: question?.isLeaf ?? null,
      depth: question?.depth ?? canonical.depth,
      status: repairRequired ? "FAIL" : "PASS",
    });
  }
  for (const question of store.questions.filter((entry) => !canonicalById.has(entry.id))) {
    const nodeRole = classifyNodeRole(
      question,
      null,
      actualChildrenByParent.get(question.id) || [],
    );
    records.push({
      questionId: question.id,
      paperId: question.paperId,
      nodeRole,
      textMismatch: false,
      displayTextMismatch: false,
      searchTextMismatch: false,
      semanticMetadataMismatch: false,
      repairRequired: false,
      approvedDifference: true,
      classificationCodes: ["APPROVED_LEGACY_DIFFERENCE"],
      canonicalText: null,
      expectedQuestionText: null,
      expectedDisplayText: null,
      expectedSearchText: null,
      productionQuestionText: question.questionText ?? null,
      productionDisplayText: question.displayText ?? null,
      productionSearchText: question.searchText ?? null,
      canonicalEvidenceIds: [],
      actualChildIds: [...(actualChildrenByParent.get(question.id) || [])].sort(),
      canonicalChildIds: [],
      isLeaf: question.isLeaf,
      depth: question.depth,
      status: "PASS",
    });
  }
  const summary = summarize(records);
  return {
    stage: target.stage || null,
    requestedTargetPath: target.requestedTargetPath || null,
    resolvedTargetPath: target.resolvedTargetPath || null,
    targetType: target.targetType || null,
    targetSha256: target.targetSha256 || null,
    ...summary,
    records,
    productionWrite: false,
    status: summary.typeErrorCount === 0 && summary.nodeRoleConflictCount === 0
      ? "PASS" : "BLOCKED",
  };
}

function summarize(records) {
  const mismatchRecords = records.filter((record) =>
    record.textMismatch || record.displayTextMismatch || record.searchTextMismatch
      || record.semanticMetadataMismatch);
  const unresolved = mismatchRecords.filter((record) =>
    !record.repairRequired && !record.approvedDifference);
  const nodeRoleConflicts = records.filter((record) =>
    (record.nodeRole === "LEAF_CHILD" && (record.actualChildIds.length || record.isLeaf === false))
    || (["PARENT", "STRUCTURAL_CONTAINER"].includes(record.nodeRole) && record.isLeaf === true));
  const typeSafety = validateAuditTypeSafety(records);
  return {
    nodesAudited: records.length,
    mismatchCount: mismatchRecords.length,
    textMismatchCount: records.filter((record) => record.textMismatch).length,
    displayTextMismatchCount: records.filter((record) => record.displayTextMismatch).length,
    searchTextMismatchCount: records.filter((record) => record.searchTextMismatch).length,
    semanticMetadataMismatchCount: records.filter((record) =>
      record.semanticMetadataMismatch).length,
    repairRequiredCount: records.filter((record) => record.repairRequired).length,
    approvedDifferenceCount: records.filter((record) => record.approvedDifference).length,
    evidenceIncompleteCount: records.filter((record) =>
      record.canonicalText && record.canonicalEvidenceIds.length === 0).length,
    unresolvedMismatchCount: unresolved.length,
    typeErrorCount: typeSafety.invalidBooleanFieldCount
      + typeSafety.missingRequiredFieldCount
      + typeSafety.invalidStatusValueCount
      + typeSafety.unknownNodeRoleCount,
    nodeRoleConflictCount: nodeRoleConflicts.length,
  };
}

function validateAuditTypeSafety(records) {
  const invalidBooleanFields = [];
  const missingRequiredFields = [];
  const invalidStatuses = [];
  const unknownNodeRoles = [];
  const required = ["questionId", "nodeRole", ...BOOLEAN_FIELDS, "classificationCodes", "status"];
  records.forEach((record, index) => {
    for (const field of required) {
      if (!Object.prototype.hasOwnProperty.call(record, field)) {
        missingRequiredFields.push({ index, questionId: record.questionId || null, field });
      }
    }
    for (const field of BOOLEAN_FIELDS) {
      if (typeof record[field] !== "boolean") {
        invalidBooleanFields.push({
          index,
          questionId: record.questionId || null,
          field,
          actualType: typeof record[field],
          actualValue: record[field],
        });
      }
    }
    if (!["PASS", "FAIL"].includes(record.status)) {
      invalidStatuses.push({ index, questionId: record.questionId || null, value: record.status });
    }
    if (!NODE_ROLES.has(record.nodeRole)) {
      unknownNodeRoles.push({ index, questionId: record.questionId || null, value: record.nodeRole });
    }
  });
  return {
    invalidBooleanFieldCount: invalidBooleanFields.length,
    missingRequiredFieldCount: missingRequiredFields.length,
    invalidStatusValueCount: invalidStatuses.length,
    unknownNodeRoleCount: unknownNodeRoles.length,
    invalidBooleanFields,
    missingRequiredFields,
    invalidStatuses,
    unknownNodeRoles,
    status: !invalidBooleanFields.length && !missingRequiredFields.length
      && !invalidStatuses.length && !unknownNodeRoles.length ? "PASS" : "FAIL",
  };
}

function validateSemanticClosure(records, repairedQuestionIds = new Set()) {
  const mismatchRecords = records.filter((record) =>
    record.textMismatch || record.displayTextMismatch || record.searchTextMismatch
      || record.semanticMetadataMismatch);
  const unclassified = mismatchRecords.filter((record) =>
    !record.repairRequired && !record.approvedDifference);
  const repaired = mismatchRecords.filter((record) => repairedQuestionIds.has(record.questionId));
  const approved = mismatchRecords.filter((record) => record.approvedDifference);
  const unresolved = mismatchRecords.filter((record) =>
    !repairedQuestionIds.has(record.questionId) && !record.approvedDifference);
  const repairFlagMismatch = records.filter((record) =>
    record.repairRequired !== Boolean(
      (record.textMismatch || record.displayTextMismatch || record.searchTextMismatch
        || record.semanticMetadataMismatch)
      && !record.approvedDifference,
    ));
  const expectedUnresolvedCount = mismatchRecords.length - repaired.length - approved.length;
  const violations = [];
  if (unclassified.length) violations.push("MISMATCH_WITHOUT_REPAIR_OR_APPROVAL");
  if (repairFlagMismatch.length) violations.push("REPAIR_REQUIRED_BOOLEAN_NOT_DERIVED_FROM_MISMATCH");
  if (unresolved.length !== expectedUnresolvedCount) violations.push("UNRESOLVED_COUNT_EQUATION_FAILED");
  return {
    mismatchRecordCount: mismatchRecords.length,
    repairedRecordCount: repaired.length,
    approvedDifferenceRecordCount: approved.length,
    expectedUnresolvedMismatchCount: expectedUnresolvedCount,
    unresolvedMismatchCount: unresolved.length,
    unclassifiedMismatchCount: unclassified.length,
    repairFlagMismatchCount: repairFlagMismatch.length,
    violationCount: violations.length,
    violations,
    status: violations.length ? "FAIL" : "PASS",
  };
}

module.exports = {
  BOOLEAN_FIELDS,
  NODE_ROLES,
  auditSemanticAggregates,
  classifyNodeRole,
  compactText,
  normalizeSearchText,
  summarize,
  validateAuditTypeSafety,
  validateSemanticClosure,
};

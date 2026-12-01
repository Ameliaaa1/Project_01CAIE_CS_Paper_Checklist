"use strict";

const {
  CONTRACT,
  CONTRACT_VERSION,
  ISSUE_CODES,
  validateCanonicalQuestionBoundary,
} = require("./canonicalQuestionBoundaryContract");

const STRUCTURAL_CLASSIFICATIONS = new Set([
  "TOP_LEVEL_QUESTION",
  "ALPHA_CHILD",
  "ROMAN_CHILD",
]);
const SEMANTIC_OWNER_BY_CLASSIFICATION = Object.freeze({
  TOP_LEVEL_QUESTION: "PARENT_PREAMBLE",
  ALPHA_CHILD: "CHILD_QUESTION",
  ROMAN_CHILD: "NESTED_CHILD_QUESTION",
});
const RULE_REGISTRY = Object.freeze(Object.values(ISSUE_CODES).map((issueCode) => ({
  ruleId: `RULE_${issueCode}`,
  ruleName: issueCode.toLowerCase().replaceAll("_", " "),
  issueCode,
  contractVersion: CONTRACT_VERSION,
  required: true,
})));

function compactText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function structuralAnchors(anchors) {
  return anchors.filter((anchor) => STRUCTURAL_CLASSIFICATIONS.has(anchor.classification));
}

function hierarchyPath(anchor, anchorById) {
  const labels = [];
  let current = anchor;
  const seen = new Set();
  while (current && !seen.has(current.anchorId)) {
    seen.add(current.anchorId);
    labels.unshift(String(current.normalizedLabel).toLowerCase());
    current = current.parentAnchorId ? anchorById.get(current.parentAnchorId) : null;
  }
  return labels;
}

function buildQuestionTopology(anchors, ownershipAssignments, sourceSpans, visualLines) {
  const structural = structuralAnchors(anchors);
  const anchorById = new Map(structural.map((anchor) => [anchor.anchorId, anchor]));
  const spanById = new Map(sourceSpans.map((span) => [span.spanId, span]));
  const visualOrderByLineId = new Map(
    visualLines.map((line) => [line.visualLineId, line.visualOrder]),
  );
  const childrenByParent = new Map();
  for (const anchor of structural) {
    if (!anchor.parentAnchorId) continue;
    const children = childrenByParent.get(anchor.parentAnchorId) || [];
    children.push(anchor.questionId);
    childrenByParent.set(anchor.parentAnchorId, children);
  }
  return structural.map((anchor) => {
    const ownerType = SEMANTIC_OWNER_BY_CLASSIFICATION[anchor.classification];
    const owned = ownershipAssignments.filter((assignment) =>
      assignment.anchorId === anchor.anchorId
      && assignment.assignedOwnerType === ownerType);
    const ownedSpans = owned.map((assignment) => spanById.get(assignment.spanId))
      .filter(Boolean);
    const visualOrders = ownedSpans.map((span) =>
      visualOrderByLineId.get(span.visualLineId)).filter(Number.isInteger);
    const pages = ownedSpans.map((span) => span.page).filter(Number.isInteger);
    return {
      questionId: anchor.questionId,
      anchorId: anchor.anchorId,
      classification: anchor.classification,
      parentQuestionId: anchor.parentAnchorId
        ? anchorById.get(anchor.parentAnchorId)?.questionId || null
        : null,
      childQuestionIds: (childrenByParent.get(anchor.anchorId) || []).sort(),
      hierarchyPath: hierarchyPath(anchor, anchorById),
      startVisualOrder: visualOrders.length
        ? Math.min(anchor.visualOrder, ...visualOrders)
        : anchor.visualOrder,
      endVisualOrder: visualOrders.length
        ? Math.max(anchor.visualOrder, ...visualOrders)
        : anchor.visualOrder,
      pageStart: pages.length ? Math.min(anchor.page, ...pages) : anchor.page,
      pageEnd: pages.length ? Math.max(anchor.page, ...pages) : anchor.page,
      anchorSpanIds: anchor.sourceSpanIds,
      semanticSpanIds: owned.map((assignment) => assignment.spanId),
    };
  });
}

function buildQuestionBoundaries(topology, ownershipAssignments) {
  return topology.map((node) => ({
    questionId: node.questionId,
    anchorId: node.anchorId,
    parentQuestionId: node.parentQuestionId,
    childQuestionIds: node.childQuestionIds,
    startVisualOrder: node.startVisualOrder,
    endVisualOrder: node.endVisualOrder,
    pageStart: node.pageStart,
    pageEnd: node.pageEnd,
    semanticSpanIds: node.semanticSpanIds,
    markSpanIds: ownershipAssignments.filter((assignment) =>
      assignment.questionId === node.questionId
      && assignment.assignedOwnerType === "MARK_ALLOCATION")
      .map((assignment) => assignment.spanId),
    excludedSpanIds: ownershipAssignments.filter((assignment) =>
      assignment.questionId === node.questionId
      && assignment.assignedOwnerType === "EXCLUDED_PAGE_MATERIAL")
      .map((assignment) => assignment.spanId),
  }));
}

function canonicalChild(node, boundary, sourceSpans, anchors) {
  const spanById = new Map(sourceSpans.map((span) => [span.spanId, span]));
  const anchor = anchors.find((record) => record.anchorId === node.anchorId);
  const structuralSpanIds = new Set(anchor?.sourceSpanIds || []);
  const traceSpans = boundary.semanticSpanIds.map((spanId) => spanById.get(spanId))
    .filter(Boolean);
  const semanticSpans = traceSpans.filter((span) =>
    !structuralSpanIds.has(span.spanId)
    && span.classification === "QUESTION_SEMANTIC_TEXT");
  return {
    id: node.questionId,
    questionId: node.questionId,
    parentQuestionId: node.parentQuestionId,
    hierarchyPath: node.hierarchyPath,
    text: compactText(semanticSpans.map((span) => span.text).join(" ")),
    sourceTrace: {
      questionPaper: {
        paperId: sourceSpans[0]?.paperId || null,
      },
      spans: traceSpans.map((span) => ({
        spanId: span.spanId,
        page: span.page,
        blockIndex: span.blockIndex,
        lineIndex: span.lineIndex,
        spanIndex: span.spanIndex,
        tokenIndex: span.tokenIndex,
        text: span.text,
        bbox: span.bbox,
      })),
    },
  };
}

function buildCanonicalBoundaryValidatorInput(artifacts) {
  const {
    paperId,
    sourceSpans,
    visualLines,
    anchors,
    ownershipAssignments,
  } = artifacts;
  const topology = buildQuestionTopology(
    anchors,
    ownershipAssignments,
    sourceSpans,
    visualLines,
  );
  const boundaries = buildQuestionBoundaries(topology, ownershipAssignments);
  const boundaryByQuestionId = new Map(
    boundaries.map((boundary) => [boundary.questionId, boundary]),
  );
  const visualOrderByLineId = new Map(
    visualLines.map((line) => [line.visualLineId, line.visualOrder]),
  );
  const contractSourceSpans = sourceSpans.map((span) => ({
    ...span,
    visualOrder: visualOrderByLineId.get(span.visualLineId) ?? span.globalOrder,
  }));
  const contractVisualLines = visualLines.map((line) => ({
    visualLineId: line.visualLineId,
    page: line.page,
    spanIds: line.spanIds,
    top: line.visualOrder,
    left: line.bbox?.x0 ?? 0,
  }));
  const contractAssignments = ownershipAssignments.map((assignment) => ({
    spanId: assignment.spanId,
    ownerType: assignment.assignedOwnerType,
    ownerId: assignment.assignedOwnerId,
    childId: ["CHILD_QUESTION", "NESTED_CHILD_QUESTION"].includes(
      assignment.assignedOwnerType,
    ) ? assignment.questionId : null,
    questionId: assignment.questionId,
    anchorId: assignment.anchorId,
    ownerPath: assignment.ownerPath,
  }));
  const children = topology.map((node) => canonicalChild(
    node,
    boundaryByQuestionId.get(node.questionId),
    contractSourceSpans,
    anchors,
  ));
  return {
    paperId,
    contractName: CONTRACT,
    contractVersion: CONTRACT_VERSION,
    sourceSpanCount: contractSourceSpans.length,
    visualLineCount: contractVisualLines.length,
    structuralAnchors: structuralAnchors(anchors),
    questionTopology: topology,
    ownershipAssignments: contractAssignments,
    markAllocations: contractAssignments.filter(
      (assignment) => assignment.ownerType === "MARK_ALLOCATION",
    ),
    excludedMaterial: contractAssignments.filter(
      (assignment) => assignment.ownerType === "EXCLUDED_PAGE_MATERIAL",
    ),
    questionBoundaries: boundaries,
    validatorInput: {
      contractVersion: CONTRACT_VERSION,
      paper: { id: paperId, paperId },
      sourceSpans: contractSourceSpans,
      visualLines: contractVisualLines,
      anchors: structuralAnchors(anchors),
      ownershipAssignments: contractAssignments,
      canonicalQuestion: { id: paperId, questionId: paperId },
      topologyState: { reviewed: true },
      children,
      parent: null,
      nextQuestion: null,
    },
  };
}

function executeCanonicalBoundaryValidator(adapterOutput) {
  return validateCanonicalQuestionBoundary(adapterOutput.validatorInput);
}

module.exports = {
  RULE_REGISTRY,
  buildQuestionTopology,
  buildQuestionBoundaries,
  buildCanonicalBoundaryValidatorInput,
  executeCanonicalBoundaryValidator,
};

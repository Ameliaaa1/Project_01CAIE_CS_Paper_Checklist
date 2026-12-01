"use strict";

function semanticSpanIds(question) {
  const boundary = question?.canonicalBoundary || {};
  return [...new Set([
    ...(boundary.ownershipEvidence?.semanticSpanIds || []),
    ...(boundary.boundaryEvidence?.semanticSpanIds || []),
    ...(boundary.semanticSpanIds || []),
  ])];
}

function setSemanticSpanIds(question, spanIds) {
  const ids = [...new Set(spanIds)];
  const boundary = question.canonicalBoundary ||= {};
  const ownership = boundary.ownershipEvidence ||= {};
  const boundaryEvidence = boundary.boundaryEvidence ||= {};
  ownership.semanticSpanIds = [...ids];
  boundaryEvidence.semanticSpanIds = [...ids];
  if (Object.hasOwn(boundary, "semanticSpanIds")) {
    boundary.semanticSpanIds = [...ids];
  }
}

function parentMap(store) {
  return new Map((store.questions || []).map((question) => [
    question.id,
    question.parentQuestionId || null,
  ]));
}

function ancestors(questionId, parents) {
  const values = [];
  const seen = new Set();
  let current = parents.get(questionId);
  while (current && !seen.has(current)) {
    seen.add(current);
    values.push(current);
    current = parents.get(current);
  }
  return values;
}

function topLevelOwner(questionId, parents) {
  let current = questionId;
  const seen = new Set();
  while (parents.get(current) && !seen.has(current)) {
    seen.add(current);
    current = parents.get(current);
  }
  return current;
}

function relationship(ownerIds, parents) {
  if (ownerIds.some((left) => ownerIds.some((right) =>
    left !== right && ancestors(right, parents).includes(left)))) {
    return "ANCESTOR_CHILD";
  }
  const directParents = new Set(ownerIds.map((id) => parents.get(id) || null));
  if (directParents.size === 1) return "SIBLING";
  const topLevels = new Set(ownerIds.map((id) => topLevelOwner(id, parents)));
  return topLevels.size > 1 ? "CROSS_TOP_LEVEL" : "UNRELATED";
}

function collisionClassification(relation, legacyReuse = false) {
  if (legacyReuse) return "LEGACY_SOURCE_ID_REUSE";
  if (relation === "ANCESTOR_CHILD") return "ANCESTOR_CHILD_OVERLAP";
  if (relation === "SIBLING") return "SIBLING_OVERLAP";
  if (relation === "CROSS_TOP_LEVEL") {
    return "CROSS_TOP_LEVEL_QUESTION_OVERLAP";
  }
  return "UNRELATED_QUESTION_OVERLAP";
}

function buildGlobalSemanticOwnerIndex(store, options = {}) {
  const ownersBySpan = new Map();
  const questionById = new Map((store.questions || []).map((question) => [
    question.id,
    question,
  ]));
  const parents = parentMap(store);
  for (const question of store.questions || []) {
    for (const spanId of semanticSpanIds(question)) {
      const owners = ownersBySpan.get(spanId) || [];
      if (!owners.includes(question.id)) owners.push(question.id);
      ownersBySpan.set(spanId, owners);
    }
  }
  const entries = [...ownersBySpan.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([spanId, ownerQuestionIds]) => {
      const papers = [...new Set(ownerQuestionIds.map((id) =>
        questionById.get(id)?.paperId).filter(Boolean))];
      const relation = relationship(ownerQuestionIds, parents);
      const source = options.spanById?.get(spanId) || null;
      return {
        spanId,
        semanticOwnerQuestionIds: [...ownerQuestionIds].sort(),
        ownerCount: ownerQuestionIds.length,
        paperIds: papers,
        relationship: ownerQuestionIds.length > 1 ? relation : "SINGLE_OWNER",
        page: source?.page ?? null,
        bbox: source?.bbox ?? null,
        text: source?.text ?? null,
      };
    });
  const collisions = entries.filter((entry) => entry.ownerCount > 1);
  const countRelation = (value) => collisions.filter((entry) =>
    entry.relationship === value).length;
  return {
    ownershipSource:
      "candidate canonicalBoundary ownershipEvidence semanticSpanIds",
    semanticSpanCount: entries.length,
    singleOwnedSpanCount: entries.length - collisions.length,
    multiOwnedSpanCount: collisions.length,
    zeroOwnedExpectedSemanticSpanCount: 0,
    ancestorChildCollisionCount: countRelation("ANCESTOR_CHILD"),
    siblingCollisionCount: countRelation("SIBLING"),
    unrelatedQuestionCollisionCount: countRelation("UNRELATED"),
    crossTopLevelQuestionCollisionCount: countRelation("CROSS_TOP_LEVEL"),
    crossPaperCollisionCount: collisions.filter((entry) =>
      entry.paperIds.length > 1).length,
    entries,
    collisions,
    status: collisions.length ? "BLOCKED" : "PASS",
  };
}

function validateGlobalSingleOwner(store, target, options = {}) {
  const index = buildGlobalSemanticOwnerIndex(store, options);
  const rawIssues = index.collisions.map((collision) => ({
    severity: "P1",
    checkName: "SINGLE_OWNER",
    spanId: collision.spanId,
    ownerQuestionIds: collision.semanticOwnerQuestionIds,
    relationship: collision.relationship,
    generatedDirectlyByValidator: true,
    message: `Semantic span ${collision.spanId} has ${collision.ownerCount} owners.`,
  }));
  return {
    targetType: target.targetType,
    targetPath: target.targetPath,
    targetSha256: target.targetSha256,
    ownershipSource: index.ownershipSource,
    semanticSpanCount: index.semanticSpanCount,
    multiOwnedSemanticSpanCount: index.multiOwnedSpanCount,
    ancestorChildSemanticCollisionCount: index.ancestorChildCollisionCount,
    siblingSemanticCollisionCount: index.siblingCollisionCount,
    unrelatedSemanticSpanCollisionCount:
      index.unrelatedQuestionCollisionCount,
    crossTopLevelQuestionCollisionCount:
      index.crossTopLevelQuestionCollisionCount,
    crossPaperSemanticCollisionCount: index.crossPaperCollisionCount,
    rawIssueCount: rawIssues.length,
    rawIssues,
    status: rawIssues.length ? "BLOCKED" : "PASS",
  };
}

function classifyCollision(entry, questionById, actualAnchorQuestionIds) {
  const roles = entry.semanticOwnerQuestionIds.map((id) =>
    questionById.get(id)?.canonicalBoundary?.nodeRole || "UNKNOWN");
  const legacyReuse = entry.semanticOwnerQuestionIds.some((id) =>
    !actualAnchorQuestionIds.has(id)
    || /LEGACY/.test(questionById.get(id)?.canonicalBoundary?.nodeRole || ""));
  return {
    spanId: entry.spanId,
    paperId: entry.paperIds[0] || null,
    page: entry.page,
    bbox: entry.bbox,
    text: entry.text,
    ownerQuestionIds: entry.semanticOwnerQuestionIds,
    ownerRoles: roles,
    relationship: entry.relationship,
    classification: collisionClassification(entry.relationship, legacyReuse),
  };
}

module.exports = {
  ancestors,
  buildGlobalSemanticOwnerIndex,
  classifyCollision,
  collisionClassification,
  parentMap,
  relationship,
  semanticSpanIds,
  setSemanticSpanIds,
  topLevelOwner,
  validateGlobalSingleOwner,
};

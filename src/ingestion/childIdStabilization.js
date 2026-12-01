function stabilizeChildIds({ questionId, oldChildren = [], newChildren = [] } = {}) {
  const duplicateNewIds = duplicates(newChildren.map((child) => child.id));
  const newById = new Map(newChildren.map((child) => [child.id, child]));
  const unchangedIds = oldChildren.filter((child) => newById.has(child.id)).map((child) => child.id);
  const unmatchedOld = oldChildren.filter((child) => !newById.has(child.id));
  const migrations = unmatchedOld.map((oldChild) => {
    const ranked = newChildren.map((newChild, index) => ({ newChild, index, score: semanticIdentityScore(oldChild, newChild) }))
      .sort((a, b) => b.score - a.score || a.index - b.index || a.newChild.id.localeCompare(b.newChild.id));
    const selected = ranked[0] || null;
    if (!selected || selected.score < 1) return null;
    return {
      questionId,
      oldChildId: oldChild.id,
      newChildId: selected.newChild.id,
      migrationType: migrationType(oldChild, selected.newChild),
      reason: migrationReason(oldChild, selected.newChild),
      aliasRetained: true,
      evidence: {
        score: Number(selected.score.toFixed(3)),
        oldHierarchyPath: hierarchyPath(oldChild),
        newHierarchyPath: hierarchyPath(selected.newChild),
        oldMarks: oldChild.marks ?? null,
        newMarks: selected.newChild.parserMarks ?? selected.newChild.marks ?? null,
        sourcePageOverlap: pageOverlap(oldChild, selected.newChild),
        semanticTextSimilarity: Number(tokenSimilarity(textOf(oldChild), textOf(selected.newChild)).toFixed(3))
      }
    };
  }).filter(Boolean);
  const mappedOld = new Set([...unchangedIds, ...migrations.map((entry) => entry.oldChildId)]);
  const unmappedOldIds = oldChildren.map((child) => child.id).filter((id) => !mappedOld.has(id));
  return {
    status: !duplicateNewIds.length && !unmappedOldIds.length ? "PASS" : "FAIL",
    questionId,
    unchangedIds,
    migrations,
    retiredIds: migrations.map((entry) => entry.oldChildId),
    unmappedOldIds,
    duplicateNewIds,
    aliases: Object.fromEntries(migrations.map((entry) => [entry.oldChildId, entry.newChildId]))
  };
}

function semanticIdentityScore(oldChild, newChild) {
  const oldPath = hierarchyPath(oldChild);
  const newPath = hierarchyPath(newChild);
  const oldMarks = oldChild.marks;
  const newMarks = newChild.parserMarks ?? newChild.marks;
  let score = tokenSimilarity(textOf(oldChild), textOf(newChild)) * 6;
  if (oldPath.join("/") === newPath.join("/")) score += 8;
  if (oldPath.at(-1) && oldPath.at(-1) === newPath.at(-1)) score += 4;
  if (oldPath[0] && oldPath[0] === newPath[0]) score += 2;
  if (isPathAncestor(oldPath, newPath)) score += 3;
  if (oldMarks !== null && oldMarks !== undefined && Number(oldMarks) === Number(newMarks)) score += 4;
  if (pageOverlap(oldChild, newChild)) score += 1;
  return score;
}

function migrationType(oldChild, newChild) {
  const oldPath = hierarchyPath(oldChild);
  const newPath = hierarchyPath(newChild);
  if (isPathAncestor(oldPath, newPath)) return "OLD_FALSE_SPLIT";
  if (oldPath.at(-1) === newPath.at(-1) && oldPath[0] !== newPath[0]) return "HIERARCHY_CORRECTION";
  return "OLD_FALSE_SPLIT";
}
function migrationReason(oldChild, newChild) {
  const type = migrationType(oldChild, newChild);
  if (type === "HIERARCHY_CORRECTION") return "The old ID encoded the wrong printed parent path; the alias resolves to the source-verified hierarchy.";
  return "The old record was a non-semantic structural/table split; its alias resolves to the surviving printed child.";
}
function hierarchyPath(child) { if (Array.isArray(child.hierarchyPath)) return child.hierarchyPath.map(normalizeLabel); if (Array.isArray(child.sectionPath)) return child.sectionPath.slice(1).map(normalizeLabel); return String(child.id || "").split(/-Q\d+-/)[1]?.split("-").map(normalizeLabel) || []; }
function normalizeLabel(value) { return String(value || "").toLowerCase(); }
function isPathAncestor(first, second) { return first.length > 0 && first.length < second.length && first.every((part, index) => part === second[index]); }
function textOf(child) { return String(child.text || child.questionText || child.displayText || ""); }
function tokenSimilarity(first, second) { const a = new Set(tokens(first)); const b = new Set(tokens(second)); if (Math.min(a.size, b.size) < 3) return 0; return [...a].filter((token) => b.has(token)).length / Math.min(a.size, b.size); }
function tokens(value) { return String(value || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || []; }
function pageOverlap(first, second) { const a = pageSet(first); const b = pageSet(second); return [...a].some((page) => b.has(page)); }
function pageSet(child) { if (Array.isArray(child.sourcePages)) return new Set(child.sourcePages.map(Number)); const start = Number(child.pageStart); const end = Number(child.pageEnd || start); return Number.isInteger(start) ? new Set(Array.from({ length: Math.max(start, end) - start + 1 }, (_, index) => start + index)) : new Set(); }
function duplicates(values) { const seen = new Set(); const duplicate = new Set(); for (const value of values) seen.has(value) ? duplicate.add(value) : seen.add(value); return [...duplicate]; }

module.exports = { semanticIdentityScore, stabilizeChildIds };

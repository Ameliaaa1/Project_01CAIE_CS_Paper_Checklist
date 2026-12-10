"use strict";

const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

const PRACTICE_FILE = "practice-patches.json";
const sha256 = /^[a-f0-9]{64}$/;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const gray = { 2: ["0", "1"], 4: ["00", "01", "11", "10"] };
const textResponse = new Set(["inferred_text_response_area", "structured_response_area"]);
const geometryKeys = ["xMin", "yMin", "xMax", "yMax"];

function validBox(box) {
  return box && geometryKeys.every(key => Number.isFinite(box[key])) &&
    box.xMin < box.xMax && box.yMin < box.yMax;
}

function contains(outer, inner, tolerance = 0.1) {
  return validBox(outer) && validBox(inner) && inner.xMin >= outer.xMin - tolerance &&
    inner.yMin >= outer.yMin - tolerance && inner.xMax <= outer.xMax + tolerance && inner.yMax <= outer.yMax + tolerance;
}

function itemOwner(item, questionId) {
  return item.leafId || item.canonicalOwnerId || questionId;
}

function placedOn(item, questionId, scope, page) {
  return item.page === page && item.scope !== "sharedContext" && itemOwner(item, questionId) === scope;
}

function proofOfFixedCode(item) {
  return item.type === "code" && !item.nodeId && Array.isArray(item.lines) && item.lines.length > 0 &&
    item.lines.every(line => !line.slotIds?.length && !line.parts?.some(part => part.type === "response"));
}

function adjacentSiblings(fill, loop) {
  if (!Array.isArray(fill.hierarchyPath) || !haveSameParent(fill.hierarchyPath, loop.hierarchyPath)) return false;
  return ["i:ii", "a:b", "b:c"].includes(fill.hierarchyPath.at(-1) + ":" + loop.hierarchyPath.at(-1));
}

function haveSameParent(first, second) {
  return Array.isArray(second) && isDeepStrictEqual(first.slice(0, -1), second.slice(0, -1));
}

function validMap(node, questionId, scopes, page) {
  const height = node.rowLabels?.length, width = node.columnLabels?.length;
  const fill = scopes.get(node.fillScopeId);
  const loop = scopes.get(node.loopScopeId);
  if (!loop?.physicalPages.includes(page) || node.prefilled !== !node.fillScopeId ||
      (node.prefilled && node.fillAreaId !== null) || (node.fillScopeId && (
    !fill?.physicalPages.includes(page) || !adjacentSiblings(fill, loop) ||
    typeof node.fillAreaId !== "string" || (node.fillAreaId !== "table-response-1" &&
      !node.fillAreaId.startsWith(node.fillScopeId + "::")))) ||
    !node.loopAreaId?.startsWith(node.loopScopeId + "::") ||
    node.ownerQuestionId !== (node.fillScopeId || questionId) ||
    !isDeepStrictEqual(node.rowLabels, gray[height]) || !isDeepStrictEqual(node.columnLabels, gray[width]) ||
    width !== 4 || ![2, 4].includes(height) || !contains(node.sourceBbox, node.sourceBodyBbox) ||
    !Array.isArray(node.nativePdfDrawingIndexes) || !node.nativePdfDrawingIndexes.length ||
    new Set(node.nativePdfDrawingIndexes).size !== node.nativePdfDrawingIndexes.length ||
    !node.nativePdfDrawingIndexes.every(n => Number.isInteger(n) && n >= 0) ||
    typeof node.rowAxis !== "string" || node.rowAxis.length !== Math.log2(height) ||
    typeof node.columnAxis !== "string" || node.columnAxis.length !== Math.log2(width) ||
    !/^[A-Z]{3,4}$/.test(node.rowAxis + node.columnAxis) ||
    new Set(node.rowAxis + node.columnAxis).size !== node.rowAxis.length + node.columnAxis.length ||
    !Array.isArray(node.cells) || node.cells.length !== height * width) return false;

  const positions = new Map();
  for (const cell of node.cells) {
    const position = cell.rowIndex * width + cell.columnIndex;
    if (!Number.isInteger(cell.rowIndex) || cell.rowIndex < 0 || cell.rowIndex >= height ||
        !Number.isInteger(cell.columnIndex) || cell.columnIndex < 0 || cell.columnIndex >= width ||
        positions.has(position) || !contains(node.sourceBodyBbox, cell.bbox) || cell.editable !== Boolean(fill) ||
        (fill ? cell.value !== "" : !["0", "1"].includes(cell.value))) return false;
    positions.set(position, cell.bbox);
  }
  const near = (first, second) => Math.abs(first - second) <= .4;
  return [...positions].every(([index, box]) => {
    const col = index % width, row = Math.floor(index / width);
    const column = positions.get(col), band = positions.get(row * width);
    const left = col && positions.get(index - 1), above = row && positions.get(index - width);
    return near(column.xMin, box.xMin) && near(column.xMax, box.xMax) &&
      near(band.yMin, box.yMin) && near(band.yMax, box.yMax) &&
      near(left ? left.xMax : node.sourceBodyBbox.xMin, box.xMin) &&
      near(above ? above.yMax : node.sourceBodyBbox.yMin, box.yMin) &&
      (col !== width - 1 || near(box.xMax, node.sourceBodyBbox.xMax)) &&
      (row !== height - 1 || near(box.yMax, node.sourceBodyBbox.yMax));
  });
}

function validKmapBinding(binding, item, node, patch, flow, questionId) {
  const role = item.type === "kmapGrid" ? "GRID" : "LOOP";
  if (!binding || binding.role !== role || binding.nodeId !== node.nodeId ||
      !Array.isArray(binding.sourcePlacements) || binding.sourcePlacements.length !== patch.remove.length ||
      !binding.sourcePlacements.every(({ index, type, sha256 }, i) =>
        index === patch.remove[i] && flow.question[index]?.type === type && digest(flow.question[index]) === sha256)) return false;
  const fillCue = flow.question[binding.fillCueIndex];
  const loopCue = flow.question[binding.loopCueIndex];
  const loopHeading = flow.question[binding.loopHeadingIndex];
  if (fillCue?.type !== "text" || fillCue.page !== patch.page ||
      !/Karnaugh map|K[‐‑-]map/i.test(fillCue.text) ||
      (node.fillScopeId ? itemOwner(fillCue, questionId) !== node.fillScopeId : fillCue.scope !== "sharedContext") ||
      loopHeading?.type !== "heading" || loopHeading.leafId !== node.loopScopeId || loopHeading.page !== patch.page ||
      loopCue?.type !== "text" || !placedOn(loopCue, questionId, node.loopScopeId, patch.page) ||
      !/Draw loop/i.test(loopCue.text) || binding.fillCueIndex >= binding.loopHeadingIndex ||
      binding.loopHeadingIndex >= binding.loopCueIndex) return false;
  return role === "GRID"
    ? patch.remove.every(index => index > binding.fillCueIndex && index < binding.loopHeadingIndex)
    : patch.at === binding.loopCueIndex + 1;
}

function validOriginalGrid(node, entries, original, loopSource) {
  const responses = entries.filter(item => item.type === "response");
  const structures = entries.filter(item => item.type === "table" || item.type === "figure");
  if (responses.length > 1 || structures.length > 1) return false;
  const found = original.get(structures[0]?.nodeId);
  const oldCells = found?.nodeType === "TABLE" ? found.rows.flatMap(row => row.cells) : [];
  if (node.prefilled) {
    const oldLoop = original.get(loopSource?.nodeId);
    return responses.length === 0 && found?.nodeType === "TABLE" && oldLoop?.nativeGridReference?.nodeId === found.nodeId &&
      oldCells.every(cell => !cell.editable) &&
      node.cells.every(cell => !cell.draftIdentity && oldCells.some(old =>
        old.rowIndex === cell.rowIndex + 1 && old.columnIndex === cell.columnIndex + 1 && old.text === cell.value));
  }
  if (responses.length) {
    return responses[0].areaId === node.fillAreaId && oldCells.every(cell => !cell.editable) &&
      node.cells.every(cell => !cell.draftIdentity);
  }
  return found?.nodeType === "TABLE" && found.ownerQuestionId === node.fillScopeId &&
    found.responseAreaId === node.fillAreaId && oldCells.filter(cell => cell.editable).length === node.cells.length &&
    node.cells.every(cell => {
      const r = cell.rowIndex + 1, c = cell.columnIndex + 1;
      return isDeepStrictEqual(cell.draftIdentity, [found.nodeId, r, c]) && oldCells.some(old =>
        old.rowIndex === r && old.columnIndex === c && old.editable && !old.text && contains(old.bbox, cell.bbox, .4));
    });
}

function validFormula(item, node, patch) {
  const proof = node.nativeFormula;
  if (node.nodeType !== "FORMULA_PDF_REGION" || node.ownerQuestionId !== patch.scopeId ||
      !["BOOLEAN_OVERLINE", "POSITIONED_SCRIPT"].includes(proof?.kind) ||
      !Array.isArray(proof.physicalLines) || !proof.physicalLines.length ||
      !proof.physicalLines.some(line => proof.kind === "BOOLEAN_OVERLINE" ? line.overlines?.length : line.scripts?.length) ||
      typeof item.alt !== "string" || !item.alt.trim() || item.alt.length > 1200 ||
      !isDeepStrictEqual(proof.itemBindings, patch.removeBindings) ||
      !isDeepStrictEqual(node.sourceBbox, item.bbox)) return false;
  return /^crops\/[a-f0-9]{64}\.png$/.test(node.visualAsset) &&
    sha256.test(node.assetSha256) && node.visualAsset === `crops/${node.assetSha256}.png`;
}

function canReplaceMapSource(source, patch, item, node, questionId, structures) {
  if (item.type === "kmapLoop") {
    if (!placedOn(source, questionId, node.loopScopeId, patch.page) || source.areaId !== node.loopAreaId) return false;
    if (source.type === "response") return source.responseType === "visual_response_area";
    if (source.type !== "drawingResponse") return false;
    const old = structures.get(source.nodeId);
    return !node.fillScopeId && old?.nodeType === "VISUAL_PRACTICE_PDF" && old.nativeGridReference &&
      old.ownerQuestionId === node.loopScopeId && old.sourcePdfSha256 === node.sourcePdfSha256;
  }
  const sameScope = node.fillScopeId
    ? placedOn(source, questionId, node.fillScopeId, patch.page)
    : source.page === patch.page && source.scope === "sharedContext" &&
      [questionId, node.loopScopeId].includes(itemOwner(source, questionId));
  if (!sameScope) return false;
  if (source.type === "response") return Boolean(node.fillScopeId) && textResponse.has(source.responseType) &&
    source.areaId === node.fillAreaId && !source.nodeId;
  if (!["text", "table", "figure"].includes(source.type) || !contains(node.sourceBbox, source.bbox, 5)) return false;
  if (source.type === "text") return source.text?.trim().split(/\s+/).every(value =>
    value === node.rowAxis || value === node.columnAxis || node.rowLabels.includes(value) || node.columnLabels.includes(value));
  const priorNode = structures.get(source.nodeId);
  if (!priorNode?.sourcePageNumbers?.includes(patch.page) || priorNode.sourcePdfSha256 !== node.sourcePdfSha256 ||
      !isDeepStrictEqual(priorNode.sourceBbox, source.bbox)) return false;
  return source.type === "figure" ? priorNode.nodeType === "VISUAL_SEMANTIC_REGION" : priorNode.nodeType === "TABLE" &&
    (!priorNode.responseAreaId || priorNode.responseAreaId === node.fillAreaId);
}

function applyPracticePatches(record, prior, row) {
  const { questionId } = record.identity;
  const qp = record.sourceReferences.questionPaper;
  const flow = prior.renderedFlow;
  const scopes = new Map(record.content.subQuestionStructure.map(scope => [scope.questionId, scope]));
  const reject = message => { throw new Error(`Practice presentation for ${questionId}: ${message}`); };
  if (row.questionId !== questionId || row.pdfSha256 !== qp.fileHash || row.baseFlowSha256 !== digest(flow) ||
      !Array.isArray(row.patches) || !row.patches.length) reject("source identity or prior presentation changed");
  const original = new Map(prior.structures.map(node => [node.nodeId, node]));
  const newNodes = new Map();
  for (const patch of row.patches) {
    if (!Array.isArray(patch.structures) || patch.structures.length > 1) reject("invalid display structures");
    for (const node of patch.structures) {
      if (original.has(node.nodeId) || newNodes.has(node.nodeId) ||
          !node.nodeId?.startsWith(questionId + "::") && !node.nodeId?.startsWith(questionId + "-") ||
          node.sourceOwning !== false || node.sourcePdfSha256 !== qp.fileHash || !validBox(node.sourceBbox) ||
          !isDeepStrictEqual(node.sourcePageNumbers, [patch.page])) reject("unbound display identity");
      newNodes.set(node.nodeId, node);
    }
  }

  const used = new Map();
  const removals = new Set();
  const insertions = new Map();
  for (const patch of row.patches) {
    const { scopeId, page, at, remove, items, removeBindings } = patch;
    const scope = scopes.get(scopeId);
    if (!scope?.physicalPages.includes(page) || !qp.pages.includes(page) || !Number.isInteger(at) ||
        !Array.isArray(items) || items.length !== 1 || !Array.isArray(remove) || !remove.length ||
        !remove.includes(at) || !Array.isArray(removeBindings) || removeBindings.length !== remove.length ||
        insertions.has(at)) reject("invalid scope or placement");
    const [item] = items;
    const node = newNodes.get(item.nodeId);
    if (!node || item.page !== page || itemOwner(item, questionId) !== scopeId) reject("unbound display placement");
    const map = node.nodeType === "KMAP_PRACTICE";
    if (map) {
      if (!["kmapGrid", "kmapLoop"].includes(item.type) || !validMap(node, questionId, scopes, page) ||
          !validKmapBinding(patch.kmapBinding, item, node, patch, flow, questionId) ||
          (item.type === "kmapGrid" && (scopeId !== (node.fillScopeId || questionId) || (item.areaId ?? null) !== (node.fillAreaId ?? null))) ||
          (item.type === "kmapLoop" && (scopeId !== node.loopScopeId || item.areaId !== node.loopAreaId || remove.length !== 1))) {
        reject("invalid linked Karnaugh map");
      }
    } else if (item.type !== "formulaFigure" || !validFormula(item, node, patch)) reject("invalid formula crop");

    const sources = remove.map(index => flow.question[index]);
    if (sources.some(source => !source)) reject("missing source placement");
    if (map && item.type === "kmapGrid" &&
        !validOriginalGrid(node, sources, original, flow.question[patch.kmapBinding.loopCueIndex + 1])) {
      reject("original fill response changed");
    }
    if (!map) {
      const sourceIds = [...new Set(sources.flatMap(source => source.sourceSpanIds || []))];
      if (!sourceIds.length || !isDeepStrictEqual(item.sourceSpanIds, sourceIds) ||
          !isDeepStrictEqual(node.sourceSpanIds, sourceIds)) reject("formula source spans changed");
    }
    for (const [ordinal, index] of remove.entries()) {
      const source = flow.question[index];
      const match = removeBindings[ordinal];
      if (!Number.isInteger(index) || !source || removals.has(index) ||
          match?.index !== index || match.sha256 !== digest(source)) reject("source placement changed");
      const valid = map ? canReplaceMapSource(source, patch, item, node, questionId, original)
        : placedOn(source, questionId, scopeId, page) && contains(item.bbox, source.bbox, 3) &&
          (source.type === "text" || proofOfFixedCode(source));
      if (!valid) reject(`protected source position ${index}`);
      removals.add(index);
    }
    const placements = used.get(item.nodeId) || [];
    placements.push(item.type);
    used.set(item.nodeId, placements);
    insertions.set(at, item);
  }

  for (const node of newNodes.values()) {
    const expected = node.nodeType === "KMAP_PRACTICE" ? ["kmapGrid", "kmapLoop"] : ["formulaFigure"];
    if (!isDeepStrictEqual(used.get(node.nodeId)?.sort(), expected)) reject("incomplete or duplicate display placement");
  }
  return {
    renderedFlow: { ...flow, question: flow.question.flatMap((item, index) =>
      insertions.has(index) ? [insertions.get(index)] : removals.has(index) ? [] : [item]) },
    structures: [...prior.structures, ...newNodes.values()],
    changedStructures: [...prior.changedStructures, ...newNodes.values()],
  };
}

module.exports = { PRACTICE_FILE, applyPracticePatches, digest };

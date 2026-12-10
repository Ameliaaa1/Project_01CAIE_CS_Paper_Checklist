"use strict";

const { createHash } = require("node:crypto");
const { validateBatch1TableNode } = require("./sitewideBatch1TableContract");

const BATCH1_FILE = "sitewide-batch1-patches.json";
const BATCH1_PRIOR_SHA256 = "4baff23708d42074b2c5a1112ee4769a6a80ed0da1b9e75fa8fe68fa92ca02e5";
const sha256 = /^[a-f0-9]{64}$/;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const editableTypes = new Set(["choiceGroup", "table", "figure", "formulaFigure", "drawingResponse",
  "matchingResponse", "bitGrid", "inlineResponse", "text", "response", "arithmetic", "code", "codeEditor"]);
const canRemove = new Set([...editableTypes, "list", "listItem"]);

const owner = (item, questionId) => item.leafId || item.canonicalOwnerId || questionId;
const orderedBox = box => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) &&
  box[0] < box[2] && box[1] < box[3];
const bboxArray = box => [box?.xMin, box?.yMin, box?.xMax, box?.yMax];
const encloses = (outer, inner, pad = 0) => orderedBox(outer) && orderedBox(inner) &&
  outer[0] <= inner[0] + pad && outer[1] <= inner[1] + pad &&
  outer[2] >= inner[2] - pad && outer[3] >= inner[3] - pad;

function validBitGrid(item) {
  return item.rows?.length === 5 && item.rows.every(row => /^[01]{8}$/.test(row)) &&
    item.selectableRows === 4 && item.columnLabel === "parity bit" && item.rowLabel === "parity byte";
}

function validGridMatching(item) {
  if (!Array.isArray(item.sides) || item.sides.length !== 2 || item.limit !== 1 || item.limitSide !== "left") return false;
  const [left, right] = item.sides;
  const grid = item.sides[0]?.options;
  if (!Array.isArray(grid) || grid.length !== 3 || !Array.isArray(right.options) || right.options.length !== 5 ||
      left.heading !== "Truth table" || right.heading !== "Logic expression") return false;
  return grid.every(option => option.grid?.length === 9 && option.grid[0].join(",") === "A,B,C,X" &&
    option.grid.slice(1).every(row => row.length === 4 && row.every(cell => cell === "0" || cell === "1"))) &&
    right.options.every(option => typeof option.text === "string" && option.text.length > 0 && !option.grid);
}

function applySitewideBatch1Patches(record, prior, row) {
  const questionId = record.identity.questionId;
  const qp = record.sourceReferences.questionPaper;
  const source = prior.renderedFlow.question;
  const scopes = new Map(record.content.subQuestionStructure.map(scope => [scope.questionId, scope]));
  const reject = message => { throw new Error("Batch 1 question " + questionId + ": " + message); };
  if (row.questionId !== questionId || row.pdfSha256 !== qp.fileHash || row.baseFlowSha256 !== digest(prior.renderedFlow) ||
      !Array.isArray(row.patches) || !Array.isArray(row.markScheme) || (!row.patches.length && !row.markScheme.length)) {
    reject("source question, display snapshot or operation inventory changed");
  }

  const newNodes = new Map();
  const oldNodes = new Map(prior.structures.map(node => [node.nodeId, node]));
  const replacements = new Map();
  const removed = new Set();
  for (const patch of row.patches) {
    const { scopeId, page, at, remove, items, structures, removeBindings } = patch;
    if (!scopes.get(scopeId)?.physicalPages.includes(page) || !qp.pages.includes(page) ||
        !Number.isInteger(at) || !Array.isArray(remove) || !remove.length || !remove.includes(at) ||
        !Array.isArray(items) || !items.length || !Array.isArray(structures) ||
        !Array.isArray(removeBindings) || remove.length !== removeBindings.length) reject("invalid source placement");
    for (const [i, index] of remove.entries()) {
      const original = source[index];
      if (!Number.isInteger(index) || !original || removed.has(index) ||
          removeBindings[i]?.index !== index || removeBindings[i]?.sha256 !== digest(original)) reject("original placement changed");
      const kept = items.some(item => digest(item) === digest(original));
      const linkedPlaceholder = patch.kind === "table" && original.page === page - 1 &&
        owner(original, questionId) === scopeId && !original.bbox &&
        original.type === "response" && original.responseType === "structured_response_area" &&
        structures.some(node => node.responseAreaId === original.areaId);
      if (original.page !== page && !linkedPlaceholder || !kept && !canRemove.has(original.type)) reject("protected original markup");
      const originalOwner = owner(original, questionId);
      if (originalOwner !== scopeId && !kept &&
          !(originalOwner === questionId && (original.scope === "sharedContext" || original.scope === "parent") &&
            ["figure", "text", "table"].includes(original.type))) reject("another scope's original placement");
      removed.add(index);
    }
    for (const node of structures) {
      if (typeof node.nodeId !== "string" || !(node.nodeId.startsWith(questionId + "::") || node.nodeId.startsWith(questionId + "-")) ||
          newNodes.has(node.nodeId) || oldNodes.has(node.nodeId) || !scopes.has(node.ownerQuestionId) ||
          ![questionId, scopeId].includes(node.ownerQuestionId) || node.sourceOwning !== false ||
          node.sourcePdfSha256 !== qp.fileHash || node.sourcePageNumbers?.length !== 1 ||
          node.sourcePageNumbers[0] !== page || !orderedBox(bboxArray(node.sourceBbox))) reject("unbound derived structure");
      if (node.visualAsset && (!sha256.test(node.assetSha256) ||
          node.visualAsset !== "crops/" + node.assetSha256 + ".png")) reject("invalid crop binding");
      if (node.projectionRole === "BATCH1_NATIVE_ANSWER_GRID" && !validateBatch1TableNode(node)) reject("invalid original answer grid");
      newNodes.set(node.nodeId, node);
    }
    for (const item of items) {
      const copied = remove.some(index => digest(item) === digest(source[index]));
      if (copied) continue;
      if (!editableTypes.has(item.type) || item.page !== page || owner(item, questionId) !== scopeId && owner(item, questionId) !== questionId) {
        reject("new item is outside the question scope");
      }
      if (item.areaId && !item.areaId.startsWith(scopeId + "::") &&
          !remove.some(index => source[index].areaId === item.areaId)) reject("new item has an unrelated answer area");
      if (item.type === "bitGrid" && !validBitGrid(item)) reject("invalid bit grid");
      if (item.type === "matchingResponse" && !validGridMatching(item)) reject("invalid truth-table matching grid");
      if (item.nodeId && !oldNodes.has(item.nodeId) && !newNodes.has(item.nodeId)) reject("unknown display node");
    }
    replacements.set(at, items);
  }
  const question = source.flatMap((item, index) => replacements.get(index) || (removed.has(index) ? [] : [item]));
  for (const id of newNodes.keys()) if (!question.some(item => item.nodeId === id)) reject("unplaced derived node");

  const ms = record.sourceReferences.markScheme;
  const schemeSlots = new Set();
  for (const item of row.markScheme) {
    const { scopeId, page, entryId, partIndex, blockIndex, firstLine, lastLine, bbox,
      sourcePdfSha256, partBlockSha256, alt } = item;
    const entry = scopes.get(scopeId)?.markScheme?.entries?.find(value => value.id === entryId);
    const part = entry?.parts?.[partIndex];
    const block = part?.blocks?.[blockIndex];
    const key = JSON.stringify([scopeId, entryId, partIndex, blockIndex]);
    if (!ms || sourcePdfSha256 !== ms.fileHash || !ms.pages?.includes(page) || part?.page !== page ||
        !block || partBlockSha256 !== digest(block) || !Number.isInteger(firstLine) || !Number.isInteger(lastLine) ||
        firstLine < 0 || lastLine < firstLine || lastLine >= (block?.lines?.length ?? 0) ||
        typeof alt !== "string" || !alt.trim() || alt.length > 1000 || !encloses(part.answerBbox || part.bbox, bbox, 2) ||
        schemeSlots.has(key)) reject("official scheme crop changed or outside its bound answer");
    schemeSlots.add(key);
  }

  return {
    ...prior, renderedFlow: { ...prior.renderedFlow, question },
    structures: [...prior.structures, ...newNodes.values()],
    changedStructures: [...prior.changedStructures, ...newNodes.values()],
    batch1MarkScheme: row.markScheme,
  };
}

module.exports = { BATCH1_FILE, BATCH1_PRIOR_SHA256, applySitewideBatch1Patches, digest };

"use strict";

const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { resolveEvidence } = require("./groundedQuestionReview");
const { digest } = require("./sitewideBatch1Overlay");
const { validateBatch2ArithmeticPatch } = require("./sitewideBatch2ArithmeticContract");
const { validateBatch2SchemeLayout } = require("./sitewideBatch2SchemeContract");
const nativeChoices = require("../ingestion/sitewideBatch2ChoiceEvidence.json");

const BATCH2_FILE = "sitewide-batch2-patches.json";
const BATCH2_PRIOR_SHA256 = "2b92151cbe69f93d01d04484e53910b9d1d7aa5f82efdca4bac9c9dc40fd693b";
const BATCH2_OPERATION_COUNTS = { "word-choice": 15, "binary-arithmetic": 8, scheme: 1 };
const circleLimits = { one: 1, two: 2, three: 3 };
const owner = (item, questionId) => item.leafId || item.canonicalOwnerId || questionId;

function validateBatch2Chain(manifest) {
  const { batch2BaseSha256, batch2QuestionCount, batch2PatchCount, ...base } = manifest;
  if (batch2BaseSha256 !== BATCH2_PRIOR_SHA256 || !Number.isInteger(batch2QuestionCount) || batch2QuestionCount < 1 ||
      batch2PatchCount !== Object.values(BATCH2_OPERATION_COUNTS).reduce((total, value) => total + value, 0) ||
      !Object.hasOwn(base.files || {}, BATCH2_FILE)) throw new Error("Invalid Batch 2 chain binding");
  const { [BATCH2_FILE]: _, ...files } = base.files;
  const exactPrior = JSON.stringify({ ...base, files }, null, 2) + "\n";
  if (createHash("sha256").update(exactPrior).digest("hex") !== BATCH2_PRIOR_SHA256) throw new Error("Batch 2 changed the frozen Batch 1 manifest");
}

function positioned(box) {
  return [box?.xMin, box?.yMin, box?.xMax, box?.yMax].every(Number.isFinite) &&
    box.xMin < box.xMax && box.yMin < box.yMax;
}

function inBox(inner, outer) {
  return positioned(inner) && positioned(outer) && inner.xMin >= outer.xMin - 0.12 &&
    inner.yMin >= outer.yMin - 0.12 && inner.xMax <= outer.xMax + 0.12 && inner.yMax <= outer.yMax + 0.12;
}

function validWordChoice(patch, flow, record) {
  const { at, remove, scopeId, page, items: [group] } = patch;
  const cue = flow[at - 1];
  const scopePdf = nativeChoices[scopeId];
  const scopeLimit = circleLimits[cue?.text?.match(/^Circle (?:(?:the|only) )?(one|two|three)\b/)?.[1]];
  if (!scopePdf || scopePdf[0] !== page || scopePdf[1] !== record.sourceReferences.questionPaper.fileHash ||
      resolveEvidence(record, scopeId, "grade").status !== "BOUND" ||
      !scopeLimit || cue.type !== "text" || cue.page !== page || owner(cue, record.identity.questionId) !== scopeId ||
      remove.some((position, i) => position !== at + i) || group.type !== "choiceGroup" ||
      group.selectionPresentation !== "circle" || group.layout !== "wordRows" || group.selectionLimit !== scopeLimit ||
      group.scope !== "leaf" || group.leafId !== scopeId ||
      !Array.isArray(group.options) || group.options.length <= scopeLimit ||
      new Set(group.options.map(option => option.text)).size !== group.options.length) return false;

  const response = flow[remove.at(-1)];
  if (response.type !== "response" || response.responseType !== "choice_area" || response.bbox !== null ||
      response.areaId !== group.areaId || group.areaId !== scopeId + "::choice-area-1") return false;

  const rows = remove.slice(0, -1).map(index => flow[index]);
  if (rows.length < 2 || group.options.some(option => !Number.isInteger(option.row) || option.row < 0 ||
      option.row >= rows.length || !Array.isArray(option.sourceSpanIds) || !option.sourceSpanIds.length)) return false;
  return rows.every((row, i) => {
    const options = group.options.filter(option => option.row === i);
    return row.type === "text" && options.length >= 2 &&
      options.map(option => option.text).join(" ") === row.text &&
      isDeepStrictEqual(options.flatMap(option => option.sourceSpanIds), row.sourceSpanIds) &&
      options.every((option, column) => option.column === column && option.optionId === `p${page}:word${i}:${column}` &&
        inBox(option.bbox, row.bbox) && inBox(option.bbox, group.bbox) &&
        (column === 0 || option.bbox.xMin - options[column - 1].bbox.xMax >= 15.98));
  });
}

function applyBatch2Patches(record, prior, row) {
  const { questionId } = record.identity;
  const qp = record.sourceReferences.questionPaper;
  const flow = prior.renderedFlow.question;
  const scopes = new Map(record.content.subQuestionStructure.map(scope => [scope.questionId, scope]));
  const reject = reason => { throw new Error(`Batch 2 ${questionId}: ${reason}`); };
  if (row.questionId !== questionId || row.pdfSha256 !== qp.fileHash || row.baseFlowSha256 !== digest(prior.renderedFlow) ||
      !Array.isArray(row.patches) || !Array.isArray(row.markScheme) || row.markScheme.length > 1 ||
      (!row.patches.length && !row.markScheme.length)) reject("prior display flow, PDF or operation inventory changed");
  const insertions = new Map();
  const removed = new Set();
  for (const patch of row.patches) {
    const { scopeId, page, at, remove, removeBindings, items, structures, kind } = patch;
    if (!qp.pages.includes(page) || !scopes.get(scopeId)?.physicalPages.includes(page) ||
        !Number.isInteger(at) || !Array.isArray(remove) || !remove.includes(at) || at !== Math.min(...remove) ||
        !Array.isArray(removeBindings) || removeBindings.length !== remove.length ||
        !Array.isArray(items) || items.length !== 1 || items[0].page !== page || owner(items[0], questionId) !== scopeId ||
        !Array.isArray(structures) || structures.length) reject("invalid placement or derived structure");
    for (const [i, index] of remove.entries()) {
      const original = flow[index];
      if (!Number.isInteger(index) || !original || removed.has(index) || original.scope === "sharedContext" ||
          original.page !== page || owner(original, questionId) !== scopeId || removeBindings[i]?.index !== index ||
          removeBindings[i]?.sha256 !== digest(original)) reject("protected or changed placement");
      removed.add(index);
    }
    if (kind === "binary-arithmetic") validateBatch2ArithmeticPatch(record, prior, patch);
    else if (kind !== "word-choice" || !validWordChoice(patch, flow, record)) {
      reject("operation did not retain original answer placement and text");
    }
    insertions.set(at, items);
  }
  for (const scheme of row.markScheme) validateBatch2SchemeLayout(record, scheme);
  return {
    ...prior,
    renderedFlow: { ...prior.renderedFlow, question: flow.flatMap((item, i) => insertions.get(i) || (removed.has(i) ? [] : [item])) },
    ...(row.markScheme.length && { batch2MarkScheme: row.markScheme }),
  };
}

module.exports = { BATCH2_FILE, BATCH2_PRIOR_SHA256, BATCH2_OPERATION_COUNTS, applyBatch2Patches, validateBatch2Chain };

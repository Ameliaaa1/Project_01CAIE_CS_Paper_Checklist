"use strict";

const { execFile } = require("node:child_process");
const { realpath } = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const { resolveEvidence } = require("../retrieval/groundedQuestionReview");
const bindings = require("./sitewideBatch2ChoiceEvidence.json");

const exec = promisify(execFile);
const root = path.resolve(__dirname, "../..");
const archive = path.join(root, "public", "textbook_syllabus", "pastpaper") + path.sep;
const cuePattern = /^Circle (?:(?:the|only) )?(one|two|three)\b/;
const limits = { one: 1, two: 2, three: 3 };
const box = ([xMin, yMin, xMax, yMax]) => ({ xMin, yMin, xMax, yMax });
const coords = bbox => [bbox?.xMin, bbox?.yMin, bbox?.xMax, bbox?.yMax];
const validBounds = bounds => Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite) &&
  bounds[0] < bounds[2] && bounds[1] < bounds[3];

async function inspectNative(qp, page, cue, rows) {
  const sourcePath = path.resolve(root, "public", "." + decodeURIComponent(qp.url));
  if (!sourcePath.startsWith(archive) || await realpath(sourcePath) !== sourcePath) {
    throw new Error("Native circle-choice PDF lies outside the bound archive");
  }
  const inspector = path.join(root, "tools/pdf_inspector/inspect_sitewide_batch2_choices.py");
  const { stdout } = await exec("python3", [inspector, sourcePath, qp.fileHash, String(page),
    JSON.stringify({ cue: coords(cue.bbox), rows: rows.map(item => coords(item.bbox)) })]);
  return JSON.parse(stdout);
}

function bindNativeOptions(source, observed, page, row, reject) {
  if (!Array.isArray(observed) || observed.length < 2 ||
      observed.map(option => option.text).join(" ") !== source.text ||
      source.sourceSpanIds?.length !== source.text.split(" ").length) {
    reject("printed options do not reconstruct the scoped text and word spans");
  }
  const [left, top, right, bottom] = coords(source.bbox);
  let previousRight = -Infinity;
  let spanOffset = 0;
  return observed.map(({ text, bounds }, column) => {
    if (!text?.trim() || !validBounds(bounds) || bounds[0] < left - 0.12 || bounds[1] < top - 0.12 ||
        bounds[2] > right + 0.12 || bounds[3] > bottom + 0.12 || bounds[0] - previousRight < 15.98) {
      reject("printed option bounds or gutters changed");
    }
    previousRight = bounds[2];
    const nextOffset = spanOffset + text.split(" ").length;
    const sourceSpanIds = source.sourceSpanIds.slice(spanOffset, nextOffset);
    spanOffset = nextOffset;
    return { optionId: `p${page}:word${row}:${column}`, text, bbox: box(bounds), row, column, sourceSpanIds };
  });
}

async function compileBatch2ChoicePatches(record, prior) {
  const questionId = record.identity.questionId;
  const qp = record.sourceReferences.questionPaper;
  const scopeId = Object.keys(bindings).find(id => id === questionId || id.startsWith(questionId + "-"));
  if (!scopeId) return { patches: [] };
  const [page, pdfSha256] = bindings[scopeId];
  const reject = reason => { throw new Error(`Batch 2 circle choice ${scopeId}: ${reason}`); };
  const scope = record.content.subQuestionStructure.find(item => item.questionId === scopeId);
  if (qp.fileHash !== pdfSha256 || !qp.pages.includes(page) || !scope?.physicalPages.includes(page) ||
      resolveEvidence(record, scopeId, "grade").status !== "BOUND") {
    reject("source PDF, original physical page or grading scope changed");
  }
  const flow = prior.renderedFlow.question;
  const scoped = flow.flatMap((item, index) => item.page === page && item.scope !== "sharedContext" &&
    (item.leafId || item.canonicalOwnerId || questionId) === scopeId ? [{ item, index }] : []);
  const instructions = scoped.filter(({ item }) => item.type === "text" && cuePattern.test(item.text));
  const responses = scoped.filter(({ item }) => item.type === "response" && item.responseType === "choice_area");
  if (instructions.length !== 1 || responses.length !== 1) reject("expected one instruction and one native answer area");
  const { item: cue, index: cueIndex } = instructions[0];
  const { item: response, index: responseIndex } = responses[0];
  const at = cueIndex + 1;
  const rows = flow.slice(at, responseIndex);
  if (!validBounds(coords(cue.bbox)) || response.areaId !== scopeId + "::choice-area-1" || response.bbox !== null ||
      rows.length < 2 || rows.some((item, index) => !scoped.some(entry => entry.index === at + index) ||
        item.type !== "text" || !validBounds(coords(item.bbox)))) {
    reject("a non-option or another scope lies between the printed instruction and answer area");
  }

  const native = await inspectNative(qp, page, cue, rows);
  const limit = limits[native?.cue?.match(cuePattern)?.[1]];
  if (!limit || native.cue !== cue.text || native.rows?.length !== rows.length) {
    reject("physical PDF instruction or row count did not match");
  }
  const options = rows.flatMap((item, row) => bindNativeOptions(item, native.rows[row], page, row, reject));
  if (options.length <= limit || new Set(options.map(option => option.text)).size !== options.length ||
      new Set(options.flatMap(option => option.sourceSpanIds)).size !==
        options.reduce((sum, option) => sum + option.sourceSpanIds.length, 0)) {
    reject("duplicated options, duplicated spans or invalid selection count");
  }
  const bounds = box([
    Math.min(...options.map(option => option.bbox.xMin)),
    Math.min(...options.map(option => option.bbox.yMin)),
    Math.max(...options.map(option => option.bbox.xMax)),
    Math.max(...options.map(option => option.bbox.yMax)),
  ]);
  const items = [{
    type: "choiceGroup", scope: "leaf", leafId: scopeId, page, areaId: response.areaId, bbox: bounds,
    selectionLimit: limit, selectionPresentation: "circle", layout: "wordRows", boxSide: "left", options,
  }];
  const remove = [...rows.map((_, index) => at + index), responseIndex];
  return { patches: [{ kind: "word-choice", scopeId, page, at, remove, items, structures: [] }] };
}

module.exports = { compileBatch2ChoicePatches };

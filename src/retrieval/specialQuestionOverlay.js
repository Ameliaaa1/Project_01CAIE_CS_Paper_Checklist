"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { applyCellCodeFormats } = require("../ingestion/specialQuestionCellCode");
const { PRACTICE_FILE, applyPracticePatches } = require("./specialQuestionPractice");
const { BATCH1_FILE, BATCH1_PRIOR_SHA256, applySitewideBatch1Patches } = require("./sitewideBatch1Overlay");

const { BATCH2_FILE, BATCH2_OPERATION_COUNTS, applyBatch2Patches, validateBatch2Chain } = require("./sitewideBatch2Overlay");

const SPECIAL_OVERLAY_DIRECTORY = "generated/special-question-overlay";
const FORMAT = "PAPERLENS_SPECIAL_QUESTION_PRESENTATION_1";
const SHA256 = /^[a-f0-9]{64}$/;
const ASSET = /^crops\/[a-f0-9]{64}\.png$/;
const PATCH_FILE = "patches.json";
const CELL_CODE_FILE = "cell-code-format.json";
const allowedItems = new Set(["choiceGroup", "table", "figure", "drawingResponse", "matchingResponse"]);
const alternateVisualFields = new Set(["visual_response_area", "structured_response_area", "inferred_text_response_area"]);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const flowDigest = flow => digest(JSON.stringify(flow));

function overlaySources(index) {
  return {
    phase2BaselineSha256: index.manifest.source.phase2BaselineSha256,
    retrievalRecordsSha256: index.manifest.source.retrievalRecordsSha256,
  };
}

function belongsTo(item, scopeId, questionId, page) {
  return item?.page === page && (scopeId === questionId || item.leafId === scopeId);
}

function validVisualBox(box) {
  return box && [box.xMin, box.xMax, box.yMin, box.yMax].every(Number.isFinite) &&
    box.xMin < box.xMax && box.yMin < box.yMax;
}

function visualBoxContains(outer, inner, tolerance = 0.02) {
  return validVisualBox(outer) && validVisualBox(inner) && outer.xMin - tolerance <= inner.xMin &&
    outer.yMin - tolerance <= inner.yMin && outer.xMax + tolerance >= inner.xMax && outer.yMax + tolerance >= inner.yMax;
}

function sameVisualBox(first, second) {
  return visualBoxContains(first, second) && visualBoxContains(second, first);
}

function visualText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function validGraphicLabels(node, box) {
  const labels = node.nativeGraphicLabels;
  if (labels === undefined) return true;
  const roles = new Set(["FLOWCHART_TERMINATOR", "SYNTAX_NONTERMINAL", "SYNTAX_TERMINAL"]);
  return Array.isArray(labels) && labels.length > 0 && labels.length <= 2 && labels.every(label =>
    typeof label.text === "string" && label.text.length <= 60 && visualBoxContains(box, label.bbox) &&
    Array.isArray(label.sourceSpanIds) && label.sourceSpanIds.length > 0 &&
    Array.isArray(label.spans) && label.spans.length === label.sourceSpanIds.length &&
    label.spans.every(span => label.sourceSpanIds.includes(span.id) && typeof span.text === "string" &&
      roles.has(span.role) && node.nativePdfDrawingIndexes.includes(span.pathIndex) &&
      visualBoxContains(label.bbox, span.bbox) && visualBoxContains(span.pathBbox, span.bbox) &&
      visualBoxContains(box, span.pathBbox)));
}

function mayReplaceVisual(item, replacement, structure) {
  if (item.type === "response") {
    return alternateVisualFields.has(item.responseType) && item.areaId === replacement.areaId;
  }
  if (item.type === "text") {
    if (visualBoxContains(replacement.bbox, item.bbox, 3)) return true;
    return replacement.type === "matchingResponse" && validVisualBox(item.bbox) &&
      item.bbox.yMax <= replacement.bbox.yMin + 3 && item.bbox.yMin >= replacement.bbox.yMin - 45 &&
      [replacement.sides[0].heading, replacement.sides[1].heading, replacement.sides.map(side => side.heading).join(" ")]
        .some(heading => visualText(heading) === visualText(item.text));
  }
  if (item.type === "table" && replacement.type === "drawingResponse") {
    const chart = structure.nativeStructureChart;
    return chart?.nodeId === item.nodeId && sameVisualBox(chart.bbox, item.bbox);
  }
  if (item.type !== "code" || item.nodeId || !Array.isArray(item.lines) || !item.lines.length ||
      item.lines.some(line => line.slotIds?.length || line.printedLineNumber != null ||
        line.parts?.some(part => part.type === "response"))) return false;
  if (replacement.type === "drawingResponse") {
    return item.lines.length === 1 && (structure.nativeGraphicLabels || []).some(label =>
      item.sourceSpanIds?.length === label.sourceSpanIds.length &&
      label.sourceSpanIds.every((id, index) => item.sourceSpanIds[index] === id) &&
      visualText(item.text) === label.text && visualText(item.lines[0].text) === label.text &&
      visualBoxContains(label.bbox, item.bbox) && visualBoxContains(item.bbox, label.bbox));
  }
  return item.lines.every(line => replacement.sides.some(side => side.options.some(option =>
    visualText(option.text) === visualText(line.text) && visualBoxContains(option.bbox, line.bbox || item.bbox, 3))));
}

function validDrawingStructure(node, existing, flow, questionId, scopeId, page) {
  const grid = node.nativeGridReference;
  const chart = node.nativeStructureChart;
  const receipt = grid || chart;
  if (!receipt) return true;
  if ((grid && chart) || node.nativeGraphicLabels) return false;
  const original = existing.get(receipt.nodeId);
  const positions = flow.question.filter(item => item.nodeId === receipt.nodeId);
  const [placement] = positions;
  if (!original || original.nodeType !== "TABLE" || original.projectionRole !== "SOURCE_GRID" ||
      original.sourceOwning !== false || original.ownerQuestionId !== questionId ||
      original.sourcePdfSha256 !== node.sourcePdfSha256 || !isDeepStrictEqual(original.sourcePageNumbers, [page]) ||
      !isDeepStrictEqual(original.sourceDrawingIds, receipt.sourceDrawingIds) ||
      !isDeepStrictEqual(receipt.sourceDrawingIds, node.nativePdfDrawingIndexes.map(index => `${page}:drawing:${index}`)) ||
      !isDeepStrictEqual(original.sourceSpanIds, receipt.sourceSpanIds) ||
      !sameVisualBox(original.sourceBbox, receipt.bbox) || !visualBoxContains(node.sourceBbox, receipt.bbox) ||
      positions.length !== 1 || placement.page !== page || placement.type !== "table" ||
      !sameVisualBox(placement.bbox, receipt.bbox) ||
      !Array.isArray(original.rows) || !original.rows.every(row => Array.isArray(row.cells) &&
        row.cells.every(cell => cell.editable === false && !cell.responseAreaId && !cell.answerLines?.length))) return false;
  if (grid) {
    const rows = original.rows.slice(1).map(row => row.cells.map(cell => cell.text));
    return placement.scope === "sharedContext" && rows.length === 4 &&
      rows.every(row => row.length === 4 && row.every(text => /^[01]$/.test(text))) &&
      isDeepStrictEqual(rows, grid.rows) && grid.axisLabels?.length === 2 &&
      grid.axisLabels.every(label => visualBoxContains(node.sourceBbox, label.bbox) &&
        flow.question.some(item => item.page === page && item.scope === "sharedContext" && item.type === "text" &&
          item.text === label.text && isDeepStrictEqual(item.sourceSpanIds, [label.id]) && sameVisualBox(item.bbox, label.bbox)));
  }
  return placement.scope === "leaf" && placement.leafId === scopeId &&
    chart.moduleBoxes?.length === 6 && chart.branchEdges?.length === 5 &&
    chart.moduleBoxes.every(module => node.nativePdfDrawingIndexes.includes(module.pathIndex) &&
      visualBoxContains(node.sourceBbox, module.bbox)) &&
    chart.branchEdges.every(edge => node.nativePdfDrawingIndexes.includes(edge.pathIndex)) &&
    isDeepStrictEqual(chart.labels?.map(label => label.id), original.sourceSpanIds) &&
    chart.labels.every(label => visualBoxContains(receipt.bbox, label.bbox));
}

function validDrawingContinuation(node, flow, record, scope, page) {
  const proof = node.nativeContinuation;
  if (proof === undefined) return true;
  const sourcePage = page + 1;
  const cue = flow.question[proof.instructionIndex];
  const size = proof.pageSize;
  return !node.nativeGraphicLabels && !node.nativeGridReference && !node.nativeStructureChart &&
    proof.sourcePage === sourcePage && node.sourcePageNumber === sourcePage &&
    scope.physicalPages.includes(sourcePage) && record.sourceReferences.questionPaper.pages.includes(sourcePage) &&
    !flow.question.some(item => item.page === sourcePage) &&
    Number.isInteger(proof.instructionIndex) && cue?.type === "text" && cue.page === page &&
    (cue.leafId || record.identity.questionId) === scope.questionId &&
    /\b(?:draw|complete)\b.*\bon the following page\b/i.test(cue.text) &&
    proof.sourceSpanIds?.length > 0 && isDeepStrictEqual(cue.sourceSpanIds, proof.sourceSpanIds) &&
    node.nativePdfDrawingIndexes.length === 1 && proof.frame?.pathIndex === node.nativePdfDrawingIndexes[0] &&
    visualBoxContains(node.sourceBbox, proof.frame.bbox) &&
    Array.isArray(size) && size.length === 2 && size.every(Number.isFinite) &&
    visualBoxContains({ xMin: 0, yMin: 0, xMax: size[0], yMax: size[1] }, node.sourceBbox);
}

function validReusedDrawing(visual, record, scope, page, existing, flow) {
  const reference = visual.sourceFigure;
  const original = existing.get(visual.nodeId);
  const figure = flow.question[reference.figureIndex];
  const cue = flow.question[reference.instructionIndex];
  const response = flow.question[reference.responseIndex];
  const exactScope = item => item?.scope !== "sharedContext" &&
    (item?.leafId || record.identity.questionId) === scope.questionId;
  return original?.nodeType === "VISUAL_SEMANTIC_REGION" && original.projectionRole === "NATIVE_PRINTED_FIGURE" &&
    original.sourcePdfSha256 === record.sourceReferences.questionPaper.fileHash &&
    isDeepStrictEqual(original.sourcePageNumbers, [page]) && original.visualAsset &&
    SHA256.test(reference.assetSha256) && original.assetSha256 === reference.assetSha256 &&
    sameVisualBox(original.sourceBbox, visual.bbox) && sameVisualBox(figure?.bbox, visual.bbox) &&
    figure?.type === "figure" && figure.page === page && figure.nodeId === visual.nodeId && exactScope(figure) &&
    flow.question.filter(item => item.nodeId === visual.nodeId).length === 1 &&
    response?.type === "response" && response.responseType === "visual_response_area" && !response.nodeId &&
    response.areaId === visual.areaId && exactScope(response) && scope.physicalPages.includes(response.page) &&
    (response.page === page || response.page === page - 1) &&
    cue?.type === "text" && exactScope(cue) && (cue.page === page || cue.page === response.page) &&
    /\bcomplete\b.*\bflowchart\b/i.test(cue.text) && reference.instructionIndex < reference.figureIndex &&
    reference.sourceSpanIds?.length > 0 && isDeepStrictEqual(cue.sourceSpanIds, reference.sourceSpanIds);
}

function validateVisualReplacement(items, structures, record, scope, page, existing, flow) {
  const visual = items.find(item => item.type === "drawingResponse" || item.type === "matchingResponse");
  if (!visual) return null;
  if (items.length !== 1 || typeof visual.areaId !== "string" || !visual.areaId.startsWith(scope.questionId + "::") ||
      !validVisualBox(visual.bbox) || !record.sourceReferences.questionPaper.pages.includes(page)) {
    throw new Error("Invalid visual practice source area");
  }
  if (visual.type === "drawingResponse" && visual.sourceFigure) {
    if (structures.length || !validReusedDrawing(visual, record, scope, page, existing, flow)) {
      throw new Error("Invalid existing drawing scaffold");
    }
  } else if (visual.type === "drawingResponse") {
    const [node] = structures;
    if (structures.length !== 1 || node.nodeType !== "VISUAL_PRACTICE_PDF" || node.nodeId !== visual.nodeId ||
        node.sourcePdfSha256 !== record.sourceReferences.questionPaper.fileHash ||
        node.ownerQuestionId !== scope.questionId || node.sourcePageNumbers?.length !== 1 ||
        node.sourcePageNumbers[0] !== (node.nativeContinuation?.sourcePage || page) || !node.visualAsset ||
        !sameVisualBox(visual.bbox, node.sourceBbox) ||
        !Array.isArray(node.nativePdfDrawingIndexes) || !node.nativePdfDrawingIndexes.length ||
        !node.nativePdfDrawingIndexes.every(index => Number.isInteger(index) && index >= 0) ||
        !validGraphicLabels(node, visual.bbox) || !validDrawingContinuation(node, flow, record, scope, page) ||
        !validDrawingStructure(node, existing, flow, record.identity.questionId, scope.questionId, page)) {
      throw new Error("Invalid bound drawing scaffold");
    }
  } else if (structures.length || visual.nodeId || visual.sourceFigure || !Array.isArray(visual.sides) || visual.sides.length !== 2 ||
      !["left", "right"].includes(visual.limitSide) ||
      (visual.limit !== null && (!Number.isInteger(visual.limit) || visual.limit < 1 || visual.limit > 10)) ||
      visual.sides.some(side => typeof side.heading !== "string" || side.heading.length > 240 ||
        !Array.isArray(side.options) || side.options.length < 2 || side.options.length > 20 ||
        new Set(side.options.map(option => option.id)).size !== side.options.length ||
        side.options.some(option => typeof option.id !== "string" || !option.id ||
          typeof option.code !== "boolean" || typeof option.text !== "string" || !option.text.trim() || option.text.length > 600 ||
          !visualBoxContains(visual.bbox, option.bbox, 2)))) {
    throw new Error(`Invalid bound matching options for ${scope.questionId}`);
  }
  return visual;
}

function mayReplace(item, items) {
  if (["text", "table", "figure"].includes(item.type)) return true;
  if (item.type === "response") return ["choice_area", "inferred_text_response_area"].includes(item.responseType);
  if (item.type === "table" && replacement.type === "drawingResponse") {
    const chart = structure.nativeStructureChart;
    return chart?.nodeId === item.nodeId && sameVisualBox(chart.bbox, item.bbox);
  }
  if (item.type !== "code" || item.nodeId || !item.bbox || !item.text || item.text.length > 100 ||
      item.lines?.some(line => line.slotIds?.length || line.printedLineNumber != null ||
        line.parts?.some(part => part.type === "response"))) return false;

  // A route annotation drawn as regular numbers can look like code after PDF
  // extraction. Redirect it only to a printed figure that covers its glyphs.
  const numbers = item.text.replace(/\b[ghf]\s*=\s*\d+\b/gi, "0").trim();
  return /^\d+(?:\s+\d+)*$/.test(numbers) && items.some(replacement => {
    const box = replacement.bbox;
    return replacement.type === "figure" && box && box.xMin <= item.bbox.xMin && box.xMax >= item.bbox.xMax &&
      box.yMin <= item.bbox.yMin && box.yMax >= item.bbox.yMax;
  });
}

function mayReplaceParallelCode(item, items, structures, scopeId, record) {
  const owner = item.leafId || item.canonicalOwnerId || record.identity.questionId;
  if (owner !== scopeId || item.scope === "sharedContext" || item.type !== "code" || item.nodeId ||
      !item.sourceSpanIds?.length || !Array.isArray(item.lines) ||
      !item.lines.length || item.lines.some(line => line.slotIds?.length || line.printedLineNumber != null ||
        line.parts?.some(part => part.type === "response"))) return false;
  return structures.some(node => {
    const receipt = node.nativeParallelPresentation;
    return receipt && ["MEMORY_SIDE_BY_SIDE", "SAMPLE_DIAGRAM"].includes(receipt.mode) &&
      node.ownerQuestionId === scopeId && node.sourcePdfSha256 === record.sourceReferences.questionPaper.fileHash &&
      items.some(added => added.type === "figure" && added.nodeId === node.nodeId &&
        visualBoxContains(added.bbox, item.bbox, 2)) &&
      Array.isArray(receipt.sourcePlacements) && receipt.sourcePlacements.some(source => source.type === "code" &&
        source.text === item.text && sameVisualBox(source.bbox, item.bbox) &&
        isDeepStrictEqual(source.sourceSpanIds, item.sourceSpanIds));
  });
}

function applyPatches(record, flow, row) {
  const questionId = record.identity.questionId;
  const [root, ...children] = record.content.subQuestionStructure;
  const scopes = new Map([root, ...children].map(scope => [scope.questionId, scope]));
  const fail = reason => { throw new Error(`Special presentation for ${questionId}: ${reason}`); };
  if (row.questionId !== questionId || row.pdfSha256 !== record.sourceReferences.questionPaper.fileHash ||
      row.baseFlowSha256 !== flowDigest(flow) || !Array.isArray(row.patches) || !row.patches.length) {
    fail("base presentation or PDF changed");
  }

  const existing = new Map(root.semanticNodes.map(node => [node.nodeId, node]));
  const changed = new Map();
  const removals = new Set();
  const insertions = new Map();
  for (const patch of row.patches) {
    const { scopeId, page, at, remove, items, structures } = patch;
    const scope = scopes.get(scopeId);
    if (!scope?.physicalPages.includes(page) || !Number.isInteger(at) || at < 0 || at > flow.question.length ||
        !Array.isArray(remove) || !Array.isArray(items) || !items.length || !Array.isArray(structures)) {
      fail("invalid scope, page or patch shape");
    }
    const grouped = items.filter(item => item.parallelGroupId !== undefined);
    if (grouped.length && (grouped.length !== 2 || items.length !== 2 ||
        grouped[0].parallelGroupId !== `${scopeId}::parallel:${page}:${at}` ||
        grouped[1].parallelGroupId !== grouped[0].parallelGroupId ||
        !grouped.every(item => item.type === "table" || item.type === "figure"))) {
      fail("invalid side-by-side table binding");
    }
    const visual = validateVisualReplacement(items, structures, record, scope, page, existing, flow);
    if (visual && !remove.length) fail("visual exercise must replace its source placement");
    if (visual) {
      const selected = remove.map(index => flow.question[index]);
      const [scaffold] = structures;
      const reuse = visual.sourceFigure;
      if (reuse && (at !== reuse.figureIndex || remove.length !== 2 ||
          !remove.includes(reuse.responseIndex) || !remove.includes(reuse.figureIndex))) {
        fail("existing drawing changed its source placements");
      }
      if (((scaffold?.nativeGridReference || scaffold?.nativeContinuation) && selected.length !== 1) ||
          (scaffold?.nativeStructureChart && (selected.length !== 2 ||
            !selected.some(item => item?.type === "table" && item.nodeId === scaffold.nativeStructureChart.nodeId)))) {
        fail("visual exercise changed its original grid ownership");
      }
      const responses = selected.filter(item => item?.type === "response");
      const expectExisting = visual.type === "drawingResponse" || !visual.areaId.startsWith(scopeId + "::matching:");
      if (responses.length !== Number(expectExisting) ||
          responses.some(item => item.areaId !== visual.areaId || !alternateVisualFields.has(item.responseType))) {
        fail("visual exercise changed its original response ID");
      }
    }
    if (!remove.length && !belongsTo(flow.question[at], scopeId, questionId, page) &&
        !belongsTo(flow.question[at - 1], scopeId, questionId, page)) {
      fail("addition has no source-scope anchor");
    }
    if (remove.length && !remove.includes(at)) fail("replacement starts outside its source anchors");
    for (const position of remove) {
      const item = flow.question[position];
      const reuse = visual?.sourceFigure;
      const boundReuse = reuse && [reuse.figureIndex, reuse.responseIndex].includes(position);
      if (!Number.isInteger(position) || removals.has(position) || (!boundReuse && (!belongsTo(item, scopeId, questionId, page) ||
          (visual ? item.scope === "sharedContext" || (item.leafId || item.canonicalOwnerId || questionId) !== scopeId ||
            !mayReplaceVisual(item, visual, structures[0]) :
            !mayReplace(item, items) && !mayReplaceParallelCode(item, items, structures, scopeId, record))))) fail(`conflicting or protected source position ${position}`);
      removals.add(position);
    }
    if (insertions.has(at)) fail(`conflicting insertions at ${at}`);
    insertions.set(at, items);

    for (const node of structures) {
      const validId = typeof node.nodeId === "string" &&
        (node.nodeId.startsWith(questionId + "::") || node.nodeId.startsWith(scopeId + "::"));
      const sourcePage = visual?.type === "drawingResponse" ? node.nativeContinuation?.sourcePage || page : page;
      if (!validId || changed.has(node.nodeId) || !node.sourcePageNumbers?.includes(sourcePage) ||
          ![scopeId, questionId].includes(node.ownerQuestionId) || !items.some(item => item.nodeId === node.nodeId)) {
        fail("invalid display structure identity");
      }
      if (node.visualAsset && (!ASSET.test(node.visualAsset) || !SHA256.test(node.assetSha256))) {
        fail("invalid crop reference");
      }
      changed.set(node.nodeId, node);
    }
    for (const item of items) {
      if (!allowedItems.has(item.type) || item.page !== page ||
          (item.leafId || questionId) !== scopeId ||
          (item.nodeId && !changed.has(item.nodeId) && !existing.has(item.nodeId))) {
        fail("replacement left its original scope or page");
      }
    }
  }

  for (const id of changed.keys()) {
    if (existing.has(id) && flow.question.some((item, index) => item.nodeId === id && !removals.has(index))) {
      fail("cannot change a structure used outside the replacement");
    }
  }
  const question = [];
  for (let index = 0; index <= flow.question.length; index++) {
    question.push(...(insertions.get(index) || []));
    if (index < flow.question.length && !removals.has(index)) question.push(flow.question[index]);
  }
  return { renderedFlow: { ...flow, question }, structures: [...new Map([...existing, ...changed]).values()],
    changedStructures: [...changed.values()] };
}

async function loadSpecialQuestionOverlay({
  directory, manifestSha256, index, renderedFlowFor,
}) {
  if (!SHA256.test(manifestSha256 || "")) throw new Error("Special presentation manifest SHA-256 is required");
  const resolveFile = async name => {
    const filename = path.join(directory, name);
    if (await fs.realpath(filename) !== filename) throw new Error("Special presentation must use direct files");
    return fs.readFile(filename);
  };
  const manifestBytes = await resolveFile("manifest.json");
  if (digest(manifestBytes) !== manifestSha256) throw new Error("Special presentation manifest changed");
  const manifest = JSON.parse(manifestBytes);
  const source = overlaySources(index);
  if (manifest.format !== FORMAT ||
      Object.keys(source).some(key => source[key] !== manifest.source?.[key])) {
    throw new Error("Special presentation is not bound to the approved retrieval records");
  }
  const fileNames = Object.keys(manifest.files || {});
  if (!fileNames.includes(PATCH_FILE) || fileNames.some(name => name !== PATCH_FILE && name !== CELL_CODE_FILE && name !== PRACTICE_FILE && name !== BATCH1_FILE && name !== BATCH2_FILE && !ASSET.test(name))) {
    throw new Error("Invalid special presentation file inventory");
  }
  if (fileNames.includes(BATCH2_FILE) || Object.keys(manifest).some(key => key.startsWith("batch2"))) validateBatch2Chain(manifest);
  const directoryFiles = await fs.readdir(directory);
  const crops = directoryFiles.includes("crops") ? await fs.readdir(path.join(directory, "crops")) : [];
  const filesOnDisk = [...directoryFiles.filter(name => name !== "manifest.json" && name !== "crops"),
    ...crops.map(name => "crops/" + name)];
  if (filesOnDisk.length !== fileNames.length || filesOnDisk.some(name => !Object.hasOwn(manifest.files, name))) {
    throw new Error("Special presentation contains missing or unbound files");
  }
  const fileBytes = new Map();
  for (const name of fileNames) {
    const bytes = await resolveFile(name);
    const expected = manifest.files[name];
    if (bytes.length !== expected.bytes || digest(bytes) !== expected.sha256 ||
        (ASSET.test(name) && name !== `crops/${expected.sha256}.png`)) {
      throw new Error(`Special presentation file changed: ${name}`);
    }
    fileBytes.set(name, bytes);
  }

  const projections = new Map();
  const assets = new Map();
  const usedAssets = new Set();
  const rows = JSON.parse(fileBytes.get(PATCH_FILE));
  if (!Array.isArray(rows) || rows.length !== manifest.questionCount || !rows.length) throw new Error("Invalid patch count");
  let patchCount = 0;
  for (const row of rows) {
    const found = index.getQuestion(row.questionId);
    if (!found || found.questionId !== row.questionId || found.withdrawn || projections.has(row.questionId)) {
      throw new Error("Invalid or duplicate special presentation question");
    }
    const projection = applyPatches(found.record, renderedFlowFor(found.record), row);
    projections.set(row.questionId, projection);
    patchCount += row.patches.length;
    const questionAssets = new Map();
    for (const node of projection.changedStructures.filter(item => item.visualAsset)) {
      const file = fileBytes.get(node.visualAsset);
      if (!file || manifest.files[node.visualAsset]?.sha256 !== node.assetSha256) {
        throw new Error("Special presentation crop does not match its source-bound structure");
      }
      questionAssets.set(node.nodeId, { bytes: file, contentType: "image/png", sha256: node.assetSha256 });
      usedAssets.add(node.visualAsset);
    }
    assets.set(row.questionId, questionAssets);
  }
  const codeBytes = fileBytes.get(CELL_CODE_FILE);
  let codeCells = 0;
  if (codeBytes) {
    const codeRows = JSON.parse(codeBytes);
    const seen = new Set();
    if (!Array.isArray(codeRows) || !codeRows.length || codeRows.length !== manifest.cellCodeQuestionCount) {
      throw new Error("Invalid formatted code table count");
    }
    for (const row of codeRows) {
      const found = index.getQuestion(row.questionId);
      if (!found || found.questionId !== row.questionId || found.withdrawn || seen.has(row.questionId)) {
        throw new Error("Invalid or duplicate formatted code table question");
      }
      seen.add(row.questionId);
      const base = renderedFlowFor(found.record);
      if (flowDigest(base) !== row.sourceFlowSha256) throw new Error("Formatted code table base flow changed");
      const prior = projections.get(row.questionId) || {
        renderedFlow: base, structures: found.record.content.subQuestionStructure[0].semanticNodes, changedStructures: [],
      };
      const structures = applyCellCodeFormats(found.record, prior.renderedFlow, prior.structures, row);
      codeCells += row.formats.length;
      projections.set(row.questionId, { ...prior, structures });
    }
  }
  const practiceBytes = fileBytes.get(PRACTICE_FILE);
  let practiceCount = 0;
  if (practiceBytes) {
    const practiceRows = JSON.parse(practiceBytes);
    const seen = new Set();
    if (!Array.isArray(practiceRows) || !practiceRows.length || practiceRows.length !== manifest.practiceQuestionCount) {
      throw new Error("Invalid practice overlay question count");
    }
    for (const row of practiceRows) {
      const found = index.getQuestion(row.questionId);
      if (!found || found.questionId !== row.questionId || found.withdrawn || seen.has(row.questionId)) {
        throw new Error("Invalid or duplicate practice overlay question");
      }
      seen.add(row.questionId);
      const prior = projections.get(row.questionId) || {
        renderedFlow: renderedFlowFor(found.record), structures: found.record.content.subQuestionStructure[0].semanticNodes,
        changedStructures: [],
      };
      const updated = applyPracticePatches(found.record, prior, row);
      projections.set(row.questionId, updated);
      practiceCount += row.patches.length;
      const questionAssets = assets.get(row.questionId) || new Map();
      for (const node of updated.changedStructures.slice(prior.changedStructures.length).filter(item => item.visualAsset)) {
        const file = fileBytes.get(node.visualAsset);
        if (!file || manifest.files[node.visualAsset]?.sha256 !== node.assetSha256) {
          throw new Error("Practice crop does not match its original PDF binding");
        }
        questionAssets.set(node.nodeId, { bytes: file, contentType: "image/png", sha256: node.assetSha256 });
        usedAssets.add(node.visualAsset);
      }
      assets.set(row.questionId, questionAssets);
    }
  }
  const batch1Bytes = fileBytes.get(BATCH1_FILE);
  if (batch1Bytes) {
    if (manifest.batch1BaseSha256 !== BATCH1_PRIOR_SHA256 || !practiceBytes) {
      throw new Error("Invalid Batch 1 prior overlay binding");
    }
    const batch1Rows = JSON.parse(batch1Bytes);
    const seen = new Set();
    let count = 0;
    if (!Array.isArray(batch1Rows) || !batch1Rows.length || batch1Rows.length !== manifest.batch1QuestionCount) {
      throw new Error("Invalid Batch 1 question count");
    }
    for (const row of batch1Rows) {
      const found = index.getQuestion(row.questionId);
      if (!found || found.questionId !== row.questionId || found.withdrawn || seen.has(row.questionId)) {
        throw new Error("Invalid or duplicate Batch 1 question");
      }
      seen.add(row.questionId);
      const prior = projections.get(row.questionId) || {
        renderedFlow: renderedFlowFor(found.record), structures: found.record.content.subQuestionStructure[0].semanticNodes,
        changedStructures: [],
      };
      const updated = applySitewideBatch1Patches(found.record, prior, row);
      projections.set(row.questionId, updated);
      count += row.patches.length + row.markScheme.length;
      const questionAssets = assets.get(row.questionId) || new Map();
      for (const node of updated.changedStructures.slice(prior.changedStructures.length).filter(node => node.visualAsset)) {
        const file = fileBytes.get(node.visualAsset);
        if (!file || manifest.files[node.visualAsset]?.sha256 !== node.assetSha256) {
          throw new Error("Batch 1 crop does not match its original source binding");
        }
        questionAssets.set(node.nodeId, { bytes: file, contentType: "image/png", sha256: node.assetSha256 });
        usedAssets.add(node.visualAsset);
      }
      assets.set(row.questionId, questionAssets);
    }
    if (count !== manifest.batch1PatchCount) throw new Error("Invalid Batch 1 operation count");
  }
  const batch2Bytes = fileBytes.get(BATCH2_FILE);
  if (batch2Bytes) {
    const batch2Rows = JSON.parse(batch2Bytes);
    const seen = new Set();
    const counts = new Map();
    if (!Array.isArray(batch2Rows) || batch2Rows.length !== manifest.batch2QuestionCount) {
      throw new Error("Invalid Batch 2 question count");
    }
    for (const row of batch2Rows) {
      const found = index.getQuestion(row.questionId);
      if (!found || found.questionId !== row.questionId || found.withdrawn || seen.has(row.questionId)) {
        throw new Error("Invalid or duplicate Batch 2 question");
      }
      seen.add(row.questionId);
      const prior = projections.get(row.questionId) || {
        renderedFlow: renderedFlowFor(found.record), structures: found.record.content.subQuestionStructure[0].semanticNodes,
        changedStructures: [],
      };
      projections.set(row.questionId, applyBatch2Patches(found.record, prior, row));
      for (const kind of [...row.patches.map(patch => patch.kind), ...row.markScheme.map(() => "scheme")]) {
        counts.set(kind, (counts.get(kind) || 0) + 1);
      }
    }
    if (Object.entries(BATCH2_OPERATION_COUNTS).some(([kind, count]) => counts.get(kind) !== count)) {
      throw new Error("Invalid Batch 2 operation inventory");
    }
  }
  if (patchCount !== manifest.patchCount || codeCells !== (manifest.cellCodeCount || 0) ||
      practiceCount !== (manifest.practicePatchCount || 0) ||
      fileNames.length !== usedAssets.size + 1 + Number(Boolean(codeBytes)) + Number(Boolean(practiceBytes)) + Number(Boolean(batch1Bytes)) + Number(Boolean(batch2Bytes))) {
    throw new Error("Special presentation has unbound crops or an incorrect patch count");
  }

  return {
    manifest,
    presentationFor(questionId) { return projections.get(questionId) || null; },
    assetFor(questionId, nodeId) { return assets.get(questionId)?.get(nodeId) || null; },
  };
}

module.exports = { FORMAT, PATCH_FILE, CELL_CODE_FILE, SPECIAL_OVERLAY_DIRECTORY, applyPatches, digest, flowDigest,
  loadSpecialQuestionOverlay, overlaySources };


"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const { compileFormulaPatches } = require("./specialQuestionFormulae");

const root = path.resolve(__dirname, "../..");
const nativeReader = path.join(root, "tools/pdf_inspector/verify_batch1_formula_code.py");
const exec = promisify(execFile);
const sha256 = /^[a-f0-9]{64}$/;
const keys = ["xMin", "yMin", "xMax", "yMax"];

const indentStarts = new Map([
  ["0478-S19-QP-21-Q4", "1 PRINT"],
  ["0478-S20-QP-23-Q3", "1 PRINT"],
  ["0478-W21-QP-21-Q2", "1 Count"],
  ["0478-W21-QP-23-Q2", "1 Count"],
  ["9618-S23-QP-23-Q1", "100 FOR"],
  ["9618-W22-QP-41-Q3", "FUNCTION SearchValue("],
  ["9618-W22-QP-43-Q3", "FUNCTION SearchValue("],
]);
const dequeueQuestions = new Set(["9618-S23-QP-31-Q11", "9618-S23-QP-33-Q11"]);
const batch1FormulaCodeQuestions = new Set([
  ...indentStarts.keys(), ...dequeueQuestions, "9618-W22-QP-32-Q8", "9618-S24-QP-11-Q7", "9618-S25-QP-23-Q7",
]);
const q8Formula = "(A.B).(A.C).(B.D)";
const fullSlot = "PSEUDOCODE_SLOT_03";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const asArray = bounds => keys.map(key => bounds[key]);
const asBox = bounds => Object.fromEntries(keys.map((key, index) => [key, Number(bounds[index].toFixed(3))]));
const areaUnion = boxes => [
  Math.min(...boxes.map(box => box[0])), Math.min(...boxes.map(box => box[1])),
  Math.max(...boxes.map(box => box[2])), Math.max(...boxes.map(box => box[3])),
];
const owner = (item, id) => item.leafId || item.canonicalOwnerId || id;
const nativeText = line => line.glyphs.map(glyph => glyph.text).join("");
const normalize = text => text.normalize("NFKC").replace(/\s+/gu, " ").trim();

async function observe(record, role, page, bounds = null) {
  const source = record.sourceReferences[role];
  assert.ok(source?.url.startsWith("/textbook_syllabus/pastpaper/") && source.pages.includes(page) &&
    sha256.test(source.fileHash), "Physical page is outside its verified source document");
  const filename = path.resolve(root, "public", "." + source.url);
  const corpus = path.join(root, "public/textbook_syllabus/pastpaper") + path.sep;
  assert.ok(filename.startsWith(corpus) && await fs.realpath(filename) === filename, "Expected a direct corpus source");
  const { stdout } = await exec("python3", [nativeReader, filename, source.fileHash, String(page), JSON.stringify(bounds)],
    { maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(stdout);
}

function makePatch(kind, id, flow, removed, items, structures = []) {
  const at = removed[0];
  const first = flow[at];
  const scopeId = owner(first, id);
  const page = first.page;
  assert.ok(removed.every((index, position) => index === at + position && owner(flow[index], id) === scopeId &&
    flow[index].page === page), "Batch 1 transform crosses the original scope, page or item order");
  return { kind, scopeId, page, at, remove: removed, items, structures };
}

function replacementNode(old, title, box, source, page) {
  return { ...old, nodeId: old.nodeId + "::BATCH1::" + title, sourceOwning: false,
    sourcePageNumber: page, sourcePageNumbers: [page], sourceBbox: box, sourcePdfSha256: source.fileHash };
}

function formulaOverlines(native, physical) {
  const search = physical.glyphs.filter(glyph => /^[A-Z]$/u.test(glyph.text));
  const baseline = Math.max(...search.map(glyph => glyph.origin[1]));
  const majorSize = Math.max(...search.map(glyph => glyph.size));
  const [left, , right] = physical.bbox;
  const overlines = native.filledRectangles.filter(({bbox}) => bbox[0] >= left - 2 && bbox[2] <= right + 2 &&
    baseline - bbox[1] <= 2.1 * majorSize && baseline - bbox[3] >= .56 * majorSize)
    .map(({ pathIndex, bbox, fill }) => ({
      kind: "FILLED_RECT_OVERLINE", pathIndex, lineBbox: bbox, fill,
      glyphIds: search.filter(glyph => {
        const midpoint = (glyph.bbox[0] + glyph.bbox[2]) / 2;
        return midpoint >= bbox[0] && midpoint <= bbox[2];
      }).map(glyph => glyph.id),
    }));
  assert.deepEqual(overlines.map(bar => bar.glyphIds.length).sort((a, b) => a - b), [1, 1, 1, 2, 2, 2, 6],
    "Nested physical single, grouped and expression-wide negations do not match");
  assert.equal(new Set(overlines.map(bar => bar.pathIndex)).size, overlines.length);
  return { baseline, majorSize, overlines };
}

async function formulaQuestion(record, flow, writeCrop) {
  const id = record.identity.questionId;
  const source = record.sourceReferences.questionPaper;
  const index = flow.findIndex(item => item.type === "text" && item.text === q8Formula);
  assert.ok(index >= 0, "Expected the verified compact Boolean expression");
  const item = flow[index], page = item.page;
  const sourceBox = asArray(item.bbox);
  const found = await observe(record, "questionPaper", page,
    [sourceBox[0] - 4, sourceBox[1] - 40, sourceBox[2] + 4, sourceBox[3] + 4]);
  const matched = found.physicalLines.filter(line => nativeText(line).trim() === q8Formula);
  assert.equal(matched.length, 1, "Expected one matching physical formula");
  const [physical] = matched;
  const geometry = formulaOverlines(found, physical);
  const rawBounds = areaUnion([sourceBox, physical.bbox, ...geometry.overlines.map(bar => bar.lineBbox)]);
  const bbox = rawBounds.map((value, index) => Number((value + (index < 2 ? -1.35 : 1.35)).toFixed(3)));
  const proof = {
    questionId: id, scopeId: owner(item, id), page, sourceKind: "BOOLEAN_OVERLINE",
    sourcePdfSha256: source.fileHash, url: source.url, pdfStorageKey: source.storageKey,
    alt: "NOT ( NOT (NOT A · NOT B) · NOT (NOT A · C) · NOT (B · D) )",
    geometry: { bbox, pageSize: found.pageSize },
    items: [{ index, item }],
    physicalLines: [{ physicalLine: physical.physicalLine, bbox: physical.bbox,
      sourceText: nativeText(physical), ...geometry, scripts: [] }],
  };
  const patches = await compileFormulaPatches([proof], flow, record, { writeCrop });
  return patches.map(patch => ({ ...patch, kind: "formula" }));
}

async function formulaMarkScheme(record) {
  const scope = record.content.subQuestionStructure.find(item => item.questionId.endsWith("-C"));
  assert.ok(scope, "Mark scheme scope is missing");
  const entry = scope.markScheme.entries.find(candidate => candidate.normalizedReference === "8(c)");
  assert.ok(entry, "Expected the original 8(c) marking entry");
  const partIndex = entry.parts.findIndex(part => part.blocks?.some(block =>
    block.type === "PARAGRAPH" && block.lines?.[0]?.text === q8Formula));
  assert.ok(partIndex >= 0);
  const part = entry.parts[partIndex];
  const blockIndex = part.blocks.findIndex(block => block.lines?.[0]?.text === q8Formula);
  const block = part.blocks[blockIndex];
  assert.equal(block.lines.length, 6, "Original working example changed");
  const box = [block.bbox[0] - 3, block.bbox[1] - 10, block.bbox[2] + 2.5, block.bbox[3] + 2.5];
  const contained = box.every((value, index) => index < 2 ? value >= part.answerBbox[index] : value <= part.answerBbox[index]);
  assert.ok(contained, "Mark scheme crop extends past answer boundaries");
  const native = await observe(record, "markScheme", part.page, box);
  const textLines = native.physicalLines.map(line => normalize(nativeText(line))).filter(Boolean);
  assert.deepEqual(textLines, block.lines.map(line => normalize(line.text)), "Part lines are outside the exact official crop");
  return {
    scopeId: scope.questionId, page: part.page, entryId: entry.id, partIndex, blockIndex,
    firstLine: 0, lastLine: block.lines.length - 1, bbox: box,
    sourcePdfSha256: record.sourceReferences.markScheme.fileHash, partBlockSha256: digest(block),
    alt: "Official worked simplification. The original nested negation bars remain above their expressions.",
  };
}

function nativeGlyphBands(native) {
  return native.physicalLines.reduce((bands, line) => {
    const visible = line.glyphs.filter(glyph => glyph.text.trim());
    if (!visible.length) return bands;
    const baseline = visible[0].origin[1];
    const found = bands.find(band => Math.abs(band.baseline - baseline) <= .3);
    if (found) found.glyphs.push(...visible);
    else bands.push({ baseline, glyphs: visible.slice() });
    return bands;
  }, []).sort((left, right) => left.baseline - right.baseline);
}

function anchoredCodeGlyphs(native, bbox) {
  const [left, top, right, bottom] = asArray(bbox);
  const candidate = nativeGlyphBands(native).filter(band => band.glyphs.some(glyph =>
    Math.abs(glyph.bbox[1] - top) < 1 && Math.abs(glyph.bbox[3] - bottom) < 2));
  assert.equal(candidate.length, 1, "Code line could not be proved at its matching physical baseline");
  const glyphs = candidate[0].glyphs.filter(glyph => glyph.origin[0] >= left - 1 && glyph.bbox[2] <= right + 2)
    .sort((a, b) => a.origin[0] - b.origin[0]);
  assert.ok(glyphs.length, "Physical line contains no matched code");
  return glyphs;
}

// The visual projection already preserves the printed arrows from drawing paths.
// Native text geometry is compared after excluding only those separate glyphs.
const codeTextKey = value => normalize(value).replace(/[\s←]/gu, "").replace(/[−–]/gu, "-");

function printedCodeStart(native, line) {
  const glyphs = anchoredCodeGlyphs(native, line.bbox);
  const number = line.text.match(/^(\d{1,3})(?=\s+)/);
  const numberLength = number?.[1].length || 0;
  const token = glyphs[numberLength];
  assert.ok(token && /[A-Za-z_]/u.test(token.text), "Could not identify the first physical code token");
  let text = glyphs.map(glyph => glyph.text).join("");
  if (line.parts?.some(part => part.type === "response")) {
    text = text.replace(/\.{2,}/gu, "");
    // The punctuation supplement separately checks the potentially missing
    // comma; never use this relaxation on another fixed printed token.
    const expected = codeTextKey(line.text);
    const actual = codeTextKey(text);
    assert.ok(expected === actual || (actual.includes("ArrayNodes[,0]") &&
      expected === actual.replace("ArrayNodes[,0]", "ArrayNodes[0]")), "Physical mixed code does not correspond to the display line");
  } else {
    assert.equal(codeTextKey(text), codeTextKey(line.text), "Physical code line changed");
  }
  return { first: token.origin[0], ...(number && { printedLineNumber: Number(number[1]) }) };
}

function restoreComma(line, native) {
  assert.ok(line.parts?.length === 3 && line.parts[0].text.endsWith("SearchValue(ArrayNodes[") &&
    line.parts[1].type === "response" && line.parts[2].type === "text" &&
    /^0\],\s*ValueToFind\)$/u.test(line.parts[2].text), "SearchValue punctuation boundary changed");
  const [, slot, right] = line.parts;
  const [comma] = anchoredCodeGlyphs(native, line.bbox).filter(glyph => glyph.text === "," &&
    glyph.origin[0] > slot.bbox.xMax && glyph.bbox[2] < right.bbox.xMin + .1);
  assert.ok(comma, "No fixed native comma between the editable slot and right operand");
  const cropBox = asBox(areaUnion([comma.bbox, asArray(right.bbox)]));
  const runs = right.runs?.length ? [{ text: ", ", code: true }, ...right.runs] : undefined;
  const tail = { ...right, bbox: cropBox, text: ", " + right.text, ...(runs && { runs }) };
  return {
    ...line, text: line.text.replace("ArrayNodes[ 0]", "ArrayNodes[ , 0]"),
    parts: [line.parts[0], slot, tail],
    restoredFixedPunctuation: { text: comma.text, glyphId: comma.id, bbox: asBox(comma.bbox) },
  };
}

async function indentAndPunctuation(record, flow) {
  const id = record.identity.questionId;
  const prefix = indentStarts.get(id);
  const at = flow.findIndex(item => item.type === "code" && item.text?.trim().startsWith(prefix));
  assert.ok(at >= 0, "Expected the frozen non-table code block");
  const item = flow[at];
  const [left, top, right, bottom] = asArray(item.bbox);
  const native = await observe(record, "questionPaper", item.page, [left - 2, top - 2, right + 4, bottom + 2]);
  const observations = item.lines.map(line => printedCodeStart(native, line));
  const baseline = Math.min(...observations.map(observation => observation.first));
  let commas = 0;
  const lines = item.lines.map((line, index) => {
    const { indentColumns, indentLevel, ...same } = line;
    const observation = observations[index];
    const indentPdfPoints = Number(Math.max(0, observation.first - baseline).toFixed(1));
    const fixed = line.parts?.[0]?.text.endsWith("SearchValue(ArrayNodes[") ? restoreComma(same, native) : same;
    if (fixed.restoredFixedPunctuation) commas++;
    return { ...fixed, indentPdfPoints, ...(Number.isInteger(observation.printedLineNumber) &&
      { printedLineNumber: observation.printedLineNumber }) };
  });
  assert.ok(lines.some(line => line.indentPdfPoints >= 10), "No actual nested indent changed");
  const recovered = prefix.startsWith("FUNCTION SearchValue(");
  assert.equal(commas, Number(recovered), "Unexpected fixed punctuation count");
  return makePatch("source-code", id, flow, [at], [{ ...item, lines }]);
}

async function dequeueCode(record, prior) {
  const id = record.identity.questionId;
  const flow = prior.renderedFlow.question;
  const at = flow.findIndex(item => item.type === "code" && item.lines?.[0]?.text === "FUNCTION Dequeue RETURNS STRING");
  const header = flow[at], editor = flow[at + 1];
  assert.ok(header?.lines.length === 2 && header.lines[1].text === "DECLARE Item: STRING" && editor?.type === "codeEditor",
    "Dequeue header and body are no longer adjacent");
  const node = prior.structures.find(entry => entry.nodeId === editor.nodeId);
  const lines = node?.orderedLines;
  assert.ok(node?.ownerQuestionId === owner(editor, id) && lines?.length >= 4 &&
    lines.at(-1).text === "ENDFUNCTION", "Could not locate the matching Dequeue editor");
  const raw = areaUnion([asArray(header.bbox), ...lines.map(line => asArray(line.bbox))]);
  const native = await observe(record, "questionPaper", editor.page,
    [raw[0] - 2, raw[1] - 2, raw[2] + 2, raw[3] + 2]);
  const start = header.lines.map(line => printedCodeStart(native, line));
  assert.ok(start[1].first - start[0].first > 12, "Physical declaration does not carry the expected indent");
  const bodyPosition = lines.findIndex(line => line.text.trim() === "[BLANK_03]" &&
    line.slotIds.length === 1 && line.slotIds[0] === fullSlot);
  assert.ok(bodyPosition >= 0, "Dequeue full-line response is no longer unique");
  const response = lines[bodyPosition].sourceTrace?.find(item => item.regionType === "answer_line" && item.sourceGeometryVerified);
  const nativeAnswers = native.physicalLines.filter(line => response && /^\s*\.{25,}\s*$/u.test(nativeText(line)) &&
    Math.abs(line.bbox[1] - response.bbox.yMin) < .4);
  const nativeDots = nativeAnswers[0]?.glyphs.filter(glyph => glyph.text === ".");
  assert.ok(nativeAnswers.length === 1 && response.width >= 290 && response.width < 450 &&
    Math.abs(nativeDots[0].bbox[0] - response.bbox.xMin) < .4 &&
    Math.abs(nativeDots.at(-1).bbox[2] - response.bbox.xMax) < .4, "Full-line slot width does not match the source dots");
  const orderedLines = [...header.lines.map((line, index) => {
    const { indentLevel, indentColumns, ...same } = line;
    return { ...same, indentPdfPoints: Number((start[index].first - start[0].first).toFixed(1)) };
  }), ...lines.map((line, index) => index !== bodyPosition ? line : {
    ...line, slotWidthsPt: { [fullSlot]: Number(response.width.toFixed(1)) },
  })];
  const bbox = asBox(raw);
  const replacement = {
    ...replacementNode(node, "DEQUEUE", bbox, record.sourceReferences.questionPaper, editor.page),
    draftNodeId: node.nodeId, orderedLines,
  };
  return makePatch("merge-code-editor", id, flow, [at, at + 1], [{ ...editor, bbox, nodeId: replacement.nodeId }], [replacement]);
}

async function threeOperands(record, prior) {
  const id = record.identity.questionId;
  const flow = prior.renderedFlow.question;
  const at = flow.findIndex(item => item.type === "arithmetic");
  const block = flow[at], first = flow[at - 1];
  assert.ok(block && first?.type === "text" && /^[01](?:\s+[01]){7}$/u.test(first.text), "Detached leading operand changed");
  const node = prior.structures.find(value => value.nodeId === block.nodeId);
  assert.ok(node?.operator === "+", "Expected addition");
  const bbox = asBox(areaUnion([asArray(first.bbox), asArray(block.bbox)]));
  const native = await observe(record, "questionPaper", block.page, asArray(bbox));
  const bands = nativeGlyphBands(native).filter(band =>
    /^[01]{8}$/u.test(band.glyphs.filter(glyph => /^[01]$/u.test(glyph.text)).map(glyph => glyph.text).join("")));
  assert.equal(bands.length, 3, "Exactly three binary operands are required");
  const digits = bands.map(band => band.glyphs.filter(glyph => /^[01]$/u.test(glyph.text)).sort((a, b) => a.origin[0] - b.origin[0]));
  assert.ok(digits.every(values => values.every((glyph, index) => Math.abs(glyph.origin[0] - digits[0][index].origin[0]) < 1)),
    "Binary operands are not aligned to the physical columns");
  const operands = [first.text.replace(/\s+/gu, ""), node.operandA, node.operandB];
  assert.deepEqual(digits.map(values => values.map(glyph => glyph.text).join("")), operands);
  const replacement = { ...replacementNode(node, "THREE_OPERANDS", bbox, record.sourceReferences.questionPaper, block.page), operands };
  return makePatch("arithmetic", id, flow, [at - 1, at], [{ ...block, bbox, nodeId: replacement.nodeId }], [replacement]);
}

function matchingRowRuns(source) {
  const normalized = normalize(source);
  const expression = normalized.split(" ").map(value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return new RegExp("^\\s*" + expression + "(?=\\s|$)", "u");
}

function rangeRuns(runs, start, end) {
  let offset = 0;
  return runs.flatMap(run => {
    const from = Math.max(start, offset), to = Math.min(end, offset + run.text.length);
    const text = from < to ? run.text.slice(from - offset, to - offset).replace(/\uF0A1/gu, "○") : "";
    offset += run.text.length;
    return text ? [{ ...run, text }] : [];
  });
}

function printedListRows(cell, native) {
  const folded = [];
  for (const line of native.physicalLines.sort((left, right) => left.bbox[1] - right.bbox[1])) {
    const text = normalize(nativeText(line));
    if (!text || line.bbox[0] < cell.bbox.xMin - .5) continue;
    if (/^(?:[•\uF0A1]|\d+\.)\s/u.test(text)) folded.push(text);
    else if (folded.length) folded[folded.length - 1] += " " + text;
  }
  assert.equal(folded.filter(text => text.startsWith("\uF0A1")).length, 2, "Exactly two native sub-bullets are required");
  assert.equal(normalize(folded.join(" ")), normalize(cell.text), "Printed list differs from its original cell");
  assert.equal(cell.runs.map(run => run.text).join(""), cell.text);
  let cursor = 0;
  return folded.map(source => {
    const match = cell.text.slice(cursor).match(matchingRowRuns(source));
    assert.ok(match, "Printed list row could not be located in its rich text");
    const oldText = match[0].trim();
    const start = cursor + match[0].indexOf(oldText);
    cursor += match[0].length;
    const text = oldText.replace(/\uF0A1/gu, "○");
    const runs = rangeRuns(cell.runs, start, start + oldText.length);
    return { depth: /^(?:○|\d+\.)/u.test(text) ? 1 : 0, text, runs };
  });
}

async function normalizePrivateBullets(record, prior) {
  const id = record.identity.questionId, flow = prior.renderedFlow.question;
  const structures = new Map(prior.structures.map(node => [node.nodeId, node]));
  const tables = flow.flatMap((item, at) => item.type === "table" &&
    structures.get(item.nodeId)?.rows?.some(row => row.cells.some(cell => cell.text?.includes("\uF0A1"))) ? [at] : []);
  assert.equal(tables.length, 1, "Exactly one table contains the private-use sub-bullets");
  const at = tables[0], table = flow[at], node = structures.get(table.nodeId);
  const found = node.rows.flatMap(row => row.cells).filter(cell => cell.text?.includes("\uF0A1"));
  assert.equal(found.length, 1);
  const [cell] = found;
  assert.equal(cell.editable, false);
  const native = await observe(record, "questionPaper", table.page, asArray(cell.bbox));
  const inlineList = printedListRows(cell, native);
  const text = inlineList.map(row => row.text).join("\n");
  const runs = inlineList.flatMap((row, index) => index ? [{ text: "\n" }, ...row.runs] : row.runs);
  const rows = node.rows.map(row => ({ ...row, cells: row.cells.map(value => value === cell ? { ...cell, text, runs, inlineList } : value) }));
  const replacement = { ...replacementNode(node, "PRIVATE_BULLETS", table.bbox, record.sourceReferences.questionPaper, table.page), rows };
  return makePatch("printed-table-list", id, flow, [at], [{ ...table, nodeId: replacement.nodeId }], [replacement]);
}

async function compileBatch1FormulaCodePatches(record, prior, { writeCrop } = {}) {
  const id = record.identity.questionId;
  const flow = prior.renderedFlow.question;
  if (id === "9618-W22-QP-32-Q8") {
    const [patches, markScheme] = await Promise.all([formulaQuestion(record, flow, writeCrop), formulaMarkScheme(record)]);
    return { patches, markScheme: [markScheme] };
  }
  if (indentStarts.has(id)) return { patches: [await indentAndPunctuation(record, flow)], markScheme: [] };
  if (dequeueQuestions.has(id)) return { patches: [await dequeueCode(record, prior)], markScheme: [] };
  if (id === "9618-S24-QP-11-Q7") return { patches: [await threeOperands(record, prior)], markScheme: [] };
  if (id === "9618-S25-QP-23-Q7") return { patches: [await normalizePrivateBullets(record, prior)], markScheme: [] };
  return { patches: [], markScheme: [] };
}

module.exports = { batch1FormulaCodeQuestions, compileBatch1FormulaCodePatches };

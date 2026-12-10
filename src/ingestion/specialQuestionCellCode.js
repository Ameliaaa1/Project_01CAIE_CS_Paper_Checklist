"use strict";

const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sha256 = /^[a-f0-9]{64}$/;
const norm = text => text.normalize("NFC").replace(/\s+/gu, "");
const codeCell = cell => cell && !cell.editable && typeof cell.text === "string" && cell.text.includes("\n") &&
  cell.runs?.some(run => run.code) && cell.runs.every(run => run.code || !/[\p{L}\p{N}_]/u.test(run.text)) &&
  cell.runs.map(run => run.text).join("") === cell.text;
const locateTable = (renderedFlow, nodeId) => renderedFlow.question.filter(item => item.type === "table" && item.nodeId === nodeId);
const locateCell = (node, rowIndex, columnIndex) => node.rows.flatMap(row => row.cells)
  .filter(cell => cell.rowIndex === rowIndex && cell.columnIndex === columnIndex);

function layoutScope(question, node, page, questionId) {
  if (!node?.sourcePageNumbers?.includes(page) || !question.sourceReferences.questionPaper.pages.includes(page)) return null;
  const sc = question.content.subQuestionStructure.find(scope => scope.questionId === questionId);
  return sc?.physicalPages?.includes(page) ? sc : null;
}

function assertAnchor(record, renderedFlow, node, page, scopeId) {
  const anchors = locateTable(renderedFlow, node.nodeId);
  const [anchor] = anchors;
  if (anchors.length !== 1 || anchor.page !== page ||
      (anchor.leafId || anchor.canonicalOwnerId || record.identity.questionId) !== scopeId ||
      !layoutScope(record, node, page, scopeId)) {
    throw new Error(`Indented code is outside its original table or scope: ${node.nodeId}`);
  }
}

function indentColumns(proof, cell) {
  if (!Number.isFinite(proof.pitchPt) || proof.pitchPt < 2.8 || proof.pitchPt > 11.5 ||
      !Array.isArray(proof.indentPt) || !Array.isArray(proof.nativeLines)) throw new Error("Missing mono geometry");
  const textLines = cell.text.split("\n");
  const visible = textLines.filter(line => line.trim());
  const { xMin, xMax, yMin, yMax } = cell.bbox;
  if (proof.nativeLines.length !== visible.length || proof.indentPt.length !== textLines.length ||
      proof.nativeLines.some((line, index, all) => !line.mono || !line.glyphSources?.length ||
        ![line.xMin, line.xMax, line.y].every(Number.isFinite) || line.xMin < xMin - 1 || line.xMax > xMax + 1 ||
        line.xMin >= line.xMax || line.y < yMin || line.y > yMax || norm(line.text) !== norm(visible[index]) ||
        line.horizontalGaps?.length || index > 0 && line.y <= all[index - 1].y)) {
    throw new Error("Printed code lines no longer match source text and geometry");
  }
  const left = Math.min(...proof.nativeLines.map(line => line.xMin));
  let index = 0;
  const columns = textLines.map((text, pos) => {
    const points = text.trim() ? proof.nativeLines[index++].xMin - left : 0;
    if (!Number.isFinite(proof.indentPt[pos]) || Math.abs(points - proof.indentPt[pos]) > .003) {
      throw new Error("Printed code indent coordinates do not reproduce");
    }
    const measured = points / proof.pitchPt;
    const rounded = Math.round(measured);
    return Math.abs(measured - rounded) < .04 ? rounded : Math.round(measured * 1000) / 1000;
  });
  if (!validIndent(columns, cell)) throw new Error("Printed code indent falls outside display bounds");
  return columns;
}

function validIndent(columns, cell) {
  const lines = cell.text.split("\n");
  return Array.isArray(columns) && columns.length === lines.length && columns.some(x => x > 0) &&
    Math.min(...columns) === 0 && columns.every((x, i) => Number.isFinite(x) && x >= 0 && x <= 40 &&
      (lines[i].trim() || x === 0));
}

function compileCellCodeFormats(proofRows, baseFlow, record, { renderedFlow = baseFlow, structures } = {}) {
  const root = record.content.subQuestionStructure[0];
  const active = structures || root.semanticNodes;
  const formats = [];
  for (const row of proofRows) {
    const candidates = row.cells.filter(cell => cell.status === "VERIFIED_LOST_INDENT");
    if (!candidates.length) continue;
    const qp = record.sourceReferences.questionPaper;
    if (row.questionId !== record.identity.questionId || row.source.url !== qp.url ||
        row.source.fileHash !== qp.fileHash || row.sourceFlowSha256 !== digest(baseFlow)) {
      throw new Error(`Table code proof no longer matches frozen question: ${row.nodeId}`);
    }
    const originalNode = root.semanticNodes.find(node => node.nodeId === row.nodeId);
    const node = active.find(node => node.nodeId === row.nodeId);
    const [anchor] = locateTable(baseFlow, row.nodeId);
    if (!node || !originalNode || !anchor) throw new Error(`Missing source table: ${row.nodeId}`);
    const scopeId = anchor.leafId || anchor.canonicalOwnerId || record.identity.questionId;
    assertAnchor(record, baseFlow, originalNode, row.page, scopeId);
    assertAnchor(record, renderedFlow, node, row.page, scopeId);
    for (const proof of candidates) {
      const originalCells = locateCell(originalNode, proof.rowIndex, proof.columnIndex);
      const cells = locateCell(node, proof.rowIndex, proof.columnIndex);
      const [cell] = cells;
      if (cells.length !== 1 || originalCells.length !== 1 || !codeCell(cell) ||
          !isDeepStrictEqual(originalCells[0], cell) || cell.text !== proof.text ||
          !isDeepStrictEqual(cell.bbox, proof.bbox) || !isDeepStrictEqual(cell.sourceSpanIds, proof.sourceSpanIds)) {
        throw new Error(`Effective code cell changed before scoped formatting: ${row.nodeId}`);
      }
      formats.push({
        scopeId, page: row.page, nodeId: row.nodeId, rowIndex: proof.rowIndex, columnIndex: proof.columnIndex,
        cellSha256: digest(cell), indentCh: indentColumns(proof, cell),
      });
    }
  }
  return formats.length ? {
    questionId: record.identity.questionId, sourceFlowSha256: digest(baseFlow), displayFlowSha256: digest(renderedFlow), formats,
  } : null;
}

function applyCellCodeFormats(record, renderedFlow, structures, row) {
  if (row.questionId !== record.identity.questionId || row.displayFlowSha256 !== digest(renderedFlow) ||
      !sha256.test(row.sourceFlowSha256) || !Array.isArray(row.formats) || !row.formats.length) {
    throw new Error("Formatted table does not reproduce its signed question flow");
  }
  const pending = new Map();
  for (const format of row.formats) {
    const node = structures.find(item => item.nodeId === format.nodeId);
    if (!node || !Array.isArray(node.rows)) throw new Error(`Missing formatted code table: ${format.nodeId}`);
    assertAnchor(record, renderedFlow, node, format.page, format.scopeId);
    const cells = locateCell(node, format.rowIndex, format.columnIndex);
    const [cell] = cells;
    if (cells.length !== 1 || !codeCell(cell) || !sha256.test(format.cellSha256) ||
        digest(cell) !== format.cellSha256 || !validIndent(format.indentCh, cell) || pending.has(cell)) {
      throw new Error(`Rejected changed or ambiguous code cell format: ${format.nodeId}`);
    }
    pending.set(cell, [...format.indentCh]);
  }
  return structures.map(node => node.rows?.some(row => row.cells.some(cell => pending.has(cell))) ? {
    ...node, rows: node.rows.map(row => ({
      ...row, cells: row.cells.map(cell => pending.has(cell) ? { ...cell, printedCodeIndentCh: pending.get(cell) } : cell),
    })),
  } : node);
}

module.exports = { compileCellCodeFormats, applyCellCodeFormats };

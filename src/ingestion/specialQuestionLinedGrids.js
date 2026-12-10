"use strict";

const { isDeepStrictEqual } = require("node:util");

function finiteBox(box) {
  return box && [box.xMin, box.yMin, box.xMax, box.yMax].every(Number.isFinite) &&
    box.xMin < box.xMax && box.yMin < box.yMax;
}

function contains(outer, inner) {
  return finiteBox(outer) && finiteBox(inner) && outer.xMin <= inner.xMin && outer.xMax >= inner.xMax &&
    outer.yMin <= inner.yMin && outer.yMax >= inner.yMax;
}

function linedGridRequests(record, renderedFlow) {
  const [root, ...leaves] = record.content.subQuestionStructure;
  const source = record.sourceReferences.questionPaper;
  const scopes = new Map((leaves.length ? leaves : [root]).map(scope => [scope.questionId, scope]));
  const requests = [];
  for (const node of root.semanticNodes) {
    const cells = (node.rows || []).flatMap(row => row.cells.filter(cell => cell.editable === true && cell.answerLines?.length));
    if (!cells.length) continue;
    const fail = reason => { throw new Error(`Lined table ${node.nodeId}: ${reason}`); };
    const placements = renderedFlow.question.flatMap((item, index) => item.nodeId === node.nodeId ? [index] : []);
    const [at] = placements;
    const item = renderedFlow.question[at];
    const scopeId = item?.leafId || root.questionId;
    const page = item?.page;
    if (node.nodeType !== "TABLE" || item?.type !== "table" || item.scope === "sharedContext" ||
        placements.length !== 1 || renderedFlow.preRelease?.some(block => block.nodeId === node.nodeId) ||
        !scopes.get(scopeId)?.physicalPages.includes(page) || !source.pages.includes(page) ||
        !isDeepStrictEqual(node.sourcePageNumbers, [page]) || node.sourcePdfSha256 !== source.fileHash ||
        !isDeepStrictEqual(item.bbox, node.sourceBbox) ||
        ![root.questionId, scopeId].includes(node.ownerQuestionId) ||
        (item.canonicalOwnerId && item.canonicalOwnerId !== node.ownerQuestionId)) {
      fail("ambiguous original PDF, page or display owner");
    }

    const seen = new Set();
    for (const cell of cells) {
      const row = node.rows.find(row => row.cells.includes(cell));
      const header = (row.isHeader ?? row.rowIndex === 0) || cell.isHeader || cell.rowHeader ||
        ["ROW_LABEL", "COLUMN_HEADER", "ROW_SCORE"].includes(cell.role);
      const mask = Array.isArray(cell.fill) && cell.fill.every(channel => channel < .94);
      const cellSpans = new Set(cell.sourceSpanIds);
      const mixed = String(cell.text || "").trim();
      if (header || cell.crossed || mask || cell.controlType ||
          !Number.isInteger(cell.rowIndex) || !Number.isInteger(cell.columnIndex) ||
          (!mixed && cellSpans.size !== cell.answerLines.length) ||
          !contains(node.sourceBbox, cell.bbox) || cell.answerLines.some(line => {
            const span = line.sourceSpanId;
            if (typeof span !== "string" || !span.startsWith(`${page}:`) ||
                seen.has(span) || !cellSpans.has(span) || !contains(cell.bbox, line.bbox)) return true;
            seen.add(span);
            return false;
          })) fail("ambiguous or unowned answer-line evidence");
    }
    requests.push({ questionId: root.questionId, scopeId, nodeId: node.nodeId, page, at,
      url: source.url, pdfSha256: source.fileHash, cells });
  }
  return requests;
}

function compileLinedGridPatches(requests, proofs, renderedFlow, record) {
  const nodes = new Map(record.content.subQuestionStructure[0].semanticNodes.map(node => [node.nodeId, node]));
  return requests.map(request => {
    const { at, scopeId, page, nodeId } = request;
    const item = renderedFlow.question[at];
    const node = nodes.get(nodeId);
    const proof = proofs[nodeId];
    if (proof?.pdfSha256 !== request.pdfSha256 || proof.page !== page ||
        !Array.isArray(proof.cells) || proof.cells.length !== request.cells.length) {
      throw new Error(`Missing native proof for lined table ${nodeId}`);
    }
    const coordinateKey = cell => JSON.stringify([cell.rowIndex, cell.columnIndex]);
    const lookup = new Map(proof.cells.map(cell => [coordinateKey(cell), cell]));
    if (request.cells.some(cell => !lookup.has(coordinateKey(cell)))) {
      throw new Error(`Native proof changed cell coordinates in ${nodeId}`);
    }
    const rows = node.rows.map(row => ({ ...row, cells: row.cells.map(cell => {
      const verified = lookup.get(coordinateKey(cell));
      if (!verified) return cell;
      if (!cell.editable || cell.answerLines?.length !== verified.lineCount ||
          Boolean(cell.text?.trim()) !== Boolean(verified.printedAnswerRows?.length)) {
        throw new Error(`Native proof disagrees with lined cell in ${nodeId}`);
      }
      return { ...cell, printedAnswerLineInput: true,
        ...(verified.printedAnswerRows && { printedAnswerRows: verified.printedAnswerRows }) };
    }) }));

    const columns = rows.find(row => row.cells.length === node.columnCount &&
      row.cells.every((cell, column) => cell.columnIndex === column && (cell.colSpan || 1) === 1 && finiteBox(cell.bbox)));
    const displayColumnWidths = columns?.cells.map(cell => cell.bbox.xMax - cell.bbox.xMin);
    const previouslyBound = node.responseAreaId && node.ownerQuestionId === scopeId &&
      (!item.canonicalOwnerId || item.canonicalOwnerId === scopeId);
    return { scopeId, page, at, remove: [at], items: [{ ...item, canonicalOwnerId: scopeId }],
      structures: [{ ...node, ownerQuestionId: scopeId, rows,
        responseAreaId: previouslyBound ? node.responseAreaId : `${scopeId}::lined-table:${nodeId}`,
        ...(!previouslyBound && { printedAnswerLinesOnly: true }),
        ...(displayColumnWidths && { displayColumnWidths }),
      }] };
  });
}

module.exports = { linedGridRequests, compileLinedGridPatches };


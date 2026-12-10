"use strict";

const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { validateBatch1TableNode } = require("../retrieval/sitewideBatch1TableContract");

const helper = path.join(__dirname, "../../tools/pdf_inspector/observe_batch1_table.py");

// Each entry comes from a reviewed physical PDF page. Remove bindings are
// pinned to the effective R5 / Phase B / special-overlay flow, so a changed
// placement stops the build instead of overwriting a different assessment.
const cases = [
  ["0478-S19-QP-21-Q4-C", 10, [96, 501, 549, 703], "trace", [
    [17, [[17, "figure"], [18, "text"], [19, "placeholder"]], 7, 2, 12],
  ]],
  ["0478-M20-QP-12-Q5-C", 7, [90, 410, 507, 454], "register", [
    [17, [[17, "placeholder"]], 1, 12, 12],
  ]],
  ["0478-M20-QP-22-Q3-A", 11, [89, 110, 551, 327], "trace", [
    [5, [[5, "figure"], [6, "text"]], 2, 6, 6],
    [8, [[8, "figure"], [9, "text"]], 2, 6, 6],
    [11, [[11, "figure"], [12, "text"], [13, "placeholder"]], 2, 6, 6],
  ]],
  ["9618-S23-QP-11-Q2-B-I", 5, [45, 275, 560, 420], "database", [
    [22, [[22, "text"], [23, "placeholder"]], 3, 2, 4],
  ]],
  ["0478-S20-QP-23-Q7-A", 12, [90, 371, 550, 481], "database", [
    [3, [[3, "text"], [4, "placeholder"]], 5, 2, 8],
  ]],
  ["9618-W23-QP-22-Q5", 11, [80, 60, 516, 549], "trace", [
    [10, [[9, "placeholder"], [10, "table"]], 21, 7, 140],
  ]],
  ["9618-W23-QP-23-Q5", 11, [80, 60, 516, 549], "trace", [
    [12, [[11, "placeholder"], [12, "table"]], 21, 7, 140],
  ]],
  ["0478-W24-QP-21-Q9-C", 9, [95, 214, 502, 564], "trace", [
    [25, [[25, "text"], [26, "placeholder"]], 15, 2, 28],
  ]],
  ["9618-W23-QP-12-Q9-B", 15, [202, 60, 550, 615], "memory-trace", [
    [14, [[12, "placeholder"], [14, "table"]], 26, 8, 188],
  ]],
  ["0478-W19-QP-21-Q5-A", 11, [89, 226, 431, 364], "database", [
    [4, [[4, "text"], [5, "placeholder"]], 6, 2, 10],
  ]],
  ["0478-W20-QP-11-Q2-A", 2, [67, 445, 530, 574], "conversion", [
    [4, [[4, "table"]], 4, 3, 6],
  ]],
  ["0478-S21-QP-12-Q1-A", 2, [67, 120, 527, 282], "conversion", [
    [3, [[3, "table"]], 4, 3, 6],
  ]],
  ["9618-S22-QP-13-Q1-B", 3, [88, 109, 550, 312], "conversion", [
    [36, [[36, "table"]], 6, 2, 5],
  ]],
  ["0478-S19-QP-23-Q3", 11, [70, 97, 505, 312], "trace", [
    [4, [[4, "table"]], 10, 4, 36],
  ]],
];

const rootId = scope => scope.match(/^\d+-[MSW]\d{2}-QP-\d{2}-Q\d+/)?.[0];
const byRoot = new Map(cases.map(row => [rootId(row[0]), row]));
const batch1TableQuestions = [...byRoot.keys()];
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const normalize = (text = "") => String(text).replace(/\s+/g, " ").trim();
const boxArray = box => [box?.xMin, box?.yMin, box?.xMax, box?.yMax];
const validBox = a => Array.isArray(a) && a.length === 4 && a.every(Number.isFinite) && a[2] > a[0] && a[3] > a[1];
const toBox = ([xMin, yMin, xMax, yMax]) => ({ xMin, yMin, xMax, yMax });
const includes = (a, b, tolerance = 0) => validBox(a) && validBox(b) &&
  a[0] <= b[0] + tolerance && a[1] <= b[1] + tolerance && a[2] >= b[2] - tolerance && a[3] >= b[3] - tolerance;

function observeSource(record, page, clip, role) {
  const source = record.sourceReferences.questionPaper;
  const url = decodeURIComponent(source.url);
  if (!url.startsWith("/textbook_syllabus/pastpaper/") || url.split("/").includes("..") ||
      !/^[a-f0-9]{64}$/.test(source.fileHash)) {
    throw new Error("Expected a bound physical past-paper PDF");
  }
  const pdf = path.join(__dirname, "../../public", url);
  const bytes = execFileSync("python3", [helper, pdf, source.fileHash, String(page), JSON.stringify(clip), role], {
    encoding: "utf8", maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(bytes);
}

function compileBatch1TablePatches({ record, flow, structures, sourceProof }) {
  const config = byRoot.get(record.identity.questionId);
  if (!config) return [];
  const [scopeId, page, clip, role, targets] = config;
  const questionId = rootId(scopeId);
  const qp = record.sourceReferences.questionPaper;
  const scope = record.content.subQuestionStructure.find(item => item.questionId === scopeId);
  const reject = message => { throw new Error(`Batch 1 table ${questionId}: ${message}`); };
  if (!scope?.physicalPages.includes(page) || !qp.pages.includes(page)) reject("source page outside assessed scope");
  const source = sourceProof || observeSource(record, page, clip, role);
  if (source.pdfSha256 !== qp.fileHash || source.page !== page || source.tables?.length !== targets.length) {
    reject("source SHA, physical page or number of tables changed");
  }
  return targets.map(([at, selectors, expectedRows, expectedColumns, editableCells], ordinal) => {
    const table = source.tables[ordinal];
    if (!includes(clip, table?.bbox, 0.8) || table.rows?.length !== expectedRows || table.cols !== expectedColumns) {
      reject("native table shape or source bounds changed");
    }
    const old = flow.question[at];
    let previousTable;
    let placeholder;
    for (const [index, kind] of selectors) {
      const item = flow.question[index];
      const owner = item?.leafId || item?.canonicalOwnerId || questionId;
      if (!item || owner !== scopeId || item.scope === "sharedContext") reject("cannot bind prior assessment item");
      if (kind === "placeholder") {
        if (item.type !== "response" || item.responseType !== "structured_response_area" || item.bbox ||
            item.areaId !== scopeId + "::table-response-1" ||
            ![page - 1, page].includes(item.page) || !scope.physicalPages.includes(item.page)) {
          reject("cannot bind previously inferred response");
        }
        placeholder = item;
        continue;
      }
      if (item.type !== kind || item.page !== page || !includes(table.bbox, boxArray(item.bbox), 2.5)) {
        reject("cannot bind prior source within native grid");
      }
      if (kind === "table") {
        previousTable = structures.find(node => node.nodeId === item.nodeId);
        if (previousTable?.nodeType !== "TABLE" || previousTable.rows.some(row => row.cells.some(cell => cell.editable))) {
          reject("existing draft keys require preservation or source table is missing");
        }
      }
    }
    const oldCells = new Map(previousTable?.rows.flatMap(row => row.cells.map(cell =>
      [cell.rowIndex * expectedColumns + cell.columnIndex, cell])) || []);
    const headerRows = role === "register" ? 0 : role === "memory-trace" ? 2 : 1;
    const rows = table.rows.map((physicalRow, rowIndex) => ({
      rowIndex, isHeader: rowIndex < headerRows,
      cells: physicalRow.map(({ columnIndex, bbox, text, runs, rowSpan, colSpan }) => {
        const former = oldCells.get(rowIndex * expectedColumns + columnIndex);
        if (previousTable && (!former || normalize(former.text) !== normalize(text) ||
            (former.rowSpan || 1) !== rowSpan || (former.colSpan || 1) !== colSpan ||
            !includes(bbox, boxArray(former.bbox), 1))) {
          reject("native cell text, span or position does not match the original table");
        }
        const isHeader = rowIndex < headerRows;
        return { ...former, rowIndex, columnIndex, rowSpan, colSpan, bbox: toBox(bbox),
          text: former?.text ?? text, ...(!former && runs && { runs }),
          editable: !isHeader && !normalize(text), isHeader,
          ...(isHeader && !former && { textAlign: "center" }),
          ...(table.thickSeparators.includes(columnIndex) && { sourceGroupEnd: true }),
        };
      }),
    }));
    if (previousTable && oldCells.size !== rows.reduce((n, row) => n + row.cells.length, 0)) {
      reject("original table cells changed");
    }
    const nodeId = `${scopeId}::batch1-table:${page}:${at}`;
    const responseAreaId = placeholder?.areaId || nodeId;
    const node = {
      nodeId, nodeType: "TABLE", projectionRole: "BATCH1_NATIVE_ANSWER_GRID",
      semanticKind: /trace/.test(role) ? "TRACE_TABLE" : "NATIVE_ANSWER_TABLE",
      sourceOwning: false, sourcePdfSha256: qp.fileHash, sourcePageNumbers: [page],
      sourceBbox: toBox(table.bbox), ownerQuestionId: scopeId, responseAreaId,
      displayGrid: true, displayColumnWidths: table.widths, rowCount: expectedRows, columnCount: expectedColumns, rows,
      restoration: { headerRows, editableCells, nativeDrawingIndexes: table.drawings },
    };
    if (!validateBatch1TableNode(node)) reject("editable cells do not match the printed table");
    const item = { type: "table", nodeId, bbox: node.sourceBbox, page, scope: scopeId === questionId ? "question" : "leaf",
      canonicalOwnerId: scopeId, ...(scopeId !== questionId && { leafId: scopeId }),
      ...(old.parallelGroupId && { parallelGroupId: old.parallelGroupId }),
    };
    const remove = selectors.map(([index]) => index);
    return { kind: "table", scopeId, page, at, remove, items: [item], structures: [node],
      removeBindings: remove.map(index => ({ index, sha256: digest(flow.question[index]) })),
    };
  });
}

module.exports = { batch1TableQuestions, compileBatch1TablePatches, validateBatch1TableNode };

"use strict";

const boxArray = box => [box?.xMin, box?.yMin, box?.xMax, box?.yMax];
const validBox = a => Array.isArray(a) && a.length === 4 && a.every(Number.isFinite) && a[2] > a[0] && a[3] > a[1];
const includes = (a, b, tolerance = 0) => validBox(a) && validBox(b) &&
  a[0] <= b[0] + tolerance && a[1] <= b[1] + tolerance && a[2] >= b[2] - tolerance && a[3] >= b[3] - tolerance;
const normalize = (text = "") => String(text).replace(/\s+/g, " ").trim();

function validateBatch1TableNode(node) {
  const proof = node?.restoration;
  if (node?.nodeType !== "TABLE" || node.projectionRole !== "BATCH1_NATIVE_ANSWER_GRID" ||
      !Number.isInteger(node.rowCount) || node.rowCount < 1 || node.rowCount > 128 ||
      !Number.isInteger(node.columnCount) || node.columnCount < 1 || node.columnCount > 64 ||
      !proof || !Number.isInteger(proof.headerRows) || proof.headerRows < 0 || proof.headerRows >= node.rowCount ||
      !proof.nativeDrawingIndexes?.length || proof.nativeDrawingIndexes.some(i => !Number.isInteger(i) || i < 0) ||
      new Set(proof.nativeDrawingIndexes).size !== proof.nativeDrawingIndexes.length ||
      !Array.isArray(node.rows) || node.rows.length !== node.rowCount ||
      !Array.isArray(node.displayColumnWidths) || node.displayColumnWidths.length !== node.columnCount ||
      node.displayColumnWidths.some(width => !Number.isFinite(width) || width <= 0)) return false;
  const tableBounds = boxArray(node.sourceBbox);
  if (!validBox(tableBounds)) return false;
  const columnRails = [tableBounds[0]];
  for (const width of node.displayColumnWidths) columnRails.push(columnRails.at(-1) + width);
  if (Math.abs(columnRails.at(-1) - tableBounds[2]) > 0.8) return false;
  const occupied = new Set();
  let editable = 0;
  for (const [rowIndex, row] of node.rows.entries()) {
    if (row.rowIndex !== rowIndex || row.isHeader !== (rowIndex < proof.headerRows) || !Array.isArray(row.cells)) return false;
    for (const cell of row.cells) {
      const { columnIndex, rowSpan, colSpan } = cell;
      const bounds = boxArray(cell.bbox);
      if (cell.rowIndex !== rowIndex || !Number.isInteger(columnIndex) || columnIndex < 0 ||
          !Number.isInteger(rowSpan) || rowSpan < 1 || rowIndex + rowSpan > node.rowCount ||
          !Number.isInteger(colSpan) || colSpan < 1 || columnIndex + colSpan > node.columnCount ||
          typeof cell.text !== "string" || !includes(tableBounds, bounds, 0.8) ||
          Math.abs(bounds[0] - columnRails[columnIndex]) > 0.8 ||
          Math.abs(bounds[2] - columnRails[columnIndex + colSpan]) > 0.8 ||
          cell.editable !== (!row.isHeader && !normalize(cell.text)) ||
          (cell.editable && cell.sourceSpanIds?.length)) return false;
      editable += Number(cell.editable);
      for (let y = rowIndex; y < rowIndex + rowSpan; y++) for (let x = columnIndex; x < columnIndex + colSpan; x++) {
        const key = y * node.columnCount + x;
        if (occupied.has(key)) return false;
        occupied.add(key);
      }
    }
  }
  return occupied.size === node.rowCount * node.columnCount && editable === proof.editableCells;
}

module.exports = { validateBatch1TableNode };

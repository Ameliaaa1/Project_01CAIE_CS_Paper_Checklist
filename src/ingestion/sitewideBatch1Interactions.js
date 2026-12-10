"use strict";

const proofs = require("./sitewideBatch1InteractionSources.json");

const ownedBy = (item, root) => item.leafId || item.canonicalOwnerId || root;
const normalized = value => String(value || "").trim().replace(/\s+/g, " ");

function union(boxes) {
  return {
    xMin: Math.min(...boxes.map(box => box.xMin)),
    xMax: Math.max(...boxes.map(box => box.xMax)),
    yMin: Math.min(...boxes.map(box => box.yMin)),
    yMax: Math.max(...boxes.map(box => box.yMax)),
  };
}

function tableRows(node) {
  if (node?.nodeType !== "TABLE" || !node.rows?.length) return [];
  return node.rows.map(row => row.cells.map(cell => normalized(cell.text)));
}

function findOne(indexed, test, problem) {
  const rows = indexed.filter(([item]) => test(item));
  if (rows.length !== 1) throw new Error(problem);
  return rows[0];
}

function compileInteractionPatches(record, prior) {
  const id = record.identity.questionId;
  const scopes = record.content.subQuestionStructure;
  const targets = proofs.filter(proof => proof.questionId === id);
  if (!targets.length) return [];
  const flow = prior.renderedFlow.question;
  const nodes = new Map(prior.structures.map(node => [node.nodeId, node]));
  return targets.map(proof => {
    const { scopeId, page, kind } = proof;
    const assert = (test, description) => {
      if (!test) throw new Error("Batch 1 " + scopeId + ": " + description);
    };
    const scope = scopes.find(value => value.questionId === scopeId);
    assert(record.sourceReferences.questionPaper.fileHash === proof.sha256 && scope?.physicalPages.includes(page),
      "original question PDF or scope changed");
    const source = flow.map((item, index) => [item, index]).filter(([item]) =>
      item.page === page && ownedBy(item, id) === scopeId);
    const patch = (at, remove, item) => ({ kind, scopeId, page, at, remove, items: [item], structures: [] });
    if (kind === "single-choice") {
      const [item, index] = findOne(source, item => item.type === "choiceGroup", "Expected exactly one reviewed choice group");
      assert(item.selectionLimit === null && item.options?.length >= 2, "single choice baseline changed");
      return patch(index, [index], { ...item, selectionLimit: 1 });
    }
    const tableAt = source.filter(([item]) => item.type === "table");
    if (kind === "parity-grid") {
      const [table, at] = findOne(tableAt, () => true, "Expected one parity grid");
      const grid = tableRows(nodes.get(table.nodeId)).map(row => row.join(""));
      assert(grid.length === 5 && grid.every(bits => /^[01]{8}$/.test(bits)), "parity grid is not five printed bytes");
      const labels = ["parity", "bit", "parity byte"].map(label =>
        findOne(source, item => item.type === "text" && normalized(item.text) === label, "Missing printed parity label"));
      const [answer, answerIndex] = findOne(source, item => item.type === "response" && item.responseType === "choice_area",
        "Missing printed circle response");
      assert(source.some(([item]) => /^Circle the bit that has been altered/i.test(normalized(item.text))), "choice cue changed");
      return patch(at, [...labels.map(([, index]) => index), at, answerIndex].sort((a, b) => a - b), {
        type: "bitGrid", scope: "leaf", leafId: scopeId, page, bbox: table.bbox, areaId: answer.areaId,
        sourceGridNodeId: table.nodeId, rows: grid, selectableRows: 4, columnLabel: "parity bit", rowLabel: "parity byte",
      });
    }
    assert(kind === "truth-table-match" && tableAt.length === 3, "truth-table pairing source changed");
    const [head, at] = findOne(source, item => item.type === "text" && normalized(item.text) === "Truth table Logic expression",
      "Missing paired headings");
    const [response, responseIndex] = findOne(source, item => item.type === "response" &&
      item.responseType === "structured_response_area", "Missing paired answer placement");
    const right = source.filter(([item, index]) => index > at && item.type === "text");
    assert(right.length === 5 && right.every(([item]) => item.bbox.xMin > tableAt[0][0].bbox.xMax) &&
      source.some(([item]) => /^Draw one line to match each truth table with its logic expression/.test(normalized(item.text))),
    "printed pairing roles changed");
    const left = tableAt.map(([item], index) => {
      const rows = tableRows(nodes.get(item.nodeId));
      assert(rows.length === 9 && rows[0].join(",") === "A,B,C,X" &&
        rows.slice(1).every(row => row.length === 4 && row.every(value => /^[01]$/.test(value))), "invalid printed truth table");
      return { id: "truth-table-" + (index + 1), text: "Truth table " + (index + 1), grid: rows,
        bbox: item.bbox, sourceNodeId: item.nodeId };
    });
    const expressions = right.map(([item], index) => ({ id: "expression-" + (index + 1), text: normalized(item.text),
      bbox: item.bbox, sourceSpanIds: item.sourceSpanIds || [] }));
    return patch(at, [at, responseIndex, ...tableAt.map(([, index]) => index), ...right.map(([, index]) => index)].sort((a, b) => a - b), {
      type: "matchingResponse", scope: "parent", page, areaId: response.areaId, limit: 1, limitSide: "left",
      bbox: union([head.bbox, ...left.map(option => option.bbox), ...expressions.map(option => option.bbox)]),
      sides: [{ heading: "Truth table", options: left }, { heading: "Logic expression", options: expressions }],
    });
  });
}

module.exports = { compileInteractionPatches };

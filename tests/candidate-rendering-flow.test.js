"use strict";

const assert = require("node:assert/strict");
const { buildCandidateRenderingFlow } = require("../src/ingestion/candidateRenderingFlow");
const { renderCandidate } = require("../scripts/build-human-gate1-r2");

const box = (xMin, yMin, xMax, yMax) => ({ xMin, yMin, xMax, yMax });
const trace = (page, line, token, text, bbox, styles = {}) => ({
  page, blockIndex: line, lineIndex: 0, spanIndex: 0, tokenIndex: token, text, bbox, ...styles,
});
const id = item => [item.page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":");
const text = (text, ...sourceTrace) => ({
  type: "paragraph", text, page: sourceTrace[0].page, bbox: sourceTrace[0].bbox, sourceTrace,
});
const marker = (name, page, bounds) => ({ text: name, pageNumber: page, bbox: bounds, sourceSpanIds: [`marker-${name}`] });
const area = (id, pageNumber, bbox, overrides = {}) => ({
  id, pageNumber, bbox, type: "answer_line", source: {}, ...overrides,
});

const common = trace(2, 1, 0, "Shared introduction", box(50, 10, 100, 19), { bold: true });
const nested = trace(2, 2, 0, "Nested introduction", box(50, 31, 105, 40));
const intro = trace(1, 1, 0, "Pre-release notes", box(40, 30, 160, 40));
const gridText = trace(1, 2, 0, "Data table", box(62, 70, 132, 80));
const table = trace(2, 3, 0, "Columns", box(65, 66, 115, 76));
const prompt = trace(2, 4, 0, "Show your working", box(55, 94, 125, 106), { italic: true });
const preInput = trace(2, 5, 0, "Answer", box(55, 135, 95, 147), { bold: true });
const postInput = trace(2, 5, 1, "mebibytes", box(250, 135, 292, 147));
const promptTwo = trace(2, 6, 0, "Give a second reason", box(55, 164, 151, 176));
const reason = trace(2, 7, 0, "Reason", box(55, 179, 72, 192));
const semicolon = trace(2, 7, 1, ";", box(312, 179, 321, 192));
const printed = (nodeId, page, bbox, sourceSpanIds) => ({
  nodeId, projectionRole: "SOURCE_GRID", ownerQuestionId: "question", sourcePageNumbers: [page],
  sourceBbox: bbox, sourceSpanIds, rows: [{ rowIndex: 0, cells: [{ rowSpan: 1, colSpan: 1, text: nodeId }] }],
});

const entry = {
  questionId: "question",
  parent: { layoutBlocks: [text("Shared introduction", common)] },
  preReleaseContext: {
    sourcePages: [1], sourceSpanIds: [id(intro), id(gridText)],
    layoutBlocks: [text("Pre-release notes", intro), text("Data table", gridText)],
  },
  children: [{
    id: "leaf-i", normalizedLabel: "(a)(i)", marks: 2,
    layoutBlocks: [text("Columns", table), text("Show your working", prompt), text("Answer mebibytes", preInput, postInput),
      text("Give a second reason", promptTwo), text("Reason ;", reason, semicolon)],
    responseAreas: [
      area("work", 2, box(57, 114, 293, 125)),
      area("result", 2, box(96, 135, 247, 147)),
      area("reason", 2, box(82, 179, 309, 192), {
        leadingLabel: "Reason", source: { leadingLabel: { sourceSpanIds: [id(reason)] } },
      }),
      area("draft", 2, box(55, 202, 299, 215), { purpose: "working_space" }),
    ],
  }, { id: "leaf-ii", normalizedLabel: "(a)(ii)", marks: 1, layoutBlocks: [], responseAreas: [] }],
  structures: [
    printed("pre-grid", 1, box(60, 68, 160, 82), [id(gridText)]),
    printed("local-grid", 2, box(64, 64, 157, 78), [id(table)]),
  ],
  markScheme: { entries: [] },
};
const question = {
  marker: { pageNumber: 2 },
  leafQuestions: [
    { id: "leaf-i", hierarchyLabels: {
      part: marker("(a)", 2, box(33, 26, 47, 37)),
      subpart: marker("(i)", 2, box(39, 45, 55, 55)),
    }, contextLayoutBlocks: [text("Shared introduction", common), text("Nested introduction", nested)] },
    { id: "leaf-ii", hierarchyLabels: {
      part: marker("(a)", 2, box(33, 26, 47, 37)),
      subpart: marker("(ii)", 2, box(39, 225, 55, 237)),
    }, contextLayoutBlocks: [text("Shared introduction", common), text("Nested introduction", nested)] },
  ],
};

entry.renderedFlow = buildCandidateRenderingFlow(entry, question);
assert.deepEqual(entry.renderedFlow.preRelease.map(item => item.type), ["text", "table"]);
const flow = entry.renderedFlow.question;
assert.deepEqual(flow.map(item => item.type), ["text", "groupHeading", "text", "heading", "table",
  "text", "response", "inlineResponse", "text", "inlineResponse", "response", "heading"]);
assert.deepEqual(flow[7].parts.map(item => item.text || item.areaId), ["Answer", "result", "mebibytes"]);
assert.deepEqual(flow[9].parts.map(item => item.text || item.areaId), ["reason", ";"]);
assert.equal(flow[10].purpose, "working_space");
assert.equal(flow[4].scope, "leaf");
assert.equal(flow[4].leafId, "leaf-i");
assert.equal(entry.renderedFlow.preRelease[1].scope, "preRelease");

const html = renderCandidate(entry);
const order = [
  "Pre-release notes", 'id="pre-grid"', "Shared introduction", "(a)</h4>", "Nested introduction", "(i)", 'id="local-grid"',
  "Show your working", 'aria-label="work"', "<strong>Answer</strong>", 'aria-label="result"', "mebibytes",
  "Give a second reason", 'aria-label="Reason"', "<span>;</span>", "草稿区 · 不计分",
];
let last = -1;
for (const anchor of order) {
  const index = html.indexOf(anchor, last + 1);
  assert(index > last, anchor);
  last = index;
}
assert.equal(html.match(/Nested introduction/g).length, 1);
const numbered = renderCandidate({ ...entry, renderedFlow: { preRelease: [], question: [{
  type: "code",
  lines: [{ text: "01 IF Ready", indentLevel: 0, printedLineNumber: 1 },
    { text: "O2 OUTPUT Flag", indentLevel: 2, printedLineNumber: 2 }],
}] } });
assert.match(numbered, /class="code-row-no">O2<\/span>/);
assert.match(numbered, /--indent:2">OUTPUT Flag/);
console.log("PASS Candidate PDF reading-order, scope, inline answers and draft responses");

const codeRows = [
  ["INPUT Ready", "INPUT", 70, 10],
  ["IF Ready THEN", "IF", 70, 23],
  ["Count ← 1", "Count", 83, 36],
  ["ENDIF", "ENDIF", 70, 49],
  ["OUTPUT Result", "OUTPUT", 70, 75],
  ["OUTPUT Code", "OUTPUT", 70, 88],
].map(([text, first, x, y], index) => {
  const firstTrace = trace(3, index + 1, 0, first, box(x, y, x + first.length * 6.5, y + 11));
  return { text, indentLevel: 0, bbox: box(x, y, x + text.length * 6.5, y + 11), sourceTrace: [firstTrace] };
});
const fromRows = lines => ({
  type: "code", page: 3, bbox: lines[0].bbox, text: lines.map(line => line.text).join("\n"),
  lines, sourceTrace: lines.flatMap(line => line.sourceTrace),
});

const splitEntry = { ...entry, preReleaseContext: null, children: [], structures: [],
  parent: { layoutBlocks: codeRows.map(row => fromRows([row])) } };
const originalQuestion = { marker: { pageNumber: 3 }, parentContext: { layoutBlocks: [
  fromRows(codeRows.slice(0, 5)), fromRows(codeRows.slice(5)),
] } };
const codeFlow = buildCandidateRenderingFlow(splitEntry, originalQuestion).question;
assert.deepEqual(codeFlow.map(block => block.lines.length), [4, 1, 1], "one source block, then a physical line gap and a separate source block");
assert.deepEqual(codeFlow[0].lines.map(line => line.indentLevel), [0, 0, 1, 0]);
assert.match(codeFlow[0].text, /\n  Count ← 1\n/);
assert.equal(codeFlow[0].anchorId, "question::CODE_FLOW::3:1:0:0:0");
assert.equal(new Set(codeFlow.map(block => block.anchorId)).size, 3);

const reconstructed = fromRows([{ ...codeRows[2], drawingOperator: { drawingId: "3:drawing:4" } }]);
const arrowEntry = { ...splitEntry, parent: { layoutBlocks: [
  fromRows(codeRows.slice(0, 2)), reconstructed, fromRows([codeRows[3]]),
] } };
const arrowQuestion = { ...originalQuestion, parentContext: { layoutBlocks: [
  fromRows(codeRows.slice(0, 2)), fromRows([codeRows[3]]),
] } };
const arrowFlow = buildCandidateRenderingFlow(arrowEntry, arrowQuestion).question;
assert.deepEqual(arrowFlow.map(block => block.lines.length), [4], "verified drawing reconstruction rejoins rows at measured pitch");
assert.deepEqual(arrowFlow[0].lines.map(line => line.indentLevel), [0, 0, 1, 0]);

const [leftRow, commentRow, rightRow, ellipsis, lastRow] = [
  ["REPEAT", 70, 10], ["// wait", 83, 23], ["UNTIL Ready", 70, 36], ["...", 70, 49], ["OUTPUT Ready", 70, 62],
].map(([value, x, y], lineIndex) => {
  const bounds = box(x, y, x + value.length * 6.5, y + 11);
  const source = { ...trace(3, 20, 0, value, bounds), lineIndex, sourceGeometryVerified: true, regionType: "content", bboxTopLeft: bounds };
  return { text: value, indentLevel: 0, bbox: bounds, sourceTrace: [source] };
});
const sameNativeEntry = { ...splitEntry, parent: { layoutBlocks: [
  fromRows([leftRow]), text(commentRow.text, ...commentRow.sourceTrace), fromRows([rightRow]), fromRows([ellipsis]), fromRows([lastRow]),
] } };
const nativeGeometry = { pages: [{ pageNumber: 3, items: [leftRow, commentRow, rightRow, ellipsis, lastRow].flatMap(row => row.sourceTrace) }] };
const nativeFlow = buildCandidateRenderingFlow(sameNativeEntry, { marker: { pageNumber: 3 } }, nativeGeometry).question;
assert.deepEqual(nativeFlow.map(block => block.lines.map(line => line.text)), [
  ["REPEAT", "// wait", "UNTIL Ready"], ["..."], ["OUTPUT Ready"],
]);

const nativeTrace = (line, token, value, b) => ({
  ...trace(3, 21, token, value, b), lineIndex: line, sourceGeometryVerified: true, regionType: "content", bboxTopLeft: b,
});
const asRow = (value, sourceTrace) => ({ text: value, indentLevel: 0, bbox: sourceTrace[0].bbox, sourceTrace });
const openCase = asRow("CASE OF Value", [nativeTrace(0, 0, "CASE", box(70, 10, 92, 21))]);
const branch = [nativeTrace(1, 0, "1", box(83, 23, 88, 34)),
  nativeTrace(1, 1, ":", box(89, 23, 91, 34)), nativeTrace(1, 2, "R", box(94, 23, 99, 34)),
  nativeTrace(1, 3, "4", box(113, 23, 119, 34))];
const closeCase = asRow("ENDCASE", [nativeTrace(2, 0, "ENDCASE", box(70, 36, 102, 47))]);
const caseEntry = { ...splitEntry, parent: { layoutBlocks: [
  fromRows([openCase]), text("1: R 4", ...branch), fromRows([closeCase]),
] } };
const arrow = {
  type: "f", drawingId: "3:drawing:2", rect: [101, 24, 111, 30],
  items: [
    [[103, 26.5], [111, 26.5]], [[103, 27.5], [111, 27.5]],
    [[111, 26.5], [111, 27.5]], [[101, 26.5], [101, 27.5]],
    [[101, 24], [104, 24]], [[101, 30], [104, 30]],
  ].map(([start, end]) => ({ kind: "line", start, end })),
};
const caseGeometry = drawings => ({ pages: [{
  pageNumber: 3, drawings, items: [...openCase.sourceTrace, ...branch, ...closeCase.sourceTrace],
}] });
const caseQuestion = { marker: { pageNumber: 3 } };
assert.deepEqual(buildCandidateRenderingFlow(caseEntry, caseQuestion, caseGeometry([])).question.map(block => block.type),
  ["code", "text", "code"]);
const caseFlow = buildCandidateRenderingFlow(caseEntry, caseQuestion, caseGeometry([arrow])).question;
assert.equal(caseFlow.length, 1);
assert.match(caseFlow[0].lines[1].text, /1: R ← 4/);
assert.equal(caseFlow[0].lines[1].sourceDrawingId, arrow.drawingId);

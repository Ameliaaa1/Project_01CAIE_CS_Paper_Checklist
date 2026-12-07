"use strict";

const assert = require("node:assert/strict");
const { buildCandidateRenderingFlow, deriveCandidatePresentationCodeFlow } = require("../src/ingestion/candidateRenderingFlow");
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

const firstNestedLine = trace(3, 30, 0, "A supplied value", box(95, 39.8, 180, 51));
const secondNestedLine = trace(3, 30, 1, "sets the state.", box(95, 54, 165, 65));
const firstPromptLine = trace(3, 32, 0, "Describe how", box(118, 79.8, 195, 91));
const secondPromptLine = trace(3, 32, 1, "the state changes.", box(118, 95, 220, 106));
const merged = (textValue, ...tokens) => ({
  ...text(textValue, ...tokens), bbox: box(tokens[0].bbox.xMin, tokens[0].bbox.yMin, 500, tokens.at(-1).bbox.yMax),
});
const nestedBlock = merged("A supplied value sets the state.", firstNestedLine, secondNestedLine);
const promptBlock = merged("Describe how the state changes.", firstPromptLine, secondPromptLine);
const orderedEntry = { ...splitEntry, parent: { layoutBlocks: [] }, children: [{
  id: "leaf", normalizedLabel: "(a)(i)", layoutBlocks: [promptBlock], responseAreas: [],
}] };
const orderedQuestion = {
  marker: { pageNumber: 3 },
  nestedSharedContexts: [{ memberChildIds: ["leaf"], sourceSpanIds: nestedBlock.sourceTrace.map(id) }],
  leafQuestions: [{
    id: "leaf", contextLayoutBlocks: [nestedBlock],
    hierarchyLabels: { part: marker("(a)", 3, box(72, 40, 86, 51)), subpart: marker("(i)", 3, box(96, 80, 106, 91)) },
  }],
};
const ordered = buildCandidateRenderingFlow(orderedEntry, orderedQuestion).question;
assert.deepEqual(ordered.map(item => [item.type, item.scope]), [
  ["groupHeading", undefined], ["text", "sharedContext"], ["heading", undefined], ["text", "leaf"],
], "source ownership outranks smaller ascender y on a multi-line prompt");

const endingBody = text("First prompt", trace(3, 45, 0, "First prompt", box(95, 105, 225, 117)));
const nextContext = text("For the remaining steps", trace(4, 46, 0, "For the remaining steps", box(72, 56, 228, 66)));
const nextPrompt = text("Continue below", trace(4, 47, 0, "Continue below", box(95, 80, 185, 91)));
const transitionEntry = { ...orderedEntry, children: [
  { id: "completed", normalizedLabel: "(a)", marks: 3, layoutBlocks: [endingBody], responseAreas: [] },
  { id: "next", normalizedLabel: "(b)", marks: 1, layoutBlocks: [nextPrompt], responseAreas: [] },
] };
const transitionQuestion = {
  marker: { pageNumber: 3 }, leafQuestions: [{
    id: "completed", marks: 3, questionLayoutBlocks: [endingBody], responseAreas: [],
    hierarchyLabels: { part: marker("(a)", 3, box(72, 105, 85, 117)) },
  }, {
    id: "next", contextLayoutBlocks: [nextContext], hierarchyLabels: { part: marker("(b)", 4, box(72, 80, 85, 91)) },
  }],
};
const score = {
  text: "[3]", pageNumber: 3, x: 531, y: 691, bboxTopLeft: [531, 120, 547, 131], sourceGeometryVerified: true,
};
const actualTransition = buildCandidateRenderingFlow(transitionEntry, transitionQuestion, {
  pages: [{ pageNumber: 3, width: 595, items: [score] }, { pageNumber: 4, width: 595, items: [] }],
}).question;
assert.deepEqual(actualTransition.slice(2).map(item => item.label || item.text), [
  "(b)", "For the remaining steps", "Continue below",
]);
assert.equal(actualTransition[3].scope, "leaf");
const noScore = buildCandidateRenderingFlow(transitionEntry, transitionQuestion, {
  pages: [{ pageNumber: 3, width: 595, items: [{ ...score, x: 100 }] }],
}).question;
assert.deepEqual(noScore.slice(2).map(item => item.label || item.text), [
  "For the remaining steps", "(b)", "Continue below",
], "a bracketed token outside the allocation rail cannot prove a completed sibling");

const arrayLabel = trace(2, 50, 0, "startPointer", box(130, 97, 211, 117));
const arrayValue = trace(2, 50, 1, "0", box(233, 100, 240, 114));
const arrayIndex = trace(2, 50, 2, "1", box(310, 100, 317, 114));
const arrayData = trace(2, 50, 3, "anItem", box(346, 100, 359, 114));
const nextCode = trace(2, 51, 0, "INPUT Key", box(130, 129, 197, 142));
const framedCode = { ...fromRows([
  { text: "startPointer 0 1 anItem", sourceTrace: [arrayLabel, arrayValue, arrayIndex, arrayData], bbox: box(130, 97, 360, 117) },
  { text: "INPUT Key", sourceTrace: [nextCode], bbox: nextCode.bbox },
]), role: "context", page: 2 };
const frameEntry = { ...splitEntry, parent: { layoutBlocks: [framedCode] }, structures: [
  printed("array", 2, box(300, 91, 430, 161), [id(arrayIndex), id(arrayData)]),
] };
const drawingLine = (drawingId, xMin, yMin, xMax, yMax) => ({
  drawingId, rect: [xMin, yMin, xMax, yMax], items: [{ kind: "line" }],
});
const framedPage = {
  pageNumber: 2, width: 595, drawings: [
    drawingLine("top", 215, 97, 257, 97), drawingLine("left", 215, 97, 215, 117),
    drawingLine("right", 257, 97, 257, 117), drawingLine("bottom", 215, 117, 257, 117),
  ],
  items: [arrayLabel, arrayValue, arrayIndex, arrayData, nextCode].map(item => ({
    ...item, pageNumber: 2, regionType: "content", bboxTopLeft: item.bbox, sourceGeometryVerified: true,
  })),
};
const framed = buildCandidateRenderingFlow(frameEntry, { marker: { pageNumber: 2 } }, { pages: [framedPage] }).question;
const scalar = framed.find(item => item.boxedValue);
assert.deepEqual(scalar?.boxedValue, { label: "startPointer", value: "0" });
assert.deepEqual(scalar?.sourceDrawingIds, ["top", "left", "right", "bottom"]);
assert.deepEqual(framed.filter(item => item.type === "code").map(item => item.text), ["INPUT Key"]);
const openFrame = buildCandidateRenderingFlow(frameEntry, { marker: { pageNumber: 2 } }, {
  pages: [{ ...framedPage, drawings: framedPage.drawings.slice(0, 3) }],
}).question;
assert(!openFrame.some(item => item.boxedValue), "an open frame is not a native scalar");

const margin = trace(2, 60, 0, "Source conditions", box(95, 200, 195, 212));
const aligned = trace(2, 61, 0, "or", box(292, 220, 303, 232));
const inset = trace(2, 62, 0, "Condition A", box(144, 238, 332, 250));
const positionEntry = { ...splitEntry, parent: { layoutBlocks: [
  text(margin.text, margin), text(aligned.text, aligned), text(inset.text, inset),
] } };
const positioned = buildCandidateRenderingFlow(positionEntry, { marker: { pageNumber: 2 } }, { pages: [framedPage] }).question;
assert.equal(positioned[1].textAlign, "center");
assert(positioned[2].indentRatio > .1);

const quotedLabel = { ...branch[0], text: "'T'" };
const quotedLhs = [quotedLabel, ...branch.slice(1, 3)];
const crossSpanRhs = { ...branch[3], lineIndex: 7 };
const quotedEntry = { ...splitEntry, parent: { layoutBlocks: [
  fromRows([openCase, asRow("'T': R", quotedLhs)]),
  fromRows([asRow("4", [crossSpanRhs]), closeCase]),
] } };
const quotedGeometry = drawings => ({ pages: [{
  pageNumber: 3, drawings, items: [...openCase.sourceTrace, ...quotedLhs, crossSpanRhs, ...closeCase.sourceTrace],
}] });
const quoted = buildCandidateRenderingFlow(quotedEntry, caseQuestion, quotedGeometry([arrow])).question;
assert.deepEqual(quoted[0].lines.map(row => row.text), ["CASE OF Value", "'T': R ← 4", "ENDCASE"]);
assert.equal(quoted[0].lines[1].sourceDrawingId, arrow.drawingId);
assert.deepEqual(new Set(quoted[0].sourceSpanIds),
  new Set([...openCase.sourceTrace, ...quotedLhs, crossSpanRhs, ...closeCase.sourceTrace].map(id)));
const noArrow = buildCandidateRenderingFlow(quotedEntry, caseQuestion, quotedGeometry([])).question;
assert(!noArrow.flatMap(block => block.lines || []).some(row => row.text.includes("←")));
const twoArrows = buildCandidateRenderingFlow(quotedEntry, caseQuestion, quotedGeometry([arrow, { ...arrow, drawingId: "duplicate" }])).question;
assert(!twoArrows.flatMap(block => block.lines || []).some(row => row.text.includes("←")), "requires a unique PDF drawing");

function sourceCodeFixture(definitions) {
  const rows = definitions.map(([value, nativeBlock, y, x = 70], lineIndex) => {
    const b = box(x, y, x + value.length * 6.5, y + 11);
    const token = {
      ...trace(3, nativeBlock, 0, value, b), lineIndex, pageNumber: 3, bboxTopLeft: b,
      sourceGeometryVerified: true, regionType: "content", font: "TestMono", size: 11, monospace: true,
    };
    return { text: value, indentLevel: 0, bbox: b, sourceTrace: [token] };
  });
  const blocks = rows.map(row => fromRows([row]));
  return { rows, blocks, items: rows.flatMap(row => row.sourceTrace) };
}

function sourceCodeRun(blocks, items, responseAreas = []) {
  return buildCandidateRenderingFlow({ ...splitEntry, parent: { layoutBlocks: blocks, sourcePages: [3] }, responseAreas },
    { marker: { pageNumber: 3 } }, { pages: [{ pageNumber: 3, items }] }).question;
}

const plainNative = sourceCodeFixture([["INPUT A", 51, 10], ["INPUT B", 51, 23], ["OUTPUT A", 52, 36], ["OUTPUT B", 52, 49]]);
const plainBlocks = [fromRows(plainNative.rows.slice(0, 2)), fromRows(plainNative.rows.slice(2))];
const adjacentNative = sourceCodeRun(plainBlocks, plainNative.items);
assert.equal(adjacentNative.length, 1, "verified equal-pitch monospace neighbors cross a native block boundary");
assert.deepEqual(adjacentNative[0].sourceSpanIds, plainNative.items.map(id));
assert.equal(sourceCodeRun(plainBlocks, plainNative.items.map(item => item.blockIndex === 52 ? { ...item, size: 12 } : item)).length, 2,
  "a changed font size keeps adjacent native code separate");
assert.equal(sourceCodeRun(plainBlocks, plainNative.items.map(item => item.lineIndex === 2 ? { ...item, sourceGeometryVerified: false } : item)).length, 2,
  "the seam needs verified native geometry on both sides");
assert.deepEqual(sourceCodeRun(plainBlocks, plainNative.items, [area("between", 3, box(70, 33, 120, 34))])
  .map(item => item.type), ["code", "response", "code"], "responses terminate code runs");

const routine = sourceCodeFixture([
  ["PROCEDURE Compute()", 61, 10], ["DECLARE X: INTEGER", 61, 23, 83], ["INPUT X", 61, 36, 83],
  ["OUTPUT X", 62, 62, 83], ["ENDPROCEDURE", 63, 88],
  ["PROCEDURE Other()", 64, 101], ["ENDPROCEDURE", 64, 114],
]);
const routineBlocks = [fromRows(routine.rows.slice(0, 3)), ...routine.blocks.slice(3, 5), fromRows(routine.rows.slice(5))];
assert.deepEqual(sourceCodeRun(routineBlocks, routine.items).map(item => item.lines.length), [5, 2],
  "repeated double pitch separates printed paragraphs inside the same routine without absorbing the next routine");
const explicitGap = sourceCodeFixture([
  ["PROCEDURE Compute()", 61, 10], ["DECLARE X: INTEGER", 61, 23, 83], ["INPUT X", 61, 36, 83],
  ["OUTPUT X", 62, 75, 83], ["ENDPROCEDURE", 63, 101],
]);
assert.deepEqual(sourceCodeRun([fromRows(explicitGap.rows.slice(0, 3)), ...explicitGap.blocks.slice(3)], explicitGap.items)
  .map(item => item.lines.length), [3, 1, 1], "a gap wider than the measured paragraph pitch stays visible");
const ellipsisNative = sourceCodeFixture([["INPUT A", 51, 10], ["INPUT B", 51, 23], ["...", 52, 36], ["OUTPUT B", 53, 49]]);
assert.deepEqual(sourceCodeRun([fromRows(ellipsisNative.rows.slice(0, 2)), ...ellipsisNative.blocks.slice(2)], ellipsisNative.items)
  .map(item => item.lines.length), [2, 1, 1], "ellipsis remains a code run separator across native blocks");

const emptyLabel = trace(2, 53, 0, "emptyList", box(145, 125, 209, 145));
const emptyValue = trace(2, 53, 1, "5", box(233, 128, 240, 142));
const emptyFrame = {
  ...text("emptyList 5", emptyLabel, emptyValue), bbox: box(145, 125, 240, 145), role: "context",
};
const sidePage = {
  ...framedPage,
  items: [...framedPage.items, ...[emptyLabel, emptyValue].map(item => ({
    ...item, pageNumber: 2, regionType: "content", bboxTopLeft: item.bbox, sourceGeometryVerified: true,
  }))],
  drawings: [...framedPage.drawings,
    drawingLine("empty-top", 215, 125, 257, 125), drawingLine("empty-left", 215, 125, 215, 145),
    drawingLine("empty-right", 257, 125, 257, 145), drawingLine("empty-bottom", 215, 145, 257, 145)],
};
const sideEntry = { ...frameEntry,
  parent: { layoutBlocks: [{ ...framedCode, lines: framedCode.lines.slice(0, 1), sourceTrace: framedCode.lines[0].sourceTrace }, emptyFrame] },
  structures: [printed("array", 2, box(300, 99, 430, 161), [id(arrayIndex), id(arrayData)])],
};
function sideFlow(subject = sideEntry, page = sidePage) {
  return buildCandidateRenderingFlow(subject, { marker: { pageNumber: 2 } }, { pages: [page] }).question;
}
const pairedScalars = sideFlow();
assert.deepEqual(pairedScalars.map(item => item.type), ["scalarGroup", "table"]);
assert.equal(pairedScalars[0].tableNodeId, "array");
assert.deepEqual(pairedScalars[0].parts.map(part => part.boxedValue), [
  { label: "startPointer", value: "0" }, { label: "emptyList", value: "5" },
]);
assert.deepEqual(pairedScalars[0].parts.map(part => part.sourceSpanIds), [[id(arrayLabel), id(arrayValue)], [id(emptyLabel), id(emptyValue)]]);
assert.equal(new Set(pairedScalars[0].parts.flatMap(part => part.sourceDrawingIds)).size, 8);
const interveningProse = trace(2, 52, 0, "Printed explanation", box(110, 119, 211, 123));
assert(!sideFlow({ ...sideEntry, parent: {
  layoutBlocks: [...sideEntry.parent.layoutBlocks, text(interveningProse.text, interveningProse)],
} }).some(item => item.type === "scalarGroup"), "an intervening prose component prevents moving boxes");
assert(!sideFlow(sideEntry, { ...sidePage, drawings: sidePage.drawings.slice(0, 7) })
  .some(item => item.type === "scalarGroup"), "the second box needs independent closed native drawing evidence");
assert(!sideFlow({ ...sideEntry, structures: sideEntry.structures.map(table => ({
  ...table, ownerQuestionId: "another-owner",
})) }).some(item => item.type === "scalarGroup"), "the boxes and native table must have the same canonical owner");

const binding = { leafId: "question-A", page: 3, scope: "leaf" };
const inlineRoutine = sourceCodeFixture([
  ["FUNCTION Compute()", 60, 10],
  ["IF X =", 61, 23, 83], ["THEN", 61, 23, 160],
  ["RETURN", 62, 36, 96],
  ["ENDIF", 63, 62, 83],
  ["ENDFUNCTION", 64, 88],
  ["Write the function.", 65, 101, 95],
]);
const inlineText = index => ({
  ...binding, type: "text", text: inlineRoutine.rows[index].text, bbox: inlineRoutine.rows[index].bbox,
  sourceSpanIds: inlineRoutine.rows[index].sourceTrace.map(id),
});
const inlineBlank = (label, bbox) => ({
  ...binding, type: "response", areaId: `${binding.leafId}::${label}`, responseType: "answer_line", bbox,
});
const firstBlank = inlineBlank("first-slot", box(128, 23, 155, 34));
const secondBlank = inlineBlank("second-slot", box(140, 36, 185, 47));
const baselineFlow = { version: 1, preRelease: [], question: [
  inlineText(0),
  { ...binding, type: "inlineResponse", bbox: box(83, 23, 186, 34), parts: [inlineText(1), firstBlank, inlineText(2)] },
  { ...binding, type: "inlineResponse", bbox: box(96, 36, 185, 47), parts: [inlineText(3), secondBlank] },
  inlineText(4),
  { ...binding, type: "code", bbox: inlineRoutine.rows[5].bbox, text: inlineRoutine.rows[5].text,
    lines: [inlineRoutine.rows[5]], sourceSpanIds: inlineRoutine.rows[5].sourceTrace.map(id) },
  { ...inlineText(6), indentRatio: .05 },
] };
const baselineBytes = JSON.stringify(baselineFlow);
const fixturePages = items => ({ pages: [{ pageNumber: 3, items }] });
const inlineGeometry = fixturePages(inlineRoutine.items.map(item => item.blockIndex === 65 ? { ...item, monospace: false } : item));
const joined = deriveCandidatePresentationCodeFlow(baselineFlow, inlineGeometry, "question");
assert.equal(JSON.stringify(baselineFlow), baselineBytes, "building a separate display flow never changes canonical data");
assert.deepEqual(joined.renderedFlow.question.map(item => item.type), ["code", "text"]);
const [restoredCode, restoredProse] = joined.renderedFlow.question;
assert.deepEqual(restoredCode.lines.map(line => line.indentColumns), [0, 2, 4, 2, 0]);
assert.deepEqual(restoredCode.lines[1].parts, baselineFlow.question[1].parts, "reuses both printed text fragments and exact original input ownership");
assert.deepEqual(restoredCode.sourceSpanIds, inlineRoutine.items.slice(0, 6).map(id));
assert.deepEqual(joined.changes[0].responseAreaIds, [firstBlank.areaId, secondBlank.areaId]);
assert.deepEqual(joined.changes[0].proseIndices, [5]);
assert.equal(restoredProse.indentRatio, undefined);
assert.equal(restoredProse.text, baselineFlow.question[5].text);

const unproved = fixturePages(inlineRoutine.items.map(item => item.blockIndex === 61 ? { ...item, sourceGeometryVerified: false } : item));
assert.equal(deriveCandidatePresentationCodeFlow(baselineFlow, unproved, "question").renderedFlow, baselineFlow,
  "an unverified printed row prevents reinterpreting a split routine");
const wrongOwner = structuredClone(baselineFlow);
wrongOwner.question[2].parts[1].leafId = "question-B";
assert.equal(deriveCandidatePresentationCodeFlow(wrongOwner, inlineGeometry, "question").renderedFlow, wrongOwner,
  "a neighboring leaf cannot contribute a response area");
const wideGap = structuredClone(baselineFlow);
wideGap.question[4].bbox = box(70, 110, 148, 121);
assert.equal(deriveCandidatePresentationCodeFlow(wideGap, inlineGeometry, "question").renderedFlow, wideGap,
  "a displaced closing line cannot be attached without matching PDF evidence");

const twoPitches = sourceCodeFixture([
  ["FUNCTION Compute(Count: INTEGER)", 60, 10],
  ["RETURNS INTEGER", 60, 20, 83],
  ["IF X =", 61, 47, 83], ["THEN", 61, 47, 160],
  ["RETURN", 62, 74, 96],
  ["ENDIF", 63, 101, 83],
  ["ENDFUNCTION", 64, 128],
]);
const genuineText = (fixture, index) => ({
  ...binding, type: "text", text: fixture.rows[index].text, bbox: fixture.rows[index].bbox,
  sourceSpanIds: fixture.rows[index].sourceTrace.map(id),
});
const twoPitchesBlank = inlineBlank("first-slot", box(128, 47, 155, 58));
const twoPitchesFlow = { version: 1, preRelease: [], question: [
  genuineText(twoPitches, 0), genuineText(twoPitches, 1),
  { ...binding, type: "inlineResponse", bbox: box(83, 47, 186, 58),
    parts: [genuineText(twoPitches, 2), twoPitchesBlank, genuineText(twoPitches, 3)] },
  ...[4, 5, 6].map(index => genuineText(twoPitches, index)),
] };
const twoPitchesResult = deriveCandidatePresentationCodeFlow(twoPitchesFlow, fixturePages(twoPitches.items), "question");
assert.equal(twoPitchesResult.changes[0].rowCount, 6, "the verified continuation can use a separate pitch from the body");
assert.deepEqual(twoPitchesResult.changes[0].responseAreaIds, [twoPitchesBlank.areaId]);
const unrelatedContinuation = structuredClone(twoPitchesFlow);
unrelatedContinuation.question[1].text = "DECLARE Y: INTEGER";
const otherContinuation = fixturePages(twoPitches.items.map(item => item.lineIndex === 1
  ? { ...item, text: unrelatedContinuation.question[1].text } : item));
assert.equal(deriveCandidatePresentationCodeFlow(unrelatedContinuation, otherContinuation, "question").renderedFlow, unrelatedContinuation,
  "an unrelated irregular line is not a separate signature pitch");

const recordDeclaration = sourceCodeFixture([
  ["TYPE Student", 50, 10],
  ["DECLARE Name: STRING", 51, 23, 83],
  ["DECLARE Age: INTEGER", 51, 36, 83],
  ["ENDTYPE", 51, 49],
]);
const recordBody = recordDeclaration.rows.slice(1);
const declarationFlow = { version: 1, preRelease: [], question: [
  genuineText(recordDeclaration, 0),
  { ...binding, type: "code", bbox: box(70, 23, 220, 60),
    text: recordBody.map(row => row.text).join("\n"), lines: recordBody,
    sourceSpanIds: recordBody.flatMap(row => row.sourceTrace.map(id)) },
] };
const declarationResult = deriveCandidatePresentationCodeFlow(declarationFlow, fixturePages(recordDeclaration.items), "question");
assert.deepEqual(declarationResult.renderedFlow.question[0].lines.map(line => line.indentColumns), [0, 2, 2, 0]);
assert.equal(declarationResult.renderedFlow.question.length, 1);
assert.deepEqual(declarationResult.changes[0].responseAreaIds, []);
const embeddedRecord = fixturePages(recordDeclaration.items.map(item => ({
  ...item, monospace: item.lineIndex === 0,
})));
assert.equal(deriveCandidatePresentationCodeFlow(declarationFlow, embeddedRecord, "question").renderedFlow.question.length, 1,
  "the canonical record body can prove the pitch of an embedded font from the original geometry");
const inconsistentRecordPitch = fixturePages(recordDeclaration.items.map(item => item.lineIndex === 2
  ? { ...item, monospace: false, bboxTopLeft: { ...item.bbox, xMax: item.bbox.xMax - 30 } } : item));
assert.equal(deriveCandidatePresentationCodeFlow(declarationFlow, inconsistentRecordPitch, "question").renderedFlow, declarationFlow,
  "misaligned glyph width cannot substitute for missing native font evidence");
const interruptedType = structuredClone(declarationFlow);
interruptedType.question[1].lines[2].text = "ENDPROCEDURE";
const otherClosing = fixturePages(recordDeclaration.items.map(item => item.lineIndex === 3 ? { ...item, text: "ENDPROCEDURE" } : item));
assert.equal(deriveCandidatePresentationCodeFlow(interruptedType, otherClosing, "question").renderedFlow, interruptedType,
  "a different closing role cannot be bound to TYPE");

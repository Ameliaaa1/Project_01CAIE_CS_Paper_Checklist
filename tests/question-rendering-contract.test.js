const assert = require("node:assert/strict");
const {
  CONTRACT_NAME,
  CONTRACT_VERSION,
  buildQuestionRenderingContract,
  createMarkSchemeMapping,
  evaluateRenderingContractGate,
  evaluateRenderingQuality,
  isSupportedContractVersion,
  renderingContractSemanticHash,
  validateQuestionRenderingContract
} = require("../src/ingestion");

const paper = {
  id: "0478-2023-ON-13-QP",
  storageKey: "pastpaper/0478_w23_qp_13.pdf",
  fileHash: "qp-hash"
};
const markSchemePaper = {
  id: "0478-2023-ON-13-MS",
  storageKey: "pastpaper/0478_w23_ms_13.pdf",
  fileHash: "ms-hash"
};
const parentText = "Humans use a denary number system and computers use a binary number system.";
const contextBlock = block("paragraph", parentText, 2, "span-parent");
const leaves = [
  leaf("A", "2(a)", ["2", "a"], "Explain what is meant by a binary number system.", 2, 2),
  leaf("B", "2(b)", ["2", "b"], "Convert 00110011 and 01111000 to the requested representation.", 3, 3),
  leaf("C-I", "2(c)(i)", ["2", "c", "i"], "Preserve © as copyright and Number[5] as code.", 2, 3),
  leaf("C-II", "2(c)(ii)", ["2", "c", "ii"], "Evaluate -22 without changing the sign.", 2, 4)
];
const question = {
  id: "0478-2023-ON-13-Q2",
  paperId: paper.id,
  questionNumber: "2",
  pageStart: 2,
  pageEnd: 4,
  marks: 9,
  sourceTrace: [
    trace(2, "span-q2", "2", 1),
    trace(2, "span-parent", parentText, 2),
    trace(2, "span-q2-a", "(a)", 3)
  ]
};
const areas = leaves.map((item, index) => ({
  id: `RA-${index + 1}`,
  questionId: item.id,
  type: "dotted_answer_line",
  pageNumber: item.pageStart,
  bbox: [100, 200 + index * 20, 500, 210 + index * 20],
  source: { leadingLabel: { text: index === 1 ? "14B" : null } }
}));
const markSchemeByLeafId = new Map(leaves.map((item, index) => [
  item.id,
  createMarkSchemeMapping([{
    id: `MS-${index + 1}`,
    questionId: item.questionNumber,
    answerText: [`Answer ${index + 1}`],
    marks: item.marks,
    sourceTrace: trace(6 + index)
  }], item)
]));

const contract = buildQuestionRenderingContract({
  question,
  children: leaves,
  responseAreas: areas,
  markSchemeByLeafId,
  paper,
  markSchemePaper,
  syllabusId: "caie-igcse-0478",
  nextQuestion: { questionText: "A computer has a central processing unit." }
});

assert.equal(contract.contractName, CONTRACT_NAME);
assert.equal(contract.contractVersion, CONTRACT_VERSION);
assert.equal(contract.parent.status, "PRESENT");
assert.equal(contract.parent.text, parentText, "Fixture A: explicit shared context must remain the parent preamble");
assert.notEqual(contract.parent.text, contract.children[0].text, "the first child must never be promoted to parent text");
assert.deepEqual(contract.children.map((child) => child.sourcePages), [[2], [3], [3], [4]], "Fixture B: cross-page ownership must remain explicit");
assert(contract.children.every((child) => child.responseAreas.every((area) => area.includeInQuestionText === false && area.preserveGeometry)), "Fixture C: response rows must remain geometry-only");
assert.match(contract.children[1].text, /00110011.*01111000/, "Fixture D: legitimate binary values must remain unchanged");
assert.match(contract.children[2].text, /©.*Number\[5\]/, "Fixture E: legitimate copyright and array syntax must remain unchanged");
assert.deepEqual(contract.children.map((child) => child.normalizedLabel), ["(a)", "(b)", "(c)(i)", "(c)(ii)"]);
assert(contract.children.every((child) => child.markScheme.status === "PRESENT" && child.markScheme.entries.every((entry) => entry.leafQuestionId === child.id)), "Fixture F: mark schemes must map by stable leaf ID");
assert.deepEqual(contract.children[2].hierarchyPath, ["c", "i"], "Fixture G: nested hierarchy must be explicit");
assert.equal(contract.renderingQuality.checks.nextQuestionLeakageDetected, false, "Fixture H: following-question content must not leak into the final child");
assert.equal(contract.renderingQuality.checks.nextQuestionIsolationValid, true);
assert.equal(contract.renderingQuality.status, "PASS");
assert.equal(contract.renderingContractStatus, "PASS");
assert.equal(contract.canonicalPublishable, true);
assert.equal(evaluateRenderingContractGate(contract).status, "PASS");
assert.equal(validateQuestionRenderingContract(contract).status, "PASS");

const polluted = structuredClone(contract);
polluted.children[0].responseAreas[0].includeInQuestionText = true;
assert.equal(validateQuestionRenderingContract(polluted).status, "FAIL", "response-area pollution must fail schema validation");

const leaking = buildQuestionRenderingContract({
  question,
  children: leaves.map((item, index) => index === leaves.length - 1 ? { ...item, questionText: `${item.questionText} A computer has a central processing unit.` } : item),
  responseAreas: areas,
  markSchemeByLeafId,
  paper,
  markSchemePaper,
  syllabusId: "caie-igcse-0478",
  nextQuestion: { questionText: "3 A computer has a central processing unit." }
});
assert.equal(leaking.renderingQuality.checks.nextQuestionLeakageDetected, true);
assert.equal(leaking.renderingQuality.checks.nextQuestionIsolationValid, false);
assert.equal(leaking.renderingQuality.status, "BLOCKED");
assert.equal(leaking.canonicalPublishable, false);
assert.equal(evaluateRenderingContractGate(leaking).status, "BLOCKED");

const conflict = structuredClone(contract);
conflict.parent.status = "CONFLICT";
conflict.renderingQuality.status = "BLOCKED";
assert.equal(validateQuestionRenderingContract(conflict).status, "PASS", "a declared conflict is a valid fail-closed payload state");

assert.equal(isSupportedContractVersion("1.9.0"), true);
assert.equal(isSupportedContractVersion("2.0.0"), false);
assert.equal(renderingContractSemanticHash([contract]), renderingContractSemanticHash([structuredClone(contract)]));

function leaf(suffix, questionNumber, sectionPath, text, marks, page) {
  return {
    id: `0478-2023-ON-13-Q2-${suffix}`,
    questionNumber,
    sectionPath,
    questionText: text,
    contextLayoutBlocks: [contextBlock],
    questionLayoutBlocks: [block(text.includes("Number[5]") ? "code" : "paragraph", text, page, `span-child-${suffix}`)],
    pageStart: page,
    pageEnd: page,
    marks,
    sourceTrace: [trace(page)]
  };
}

function block(type, text, page, spanId) {
  return { type, text, page, sourceTrace: [trace(page, spanId, text)] };
}

function trace(page, id = "source", text = "source", blockIndex = 1) {
  return { id, page, blockIndex, lineIndex: 0, spanIndex: 0, text };
}

const repeatedSibling = structuredClone(contract);
repeatedSibling.children = repeatedSibling.children.slice(0, 2);
const samplePrefix = "The accumulator currently contains the following binary value.";
repeatedSibling.children.forEach((child, index) => {
  const page = child.sourceTrace.questionPaper.sourcePages[0];
  child.text = samplePrefix + (index ? " State the value after shift right." : " State the value after shift left.");
  child.layoutBlocks = [{
    type: "paragraph",
    text: child.text,
    sourceTrace: child.text.split(" ").map((text, tokenIndex) => ({
      text, page, blockIndex: index + 8, lineIndex: 0, spanIndex: 0, tokenIndex, sourceGeometryVerified: true,
      bbox: { xMin: 90 + tokenIndex * 10, xMax: 98 + tokenIndex * 10, yMin: 20, yMax: 32 }
    }))
  }];
});
assert.equal(evaluateRenderingQuality(repeatedSibling).checks.childBoundariesValid, true,
  "two independently printed sibling preambles must keep distinct owners");

// Flat display order of a real table may differ from the source-backed
// cell order. This check preserves token multiplicity, while the layout
// itself remains the authority for how table cells are rendered.
const reorderedLayout = structuredClone(repeatedSibling);
const tableBlock = reorderedLayout.children[1].layoutBlocks[0];
const originalTokens = tableBlock.sourceTrace;
[originalTokens.at(-3).text, originalTokens.at(-2).text] = [originalTokens.at(-2).text, originalTokens.at(-3).text];
tableBlock.text = originalTokens.map(trace => trace.text).join(" ");
assert.equal(evaluateRenderingQuality(reorderedLayout).checks.childBoundariesValid, true,
  "different table reading orders with the same native token occurrences must not imply sibling leakage");

const copiedBody = structuredClone(repeatedSibling);
copiedBody.children[0].text += " " + copiedBody.children[1].text;
assert.equal(evaluateRenderingQuality(copiedBody).checks.childBoundariesValid, false,
  "a copied successor body is still blocked when native traces do not cover it");

const duplicateTraces = structuredClone(repeatedSibling);
const [priorBlock, nextBlock] = duplicateTraces.children.map(child => child.layoutBlocks[0]);
nextBlock.sourceTrace[0] = { ...priorBlock.sourceTrace[0] };
duplicateTraces.children[1].sourceTrace.questionPaper.sourcePages.push(priorBlock.sourceTrace[0].page);
assert.equal(evaluateRenderingQuality(duplicateTraces).checks.childBoundariesValid, false,
  "even one duplicated native trace must not authorize repeated sibling text");

const unverifiedTrace = structuredClone(repeatedSibling);
delete unverifiedTrace.children[0].layoutBlocks[0].sourceTrace[0].sourceGeometryVerified;
assert.equal(evaluateRenderingQuality(unverifiedTrace).checks.childBoundariesValid, false,
  "layout traces without native verification must preserve the boundary block");

process.stdout.write("Question rendering contract tests passed.\n");

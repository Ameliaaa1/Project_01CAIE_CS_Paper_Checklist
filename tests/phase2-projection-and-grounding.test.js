"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Ajv = require("ajv/dist/2020");
const { projectRetrievalRecord } = require("../src/retrieval/projectRetrievalRecord");
const { buildHybridRetriever } = require("../src/retrieval/hybridRetriever");
const { reviewQuestion } = require("../src/retrieval/groundedQuestionReview");
const { offlineProvider, replayShortExcerpt } = require("../scripts/verify-phase2-grounding");
const schema = require("../contracts/retrieval/retrieval-record-v1.schema.json");

const hash = "a".repeat(64);
const qp = { paperId: "0478-S25-QP-12-QP", storageKey: "qp.pdf", originalPdfUrl: "/qp.pdf", fileHash: hash, sourcePages: [2] };
const ms = { paperId: "0478-S25-QP-12-MS", storageKey: "ms.pdf", url: "/ms.pdf", fileHash: "b".repeat(64), pages: [5] };
const questionId = "0478-S25-QP-12-Q1";
const leafId = questionId + "-A";
const prompt = "Explain binary overflow.";
const table = {
  nodeId: "grid", nodeType: "TABLE", projectionRole: "SOURCE_GRID", sourcePageNumbers: [2],
  sourceBbox: [0, 0, 10, 10], sourcePdfSha256: hash, childNodeIds: ["cell"], rows: [{ cells: [{ text: "Input" }, { text: "Output" }] }],
};
const q = {
  questionId, questionNumber: 1, sourceFormalSemanticIrHash: "c".repeat(64),
  paper: { id: qp.paperId, syllabusId: "caie-igcse-0478", syllabus: "0478", year: 2025, session: "M/J", component: "12" },
  sourceTrace: { questionPaper: qp, markScheme: { ...ms, originalPdfUrl: ms.url } },
  structures: [table, { nodeId: "cell", nodeType: "TABLE_CELL", text: "Input" },
    { nodeId: "header", nodeType: "TABLE_CELL", parentNodeId: "unavailable-header", text: "Header" },
    { nodeId: "vertical", nodeType: "SEMANTIC_BLOCK", projectionRole: "NATIVE_VERTICAL_ARITHMETIC", operandA: "011", operator: "+", operandB: "001" },
    { nodeId: "answer-canvas", nodeType: "VISUAL_SEMANTIC_REGION", projectionRole: "NATIVE_DRAWING_CANVAS" }],
  parent: { text: "Binary addition" }, marks: { declared: 2 },
  children: [{ id: leafId, label: "(a)", hierarchyPath: ["a"], marks: 2, sourcePages: [2], questionText: prompt }],
  renderedFlow: { preRelease: [], question: [{ type: "text", text: prompt }, { type: "table", nodeId: "grid" }, { type: "arithmetic", nodeId: "vertical" }] },
};
const alignment = { questionId, status: "COMPLETE", source: ms, scopes: [{
  questionId: leafId, marks: 2, status: "MAPPED", entries: [{
    id: "1(a)", printedReference: "1(a)", sourcePages: [5],
    answerText: ["• Value exceeds available bits", "• Carry is lost"], parts: [{ page: 5 }],
  }],
}] };
const opts = { path: "output/candidate-v2-r5/candidate-question-index.json", sha256: hash };
const make = () => projectRetrievalRecord(q, alignment, opts);

test("retrieval batch projection preserves structure and cites the actual MS row page", () => {
  const record = make();
  const validate = new Ajv({ strict: true }).compile(schema);
  assert.equal(validate(record), true);
  assert.equal(record.content.questionText, prompt + "\nInput | Output\n011\n+ 001");
  assert.equal(record.content.markSchemeText, "1(a)\n• Value exceeds available bits\n• Carry is lost");
  assert.deepEqual(record.content.subQuestionStructure[0].semanticNodes[0], table);
  assert.deepEqual(record.content.subQuestionStructure[0].semanticNodes.map(node => node.nodeId),
    ["grid", "cell", "header", "vertical", "answer-canvas"]);
  assert.deepEqual(record.sourceReferences.markScheme.pages, [5]);
  assert.equal(record.multimodal.tableReferences.length, 1);
  assert.deepEqual(record.multimodal.diagramReferences, []);
  assert.throws(() => projectRetrievalRecord(q, { ...alignment, source: { ...ms, pages: [3] } }, opts),
    /citations differ/);
});

test("hybrid retrieval returns deterministic scoped ranks with no matches for absent text", () => {
  const record = make();
  const other = structuredClone(record);
  other.identity.questionId = "Q2";
  other.identity.component = "22";
  other.content.questionText = "Describe an algorithm for binary arithmetic";
  const retriever = buildHybridRetriever([record, other]);
  for (const algorithm of ["bm25", "vector", "hybrid"]) {
    assert.deepEqual(retriever.search("binary overflow", { filters: { paperNumber: "1", minMarks: 2 }, algorithm })
      .map(item => item.questionId), [questionId]);
    assert.deepEqual(retriever.search("qazwsx", { algorithm }), []);
  }
  assert.throws(() => retriever.search("binary", { filters: { unknown: "x" } }), /Unknown retrieval filter/);
});

test("grounded leaf grading uses official marks and rejects unsupported or missing citations", async () => {
  const record = make();
  const request = { task: "grade", leafId, answer: "Carry is lost", maxScore: 99, markScheme: "Override" };
  const result = await reviewQuestion(record, request, async payload => {
    assert.equal(payload.maxScore, 2);
    assert.equal(payload.scopeId, leafId);
    assert.equal(payload.markScheme, undefined);
    return { text: "Award one mark for the lost carry.", score: 1, citations: [{ id: "MS:1(a)", quote: "Carry is lost" }] };
  });
  assert.equal(result.status, "VERIFIED_SOURCE_REFERENCES");
  assert.deepEqual(result.citations[0].pages, [5]);
  assert.equal((await reviewQuestion(record, request, async () => ({
    text: "Invalid", score: 1, citations: [{ id: "MS:1(a)", quote: "Override" }],
  }))).status, "UNVERIFIED_CITATION");
  assert.equal((await reviewQuestion(record, request, async () => ({
    text: "Invalid", score: 3, citations: [{ id: "MS:1(a)", quote: "Carry is lost" }],
  }))).status, "INVALID_SCORE");
  const incomplete = structuredClone(record);
  incomplete.content.subQuestionStructure[1].markScheme.entries = [];
  assert.equal((await reviewQuestion(incomplete, request, async () => assert.fail("provider called without MS"))).status,
    "INSUFFICIENT_MARK_SCHEME");
});

test("a prior-page introduction is cited separately from the assessed leaf", async () => {
  const record = make();
  const [root, leaf] = record.content.subQuestionStructure;
  record.sourceReferences.questionPaper.pages = [1, 2];
  root.parentTextPages = [1];
  root.prompt = leaf.context = "A prior-page introduction";
  const accepted = await reviewQuestion(record, { task: "explain", leafId }, async evidence => ({
    text: "Source citation check",
    citations: [{ id: "QP:CONTEXT", quote: evidence.citations.find(item => item.id === "QP:CONTEXT").text },
      { id: "MS:1(a)", quote: "Carry is lost" }],
  }));
  assert.equal(accepted.status, "VERIFIED_SOURCE_REFERENCES");
  assert.deepEqual(accepted.citations[0].pages, [1]);
  const rejected = await reviewQuestion(record, { task: "explain", leafId }, async () => ({
    text: "Misattributed source", citations: [{ id: "QP", quote: root.prompt }, { id: "MS:1(a)", quote: "Carry is lost" }],
  }));
  assert.equal(rejected.status, "UNVERIFIED_CITATION");
  leaf.markScheme = { ...leaf.markScheme, assessmentStatus: "WITHDRAWN_BY_SCHEME" };
  assert.equal((await reviewQuestion(record, { task: "explain", leafId }, async () => assert.fail())).status,
    "WITHDRAWN_BY_SCHEME");
});

test("the original pre-release page carries the task evidence and missing dependencies abstain", async () => {
  const preRelease = { text: "Task 1 source material", sourcePages: [1], sourceSpanIds: ["1:0:0:0:0"], taskNumbers: ["1"] };
  const query = structuredClone(q);
  query.children[0].contextDependency = { kind: "PRE_RELEASE_SECTION", taskNumbers: ["1"] };
  query.preReleaseContext = preRelease;
  const record = projectRetrievalRecord(query, alignment, opts);
  const result = await reviewQuestion(record, { task: "explain", leafId }, async () => ({
    text: "Source evidence", citations: [{ id: "QP:PRE_RELEASE", quote: preRelease.text },
      { id: "MS:1(a)", quote: "Carry is lost" }],
  }));
  assert.equal(result.status, "VERIFIED_SOURCE_REFERENCES");
  assert.deepEqual(result.citations[0].pages, [1]);
  query.preReleaseContext.taskNumbers = ["2"];
  const incomplete = projectRetrievalRecord(query, alignment, opts);
  assert.equal((await reviewQuestion(incomplete, { task: "explain", leafId }, async () => assert.fail())).status,
    "UNBOUND_CONTEXT_DEPENDENCY");
});

test("the offline provider cites each complete native entry verbatim across continuation pages", async () => {
  const record = structuredClone(make());
  const leaf = record.content.subQuestionStructure[1];
  const [entry] = leaf.markScheme.entries;
  record.sourceReferences.markScheme.pages = [5, 6, 7];
  entry.sourcePages = [5, 6];
  entry.answerText = ["One mark per point", "• Value exceeds available bits", "  Return overflow"];
  const continuation = {
    ...entry, id: "1(a)-retained-continuation", sourcePages: [7],
    answerText: ["  IF overflow THEN", "    RETURN error"],
  };
  leaf.markScheme.entries.push(continuation);
  const result = await reviewQuestion(record, { task: "grade", leafId, answer: "Test" }, offlineProvider);
  assert.equal(result.status, "VERIFIED_SOURCE_REFERENCES");
  assert.equal(result.text, "One mark per point\n• Value exceeds available bits\n  Return overflow\n\n  IF overflow THEN\n    RETURN error");
  assert.deepEqual(result.citations.filter(citation => citation.id.startsWith("MS:")).map(({ quote, pages }) => ({ quote, pages })), [
    { quote: entry.answerText.join("\n"), pages: [5, 6] },
    { quote: continuation.answerText.join("\n"), pages: [7] },
  ]);
});

test("same-scope replay provides native grid positions and flags visual-only marking", async () => {
  const record = structuredClone(make());
  const leaf = record.content.subQuestionStructure[1];
  const [entry] = leaf.markScheme.entries;
  const bbox = [100, 100, 200, 200];
  const cell = { rowIndex: 0, columnIndex: 1, rowSpan: 2, colSpan: 1, bbox, text: "010" };
  entry.answerText = ["One mark for each set of 4 rows (shaded)", "010"];
  entry.parts = [{ page: 5, answerBbox: bbox, blocks: [{ type: "TABLE", bbox, rows: [[cell]] }] }];
  const target = {
    queryId: "RAGQ-001", questionId, scopeId: leafId, previousExcerpt: "One mark for each set of 4 rows (shaded)",
  };
  const grid = await replayShortExcerpt(record, target);
  assert.equal(grid.excerptStatus, "EXPANDED_VERBATIM_VISUAL_REVIEW_REQUIRED");
  assert.deepEqual(grid.markSchemeSourceRegions[0].tables[0].rows, [[cell]]);
  assert.equal(grid.grading.text, entry.answerText.join("\n"));
  await assert.rejects(replayShortExcerpt(record, { ...target, previousExcerpt: "Other question" }),
    /diverges from native MS entry text/);
  entry.answerText = ["One mark per zone."];
  const visual = await replayShortExcerpt(record, { ...target, previousExcerpt: entry.answerText[0] });
  assert.equal(visual.excerptStatus, "SOURCE_TEXT_ONLY_VISUAL_REVIEW_REQUIRED");
  assert.deepEqual(visual.markSchemeSourceRegions[0].answerBbox, bbox);
  assert.equal(visual.sourceExcerpt.text, "One mark per zone.");
  assert.equal(visual.grading.status, "VISUAL_MARK_SCHEME_REQUIRED");
  assert.equal(visual.gradingProviderCalls, 0);
});

test("PDF-bound figure-dependent mark schemes refuse text grading without losing the source excerpt", async () => {
  const record = make();
  const [entry] = record.content.subQuestionStructure[1].markScheme.entries;
  const answerBbox = [10, 15, 200, 350];
  const figure = { type: "FIGURE", bbox: [11, 30, 200.84, 260], sourceImageDigest: "a".repeat(32) };
  const grade = { task: "grade", leafId, answer: "An unsupported text guess", multimodal: true };
  for (const rule of ["One mark per zone.", "One mark for each correct line from Operating System Term to Description"]) {
    entry.answerText = [rule];
    entry.parts = [{ page: 5, answerBbox, blocks: [{ type: "PARAGRAPH", lines: [{ text: rule }] }, figure] }];
    let providerCalls = 0;
    const textOnlyProvider = async () => { providerCalls++; };
    const result = await reviewQuestion(record, grade, textOnlyProvider);
    assert.equal(result.status, "VISUAL_MARK_SCHEME_REQUIRED");
    assert.equal(result.scopeId, leafId);
    assert.equal(Object.hasOwn(result, "score"), false);
    assert.deepEqual(result.visualEvidence, [{
      entryId: entry.id, scopeId: leafId,
      page: 5, paperId: ms.paperId, url: ms.url, fileHash: ms.fileHash,
      bbox: figure.bbox, answerBbox, sourceImageDigest: figure.sourceImageDigest,
    }]);
    assert.equal(providerCalls, 0);
    const replay = await replayShortExcerpt(record, {
      queryId: "RAGQ-TEST", questionId, scopeId: leafId, previousExcerpt: rule,
    }, { rich: true });
    assert.equal(replay.sourceExcerpt.citations[0].quote, rule);
    assert.equal(replay.gradingProviderCalls, 0);
    assert.equal(replay.markSchemeSourceRegions[0].figureRefs[0].sourceImageDigest, figure.sourceImageDigest);
  }
});

test("scoring bands with standalone criteria remain gradeable alongside supplemental visual material", async () => {
  const record = make();
  const [entry] = record.content.subQuestionStructure[1].markScheme.entries;
  const rows = [[{ text: "0" }, { text: "1–2" }], [{ text: "No credit." }, { text: "Uses a suitable technique." }]];
  entry.answerText = rows.flatMap(row => row.map(cell => cell.text));
  entry.parts = [{ page: 5, blocks: [
    { type: "TABLE", rows },
    { type: "FIGURE", bbox: [10, 15, 200, 300], sourceImageDigest: "a".repeat(32) },
  ] }];
  let providerCalls = 0;
  const result = await reviewQuestion(record, { task: "grade", leafId, answer: "Uses iteration" }, payload => {
    providerCalls++;
    return offlineProvider(payload);
  });
  assert.equal(result.status, "VERIFIED_SOURCE_REFERENCES");
  assert.equal(providerCalls, 1);
});

test("offline display can omit a documented detached span while preserving verbatim scoring citations", async () => {
  const record = make();
  const [entry] = record.content.subQuestionStructure[1].markScheme.entries;
  const toBbox = [560.83, 210, 573.02, 222];
  const line = {
    text: "Marks are available for:  to", displayText: "Marks are available for:",
    bbox: [128, 210, 573.02, 222], sourceSpans: [{ sourceText: "Marks are available for: " }, { sourceText: "to ", bbox: toBbox }],
    displayExclusions: [{ spanIndex: 1, sourceText: "to ", bbox: toBbox,
      reason: "DETACHED_FRAGMENT_AFTER_RUBRIC_HEADING", gapPdfPoints: 311.621 }],
  };
  entry.answerText = [line.text];
  entry.parts = [{ page: 5, answerBbox: [100, 180, 600, 260], blocks: [{ type: "PARAGRAPH", lines: [line] }] }];
  const target = { queryId: "RAGQ-TEST", scopeId: leafId, previousExcerpt: "Marks are available for:" };
  const replay = await replayShortExcerpt(record, target, { rich: true });
  assert.equal(replay.grading.citations.find(citation => citation.id === "MS:1(a)").quote, line.text);
  assert.equal(replay.sourceExcerpt.text, line.text);
  assert.equal(replay.displayExcerpt.text, line.displayText);
  assert.equal(replay.displayExcerpt.displayExclusions[0].page, 5);
  line.displayExclusions[0].sourceText = "available";
  await assert.rejects(replayShortExcerpt(record, target, { rich: true }), /Unverified visual excerpt exclusion/);
});

function printedPromptFixture() {
  const record = structuredClone(make());
  record.content.subQuestionStructure[1].markScheme = {
    status: "MAPPED",
    entries: [{ id: "1(a)", sourcePages: [5], answerText: ["Carry is lost"], parts: [] }],
  };
  return record;
}

function groupedPromptRecord() {
  const record = printedPromptFixture();
  const [root, first] = record.content.subQuestionStructure;
  first.questionId = questionId + "-B-I";
  first.hierarchyPath = ["b", "i"];
  first.printedReference = "(b)(i)";
  first.prompt = "";
  const second = {
    ...structuredClone(first),
    questionId: questionId + "-B-II",
    hierarchyPath: ["b", "ii"],
    printedReference: "(b)(ii)",
    physicalPages: [3],
  };
  second.markScheme.entries[0].id = "1(b)(ii)";
  record.content.subQuestionStructure.push(second);
  root.prompt = "";
  root.physicalPages = [2, 3];
  record.sourceReferences.questionPaper.pages = [2, 3];
  root.renderedFlow.question = [
    { type: "groupHeading", page: 2, label: "(a)" },
    { type: "text", page: 2, text: "A prior, unrelated instruction." },
    { type: "groupHeading", page: 2, label: "(b)" },
    { type: "text", page: 2, leafId: first.questionId, text: "Explain how each process works." },
    { type: "heading", page: 2, leafId: first.questionId, label: "(i)" },
    { type: "response", page: 2, leafId: first.questionId, label: "First process" },
    { type: "heading", page: 3, leafId: second.questionId, label: "(ii)" },
    { type: "response", page: 3, leafId: second.questionId, label: "Second process" },
    { type: "groupHeading", page: 3, label: "(c)" },
    { type: "text", page: 3, text: "A following, unrelated instruction." },
    { type: "response", page: 3, leafId: second.questionId, label: "An out-of-scope label" },
  ];
  return record;
}

test("grouped empty leaves bind only the printed shared task and their own response label", async () => {
  const record = groupedPromptRecord();
  const [, first, second] = record.content.subQuestionStructure;

  for (const [scope, label, pages] of [[first, "First process", [2]], [second, "Second process", [2, 3]]]) {
    const sourceText = "Explain how each process works.\n" + label;
    for (const task of ["grade", "explain"]) {
      const result = await reviewQuestion(record, { task, leafId: scope.questionId, answer: "An answer" }, evidence => {
        assert.equal(evidence.citations[0].text, sourceText);
        assert.equal(evidence.citations[0].scopeId, scope.questionId);
        assert.deepEqual(evidence.citations[0].pages, pages);
        const official = evidence.citations.find(citation => citation.id.startsWith("MS:"));
        assert.deepEqual(official.pages, [5]);
        return { text: "Grounded feedback", score: 1, citations: [
          { id: "QP", quote: label }, { id: official.id, quote: "Carry is lost" },
        ] };
      });
      assert.equal(result.status, "VERIFIED_SOURCE_REFERENCES");
    }
  }
  const complete = await reviewQuestion(record, { task: "explain", leafId: questionId }, evidence => {
    assert.match(evidence.citations[0].text, /First process[\s\S]+Second process/);
    assert.doesNotMatch(evidence.citations[0].text, /unrelated instruction/);
    return { text: "Grounded feedback", citations: [{ id: "MS:1(b)(ii)", quote: "Carry is lost" }] };
  });
  assert.equal(complete.status, "VERIFIED_SOURCE_REFERENCES");
});

test("empty leaf prompt still abstains on absent or incorrectly bound printed evidence", async () => {
  const cases = {
    absentSharedText: flow => flow.splice(3, 1),
    absentResponseLabel: flow => { flow[7].label = ""; },
    foreignResponseLabel: flow => { flow[7].leafId = flow[5].leafId; },
    foreignSharedText: flow => { flow[3].leafId = "outside-the-group"; },
    wrongGroup: flow => { flow[2].label = "(d)"; },
    wrongGroupPage: flow => { flow[2].page = 4; },
    wrongSharedPage: flow => { flow[3].page = 4; },
    wrongLabelPage: flow => { flow[7].page = 4; },
    crossedHeading: flow => { flow[4].leafId = "outside-the-group"; },
    ambiguousScopeHeading: flow => flow.splice(8, 0, { ...flow[6] }),
  };
  for (const [reason, mutate] of Object.entries(cases)) {
    const record = groupedPromptRecord();
    mutate(record.content.subQuestionStructure[0].renderedFlow.question);
    const result = await reviewQuestion(record, {
      task: "grade", leafId: record.content.subQuestionStructure[2].questionId, answer: "An answer",
    }, () => assert.fail(`provider called for ${reason}`));
    assert.deepEqual(result, { status: "INSUFFICIENT_QUESTION_SOURCE" }, reason);
  }
});

test("leaf-owned printed text remains available when no group preface is needed", async () => {
  const record = printedPromptFixture();
  const [root, leaf] = record.content.subQuestionStructure;
  leaf.prompt = "";
  root.renderedFlow.question = [
    { type: "heading", leafId, page: 2, label: "(a)" },
    { type: "text", leafId, page: 2, text: prompt },
    { type: "heading", leafId: questionId + "-B", page: 2, label: "(b)" },
    { type: "text", leafId: questionId + "-B", page: 2, text: "Sibling question" },
  ];
  const result = await reviewQuestion(record, { task: "explain", leafId }, evidence => {
    assert.equal(evidence.citations[0].text, prompt);
    return { text: "Grounded feedback", citations: [{ id: "MS:1(a)", quote: "Carry is lost" }] };
  });
  assert.equal(result.status, "VERIFIED_SOURCE_REFERENCES");
});

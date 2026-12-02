"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { inventory, summarize } = require("../scripts/validate-paper-corpus");

test("inventory selects the subject copy only after verifying duplicate bytes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "paper-corpus-inventory-"));
  const write = async (relative, bytes) => {
    const absolute = path.join(root, relative);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, bytes);
  };
  try {
    const canonical = "caie-igcse-0478/2025-May-June/0478_s25_qp_12.pdf";
    const replica = "2025-May-June/0478_s25_qp_12.pdf";
    await write(canonical, "paper bytes");
    await write(replica, "paper bytes");
    await write("caie-as-a-level-9618/2025 May June/9618_s25_in_21.pdf", "insert bytes");
    await write("other/9709_s25_qp_11.pdf", "out-of-scope bytes");
    const first = await inventory(root);
    assert.deepEqual(first.documents.map(paper => paper.sourcePath), [canonical]);
    assert.equal(first.duplicateCopies.length, 1);
    assert.equal(first.auxiliary.length, 1);
    assert.deepEqual(first.conflicts, []);
    await write(replica, "different paper bytes");
    const second = await inventory(root);
    assert.equal(second.conflicts[0].identity, "0478_s25_qp_12.pdf");
    assert.deepEqual(second.documents, []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("error buckets count papers once even when a validator reports multiple nodes", () => {
  const failure = { code: "DUPLICATE_SOURCE_SPAN_OWNER" };
  const records = [
    { status: "BLOCKED", paperId: "0478_s25_qp_12", questions: [{ findings: [failure, failure] }] },
    { status: "PASS", paperId: "9618_s25_qp_43", questions: [{ findings: [] }] }
  ];
  const summary = summarize(records);
  assert.equal(summary.total, 2);
  assert.equal(summary.passed, 1);
  assert.equal(summary.blocked, 1);
  assert.deepEqual(summary.blockedPapersByError, { DUPLICATE_SOURCE_SPAN_OWNER: 1 });
  assert.deepEqual(summary.bySyllabusAndPaper["9618-paper-4"], { total: 1, passed: 1, blocked: 0 });
});

test("real QP preserves shared context owners and keeps layout-only response areas without placeholder spans", async () => {
  const {
    extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership
  } = require("../src/ingestion");
  const sourceFile = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2021 May June/9618_s21_qp_11.pdf");
  const geometry = await extractPdfGeometry(sourceFile);
  const questions = sliceQuestionPaper(geometry, { paperId: "9618_s21_qp_11" });
  const question1 = questions.find(question => question.questionNumber === "1");
  assert.ok(question1?.nestedSharedContexts.length, "Q1 must have shared source context");
  const ir1 = buildFormalSemanticIR({ question: question1, geometry, linearizeSourceLayout });
  const owners = ir1.nodes.filter(node => node.sourceOwning && node.nodeType === "SHARED_CONTEXT");
  assert.deepEqual(owners.flatMap(node => node.sourceSpanIds).sort(),
    question1.nestedSharedContexts.flatMap(context => context.sourceSpanIds).sort());
  assert.equal(validateSourceOwnership(ir1).duplicateSourceSpanOwnerCount, 0);

  const question2 = questions.find(question => question.questionNumber === "2");
  assert.ok(question2);
  const ir2 = buildFormalSemanticIR({ question: question2, geometry, linearizeSourceLayout });
  const layoutTargets = ir2.nodes.filter(node =>
    node.physicalResponseAreas?.some(area => area.source?.detection === "native_drawing_canvas"));
  const nativeDrawings = new Set(geometry.pages.flatMap(page => page.drawings.map(drawing => drawing.drawingId)));
  assert.ok(layoutTargets.length, "Q2 must have a native drawing canvas");
  for (const target of layoutTargets) {
    assert.equal(target.verificationStatus, "SOURCE_BOUND_UNVERIFIED");
    const canvas = target.physicalResponseAreas.find(area => area.source?.detection === "native_drawing_canvas");
    assert.equal(canvas.sourceSpanId, null);
    assert.ok(canvas.bbox && canvas.source.sourceDrawingIds.length > 0);
    assert.ok(canvas.source.sourceDrawingIds.every(id => nativeDrawings.has(id)));
  }
  assert.equal(validateSourceOwnership(ir2).placeholderSourceIdentityCount, 0);
});

test("comparison rejects a substituted PDF and detects a new question-level diagnostic on an already blocked paper", () => {
  const { compareRuns } = require("../scripts/validate-paper-corpus");
  const spec = { schemaVersion: 1, validationMode: "real", coverage: "ALL_CANONICAL_QP", inventoryBlocked: false };
  const row = {
    paperId: "9618_s21_qp_11", sourcePdfSha256: "same", status: "BLOCKED",
    questions: [{ questionId: "Q1", findings: [{ layer: "slicer", code: "FIRST" }] }]
  };
  const before = { ...spec, records: [row] };
  const after = structuredClone(before);
  after.records[0].questions[0].findings = [{ layer: "slicer", code: "SECOND" }];
  assert.deepEqual(compareRuns(before, after).questionChanges, [
    { questionId: "Q1", cleared: ["slicer:FIRST"], introduced: ["slicer:SECOND"] }
  ]);
  after.records[0].sourcePdfSha256 = "different";
  assert.throws(() => compareRuns(before, after), /PDF identity does not match/);
});

test("marks at a table end and on the continuation page retain their respective leaves", async () => {
  const {
    extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR,
    validateSourceOwnership, validateMarkSourceProvenance
  } = require("../src/ingestion");
  const sourceFile = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2019-March/0478_m19_qp_12.pdf");
  const geometry = await extractPdfGeometry(sourceFile);
  const questions = sliceQuestionPaper(geometry, { paperId: "0478_m19_qp_12" });
  const q4 = questions.find(question => question.questionNumber === "4");
  assert.ok(q4);
  const ir = buildFormalSemanticIR({ question: q4, geometry, linearizeSourceLayout });
  const allocations = ir.nodes.filter(node => node.nodeType === "MARK_VALUE_SOURCE");
  const byLeaf = new Map(allocations.map(node => [node.ownerQuestionId, [node.markValue, node.sourcePageNumbers[0]]]));
  assert.deepEqual(byLeaf.get(q4.id + "-B"), [5, 5]);
  assert.deepEqual(byLeaf.get(q4.id + "-C"), [4, 6]);
  assert.equal(allocations.length, 5);
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
  assert.equal(validateMarkSourceProvenance(ir).status, "PASS");
  const table = q4.leafQuestions.find(leaf => leaf.id === q4.id + "-B");
  const compression = q4.leafQuestions.find(leaf => leaf.id === q4.id + "-C");
  assert.equal(table.pageEnd, 5);
  assert.doesNotMatch(table.questionText, /sending several programs/);
  assert.match(compression.contextText, /sending several programs.+friend Selma/);
  const transition = compression.contextLayoutBlocks.flatMap(block => block.sourceTrace)
    .filter(trace => trace.page === 6);
  assert.ok(transition.length > 5);
  assert.ok(transition.every(trace => !table.questionLayoutBlocks.flatMap(block => block.sourceTrace)
    .some(item => item.page === trace.page && item.blockIndex === trace.blockIndex && item.lineIndex === trace.lineIndex)));

  const tableAllocation = allocations.find(node => node.ownerQuestionId === q4.id + "-B");
  const unreliable = structuredClone(geometry);
  const actualMark = unreliable.pages[4].items.find(item =>
    [item.pageNumber, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":")
      === tableAllocation.sourceSpanIds[0]);
  assert.ok(actualMark);
  actualMark.sourceGeometryVerified = false;
  const unproven = buildFormalSemanticIR({ question: q4, geometry: unreliable, linearizeSourceLayout });
  const proof = validateMarkSourceProvenance(unproven);
  assert.equal(proof.status, "BLOCKED");
  assert.ok(proof.failures.some(failure => failure.reason === "MARK_VALUE_SUM_MISMATCH"
    || failure.reason === "MARK_SOURCE_GEOMETRY_UNVERIFIED"));
});

test("a wrapped part reference retains its text and does not introduce another leaf", async () => {
  const {
    extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership
  } = require("../src/ingestion");
  const sourceFile = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2020-May-June /0478_s20_qp_23.pdf");
  const geometry = await extractPdfGeometry(sourceFile);
  const questions = sliceQuestionPaper(geometry, { paperId: "0478_s20_qp_23" });
  const q4 = questions.find(question => question.questionNumber === "4");
  assert.ok(q4);
  assert.deepEqual(q4.leafQuestions.map(leaf => leaf.sectionPath), [["4", "a"], ["4", "b"]]);
  assert.match(q4.leafQuestions[1].questionText, /named in part \(a\) and in each case/);
  assert.equal(q4.markValidation.valid, true);
  const ir = buildFormalSemanticIR({ question: q4, geometry, linearizeSourceLayout });
  const owners = validateSourceOwnership(ir).duplicateSourceSpanOwners;
  assert.ok(!owners.some(row => row.sourceSpanId === "10:7:0:1:0"));
});

test("a self-contained search prompt does not require shared context", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const root = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper");
  const q10Geometry = await extractPdfGeometry(path.join(root, "caie-as-a-level-9618/2024 May June/9618_s24_qp_31.pdf"));
  const q10 = sliceQuestionPaper(q10Geometry, { paperId: "9618_s24_qp_31" }).find(question => question.questionNumber === "10");
  assert.ok(q10);
  const leaf = q10.leafQuestions.find(question => question.sectionPath.join(".") === "10.c");
  assert.ok(leaf);
  assert.match(leaf.questionText, /number of data items in the array being searched/);
  assert.equal(leaf.contextText, "");
  assert.equal(leaf.marks, 2);
  assert.deepEqual(leaf.issues, []);
  assert.equal(leaf.reviewStatus, "AUTO_CANDIDATE");
  assert.equal(q10.reviewStatus, "AUTO_CANDIDATE");

  const q2Geometry = await extractPdfGeometry(path.join(root, "caie-igcse-0478/2022-Oct-Nov/0478_w22_qp_23.pdf"));
  const q2 = sliceQuestionPaper(q2Geometry, { paperId: "0478_w22_qp_23" }).find(question => question.questionNumber === "2");
  const dependent = q2.leafQuestions.find(question => question.sectionPath.join(".") === "2.b");
  assert.match(dependent.questionText, /the algorithm could be changed to output the number/);
  assert.match(dependent.contextText, /An algorithm has been written to/);

  // Remove the bound shared introduction from a disposable copy to exercise the negative.
  const contextSpans = new Set(q2.parentContext.sourceSpanIds);
  assert.ok(contextSpans.size);
  const noContext = structuredClone(q2Geometry);
  for (const page of noContext.pages) {
    page.items = page.items.filter(item => !contextSpans.has(
      [page.pageNumber, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":")
    ));
  }
  const rebuilt = sliceQuestionPaper(noContext, { paperId: "0478_w22_qp_23" }).find(question => question.questionNumber === "2");
  const missing = rebuilt.leafQuestions.find(question => question.sectionPath.join(".") === "2.b");
  assert.equal(missing.questionText, dependent.questionText);
  assert.equal(missing.contextText, "");
  assert.ok(missing.issues.some(issue => issue.code === "MISSING_PARENT_CONTEXT"));
});

test("printed declarations remain code and do not consume the first writable slot", async () => {
  const {
    extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout,
    buildFormalSemanticIR, validateSourceBoundSemanticEvidence
  } = require("../src/ingestion");
  const root = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618");
  const fixtures = [
    {
      folder: "2024 May June", paperId: "9618_s24_qp_31", number: "10", part: "B",
      firstLine: "DECLARE Names: ARRAY[1:100000] OF STRING", declarations: 7,
      introEnd: /using a binary search\.$/, firstWritable: /^\[BLANK_01\]$/
    },
    {
      folder: "2022 May June", paperId: "9618_s22_qp_32", number: "8", part: "A",
      firstLine: "DECLARE MyList: ARRAY[0:9] OF INTEGER", declarations: 4,
      introEnd: /for a linear search\.$/, firstWritable: /^DECLARE ValueToFind: \[BLANK_01\]$/
    }
  ];
  for (const fixture of fixtures) {
    const geometry = await extractPdfGeometry(path.join(root, fixture.folder, fixture.paperId + ".pdf"));
    const question = sliceQuestionPaper(geometry, { paperId: fixture.paperId })
      .find(row => row.questionNumber === fixture.number);
    assert.ok(question);
    const leaf = question.leafQuestions.find(row => row.id.endsWith("-" + fixture.part));
    assert.ok(leaf);
    const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
    const ast = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === leaf.id);
    assert.ok(ast);
    assert.match(ast.introText, fixture.introEnd);
    assert.doesNotMatch(ast.introText, /DECLARE/);
    assert.equal(ast.orderedLines[0].text, fixture.firstLine);
    assert.ok(ast.orderedLines.slice(0, fixture.declarations)
      .every(line => /^DECLARE /.test(line.fixedText) && !line.slotIds.length));
    assert.match(ast.orderedLines.find(line => line.slotIds.length).text, fixture.firstWritable);
    assert.equal(validateSourceBoundSemanticEvidence(ir).status, "PASS");
  }

  const routineGeometry = await extractPdfGeometry(path.join(root, "2023 May June", "9618_s23_qp_31.pdf"));
  const routineQuestion = sliceQuestionPaper(routineGeometry, { paperId: "9618_s23_qp_31" })
    .find(row => row.questionNumber === "11");
  const routineLeaf = routineQuestion.leafQuestions.find(row => row.id.endsWith("-B"));
  const routine = linearizeSourceLayout({
    blocks: routineLeaf.questionLayoutBlocks, responseAreas: routineLeaf.responseAreas, geometry: routineGeometry
  }).pseudocodeCompletion;
  assert.match(routine.introText, /FUNCTION Dequeue RETURNS STRING DECLARE Item: STRING$/);
  assert.equal(routine.orderedLines[0].text, "[BLANK_01] > 0 THEN");
});

test("an instruction to complete a trace table does not create a pseudocode editor", async () => {
  const {
    extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout,
    buildFormalSemanticIR, validateSourceOwnership
  } = require("../src/ingestion");
  const source = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2024-Oct-Nov/0478_w24_qp_21.pdf");
  const geometry = await extractPdfGeometry(source);
  const question = sliceQuestionPaper(geometry, { paperId: "0478_w24_qp_21" })
    .find(row => row.questionNumber === "9");
  assert.ok(question);
  const traceTable = question.leafQuestions.find(row => row.id.endsWith("-C"));
  assert.ok(traceTable);
  assert.match(traceTable.questionText, /^Complete the trace table for the corrected algorithm/);
  assert.match(traceTable.questionText, /Temperature OUTPUT/);
  assert.equal(traceTable.responseCapability, "TABLE_RESPONSE");
  assert.ok(traceTable.responseAreas.length);
  assert.ok(traceTable.semanticBlocks.some(block => block.semanticBlockType === "TABLE"));
  assert.ok(!traceTable.semanticBlocks.some(block => block.semanticBlockType === "PSEUDOCODE_COMPLETION"));

  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  assert.ok(!ir.nodes.some(node => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === traceTable.id));
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
});

test("numbered tasks in pre-release material do not start exam questions", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const source = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2019-May-June/0478_s19_qp_21.pdf");
  const geometry = await extractPdfGeometry(source);
  const taskPage = geometry.pages.find(page => page.pageNumber === 2);
  assert.ok(taskPage.items.some(item => /^Task$/i.test(item.text)));
  const questions = sliceQuestionPaper(geometry, { paperId: "0478_s19_qp_21" });
  assert.deepEqual(questions.map(question => question.questionNumber), ["1", "2", "3", "4", "5"]);
  const [q1, q2] = questions;
  assert.equal(q1.marker.pageNumber, 3);
  assert.equal(q2.marker.pageNumber, 8);
  assert.deepEqual(q1.markValidation, { declared: 20, leafSum: 20, valid: true });
  assert.deepEqual(q1.leafQuestions.map(leaf => leaf.sectionPath.join(".")), ["1.a.i", "1.a.ii", "1.b", "1.c", "1.d"]);
  assert.match(q1.leafQuestions[0].questionText, /array you used for Task 1/);
  assert.equal(q1.preReleaseContext.kind, "PRE_RELEASE_SECTION");
  assert.deepEqual(q1.preReleaseContext.sourcePages, [2]);
  assert.match(q1.preReleaseContext.text, /^Section A\b/);
  assert.match(q1.preReleaseContext.text, /Use the pre-release material.* to answer Question 1/);
  assert.ok(q1.leafQuestions.every(leaf => leaf.pageEnd < q2.marker.pageNumber));
  assert.ok(q1.leafQuestions.every(leaf => !/Section B$/.test(leaf.questionText)));
  assert.deepEqual(q1.leafQuestions.find(leaf => leaf.sectionPath.join(".") === "1.b").contextDependency,
    { kind: "PRE_RELEASE_SECTION", taskNumbers: ["2"] });
  assert.ok(!q1.leafQuestions.some(leaf => leaf.issues.some(issue => issue.code === "MISSING_PARENT_CONTEXT")));

  const noNotice = structuredClone(geometry);
  const preamble = noNotice.pages.find(page => page.pageNumber === 2);
  const instruction = preamble.items.find(item => item.text === "Use");
  assert.ok(instruction);
  instruction.text = "Read";
  assert.ok(sliceQuestionPaper(noNotice, { paperId: "0478_s19_qp_21" })
    .find(question => question.questionNumber === "1")
    .leafQuestions.some(leaf => leaf.issues.some(issue => issue.code === "MISSING_PARENT_CONTEXT")));
});

test("sibling labels are distinguished from displaced references and table symbols", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership, validateSourceBoundSemanticEvidence } = require("../src/ingestion");
  const root = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper");
  for (const [file, paperId, number, expected, retained] of [
    ["caie-igcse-0478/2021-March/0478_m21_qp_12.pdf", "0478_m21_qp_12", "5", ["a", "b"], /\(H\)/],
    ["caie-igcse-0478/2023-Oct-Nov/0478_w23_qp_23.pdf", "0478_w23_qp_23", "4", ["a", "b", "c"], /\(a\)/],
    ["caie-as-a-level-9618/2025 Oct Nov/9618_w25_qp_23.pdf", "9618_w25_qp_23", "2", ["a", "b"], /\(a\)/],
  ]) {
    const geometry = await extractPdfGeometry(path.join(root, file));
    const question = sliceQuestionPaper(geometry, { paperId }).find(row => row.questionNumber === number);
    assert.ok(question);
    assert.deepEqual(question.leafQuestions.map(leaf => leaf.sectionPath[1]), expected);
    assert.match(question.leafQuestions[1].questionText, retained);
    const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
    assert.equal(validateSourceOwnership(ir).multiplyOwnedConflictCount, 0);
    const completion = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === question.leafQuestions[1].id);
    if (!completion) continue;
    assert.match(completion.introText, /given in \(a\)/);
    assert.ok(question.leafQuestions[1].questionLayoutBlocks.some(block => block.sourceTrace.some(trace => trace.text === "(a)")));
    assert.equal(validateSourceBoundSemanticEvidence(ir).status, "PASS");
  }
});

test("a nested subpart label belongs to its structural node and is excluded from shared context", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2020-May-June /0478_s20_qp_12.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "0478_s20_qp_12" }).find(row => row.questionNumber === "4");
  assert.ok(question);
  const labels = new Set(question.leafQuestions.flatMap(leaf => leaf.hierarchyLabels.subpart?.sourceSpanIds || []));
  assert.equal(labels.size, 2);
  const context = question.nestedSharedContexts.find(row => row.memberChildIds.length === 2);
  assert.ok(context);
  assert.match(context.text, /draw the single logic gate/);
  assert.ok(context.sourceSpanIds.every(span => !labels.has(span)));
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
});

test("a PDF response label has one typed owner and retains its raw layout span", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2024-Oct-Nov/0478_w24_qp_21.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "0478_w24_qp_21" }).find(row => row.questionNumber === "6");
  assert.ok(question);
  const leaf = question.leafQuestions.find(row => row.sectionPath.at(-1) === "c");
  const field = leaf.semanticBlocks.find(block => block.semanticBlockType === "LABELED_RESPONSE_GROUP").fields.find(row => row.label === "A");
  assert.ok(field.labelSourceSpanIds.length);
  assert.ok(field.responseAreaSourceSpanIds.length);
  assert.ok(leaf.semanticBlocks.some(block => block.semanticBlockType === "PLAIN_TEXT"
    && field.labelSourceSpanIds.every(span => block.sourceTraceIds.includes(span))));
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  for (const span of field.labelSourceSpanIds) {
    const owners = ir.nodes.filter(node => node.sourceOwning && node.sourceSpanIds.includes(span));
    assert.deepEqual(owners.map(node => [node.elementType, node.ownerQuestionId, node.sourceText]),
      [["LABELED_RESPONSE_FIELD_LABEL", leaf.id, field.label]]);
  }
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
});

test("printed pseudocode choices retain their selection mode and do not own writable code", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2024-Oct-Nov/0478_w24_qp_22.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "0478_w24_qp_22" }).find(row => row.questionNumber === "2");
  assert.ok(question);
  const [leaf] = question.leafQuestions;
  assert.match(leaf.questionText, /one box to complete this sentence\. A pseudocode example/);
  assert.match(leaf.questionText, /CALL Sorting/);
  assert.equal(leaf.responseCapability, "SINGLE_CHOICE");
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  assert.ok(!ir.nodes.some(node => node.nodeType === "PSEUDOCODE_AST"));
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
});

test("the final question binds each printed mark to its verified leaf interval", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2021-Oct-Nov/0478_w21_qp_13.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "0478_w21_qp_13" }).at(-1);
  assert.equal(question.questionNumber, "10");
  assert.equal(question.nextQuestionBoundary.type, "DOCUMENT_END");
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const marks = ir.nodes.filter(node => node.nodeType === "MARK_VALUE_SOURCE");
  assert.deepEqual(marks.map(node => node.ownerQuestionId), question.leafQuestions.map(leaf => leaf.id));
  assert.deepEqual(marks.map(node => node.sourceText), ["[1]", "[1]", "[3]"]);
  assert.equal(new Set(marks.flatMap(node => node.sourceSpanIds)).size, marks.length);
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
});

test("file operations in a completion have code owners and keep their printed operands", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership, validateSourceBoundSemanticEvidence } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2025 May June/9618_s25_qp_32.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "9618_s25_qp_32" }).find(row => row.questionNumber === "13");
  assert.ok(question);
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const ast = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST");
  assert.ok(ast);
  assert.deepEqual(ast.orderedLines.filter(line => /^(?:OPENFILE|SEEK|GETRECORD|CLOSEFILE)\b/.test(line.fixedText))
    .map(line => line.fixedText), [
    'OPENFILE "StoredResults.dat" FOR RANDOM',
    'SEEK "CurrentResults.dat", Position',
    'GETRECORD "CurrentResults.dat", Grade',
    'CLOSEFILE "CurrentResults.dat"',
    'CLOSEFILE "StoredResults.dat"'
  ]);
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
  assert.equal(validateSourceBoundSemanticEvidence(ir).status, "PASS");
});

test("a right margin allocation on a code row is owned only by the mark node", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2023 May June/9618_s23_qp_23.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "9618_s23_qp_23" }).find(row => row.questionNumber === "2");
  assert.ok(question);
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const ast = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST");
  assert.ok(ast);
  assert.deepEqual(ast.orderedLines.map(line => line.text), ["IF [BLANK_01] THEN"]);
  const mark = ir.nodes.find(node => node.nodeType === "MARK_VALUE_SOURCE" && node.ownerQuestionId === ast.ownerQuestionId);
  assert.ok(mark);
  assert.equal(mark.sourceText, "[2]");
  assert.ok(mark.sourceSpanIds.length);
  assert.ok(!mark.sourceSpanIds.some(span => ast.sourceSpanIds.includes(span)));
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
});

test("completing a flowchart that represents an algorithm does not create a code editor", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2024 May June/9618_s24_qp_22.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "9618_s24_qp_22" }).find(row => row.questionNumber === "2");
  assert.ok(question);
  const leaf = question.leafQuestions[0];
  assert.match(leaf.questionText, /Complete the program flowchart/);
  assert.equal(leaf.responseCapability, "DIAGRAM_RESPONSE");
  assert.ok(leaf.questionLayoutBlocks.some(block => block.text === "START" && block.page === 5));
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  assert.ok(!ir.nodes.some(node => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === leaf.id));
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
});

test("repeated machine-font headers do not leak into a preceding pseudocode completion", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2025 Oct Nov/9618_w25_qp_21.pdf");
  const geometry = await extractPdfGeometry(file);
  const header = geometry.pages[6].items.find(item => item.text === "DFD");
  assert.equal(header?.regionType, "header");
  const question = sliceQuestionPaper(geometry, { paperId: "9618_w25_qp_21" }).find(row => row.questionNumber === "4");
  assert.ok(question);
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const ast = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST");
  assert.ok(ast);
  assert.equal(ast.orderedLines.at(-1).fixedText, "ENDPROCEDURE");
  assert.equal(ast.responseSlots.length, 18);
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
});

test("a verified list preamble retains its spans independently of writable pseudocode rows", async () => {
  const {
    extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout,
    buildFormalSemanticIR, validateSourceOwnership, validateSourceBoundSemanticEvidence,
  } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2022 Oct Nov/9618_w22_qp_32.pdf");
  const geometry = await extractPdfGeometry(file);
  const runs = geometry.pages[10].items.filter(item => /^…{4,}\.?$/.test(item.text));
  assert.equal(runs.length, 5);
  assert.ok(runs.every(item => item.regionType === "answer_line" && item.sourceSpanText === item.text));
  const question = sliceQuestionPaper(geometry, { paperId: "9618_w22_qp_32" }).find(row => row.questionNumber === "11");
  const leaf = question.leafQuestions.find(row => row.sectionPath.at(-1) === "b");
  assert.equal(leaf.responseAreas.length, runs.length);
  const projection = linearizeSourceLayout({
    blocks: leaf.questionLayoutBlocks, responseAreas: leaf.responseAreas, geometry
  });
  const completion = projection.pseudocodeCompletion;
  assert.equal(completion.responseSlots.length, runs.length);
  assert.ok(completion.responseSlots.every((slot, index) => slot.sourceResponseAreaId === leaf.responseAreas[index].id));
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const list = ir.nodes.find(node => node.nodeType === "LIST" && node.ownerQuestionId === leaf.id);
  assert.equal(list.itemCount, 5);
  assert.equal(list.sourceSpanIds.length, 67);
  assert.match(list.text, /it has been found\./);
  assert.match(list.text, /it has not been found\./);
  assert.match(projection.text, /• The flower name is input\./);
  const ast = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === leaf.id);
  assert.match(ast.introText, /Complete the pseudocode algorithm/);
  assert.ok(list.sourceSpanIds.every(span => !ast.sourceSpanIds.includes(span)));
  assert.equal(ast.slotCount, 5);
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
  assert.deepEqual(validateSourceBoundSemanticEvidence(ir).failures, []);

  const unverified = structuredClone(geometry);
  const sourceId = (item, page) => [page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":");
  const listIds = new Set(list.sourceSpanIds);
  for (const item of unverified.pages[10].items) {
    if (listIds.has(sourceId(item, 11))) item.sourceGeometryVerified = false;
  }
  const unverifiedProjection = linearizeSourceLayout({
    blocks: leaf.questionLayoutBlocks, responseAreas: leaf.responseAreas, geometry: unverified,
  });
  assert.equal(unverifiedProjection.pseudocodeCompletion.listPreambleText, undefined);
});

test("a header on the next page cannot supply the preceding question's allocations", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2025 Oct Nov/9618_w25_qp_13.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "9618_w25_qp_13" }).find(row => row.questionNumber === "7");
  assert.ok(question);
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const marks = ir.nodes.filter(node => node.nodeType === "MARK_VALUE_SOURCE");
  assert.deepEqual(marks.map(node => node.ownerQuestionId), question.leafQuestions.map(leaf => leaf.id));
  assert.deepEqual(marks.map(node => node.sourceText), ["[2]", "[2]", "[3]", "[4]", "[3]"]);
  assert.deepEqual(marks.map(node => node.sourcePageNumbers[0]), [12, 12, 12, 13, 14]);
  assert.equal(question.leafQuestions.at(-1).pageEnd, 14);
  assert.equal(validateSourceOwnership(ir).duplicateSourceSpanOwnerCount, 0);
});

test("native left-arrow outlines reserve printed assignment fragments for one completion owner", async () => {
  const {
    extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR, validateSourceOwnership,
    validateSourceBoundSemanticEvidence, validateFormalPseudocodeTopology
  } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2025-May-June/0478_s25_qp_23.pdf");
  const geometry = await extractPdfGeometry(file);
  const detect = sourceGeometry => {
    const question = sliceQuestionPaper(sourceGeometry, { paperId: "0478_s25_qp_23" })
      .find(row => row.questionNumber === "3");
    const leaf = question.leafQuestions.find(row => row.id.endsWith("-B-I"));
    const ir = buildFormalSemanticIR({ question, geometry: sourceGeometry, linearizeSourceLayout });
    const ast = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === leaf.id);
    return { leaf, ir, ast };
  };
  const original = detect(geometry);
  const assignment = original.ast.orderedLines.find(line => line.drawingOperator);
  assert.equal(assignment.text, "Hold ← Values[ [BLANK_02] ]");
  assert.equal(assignment.sourceTrace.filter(trace => trace.text === "←").length, 0);
  const drawnToken = original.ir.nodes.find(node => node.nodeType === "PSEUDOCODE_FIXED_LINE"
    && node.ownerQuestionId === original.leaf.id && node.lineNumber === assignment.lineNumber).operators[0];
  assert.deepEqual(drawnToken.sourceSpanIds, []);
  assert.equal(drawnToken.drawingSourceRef.kind, "PDF_DRAWING");
  assert.equal(drawnToken.drawingSourceRef.drawingId, assignment.drawingOperator.drawingId);
  assert.deepEqual(validateSourceBoundSemanticEvidence(original.ir).failures, []);
  assert.deepEqual(validateFormalPseudocodeTopology(original.ir).failures, []);
  const unproved = structuredClone(original.ir);
  const entry = unproved.sourceGeometryCatalog.drawingEntries.find(({ drawing }) => drawing.drawingId === drawnToken.drawingSourceRef.drawingId);
  entry.drawing.items = [];
  assert.ok(validateSourceBoundSemanticEvidence(unproved).failures.some(failure => failure.reason === "PSEUDOCODE_TOKEN_SOURCE_EVIDENCE"));
  assert.ok(validateFormalPseudocodeTopology(unproved).failures.some(failure => failure.reason === "FIXED_EDITABLE_SOURCE_PARTITION"));
  const physicalFragments = original.ast.orderedLines.filter(line => line.fixedText === "Hold" || /Values\[/.test(line.fixedText));
  const fixedSpans = physicalFragments.flatMap(line => line.sourceTrace.filter(trace => trace.regionType === "content")
    .map(trace => [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex].join(":")));
  assert.equal(fixedSpans.length, 3);
  for (const span of fixedSpans) {
    const owners = original.ir.nodes.filter(node => node.sourceOwning && node.sourceSpanIds.includes(span));
    assert.deepEqual(owners.map(node => [node.ownerQuestionId, node.elementType]),
      [[original.leaf.id, "PSEUDOCODE_COMPLETION"]]);
  }
  assert.equal(validateSourceOwnership(original.ir).duplicateSourceSpanOwnerCount, 0);
  assert.equal(original.ast.slotCount, 4);
  assert.ok(original.ir.nodes.some(node => node.nodeType === "MARK_VALUE_SOURCE"
    && node.ownerQuestionId === original.leaf.id && node.sourceText === "[4]"));

  // A filled rectangle at the same coordinates must not authorize an
  // assignment. Keep the unresolved claim visible to the ownership audit.
  const rectangleGeometry = structuredClone(geometry);
  const page = rectangleGeometry.pages.find(row => row.pageNumber === physicalFragments[0].sourceTrace[0].page);
  assert.ok(page.drawings.some(drawing => drawing.type === "f"));
  for (const drawing of page.drawings.filter(row => row.type === "f")) {
    const [x0, y0, x1, y1] = drawing.rect;
    drawing.items = [
      { kind: "line", start: [x0, y0], end: [x1, y0] },
      { kind: "line", start: [x1, y0], end: [x1, y1] },
      { kind: "line", start: [x1, y1], end: [x0, y1] },
      { kind: "line", start: [x0, y1], end: [x0, y0] },
    ];
  }
  const negative = detect(rectangleGeometry);
  assert.equal(validateSourceOwnership(negative.ir).duplicateSourceSpanOwnerCount, fixedSpans.length);
  const slotEvidence = ({ responseSlots }) => responseSlots.map(slot => [
    slot.slotId, slot.sourceResponseAreaId, slot.sourceSpanIds, slot.geometry, slot.semanticRole
  ]);
  assert.deepEqual(slotEvidence(negative.ast), slotEvidence(original.ast));
});

test("confirmed two-column expression cells retain results and one owning projection", async () => {
  const { buildFormalSemanticIR, extractPdfGeometry, linearizeSourceLayout, sliceQuestionPaper, validateSourceBoundSemanticEvidence, validateSourceOwnership } = require("../src/ingestion");

  const pdf = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2025 May June/9618_s25_qp_23.pdf");
  const geometry = await extractPdfGeometry(pdf);
  const question = sliceQuestionPaper(geometry, { paperId: "9618_s25_qp_23" }).find((entry) => entry.questionNumber === "1");
  const leaf = question.leafQuestions.find((entry) => entry.sectionPath.at(-1) === "b");
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const ast = ir.nodes.find((node) => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === leaf.id);
  assert.ok(ast.expressionGrid);
  const { header, rows, boundaryDrawingIds } = ast.expressionGrid;
  assert.deepEqual([header.expression.text, header.result.text], ["Expression", "Evaluates to"]);
  assert.deepEqual(rows.map((row) => row.result.text), ["'D'", "2", "FALSE", "1.4"]);
  assert.deepEqual(ast.responseSlots.map((slot) => slot.sourceResponseAreaId), leaf.responseAreas.map((area) => area.id));
  assert.deepEqual(ast.orderedLines.slice(0, 3).map((line) => line.text), [
    "[BLANK_01] (68)", "[BLANK_02] (04/02/2025)", "[BLANK_03] TRUE",
  ]);
  assert.equal(ast.orderedLines.length, rows.length);
  assert.equal(leaf.marks, 5);
  const ownersOf = (span) => ir.nodes.filter((node) =>
    node.nodeType === "SOURCE_ELEMENT" && node.sourceSpanIds?.includes(span));
  for (const row of rows) {
    for (const span of row.result.sourceSpanIds) {
      assert.deepEqual(ownersOf(span).map((node) => node.elementType), ["PLAIN_TEXT"]);
      assert.ok(ast.orderedLines.every((line) => !line.sourceTrace.some((trace) =>
        [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex].join(":") === span)));
    }
    for (const span of row.expression.sourceSpanIds) {
      assert.deepEqual(ownersOf(span).map((node) => node.elementType), ["PSEUDOCODE_COMPLETION"]);
    }
  }
  const retrieval = ir.leafQuestions.find((entry) => entry.questionId === leaf.id).retrievalText.text;
  assert.match(retrieval, /\[BLANK_03\] TRUE \| FALSE/);
  assert.equal(validateSourceOwnership(ir).status, "PASS");
  assert.equal(validateSourceBoundSemanticEvidence(ir).status, "PASS");

  const missingRailGeometry = structuredClone(geometry);
  const gridPage = missingRailGeometry.pages.find((page) => page.pageNumber === ast.expressionGrid.pageNumber);
  const dividerX = header.expression.bbox.xMax;
  gridPage.drawings = gridPage.drawings.filter((drawing) =>
    !boundaryDrawingIds.includes(drawing.drawingId)
      || Math.abs(drawing.rect[0] - dividerX) > 1
      || Math.abs(drawing.rect[2] - dividerX) > 1);
  const unverified = linearizeSourceLayout({
    blocks: leaf.questionLayoutBlocks,
    responseAreas: leaf.responseAreas,
    geometry: missingRailGeometry,
  });
  assert.equal(unverified.pseudocodeCompletion.expressionGrid, undefined);
});

test("a native editable operand partitions quote delimiters and retains file text", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout,
    buildFormalSemanticIR, validateSourceBoundSemanticEvidence } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2023 May June/9618_s23_qp_31.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "9618_s23_qp_31" }).find(q => q.questionNumber === "10");
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const fixed = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_FIXED_LINE" && node.text === 'WRITEFILE "ArchiveFile.txt", " [BLANK_03] "');
  assert.ok(fixed);
  assert.deepEqual(fixed.fixedTokens.map(token => token.text), ["WRITEFILE", '"ArchiveFile.txt"', ",", '"', '"']);
  assert.ok(fixed.fixedTokens.slice(-2).every(token => token.role === "DELIMITER"));
  assert.equal(fixed.editableSlots[0].slotId, "PSEUDOCODE_SLOT_03");
  assert.ok(!validateSourceBoundSemanticEvidence(ir).failures.some(result => result.nodeId === fixed.nodeId));
  const mutation = structuredClone(ir);
  const sourceId = fixed.editableSlots[0].sourceSpanIds[0];
  mutation.sourceGeometryCatalog.entries.find(entry => entry.sourceSpanId === sourceId).sourceGeometryVerified = false;
  assert.ok(validateSourceBoundSemanticEvidence(mutation).failures.some(result => result.nodeId === fixed.nodeId
    && result.reason === "PSEUDOCODE_EDITABLE_TOKEN_SOURCE_EVIDENCE"));
});

test("printed separators and multiple same-line slots retain native order", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout,
    buildFormalSemanticIR, validateSourceBoundSemanticEvidence } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2021 Oct Nov/9618_w21_qp_22.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "9618_w21_qp_22" }).find(q => q.questionNumber === "1");
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const line = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_FIXED_LINE" && node.editableSlots.length === 3);
  assert.ok(line);
  assert.deepEqual(line.editableSlots.map(slot => slot.slotId), ["PSEUDOCODE_SLOT_05", "PSEUDOCODE_SLOT_06", "PSEUDOCODE_SLOT_07"]);
  assert.match(line.text, /"Abstraction", \[BLANK_06\], \[BLANK_07\]/);
  assert.equal(line.fixedTokens.filter(token => token.text === ",").length, 2);
  assert.ok(!validateSourceBoundSemanticEvidence(ir).failures.some(result => result.nodeId === line.nodeId));
});

test("pseudocode introductions conserve native prose separately from preamble lists and printed headers", async () => {
  const {
    extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout,
    buildFormalSemanticIR, validateSourceBoundSemanticEvidence,
  } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2024 Oct Nov/9618_w24_qp_21.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "9618_w24_qp_21" }).find(row => row.questionNumber === "2");
  const [leaf] = question.leafQuestions;
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const ast = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST");
  const list = ir.nodes.find(node => node.nodeType === "LIST");
  assert.equal(list.itemCount, 4);
  assert.match(list.text, /CheckAlarm\(\)/);
  assert.match(ast.introText, /Complete the pseudocode for procedure Tick\(\)\.$/);
  assert.doesNotMatch(ast.introText, /call a procedure CheckAlarm/);
  assert.ok(ast.introSourceSpanIds.length);
  assert.ok(list.sourceSpanIds.every(id => !ast.introSourceSpanIds.includes(id)));
  assert.equal(ast.orderedLines[0].fixedText, "PROCEDURE Tick()");
  assert.deepEqual(ast.orderedLines[0].slotIds, []);
  const projection = linearizeSourceLayout({ blocks: leaf.questionLayoutBlocks, responseAreas: leaf.responseAreas, geometry });
  assert.match(projection.text, /CheckAlarm\(\).*Complete the pseudocode for procedure Tick\(\).*PROCEDURE Tick\(\)/);
  assert.deepEqual(validateSourceBoundSemanticEvidence(ir).failures, []);
});

test("multiple proved expression slots share their printed row without claiming its result", async () => {
  const { buildFormalSemanticIR, extractPdfGeometry, linearizeSourceLayout, sliceQuestionPaper, validateSourceBoundSemanticEvidence, validateSourceOwnership } = require("../src/ingestion");
  const paperId = "9618_w21_qp_22";
  const file = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2021 Oct Nov", `${paperId}.pdf`);
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId }).find((entry) => entry.questionNumber === "1");
  const leaf = question.leafQuestions.find((entry) => entry.sectionPath.at(-1) === "c");
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
  const ast = ir.nodes.find((node) => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === leaf.id);
  assert.ok(ast?.expressionGrid);
  assert.deepEqual(ast.expressionGrid.rows.map((row) => row.result.text), ["67", "54", "13", '"Subtract"']);
  assert.deepEqual(ast.orderedLines.map((line) => line.slotIds.length), [1, 1, 2, 3]);
  assert.match(ast.orderedLines.at(-1).text, /"Abstraction", \[BLANK_06\], \[BLANK_07\]/);
  const areas = new Map(leaf.responseAreas.map((area) => [area.id, area]));
  assert.deepEqual(ast.responseSlots.map((slot) => slot.sourceResponseAreaId), leaf.responseAreas.map((area) => area.id));
  for (const slot of ast.responseSlots) {
    const area = areas.get(slot.sourceResponseAreaId);
    assert.deepEqual(slot.sourceSpanIds, area.source.sourceSpanIds);
    assert.deepEqual(slot.sourceAnchor.bbox, area.source.bboxBottomLeft);
  }
  const rightSpans = new Set(ast.expressionGrid.rows.flatMap((row) => row.result.sourceSpanIds));
  const codeNodes = ir.nodes.filter((node) => node.nodeType === "PSEUDOCODE_FIXED_LINE" && node.ownerQuestionId === leaf.id);
  assert.ok(codeNodes.every((line) => !line.sourceSpanIds.some((span) => rightSpans.has(span))));
  assert.equal(validateSourceOwnership(ir).status, "PASS");
  assert.equal(validateSourceBoundSemanticEvidence(ir).status, "PASS");
});

test("a modifier references an earlier leaf with a sourced algorithm", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2021-May-June/0478_s21_qp_22.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "0478_s21_qp_22" }).find(row => row.questionNumber === "2");
  const [algorithm, modifier] = question.leafQuestions;
  assert.match(algorithm.questionText, /^Write an algorithm in pseudocode/);
  assert.match(modifier.questionText, /the algorithm could be changed/);
  assert.equal(modifier.contextDependency?.kind, "EARLIER_LEAF");
  assert.equal(modifier.contextDependency.sources[0].leafQuestionId, algorithm.id);
  assert.equal(modifier.contextDependency.sources[0].contentRole, "LEARNER_ALGORITHM_SPECIFICATION");
  assert.ok(modifier.contextDependency.sources[0].sourceSpanIds.length > 5);
  assert.ok(!modifier.issues.some(issue => issue.code === "MISSING_PARENT_CONTEXT"));
  const ambiguousGeometry = structuredClone(geometry);
  const lead = algorithm.questionLayoutBlocks[0].sourceTrace.find(trace => trace.text === "Write");
  assert.ok(lead);
  const page = ambiguousGeometry.pages.find(row => row.pageNumber === lead.page);
  const at = page.items.findIndex(item => item.blockIndex === lead.blockIndex && item.lineIndex === lead.lineIndex
    && item.spanIndex === lead.spanIndex && item.tokenIndex === lead.tokenIndex);
  assert.notEqual(at, -1);
  page.items.splice(at, 0, { ...page.items[at] });
  const ambiguous = sliceQuestionPaper(ambiguousGeometry, { paperId: "0478_s21_qp_22" })
    .find(row => row.questionNumber === "2").leafQuestions.find(leaf => leaf.sectionPath.at(-1) === "b");
  assert.equal(ambiguous.contextDependency, undefined);
  assert.ok(ambiguous.issues.some(issue => issue.code === "MISSING_PARENT_CONTEXT"));
});

test("a definite reference to a programmer requires an introduction", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const file = path.resolve(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2022 May June/9618_s22_qp_22.pdf");
  const geometry = await extractPdfGeometry(file);
  const detect = source => sliceQuestionPaper(source, { paperId: "9618_s22_qp_22" })
    .find(question => question.questionNumber === "1").leafQuestions.find(leaf => leaf.sectionPath.at(-1) === "a");
  const local = detect(geometry);
  assert.match(local.questionText, /^A programmer.* The programmer/);
  assert.ok(!local.issues.some(issue => issue.code === "MISSING_PARENT_CONTEXT"));
  const traces = local.questionLayoutBlocks[0].sourceTrace;
  const secondSentence = traces.findIndex((trace, index) => trace.text === "The" && traces[index + 1]?.text === "programmer");
  assert.ok(secondSentence > 0);
  const key = (page, item) => [page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":");
  const removed = new Set(traces.slice(0, secondSentence).map(trace => key(trace.page, trace)));
  const withoutIntroduction = structuredClone(geometry);
  for (const page of withoutIntroduction.pages) {
    page.items = page.items.filter(item => !removed.has(key(page.pageNumber, item)));
  }
  const unresolved = detect(withoutIntroduction);
  assert.match(unresolved.questionText, /^The programmer/);
  assert.ok(unresolved.issues.some(issue => issue.code === "MISSING_PARENT_CONTEXT"));
});

test("native font evidence preserves accented words and linked-list null notation", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const cases = [
    ["caie-igcse-0478/2024-May-June/0478_s24_qp_23.pdf", "8", ["Aérospatiale-BAC"]],
    ["caie-igcse-0478/2024-Oct-Nov/0478_w24_qp_21.pdf", "10", ["Comté", "Gruyère"]],
    ["caie-as-a-level-9618/2021 May June/9618_s21_qp_21.pdf", "6", ["Ø"]],
    ["caie-as-a-level-9618/2021 May June/9618_s21_qp_23.pdf", "6", ["Ø"]],
    ["caie-as-a-level-9618/2022 Oct Nov/9618_w22_qp_21.pdf", "4", ["Ø"]],
    ["caie-as-a-level-9618/2023 Oct Nov/9618_w23_qp_22.pdf", "3", ["Ø"]],
    ["caie-as-a-level-9618/2024 May June/9618_s24_qp_21.pdf", "3", ["Ø"]],
  ];
  for (const [filename, questionNumber, expectedTexts] of cases) {
    const paperId = path.basename(filename, ".pdf");
    const file = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper", filename);
    const geometry = await extractPdfGeometry(file);
    const getQuestion = () => sliceQuestionPaper(geometry, { paperId }).find((entry) => entry.questionNumber === questionNumber);
    const question = getQuestion();
    assert.ok(question, paperId);
    const suspicious = (entry) => entry.issues.some((issue) => issue.code === "SUSPICIOUS_GLYPHS");
    assert.ok([question, ...question.leafQuestions].every((entry) => !suspicious(entry)), paperId);
    for (const expected of expectedTexts) {
      assert.ok(question.text.includes(expected), paperId);
      const sources = geometry.pages
        .slice(question.pageStart - 1, question.pageEnd)
        .flatMap((page) => page.items).filter((item) => item.text === expected);
      assert.ok(sources.some((source) => source.verifiedGlyphs?.some((glyph) => glyph.glyphId > 0 && glyph.fontMappings.length)), paperId);
      for (const source of sources) delete source.verifiedGlyphs;
    }
    assert.ok(suspicious(getQuestion()), `${paperId} must block when the font evidence is missing`);
  }
});

test("printed bracketed indices survive allocation cleaning, including a rightmost table index", async () => {
  const { extractPdfGeometry, sliceQuestionPaper, buildFormalSemanticIR, linearizeSourceLayout } = require("../src/ingestion");
  const cases = [
    ["caie-igcse-0478/2024-May-June/0478_s24_qp_21.pdf", "6", "a", "[7]", "[7]", 1],
    ["caie-as-a-level-9618/2025 May June/9618_s25_qp_33.pdf", "13", null, "[10]", "[4]", 2],
  ];
  for (const [relative, number, part, printedIndex, allocation, count] of cases) {
    const file = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper", relative);
    const geometry = await extractPdfGeometry(file);
    const question = sliceQuestionPaper(geometry, { paperId: path.basename(file, ".pdf") })
      .find(entry => entry.questionNumber === number);
    const leaf = question.leafQuestions.find(entry => (entry.sectionPath[1] || null) === part);
    assert.equal(leaf.questionText.split(printedIndex).length - 1, count);
    assert.deepEqual(leaf.textNormalization.removedMarkAllocations, [allocation]);
    const native = leaf.questionLayoutBlocks.flatMap(block => block.sourceTrace).filter(trace => trace.text === printedIndex);
    assert.equal(native.length, count);
    const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
    const markNodes = ir.nodes.filter(node => node.ownerQuestionId === leaf.id && node.nodeType === "MARK_VALUE_SOURCE");
    assert.deepEqual(markNodes.map(node => node.sourceText), [allocation]);
  }
});

test("the flat parent prompt keeps each verified list marker with its printed list item", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const cases = [
    ["2022-Oct-Nov/0478_w22_qp_23.pdf", /to: • set all 50 elements/],
    ["2022-March/0478_m22_qp_22.pdf", /to: • input the ages of 100 students/],
  ];
  for (const [relative, firstBullet] of cases) {
    const file = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper/caie-igcse-0478", relative);
    const geometry = await extractPdfGeometry(file);
    const question = sliceQuestionPaper(geometry, { paperId: path.basename(file, ".pdf") })
      .find(entry => firstBullet.test(entry.parentContext.text));
    assert.ok(question, relative);
    const list = question.parentContext.layoutBlocks.find(block => block.type === "list");
    assert.equal((question.parentContext.text.match(/•/g) || []).length, list.items.length);
    assert.ok(question.parentContext.text.split("•").slice(1).every(item => item.trim()));
  }
});

test("verified physical rows keep printed code in the same row as its editable operand", async () => {
  const {
    extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout, buildFormalSemanticIR,
    validateSourceOwnership, validateSourceBoundSemanticEvidence,
  } = require("../src/ingestion");
  const { projectCandidatePseudocode } = require("../src/ingestion/sourceLayoutSemanticLinearization");
  const inputs = [
    {
      path: "caie-as-a-level-9618/2025 May June/9618_s25_qp_33.pdf",
      number: "11",
      expected: ['GETRECORD "StockList.dat", [BLANK_03]'],
    },
    {
      path: "caie-igcse-0478/2022-March/0478_m22_qp_22.pdf",
      number: "2",
      expected: [
        '04 FOR Student ← 1 TO [BLANK_01]', '07 IF Age >= 7 [BLANK_02]',
        '22 OUTPUT "There are ", [BLANK_04], " students aged 18 and over."',
      ],
    },
    {
      path: "caie-igcse-0478/2022-Oct-Nov/0478_w22_qp_21.pdf",
      number: "2",
      expected: ['01 FOR Count ← 1 TO [BLANK_01]'],
    },
    {
      path: "caie-as-a-level-9618/2025 May June/9618_s25_qp_31.pdf",
      number: "12",
      expected: ['OPENFILE [BLANK_01]', 'GETRECORD [BLANK_03]'],
    },
  ];
  for (const input of inputs) {
    const file = path.join(__dirname, "../public/textbook_syllabus/pastpaper", input.path);
    const paperId = path.basename(input.path, ".pdf");
    const geometry = await extractPdfGeometry(file);
    const question = sliceQuestionPaper(geometry, { paperId }).find(row => row.questionNumber === input.number);
    const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout });
    const ast = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST");
    const leaf = question.leafQuestions.find(item => item.id === ast.ownerQuestionId);
    const projection = projectCandidatePseudocode({ blocks: leaf.questionLayoutBlocks, ast, geometry });
    assert.ok(projection);
    for (const fixedLine of input.expected) {
      assert.ok(ast.orderedLines.some(row => row.text === fixedLine), fixedLine);
      assert.ok(projection.blocks.some(block => block.lines?.some(row => row.text === fixedLine)), fixedLine);
    }
    assert.equal(ast.slotCount, leaf.responseAreas.length);
    assert.equal(validateSourceOwnership(ir).status, "PASS");
    assert.equal(validateSourceBoundSemanticEvidence(ir).status, "PASS");
  }
});


test("a table column can contain a printed list marker alongside another column", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const file = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper",
    "caie-as-a-level-9618/2021 May June/9618_s21_qp_21.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: path.basename(file, ".pdf") })
    .find(entry => entry.parentContext.text.includes("FNString"));
  assert.ok(question);
  assert.match(question.parentContext.text, /• Returns the character start position of that word/);
  assert.doesNotMatch(question.parentContext.text, /position of that word in FNString or • GetStart/);
});

test("preview retains source-verified assignments inside distant diagram boxes", async () => {
  const { extractPdfGeometry, sliceQuestionPaper } = require("../src/ingestion");
  const { projectCandidatePseudocode } = require("../src/ingestion/sourceLayoutSemanticLinearization");
  const file = path.join(__dirname,
    "../public/textbook_syllabus/pastpaper/caie-igcse-0478/2025-May-June/0478_s25_qp_21.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "0478_s25_qp_21" })
    .find(row => row.questionNumber === "10");
  const projection = projectCandidatePseudocode({ blocks: question.parentContext.layoutBlocks, geometry });
  assert.ok(projection);
  for (const grade of ["A", "B", "C", "D"]) {
    const row = projection.blocks.flatMap(block => block.lines || [])
      .find(line => line.text === `Grade ← "${grade}"`);
    assert.ok(row?.drawingOperator?.drawingId);
    assert.ok(row.sourceTrace.every(trace => trace.text !== "←"));
  }
});

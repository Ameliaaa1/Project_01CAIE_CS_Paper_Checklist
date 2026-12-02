const assert = require("node:assert/strict");
const path = require("node:path");
const {
  extractPdfGeometry,
  sliceQuestionPaper,
  linearizeSourceLayout,
  nestedMultipartSharedContexts,
} = require("../src/ingestion");
const { semanticLayoutForItems } = require("../src/ingestion/questionSlicer");
const { projectCandidatePseudocode } = require("../src/ingestion/sourceLayoutSemanticLinearization");

function testRichTextLayout() {
  const token = (text, x, y, style = {}) => ({
    text, x, baselineY: y, bboxTopLeft: [x, y - 9, x + 5 * text.length, y + 2],
    width: 5 * text.length, height: 11, pageNumber: 1, regionType: "content", ...style,
  });
  const prose = semanticLayoutForItems([
    token("Read", 100, 100, { bold: true }),
    token("Counter", 125, 100, { monospace: true }),
    token("first.", 165, 100, { italic: true }),
    token("Repeat", 100, 113), token("the", 140, 113), token("test.", 165, 113),
  ]).blocks;
  assert.deepEqual(prose.map(block => block.type), ["paragraph", "paragraph"]);
  assert.deepEqual(prose[0].runs, [
    { text: "Read", bold: true }, { text: " Counter", code: true }, { text: " first.", italic: true },
  ]);
  assert.equal(prose[0].runs.map(run => run.text).join(""), prose[0].text);

  const [list] = semanticLayoutForItems([
    token("•", 100, 100), token("read", 120, 100), token("the", 145, 100),
    token("array", 120, 113, { monospace: true }), token("first.", 150, 113),
    token("•", 100, 126), token("check", 120, 126), token("the", 150, 126), token("result.", 175, 126),
  ]).blocks;
  assert.equal(list.type, "list");
  assert.deepEqual(list.items, ["read the array first.", "check the result."]);
  assert.equal(list.itemEvidence[0].lines.length, 2);
  assert.deepEqual(list.itemEvidence[0].lines.map(line => line.sourceTrace.map(trace => trace.text)),
    [["•", "read", "the"], ["array", "first."]]);
}

async function main() {
  testRichTextLayout();
  const pdfPath = path.join(
    __dirname,
    "..",
    "public",
    "textbook_syllabus",
    "pastpaper",
    "caie-as-a-level-9618",
    "2022 May June",
    "9618_s22_qp_23.pdf",
  );
  const geometry = await extractPdfGeometry(pdfPath);
  const question = sliceQuestionPaper(geometry, {
    paperId: "9618-2022-MJ-23-QP",
    maxQuestions: 30,
  }).find((entry) => String(entry.questionNumber) === "9");
  assert.ok(question, "Q9 source fixture must be found");

  const parent = linearizeSourceLayout({ blocks: question.parentContext.layoutBlocks, geometry });
  const partB = linearizeSourceLayout({
    blocks: question.leafQuestions.find((leaf) => leaf.id.endsWith("-B")).questionLayoutBlocks,
    geometry,
  });

  assert.equal(parent.listItemReadingOrderValid, true);
  assert.equal(parent.tableRowOwnershipValid, true);
  assert.match(parent.text, /A valid password: • must be 14 characters long • must be organised[\s\S]*The groups are separated by hyphen characters • may include duplicated characters/);
  assert.match(parent.text, /RandomChar\(\): • Generates[\s\S]*• Returns the character Exists\(\): • Takes two parameters/);
  assert.match(parent.text, /Exists\(\):[\s\S]*otherwise returns FALSE Generate\(\): • Generates a valid password/);
  assert.doesNotMatch(parent.text, /otherwise returns Generate\(\): FALSE/);

  assert.equal(partB.tableRowOwnershipValid, true);
  assert.match(partB.text, /Encrypt\(\): • Takes a password[\s\S]*Decrypt\(\): • Takes an encrypted password/);
  assert.match(partB.text, /FindPassword\(\): • Takes a website domain name[\s\S]*the decrypted password is returned/);
  assert.match(partB.text, /AddPassword\(\): • Takes two parameters[\s\S]*encrypted password to the array/);
  assert.doesNotMatch(partB.text, /decrypted password is FindPassword\(\) returned/);
  assert.doesNotMatch(partB.text, /encrypted AddPassword\(\) password/);
  assert.match(partB.text, /empty string \(""\)/);
  assert.match(partB.text, /AddPassword\(\)\./);

  const q12PdfPath = path.join(
    __dirname,
    "..",
    "public",
    "textbook_syllabus",
    "pastpaper",
    "caie-as-a-level-9618",
    "2022 Oct Nov",
    "9618_w22_qp_33.pdf",
  );
  const q12Geometry = await extractPdfGeometry(q12PdfPath);
  const q12 = sliceQuestionPaper(q12Geometry, {
    paperId: "9618-2022-ON-33",
    maxQuestions: 30,
  }).find((entry) => String(entry.questionNumber) === "12");
  assert.ok(q12, "Q12 pseudocode/shared-context source fixture must be found");
  const q12A = q12.leafQuestions.find((leaf) => leaf.id.endsWith("-A"));
  const q12ALinearized = linearizeSourceLayout({
    blocks: q12A.questionLayoutBlocks,
    responseAreas: q12A.responseAreas,
    geometry: q12Geometry,
  });
  assert.equal(q12ALinearized.pseudocodeCompletionCount, 1);
  assert.equal(q12ALinearized.pseudocodeCompletionValid, true);
  assert.equal(q12ALinearized.pseudocodeCompletion.slotCount, 6);
  assert.equal(q12ALinearized.pseudocodeCompletion.assignmentOperatorOrderValid, true);
  assert.equal(q12ALinearized.pseudocodeCompletion.spuriousOperatorCount, 0);
  assert.match(q12ALinearized.text, /The array Names\[0:99\] is in alphabetical order\./);
  assert.match(q12ALinearized.text, /Lower ← 0 \[BLANK_01\] Mid ← 0 Exit ← FALSE/);
  assert.match(q12ALinearized.text, /Mid ← Lower \+ \(Upper – Lower \+ 1\) DIV 2/);
  assert.match(q12ALinearized.text, /Lower ← \[BLANK_03\]/);
  assert.match(q12ALinearized.text, /OUTPUT Target, " does not exist"/);
  assert.doesNotMatch(q12ALinearized.text, /OUTPUT Target, ←/);
  assert.deepEqual(q12ALinearized.pseudocodeCompletion.responseSlots.map((slot) => slot.semanticType),
    Array(6).fill("PSEUDOCODE_INLINE_COMPLETION"));

  const q12SharedContexts = nestedMultipartSharedContexts({ question: q12, geometry: q12Geometry });
  assert.equal(q12SharedContexts.length, 1);
  assert.equal(q12SharedContexts[0].contextId, "9618-2022-ON-33-Q12-B");
  assert.deepEqual(q12SharedContexts[0].memberChildIds, [
    "9618-2022-ON-33-Q12-B-I",
    "9618-2022-ON-33-Q12-B-II",
  ]);
  assert.equal(q12SharedContexts[0].sourceOwnedTextCoverageValid, true);
  assert.equal(q12SharedContexts[0].text,
    "Big O notation is used to classify efficiency of algorithms. The Big O notation for time complexity in a binary search is O(log n).");

  const numberedGeometry = await extractPdfGeometry(path.join(__dirname, "..", "public", "textbook_syllabus", "pastpaper",
    "caie-igcse-0478", "2025-May-June", "0478_s25_qp_23.pdf"));
  const numberedQuestion = sliceQuestionPaper(numberedGeometry, { paperId: "0478-S25-QP-23-QP" })
    .find(entry => entry.questionNumber === "3");
  assert.ok(numberedQuestion);
  const numberedBlocks = numberedQuestion.parentContext.layoutBlocks;
  const projection = projectCandidatePseudocode({ blocks: numberedBlocks, geometry: numberedGeometry });
  const numberedCode = (projection?.blocks || numberedBlocks).filter(block => block.type === "code");
  assert.equal(numberedCode.length, 1);
  assert.deepEqual(numberedCode[0].lines.map(line => line.printedLineNumber), Array.from({ length: 17 }, (_, index) => index + 1));
  assert.ok(numberedCode[0].lines[10].indentLevel > numberedCode[0].lines[8].indentLevel);
  assert.equal(numberedCode[0].lines[7].indentLevel, numberedCode[0].lines[15].indentLevel);
  assert.match(numberedCode[0].lines[10].text, /Hold ← Values\[Index\]/);

  const preReleaseGeometry = await extractPdfGeometry(path.join(__dirname, "..", "public", "textbook_syllabus", "pastpaper",
    "caie-igcse-0478", "2019-May-June", "0478_s19_qp_21.pdf"));
  const [beforeTasks] = sliceQuestionPaper(preReleaseGeometry, { paperId: "0478-S19-QP-21-QP" });
  const taskHeadings = beforeTasks.preReleaseContext.layoutBlocks.filter(block => /^Task \d+\s+–/.test(block.text || ""));
  assert.deepEqual(taskHeadings.map(block => block.text), [
    "Task 1 – Setting up the data storage.", "Task 2 – Working out the statistics.", "Task 3 – Checking specific days.",
  ]);
  assert.ok(taskHeadings.every((block, index) => block.sourceTrace.some(trace => trace.text === String(index + 1))));

  process.stdout.write("source-layout-semantic-linearization: PASS\n");
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});

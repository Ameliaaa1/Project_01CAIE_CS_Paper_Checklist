const assert = require("node:assert/strict");
const path = require("node:path");
const {
  extractPdfGeometry,
  sliceQuestionPaper,
  linearizeSourceLayout,
  nestedMultipartSharedContexts,
} = require("../src/ingestion");

async function main() {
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

  process.stdout.write("source-layout-semantic-linearization: PASS\n");
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});

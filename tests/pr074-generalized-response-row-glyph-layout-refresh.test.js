const assert = require("node:assert/strict");
const path = require("node:path");
const {
  extractPdfGeometry,
  sliceQuestionPaper
} = require("../src/ingestion");

const rootDir = path.resolve(__dirname, "..");
const targetFixture = path.join(
  rootDir,
  "public",
  "textbook_syllabus",
  "pastpaper",
  "caie-igcse-0478",
  "2024-Oct-Nov",
  "0478_w24_qp_12.pdf"
);

(async () => {
  const geometry = await extractPdfGeometry(targetFixture);
  const questions = sliceQuestionPaper(geometry, { paperId: "0478-2024-ON-12" });
  const question = questions.find((candidate) => candidate.id === "0478-2024-ON-12-Q3");
  assert(question, "target Q3 must be extracted");

  const leaves = Object.fromEntries(question.leafQuestions.map((leaf) => [leaf.id, leaf]));
  assert.equal(
    leaves["0478-2024-ON-12-Q3-A-II"].questionText,
    "Give two differences between hexadecimal and binary."
  );
  assert.equal(leaves["0478-2024-ON-12-Q3-A-II"].marks, 2);
  assert.equal(
    leaves["0478-2024-ON-12-Q3-B"].questionText,
    "Data that is denary can also be converted to binary. Give the binary number for each of the three denary numbers."
  );
  assert.equal(leaves["0478-2024-ON-12-Q3-B"].marks, 3);
  assert.equal(
    leaves["0478-2024-ON-12-Q3-C"].questionText,
    "Denary numbers can also be converted to hexadecimal. Give the hexadecimal number for each of the three denary numbers."
  );
  assert.equal(leaves["0478-2024-ON-12-Q3-C"].marks, 3);
  assert.equal(leaves["0478-2024-ON-12-Q3-C"].questionNumber, "3(c)");
  assert.deepEqual(leaves["0478-2024-ON-12-Q3-C"].sectionPath, ["3", "c"]);
  assert.doesNotMatch(JSON.stringify(question), /©/);

  const page3 = geometry.pages.find((page) => page.pageNumber === 3);
  const page4 = geometry.pages.find((page) => page.pageNumber === 4);
  assert.deepEqual(
    page3.answerLineLabelDiagnostics.map((entry) => entry.text).filter((text) => ["1", "2", "15", "180", "235"].includes(text)),
    ["1", "2", "15", "180", "235"]
  );
  assert.deepEqual(
    page4.answerLineLabelDiagnostics.map((entry) => entry.text).filter((text) => ["14", "100", "250"].includes(text)),
    ["14", "100", "250"]
  );

  for (const [leafId, labels] of [
    ["0478-2024-ON-12-Q3-A-II", ["1", "2"]],
    ["0478-2024-ON-12-Q3-B", ["15", "180", "235"]],
    ["0478-2024-ON-12-Q3-C", ["14", "100", "250"]]
  ]) {
    assert.deepEqual(
      leaves[leafId].responseAreas.map((area) => area.source?.leadingLabel?.text).filter(Boolean),
      labels
    );
  }

  // Page 9 contains inline fill-in-the-blank prose.  Words surrounding an
  // inline blank are question text, not response-row labels.
  const page9 = geometry.pages.find((page) => page.pageNumber === 9);
  assert.deepEqual(page9.responseAreaExclusionDiagnostics, []);
  assert.equal(page9.answerLineLabelDiagnostics.some((entry) => /^(?:The|certificate\. The|If it is authentic,)$/.test(entry.text)), false);
  assert.match(page9.displayText, /The asks the/);
  assert.match(page9.displayText, /certificate\. The authenticates the digital certificate\./);
  assert.match(page9.displayText, /If it is authentic, data transmission begins\./);

  // A real copyright glyph remains a footer glyph; it is never globally
  // rewritten into a subsection label.
  const copyright = page4.items.find((item) => item.text === "©");
  assert(copyright);
  assert.equal(copyright.sourceSpanText, "© UCLES 2024");
  assert.equal(copyright.regionType, "footer");

  process.stdout.write("PR074 generalized response-row, glyph and layout tests passed.\n");
})().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});

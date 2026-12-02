"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const {
  buildFormalSemanticIR,
  extractPdfGeometry,
  linearizeSourceLayout,
  sliceQuestionPaper,
  validateSourceOwnership,
} = require("../src/ingestion");
const { questionPresentationRegions } = require("../src/ingestion/sourceLayoutRegions");

const papers = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper/caie-igcse-0478");

function checkWeight(page, line, text, expectedBold) {
  const item = page.items.find((token) => token.text === text && token.sourceSpanText.includes(line));
  assert.ok(item, text);
  assert.equal(item.font, "AllAndNone");
  assert.equal(item.sourceGeometryVerified, true);
  assert.equal(Boolean(item.bold), expectedBold, text);
  if (expectedBold) {
    assert.equal(item.boldSource, "EMBEDDED_CFF_OUTLINE_WEIGHT");
    assert.ok(item.boldGlyphIds.length > 0);
    assert.ok(item.boldGlyphIds.every((glyphId) => Number.isInteger(glyphId) && glyphId > 0));
  } else {
    assert.equal(item.boldSource, undefined);
  }
}

test("native CFF outlines recover mixed regular and bold weight on the same physical line", async () => {
  const [summer, winter, march] = await Promise.all([
    "2025-May-June/0478_s25_qp_23.pdf",
    "2025-Oct-Nov/0478_w25_qp_23.pdf",
    "2025-March/0478_m25_qp_22.pdf",
  ].map((file) => extractPdfGeometry(path.join(papers, file), { presentationRegions: false })));

  checkWeight(summer.pages[3], "four errors", "four", true);
  checkWeight(summer.pages[3], "four errors", "errors", false);

  checkWeight(winter.pages[3], "not have a medical condition", "not", true);
  checkWeight(winter.pages[3], "not have a medical condition", "medical", false);
  checkWeight(winter.pages[3], "X =", "X", true);

  checkWeight(march.pages[6], "algorithm on page 6", "on", false);
  checkWeight(march.pages[6], "algorithm on page 6", "page", true);
  checkWeight(march.pages[6], "algorithm on page 6", "6.", true);
  checkWeight(march.pages[8], "one reason", "one", true);
  checkWeight(march.pages[8], "one reason", "reason", false);
});


test("native CFF Courier outlines preserve inline and source-grid code without marking proportional prose", async () => {
  const file = path.join(papers, "2025-Oct-Nov/0478_w25_qp_22.pdf");
  const geometry = await extractPdfGeometry(file);
  const [tracePage, instructionPage] = geometry.pages.slice(6, 8);
  const proseTokens = instructionPage.items.filter((item) => item.sourceSpanText.includes("requires the array CodeStore[]"));
  const inlineCode = proseTokens.find((item) => item.text === "CodeStore[]");
  const gridCode = tracePage.items.find((item) => item.sourceSpanText === "CodeStore[]");
  for (const item of [inlineCode, gridCode]) {
    assert.ok(item);
    assert.equal(item.font, "AllAndNone");
    assert.equal(item.sourceGeometryVerified, true);
    assert.equal(item.monospace, true);
    assert.equal(item.monospaceSource, "EMBEDDED_CFF_MONOSPACE_OUTLINE");
    assert.ok(item.monospaceGlyphIds.length > 0);
    assert.ok(item.monospaceGlyphIds.every((id) => Number.isInteger(id) && id > 0));
  }
  for (const text of ["6", "array", "requires"]) {
    const item = proseTokens.find((token) => token.text === text);
    assert.ok(item);
    assert.equal(item.font, inlineCode.font);
    assert.equal(item.spanIndex, inlineCode.spanIndex);
    assert.equal(Boolean(item.monospace), false, text);
  }
  const questions = sliceQuestionPaper(geometry, { paperId: "0478_w25_qp_22" });
  const questionIndex = questions.findIndex((question) => question.questionNumber === "5");
  assert.ok(questionIndex >= 0);
  const inlineBlock = questions[questionIndex].leafQuestions
    .flatMap((leaf) => leaf.questionLayoutBlocks)
    .find((block) => block.text?.includes("requires the array CodeStore[]"));
  assert.equal(inlineBlock?.type, "paragraph");
  assert.ok(inlineBlock.runs.some((run) => run.code && run.text.trim() === "CodeStore[]"));
  const pdfSha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
  const regions = questionPresentationRegions(questions[questionIndex], questions[questionIndex + 1], geometry, pdfSha256);
  const cell = regions.filter((region) => region.projectionRole === "SOURCE_GRID")
    .flatMap((region) => region.rows.flatMap((row) => row.cells))
    .find((candidate) => candidate.text === gridCode.text);
  assert.deepEqual(cell?.runs, [{ text: "CodeStore[]", code: true }]);
  assert.deepEqual(cell.sourceSpanIds, [`7:${gridCode.blockIndex}:${gridCode.lineIndex}:${gridCode.spanIndex}:${gridCode.tokenIndex}`]);
});


test("recovered Courier outlines do not turn standalone answer labels into source-owning code", async () => {
  const file = path.join(papers, "2024-Oct-Nov/0478_w24_qp_21.pdf");
  const geometry = await extractPdfGeometry(file);
  const question = sliceQuestionPaper(geometry, { paperId: "0478_w24_qp_21" })
    .find((candidate) => candidate.questionNumber === "6");
  const labelBlocks = question.leafQuestions.find((leaf) => leaf.id.endsWith("-C")).questionLayoutBlocks
    .filter((block) => ["A", "T", "C", "I"].includes(block.text));
  assert.deepEqual(labelBlocks.map((block) => block.text), ["A", "T", "C", "I"]);
  for (const block of labelBlocks) {
    assert.equal(block.type, "paragraph");
    assert.deepEqual(block.runs, [{ text: block.text, code: true }]);
  }
  const sourcePdfSha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
  const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout, sourcePdfSha256, privateMarkSourceFile: file });
  const ownership = validateSourceOwnership(ir);
  assert.equal(ownership.status, "PASS");
  assert.equal(ownership.duplicateSourceSpanOwnerCount, 0);
});

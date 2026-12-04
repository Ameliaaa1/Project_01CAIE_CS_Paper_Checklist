"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { test } = require("node:test");
const { requestGroundedOpenAI } = require("../src/server/groundedQuestionProvider");
const { reviewQuestion } = require("../src/retrieval/groundedQuestionReview");

const questionId = "9618-S25-QP-21-Q5";
const entryId = "scheme-example";
const sourceText = "First criterion\n  Second criterion";
const record = {
  identity: { questionId, syllabusCode: "9618" },
  sourceReferences: {
    questionPaper: { paperId: "QP", pages: [4], fileHash: "a".repeat(64), url: "/question.pdf" },
    markScheme: { paperId: "MS", pages: [7], fileHash: "b".repeat(64), url: "/scheme.pdf" }
  },
  content: {
    subQuestionStructure: [{
      questionId, marks: 2, prompt: "Complete the program.", physicalPages: [4],
      markScheme: {
        status: "MAPPED",
        entries: [{
          id: entryId, marks: 2, printedReference: "5", sourcePages: [7], answerText: sourceText.split("\n"),
          parts: [{ page: 7, blocks: [{ type: "TABLE", rows: [[{ text: "First criterion Second criterion" }]] }] }]
        }]
      }
    }]
  }
};

test("provider asks for exact citation substrings while keeping native structure as context", async () => {
  let payload;
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({
      output_text: JSON.stringify({
        text: "Explain the two criteria.",
        citations: [{ id: "MS:" + entryId, quote: sourceText }]
      })
    }));
  };
  const result = await reviewQuestion(record, { task: "explain", leafId: questionId }, evidence =>
    requestGroundedOpenAI({ record, evidence, apiKey: "mock-only", model: "local-test", fetchImpl }));
  const prompt = payload.input[0].content;
  const fields = JSON.parse(payload.input[1].content);
  assert.match(prompt, /one contiguous substring of that same citation's text/);
  assert.match(prompt, /exact punctuation, capitalization, spaces and newlines/);
  assert.match(prompt, /Never quote from .* assessmentRules/);
  assert.match(fields.citationQuoteSource, /text of the matching citations item only/);
  assert.equal(fields.citations.find(item => item.id === "MS:" + entryId).text, sourceText);
  assert.equal(fields.assessmentRules[0].parts[0].blocks[0].type, "TABLE");
  assert.equal(result.status, "VERIFIED_SOURCE_REFERENCES");
  assert.equal(result.citations[0].quote, sourceText);
});

test("citation checking rejects rewritten formatting and newly added edge whitespace", async () => {
  for (const quote of ["First criterion Second criterion", sourceText + " ", " " + sourceText]) {
    const result = await reviewQuestion(record, { task: "explain", leafId: questionId }, async () => ({
      text: "A quotation reformatted by the model.",
      citations: [{ id: "MS:" + entryId, quote }]
    }));
    assert.equal(result.status, "UNVERIFIED_CITATION");
  }
});

test("manual live command requires an explicit key and does not fake a pass", () => {
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  const pathToScript = path.join(__dirname, "..", "scripts", "verify-live-openai-grounding.js");
  const result = spawnSync(process.execPath, [pathToScript], { env, encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /"status":"BLOCKED"/);
  assert.match(result.stderr, /Set OPENAI_API_KEY/);
});

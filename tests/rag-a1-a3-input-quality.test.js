"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeRetrievalText, classifyVisualDependency, classifyQuestionText } = require("../src/retrieval/inputQuality");

test("retrieval normalization is deterministic and non-destructive for meaningful punctuation", () => {
  assert.equal(normalizeRetrievalText("  Binary\n  [4]  A4D\u0000  "), "Binary [4] A4D");
  assert.equal(normalizeRetrievalText("μ XOR ¬"), "μ XOR ¬");
});

test("visual dependency classification is explicit context, not a text quality failure", () => {
  assert.deepEqual(classifyVisualDependency("Draw a logic circuit from the truth table"), ["TABLE", "DIAGRAM_OR_IMAGE", "LOGIC_OR_CIRCUIT"]);
});

test("known canonical findings are retained and clean text is not silently repaired", () => {
  assert.deepEqual(classifyQuestionText({ question: "Describe encryption", answer: "" }).qualityCodes, ["QUESTION_TEXT_OK"]);
  assert.deepEqual(classifyQuestionText({ question: "", answer: "" }).qualityCodes, ["QUESTION_TEXT_MISSING"]);
  assert.deepEqual(classifyQuestionText({ question: "Q", answer: "" }, ["QUESTION_BOUNDARY_BLEED"]).qualityCodes, ["QUESTION_BOUNDARY_BLEED"]);
});

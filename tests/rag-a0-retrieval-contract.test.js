"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { retrieve } = require("../src/retrieval/offlineKeywordRetriever");

const root = path.resolve(__dirname, "..");
const source = JSON.parse(fs.readFileSync(path.join(root, "generated/production-question-index.json"), "utf8"));
const schema = JSON.parse(fs.readFileSync(path.join(root, "contracts/retrieval/retrieval-record-v1.schema.json"), "utf8"));

test("canonical question identity is unique and traceable", () => {
  assert.equal(source.dataSource, "PRODUCTION_CANONICAL");
  assert.equal(source.entries.length, source.questions);
  assert.equal(new Set(source.entries.map((entry) => entry.canonicalQuestionId)).size, source.entries.length);
  for (const entry of source.entries) {
    assert.equal(entry.sourceReferences.questionPaper.paperId.endsWith("-QP"), true);
    assert.equal(entry.sourceReferences.markScheme.paperId.endsWith("-MS"), true);
    assert.match(entry.sourceReferences.questionPaper.fileHash, /^[a-f0-9]{64}$/);
    assert.match(entry.sourceReferences.markScheme.fileHash, /^[a-f0-9]{64}$/);
  }
});

test("retrieval schema keeps canonical provenance and multimodal assets supplemental", () => {
  assert.equal(schema.properties.provenance.properties.derivationMode.const, "READ_ONLY_DETERMINISTIC_PROJECTION");
  assert.equal(schema.properties.multimodal.properties.ocrTextRelationship.const, "SUPPLEMENTAL_NEVER_REPLACES_CANONICAL_TEXT");
  assert.deepEqual(schema.properties.sourceReferences.required, ["questionPaper", "markScheme"]);
});

test("offline keyword retriever is deterministic and supports metadata filters", () => {
  const records = [
    { identity: { questionId: "Q2", syllabusId: "0478", component: "12" }, content: { questionText: "binary hexadecimal conversion", markSchemeText: null }, metadata: { topic: null, knowledgePoints: [] } },
    { identity: { questionId: "Q1", syllabusId: "0478", component: "11" }, content: { questionText: "binary representation", markSchemeText: null }, metadata: { topic: null, knowledgePoints: [] } }
  ];
  assert.deepEqual(retrieve(records, "binary hexadecimal").map((item) => item.questionId), ["Q2", "Q1"]);
  assert.deepEqual(retrieve(records, "binary", { filters: { component: "11" } }).map((item) => item.questionId), ["Q1"]);
  assert.deepEqual(retrieve(records, "binary hexadecimal"), retrieve(records, "binary hexadecimal"));
});

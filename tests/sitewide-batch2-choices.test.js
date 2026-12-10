"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { compileBatch2ChoicePatches } = require("../src/ingestion/sitewideBatch2Choices");
const evidence = require("../src/ingestion/sitewideBatch2ChoiceEvidence.json");
const fixtures = require("./fixtures/sitewide-batch2-choices.json");

function fixture([questionId, url, cue, limit, optionCounts, rows]) {
  const rootId = questionId.match(/^.+?-Q\d+/)[0];
  const [page, fileHash] = evidence[questionId];
  const scope = {
    questionId, marks: limit, prompt: cue[0], physicalPages: [page],
    markScheme: {
      status: "MAPPED",
      entries: [{ id: "fixture", sourcePages: [1], answerText: ["Fixture scoring criteria"] }],
    },
  };
  const common = { leafId: questionId, scope: "leaf", page };
  function text([text, [xMin, yMin, xMax, yMax], sourceSpanIds]) {
    return { ...common, type: "text", text, bbox: { xMin, yMin, xMax, yMax }, sourceSpanIds };
  }
  return {
    record: {
      identity: { questionId: rootId },
      content: { subQuestionStructure: rootId === questionId ? [scope] : [{ questionId: rootId }, scope] },
      sourceReferences: { questionPaper: { fileHash, pages: [page], url }, markScheme: { pages: [1] } },
    },
    prior: { renderedFlow: { question: [
      { ...common, type: "text", text: "Common introduction" },
      text(cue),
      ...rows.map(text),
      { ...common, type: "response", responseType: "choice_area", areaId: questionId + "::choice-area-1", bbox: null },
      { ...common, type: "text", text: "Following printed material" },
    ] } },
    questionId, scope, page, limit, optionCounts, rows,
  };
}

test("all 15 circle areas recover physical PDF word groups at their original location", async () => {
  assert.deepEqual(fixtures.map(row => row[0]).sort(), Object.keys(evidence).sort());
  let totalOptions = 0;
  for (const row of fixtures) {
    const { record, prior, questionId, page, limit, optionCounts, rows } = fixture(row);
    const { patches: [patch] } = await compileBatch2ChoicePatches(record, prior);
    assert.equal(patch.kind, "word-choice");
    assert.equal(patch.scopeId, questionId);
    assert.equal(patch.page, page);
    const original = prior.renderedFlow.question;
    assert.deepEqual(patch.remove, [...original.keys()].slice(2, -1));
    assert.equal(patch.at, 2);
    assert.deepEqual(patch.structures, []);
    const [group] = patch.items;
    assert.equal(group.type, "choiceGroup");
    assert.equal(group.selectionPresentation, "circle");
    assert.equal(group.areaId, original.at(-2).areaId);
    assert.equal(group.selectionLimit, limit);
    assert.equal(group.options.length, optionCounts.reduce((a, b) => a + b, 0));
    for (const [index, count] of optionCounts.entries()) {
      const line = group.options.filter(option => option.row === index);
      assert.equal(line.length, count);
      assert.equal(line.map(option => option.text).join(" "), rows[index][0]);
      assert.deepEqual(line.flatMap(option => option.sourceSpanIds), rows[index][2]);
      assert.ok(line.slice(1).every((item, i) => item.bbox.xMin > line[i].bbox.xMax + 16));
    }
    if (questionId === "0478-M25-QP-12-Q3-A") {
      assert.deepEqual(group.options.slice(0, 3).map(option => option.text),
        ["accumulator", "arithmetic register", "binary counter"]);
    }
    totalOptions += group.options.length;
  }
  assert.equal(totalOptions, 125);
});

test("circle recovery rejects an altered PDF, page, response ownership or cue", async () => {
  let state = fixture(fixtures[0]);
  state.record.sourceReferences.questionPaper.fileHash = "0".repeat(64);
  await assert.rejects(compileBatch2ChoicePatches(state.record, state.prior), /source PDF/);
  state = fixture(fixtures[0]);
  state.scope.physicalPages = [state.page + 1];
  await assert.rejects(compileBatch2ChoicePatches(state.record, state.prior), /physical page/);
  state = fixture(fixtures[0]);
  state.prior.renderedFlow.question[2].leafId += "-OTHER";
  await assert.rejects(compileBatch2ChoicePatches(state.record, state.prior), /another scope/);
  state = fixture(fixtures[0]);
  state.prior.renderedFlow.question[1].text = state.prior.renderedFlow.question[1].text.replace("three", "one");
  await assert.rejects(compileBatch2ChoicePatches(state.record, state.prior), /physical PDF instruction/);
});

test("withdrawn and Batch 1 parity scopes are outside circle recovery", async () => {
  for (const questionId of ["0478-S23-QP-22-Q5", "9618-W25-QP-12-Q6"]) {
    const result = await compileBatch2ChoicePatches({ identity: { questionId }, sourceReferences: {} }, null);
    assert.deepEqual(result.patches, []);
  }
});

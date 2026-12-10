"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { compileBatch1FigurePatches } = require("../src/ingestion/sitewideBatch1Figures");
const fixtures = require("./fixtures/sitewide-batch1-figures.json");

function crop(negotiated, proof) {
  negotiated.push(proof);
  const assetSha256 = createHash("sha256").update(JSON.stringify(proof)).digest("hex");
  return { visualAsset: "crops/" + assetSha256 + ".png", assetSha256 };
}

async function compile(questionId) {
  const { record, prior } = structuredClone(fixtures[questionId]);
  const crops = [];
  const patches = await compileBatch1FigurePatches(record, prior, { writeCrop: proof => crop(crops, proof) });
  return { prior, crops, patches };
}

test("a diagram boundary excludes option text and the original four single-choice IDs are kept", async () => {
  const { prior, crops, patches } = await compile("0478-S24-QP-23-Q1");
  const [figure, choice] = patches;
  assert.equal(crops.length, 1);
  assert.deepEqual(crops[0].geometry.bbox, [181.8, 82, 286, 121]);
  assert.deepEqual(figure.structures[0].nativeSourceText, []);
  assert.equal(figure.structures[0].nativePdfDrawingIndexes.length, 10);
  const oldChoices = prior.renderedFlow.question[3];
  const newChoices = choice.items[0];
  assert.equal(newChoices.selectionLimit, 1);
  assert.equal(newChoices.areaId, oldChoices.areaId);
  assert.deepEqual(newChoices.options.map(option => option.optionId), oldChoices.options.map(option => option.optionId));
  assert.deepEqual(newChoices.options.map(option => option.text), [
    "A represents a subroutine.", "B represents a decision.",
    "C represents an input/output.", "D represents a terminator.",
  ]);
});

test("all three URL brackets and answer labels use original geometry and exact draft IDs", async () => {
  const { prior, patches } = await compile("0478-W25-QP-12-Q6");
  const [figure, answer] = patches;
  assert.deepEqual(figure.structures[0].nativeSourceText, ["https://www.cieclothes.com/index.html", "a", "b", "c"]);
  assert.equal(figure.structures[0].nativePdfDrawingIndexes.length, 13);
  assert.deepEqual(answer.items[0].parts.filter(part => part.type === "text").map(part => part.text), ["a", "b", "c"]);
  const ids = item => item.parts.filter(part => part.type === "response").map(part => part.areaId);
  assert.deepEqual(ids(answer.items[0]), ids(prior.renderedFlow.question[5]));
});

test("printed logic chart, label fields and flowchart rows are separately bound", async () => {
  const latch = await compile("9618-W22-QP-32-Q8");
  const [latchDrawing] = latch.patches[0].items;
  assert.equal(latchDrawing.type, "drawingResponse");
  assert.deepEqual(latchDrawing.responseFields.map(field => field.areaId),
    latch.prior.renderedFlow.question.slice(3, 5).map(field => field.areaId));
  assert.ok(latchDrawing.responseFields.every(field => field.draftKind === "line" && !field.multiline));
  const flowchart = await compile("0478-W19-QP-23-Q6");
  const [canvas] = flowchart.patches[0].items;
  assert.equal(canvas.areaId, flowchart.prior.renderedFlow.question[2].areaId);
  assert.equal(canvas.responseFields.length, 4);
  assert.ok(canvas.responseFields.every((field, index) => field.multiline && field.draftKind === "blank" &&
    field.areaId.endsWith("description-" + (index + 1))));
  assert.ok(canvas.responseFields.every((field, index, rows) => !index || field.bbox.yMin > rows[index - 1].bbox.yMax));
  const chart = await compile("9618-W23-QP-22-Q7");
  assert.equal(chart.patches[0].items[0].retainedTextAreaId, chart.prior.renderedFlow.question[7].areaId);
});

test("empty native drawing regions use a blank canvas and do not lose the gate name input", async () => {
  const { crops, patches } = await compile("9618-W21-QP-11-Q3");
  assert.equal(crops.length, 0);
  assert.equal(patches[0].items[0].parts[1].label, "Logic gate");
  assert.equal(patches[1].items[0].text, "Symbol:");
  assert.equal(patches[1].items[1].type, "drawingResponse");
  assert.equal(patches[1].structures[0].visualAsset, undefined);
});

test("edited placements and source geometry cannot silently change figure patches", async () => {
  const { record, prior } = structuredClone(fixtures["0478-S24-QP-23-Q1"]);
  const options = { writeCrop: proof => crop([], proof) };
  prior.renderedFlow.question[3].selectionLimit = 2;
  await assert.rejects(compileBatch1FigurePatches(record, prior, options), /prior figure placement changed/);
  const source = structuredClone(fixtures["0478-S24-QP-23-Q1"]);
  await assert.rejects(compileBatch1FigurePatches(source.record, source.prior, {
    ...options, inspectSource: async () => [{ lines: [], drawings: [] }, { lines: [], drawings: [] }],
  }), /Native Batch 1 figure or text evidence changed/);
});

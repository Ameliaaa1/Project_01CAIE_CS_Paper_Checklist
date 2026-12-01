const assert = require("node:assert/strict");
const { stabilizeChildIds } = require("../src/ingestion/childIdStabilization");

const result = stabilizeChildIds({
  questionId: "9618-2099-MJ-21-Q1",
  oldChildren: [
    { id: "9618-2099-MJ-21-Q1-A", sectionPath: ["1", "a"], marks: 4, questionText: "Part A", pageStart: 2, pageEnd: 2 },
    { id: "9618-2099-MJ-21-Q1-A-I", sectionPath: ["1", "a", "i"], marks: 1, questionText: "State why names are unsuitable", pageStart: 3, pageEnd: 3 }
  ],
  newChildren: [
    { id: "9618-2099-MJ-21-Q1-A", hierarchyPath: ["a"], marks: 4, text: "Part A", sourcePages: [2] },
    { id: "9618-2099-MJ-21-Q1-C-I", hierarchyPath: ["c", "i"], marks: 1, text: "State why names are unsuitable", sourcePages: [3] }
  ]
});
assert.equal(result.status, "PASS");
assert.deepEqual(result.unchangedIds, ["9618-2099-MJ-21-Q1-A"]);
assert.equal(result.migrations[0].newChildId, "9618-2099-MJ-21-Q1-C-I");
assert.equal(result.migrations[0].migrationType, "HIERARCHY_CORRECTION");
assert.deepEqual(result.unmappedOldIds, []);
assert.deepEqual(result.duplicateNewIds, []);

process.stdout.write("child ID stabilization tests passed\n");

"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildQuestionSectionIndex, sectionIndexProjection } = require("../src/retrieval/questionSectionIndex");

const syllabusId = "caie-igcse-0478";
const questionId = "0478-M99-QP-22-Q8";
const paperId = "0478-M99-QP-22-QP";
const hash = "a".repeat(64);
const source = { questionIndexSha256: hash };
const curriculum = { [syllabusId]: { papers: { paper2: [
  { sections: [{ code: "7.3" }, { code: "8.3" }] },
] } } };
const sectionKey = syllabusId + ":paper2:7.3";

function build(prompt, { withdrawn = false, identityHash = hash } = {}) {
  const part = {
    kind: "QUESTION", questionId, prompt, physicalPages: [10], markScheme: {
      assessmentStatus: withdrawn ? "WITHDRAWN_BY_SCHEME" : "ASSESSED",
      entries: [],
    },
  };
  const record = {
    identity: { questionId, syllabusId, syllabusCode: "0478", component: "22", paperId },
    sourceReferences: { questionPaper: { paperId, fileHash: identityHash, pages: [10] } },
    content: { questionText: prompt, subQuestionStructure: [part] },
    provenance: { canonicalRecordId: questionId, canonicalSourceSha256: hash },
  };
  return buildQuestionSectionIndex([record], { queries: [] }, curriculum, source);
}

test("Checklist projection contains only question and scope IDs from a source-bound match", () => {
  const index = build("Complete the trace table.");
  assert.equal(index.summary.mapped, 1);
  assert.equal(index.records[0].mappings[0].basis, "DISTINCTIVE_PRINTED_PROMPT_TERM");
  assert.equal(index.records[0].mappings[0].scopePromptSha256.length, 64);
  assert.deepEqual(sectionIndexProjection(index).sections[sectionKey], [{ questionId, scopeId: questionId }]);
  assert.doesNotMatch(JSON.stringify(sectionIndexProjection(index)), /[a-f0-9]{64}|trace table|excerpt/);
});

test("uncertain evidence and withdrawal keep an explicit private row and no public link", () => {
  const ambiguous = build("Use a text file to record the trace table.");
  assert.equal(ambiguous.records[0].status, "UNMAPPED");
  assert.equal(ambiguous.summary.unmapped, 1);
  assert.deepEqual(Object.keys(sectionIndexProjection(ambiguous).sections), []);

  const withdrawn = build("Complete the trace table.", { withdrawn: true });
  assert.equal(withdrawn.records[0].status, "WITHDRAWN");
  assert.equal(withdrawn.summary.withdrawn, 1);
  assert.deepEqual(Object.keys(sectionIndexProjection(withdrawn).sections), []);
});

test("invalid source digests and cross-question scope projection fail closed", () => {
  assert.throws(() => build("Complete the trace table.", { identityHash: "wrong" }), /identity is unverifiable/);
  const index = build("Complete the trace table.");
  index.records[0].mappings[0].scopeId = "0478-M24-QP-22-Q9";
  assert.throws(() => sectionIndexProjection(index), /invalid question section mapping/i);
});

test("local candidate requires both exact bytes and the canonical question source", async () => {
  const fs = require("node:fs/promises");
  const os = require("node:os");
  const path = require("node:path");
  const { FORMAT, digest, jsonDigest, presentationBinding, loadPhaseBCandidate } = require("../src/retrieval/phaseBCandidate");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "paperlens-ui-candidate-"));
  try {
    const printed = { type: "text", text: "Complete the trace table." };
    const response = { type: "response", areaId: questionId + "::trace-1" };
    const figure = { type: "figure", nodeId: questionId + "::figure-1" };
    const frozenFlow = { version: 1, preRelease: [], question: [printed, response, figure] };
    const derivedFlow = { ...frozenFlow, question: [{ ...printed, indentRatio: 0 }, response, figure] };
    const identity = { questionId, syllabusId, syllabusCode: "0478", component: "22", paperId };
    const sourceReferences = { questionPaper: { paperId, fileHash: hash, pages: [10] } };
    const record = {
      identity, sourceReferences,
      content: { questionText: printed.text, subQuestionStructure: [{
        kind: "QUESTION", questionId, marks: 1, physicalPages: [10], prompt: printed.text,
        formalIrSha256: hash, renderedFlow: frozenFlow,
      }, {
        kind: "LEAF", questionId: questionId + "-A", prompt: printed.text, marks: 1, physicalPages: [10],
        markScheme: { assessmentStatus: "ASSESSED", entries: [] },
      }] },
      provenance: { canonicalRecordId: questionId, canonicalSourceSha256: hash },
    };
    const indexSource = { ...source, retrievalRecordsSha256: hash, phase2BaselineSha256: hash };
    const sectionSource = {
      ...indexSource, baselineSha256: hash,
      curriculumSha256: digest(await fs.readFile(require.resolve("../public/assets/paperlens-data"))),
      benchmarkSha256: digest(await fs.readFile(require.resolve("../data/phase2-retrieval-benchmark.json"))),
    };
    const sectionIndex = buildQuestionSectionIndex([record], { queries: [] }, curriculum, sectionSource);
    const row = sectionIndex.records[0];
    const index = {
      manifest: { source: indexSource, summary: { questions: 1 } },
      getQuestion: id => id === questionId ? { record } : null,
    };
    async function writeCandidate(binding, presentation = derivedFlow) {
      const files = {};
      const inputs = {
        "presentation.json": { rows: [{ binding, renderedFlow: presentation }] },
        "presentation-audit.json": { status: "PASS", questionCount: 1, changes: [{
          questionId, baseFlowSha256: binding.frozenFlowSha256, derivedFlowSha256: jsonDigest(presentation),
        }] },
        "question-sections.json": sectionIndex,
      };
      for (const [name, value] of Object.entries(inputs)) {
        const bytes = Buffer.from(JSON.stringify(value));
        await fs.writeFile(path.join(directory, name), bytes);
        files[name] = { bytes: bytes.length, sha256: digest(bytes) };
      }
      const manifest = Buffer.from(JSON.stringify({
        format: FORMAT, frozenSource: indexSource, questionCount: 1, presentationCount: 1, files,
      }));
      await fs.writeFile(path.join(directory, "manifest.json"), manifest);
      return digest(manifest);
    }
    const binding = presentationBinding(record);
    const manifestSha256 = await writeCandidate(binding);
    const candidate = await loadPhaseBCandidate({ directory, manifestSha256, index });
    assert.deepEqual(candidate.renderedFlowFor(record), derivedFlow);
    assert.deepEqual(candidate.sectionKeysFor(questionId, questionId), [sectionKey]);
    await assert.rejects(loadPhaseBCandidate({ directory, manifestSha256: "b".repeat(64), index }), /manifest SHA-256 mismatch/);
    await fs.appendFile(path.join(directory, "presentation.json"), "\n");
    await assert.rejects(loadPhaseBCandidate({ directory, manifestSha256, index }), /file binding failed/);
    const wrongSource = await writeCandidate({ ...binding, frozenFlowSha256: "b".repeat(64) });
    await assert.rejects(loadPhaseBCandidate({ directory, manifestSha256: wrongSource, index }), /presentation source mismatch/);
    const changedControl = await writeCandidate(binding, {
      ...derivedFlow, question: [printed, { ...response, areaId: questionId + "::trace-2" }, figure],
    });
    await assert.rejects(loadPhaseBCandidate({ directory, manifestSha256: changedControl, index }), /protected presentation content/);
    const wrongOwner = await writeCandidate(binding, {
      ...derivedFlow, question: [printed, { type: "code", leafId: questionId + "-A", lines: [{ parts: [response] }] }, figure],
    });
    await assert.rejects(loadPhaseBCandidate({ directory, manifestSha256: wrongOwner, index }), /protected presentation content/);
    const missingFigure = await writeCandidate(binding, { ...derivedFlow, question: [printed, response] });
    await assert.rejects(loadPhaseBCandidate({ directory, manifestSha256: missingFigure, index }), /protected presentation content/);
    row.mappings[0].sectionKey = syllabusId + ":paper2:8.3";
    const fabricatedSection = await writeCandidate(binding);
    await assert.rejects(loadPhaseBCandidate({ directory, manifestSha256: fabricatedSection, index }), /chapter mappings differ/);
    row.mappings[0].sectionKey = sectionKey;
    delete row.mappings[0].scopePromptSha256;
    const unboundSection = await writeCandidate(binding);
    await assert.rejects(loadPhaseBCandidate({ directory, manifestSha256: unboundSection, index }), /chapter mappings differ/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

const { buildStudySections, studyTopics, variantKey } = require("../src/retrieval/studySections");
const { searchStudyFinder, sectionIntent } = require("../src/retrieval/studyFinder");
const checklistTopics = studyTopics(require("../public/assets/paperlens-data").syllabusChecklists);

test("Finder resolves all 75 checklist titles, their printed numbers and scoped aliases without conflating papers", () => {
  const candidate = { topics: checklistTopics };
  assert.equal(candidate.topics.length, 75);
  for (const topic of candidate.topics) {
    const filters = { syllabusIds: [topic.syllabusId], paperNumbers: [topic.paperNumber] };
    for (const input of [topic.title, topic.code, topic.code + " " + topic.title]) {
      assert.equal(sectionIntent(candidate, input, filters).topic?.key, topic.key, input);
    }
  }
  const ambiguous = sectionIntent(candidate, "9618-19.1", {});
  assert.equal(ambiguous.suggestions.length, 2);
  for (const { query, sectionKey } of ambiguous.suggestions) {
    assert.equal(sectionIntent(candidate, query, {}).topic.key, sectionKey);
  }
  assert.equal(sectionIntent(candidate, "CPU-architecture", {}).topic.code, "9618-4.1");
  assert.equal(sectionIntent(candidate, "File-handling", {}).topic.code, "8.3");
  assert.deepEqual(sectionIntent(candidate, "0478 P2 8.3", { paperNumbers: [3] }).suggestions, []);
  assert.equal(sectionIntent(candidate, "2's complement", {}), null);
  assert.equal(sectionIntent(null, "file handling", {}), null);
});

test("Section evidence is local to the assessment scope and requires consistent QP and MS provenance", () => {
  const id = questionId + "-B";
  const part = {
    questionId: id, marks: 2, prompt: "Identify the variable data type.", physicalPages: [10],
    markScheme: {
      status: "MAPPED", marks: 2, questionId: id, entryIds: ["row"],
      entries: [{ id: "row", marks: 2, assessmentStatus: "ASSESSED", sourcePages: [4], answerText: ["INTEGER"] }]
    }
  };
  const structure = {
    identity: { questionId, component: "22", syllabusId, paperId },
    sourceReferences: {
      questionPaper: { paperId, pages: [10], fileHash: hash },
      markScheme: { paperId: paperId.replace(/-QP$/, "-MS"), pages: [4], fileHash: "b".repeat(64) }
    },
    content: { subQuestionStructure: [{ questionId }, part] }
  };
  const fixed = build("Give an answer.");
  const inspect = () => buildStudySections(fixed, { getQuestion: () => ({ record: structure }) },
    require("../public/assets/paperlens-data").syllabusChecklists);
  const key = syllabusId + ":paper2:8.1";
  const result = inspect();
  assert.equal(result.studyScopeFor(id).primarySectionKey, key);
  assert.deepEqual(result.sections[key], [{ questionId, scopeId: id, primary: true, variantKey: variantKey(part) }]);
  assert.equal(result.records[0].mappings[0].markScheme.entryId, "row");
  assert.equal(fixed.records[0].mappings.length, 0);
  for (const [target, property, mismatch] of [
    [part, "physicalPages", [11]], [part, "marks", 3], [part.markScheme, "questionId", questionId + "-A"],
    [part.markScheme.entries[0], "sourcePages", [3]], [part.markScheme.entries[0], "answerText", ["no answer"]],
    [structure.sourceReferences.questionPaper, "fileHash", "invalid"],
    [structure.sourceReferences.markScheme, "paperId", "unrelated"], [part, "prompt", "Give a reason."]
  ]) {
    const original = target[property];
    target[property] = mismatch;
    assert.equal(inspect().studyScopeFor(id).primarySectionKey, undefined, property);
    target[property] = original;
  }
});

test("Title searches cap distinct questions, skip withdrawn scopes and keep variant/context and operator boundaries", async () => {
  const prompt = "Write the value of the result for x + y in this case.";
  const part = { questionId, prompt, marks: 2 };
  const parallel = { ...part, questionId: questionId.replace("22-Q", "23-Q") };
  assert.equal(variantKey(part), variantKey(parallel));
  assert.notEqual(variantKey(part), variantKey({ ...parallel, prompt: prompt.replace("+", "-") }));
  assert.notEqual(variantKey(part), variantKey({ ...parallel, context: "Different data." }));
  const rows = Array.from({ length: 14 }, (_, i) => ({
    questionId: String(i), scopeId: String(i), primary: true, variantKey: i <= 2 ? "same" : String(i)
  }));
  const candidate = { topics: checklistTopics, sections: { [sectionKey]: rows } };
  const index = {
    getQuestion: id => ({ withdrawn: id === "0", record: {
      identity: { questionId: id, component: "22", syllabusId }, content: { subQuestionStructure: [] }
    } }),
    searchDiscovery: () => ({ matches: [], recommendations: [] })
  };
  const run = query => searchStudyFinder(index, candidate, query, { limit: 10, filters: {} });
  const found = await run("0478 7.3");
  assert.equal(found.matches.length, 10);
  assert.equal(found.truncated, true);
  assert.deepEqual(found.matches.map(row => row.scopeId), ["1", "3", "4", "5", "6", "7", "8", "9", "10", "11"]);
  const uncertain = await run("9618 19.1");
  assert.equal(uncertain.suggestedSections.length, 2);
  assert.equal(uncertain.matches.length, 0);
  assert.deepEqual(await run("zz-no-such-study-topic-418"), { matches: [], recommendations: [] });
});

test("The Finder only prioritizes action prompts for the corresponding tasks", async () => {
  const candidate = { topics: checklistTopics };
  const index = { searchDiscovery: (query, options) => ({ matches: [], recommendations: [], ...options }) };
  const search = query => searchStudyFinder(index, candidate, query, { limit: 10, filters: {} });
  for (const query of ["purpose of a trace table", "define declarative programming", "largest file size"]) {
    assert.equal((await search(query)).promptPriority, undefined);
  }
  const record = prompt => ({ content: { subQuestionStructure: [{ prompt }] } });
  for (const [query, prompt] of [
    ["complete a trace table", "Complete the trace table by hand."],
    ["write declarative rules", "Write two clauses."],
    ["find largest in array", "Find the highest number in the array."],
    ["monitor with sensors", "Describe how the microprocessor uses a sensor."]
  ]) {
    const { promptPriority } = await search(query);
    assert.equal(promptPriority(record(prompt)), 2);
    assert.equal(promptPriority(record("Name a computer device.")), 0);
  }
  const monitor = await search("measure temperature with sensors");
  assert.ok(monitor.promptPriority(record("A sensor detects movement. Describe how the microprocessor uses it.")) >
    monitor.promptPriority(record("Name a sensor used in this system.")));
  const scoped = await search("9618 P3 k-map");
  assert.deepEqual(scoped.filters, { syllabusIds: ["caie-as-a-level-9618"], paperNumbers: [3] });
});

test("Matching distractors and names of called functions do not establish the assessed topic", () => {
  const { collectEvidence } = require("../src/retrieval/studySections");
  const scope = {
    questionId, marks: 1, physicalPages: [10],
    markScheme: {
      status: "MAPPED", marks: 1, questionId, entryIds: ["row"],
      entries: [{ id: "row", marks: 1, assessmentStatus: "ASSESSED", sourcePages: [4],
        answerText: ["Design the algorithm using pseudocode to plan the solution."] }]
    }
  };
  const record = {
    identity: { questionId, paperId },
    sourceReferences: {
      questionPaper: { paperId, pages: [10], fileHash: hash },
      markScheme: { paperId: paperId.replace(/-QP$/, "-MS"), pages: [4], fileHash: hash }
    }
  };
  scope.prompt = "Development life cycle stages. Draw one line from each stage to a description. Write pseudocode.";
  const topics = checklistTopics.filter(item => item.syllabusId === syllabusId && item.paperNumber === 2);
  assert.deepEqual(collectEvidence(record, scope, topics).map(item => item.sectionKey), [syllabusId + ":paper2:7.1"]);
  scope.prompt = "Call RecursiveSum() with the array as a parameter.";
  scope.markScheme.entries[0].answerText = ["Calling RecursiveSum and displaying the return value"];
  assert.deepEqual(collectEvidence(record, scope, checklistTopics.filter(item => item.paperNumber === 4)), []);
});

test("built-in expression exercises do not prove subroutine implementation", () => {
  const { collectEvidence } = require("../src/retrieval/studySections");
  const scope = {
    questionId, marks: 1, physicalPages: [10],
    prompt: "Complete the pseudocode expressions using built-in functions.",
    markScheme: {
      status: "MAPPED", marks: 1, questionId, entryIds: ["row"],
      entries: [{ id: "row", marks: 1, assessmentStatus: "ASSESSED", sourcePages: [4],
        answerText: ["MID(Word, 2, 4) Function names must match."] }]
    }
  };
  const record = { identity: { questionId, paperId }, sourceReferences: {
    questionPaper: { paperId, pages: [10], fileHash: hash },
    markScheme: { paperId: paperId.replace(/-QP$/, "-MS"), pages: [4], fileHash: hash }
  } };
  const topics = checklistTopics.filter(t => t.syllabusCode === "9618" && t.paperNumber === 2);
  assert.deepEqual(collectEvidence(record, scope, topics).map(item => item.sectionKey),
    ["caie-as-a-level-9618:paper2:9618-11.3"]);
});

test("compound Finder queries require topic evidence, not just a shared generic word", () => {
  const { createQueryVocabulary } = require("../src/retrieval/queryVocabulary");
  const vocabulary = createQueryVocabulary(new Map(), []);
  const accepts = (query, questionText, markSchemeText = "") => {
    const { groups, concept } = vocabulary.resolve(query);
    return vocabulary.matchesGroups({ content: { questionText, markSchemeText } }, groups, concept);
  };
  for (const [query, unrelated, related] of [
    ["Explain address buses", "Explain a bus topology", "The address bus carries the address"],
    ["An embedded system", "Operating system functions", "Embedded controller"],
    ["Calculate check digits", "Use a range check on numeric data", "Validate the check digit"],
    ["Find the maximum value in an array", "Use an array. Max 8 marks. Maximum of five entries.", "Identify the highest number"],
    ["Bubble sort", "Set the Sort column to ascending", "Swap adjacent values"],
    ["A subroutine that calls itself", "Define a procedure", "Use recursion"],
    ["Digital signatures", "Packet switching", "Validate the digital signature"]
  ]) {
    assert.equal(accepts(query, unrelated), false, query);
    assert.equal(accepts(query, related), true, query);
    assert.equal(accepts(query, "Describe this process.", related), true, query);
  }
  assert.equal(accepts("address bus or embedded system", "An embedded system"), true);
  assert.equal(accepts("address bus", "address", "bus topology"), false);
});

const decisions = require("../src/retrieval/studySectionDecisions.json").decisions;
test("review records preserve distinct provenance and single primary order", () => {
  const entries = Object.values(decisions);
  assert.equal(entries.length, 193);
  assert.equal(new Set(entries.map(item => item.id)).size, entries.length);
  assert.equal(entries.filter(item => item.source === "HUMAN_CONFIRMED").length, 58);
  assert.equal(entries.filter(item => item.source === "AI_PRELIMINARY").length, 135);
  for (const [scope, item] of Object.entries(decisions)) {
    assert.match(item.sha256, /^[a-f0-9]{64}$/);
    assert.ok(item.keys.length > 0 && new Set(item.keys).size === item.keys.length);
    for (const key of item.keys) assert.ok(checklistTopics.some(topic =>
      topic.key === key && scope.startsWith(topic.syllabusCode + "-") &&
      scope.includes("-QP-" + topic.paperNumber)), scope);
  }
  assert.deepEqual(decisions["9618-S24-QP-21-Q6-B"].keys.map(key => key.split("-").pop()), ["11.1", "9.3"]);
});

if (require("node:fs").existsSync(require("node:path").resolve(__dirname, "../generated/phase-b-overlay/question-sections.json"))) {
  test("all reviewed links reproduce from verified evidence and fail closed on drift", async () => {
    const index = await require("../src/retrieval/productionRagIndex").loadProductionRagIndex();
    const base = require("../generated/phase-b-overlay/question-sections.json");
    const syllabus = require("../public/assets/paperlens-data").syllabusChecklists;
    const result = buildStudySections(base, index, syllabus);
    for (const [scope, item] of Object.entries(decisions)) {
      assert.deepEqual(result.studyScopeFor(scope).sectionKeys, item.keys, scope);
      assert.equal(result.studyScopeFor(scope).primarySectionKey, item.keys[0]);
    }
    const scope = "0478-S19-QP-11-Q3";
    const row = base.records.find(r => r.questionId === scope);
    for (const mutate of [
      record => { record.sourceReferences.markScheme.fileHash = "a".repeat(64); },
      record => { record.content.subQuestionStructure[0].prompt += " "; },
      record => { record.content.subQuestionStructure[0].markScheme.entries[0].answerText.push(" "); }
    ]) {
      const question = index.getQuestion(scope);
      mutate(question.record);
      const drift = buildStudySections({ ...base, records: [row] }, { getQuestion: () => question }, syllabus);
      assert.deepEqual(drift.studyScopeFor(scope).sectionKeys, []);
    }
  });
}

test("Finder task evidence requires the requested action in the same part", async () => {
  const index = { searchDiscovery: (_, options) => ({ matches: [], recommendations: [], ...options }) };
  const match = async query => (await searchStudyFinder(index, { topics: [] }, query, { filters: {}, limit: 10 })).taskMatch;
  for (const [query, relevant, distractor] of [
    ["database primary key", "Explain the purpose of a primary key.", "Choose a primary key from the table."],
    ["write declarative queries", "Write a goal to find matching records.", "Describe a declarative language."],
    ["read a file and handle exceptions", "Read the file using exception handling.", "Read this file."],
    ["find a value in a binary tree", "Search this tree for the specified key.", "Insert a node in this tree."],
    ["describe the address bus", "Describe the role of the address bus.", "Tick the address bus."]
  ]) {
    const prefers = await match(query);
    assert.equal(prefers({ prompt: relevant }), true);
    assert.equal(prefers({ prompt: distractor, context: relevant }), false);
  }
  assert.equal(await match("primary key or foreign key"), undefined);
  const trace = await match("trace a CASE statement");
  assert.equal(trace({ prompt: "Fill in the trace table.", context: "CASE OF Choice" }), true);
  assert.equal(!!trace({ prompt: "Fill in the trace table.", context: "FOR i" }), false);
});

if (require("node:fs").existsSync(require("node:path").resolve(__dirname, "../generated/phase-b-overlay/question-sections.json"))) {
  test("supplement binds every scope to its paper, ordered evidence and exact QP/MS content", async () => {
    const supplement = require("../src/retrieval/studySectionSupplement.json");
    const index = await require("../src/retrieval/productionRagIndex").loadProductionRagIndex();
    const base = require("../generated/phase-b-overlay/question-sections.json");
    const syllabus = require("../public/assets/paperlens-data").syllabusChecklists;
    const cases = Object.entries(supplement);
    assert.equal(cases.length, 1897);
    assert.equal(new Set(cases.map(([, item]) => item.id)).size, cases.length);
    const observed = new Set();
    const study = buildStudySections(base, index, syllabus, ({ row, part, candidates, original, selected, hold, profile }) => {
      const item = supplement[part.questionId];
      if (!item) return;
      observed.add(part.questionId);
      assert.equal(original.length + candidates.length, 0);
      assert.equal(item.hold, hold, part.questionId);
      const legacy = item.policy === "0478_LEGACY_LOGIC";
      const keys = legacy ? [syllabusId + ":paper2:10"] :
        (item.codes || []).map(code => [row.syllabusId, row.paperKey, code].join(":"));
      assert.ok(hold || keys.length > 0);
      assert.deepEqual(profile.sectionKeys, keys, part.questionId);
      assert.equal(profile.primarySectionKey, keys[0], part.questionId);
      assert.ok(selected.every(link => link.basis === (legacy ? "HUMAN_POLICY" : "AI_PRELIMINARY") && link.evidenceSha256 === item.sha256));
      assert.ok(!decisions[part.questionId]);
    });
    assert.equal(observed.size, cases.length);
    const key = syllabusId + ":paper2:10";
    const legacy = study.sections[key].filter(item => item.studyPaperNumber === 2);
    assert.equal(legacy.length, 63);
    assert.equal(new Set(legacy.map(row => row.questionId)).size, 28);
    for (const row of legacy) {
      assert.match(row.scopeId, /^0478-[MSW](19|2[012])-QP-1/);
      assert.equal(index.getQuestion(row.scopeId).record.identity.component[0], "1");
      assert.deepEqual(study.studyScopeFor(row.scopeId).sectionKeys, [key]);
    }
    const target = "0478-M19-QP-12-Q5-A";
    const sectionRows = study.sections[key];
    assert.equal(index.getSectionQuestion(sectionRows, target, target).scopeId, target);
    const search = (query, paper) => searchStudyFinder(index, study, query, {
      sectionRows, sectionKey: key, filters: { syllabusIds: [syllabusId], paperNumbers: [paper] }, limit: 100
    });
    for (const query of ["0478 P2 10", "logic circuit"]) {
      assert.ok((await search(query, 2)).matches.some(hit => hit.scopeId === target), query);
      assert.equal((await search(query, 1)).matches.length, 0, query);
    }
    const original = index.getQuestion(target);
    const changed = original.record.content.subQuestionStructure.find(part => part.questionId === target);
    changed.markScheme.entries[0].answerText.push("changed");
    const root = base.records.find(entry => entry.questionId === original.record.identity.questionId);
    const rejected = buildStudySections({ ...base, records: [root] }, { getQuestion: () => original }, syllabus);
    assert.deepEqual(rejected.studyScopeFor(target).sectionKeys, []);
    const scope = "0478-S25-QP-21-Q11";
    const row = base.records.find(entry => entry.questionId === scope);
    for (const change of [
      record => { record.sourceReferences.questionPaper.fileHash = "1".repeat(64); },
      record => { record.content.subQuestionStructure[0].markScheme.entries[1].marks = 1; },
      record => { record.content.subQuestionStructure[0].markScheme.entries[0].answerText.push("changed"); }
    ]) {
      const question = index.getQuestion(scope);
      change(question.record);
      const drift = buildStudySections({ ...base, records: [row] }, { getQuestion: () => question }, syllabus);
      assert.deepEqual(drift.studyScopeFor(scope).sectionKeys, []);
    }

    const withdrawn = "0478-S25-QP-22-Q10";
    const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");
    const found = index.getQuestion(withdrawn);
    assert.equal(found.withdrawn, true);
    assert.match(found.officialNotice, /removed from the question paper/);
    assert.equal(found.record.content.subQuestionStructure[0].markScheme.entries[0].assessmentStatus, "ASSESSED");
    assert.equal(study.studyScopeFor(withdrawn), undefined);
    assert.equal(index.listQuestions().some(q => q.questionId === withdrawn), false);
    assert.equal(index.listQuestions({}, { includeWithdrawn: true }).some(q => q.questionId === withdrawn), true);
    for (const task of ["grade", "explain"]) {
      assert.equal(resolveEvidence(found.record, withdrawn, task).status, "WITHDRAWN_BY_SCHEME");
    }
    found.record.content.subQuestionStructure[0].markScheme.entries[0].answerText = ["Changed"];
    assert.throws(() => resolveEvidence(found.record, withdrawn, "grade"), /notice evidence changed/);
  });
}

test("discovery distinguishes the requested structure from incidental words and distractors", () => {
  const vocab = require("../src/retrieval/queryVocabulary").createQueryVocabulary(new Map(), [], text => [text]);
  for (const [query, positive, negative] of [
    ["add nodes to a linked list", "Set NextPointer to the free node.", "The queue has a head pointer."],
    ["compare RAM with ROM", "Both RAM and ROM are used for storage.", "Select CPU components: RAM, ROM, ALU."],
    ["complete a trace table", "Complete the following trace table.", "A trace table is produced."],
    ["use a two-dimensional array", "Initialise the 2D array.", "A database table has rows and columns."],
    ["SQL select query", "SELECT City FROM Places", "SQL is a database language."],
    ["Unicode character encoding", "Which character set is used?", "Game character, memory dump, ASCII/Unicode"],
    ["assign a time slice in round robin", "When the quantum expires", "Describe shortest job first scheduling."],
    ["generate random integers for a 2D array", "RAND(20)", "Declare a two-dimensional array."]
  ]) {
    const { concept } = vocab.resolve(query);
    assert.ok(vocab.matchesGroups(positive, [], concept), query);
    assert.ok(!vocab.matchesGroups(negative, [], concept), query);
  }
});

if (require("node:fs").existsSync(require("node:path").resolve(__dirname, "../generated/phase-b-overlay/question-sections.json"))) {
  test("a local hit can use an unambiguous scoring term to locate a part without quoting the MS", async () => {
    const index = await require("../src/retrieval/productionRagIndex").loadProductionRagIndex();
    const { normalizeRetrievalText } = require("../src/retrieval/inputQuality");
    for (const [query, target, answerOnly] of [
      ["phishing and pharming", "0478-S22-QP-12-Q6-A", /pharming/i],
      ["allocate a processor to tasks by rotating fixed time slices", "9618-W22-QP-32-Q9-B", /round robin/i],
      ["parity check for errors in transmission", "9618-W25-QP-13-Q7-C", /parity/i]
    ]) {
      const record = index.getQuestion(target).record;
      const questionId = record.identity.questionId;
      const { matches } = await index.searchDiscovery(query, { filters: { questionId }, limit: 10 });
      assert.equal(matches.length, 1);
      const hit = matches[0];
      assert.equal(hit.matchedScopeId, target);
      const scope = record.content.subQuestionStructure.find(s => s.questionId === target);
      assert.equal(hit.excerpt, normalizeRetrievalText(scope.prompt).slice(0, 420));
      assert.deepEqual(hit.matchedPages, scope.physicalPages);
      assert.match(scope.markScheme.entries.flatMap(entry => entry.answerText).join(" "), answerOnly);
      assert.doesNotMatch(hit.excerpt, answerOnly);
    }
    // Two questions in the same stem both assess a sensor. Do not guess.
    const questionId = "0478-W22-QP-12-Q2";
    const result = await searchStudyFinder(index, { topics: [] }, "monitor physical conditions using sensors", {
      filters: { syllabusCode: "0478", paperNumber: "1" }, limit: 10
    });
    const ambiguous = result.matches.find(hit => hit.questionId === questionId);
    assert.ok(ambiguous);
    assert.equal(ambiguous.matchedScopeId, undefined);
    assert.equal(ambiguous.excerpt, undefined);
  });

  test("current section refinements remain bound to ordered QP and MS evidence and the source paper", async () => {
    const { buildCurrentStudySections } = require("../src/retrieval/currentStudySections");
    const supplement = require("../src/retrieval/studySectionSupplement.json");
    const index = await require("../src/retrieval/productionRagIndex").loadProductionRagIndex();
    const base = require("../generated/phase-b-overlay/question-sections.json");
    const syllabus = require("../public/assets/paperlens-data").syllabusChecklists;
    const study = buildCurrentStudySections(base, index, syllabus);
    const lookup = id => study.studyScopeFor(id).sectionKeys;
    for (const [id, item] of Object.entries({ ...supplement, ...decisions })) {
      if (!Object.hasOwn(item, "currentCodes")) continue;
      assert.equal(item.source || "AI_PRELIMINARY", "AI_PRELIMINARY");
      const paper = index.getQuestion(id).record.identity.component[0];
      assert.deepEqual(lookup(id), item.currentCodes.map(code => "caie-as-a-level-9618:paper" + paper + ":9618-" + code));
      assert.equal(study.studyScopeFor(id).primarySectionKey, lookup(id)[0]);
    }
    assert.deepEqual(lookup("0478-W22-QP-21-Q3-B"), [syllabusId + ":paper2:7.2"]);
    assert.deepEqual(lookup("0478-S19-QP-12-Q6-A"), []);
    assert.deepEqual(lookup("9618-S24-QP-21-Q5-B-I"), ["11.2", "11.3"].map(code =>
      "caie-as-a-level-9618:paper2:9618-" + code));
    for (const paper of [31, 33]) {
      assert.deepEqual(lookup(`9618-S24-QP-${paper}-Q11-B`), ["caie-as-a-level-9618:paper3:9618-15.1"]);
    }
    assert.deepEqual(lookup("9618-S23-QP-42-Q2-B"), ["19.1", "20.1"].map(code =>
      "caie-as-a-level-9618:paper4:9618-" + code));
    assert.ok(index.getQuestion("0478-S19-QP-12-Q6-A").record);
    assert.deepEqual(lookup("9618-W22-QP-41-Q1-D-II"), ["caie-as-a-level-9618:paper4:9618-19.1"]);
    for (const target of ["9618-S22-QP-21-Q2-A", "9618-S23-QP-21-Q8-A"]) {
      const question = index.getQuestion(target);
      const row = base.records.find(r => r.questionId === question.record.identity.questionId);
      question.record.content.subQuestionStructure.find(scope => scope.questionId === target)
        .markScheme.entries[0].answerText.push("changed evidence");
      const drift = buildCurrentStudySections({ ...base, records: [row] }, { getQuestion: () => question }, syllabus);
      assert.deepEqual(drift.studyScopeFor(target).sectionKeys, [], target);
    }
    const target = "9618-S22-QP-21-Q2-A";
    const item = supplement[target];
    const original = item.currentCodes;
    const identity = index.getQuestion(target).record.identity;
    const single = { ...base, records: base.records.filter(row => row.questionId === identity.questionId) };
    try {
      for (const invalid of [[], ["1.2"], ["12.2", "12.2"]]) {
        item.currentCodes = invalid;
        assert.throws(() => buildCurrentStudySections(single, index, syllabus), /Invalid current study sections/);
      }
    } finally {
      item.currentCodes = original;
    }
  });
}

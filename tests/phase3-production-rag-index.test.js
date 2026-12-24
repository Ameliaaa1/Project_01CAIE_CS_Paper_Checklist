"use strict";

const assert = require("node:assert/strict");
const { mkdtemp, mkdir, readFile, readdir, writeFile, appendFile, rm, chmod, stat } = require("node:fs/promises");
const { spawnSync } = require("node:child_process");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const {
  buildProductionRagIndex, verifyProductionRagInputs,
} = require("../scripts/build-production-rag-index");
const {
  BASELINE_RELATIVE_PATH, WITHDRAWN, digest, loadProductionRagIndex,
} = require("../src/retrieval/productionRagIndex");
const { buildHybridRetriever } = require("../src/retrieval/hybridRetriever");
const { verifyProductionDeploymentBundle } = require("../scripts/verify-production-deployment-bundle");
const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");
const { hintDigest } = require("../src/server/practiceHints");
const { explanationDigest } = require("../src/server/practiceExplanations");

const ASSET = "crops/demo/printed.png";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7Z0AAAAASUVORK5CYII=", "base64");
const NOTICE = "This question was removed from the question paper.";
const HINT_FILE = "src/server/practice-hints.v1.json";
const STEPS_FILE = "src/server/practice-explanations.v1.json";

async function fixture(t) {
  const root = await mkdtemp(path.join(await require("node:fs/promises").realpath(tmpdir()), "paperlens-production-rag-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const r5dir = "output/candidate-v2-r5";
  const r6dir = "output/phase2-v1-r6";

  async function put(relative, content) {
    const file = path.join(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    const bytes = Buffer.isBuffer(content) ? content :
      Buffer.from(typeof content === "string" ? content : JSON.stringify(content));
    await writeFile(file, bytes);
    return digest(bytes);
  }
  const tree = files => digest(Object.keys(files).sort().map(file => `${files[file]}  ${file}\n`).join(""));
  const candidateFiles = {
    "candidate-question-index.json": await put(`${r5dir}/candidate-question-index.json`, { frozen: "canonical QP" }),
    "candidate-question-store.json": await put(`${r5dir}/candidate-question-store.json`, { frozen: "QP store" }),
    [ASSET]: await put(`${r5dir}/${ASSET}`, PNG),
  };
  const productionIndexSha256 = {
    "generated/production-question-index.json": await put("generated/production-question-index.json", { legacy: "private" }),
    "public/assets/question-index.json": await put("public/assets/question-index.json", { legacy: "public" }),
  };
  await put("public/assets/9618.js", "globalThis.fixture = 1;\n");
  await put("public/assets/paperlens-data.js", "globalThis.fixture = 1;\n");
  const r5Evidence = {
    "data/phase1-gate1-r5-final.json": await put("data/phase1-gate1-r5-final.json", { status: "PASS" }),
    "data/human-gate1-r5-review-results.json": await put("data/human-gate1-r5-review-results.json", { status: "PASS" }),
  };
  const upstreamPath = "data/phase1-r5-golden-baseline.json";
  const canonicalSourceSha256 = candidateFiles["candidate-question-index.json"];
  const upstream = await put(upstreamPath, {
    status: "APPROVED", humanGate: { decision: "APPROVED", reviewed: { pass: 37 } },
    candidateDirectory: r5dir, candidateFiles, candidateTreeSha256: tree(candidateFiles),
    evidenceSha256: r5Evidence, productionIndexSha256,
  });
  const written = [];
  const rows = [];
  for (let index = 0; index < 1690; index++) {
    const withdrawn = index === 0;
    const questionId = `Q-${index}`;
    const syllabusCode = index % 2 ? "9618" : "0478";
    const component = index % 2 ? "31" : "12";
    const source = role => ({ paperId: `${syllabusCode}-P-${role}`, url: `/${role}.pdf`,
      fileHash: (role === "MS" ? "a" : "b").repeat(64), pages: [2] });
    const ms = source("MS");
    const status = withdrawn ? WITHDRAWN : "ASSESSED";
    const leafCount = withdrawn ? 1 : index <= 112 ? 4 : 3;
    const reference = scopeId => ({
      questionId: scopeId, marks: 2, status: "MAPPED",
      assessmentStatus: status, entries: [{ assessmentStatus: status, sourcePages: [], answerText: [withdrawn ? NOTICE : "Award two marks"] }],
    });
    const scopes = Array.from({ length: leafCount }, (_, scope) => reference(withdrawn ? questionId : `${questionId}-${scope}`));
    const rootScope = { questionId, marks: 2 * leafCount, physicalPages: [2],
      semanticNodes: index === 1 ? [{
        nodeId: "printed-figure", visualAsset: ASSET, assetSha256: candidateFiles[ASSET],
        visualAssetSourceIdentityVerified: true,
      }] : [],
      ...(withdrawn && { markScheme: scopes[0] }),
    };
    const leaves = withdrawn ? [] : scopes.map(scope => ({
      questionId: scope.questionId, printedReference: "(a)", marks: 2, physicalPages: [2], markScheme: scope,
      ...(index === 1 && { prompt: scope.questionId.endsWith("-0") ? "Explain network routing." : "Use a binary search." }),
    }));
    if (index === 1) {
      leaves[2].prompt = "Implement the iterative function BinarySearch().";
      Object.assign(leaves[0].markScheme.entries[0], { id: "network", sourcePages: [2] });
    }
    written.push({
      contractVersion: "RAG-RETRIEVAL-RECORD-1.0",
      identity: { questionId, paperId: `${syllabusCode}-P-QP`, component, syllabusCode,
        syllabusId: index % 2 ? "caie-as-a-level-9618" : "caie-igcse-0478" },
      content: {
        questionText: withdrawn ? "withdrawn test unique" : index === 1 ? "binary search" : "computer science sample",
        markSchemeText: "Award two marks", subQuestionStructure: [rootScope, ...leaves],
      },
      provenance: { canonicalSourceSha256, canonicalRecordId: questionId },
      sourceReferences: { questionPaper: source("QP"), markScheme: ms },
    });
    rows.push({ questionId, status: "COMPLETE", source: ms, scopes });
  }
  const jsonl = data => `${data.map(row => JSON.stringify(row)).join("\n")}\n`;
  const phase2Files = {
    "retrieval-records.jsonl": await put(`${r6dir}/retrieval-records.jsonl`, jsonl(written)),
    "mark-scheme-alignment.jsonl": await put(`${r6dir}/mark-scheme-alignment.jsonl`, jsonl(rows)),
    "mark-scheme-audit.json": await put(`${r6dir}/mark-scheme-audit.json`, { status: "PASS" }),
  };
  phase2Files["retrieval-dataset-manifest.json"] = await put(`${r6dir}/retrieval-dataset-manifest.json`, {
    status: "OFFLINE_EVALUATION_READY", recordContract: "RAG-RETRIEVAL-RECORD-1.0",
    recordsSha256: phase2Files["retrieval-records.jsonl"], alignmentSha256: phase2Files["mark-scheme-alignment.jsonl"],
    alignmentAuditSha256: phase2Files["mark-scheme-audit.json"], canonicalSourceSha256,
    baselineManifestSha256: upstream,
    summary: { questions: 1690, assessedScopes: 5180, incompleteMarkScheme: 0 }, alignmentAuditStatus: "PASS",
  });
  const evidenceSha256 = {
    "data/human-gate2-r6-review-results.json": await put("data/human-gate2-r6-review-results.json", {
      status: "HUMAN_REVIEW_PASS", humanGate2Approved: true, productionVectorIndexAuthorized: true,
      humanReviewComplete: true, summary: { pass: 74, total: 74 }, approvalEvidence: { decision: "APPROVED" },
    }),
    "data/human-gate2-withdrawal-review.json": await put("data/human-gate2-withdrawal-review.json", {
      questionId: "Q-0",
      assessmentStatus: WITHDRAWN,
      sourceEvidence: { markScheme: { officialNotice: NOTICE } },
    }),
    "data/source-ledger.json": await put("data/source-ledger.json", { status: "PASS" }),
  };
  const baseline = {
    artifactId: "PAPERLENS_PHASE2_V1_R6_GOLDEN_BASELINE", status: "APPROVED",
    humanGate: { gate: "Human Gate #2", decision: "APPROVED", humanReview: "HUMAN_REVIEW_PASS",
      reviewed: { pass: 74, total: 74 } },
    upstreamPhase1Baseline: { path: upstreamPath, sha256: upstream,
      candidateQuestionIndexSha256: canonicalSourceSha256,
      candidateQuestionStoreSha256: candidateFiles["candidate-question-store.json"] },
    productionVectorIndexAuthorized: true, phase2Directory: r6dir, phase2Files,
    phase2TreeSha256: tree(phase2Files), evidenceSha256, productionIndexSha256,
  };
  await put(BASELINE_RELATIVE_PATH, baseline);
  const hint = { line: 0, text: "Sketch the route your packet could take between the two separate networks." };
  hint.sha256 = hintDigest(resolveEvidence(written[1], "Q-1-0", "grade"), hint);
  await put(HINT_FILE, { version: 1, hints: { "Q-1-0": hint } });
  const solution = { steps: ["Find the destination.", "Choose a route."], answer: "Send the packet.", lines: [0] };
  solution.sha256 = explanationDigest(resolveEvidence(written[1], "Q-1-0", "grade"), solution);
  await put(STEPS_FILE, { version: 1, count: 1, explanations: { "Q-1-0": solution } });
  return { root, baseline, written, put, r5dir, r6dir };
}

test("production index persists real local vectors and exact records and reuses an identical build", async t => {
  const { root, baseline, written } = await fixture(t);
  const first = await buildProductionRagIndex({ root });
  assert.equal(first.reused, false);
  assert.deepEqual(first.manifest.summary,
    { questions: 1690, assessmentScopes: 5180, withdrawnAssessmentScopes: 1, questionVisualAssets: 1 });
  const manifestPath = path.join(first.directory, "manifest.json");
  const firstManifest = await readFile(manifestPath);
  const directories = [first.directory, path.join(first.directory, "crops"), path.join(first.directory, "crops", "demo")];
  const files = ["manifest.json", ...Object.keys(first.manifest.files)].map(file => path.join(first.directory, file));
  const fileHashes = await Promise.all(files.map(async file => digest(await readFile(file))));
  const getModes = paths => Promise.all(paths.map(async file => (await stat(file)).mode & 0o7777));
  const expectedModes = (paths, mode) => paths.map(() => mode);
  assert.deepEqual(await getModes(directories), expectedModes(directories, 0o755));
  assert.deepEqual(await getModes(files), expectedModes(files, 0o644));
  for (const directory of directories) await chmod(directory, 0o700);
  for (const file of files) await chmod(file, 0o600);
  const again = await buildProductionRagIndex({ root });
  assert.equal(again.reused, true);
  assert.deepEqual(await getModes(directories), expectedModes(directories, 0o755));
  assert.deepEqual(await getModes(files), expectedModes(files, 0o644));
  assert.deepEqual(await Promise.all(files.map(async file => digest(await readFile(file)))), fileHashes);
  assert.deepEqual(await readFile(manifestPath), firstManifest);
  assert.deepEqual(await readdir(path.join(root, "generated")),
    ["production-question-index.json", "production-rag-index"]);
  for (const [file, sha] of Object.entries(baseline.productionIndexSha256)) {
    assert.equal(digest(await readFile(path.join(root, file))), sha);
  }
  const index = await loadProductionRagIndex({
    directory: first.directory, baselinePath: path.join(root, BASELINE_RELATIVE_PATH),
  });
  const scoped = index.getQuestion("Q-1-0");
  assert.equal(scoped.scopeId, "Q-1-0");
  assert.equal(scoped.canonicalQuestionId, "Q-1");
  assert.deepEqual(scoped.record, written[1]);
  assert.equal(index.getQuestion("missing"), null);
  assert.equal(index.getQuestion("Q-0").officialNotice, NOTICE);
  assert.equal(index.getQuestion("Q-0").assessmentStatus, WITHDRAWN);
  assert.equal(index.getQuestion("Q-0").withdrawn, true);
  assert.equal(index.listQuestions({ syllabusIds: ["caie-igcse-0478"], paperNumbers: [1] }).length, 844);
  assert.ok(!index.listQuestions().some(row => row.questionId === "Q-0"));
  assert.deepEqual(await index.search("withdrawn test unique"), []);
  assert.equal((await index.search("withdrawn test unique", { includeWithdrawn: true }))[0].questionId, "Q-0");
  assert.deepEqual(await index.search("binary search", { filters: { paperNumbers: [1] } }), []);
  const hits = await index.search("binary search", {
    filters: { syllabusIds: ["caie-as-a-level-9618"], paperNumbers: [3] },
  });
  assert.equal(hits[0].summary.identity.questionId, "Q-1");
  const chapter = [{ questionId: "Q-1", scopeId: "Q-1-0" }];
  assert.equal(index.getSectionQuestion(chapter, "Q-1", "network routing").scopeId, "Q-1-0");
  assert.equal(index.getSectionQuestion(chapter, "Q-1-1", "binary search"), null);
  assert.deepEqual(index.searchSectionDiscovery("binary search", { sectionRows: chapter }).matches, [],
    "a shared root and an unmapped sibling cannot supply chapter search evidence");
  assert.deepEqual(index.searchSectionDiscovery("network routing", { sectionRows: chapter }).matches.map(hit => hit.scopeId), ["Q-1-0"]);
  const bothLeaves = [...chapter, { questionId: "Q-1", scopeId: "Q-1-1" }];
  assert.deepEqual(index.searchSectionDiscovery("binary search", { sectionRows: bothLeaves }).matches.map(hit => hit.scopeId), ["Q-1-1"]);
  const task = "iterative binary search";
  const [hit] = (await index.searchDiscovery(task)).matches;
  assert.equal(hit.matchedScopeId, "Q-1-2");
  assert.equal(hit.excerpt, "Implement the iterative function BinarySearch().");
  const withTask = [...bothLeaves, { questionId: "Q-1", scopeId: "Q-1-2" }];
  assert.equal(index.getSectionQuestion(withTask, "Q-1", task).scopeId, "Q-1-2");
  const local = buildHybridRetriever(written);
  const query = "computer science sample";
  for (const algorithm of ["bm25", "vector", "hybrid"]) {
    const expected = local.search(query, { algorithm, excludeQuestionIds: new Set(["Q-0"]) });
    const actual = await index.search(query, { algorithm });
    assert.deepEqual(actual.map(({ questionId, score, rank }) => ({ questionId, score, rank })), expected);
  }
  assert.deepEqual((await index.getQuestionAsset({ questionId: "Q-1-0", nodeId: "printed-figure" })).bytes, PNG);
  assert.equal(await index.getQuestionAsset({ questionId: "Q-2", nodeId: "printed-figure" }), null);
  await appendFile(path.join(first.directory, "vectors.local.json"), " ");
  await assert.rejects(loadProductionRagIndex({ directory: first.directory, baselinePath: path.join(root, BASELINE_RELATIVE_PATH) }),
    /Production RAG file changed: vectors.local.json/);
});

test("builder rejects gate rejection, changed frozen R6 records, evidence and Phase 1 files", async t => {
  const { root, r5dir, r6dir, baseline, put } = await fixture(t);
  const records = path.join(root, r6dir, "retrieval-records.jsonl");
  const frozenRecords = await readFile(records);
  await appendFile(records, " ");
  await assert.rejects(buildProductionRagIndex({ root }), /Frozen source bytes changed: retrieval-records.jsonl/);
  await writeFile(records, frozenRecords);
  await put("data/source-ledger.json", { status: "tampered" });
  await assert.rejects(buildProductionRagIndex({ root }), /Frozen source bytes changed: data\/source-ledger.json/);
  await put("data/source-ledger.json", { status: "PASS" });
  await put(`${r5dir}/${ASSET}`, Buffer.from("replacement"));
  await assert.rejects(verifyProductionRagInputs(root), /Frozen source bytes changed: crops\//);
  await put(`${r5dir}/${ASSET}`, PNG);
  await put(BASELINE_RELATIVE_PATH, { ...baseline, productionVectorIndexAuthorized: false });
  await assert.rejects(buildProductionRagIndex({ root }), /requires the approved Phase 2 R6 baseline/);
  assert.deepEqual(await readdir(path.join(root, "generated")), ["production-question-index.json"]);
});

test("Finder requires evidence for a multiword topic and accepts attested inflections", () => {
  const record = (questionId, questionText) => ({
    identity: { questionId },
    content: { questionText, markSchemeText: "", subQuestionStructure: [{ marks: 1 }] },
  });
  const index = buildHybridRetriever([
    record("both", "Explain the iterative binary search algorithm."),
    record("inflected", "Describe binary searching."),
    record("only-search", "Search for the value. Explain the search."),
    record("only-binary", "Convert the binary number."),
    record("gates", "Describe the logic gates."),
    record("gate", "Describe the logic gate."),
  ]);
  const ids = result => result.hits.map(hit => hit.questionId);
  for (const query of ["binary search", "binary searching", "binary search to find"]) {
    assert.deepEqual(new Set(ids(index.discover(query))), new Set(["both", "inflected"]));
  }
  assert.deepEqual(ids(index.discover("binary search algorithm")), ["both"]);
  for (const query of ["logic gate", "logic gates"]) {
    assert.deepEqual(new Set(ids(index.discover(query))), new Set(["gate", "gates"]));
  }
  assert(index.search("binary search").some(hit => hit.questionId === "only-search"));
  const inflections = buildHybridRetriever([
    record("jobs", "Explain process scheduling."),
    record("other", "Backups are scheduled."),
    record("processes", "Describe active processes."),
  ]);
  assert.deepEqual(ids(inflections.discover("how are processes scheduled")), ["jobs"]);
  assert.deepEqual(ids(inflections.discover("process scheduling")), ["jobs"]);
});

test("Finder rewards a close phrase and keeps partial evidence available as suggestions", () => {
  const record = (questionId, questionText, component = "11") => ({
    identity: { questionId, component }, content: { questionText, subQuestionStructure: [{ marks: 1 }] },
  });
  const index = buildHybridRetriever([
    record("apart", "Explain a cache example in memory."),
    record("together", "Explain a cache memory example."),
    record("partial", "Explain a cache example.", "21"),
    ...Array.from({ length: 4 }, (_, i) => record("other-" + i, "Give a memory example.")),
  ]);
  for (const query of ["cache memory example", "example of cache memory", "explain a cache memory example"]) {
    const { hits } = index.discover(query);
    assert.equal(hits[0].questionId, "together");
    assert.ok(hits.some(hit => hit.questionId === "apart"));
    const scoped = index.discover(query, { filters: { paperNumber: 2 } });
    assert.equal(scoped.hits.length, 0);
    assert.deepEqual(scoped.relatedHits.map(hit => hit.questionId), ["partial"]);
  }
  assert.ok(index.discover("cache memories example").hits.some(hit => hit.questionId === "together"));
});

test("Finder accepts verified alias groups, compounds and bounded OOV edits", () => {
  const record = (questionId, questionText, markSchemeText = "") => ({
    identity: { questionId },
    content: { questionText, markSchemeText, subQuestionStructure: [{ marks: 1 }] },
  });
  const index = buildHybridRetriever([
    record("karnaugh", "Complete the Karnaugh map."),
    record("short-k-map", "Draw two loops in the K-map."),
    record("mind-map", "Create a mind map. Name the symbol K."),
    record("separate-map", "Draw a map of Karnaugh's school."),
    record("flip-flop", "Describe the flip-flop circuit."),
    record("truth-table", "Complete the truth table."),
    record("page-table", "Explain how a page table is used."),
    record("sjf", "Describe shortest job first scheduling."),
    record("structure", "Draw a structure chart."),
    record("transition", "Complete the state transition diagram."),
    record("separate-terms", "On this page, use a table. Show the structure in a chart and a transition in a diagram."),
    record("pseudo-code", "Write pseudocode."),
    record("split-code", "Give pseudo-code."),
    record("complement", "Use two’s complement."),
    record("dual-core", "Describe the dual-core processor."),
    record("unrelated-pair", "Describe core functions and dual power."),
    record("checksum", "Explain the checksum."),
    record("source-phrase", "Explain the drawing below.", "Showing a dual core processor."),
  ]);
  const ids = query => new Set(index.discover(query).hits.map(hit => hit.questionId));
  for (const query of ["kmap", "k-map", "k map", "k-mao", "Karnaugh map"]) {
    assert.deepEqual(ids(query), new Set(["karnaugh", "short-k-map"]), query);
  }
  for (const [query, expected] of [
    ["flipflop", ["flip-flop"]], ["truthtable", ["truth-table"]],
    ["page tables", ["page-table"]], ["SJF", ["sjf"]],
    ["structure charts", ["structure"]], ["transition diagrams", ["transition"]],
    ["pseudo-code", ["pseudo-code", "split-code"]], ["psuedocode", ["pseudo-code", "split-code"]],
    ["twos complement", ["complement"]], ["2s complement", ["complement"]],
    ["dualcore", ["dual-core", "source-phrase"]], ["check-sum", ["checksum"]],
  ]) {
    assert.deepEqual(ids(query), new Set(expected), query);
  }
  assert(ids("karnaug").has("karnaugh"));
  for (const query of ["", "zz-no-such-study-topic-418", "karnuxxxxxx", "xqzzvcalculator"]) {
    assert.equal(index.discover(query).queryRecognized, false, query);
    assert.equal(ids(query).size, 0, query);
  }
  assert.deepEqual(ids("mind"), new Set(["mind-map"]), "an exact word needs no correction");
  assert.equal(index.search("dualcore").length, 0, "benchmark search uses the original vocabulary");
});

test("Finder places distinctively supported three-term topics ahead of weaker overlap", () => {
  const record = (questionId, component, questionText) => ({
    identity: { questionId, component },
    content: { questionText, markSchemeText: "", subQuestionStructure: [{ marks: 1 }] },
  });
  const index = buildHybridRetriever([
    record("array", "11", "Complete the binary search. Trace each step of the binary search."),
    record("array-fixed", "11", "Describe a binary search over the values."),
    record("node", "22", "Traverse the binary tree using the left and right pointers."),
  ]);
  for (const query of ["binary search tree", "binary search trees"]) {
    const discovery = index.discover(query);
    assert.deepEqual(discovery.hits.map(hit => hit.questionId), ["node"]);
    assert.deepEqual(discovery.relatedHits.map(hit => hit.questionId), ["array", "array-fixed"]);
    const paperOne = index.discover(query, { filters: { paperNumber: 1 } });
    assert.deepEqual(paperOne.hits.map(hit => hit.questionId), ["array", "array-fixed"]);
    assert.deepEqual(paperOne.relatedHits, []);
  }
  assert.equal(index.search("binary search tree")[0].questionId, "array");
});

test("provider materializes distinct vectors and falls back to verified sparse search", async t => {
  const { root } = await fixture(t);
  let batchCalls = 0;
  const provider = { id: "stub-provider", model: "test-v1", embed: async texts => {
    batchCalls++;
    return texts.map(text => text.includes("binary search") ? [3, 0] : [0, 10]);
  } };
  const build = await buildProductionRagIndex({ root, embeddingProvider: provider });
  assert.equal(batchCalls, Math.ceil(1690 / 32));
  assert.deepEqual(build.manifest.embeddingProvider, { id: "stub-provider", model: "test-v1", dimension: 2 });
  assert.ok(build.manifest.files["vectors.provider.json"]);
  const baselinePath = path.join(root, BASELINE_RELATIVE_PATH);
  const localOnly = await loadProductionRagIndex({ directory: build.directory, baselinePath });
  assert.equal((await localOnly.search("binary search"))[0].rankingSource, "LOCAL_SPARSE");
  const dense = await loadProductionRagIndex({ directory: build.directory, baselinePath, embeddingProvider: provider });
  const result = await dense.search("binary search");
  assert.equal(result[0].questionId, "Q-1");
  assert.equal(result[0].rankingSource, "LOCAL_AND_PROVIDER_HYBRID");
  const discovery = await dense.searchDiscovery("binary search");
  assert.equal(discovery.matches[0].questionId, "Q-1");
  assert.equal(discovery.matches[0].rankingSource, "LOCAL_SPARSE");
  assert.deepEqual(discovery.recommendations, [], "orthogonal provider-only candidates must stay out");
  const recognizedCalls = batchCalls;
  const noisy = await dense.searchDiscovery("zz-no-such-study-topic-418");
  assert.deepEqual(noisy, { matches: [], recommendations: [], truncated: false, totalMatches: 0 });
  assert.equal(batchCalls, recognizedCalls, "unknown queries must not call the provider");

  const fallback = await loadProductionRagIndex({ directory: build.directory, baselinePath,
    embeddingProvider: { ...provider, embed: async () => { throw new Error("Unavailable"); } } });
  assert.deepEqual(await fallback.search("binary search"), await localOnly.search("binary search"));
  const before = batchCalls;
  assert.equal((await buildProductionRagIndex({ root, embeddingProvider: provider })).reused, true);
  assert.equal(batchCalls, before);
  await assert.rejects(buildProductionRagIndex({ root }), /different embedding provider configuration/);
});


test("deployment preflight binds all index assets, enforces portable permissions and counts core bytes read-only", async t => {
  const { root, put } = await fixture(t);
  const { directory, manifest } = await buildProductionRagIndex({ root });
  const hints = await readFile(path.join(root, HINT_FILE));
  const tampered = JSON.parse(hints);
  await put(HINT_FILE, { version: 1, hints: { "Q-0": tampered.hints["Q-1-0"] } });
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /Missing practice hint/);
  await put(HINT_FILE, { version: 1, hints: { ...tampered.hints, "Q-0": tampered.hints["Q-1-0"] } });
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /Unexpected practice hint/);
  tampered.hints["Q-1-0"].text += "!";
  await put(HINT_FILE, tampered);
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /Unbound practice hint/);
  await put(HINT_FILE, hints);
  const steps = await readFile(path.join(root, STEPS_FILE));
  const changed = JSON.parse(steps);
  for (const explanations of [
    { "Q-0": changed.explanations["Q-1-0"] },
    { ...changed.explanations, "Q-0": changed.explanations["Q-1-0"] }
  ]) {
    await put(STEPS_FILE, { version: 1, count: Object.keys(explanations).length, explanations });
    await assert.rejects(verifyProductionDeploymentBundle({ root }), /unexpected practice explanation coverage/);
  }
  changed.explanations["Q-1-0"].answer += "!";
  await put(STEPS_FILE, changed);
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /Unbound practice explanation/);
  await put(STEPS_FILE, { ...changed, explanations: {} });
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /Invalid practice explanation/);
  await put(STEPS_FILE, steps);
  const indexFiles = ["manifest.json", ...Object.keys(manifest.files)].map(file => path.join(directory, file));
  const snapshot = () => Promise.all(indexFiles.map(async file => {
    const { mode, mtimeMs } = await stat(file);
    return { mode, mtimeMs, sha256: digest(await readFile(file)) };
  }));
  const before = await snapshot();
  const result = await verifyProductionDeploymentBundle({ root });
  assert.equal(result.status, "PASS_PRODUCTION_DEPLOYMENT_BUNDLE_PREFLIGHT");
  assert.deepEqual(result.practiceHints, { version: 1, count: 1 });
  assert.equal(result.runtimeFiles[HINT_FILE].sha256, digest(hints));
  assert.deepEqual(result.practiceExplanations, { version: 1, count: 1 });
  assert.equal(result.runtimeFiles[STEPS_FILE].sha256, digest(steps));
  assert.equal(result.index.sha256, before[0].sha256);
  assert.equal(result.index.fileCount, indexFiles.length);
  assert.deepEqual(result.phaseBOverlay, { mode: "disabled" });
  await assert.rejects(verifyProductionDeploymentBundle({ root, phaseBMode: "enabled" }), /phase-b-overlay/);
  await assert.rejects(verifyProductionDeploymentBundle({ root, phaseBMode: "unexpected" }), /must be enabled or disabled/);
  const indexBytes = (await Promise.all(indexFiles.map(async file => (await stat(file)).size)))
    .reduce((sum, bytes) => sum + bytes, 0);
  assert.equal(result.index.bytes, indexBytes);
  assert.equal(result.coreAssetBytes, indexBytes + Object.values(result.runtimeFiles)
    .reduce((sum, file) => sum + file.bytes, 0));
  assert.equal(result.standardFunctionLimitBytes, 250_000_000);
  assert.match(result.next, /vercel deploy --prebuilt/);
  assert.deepEqual(await snapshot(), before);

  await chmod(directory, 0o700);
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /not traversable.*production-rag-index/);
  assert.equal((await stat(directory)).mode & 0o7777, 0o700);
  await chmod(directory, 0o755);
  const crop = path.join(directory, ASSET);
  await chmod(crop, 0o600);
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /not readable.*printed.png/);
  assert.equal((await stat(crop)).mode & 0o7777, 0o600);
  await chmod(crop, 0o644);
  await appendFile(crop, " ");
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /differs from its recorded SHA-256.*printed.png/);
  await writeFile(crop, PNG);
  const extra = path.join(directory, "unbound.txt");
  await writeFile(extra, "unbound");
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /missing or unbound files/);
  await rm(extra);
  await appendFile(path.join(root, "data/human-gate2-withdrawal-review.json"), " ");
  await assert.rejects(verifyProductionDeploymentBundle({ root }), /differs from its recorded SHA-256.*withdrawal-review.json/);
});

test("deployment prebuild CLI fails a Git-only checkout missing its index", async t => {
  const { root } = await fixture(t);
  const verifier = require.resolve("../scripts/verify-production-deployment-bundle");
  const run = () => spawnSync(process.execPath, [verifier, "--repo", root], { encoding: "utf8" });
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /generated\/production-rag-index/);
  assert.match(missing.stderr, /Git-only checkout lacks the gitignored index/);

  await buildProductionRagIndex({ root });
  const ready = run();
  assert.equal(ready.status, 0, ready.stderr);
  assert.equal(JSON.parse(ready.stdout).status, "PASS_PRODUCTION_DEPLOYMENT_BUNDLE_PREFLIGHT");
});

test("special presentation is exact-byte bound and substitutes only source-local display items", async t => {
  const { FORMAT, applyPatches, flowDigest, loadSpecialQuestionOverlay, overlaySources } =
    require("../src/retrieval/specialQuestionOverlay");
  const directory = await mkdtemp(path.join(await require("node:fs/promises").realpath(tmpdir()), "paperlens-special-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const questionId = "0478-M23-QP-12-Q5";
  const scopeId = questionId + "-B-I";
  const other = questionId + "-B-II";
  const paperHash = "b".repeat(64);
  const flow = { preRelease: [], question: [
    { type: "heading", leafId: scopeId, label: "(b)(i)", page: 9, marks: 3 },
    { type: "text", leafId: scopeId, text: "Serial data transmission", page: 9 },
    { type: "response", leafId: scopeId, responseType: "answer_line", page: 9 },
    { type: "text", leafId: other, text: "Next part", page: 9 },
  ] };
  const record = { identity: { questionId }, sourceReferences: { questionPaper: { fileHash: paperHash } },
    content: { subQuestionStructure: [{ questionId, physicalPages: [9], semanticNodes: [], renderedFlow: flow },
      { questionId: scopeId, physicalPages: [9] }, { questionId: other, physicalPages: [9] }] } };
  const index = { manifest: { source: { phase2BaselineSha256: "c".repeat(64), retrievalRecordsSha256: "d".repeat(64) } },
    getQuestion: id => id === questionId ? { questionId, record } : null };
  const cropSha256 = digest(PNG);
  const crop = "crops/" + cropSha256 + ".png";
  const nodeId = questionId + "::FIGURE::demo";
  const figure = { type: "figure", leafId: scopeId, page: 9, nodeId };
  const node = { nodeId, ownerQuestionId: scopeId, sourcePageNumbers: [9], visualAsset: crop, assetSha256: cropSha256 };
  const patch = { scopeId, page: 9, at: 1, remove: [1], items: [figure], structures: [node] };
  const row = { questionId, pdfSha256: paperHash, baseFlowSha256: flowDigest(flow), patches: [patch] };

  assert.throws(() => applyPatches(record, flow, { ...row, pdfSha256: "e".repeat(64) }), /PDF changed/);
  for (const position of [0, 2, 3]) {
    const changed = { ...row, patches: [{ ...patch, at: position, remove: [position] }] };
    assert.throws(() => applyPatches(record, flow, changed), /protected source position/);
  }

  const patches = Buffer.from(JSON.stringify([row]));
  const manifest = Buffer.from(JSON.stringify({ format: FORMAT, source: overlaySources(index),
    questionCount: 1, patchCount: 1, files: {
      "patches.json": { sha256: digest(patches), bytes: patches.length },
      [crop]: { sha256: cropSha256, bytes: PNG.length },
    } }));
  await mkdir(path.join(directory, "crops"));
  await writeFile(path.join(directory, crop), PNG);
  await writeFile(path.join(directory, "patches.json"), patches);
  await writeFile(path.join(directory, "manifest.json"), manifest);
  const args = { directory, manifestSha256: digest(manifest), index, renderedFlowFor: () => flow };
  const overlay = await loadSpecialQuestionOverlay(args);
  assert.deepEqual(overlay.presentationFor(questionId).renderedFlow.question,
    [flow.question[0], figure, ...flow.question.slice(2)]);
  assert.equal(flow.question[1].text, "Serial data transmission");
  assert.deepEqual(overlay.assetFor(questionId, nodeId).bytes, PNG);
  assert.equal(overlay.assetFor(other, nodeId), null);
  await assert.rejects(loadSpecialQuestionOverlay({ ...args, manifestSha256: "1".repeat(64) }), /manifest changed/);
  await appendFile(path.join(directory, crop), Buffer.from([0]));
  await assert.rejects(loadSpecialQuestionOverlay(args), /file changed/);
});

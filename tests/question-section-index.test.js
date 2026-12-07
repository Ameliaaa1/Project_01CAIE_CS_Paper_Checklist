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

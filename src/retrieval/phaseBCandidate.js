"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");

const FORMAT = "PAPERLENS_LOCAL_PRESENTATION_AND_SECTIONS_1";
const SHA256 = /^[a-f0-9]{64}$/;
const ROOT = path.resolve(__dirname, "../..");
const CURRICULUM = "public/assets/paperlens-data.js";
const BENCHMARK = "data/phase2-retrieval-benchmark.json";
const PHASE_B_RELEASE_DIRECTORY = "generated/phase-b-overlay";
const PHASE_B_RELEASE_SHA256 = "cfb14a9f4da7f51c9edf4afad135681524f92ee6026fcbb9025dbdb3d1a96879";
const PACKAGE_FILES = ["presentation.json", "presentation-audit.json", "question-sections.json"];
const PHASE_B_RELEASE_FILES = ["manifest.json", ...PACKAGE_FILES];
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const jsonDigest = value => digest(JSON.stringify(value));

function presentationBinding(record) {
  const [root, ...scopes] = record.content.subQuestionStructure;
  return {
    questionId: record.identity.questionId,
    sourceReferences: record.sourceReferences,
    scopes: [root, ...scopes].map(scope => ({
      id: scope.questionId, marks: scope.marks, pages: scope.physicalPages,
      ...(scope.formalIrSha256 && { formalIrSha256: scope.formalIrSha256 }),
    })),
    frozenFlowSha256: jsonDigest(root.renderedFlow),
  };
}

async function readBoundJson(directory, name, ref) {
  const file = path.join(directory, name);
  if (await fs.realpath(file) !== file) throw new Error("Candidate file path is not direct: " + name);
  const bytes = await fs.readFile(file);
  if (!SHA256.test(ref?.sha256) || ref.bytes !== bytes.length || digest(bytes) !== ref.sha256) {
    throw new Error("Candidate file binding failed: " + name);
  }
  return JSON.parse(bytes);
}

function protectedFlowContent(flow) {
  const result = [];
  function visit(item, owner) {
    if (item.type && !["text", "code", "inlineResponse"].includes(item.type)) {
      result.push({ item, owner });
      return;
    }
    if (item.slotIds?.length) result.push({ slotIds: item.slotIds, owner });
    for (const child of item.parts || item.lines || []) visit(child, owner);
  }
  for (const block of flow.question) {
    const { leafId, scope, page, canonicalOwnerId, nodeId } = block;
    visit(block, { leafId, scope, page, canonicalOwnerId, nodeId });
  }
  return result;
}

function assertPresentationRows(presentation, audit, index, count) {
  if (!Array.isArray(presentation?.rows) || presentation.rows.length !== count ||
      audit?.status !== "PASS" || !Array.isArray(audit.changes) || audit.changes.length !== count ||
      audit.questionCount !== index.manifest.summary.questions) {
    throw new Error("Candidate presentation count does not match the manifest");
  }
  const changes = new Map(audit.changes.map(change => [change.questionId, change]));
  const rows = new Map();
  for (const row of presentation.rows) {
    const id = row?.binding?.questionId;
    const found = typeof id === "string" && index.getQuestion(id);
    if (!found?.record || found.record.identity.questionId !== id || rows.has(id) ||
        !isDeepStrictEqual(row.binding, presentationBinding(found.record)) ||
        !Array.isArray(row.renderedFlow?.question) || !row.renderedFlow.question.length ||
        !Array.isArray(row.renderedFlow?.preRelease)) {
      throw new Error("Candidate presentation source mismatch: " + id);
    }
    const frozenFlow = found.record.content.subQuestionStructure[0].renderedFlow;
    const proof = changes.get(id);
    if (proof?.baseFlowSha256 !== row.binding.frozenFlowSha256 || proof?.derivedFlowSha256 !== jsonDigest(row.renderedFlow) ||
        row.renderedFlow.version !== frozenFlow.version ||
        !isDeepStrictEqual(row.renderedFlow.preRelease, frozenFlow.preRelease) ||
        !isDeepStrictEqual(protectedFlowContent(row.renderedFlow), protectedFlowContent(frozenFlow))) {
      throw new Error("Candidate changed protected presentation content or its audit: " + id);
    }
    rows.set(id, row);
  }
  return rows;
}

function assertSectionSource(sectionIndex, index, curriculumBytes, benchmarkBytes) {
  const source = index.manifest.source;
  if (sectionIndex?.schemaVersion !== 1 || sectionIndex?.source?.retrievalRecordsSha256 !== source.retrievalRecordsSha256 ||
      sectionIndex?.source?.questionIndexSha256 !== source.questionIndexSha256 ||
      sectionIndex?.source?.baselineSha256 !== source.phase2BaselineSha256 ||
      sectionIndex?.source?.curriculumSha256 !== digest(curriculumBytes) ||
      sectionIndex?.source?.benchmarkSha256 !== digest(benchmarkBytes) ||
      !Array.isArray(sectionIndex.records) || sectionIndex.records.length !== index.manifest.summary.questions) {
    throw new Error("Candidate chapter index source mismatch");
  }
}

function* boundChapterRecords(sectionIndex, index) {
  for (const row of sectionIndex.records) {
    const record = index.getQuestion(row.questionId)?.record;
    if (!record || record.identity.questionId !== row.questionId) {
      throw new Error("Candidate chapter mapping does not bind question " + row.questionId);
    }
    yield record;
  }
}

async function loadPhaseBCandidate({ directory, manifestSha256, index, root = ROOT }) {
  if (!directory || !SHA256.test(manifestSha256 || "")) throw new Error("Local candidate requires a pinned manifest SHA-256");
  directory = await fs.realpath(directory);
  const manifestPath = path.join(directory, "manifest.json");
  if (await fs.realpath(manifestPath) !== manifestPath) throw new Error("Local candidate manifest path is not direct");
  const bytes = await fs.readFile(manifestPath);
  if (digest(bytes) !== manifestSha256) throw new Error("Local candidate manifest SHA-256 mismatch");
  const manifest = JSON.parse(bytes);
  if (manifest.format !== FORMAT || !isDeepStrictEqual(manifest.frozenSource, index.manifest.source) ||
      manifest.questionCount !== index.manifest.summary.questions) throw new Error("Local candidate does not bind frozen RAG source");

  const curriculum = path.join(root, CURRICULUM);
  const [presentation, audit, sectionIndex, curriculumBytes, benchmarkBytes] = await Promise.all([
    ...PACKAGE_FILES.map(name => readBoundJson(directory, name, manifest.files?.[name])),
    fs.readFile(curriculum), fs.readFile(path.join(root, BENCHMARK)),
  ]);
  const rows = assertPresentationRows(presentation, audit, index, manifest.presentationCount);
  assertSectionSource(sectionIndex, index, curriculumBytes, benchmarkBytes);
  const { buildQuestionSectionIndex } = require("./questionSectionIndex");
  const expectedSections = buildQuestionSectionIndex(
    boundChapterRecords(sectionIndex, index), JSON.parse(benchmarkBytes), require(curriculum).syllabusChecklists, sectionIndex.source);
  if (!isDeepStrictEqual(sectionIndex, expectedSections)) {
    throw new Error("Candidate chapter mappings differ from their frozen source evidence");
  }
  const { buildCurrentStudySections } = require("./currentStudySections");
  const { records, sections, studyScopeFor, topics } = buildCurrentStudySections(sectionIndex, index, require(curriculum).syllabusChecklists);
  const mappings = new Map(records.map(row => [row.questionId, row.mappings]));
  return {
    sections, studyScopeFor, topics,
    sectionKeysFor(questionId, scopeId) {
      const matches = mappings.get(questionId) || [];
      return [...new Set(matches.filter(item => !scopeId || scopeId === questionId || item.scopeId === scopeId)
        .map(item => item.sectionKey))];
    },
    renderedFlowFor(record) {
      const row = rows.get(record.identity.questionId);
      if (!row) return record.content.subQuestionStructure[0].renderedFlow;
      if (!isDeepStrictEqual(row.binding, presentationBinding(record))) throw new Error("Viewer record changed since candidate validation");
      return row.renderedFlow;
    },
  };
}

async function loadPhaseBRelease({ root = ROOT, directory = path.join(root, PHASE_B_RELEASE_DIRECTORY), index }) {
  if (await fs.realpath(directory) !== directory) throw new Error("Phase B overlay directory is not direct");
  const files = await fs.readdir(directory, { withFileTypes: true });
  if (files.length !== PHASE_B_RELEASE_FILES.length ||
      files.some(file => !file.isFile() || !PHASE_B_RELEASE_FILES.includes(file.name))) {
    throw new Error("Phase B overlay does not contain the exact release file inventory");
  }
  return loadPhaseBCandidate({ directory, manifestSha256: PHASE_B_RELEASE_SHA256, index, root });
}

module.exports = {
  FORMAT, digest, jsonDigest, presentationBinding, loadPhaseBCandidate, loadPhaseBRelease,
  PHASE_B_RELEASE_DIRECTORY, PHASE_B_RELEASE_FILES, PHASE_B_RELEASE_SHA256, PHASE_B_BENCHMARK_PATH: BENCHMARK,
};

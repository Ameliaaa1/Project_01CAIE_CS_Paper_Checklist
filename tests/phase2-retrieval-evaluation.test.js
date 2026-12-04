"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { compareEvaluations, evaluate, relevanceMetrics, validateBenchmark } = require("../scripts/evaluate-phase2-retrieval");

test("sparse relevance treats unjudged hits separately and discounts by rank", () => {
  const metrics = relevanceMetrics(
    ["unjudged", "related", "negative"].map((questionId) => ({ questionId })),
    [{ questionId: "strong", grade: 2 }, { questionId: "related", grade: 1 }, { questionId: "negative", grade: 0 }],
  );
  assert.equal(metrics.knownPositiveCount, 2);
  assert.equal(metrics.top1Grade, null);
  assert.equal(metrics.top1Relevant, false);
  assert.equal(metrics.top1DirectlyRelevant, false);
  assert.equal(metrics.recallAt5, 0.5);
  assert.equal(metrics.recallAt10, 0.5);
  assert.equal(metrics.directRecallAt10, 0);
  assert.equal(metrics.precisionAt5, 0.2);
  assert.equal(metrics.reciprocalRankAt10, 0.5);
  assert.ok(Math.abs(metrics.ndcgAt10 - 1 / (3 * Math.log2(3) + 1)) < 1e-12);
  assert.equal(metrics.judgedAt10, 2);
  assert.equal(metrics.unjudgedAt10, 1);
  assert.equal(metrics.explicitNegativeAt10, 1);
});

function fixture() {
  const groups = [["0478", "1"], ["0478", "2"], ["9618", "1"], ["9618", "2"], ["9618", "3"], ["9618", "4"]];
  const canonicalSourceSha256 = "a".repeat(64);
  const hashForPdf = "b".repeat(64);
  const records = Array.from({ length: 1690 }, (_, index) => {
    const [syllabusCode, paperNumber] = groups[index % groups.length];
    const questionId = `Q${index + 1}`;
    return {
      identity: { questionId, syllabusCode, component: `${paperNumber}1`, year: 2025 },
      content: { subQuestionStructure: [{ kind: "QUESTION", questionId, marks: 7, physicalPages: [2], prompt: "source anchor" }] },
      provenance: { canonicalSourceSha256 },
      sourceReferences: {
        questionPaper: { pages: [2], storageKey: "questions.pdf", fileHash: hashForPdf },
        markScheme: { pages: [3], storageKey: "scheme.pdf", fileHash: hashForPdf },
      },
    };
  });
  const benchmark = {
    judgmentStatus: "SOURCE_ANCHORED_PENDING_HUMAN_GATE_2",
    questionCorpusSha256: canonicalSourceSha256,
    queryCount: 60,
    coverageByPaper: Object.fromEntries(groups.map(([syllabus, paper]) => [`${syllabus}-paper-${paper}`, 10])),
    queries: records.slice(0, 60).map((record, index) => {
      const { questionId, syllabusCode, component, year } = record.identity;
      return {
        queryId: `RAGQ-${String(index + 1).padStart(3, "0")}`,
        query: questionId,
        filters: { syllabusCode, paperNumber: component[0], component, year, minMarks: 7 },
        relevance: [{ questionId, grade: 2, source: {
          leafId: questionId, pages: [2], storageKey: "questions.pdf", pdfSha256: hashForPdf, excerpt: "source anchor",
        } }],
      };
    }),
  };
  return { benchmark, records };
}

test("evaluation reports filter violations and positive hits independently", () => {
  const { benchmark, records } = fixture();
  const rankings = evaluate(benchmark, records, () => ({
    search: (query, { algorithm }) => [
      { questionId: algorithm === "bm25" && query === "Q1" ? "Q2" : query, rank: 1, score: 1 },
    ],
  }));
  assert.equal(rankings.algorithms.bm25.summary.filterViolationCount, 1);
  assert.equal(rankings.algorithms.bm25.summary.zeroKnownPositiveQueries, 1);
  assert.equal(rankings.algorithms.hybrid.summary.filterViolationCount, 0);
  assert.equal(rankings.algorithms.hybrid.summary.qpCitationHitCount, 60);
  assert.equal(rankings.algorithms.hybrid.summary.msCitationHitCount, 60);
  assert.equal(rankings.algorithms.hybrid.summary.recallAt10, 1);
});

test("benchmark checks question source identity, relevance uniqueness and metadata filters", () => {
  const { benchmark, records } = fixture();
  assert.equal(validateBenchmark(benchmark, records).byId.size, 1690);
  benchmark.queries[10].relevance[0].source.pages = [4];
  assert.throws(() => validateBenchmark(benchmark, records), /QP anchor/);
  benchmark.queries[10].relevance[0].source.pages = [2];
  benchmark.queries[10].relevance[0].source.excerpt = "different question text";
  assert.throws(() => validateBenchmark(benchmark, records), /QP anchor/);
  benchmark.queries[10].relevance[0].source.excerpt = "source anchor";
  benchmark.queries[10].filters.minMarks = 8;
  assert.throws(() => validateBenchmark(benchmark, records), /violates search filters/);
  benchmark.queries[10].filters.minMarks = 7;
  benchmark.queries[10].relevance.push(benchmark.queries[10].relevance[0]);
  assert.throws(() => validateBenchmark(benchmark, records), /duplicate/);
});

function review(benchmark) {
  benchmark.judgmentStatus = "SOURCE_ANCHORED_HUMAN_REVIEW_MERGED_AWAITING_GATE_2";
  benchmark.humanReview = { priorBenchmarkSha256: "c".repeat(64), progressSha256: "d".repeat(64),
    reviewedQueryCount: 60, importedJudgmentsByGrade: { 0: 0, 1: 0, 2: 60 } };
  for (const query of benchmark.queries) {
    const item = query.relevance[0];
    item.humanJudgments = [{ checkNumber: 1, grade: item.grade, reviewedScopeId: item.questionId,
      source: structuredClone(item.source), additionalSources: [] }];
  }
}

test("human-reviewed status keeps distinct subpart labels and verifies all source anchors", () => {
  const { benchmark, records } = fixture();
  review(benchmark);
  const item = benchmark.queries[0].relevance[0];
  const extraLeaf = `${item.questionId}-A`;
  records[0].content.subQuestionStructure.push({ questionId: extraLeaf, physicalPages: [2], prompt: "other evidence" });
  const source = { ...item.source, leafId: extraLeaf, excerpt: "other evidence" };
  item.humanJudgments.push({ checkNumber: 2, grade: 1, reviewedScopeId: extraLeaf, source, additionalSources: [] });
  benchmark.humanReview.importedJudgmentsByGrade[1]++;
  assert.equal(validateBenchmark(benchmark, records).byId.size, 1690);

  item.grade = 1;
  benchmark.queries[0].relevance.push({ questionId: "Q67", grade: 2, source: { ...item.source, leafId: "Q67" } });
  assert.throws(() => validateBenchmark(benchmark, records), /grade or anchor disagrees/);
  item.grade = 2;
  source.excerpt = "unbound quote";
  assert.throws(() => validateBenchmark(benchmark, records), /verified QP anchor/);
  source.excerpt = "other evidence";
  item.humanJudgments[1].checkNumber = 1;
  assert.throws(() => validateBenchmark(benchmark, records), /duplicate human judgment/);
  item.humanJudgments[1].checkNumber = 2;
  benchmark.humanReview.importedJudgmentsByGrade[1]++;
  assert.throws(() => validateBenchmark(benchmark, records), /counts disagree/);
});

test("same-ranking comparison isolates changes in Top-1 and Recall@10 from changes in returned hits", () => {
  const { benchmark: prior, records } = fixture();
  const current = structuredClone(prior);
  review(current);
  const newTop = { questionId: "Q61", grade: 2, source: { ...current.queries[0].relevance[0].source, leafId: "Q61" } };
  newTop.humanJudgments = [{ checkNumber: 2, grade: 2, reviewedScopeId: "Q61", source: newTop.source, additionalSources: [] }];
  current.humanReview.importedJudgmentsByGrade[2]++;
  current.queries[0].relevance.push(newTop);
  const search = (query) => (query === "Q1" ? ["Q61", query] : [query])
    .map((questionId, index) => ({ questionId, score: 2 - index, rank: index + 1 }));
  const run = (benchmark) => ({ ...evaluate(benchmark, records, () => ({ search })),
    datasetSha256: "e".repeat(64), questionCorpusSha256: benchmark.questionCorpusSha256, queryCount: 60, cutoff: 10 });
  const before = run(prior);
  const after = run(current);
  const result = compareEvaluations(before, after, prior, current);
  assert.equal(result.rankingsUnchanged, true);
  assert.equal(result.algorithms.hybrid.before.top1DirectCount, 59);
  assert.equal(result.algorithms.hybrid.after.top1DirectCount, 60);
  assert.deepEqual(result.algorithms.hybrid.top1DirectChanges, [{ queryId: "RAGQ-001", questionId: "Q61", beforeGrade: null, afterGrade: 2 }]);
  assert.equal(result.algorithms.hybrid.delta.recallAt10, 0);
  after.algorithms.hybrid.queryResults[0].results[0].score++;
  assert.throws(() => compareEvaluations(before, after, prior, current), /rankings changed/);
});

test("comparison allows only byte-bound official MS typo metadata revisions with identical rankings", () => {
  const { benchmark, records } = fixture();
  const [record] = records;
  const questionId = record.identity.questionId;
  const beforeScope = {
    questionId, status: "MAPPED", marks: 7, alignment: "STANDALONE_SUBPART_ALIAS", entryIds: ["native"],
    entries: [{ id: "native", marks: 7, printedReference: "1(a)", answerText: ["printed answer"] }],
  };
  record.content.subQuestionStructure[0].markScheme = beforeScope;
  const revisedRecords = structuredClone(records);
  const afterScope = revisedRecords[0].content.subQuestionStructure[0].markScheme;
  afterScope.alignment = "VERIFIED_OFFICIAL_MS_TYPO";
  afterScope.officialMsTypoException = {
    questionId, msPdfSha256: record.sourceReferences.markScheme.fileHash,
    nativeEntryId: "native", printedReference: "1(a)", marks: 7,
    verifiedEvidence: { description: "Source comparison" }, humanReviewStatus: "PENDING_HUMAN_SIGN_OFF",
  };
  const search = query => [{ questionId: query, rank: 1, score: 1 }];
  const prior = { sha256: "e".repeat(64), records };
  const current = { sha256: "f".repeat(64), records: revisedRecords };
  const run = ({ sha256, records }) => ({
    ...evaluate(benchmark, records, () => ({ search })),
    datasetSha256: sha256, questionCorpusSha256: benchmark.questionCorpusSha256, queryCount: 60, cutoff: 10,
  });
  const before = run(prior);
  const after = run(current);
  assert.throws(() => compareEvaluations(before, after, benchmark, benchmark), /requires both evaluated source datasets/);
  const proof = compareEvaluations(before, after, benchmark, benchmark, { prior, current });
  assert.equal(proof.officialMsTypoMetadataOnly, true);
  assert.equal(proof.officialMsTypoChangedScopes, 1);
  assert.equal(proof.rankingsUnchanged, true);
  afterScope.entries[0].answerText[0] = "changed answer";
  assert.throws(() => compareEvaluations(before, after, benchmark, benchmark, { prior, current }),
    /content changed outside official MS typo metadata/);
});

#!/usr/bin/env node
"use strict";

const { createHash } = require("node:crypto");
const { createReadStream, readFileSync, writeFileSync } = require("node:fs");
const { performance } = require("node:perf_hooks");
const { createInterface } = require("node:readline");
const { isDeepStrictEqual, parseArgs } = require("node:util");

const ALGORITHMS = ["bm25", "vector", "hybrid"];
const LIMIT = 10;
const JUDGMENT_STATUS = "SOURCE_ANCHORED_PENDING_HUMAN_GATE_2";
const REVIEWED_JUDGMENT_STATUS = "SOURCE_ANCHORED_HUMAN_REVIEW_MERGED_AWAITING_GATE_2";
const SHA256 = /^[0-9a-f]{64}$/;

function requireEvidence(condition, message) {
  if (!condition) throw new Error(message);
}

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function loadDataset(path) {
  const digest = createHash("sha256");
  const input = createReadStream(path);
  input.on("data", (chunk) => digest.update(chunk));
  const records = [];
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    requireEvidence(line.trim(), "The retrieval dataset contains an empty record line");
    records.push(JSON.parse(line));
  }
  return { records, sha256: digest.digest("hex") };
}

function filterViolations(record, filters) {
  const { identity } = record;
  const totalMarks = record.content.subQuestionStructure.find((part) => part.kind === "QUESTION")?.marks;
  return Object.entries(filters).filter(([key, value]) => {
    if (key === "paperNumber") return identity.component[0] !== value;
    if (key === "minMarks") return !Number.isInteger(totalMarks) || totalMarks < value;
    return identity[key] !== value;
  }).map(([key]) => key);
}

function validateSource(source, record, label) {
  const qp = record.sourceReferences.questionPaper;
  const part = record.content.subQuestionStructure.find((node) => node.questionId === source?.leafId);
  const prompt = part?.prompt?.replace(/\s+/gu, " ").trim();
  requireEvidence(source && source.pdfSha256 === qp.fileHash && source.storageKey === qp.storageKey
    && Array.isArray(source.pages) && source.pages.length
    && new Set(source.pages).size === source.pages.length
    && source.pages.every((page) => qp.pages.includes(page) && part?.physicalPages?.includes(page))
    && typeof source.excerpt === "string" && source.excerpt.trim() && prompt?.includes(source.excerpt),
  `Judgment lacks a verified QP anchor: ${label}`);
}

function validateHumanJudgments(item, record, label, checkNumbers, gradeCounts) {
  const votes = item.humanJudgments;
  if (votes === undefined) return;
  requireEvidence(Array.isArray(votes) && votes.length > 0, `Missing human judgments: ${label}`);
  for (const vote of votes) {
    const { checkNumber, grade, reviewedScopeId, source, additionalSources } = vote;
    requireEvidence(Number.isInteger(checkNumber) && checkNumber > 0 && !checkNumbers.has(checkNumber)
      && [0, 1, 2].includes(grade) && Array.isArray(additionalSources)
      && typeof reviewedScopeId === "string" && (reviewedScopeId === item.questionId || reviewedScopeId.startsWith(`${item.questionId}-`)),
    `Invalid or duplicate human judgment: ${label}`);
    checkNumbers.add(checkNumber);
    gradeCounts[grade]++;
    const sources = [source, ...additionalSources];
    for (const anchor of sources) {
      validateSource(anchor, record, label);
      requireEvidence(anchor.leafId === reviewedScopeId || anchor.leafId.startsWith(`${reviewedScopeId}-`),
        `Human anchor is outside the reviewed scope: ${label}/${anchor.leafId}`);
    }
    requireEvidence(new Set(sources.map((anchor) => anchor.leafId)).size === sources.length,
      `Repeated human source scope: ${label}`);
  }
  requireEvidence(item.grade === Math.max(...votes.map(({ grade }) => grade))
    && votes.some((vote) => vote.grade === item.grade && isDeepStrictEqual(vote.source, item.source)),
  `Question grade or anchor disagrees with human judgments: ${label}`);
}

function validateBenchmark(benchmark, records) {
  const reviewed = benchmark.judgmentStatus === REVIEWED_JUDGMENT_STATUS;
  requireEvidence(reviewed || benchmark.judgmentStatus === JUDGMENT_STATUS, "Expected source-anchored candidate judgments");
  requireEvidence(benchmark.queryCount === 60 && benchmark.queries?.length === 60, "Required benchmark size is 60 queries");
  const humanReview = benchmark.humanReview;
  requireEvidence(!reviewed || (humanReview?.reviewedQueryCount === benchmark.queryCount
    && SHA256.test(humanReview.priorBenchmarkSha256) && SHA256.test(humanReview.progressSha256)),
  "Human-reviewed benchmark must bind its prior benchmark and review progress");
  const byId = new Map(records.map((record) => [record.identity.questionId, record]));
  requireEvidence(records.length === 1690 && byId.size === records.length, "Expected 1,690 unique R5 question records");
  requireEvidence(records.every((record) => record.provenance.canonicalSourceSha256 === benchmark.questionCorpusSha256),
    "Dataset and benchmark are bound to different canonical index bytes");

  const seen = new Set();
  const queries = new Set();
  const coverage = {};
  const gradeCounts = { 0: 0, 1: 0, 2: 0 };
  for (const query of benchmark.queries) {
    const { queryId, filters, relevance } = query;
    requireEvidence(/^RAGQ-\d{3}$/.test(queryId) && !seen.has(queryId), `Invalid or repeated benchmark ID: ${queryId}`);
    seen.add(queryId);
    requireEvidence(typeof query.query === "string" && query.query === query.query.trim() && query.query
      && !queries.has(query.query), `Missing or repeated query text: ${queryId}`);
    queries.add(query.query);

    requireEvidence(filters && ["0478", "9618"].includes(filters.syllabusCode) && /^[1-4]$/.test(filters.paperNumber),
      `Missing syllabus and paper coverage for ${queryId}`);
    const group = `${filters.syllabusCode}-paper-${filters.paperNumber}`;
    coverage[group] = (coverage[group] || 0) + 1;

    const judged = new Set();
    const checkNumbers = new Set();
    requireEvidence(Array.isArray(relevance) && relevance.some((judge) => judge.grade === 2),
      `No directly relevant question bound to ${queryId}`);
    for (const item of relevance) {
      const { questionId, grade, source } = item;
      const record = byId.get(questionId);
      requireEvidence(record && !judged.has(questionId) && [0, 1, 2].includes(grade),
        `Invalid, duplicate or missing judgment target: ${queryId}/${questionId}`);
      judged.add(questionId);
      requireEvidence(!filterViolations(record, filters).length, `Judgment violates search filters: ${queryId}/${questionId}`);
      const label = `${queryId}/${questionId}`;
      validateSource(source, record, label);
      if (reviewed) validateHumanJudgments(item, record, label, checkNumbers, gradeCounts);
    }
    requireEvidence(!reviewed || checkNumbers.size > 0, `No human relevance judgment for ${queryId}`);
  }
  requireEvidence(!reviewed || isDeepStrictEqual(humanReview.importedJudgmentsByGrade, gradeCounts),
    "Human judgment counts disagree with the reviewed benchmark");
  const expectedGroups = ["0478-paper-1", "0478-paper-2", "9618-paper-1", "9618-paper-2", "9618-paper-3", "9618-paper-4"];
  requireEvidence(expectedGroups.every((group) => coverage[group] === 10 && benchmark.coverageByPaper[group] === 10),
    "Benchmark must cover each syllabus and paper group equally");
  return { byId, coverage };
}

function relevanceMetrics(results, judgments) {
  const grades = new Map(judgments.map(({ questionId, grade }) => [questionId, grade]));
  const positives = judgments.filter((item) => item.grade > 0).length;
  const hitsAt = (limit) => results.slice(0, limit).filter((item) => grades.get(item.questionId) > 0).length;
  const firstHit = results.findIndex((item) => grades.get(item.questionId) > 0);
  const gain = (grade, index) => (2 ** grade - 1) / Math.log2(index + 2);
  const ideal = [...grades.values()].sort((a, b) => b - a).slice(0, LIMIT);
  const idealGain = ideal.reduce((sum, grade, index) => sum + gain(grade, index), 0);
  const actualGain = results.slice(0, LIMIT)
    .reduce((sum, item, index) => sum + gain(grades.get(item.questionId) ?? 0, index), 0);
  const top1Grade = grades.get(results[0]?.questionId) ?? null;
  const directlyRelevantCount = judgments.filter(({ grade }) => grade === 2).length;
  const directlyRelevantHits = results.slice(0, LIMIT).filter(({ questionId }) => grades.get(questionId) === 2).length;
  return {
    top1Grade,
    top1Relevant: top1Grade > 0,
    top1DirectlyRelevant: top1Grade === 2,
    knownPositiveCount: positives,
    knownPositiveHitsAt5: hitsAt(5),
    knownPositiveHitsAt10: hitsAt(10),
    recallAt5: positives ? hitsAt(5) / positives : 0,
    recallAt10: positives ? hitsAt(10) / positives : 0,
    directRecallAt10: directlyRelevantCount ? directlyRelevantHits / directlyRelevantCount : 0,
    precisionAt5: hitsAt(5) / 5,
    reciprocalRankAt10: firstHit < 0 ? 0 : 1 / (firstHit + 1),
    ndcgAt10: idealGain ? actualGain / idealGain : 0,
    judgedAt10: results.filter((item) => grades.has(item.questionId)).length,
    unjudgedAt10: results.filter((item) => !grades.has(item.questionId)).length,
    explicitNegativeAt10: results.filter((item) => grades.get(item.questionId) === 0).length,
  };
}

function resultCitation(record) {
  const { questionPaper, markScheme } = record.sourceReferences;
  return {
    qp: { storageKey: questionPaper.storageKey, pages: questionPaper.pages, sha256: questionPaper.fileHash },
    ms: { storageKey: markScheme.storageKey, pages: markScheme.pages, sha256: markScheme.fileHash },
  };
}

function summarize(results) {
  const mean = (key) => results.reduce((sum, result) => sum + result.metrics[key], 0) / results.length;
  const latencies = results.map(({ latencyMs }) => latencyMs).sort((a, b) => a - b);
  const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1];
  return {
    queries: results.length,
    top1RelevantCount: results.filter(({ metrics }) => metrics.top1Relevant).length,
    top1DirectCount: results.filter(({ metrics }) => metrics.top1DirectlyRelevant).length,
    recallAt5: mean("recallAt5"),
    recallAt10: mean("recallAt10"),
    directRecallAt10: mean("directRecallAt10"),
    precisionAt5: mean("precisionAt5"),
    mrrAt10: mean("reciprocalRankAt10"),
    ndcgAt10: mean("ndcgAt10"),
    meanJudgedAt10: mean("judgedAt10"),
    meanUnjudgedAt10: mean("unjudgedAt10"),
    meanExplicitNegativeAt10: mean("explicitNegativeAt10"),
    emptyQueries: results.filter((result) => result.results.length === 0).length,
    zeroKnownPositiveQueries: results.filter((result) => result.metrics.knownPositiveHitsAt10 === 0).length,
    returnedHitCount: results.reduce((sum, result) => sum + result.results.length, 0),
    filterViolationCount: results.reduce((sum, result) => sum + result.filterViolationCount, 0),
    qpCitationHitCount: results.flatMap((result) => result.results).filter(({ citations }) => citations.qp.pages.length).length,
    msCitationHitCount: results.flatMap((result) => result.results).filter(({ citations }) => citations.ms.pages.length).length,
    p95QueryLatencyMs: p95,
  };
}

function evaluate(benchmark, records, buildHybridRetriever) {
  const { byId, coverage } = validateBenchmark(benchmark, records);
  const retriever = buildHybridRetriever(records);
  const algorithms = {};
  for (const algorithm of ALGORITHMS) {
    const queryResults = benchmark.queries.map((query) => {
      const startedAt = performance.now();
      const results = retriever.search(query.query, { algorithm, filters: query.filters, limit: LIMIT });
      const latencyMs = performance.now() - startedAt;
      const judgments = new Map(query.relevance.map(({ questionId, grade }) => [questionId, grade]));
      requireEvidence(results.length <= LIMIT && new Set(results.map(({ questionId }) => questionId)).size === results.length,
        `Invalid result set: ${algorithm}/${query.queryId}`);
      const hits = results.map(({ questionId, score, rank }, index) => {
        const record = byId.get(questionId);
        requireEvidence(record && rank === index + 1 && Number.isFinite(score),
          `Invalid rank, score or question ID: ${algorithm}/${query.queryId}/${questionId}`);
        return {
          questionId, score, rank,
          relevance: judgments.get(questionId) ?? null,
          filterViolations: filterViolations(record, query.filters),
          citations: resultCitation(record),
        };
      });
      return {
        queryId: query.queryId,
        query: query.query,
        category: query.category,
        filters: query.filters,
        latencyMs,
        filterViolationCount: hits.filter((hit) => hit.filterViolations.length).length,
        metrics: relevanceMetrics(hits, query.relevance),
        results: hits,
      };
    });
    algorithms[algorithm] = { summary: summarize(queryResults), queryResults };
  }
  return { coverage, algorithms };
}

function verifyOfficialMsTypoMetadataChange(previous, revised, datasets) {
  const prior = datasets?.prior;
  const current = datasets?.current;
  requireEvidence(prior?.sha256 === previous.datasetSha256 && current?.sha256 === revised.datasetSha256,
    "Changed retrieval dataset requires both evaluated source datasets");
  requireEvidence(prior.records.length === current.records.length, "Retrieval dataset population changed");
  const previousAliases = new Set([
    "MONOTONIC_PART_NUMBER_ALIAS", "STANDALONE_SUBPART_ALIAS", "DUPLICATE_PRINTED_REFERENCE",
  ]);
  let changedScopes = 0;
  for (const [index, record] of current.records.entries()) {
    const before = prior.records[index];
    if (isDeepStrictEqual(before, record)) continue;
    const priorParts = before.content.subQuestionStructure;
    const unchangedParts = record.content.subQuestionStructure.map((part, partIndex) => {
      const scope = part.markScheme;
      const exception = scope?.officialMsTypoException;
      if (!exception) return part;
      const previousScope = priorParts[partIndex]?.markScheme;
      const printed = scope.entries?.[0];
      requireEvidence(previousAliases.has(previousScope?.alignment) && scope.alignment === "VERIFIED_OFFICIAL_MS_TYPO"
        && scope.status === "MAPPED" && scope.entries?.length === 1 && scope.entryIds?.length === 1
        && exception.questionId === part.questionId && exception.questionId === scope.questionId
        && exception.msPdfSha256 === record.sourceReferences.markScheme.fileHash
        && exception.nativeEntryId === printed?.id && exception.nativeEntryId === scope.entryIds[0]
        && exception.printedReference === printed.printedReference
        && exception.marks === scope.marks && exception.marks === printed.marks,
      `Unproven official MS typo metadata change: ${part.questionId}`);
      const { officialMsTypoException, ...comparableScope } = scope;
      changedScopes++;
      return { ...part, markScheme: { ...comparableScope, alignment: previousScope.alignment } };
    });
    requireEvidence(isDeepStrictEqual(before, {
      ...record, content: { ...record.content, subQuestionStructure: unchangedParts },
    }), `Retrieval content changed outside official MS typo metadata: ${record.identity.questionId}`);
  }
  requireEvidence(changedScopes > 0, "Different dataset SHA without a verified official MS typo metadata change");
  return {
    previousDatasetSha256: prior.sha256, revisedDatasetSha256: current.sha256,
    officialMsTypoMetadataOnly: true, officialMsTypoChangedScopes: changedScopes,
  };
}

function compareEvaluations(previous, revised, priorBenchmark, benchmark, datasets) {
  requireEvidence(previous.questionCorpusSha256 === revised.questionCorpusSha256
    && previous.cutoff === revised.cutoff && previous.queryCount === revised.queryCount,
  "A judgment comparison requires an identical corpus and cutoff");
  const datasetChange = previous.datasetSha256 === revised.datasetSha256
    ? {} : verifyOfficialMsTypoMetadataChange(previous, revised, datasets);
  const priorByQuery = new Map(priorBenchmark.queries.map((query) => [query.queryId, query]));
  const currentByQuery = new Map(benchmark.queries.map((query) => [query.queryId, query]));
  const algorithms = {};
  for (const algorithm of ALGORITHMS) {
    const beforeRows = previous.algorithms[algorithm].queryResults;
    const afterRows = revised.algorithms[algorithm].queryResults;
    requireEvidence(beforeRows.length === afterRows.length && afterRows.length === revised.queryCount,
      `Query coverage changed for ${algorithm}`);
    const top1DirectChanges = [];
    const top1RelevantChanges = [];
    const recallAt10Changes = [];
    const directRecallAt10Changes = [];
    const beforeMetrics = [];
    const afterMetrics = [];
    for (const [index, afterRow] of afterRows.entries()) {
      const beforeRow = beforeRows[index];
      const { queryId } = afterRow;
      const prior = priorByQuery.get(queryId);
      const current = currentByQuery.get(queryId);
      const orderedResults = (row) => row.results.map(({ relevance, ...hit }) => hit);
      requireEvidence(prior && current && prior.query === current.query && isDeepStrictEqual(prior.filters, current.filters)
        && beforeRow.queryId === queryId && beforeRow.query === afterRow.query && beforeRow.category === afterRow.category
        && isDeepStrictEqual(beforeRow.filters, afterRow.filters)
        && isDeepStrictEqual(orderedResults(beforeRow), orderedResults(afterRow)),
      `Query inputs or rankings changed: ${algorithm}/${queryId}`);
      const before = relevanceMetrics(beforeRow.results, prior.relevance);
      const after = relevanceMetrics(afterRow.results, current.relevance);
      for (const [row, labels] of [[beforeRow, prior.relevance], [afterRow, current.relevance]]) {
        const grades = new Map(labels.map(({ questionId, grade }) => [questionId, grade]));
        requireEvidence(row.results.every((hit) => hit.relevance === (grades.get(hit.questionId) ?? null)),
          `Stored result grades disagree with benchmark: ${algorithm}/${queryId}`);
      }
      beforeMetrics.push(before);
      afterMetrics.push(after);
      const rankChange = { queryId, questionId: afterRow.results[0]?.questionId ?? null,
        beforeGrade: before.top1Grade, afterGrade: after.top1Grade };
      if (before.top1DirectlyRelevant !== after.top1DirectlyRelevant) top1DirectChanges.push(rankChange);
      if (before.top1Relevant !== after.top1Relevant) top1RelevantChanges.push(rankChange);
      if (before.recallAt10 !== after.recallAt10) recallAt10Changes.push({ queryId, before: before.recallAt10, after: after.recallAt10 });
      if (before.directRecallAt10 !== after.directRecallAt10) {
        directRecallAt10Changes.push({ queryId, before: before.directRecallAt10, after: after.directRecallAt10 });
      }
    }
    const comparisonSummary = (metrics, summary) => ({
      top1RelevantCount: metrics.filter(({ top1Relevant }) => top1Relevant).length,
      top1DirectCount: metrics.filter(({ top1DirectlyRelevant }) => top1DirectlyRelevant).length,
      directRecallAt10: metrics.reduce((sum, row) => sum + row.directRecallAt10, 0) / metrics.length,
      ...Object.fromEntries(["recallAt5", "recallAt10", "mrrAt10", "ndcgAt10", "meanJudgedAt10", "zeroKnownPositiveQueries",
        "filterViolationCount"].map((key) => [key, summary[key]])),
    });
    const before = comparisonSummary(beforeMetrics, previous.algorithms[algorithm].summary);
    const after = comparisonSummary(afterMetrics, revised.algorithms[algorithm].summary);
    const delta = Object.fromEntries(Object.keys(before).map((key) => [key, after[key] - before[key]]));
    algorithms[algorithm] = { before, after, delta, top1DirectChanges, top1RelevantChanges, recallAt10Changes, directRecallAt10Changes };
  }
  return { rankingsUnchanged: true, ...datasetChange, algorithms };
}

async function main() {
  const { values } = parseArgs({ options: {
    dataset: { type: "string", default: "output/phase2-v1/retrieval-records.jsonl" },
    benchmark: { type: "string", default: "data/phase2-retrieval-benchmark.json" },
    output: { type: "string", default: "output/phase2-v1/retrieval-evaluation.json" },
    "baseline-evaluation": { type: "string" },
    "baseline-benchmark": { type: "string" },
    "baseline-dataset": { type: "string" },
    comparison: { type: "string" },
  } });
  const comparisonOptions = [values["baseline-evaluation"], values["baseline-benchmark"], values.comparison];
  requireEvidence(comparisonOptions.every(Boolean) || comparisonOptions.every((option) => option === undefined),
    "A comparison needs --baseline-evaluation, --baseline-benchmark and --comparison");
  requireEvidence(!values["baseline-dataset"] || values.comparison, "--baseline-dataset requires a comparison");
  const benchmarkBytes = readFileSync(values.benchmark);
  const benchmark = JSON.parse(benchmarkBytes);
  const dataset = await loadDataset(values.dataset);
  const { buildHybridRetriever } = require("../src/retrieval/hybridRetriever");
  const { coverage, algorithms } = evaluate(benchmark, dataset.records, buildHybridRetriever);
  const filterViolations = Object.values(algorithms).reduce((sum, { summary }) => sum + summary.filterViolationCount, 0);
  const report = {
    artifactId: "PAPERLENS_PHASE2_OFFLINE_RETRIEVAL_EVALUATION",
    status: filterViolations ? "BLOCKED_FILTER_VIOLATION" : "CANDIDATE_EVALUATED_AWAITING_HUMAN_GATE_2",
    algorithmScope: "Local BM25, local sparse TF-IDF cosine vector, and rank fusion. No external embedding provider was used.",
    metricScope: "Recall uses known grades 1 or 2 unless marked direct-only. Unjudged results are recorded independently.",
    judgmentStatus: benchmark.judgmentStatus,
    benchmarkSha256: hash(benchmarkBytes),
    benchmarkVersion: benchmark.benchmarkVersion,
    datasetSha256: dataset.sha256,
    questionCorpusSha256: benchmark.questionCorpusSha256,
    queryCount: benchmark.queryCount,
    coverageByPaper: coverage,
    cutoff: LIMIT,
    algorithms,
  };
  const reportBytes = JSON.stringify(report, null, 2) + "\n";
  let comparison;
  if (values.comparison) {
    const previousBytes = readFileSync(values["baseline-evaluation"]);
    const priorBenchmarkBytes = readFileSync(values["baseline-benchmark"]);
    const previous = JSON.parse(previousBytes);
    const priorBenchmark = JSON.parse(priorBenchmarkBytes);
    requireEvidence(previous.benchmarkSha256 === hash(priorBenchmarkBytes)
      && previous.benchmarkSha256 === benchmark.humanReview?.priorBenchmarkSha256,
    "Prior evaluation, benchmark and human review do not bind the same benchmark bytes");
    const priorDataset = values["baseline-dataset"] ? await loadDataset(values["baseline-dataset"]) : null;
    requireEvidence(!priorDataset || priorDataset.sha256 === previous.datasetSha256,
      "Prior evaluation does not bind the supplied baseline dataset");
    validateBenchmark(priorBenchmark, dataset.records);
    comparison = {
      artifactId: "PAPERLENS_PHASE2_SAME_RANKING_JUDGMENT_COMPARISON",
      previousEvaluationSha256: hash(previousBytes), revisedEvaluationSha256: hash(reportBytes),
      previousBenchmarkSha256: previous.benchmarkSha256, revisedBenchmarkSha256: report.benchmarkSha256,
      datasetSha256: dataset.sha256,
      queryCount: report.queryCount,
      ...compareEvaluations(previous, report, priorBenchmark, benchmark, { prior: priorDataset, current: dataset }),
    };
  }
  writeFileSync(values.output, reportBytes, { flag: "wx" });
  if (comparison) writeFileSync(values.comparison, JSON.stringify(comparison, null, 2) + "\n", { flag: "wx" });
  process.stdout.write(JSON.stringify({
    status: report.status,
    queries: report.queryCount,
    benchmarkSha256: report.benchmarkSha256,
    datasetSha256: report.datasetSha256,
    metrics: Object.fromEntries(Object.entries(algorithms).map(([name, { summary }]) => [name, summary])),
  }) + "\n");
  if (filterViolations) process.exitCode = 1;
}

module.exports = { compareEvaluations, evaluate, relevanceMetrics, validateBenchmark };

if (require.main === module) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

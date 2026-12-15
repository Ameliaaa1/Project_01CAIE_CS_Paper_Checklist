"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { inflateRawSync } = require("node:zlib");
const { buildHybridRetriever, matches, tokenize, validateFilters, CONFIG } = require("./hybridRetriever");
const { removalNotice } = require("./scopeEvidence");
const { normalizeRetrievalText } = require("./inputQuality");

const ROOT = path.resolve(__dirname, "../..");
const DEFAULT_INDEX_DIRECTORY = path.join(ROOT, "generated/production-rag-index");
const BASELINE_RELATIVE_PATH = "data/phase2-v1-r6-golden-baseline.json";
const INDEX_FORMAT = "PAPERLENS_PRODUCTION_RAG_INDEX_1";
const RECORD_CONTRACT = "RAG-RETRIEVAL-RECORD-1.0";
const WITHDRAWN = "WITHDRAWN_BY_SCHEME";
const SHA256 = /^[0-9a-f]{64}$/;
const ASSET_PATH = /^crops\/[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*\.png$/i;
const REQUIRED_INDEX_FILES = ["catalogue.json", "records.deflate", "vectors.local.json"];
const MIN_DENSE_RECOMMENDATION_COSINE = 0.55;

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function readApprovedBaseline(baselinePath) {
  const bytes = await fs.readFile(baselinePath);
  const manifest = JSON.parse(bytes);
  const decisions = manifest.humanGate;
  if (manifest.artifactId !== "PAPERLENS_PHASE2_V1_R6_GOLDEN_BASELINE" || manifest.status !== "APPROVED" ||
      decisions?.gate !== "Human Gate #2" || decisions.decision !== "APPROVED" ||
      decisions.humanReview !== "HUMAN_REVIEW_PASS" || decisions.reviewed?.pass !== 74 ||
      decisions.reviewed?.total !== 74 || manifest.productionVectorIndexAuthorized !== true ||
      manifest.phase2Directory !== "output/phase2-v1-r6" ||
      manifest.upstreamPhase1Baseline?.path !== "data/phase1-r5-golden-baseline.json") {
    throw new Error("Production RAG index requires the approved Phase 2 R6 baseline");
  }
  return { baseline: manifest, baselineSha256: digest(bytes) };
}

function matchesProvider(provider, metadata) {
  return Boolean(provider && metadata && typeof provider.embed === "function" &&
    typeof provider.id === "string" && provider.id.trim() && provider.id === metadata.id &&
    typeof provider.model === "string" && provider.model.trim() && provider.model === metadata.model);
}

function loadEmbeddingProvider(modulePath, root = ROOT) {
  if (!modulePath) return null;
  const provider = require(path.resolve(root, modulePath));
  if (!matchesProvider(provider, provider)) throw new Error("Embedding provider must declare id, model and embed()");
  return provider;
}

function normalizeEmbedding(vector, dimension) {
  if (!Array.isArray(vector) || !vector.length || (dimension !== undefined && vector.length !== dimension) ||
      !vector.every(Number.isFinite)) throw new Error("Embedding provider returned an invalid vector");
  const magnitude = Math.hypot(...vector);
  if (!magnitude || !Number.isFinite(magnitude)) throw new Error("Embedding provider returned a zero or unbounded vector");
  return vector.map(value => value / magnitude);
}

function assessmentStatus(scope) {
  return scope.markScheme?.assessmentStatus === WITHDRAWN ||
    scope.markScheme?.entries?.some(entry => entry.assessmentStatus === WITHDRAWN) ? WITHDRAWN : "ASSESSED";
}

function catalogueRow(record, offset, compressedBytes, raw) {
  const assessmentScopes = record.content.subQuestionStructure.map(scope => {
    const status = assessmentStatus(scope);
    const notice = scope.markScheme?.entries?.filter(entry => entry.assessmentStatus === WITHDRAWN)
      .flatMap(entry => entry.answerText).join("\n");
    return {
      scopeId: scope.questionId, reference: scope.printedReference, marks: scope.marks,
      physicalPages: scope.physicalPages, assessed: Boolean(scope.markScheme),
      assessmentStatus: status, withdrawn: status === WITHDRAWN,
      ...(status === WITHDRAWN && { officialNotice: notice || null }),
    };
  });
  const identity = record.identity;
  const withdrawn = assessmentScopes[0].withdrawn ||
    assessmentScopes.filter(scope => scope.assessed).every(scope => scope.withdrawn);
  return {
    identity, scopeId: identity.questionId, marks: assessmentScopes[0].marks,
    text: normalizeRetrievalText(record.content.questionText).slice(0, 420),
    sourceReferences: record.sourceReferences, assessmentScopes, withdrawn,
    offset, compressedBytes, recordBytes: raw.length, recordSha256: digest(raw),
  };
}

function localSearchDocument(summary, source) {
  return { identity: summary.identity, content: {
    questionText: source?.questionText,
    markSchemeText: source?.markSchemeText,
    subQuestionStructure: [{ marks: summary.marks }]
  } };
}

// Keep a phrase such as a compound identifier bound to the part that
// actually names it. Repetitions count once. The excerpt stays verbatim.
function scopeScore(terms, words, answer) {
  const hits = new Set(words);
  let phrase = 0;
  for (let i = 1; i < terms.length; i++) {
    const left = terms[i - 1], right = terms[i];
    if (hits.has(left + right) || hits.has(left + "_" + right)) {
      hits.add(left).add(right);
      phrase = 1;
    } else if (hits.has(left) && words.some((word, j) => word === left && words[j + 1] === right)) {
      phrase = 1;
    }
  }
  return terms.reduce((sum, term) => sum + (hits.has(term) ? 3 : answer?.has(term) ? 1 : 0), phrase);
}

function hitOrder(left, right) {
  return right.score - left.score || (left.questionId < right.questionId ? -1 : 1);
}

function fuseRanks(local, dense, limit) {
  const rankScores = new Map();
  for (const candidates of [local, dense]) {
    for (const [index, candidate] of candidates.entries()) {
      const id = candidate.questionId;
      rankScores.set(id, (rankScores.get(id) || 0) + 1 / (CONFIG.fusionConstant + index + 1));
    }
  }
  return [...rankScores].map(([questionId, score]) => ({ questionId, score }))
    .sort(hitOrder).slice(0, limit).map((item, index) => ({ ...item, rank: index + 1 }));
}

async function loadProductionRagIndex({
  directory = DEFAULT_INDEX_DIRECTORY,
  baselinePath = path.join(ROOT, BASELINE_RELATIVE_PATH),
  embeddingProvider = null,
} = {}) {
  const { baseline, baselineSha256 } = await readApprovedBaseline(baselinePath);
  const manifest = JSON.parse(await fs.readFile(path.join(directory, "manifest.json"), "utf8"));
  if (manifest.format !== INDEX_FORMAT || manifest.recordContract !== RECORD_CONTRACT ||
      manifest.source?.phase2BaselineSha256 !== baselineSha256 ||
      manifest.source.phase2TreeSha256 !== baseline.phase2TreeSha256 ||
      manifest.source.phase1BaselineSha256 !== baseline.upstreamPhase1Baseline.sha256 ||
      manifest.source.questionIndexSha256 !== baseline.upstreamPhase1Baseline.candidateQuestionIndexSha256 ||
      manifest.source.retrievalRecordsSha256 !== baseline.phase2Files["retrieval-records.jsonl"] ||
      manifest.source.alignmentSha256 !== baseline.phase2Files["mark-scheme-alignment.jsonl"] ||
      manifest.source.r6ApprovalSha256 !== baseline.evidenceSha256["data/human-gate2-r6-review-results.json"]) {
    throw new Error("Production RAG index source does not match the approved R6 bytes");
  }

  async function readFile(file) {
    const expected = manifest.files?.[file];
    if (!expected || !SHA256.test(expected.sha256)) throw new Error(`Missing production RAG file binding: ${file}`);
    const bytes = await fs.readFile(path.join(directory, file));
    if (bytes.length !== expected.bytes || digest(bytes) !== expected.sha256) {
      throw new Error(`Production RAG file changed: ${file}`);
    }
    return bytes;
  }

  const [catalogueBytes, archive, sparseBytes] = await Promise.all(REQUIRED_INDEX_FILES.map(readFile));
  const catalogue = JSON.parse(catalogueBytes);
  const sourceHash = createHash("sha256");
  const questions = new Map();
  const scopes = new Map();
  const withdrawnQuestions = new Set();
  const additionalNotices = new Map();
  const localDocuments = [];
  let totalAssessments = 0;
  let withdrawnAssessments = 0;
  let nextOffset = 0;

  for (const row of catalogue) {
    const questionId = row.identity.questionId;
    if (!questionId || questions.has(questionId) || row.scopeId !== questionId || row.offset !== nextOffset ||
        !Number.isSafeInteger(row.compressedBytes) || row.compressedBytes < 1 ||
        !Number.isSafeInteger(row.recordBytes) || row.recordBytes < 1 || !SHA256.test(row.recordSha256) ||
        row.offset + row.compressedBytes > archive.length) throw new Error("Invalid production RAG catalogue row");
    nextOffset += row.compressedBytes;
    const bytes = readRecordBytes(row);
    sourceHash.update(bytes).update("\n");
    const record = JSON.parse(bytes);
    if (JSON.stringify(row) !== JSON.stringify(catalogueRow(record, row.offset, row.compressedBytes, bytes))) {
      throw new Error(`Production RAG catalogue does not match source: ${questionId}`);
    }
    const notice = removalNotice(record);
    if (notice) additionalNotices.set(row, notice);
    questions.set(questionId, row);
    localDocuments.push(localSearchDocument(row, record.content));
    if (row.withdrawn) withdrawnQuestions.add(questionId);
    for (const scope of row.assessmentScopes) {
      if (!scope.scopeId || scopes.has(scope.scopeId)) throw new Error("Duplicate production RAG scope identity");
      scopes.set(scope.scopeId, { row, scope });
      if (scope.assessed) totalAssessments++;
      if (scope.withdrawn) withdrawnAssessments++;
    }
    if (scopes.get(questionId)?.row !== row) throw new Error("Missing production RAG root scope");
  }
  if (nextOffset !== archive.length || sourceHash.digest("hex") !== manifest.source.retrievalRecordsSha256 ||
      questions.size !== manifest.summary.questions || totalAssessments !== manifest.summary.assessmentScopes ||
      withdrawnAssessments !== manifest.summary.withdrawnAssessmentScopes) {
    throw new Error("Production RAG archive does not reproduce the approved R6 records");
  }

  // Apply only to the in-memory discovery catalogue after R6 verification.
  // Phase B still reconstructs its signed base from untouched record bytes.
  for (const [row, officialNotice] of additionalNotices) {
    withdrawnQuestions.add(row.identity.questionId);
    row.withdrawn = true;
    Object.assign(row.assessmentScopes[0], { withdrawn: true, assessmentStatus: WITHDRAWN, officialNotice });
  }

  const local = buildHybridRetriever(localDocuments, { savedIndex: JSON.parse(sparseBytes) });
  let dense;
  if (manifest.embeddingProvider) {
    const artifact = JSON.parse(await readFile("vectors.provider.json"));
    if (artifact.id !== manifest.embeddingProvider.id || artifact.model !== manifest.embeddingProvider.model ||
        artifact.dimension !== manifest.embeddingProvider.dimension || artifact.documents.length !== catalogue.length ||
        artifact.documents.some((item, index) => item.questionId !== catalogue[index].identity.questionId ||
          !Array.isArray(item.vector) || item.vector.length !== artifact.dimension || !item.vector.every(Number.isFinite))) {
      throw new Error("Production RAG provider vector identity mismatch");
    }
    if (matchesProvider(embeddingProvider, artifact)) dense = artifact;
  }

  function readRecordBytes(row) {
    const bytes = inflateRawSync(archive.subarray(row.offset, row.offset + row.compressedBytes),
      { maxOutputLength: row.recordBytes });
    if (bytes.length !== row.recordBytes || digest(bytes) !== row.recordSha256) {
      throw new Error(`Production RAG record changed: ${row.identity.questionId}`);
    }
    return bytes;
  }

  function getQuestionSummary(questionId) {
    const match = scopes.get(questionId);
    if (!match) return null;
    const { row, scope } = match;
    const { identity, text, sourceReferences, assessmentScopes } = row;
    const withdrawn = scope.withdrawn || (scope.scopeId === identity.questionId && row.withdrawn);
    const officialNotice = scope.officialNotice || (withdrawn && assessmentScopes
      .map(item => item.officialNotice).filter(Boolean).join("\n")) || null;
    return {
      questionId: identity.questionId, canonicalQuestionId: identity.questionId, scopeId: scope.scopeId,
      identity, questionText: text, marks: scope.marks, assessmentStatus: withdrawn ? WITHDRAWN : scope.assessmentStatus,
      withdrawn, officialNotice, sourceReferences, assessmentScopes,
    };
  }

  function getQuestion(questionId) {
    const match = scopes.get(questionId);
    if (!match) return null;
    const summary = getQuestionSummary(questionId);
    return { ...summary, record: JSON.parse(readRecordBytes(match.row)) };
  }

  async function getQuestionAsset({ questionId, nodeId }) {
    const result = getQuestion(questionId);
    const node = result?.record.content.subQuestionStructure[0].semanticNodes?.find(item => item.nodeId === nodeId);
    if (!node?.visualAsset) return null;
    if (!ASSET_PATH.test(node.visualAsset) || !node.visualAssetSourceIdentityVerified ||
        manifest.files?.[node.visualAsset]?.sha256 !== node.assetSha256) {
      throw new Error("Question asset is missing its approved R5 binding");
    }
    return { bytes: await readFile(node.visualAsset), contentType: "image/png", sha256: node.assetSha256 };
  }

  function listQuestions(filters = {}, { includeWithdrawn = false } = {}) {
    validateFilters(filters);
    return catalogue.filter(row => (includeWithdrawn || !row.withdrawn) && matches(localSearchDocument(row), filters))
      .map(row => getQuestionSummary(row.identity.questionId));
  }

  async function denseMatches(normalized, filters, excluded) {
    const [embedding] = await embeddingProvider.embed([normalized]);
    const queryVector = normalizeEmbedding(embedding, dense.dimension);
    return dense.documents.filter((item, index) =>
      !excluded.has(item.questionId) && matches(localSearchDocument(catalogue[index]), filters))
      .map(({ questionId, vector }) => ({ questionId,
        score: vector.reduce((value, component, index) => value + component * queryVector[index], 0) }))
      .sort(hitOrder);
  }

  function excludedQuestions(excludeQuestionId, includeWithdrawn) {
    const excluded = includeWithdrawn ? new Set() : new Set(withdrawnQuestions);
    if (excludeQuestionId) excluded.add(scopes.get(excludeQuestionId)?.row.identity.questionId ?? excludeQuestionId);
    return excluded;
  }

  async function search(query, {
    filters = {}, limit = 10, algorithm = "hybrid", excludeQuestionId, includeWithdrawn = false,
  } = {}) {
    const normalized = normalizeRetrievalText(query);
    const excluded = excludedQuestions(excludeQuestionId, includeWithdrawn);
    // Run the verified local algorithm even if the optional provider is unavailable.
    const localHits = local.search(normalized, { filters, limit, algorithm, excludeQuestionIds: excluded });
    let hits = localHits;
    let rankingSource = "LOCAL_SPARSE";
    if (dense && normalized && algorithm === "hybrid") {
      try {
        const denseHits = (await denseMatches(normalized, filters, excluded)).slice(0, limit);
        hits = fuseRanks(localHits, denseHits, limit);
        rankingSource = "LOCAL_AND_PROVIDER_HYBRID";
      } catch {
        // A transient or incompatible provider never replaces the local result.
      }
    }
    return hits.map(hit => ({ ...hit, rankingSource, summary: getQuestionSummary(hit.questionId) }));
  }

  function discoveryResult(hit, terms, taskMatch) {
    const question = getQuestion(hit.questionId);
    const available = question.record.content.subQuestionStructure
      .filter(scope => scope.prompt && !scopes.get(scope.questionId)?.scope.withdrawn)
      .map(scope => {
        const prompt = normalizeRetrievalText(scope.prompt);
        const score = scopeScore(terms, tokenize(prompt));
        return { scope, prompt, score, preferred: !!taskMatch?.(scope) };
      });
    const candidates = available.filter(item => item.score > 0 || item.preferred)
      .sort((left, right) => Number(right.preferred) - Number(left.preferred) || right.score - left.score ||
        Number(right.scope.kind === "LEAF") - Number(left.scope.kind === "LEAF"));
    let choice = candidates[0];
    if (!choice && hit.rankingSource === "LOCAL_SPARSE") {
      // A verified MS entry can locate an existing hit when the question
      // uses a paraphrase. Score each entry separately. On a tie, keep the
      // whole question. Only print the original prompt, never the answer.
      const score = local.scopeClues(terms);
      const parts = question.record.content.subQuestionStructure;
      const anchored = available.filter(({ scope }) => parts.length === 1 || scope.kind === "LEAF")
        .map(item => ({ item, strength: Math.max(score(item.prompt),
          ...(item.scope.markScheme?.entries || []).map(entry => score(entry.answerText?.join(" ") || ""))) }))
        .sort((left, right) => right.strength - left.strength);
      if (anchored[0]?.strength > (anchored[1]?.strength || 0)) choice = anchored[0].item;
    }
    const scopeDetails = choice && {
      excerpt: choice.prompt.slice(0, 420),
      matchedScopeId: choice.scope.questionId,
      matchedReference: choice.scope.printedReference,
      matchedPages: choice.scope.physicalPages,
      matchedMarks: choice.scope.marks,
    };
    return { ...hit, summary: getQuestionSummary(hit.questionId), ...scopeDetails, ...(taskMatch && { preferred: !!choice?.preferred }) };
  }

  async function searchDiscovery(query, {
    filters = {}, limit = 10, algorithm = "hybrid", excludeQuestionId, includeWithdrawn = false,
    includeRecommendations = true, promptPriority, taskMatch
  } = {}) {
    const normalized = normalizeRetrievalText(query);
    const excluded = excludedQuestions(excludeQuestionId, includeWithdrawn);
    const poolLimit = promptPriority && Number.isInteger(limit) && limit > 0 && limit <= 100
      ? Math.min(100, limit * 4) : limit;
    const options = { filters, limit: poolLimit, algorithm, excludeQuestionIds: excluded };
    const { hits: pool, relatedHits = [], total, queryRecognized, resolvedQuery, groupBound } = local.discover(normalized, options);
    // Keep the best exact matches at the front. When an instruction uses
    // plurals, also consider singular forms for the remaining slots, with
    // identical filters and evidence thresholds. Neither call embeds text.
    const expanded = promptPriority && pool.length > 0 && /\b[a-z]{4,}s\b/i.test(normalized)
      ? local.discover(normalized, { ...options, matchPlural: true }) : null;
    const fixed = new Map(pool.slice(0, 2).map(hit => [hit.questionId, hit]));
    const candidates = expanded ? [...fixed.values(), ...expanded.hits.filter(hit => !fixed.has(hit.questionId))] : pool;
    const hits = !promptPriority ? pool : candidates.map(hit => ({
      hit, priority: fixed.has(hit.questionId) ? Infinity : promptPriority(getQuestion(hit.questionId).record)
    })).sort((a, b) => b.priority - a.priority || a.hit.rank - b.hit.rank)
      .slice(0, limit).map(({ hit }, i) => ({ ...hit, rank: i + 1 }));
    const totalMatches = expanded ? Math.max(total, expanded.total, candidates.length) : total;
    const terms = [...new Set(tokenize(resolvedQuery || normalized))];
    const primaryIds = new Set(hits.map(hit => hit.questionId));
    const recommendations = includeRecommendations ? relatedHits.filter(hit => !primaryIds.has(hit.questionId)).map((hit, index) => discoveryResult({
      ...hit, rank: index + 1, rankingSource: "LOCAL_SPARSE_RECOMMENDATION"
    }, terms)) : [];
    const recommendationLimit = Math.min(8, limit);
    if (includeRecommendations && dense && queryRecognized && !groupBound && algorithm === "hybrid" &&
        totalMatches < limit && recommendations.length < recommendationLimit) {
      try {
        const lexical = new Set([...hits, ...relatedHits].map(hit => hit.questionId));
        const supplemental = (await denseMatches(resolvedQuery || normalized, filters, excluded))
          .filter(hit => hit.score >= MIN_DENSE_RECOMMENDATION_COSINE && !lexical.has(hit.questionId));
        const firstRank = recommendations.length + 1;
        recommendations.push(...supplemental.slice(0, recommendationLimit - recommendations.length)
          .map((hit, i) => discoveryResult({ ...hit, rank: firstRank + i, rankingSource: "PROVIDER_DENSE_RECOMMENDATION" }, terms)));
      } catch {
        // Provider failures leave the verified lexical results available.
      }
    }
    return {
      matches: hits.map(hit => discoveryResult({ ...hit, rankingSource: "LOCAL_SPARSE" }, terms, taskMatch))
        .sort((a, b) => Number(!!b.preferred) - Number(!!a.preferred))
        .map(({ preferred, ...hit }, index) => ({ ...hit, rank: index + 1 })),
      recommendations,
      truncated: totalMatches > hits.length,
      totalMatches
    };
  }

  const sectionIndexes = new WeakMap();

  function sectionIndex(sectionRows) {
    const cached = sectionIndexes.get(sectionRows);
    if (cached) return cached;

    const questions = new Map();
    for (const { questionId, scopeId, studyPaperNumber } of sectionRows) {
      const question = questions.get(questionId) || { record: getQuestion(questionId)?.record, scopes: [], studyPaperNumber };
      const binding = scopes.get(scopeId);
      const scope = question.record?.content.subQuestionStructure.find(item => item.questionId === scopeId);
      if (!scope || binding?.row.identity.questionId !== questionId || binding.row.withdrawn || binding.scope.withdrawn) {
        throw new Error("Section scope no longer matches the verified question record");
      }
      const prompt = normalizeRetrievalText(scope.prompt);
      const answer = normalizeRetrievalText((scope.markScheme?.entries || []).flatMap(entry => entry.answerText || []).join(" "));
      question.scopes.push({ scope, prompt, answer, promptTerms: tokenize(prompt), answerTerms: new Set(tokenize(answer)) });
      questions.set(questionId, question);
    }

    const documents = [...questions.values()].map(({ record, scopes: eligible, studyPaperNumber }) => ({
      identity: record.identity, studyPaperNumber,
      content: {
        questionText: eligible.map(item => item.prompt).join(" "),
        markSchemeText: eligible.map(item => item.answer).join(" "),
        subQuestionStructure: [record.content.subQuestionStructure[0]],
      },
    }));
    const index = { questions, retriever: buildHybridRetriever(documents) };
    sectionIndexes.set(sectionRows, index);
    return index;
  }

  function sectionScopeFor(question, terms) {
    let best;
    let bestScore = -1;
    for (const item of question.scopes) {
      const score = scopeScore(terms, item.promptTerms, item.answerTerms);
      if (score > bestScore) {
        best = item;
        bestScore = score;
      }
    }
    return best;
  }

  function getSectionQuestion(sectionRows, scopeId, query) {
    const rootId = scopes.get(scopeId)?.row.identity.questionId;
    const question = sectionIndex(sectionRows).questions.get(rootId);
    if (!question) return null;
    const chosen = rootId === scopeId
      ? sectionScopeFor(question, [...new Set(tokenize(query))])
      : question.scopes.find(item => item.scope.questionId === scopeId);
    return chosen ? { ...getQuestionSummary(chosen.scope.questionId), record: question.record } : null;
  }

  function searchSectionDiscovery(query, { sectionRows, filters = {}, limit = 10 } = {}) {
    const index = sectionIndex(sectionRows);
    const normalized = normalizeRetrievalText(query);
    const { hits, relatedHits = [], total, resolvedQuery } = index.retriever.discover(normalized, { filters, limit });
    const terms = [...new Set(tokenize(resolvedQuery || normalized))];
    const match = hit => {
      const { scope, prompt } = sectionScopeFor(index.questions.get(hit.questionId), terms);
      return { questionId: hit.questionId, score: hit.score, excerpt: prompt.slice(0, 420), scopeId: scope.questionId };
    };
    return {
      matches: hits.map(match),
      recommendations: relatedHits.map(match),
      truncated: total > hits.length,
    };
  }

  return {
    manifest, directory, getQuestion, getQuestionSummary, getQuestionAsset, listQuestions,
    search, searchDiscovery, getSectionQuestion, searchSectionDiscovery
  };
}

module.exports = {
  ASSET_PATH, BASELINE_RELATIVE_PATH, DEFAULT_INDEX_DIRECTORY, INDEX_FORMAT, RECORD_CONTRACT,
  REQUIRED_INDEX_FILES, SHA256, WITHDRAWN, catalogueRow, digest,
  loadEmbeddingProvider, loadProductionRagIndex, matchesProvider, normalizeEmbedding, readApprovedBaseline,
};

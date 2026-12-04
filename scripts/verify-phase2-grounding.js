"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { sha256File, readJsonLines } = require("./phase2-corpus");
const { resolveEvidence, reviewQuestion, VISUAL_REQUIRED } = require("../src/retrieval/groundedQuestionReview");

const WITHDRAWN_QUESTION_ID = "0478-S23-QP-22-Q5";
const VERIFIED = "VERIFIED_SOURCE_REFERENCES";
const requestFor = (task, leafId) => ({ task, leafId, ...(task === "grade" && { answer: "Offline test input" }) });
const readJson = async file => JSON.parse(await fs.readFile(file, "utf8"));

async function isolatedPhase2Directory(root, directory) {
  const resolved = path.resolve(directory);
  if (path.dirname(resolved) !== path.join(root, "output") ||
      !/^phase2-v1(?:-[a-z0-9-]+)?$/.test(path.basename(resolved)) ||
      await fs.realpath(resolved) !== resolved) throw new Error("An isolated Phase 2 directory is required");
  return resolved;
}

async function offlineProvider(payload) {
  const markSchemes = payload.citations.filter(item => item.id.startsWith("MS:") && item.text.trim());
  const prompt = payload.citations[0];
  if (!markSchemes.length) throw new Error("A grounding example cannot run without MS text");
  const markingCitations = markSchemes.map(item => ({ id: item.id, quote: item.text }));
  return {
    text: markingCitations.map(citation => citation.quote).join("\n\n"),
    ...(payload.task === "grade" && { score: 0 }),
    citations: [{ id: prompt.id, quote: prompt.text.trim().split("\n")[0] }, ...markingCitations],
  };
}

async function readShortExcerptTargets(root, previousDirectory, queryIds) {
  const progressFile = path.join(root, "data/human-gate2-review-progress.json");
  const previousFile = path.join(previousDirectory, "grounded-review.json");
  const [progressBytes, previousBytes] = await Promise.all([fs.readFile(progressFile), fs.readFile(previousFile)]);
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  const progress = JSON.parse(progressBytes);
  const previous = JSON.parse(previousBytes);
  const previousPath = path.relative(root, previousFile).split(path.sep).join("/");
  const sha256 = digest(previousBytes);
  if (progress.sourceSha256?.[previousPath] !== sha256 ||
      progress.totalQueryCount !== queryIds.length || progress.reviewedQueryCount !== queryIds.length ||
      progress.records?.length !== queryIds.length || previous.rows?.length !== queryIds.length) {
    throw new Error("Completed human review and its original grounding report are required for excerpt comparison");
  }
  const targets = [];
  for (const [index, queryId] of queryIds.entries()) {
    const review = progress.records[index];
    const oldRow = previous.rows[index];
    if (review.queryId !== queryId || oldRow.queryId !== queryId) throw new Error("Excerpt comparison query order mismatch");
    const checks = review.checks.filter(check => check.citationExcerptSufficiency === "TOO_SHORT");
    if (!checks.length) continue;
    const [check] = checks;
    if (checks.length !== 1 || check.citationVerdict !== "PASS" ||
        check.questionId !== oldRow.questionId || check.leafId !== oldRow.scopeId ||
        check.hybridRank !== oldRow.retrievedRank || oldRow.grading?.status !== VERIFIED ||
        !oldRow.grading.text?.trim()) throw new Error(`Unbound prior excerpt review: ${queryId}`);
    targets.push({
      queryId,
      questionId: check.questionId,
      scopeId: check.leafId,
      previousExcerpt: oldRow.grading.text,
      previousMarkSchemeCitations: oldRow.grading.citations.filter(citation => citation.id.startsWith("MS:")),
      reviewerNote: check.reviewNote,
    });
  }
  return {
    targets,
    baseline: { path: previousPath, sha256, reviewProgressSha256: digest(progressBytes) },
  };
}

function markSchemeSourceRegions(scope, rich = false) {
  return scope.markScheme.entries.flatMap(entry => entry.parts.map(part => ({
    entryId: entry.id,
    page: part.page,
    answerBbox: part.answerBbox,
    blockTypes: part.blocks.map(block => block.type),
    figureRefs: part.blocks.filter(block => block.type === "FIGURE").map(block => ({
      bbox: block.bbox, sourceImageDigest: block.sourceImageDigest,
      ...(rich && block.ownership && { ownership: block.ownership }),
    })),
    tables: part.blocks.filter(block => block.type === "TABLE").map(block => rich ? block : ({
      bbox: block.bbox,
      rows: block.rows.map(row => row.map(({ rowIndex, columnIndex, rowSpan, colSpan, bbox, text }) => ({
        rowIndex, columnIndex, rowSpan, colSpan, bbox, text,
      }))),
    })),
  })));
}

function sourceExcerptFor(record, scopeId) {
  const binding = resolveEvidence(record, scopeId, "explain");
  if (binding.status !== "BOUND") return null;
  const citations = binding.citations.filter(reference => reference.id.startsWith("MS:") && reference.text.trim())
    .map(({ text, ...reference }) => ({ ...reference, quote: text }));
  return {
    status: "EXACT_NATIVE_EXCERPT", scopeId: binding.scopeId,
    text: citations.map(reference => reference.quote).join("\n\n"), citations,
  };
}

function physicalAnswerLines(entry) {
  return entry.parts.flatMap(part => part.blocks.flatMap(block => (
    block.type === "TABLE" ? block.rows.flatMap(row => row.flatMap(cell => cell.lines || [])) : block.lines || []
  ).map(line => ({ ...line, page: part.page }))));
}

function applyDetachedFragmentExclusions(line, citationId) {
  const exclude = line.displayExclusions || [];
  const one = exclude[0];
  const span = line.sourceSpans?.[one?.spanIndex];
  const raw = span?.sourceText?.trim();
  if (exclude.length !== 1 || one.reason !== "DETACHED_FRAGMENT_AFTER_RUBRIC_HEADING" ||
      !raw || span.sourceText !== one.sourceText || !line.text.endsWith(raw) ||
      line.text.slice(0, -raw.length).trimEnd() !== line.displayText ||
      JSON.stringify(one.bbox) !== JSON.stringify(span.bbox) ||
      !Number.isFinite(one.gapPdfPoints) || one.gapPdfPoints <= 0) {
    throw new Error(`Unverified visual excerpt exclusion: ${citationId}`);
  }
  return { ...one, citationId, page: line.page, lineBbox: line.bbox, retainedLineText: line.text };
}

function buildExcerptPresentation(scope, sourceExcerpt) {
  const entries = new Map(scope.markScheme.entries.map(entry => [`MS:${entry.id}`, entry]));
  const displayExclusions = [];
  const citations = sourceExcerpt.citations.map(reference => {
    const entry = entries.get(reference.id);
    const lines = physicalAnswerLines(entry);
    if (!lines.some(line => line.displayText !== undefined || line.displayExclusions?.length)) return reference;
    if (lines.map(line => line.text).join("\n") !== reference.quote) {
      throw new Error(`Raw excerpt does not match the annotated source lines: ${reference.id}`);
    }
    const quote = lines.map(line => {
      if (line.displayText === undefined && !line.displayExclusions?.length) return line.text;
      displayExclusions.push(applyDetachedFragmentExclusions(line, reference.id));
      return line.displayText;
    }).join("\n");
    return { ...reference, quote };
  });
  if (!displayExclusions.length) return null;
  return {
    status: "PRESENTATION_WITH_SOURCE_EXCLUSIONS", text: citations.map(reference => reference.quote).join("\n\n"),
    citations, displayExclusions,
  };
}

async function replayShortExcerpt(record, target, { rich = false } = {}) {
  const { scopeId, previousExcerpt } = target;
  const scope = record?.content.subQuestionStructure.find(item => item.questionId === scopeId);
  if (!scope) throw new Error(`Missing excerpt replay scope: ${target.queryId}/${scopeId}`);
  let gradingProviderCalls = 0;
  const grading = await reviewQuestion(record, requestFor("grade", scopeId), async payload => {
    gradingProviderCalls++;
    return offlineProvider(payload);
  });
  const sourceExcerpt = sourceExcerptFor(record, scopeId);
  const isVisualAbstention = grading.status === VISUAL_REQUIRED && gradingProviderCalls === 0;
  const currentExcerpt = isVisualAbstention ? sourceExcerpt : grading;
  const sourceText = new Map(scope.markScheme.entries
    .map(entry => [`MS:${entry.id}`, entry.answerText.join("\n")]).filter(([, text]) => text.trim()));
  const upgraded = new Map(currentExcerpt?.citations?.filter(citation => citation.id.startsWith("MS:"))
    .map(citation => [citation.id, citation]));
  if ((!isVisualAbstention && grading.status !== VERIFIED) || grading.scopeId !== scopeId ||
      !sourceExcerpt || sourceExcerpt.scopeId !== scopeId ||
      upgraded.size !== sourceText.size ||
      [...upgraded].some(([id, { quote }]) => sourceText.get(id) !== quote) ||
      target.previousMarkSchemeCitations?.some(old => {
        const current = upgraded.get(old.id);
        return old.scopeId !== scopeId || !current || old.fileHash !== current.fileHash ||
          old.url !== current.url || JSON.stringify(old.pages) !== JSON.stringify(current.pages) ||
          !current.quote.includes(old.quote);
      }) ||
      ![...sourceText.values()].some(text => text.includes(previousExcerpt))) {
    throw new Error(`Excerpt replay diverges from native MS entry text: ${target.queryId}/${scopeId}`);
  }
  const regions = markSchemeSourceRegions(scope, rich);
  const visualMarking = isVisualAbstention || regions.some(region => region.figureRefs.length) ||
    /\b(?:shaded (?:rows|cells|zones)|(?:rows|cells|zones) \(shaded\))/iu.test(currentExcerpt.text);
  let excerptStatus = "EXPANDED_VERBATIM";
  if (currentExcerpt.text === previousExcerpt) {
    if (!regions.some(region => region.answerBbox?.length === 4)) {
      throw new Error(`No expanded text or visual source region for ${target.queryId}/${scopeId}`);
    }
    excerptStatus = "SOURCE_TEXT_ONLY_VISUAL_REVIEW_REQUIRED";
  } else if (visualMarking) {
    excerptStatus = "EXPANDED_VERBATIM_VISUAL_REVIEW_REQUIRED";
  }
  const displayExcerpt = rich && buildExcerptPresentation(scope, sourceExcerpt);
  return {
    ...target, excerptStatus, grading, markSchemeSourceRegions: regions,
    ...(rich || isVisualAbstention ? { sourceExcerpt, gradingProviderCalls } : {}),
    ...(displayExcerpt && { displayExcerpt }),
  };
}

async function checkAbstention(kind, record, scopeId, expectedStatus, evidence) {
  let providerCalls = 0;
  const provider = async payload => {
    providerCalls++;
    return offlineProvider(payload);
  };
  const explanation = await reviewQuestion(record, requestFor("explain", scopeId), provider);
  const grading = await reviewQuestion(record, requestFor("grade", scopeId), provider);
  if (providerCalls !== 0 || explanation.status !== expectedStatus || grading.status !== expectedStatus) {
    throw new Error(`Abstention check failed: ${kind}/${scopeId}`);
  }
  return { kind, questionId: record.identity.questionId, scopeId, evidence, explanation, grading, providerCalls };
}

async function checkRealAbstentions(withdrawn, contextExample) {
  const scope = withdrawn?.content.subQuestionStructure.find(item => item.questionId === WITHDRAWN_QUESTION_ID);
  const notice = scope?.markScheme?.entries.find(entry => entry.assessmentStatus === "WITHDRAWN_BY_SCHEME");
  if (!notice?.answerText.some(line => /removed from the question paper/i.test(line))) {
    throw new Error("Expected the source-bound withdrawal notice");
  }
  const withdrawal = await checkAbstention("PRINTED_WITHDRAWAL", withdrawn, scope.questionId, "WITHDRAWN_BY_SCHEME", {
    markScheme: withdrawn.sourceReferences.markScheme,
    markSchemeEntryId: notice.id,
    markSchemePages: notice.sourcePages,
    notice: notice.answerText.join("\n"),
  });

  if (!contextExample) throw new Error("Expected a real pre-release question with bound context");
  const { record, scopeId } = contextExample;
  const control = await reviewQuestion(record, requestFor("grade", scopeId), offlineProvider);
  const context = record.content.subQuestionStructure.find(item => item.questionId === scopeId);
  const originalSources = context.contextSources.map(({ id, scopeId, pages }) => ({ id, scopeId, pages }));
  if (control.status !== VERIFIED || !originalSources.length) throw new Error("Complete-context control must be gradeable");
  const fixture = structuredClone(record);
  fixture.content.subQuestionStructure.find(item => item.questionId === scopeId).contextSources = [];
  const missingContext = await checkAbstention("MISSING_CONTEXT", fixture, scopeId, "UNBOUND_CONTEXT_DEPENDENCY", {
    questionPaper: record.sourceReferences.questionPaper,
    questionPages: context.physicalPages,
    contextDependency: context.contextDependency,
    fixtureMutation: { kind: "OMIT_CONTEXT_SOURCES_IN_MEMORY", omittedContextSources: originalSources },
    positiveControl: { status: control.status, contextPages: [...new Set(originalSources.flatMap(source => source.pages))] },
  });
  return [withdrawal, missingContext];
}

function verifyVisualGradingProbes(replays) {
  const expected = [
    { queryId: "RAGQ-036", scopeId: "9618-S24-QP-21-Q5-A", figureCount: 3 },
    { queryId: "RAGQ-048", scopeId: "9618-S21-QP-31-Q3-A", figureCount: 1 },
  ];
  const guarded = expected.map(({ queryId, scopeId, figureCount }) => {
    const row = replays.find(item => item.queryId === queryId && item.scopeId === scopeId);
    const grading = row?.grading;
    const figures = row?.markSchemeSourceRegions.flatMap(region =>
      region.figureRefs.map(figure => ({ ...figure, entryId: region.entryId, page: region.page }))) || [];
    if (grading?.status !== VISUAL_REQUIRED || row.gradingProviderCalls !== 0 ||
        Object.hasOwn(grading, "score") || figures.length !== figureCount ||
        grading.visualEvidence.length !== figures.length ||
        !figures.every(figure => grading.visualEvidence.some(reference =>
          reference.page === figure.page && reference.entryId === figure.entryId &&
          reference.sourceImageDigest === figure.sourceImageDigest &&
          JSON.stringify(reference.bbox) === JSON.stringify(figure.bbox)))) {
      throw new Error(`Expected fail-closed grading with original PDF figure evidence: ${queryId}/${scopeId}`);
    }
    return { queryId, scopeId, nativeFigureCount: figures.length, grading, providerCalls: row.gradingProviderCalls };
  });
  const control = replays.find(item => item.queryId === "RAGQ-016" && item.scopeId === "0478-M23-QP-22-Q11");
  if (control?.grading.status !== VERIFIED || control.gradingProviderCalls !== 1) {
    throw new Error("AO2/AO3 positive control must remain text-gradeable");
  }
  return { guarded, textualRubricControl: {
    queryId: control.queryId, scopeId: control.scopeId, gradingStatus: control.grading.status,
    providerCalls: control.gradingProviderCalls,
  } };
}

async function main() {
  const root = path.resolve(__dirname, "..");
  const { values } = parseArgs({ options: {
    "output-dir": { type: "string" }, "baseline-dir": { type: "string" }, r5: { type: "boolean" },
  } });
  const directory = await isolatedPhase2Directory(root, values["output-dir"] || path.join(root, "output/phase2-v1"));
  const benchmarkFile = path.join(root, "data/phase2-retrieval-benchmark.json");
  const datasetFile = path.join(directory, "retrieval-records.jsonl");
  const benchmark = await readJson(benchmarkFile);
  const evaluation = await readJson(path.join(directory, "retrieval-evaluation.json"));
  const manifest = await readJson(path.join(directory, "retrieval-dataset-manifest.json"));
  if (evaluation.datasetSha256 !== manifest.recordsSha256 || evaluation.datasetSha256 !== await sha256File(datasetFile) ||
      evaluation.benchmarkSha256 !== await sha256File(benchmarkFile)) throw new Error("Grounding inputs do not match scored bytes");

  const priorReview = values["baseline-dir"]
    ? await readShortExcerptTargets(root, await isolatedPhase2Directory(root, values["baseline-dir"]),
      benchmark.queries.map(query => query.queryId))
    : null;
  const relevant = new Set(benchmark.queries.flatMap(query =>
    query.relevance.filter(judgment => judgment.grade === 2).map(judgment => judgment.questionId)));
  relevant.add(WITHDRAWN_QUESTION_ID);
  for (const target of priorReview?.targets || []) relevant.add(target.questionId);
  const records = new Map();
  let contextExample;
  for await (const record of readJsonLines(datasetFile)) {
    if (relevant.has(record.identity.questionId)) records.set(record.identity.questionId, record);
    if (!contextExample) {
      const scope = record.content.subQuestionStructure.find(item => item.kind === "LEAF" && item.marks > 0 &&
        item.contextDependency?.kind === "PRE_RELEASE_SECTION" && item.contextSources?.length &&
        item.markScheme?.status === "MAPPED" && item.markScheme.entries.length);
      if (scope) contextExample = { record, scopeId: scope.questionId };
    }
  }
  const rows = [];
  for (const [index, query] of benchmark.queries.entries()) {
    const direct = new Map(query.relevance.filter(item => item.grade === 2).map(item => [item.questionId, item]));
    const result = evaluation.algorithms.hybrid.queryResults[index];
    if (result.queryId !== query.queryId) throw new Error("Retrieval evaluation order mismatch");
    const hit = result.results.find(row => direct.has(row.questionId));
    const target = hit ? direct.get(hit.questionId) : direct.values().next().value;
    const record = records.get(target.questionId);
    const scopes = record.content.subQuestionStructure;
    const wholeQuestion = target.source.leafId === target.questionId && scopes.length > 1;
    const scopeId = wholeQuestion
      ? scopes.find(scope => scope.kind === "LEAF" && scope.marks > 0 && scope.markScheme?.status === "MAPPED")?.questionId
      : target.source.leafId;
    const example = {
      queryId: query.queryId, questionId: target.questionId, retrievedRank: hit?.rank ?? null,
      evidenceSelection: hit ? "FIRST_DIRECTLY_RELEVANT_HYBRID_RESULT" : "BENCHMARK_TARGET_AFTER_RETRIEVAL_MISS",
    };
    if (!scopeId) {
      rows.push({ ...example, explanation: { status: "INSUFFICIENT_MARK_SCHEME" }, grading: { status: "INSUFFICIENT_MARK_SCHEME" } });
      continue;
    }
    rows.push({
      ...example, scopeId,
      ...(wholeQuestion && { scopeSelection: "ASSESSED_LEAF_OF_WHOLE_QUESTION" }),
      explanation: await reviewQuestion(record, requestFor("explain", scopeId), offlineProvider),
      grading: await reviewQuestion(record, requestFor("grade", scopeId), offlineProvider),
    });
  }
  const shortExcerptReplays = [];
  for (const target of priorReview?.targets || []) {
    shortExcerptReplays.push(await replayShortExcerpt(records.get(target.questionId), target, { rich: values.r5 }));
  }
  const visualGradingProbes = values.r5 ? verifyVisualGradingProbes(shortExcerptReplays) : null;
  const abstentions = await checkRealAbstentions(records.get(WITHDRAWN_QUESTION_ID), contextExample);
  const count = task => rows.filter(row => row[task].status === VERIFIED).length;
  const summary = {
    queryCount: rows.length, directlyRelevantHybridHits: rows.filter(row => row.retrievedRank !== null).length,
    explanationReferencesVerified: count("explanation"), gradingReferencesVerified: count("grading"),
    shortExcerptReplayCount: shortExcerptReplays.length,
    expandedVerbatimExcerptCount: shortExcerptReplays.filter(row =>
      (row.sourceExcerpt ?? row.grading).text !== row.previousExcerpt).length,
    visualReviewRequiredCount: shortExcerptReplays.filter(row => row.excerptStatus.includes("VISUAL_REVIEW_REQUIRED")).length,
    abstentionChecksPassed: abstentions.length,
    ...(values.r5 && {
      visualGradingAbstentions: rows.filter(row => row.grading.status === VISUAL_REQUIRED).length,
      visualGradingProbeCount: visualGradingProbes.guarded.length,
      presentationExclusionCount: shortExcerptReplays.reduce((count, row) =>
        count + (row.displayExcerpt?.displayExclusions.length || 0), 0),
    }),
  };
  const report = {
    status: "OFFLINE_GROUNDING_FIXTURE_EVALUATED",
    provider: "DETERMINISTIC_LOCAL_TEST_DOUBLE",
    scope: "Checks canonical marks, exact source excerpts, and PDF references. The displayed mock scores do not evaluate student answers.",
    datasetSha256: manifest.recordsSha256, evaluationSha256: await sha256File(path.join(directory, "retrieval-evaluation.json")),
    ...(priorReview && { excerptComparisonBaseline: priorReview.baseline }),
    summary, rows, shortExcerptReplays, abstentions,
    ...(visualGradingProbes && { visualGradingProbes }),
  };
  await fs.writeFile(path.join(directory, "grounded-review.json"), `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  console.log(JSON.stringify(summary));
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { offlineProvider, replayShortExcerpt, checkRealAbstentions };

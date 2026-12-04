"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { isDeepStrictEqual, parseArgs } = require("node:util");
const { readJsonLines, sha256File, verifyFrozenR5 } = require("./phase2-corpus");

const ROOT = path.resolve(__dirname, "..");
const names = {
  native: "mark-scheme-native-r5.jsonl",
  nativeConservation: "ms-character-conservation-r5.json",
  alignment: "mark-scheme-alignment.jsonl",
  ms: "mark-scheme-audit.json",
  dataset: "retrieval-records.jsonl",
  datasetManifest: "retrieval-dataset-manifest.json",
  evaluation: "retrieval-evaluation.json",
  grounding: "grounded-review.json",
};

const withdrawnQuestionId = "0478-S23-QP-22-Q5";
const originalPdfDirectory = "public/textbook_syllabus/pastpaper/";
const recoveryLedger = "data/human-gate2-ms-recovery-review-progress.json";
const officialExceptionRegister = "data/phase2-official-ms-typo-exceptions.json";
const previousReviewDirectory = "output/phase2-v1-r2";
const visualExcerptEvidence = "short-excerpt-visual-evidence.pdf";
const r4GlyphReview = "private-glyph-and-excerpt-review-r4.json";
const readJson = async file => JSON.parse(await fs.readFile(file, "utf8"));

async function phase2Directory(value) {
  const directory = path.resolve(value);
  if (path.dirname(directory) !== path.join(ROOT, "output") ||
      !/^phase2-v1(?:-[a-z0-9-]+)?$/.test(path.basename(directory)) ||
      await fs.realpath(directory) !== directory) throw new Error("An isolated Phase 2 directory is required");
  return directory;
}

async function loadReviewEvidence(output, priorDir, comparisonFile, evaluation, grounding, artifacts) {
  const previous = await phase2Directory(priorDir);
  const comparisonPath = path.resolve(comparisonFile);
  if (previous === output || path.dirname(comparisonPath) !== output ||
      await fs.realpath(comparisonPath) !== comparisonPath) {
    throw new Error("Review needs an independent prior directory and a comparison file in the revised directory");
  }
  const progressPath = path.join(ROOT, "data/human-gate2-review-progress.json");
  const priorEvaluationPath = path.join(previous, names.evaluation);
  const priorGroundingPath = path.join(previous, names.grounding);
  const priorBenchmarkPath = path.join(output, "retrieval-benchmark-before.json");
  const [progress, priorEvaluation, priorGrounding, comparison, progressSha256, priorEvaluationSha256,
    priorGroundingSha256, priorBenchmarkSha256, comparisonSha256] = await Promise.all([
    readJson(progressPath), readJson(priorEvaluationPath), readJson(priorGroundingPath), readJson(comparisonPath),
    sha256File(progressPath), sha256File(priorEvaluationPath), sha256File(priorGroundingPath),
    sha256File(priorBenchmarkPath), sha256File(comparisonPath),
  ]);
  if (progress.reviewedQueryCount !== 60 || progress.records.length !== 60 ||
      new Set(progress.records.map(row => row.queryId)).size !== 60 ||
      progress.sourceSha256["data/phase2-retrieval-benchmark.json"] !== priorBenchmarkSha256 ||
      progress.sourceSha256["output/phase2-v1/retrieval-evaluation.json"] !== priorEvaluationSha256 ||
      progress.sourceSha256["output/phase2-v1/grounded-review.json"] !== priorGroundingSha256 ||
      priorEvaluation.benchmarkSha256 !== priorBenchmarkSha256 || priorGrounding.evaluationSha256 !== priorEvaluationSha256 ||
      comparison.previousBenchmarkSha256 !== priorBenchmarkSha256 ||
      comparison.revisedBenchmarkSha256 !== evaluation.benchmarkSha256 ||
      comparison.previousEvaluationSha256 !== priorEvaluationSha256 ||
      comparison.revisedEvaluationSha256 !== artifacts.evaluation.sha256 ||
      (comparison.revisedDatasetSha256 ?? comparison.datasetSha256) !== artifacts.dataset.sha256 ||
      (comparison.previousDatasetSha256 ?? comparison.datasetSha256) !== priorEvaluation.datasetSha256 ||
      priorGrounding.datasetSha256 !== priorEvaluation.datasetSha256 ||
      (priorEvaluation.datasetSha256 !== artifacts.dataset.sha256 && comparison.officialMsTypoMetadataOnly !== true) ||
      comparison.rankingsUnchanged !== true ||
      Object.keys(evaluation.algorithms).some(name => !comparison.algorithms[name])) {
    throw new Error("Human review, prior snapshots and score comparison do not bind to the rebuilt packet");
  }
  for (const [name, algorithm] of Object.entries(evaluation.algorithms)) {
    const priorRows = priorEvaluation.algorithms[name]?.queryResults;
    if (priorRows?.length !== algorithm.queryResults.length ||
        !algorithm.queryResults.every((row, index) => row.queryId === priorRows[index].queryId &&
          row.results.length === priorRows[index].results.length &&
          row.results.every((hit, rank) => hit.questionId === priorRows[index].results[rank].questionId &&
            hit.rank === priorRows[index].results[rank].rank))) {
      throw new Error(`Changed retrieval ranking in human comparison for ${name}`);
    }
  }
  const oldRows = new Map(priorGrounding.rows.map(row => [row.queryId, row]));
  const replayRows = grounding.shortExcerptReplays || [];
  const replays = new Map(replayRows.map(row => [row.queryId, row]));
  const shortExcerptComparison = progress.records.flatMap(row =>
    row.checks.filter(check => check.citationExcerptSufficiency === "TOO_SHORT").map(check => {
      const old = oldRows.get(row.queryId);
      const next = replays.get(row.queryId);
      if (!old || !next || old.questionId !== check.questionId || old.scopeId !== check.leafId ||
          next.questionId !== check.questionId || next.scopeId !== check.leafId ||
          next.previousExcerpt !== old.grading.text || next.grading.status !== "VERIFIED_SOURCE_REFERENCES" ||
          !next.grading.text || !next.excerptStatus || !next.markSchemeSourceRegions?.length) {
        throw new Error(`Missing or mismatched same-scope excerpt replay for ${row.queryId}`);
      }
      return {
        queryId: row.queryId, questionId: check.questionId, scopeId: check.leafId, humanReviewNote: check.reviewNote,
        previousExcerpt: old.grading.text, revisedExcerpt: next.grading.text, excerptStatus: next.excerptStatus,
        markSchemeCitations: next.grading.citations.filter(citation => citation.id.startsWith("MS:")),
        markSchemeSourceRegions: next.markSchemeSourceRegions,
      };
    }));
  const abstentions = grounding.abstentions || [];
  const confirmed = (row, kind, status) => row?.kind === kind && row.providerCalls === 0 &&
    row.explanation?.status === status && row.grading?.status === status &&
    !row.explanation.text && !row.grading.text && row.grading.score == null;
  const withdrawal = abstentions.find(row => row.questionId === withdrawnQuestionId);
  const omittedContext = abstentions.find(row => row.questionId !== withdrawnQuestionId &&
    row.evidence?.fixtureMutation?.kind === "OMIT_CONTEXT_SOURCES_IN_MEMORY");
  if (shortExcerptComparison.length !== 41 || replayRows.length !== 41 || replays.size !== 41 ||
      !confirmed(withdrawal, "PRINTED_WITHDRAWAL", "WITHDRAWN_BY_SCHEME") ||
      !confirmed(omittedContext, "MISSING_CONTEXT", "UNBOUND_CONTEXT_DEPENDENCY") ||
      omittedContext.evidence.positiveControl?.status !== "VERIFIED_SOURCE_REFERENCES") {
    throw new Error("Review packet requires all 41 short excerpts and both provider-free abstention scenarios");
  }
  return {
    progress: { path: "../../data/human-gate2-review-progress.json", sha256: progressSha256 },
    prior: {
      benchmark: { path: path.basename(priorBenchmarkPath), sha256: priorBenchmarkSha256 },
      evaluation: { path: path.relative(output, priorEvaluationPath), sha256: priorEvaluationSha256 },
      grounding: { path: path.relative(output, priorGroundingPath), sha256: priorGroundingSha256 },
    },
    comparisonFile: { path: path.basename(comparisonPath), sha256: comparisonSha256 },
    comparison, shortExcerptComparison,
    abstentions,
  };
}

async function sourceExceptions(scopes, auditExceptions, nativeSources, legacyRecoveries,
  expectedStatus = "PENDING_HUMAN_SIGN_OFF") {
  if (new Set(auditExceptions.map(row => row.questionId)).size !== auditExceptions.length ||
      new Set(auditExceptions.map(row => row.nativeEntryId)).size !== auditExceptions.length) {
    throw new Error("Pending official Mark Scheme typo exceptions must bind distinct questions and entries");
  }
  for (const exception of auditExceptions) {
    const { questionId, nativeEntryId, printedReference, marks, msPdfSha256, verifiedEvidence, humanReviewStatus } = exception;
    const native = nativeSources.get(nativeEntryId);
    const scope = scopes.get(questionId);
    const questionPaper = verifiedEvidence?.questionPaper;
    const markScheme = verifiedEvidence?.markScheme;
    if (humanReviewStatus !== expectedStatus || !scope ||
        !isDeepStrictEqual(scope.officialMsTypoException, exception) || !scope.entryIds.includes(nativeEntryId) ||
        scope.marks !== marks || native?.printedReference !== printedReference ||
        native.marks !== marks || native.sourcePdfSha256 !== msPdfSha256 ||
        markScheme?.pdfSha256 !== msPdfSha256 || markScheme?.printedReference !== printedReference ||
        markScheme?.path !== originalPdfDirectory + native.sourcePath ||
        !isDeepStrictEqual(markScheme.pages, native.sourcePages) ||
        !questionPaper?.printedReference ||
        legacyRecoveries.some(row => row.questionId === questionId || row.nativeEntryId === nativeEntryId)) {
      throw new Error(`Pending typo exception does not match official source and alignment for ${questionId}`);
    }
    for (const evidence of [questionPaper, markScheme]) {
      const absolute = path.resolve(ROOT, evidence.path);
      if (!absolute.startsWith(path.join(ROOT, originalPdfDirectory)) ||
          !Array.isArray(evidence.pages) || !evidence.pages.length ||
          !evidence.pages.every(page => Number.isInteger(page) && page > 0) ||
          await sha256File(absolute) !== evidence.pdfSha256) {
        throw new Error(`Source PDF did not match pending typo exception for ${questionId}`);
      }
    }
  }
  return auditExceptions;
}

async function loadLegacyRecoveryReview(recoveries, scopes, auditExceptions, historicalRegister) {
  const ledgerPath = path.join(ROOT, recoveryLedger);
  const ledger = await readJson(ledgerPath);
  const expectedPacket = `${previousReviewDirectory}/human-gate2-review.json`;
  const expectedAlignment = `${previousReviewDirectory}/${names.alignment}`;
  const registerPath = path.join(ROOT, officialExceptionRegister);
  const registeredExceptions = await readJson(registerPath);
  const byNativeId = new Map(registeredExceptions.map(row => [row.nativeEntryId, row]));
  if (ledger.totalRecoveryCount !== 14 || ledger.reviewedRecoveryCount !== 14 || ledger.passedRecoveryCount !== 14 ||
      ledger.records?.length !== 14 || !ledger.supersedingAdjudication ||
      ledger.reviewPacket.path !== expectedPacket || ledger.alignment.path !== expectedAlignment ||
      await sha256File(path.join(ROOT, expectedPacket)) !== ledger.reviewPacket.sha256 ||
      await sha256File(path.join(ROOT, expectedAlignment)) !== ledger.alignment.sha256 ||
      ledger.officialMsTypoExceptions?.path !== officialExceptionRegister ||
      await sha256File(historicalRegister ?? registerPath) !== ledger.officialMsTypoExceptions.sha256 ||
      byNativeId.size !== registeredExceptions.length || auditExceptions.length !== byNativeId.size ||
      new Set(auditExceptions.map(row => row.nativeEntryId)).size !== auditExceptions.length ||
      auditExceptions.some(row => !isDeepStrictEqual(byNativeId.get(row.nativeEntryId), row))) {
    throw new Error("Complete human recovery ledger with verified R2 bindings is required");
  }
  const ledgerRows = new Map(ledger.records.map(row => [row.legacyEntryId, row]));
  if (ledgerRows.size !== 14 ||
      !isDeepStrictEqual(ledger.records.filter(row => row.reviewHistory?.length).map(row => row.sequence), [1, 2])) {
    throw new Error("The ledger must preserve the superseded decisions for recoveries 1 and 2");
  }
  const legacyRecoveries = recoveries.map(row => {
    const reviewed = ledgerRows.get(row.legacyEntryId);
    const scope = scopes.get(row.questionId);
    if (!reviewed || (reviewed.currentReviewStatus || reviewed.verdict) !== "PASS" ||
        (reviewed.effectiveVerdict && reviewed.effectiveVerdict !== "PASS") ||
        reviewed.questionId !== row.questionId || reviewed.nativeEntryId !== row.nativeEntryId ||
        reviewed.printedReference !== row.nativePrintedReference || reviewed.sourcePath !== row.sourcePath ||
        reviewed.sourcePdfSha256 !== row.sourcePdfSha256 || !isDeepStrictEqual(reviewed.sourcePages, row.sourcePages) ||
        !scope || scope.marks !== reviewed.marks || !scope.entryIds.includes(row.nativeEntryId)) {
      throw new Error(`Revised legacy recovery does not match the accepted human decision for ${row.legacyEntryId}`);
    }
    return {
      ...row, humanReviewStatus: "PASS", reviewedSequence: reviewed.sequence,
      referenceMismatchDisposition: reviewed.referenceMismatchDisposition,
      questionPaperPrintedReference: reviewed.questionPaperPrintedReference, reviewedMarks: reviewed.marks,
      ...(reviewed.reviewHistory?.length && { supersededReviewHistory: reviewed.reviewHistory }),
    };
  });
  return {
    ledger: { path: `../../${recoveryLedger}`, sha256: await sha256File(ledgerPath), priorPacket: ledger.reviewPacket, priorAlignment: ledger.alignment },
    officialExceptionRegister: { ...ledger.officialMsTypoExceptions,
      path: historicalRegister ? path.basename(historicalRegister) : `../../${officialExceptionRegister}` },
    legacyRecoveries,
  };
}

async function verifyR4Reviews(output, artifacts, grounding, withdrawal, confirmedExceptions) {
  const r3 = path.join(ROOT, "output/phase2-v1-r3");
  const priorRegister = path.join(output, "phase2-official-ms-typo-exceptions-before.json");
  const typoLedger = "data/human-gate2-official-ms-typo-review-progress.json";
  const withdrawalLedger = "data/human-gate2-withdrawal-review.json";
  const [typo, withdrawn, before, current] = await Promise.all([
    readJson(path.join(ROOT, typoLedger)), readJson(path.join(ROOT, withdrawalLedger)),
    readJson(priorRegister), readJson(path.join(ROOT, officialExceptionRegister)),
  ]);
  const verifyHistory = async bindings => {
    for (const binding of Object.values(bindings)) {
      const file = path.resolve(ROOT, binding.path);
      if (path.dirname(file) !== r3 || await sha256File(file) !== binding.sha256) {
        throw new Error("R4 human decisions must bind the immutable R3 review bytes");
      }
    }
  };
  await verifyHistory({ reviewPacket: typo.reviewPacket, alignment: typo.alignment });
  await verifyHistory(withdrawn.bindings);
  const reviewed = new Map(typo.records.map(row => [row.questionId, row]));
  const source = withdrawn.sourceEvidence.markScheme;
  const printedWithdrawal = grounding.abstentions.find(row => row.kind === "PRINTED_WITHDRAWAL");
  const missingContext = grounding.abstentions.find(row => row.kind === "MISSING_CONTEXT");
  const refuses = (row, status) => row?.providerCalls === 0 &&
    row.grading?.status === status && row.explanation?.status === status;
  if (typo.confirmedCount !== 2 || reviewed.size !== 2 || typo.pendingQuestionIds.length ||
      typo.officialMsTypoExceptions.sha256 !== await sha256File(priorRegister) ||
      confirmedExceptions.length !== 2 ||
      confirmedExceptions.some(row => {
        const original = reviewed.get(row.questionId);
        return original?.verdict !== "PASS" || !Object.keys(row).every(key => isDeepStrictEqual(row[key], original[key]));
      }) ||
      !isDeepStrictEqual(current, before.map(row => reviewed.has(row.questionId)
        ? { ...row, humanReviewStatus: "HUMAN_CONFIRMED" } : row)) ||
      withdrawn.verdict !== "PASS" || withdrawn.humanReviewStatus !== "HUMAN_CONFIRMED" ||
      withdrawn.questionId !== withdrawnQuestionId || withdrawn.assessmentStatus !== "WITHDRAWN_BY_SCHEME" ||
      source.nativeEntryId !== withdrawal.nativeEntryId ||
      source.path !== originalPdfDirectory + withdrawal.sourcePath ||
      source.pdfSha256 !== withdrawal.sourcePdfSha256 || !isDeepStrictEqual(source.pages, withdrawal.sourcePages) ||
      source.officialNotice !== withdrawal.notice ||
      printedWithdrawal?.scopeId !== withdrawnQuestionId || printedWithdrawal.evidence.notice !== withdrawal.notice ||
      !refuses(printedWithdrawal, "WITHDRAWN_BY_SCHEME") || !refuses(missingContext, "UNBOUND_CONTEXT_DEPENDENCY") ||
      missingContext.evidence.positiveControl?.status !== "VERIFIED_SOURCE_REFERENCES" ||
      !withdrawn.retentionPolicy.preserveDatabaseRecord || withdrawn.retentionPolicy.physicalDeletionAllowed ||
      withdrawn.aiPolicy.gradingAllowed || withdrawn.aiPolicy.explanationGenerationAllowed) {
    throw new Error("R4 confirmed MS exception or withdrawal evidence does not reconcile");
  }
  for (const evidence of Object.values(withdrawn.sourceEvidence)) {
    if (await sha256File(path.join(ROOT, evidence.path)) !== evidence.pdfSha256) {
      throw new Error("Withdrawn question or scheme PDF changed");
    }
  }
  const comparisonFile = "retrieval-comparison.json";
  const [comparison, companion] = await Promise.all([
    readJson(path.join(output, comparisonFile)), readJson(path.join(output, r4GlyphReview)),
  ]);
  const artifactBindings = comparison.artifactBindings.current;
  for (const key of ["native", "nativeConservation", "ms", "alignment", "dataset", "datasetManifest", "evaluation"]) {
    const artifact = artifacts[key];
    if (artifactBindings[artifact.path]?.sha256 !== artifact.sha256) {
      throw new Error(`R4 independent comparison does not bind rebuilt ${key}`);
    }
  }
  for (const [role, binding] of Object.entries(companion.bindings.after)) {
    if (!isDeepStrictEqual(artifacts[role], binding)) throw new Error(`R4 gallery does not bind ${role}`);
  }
  if (companion.humanGate2Approved !== false || companion.counts.glyphCases !== 33 ||
      companion.counts.shortExcerptCases !== 41 || companion.glyphCases.length !== 33 ||
      companion.shortExcerptCases.length !== 41 ||
      companion.gallery.path !== "private-glyph-and-excerpt-review-r4.html" ||
      await sha256File(path.join(output, companion.gallery.path)) !== companion.gallery.sha256 ||
      companion.visualExcerptPdf?.sha256 !== artifacts.visualExcerptEvidence.sha256 ||
      comparison.newProvedGlyphSlotCount !== 130 || comparison.retrievalRecords !== 1690) {
    throw new Error("R4 companion or independent comparison is incomplete");
  }
  artifacts.glyphAndExcerptReview = { path: r4GlyphReview, sha256: await sha256File(path.join(output, r4GlyphReview)) };
  artifacts.glyphAndExcerptGallery = companion.gallery;
  artifacts.retrievalComparison = { path: comparisonFile, sha256: await sha256File(path.join(output, comparisonFile)) };
  return {
    confirmedOfficialMsTypoExceptions: confirmedExceptions,
    confirmedWithdrawal: { ...withdrawn, ...withdrawal },
    humanReviewBindings: {
      officialTypo: { path: `../../${typoLedger}`, sha256: await sha256File(path.join(ROOT, typoLedger)) },
      withdrawal: { path: `../../${withdrawalLedger}`, sha256: await sha256File(path.join(ROOT, withdrawalLedger)) },
      glyphReview: companion.bindings.reviewProgress,
    },
    pendingPrivateGlyphReviewCount: companion.counts.glyphCases,
    pendingShortExcerptReviewCount: companion.counts.shortExcerptCases,
    retrievalComparison: {
      status: comparison.status, rankingsUnchanged: comparison.rankingsUnchanged, scoresUnchanged: comparison.scoresUnchanged,
      metricsUnchanged: comparison.metricsUnchanged, failures: comparison.failures,
      unaffectedRecordBytesMatchCount: comparison.unaffectedRetrievalRecordBytesMatchCount,
      changedRecordCount: comparison.changedRetrievalRecordCount,
    },
  };
}

async function loadVisualExcerptEvidence(output, grounding, groundingSha256) {
  const printable = grounding.shortExcerptReplays.filter(row => row.excerptStatus.includes("VISUAL_REVIEW_REQUIRED"));
  if (printable.length !== 4) throw new Error("The visual PDF must cover four previously reviewed scopes");
  const file = path.join(output, visualExcerptEvidence);
  if (await fs.realpath(file) !== file) throw new Error("Visual evidence must be a local file in the revised output");
  const { PDFDocument } = require("pdf-lib");
  const bytes = await fs.readFile(file);
  const document = await PDFDocument.load(bytes);
  const evidenceGroundingSha256 = document.getKeywords()?.match(/^grounded-review\.json sha256=([a-f0-9]{64})$/u)?.[1];
  const sha256 = await sha256File(file);
  if (!evidenceGroundingSha256 || !document.getPageCount()) throw new Error("Visual evidence PDF lacks a grounding identity or pages");
  if (evidenceGroundingSha256 !== groundingSha256) {
    const oldDirectory = path.join(ROOT, previousReviewDirectory);
    const oldGroundingFile = path.join(oldDirectory, names.grounding);
    const oldGrounding = await readJson(oldGroundingFile);
    if (evidenceGroundingSha256 !== await sha256File(oldGroundingFile) ||
        sha256 !== await sha256File(path.join(oldDirectory, visualExcerptEvidence)) ||
        !isDeepStrictEqual(printable, oldGrounding.shortExcerptReplays.filter(row =>
          row.excerptStatus.includes("VISUAL_REVIEW_REQUIRED")))) {
      throw new Error("R2 visual evidence can carry forward only with identical scope, excerpt and PDF bindings");
    }
  }
  return {
    path: visualExcerptEvidence, sha256, sourceGroundingSha256: evidenceGroundingSha256,
    pageCount: document.getPageCount(),
    queries: printable.map(row => ({ queryId: row.queryId, scopeId: row.scopeId, excerptStatus: row.excerptStatus })),
  };
}

function pdfPageLink(relative, page) {
  const source = relative.startsWith(originalPdfDirectory) ? relative : originalPdfDirectory + relative;
  const url = source.split("/").map(encodeURIComponent).join("/");
  return `[PDF p. ${page}](../../${url}#page=${page})`;
}

function codeBlock(value) {
  const fence = "`".repeat(Math.max(3, ...(value.match(/`+/g) || []).map(run => run.length + 1)));
  return `${fence}text\n${value}\n${fence}`;
}

function humanReviewMarkdown(report) {
  const review = report.humanReview;
  const { comparison, shortExcerptComparison } = review;
  const pending = report.pendingHumanAcceptance;
  const recoveryReview = report.legacyRecoveryHumanReview;
  const changes = Object.entries(comparison.algorithms).map(([algorithm, { before, after }]) =>
    `| ${algorithm} | ${before.top1DirectCount} → ${after.top1DirectCount} | ${before.top1RelevantCount} → ${after.top1RelevantCount} | ${before.recallAt10.toFixed(3)} → ${after.recallAt10.toFixed(3)} |`).join("\n");
  const legacyEntries = (recoveryReview?.legacyRecoveries ?? pending.legacyRecoveries).map(row => {
    const pages = row.sourcePages.map(page => pdfPageLink(row.sourcePath, page)).join(", ");
    const summary = `\`${row.legacyEntryId}\` · \`${row.disposition}\` · \`${row.oldPrintedReference}\` → \`${row.nativePrintedReference}\` / \`${row.questionId}\` · ${pages}`;
    const result = row.supersededReviewHistory?.length ? "PASS after superseding human decision" : row.humanReviewStatus;
    return recoveryReview ? `- [x] #${row.reviewedSequence} · ${summary} · ${result}` : `- [ ] ${summary}`;
  }).join("\n");
  const legacySection = recoveryReview
    ? `## Completed human review of 14 recovered Mark Scheme entries

All 14 recovery records have an effective PASS. The superseding decisions for
entries 1 and 2 and their earlier decisions remain in the recovery ledger.
The review covers the listed recoveries. [Recovery ledger](${recoveryReview.ledger.path})

${legacyEntries}

`
    : "";
  const remainingRecoveries = recoveryReview ? "" : `### 14 recovered Mark Scheme entries

Check each printed reference, accepted scope and rubric ownership against its
listed physical PDF pages.

${legacyEntries}

`;
  const pendingTypos = pending.officialMsTypoExceptions?.length ? `### ${pending.officialMsTypoExceptions.length} official Mark Scheme typo exceptions

${pending.officialMsTypoExceptions.map(row => {
      const { questionPaper, markScheme } = row.verifiedEvidence;
      const qpPages = questionPaper.pages.map(page => pdfPageLink(questionPaper.path, page)).join(", ");
      const msPages = markScheme.pages.map(page => pdfPageLink(markScheme.path, page)).join(", ");
      const evidence = row.verifiedEvidence.description;
      return `- [ ] \`${row.questionId}\` · \`${row.humanReviewStatus}\` · QP \`${questionPaper.printedReference}\` and MS \`${row.printedReference}\` · ${row.marks} mark(s) · row \`${row.nativeEntryId}\`
  ${evidence ? evidence + " " : ""}QP ${qpPages} · MS ${msPages}`;
    }).join("\n")}

Check the two adjacent printed rows independently and confirm their individual
scope and marks. The original Mark Scheme labels are preserved in both rows.

` : "";
  const withdrawal = pending.withdrawal;
  const glyphEntries = report.retainedRawSymbolGlyphs.entries.map(row =>
    `- [ ] \`${row.nativeEntryId}\` · question \`${row.printedReference}\` · ${row.count} glyphs · ${row.codePoints.join(", ")} · ${row.sourcePages.map(page => pdfPageLink(row.sourcePath, page)).join(", ")}`).join("\n");
  const excerpts = shortExcerptComparison.map(row => {
    const pages = row.markSchemeCitations.flatMap(citation => citation.pages.map(page =>
      pdfPageLink(citation.url.replace(/^\/textbook_syllabus\/pastpaper\//, ""), page)));
    const visual = row.excerptStatus.includes("VISUAL_REVIEW_REQUIRED") ? " · PDF visual required" : "";
    return `<details>
<summary>${row.queryId} · ${row.scopeId}${visual}</summary>

${[...new Set(pages)].join(" · ")}

${row.humanReviewNote || ""}

**Previous excerpt**

${codeBlock(row.previousExcerpt)}

**Revised source excerpt**

${codeBlock(row.revisedExcerpt)}

</details>`;
  }).join("\n\n");
  const visualEvidence = report.artifacts.visualExcerptEvidence;
  const visualEvidenceLinks = visualEvidence
    ? `[Local visual evidence PDF](${visualEvidence.path}) includes ${visualEvidence.queries.map(row => row.queryId).join(", ")}.
${visualEvidence.queries.filter(row => row.excerptStatus === "SOURCE_TEXT_ONLY_VISUAL_REVIEW_REQUIRED").map(row =>
      `${row.queryId} has rule-only source text, so review the answer region on the PDF.`).join("\n")}`
    : "";
  return `## Human judgments and measured changes

All 60 queries have recorded human review. Rankings are identical to the prior
run. Top-1 and Recall@10 changes reflect the revised reference judgments.
Recall@10 counts both directly and partially relevant judgments.

| Method | Top-1 directly relevant queries / 60 | Top-1 at least partially relevant queries / 60 | Recall@10 |
| --- | ---: | ---: | ---: |
${changes}

[Human judgments](${review.progress.path}) · [Prior benchmark snapshot](${review.prior.benchmark.path}) · [Per-query metric changes](${review.comparisonFile.path})

${legacySection}## Pending human sign-off

Each item below remains open for the corpus owner. Human Gate #2 approval
governs production vector indexing.

${remainingRecoveries}${pendingTypos}### 1 printed withdrawal

- [ ] \`${withdrawal.questionId}\` · ${withdrawal.sourcePages.map(page => pdfPageLink(withdrawal.sourcePath, page)).join(", ")} · \`${withdrawal.nativeEntryId}\`

${codeBlock(withdrawal.notice)}

### ${report.retainedRawSymbolGlyphs.entries.length} Mark Scheme entries with private-use glyphs

Check the visible glyph on the printed page against the source-bound entry.
Several entries can share a physical PDF page.

${glyphEntries}

### ${shortExcerptComparison.length} same-scope excerpt comparisons

- [ ] Confirm the revised excerpts against the official Mark Scheme, including any marked visual evidence.

${pending.visualExcerptReviewRequiredCount} comparisons include visual evidence to check on the PDF pages.
${visualEvidenceLinks}

${excerpts}

### Provider-free abstention checks

${review.abstentions.map(row =>
    `- \`${row.kind}\` · \`${row.questionId}\` · explain \`${row.explanation.status}\` · grade \`${row.grading.status}\` · ${row.providerCalls} provider calls`).join("\n")}

[Abstention sources and exercised conditions](grounded-review.json)
`;
}

async function main() {
  const { values } = parseArgs({ options: {
    "output-dir": { type: "string" },
    "prior-dir": { type: "string" },
    comparison: { type: "string" },
  } });
  const output = await phase2Directory(values["output-dir"] || path.join(ROOT, "output/phase2-v1"));
  const r4Review = path.basename(output) === "phase2-v1-r4";
  if (Boolean(values["prior-dir"]) !== Boolean(values.comparison)) {
    throw new Error("Supply both --prior-dir and --comparison to assemble a human-reviewed revision");
  }
  const baseline = await verifyFrozenR5(ROOT);
  const artifacts = {};
  for (const [role, name] of Object.entries(names)) {
    artifacts[role] = { path: name, sha256: await sha256File(path.join(output, name)) };
  }
  const read = name => readJson(path.join(output, names[name]));
  const [ms, conservation, dataset, evaluation, grounding] = await Promise.all([
    read("ms"), read("nativeConservation"), read("datasetManifest"), read("evaluation"), read("grounding"),
  ]);
  const benchmarkFile = path.join(ROOT, "data/phase2-retrieval-benchmark.json");
  if (ms.canonicalSourceSha256 !== baseline.indexSha256 || dataset.canonicalSourceSha256 !== baseline.indexSha256 ||
      evaluation.questionCorpusSha256 !== baseline.indexSha256 || ms.nativeSourceSha256 !== artifacts.native.sha256 ||
      conservation.nativeProjectionSha256 !== artifacts.native.sha256 ||
      conservation.validationManifestSha256 !== baseline.manifest.evidenceSha256["data/phase1-gate1-r5-final.json"] ||
      ms.alignmentSha256 !== artifacts.alignment.sha256 || dataset.alignmentSha256 !== artifacts.alignment.sha256 ||
      dataset.alignmentAuditSha256 !== artifacts.ms.sha256 || dataset.recordsSha256 !== artifacts.dataset.sha256 ||
      evaluation.datasetSha256 !== artifacts.dataset.sha256 || grounding.datasetSha256 !== artifacts.dataset.sha256 ||
      grounding.evaluationSha256 !== artifacts.evaluation.sha256 || evaluation.benchmarkSha256 !== await sha256File(benchmarkFile)) {
    throw new Error("Phase 2 review inputs do not bind to the same native source and retrieval set");
  }
  const humanReview = values.comparison
    ? await loadReviewEvidence(output, values["prior-dir"], values.comparison, evaluation, grounding, artifacts)
    : null;
  const auditExceptions = ms.officialMsTypoExceptions ?? [];
  const r3Review = !r4Review && (auditExceptions.length > 0 || path.basename(output) === "phase2-v1-r3");
  const pendingTypoExceptions = auditExceptions.filter(row => row.humanReviewStatus === "PENDING_HUMAN_SIGN_OFF");
  if (r3Review && (!humanReview || !auditExceptions.length ||
      auditExceptions.some(row => !["HUMAN_CONFIRMED", "PENDING_HUMAN_SIGN_OFF"].includes(row.humanReviewStatus)))) {
    throw new Error("R3 requires complete query review and an explicit review status for every official typo exception");
  }
  const rawGlyphEntries = [];
  const legacyNativeIds = new Set(ms.legacyDisposition.map(row => row.nativeEntryId));
  const packetTypoExceptions = r4Review
    ? auditExceptions.filter(row => !ms.legacyDisposition.some(recovery => recovery.nativeEntryId === row.nativeEntryId))
    : pendingTypoExceptions;
  const packetTypoNativeIds = new Set(packetTypoExceptions.map(row => row.nativeEntryId));
  const legacySources = new Map();
  const packetTypoSources = new Map();
  const withdrawals = [];
  for await (const paper of readJsonLines(path.join(output, names.native))) {
    for (const entry of paper.entries) {
      const source = { sourcePath: paper.sourcePath, sourcePdfSha256: paper.sourcePdfSha256 };
      if (legacyNativeIds.has(entry.id)) legacySources.set(entry.id, source);
      if (packetTypoNativeIds.has(entry.id)) packetTypoSources.set(entry.id, {
        ...source, marks: entry.marks, printedReference: entry.printedReference, sourcePages: entry.sourcePages,
      });
      if (entry.assessmentStatus === "WITHDRAWN_BY_SCHEME") withdrawals.push({
        ...source, nativeEntryId: entry.id, sourcePages: entry.sourcePages, notice: entry.answerText.join("\n"),
      });
      const glyphs = entry.answerText.join("\n").match(/[\uE000-\uF8FF]/gu) || [];
      if (glyphs.length) rawGlyphEntries.push({
        ...source, paperGroupId: paper.paperGroupId, nativeEntryId: entry.id,
        printedReference: entry.printedReference, sourcePages: entry.sourcePages,
        count: glyphs.length, codePoints: [...new Set(glyphs.map(glyph => `U+${glyph.codePointAt(0).toString(16).toUpperCase()}`))],
      });
    }
  }
  let pendingHumanAcceptance;
  let legacyRecoveryHumanReview;
  let r4Evidence;
  if (humanReview || r4Review) {
    if (withdrawals.length !== 1 || rawGlyphEntries.length !== (r4Review ? 0 : 33) ||
        !ms.legacyDisposition.every(row => legacySources.has(row.nativeEntryId))) {
      throw new Error("Review packet does not match the expected recovery, withdrawal or raw-glyph counts");
    }
    const [withdrawal] = withdrawals;
    const legacyRecoveries = ms.legacyDisposition.map(row => ({ ...row, ...legacySources.get(row.nativeEntryId) }));
    const scopeIds = new Set([withdrawnQuestionId]);
    const scopes = new Map();
    if (r3Review || r4Review) {
      for (const row of [...legacyRecoveries, ...packetTypoExceptions]) scopeIds.add(row.questionId);
    }
    for await (const aligned of readJsonLines(path.join(output, names.alignment))) {
      for (const scope of aligned.scopes) if (scopeIds.has(scope.questionId)) scopes.set(scope.questionId, scope);
      if (scopes.size === scopeIds.size) break;
    }
    const withdrawnScope = scopes.get(withdrawnQuestionId);
    if (withdrawnScope?.assessmentStatus !== "WITHDRAWN_BY_SCHEME" || !withdrawnScope.entryIds.includes(withdrawal.nativeEntryId)) {
      throw new Error("The native withdrawal is not bound to the expected question");
    }
    if (r3Review || r4Review) {
      const previousRegister = r4Review && path.join(output, "phase2-official-ms-typo-exceptions-before.json");
      legacyRecoveryHumanReview = await loadLegacyRecoveryReview(legacyRecoveries, scopes, auditExceptions, previousRegister || undefined);
      artifacts.visualExcerptEvidence = await loadVisualExcerptEvidence(output, grounding, artifacts.grounding.sha256);
    }
    if (r4Review) {
      const confirmed = await sourceExceptions(scopes, packetTypoExceptions, packetTypoSources, legacyRecoveries, "HUMAN_CONFIRMED");
      r4Evidence = await verifyR4Reviews(output, artifacts, grounding, withdrawal, confirmed);
    } else {
      pendingHumanAcceptance = {
        status: "PENDING_OWNER_SIGN_OFF",
        ...(r3Review
          ? { officialMsTypoExceptions: await sourceExceptions(scopes, packetTypoExceptions, packetTypoSources, legacyRecoveries) }
          : { legacyRecoveries }),
        withdrawal: { ...withdrawal, questionId: withdrawnQuestionId },
        privateUseGlyphEntryCount: rawGlyphEntries.length,
        shortExcerptComparisonCount: humanReview.shortExcerptComparison.length,
        visualExcerptReviewRequiredCount: humanReview.shortExcerptComparison.filter(row =>
          row.excerptStatus.includes("VISUAL_REVIEW_REQUIRED")).length,
      };
    }
  }
  const rawGlyphCount = rawGlyphEntries.reduce((sum, row) => sum + row.count, 0);
  const totals = ms.counts;
  const metrics = Object.fromEntries(Object.entries(evaluation.algorithms).map(([name, value]) => [name, value.summary]));
  const good = ms.status === "PASS" && conservation.status === "PASS" &&
    conservation.papers === 216 && conservation.sourceChars === conservation.projectedChars && !conservation.duplicateChars && totals.mappedAssessmentScopes === 5180 && ms.legacyDisposition.length === 14 &&
    ms.legacyDisposition.every(row => row.status === "RECONCILED") && totals.mappedQuestions === 1690 &&
    dataset.summary.questions === 1690 && !dataset.summary.incompleteMarkScheme && evaluation.queryCount === 60 &&
    Object.values(metrics).every(metric => !metric.filterViolationCount) &&
    (!r4Review || r4Evidence.retrievalComparison.status === "PASS");
  const status = good ? "AWAITING_HUMAN_GATE_2_OFFLINE_REVIEW" : "BLOCKED_BEFORE_HUMAN_GATE_2";
  const report = {
    status, canonicalSourceSha256: baseline.indexSha256, baselineManifestSha256: baseline.manifestSha256,
    benchmarkSha256: evaluation.benchmarkSha256, artifacts, markScheme: totals,
    legacyUnmatchedReconciled: ms.legacyDisposition.filter(row => row.status === "RECONCILED").length,
    independentNativeConservation: {
      papers: conservation.papers, pages: conservation.pages, sourceChars: conservation.sourceChars,
      projectedChars: conservation.projectedChars, duplicateChars: conservation.duplicateChars,
    },
    retainedRawSymbolGlyphs: { count: rawGlyphCount, entries: rawGlyphEntries },
    retrieval: metrics, grounding: grounding.summary,
    ...(humanReview && { humanReview, pendingHumanAcceptance }),
    ...(legacyRecoveryHumanReview && { legacyRecoveryHumanReview }),
    ...(r4Review && { r4Evidence }),
    humanApproval: false, productionVectorIndexBuilt: false, productionIndexPublished: false,
    productionIndexSha256: baseline.manifest.productionIndexSha256,
  };
  const decimal = value => value.toFixed(3);
  const scoreRows = Object.entries(metrics).map(([algorithm, metric]) => [
    algorithm, decimal(metric.recallAt5), decimal(metric.recallAt10), decimal(metric.mrrAt10),
    decimal(metric.ndcgAt10), metric.zeroKnownPositiveQueries, metric.filterViolationCount,
  ].join(" | ")).map(row => `| ${row} |`).join("\n");
  const misses = evaluation.algorithms.hybrid.queryResults.filter(row => row.metrics.knownPositiveHitsAt10 === 0);
  const r4Markdown = r4Review ? `## R4 人工终审

- 对照全部 33 条私有区符号和版式，核对勾选、空格、赋值箭头、路径箭头以及表格和代码结构。
- 对照全部 41 条评分摘录，核对得分点、答案和分值。其中 4 条需结合原卷图形或分区查看。
- 14 条恢复、W25 两条评分表印刷编号例外和 1 条撤题有人工确认记录。撤题继续保留原记录和官方说明，离线实测拒绝判分与讲解生成。
- R3 → R4 独立检索复核为 \`${r4Evidence.retrievalComparison.status}\`。排名一致 ${r4Evidence.retrievalComparison.rankingsUnchanged}，指标一致 ${r4Evidence.retrievalComparison.metricsUnchanged}，未受影响的 ${r4Evidence.retrievalComparison.unaffectedRecordBytesMatchCount} 条记录逐字节一致。

[逐条人工复查](private-glyph-and-excerpt-review-r4.html) · [机器可读复查清单](${r4GlyphReview}) · [4 条原卷图形与分区 PDF](${visualExcerptEvidence}) · [独立检索与记录对比](retrieval-comparison.json)
` : "";
  const markdown = `# Human Gate #2 · Phase 2 offline review

Status: \`${status}\`

Phase 2 derives from the approved R5 question index. Both legacy production
indexes still match the frozen hashes. This package contains the offline
candidate, including source pages for human review.

## Mark Scheme audit

- ${totals.papers} PDFs, ${totals.nativePages} physical pages, and ${totals.mappedQuestions}/1690 mapped questions.
- ${totals.mappedAssessmentScopes}/5180 mapped assessment scopes. Of these,
  ${totals.assessableMappedScopes} have an assessed scheme and
  ${totals.withdrawnAssessmentScopes} have a printed withdrawal.
- ${report.legacyUnmatchedReconciled}/14 previous unmatched entries reconciled.
  The earlier two missing question links and all thirty missing assessment
  scopes appear in the audit with printed labels, marks and page evidence.
- ${totals.answerSourceCharCount.toLocaleString("en-US")} source answer characters and
  ${totals.projectedAnswerCharCount.toLocaleString("en-US")} projected characters.
  The projected blocks include ${totals.blockTypes.TABLE} tables,
  ${totals.blockTypes.LIST} list blocks and ${totals.blockTypes.PSEUDOCODE} code blocks.

${r4Review ? "R4 removed all 130 reviewed private-use occurrences from the projected answer text. Each decoded display character retains its native glyph evidence." : `The source records retain ${rawGlyphCount} legacy private-use glyphs across
${rawGlyphEntries.length} scheme entries. The machine-readable review lists their PDF pages.
Use the printed originals to check these symbols when a viewer lacks the font.`}
[Detailed review](human-gate2-review.json)

[Alignment audit](mark-scheme-audit.json) · [Independent source replay](ms-character-conservation-r5.json) · [Retrieval dataset manifest](retrieval-dataset-manifest.json)

## 60-query retrieval evaluation

The benchmark has ten queries per syllabus/Paper category. The metrics use
${humanReview || r4Review ? "source-anchored benchmark judgments updated with the human query reviews" : "source-anchored candidate judgments"}.
Per-query results distinguish unjudged
results from explicit negatives. The vector run uses local sparse TF-IDF
cosine, and hybrid combines its ranks with BM25.

| Method | Recall@5 | Recall@10 | MRR@10 | nDCG@10 | Queries with no known hit at 10 | Filter violations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
${scoreRows}

[Benchmark](../../data/phase2-retrieval-benchmark.json) · [Evaluation with per-query PDF citations](retrieval-evaluation.json)

${misses.length ? "### Queries with no known-positive hybrid hit in the first ten\n\n" +
    misses.map(row => `- ${row.queryId} · ${row.query}`).join("\n") + "\n" : ""}

## Citation and grading evidence

The isolated provider double verified ${grounding.summary.explanationReferencesVerified}/60
explanation and ${grounding.summary.gradingReferencesVerified}/60 grading evidence flows.
These runs exercise PDF references, excerpt matching and official marks. Live
model quality and production vector indexing remain outside this offline run.
[Grounded examples and abstentions](grounded-review.json)

${r4Review ? r4Markdown : humanReview ? humanReviewMarkdown(report) : `## Human review

Review the recovered MS entries against the printed pages, including the
withdrawal and the rubric rows. Review retrieval misses and unjudged top-ten
results before accepting their relevance labels. Verify example citations
against the question and scheme pages before any production decision.`}
`;
  await fs.writeFile(path.join(output, "human-gate2-review.json"), `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  await fs.writeFile(path.join(output, "human-gate2-review.md"), markdown, { flag: "wx" });
  console.log(JSON.stringify({
    status, retrieval: metrics, grounding: grounding.summary,
    ...(legacyRecoveryHumanReview && !r4Review && {
      passedRecoveryCount: legacyRecoveryHumanReview.legacyRecoveries.length,
      pendingTypoExceptionCount: pendingHumanAcceptance.officialMsTypoExceptions.length,
    }),
    ...(r4Review && { retrievalComparison: r4Evidence.retrievalComparison }),
  }));
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });

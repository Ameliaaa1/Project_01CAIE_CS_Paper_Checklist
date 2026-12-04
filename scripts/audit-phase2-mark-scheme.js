#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { mkdir, open, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { parseArgs } = require("node:util");
const { readCandidateQuestions, readJsonLines, sha256File, verifyFrozenR5, verifyProductionIndexes } = require("./phase2-corpus");
const { extractPdfGeometry } = require("../src/ingestion/pdfGeometry");

const ROOT = path.resolve(__dirname, "..");
const ROW_KINDS = new Set(["PRINTED_QUESTION_ROW", "REPEATED_REFERENCE", "CONTINUATION", "RUBRIC", "WITHDRAWAL"]);
const BLOCK_TYPES = new Set(["PARAGRAPH", "LIST", "TABLE", "PSEUDOCODE", "FIGURE"]);
const EXCEPTIONS_PATH = "data/phase2-official-ms-typo-exceptions.json";
const EXCEPTION_ALIGNMENT = "VERIFIED_OFFICIAL_MS_TYPO";
const HUMAN_REVIEW_STATUSES = new Set(["HUMAN_CONFIRMED", "PENDING_HUMAN_SIGN_OFF"]);
const compact = value => String(value ?? "").replace(/\s/g, "").toLowerCase();
const referenceParts = reference => /^(\d+)((?:\([a-z]+\))*)$/.exec(reference);
const entryReference = entry => normalizeReference(entry.printedReference);

function normalizeReference(value) {
  const text = compact(value);
  if (/^[1-9]\d?(?:\([a-z]+\)){0,3}$/.test(text)) return text;
  // Only a missing first subpart delimiter is recoverable. Do not try
  // arbitrary edits to source text or infer a question from an answer token.
  const malformed = /^([1-9]\d?)\(?([a-z])(?:\))?(\((?:i|ii|iii|iv|v|vi|vii|viii|ix|x)\))$/.exec(text);
  return malformed ? `${malformed[1]}(${malformed[2]})${malformed[3]}` : null;
}

function canonicalScopes(question) {
  const base = String(question.questionNumber);
  if (!question.children?.length) {
    return [{ questionId: question.questionId, reference: base, marks: question.marks.declared,
      baselineEntryIds: question.markScheme.entries.map(entry => entry.id) }];
  }
  return question.children.map(leaf => ({
    questionId: leaf.id, reference: compact(`${base}${leaf.normalizedLabel || leaf.label}`), marks: leaf.marks,
    baselineEntryIds: leaf.markScheme.entries.map(entry => entry.id),
  }));
}

function withdrawn(entry) {
  return entry.marks == null && entry.assessmentStatus === "WITHDRAWN_BY_SCHEME"
    && /\b(?:withdrawn|removed from (?:the )?question paper|excluded from (?:the )?question paper)\b/i.test(entry.answerText.join(" "));
}

function sameMarks(scope, entry) {
  return Number.isInteger(scope.marks) && scope.marks > 0
    && (scope.marks === entry.marks || withdrawn(entry));
}

function referenceRule(entry) {
  if (withdrawn(entry)) return "WITHDRAWN_BY_SCHEME";
  return compact(entry.printedReference) === entryReference(entry) ? "EXACT" : "PUNCTUATION_NORMALIZED";
}

function repeatedPageRows(scopes, entries) {
  if (scopes.length !== 1 || entries.length < 2) return false;
  const scope = scopes[0];
  const pages = entries.map(entry => entry.parts[0].page);
  return entries.every((entry, index) => entryReference(entry) === scope.reference && entry.marks === scope.marks
    && pages[index] === pages[0] + index);
}

function readOfficialMsTypoExceptions(file) {
  const bytes = fs.readFileSync(file);
  const exceptions = JSON.parse(bytes);
  if (!Array.isArray(exceptions)) throw new Error("Official MS typo exceptions must be a JSON array.");
  const questionIds = new Set();
  const nativeIds = new Set();
  for (const exception of exceptions) {
    const { questionId, msPdfSha256, nativeEntryId, printedReference, marks, verifiedEvidence, humanReviewStatus } = exception || {};
    if (typeof questionId !== "string" || !questionId || questionIds.has(questionId)
        || typeof msPdfSha256 !== "string" || !/^[a-f0-9]{64}$/.test(msPdfSha256)
        || typeof nativeEntryId !== "string" || !nativeEntryId || nativeIds.has(nativeEntryId)
        || typeof printedReference !== "string" || !entryReference(exception)
        || !Number.isInteger(marks) || marks <= 0
        || !verifiedEvidence || typeof verifiedEvidence.description !== "string" || !verifiedEvidence.description.trim()
        || !HUMAN_REVIEW_STATUSES.has(humanReviewStatus)) {
      throw new Error("Invalid or duplicate official MS typo exception: " + (questionId || "unknown"));
    }
    questionIds.add(questionId);
    nativeIds.add(nativeEntryId);
  }
  return { exceptions, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function alignQuestion(scopes, entries, { msPdfSha256, officialMsTypoExceptions = [] } = {}) {
  const exceptions = new Map(officialMsTypoExceptions.map(exception => [exception.questionId, exception]));
  const matched = new Map();
  const spent = new Set();
  const attach = (scope, entries, alignment, officialMsTypoException) => {
    matched.set(scope.questionId, { entries, alignment, officialMsTypoException });
    for (const entry of entries) spent.add(entry.id);
  };

  for (const scope of scopes) {
    const exception = exceptions.get(scope.questionId);
    if (!exception || exception.msPdfSha256 !== msPdfSha256 || exception.marks !== scope.marks) continue;
    const matching = entries.filter(entry => entry.id === exception.nativeEntryId
      && entry.printedReference === exception.printedReference && entry.marks === exception.marks);
    if (matching.length === 1 && !spent.has(matching[0].id)) {
      attach(scope, matching, EXCEPTION_ALIGNMENT, exception);
    }
  }

  // A configured exception with stale evidence must remain unresolved.
  if (!scopes.some(scope => exceptions.has(scope.questionId)) && repeatedPageRows(scopes, entries)) {
    attach(scopes[0], entries, "REPEATED_REFERENCE_ACROSS_PAGES");
  }
  for (const scope of scopes) {
    if (matched.has(scope.questionId) || exceptions.has(scope.questionId)) continue;
    // Count original reference rows before filtering by marks or entry use.
    // Neither an equal score nor another scope consuming a row resolves a duplicate reference.
    const matching = entries.filter(entry => entryReference(entry) === scope.reference);
    if (matching.length === 1 && !spent.has(matching[0].id) && sameMarks(scope, matching[0])) {
      attach(scope, matching, referenceRule(matching[0]));
    }
  }

  const unmatched = entries.filter(entry => !spent.has(entry.id));
  return {
    scopes: scopes.map(scope => {
      const alignment = matched.get(scope.questionId);
      const unresolved = unmatched.length || exceptions.has(scope.questionId);
      return {
        questionId: scope.questionId, reference: scope.reference, marks: scope.marks,
        status: alignment ? "MAPPED" : unresolved ? "AMBIGUOUS" : "MISSING",
        alignment: alignment?.alignment || null, entryIds: alignment?.entries.map(entry => entry.id) || [],
        entries: alignment?.entries || [],
        ...(alignment?.officialMsTypoException && { officialMsTypoException: alignment.officialMsTypoException }),
        ...(alignment?.alignment === "WITHDRAWN_BY_SCHEME" && { assessmentStatus: "WITHDRAWN_BY_SCHEME" }),
      };
    }),
    unmatched,
  };
}

function validBox(value) {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite)
    && value[0] <= value[2] && value[1] <= value[3];
}

function verifyNativeEntry(entry, paper) {
  if (!entry.id || !Array.isArray(entry.answerText) || !entry.answerText.every(line => typeof line === "string")
    || !Array.isArray(entry.parts) || !entry.parts.length || !Array.isArray(entry.sourcePages) || !entry.sourcePages.length) {
    throw new Error(`Invalid native assessment entry ${paper.paperGroupId}/${entry.id || "unknown"}.`);
  }
  const pages = new Set(entry.parts.map(part => part.page));
  if (entry.sourcePages.length !== pages.size || !entry.sourcePages.every(page => pages.has(page))
      || entry.parts.some(part => !Number.isInteger(part.page) || part.page < 1 || part.page > paper.pageCount
        || !ROW_KINDS.has(part.kind) || !validBox(part.bbox) || !Array.isArray(part.blocks)
        || part.blocks.some(block => !BLOCK_TYPES.has(block.type) || !validBox(block.bbox)))) {
    throw new Error(`Missing native part or source pages for ${paper.paperGroupId}/${entry.id}.`);
  }
}

function pointMatches(trace, span) {
  return trace.blockIndex === span.blockIndex && trace.lineIndex === span.lineIndex && trace.spanIndex === span.spanIndex;
}

function containsPoint(box, point) {
  return validBox(box) && box[0] <= point[0] && point[0] < box[2] && box[1] <= point[1] && point[1] < box[3];
}

function resolveLegacyAnchor(old, pdf) {
  const sourcePage = pdf.pages.find(page => page.pageNumber === old.sourceTrace.page);
  const candidates = (sourcePage?.items || []).filter(span => pointMatches(old.sourceTrace, span) && span.text === old.sourceTrace.text
    && validBox(span.bboxTopLeft));
  if (candidates.length !== 1) return null;
  const [x0, y0, x1, y1] = candidates[0].bboxTopLeft;
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

function referencesSameRubric(old, entry, anchor) {
  const rubric = entry.parts.filter(part => part.kind === "RUBRIC");
  return rubric.some(part => part.page === old.sourceTrace.page && containsPoint(part.bbox, anchor))
    && old.sourcePages.every(page => rubric.some(part => part.page === page));
}

function recordDisposition(old, alignments, anchor) {
  const possibilities = anchor ? alignments.flatMap(item => item.scopes.flatMap(scope => scope.entries.flatMap(entry => {
    if (old.questionId === "0") {
      return referencesSameRubric(old, entry, anchor) ? [{ scope, entry, reason: "ATTACHED_NATIVE_RUBRIC" }] : [];
    }
    const part = entry.parts.find(part => part.page === old.sourceTrace.page
      && containsPoint(part.referenceCell?.bbox, anchor));
    return part ? [{ scope, entry, reason: "MAPPED_NATIVE_REFERENCE" }] : [];
  }))) : [];
  if (possibilities.length !== 1) return {
    legacyEntryId: old.id, paperId: old.paperId, oldPrintedReference: old.questionId,
    sourcePages: old.sourcePages, status: "UNRESOLVED", possibleQuestionIds: possibilities.map(match => match.scope.questionId),
  };
  const { scope, entry, reason } = possibilities[0];
  return {
    legacyEntryId: old.id, paperId: old.paperId, oldPrintedReference: old.questionId,
    sourcePages: old.sourcePages, status: "RECONCILED", disposition: reason,
    questionId: scope.questionId, nativeEntryId: entry.id, nativePrintedReference: entry.printedReference,
    sourceAnchor: { page: old.sourceTrace.page, point: anchor },
  };
}

async function readLegacyUnmatched(file, mappedIds) {
  const groups = new Map();
  const source = fs.createReadStream(file, "utf8");
  let inEntries = false;
  let extractCount = 0;
  let capCount = 0;
  let nullMarks = 0;
  for await (const line of createInterface({ input: source, crlfDelay: Infinity })) {
    if (!inEntries) {
      inEntries = line === '"markSchemeEntries":[';
      continue;
    }
    if (line.startsWith("]")) break;
    const entry = JSON.parse(line.replace(/,$/, ""));
    extractCount++;
    nullMarks += Number(entry.marks == null);
    const continuations = (entry.continuationSourceTraces || []).map(part => part.answer.length);
    const total = entry.answerSourceTrace.length;
    const segments = [total - continuations.reduce((sum, count) => sum + count, 0), ...continuations];
    capCount += segments.filter(count => count === 48).length;
    if (!mappedIds.has(entry.id)) {
      const entries = groups.get(entry.paperId) || [];
      entries.push(entry);
      groups.set(entry.paperId, entries);
    }
  }
  if (!inEntries || extractCount < mappedIds.size) throw new Error("Legacy Mark Scheme census could not be read.");
  return { groups, extractCount, capCount, nullMarks };
}

function paperSource(reference, scopes) {
  const pages = [...new Set(scopes.flatMap(scope => scope.entries.flatMap(entry => entry.sourcePages)))].sort((a, b) => a - b);
  return {
    paperId: reference.paperId, storageKey: reference.storageKey, url: reference.originalPdfUrl,
    fileHash: reference.fileHash, pages, pageStart: pages[0] ?? null, pageEnd: pages.at(-1) ?? null,
  };
}

function collectR5Question(question) {
  return {
    questionId: question.questionId, base: String(question.questionNumber), scopes: canonicalScopes(question),
    source: question.sourceTrace.markScheme, hadTopLevelMapping: !!question.markScheme.entries.length,
  };
}

function collectPartMetrics(entry, counts) {
  for (const part of entry.parts) {
    counts.parts++;
    counts.rubricParts += Number(part.kind === "RUBRIC");
    for (const block of part.blocks) counts.blockTypes[block.type]++;
  }
}

async function auditAlignment(root, sourcePath, outputDir) {
  const frozen = await verifyFrozenR5(root);
  const exceptionsFile = path.join(root, EXCEPTIONS_PATH);
  const { exceptions, sha256: officialMsTypoExceptionsSha256 } = readOfficialMsTypoExceptions(exceptionsFile);
  const officialMsTypoExceptions = [];
  const candidate = new Map();
  const baselineMapped = new Set();
  const baselineMissing = new Set();
  const questionIds = new Set();
  const nativeIds = new Set();
  for await (const question of readCandidateQuestions(frozen.indexPath)) {
    if (questionIds.has(question.questionId)) throw new Error(`Duplicate frozen R5 question ${question.questionId}.`);
    questionIds.add(question.questionId);
    const paperGroupId = question.paper.paperGroupId;
    if (!candidate.has(paperGroupId)) candidate.set(paperGroupId, []);
    const record = collectR5Question(question);
    for (const scope of record.scopes) {
      if (!referenceParts(scope.reference)) throw new Error(`Invalid frozen label ${scope.questionId}: ${scope.reference}.`);
      for (const id of scope.baselineEntryIds) baselineMapped.add(id);
      if (!scope.baselineEntryIds.length) baselineMissing.add(scope.questionId);
    }
    candidate.get(paperGroupId).push(record);
  }
  if (candidate.size !== 216 || questionIds.size !== 1690) throw new Error("Frozen R5 alignment scope changed.");
  const storePath = path.join(path.dirname(frozen.indexPath), "candidate-question-store.json");
  const storeSha = await sha256File(storePath);
  if (storeSha !== frozen.manifest.candidateFiles["candidate-question-store.json"]) {
    throw new Error("Frozen R5 legacy Mark Scheme store SHA changed.");
  }
  const baseline = await readLegacyUnmatched(storePath, baselineMapped);
  const inputSha = await sha256File(sourcePath);
  const previousOrder = [...candidate.keys()];
  const counts = {
    papers: 0, questions: 0, assessmentScopes: 0, mappedAssessmentScopes: 0, mappedQuestions: 0,
    nativeEntries: 0, mappedNativeEntries: 0, parts: 0, rubricParts: 0, nativePages: 0,
    assessableMappedScopes: 0, withdrawnAssessmentScopes: 0,
    answerSourceCharCount: 0, projectedAnswerCharCount: 0, metadataExcludedCharCount: 0,
    blockTypes: Object.fromEntries([...BLOCK_TYPES].map(type => [type, 0])),
  };
  const unresolvedNativeEntries = [];
  const unresolvedScopes = [];
  const unresolvedNativeSource = [];
  const recoveredAssessments = [];
  const previousNoMappingQuestions = [];
  const legacyDisposition = [];
  await mkdir(outputDir, { recursive: true });
  const alignmentPath = path.join(outputDir, "mark-scheme-alignment.jsonl");
  const writer = await open(alignmentPath, "wx");
  try {
    for await (const paper of readJsonLines(sourcePath)) {
      if (!paper.paperGroupId || paper.paperGroupId !== previousOrder[counts.papers]) {
        throw new Error(`Native MS input must contain exactly one row per R5 paper in canonical order: ${paper.paperGroupId}.`);
      }
      const questions = candidate.get(paper.paperGroupId);
      const source = questions[0].source;
      const expectedPath = source.storageKey.replace(/^pastpaper\//, "");
      if (paper.sourcePdfSha256 !== source.fileHash || (paper.sourcePath !== source.storageKey
          && paper.sourcePath !== expectedPath && paper.sourcePath !== `public/textbook_syllabus/${source.storageKey}`)) {
        throw new Error(`Native MS source identity mismatch for ${paper.paperGroupId}.`);
      }
      const actualPdfSha = await sha256File(path.join(root, "public/textbook_syllabus", source.storageKey));
      if (actualPdfSha !== source.fileHash) throw new Error(`PDF SHA changed for ${paper.paperGroupId}.`);

      if (!Array.isArray(paper.pages) || paper.pages.length !== paper.pageCount
          || paper.pages.some((page, index) => page.page !== index + 1) || !Array.isArray(paper.entries)) {
        throw new Error(`Incomplete native MS page inventory for ${paper.paperGroupId}.`);
      }
      counts.papers++;
      counts.nativePages += paper.pageCount;
      for (const page of paper.pages) {
        counts.answerSourceCharCount += page.answerSourceCharCount;
        counts.projectedAnswerCharCount += page.projectedAnswerCharCount;
        counts.metadataExcludedCharCount += page.metadataExcludedCharCount || 0;
        if (!Number.isInteger(page.answerSourceCharCount) || !Number.isInteger(page.projectedAnswerCharCount)
          || page.answerSourceCharCount !== page.projectedAnswerCharCount) {
          unresolvedNativeSource.push({ paperGroupId: paper.paperGroupId, page: page.page, code: "ANSWER_CHAR_CONSERVATION" });
        }
        for (const issue of page.issues || []) unresolvedNativeSource.push({ paperGroupId: paper.paperGroupId, page: page.page, issue });
      }

      const entriesByQuestion = new Map();
      for (const entry of paper.entries) {
        verifyNativeEntry(entry, paper);
        if (nativeIds.has(entry.id)) throw new Error(`Duplicate native MS entry ID ${entry.id}.`);
        nativeIds.add(entry.id);
        counts.nativeEntries++;
        collectPartMetrics(entry, counts);
        const question = referenceParts(entryReference(entry))?.[1];
        if (!entriesByQuestion.has(question)) entriesByQuestion.set(question, []);
        entriesByQuestion.get(question).push(entry);
      }
      const alignments = [];
      for (const question of questions) {
        const alignment = alignQuestion(question.scopes, entriesByQuestion.get(question.base) || [], {
          msPdfSha256: actualPdfSha, officialMsTypoExceptions: exceptions,
        });
        entriesByQuestion.delete(question.base);
        const row = {
          questionId: question.questionId, paperGroupId: paper.paperGroupId,
          status: alignment.scopes.every(scope => scope.status === "MAPPED") && !alignment.unmatched.length ? "COMPLETE" : "INCOMPLETE",
          source: paperSource(source, alignment.scopes), scopes: alignment.scopes,
        };
        for (const scope of row.scopes) {
          counts.assessmentScopes++;
          if (scope.status === "MAPPED") {
            if (scope.officialMsTypoException) officialMsTypoExceptions.push(scope.officialMsTypoException);
            counts.mappedAssessmentScopes++;
            if (scope.assessmentStatus === "WITHDRAWN_BY_SCHEME") counts.withdrawnAssessmentScopes++;
            else counts.assessableMappedScopes++;
            counts.mappedNativeEntries += scope.entryIds.length;
            if (baselineMissing.has(scope.questionId)) {
              const entry = scope.entries[0];
              recoveredAssessments.push({
                questionId: scope.questionId, marks: scope.marks, method: scope.alignment, printedReference: entry.printedReference,
                sourcePages: entry.sourcePages, nativeEntryId: entry.id, pdfSha256: source.fileHash,
              });
            }
          } else unresolvedScopes.push({
            ...scope, paperGroupId: paper.paperGroupId,
            candidateEntries: alignment.unmatched.map(entry => ({ id: entry.id, printedReference: entry.printedReference,
              marks: entry.marks, sourcePages: entry.sourcePages })),
          });
        }
        for (const entry of alignment.unmatched) {
          unresolvedNativeEntries.push({ paperGroupId: paper.paperGroupId, questionId: question.questionId,
            nativeEntryId: entry.id, printedReference: entry.printedReference, marks: entry.marks, sourcePages: entry.sourcePages });
        }
        if (!question.hadTopLevelMapping) previousNoMappingQuestions.push({ questionId: question.questionId, status: row.status });
        counts.questions++;
        counts.mappedQuestions += Number(row.status === "COMPLETE");
        alignments.push(row);
        await writer.writeFile(JSON.stringify(row) + "\n");
      }
      for (const entries of entriesByQuestion.values()) {
        for (const entry of entries) unresolvedNativeEntries.push({
          paperGroupId: paper.paperGroupId, nativeEntryId: entry.id,
          printedReference: entry.printedReference, marks: entry.marks, sourcePages: entry.sourcePages,
        });
      }
      const oldUnmatched = baseline.groups.get(source.paperId);
      if (oldUnmatched?.length) {
        const pdf = await extractPdfGeometry(path.join(root, "public/textbook_syllabus", source.storageKey));
        for (const entry of oldUnmatched) legacyDisposition.push(recordDisposition(entry, alignments, resolveLegacyAnchor(entry, pdf)));
      }
    }
  } finally {
    await writer.close();
  }
  if (counts.papers !== candidate.size || counts.questions !== questionIds.size || counts.assessmentScopes !== 5180) {
    throw new Error("Native Mark Scheme output did not cover the frozen R5 corpus.");
  }
  if (await sha256File(sourcePath) !== inputSha || await sha256File(frozen.indexPath) !== frozen.indexSha256
      || await sha256File(exceptionsFile) !== officialMsTypoExceptionsSha256) {
    throw new Error("Alignment input changed during the audit.");
  }

  await verifyProductionIndexes(root, frozen.manifest);
  const legacyUnresolved = legacyDisposition.filter(row => row.status !== "RECONCILED");
  const usedExceptionScopes = new Set(officialMsTypoExceptions.map(exception => exception.questionId));
  const unappliedOfficialMsTypoExceptions = exceptions.filter(exception => !usedExceptionScopes.has(exception.questionId));
  const pass = !unresolvedScopes.length && !unresolvedNativeEntries.length && !unresolvedNativeSource.length
    && !legacyUnresolved.length && legacyDisposition.length === baseline.extractCount - baselineMapped.size
    && !unappliedOfficialMsTypoExceptions.length;
  const report = {
    artifactId: "PAPERLENS_PHASE2_MARK_SCHEME_ALIGNMENT_V1",
    status: pass ? "PASS" : "BLOCKED",
    canonicalSourceSha256: frozen.indexSha256, sourceStoreSha256: storeSha, nativeSourceSha256: inputSha,
    alignmentSha256: await sha256File(alignmentPath),
    officialMsTypoExceptionsSha256, officialMsTypoExceptions, unappliedOfficialMsTypoExceptions,
    baseline: {
      extractedEntries: baseline.extractCount, mappedEntryCount: baselineMapped.size,
      unmatchedEntries: baseline.extractCount - baselineMapped.size, missingAssessmentScopes: baselineMissing.size,
      previousNoMappingQuestions, answerSegmentsAtLegacyCap: baseline.capCount, nullMarks: baseline.nullMarks,
    },
    counts, recoveredAssessments, legacyDisposition, unresolvedScopes, unresolvedNativeEntries, unresolvedNativeSource,
    canonicalQuestionContentChanged: false,
  };
  await writeFile(path.join(outputDir, "mark-scheme-audit.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  return report;
}

if (require.main === module) {
  const { values } = parseArgs({ options: { source: { type: "string" }, "output-dir": { type: "string" } } });
  const out = path.resolve(values["output-dir"] || path.join(ROOT, "output/phase2-v1"));
  const sourcePath = path.resolve(values.source || path.join(out, "mark-scheme-native.jsonl"));
  auditAlignment(ROOT, sourcePath, out).then(report => {
    const { status, counts, unresolvedScopes, unresolvedNativeEntries, unresolvedNativeSource } = report;
    console.log(JSON.stringify({ status, counts, unresolvedScopes: unresolvedScopes.length,
      unresolvedNativeEntries: unresolvedNativeEntries.length, unresolvedNativeSource: unresolvedNativeSource.length }));
    if (status !== "PASS") process.exitCode = 1;
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { alignQuestion, canonicalScopes, normalizeReference, recordDisposition };

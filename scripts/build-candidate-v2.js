#!/usr/bin/env node
"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { parseArgs } = require("node:util");
const { inventory } = require("./validate-paper-corpus");
const { sha256File } = require("../src/ingestion/hash");
const { extractPdfGeometry } = require("../src/ingestion/pdfGeometry");
const { sliceQuestionPaper } = require("../src/ingestion/questionSlicer");
const { extractMarkSchemeEntries } = require("../src/ingestion/documentProfile");
const { buildFormalSemanticIR } = require("../src/ingestion/formalSemanticIr");
const { linearizeSourceLayout } = require("../src/ingestion/sourceLayoutSemanticLinearization");
const {
  buildQuestionRenderingContract, createMarkSchemeMapping, evaluateRenderingQuality,
  evaluateRenderingContractGate, renderingContractSemanticHash, validateQuestionRenderingContract,
  CONTRACT_NAME, CONTRACT_VERSION,
} = require("../src/ingestion/questionRenderingContract");

const ROOT = path.resolve(__dirname, "..");
const PREVIEW_PATH = path.join(ROOT, "output", "candidate-v2");
const PDF_ROOT = path.join(ROOT, "public", "textbook_syllabus", "pastpaper");
const PROTECTED_INDEXES = ["generated/production-question-index.json", "public/assets/question-index.json"];
const SOURCE_LABEL = "PAPERLENS_CANDIDATE_V2_PREVIEW";
const PAPER_COUNTS = { "0478-paper-1": 49, "0478-paper-2": 49, "9618-paper-1": 30, "9618-paper-2": 30, "9618-paper-3": 29, "9618-paper-4": 29 };
const QP_COUNT = 216;
const QUESTION_COUNT = 1690;
const isSha256 = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const json = data => JSON.stringify(data, null, 2) + "\n";
const key = value => String(value || "").replace(/\s/g, "").replace(/^q/i, "").toLowerCase();
const spanId = item => [item.page ?? item.pageNumber, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":");
const bucket = paper => paper.subjectCode + "-paper-" + paper.paperNumber;

async function writePreviewJson(file, document) {
  const handle = await fs.open(file, "wx");
  try {
    // One record per line keeps the complete corpus below V8's per-string
    // limit while retaining ordinary JSON and deterministic byte ordering.
    await handle.writeFile("{\n");
    const fields = Object.entries(document);
    for (const [index, [key, value]] of fields.entries()) {
      const end = index === fields.length - 1 ? "\n" : ",\n";
      if (!Array.isArray(value)) {
        await handle.writeFile(JSON.stringify(key) + ":" + JSON.stringify(value) + end);
        continue;
      }
      await handle.writeFile(JSON.stringify(key) + ":[\n");
      for (const [ordinal, entry] of value.entries()) {
        await handle.writeFile(JSON.stringify(entry) + (ordinal === value.length - 1 ? "\n" : ",\n"));
      }
      await handle.writeFile("]" + end);
    }
    await handle.writeFile("}\n");
  } finally {
    await handle.close();
  }
  return sha256File(file);
}

function requireAllPassingReport(report) {
  const comparison = report?.comparison;
  if (report?.coverage !== "ALL_CANONICAL_QP" || report.schemaVersion !== 1 || report.inventoryBlocked !== false
    || report.validationMode !== "REAL_GEOMETRY_SLICER_FORMAL_IR_AND_SOURCE_VALIDATORS"
    || report.selectedQuestionPaperCount !== QP_COUNT || report.records?.length !== QP_COUNT
    || report.summary?.passed !== QP_COUNT || report.summary?.blocked !== 0
    || !Array.isArray(comparison?.questionChanges) || !Array.isArray(comparison?.newlyBlockedPapers)
    || comparison.newlyBlockedPapers.length
    || comparison.questionChanges.some(item => item.status || !Array.isArray(item.introduced) || item.introduced.length)) {
    throw new Error("Candidate preview requires a 216/216 PASS report with a zero-regression comparison.");
  }
  const ids = new Set();
  for (const paper of report.records) {
    if (paper.status !== "PASS" || paper.failure || !isSha256(paper.sourcePdfSha256) || !paper.questions?.length) {
      throw new Error("Candidate report contains an unverified paper.");
    }
    for (const question of paper.questions) {
      if (!question.questionId || !isSha256(question.formalSemanticIrHash)
        || ids.has(question.questionId) || !Array.isArray(question.findings) || question.findings.length) {
        throw new Error("Candidate report contains an unverified question.");
      }
      ids.add(question.questionId);
    }
  }
  if (ids.size !== QUESTION_COUNT || report.summary.questionCount !== QUESTION_COUNT
    || new Set(report.records.map(paper => paper.paperId)).size !== QP_COUNT) {
    throw new Error("Candidate report contains an inconsistent question or paper population.");
  }
  for (const [name, count] of Object.entries(PAPER_COUNTS)) {
    const summary = report.summary.bySyllabusAndPaper?.[name];
    if (summary?.total !== count || summary.passed !== count || summary.blocked !== 0) {
      throw new Error("Candidate report does not cover the declared paper population.");
    }
  }
}

async function verifiedInventory(report, root) {
  const fresh = await inventory(root);
  if ([fresh.conflicts, fresh.outsideCanonicalFolders, fresh.unresolvedFilenames].some(rows => rows.length)) {
    throw new Error("Candidate PDF inventory is blocked.");
  }
  const manifest = new Map((report.manifest?.documents || []).map(doc => [doc.normalizedName, doc]));
  const reports = new Map(report.records.map(record => [record.paperId, record]));
  const schemes = new Map(fresh.documents.filter(doc => doc.role === "MS").map(doc => [doc.paperGroupId, doc]));
  const papers = fresh.documents.filter(doc => doc.role === "QP");
  if (papers.length !== QP_COUNT) throw new Error("Candidate QP inventory drift.");
  const counts = {};
  const result = [];
  for (const paper of papers) {
    const scheme = schemes.get(paper.paperGroupId);
    for (const document of [paper, scheme]) {
      const original = manifest.get(document?.normalizedName);
      if (!original || original.fileHash !== document.fileHash || original.sourcePath !== document.sourcePath) {
        throw new Error(`Candidate PDF missing or changed for ${paper.paperGroupId}.`);
      }
    }
    const record = reports.get(path.basename(paper.normalizedName, ".pdf"));
    if (record?.sourcePdfSha256 !== paper.fileHash || record.sourcePath !== paper.sourcePath) {
      throw new Error(`Candidate report source drift for ${paper.paperGroupId}.`);
    }
    counts[bucket(paper)] = (counts[bucket(paper)] || 0) + 1;
    result.push({ paper, scheme, record });
  }
  if (Object.entries(PAPER_COUNTS).some(([name, count]) => counts[name] !== count)) {
    throw new Error("Candidate inventory component population drift.");
  }
  return result;
}

function paperRecord(document, id) {
  return {
    id, paperGroupId: document.paperGroupId, syllabus: document.subjectCode,
    syllabusId: document.sourcePath.split(path.sep)[0], documentRole: document.role,
    year: document.year, session: document.session, component: document.component,
    paperNumber: document.paperNumber, storageKey: path.posix.join("pastpaper", document.sourcePath),
    fileHash: document.fileHash,
  };
}

async function verifiedPdf(root, doc) {
  const file = path.join(root, doc.sourcePath);
  if (await sha256File(file) !== doc.fileHash) throw new Error(`PDF changed before extraction: ${doc.sourcePath}`);
  const geometry = await extractPdfGeometry(file);
  if (await sha256File(file) !== doc.fileHash) throw new Error(`PDF changed during extraction: ${doc.sourcePath}`);
  return { file, geometry };
}

function mapBoundary(question, nativeById) {
  const start = nativeById.get(question.marker.sourceSpanId);
  const candidateLeaf = question.leafQuestions.find(leaf => leaf.hierarchyLabels.part);
  const stem = question.leafQuestions.some(leaf => leaf.sectionPath.at(-1) === "stem");
  const firstChild = stem ? start : nativeById.get(candidateLeaf?.hierarchyLabels.part.sourceSpanIds?.[0]);
  if (!start || !firstChild || start.sourceGeometryVerified !== true || firstChild.sourceGeometryVerified !== true) return null;
  const semantic = [...nativeById.values()].filter(item => item?.regionType === "content"
    && item.globalOrder > start.globalOrder && item.globalOrder < firstChild.globalOrder);
  return {
    questionMarkerSpanId: spanId(start),
    firstChildMarkerSpanId: spanId(firstChild),
    semanticSpanIds: semantic.map(spanId),
  };
}

function structuredNodes(ir) {
  const permitted = new Set([
    "TABLE", "TABLE_ROW", "TABLE_CELL", "LIST", "LIST_ITEM", "VISUAL_SEMANTIC_REGION",
    "PSEUDOCODE_AST", "PSEUDOCODE_FIXED_LINE", "SHARED_CONTEXT", "SEMANTIC_RESPONSE_TARGET",
  ]);
  return ir.nodes.filter(node => permitted.has(node.nodeType));
}

function verifiedRenderingLayout(blocks, nativeById) {
  return (blocks || []).map(block => ({
    ...block,
    sourceTrace: (block.sourceTrace || []).map(trace => {
      const item = nativeById.get(spanId(trace));
      const nativeBounds = item?.bboxTopLeft;
      const traceBounds = trace.bbox && [trace.bbox.xMin, trace.bbox.yMin, trace.bbox.xMax, trace.bbox.yMax];
      const round = coordinate => Number(coordinate.toFixed(2));
      return {
        ...trace,
        sourceGeometryVerified: Boolean(item?.sourceGeometryVerified === true && item.text === trace.text
          && nativeBounds?.length === 4 && nativeBounds.every(Number.isFinite)
          && traceBounds?.every((coordinate, index) => coordinate === round(nativeBounds[index]))),
      };
    }),
  }));
}

function buildEntry(question, nextQuestion, paper, markSchemePaper, entriesByReference, nativeById, ir) {
  const originalLeaves = question.leafQuestions;
  const standalone = originalLeaves.length === 1 && originalLeaves[0].id === question.id;
  const leaves = standalone ? [] : originalLeaves.map(leaf => ({
    ...leaf,
    displayText: leaf.questionText,
    questionLayoutBlocks: verifiedRenderingLayout(leaf.questionLayoutBlocks, nativeById),
  }));
  const boundary = mapBoundary(question, nativeById);
  const sourceTrace = question.layoutBlocks.flatMap(block => block.sourceTrace || []);
  const binding = {
    ...question,
    ...(standalone ? { questionText: originalLeaves[0].questionText, displayText: originalLeaves[0].questionText } : { parent: question.parentContext }),
    sourceTrace,
    sourceSpans: [
      ...(boundary?.semanticSpanIds || []),
      question.marker.sourceSpanId,
      boundary?.firstChildMarkerSpanId,
    ].filter(Boolean).map(id => ({ ...nativeById.get(id), id })),
    canonicalBoundary: boundary ? { boundaryEvidence: boundary } : undefined,
  };
  const mapping = leaf => createMarkSchemeMapping(entriesByReference.get(key(leaf.questionNumber)) || [], leaf);
  const questionResponseAreas = originalLeaves.flatMap(leaf => leaf.responseAreas.map(area => ({
    ...area, id: `${leaf.id}::${area.id}`, questionId: leaf.id, includeInQuestionText: false,
  })));
  const renderingOptions = {
    question: binding, children: leaves, responseAreas: questionResponseAreas, paper, markSchemePaper,
    syllabusId: paper.syllabusId, nextQuestion,
    markSchemeByLeafId: new Map(leaves.map(leaf => [leaf.id, mapping(leaf)])),
  };
  const contract = buildQuestionRenderingContract(renderingOptions);
  if (standalone) {
    const direct = mapping(originalLeaves[0]);
    contract.markScheme = { ...direct, status: direct.entries.length ? "COMPLETE" : "NO_MAPPING_PRESENT" };
    contract.responseAreas = questionResponseAreas;
  }
  const byId = new Map(originalLeaves.map(leaf => [leaf.id, leaf]));
  const children = contract.children.map(child => {
    const leaf = byId.get(child.id);
    return {
      ...child,
      questionText: child.text,
      contextText: leaf.contextText,
      contextDependency: leaf.contextDependency || null,
      questionSourceTrace: leaf.questionLayoutBlocks.flatMap(block => block.sourceTrace || []),
    };
  });
  const entry = {
    ...contract, children, sourceLabel: SOURCE_LABEL, paper, sourceFormalSemanticIrHash: ir.formalSemanticIrHash,
    questionSourceTrace: sourceTrace, structures: structuredNodes(ir),
    preReleaseContext: question.preReleaseContext || null,
    ...(standalone ? { contextDependency: originalLeaves[0].contextDependency || null } : {}),
  };
  const renderingValidation = validateQuestionRenderingContract(entry);
  const quality = evaluateRenderingQuality(entry, { nextQuestion });
  const renderingGate = evaluateRenderingContractGate(entry);
  return {
    entry,
    check: { questionId: question.id, paperId: paper.id, component: bucket({ subjectCode: paper.syllabus, paperNumber: paper.paperNumber }),
      contractStatus: renderingValidation.status, qualityStatus: quality.status, gateStatus: renderingGate.status,
      issues: [...renderingValidation.issues, ...quality.issues], blockedReasons: renderingGate.blockedReasons,
      leafCount: originalLeaves.length, responseAreaCount: questionResponseAreas.length,
      markSchemeEntryCount: entry.markScheme.entries.length, parentStatus: entry.parent.status, markSchemeStatus: entry.markScheme.status,
      canonicalPublishable: entry.canonicalPublishable && renderingValidation.status === "PASS" && renderingGate.status === "PASS",
    },
    questions: [{ ...binding, leafQuestions: undefined }, ...leaves].map(q => ({ ...q, formalSemanticIrHash: ir.formalSemanticIrHash })),
    responseAreas: questionResponseAreas,
  };
}

async function buildPaperCandidate(root, { paper, scheme, record }) {
  const qp = await verifiedPdf(root, paper);
  const ms = await verifiedPdf(root, scheme);
  const questions = sliceQuestionPaper(qp.geometry, { paperId: record.paperId });
  if (questions.length !== record.questions.length || questions.some((question, index) => question.id !== record.questions[index].questionId)) {
    throw new Error(`Candidate question set changed on ${record.paperId}.`);
  }
  const questionPaper = paperRecord(paper, questions[0].paperId);
  const markSchemePaper = paperRecord(scheme, questionPaper.id.replace(/-QP$/, "-MS"));
  const markSchemeEntries = extractMarkSchemeEntries(ms.geometry.pages).map((entry, index) => ({
    ...entry, paperId: markSchemePaper.id, id: `${markSchemePaper.id}-ENTRY-${index + 1}`,
    sourcePages: [...new Set([entry.sourceTrace?.page, ...(entry.answerSourceTrace || []).map(trace => trace.page)].filter(Number.isInteger))].sort((a, b) => a - b),
  }));
  const byReference = new Map();
  for (const entry of markSchemeEntries) {
    const reference = key(entry.questionId);
    if (byReference.has(reference)) throw new Error(`Ambiguous mark-scheme reference in ${markSchemePaper.id}: ${reference}`);
    byReference.set(reference, [entry]);
  }
  const nativeById = new Map();
  for (const page of qp.geometry.pages) {
    for (const item of page.items || []) {
      const id = spanId(item);
      nativeById.set(id, nativeById.has(id) ? null : item);
    }
  }
  const results = questions.map((question, index) => {
    const ir = buildFormalSemanticIR({
      question, geometry: qp.geometry, linearizeSourceLayout,
      sourcePdfSha256: record.sourcePdfSha256, privateMarkSourceFile: qp.file,
    });
    const expected = record.questions[index];
    if (ir.formalSemanticIrHash !== expected.formalSemanticIrHash
      || question.pageStart !== expected.pageStart || question.pageEnd !== expected.pageEnd) {
      throw new Error(`Candidate Formal IR or page boundary drift: ${question.id}`);
    }
    return buildEntry(question, questions[index + 1], questionPaper, markSchemePaper, byReference, nativeById, ir);
  });
  return { papers: [questionPaper, markSchemePaper], markSchemeEntries, pairing: { questionPaperId: questionPaper.id, markSchemeId: markSchemePaper.id },
    results };
}

async function main() {
  const { values } = parseArgs({ options: { validation: { type: "string" }, diagnostic: { type: "string" } } });
  if (!values.validation) throw new Error("Usage: node scripts/build-candidate-v2.js --validation <validated-216-report.json> [--diagnostic <new data/phase1-*.json filename>]");
  const reportBytes = await fs.readFile(path.resolve(values.validation));
  const report = JSON.parse(reportBytes);
  requireAllPassingReport(report);
  let diagnosticPath;
  if (values.diagnostic) {
    diagnosticPath = path.resolve(values.diagnostic);
    if (path.dirname(diagnosticPath) !== path.join(ROOT, "data") || !/^phase1-[a-z0-9-]+\.json$/.test(path.basename(diagnosticPath))) {
      throw new Error("Candidate diagnostics must be a new phase1 JSON file directly under data.");
    }
  }
  const canonicalBefore = await Promise.all(PROTECTED_INDEXES.map(file => sha256File(path.join(ROOT, file))));
  const population = await verifiedInventory(report, PDF_ROOT);
  const candidate = [];
  for (const paper of population) candidate.push(await buildPaperCandidate(PDF_ROOT, paper));
  const canonicalAfter = await Promise.all(PROTECTED_INDEXES.map(file => sha256File(path.join(ROOT, file))));
  if (canonicalAfter.some((hash, index) => hash !== canonicalBefore[index])) throw new Error("Canonical index changed during preview construction.");
  const rows = candidate.flatMap(paper => paper.results);
  const entries = rows.map(result => result.entry);
  const checks = rows.map(result => result.check);
  const failures = checks.filter(check => check.contractStatus !== "PASS" || check.gateStatus !== "PASS" || !check.canonicalPublishable);
  const bySyllabusAndPaper = Object.fromEntries(Object.keys(PAPER_COUNTS).map(component => {
    const questions = checks.filter(row => row.component === component);
    return [component, {
      questionPaperCount: new Set(questions.map(row => row.paperId)).size,
      questionCount: questions.length,
      renderingGatePass: questions.filter(row => row.canonicalPublishable).length,
      renderingGateBlocked: questions.filter(row => !row.canonicalPublishable).length,
    }];
  }));
  const matchedSchemeEntryIds = new Set(entries.flatMap(entry => entry.markScheme.entries.map(item => item.id)));
  const markSchemeEntries = candidate.flatMap(paper => paper.markSchemeEntries);
  const stats = {
    questionPaperCount: candidate.length, questionCount: entries.length,
    contractPassed: checks.filter(row => row.contractStatus === "PASS").length,
    qualityPass: checks.filter(row => row.qualityStatus === "PASS").length,
    qualityWarning: checks.filter(row => row.qualityStatus === "WARNING").length,
    qualityBlocked: checks.filter(row => row.qualityStatus === "BLOCKED").length,
    canonicalPublishable: checks.filter(row => row.canonicalPublishable).length,
    blockedQuestionCount: failures.length,
    bySyllabusAndPaper,
    markSchemeQuestionStatusCounts: checks.reduce((counts, row) => {
      counts[row.markSchemeStatus] = (counts[row.markSchemeStatus] || 0) + 1;
      return counts;
    }, {}),
    markSchemeExtractedEntryCount: markSchemeEntries.length,
    markSchemeMatchedEntryCount: matchedSchemeEntryIds.size,
    markSchemeUnmatchedEntryCount: markSchemeEntries.length - matchedSchemeEntryIds.size,
  };
  const source = { sourceLabel: SOURCE_LABEL, validationReportSha256: digest(reportBytes) };
  const integrity = {
    ...source, status: failures.length ? "BLOCKED" : "PASS", stats,
    protectedIndexSha256: Object.fromEntries(PROTECTED_INDEXES.map((file, i) => [file, canonicalAfter[i]])),
    failures, checks,
  };
  if (failures.length) {
    if (diagnosticPath) await fs.writeFile(diagnosticPath, json(integrity), { flag: "wx" });
    process.stdout.write(json({ status: integrity.status, stats, diagnosticPath }));
    process.exitCode = 1;
    return;
  }
  const index = {
    ...source, schemaVersion: "2.0", contractName: CONTRACT_NAME, contractVersion: CONTRACT_VERSION,
    dataSource: SOURCE_LABEL, questions: entries.length, entries,
  };
  const store = {
    ...source, schemaVersion: "2.0", papers: candidate.flatMap(paper => paper.papers),
    questions: rows.flatMap(row => row.questions), responseAreas: rows.flatMap(row => row.responseAreas),
    markSchemeEntries, pairings: candidate.map(paper => paper.pairing),
  };
  const questionPayloadSha256 = renderingContractSemanticHash(entries);
  await fs.mkdir(path.dirname(PREVIEW_PATH), { recursive: true });
  await fs.mkdir(PREVIEW_PATH);
  try {
    const storeSha256 = await writePreviewJson(path.join(PREVIEW_PATH, "candidate-question-store.json"), store);
    const indexSha256 = await writePreviewJson(path.join(PREVIEW_PATH, "candidate-question-index.json"), index);
    integrity.hashes = { storeSha256, indexSha256, questionPayloadSha256 };
    await fs.writeFile(path.join(PREVIEW_PATH, "candidate-rendering-integrity.json"), json(integrity), { flag: "wx" });
  } catch (error) {
    await fs.rm(PREVIEW_PATH, { recursive: true, force: true });
    throw error;
  }
  process.stdout.write(json({ status: integrity.status, stats, output: PREVIEW_PATH }));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { requireAllPassingReport, buildPaperCandidate };

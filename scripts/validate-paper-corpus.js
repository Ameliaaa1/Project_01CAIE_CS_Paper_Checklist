#!/usr/bin/env node
"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { scanPaperDirectory } = require("../src/ingestion/scanner");
const { sha256File } = require("../src/ingestion/hash");
const { extractPdfGeometry } = require("../src/ingestion/pdfGeometry");
const { sliceQuestionPaper } = require("../src/ingestion/questionSlicer");
const { linearizeSourceLayout } = require("../src/ingestion/sourceLayoutSemanticLinearization");
const {
  buildFormalSemanticIR, validateSourceOwnership, validateSourceBoundSemanticEvidence
} = require("../src/ingestion/formalSemanticIr");

const repo = path.resolve(__dirname, "..");
const subjectFolders = new Map([
  ["0478", "caie-igcse-0478"],
  ["9618", "caie-as-a-level-9618"]
]);

async function inventory(root) {
  const { papers, issues } = await scanPaperDirectory(root);
  const groups = new Map();
  for (const paper of papers) {
    if (!subjectFolders.has(paper.subjectCode)) continue;
    const copies = groups.get(paper.normalizedName) || [];
    copies.push(paper);
    groups.set(paper.normalizedName, copies);
  }

  const documents = [];
  const conflicts = [];
  const duplicateCopies = [];
  const outsideCanonicalFolders = [];
  for (const [identity, copies] of groups) {
    const refs = copies.map(({ sourcePath, fileHash }) => ({ sourcePath, fileHash }));
    if (new Set(copies.map(paper => paper.fileHash)).size > 1) {
      conflicts.push({ identity, copies: refs });
      continue;
    }
    const folder = subjectFolders.get(copies[0].subjectCode);
    const preferred = copies.find(paper => paper.sourcePath.split(path.sep)[0] === folder);
    if (!preferred) {
      outsideCanonicalFolders.push({ identity, copies: refs });
      continue;
    }
    documents.push(preferred);
    if (copies.length > 1) duplicateCopies.push({ identity, selected: preferred.sourcePath, copies: refs });
  }

  const auxiliary = [];
  const unresolvedFilenames = [];
  for (const issue of issues) {
    const name = path.basename(issue.sourcePath);
    if (/^9618_[msw]\d{2}_in_\d{2}\.pdf$/i.test(name)
        && issue.sourcePath.split(path.sep)[0] === subjectFolders.get("9618")) {
      auxiliary.push({ sourcePath: issue.sourcePath, role: "IN", fileHash: await sha256File(path.join(root, issue.sourcePath)) });
    } else if (/^(?:0478|9618)(?:\D|$)/.test(name)
        || [...subjectFolders.values()].includes(issue.sourcePath.split(path.sep)[0])) {
      unresolvedFilenames.push(issue);
    }
  }

  return { documents, conflicts, duplicateCopies, outsideCanonicalFolders, auxiliary, unresolvedFilenames };
}

async function validatePaper(root, paper) {
  const sourceFile = path.join(root, paper.sourcePath);
  const record = { sourcePath: paper.sourcePath, sourcePdfSha256: paper.fileHash, paperId: paper.normalizedName.slice(0, -4), questions: [] };
  let stage = "sourceIdentity";
  try {
    if (await sha256File(sourceFile) !== paper.fileHash) throw new Error("Source PDF SHA changed since inventory");
    stage = "extractPdfGeometry";
    const geometry = await extractPdfGeometry(sourceFile);
    record.pageCount = geometry.pageCount;
    stage = "sliceQuestionPaper";
    const questions = sliceQuestionPaper(geometry, { paperId: record.paperId });
    if (!questions.length) {
      record.failure = { stage, code: "NO_QUESTIONS_SLICED" };
    }
    for (const question of questions) {
      const result = { questionId: question.id, pageStart: question.pageStart, pageEnd: question.pageEnd, findings: [] };
      for (const node of [question, ...question.leafQuestions]) {
        for (const issue of node.issues || []) {
          if (issue.severity === "P0") result.findings.push({ layer: "slicer", ownerId: node.id, code: issue.code });
        }
        if (node.reviewStatus === "BLOCKED" && !node.issues?.some(issue => issue.severity === "P0")) {
          result.findings.push({ layer: "slicer", ownerId: node.id, code: "SLICER_BLOCKED_BY_CONFIDENCE" });
        }
      }
      stage = "buildFormalSemanticIR";
      try {
        const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout, sourcePdfSha256: paper.fileHash, privateMarkSourceFile: sourceFile });
        result.formalSemanticIrHash = ir.formalSemanticIrHash;
        for (const validate of [validateSourceOwnership, validateSourceBoundSemanticEvidence]) {
          stage = validate.name;
          const report = validate(ir);
          if (report.status === "PASS") continue;
          const failures = report.failures || [];
          if (validate === validateSourceOwnership) {
            const counters = {
              unownedElementCount: "UNOWNED_SOURCE_ELEMENT",
              multiplyOwnedConflictCount: "MULTIPLY_OWNED_SOURCE_ELEMENT",
              placeholderSourceIdentityCount: "PLACEHOLDER_SOURCE_IDENTITY",
              sourceIdentityFormatMismatchCount: "SOURCE_IDENTITY_FORMAT_MISMATCH",
              sourceMeaningfulElementDiscoveryMismatchCount: "SOURCE_DISCOVERY_COUNT_MISMATCH"
            };
            for (const [field, reason] of Object.entries(counters)) {
              if (report[field] > 0) result.findings.push({ layer: validate.name, code: reason, count: report[field] });
            }
          }
          if (!result.findings.some(finding => finding.layer === validate.name) && !failures.length) {
            result.findings.push({ layer: validate.name, code: report.status });
          }
          for (const failure of failures) {
            result.findings.push({ layer: validate.name, code: failure.reason || report.status,
              ...(failure.nodeId ? { nodeId: failure.nodeId } : {}) });
          }
        }
      } catch (error) {
        result.findings.push({ layer: stage, code: error.code || error.message || "UNEXPECTED_ERROR" });
      }
      record.questions.push(result);
    }
    stage = "sourceIdentity";
    if (await sha256File(sourceFile) !== paper.fileHash) throw new Error("Source PDF SHA changed during validation");
  } catch (error) {
    record.failure = { stage, code: error.code || error.message || "UNEXPECTED_ERROR" };
  }
  record.status = record.failure || record.questions.some(question => question.findings.length) ? "BLOCKED" : "PASS";
  return record;
}

function summarize(records) {
  const byError = {};
  const bySyllabusAndPaper = {};
  let passed = 0;
  for (const record of records) {
    const codes = new Set(record.questions.flatMap(question => question.findings.map(finding => finding.code)));
    if (record.failure) codes.add(record.failure.code);
    for (const code of codes) byError[code] = (byError[code] || 0) + 1;
    const [syllabus, , , component] = record.paperId.split("_");
    const key = `${syllabus}-paper-${component[0]}`;
    const bucket = bySyllabusAndPaper[key] ||= { total: 0, passed: 0, blocked: 0 };
    bucket.total++;
    if (record.status === "PASS") {
      bucket.passed++;
      passed++;
    } else {
      bucket.blocked++;
    }
  }
  return { total: records.length, passed, blocked: records.length - passed,
    questionCount: records.reduce((count, row) => count + row.questions.length, 0),
    blockedPapersByError: byError, bySyllabusAndPaper };
}

function compareRuns(baseline, current) {
  if (baseline.schemaVersion !== current.schemaVersion || baseline.validationMode !== current.validationMode
      || baseline.coverage !== current.coverage || baseline.inventoryBlocked || current.inventoryBlocked) {
    throw new Error("Comparison requires the same validation mode, scope and schema");
  }
  const stored = new Map(baseline.records.map(record => [record.paperId, record]));
  if (stored.size !== baseline.records.length || stored.size !== current.records.length) {
    throw new Error("The baseline and current QP populations differ");
  }
  const newlyPassedPapers = [];
  const newlyBlockedPapers = [];
  const questionChanges = [];
  for (const row of current.records) {
    const previous = stored.get(row.paperId);
    if (!previous || previous.sourcePdfSha256 !== row.sourcePdfSha256) {
      throw new Error(`The baseline PDF identity does not match ${row.paperId}`);
    }
    stored.delete(row.paperId);
    if (previous.status !== row.status) {
      (row.status === "PASS" ? newlyPassedPapers : newlyBlockedPapers).push(row.paperId);
    }
    const keys = question => new Set(question.findings.map(finding => `${finding.layer}:${finding.code}`));
    const oldQuestions = new Map(previous.questions.map(question => [question.questionId, keys(question)]));
    for (const q of row.questions) {
      const before = oldQuestions.get(q.questionId);
      if (!before) {
        questionChanges.push({ questionId: q.questionId, status: "ADDED_QUESTION" });
        continue;
      }
      oldQuestions.delete(q.questionId);
      const after = keys(q);
      const cleared = [...before].filter(key => !after.has(key)).sort();
      const introduced = [...after].filter(key => !before.has(key)).sort();
      if (cleared.length || introduced.length) questionChanges.push({ questionId: q.questionId, cleared, introduced });
    }
    for (const questionId of oldQuestions.keys()) questionChanges.push({ questionId, status: "REMOVED_QUESTION" });
  }
  return { newlyPassedPapers, newlyBlockedPapers, questionChanges };
}

async function main() {
  const { values } = parseArgs({ options: {
    dir: { type: "string" },
    output: { type: "string" },
    compare: { type: "string" },
    "inventory-only": { type: "boolean" },
    "paper-id": { type: "string", multiple: true }
  } });
  const root = path.resolve(values.dir || path.join(repo, "public", "textbook_syllabus", "pastpaper"));
  const manifest = await inventory(root);
  const inventoryBlocked = [manifest.conflicts, manifest.outsideCanonicalFolders, manifest.unresolvedFilenames].some(items => items.length);
  const requested = values["paper-id"] || [];
  const papers = manifest.documents.filter(paper => paper.role === "QP" && (!requested.length || requested.includes(paper.paperGroupId)));
  if (!inventoryBlocked && (!papers.length || requested.some(id => !papers.some(paper => paper.paperGroupId === id)))) {
    throw new Error("The selection does not resolve to the requested question papers");
  }
  const records = [];
  if (!values["inventory-only"] && !inventoryBlocked) {
    for (const paper of papers) records.push(await validatePaper(root, paper));
  }
  const report = { schemaVersion: 1, corpusRoot: root,
    validationMode: "REAL_GEOMETRY_SLICER_FORMAL_IR_AND_SOURCE_VALIDATORS",
    coverage: values["inventory-only"] ? "INVENTORY_ONLY" : requested.length ? "SELECTED_QP" : "ALL_CANONICAL_QP",
    inventoryBlocked, manifest, selectedQuestionPaperCount: papers.length, summary: summarize(records), records };
  if (values.compare) {
    const baseline = JSON.parse(await fs.readFile(values.compare, "utf8"));
    report.comparison = compareRuns(baseline, report);
  }
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (values.output) {
    await fs.writeFile(values.output, serialized, { flag: "wx" });
    process.stdout.write(`${JSON.stringify({ inventoryBlocked, ...report.summary })}\n`);
  } else {
    process.stdout.write(serialized);
  }
  if (inventoryBlocked || report.summary.blocked) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { inventory, summarize, compareRuns };

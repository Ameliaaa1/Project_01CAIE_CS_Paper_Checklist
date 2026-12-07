#!/usr/bin/env node
"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { isDeepStrictEqual, parseArgs } = require("node:util");
const { requireAllPassingReport, verifiedInventory, buildPaperCandidate } = require("./build-candidate-v2");
const { loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const { FORMAT, digest, jsonDigest, presentationBinding, loadPhaseBCandidate } = require("../src/retrieval/phaseBCandidate");

const root = path.resolve(__dirname, "..");
const pdfRoot = path.join(root, "public/textbook_syllabus/pastpaper");

function assertFrozenEntry(entry, record) {
  const [frozen, ...leaves] = record.content.subQuestionStructure;
  const reference = record.sourceReferences.questionPaper;
  if (entry.questionId !== record.identity.questionId || entry.paper.id !== reference.paperId ||
      entry.paper.fileHash !== reference.fileHash || entry.paper.storageKey !== reference.storageKey ||
      entry.sourceFormalSemanticIrHash !== frozen.formalIrSha256 ||
      !isDeepStrictEqual(entry.children.map(({ id, marks }) => [id, marks]),
        leaves.map(leaf => [leaf.questionId, leaf.marks])) ||
      !isDeepStrictEqual(JSON.parse(JSON.stringify(entry.renderedFlow)), frozen.renderedFlow)) {
    throw new Error("Fresh presentation baseline differs from frozen source: " + entry.questionId);
  }
}

function responseSequence(flow) {
  const result = [];
  function visit(item) {
    if (item?.areaId) result.push(["area", item.areaId]);
    for (const slot of item?.slotIds || []) result.push(["slot", slot]);
    for (const child of item?.parts || []) visit(child);
    for (const line of item?.lines || []) visit(line);
    for (const entry of item?.items || []) visit(entry);
  }
  for (const block of [...flow.preRelease, ...flow.question]) visit(block);
  return result;
}

async function writePackage(output, manifest, files) {
  await fs.mkdir(output);
  for (const [name, bytes] of Object.entries(files)) {
    await fs.writeFile(path.join(output, name), bytes, { flag: "wx" });
    manifest.files[name] = { bytes: bytes.length, sha256: digest(bytes) };
  }
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  await fs.writeFile(path.join(output, "manifest.json"), bytes, { flag: "wx" });
  return digest(bytes);
}

async function derivePresentation(validation, frozen) {
  const { deriveCandidatePresentationCodeFlow } = require("../src/ingestion/candidateRenderingFlow");
  const reportBytes = await fs.readFile(validation);
  const report = JSON.parse(reportBytes);
  requireAllPassingReport(report);
  const papers = await verifiedInventory(report, pdfRoot);
  const changes = [];
  const rows = [];
  const seen = new Set();
  const paperCoverage = [];
  for (const paper of papers) {
    const candidate = await buildPaperCandidate(pdfRoot, paper, {
      derivePresentation: (entry, geometry) => {
        const matched = frozen.getQuestion(entry.questionId);
        if (!matched) throw new Error("Missing frozen presentation: " + entry.questionId);
        assertFrozenEntry(entry, matched.record);
        const baseline = matched.record.content.subQuestionStructure[0].renderedFlow;
        return deriveCandidatePresentationCodeFlow(baseline, geometry, entry.questionId);
      },
    });
    for (const { entry, check, presentation } of candidate.results) {
      const id = entry.questionId;
      const frozenQuestion = frozen.getQuestion(id);
      if (!frozenQuestion || seen.has(id) || check.contractStatus !== "PASS" ||
          check.qualityStatus !== "PASS" || check.gateStatus !== "PASS" || !check.canonicalPublishable) {
        throw new Error("Presentation candidate failed existing gates: " + id);
      }
      seen.add(id);
      if (!presentation?.changes?.length) continue;
      const { renderedFlow } = presentation;
      if (!isDeepStrictEqual(responseSequence(entry.renderedFlow), responseSequence(renderedFlow))) {
        throw new Error("Presentation changed ordered source-bound response identities: " + id);
      }
      if (isDeepStrictEqual(entry.renderedFlow, renderedFlow)) throw new Error("Empty presentation change: " + id);
      const binding = presentationBinding(frozenQuestion.record);
      rows.push({ binding, renderedFlow });
      changes.push({
        questionId: id, baseFlowSha256: binding.frozenFlowSha256, derivedFlowSha256: jsonDigest(renderedFlow),
        changes: presentation.changes, preservedResponseCount: responseSequence(renderedFlow).length,
      });
    }
    paperCoverage.push({ paperId: paper.record.paperId, fileHash: paper.record.sourcePdfSha256,
      questions: candidate.results.length, status: "PASS" });
    if (paperCoverage.length % 36 === 0) process.stderr.write("Compared " + paperCoverage.length + "/" + papers.length + " paper candidates\n");
  }
  if (seen.size !== frozen.manifest.summary.questions || !rows.length) {
    throw new Error("Unexpected candidate question count");
  }
  const audit = {
    status: "PASS", paperCount: papers.length, questionCount: seen.size, changedQuestionCount: rows.length,
    unchangedQuestionCount: seen.size - rows.length, frozenAssessments: frozen.manifest.summary,
    paperCoverage, changes,
  };
  const manifest = {
    format: FORMAT, frozenSource: frozen.manifest.source, questionCount: seen.size,
    presentationCount: rows.length, corpusReportSha256: digest(reportBytes),
    renderingSourceSha256: digest(await fs.readFile(require.resolve("../src/ingestion/candidateRenderingFlow"))),
    files: {},
  };
  const files = {
    "presentation.json": Buffer.from(JSON.stringify({ rows }) + "\n"),
    "presentation-audit.json": Buffer.from(JSON.stringify(audit, null, 2) + "\n"),
  };
  return { manifest, files };
}

async function readStagedPresentation(directory, sha256, frozen) {
  const bytes = await fs.readFile(path.join(directory, "manifest.json"));
  const manifest = JSON.parse(bytes);
  if (digest(bytes) !== sha256 || manifest.format !== FORMAT || manifest.files["question-sections.json"] ||
      !isDeepStrictEqual(manifest.frozenSource, frozen.manifest.source)) {
    throw new Error("Staged presentation does not bind the frozen index");
  }
  const files = {};
  for (const name of ["presentation.json", "presentation-audit.json"]) {
    const data = await fs.readFile(path.join(directory, name));
    if (digest(data) !== manifest.files[name]?.sha256 || data.length !== manifest.files[name]?.bytes) {
      throw new Error("Staged presentation file changed: " + name);
    }
    files[name] = data;
  }
  return { manifest: { ...manifest, files: {} }, files };
}

async function main() {
  const { values } = parseArgs({ options: {
    validation: { type: "string" }, sections: { type: "string" }, output: { type: "string" },
    presentation: { type: "string" }, "presentation-sha256": { type: "string" },
  } });
  if (!values.output || Boolean(values.validation) === Boolean(values.presentation) ||
      (values.presentation && (!values["presentation-sha256"] || !values.sections))) {
    throw new Error("Pass --output with --validation, or with --presentation, --presentation-sha256 and --sections");
  }
  const output = path.resolve(values.output);
  const parent = await fs.realpath(path.dirname(output));
  if (parent !== path.dirname(output) || output === root ||
      output.startsWith(path.join(root, "generated") + path.sep) || output.startsWith(path.join(root, "public") + path.sep)) {
    throw new Error("Build the local candidate in a new direct path outside generated and public");
  }
  const frozen = await loadProductionRagIndex();
  const { manifest, files } = values.presentation
    ? await readStagedPresentation(values.presentation, values["presentation-sha256"], frozen)
    : await derivePresentation(values.validation, frozen);
  if (values.sections) files["question-sections.json"] = await fs.readFile(values.sections);
  const manifestSha256 = await writePackage(output, manifest, files);
  if (values.sections) await loadPhaseBCandidate({ directory: output, manifestSha256, index: frozen });
  console.log(JSON.stringify({
    output, manifestSha256, questionCount: manifest.questionCount,
    changedQuestionCount: manifest.presentationCount, frozenAssessments: frozen.manifest.summary,
    sectionLayerBound: Boolean(values.sections),
  }, null, 2));
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

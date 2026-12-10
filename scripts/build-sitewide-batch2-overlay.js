"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const { loadPhaseBRelease } = require("../src/retrieval/phaseBCandidate");
const { loadSpecialQuestionOverlay, digest: hash } = require("../src/retrieval/specialQuestionOverlay");
const { BATCH2_FILE, BATCH2_PRIOR_SHA256, applyBatch2Patches } = require("../src/retrieval/sitewideBatch2Overlay");
const { digest } = require("../src/retrieval/sitewideBatch1Overlay");
const { compileBatch2ChoicePatches } = require("../src/ingestion/sitewideBatch2Choices");
const { compileBatch2ArithmeticPatches } = require("../src/ingestion/sitewideBatch2Arithmetic");
const { compileBatch2SchemePatches } = require("../src/ingestion/sitewideBatch2Scheme");

const root = path.resolve(__dirname, "..");
const archive = path.join(root, "public", "textbook_syllabus", "pastpaper") + path.sep;
const encode = data => Buffer.from(JSON.stringify(data, null, 2) + "\n");

async function build(from, to) {
  if (!from || !to) throw new Error("Use --from with the approved Batch 1 overlay and --output with a fresh path");
  const input = path.resolve(from), output = path.resolve(to);
  const index = await loadProductionRagIndex();
  const phaseB = await loadPhaseBRelease({ index });
  const renderedFlowFor = record => phaseB.renderedFlowFor(record);
  const base = await loadSpecialQuestionOverlay({
    directory: input, manifestSha256: BATCH2_PRIOR_SHA256, index, renderedFlowFor,
  });
  const pdfs = new Map();
  const verifyPdf = async source => {
    const file = path.resolve(root, "public", "." + decodeURIComponent(source.url));
    if (!file.startsWith(archive) || await fs.realpath(file) !== file) throw new Error("Unexpected original PDF path");
    if (!pdfs.has(file)) pdfs.set(file, hash(await fs.readFile(file)));
    if (pdfs.get(file) !== source.fileHash) throw new Error("Original PDF bytes changed");
  };
  const rows = [];
  for (const questionId of index.listQuestions().map(row => row.questionId).sort()) {
    const { record } = index.getQuestion(questionId);
    const prior = base.presentationFor(questionId) || {
      renderedFlow: renderedFlowFor(record),
      structures: record.content.subQuestionStructure[0].semanticNodes,
      changedStructures: [],
    };
    const choices = await compileBatch2ChoicePatches(record, prior);
    const arithmetic = await compileBatch2ArithmeticPatches(record, prior);
    const { markScheme } = await compileBatch2SchemePatches(record);
    const patches = [...choices.patches, ...arithmetic.patches].sort((a, b) => a.at - b.at);
    if (!patches.length && !markScheme.length) continue;
    await verifyPdf(record.sourceReferences.questionPaper);
    if (markScheme.length) await verifyPdf(record.sourceReferences.markScheme);
    const row = {
      questionId, pdfSha256: record.sourceReferences.questionPaper.fileHash,
      baseFlowSha256: digest(prior.renderedFlow),
      patches: patches.map(patch => ({ ...patch, removeBindings: patch.remove.map(index => ({
        index, sha256: digest(prior.renderedFlow.question[index]),
      })) })),
      markScheme,
    };
    applyBatch2Patches(record, prior, row);
    rows.push(row);
  }

  const stage = await fs.mkdtemp(path.join(path.dirname(output), ".sitewide-batch2-"));
  try {
    await fs.chmod(stage, 0o755);
    await fs.mkdir(path.join(stage, "crops"));
    const files = { ...base.manifest.files };
    for (const [name, binding] of Object.entries(files)) {
      const bytes = await fs.readFile(path.join(input, name));
      if (bytes.length !== binding.bytes || hash(bytes) !== binding.sha256) throw new Error("Batch 1 payload changed");
      await fs.writeFile(path.join(stage, name), bytes, { flag: "wx" });
    }
    const bytes = encode(rows);
    await fs.writeFile(path.join(stage, BATCH2_FILE), bytes, { flag: "wx" });
    files[BATCH2_FILE] = { bytes: bytes.length, sha256: hash(bytes) };
    const manifest = {
      ...base.manifest, files: Object.fromEntries(Object.keys(files).sort().map(name => [name, files[name]])),
      batch2BaseSha256: BATCH2_PRIOR_SHA256, batch2QuestionCount: rows.length,
      batch2PatchCount: rows.reduce((total, row) => total + row.patches.length + row.markScheme.length, 0),
    };
    const manifestBytes = encode(manifest);
    await fs.writeFile(path.join(stage, "manifest.json"), manifestBytes, { flag: "wx" });
    const sha256 = hash(manifestBytes);
    await loadSpecialQuestionOverlay({ directory: stage, manifestSha256: sha256, index, renderedFlowFor });
    await fs.mkdir(output);
    try {
      for (const name of ["crops", ...Object.keys(files).filter(name => !name.startsWith("crops/")), "manifest.json"]) {
        await fs.rename(path.join(stage, name), path.join(output, name));
      }
    } catch (error) {
      await fs.rm(output, { recursive: true, force: true });
      throw error;
    }
    return { status: "PASS", sha256, baseSha256: BATCH2_PRIOR_SHA256, questionCount: rows.length,
      patchCount: manifest.batch2PatchCount, verifiedPdfs: pdfs.size, priorFilesPreserved: Object.keys(base.manifest.files).length };
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const { values } = parseArgs({ options: { from: { type: "string" }, output: { type: "string" } } });
  build(values.from, values.output).then(result => process.stdout.write(JSON.stringify(result, null, 2) + "\n"))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { build };

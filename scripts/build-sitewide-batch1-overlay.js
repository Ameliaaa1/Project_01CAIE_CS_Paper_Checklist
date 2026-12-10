"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const { loadPhaseBRelease } = require("../src/retrieval/phaseBCandidate");
const { loadSpecialQuestionOverlay, digest: hash } = require("../src/retrieval/specialQuestionOverlay");
const { BATCH1_FILE, BATCH1_PRIOR_SHA256, applySitewideBatch1Patches, digest } = require("../src/retrieval/sitewideBatch1Overlay");
const { compileBatch1TablePatches } = require("../src/ingestion/sitewideBatch1Tables");
const { compileBatch1FormulaCodePatches } = require("../src/ingestion/sitewideBatch1FormulaCode");
const { compileBatch1FigurePatches } = require("../src/ingestion/sitewideBatch1Figures");
const { compileInteractionPatches } = require("../src/ingestion/sitewideBatch1Interactions");

const root = path.resolve(__dirname, "..");
const exec = promisify(execFile);
const encode = data => Buffer.from(JSON.stringify(data, null, 2) + "\n");

async function build(from, out) {
  if (!from || !out) throw new Error("Use --from with the approved prior overlay and --output with a fresh path");
  const input = path.resolve(from), output = path.resolve(out);
  const exists = await fs.lstat(output).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (exists) throw new Error("Batch 1 requires a fresh output path");
  const index = await loadProductionRagIndex();
  const phaseB = await loadPhaseBRelease({ index });
  const renderedFlowFor = record => phaseB.renderedFlowFor(record);
  const base = await loadSpecialQuestionOverlay({
    directory: input, manifestSha256: BATCH1_PRIOR_SHA256, index, renderedFlowFor,
  });
  const stage = await fs.mkdtemp(path.join(path.dirname(output), ".sitewide-batch1-"));
  const pdfs = new Map();
  async function verifyPdf(source) {
    const url = decodeURIComponent(source.url);
    const full = path.resolve(root, "public", "." + url);
    const corpus = path.join(root, "public", "textbook_syllabus", "pastpaper") + path.sep;
    if (!full.startsWith(corpus) || !/^[a-f0-9]{64}$/.test(source.fileHash) || await fs.realpath(full) !== full) {
      throw new Error("Invalid original PDF path or binding");
    }
    if (!pdfs.has(full)) pdfs.set(full, hash(await fs.readFile(full)));
    if (pdfs.get(full) !== source.fileHash) throw new Error("Original PDF bytes changed");
    return full;
  }
  try {
    await fs.chmod(stage, 0o755);
    await fs.mkdir(path.join(stage, "crops"));
    const manifest = { ...base.manifest, files: { ...base.manifest.files }, batch1BaseSha256: BATCH1_PRIOR_SHA256 };
    for (const [name, binding] of Object.entries(manifest.files)) {
      const bytes = await fs.readFile(path.join(input, name));
      if (bytes.length !== binding.bytes || hash(bytes) !== binding.sha256) throw new Error("Prior overlay file changed " + name);
      await fs.writeFile(path.join(stage, name), bytes, { flag: "wx" });
    }
    const writes = new Map();
    const put = async (name, bytes) => {
      const receipt = { bytes: bytes.length, sha256: hash(bytes) };
      if (!manifest.files[name]) {
        manifest.files[name] = receipt;
        writes.set(name, fs.writeFile(path.join(stage, name), bytes, { flag: "wx" }));
      } else if (manifest.files[name].sha256 !== receipt.sha256) throw new Error("Conflicting crop binding");
      await writes.get(name);
      return receipt.sha256;
    };
    const rows = [];
    const identities = index.listQuestions().map(row => row.questionId).sort();
    for (const questionId of identities) {
      const { record } = index.getQuestion(questionId);
      const prior = base.presentationFor(questionId) || {
        renderedFlow: renderedFlowFor(record),
        structures: record.content.subQuestionStructure[0].semanticNodes, changedStructures: [],
      };
      const qp = record.sourceReferences.questionPaper;
      const writeCrop = async ({ url, sourcePdfSha256, page, geometry }) => {
        if (url !== qp.url || sourcePdfSha256 !== qp.fileHash || !qp.pages.includes(page)) throw new Error("Crop source changed");
        const source = await verifyPdf(qp);
        const bbox = geometry.bbox;
        const { stdout } = await exec("python3", [path.join(root, "tools/pdf_inspector/render_special_question_crop.py"),
          source, qp.fileHash, String(page), JSON.stringify(bbox)], { encoding: "buffer", maxBuffer: 16 * 1024 * 1024 });
        const assetSha256 = hash(stdout);
        const visualAsset = "crops/" + assetSha256 + ".png";
        await put(visualAsset, stdout);
        return { visualAsset, assetSha256 };
      };
      const formulaCode = await compileBatch1FormulaCodePatches(record, prior, { writeCrop });
      const figures = await compileBatch1FigurePatches(record, prior, { writeCrop });
      const tables = await compileBatch1TablePatches({ record, flow: prior.renderedFlow, structures: prior.structures });
      const interactions = compileInteractionPatches(record, prior);
      const patches = [...formulaCode.patches, ...figures, ...tables, ...interactions].sort((a, b) => a.at - b.at);
      const markScheme = formulaCode.markScheme;
      if (!patches.length && !markScheme.length) continue;
      await verifyPdf(qp);
      if (markScheme.length) await verifyPdf(record.sourceReferences.markScheme);
      const row = { questionId, pdfSha256: qp.fileHash, baseFlowSha256: digest(prior.renderedFlow), patches: patches.map(patch => ({
        ...patch,
        removeBindings: patch.remove.map(index => ({ index, sha256: digest(prior.renderedFlow.question[index]) })),
      })), markScheme };
      applySitewideBatch1Patches(record, prior, row);
      rows.push(row);
    }
    if (!rows.length) throw new Error("Batch 1 produced no source-bound patches");
    await put(BATCH1_FILE, encode(rows));
    manifest.batch1QuestionCount = rows.length;
    manifest.batch1PatchCount = rows.reduce((total, row) => total + row.patches.length + row.markScheme.length, 0);
    manifest.files = Object.fromEntries(Object.keys(manifest.files).sort().map(name => [name, manifest.files[name]]));
    const manifestBytes = encode(manifest);
    await fs.writeFile(path.join(stage, "manifest.json"), manifestBytes, { flag: "wx" });
    const sha256 = hash(manifestBytes);
    await loadSpecialQuestionOverlay({ directory: stage, manifestSha256: sha256, index, renderedFlowFor });
    await fs.rename(stage, output);
    return { status: "PASS", sha256, questionCount: rows.length, patchCount: manifest.batch1PatchCount,
      verifiedPdfs: pdfs.size, priorFilesPreserved: Object.keys(base.manifest.files).length };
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

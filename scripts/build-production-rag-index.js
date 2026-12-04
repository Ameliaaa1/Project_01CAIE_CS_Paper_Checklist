"use strict";

const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { deflateRawSync } = require("node:zlib");
const { parseArgs } = require("node:util");
const { sha256File, readJsonLines, verifyFrozenR5 } = require("./phase2-corpus");
const { buildHybridRetriever } = require("../src/retrieval/hybridRetriever");
const { normalizeRetrievalText } = require("../src/retrieval/inputQuality");
const {
  ASSET_PATH, BASELINE_RELATIVE_PATH, INDEX_FORMAT, RECORD_CONTRACT, REQUIRED_INDEX_FILES,
  SHA256, catalogueRow, digest, loadEmbeddingProvider, loadProductionRagIndex, matchesProvider, normalizeEmbedding,
  readApprovedBaseline,
} = require("../src/retrieval/productionRagIndex");

const ROOT = path.resolve(__dirname, "..");
const REVIEW = "data/human-gate2-r6-review-results.json";
const DEFAULT_OUTPUT = "generated/production-rag-index";
const EXPECTED = Object.freeze({ questions: 1690, assessmentScopes: 5180, withdrawnAssessmentScopes: 1 });

function confinedPath(root, relative) {
  // Manifest paths are canonical UTF-8 repo-relative paths.
  if (typeof relative !== "string" || !relative || relative.includes("\\") ||
      path.isAbsolute(relative) || relative.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error(`Invalid manifest path: ${relative}`);
  }
  return path.join(root, relative);
}

async function verifyBoundFile(root, relative, expected) {
  const file = confinedPath(root, relative);
  if (!SHA256.test(expected) || await fs.realpath(file) !== file ||
      !(await fs.stat(file)).isFile() || await sha256File(file) !== expected) {
    throw new Error(`Frozen source bytes changed: ${relative}`);
  }
}

async function verifyEvidence(root, files) {
  if (!files || !Object.keys(files).length) throw new Error("Frozen evidence map missing");
  for (const [relative, expected] of Object.entries(files)) await verifyBoundFile(root, relative, expected);
}

async function directoryFiles(root, prefix = "") {
  const directory = prefix ? path.join(root, prefix) : root;
  const found = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...await directoryFiles(root, relative));
    else if (entry.isFile()) found.push(relative);
    else throw new Error(`Unexpected file type in frozen directory: ${relative}`);
  }
  return found;
}

async function verifyFrozenTree(root, files, treeSha256) {
  await verifyEvidence(root, files);
  const entries = Object.keys(files).sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  const found = await directoryFiles(root);
  if (entries.length !== found.length || found.some(file => !Object.hasOwn(files, file)) ||
    digest(entries.map(relative => `${files[relative]}  ${relative}\n`).join("")) !== treeSha256) {
    throw new Error(`Frozen tree inventory changed: ${root}`);
  }
}

async function verifyProductionRagInputs(root) {
  const baselinePath = path.join(root, BASELINE_RELATIVE_PATH);
  if (await fs.realpath(baselinePath) !== baselinePath) throw new Error("Phase 2 baseline path changed");
  const { baseline, baselineSha256 } = await readApprovedBaseline(baselinePath);
  const upstream = baseline.upstreamPhase1Baseline;
  await verifyBoundFile(root, upstream.path, upstream.sha256);
  const r5 = await verifyFrozenR5(root);
  if (r5.manifestSha256 !== upstream.sha256 || r5.indexSha256 !== upstream.candidateQuestionIndexSha256 ||
      r5.manifest.candidateFiles["candidate-question-store.json"] !== upstream.candidateQuestionStoreSha256) {
    throw new Error("Approved R6 does not bind the frozen Phase 1 R5 bytes");
  }
  const candidateDirectory = confinedPath(root, r5.manifest.candidateDirectory);
  const phase2Directory = confinedPath(root, baseline.phase2Directory);
  await verifyFrozenTree(candidateDirectory, r5.manifest.candidateFiles, r5.manifest.candidateTreeSha256);
  await verifyEvidence(root, r5.manifest.evidenceSha256);
  await verifyFrozenTree(phase2Directory, baseline.phase2Files, baseline.phase2TreeSha256);
  await verifyEvidence(root, baseline.evidenceSha256);
  if (Object.entries(r5.manifest.productionIndexSha256).some(([file, sha]) =>
    baseline.productionIndexSha256?.[file] !== sha)) throw new Error("R6 and R5 legacy production index bindings differ");
  await verifyEvidence(root, baseline.productionIndexSha256);
  const review = JSON.parse(await fs.readFile(path.join(root, REVIEW), "utf8"));
  if (!baseline.evidenceSha256[REVIEW] || review.humanGate2Approved !== true ||
      review.productionVectorIndexAuthorized !== true || review.humanReviewComplete !== true ||
      review.status !== "HUMAN_REVIEW_PASS" || review.summary?.pass !== 74 ||
      review.summary?.total !== 74 || review.approvalEvidence?.decision !== "APPROVED") {
    throw new Error("Production RAG indexing approval is missing from the signed R6 review");
  }
  const dataset = JSON.parse(await fs.readFile(path.join(phase2Directory, "retrieval-dataset-manifest.json"), "utf8"));
  if (dataset.status !== "OFFLINE_EVALUATION_READY" || dataset.recordContract !== RECORD_CONTRACT ||
      dataset.recordsSha256 !== baseline.phase2Files["retrieval-records.jsonl"] ||
      dataset.alignmentSha256 !== baseline.phase2Files["mark-scheme-alignment.jsonl"] ||
      dataset.alignmentAuditSha256 !== baseline.phase2Files["mark-scheme-audit.json"] ||
      dataset.canonicalSourceSha256 !== r5.indexSha256 || dataset.baselineManifestSha256 !== upstream.sha256 ||
      dataset.summary.questions !== EXPECTED.questions || dataset.summary.assessedScopes !== EXPECTED.assessmentScopes ||
      dataset.summary.incompleteMarkScheme !== 0 || dataset.alignmentAuditStatus !== "PASS") {
    throw new Error("R6 dataset manifest does not bind the approved alignment and record population");
  }
  return {
    baseline, baselinePath, baselineSha256, candidateDirectory, phase2Directory,
    candidateFiles: r5.manifest.candidateFiles,
    source: {
      phase2BaselineSha256: baselineSha256, phase2TreeSha256: baseline.phase2TreeSha256,
      phase1BaselineSha256: upstream.sha256, questionIndexSha256: r5.indexSha256,
      retrievalRecordsSha256: dataset.recordsSha256, alignmentSha256: dataset.alignmentSha256,
      r6ApprovalSha256: baseline.evidenceSha256[REVIEW],
    },
  };
}

function verifyRecord(record, alignment, input) {
  const identity = record.identity;
  const scopes = record.content?.subQuestionStructure;
  const ms = record.sourceReferences?.markScheme;
  const qp = record.sourceReferences?.questionPaper;
  if (record.contractVersion !== RECORD_CONTRACT || !["0478", "9618"].includes(identity?.syllabusCode) ||
      !identity.questionId || !identity.component || !qp || !ms || !SHA256.test(qp.fileHash) ||
      alignment.status !== "COMPLETE" || alignment.questionId !== identity.questionId ||
      alignment.source?.fileHash !== ms.fileHash || alignment.source.paperId !== ms.paperId ||
      alignment.source.url !== ms.url || JSON.stringify(alignment.source.pages) !== JSON.stringify(ms.pages) ||
      record.provenance?.canonicalSourceSha256 !== input.source.questionIndexSha256 ||
      record.provenance.canonicalRecordId !== identity.questionId ||
      !scopes?.length || scopes[0].questionId !== identity.questionId ||
      !scopes.every(scope => Number.isInteger(scope.marks) && scope.marks >= 0 && scope.physicalPages.length)) {
    throw new Error(`R6 retrieval record does not match the frozen alignment: ${identity?.questionId}`);
  }
  const mapped = scopes.filter(scope => scope.markScheme).map(scope => scope.markScheme);
  if (JSON.stringify(mapped) !== JSON.stringify(alignment.scopes) ||
      scopes.some(scope => scope.markScheme && scope.markScheme.marks !== scope.marks)) {
    throw new Error(`R6 assessment evidence mismatch: ${identity.questionId}`);
  }
}

async function deriveRecords(input, temporary, files) {
  const sourcePath = path.join(input.phase2Directory, "retrieval-records.jsonl");
  const alignmentRows = readJsonLines(path.join(input.phase2Directory, "mark-scheme-alignment.jsonl"))[Symbol.asyncIterator]();
  const archivePath = path.join(temporary, "records.deflate");
  const archive = await fs.open(archivePath, "wx");
  const sourceStream = createReadStream(sourcePath, { encoding: "utf8" });
  const sourceLines = createInterface({ input: sourceStream, crlfDelay: Infinity });
  const catalogue = [];
  const documents = [];
  const scopeIds = new Set();
  const assets = new Map();
  const summary = { questions: 0, assessmentScopes: 0, withdrawnAssessmentScopes: 0 };
  const sourceHash = createHash("sha256");
  let offset = 0;

  try {
    for await (const line of sourceLines) {
      const aligned = await alignmentRows.next();
      if (aligned.done) throw new Error("R6 alignment is missing a record");
      const raw = Buffer.from(line);
      sourceHash.update(raw).update("\n");
      const record = JSON.parse(line);
      verifyRecord(record, aligned.value, input);
      const compressed = deflateRawSync(raw);
      const row = catalogueRow(record, offset, compressed.length, raw);
      for (const scope of row.assessmentScopes) {
        if (scopeIds.has(scope.scopeId)) throw new Error(`Duplicate R6 assessment identity: ${scope.scopeId}`);
        scopeIds.add(scope.scopeId);
        if (scope.assessed) summary.assessmentScopes++;
        if (scope.withdrawn) summary.withdrawnAssessmentScopes++;
      }
      for (const node of record.content.subQuestionStructure[0].semanticNodes || []) {
        if (!node.visualAsset) continue;
        const relative = node.visualAsset;
        if (!ASSET_PATH.test(relative) || node.visualAssetSourceIdentityVerified !== true ||
            input.candidateFiles[relative] !== node.assetSha256 || !SHA256.test(node.assetSha256)) {
          throw new Error(`R6 question asset lacks frozen R5 binding: ${node.nodeId}`);
        }
        assets.set(relative, node.assetSha256);
      }
      await archive.writeFile(compressed);
      offset += compressed.length;
      catalogue.push(row);
      documents.push({ identity: record.identity, content: {
        questionText: record.content.questionText, markSchemeText: record.content.markSchemeText,
        subQuestionStructure: [{ marks: row.marks }],
      } });
    }
    summary.questions = catalogue.length;
    const alignmentExhausted = (await alignmentRows.next()).done;
    const sourceMatches = sourceHash.digest("hex") === input.source.retrievalRecordsSha256;
    if (!alignmentExhausted || !sourceMatches || Object.entries(EXPECTED).some(([key, count]) => summary[key] !== count)) {
      throw new Error(`Derived record population does not match approved R6 bytes: ${JSON.stringify({ ...summary, alignmentExhausted, sourceMatches })}`);
    }
  } finally {
    sourceLines.close();
    sourceStream.destroy();
    await alignmentRows.return();
    await archive.close();
  }
  files["records.deflate"] = { sha256: await sha256File(archivePath), bytes: offset };
  for (const [file, expected] of assets) {
    const output = confinedPath(temporary, file);
    const bytes = await fs.readFile(confinedPath(input.candidateDirectory, file));
    if (digest(bytes) !== expected) throw new Error(`Frozen R5 question asset changed: ${file}`);
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, bytes, { flag: "wx" });
    files[file] = { sha256: expected, bytes: bytes.length };
  }
  return { catalogue, documents, summary: { ...summary, questionVisualAssets: assets.size } };
}

async function writeJson(directory, relative, value, files) {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
  await fs.writeFile(path.join(directory, relative), bytes, { flag: "wx" });
  files[relative] = { sha256: digest(bytes), bytes: bytes.length };
}

async function deriveProviderVectors(documents, provider, directory, files) {
  if (!matchesProvider(provider, provider)) throw new Error("Embedding provider must declare id, model and embed()");
  const embedded = [];
  let dimension;
  for (let start = 0; start < documents.length; start += 32) {
    const batch = documents.slice(start, start + 32);
    const vectors = await provider.embed(batch.map(({ content }) =>
      normalizeRetrievalText(`${content.questionText}\n${content.markSchemeText || ""}`)));
    if (!Array.isArray(vectors) || vectors.length !== batch.length) throw new Error("Embedding provider returned an incomplete batch");
    for (const [index, vector] of vectors.entries()) {
      const normalized = normalizeEmbedding(vector, dimension);
      dimension ??= normalized.length;
      embedded.push({ questionId: batch[index].identity.questionId, vector: normalized });
    }
  }
  const identity = { id: provider.id, model: provider.model, dimension };
  await writeJson(directory, "vectors.provider.json", { ...identity, documents: embedded }, files);
  return identity;
}

function inside(value, directory) {
  const relative = path.relative(directory, value);
  return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..";
}

async function checkedDestination(root, output) {
  const generated = path.join(root, "generated");
  const dest = path.resolve(root, output);
  if (inside(dest, root) && (!inside(dest, generated) || dest === generated || path.basename(dest) !== "production-rag-index")) {
    throw new Error("Production RAG output must use its own generated index directory");
  }
  const parent = path.dirname(dest);
  if (await fs.realpath(parent) !== parent) throw new Error("Production RAG output parent must be a real directory");
  try {
    const target = await fs.lstat(dest);
    if (!target.isDirectory() || target.isSymbolicLink()) throw new Error("Production RAG output must use a real directory");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return dest;
}

async function normalizeDeploymentPermissions(directory, files) {
  const directories = new Set([directory]);
  const artifacts = ["manifest.json", ...Object.keys(files)].map(file => confinedPath(directory, file));
  async function makeAccessible(file, expectedMode, isDirectory) {
    const target = await fs.lstat(file);
    if (!(isDirectory ? target.isDirectory() : target.isFile()) || await fs.realpath(file) !== file) {
      throw new Error(`Production RAG deployment requires regular paths: ${file}`);
    }
    if ((target.mode & 0o7777) !== expectedMode) await fs.chmod(file, expectedMode);
  }

  for (const file of artifacts) {
    await makeAccessible(file, 0o644, false);
    for (let parent = path.dirname(file); parent !== directory; parent = path.dirname(parent)) {
      directories.add(parent);
    }
  }
  // Leave the mkdtemp root private until the complete build has been verified.
  for (const parent of [...directories].reverse()) await makeAccessible(parent, 0o755, true);
}

async function buildProductionRagIndex({ root = ROOT, output = DEFAULT_OUTPUT, embeddingProvider = null } = {}) {
  root = await fs.realpath(root);
  const input = await verifyProductionRagInputs(root);
  const directory = await checkedDestination(root, output);
  // Existing successful builds are reused by exact identity. To change providers,
  // build a fresh output directory and promote it via the deployment workflow.
  async function reuse() {
    const index = await loadProductionRagIndex({ directory, baselinePath: input.baselinePath, embeddingProvider });
    const previous = index.manifest.embeddingProvider;
    if (Boolean(previous) !== Boolean(embeddingProvider) ||
        (previous && !matchesProvider(embeddingProvider, previous))) {
      throw new Error("Existing production RAG index belongs to a different embedding provider configuration");
    }
    for (const [file, ref] of Object.entries(index.manifest.files)) {
      await verifyBoundFile(directory, file, ref.sha256);
    }
    await normalizeDeploymentPermissions(directory, index.manifest.files);
    return { directory, manifest: index.manifest, reused: true };
  }
  try {
    await fs.lstat(directory);
    return reuse();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const temporary = await fs.mkdtemp(path.join(path.dirname(directory), ".rag-index-"));
  try {
    const files = {};
    const { catalogue, documents, summary } = await deriveRecords(input, temporary, files);
    await writeJson(temporary, "catalogue.json", catalogue, files);
    await writeJson(temporary, "vectors.local.json", buildHybridRetriever(documents).saveIndex(), files);
    const provider = embeddingProvider ? await deriveProviderVectors(documents, embeddingProvider, temporary, files) : null;
    const manifest = {
      format: INDEX_FORMAT, recordContract: RECORD_CONTRACT, source: input.source, summary,
      defaultRetrieval: "BM25_AND_LOCAL_SPARSE_COSINE", embeddingProvider: provider, files,
    };
    for (const file of REQUIRED_INDEX_FILES) if (!files[file]) throw new Error(`Missing built index file: ${file}`);
    await writeJson(temporary, "manifest.json", manifest, {});
    await loadProductionRagIndex({ directory: temporary, baselinePath: input.baselinePath, embeddingProvider });
    const check = await verifyProductionRagInputs(root);
    if (check.baselineSha256 !== input.baselineSha256) throw new Error("Approved R6 baseline changed while building");
    await normalizeDeploymentPermissions(temporary, files);
    try {
      await fs.rename(temporary, directory);
    } catch (error) {
      if (error.code !== "EEXIST" && error.code !== "ENOTEMPTY") throw error;
      return reuse();
    }
    return { directory, manifest, reused: false };
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

if (require.main === module) {
  (async () => {
    const { values } = parseArgs({ options: {
      repo: { type: "string" }, output: { type: "string" },
      "embedding-provider": { type: "string" }, "verify-only": { type: "boolean" },
    } });
    const root = await fs.realpath(values.repo || ROOT);
    if (values["verify-only"]) {
      const input = await verifyProductionRagInputs(root);
      console.log(JSON.stringify(input.source, null, 2));
      return;
    }
    const modulePath = values["embedding-provider"] || process.env.RAG_EMBEDDING_PROVIDER_MODULE;
    const embeddingProvider = loadEmbeddingProvider(modulePath, root);
    const { directory, manifest, reused } = await buildProductionRagIndex({
      root, output: values.output || DEFAULT_OUTPUT, embeddingProvider,
    });
    console.log(JSON.stringify({
      directory, reused, source: manifest.source, summary: manifest.summary, embeddingProvider: manifest.embeddingProvider,
      manifestSha256: await sha256File(path.join(directory, "manifest.json")),
    }, null, 2));
  })().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { buildProductionRagIndex, verifyProductionRagInputs };

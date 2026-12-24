"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { sha256File } = require("./phase2-corpus");
const { verifyPracticeHints } = require("./verify-practice-hints");
const { precomputedExplanation } = require("../src/server/practiceExplanations");
const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");
const {
  ASSET_PATH, BASELINE_RELATIVE_PATH, REQUIRED_INDEX_FILES, SHA256, WITHDRAWN, loadProductionRagIndex,
} = require("../src/retrieval/productionRagIndex");

const {
  loadPhaseBRelease, PHASE_B_RELEASE_DIRECTORY, PHASE_B_RELEASE_FILES, PHASE_B_RELEASE_SHA256, PHASE_B_BENCHMARK_PATH,
} = require("../src/retrieval/phaseBCandidate");

const { loadSpecialQuestionOverlay, SPECIAL_OVERLAY_DIRECTORY } = require("../src/retrieval/specialQuestionOverlay");

const ROOT = path.resolve(__dirname, "..");
const INDEX_DIRECTORY = "generated/production-rag-index";
const MANIFEST = `${INDEX_DIRECTORY}/manifest.json`;
const WITHDRAWAL_LEDGER = "data/human-gate2-withdrawal-review.json";
const RUNTIME_FILES = [
  "generated/production-question-index.json",
  "public/assets/question-index.json",
  "public/assets/paperlens-data.js",
  "public/assets/9618.js",
  BASELINE_RELATIVE_PATH,
  WITHDRAWAL_LEDGER,
];
const CORE_ASSET_LIMIT_BYTES = 250_000_000;
const PREBUILT_INSTRUCTIONS = "Run the preflight and then vercel build in a workspace containing the verified generated/production-rag-index directory. Publish that prebuilt output with vercel deploy --prebuilt only after approval. A Git-only checkout lacks the gitignored index.";

function deploymentFileChecks(root) {
  const checkedDirectories = new Set();
  const indexPath = path.join(root, INDEX_DIRECTORY);
  async function checkDirectory(directory) {
    if (directory === root || checkedDirectories.has(directory)) return;
    await checkDirectory(path.dirname(directory));
    const stat = await fs.lstat(directory);
    const derivedIndexPath = directory === indexPath || directory.startsWith(`${indexPath}${path.sep}`);
    if (!stat.isDirectory() || (derivedIndexPath ? (stat.mode & 0o7777) !== 0o755 : (stat.mode & 0o111) !== 0o111)) {
      throw new Error(`Deployment directory is not traversable as a regular directory: ${path.relative(root, directory)}`);
    }
    checkedDirectories.add(directory);
  }

  async function checkFile(relative, expected) {
    const file = path.join(root, relative);
    await checkDirectory(path.dirname(file));
    const stat = await fs.lstat(file);
    if (!stat.isFile() || (stat.mode & 0o444) !== 0o444) {
      throw new Error(`Deployment file is not readable as a regular file: ${relative}`);
    }
    const sha256 = await sha256File(file);
    if (expected && (sha256 !== expected.sha256 || (expected.bytes !== undefined && stat.size !== expected.bytes))) {
      throw new Error(`Deployment artifact differs from its recorded SHA-256 or size: ${relative}`);
    }
    return { sha256, bytes: stat.size };
  }

  async function listIndexFiles(directory = indexPath) {
    await checkDirectory(directory);
    const files = [];
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) files.push(...await listIndexFiles(file));
      else if (entry.isFile()) files.push(path.relative(indexPath, file).split(path.sep).join("/"));
      else throw new Error(`Index contains an unsupported deployment path: ${path.relative(root, file)}`);
    }
    return files;
  }

  return { checkFile, listIndexFiles };
}

function verifyPracticeExplanations(index, asset, verifiedHints) {
  const ids = Object.keys(asset?.explanations || {});
  if (!ids.length || asset.version !== 1 || ids.length !== asset.count) {
    throw new Error("Invalid practice explanation asset");
  }
  // Hint verification has already enumerated every BOUND part, excluding
  // withdrawals and visual-only schemes. Require exactly the same key set.
  if (ids.length !== Object.keys(verifiedHints).length || ids.some(id => !Object.hasOwn(verifiedHints, id))) {
    throw new Error("Incomplete or unexpected practice explanation coverage");
  }
  for (const scopeId of ids) {
    const record = index.getQuestion(scopeId)?.record;
    if (!record || !precomputedExplanation(resolveEvidence(record, scopeId, "grade"), asset)) {
      throw new Error("Unbound practice explanation: " + scopeId);
    }
  }
  return { version: asset.version, count: ids.length };
}

function verifyFigureBindings(index) {
  const assets = new Set();
  for (const { questionId } of index.listQuestions({}, { includeWithdrawn: true })) {
    const rootScope = index.getQuestion(questionId).record.content.subQuestionStructure[0];
    for (const node of rootScope.semanticNodes || []) {
      if (!node.visualAsset) continue;
      const expected = index.manifest.files[node.visualAsset];
      if (!ASSET_PATH.test(node.visualAsset) || !node.visualAssetSourceIdentityVerified ||
          expected?.sha256 !== node.assetSha256) {
        throw new Error(`Deployment crop is missing its approved R5 binding: ${node.visualAsset}`);
      }
      assets.add(node.visualAsset);
    }
  }
  if (assets.size !== index.manifest.summary.questionVisualAssets ||
      Object.keys(index.manifest.files).some(file => ASSET_PATH.test(file) && !assets.has(file))) {
    throw new Error("Deployment crop inventory differs from the approved question assets");
  }
}

async function verifyProductionDeploymentBundle({ root = ROOT, phaseBMode = "disabled", specialOverlaySha256 } = {}) {
  if (!["enabled", "disabled"].includes(phaseBMode)) {
    throw new Error("PAPERLENS_PHASE_B_OVERLAY must be enabled or disabled");
  }
  root = await fs.realpath(root);
  const { checkFile, listIndexFiles } = deploymentFileChecks(root);
  const runtimeFiles = {};
  const manifestBytes = await checkFile(MANIFEST);
  const baselinePath = path.join(root, BASELINE_RELATIVE_PATH);
  runtimeFiles[BASELINE_RELATIVE_PATH] = await checkFile(BASELINE_RELATIVE_PATH);
  const baseline = JSON.parse(await fs.readFile(baselinePath));
  for (const file of RUNTIME_FILES.filter(file => file !== BASELINE_RELATIVE_PATH)) {
    const expected = file === WITHDRAWAL_LEDGER ? baseline.evidenceSha256?.[file] : baseline.productionIndexSha256?.[file];
    if (!["public/assets/paperlens-data.js", "public/assets/9618.js"].includes(file) && !SHA256.test(expected)) {
      throw new Error(`Approved baseline lacks deployment binding: ${file}`);
    }
    runtimeFiles[file] = await checkFile(file, expected ? { sha256: expected } : null);
  }

  const manifest = JSON.parse(await fs.readFile(path.join(root, MANIFEST)));
  const allowed = manifest.embeddingProvider ? [...REQUIRED_INDEX_FILES, "vectors.provider.json"] : REQUIRED_INDEX_FILES;
  const boundFiles = Object.entries(manifest.files || {});
  for (const [file, binding] of boundFiles) {
    if ((!allowed.includes(file) && !ASSET_PATH.test(file)) ||
        !SHA256.test(binding?.sha256) || !Number.isSafeInteger(binding.bytes) || binding.bytes < 1) {
      throw new Error(`Invalid deployment manifest binding: ${file}`);
    }
  }
  const actualFiles = await listIndexFiles();
  if (actualFiles.length !== boundFiles.length + 1 ||
      actualFiles.some(file => file !== "manifest.json" && !Object.hasOwn(manifest.files, file))) {
    throw new Error("Deployment index directory contains missing or unbound files");
  }

  let indexBytes = manifestBytes.bytes;
  for (const [file, binding] of boundFiles) {
    indexBytes += (await checkFile(`${INDEX_DIRECTORY}/${file}`, binding)).bytes;
  }

  const directory = path.join(root, INDEX_DIRECTORY);
  const index = await loadProductionRagIndex({ directory, baselinePath });
  verifyFigureBindings(index);
  const hintFile = "src/server/practice-hints.v1.json";
  runtimeFiles[hintFile] = await checkFile(hintFile);
  const hintBank = JSON.parse(await fs.readFile(path.join(root, hintFile), "utf8"));
  const practiceHints = verifyPracticeHints(index, hintBank);
  const stepsFile = "src/server/practice-explanations.v1.json";
  runtimeFiles[stepsFile] = await checkFile(stepsFile);
  const practiceExplanations = verifyPracticeExplanations(index,
    JSON.parse(await fs.readFile(path.join(root, stepsFile), "utf8")), hintBank.hints);
  const review = JSON.parse(await fs.readFile(path.join(root, WITHDRAWAL_LEDGER)));
  const withdrawn = index.getQuestion(review.questionId);
  if (review.assessmentStatus !== WITHDRAWN || withdrawn?.assessmentStatus !== WITHDRAWN ||
      withdrawn.officialNotice !== review.sourceEvidence?.markScheme?.officialNotice) {
    throw new Error("Bound withdrawal ledger differs from the deployment index");
  }

  let phaseBOverlay = { mode: phaseBMode };
  let phaseBPresentation;
  if (phaseBMode === "enabled") {
    for (const name of PHASE_B_RELEASE_FILES) {
      const file = path.join(PHASE_B_RELEASE_DIRECTORY, name);
      runtimeFiles[file] = await checkFile(file, name === "manifest.json" ? { sha256: PHASE_B_RELEASE_SHA256 } : null);
    }
    runtimeFiles[PHASE_B_BENCHMARK_PATH] = await checkFile(PHASE_B_BENCHMARK_PATH);
    phaseBPresentation = await loadPhaseBRelease({ root, index });
    phaseBOverlay = {
      mode: phaseBMode,
      manifestSha256: PHASE_B_RELEASE_SHA256,
      fileCount: PHASE_B_RELEASE_FILES.length,
      sectionCount: Object.keys(phaseBPresentation.sections).length,
    };
  }
  let specialQuestionOverlay;
  if (specialOverlaySha256 !== undefined) {
    const file = path.join(SPECIAL_OVERLAY_DIRECTORY, "manifest.json");
    runtimeFiles[file] = await checkFile(file, { sha256: specialOverlaySha256 });
    const { manifest } = await loadSpecialQuestionOverlay({
      directory: path.join(root, SPECIAL_OVERLAY_DIRECTORY), manifestSha256: specialOverlaySha256, index,
      renderedFlowFor: record => phaseBPresentation?.renderedFlowFor(record) || record.content.subQuestionStructure[0].renderedFlow,
    });
    for (const [name, binding] of Object.entries(manifest.files)) {
      const relative = path.join(SPECIAL_OVERLAY_DIRECTORY, name);
      runtimeFiles[relative] = await checkFile(relative, binding);
    }
    specialQuestionOverlay = { manifestSha256: specialOverlaySha256, questionCount: manifest.questionCount,
      patchCount: manifest.patchCount, fileCount: Object.keys(manifest.files).length + 1,
      ...(manifest.practicePatchCount && { practicePatchCount: manifest.practicePatchCount,
        practiceQuestionCount: manifest.practiceQuestionCount }),
      ...(manifest.batch1PatchCount && { batch1PatchCount: manifest.batch1PatchCount,
        batch1QuestionCount: manifest.batch1QuestionCount, batch1BaseSha256: manifest.batch1BaseSha256 }),
      ...(manifest.batch2PatchCount && { batch2PatchCount: manifest.batch2PatchCount,
        batch2QuestionCount: manifest.batch2QuestionCount, batch2BaseSha256: manifest.batch2BaseSha256 }) };
  }
  const coreAssetBytes = Object.values(runtimeFiles).reduce((sum, file) => sum + file.bytes, indexBytes);
  if (coreAssetBytes > CORE_ASSET_LIMIT_BYTES) {
    throw new Error(`Core deployment assets exceed the standard Node.js function limit: ${coreAssetBytes} bytes`);
  }
  return {
    status: "PASS_PRODUCTION_DEPLOYMENT_BUNDLE_PREFLIGHT",
    index: {
      ...index.manifest.summary,
      path: INDEX_DIRECTORY, sha256: manifestBytes.sha256, fileCount: actualFiles.length, bytes: indexBytes,
    },
    practiceHints,
    practiceExplanations,
    phaseBOverlay,
    ...(specialQuestionOverlay && { specialQuestionOverlay }),
    runtimeFiles,
    coreAssetBytes,
    standardFunctionLimitBytes: CORE_ASSET_LIMIT_BYTES,
    sizeScope: "Core assets before function tracing. Verify the complete prebuilt function size separately.",
    next: PREBUILT_INSTRUCTIONS,
  };
}

if (require.main === module) {
  (async () => {
    const { values } = parseArgs({ options: { repo: { type: "string" }, "phase-b": { type: "boolean" } } });
    const phaseBMode = values["phase-b"] ? "enabled" : process.env.PAPERLENS_PHASE_B_OVERLAY;
    const specialOverlaySha256 = process.env.PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256;
    console.log(JSON.stringify(await verifyProductionDeploymentBundle({
      root: values.repo || ROOT, phaseBMode, specialOverlaySha256,
    }), null, 2));
  })().catch(error => {
    console.error(`Deployment bundle preflight failed: ${error.message}\n${PREBUILT_INSTRUCTIONS}`);
    process.exitCode = 1;
  });
}

module.exports = { verifyProductionDeploymentBundle };

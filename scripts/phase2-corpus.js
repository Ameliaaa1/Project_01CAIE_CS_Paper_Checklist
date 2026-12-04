"use strict";

const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createInterface } = require("node:readline");

async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

async function* fileLines(file) {
  const stream = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    yield* lines;
  } finally {
    lines.close();
    stream.destroy();
  }
}

async function* readJsonLines(file) {
  for await (const line of fileLines(file)) {
    if (line.trim()) yield JSON.parse(line);
  }
}

async function* readCandidateQuestions(file) {
  let count = 0;
  for await (const line of fileLines(file)) {
    if (line.startsWith('{"contractName"')) {
      count++;
      yield JSON.parse(line.replace(/,$/, ""));
    }
  }
  if (count !== 1690) throw new Error(`Expected 1690 frozen R5 questions, read ${count}`);
}

async function verifyProductionIndexes(root, manifest) {
  for (const relative of ["generated/production-question-index.json", "public/assets/question-index.json"]) {
    if (await sha256File(path.join(root, relative)) !== manifest.productionIndexSha256[relative]) {
      throw new Error(`Legacy production index does not match Phase 1 freeze: ${relative}`);
    }
  }
}

async function verifyFrozenR5(root) {
  const manifestPath = path.join(root, "data/phase1-r5-golden-baseline.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  if (manifest.status !== "APPROVED" || manifest.humanGate.decision !== "APPROVED" ||
      manifest.humanGate.reviewed.pass !== 37 || manifest.candidateDirectory !== "output/candidate-v2-r5") {
    throw new Error("Approved R5 baseline required");
  }
  const candidate = path.join(root, manifest.candidateDirectory);
  const indexPath = path.join(candidate, "candidate-question-index.json");
  const indexSha256 = await sha256File(indexPath);
  if (indexSha256 !== manifest.candidateFiles["candidate-question-index.json"]) throw new Error("Frozen R5 index changed");
  const validationRelative = "data/phase1-gate1-r5-final.json";
  const reviewRelative = "data/human-gate1-r5-review-results.json";
  for (const relative of [validationRelative, reviewRelative]) {
    if (await sha256File(path.join(root, relative)) !== manifest.evidenceSha256[relative]) {
      throw new Error(`Frozen R5 evidence changed: ${relative}`);
    }
  }
  await verifyProductionIndexes(root, manifest);
  return {
    manifest, manifestSha256: await sha256File(manifestPath), indexPath, indexSha256,
    validationPath: path.join(root, validationRelative),
  };
}

module.exports = { sha256File, readJsonLines, readCandidateQuestions, verifyFrozenR5, verifyProductionIndexes };

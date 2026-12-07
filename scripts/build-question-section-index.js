"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { parseArgs } = require("node:util");
const { buildQuestionSectionIndex } = require("../src/retrieval/questionSectionIndex");

const ROOT = path.resolve(__dirname, "..");
const BENCHMARK_PATH = "data/phase2-retrieval-benchmark.json";
const CURRICULUM_PATH = "public/assets/paperlens-data.js";
const PHASE1_QUESTION_INDEX_PATH = "output/candidate-v2-r5/candidate-question-index.json";

function fileDigest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function readRecords(filename) {
  const stream = fs.createReadStream(filename);
  const hasher = createHash("sha256");
  stream.on("data", (chunk) => hasher.update(chunk));
  const records = [];
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    records.push(JSON.parse(line));
  }
  return { records, sha256: hasher.digest("hex") };
}

async function main() {
  const { values } = parseArgs({ options: { repo: { type: "string" }, output: { type: "string" } } });
  if (!values.output) throw new Error("Usage: node scripts/build-question-section-index.js --output PATH [--repo REPO]");
  const root = path.resolve(values.repo || ROOT);
  const fromRoot = (filename) => path.resolve(root, filename);
  const { BASELINE_RELATIVE_PATH, readApprovedBaseline } = require(fromRoot("src/retrieval/productionRagIndex"));
  const { validateBenchmark } = require(fromRoot("scripts/evaluate-phase2-retrieval"));
  const { baseline, baselineSha256 } = await readApprovedBaseline(fromRoot(BASELINE_RELATIVE_PATH));
  const curriculumPath = fromRoot(CURRICULUM_PATH);
  const [retrieval, benchmarkBytes, curriculumBytes, questionIndexBytes] = await Promise.all([
    readRecords(fromRoot(path.join(baseline.phase2Directory, "retrieval-records.jsonl"))),
    fs.promises.readFile(fromRoot(BENCHMARK_PATH)),
    fs.promises.readFile(curriculumPath),
    fs.promises.readFile(fromRoot(PHASE1_QUESTION_INDEX_PATH)),
  ]);

  const source = {
    baselineSha256,
    retrievalRecordsSha256: retrieval.sha256,
    questionIndexSha256: fileDigest(questionIndexBytes),
    benchmarkSha256: fileDigest(benchmarkBytes),
    curriculumSha256: fileDigest(curriculumBytes),
  };
  if (source.retrievalRecordsSha256 !== baseline.phase2Files["retrieval-records.jsonl"] ||
      source.questionIndexSha256 !== baseline.upstreamPhase1Baseline.candidateQuestionIndexSha256 ||
      source.benchmarkSha256 !== baseline.evidenceSha256[BENCHMARK_PATH]) {
    throw new Error("Section derivation input differs from the approved R5/R6 corpus");
  }
  const benchmark = JSON.parse(benchmarkBytes);
  validateBenchmark(benchmark, retrieval.records);
  const { syllabusChecklists } = require(curriculumPath);
  const index = buildQuestionSectionIndex(retrieval.records, benchmark, syllabusChecklists, source);
  const output = path.resolve(values.output);
  await fs.promises.mkdir(path.dirname(output), { recursive: true });
  await fs.promises.writeFile(output, JSON.stringify(index, null, 2) + "\n", { flag: "wx" });
  console.log(JSON.stringify({ output, ...index.summary }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

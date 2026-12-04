"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const Ajv2020 = require("ajv/dist/2020");
const { readCandidateQuestions, readJsonLines, sha256File, verifyFrozenR5, verifyProductionIndexes } = require("./phase2-corpus");
const { projectRetrievalRecord } = require("../src/retrieval/projectRetrievalRecord");
const schema = require("../contracts/retrieval/retrieval-record-v1.schema.json");

const ROOT = path.resolve(__dirname, "..");

async function main() {
  const { values } = parseArgs({ options: { "output-dir": { type: "string" } } });
  const dest = path.resolve(values["output-dir"] || path.join(ROOT, "output/phase2-v1"));
  const outputRoot = path.join(ROOT, "output");
  if (path.dirname(dest) !== outputRoot || !/^phase2-v1(?:-[a-z0-9-]+)?$/.test(path.basename(dest)) ||
      await fs.realpath(dest) !== dest) throw new Error("Output must be a real Phase 2 directory under output/");
  const overlay = path.join(dest, "mark-scheme-alignment.jsonl");
  const auditFile = path.join(dest, "mark-scheme-audit.json");
  const auditSha256 = await sha256File(auditFile);
  const audit = JSON.parse(await fs.readFile(auditFile, "utf8"));
  const baseline = await verifyFrozenR5(ROOT);
  const overlaySha256 = await sha256File(overlay);
  if (audit.alignmentSha256 !== overlaySha256 || audit.canonicalSourceSha256 !== baseline.indexSha256) {
    throw new Error("Mark Scheme audit does not review the selected alignment and R5 bytes");
  }
  const validate = new Ajv2020({ strict: true }).compile(schema);
  const rows = readJsonLines(overlay)[Symbol.asyncIterator]();
  const temporary = await fs.mkdtemp(path.join(dest, ".retrieval-"));
  const part = path.join(temporary, "records.jsonl");
  const file = await fs.open(part, "wx");
  const summary = { questions: 0, withMarkScheme: 0, incompleteMarkScheme: 0, assessedScopes: 0 };
  const seen = new Set();
  let result;
  try {
    try {
      for await (const question of readCandidateQuestions(baseline.indexPath)) {
        const row = await rows.next();
        if (row.done || seen.has(question.questionId)) throw new Error(`Missing or duplicate overlay row: ${question.questionId}`);
        const record = projectRetrievalRecord(question, row.value, {
          path: path.relative(ROOT, baseline.indexPath), sha256: baseline.indexSha256,
        });
        if (!validate(record)) throw new Error(`${question.questionId}: ${JSON.stringify(validate.errors)}`);
        seen.add(record.identity.questionId);
        summary.questions++;
        summary.assessedScopes += row.value.scopes.length;
        if (record.content.markSchemeText) summary.withMarkScheme++;
        if (row.value.status !== "COMPLETE") summary.incompleteMarkScheme++;
        await file.appendFile(`${JSON.stringify(record)}\n`, "utf8");
      }
      if (!(await rows.next()).done || summary.assessedScopes !== 5180) throw new Error("MS overlay population changed");
    } finally {
      await file.close();
      await rows.return();
    }
    if (await sha256File(baseline.indexPath) !== baseline.indexSha256 || await sha256File(overlay) !== overlaySha256 ||
        await sha256File(auditFile) !== auditSha256) {
      throw new Error("An input changed while deriving retrieval records");
    }
    await verifyProductionIndexes(ROOT, baseline.manifest);
    result = {
      status: summary.incompleteMarkScheme ? "OFFLINE_EVALUATION_WITH_MS_GAPS" : "OFFLINE_EVALUATION_READY",
      recordContract: "RAG-RETRIEVAL-RECORD-1.0", baselineManifestSha256: baseline.manifestSha256,
      canonicalSourceSha256: baseline.indexSha256, alignmentSha256: overlaySha256,
      alignmentAuditSha256: auditSha256, alignmentAuditStatus: audit.status,
      recordsSha256: await sha256File(part), summary, productionPublished: false,
    };
    const manifest = path.join(temporary, "manifest.json");
    await fs.writeFile(manifest, `${JSON.stringify(result, null, 2)}\n`, { flag: "wx" });
    await fs.link(part, path.join(dest, "retrieval-records.jsonl"));
    try {
      await fs.link(manifest, path.join(dest, "retrieval-dataset-manifest.json"));
    } catch (error) {
      await fs.unlink(path.join(dest, "retrieval-records.jsonl"));
      throw error;
    }
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
  console.log(JSON.stringify(result));
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });

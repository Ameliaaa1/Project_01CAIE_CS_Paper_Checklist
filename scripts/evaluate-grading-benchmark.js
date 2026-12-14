"use strict";

// Offline only. Never send the proposed labels, a human review or a split name
// to a grader. Only the *-inputs.json files are intended for inference.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { resolveEvidence, reviewQuestion } = require("../src/retrieval/groundedQuestionReview");
const { gradeObjectiveAnswer, objectivePolicy } = require("../src/retrieval/objectiveAnswerGrader");
const { loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const { loadPhaseBRelease } = require("../src/retrieval/phaseBCandidate");
const { loadSpecialQuestionOverlay } = require("../src/retrieval/specialQuestionOverlay");
const benchmark = require("../tests/fixtures/grading-benchmark.json");

const specialSha = "dfbb23705666a6ec0a81a04c9629f1e845801054fc57f567b592f89ab854f53c";
const splits = ["development", "holdout"];
const kinds = ["full", "equivalent", "partial", "incorrect", "off_topic"];
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const score = (task, points) => Math.min(task.maxScore, points.length);
const rootId = id => id.split("-").slice(0, 5).join("-");
const paper = id => id.slice(0, 4) + "-P" + id[12];

function checkPoints(task, points) {
  assert.ok(Array.isArray(points) && new Set(points).size === points.length, "Expected distinct point IDs");
  for (const point of points) assert.ok(task.criteria.some(c => c.key === point), "Unknown mark point");
  return [...points].sort();
}

function checkFixture(input) {
  assert.equal(input.schemaVersion, 1);
  assert.equal(input.status, "DRAFT_REQUIRES_TWO_INDEPENDENT_REVIEWS");
  assert.equal(input.cases.length, 50);
  const roots = new Set(), partitions = new Map();
  const distribution = {};
  for (const task of input.cases) {
    assert.match(task.scopeId, /^(0478|9618)-[MSW]\d{2}-QP-[1-4]\d-Q\d+(?:-[A-Z]+)*$/);
    assert.ok(!roots.has(rootId(task.scopeId)), "Repeated question");
    roots.add(rootId(task.scopeId));
    const family = task.scopeId.slice(0, 13);
    assert.ok(splits.includes(task.split) && (!partitions.has(family) || partitions.get(family) === task.split),
      "Exam variants must stay in one split");
    partitions.set(family, task.split);
    const group = distribution[paper(task.scopeId)] ??= { development: 0, holdout: 0 };
    group[task.split]++;
    assert.ok(nonempty(task.type) && Number.isInteger(task.maxScore) && task.maxScore >= 2);
    assert.match(task.evidenceSha256, /^[a-f0-9]{64}$/);
    assert.ok(task.criteria.length >= task.maxScore && new Set(task.criteria.map(c => c.quote)).size === task.criteria.length);
    task.criteria.forEach(({ key, quote }, i) => {
      assert.equal(key, "P" + (i + 1));
      assert.ok(nonempty(quote) && !task.criteria.some(other => other.key !== key && other.quote.includes(quote)),
        "Repeated mark evidence");
    });
    assert.deepEqual(task.samples.map(s => s.kind), kinds);
    assert.equal(new Set(task.samples.map(s => s.answer.trim())).size, kinds.length);
    for (const sample of task.samples) {
      assert.ok(nonempty(sample.answer) && sample.answer.length <= 5000);
      const proposed = score(task, checkPoints(task, sample.points));
      assert.equal(sample.proposedScore, proposed);
      if (sample.kind === "partial") assert.ok(proposed > 0 && proposed < task.maxScore);
      else assert.equal(proposed, ["full", "equivalent"].includes(sample.kind) ? task.maxScore : 0);
    }
  }
  assert.deepEqual(Object.keys(distribution).sort(), ["0478-P1", "0478-P2", "9618-P1", "9618-P2", "9618-P3", "9618-P4"]);
  for (const group of Object.values(distribution)) assert.ok(group.development && group.holdout);
  return distribution;
}

async function openBank() {
  const index = await loadProductionRagIndex();
  const phase = await loadPhaseBRelease({ index });
  const special = await loadSpecialQuestionOverlay({
    directory: path.resolve(__dirname, "../generated/special-question-overlay"),
    manifestSha256: specialSha, index, renderedFlowFor: record => phase.renderedFlowFor(record)
  });
  return scopeId => {
    const { record } = index.getQuestion(scopeId);
    const displayed = special.presentationFor(record.identity.questionId);
    const evidence = resolveEvidence(record, scopeId, "grade");
    const local = objectivePolicy(record, displayed?.renderedFlow || phase.renderedFlowFor(record), evidence, displayed?.structures);
    return { record, evidence, local };
  };
}

function bind(task, lookup) {
  const { record, evidence, local } = lookup(task.scopeId);
  assert.equal(evidence.status, "BOUND", task.scopeId);
  assert.ok(!local, "Exclude local objective marking");
  assert.equal(evidence.scopeId, task.scopeId);
  assert.equal(evidence.maxScore, task.maxScore);
  assert.equal(hash(evidence), task.evidenceSha256, "Official evidence changed for " + task.scopeId);
  const qp = evidence.citations.find(c => c.id === "QP");
  const ms = evidence.citations.find(c => c.id === task.scheme.id);
  assert.ok(ms && ms.id.startsWith("MS:") && ms.scopeId === task.scopeId && qp?.scopeId === task.scopeId);
  assert.deepEqual(task.question, { fileHash: qp.fileHash, pages: qp.pages });
  assert.deepEqual(task.scheme, { fileHash: ms.fileHash, pages: ms.pages, id: ms.id });
  for (const c of task.criteria) assert.ok(ms.text.includes(c.quote), "Unverified mark point " + task.scopeId + " " + c.key);
  return { task, record, evidence };
}

async function controls(lookup, first) {
  const reject = async (record, leafId, answer, expected) => {
    const result = await reviewQuestion(record, { task: "grade", leafId, answer }, () => assert.fail("Blocked input reached provider"));
    assert.equal(result.status, expected);
    return expected;
  };
  const { record, task } = first;
  const objective = lookup("0478-S20-QP-12-Q10-C-I");
  const checked = gradeObjectiveAnswer(objective.local, "Incorrect: ✓", objective.evidence);
  assert.ok(checked?.gradingMode === "local_objective" && checked.score === 1 && !checked.quotaConsumed);
  const unbound = structuredClone(record);
  unbound.content.subQuestionStructure.find(s => s.questionId === task.scopeId).markScheme.entries[0].sourcePages = [];
  const withdrawn = "0478-S23-QP-22-Q5", visual = "0478-S20-QP-23-Q2";
  return {
    localObjective: "LOCAL_CORRECT_NO_CREDIT",
    blank: await reject(record, task.scopeId, "   ", "INVALID_ANSWER"),
    unbound: await reject(unbound, task.scopeId, "test", "INSUFFICIENT_MARK_SCHEME"),
    withdrawn: await reject(lookup(withdrawn).record, withdrawn, "test", "WITHDRAWN_BY_SCHEME"),
    visual: await reject(lookup(visual).record, visual, "test", "VISUAL_MARK_SCHEME_REQUIRED")
  };
}

function inputs(bound, split) {
  assert.ok(splits.includes(split));
  const rows = bound.filter(({ task }) => task.split === split).flatMap(({ task, evidence }) =>
    task.samples.map(({ answer }) => ({
      sampleId: hash([task.scopeId, answer]), questionId: rootId(task.scopeId), scopeId: task.scopeId, userAnswer: answer,
      maxScore: evidence.maxScore, citations: evidence.citations
    })));
  return rows.sort((a, b) => a.sampleId.localeCompare(b.sampleId));
}

function templates(bound, split, benchmarkSha256) {
  const rows = inputs(bound, split);
  const envelope = { split, benchmarkSha256 };
  const blank = { ...envelope, reviewer: "", signedAt: "", decisions: rows.map(({ sampleId }) => ({ sampleId, points: null })) };
  return {
    inputs: rows,
    rubric: bound.filter(({ task }) => task.split === split).map(({ task, evidence }) => ({
      scopeId: task.scopeId, maxScore: task.maxScore, citations: evidence.citations, criteria: task.criteria
    })),
    "review-a": blank,
    "review-b": { ...blank, decisions: [...blank.decisions].reverse() },
    predictions: { ...envelope, model: "", runId: "", pointMapper: "",
      decisions: rows.map(({ sampleId, scopeId }) => ({ sampleId, scopeId, result: null, points: null })) }
  };
}

function indexDecisions(doc, header, ids) {
  assert.equal(doc.benchmarkSha256, header.benchmarkSha256, "Benchmark digest mismatch");
  assert.equal(doc.split, header.split, "Wrong partition");
  const indexed = new Map(doc.decisions.map(r => [r.sampleId, r]));
  assert.equal(indexed.size, doc.decisions.length, "Duplicate samples");
  assert.deepEqual(new Set(indexed.keys()), new Set(ids), "Incomplete or unexpected samples");
  return indexed;
}

function adjudicate(byScope, header, rows, reviewA, reviewB, tieBreak, pointMapper) {
  const identities = new Set();
  function votes(doc, samples, final = false) {
    assert.ok(nonempty(doc.reviewer) && Number.isFinite(Date.parse(doc.signedAt)), "Unsigned review");
    identities.add(doc.reviewer.trim().toLowerCase());
    const indexed = indexDecisions(doc, header, samples.map(row => row.sampleId));
    return new Map(samples.map(({ sampleId, scopeId }) => {
      const decision = indexed.get(sampleId);
      if (final) assert.ok(nonempty(decision.rationale), "Missing adjudication rationale");
      return [sampleId, checkPoints(byScope.get(scopeId).task, decision.points)];
    }));
  }
  const a = votes(reviewA, rows), b = votes(reviewB, rows);
  assert.equal(identities.size, 2, "Separate reviewers required");
  const disputes = rows.filter(r => a.get(r.sampleId).join() !== b.get(r.sampleId).join());
  if (disputes.length && !tieBreak) return { unresolved: {
    ...header, reviewer: "", signedAt: "", decisions: disputes.map(({ sampleId }) => ({
      sampleId, first: a.get(sampleId), second: b.get(sampleId), points: null, rationale: ""
    }))
  } };
  if (disputes.length) {
    const final = votes(tieBreak, disputes, true);
    assert.equal(identities.size, 3, "An independent adjudicator is required");
    for (const [key, points] of final) a.set(key, points);
  }
  if (pointMapper != null) assert.ok(nonempty(pointMapper) && !identities.has(pointMapper.trim().toLowerCase()),
    "Independent point mapper required");
  return { accepted: a, adjudicated: disputes.length };
}

// Refusals include invalid outputs. They remain in the denominator for coverage
// but are never turned into a fabricated 0 score or a missed marking point.
async function compare(item, { sampleId, scopeId, userAnswer }, expected, decision) {
  assert.equal(decision.scopeId, scopeId);
  const { task, record, evidence } = item;
  const result = decision.result;
  const details = { sampleId, scopeId, expected: score(task, expected), points: expected,
    kind: task.samples.find(s => s.answer === userAnswer).kind, type: task.type };
  assert.ok(result && nonempty(result.status), "A missing prediction is not a refusal");
  assert.ok(!result.gradingMode || result.gradingMode === "ai_coach", "Unexpected grading mode");
  if (result.scopeId != null) assert.equal(result.scopeId, scopeId);
  if (result.questionId != null) assert.equal(result.questionId, rootId(scopeId));
  if (result.task != null) assert.equal(result.task, "grade");
  if (result.status !== "VERIFIED_SOURCE_REFERENCES") {
    assert.ok(result.score == null && result.grading == null && decision.points == null, "Refusal includes a grade");
    return { ...details, refusal: result.status };
  }
  assert.equal(result.scopeId, scopeId);
  const grading = result.grading ?? result;
  if (result.grading) {
    if (result.score != null) assert.equal(result.score, grading.score);
    if (result.maxScore != null) assert.equal(result.maxScore, grading.maxScore);
  }
  const response = await reviewQuestion(record, { leafId: scopeId, task: "grade", answer: userAnswer },
    () => ({ text: grading.feedback ?? result.text, citations: result.citations, score: grading.score }));
  if (response.status !== "VERIFIED_SOURCE_REFERENCES") return { ...details, refusal: response.status };
  assert.equal(grading.maxScore, task.maxScore);
  for (const citation of result.citations) {
    const reference = evidence.citations.find(c => c.id === citation.id);
    for (const key of ["scopeId", "paperId", "pages", "fileHash", "url"]) {
      if (key in citation) assert.deepEqual(citation[key], reference[key], "Mismatched citation metadata");
    }
  }
  const awarded = checkPoints(task, decision.points);
  assert.equal(score(task, awarded), response.score, "Mapped points do not support the recorded score");
  return {
    ...details, actual: response.score, awarded,
    extra: awarded.filter(p => !expected.includes(p)), missed: expected.filter(p => !awarded.includes(p)),
    possible: task.criteria.length
  };
}

function metrics(rows) {
  const graded = rows.filter(row => !row.refusal);
  const ratio = (x, y) => y ? x / y : null;
  const sum = fn => graded.reduce((v, r) => v + fn(r), 0);
  const extra = sum(r => r.extra.length), missed = sum(r => r.missed.length);
  const positive = sum(r => r.points.length), negative = sum(r => r.possible) - positive;
  return {
    samples: rows.length, graded: graded.length, refused: rows.length - graded.length,
    exactAgreement: ratio(sum(r => Number(r.expected === r.actual)), graded.length),
    meanAbsoluteError: ratio(sum(r => Math.abs(r.expected - r.actual)), graded.length),
    extra, negative, falseAwardRate: ratio(extra, negative),
    missed, positive, missedPointRate: ratio(missed, positive),
    refusalRate: ratio(rows.length - graded.length, rows.length)
  };
}

function summarize(rows) {
  function group(key) {
    const grouped = new Map();
    for (const row of rows) {
      if (!grouped.has(key(row))) grouped.set(key(row), []);
      grouped.get(key(row)).push(row);
    }
    return Object.fromEntries([...grouped].map(([id, set]) => [id, metrics(set)]));
  }
  return { overall: metrics(rows), bySyllabus: group(r => r.scopeId.slice(0, 4)), byPaper: group(r => paper(r.scopeId)),
    byType: group(r => r.type), byQuality: group(r => r.kind),
    differences: rows.filter(r => r.refusal || r.extra.length || r.missed.length)
  };
}

const instructions = `Offline grading exercise
No human grades or model results have been collected by this export. Keep the holdout sealed during tuning.
Give each independent marker only the matching inputs, rubric and one blank review form.
Check the paper and mark scheme using the file hashes, pages and exact excerpts supplied.
Enter an array of awarded criterion IDs per response, e.g. ["P1","P3"] or [] for none. Count each point once.
Apply the printed maximum. If the rubric cannot express a valid alternative, stop and correct it before collecting reviews again.
Use distinct reviewer aliases and ISO timestamps. Reviewer declarations are self-attested, not digital signatures.
Run node scripts/evaluate-grading-benchmark.js --split development --review-a FILE --review-b FILE --out NEW_DIR
For conflicts, supply the completed --adjudication FILE with an independent third review and rationale per dispute.
For a model run, send only the inputs to the grader. Add --predictions FILE to the same evaluation command.
Record model, run ID and independent point mapper. Keep the same scope and sample IDs. Put each original grading
response (status, scopeId, grading, citations) under result, with the mapper's awarded IDs under points.
For refusals, keep status and null points. Missing responses are not refusals. Never include credentials or account details.
Repeat on holdout only after locking the model and acceptance thresholds. No threshold is implied by this tool.
Score agreement and MAE use graded samples. False award and missed point rates use negative and positive
criterion counts on graded samples. Refusal rate includes invalid citations and scores, over all samples.
`;

async function main() {
  const options = Object.fromEntries(["out", "split", "review-a", "review-b", "adjudication", "predictions"]
    .map(key => [key, { type: "string" }]));
  const { values: args } = parseArgs({ options });
  const evaluation = Object.keys(args).some(k => k !== "out");
  if (evaluation) assert.ok(splits.includes(args.split) && args["review-a"] && args["review-b"] && args.out,
    "Specify --split development|holdout, --review-a, --review-b, and --out NEW_DIR");
  const benchmarkSha256 = hash(benchmark);
  const distribution = checkFixture(benchmark);
  const lookup = await openBank();
  const bound = benchmark.cases.map(task => bind(task, lookup));
  const summary = {
    status: benchmark.status, benchmarkSha256, scopeCount: bound.length,
    answerCount: bound.reduce((n, item) => n + item.task.samples.length, 0),
    distribution, controls: await controls(lookup, bound[0]), modelEvaluated: false
  };
  const files = {};
  if (evaluation) {
    const header = { benchmarkSha256, split: args.split };
    const read = key => args[key] && JSON.parse(fs.readFileSync(args[key], "utf8"));
    const rows = inputs(bound, args.split);
    const byScope = new Map(bound.map(item => [item.task.scopeId, item]));
    const output = read("predictions");
    const judged = adjudicate(byScope, header, rows, read("review-a"), read("review-b"), read("adjudication"), output?.pointMapper);
    summary.split = args.split;
    summary.splitSamples = rows.length;
    if (judged.unresolved) {
      summary.status = "NEEDS_ADJUDICATION";
      summary.disputes = judged.unresolved.decisions.length;
      files.adjudication = judged.unresolved;
      process.exitCode = 2;
    } else {
      summary.status = "REVIEW_FORMS_COMPLETE";
      summary.adjudicated = judged.adjudicated;
      if (args.predictions) {
        const { model, runId, pointMapper } = output;
        assert.ok([model, runId, pointMapper].every(nonempty), "Missing run provenance");
        const decisions = indexDecisions(output, header, rows.map(row => row.sampleId));
        const evaluated = await Promise.all(rows.map(row =>
          compare(byScope.get(row.scopeId), row, judged.accepted.get(row.sampleId), decisions.get(row.sampleId))));
        files.metrics = { ...header, model, runId, pointMapper, ...summarize(evaluated) };
        summary.modelEvaluated = true;
        summary.overall = files.metrics.overall;
      }
    }
  } else if (args.out) {
    for (const split of splits) {
      for (const [name, content] of Object.entries(templates(bound, split, benchmarkSha256))) {
        files[split + "-" + name] = content;
      }
    }
  }
  if (args.out) {
    fs.mkdirSync(args.out, { mode: 0o700 });
    const write = (name, text) => fs.writeFileSync(path.join(args.out, name), text, { flag: "wx", mode: 0o600 });
    write("INSTRUCTIONS.txt", instructions);
    for (const [name, content] of Object.entries({ ...files, summary })) write(name + ".json", JSON.stringify(content, null, 2) + "\n");
  }
  console.log(JSON.stringify(summary, null, 2));
}

module.exports = { checkFixture, bind, inputs, templates, indexDecisions, adjudicate, compare, summarize };
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

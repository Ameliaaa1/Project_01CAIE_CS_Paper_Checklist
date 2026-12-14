"use strict";

// Local, read-only audit, no embeddings or live account. Redirect stdout to
// an external JSON file to retain the per-scope machine review queue.
const assert = require("node:assert/strict");
const { loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const { loadPhaseBRelease, PHASE_B_RELEASE_SHA256 } = require("../src/retrieval/phaseBCandidate");
const { buildCurrentStudySections } = require("../src/retrieval/currentStudySections");
const { searchStudyFinder } = require("../src/retrieval/studyFinder");
const { sectionIndexProjection } = require("../src/retrieval/questionSectionIndex");
const { relevanceMetrics } = require("./evaluate-phase2-retrieval");

const count = items => new Set(items).size;
const options = (syllabusId, paperNumber) => ({
  filters: { syllabusIds: [syllabusId], paperNumbers: [paperNumber] }, limit: 10
});

function overall(rows, phase) {
  const scores = rows.map(item => item[phase].metrics);
  const mean = key => scores.reduce((sum, scores) => sum + scores[key], 0) / rows.length;
  return {
    queries: rows.length,
    returned: rows.filter(item => item[phase].ranked.length).length,
    direct: scores.filter(item => item.directRecallAt10 > 0).length,
    directOrPartial: scores.filter(item => item.recallAt10 > 0).length,
    unjudgedHits: scores.reduce((sum, item) => sum + item.unjudgedAt10, 0),
    recallAt10: mean("recallAt10"), mrrAt10: mean("reciprocalRankAt10"), ndcgAt10: mean("ndcgAt10")
  };
}

async function replay(index, candidate) {
  const queries = require("../data/phase2-retrieval-benchmark.json").queries;
  const rows = [];
  for (const { queryId, query, filters, relevance } of queries) {
    const opts = { filters, limit: 10 };
    const grades = new Map(relevance.map(item => [item.questionId, item.grade]));
    const score = ({ matches }) => ({
      metrics: relevanceMetrics(matches, relevance),
      ranked: matches.map(({ questionId }) => ({ questionId, grade: grades.get(questionId) ?? null }))
    });
    rows.push({ queryId, query, filters,
      before: score(await index.searchDiscovery(query, opts)),
      after: score(await searchStudyFinder(index, candidate, query, opts))
    });
  }
  assert.equal(rows.length, 60);
  const compared = ["recallAt10", "directRecallAt10", "reciprocalRankAt10", "ndcgAt10"];
  const regressions = rows.flatMap(({ queryId, before, after }) => compared.filter(
    key => after.metrics[key] < before.metrics[key]).map(metric => ({ queryId, metric })));
  return { before: overall(rows, "before"), after: overall(rows, "after"), regressions, rows };
}

async function main() {
  const index = await loadProductionRagIndex();
  const candidate = await loadPhaseBRelease({ index });
  const base = require("../generated/phase-b-overlay/question-sections.json");
  const curriculum = require("../public/assets/paperlens-data.js").syllabusChecklists;
  const before = sectionIndexProjection(base).sections;
  const review = [];
  const { sections, records } = buildCurrentStudySections(base, index, curriculum, ({ row, part, hold, original, candidates, selected, profile, sourceReferences }) => {
    const additions = selected.slice(original.length);
    const state = additions.length ? (additions[0].reviewId ? additions[0].basis : "NEW_RULE_MATCH") : original.length ? "EXISTING"
      : candidates.length ? "AMBIGUOUS" : "INSUFFICIENT_EVIDENCE";
    review.push({ state: hold ? "OUTSIDE_CHECKLIST" : state, ...(hold && { hold }), questionId: row.questionId, scopeId: part.questionId, ...profile,
      previousKeys: original.map(item => item.sectionKey),
      ...(additions.length && { additions, qpSha256: row.source.pdfSha256, msSha256: sourceReferences.markScheme.fileHash }),
      ...(state === "AMBIGUOUS" && { disputed: candidates.map(item => item.sectionKey) })
    });
  });
  assert.deepEqual(sections, candidate.sections);
  const stats = rows => ({
    questions: count(rows.map(item => item.questionId)), scopes: count(rows.map(item => item.scopeId)),
    links: rows.length
  });
  // A legacy link to a root with multiple parts does not validate any one part.
  const leaves = new Set(review.map(item => item.scopeId));
  const coverage = { frozenWithdrawn: base.summary.withdrawn,
    withdrawn: records.filter(row => row.status === "WITHDRAWN").length,
    held: review.filter(item => item.hold).length, active: stats(review), before: stats(Object.values(before).flat()),
    after: stats(Object.values(sections).flat()), primary: review.filter(item => item.primarySectionKey).length,
    syllabus2026: review.filter(item => item.state === "SYLLABUS_2026").length,
    humanPolicy: review.filter(item => item.state === "HUMAN_POLICY").length,
    humanConfirmed: review.filter(item => item.state === "HUMAN_CONFIRMED").length,
    aiPreliminary: review.filter(item => item.state === "AI_PRELIMINARY").length,
    ambiguous: review.filter(item => item.state === "AMBIGUOUS").length,
    insufficientEvidence: review.filter(item => item.state === "INSUFFICIENT_EVIDENCE").length,
    byPaper: {} };
  for (const group of Object.keys(base.summary.bySyllabusAndPaper)) {
    const [syllabus, number] = group.split("-paper-");
    const local = ({ questionId }) => questionId.startsWith(syllabus + "-") && questionId.includes("-QP-" + number);
    coverage.byPaper[group] = { active: stats(review.filter(local)), before: stats(Object.values(before).flat().filter(local)),
      after: stats(Object.values(sections).flat().filter(local)) };
  }
  for (const summary of [coverage, ...Object.values(coverage.byPaper)]) {
    delete summary.active.links;
  }
  const rootLinks = Object.values(before).flat().filter(item => !leaves.has(item.scopeId));
  coverage.rootLinksWithoutLeafBinding = rootLinks;
  for (const [group, totals] of Object.entries(coverage.byPaper)) {
    const [syllabus, paper] = group.split("-paper-");
    const count = rootLinks.filter(row => row.questionId.startsWith(syllabus + "-") && row.questionId.includes("-QP-" + paper)).length;
    for (const side of ["before", "after"]) totals[side].scopes -= count;
  }
  for (const side of ["before", "after"]) coverage[side].scopes -= rootLinks.length;
  const titles = [];
  for (const { key, title, syllabusId, syllabusCode, paperNumber, code } of candidate.topics) {
    const opts = options(syllabusId, paperNumber);
    const prior = await index.searchDiscovery(title, opts);
    const updated = await searchStudyFinder(index, candidate, title, opts);
    const numbered = await searchStudyFinder(index, candidate,
      [syllabusCode, "P" + paperNumber, code.replace(/^9618-/, "")].join(" "), opts);
    assert.deepEqual(numbered, updated, key);
    const rows = candidate.sections[key] || [];
    assert.ok(updated.matches.length && updated.matches.length <= opts.limit, key);
    assert.equal(count(updated.matches.map(hit => hit.questionId)), updated.matches.length);
    for (const hit of updated.matches) {
      assert.ok(rows.some(row => row.scopeId === hit.scopeId && row.questionId === hit.questionId), key);
      assert.equal(index.getQuestion(hit.scopeId).withdrawn, false);
    }
    const additions = review.filter(item => item.primarySectionKey === key &&
      item.additions?.some(entry => entry.sectionKey === key));
    const sampleScopeId = additions[Math.floor(additions.length / 2)]?.scopeId || updated.matches[0].scopeId;
    titles.push({ key, title, sampleScopeId, before: stats(before[key] || []), after: stats(rows),
      uniqueVariants: count(rows.map(row => row.variantKey)), primary: rows.filter(row => row.primary).length,
      previousHits: prior.matches.length, matchedScopes: updated.matches.map(item => item.scopeId)
    });
  }
  assert.equal(titles.length, 74);
  const junk = await searchStudyFinder(index, candidate, "zz-no-such-study-topic-418", { filters: {}, limit: 10 });
  assert.equal(junk.matches.length + junk.recommendations.length + (junk.suggestedSections?.length || 0), 0);
  const benchmark = await replay(index, candidate);
  const report = {
    phaseBManifestSha256: PHASE_B_RELEASE_SHA256,
    reviewStatus: "MIXED_SCOPE_EVIDENCE",
    humanMisclassificationRate: null,
    description: "Local Finder in Section mode, plus 60 historical queries using original filters. Unjudged hits have null grades. No external embeddings. Review states distinguish rules, human decisions and preliminary AI classifications.",
    coverage, titles: { before: titles.filter(topic => topic.previousHits).length,
      after: titles.filter(topic => topic.matchedScopes.length).length, rows: titles },
    benchmark, review
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });

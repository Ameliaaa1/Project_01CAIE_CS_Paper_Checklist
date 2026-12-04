"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { alignQuestion, canonicalScopes, normalizeReference, recordDisposition } = require("../scripts/audit-phase2-mark-scheme");

const scope = (questionId, reference, marks) => ({ questionId, reference, marks });
function entry(id, printedReference, marks, top = 100, page = 5) {
  return {
    id, printedReference, marks, answerText: ["Printed answer"], sourcePages: [page],
    parts: [{ page, bbox: [50, top, 500, top + 24] }],
  };
}

const msPdfSha256 = "a".repeat(64);
const verifiedTypo = (canonical, native) => ({
  questionId: canonical.questionId,
  msPdfSha256,
  nativeEntryId: native.id,
  printedReference: native.printedReference,
  marks: native.marks,
  verifiedEvidence: {
    description: "QP and MS source pages independently checked for label and mark ownership.",
    questionPaper: { page: 4, printedReference: canonical.reference },
    markScheme: { page: native.sourcePages[0], printedReference: native.printedReference },
  },
  humanReviewStatus: "PENDING",
});
const typoOptions = (...exceptions) => ({ msPdfSha256, officialMsTypoExceptions: exceptions });

test("joins fragmented references without erasing an actual printed delimiter typo", () => {
  assert.equal(normalizeReference("9 (b) (ii)"), "9(b)(ii)");
  assert.equal(normalizeReference("4d(ii)"), "4(d)(ii)");
  assert.equal(normalizeReference("5(b(iii)"), "5(b)(iii)");
  assert.equal(normalizeReference("0"), null);
  assert.equal(normalizeReference("5(b(iii))"), null);
  const raw = entry("source", "4d(ii)", 3);
  const { scopes, unmatched } = alignQuestion([scope("canonical", "4(d)(ii)", 3)], [raw]);
  assert.deepEqual(unmatched, []);
  assert.equal(scopes[0].alignment, "PUNCTUATION_NORMALIZED");
  assert.equal(scopes[0].entries[0].printedReference, "4d(ii)");
});

test("keeps frozen canonical assessed scopes, including a standalone parent", () => {
  assert.deepEqual(canonicalScopes({
    questionId: "QP10", questionNumber: "10", marks: { declared: 5 }, children: [],
    markScheme: { entries: [] },
  }), [{ questionId: "QP10", reference: "10", marks: 5, baselineEntryIds: [] }]);
  assert.deepEqual(canonicalScopes({
    questionId: "QP10", questionNumber: "10", marks: { declared: 5 }, children: [
      { id: "QP10-B-I", label: "(b) (i)", marks: 5, markScheme: { entries: [{ id: "legacy" }] } },
    ],
  }), [{ questionId: "QP10-B-I", reference: "10(b)(i)", marks: 5, baselineEntryIds: ["legacy"] }]);
});

test("a standalone reference requires source-bound exception evidence for a solitary (a) row", () => {
  const canonical = [scope("canonical", "9", 5)];
  const raw = entry("source", "9(a)", 5);
  const withoutException = alignQuestion(canonical, [raw]);
  assert.equal(withoutException.scopes[0].status, "AMBIGUOUS");
  assert.deepEqual(withoutException.unmatched, [raw]);
  const exception = verifiedTypo(canonical[0], raw);
  const { scopes, unmatched } = alignQuestion(canonical, [raw], typoOptions(exception));
  assert.equal(scopes[0].status, "MAPPED");
  assert.equal(scopes[0].alignment, "VERIFIED_OFFICIAL_MS_TYPO");
  assert.equal(scopes[0].reference, "9");
  assert.equal(scopes[0].entries[0].printedReference, "9(a)");
  assert.equal(scopes[0].marks, 5);
  assert.deepEqual(scopes[0].officialMsTypoException, exception);
  assert.equal(scopes[0].officialMsTypoException.humanReviewStatus, "PENDING");
  assert.deepEqual(unmatched, []);
});

test("consecutive cross-level rows stay ambiguous without separately verified exception bindings", () => {
  const canonical = [scope("a", "5(a)", 4), scope("bi", "5(b)(i)", 3), scope("bii", "5(b)(ii)", 4)];
  const raw = [entry("ea", "5(a)", 4), entry("eb", "5(b)", 3), entry("ec", "5(c)", 4)];
  const pending = alignQuestion(canonical, raw);
  assert.deepEqual(pending.scopes.map(row => [row.status, row.alignment]),
    [["MAPPED", "EXACT"], ["AMBIGUOUS", null], ["AMBIGUOUS", null]]);
  assert.deepEqual(pending.unmatched, raw.slice(1));

  const first = verifiedTypo(canonical[1], raw[1]);
  const second = verifiedTypo(canonical[2], raw[2]);
  const { scopes, unmatched } = alignQuestion(canonical, raw, typoOptions(first, second));
  assert.deepEqual(scopes.map(row => row.alignment), ["EXACT", "VERIFIED_OFFICIAL_MS_TYPO", "VERIFIED_OFFICIAL_MS_TYPO"]);
  assert.deepEqual(scopes.map(row => row.entries[0].printedReference), ["5(a)", "5(b)", "5(c)"]);
  assert.deepEqual(scopes.map(row => row.reference), ["5(a)", "5(b)(i)", "5(b)(ii)"]);
  assert.deepEqual(scopes.map(row => row.marks), [4, 3, 4]);
  assert.deepEqual(scopes.map(row => row.officialMsTypoException), [undefined, first, second]);
  assert.deepEqual(unmatched, []);

  const partial = alignQuestion(canonical, raw, typoOptions(first));
  assert.deepEqual(partial.scopes.map(row => row.status), ["MAPPED", "MAPPED", "AMBIGUOUS"]);
  assert.deepEqual(partial.unmatched, [raw[2]]);
});

test("same-page duplicate references require an explicit native-row exception before assigning either row by position", () => {
  const canonical = [scope("i", "8(a)(i)", 1), scope("ii", "8(a)(ii)", 1)];
  const left = entry("left", "8(a)(i)", 1, 200);
  const right = entry("right", "8(a)(i)", 1, 230);
  const ambiguous = alignQuestion(canonical, [left, right]);
  assert.deepEqual(ambiguous.scopes.map(row => row.status), ["AMBIGUOUS", "AMBIGUOUS"]);
  assert.deepEqual(ambiguous.unmatched, [left, right]);

  const exception = verifiedTypo(canonical[1], right);
  const mapped = alignQuestion(canonical, [left, right], typoOptions(exception));
  assert.deepEqual(mapped.scopes.map(row => [row.alignment, row.entryIds]), [
    [null, []], ["VERIFIED_OFFICIAL_MS_TYPO", ["right"]],
  ]);
  assert.equal(mapped.scopes[1].entries[0].printedReference, "8(a)(i)");
  assert.deepEqual(mapped.scopes[1].officialMsTypoException, exception);
  assert.equal(mapped.scopes[0].status, "AMBIGUOUS");
  assert.deepEqual(mapped.unmatched, [left]);

  const firstException = verifiedTypo(canonical[0], left);
  const paired = alignQuestion(canonical, [left, right], typoOptions(firstException, exception));
  assert.deepEqual(paired.scopes.map(row => [row.alignment, row.entryIds]), [
    ["VERIFIED_OFFICIAL_MS_TYPO", ["left"]], ["VERIFIED_OFFICIAL_MS_TYPO", ["right"]],
  ]);
  assert.deepEqual(paired.scopes.map(row => row.officialMsTypoException), [firstException, exception]);
  assert.deepEqual(paired.unmatched, []);

  const mismatch = alignQuestion(canonical, [left, right], typoOptions({ ...exception, nativeEntryId: "unlisted" }));
  assert.deepEqual(mismatch.scopes.map(row => row.status), ["AMBIGUOUS", "AMBIGUOUS"]);
  assert.deepEqual(mismatch.unmatched, [left, right]);
});

test("marks alone cannot choose among duplicate published labels", () => {
  const canonical = [scope("i", "8(a)(i)", 1), scope("ii", "8(a)(ii)", 2)];
  const left = entry("left", "8(a)(i)", 1, 200);
  const right = entry("right", "8(a)(i)", 2, 230);
  const withoutException = alignQuestion(canonical, [left, right]);
  assert.deepEqual(withoutException.scopes.map(row => row.status), ["AMBIGUOUS", "AMBIGUOUS"]);
  assert.deepEqual(withoutException.unmatched, [left, right]);
});

test("official typo exceptions must match the PDF hash, native ID, literal label and both marks", () => {
  const canonical = [scope("canonical", "9", 5)];
  const raw = entry("source", "9(a)", 5);
  const exception = verifiedTypo(canonical[0], raw);
  for (const [key, mismatch] of Object.entries({
    questionId: "different-scope",
    msPdfSha256: "b".repeat(64),
    nativeEntryId: "different-native-entry",
    printedReference: "9 (a)",
    marks: 4,
  })) {
    const { scopes, unmatched } = alignQuestion(canonical, [raw], typoOptions({ ...exception, [key]: mismatch }));
    assert.equal(scopes[0].status, "AMBIGUOUS", `${key} must match exactly`);
    assert.deepEqual(unmatched, [raw]);
  }
  const changedMarks = alignQuestion([scope("canonical", "9", 4)], [raw], typoOptions(exception));
  assert.equal(changedMarks.scopes[0].status, "AMBIGUOUS");
  const noPdfIdentity = alignQuestion(canonical, [raw], { officialMsTypoExceptions: [exception] });
  assert.equal(noPdfIdentity.scopes[0].status, "AMBIGUOUS");
});

test("a configured scope with a mismatching native row cannot fall back to an exact printed reference", () => {
  const canonical = [scope("canonical", "9", 5)];
  const exception = verifiedTypo(canonical[0], entry("expected", "9(a)", 5));
  const exactButDifferent = entry("other-row", "9", 5);
  const { scopes, unmatched } = alignQuestion(canonical, [exactButDifferent], typoOptions(exception));
  assert.equal(scopes[0].status, "AMBIGUOUS");
  assert.deepEqual(unmatched, [exactButDifferent]);
});

test("official withdrawal uses printed wording and never invents a printed mark", () => {
  const canonical = [scope("canonical", "5", 3)];
  const raw = {
    ...entry("withdrawn", "5", null),
    assessmentStatus: "WITHDRAWN_BY_SCHEME",
    answerText: ["Due to an issue with Question 5, the question has been removed from the question paper.",
      "The question was withdrawn."],
  };
  const mapped = alignQuestion(canonical, [raw]).scopes[0];
  assert.equal(mapped.alignment, "WITHDRAWN_BY_SCHEME");
  assert.equal(mapped.marks, 3);
  assert.equal(mapped.entries[0].marks, null);
  assert.equal(alignQuestion(canonical, [{ ...raw, answerText: ["A missing mark is unresolved."] }]).scopes[0].status, "AMBIGUOUS");
});

test("legacy unmatched entries use the physical reference anchor or complete typed rubric pages", () => {
  const raw = entry("new", "9(b)(ii)", 2);
  raw.parts[0].referenceCell = { bbox: [50, 100, 100, 125], lines: [{ sourceSpans: [{ blockIndex: 6, lineIndex: 0, spanIndex: 0 }] }] };
  raw.parts.push({ kind: "RUBRIC", page: 6, bbox: [50, 100, 500, 450] }, { kind: "RUBRIC", page: 7, bbox: [50, 100, 500, 450] });
  const aligned = [{ scopes: [{ questionId: "leaf", entries: [raw] }] }];
  const old = { id: "legacy", paperId: "ms", questionId: "9", sourcePages: [5],
    sourceTrace: { page: 5, blockIndex: 6, lineIndex: 0, spanIndex: 0 } };
  assert.equal(recordDisposition(old, aligned, [60, 112]).questionId, "leaf");
  assert.equal(recordDisposition(old, aligned, [306, 113]).status, "UNRESOLVED");
  assert.equal(recordDisposition({ ...old, questionId: "0", sourcePages: [6, 7], sourceTrace: { page: 6 } }, aligned, [60, 110]).disposition, "ATTACHED_NATIVE_RUBRIC");
  assert.equal(recordDisposition({ ...old, questionId: "0", sourcePages: [6, 8], sourceTrace: { page: 6 } }, aligned, [60, 110]).status, "UNRESOLVED");
});

test("only same-reference, equal-mark rows across consecutive pages coalesce for a single assessed scope", () => {
  const canonical = [scope("canonical", "7", 15)];
  const raw = [3, 4, 5].map(page => entry(`entry-${page}`, "7", 15, 100, page));
  const mapped = alignQuestion(canonical, raw).scopes[0];
  assert.equal(mapped.alignment, "REPEATED_REFERENCE_ACROSS_PAGES");
  assert.equal(mapped.marks, 15);
  assert.deepEqual(mapped.entryIds, ["entry-3", "entry-4", "entry-5"]);
  assert.equal(alignQuestion(canonical, [raw[0], raw[2]]).scopes[0].status, "AMBIGUOUS");
  assert.equal(alignQuestion(canonical, [raw[0], entry("same-page", "7", 15, 150, 3)]).scopes[0].status, "AMBIGUOUS");
});

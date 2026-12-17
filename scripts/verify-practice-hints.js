"use strict";

const { precomputedHint, markSchemeLines } = require("../src/server/practiceHints");
const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");

const words = text => text.normalize("NFKC").toLowerCase().match(/[a-z0-9]+/g) || [];

// A hint is prose, not a worked solution. Err on the side of flagging a draft
// for review. Never rewrite a failing draft or expose its MS quote to the client.
function hintIssues(text, evidence, quote = "") {
  const issues = [];
  // A printed heading for blank working cells is never a scoring point.
  if (/^working\s+(?:space|area)\s*:?$/i.test(quote.trim())) issues.push("empty-working-area");
  const sentences = text.split(/[.?]/).filter(part => part.trim());
  const tokens = words(text);
  const countWords = part => (part.match(/[a-z]+(?:[-'’][a-z]+)*/gi) || []).length;
  const count = countWords(text);
  if (count < 12 || count > 26 || sentences.some(part => countWords(part) > 18) ||
      text.length > 230 || text !== text.trim() ||
      !/[.?]$/.test(text) || sentences.length < 1 || sentences.length > 2 ||
      !/\b(?:you|your)\b/i.test(text)) issues.push("length-or-voice");
  if (/\b(?:hint|mark scheme|mp\d+|scopeId|questionId|student|good luck|great question|let['’]s)\b/i.test(text) ||
      /^(?:sure|please|of course|hello|hi)\b/i.test(text) ||
      /\b(?:forbidden symbols|only letters and spaces|without (?:you )?(?:using )?(?:digits|symbols|exact terms)|without assigning numeric literals)\b/i.test(text)) {
    issues.push("meta-or-filler");
  }
  if (/[\p{N}]/u.test(text) || /\b(?:hundred|thousand|million|billion|(?:zero|one)(?:[\s-]+(?:zero|one))+)\b/i.test(text)) {
    issues.push("numeric-result");
  }
  if (/[^a-z ,.'’“”?-]/i.test(text) || /\b(?:select .+ from|insert into|delete from|end(?:if|while|function)|if .+ then|for .+ in .+ range)\b/i.test(text)) {
    issues.push("non-prose-or-code");
  }

  const prose = " " + tokens.join(" ") + " ";
  const scheme = markSchemeLines(evidence).map(({ quote }) => quote);
  const official = " " + words(scheme.join(" ")).join(" ") + " ";
  // Catch even short standalone answers as well as verbatim sentences,
  // including longer passages that wrap over several printed MS lines.
  const copied = scheme.some(line => line.split(/[.!?]/).some(part => {
    const key = words(part.replace(/^\s*MP\s*\d+\b/i, ""));
    return (key.length > 1 || key[0]?.length >= 3) && prose.includes(" " + key.join(" ") + " ");
  })) || tokens.some((_, i) => i >= 6 && official.includes(" " + tokens.slice(i - 6, i + 1).join(" ") + " "));
  if (copied) issues.push("copied-answer");
  return issues;
}

function verifyPracticeHints(index, asset) {
  const ids = Object.keys(asset?.hints || {});
  if (asset?.version !== 1 || !ids.length || Array.isArray(asset.hints)) throw new Error("Invalid practice hint asset");
  // Start from the index so that deleting an entry cannot pass preflight.
  const remaining = new Set(ids);
  for (const { questionId } of index.listQuestions({}, { includeWithdrawn: true })) {
    const { record } = index.getQuestion(questionId);
    const [root, ...parts] = record.content.subQuestionStructure;
    for (const { questionId: scopeId } of parts.length ? parts : [root]) {
      const evidence = resolveEvidence(record, scopeId, "grade");
      if (evidence.status !== "BOUND") continue;
      if (!remaining.delete(scopeId)) throw new Error("Missing practice hint: " + scopeId);
      const hint = precomputedHint(evidence, asset);
      if (!hint) throw new Error("Unbound practice hint: " + scopeId);
      const issues = hintIssues(hint.text, evidence, hint.citations[0].quote);
      if (issues.length) throw new Error("Invalid practice hint: " + scopeId + " " + issues.join(", "));
    }
  }
  if (remaining.size) throw new Error("Unexpected practice hint: " + remaining.values().next().value);
  return { version: asset.version, count: ids.length };
}

module.exports = { hintIssues, verifyPracticeHints };

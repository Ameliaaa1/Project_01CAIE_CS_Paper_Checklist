"use strict";

const { createHash } = require("node:crypto");

// Only the line number travels with a hint. Recover the exact quote privately
// from this scope's official evidence, never from a client-supplied source.
function markSchemeLines(evidence) {
  return evidence.citations.filter(source => source.id.startsWith("MS:"))
    .flatMap(({ id, text }) => text.split(/\r?\n/).filter(line => line.trim()).map(quote => ({ id, quote })));
}

function hintDigest(evidence, { line, text }) {
  const sources = evidence.citations.map(({ id, scopeId, fileHash, pages, text }) =>
    [id, scopeId, fileHash, pages, text]);
  return createHash("sha256").update(JSON.stringify([evidence.scopeId, evidence.maxScore, sources, line, text]))
    .digest("hex");
}

function precomputedHint(evidence, asset = require("./practice-hints.v1.json")) {
  if (evidence.status !== "BOUND" || asset.version !== 1) return null;
  const hint = asset.hints?.[evidence.scopeId];
  if (!Number.isInteger(hint?.line) || typeof hint.text !== "string" || !hint.text.trim() ||
      hint.sha256 !== hintDigest(evidence, hint)) return null;
  const citation = markSchemeLines(evidence)[hint.line];
  if (!citation) return null;
  return { text: hint.text, citations: [citation] };
}

module.exports = { precomputedHint, markSchemeLines, hintDigest };

"use strict";

const { createHash } = require("node:crypto");
const { markSchemeLines } = require("./practiceHints");

// Keep the reviewed solution and its precise source lines tied to the same
// exam part. Offsets are never accepted from the browser.
function explanationDigest(evidence, { steps, working, answer, lines }) {
  const sources = evidence.citations.map(({ id, scopeId, fileHash, pages, text }) =>
    [id, scopeId, fileHash, pages, text]);
  return createHash("sha256").update(JSON.stringify([
    "steps-v1", evidence.scopeId, evidence.maxScore, sources, steps, working, answer, lines
  ])).digest("hex");
}

function precomputedExplanation(evidence, asset = require("./practice-explanations.v1.json")) {
  if (evidence.status !== "BOUND" || asset?.version !== 1) return null;
  const entry = asset.explanations?.[evidence.scopeId];
  if (!entry) return null;
  const { steps, working, answer, lines, sha256 } = entry;
  const prose = value => typeof value === "string" && value.trim() && !/[\r\n]/.test(value);
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > (evidence.maxScore === 1 ? 3 : 5) ||
      !steps.every(prose) || !prose(answer) ||
      (working !== undefined && (typeof working !== "string" || !working.trim())) ||
      !Array.isArray(lines) || !lines.length || lines.length > 8 || !lines.every(Number.isInteger) ||
      sha256 !== explanationDigest(evidence, entry)) return null;
  const scheme = markSchemeLines(evidence);
  const citations = lines.map(index => scheme[index]);
  if (citations.some(line => !line)) return null;
  return { text: answer, steps: steps.map(text => ({ kind: "text", text })), working, citations };
}

module.exports = { precomputedExplanation, explanationDigest };

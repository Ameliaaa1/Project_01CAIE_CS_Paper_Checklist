"use strict";

const { createHash } = require("node:crypto");

// A decision covers a particular version of a leaf, not merely its identifier.
function evidenceDigest(record, part, prompt = part.prompt) {
  const { questionPaper, markScheme } = record.sourceReferences;
  return createHash("sha256").update(JSON.stringify([
    questionPaper.fileHash, markScheme.fileHash, part.questionId, part.physicalPages,
    part.marks, prompt, part.context,
    part.markScheme.entries.map(e => [e.id, e.sourcePages, e.marks, e.answerText])
  ])).digest("hex");
}

// Explicit MS removal notices overlooked by the frozen catalogue. Keep these
// safety exclusions independent of the optional study overlay and its labels.
const removals = new Map([
  // 0478/22/M/J/25 MS p.13, QP pp.14–16. The sole entry is the notice.
  ["0478-S25-QP-22-Q10", "750e06b2f2ad48d43439fcc40a6f03b2d4fa7d6eb69f8428aa7139ab1b114122"]
]);

function removalNotice(record) {
  const expected = removals.get(record.identity?.questionId);
  if (!expected) return null;
  const [part, ...others] = record.content.subQuestionStructure;
  if (others.length || part?.markScheme?.entries?.length !== 1 || evidenceDigest(record, part) !== expected) {
    throw new Error("Official removal notice evidence changed");
  }
  return part.markScheme.entries[0].answerText.join(" ");
}

module.exports = { evidenceDigest, removalNotice, removedQuestionIds: [...removals.keys()] };

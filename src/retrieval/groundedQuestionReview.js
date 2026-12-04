"use strict";

const VISUAL_REQUIRED = "VISUAL_MARK_SCHEME_REQUIRED";
const VISUAL_UNIT = /^(?:(?:one|1)\s+mark|\d+\s+marks)\s+(?:(?:for\s+)?each|per)\s+(?:correct\s+)?(?:zone|red annotation|line\s+(?:from|connecting))\b/iu;
const IMAGE_DEPENDENCY = /\b(?:as shown|correct line|correct (?:logic )?gates?|shaded (?:rows|cells|zones)|screenshot)\b/iu;
const NUMBERED_CRITERION = /^(?:MP\s*\d+\b|\d+[.)]\s+|\d+\s{2,})/iu;
const validBbox = box => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) &&
  box[0] < box[2] && box[1] < box[3];

function hasTextualAssessmentCriteria(marks, blocks) {
  // A complete table, scored criteria list, or worked code can supply the
  // answer independently of supporting figures. Instructions such as
  // "one mark per zone" and labels without the links are insufficient.
  const hasStructuredAnswer = blocks.some(block =>
    (block.type === "TABLE" && block.rows?.filter(row => row.some(cell => cell.text?.trim())).length > 1) ||
    (block.type === "PSEUDOCODE" && block.lines?.filter(line => line.text?.trim()).length > 1));
  const countedCriteria = blocks.flatMap(block => block.lines || []).filter(line =>
    line.startsItem || NUMBERED_CRITERION.test(line.text.trim()));
  return hasStructuredAnswer || countedCriteria.length >= marks;
}

function getRequiredVisualEvidence(entry, scope, reference) {
  const parts = entry.parts || [];
  const blocks = parts.flatMap(part => part.blocks || []);
  const gradingText = entry.answerText.join("\n");
  const hasFigure = blocks.some(block => block.type === "FIGURE");
  const explicitVisualUnit = entry.answerText.some(line => VISUAL_UNIT.test(line.trim()));
  const requiresVisual = explicitVisualUnit || (hasFigure && (
    IMAGE_DEPENDENCY.test(gradingText) ||
    !hasTextualAssessmentCriteria(entry.marks ?? scope.marks, blocks)
  ));
  if (!requiresVisual) return null;

  // The current adapter sends text only. Return verified PDF coordinates to
  // the caller for inspection and never let request fields bypass grading.
  const figures = parts.filter(part => entry.sourcePages.includes(part.page)).flatMap(part =>
    (part.blocks || []).filter(block => block.type === "FIGURE" && validBbox(block.bbox) &&
      /^[a-f0-9]{32,64}$/iu.test(block.sourceImageDigest || "")).map(block => ({
      page: part.page, bbox: block.bbox, answerBbox: part.answerBbox,
      sourceImageDigest: block.sourceImageDigest,
    })));
  const regions = figures.length ? figures : parts
    .filter(part => entry.sourcePages.includes(part.page) && validBbox(part.answerBbox))
    .map(part => ({ page: part.page, bbox: part.answerBbox, answerBbox: part.answerBbox }));
  return regions.map(region => ({
    entryId: entry.id, scopeId: scope.questionId,
    paperId: reference.paperId, fileHash: reference.fileHash, url: reference.url, ...region,
  }));
}

function resolveEvidence(record, leafId, task) {
  const [root, ...leaves] = record.content.subQuestionStructure;
  const scope = leafId ? leaves.find(leaf => leaf.questionId === leafId) ?? (root.questionId === leafId && root) : root;
  if (!scope) return { status: "UNKNOWN_SCOPE" };
  if (scope === root && leaves.length && task === "grade") return { status: "SELECT_ASSESSED_LEAF" };
  const selected = (scope === root && leaves.length ? leaves : [scope]).filter(item => item.marks > 0);
  if (!selected.length || selected.some(item => item.markScheme?.status !== "MAPPED" || !item.markScheme.entries?.length)) {
    return { status: "INSUFFICIENT_MARK_SCHEME" };
  }
  if (selected.some(item => item.markScheme.assessmentStatus === "WITHDRAWN_BY_SCHEME" ||
    item.markScheme.entries.some(entry => entry.assessmentStatus === "WITHDRAWN_BY_SCHEME"))) {
    return { status: "WITHDRAWN_BY_SCHEME" };
  }
  if (selected.some(item => item.contextDependency && !item.contextSources?.length)) {
    return { status: "UNBOUND_CONTEXT_DEPENDENCY" };
  }
  const prompt = [scope.prompt,
    ...(scope === root ? leaves.map(leaf => `${leaf.printedReference} ${leaf.prompt}`) : [])].filter(Boolean).join("\n");
  const qp = record.sourceReferences.questionPaper;
  if (!prompt || !scope.physicalPages?.length || scope.physicalPages.some(page => !qp.pages.includes(page))) {
    return { status: "INSUFFICIENT_QUESTION_SOURCE" };
  }
  const ms = record.sourceReferences.markScheme;
  let visualGradingRequired = false;
  const visualEvidence = [];
  const citations = new Map([["QP", {
    id: "QP", paperId: qp.paperId, fileHash: qp.fileHash, url: qp.url, pages: scope.physicalPages,
    scopeId: scope.questionId, text: prompt,
  }]]);
  if (scope !== root && scope.context && scope.context === root.prompt && root.parentTextPages?.length &&
      root.parentTextPages.every(page => qp.pages.includes(page))) {
    citations.set("QP:CONTEXT", {
      id: "QP:CONTEXT", paperId: qp.paperId, fileHash: qp.fileHash, url: qp.url, pages: root.parentTextPages,
      scopeId: root.questionId, text: root.prompt,
    });
  }
  for (const assessed of selected) {
    for (const context of assessed.contextSources || []) {
      if (!context.pages.length || context.pages.some(page => !qp.pages.includes(page))) {
        return { status: "UNBOUND_CONTEXT_DEPENDENCY" };
      }
      const id = `QP:${context.id}`;
      citations.set(id, {
        id, paperId: qp.paperId, fileHash: qp.fileHash, url: qp.url,
        pages: context.pages, scopeId: context.scopeId, text: context.text,
      });
    }
    for (const entry of assessed.markScheme.entries) {
      if (!entry.sourcePages.length || entry.sourcePages.some(page => !ms.pages.includes(page))) {
        return { status: "INSUFFICIENT_MARK_SCHEME" };
      }
      if (task === "grade") {
        const required = getRequiredVisualEvidence(entry, assessed, ms);
        if (required) {
          visualGradingRequired = true;
          visualEvidence.push(...required);
        }
      }
      const id = `MS:${entry.id}`;
      citations.set(id, {
        id, paperId: ms.paperId, fileHash: ms.fileHash, url: ms.url, pages: entry.sourcePages,
        scopeId: assessed.questionId, text: entry.answerText.join("\n"),
      });
    }
  }
  if (visualGradingRequired) return {
    status: VISUAL_REQUIRED, scopeId: scope.questionId, maxScore: scope.marks, visualEvidence,
  };
  return { status: "BOUND", scopeId: scope.questionId, maxScore: scope.marks, citations: [...citations.values()] };
}

async function reviewQuestion(record, request, provider) {
  const { task, leafId, answer } = request;
  if (task !== "explain" && task !== "grade") return { status: "INVALID_TASK" };
  if (task === "grade" && (typeof answer !== "string" || !answer.trim() || answer.length > 5000)) {
    return { status: "INVALID_ANSWER" };
  }
  const evidence = resolveEvidence(record, leafId, task);
  if (evidence.status !== "BOUND") return evidence;
  const response = await provider({ ...structuredClone(evidence), task, answer: task === "grade" ? answer : undefined });
  const cited = new Map(evidence.citations.map(citation => [citation.id, citation]));
  if (!response || typeof response.text !== "string" || !response.text.trim() ||
      !Array.isArray(response.citations) || !response.citations.some(citation => typeof citation?.id === "string" && citation.id.startsWith("MS:")) ||
      response.citations.some(citation => !citation || typeof citation.quote !== "string" ||
        !citation.quote.trim() || !cited.get(citation.id)?.text.includes(citation.quote))) {
    return { status: "UNVERIFIED_CITATION" };
  }
  if (task === "grade" && (!Number.isInteger(response.score) ||
      response.score < 0 || response.score > evidence.maxScore)) return { status: "INVALID_SCORE" };
  return {
    status: "VERIFIED_SOURCE_REFERENCES", task, scopeId: evidence.scopeId,
    text: response.text,
    citations: response.citations.map(({ id, quote }) => {
      const { text, ...reference } = cited.get(id);
      return { ...reference, quote };
    }),
    ...(task === "grade" && { score: response.score, maxScore: evidence.maxScore }),
  };
}

module.exports = { resolveEvidence, reviewQuestion, VISUAL_REQUIRED };

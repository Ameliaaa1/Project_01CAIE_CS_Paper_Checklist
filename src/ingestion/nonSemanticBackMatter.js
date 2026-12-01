"use strict";

const BACK_MATTER_TYPES = Object.freeze([
  "NON_SEMANTIC_BACK_MATTER",
  "PAGE_NAVIGATION",
  "BLANK_PAGE_NOTICE",
  "PAPER_END_NOTICE",
  "CONTINUATION_NOTICE",
  "HEADER",
  "FOOTER",
  "BARCODE",
  "MARGIN_NOISE",
]);

const FINAL_DISPOSITIONS = new Set([
  "SEMANTIC",
  "STRUCTURAL_ANCHOR",
  "MARK_METADATA",
  "RESPONSE_AREA",
  "NON_SEMANTIC_BACK_MATTER",
  "OTHER_EXCLUDED",
]);

function compactText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function classifyStandaloneVisualLine(line) {
  const text = compactText(line?.text);
  if (/^(?:BLANK PAGE|PAGE INTENTIONALLY BLANK)\.?$/i.test(text)) {
    return {
      classification: "BLANK_PAGE_NOTICE",
      finalDisposition: "NON_SEMANTIC_BACK_MATTER",
      reasonCode: "STANDALONE_BLANK_PAGE_NOTICE",
    };
  }
  if (/^Questions?\s+\d+(?:\s*(?:and|,|–|-)\s*\d+)*\s+starts?\s+on\s+pages?\s+\d+\.?$/i.test(text)) {
    return {
      classification: "PAGE_NAVIGATION",
      finalDisposition: "NON_SEMANTIC_BACK_MATTER",
      reasonCode: "STANDALONE_PAGE_NAVIGATION",
    };
  }
  if (/^(?:END OF QUESTION PAPER|END OF PAPER)\.?$/i.test(text)) {
    return {
      classification: "PAPER_END_NOTICE",
      finalDisposition: "NON_SEMANTIC_BACK_MATTER",
      reasonCode: "STANDALONE_PAPER_END_NOTICE",
    };
  }
  if (/^(?:TURN OVER|SEE NEXT PAGE|CONTINUE ON (?:THE )?NEXT PAGE)\.?$/i.test(text)) {
    return {
      classification: "CONTINUATION_NOTICE",
      finalDisposition: "NON_SEMANTIC_BACK_MATTER",
      reasonCode: "STANDALONE_CONTINUATION_NOTICE",
    };
  }
  return null;
}

function inferExcludedType(span, assignment) {
  const reason = compactText(assignment?.excludedReason || assignment?.assignmentReason);
  const text = compactText(span?.text);
  const region = compactText(span?.regionType || span?.sourceRegionType).toLowerCase();
  if (/barcode/i.test(reason) || region === "barcode") return "BARCODE";
  if (/footer/i.test(reason) || region === "footer") return "FOOTER";
  if (/header/i.test(reason) || region === "header") return "HEADER";
  if (/margin|glyph_noise/i.test(reason) || /margin|glyph_noise/i.test(region)) {
    return "MARGIN_NOISE";
  }
  if (/^\d{8,}$/.test(text) && region !== "content") return "BARCODE";
  return "NON_SEMANTIC_BACK_MATTER";
}

function dispositionFor(span, assignment, anchorSpanIds, standalone) {
  if (standalone) return standalone.finalDisposition;
  if (anchorSpanIds.has(span.spanId)) return "STRUCTURAL_ANCHOR";
  if (assignment?.assignedOwnerType === "MARK_ALLOCATION") return "MARK_METADATA";
  if (assignment?.assignedOwnerType === "RESPONSE_AREA") return "RESPONSE_AREA";
  if (assignment?.assignedOwnerType === "EXCLUDED_PAGE_MATERIAL") {
    return "OTHER_EXCLUDED";
  }
  if (assignment?.classification === "QUESTION_SEMANTIC_TEXT"
    && assignment?.questionId) return "SEMANTIC";
  return "OTHER_EXCLUDED";
}

function auditPaperSourceSpans({
  paperId,
  sourceSpans,
  visualLines,
  ownershipAssignments,
  anchors,
}) {
  const lineById = new Map(visualLines.map((line) => [line.visualLineId, line]));
  const standaloneByLine = new Map();
  for (const line of visualLines) {
    const classification = classifyStandaloneVisualLine(line);
    if (classification) standaloneByLine.set(line.visualLineId, classification);
  }
  const assignmentBySpan = new Map(
    ownershipAssignments.map((assignment) => [assignment.spanId, assignment]),
  );
  const anchorSpanIds = new Set(
    anchors.flatMap((anchor) => anchor.sourceSpanIds || [anchor.sourceSpanId])
      .filter(Boolean),
  );
  const records = sourceSpans.map((span) => {
    const assignment = assignmentBySpan.get(span.spanId) || null;
    const line = lineById.get(span.visualLineId) || null;
    const standalone = standaloneByLine.get(span.visualLineId) || null;
    const finalDisposition = dispositionFor(
      span,
      assignment,
      anchorSpanIds,
      standalone,
    );
    if (!FINAL_DISPOSITIONS.has(finalDisposition)) {
      throw new Error(`Invalid final disposition for ${span.spanId}.`);
    }
    const classification = standalone?.classification
      || (finalDisposition === "OTHER_EXCLUDED"
        ? inferExcludedType(span, assignment)
        : finalDisposition);
    return {
      spanId: span.spanId,
      paperId,
      page: span.page,
      visualLineId: span.visualLineId || null,
      visualOrder: line?.visualOrder ?? null,
      text: span.text,
      previousClassification: assignment?.classification || span.classification || null,
      previousOwnerType: assignment?.assignedOwnerType || null,
      previousQuestionId: assignment?.questionId || null,
      classification,
      finalDisposition,
      reasonCode: standalone?.reasonCode || (
        finalDisposition === "OTHER_EXCLUDED"
          ? "EXISTING_EXCLUDED_OR_UNOWNED_MATERIAL"
          : "PRESERVED_EXISTING_CANONICAL_DISPOSITION"
      ),
      geometry: {
        bbox: span.bbox || null,
        regionType: span.regionType || null,
        sourceRegionType: span.sourceRegionType || null,
      },
    };
  });
  const excludedSpanIds = records
    .filter((record) => record.finalDisposition === "NON_SEMANTIC_BACK_MATTER")
    .map((record) => record.spanId);
  const overlap = records.filter((record) =>
    record.finalDisposition === "NON_SEMANTIC_BACK_MATTER"
    && ["SEMANTIC", "STRUCTURAL_ANCHOR", "MARK_METADATA", "RESPONSE_AREA"]
      .includes(record.finalDisposition));
  return {
    paperId,
    sourceSpanCount: records.length,
    classifiedVisualLineCount: standaloneByLine.size,
    excludedSpanIds,
    overlapCount: overlap.length,
    records,
  };
}

function rebuildCanonicalRecord(record, sourceSpans, excludedSpanIds) {
  const excluded = new Set(excludedSpanIds);
  const anchorSpans = new Set(record.anchorSpanIds || []);
  const spanById = new Map(sourceSpans.map((span) => [span.spanId, span]));
  const semanticSpanIds = (record.semanticSpanIds || [])
    .filter((spanId) => !excluded.has(spanId));
  const canonicalText = compactText(semanticSpanIds
    .map((spanId) => spanById.get(spanId))
    .filter((span) => span && !anchorSpans.has(span.spanId))
    .sort((left, right) => left.globalOrder - right.globalOrder
      || left.tokenIndex - right.tokenIndex)
    .map((span) => span.text)
    .join(" "));
  return {
    ...record,
    semanticSpanIds,
    excludedSpanIds: [...new Set([
      ...(record.excludedSpanIds || []),
      ...(record.sourceSpanIds || []).filter((spanId) => excluded.has(spanId)),
    ])],
    canonicalText,
  };
}

module.exports = {
  BACK_MATTER_TYPES,
  FINAL_DISPOSITIONS,
  auditPaperSourceSpans,
  classifyStandaloneVisualLine,
  rebuildCanonicalRecord,
};

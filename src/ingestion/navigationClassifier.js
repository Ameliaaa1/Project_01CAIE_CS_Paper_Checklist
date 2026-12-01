"use strict";

const PAGE_NAVIGATION_PATTERN =
  /^\s*question\s+\d+[a-z]?\s+(?:begins|starts)\s+on\s+page\s+\d+\s*[.:]?\s*$/i;
const SECTION_NAVIGATION_PATTERN =
  /^\s*section\s+[a-z]\s+(?:begins|starts)\s+on\s+page\s+\d+\s*[.:]?\s*$/i;
const SECTION_HEADING_PATTERN = /^\s*section\s+[a-z]\s*[.:]?\s*$/i;

function normalizeNavigationCandidate(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.:])/g, "$1")
    .trim();
}

function classifyNavigationLine(input = {}) {
  const text = normalizeNavigationCandidate(input.text);
  const isolated = input.lineIsolation !== false;
  if (!isolated || !text) return semanticResult(text);

  if (PAGE_NAVIGATION_PATTERN.test(text)) {
    return structuralResult("PAGE_NAVIGATION", text);
  }
  if (SECTION_NAVIGATION_PATTERN.test(text)) {
    return structuralResult("SECTION_NAVIGATION", text);
  }
  if (SECTION_HEADING_PATTERN.test(text)
    && (input.structuralRole === "SECTION_BOUNDARY"
      || input.pagePosition === "TOP"
      || input.neighboringQuestionMarker === true)) {
    return structuralResult("SECTION_HEADING", text);
  }
  return semanticResult(text);
}

function stripNavigationSemanticText(value) {
  let text = String(value || "").replace(/\s+/g, " ").trim();
  const exclusions = [];
  const patterns = [{
    classification: "PAGE_NAVIGATION",
    pattern: /\bQuestion\s+\d+[a-z]?\s+(?:begins|starts)\s+on\s+page\s+\d+\s*[.:]?/gi,
  }, {
    classification: "SECTION_NAVIGATION",
    pattern: /\bSection\s+[A-Z]\s+(?:begins|starts)\s+on\s+page\s+\d+\s*[.:]?/gi,
  }];
  for (const { classification, pattern } of patterns) {
    text = text.replace(pattern, (match) => {
      exclusions.push({
        classification,
        text: normalizeNavigationCandidate(match),
      });
      return " ";
    });
  }
  text = text.replace(/^\s*Section\s+[A-Z]\s*[.:]?\s*/i, (match) => {
    exclusions.push({
      classification: "SECTION_HEADING",
      text: normalizeNavigationCandidate(match),
    });
    return "";
  });
  text = text.replace(/\s+Section\s+[A-Z]\s*[.:]?\s*$/i, (match) => {
    exclusions.push({
      classification: "SECTION_HEADING",
      text: normalizeNavigationCandidate(match),
    });
    return "";
  });
  return {
    text: text.replace(/\s+/g, " ").trim(),
    exclusions,
  };
}

function structuralResult(classification, text) {
  return {
    classification,
    normalizedText: text,
    semanticAdmission: false,
    structuralEvidence: true,
  };
}

function semanticResult(text) {
  return {
    classification: "QUESTION_SEMANTIC_TEXT",
    normalizedText: text,
    semanticAdmission: true,
    structuralEvidence: false,
  };
}

module.exports = {
  PAGE_NAVIGATION_PATTERN,
  SECTION_HEADING_PATTERN,
  SECTION_NAVIGATION_PATTERN,
  classifyNavigationLine,
  normalizeNavigationCandidate,
  stripNavigationSemanticText,
};

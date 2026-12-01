"use strict";

function normalizeRetrievalText(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyVisualDependency(text) {
  const value = String(text || "").toLowerCase();
  const categories = [];
  if (/table|database|field|record|grid/.test(value)) categories.push("TABLE");
  if (/diagram|draw|image|figure|photograph|screenshot/.test(value)) categories.push("DIAGRAM_OR_IMAGE");
  if (/logic gate|truth table|boolean expression|circuit|xor|nand|nor/.test(value)) categories.push("LOGIC_OR_CIRCUIT");
  if (/flowchart|flow chart/.test(value)) categories.push("FLOWCHART");
  if (/graph|chart|plot/.test(value)) categories.push("GRAPH");
  if (/code|program|pseudocode|algorithm/.test(value)) categories.push("CODE_OR_PSEUDOCODE");
  return [...new Set(categories)];
}

function classifyQuestionText(entry, knownFindings = []) {
  const text = String(entry.question || "");
  const findings = [...knownFindings];
  if (!text.trim()) findings.push("QUESTION_TEXT_MISSING");
  if (/[\u0000-\u001f\u007f]/.test(text)) findings.push("CONTROL_CHARACTER_PRESENT");
  return { qualityCodes: [...new Set(findings.length ? findings : ["QUESTION_TEXT_OK"])], visualDependency: classifyVisualDependency(`${text} ${entry.answer || ""}`) };
}

module.exports = { normalizeRetrievalText, classifyVisualDependency, classifyQuestionText };

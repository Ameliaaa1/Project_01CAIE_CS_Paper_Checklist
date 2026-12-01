const STRUCTURAL_LABEL_PREFIX = /^(\s*)((?:\([a-z]\)|\([ivxlcdm]+\)|\([A-Z]\))(?:\s*(?:\([a-z]\)|\([ivxlcdm]+\)|\([A-Z]\)))*)\s*/u;

function normalizeQuestionText(value, options = {}) {
  const original = String(value || "");
  const match = original.match(STRUCTURAL_LABEL_PREFIX);
  if (!match) return unchanged(original);
  const candidate = compactLabel(match[2]);
  const allowed = structuralLabelCandidates(options);
  const matchesMetadata = allowed.has(candidate)
    || [...allowed].some((label) => candidate.startsWith(label) && candidate.length > label.length);
  if (!matchesMetadata) return unchanged(original);
  const text = original.slice(match[0].length).trimStart();
  return {
    text,
    changed: text !== original,
    removedLabel: match[2].replace(/\s+/g, ""),
    contentStatus: text ? "PRESENT" : "LABEL_ONLY_SOURCE",
    original
  };
}

function normalizeQuestionLayoutBlocks(blocks, options = {}) {
  if (!Array.isArray(blocks)) return { blocks: [], changed: false, removedLabel: null };
  let changed = false;
  let removedLabel = null;
  const normalized = blocks.map((block) => ({ ...block }));
  for (const block of normalized) {
    if (changed || typeof block.text !== "string") continue;
    const result = normalizeQuestionText(block.text, options);
    if (!result.changed) continue;
    block.text = result.text;
    changed = true;
    removedLabel = result.removedLabel;
  }
  return { blocks: normalized, changed, removedLabel };
}

function textStartsWithStructuralLabel(value) {
  return STRUCTURAL_LABEL_PREFIX.test(String(value || ""));
}

function structuralLabelCandidates(options = {}) {
  const candidates = new Set();
  const normalized = compactLabel(options.normalizedLabel || options.label);
  const raw = compactLabel(options.rawLabelText);
  if (normalized) {
    candidates.add(normalized);
    const first = normalized.match(/^\([^)]+\)/)?.[0];
    const terminal = normalized.match(/\([^)]+\)$/)?.[0];
    if (first) candidates.add(first);
    if (terminal) candidates.add(terminal);
  }
  if (raw) candidates.add(raw);
  return candidates;
}

function compactLabel(value) {
  return String(value || "").replace(/\s+/g, "").toLowerCase();
}

function unchanged(original) {
  return { text: original, changed: false, removedLabel: null, contentStatus: original ? "PRESENT" : "MISSING", original };
}

module.exports = {
  STRUCTURAL_LABEL_PREFIX,
  normalizeQuestionLayoutBlocks,
  normalizeQuestionText,
  structuralLabelCandidates,
  textStartsWithStructuralLabel
};

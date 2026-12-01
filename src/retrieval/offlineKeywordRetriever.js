"use strict";

function normalize(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokens(value) {
  return [...new Set(normalize(value).split(/\s+/).filter((token) => token.length > 1))];
}

function prepare(record) {
  const body = [
    record.content?.questionText,
    record.content?.markSchemeText,
    record.metadata?.topic,
    ...(record.metadata?.knowledgePoints || [])
  ].join(" ");
  return { record, normalized: normalize(body), tokens: tokens(body) };
}

function score(prepared, query) {
  const queryText = normalize(query);
  const queryTokens = tokens(query);
  if (!queryTokens.length) return 0;
  const exactPhrase = prepared.normalized.includes(queryText) ? 20 : 0;
  const tokenScore = queryTokens.reduce((total, token) => {
    if (prepared.tokens.includes(token)) return total + 5;
    if (prepared.tokens.some((candidate) => candidate.includes(token) || token.includes(candidate))) return total + 2;
    return total;
  }, 0);
  return exactPhrase + tokenScore;
}

function retrieve(records, query, options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 10;
  const filters = options.filters || {};
  return records
    .filter((record) => !filters.syllabusId || record.identity.syllabusId === filters.syllabusId)
    .filter((record) => !filters.component || record.identity.component === filters.component)
    .map(prepare)
    .map((item) => ({ record: item.record, score: score(item, query) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.record.identity.questionId.localeCompare(right.record.identity.questionId))
    .slice(0, limit)
    .map((item, index) => ({ rank: index + 1, score: item.score, questionId: item.record.identity.questionId, record: item.record }));
}

module.exports = { normalize, tokens, prepare, score, retrieve };

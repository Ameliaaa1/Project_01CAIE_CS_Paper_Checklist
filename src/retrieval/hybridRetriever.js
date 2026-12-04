"use strict";

const STOP = new Set([
  "a", "an", "are", "as", "be", "by", "does", "for", "from", "give", "how", "in",
  "is", "of", "please", "state", "the", "to", "was", "what", "which", "with", "would",
]);
const METHODS = new Set(["bm25", "vector", "hybrid"]);
const IDENTITY_FILTERS = new Set(["syllabusCode", "syllabusId", "year", "session", "component", "paperId", "questionId"]);
const CONFIG = Object.freeze({ k1: 1.2, b: 0.75, fusionConstant: 60 });

function tokenize(value) {
  return (String(value || "").normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [])
    .filter(term => !STOP.has(term));
}

function frequencies(text) {
  const counts = new Map();
  for (const token of tokenize(text)) counts.set(token, (counts.get(token) || 0) + 1);
  return counts;
}

function matches(record, filters) {
  const root = record.content.subQuestionStructure[0];
  return Object.entries(filters).every(([key, value]) => {
    if (key === "paperNumber") return record.identity.component[0] === String(value);
    if (key === "minMarks") return Number.isInteger(root?.marks) && root.marks >= value;
    if (!IDENTITY_FILTERS.has(key)) throw new Error(`Unknown retrieval filter: ${key}`);
    return record.identity[key] === value;
  });
}

function ranked(items) {
  return items.sort((one, two) => two.score - one.score || (one.questionId < two.questionId ? -1 : 1));
}

function buildHybridRetriever(records) {
  const df = new Map();
  const ids = new Set();
  const documents = records.map(record => {
    const questionId = record.identity.questionId;
    if (ids.has(questionId)) throw new Error(`Duplicate retrieval document: ${questionId}`);
    ids.add(questionId);
    const prompt = frequencies(record.content.questionText);
    const answer = frequencies(record.content.markSchemeText);
    const terms = new Map(prompt);
    // Keep original MS in the record. Its longer rubric text provides a
    // supplementary ranking signal without dominating the question vocabulary.
    for (const [term, count] of answer) terms.set(term, (terms.get(term) || 0) + .35 * count);
    for (const term of terms.keys()) df.set(term, (df.get(term) || 0) + 1);
    return { record, questionId, terms, length: [...terms.values()].reduce((sum, count) => sum + count, 0) };
  });
  const size = documents.length;
  const average = documents.reduce((sum, doc) => sum + doc.length, 0) / (size || 1) || 1;
  const vectorWeight = term => Math.log((size + 1) / ((df.get(term) || 0) + 1)) + 1;
  const bm25Weight = term => Math.log1p((size - df.get(term) + .5) / (df.get(term) + .5));
  const norm = vector => Math.sqrt([...vector.values()].reduce((sum, value) => sum + value ** 2, 0));
  for (const doc of documents) {
    doc.vector = new Map([...doc.terms].map(([term, tf]) => [term, Math.log1p(tf) * vectorWeight(term)]));
    doc.norm = norm(doc.vector);
  }

  function search(query, { filters = {}, limit = 10, algorithm = "hybrid" } = {}) {
    if (!METHODS.has(algorithm) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("Unknown retrieval method or invalid result limit");
    }
    for (const [key, value] of Object.entries(filters)) {
      if (!IDENTITY_FILTERS.has(key) && key !== "paperNumber" && key !== "minMarks") {
        throw new Error(`Unknown retrieval filter: ${key}`);
      }
      if (key === "minMarks" && (!Number.isInteger(value) || value < 0)) throw new Error("Invalid marks filter");
    }
    const queryTerms = frequencies(query);
    const vector = new Map([...queryTerms].map(([term, tf]) => [term, Math.log1p(tf) * vectorWeight(term)]));
    const queryNorm = norm(vector);
    if (!queryNorm) return [];
    const scored = [];
    for (const doc of documents) {
      if (!matches(doc.record, filters)) continue;
      let bm25 = 0;
      let dot = 0;
      const lengthWeight = CONFIG.k1 * (1 - CONFIG.b + CONFIG.b * doc.length / average);
      for (const [term, count] of queryTerms) {
        const tf = doc.terms.get(term);
        if (!tf) continue;
        bm25 += bm25Weight(term) * (tf * (CONFIG.k1 + 1) / (tf + lengthWeight)) * Math.log1p(count);
        dot += vector.get(term) * doc.vector.get(term);
      }
      if (bm25 && dot) scored.push({ questionId: doc.questionId, bm25, vector: dot / (doc.norm * queryNorm) });
    }

    let results;
    if (algorithm === "hybrid") {
      const fusion = new Map();
      for (const method of ["bm25", "vector"]) {
        ranked(scored.map(row => ({ questionId: row.questionId, score: row[method] }))).forEach(({ questionId }, index) => {
          fusion.set(questionId, (fusion.get(questionId) || 0) + 1 / (CONFIG.fusionConstant + index + 1));
        });
      }
      results = [...fusion].map(([questionId, score]) => ({ questionId, score }));
    } else {
      results = scored.map(row => ({ questionId: row.questionId, score: row[algorithm] }));
    }
    return ranked(results).slice(0, limit).map((row, index) => ({ ...row, rank: index + 1 }));
  }

  return { search };
}
module.exports = { buildHybridRetriever, tokenize, CONFIG };

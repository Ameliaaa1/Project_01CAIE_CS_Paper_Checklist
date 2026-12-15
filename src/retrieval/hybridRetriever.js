"use strict";

const { createQueryVocabulary } = require("./queryVocabulary");

const STOP = new Set([
  "a", "an", "are", "as", "be", "by", "does", "for", "from", "give", "how", "in",
  "is", "of", "please", "state", "the", "to", "was", "what", "which", "with", "would",
]);
const METHODS = new Set(["bm25", "vector", "hybrid"]);
const IDENTITY_FILTERS = new Set(["syllabusCode", "syllabusId", "year", "session", "component", "paperId", "questionId"]);
const COLLECTION_FILTERS = new Set(["paperNumbers", "syllabusIds"]);
const INDEX_FORMAT = "PAPERLENS_LOCAL_SPARSE_INDEX_1";
const CONFIG = Object.freeze({ k1: 1.2, b: 0.75, fusionConstant: 60 });
const DISCOVERY_FILLER = new Set(["about", "and", "any", "can", "find", "no", "or", "s", "such"]);
const MIN_DISCOVERY_COSINE = 0.025;
const MIN_SINGLE_TERM_COSINE = 0.04;

function tokenize(value) {
  return (String(value || "").normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [])
    .filter(term => !STOP.has(term));
}

// A phrase in the prompt is stronger evidence than isolated matches.
// Use the closest occurrence, so repetition cannot multiply the bonus.
function phraseBoost(text, pair, terms) {
  const words = tokenize(text);
  let boost = 1;
  for (let i = 1; i < words.length; i++) {
    if (words[i - 1] !== pair[0] || words[i] !== pair[1]) continue;
    if (terms.some(term => !pair.includes(term) && (term === words[i - 2] || term === words[i + 1]))) return 2;
    boost = 1.5;
  }
  return boost;
}

function frequencies(text) {
  const counts = new Map();
  for (const token of tokenize(text)) counts.set(token, (counts.get(token) || 0) + 1);
  return counts;
}

function matches(record, filters, studyPaperNumber) {
  const paper = studyPaperNumber == null ? record.identity.component?.[0] : String(studyPaperNumber);
  const root = record.content.subQuestionStructure[0];
  return Object.entries(filters).every(([key, value]) => {
    if (key === "paperNumber") return paper === String(value);
    if (key === "paperNumbers") return value.some(number => paper === String(number));
    if (key === "syllabusIds") return value.includes(record.identity.syllabusId);
    if (key === "minMarks") return Number.isInteger(root?.marks) && root.marks >= value;
    if (!IDENTITY_FILTERS.has(key)) throw new Error(`Unknown retrieval filter: ${key}`);
    return record.identity[key] === value;
  });
}

function topicWordBase(term, vocabulary) {
  // Confine this to common English inflections with a corpus-attested base.
  if (term.length < 5) return term;
  const ending = term.match(/^(.{3,}?)(ies|ied|ing|ed|es|s)$/u);
  if (!ending) return term;
  const [, stem, suffix] = ending;
  const variants = {
    ies: [stem + "y"], ied: [stem + "y"],
    ing: [stem, stem + "e"], ed: [stem, stem + "e"],
    es: [stem, stem + "e"], s: [stem],
  }[suffix];
  // A corpus can contain both inflections without the infinitive. Use
  // the same attested representative whichever form the learner typed.
  if (suffix === "ing" || suffix === "ed") variants.push(stem + "ing", stem + "ed");
  return variants.find(variant => vocabulary.has(variant)) || term;
}

function ranked(items) {
  return items.sort((one, two) => two.score - one.score || (one.questionId < two.questionId ? -1 : 1));
}

function validateFilters(filters) {
  for (const [key, value] of Object.entries(filters)) {
    if (!IDENTITY_FILTERS.has(key) && !COLLECTION_FILTERS.has(key) && key !== "paperNumber" && key !== "minMarks") {
      throw new Error(`Unknown retrieval filter: ${key}`);
    }
    if (key === "minMarks" && (!Number.isInteger(value) || value < 0)) throw new Error("Invalid marks filter");
    if (COLLECTION_FILTERS.has(key) && (!Array.isArray(value) || value.some(item =>
      key === "paperNumbers" ? !/^[1-4]$/.test(String(item)) : typeof item !== "string" || !item
    ))) throw new Error(`Invalid collection filter: ${key}`);
  }
}

function buildHybridRetriever(records, { savedIndex } = {}) {
  if (savedIndex && (savedIndex.format !== INDEX_FORMAT || savedIndex.documents.length !== records.length)) {
    throw new Error("Invalid persisted sparse retrieval index");
  }
  const df = new Map(savedIndex?.documentFrequency);
  const ids = new Set();
  const documents = records.map((record, index) => {
    const questionId = record.identity.questionId;
    if (ids.has(questionId)) throw new Error(`Duplicate retrieval document: ${questionId}`);
    ids.add(questionId);
    if (savedIndex) {
      const saved = savedIndex.documents[index];
      if (saved.questionId !== questionId) throw new Error(`Persisted sparse retrieval identity mismatch: ${questionId}`);
      return { record, questionId, terms: new Map(saved.terms), length: saved.length,
        vector: new Map(saved.vector), norm: saved.norm };
    }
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
  if (!savedIndex) for (const doc of documents) {
    doc.vector = new Map([...doc.terms].map(([term, tf]) => [term, Math.log1p(tf) * vectorWeight(term)]));
    doc.norm = norm(doc.vector);
  }

  const topicWordForms = new Map();
  for (const term of df.keys()) {
    const base = topicWordBase(term, df);
    const forms = topicWordForms.get(base) || [];
    forms.push(term);
    topicWordForms.set(base, forms);
  }

  let discoveryVocabulary;

  function distinctiveTopicTerm(terms) {
    // In a longer instruction an isolated word may be rarer than the
    // topic. Only use neighbours seen together in the corpus for ranking.
    const adjacent = terms.length > 3 && terms.slice(1).map((word, i) =>
      discoveryVocabulary.attested(terms[i] + " " + word));
    const evidence = terms.map((term, index) => {
      const base = topicWordBase(term, df);
      const forms = topicWordForms.get(base) || [term];
      const frequency = Math.max(...forms.map(form => df.get(form) || 0));
      return { term, index, base, forms, frequency };
    }).filter(({ index }) => !adjacent || adjacent[index - 1] || adjacent[index])
      .sort((left, right) => left.frequency - right.frequency);
    const [candidate, next] = evidence;
    // Prioritize an attested term only if it occurs in no more than half
    // as many records as the next least frequent term.
    if (!next || !candidate.frequency || candidate.frequency * 2 > next.frequency) return null;
    if (Math.abs(candidate.index - next.index) === 1) {
      const pair = candidate.index < next.index ? [candidate.base, next.base] : [next.base, candidate.base];
      if (discoveryVocabulary.attested(pair.join(" "))) return { ...candidate, pair, partnerForms: next.forms };
    }
    return candidate;
  }

  function rank(query, { filters = {}, limit = 10, algorithm = "hybrid", excludeQuestionIds, matchPlural = false } = {}, discovery = false, { groups = [], corrections = [], concept } = {}) {
    if (!METHODS.has(algorithm) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("Unknown retrieval method or invalid result limit");
    }
    validateFilters(filters);
    const queryTerms = frequencies(query);
    const meaningfulTerms = discovery ? [...queryTerms.keys()].filter(term =>
      !DISCOVERY_FILLER.has(term) && /\p{L}/u.test(term)) : [];
    const compactTopic = meaningfulTerms.length === 2 || meaningfulTerms.length === 3;
    const topicAliases = new Map();
    if (meaningfulTerms.length === 2) {
      const [first, second] = meaningfulTerms.map(term => topicWordBase(term, df));
      if (first !== second) {
        for (const [index, base] of [first, second].entries()) {
          const term = meaningfulTerms[index];
          topicAliases.set(term, (topicWordForms.get(base) || []).filter(form => form !== term));
        }
      }
    }
    // Finder tasks can contain a plural topic in a long instruction.
    // Accept only singular forms present in the same corpus vocabulary.
    if (matchPlural && meaningfulTerms.length > 3) {
      for (const term of meaningfulTerms) {
        if (!term.endsWith("s")) continue;
        const base = topicWordBase(term, df);
        if (base !== term) topicAliases.set(term, [base]);
      }
    }
    const topic = meaningfulTerms.length >= 2 ? distinctiveTopicTerm(meaningfulTerms) : null;
    const distinctiveTerm = meaningfulTerms.length === 3 ? topic : null;
    if (distinctiveTerm) {
      topicAliases.set(distinctiveTerm.term, distinctiveTerm.forms.filter(form => form !== distinctiveTerm.term));
    }
    for (const { canonical, variants } of groups) {
      for (const term of tokenize(canonical)) {
        const forms = new Set(topicAliases.get(term));
        for (const variant of variants) {
          for (const alternate of tokenize(variant)) {
            if (alternate !== term && df.has(alternate)) forms.add(alternate);
          }
        }
        topicAliases.set(term, [...forms]);
      }
    }
    // In a longer query, a term seen in only one document is weak evidence
    // of syllabus vocabulary because it may be an incidental name or literal.
    const minimumDocumentFrequency = meaningfulTerms.length >= 4 ? 2 : 1;
    const queryRecognized = !discovery || (meaningfulTerms.length > 0 &&
      groups.every(group => group.variants.length) &&
      meaningfulTerms.filter(term =>
        (df.get(term) || 0) >= minimumDocumentFrequency || topicAliases.get(term)?.length).length >=
        Math.ceil(meaningfulTerms.length * 2 / 3));
    if (!queryRecognized) return { hits: [], total: 0, queryRecognized };
    const minimumOverlap = Math.ceil(meaningfulTerms.length / 4);
    const correctedTerms = new Set(corrections.flatMap(tokenize));
    const queryWeight = term => correctedTerms.has(term) ? .75 : 1;
    const vector = new Map([...queryTerms].map(([term, tf]) => [
      term, Math.log1p(tf) * vectorWeight(term) * queryWeight(term)
    ]));
    const queryNorm = norm(vector);
    if (!queryNorm) return { hits: [], total: 0, queryRecognized };
    const termInDocument = (doc, term) => doc.terms.has(term) ? term
      : topicAliases.get(term)?.find(form => doc.terms.has(form));
    const distinctiveMatches = new Set();
    let phraseCoverage = 0;
    const scored = [];
    for (const doc of documents) {
      if (excludeQuestionIds?.has(doc.questionId) || !matches(doc.record, filters, doc.record.studyPaperNumber)) continue;
      let bm25 = 0;
      let dot = 0;
      const lengthWeight = CONFIG.k1 * (1 - CONFIG.b + CONFIG.b * doc.length / average);
      for (const [term, count] of queryTerms) {
        const matchedTerm = termInDocument(doc, term);
        if (!matchedTerm) continue;
        const tf = doc.terms.get(matchedTerm);
        bm25 += bm25Weight(matchedTerm) * (tf * (CONFIG.k1 + 1) / (tf + lengthWeight)) * Math.log1p(count) * queryWeight(term);
        dot += vector.get(term) * doc.vector.get(matchedTerm);
      }
      if (!bm25 || !dot) continue;
      const cosine = dot / (doc.norm * queryNorm);
      if (discovery) {
        if ((groups.length || concept) && !discoveryVocabulary.matchesGroups(doc.record, groups, concept)) continue;
        const overlap = meaningfulTerms.filter(term => termInDocument(doc, term)).length;
        // A single shared term cannot establish a compact multiword topic.
        if (!overlap || (compactTopic && overlap < 2) || cosine < MIN_DISCOVERY_COSINE ||
            (overlap < minimumOverlap && cosine < MIN_SINGLE_TERM_COSINE)) continue;

        if (topic && termInDocument(doc, topic.term)) {
          if (distinctiveTerm) distinctiveMatches.add(doc.questionId);
          if (topic.partnerForms) {
            const paired = topic.partnerForms.some(form => termInDocument(doc, form));
            phraseCoverage = Math.max(phraseCoverage, paired ? 2 : 1);
          }
        }
      }
      const boost = topic?.pair ? phraseBoost(doc.record.content.questionText, topic.pair, meaningfulTerms) : 1;
      scored.push({ questionId: doc.questionId, bm25: bm25 * boost, vector: cosine * boost });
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
    const ordered = ranked(results);
    // If the distinctive word only occurred without its partner, keep
    // these partial matches in ranked suggestions.
    const primary = [], related = [];
    for (const row of ordered) {
      const weak = phraseCoverage === 1 || (distinctiveMatches.size && !distinctiveMatches.has(row.questionId));
      (weak ? related : primary).push(row);
    }
    return {
      hits: primary.slice(0, limit).map((row, index) => ({ ...row, rank: index + 1 })),
      relatedHits: related.slice(0, Math.min(8, limit)),
      total: primary.length,
      queryRecognized,
    };
  }

  function search(query, options) {
    return rank(query, options).hits;
  }

  function discover(query, options) {
    discoveryVocabulary ??= createQueryVocabulary(df, records);
    const resolved = discoveryVocabulary.resolve(query);
    return {
      ...rank(resolved.query, options, true, resolved),
      ...(resolved.changed && { resolvedQuery: resolved.query }),
      ...((resolved.groups.length || resolved.concept) && { groupBound: true }),
    };
  }

  function saveIndex() {
    return {
      format: INDEX_FORMAT,
      documentFrequency: [...df],
      documents: documents.map(({ questionId, terms, length, vector, norm: magnitude }) =>
        ({ questionId, terms: [...terms], length, vector: [...vector], norm: magnitude })),
    };
  }

  // Only use corpus-attested, uncommon terms to locate an otherwise
  // unanchored result. The signal must never affect rank or admission.
  function scopeClues(terms) {
    const clues = new Set();
    for (const term of terms) {
      if (DISCOVERY_FILLER.has(term) || !/^\p{L}{4,}$/u.test(term)) continue;
      const base = topicWordBase(term, df);
      if (df.has(base) && df.get(base) <= size / 10) clues.add(base);
    }
    return text => new Set(tokenize(text).map(term => topicWordBase(term, df))
      .filter(term => clues.has(term))).size;
  }

  return { search, discover, saveIndex, scopeClues };
}

module.exports = { buildHybridRetriever, tokenize, validateFilters, matches, CONFIG };

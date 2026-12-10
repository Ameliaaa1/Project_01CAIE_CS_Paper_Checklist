"use strict";

// Query vocabulary stays separate from the signed sparse and section indexes.
const TOPIC_GROUPS = [
  ["karnaugh map", "karnaugh maps", "k map", "k maps", "kmap", "kmaps"],
  ["flip flop", "flip flops", "flipflop", "flipflops"],
  ["truth table", "truth tables", "truthtable", "truthtables"],
  ["pseudocode", "pseudo code"],
  ["two s complement", "twos complement", "2s complement", "two complement"],
];

function normalizeTopicText(value) {
  return String(value || "").normalize("NFKC").toLowerCase()
    .replace(/[-‐‑'’]/gu, " ")
    .replace(/[^\p{L}\p{N}_\s]+/gu, " . ")
    .replace(/\s+/gu, " ").trim();
}

function compact(term) {
  return term.replaceAll(" ", "");
}

function phrasePresent(text, phrase) {
  return text.includes(` ${phrase} `);
}

function oneEdit(left, right) {
  if (left === right || Math.abs(left.length - right.length) > 1) return false;
  if (left.length > right.length) return oneEdit(right, left);
  let offset = 0;
  while (left[offset] === right[offset]) offset++;
  const tail = left.slice(offset + 1);
  if (left.length < right.length) return left.slice(offset) === right.slice(offset + 1);
  return tail === right.slice(offset + 1) ||
    (left[offset] === right[offset + 1] && left[offset + 1] === right[offset] &&
      left.slice(offset + 2) === right.slice(offset + 2));
}

function createQueryVocabulary(df, documents, getTexts = document => [
  document.content.questionText, document.content.markSchemeText
]) {
  const sources = new Map();
  const seenPhrases = new Map();
  const aliases = new Map(TOPIC_GROUPS.flatMap(group => group.map(phrase => [phrase, group])));
  const editAliases = new Map(TOPIC_GROUPS.flatMap(group => group.map(phrase => [compact(phrase), group])));
  const wordLengths = new Map();
  for (const word of df.keys()) {
    if (word.length < 3 || !/^\p{L}[\p{L}\p{N}]*$/u.test(word)) continue;
    if (!wordLengths.has(word.length)) wordLengths.set(word.length, []);
    wordLengths.get(word.length).push(word);
  }

  function texts(document) {
    if (!sources.has(document)) {
      sources.set(document, getTexts(document).filter(Boolean).map(value => ` ${normalizeTopicText(value)} `));
    }
    return sources.get(document);
  }

  function attested(phrase) {
    if (!seenPhrases.has(phrase)) {
      const termsExist = phrase.split(" ").every(term => df.has(term));
      seenPhrases.set(phrase, termsExist && documents.some(document =>
        texts(document).some(source => phrasePresent(source, phrase))));
    }
    return seenPhrases.get(phrase);
  }

  function alternate(token) {
    const joined = compact(token);
    if (joined.length < 4 || !/^\p{L}[\p{L}\p{N}]*$/u.test(joined)) return null;
    if (token.includes(" ")) {
      if (df.has(joined)) return { group: [token, joined] };
    } else if (df.has(token)) {
      return null;
    } else {
      const splits = [];
      for (let i = 2; i < joined.length - 1; i++) {
        const phrase = `${joined.slice(0, i)} ${joined.slice(i)}`;
        if (attested(phrase)) splits.push(phrase);
      }
      if (splits.length === 1) return { group: [splits[0], joined] };
      if (splits.length > 1) return null;
    }

    const edits = new Set();
    for (const [alias, group] of editAliases) {
      if (oneEdit(joined, alias) && group.some(attested)) edits.add(group);
    }
    for (let length = joined.length - 1; length <= joined.length + 1; length++) {
      for (const word of wordLengths.get(length) || []) {
        if (oneEdit(joined, word)) edits.add(aliases.get(word) || word);
      }
    }
    if (edits.size !== 1) return null;
    const [corrected] = edits;
    return Array.isArray(corrected) ? { group: corrected, corrected: true } : { word: corrected, corrected: true };
  }

  function resolve(value) {
    const tokens = String(value || "").normalize("NFKC").toLowerCase()
      .match(/[\p{L}\p{N}_]+(?:[-‐‑'’][\p{L}\p{N}_]+)*/gu) || [];
    const terms = [];
    const groups = [];
    const corrections = [];
    let changed = false;
    for (let i = 0; i < tokens.length; i++) {
      let match;
      for (let width = Math.min(3, tokens.length - i); width > 0; width--) {
        const phrase = normalizeTopicText(tokens.slice(i, i + width).join(" "));
        const group = aliases.get(phrase);
        if (!group) continue;
        match = { group, width };
        break;
      }
      const token = normalizeTopicText(tokens[i]);
      match ??= alternate(token);
      if (!match) {
        terms.push(tokens[i]);
        continue;
      }
      if (match.corrected) corrections.push(match.group?.[0] || match.word);
      if (match.group) {
        const [canonical] = match.group;
        const variants = match.group.filter(attested);
        groups.push({ canonical, variants });
        terms.push(canonical);
      } else {
        terms.push(match.word);
      }
      changed = true;
      i += (match.width || 1) - 1;
    }
    return { query: changed ? terms.join(" ") : value, groups, corrections, changed };
  }

  function matchesGroups(document, groups) {
    return groups.every(({ variants }) => variants.some(phrase =>
      texts(document).some(source => phrasePresent(source, phrase))));
  }

  return { resolve, matchesGroups };
}

module.exports = { createQueryVocabulary, normalizeTopicText };

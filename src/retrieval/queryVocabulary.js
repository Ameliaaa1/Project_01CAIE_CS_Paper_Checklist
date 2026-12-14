"use strict";

// Query vocabulary stays separate from the signed sparse and section indexes.
const TOPIC_GROUPS = [
  ["karnaugh map", "karnaugh maps", "k map", "k maps", "kmap", "kmaps"],
  ["flip flop", "flip flops", "flipflop", "flipflops"],
  ["truth table", "truth tables", "truthtable", "truthtables"],
  ["page table", "page tables"],
  ["shortest job first", "sjf"],
  ["structure chart", "structure charts"],
  ["transition diagram", "transition diagrams"],
  ["pseudocode", "pseudo code"],
  ["optical character recognition", "ocr", "optical character reader", "optical character readers",
    "optical character recogniser", "optical character recognisers", "optical character recognizer", "optical character recognizers"],
  ["two s complement", "twos complement", "2s complement", "two complement"],
];

// Generic words such as "bus", "system" and "check" match unrelated
// syllabus topics. Require the named concept or a related domain cue
// in a single question or mark-scheme source. No change to scoring tokens.
const concepts = [
  [/^(?=.*\bunicode\b).*\b(?:encod\w*|character\w*)\b/,
    /\b(?:character sets?|character encoding|unicode (?:character|is|instead|has|represents?|uses?|code|values?|symbols?)|(?:uses?|using|of|with) unicode)\b/],
  [/^(?!.*\b(?:encod\w*|character\w*)\b).*\bunicode\b/, /\bunicode\b/],
  [/^(?!.*\brandom (?:integers?|numbers?)\b).*\b(?:2d|two dimensional) arrays?\b/, /\b(?:2d|two dimensional)\b|\barray\b.{0,80}\b(?:rows?|columns?)\b/],
  [/\b(?:complete|fill in)\b.*\btrace table\b/, /\b(?:complete|fill in|populate)\b.{0,40}\btrace table\b|\bdry run\w*\b/],
  [/\bbinary ?search\b.*\barrays?\b/, /\b(?:binary ?search\w*|linear ?search\w*|mid(?:dle|point|index)?)\b/],
  [/\b(?:push|pop)\b.*\bstack\b/, /\b(?:push|pop)\w*\b/],
  [/\bgraph\b.*\bpaths?\b|\bpaths?\b.*\bgraph\b/, /\b(?:graphs?|edges?|dijkstra\w*|shortest path)\b/],
  [/\btrace\b.*\bcase\b/, /\b(?:case of (?!an? |the )|endcase|case \w+ of)\b/],
  [/\b(?:build|write|create)\b.*\bsubroutine\b.*\breturn\w*\b/, /\b(?:function\s+\w+|returns? (?:a |an |the )?(?:value|result|integer|boolean|real|string|record|index|true|false))\b/],
  [/\bvalidation\b.*\b(?:boundary|invalid|normal)\b/, /\b(?:invalid (?:data|value|input)|abnormal|boundary (?:value|test|data)|test data|test plan|test cases?|validation checks?)\b/],
  [/\blogic (?:gates?|circuits?)\b/, /\b(?:logic|gates?|xor|nand|nor)\b/],
  [/^(?=.*\bram\b)(?=.*\brom\b).*\b(?:compare|versus|vs|differ\w*)\b/,
    /^(?=.*\bram\b)(?=.*\brom\b).*\b(?:volatile|nonvolatile|differences?|both|used for|characteristics?|purposes?|compare)\b/],
  [/\b(?:recomput\w*|recalculat\w*)\b.*\bcheck\w*\b/, /\b(?:check\s?sum|parity|check\s?digits?|recalculat\w*)\b/],
  [/\bhardware address\b/, /\b(?:mac|media access control|hardware address)\b/],
  [/^(?=.*\bsql\b).*\bselect\w*\b/, /\bselect\b.{0,240}\bfrom\b/],
  [/^(?!.*\bselect\w*\b).*\bsql\b/, /\b(?:sql|select\b.{0,80}\bfrom|structured query language)\b/],
  [/\b(?:test|testing)\b.*\brange check\b/, /\b(?:test plan|boundary|abnormal|extreme|range checks? (?:is|on|to|for))\b/],
  [/\bnormali[sz]ing\b.*\bthird normal form\b/, /\b(?:3nf|normal form|normali[sz]\w*)\b/],
  [/\bpseudocode\b.*\bfile operations\b/, /\b(?:openfile|readfile|writefile|closefile|eof|text files?)\b/],

  [/\b(?:peer to peer|client server)\b/, /\b(?:peer|clients? .{0,48}server|servers? .{0,48}client|thin client|thick client)s?\b/],
  [/\b(?:write|writing)\b.*\btext files?\b|\btext files?\b.*\b(?:write|writing)\b/,
    /\b(?:writefile|openfile|closefile|append)\b|\b(?:file|files)\b.{0,90}\bwrit\w*\b|\bwrit\w*\b.{0,90}\bfiles?\b/],
  [/\baddress bus(?:es)?\b/],
  [/\bembedded systems?\b/, /\bembedded\b/],
  [/\bcheck digits?\b/, /\bcheck ?digits?\b/],
  [/\b(?:purpose|structure)\b.*\bip address(?:es)?\b/, /^(?=.*\b(?:ip|ipv[46]|internet protocol)\b).*\b(?:public|private|static|dynamic|network id|host id|subnet\w*|ipv[46])\b/],
  [/^(?!.*\b(?:purpose|structure)\b).*\bip address(?:es)?\b/, /\b(?:ip(?:v[46])?|internet protocol) address(?:es)?\b|\bipv[46]\b/],
  [/\bparity check/, /\bparity\b/],
  [/\bdigital signatures?\b/, /\b(?:digital signatures?|digitally sign\w*|public key|private key)\b/],
  [/\bbubble ?sort\b.*\b(?:swap\w*|neighbou?ring|adjacent)\b/, /\b(?:swap\w*|interchange\w*|adjacent|neighbou?ring)\b/],
  [/^(?!.*\b(?:swap\w*|neighbou?ring|adjacent)\b).*\bbubble ?sort/, /\b(?:bubble ?sort\w*|swap\w*|interchange\w*)\b/],
  [/\bbinary trees?\b/, /\b(?:binary trees?|treenodes?|left(?:child|pointer|node)|right(?:child|pointer|node)|left pointer|right pointer)\b/],
  [/\blinked lists?\b/, /\b(?:linked ?lists?|nextpointer|startpointer|nextnode)\b/],
  [/\b(?:round robin|time slices?)\b/, /\b(?:round robin|quantum|time (?:slice\w*|slot\w*))\b/],
  [/\b(?:calls? (?:itself|themselves)|recursi(?:ve|on))\b/, /\brecurs\w*|\bcalls? (?:itself|themselves)\b/],
  [/\b(?:largest|maximum|highest)\b.*\barrays?\b|\barrays?\b.*\b(?:largest|maximum|highest)\b/,
    /\b(?:largest|highest|greatest|biggest|max(?:imum)? (?:value|element|score|temperature)s?|(?:find|calculate|determine|output|display|store|identify|assign|track) (?:the )?max(?:imum)?)\b/],
  [/\b(?:smallest|minimum|lowest)\b.*\barrays?\b|\barrays?\b.*\b(?:smallest|minimum|lowest)\b/,
    /\b(?:smallest|lowest|least|min(?:imum)? (?:value|element|score|temperature)s?|(?:find|calculate|determine|output|display|store|identify|assign|track) (?:the )?min(?:imum)?)\b/],
  [/\brandom (?:integers?|numbers?)\b.*\b(?:two dimensional|2d) arrays?\b/, /\brand(?:om\w*)?\b/]
];

function requiredConcept(value) {
  const query = normalizeTopicText(value);
  const matches = concepts.filter(([intent]) => intent.test(query));
  if (matches.length !== 1 || /\bor\b/.test(query)) return null;
  const [intent, evidence = intent] = matches[0];
  return evidence;
}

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
    return { query: changed ? terms.join(" ") : value, groups, corrections, changed, concept: requiredConcept(value) };
  }

  function matchesGroups(document, groups, concept) {
    if (concept && !texts(document).some(source => concept.test(source))) return false;
    return groups.every(({ variants }) => variants.some(phrase =>
      texts(document).some(source => phrasePresent(source, phrase))));
  }

  return { resolve, matchesGroups };
}

module.exports = { createQueryVocabulary, normalizeTopicText };

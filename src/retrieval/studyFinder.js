"use strict";

const { matches: allowedByFilters } = require("./hybridRetriever");

// These denote whole topics. Narrower terms such as "SQL", "binary search"
// and "K-map" stay on Finder's lexical / semantic path.
const titleAliases = new Map([
  ["assembly", "assembly language"],
  ["networks", "networks including the internet"],
  ["central processing unit architecture", "central processing unit cpu architecture"],
  ["cpu architecture", "central processing unit cpu architecture"],
  ["ai", "artificial intelligence"],
  ["os", "operating systems"],
  ["adts", "introduction to abstract data types"],
  ["abstract data type", "introduction to abstract data types"],
  ["program development lifecycle", "program development life cycle"],
  ["file organization and access", "file organisation and access"],
  ["cybersecurity", "cyber security"],
  ["db concepts", "database concepts"],
  ["processor basics", "central processing unit cpu architecture"],
  ["programming fundamentals", "programming basics"],
  ["operating system", "operating systems"],
]);

function title(value) {
  const text = value.normalize("NFKC").toLowerCase().replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return titleAliases.get(text) || text;
}

function suggestion(topic) {
  return {
    sectionKey: topic.key, title: topic.title,
    query: [topic.syllabusCode, "P" + topic.paperNumber, topic.code.replace(/^9618-/, ""), topic.title].join(" ")
  };
}

function permittedTopic(item, filters) {
  return (!filters.syllabusCode || filters.syllabusCode === item.syllabusCode) &&
    (!filters.syllabusId || filters.syllabusId === item.syllabusId) &&
    (!filters.paperNumber || Number(filters.paperNumber) === item.paperNumber) &&
    (!filters.syllabusIds || filters.syllabusIds.includes(item.syllabusId)) &&
    (!filters.paperNumbers || filters.paperNumbers.some(value => Number(value) === item.paperNumber));
}

function sectionIntent(candidate, query, filters, sectionKey) {
  if (!candidate?.topics) return null;
  const raw = query.normalize("NFKC").trim();
  const [, course, paper, section, code, rest] = raw.match(
    /^(?:(0478|9618)\b[\s:/-]*)?(?:p(?:aper)?\s*([1-4])\b[\s:/-]*)?(?:(section|chapter)\s+)?(?:(\d{1,2}(?:\.\d{1,2})?)\b[\s:.-]*)?([\s\S]*)$/i);
  // Do not parse the leading 2 in "2's complement" as a chapter.
  const numbered = code && (course || paper || section || code.includes(".") || !rest ||
    candidate.topics.some(item => item.code === code && title(item.title) === title(rest)));
  const text = title(code && !numbered ? raw : rest);
  const eligible = candidate.topics.filter(item => (!course || course === item.syllabusCode) &&
    (!paper || Number(paper) === item.paperNumber) && (!sectionKey || item.key === sectionKey) &&
    permittedTopic(item, filters));
  const choices = eligible.filter(item => (!numbered || item.code.replace(/^9618-/, "") === code) &&
    (text ? title(item.title) === text : numbered));
  if (choices.length === 1) return { topic: choices[0] };
  if (!numbered && !choices.length && (course || paper) && eligible.length && text && !section) {
    return { query: rest, filters: {
      ...filters, ...(course && { syllabusIds: [eligible[0].syllabusId] }),
      ...(paper && { paperNumbers: [Number(paper)] })
    } };
  }
  if (choices.length > 1 || numbered || course || paper || section) {
    const sameCode = numbered ? eligible.filter(item => item.code.replace(/^9618-/, "") === code) : [];
    return { suggestions: (choices.length ? choices : sameCode).map(suggestion) };
  }
  return null;
}

function relatedSections(candidate, query, filters) {
  const terms = new Set(title(query).split(" ").filter(token => token.length >= 4));
  if (!candidate?.topics || !terms.size) return [];
  return candidate.topics.filter(item =>
    permittedTopic(item, filters) &&
    title(item.title).split(" ").filter(token => terms.has(token)).length >= Math.ceil(terms.size * 2 / 3)
  ).slice(0, 4).map(suggestion);
}

function chapterResults(index, candidate, { topic, suggestions }, limit, filters) {
  const empty = { matches: [], recommendations: [], truncated: false };
  if (!topic) return { ...empty, suggestedSections: suggestions };
  const rows = candidate.sections[topic.key] || [];
  const questions = new Set();
  const variants = new Set();
  const matches = [];
  for (const row of [...rows].sort((a, b) => Number(b.primary) - Number(a.primary))) {
    if (questions.has(row.questionId) || variants.has(row.variantKey || row.scopeId)) continue;
    const result = index.getQuestion(row.scopeId);
    const identity = result?.record.identity;
    if (!identity || result.withdrawn || !allowedByFilters(result.record, filters, row.studyPaperNumber) ||
        identity.questionId !== row.questionId || identity.syllabusId !== topic.syllabusId ||
        (row.studyPaperNumber ?? Number(identity.component[0])) !== topic.paperNumber) continue;
    questions.add(row.questionId);
    variants.add(row.variantKey || row.scopeId);
    if (matches.length === limit) return { ...empty, truncated: true, sectionKey: topic.key, matches };
    matches.push({ questionId: row.questionId, scopeId: row.scopeId, sectionKey: topic.key });
  }
  return { ...empty, sectionKey: topic.key, matches };
}

// Promote an intact term in the question over incidental isolated words in
// an answer. This only reorders eligible lexical hits, never adds a record.
// Require both a topic and the learner's task. For short database topic
// names with no verb, prefer direct questions about what the key does.
const intents = [
  [/\bprimary key\b/, /^(?:database )?primary key$|\b(?:explain|define|purpose|meaning|role)\b/,
    /^(?:database )?primary key$|\b(?:purpose|role|function) of (?:a |the )?primary key\b/, /\b(?:purpose|meaning|function|role) of (?:the |a )?primary key\b/],
  [/\bforeign key\b/, /\b(?:explain|identify|describe|specify)\b/,
    /\bforeign key\b/, /\b(?:explain|identify|describe|specify)\b.{0,90}\bforeign key\b/],
  [/\b(?:2d|two dimensional) arrays?\b/, /\b(?:store\w*|contain\w*|declar\w*)\b/,
    /\b(?:two dimensional (?:2d )?|2d )arrays?\b/, /\b(?:store\w*|contain\w*|declar\w*)\b/],
  [/\bvalidation checks?\b/, /\b(?:explain|reason|justify|justification)\b/,
    /\bvalidation checks?\b/, /\b(?:explain|reason|justify|justification)\b/],
  [/\btrace table\b/, /\b(?:complete|fill in|dry run|populate)\b/,
    /\btrace table\b/, /\b(?:complete|fill in) (?:the |this )?trace table\b/],
  [/\bdeclarative\b/, /\b(?:write|complete|create|add)\b/,
    /\b(?:declarative|clauses?|facts?)\b/, /\b(?:write|complete|give)\b.{0,60}\b(?:clauses?|rules?|facts?|quer(?:ies|y))\b/],
  [/\barrays?\b/, /\b(?:find|calculate|determine|identify)\b.{0,40}\b(?:maximum|largest|highest)\b/,
    /\barrays?\b/, /\b(?:maximum|largest|highest)\b/],
  [/\barrays?\b/, /\b(?:find|calculate|determine|identify)\b.{0,40}\b(?:minimum|smallest|lowest)\b/,
    /\barrays?\b/, /\b(?:minimum|smallest|lowest)\b/],
  [/\bsensors?\b/, /\b(?:monitor\w*|measur\w*|detect\w*)\b/,
    /\bsensors?\b/, /\b(?:microprocessor|monitor\w*|measur\w*|detect\w*)\b/, /^(?=.*\bmicroprocessor\b).*\b(?:monitor\w*|measur\w*|detect\w*)\b/]
];

function promptPriority(query) {
  const normalized = title(query);
  const focus = intents.filter(([term, action]) => term.test(normalized) && action.test(normalized));
  if (focus.length !== 1) return undefined;
  const [, , concept, task, context] = focus[0];
  return record => {
    let best = 0;
    for (const scope of record.content.subQuestionStructure) {
      const prompt = title(scope.prompt || "");
      if (concept.test(prompt)) best = Math.max(best, context?.test(prompt) ? 3 : task.test(prompt) ? 2 : 1);
    }
    return best;
  };
}

// Prefer a part asking for the requested operation. Keep paraphrases eligible:
// task evidence only reorders the returned shortlist. Never combine
// an action in one part with a topic in another, or promote an MS-only match.
const tasks = [
  [/^(?=.*\bdigital signatures?\b).*\b(?:authentic\w*|verify\w*|validat\w*)\b/,
    /\bdigital signatures?\b/, /\b(?:check\w*|verif\w*|authentic\w*|recei\w*)\b/],
  [/^(?=.*\biterative\b)(?=.*\b(?:development|life cycle)\b).*\b(?:benefit\w*|advantage\w*|why)\b/,
    /\b(?:methods?|models?|life cycle|development)\b/, /\b(?:explain|reason\w*|appropriate|advantage\w*)\b/],
  [/^(?=.*\blinked lists?\b).*\b(?:delet\w*|remov\w*)\b/, /\b(?:delet\w*|remov\w*)\b/,
    /\b(?:procedure|function|write (?:program |the )?code)\b/],
  [/^(?=.*\bclients?\b)(?=.*\bservers?\b).*\broles?\b/, /\bclients?\b/, /\b(?:roles?|servers?)\b/],
  [/\b(?:set up|initiali[sz]e)\b.*\blinked lists?\b/, /\b(?:initiali[sz]\w*|declar\w*|according to|as shown|diagram)\b/, /\b(?:linked lists?|arrays?|pointers?|startpointer)\b/],
  [/\bcalls? (?:itself|themselves)\b/, /\b(?:recursi(?:ve(?:ly)?|on)|calls? itself|(?:write|declare|complete)\b.*\b(?:function|procedure))\b/],
  [/\b(?:recomput\w*|recalculat\w*)\b.*\bcheck\w*\b/, /\b(?:check ?sum\w*|error detection|transmission)\b/,
    /\b(?:describe|explain|calculate\w*)\b/, /\b(?:check ?sum\w*|recomput\w*|recalculat\w*)\b/],
  [/^(?=.*\b(?:subroutine|function|module)s?\b)(?=.*\bparameters?\b).*\breturn\w*\b/,
    /\b(?:write|implement|develop|design)\b/, /\b(?:function|module|pseudocode)\b/],
  [/^(?:database )?primary key$|\b(?:purpose|role|function) of (?:a |the )?primary key\b/, /\b(?:purpose|meaning|role|function) of (?:a |the )?primary key\b/],
  [/\bram\b.*\brom\b|\brom\b.*\bram\b/, /\b(?:ram\b.{0,20}\brom|rom\b.{0,20}\bram)\b/, /\b(?:used for|purpose|both|differ\w*|compare)\b/],
  [/\bunicode\b/, /\bunicode\b/, /\b(?:advantage\w*|represent\w*|encod\w*|unicode character)\b/],
  [/\b(?:monitor|measure|detect)\w*\b.*\bsensors?\b/, /\b(?:detect\w*|measur\w*)\b.*\bsensors?\b|\bsensors?\b.*\b(?:detect\w*|measur\w*)\b/, /\b(?:describe|explain) how\b.*\bmicroprocessor\b/, /\b(?:adc|analogue|digital|compares?|threshold)\b/],
  [/\b(?:two dimensional|2d) array\w*\b.*\b(?:store|contain)\w*\b/, /\b(?:two dimensional (?:2d )?|2d )arrays?\b/, /\b(?:stor\w*|contain\w*|declar\w*)\b/],
  [/\b(?:choose|select)\b.*\b(?:write|store)\b.*\bfiles?\b/, /\bwritefile\b/, /\b(?:tick|choose|select)\b/],
  [/\b(?:maximum|largest|highest)\b.*\barrays?\b/, /\barrays?\b/, /\b(?:maximum (?:minimum|temperature|score)|highest (?:value|number|temperature|score)|(?:find|search for) the largest)\b/],
  [/\b(?:justify|explain|reason)\b.*\bvalidation\b/, /\bvalidation checks?\b/, /\b(?:justify|justification|reason for (?:the |your )?(?:choice of )?checks?)\b/],
  [/\baddress bus\b/, /\b(?:roles?|function|purpose|use)\b.{0,60}\baddress bus\b/],
  [/\b(?:3nf|third normal form)\b/, /\b(?:3nf|third normal form)\b/, /\b(?:can be normali[sz]ed|normali[sz]e (?:the |this )?database)\b/],
  [/\bip addresses\b/, /\bip address(?:es)?\b/, /\bpublic\b.*\bprivate\b/],
  [/\b(?:generate|produce|create)\b.*\bcheck digit\b/, /\bcheck digit\b/, /\bwrite pseudocode\b.*\bgenerate\w*\b/],
  [/\btrace\b.*\bcase\b/, /\b(?:trace table|dry run\w*)\b/, null, /\bcase (?:of|\w+ of)\b/],
  [/\bpseudocode\b.*\barrays?\b.*\bind(?:ex|ices)/, /\bwrite (?:efficient )?pseudocode\b/, /\bind(?:ex|ices)\b/],
  [/\b(?:complete|fill)\b.*\btrace table\b/, /\b(?:complete|fill in) (?:the |this )?trace table\b/],
  [/\b(?:write|create|add)\b.*\bdeclarative\b/, /\bwrite (?:the |a |an |additional )?(?:goals?|quer(?:y|ies)|facts?)\b/],
  [/^(?=.*\b(?:operating systems?|os|kernel)\b).*\binterrupts?\b/, /\b(?:kernel|interrupt\w*)\b/,
    /\b(?:handl\w*|scheduler|scheduling|manage\w*|process\w*|kernel)\b/],
  [/^(?=.*\btcp ip\b)(?=.*\blayers?\b).*\bfunctions?\b/, /\blayers?\b/, /\b(?:describe|explain|give) the function of each layer\b/],
  [/\bfiles?\b.*\b(?:failure|exceptions?|errors?)\b/, /\b(?:file|read\w*)\b/, /\b(?:exception\w*|file is not found|file does not exist)\b/],
  [/^(?=.*\basymmetric (?:key )?(?:encryption|cryptography)\b).*\b(?:how|process|describe|explain)\b/,
    /\basymmetric (?:key )?(?:encryption|cryptography)\b/, /\b(?:process of|explain how|describe how)\b/],
  [/^(?=.*\bbinary tree\b).*\b(?:find|search|locate)\b/, /\bsearch\w*\b/, /\btree\b/],
  [/\brandom\b.*\b(?:two dimensional|2d) arrays?\b/, /\b(?:two dimensional (?:2d )?|2d )arrays?\b/, /\brandom\b/]
];

function taskMatcher(query) {
  const normalized = title(query);
  const applicable = tasks.filter(([intent]) => intent.test(normalized));
  if (applicable.length !== 1 || /\bor\b/.test(normalized)) return undefined;
  const [, subject, action, evidence] = applicable[0];
  const layout = /\b(?:rows?|columns?)\b/.test(normalized) && /\b(?:2d|two dimensional) arrays?\b/.test(normalized);
  return scope => {
    const prompt = title(scope.prompt || "");
    if (!subject.test(prompt) || (action && !action.test(prompt))) return false;
    if (layout) {
      // Do not promote a shared stem as an assessed array task.
      return (scope.kind !== "QUESTION" || scope.markScheme?.entries?.length > 0) &&
        /\b(?:columns?|rows?|dimensions?)\b/.test(prompt);
    }
    if (!evidence) return true;
    return evidence.test(title(scope.context || "")) || scope.markScheme?.entries?.some(
      entry => evidence.test(title(entry.answerText?.join(" ") || "")));
  };
}

async function searchStudyFinder(index, candidate, query, options) {
  const { filters, sectionKey, limit } = options;
  const intent = sectionIntent(candidate, query, filters, sectionKey);
  if (intent?.query) {
    const scoped = { ...options, filters: intent.filters };
    return sectionKey ? index.searchSectionDiscovery(intent.query, scoped)
      : index.searchDiscovery(intent.query, { ...scoped, promptPriority: promptPriority(intent.query), taskMatch: taskMatcher(intent.query) });
  }
  if (intent) return chapterResults(index, candidate, intent, limit, filters);
  if (sectionKey) return index.searchSectionDiscovery(query, options);
  const found = await index.searchDiscovery(query, candidate?.topics
    ? { ...options, promptPriority: promptPriority(query), taskMatch: taskMatcher(query) } : options);
  if (!found.matches.length && !found.recommendations.length) {
    const hints = relatedSections(candidate, query, filters);
    if (hints.length) return { ...found, suggestedSections: hints };
  }
  return found;
}

module.exports = { searchStudyFinder, sectionIntent };

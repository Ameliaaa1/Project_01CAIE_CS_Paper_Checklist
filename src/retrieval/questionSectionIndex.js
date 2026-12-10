"use strict";

const { createHash } = require("node:crypto");
const { catalogueRow, SHA256, WITHDRAWN } = require("./productionRagIndex");

const SECTION_INDEX_VERSION = 1;
const SECTION_SEARCH_ALIASES = Object.freeze({
  "9618-15.2": Object.freeze(["k-map", "kmap"])
});
const QUESTION_ID = /^(?:0478|9618)-[MSW]\d{2}-QP-[1-4][1-3]-Q[1-9]\d*$/;
const SCOPE_SUFFIX = /^(?:-[A-Z0-9]+)*$/;

// Each phrase is a distinctive term used in the matching local Checklist section.
// Scope-level ambiguity is recorded for review rather than resolved by term count.
const CURRICULUM_CUES = {
  "1.1": ["hexadecimal", "two s complement", "logical shift", "binary addition"],
  "1.2": ["sampling rate", "colour depth", "character set", "sample resolution", "sound sample", "bitmapped image"],
  "1.3": ["lossless compression", "lossy compression", "run length encoding"],
  "2.1": ["serial transmission", "parallel transmission", "full duplex", "packet header"],
  "2.2": ["parity check", "parity bit", "checksum", "check digit", "automatic repeat request"],
  "2.3": ["symmetric encryption", "asymmetric encryption", "public key encryption"],
  "3.1": ["fetch decode execute cycle", "von neumann architecture", "memory address register", "program counter"],
  "3.2": ["actuator", "barcode reader", "temperature sensor", "pressure sensor", "three dimensional printer"],
  "3.3": ["read only memory", "random access memory", "secondary storage", "solid state drive"],
  "3.4": ["mac address", "network interface card", "internet protocol address"],
  "4.1": ["device driver", "utility software", "interrupt service routine", "operating system"],
  "4.2": ["compiler and interpreter", "compiler or an interpreter", "assembly language", "integrated development environment"],
  "5.1": ["uniform resource locator", "web browser", "domain name system", "http cookie"],
  "5.2": ["digital currency", "blockchain"],
  "5.3": ["phishing", "pharming", "ransomware", "denial of service"],
  "6.1": ["automated system"],
  "6.2": ["robotics", "robotic arm"],
  "6.3": ["expert system", "machine learning", "artificial intelligence"],
  "7.1": ["program development life cycle", "structure diagram", "decompose the problem"],
  "7.2": ["bubble sort", "linear search", "boundary test data", "invalid test data", "range check"],
  "7.3": ["trace table", "dry run"],
  "8.1": ["case of", "string manipulation", "local variable", "global variable"],
  "8.2": ["two dimensional array", "one dimensional array"],
  "8.3": ["openfile", "readfile", "writefile", "text file"],
  "9": ["primary key", "foreign key", "structured query language", "sql"],
  "10": ["logic gate", "logic circuit", "truth table", "boolean expression"],
  "9618-1.1": ["binary coded decimal", "hexadecimal", "two s complement"],
  "9618-1.2": ["sampling resolution", "sampling rate", "colour depth", "bitmapped image", "vector graphic"],
  "9618-1.3": ["lossless compression", "lossy compression", "run length encoding"],
  "9618-2.1": ["network topology", "client server", "peer to peer", "subnet mask", "ip address"],
  "9618-2.2": ["uniform resource locator", "domain name system"],
  "9618-3.1": ["processor instruction set"],
  "9618-3.2": ["assembly language", "indirect addressing", "indexed addressing"],
  "9618-3.3": ["actuator", "solid state drive", "magnetic disk", "optical disc"],
  "9618-4.1": ["address bus", "data bus", "control bus", "memory address register", "register transfer notation"],
  "9618-4.2": ["fetch decode execute cycle", "improving processor performance", "processor clock speed"],
  "9618-5.1": ["operating system", "interrupt service routine"],
  "9618-5.2": ["utility software", "disk defragmenter"],
  "9618-5.3": ["lexical analysis", "compiler and interpreter", "compiler and an interpreter", "assembler"],
  "9618-6.1": ["data security", "firewall", "encryption"],
  "9618-6.2": ["parity bit", "parity check", "checksum", "check digit", "data integrity"],
  "9618-7.1": ["ethical issue", "code of conduct"],
  "9618-7.2": ["copyright legislation", "software licence", "open source software"],
  "9618-8.1": ["third normal form", "second normal form", "entity relationship diagram", "normalisation"],
  "9618-8.2": ["structured query language", "sql"],
  "9618-9.1": ["computational thinking", "stepwise refinement", "abstraction and decomposition"],
  "9618-9.2": ["bubble sort", "insertion sort", "linear search", "binary search"],
  "9618-9.3": ["boundary test data", "invalid test data", "test plan", "range check", "length check", "trace table"],
  "9618-10.1": ["record data type", "enumerated type"],
  "9618-10.2": ["one dimensional array", "two dimensional array", "readfile", "writefile", "text file"],
  "9618-10.3": ["abstract data type", "first in first out", "last in first out", "circular queue", "enqueue", "dequeue"],
  "9618-11.1": ["case statement", "case of", "selection statement"],
  "9618-11.2": ["pass by reference", "pass by value", "local variable", "global variable"],
  "9618-12.1": ["program development life cycle", "iterative development"],
  "9618-12.2": ["integrated development environment", "programming paradigm"],
  "9618-13.1": ["enumerated data type", "set data type", "user defined data type"],
  "9618-13.2": ["hashing algorithm", "sequential file", "serial file", "random access file"],
  "9618-13.3": ["floating point representation", "normalised floating point", "mantissa and exponent"],
  "9618-14.1": ["tcp ip", "protocol stack", "application layer", "transport layer"],
  "9618-14.2": ["packet switching", "circuit switching"],
  "9618-15.1": ["virtual machine", "parallel processing", "risc processor", "cisc processor", "instruction pipelining"],
  "9618-15.2": ["karnaugh map", "boolean algebra", "de morgan", "logic circuit", "logic gate", "truth table"],
  "9618-16.1": ["round robin", "shortest job first", "process state", "paging and segmentation", "interrupt service routine"],
  "9618-16.2": ["backus naur form", "syntax diagram", "bnf", "lexical analysis", "code generation"],
  "9618-17.1": ["digital certificate", "digital signature", "public key encryption", "symmetric encryption"],
  "9618-18.1": ["expert system", "machine learning", "artificial intelligence", "a star algorithm"],
  "9618-19.1": ["binary search", "insertion sort", "bubble sort", "linked list", "binary tree", "circular queue", "enqueue", "dequeue"],
  "9618-19.2": ["recursive function", "recursive procedure", "base case", "using recursion"],
  "9618-20.1": ["object oriented programming", "constructor method", "declarative programming", "polymorphism", "inheritance"],
  "9618-20.2": ["exception handling", "file not found", "try except"],
};

// The ordered crosswalk maps the approved 60 benchmark topics onto local
// Checklist codes. Null leaves topics without a sufficiently specific match.
const BENCHMARK_SECTIONS = [
  "1.1", "5.3", "9", "4.2", "9618-14.2", "10", "1.3", "3.3", "2.2", "1.2",
  "3.4", "2.3", "3.2", "9", "7.2", "8.2", "7.2", "7.3", "8.3", "8.2",
  "7.2", "9618-4.1", "9618-8.1", "9618-1.2", "9618-1.1", "9618-2.1", null, "9618-2.1", "9618-8.2", null,
  "9618-6.2", "9618-9.2", "9618-10.3", "9618-9.2", "9618-9.3", "9618-11.1", "9618-10.2", "9618-9.3", "9618-11.2", "9618-9.3",
  "9618-10.2", "9618-13.3", "9618-16.2", "9618-16.1", "9618-18.1", "9618-17.1", "9618-20.1", "9618-16.1", "9618-15.2", "9618-14.1",
  "9618-20.1", "9618-19.1", "9618-19.2", "9618-20.2", "9618-19.1", "9618-19.1", "9618-19.1", "9618-19.1", "9618-19.1", null,
];

function sectionKey(syllabusId, paperKey, code) {
  return syllabusId + ":" + paperKey + ":" + code;
}

function normalizedWords(text) {
  return " " + text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function validPages(pages) {
  return Array.isArray(pages) && pages.length > 0 && pages.every((page, i) =>
    Number.isInteger(page) && page > (pages[i - 1] ?? 0));
}

function scopeBelongsToQuestion(questionId, scopeId) {
  return typeof scopeId === "string" && scopeId.startsWith(questionId) &&
    SCOPE_SUFFIX.test(scopeId.slice(questionId.length));
}

function validSectionKey(key, syllabusId, paperKey) {
  const [syllabus, paper, code, ...extra] = typeof key === "string" ? key.split(":") : [];
  return extra.length === 0 && syllabus === syllabusId && paper === paperKey && (
    syllabusId === "caie-as-a-level-9618" ? /^9618-\d+\.\d+$/.test(code)
      : syllabusId === "caie-igcse-0478" && /^\d+(?:\.\d+)?$/.test(code));
}

function benchmarkByQuestion(benchmark, catalogue) {
  const byQuestion = new Map();
  for (const query of benchmark.queries) {
    const code = BENCHMARK_SECTIONS[Number(query.queryId.slice(5)) - 1];
    const syllabusId = catalogue.syllabusIds.get(query.filters.syllabusCode);
    const paperKey = "paper" + query.filters.paperNumber;
    const key = sectionKey(syllabusId, paperKey, code);
    if (code && !catalogue.sections.has(key)) throw new Error("Unknown benchmark section for " + query.queryId);
    if (!code) continue;

    for (const judgment of query.relevance) {
      if (judgment.grade !== 2) continue;
      const candidates = byQuestion.get(judgment.questionId) || [];
      const humanAnchors = (judgment.humanJudgments || [])
        .filter((vote) => vote.grade === 2)
        .flatMap((vote) => [vote.source, ...vote.additionalSources]);
      const anchors = humanAnchors.length ? humanAnchors : [judgment.source];
      for (const anchor of anchors) candidates.push({
        scopeId: anchor.leafId,
        sectionKey: key,
        basis: humanAnchors.length ? "SOURCE_BOUND_HUMAN_BENCHMARK" : "SOURCE_BOUND_BENCHMARK",
        queryId: query.queryId,
        pages: anchor.pages,
        excerptSha256: sha256(anchor.excerpt),
      });
      byQuestion.set(judgment.questionId, candidates);
    }
  }
  return byQuestion;
}

function curriculumCatalogue(checklists) {
  const syllabusIds = new Map();
  const sections = new Map();
  const paperSections = new Map();
  for (const [syllabusId, syllabus] of Object.entries(checklists)) {
    const syllabusCode = syllabusId.split("-").at(-1);
    syllabusIds.set(syllabusCode, syllabusId);
    for (const [paperKey, chapters] of Object.entries(syllabus.papers)) {
      const entries = chapters.flatMap((chapter) => chapter.sections).map((section) => {
        const key = sectionKey(syllabusId, paperKey, section.code);
        if (!validSectionKey(key, syllabusId, paperKey) || sections.has(key)) {
          throw new Error("Invalid or repeated Checklist section " + key);
        }
        const entry = { key, cues: (CURRICULUM_CUES[section.code] || []).map((cue) => ({ cue, words: normalizedWords(cue) })) };
        sections.set(key, entry);
        return entry;
      });
      paperSections.set(syllabusId + ":" + paperKey, entries);
    }
  }
  return { syllabusIds, sections, paperSections };
}

function buildQuestionSectionIndex(records, benchmark, checklists, source) {
  const catalogue = curriculumCatalogue(checklists);
  const anchors = benchmarkByQuestion(benchmark, catalogue);
  const questionIds = new Set();
  const summary = { questionCount: 0, mapped: 0, unmapped: 0, withdrawn: 0, bySyllabusAndPaper: {} };
  const rows = Array.from(records, (record) => {
    const { questionId, syllabusId, syllabusCode, component, paperId } = record.identity;
    const paperKey = "paper" + component[0];
    const sourcePaper = record.sourceReferences.questionPaper;
    const curriculum = catalogue.paperSections.get(syllabusId + ":" + paperKey);
    if (!QUESTION_ID.test(questionId) || questionIds.has(questionId) || !curriculum ||
        catalogue.syllabusIds.get(syllabusCode) !== syllabusId || !questionId.startsWith(syllabusCode + "-") ||
        !questionId.includes("-QP-" + component + "-") || sourcePaper.paperId !== paperId ||
        !SHA256.test(sourcePaper.fileHash) || !validPages(sourcePaper.pages) ||
        record.provenance.canonicalRecordId !== questionId ||
        record.provenance.canonicalSourceSha256 !== source.questionIndexSha256) {
      throw new Error("Question section identity is unverifiable: " + questionId);
    }
    questionIds.add(questionId);

    const catalogueItem = catalogueRow(record, 0, 0, Buffer.alloc(0));
    const scopeStatus = new Map(catalogueItem.assessmentScopes.map((scope) => [scope.scopeId, scope.assessmentStatus]));
    const scopes = record.content.subQuestionStructure;
    const leaves = scopes.filter((scope) => scope.kind === "LEAF");
    const mappings = new Map();
    const addMapping = (mapping) => {
      if (!validSectionKey(mapping.sectionKey, syllabusId, paperKey) ||
          !scopeBelongsToQuestion(questionId, mapping.scopeId) || !scopeStatus.has(mapping.scopeId)) {
        throw new Error("Section mapping is outside the source identity: " + questionId);
      }
      if (scopeStatus.get(mapping.scopeId) === WITHDRAWN) return;
      const key = mapping.sectionKey + ":" + mapping.scopeId;
      if (!mappings.has(key)) mappings.set(key, mapping);
    };

    if (!catalogueItem.withdrawn) {
      for (const anchor of anchors.get(questionId) || []) addMapping(anchor);
      const anchoredScopes = new Set([...mappings.values()].map((mapping) => mapping.scopeId));
      for (const scope of leaves.length ? leaves : scopes.filter((scope) => scope.kind === "QUESTION")) {
        if (anchoredScopes.has(scope.questionId) || !scope.prompt || !validPages(scope.physicalPages) ||
            !scope.physicalPages.every((page) => sourcePaper.pages.includes(page))) continue;
        const words = normalizedWords(scope.prompt);
        const matches = curriculum.flatMap(({ key, cues }) => {
          const cue = cues.find(({ words: phrase }) => words.includes(phrase));
          return cue ? [{ key, cue: cue.cue }] : [];
        });
        if (matches.length !== 1) continue;
        addMapping({
          scopeId: scope.questionId,
          sectionKey: matches[0].key,
          basis: "DISTINCTIVE_PRINTED_PROMPT_TERM",
          cue: matches[0].cue,
          pages: scope.physicalPages,
          scopePromptSha256: sha256(scope.prompt),
        });
      }
    }

    const status = catalogueItem.withdrawn ? "WITHDRAWN" : mappings.size ? "MAPPED" : "UNMAPPED";
    const group = syllabusCode + "-paper-" + component[0];
    summary.bySyllabusAndPaper[group] ??= { questionCount: 0, mapped: 0, unmapped: 0, withdrawn: 0 };
    summary.bySyllabusAndPaper[group].questionCount++;
    summary.bySyllabusAndPaper[group][status.toLowerCase()]++;
    summary[status.toLowerCase()]++;
    summary.questionCount++;
    return {
      questionId, syllabusId, paperKey, status,
      source: { paperId, pdfSha256: sourcePaper.fileHash, pages: sourcePaper.pages },
      mappings: [...mappings.values()],
    };
  });
  return { schemaVersion: SECTION_INDEX_VERSION, source, summary, records: rows };
}

function sectionIndexProjection(index) {
  if (index.schemaVersion !== SECTION_INDEX_VERSION || !Array.isArray(index.records)) {
    throw new Error("Invalid question section index schema");
  }

  const sections = Object.create(null);
  const seen = new Set();
  for (const row of index.records) {
    if (!QUESTION_ID.test(row.questionId) || seen.has(row.questionId) ||
        !["MAPPED", "UNMAPPED", "WITHDRAWN"].includes(row.status) || !Array.isArray(row.mappings) ||
        (row.status === "MAPPED") !== Boolean(row.mappings.length)) {
      throw new Error("Invalid question section row: " + row.questionId);
    }
    seen.add(row.questionId);
    for (const { sectionKey: key, scopeId } of row.mappings) {
      if (!validSectionKey(key, row.syllabusId, row.paperKey) || !scopeBelongsToQuestion(row.questionId, scopeId)) {
        throw new Error("Invalid question section mapping: " + row.questionId);
      }
      (sections[key] ??= []).push({ questionId: row.questionId, scopeId });
    }
  }
  return { schemaVersion: SECTION_INDEX_VERSION, sections };
}

module.exports = { buildQuestionSectionIndex, sectionIndexProjection, SECTION_SEARCH_ALIASES };

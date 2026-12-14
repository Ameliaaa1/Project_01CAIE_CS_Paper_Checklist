"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const { test } = require("node:test");
const { syllabusChecklists } = require("../public/assets/paperlens-data");
const original = require("../public/assets/phase-d-notes-v1.json");
const practice = require("../public/assets/section-practice-notes-v1.json");
const { loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");

const course = "caie-as-a-level-9618";
const entries = Object.entries(practice.sections);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

test("exam practice is separate from course notes and scoped to the 30 pending paper/section identities", () => {
  const pending = Object.keys(original.sections).filter(key => original.sections[key].coverage === "PENDING");
  assert.equal(practice.version, 1);
  assert.equal(pending.length, 30);
  assert.deepEqual(Object.keys(practice.sections).sort(), pending.sort());
  assert.equal(new Set(entries.map(([, note]) => note.scopeId)).size, pending.length);
  for (const [key, note] of entries) {
    const [syllabus, paper, code] = key.split(":");
    assert.equal(syllabus, course);
    assert.ok(syllabusChecklists[syllabus].papers[paper].some(chapter =>
      chapter.sections.some(section => section.code === code)), key);
    assert.equal(note.kind, "EXAM_PRACTICE");
    assert.equal(note.coverage, "REFERENCE");
    assert.match(note.scopeId, /^9618-[SW]\d{2}-QP-[234][123]-Q\d+(?:-[A-Z]+)*$/);
    assert.equal("paper" + note.scopeId.split("-")[3][0], paper);
    assert.ok(note.title.trim() && note.query.trim());
    assert.ok(note.points.length >= 2 && note.points.every(({ text, keywords }) =>
      keywords.length >= 2 && keywords[0].trim() && keywords.slice(1).every(term => term && text.includes(term))));
    assert.ok(note.comparison.length >= 2 && note.comparison.every(row =>
      row.topic.trim() && row.focus.trim() && row.keywords.trim()));
    assert.ok(note.examples.length && note.examples.every(example =>
      ["formula", "pseudocode"].includes(example.kind) && example.label.trim() && example.text.trim()));
    assert.ok(note.pitfalls.length && note.pitfalls.every(item => item.trim()));
  }
});

test("each exam practice reference names the exact paper, component, subpart and PDF pages", () => {
  for (const [, note] of entries) {
    const [, term, , component, question, ...rest] = note.scopeId.split("-");
    const [season, session] = term[0] === "S" ? ["May June", "M/J"] : ["Oct Nov", "O/N"];
    const label = question + rest.map(token => "(" + token.toLowerCase() + ")").join("");
    const directory = path.join(__dirname, "../public/textbook_syllabus/pastpaper", course, "20" + term.slice(1) + " " + season);
    assert.deepEqual(note.sources.map(source => source.id), ["9618-qp", "9618-ms"]);
    for (const source of note.sources) {
      const role = source.id.slice(-2);
      const file = "9618_" + term.toLowerCase() + "_" + role + "_" + component + ".pdf";
      assert.equal(source.fileHash, digest(fs.readFileSync(path.join(directory, file))), note.scopeId);
      assert.ok(practice.sources[source.id].title.trim());
      assert.ok(source.pages.length && source.pages.every(page => Number.isInteger(page) && page > 0));
      const pages = (source.pages.length === 1 ? "p. " : "pp. ") + source.pages.join(", ");
      assert.equal(source.locator, `9618/${component} ${session}/${term.slice(1)} ${label} · ${role.toUpperCase()} ${pages}`);
      assert.match(source.textSha256, /^[0-9a-f]{64}$/);
    }
  }
});

// A clean Git checkout contains the PDFs but not the local RAG artefact.
if (fs.existsSync(path.resolve(__dirname, "../generated/production-rag-index"))) {

  test("each syllabus note refers to its own printed mark scheme question and page", async () => {
    const index = await loadProductionRagIndex();
    const { sections } = require("../public/assets/notes-2026.json");
    for (const lesson of Object.values(sections)) {
      for (const { locator } of lesson.sources.filter(ref => ref.id.endsWith("-ms"))) {
        const [paper, reference, page] = locator.split(" · ");
        const pages = page.replace(/^PDF pp?\. /, "").split(", ").map(Number);
        const prefix = paper.replace(/-MS$/, "").replace(/^9618\/(\d+) ([MO])\/[JN]\/(\d+)$/,
          (_, component, month, year) => "9618-" + (month === "M" ? "S" : "W") + year + "-QP-" + component);
        // The paired references in this set are adjacent parts, e.g. (i–ii).
        const pair = reference.match(/^(.+)\(([a-z]+)–([a-z]+)\)$/);
        const labels = pair ? pair.slice(2).map(part => pair[1] + "(" + part + ")") : [reference];
        for (const label of labels) {
          const scope = prefix + "-" + label.replace(/\(([a-z]+)\)/g, "-$1").toUpperCase();
          const record = index.getQuestion(scope)?.record;
          const item = record?.content.subQuestionStructure.find(row => row.questionId === scope);
          assert.ok(item?.markScheme?.entries.some(entry =>
            entry.normalizedReference === label.slice(1) &&
            isDeepStrictEqual(entry.sourcePages, pages) &&
            entry.assessmentStatus === "ASSESSED" && entry.answerText.some(line => line.trim())), locator);
        }
      }
    }
  });

  test("all practice prompts and rubrics match their bound scope, scoring limit and exact source text", async () => {
    const index = await loadProductionRagIndex();
    for (const [, note] of entries) {
      const { record } = index.getQuestion(note.scopeId);
      const evidence = resolveEvidence(record, note.scopeId, "grade");
      assert.equal(evidence.status, "BOUND", note.scopeId);
      assert.equal(evidence.maxScore, note.marks);
      const sources = evidence.citations.filter(c => c.id === "QP" || c.id.startsWith("MS:"));
      assert.equal(sources.length, 2);
      for (const [i, citation] of sources.entries()) {
        const source = note.sources[i];
        assert.equal(citation.scopeId, note.scopeId);
        assert.equal(citation.fileHash, source.fileHash);
        assert.deepEqual(citation.pages, source.pages);
        assert.equal(digest(citation.text), source.textSha256);
      }
    }
  });
}

test("practice cards distinguish worked examples from the actual exam requirements", () => {
  const card = suffix => practice.sections[course + ":" + suffix];
  assert.match(card("paper3:9618-13.3").pitfalls.join(" "), /shift left and decrease the exponent/);
  const traversal = card("paper4:9618-19.2").examples[0].text;
  assert.equal(traversal.match(/InOrder\(/g).length, 3);
  assert.match(traversal, /if pos == -1:[\s\S]*return[\s\S]*rows\[pos\]/);
  assert.match(card("paper4:9618-20.1").pitfalls.join(" "), /Badge.*Animal.*four attributes.*at least four constructor parameters/);
});

test("current AS topics own one set of notes, one checklist and all legacy practice examples", () => {
  const { current, titles } = require("../public/assets/9618");
  const data = current({ syllabusChecklists });
  const { sections } = require("../public/assets/notes-2026.json");
  const as = ["paper1", "paper2"].flatMap(paper => data.syllabusChecklists[course].papers[paper].flatMap(chapter =>
    chapter.sections.map(section => {
      const key = course + ":" + paper + ":" + section.code;
      const code = section.code.slice(5);
      assert.equal(section.title, titles[code]);
      assert.ok(section.items.length);
      assert.equal(sections[key].official, code + " " + titles[code]);
      assert.notEqual(sections[key].coverage, "PENDING");
      assert.ok(sections[key].sources.some(ref => ref.id === "9618-syllabus"));
      return code;
    })));
  assert.deepEqual(as, Object.keys(titles));
  assert.equal(as.length, 29);
  const routed = Object.values(sections).flatMap(note => note.practiceKeys || []);
  assert.deepEqual(routed.sort(), Object.keys(practice.sections).sort());
  const topic = code => sections[course + ":paper" + (parseInt(code, 10) < 9 ? 1 : 2) + ":9618-" + code];
  assert.deepEqual(as.filter(code => topic(code).coverage === "PERSONAL"),
    ["2.1", "3.1", "4.1", "4.2", "4.3", "5.1", "5.2"]);
  for (const [code, keyword] of Object.entries({
    "2.1": "CSMA/CD", "3.1": "actuator", "3.2": "XOR", "4.1": "MDR", "4.2": "Forward reference",
    "4.3": "Rotate", "5.1": "DLL", "5.2": "JVM", "8.2": "data dictionary", "8.3": "SELECT",
    "10.2": "Bubble sort", "12.2": "State transitions"
  })) assert.ok(JSON.stringify(topic(code)).includes(keyword), code);
  assert.equal(topic("9.2").practiceKeys.length, 2);
  assert.equal(topic("11.3").practiceKeys.length, 2);
  assert.equal(topic("12.3").practiceKeys.length, 2);
  assert.ok(topic("10.3").practiceKeys[0].endsWith("9618-10.2"));
});

test("2026 A Level notes cover both papers without replacing their own exam practice", () => {
  const { sections } = require("../public/assets/notes-2026.json");
  const { papers } = require("../public/assets/9618").current({ syllabusChecklists }).syllabusChecklists[course];
  for (const [paper, expected] of [["paper3", 15], ["paper4", 4]]) {
    const topics = papers[paper].flatMap(chapter => chapter.sections);
    assert.equal(topics.length, expected);
    for (const { code, title } of topics) {
      const key = course + ":" + paper + ":" + code;
      const lesson = sections[key];
      assert.equal(lesson.coverage, "REFERENCE", key);
      assert.equal(lesson.official, code.slice(5) + " " + title);
      assert.deepEqual(lesson.practiceKeys, [key]);
      assert.ok(practice.sections[key].scopeId);
      assert.ok(lesson.sources.some(ref => ref.id === "9618-syllabus" &&
        ref.locator.includes("§" + code.slice(5))), key);
      assert.ok(lesson.points.every(point => point.keywords[0]));
      assert.ok(lesson.points.length && lesson.comparison.length && lesson.examples.length && lesson.pitfalls.length, key);
      assert.ok(!lesson.syntaxGuideOnly);
      if (paper === "paper4") {
        const programs = lesson.examples.filter(item => item.kind === "pseudocode");
        assert.ok(programs.length && programs.every(item => item.label.startsWith("Python")), key);
        assert.doesNotMatch(JSON.stringify(lesson), /declarative programming|low-level programming/i);
        assert.notDeepEqual(lesson.examples, sections[key.replace("paper4", "paper3")].examples);
      }
    }
  }
  const ai = sections[course + ":paper3:9618-18.1"];
  assert.match(JSON.stringify(ai), /Dijkstra/);
  assert.match(JSON.stringify(ai), /Reinforcement learning/);
  assert.match(JSON.stringify(ai), /Backpropagation/);
  assert.ok(ai.examples.every(item => item.kind === "formula"));
  assert.match(JSON.stringify(sections[course + ":paper2:9618-12.3"]), /Acceptance/);
  assert.match(JSON.stringify(sections[course + ":paper1:9618-8.3"]), /INNER JOIN/);
});

test("2026 placement separates AS logic, instruction traces, masks and files", () => {
  const { currentCode } = require("../src/retrieval/currentStudySections");
  const route = (code, prompt) => currentCode(code, { prompt, markScheme: { entries: [] } });
  assert.equal(route("3.2", "Complete the trace table. Record current contents of the ACC and IX."), "4.2");
  assert.equal(route("3.2", "Use AND #15 to change the register."), "4.3");
  assert.equal(route("1.1", "Perform an arithmetic right shift."), "4.3");
  assert.equal(route("3.3", "Immediate access store"), "4.1");
  assert.equal(route("5.3", "Explain a benefit of using a DLL."), "5.1");
  assert.equal(route("5.3", "Explain the two-pass assembler."), "4.2");
  assert.equal(route("9.1", "Give the current state."), "12.2");
  assert.equal(route("3.3", "Memory"), "3.1");
  assert.equal(route("8.1", "Give the contents of a data dictionary."), "8.2");
  assert.equal(route("8.2", "Write a SQL query."), "8.3");
  assert.equal(route("10.2", "Read a file."), "10.3");
  assert.equal(route("10.2", "Declare an array."), "10.2");
});


test("the live syllabus supplements preserve the original 0478 lessons and exam anchors", () => {
  const { sources, sections } = require("../public/assets/notes-2026.json");
  assert.equal(digest(fs.readFileSync(require.resolve("../public/assets/phase-d-notes-v1.json"))),
    "c18aa4c22e918c11b4766d55410ccd3276da16355cedad651517182fc2db072c");
  assert.match(sources["0478-syllabus"].title, /2026–2028 v6/);
  const igcse = Object.keys(original.sections).filter(key => key.includes("0478"));
  assert.equal(igcse.length, 26);
  // Changes to inherited entries are limited to the reviewed scope corrections.
  const corrections = {
    "1.1": { pitfalls: [0] },
    "3.1": { examples: [0] },
    "3.2": { points: [2] },
    "4.1": { points: [2], pitfalls: [0] },
    "4.2": { points: [2], pitfalls: [1] },
    "5.2": { points: [0, 1] },
    "6.3": { points: [1, 2], comparison: [2] },
    "8.1": { pitfalls: [0] }
  };
  for (const key of igcse) {
    const previous = original.sections[key];
    const live = sections[key];
    const code = key.split(":").at(-1);
    for (const [field, value] of Object.entries(previous)) {
      if (!Array.isArray(value)) {
        assert.deepEqual(live[field], value, key);
        continue;
      }
      const retained = value.filter((_, i) => !corrections[code]?.[field]?.includes(i));
      assert.ok(live[field].length >= value.length, key + " " + field);
      assert.deepEqual(live[field].filter(item => retained.some(old => isDeepStrictEqual(old, item))),
        retained, key + " " + field);
    }
  }
  const lesson = code => JSON.stringify(sections[igcse.find(k => k.endsWith(":" + code))]);
  assert.match(lesson("1.1"), /8-bit unsigned addition/);
  assert.match(lesson("3.1"), /MAR ← PC/);
  assert.doesNotMatch(lesson("3.2"), /\b(OCR|OMR)\b/);
  assert.match(lesson("3.2"), /resistive.*capacitive.*infra-red/);
  assert.match(lesson("4.1"), /interrupt service routine/);
  assert.match(lesson("4.2"), /prettyprint/);
  assert.match(lesson("5.2"), /time-stamped/);
  assert.match(lesson("6.3"), /rule base/);
  assert.doesNotMatch(lesson("6.3"), /explanation facility/i);
  assert.match(lesson("7.2"), /11 \/ 12 and 18 \/ 19/);
  assert.match(lesson("8.1"), /three parameters.*three levels.*0 to 1 inclusive.*ROUND\(12\.346, 2\) = 12\.35/);
  assert.match(lesson("8.3"), /WRITEFILE.*READFILE/);
  assert.doesNotMatch(lesson("9"), /\b(INNER JOIN|GROUP BY)\b/);
});

test("all 74 lessons identify syllabus pages and an assessed mark scheme entry", () => {
  const { sections, sources } = require("../public/assets/notes-2026.json");
  assert.equal(Object.keys(sections).length, 74);
  for (const [key, lesson] of Object.entries(sections)) {
    const id = key.includes("0478") ? "0478" : "9618";
    assert.ok(lesson.sources.every(ref => sources[ref.id]?.title && ref.locator), key);
    assert.ok(lesson.sources.some(ref => ref.id === id + "-syllabus" && /PDF pp?\. \d+/.test(ref.locator)), key);
    const ms = lesson.sources.filter(ref => ref.id === id + "-ms");
    assert.ok(ms.length > 0 && ms.every(ref => ref.locator.startsWith(id) && / · Q\d+.* · PDF (?:p\. \d+|pp\. \d+(?:, \d+)+)$/.test(ref.locator)), key);
    if (lesson.practiceKeys) assert.ok(lesson.practiceKeys.every(k => practice.sections[k]?.sources.some(ref =>
      ref.id === id + "-ms" && ref.pages.length && ref.textSha256)), key);
  }
  const lesson = (paper, code) => JSON.stringify(sections[course + ":paper" + paper + ":9618-" + code]);
  assert.match(lesson(1, "1.1"), /11111010.*11111011/);
  assert.match(lesson(1, "2.1"), /hybrid topology/);
  assert.match(lesson(1, "8.1"), /secondary key.*Referential integrity/);
  assert.match(lesson(1, "8.2"), /developer interface.*query processor/);
  assert.match(lesson(1, "8.3"), /two tables/);
  assert.match(lesson(2, "10.4"), /pseudocode is not required/);
  assert.match(lesson(3, "20.1"), /LDD 30.*ADD #1.*STO 30/);
  assert.match(lesson(4, "19.1"), /def insert\(tree, root, key\)/);
  assert.match(lesson(4, "20.2"), /def insert_key/);
});

test("exam comparisons stay distinct, use the right syllabus and retain continuation pages", () => {
  const { sections } = require("../public/assets/notes-2026.json");
  for (const [key, lesson] of Object.entries(sections)) {
    for (const labels of [
      lesson.points.map(point => point.keywords[0]),
      lesson.comparison.map(row => row.topic),
      lesson.sources.map(ref => ref.locator)
    ]) {
      assert.equal(new Set(labels).size, labels.length, key);
    }
  }
  const arrays = sections["caie-igcse-0478:paper2:8.2"];
  assert.ok(arrays.comparison.some(row => row.topic === "One total per row" && /reset/.test(row.keywords)));
  assert.ok(arrays.sources.some(ref => ref.locator === "0478-W25-QP-21-MS · Q11 · PDF pp. 18, 19, 20, 21, 22"));
  const sql = sections[course + ":paper1:9618-8.3"];
  assert.ok(sql.examples.some(ex => /SUM\(.*\) AS .*[\s\S]*WHERE .*[\s\S]*GROUP BY/.test(ex.text)));
  const paper4 = code => sections[course + ":paper4:9618-" + code];
  assert.ok(paper4("19.1").sources.some(ref => ref.locator === "9618/42 O/N/25 · Q3(b) · PDF pp. 29, 30, 31, 32"));
  assert.ok(paper4("19.2").comparison.some(row => /recursive return/.test(row.keywords)));
  assert.ok(paper4("20.2").examples.some(ex => /for line in source:\n +key, text.*\n +insert\(make_record/.test(ex.text)));
});

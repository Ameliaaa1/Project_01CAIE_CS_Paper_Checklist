"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { syllabusChecklists } = require("../public/assets/paperlens-data");
const original = require("../public/assets/phase-d-notes-v1.json");
const practice = require("../public/assets/section-practice-notes-v1.json");
const { loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const { resolveEvidence } = require("../src/retrieval/groundedQuestionReview");

const course = "caie-as-a-level-9618";
const entries = Object.entries(practice.sections);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const numberSystemsKey = "caie-igcse-0478:paper1:1.1";
const storageKey = "caie-igcse-0478:paper1:3.3";
const methodsKey = "caie-igcse-0478:paper2:7.2";
const paper1Sections = syllabusChecklists["caie-igcse-0478"].papers.paper1.flatMap(chapter => chapter.sections);
const paper1Keys = paper1Sections.map(section => "caie-igcse-0478:paper1:" + section.code);
const paper2Sections = syllabusChecklists["caie-igcse-0478"].papers.paper2.flatMap(chapter => chapter.sections);
const paper2Keys = paper2Sections.map(section => "caie-igcse-0478:paper2:" + section.code);
const personalKeys = ["2.1", "3.1", "4.1", "4.2", "4.3", "5.1", "5.2"].map(code => course + ":paper1:9618-" + code);
const referenceKeys = ["1.1", "1.2", "1.3", "3.2", "6.1", "6.2", "7.1", "8.1", "8.2", "8.3"]
  .map(code => course + ":paper1:9618-" + code);
const { papers } = require("../public/assets/9618").current({ syllabusChecklists }).syllabusChecklists[course];
const paperKeys = paper => papers[paper].flatMap(chapter =>
  chapter.sections.map(section => course + ":" + paper + ":" + section.code));
const asPaper2Keys = paperKeys("paper2");
const paper3Keys = paperKeys("paper3");
const paper4Keys = paperKeys("paper4");
const blockLessonKeys = [...paper1Keys, ...paper2Keys, ...personalKeys, ...referenceKeys, ...asPaper2Keys,
  ...paper3Keys, ...paper4Keys];

function revisionNoteUI() {
  const app = fs.readFileSync(require.resolve("../public/app.js"), "utf8");
  const ui = vm.createContext({ notesStatus: { REFERENCE: true, PERSONAL: true, PENDING: true } });
  for (const name of ["escapeHtml", "escapeRegExp", "markNoteKeywords", "revisionBlockProse", "renderByteAddition",
    "renderRevisionBlock", "validRevisionBlock", "renderRevisionNote", "validRevisionNote", "loadRevisionNotes"]) {
    const source = app.match(new RegExp("^function " + name + "\\(.*?\\n}", "ms"))?.[0];
    assert.ok(source, name);
    vm.runInContext(source, ui);
  }
  return ui;
}

test("note titles prefer an explicit topic and fall back to the first keyword for legacy notes", () => {
  const ui = revisionNoteUI();
  const { sections, sources } = require("../public/assets/notes-2026.json");
  const { blocks, ...lesson } = sections[numberSystemsKey];
  assert.ok(blocks);
  assert.ok(ui.validRevisionNote(lesson, sources));
  const html = ui.renderRevisionNote(lesson);
  assert.match(html, /class="note-point-label">Binary representation<\/strong>/);
  assert.doesNotMatch(html, /class="note-point-label">two stable states</);
  assert.match(html, /<strong>two stable states<\/strong>/);
  for (const topic of ["", "   ", null, 123]) {
    assert.equal(ui.validRevisionNote({ ...lesson, points: [{ ...lesson.points[0], topic }] }, sources), false);
  }
  for (const [legacy, refs] of [
    [original.sections["caie-igcse-0478:paper1:1.2"], original.sources],
    [entries[0][1], practice.sources]
  ]) {
    assert.ok(ui.validRevisionNote(legacy, refs));
    assert.ok(ui.renderRevisionNote(legacy).includes('class="note-point-label">' + legacy.points[0].keywords[0] + '</strong>'));
  }
});

test("0478 1.1 has one named topic per checklist item in order, with keywords from the body", () => {
  const { points } = require("../public/assets/notes-2026.json").sections[numberSystemsKey];
  const checklist = syllabusChecklists["caie-igcse-0478"].papers.paper1[0].sections[0];
  assert.equal(checklist.code, "1.1");
  assert.equal(points.length, 8);
  const headings = checklist.items.map(item => item.split(":")[0]);
  assert.deepEqual(points.map(point => point.topic), headings.map(heading =>
    heading === "Conversions" ? "Base conversions" : heading));
  for (const { topic, text, keywords } of points) {
    assert.ok(topic.length <= 32 && /[a-z]/i.test(topic), topic);
    assert.ok(keywords.length && keywords.every(term => term.trim() && text.includes(term)), topic);
  }
  assert.deepEqual(points.filter(p => p.text.includes("MAC addresses")).map(p => p.topic), ["Hexadecimal uses"]);
  assert.deepEqual(points.filter(p => p.text.includes("11111011")).map(p => p.topic), ["Two's complement"]);
});

test("0478 1.1 renders its blocks in reading order and omits the flat fallback", () => {
  const ui = revisionNoteUI();
  const { sections, sources } = require("../public/assets/notes-2026.json");
  const lesson = sections[numberSystemsKey];
  const { blocks, coverage, query } = lesson;
  assert.ok(ui.validRevisionNote(lesson, sources));
  assert.ok(ui.validRevisionNote({ coverage, query, blocks }, sources));
  const html = ui.renderRevisionNote(lesson);
  assert.deepEqual(blocks.map(b => b.type), [
    "flow", "comparison", "steps", "limits", "addition", "shifts", "complement", "mistakes"
  ]);
  assert.deepEqual([...html.matchAll(/<h4>(.*?)<\/h4>/g)].map(match => match[1]),
    blocks.map(b => ui.escapeHtml(b.title)));
  assert.doesNotMatch(html, /notes-key-points|Exam focus|Mark-scheme keywords|note-example|note-pitfalls/);
  assert.match(html, /Electronic switch.*Logic gates.*Registers/);
  assert.match(html, /System.*Base &amp; digits.*Place value \/ Typical uses/);
  assert.match(html, /MAC addresses, IPv6 addresses, colour codes and error codes/);
  assert.ok(html.includes("173 ÷ 16 = 10 (A) r 13 (D) → AD₁₆"));
  assert.ok(html.includes("AD₁₆ = 10 × 16 + 13 × 1 = 173₁₀"));
  assert.match(html, /1010 \| 1101 → AD/);
  assert.match(html, /16 bits.*8 bits/);
  assert.match(html, /<td>1   11  <\/td>/);
  assert.match(html, /Carry out<\/span>1<\/td><td>00011001<\/td>/);
  assert.match(html, /214 \+ 67 = 281/);
  assert.equal((html.match(/class="note-weights"/g) || []).length, 2);
  assert.match(html, /<li>128<\/li><li>64<\/li>/);
  assert.match(html, /<li>−128<\/li><li>64<\/li>/);
  assert.match(html, /−128 to \+127/);
  const shifts = blocks.find(b => b.type === "shifts");
  assert.ok(html.includes("00101101 → 01011010 (45 → 90)"));
  assert.ok(html.includes("00101101 → 00010110 (45 → 22)"));
  const start = parseInt(shifts.before, 2);
  assert.deepEqual(shifts.directions.map(dir => parseInt(dir.after, 2)), [(start << 1) & 255, start >> 1]);
  const signed = blocks.find(b => b.type === "complement");
  assert.deepEqual(signed.steps.map(s => s.bits), ["00000101", "11111010", "11111011"]);
  const escaped = ui.renderRevisionNote({ blocks: [{ type: "steps", title: "<tag>",
    steps: [{ label: "x < y", text: "<em>", example: "<script>" }] }] });
  assert.doesNotMatch(escaped, /<tag>|<em>|<script>/);
  assert.match(escaped, /&lt;script&gt;/);
});

test("invalid blocks cannot silently fall back to legacy notes", () => {
  const ui = revisionNoteUI();
  const { sections, sources } = require("../public/assets/notes-2026.json");
  const lesson = sections[numberSystemsKey];
  const [flow, table, steps, limits, addition, shifts, signed, mistakes] = lesson.blocks;
  for (const blocks of [null, {}, [], [null], [{ ...flow, type: "unknown" }], [{ ...flow, title: " " }],
    [{ ...flow, stages: [null, null] }], [{ ...table, rows: [["Binary", "2"]] }],
    [{ ...table, weights: { ...table.weights, values: [128, 64] } }],
    [{ ...steps, steps: [{ label: "Example", text: "Method", example: " " }] }],
    [{ ...limits, text: "" }], [{ ...addition, operands: ["10001010", "10201010"] }],
    [{ ...shifts, directions: [shifts.directions[0]] }], [{ ...signed, weights: table.weights }],
    [{ ...signed, steps: [{ label: "Invert", bits: "000" }] }], [limits, { ...mistakes, items: [""] }]]) {
    assert.equal(ui.validRevisionNote({ ...lesson, blocks }, sources), false, JSON.stringify(blocks));
  }
  assert.equal(ui.validRevisionNote({ coverage: "PENDING", blocks: [flow] }, sources), false);
});

test("0478 3.3 and 7.2 use pairs, steps and ordinary tables without a place-value grid", () => {
  const ui = revisionNoteUI();
  const { sections, sources } = require("../public/assets/notes-2026.json");
  for (const [id, types, widths] of [
    [storageKey, ["pair", "comparison", "steps", "pair", "flow", "comparison"], [3, 3]],
    [methodsKey, ["steps", "pair", "code", "comparison", "pair", "comparison"], [2, 4]]
  ]) {
    const record = sections[id];
    assert.ok(ui.validRevisionNote(record, sources));
    const html = ui.renderRevisionNote(record);
    assert.deepEqual(record.blocks.map(b => b.type), types);
    assert.deepEqual([...html.matchAll(/<h4>(.*?)<\/h4>/g)].map(m => m[1]),
      record.blocks.map(b => ui.escapeHtml(b.title)));
    assert.doesNotMatch(html, /note-weights|notes-key-points|Exam focus table|undefined/);
    const tables = [...html.matchAll(/<table>.*?<\/table>/gs)];
    assert.deepEqual(tables.map(([table]) => table.match(/scope="col"/g).length), widths);
    tables.forEach(([table], i) => {
      for (const [, row] of table.matchAll(/<tr><th scope="row">(.*?)<\/tr>/gs)) {
        assert.equal(row.match(/<td>/g).length, widths[i] - 1);
      }
    });
  }
  const storage = ui.renderRevisionNote(sections[storageKey]);
  assert.match(storage, /Primary storage.*Secondary storage/);
  assert.match(storage, /Magnetic.*Optical.*Solid-state/);
  assert.match(storage, /RAM fills.*Page out.*Page in/);
  const methods = ui.renderRevisionNote(sections[methodsKey]);
  assert.match(methods, /Linear search.*Bubble sort/);
  assert.match(methods, /\n    IF Scores\[i\] &gt;= 5 THEN\n        Count ← Count \+ 1/);
  assert.match(methods, /<figcaption>.*Count ends at 2\.<\/figcaption>/);
  assert.match(methods, /<td>11\n12<\/td><td>Reject\nAccept<\/td>/);
  assert.match(methods, /<td>18\n19<\/td><td>Accept\nReject<\/td>/);
});

test("optional block fields are escaped when supplied and omitted when absent", () => {
  const ui = revisionNoteUI();
  const { sections, sources } = require("../public/assets/notes-2026.json");
  const blocks = [
    { type: "comparison", title: "Compare", columns: ["<x>", "y"], rows: [["<a>", "b & c"]] },
    { type: "pair", title: "Pair", items: [{ label: "A", text: "<img>" }, { label: "B", text: "ok" }] },
    { type: "code", title: "Code", text: "Condition", code: "IF x < y THEN\n    OUTPUT <value>" }
  ];
  const lesson = { ...sections[methodsKey], blocks };
  assert.ok(ui.validRevisionNote(lesson, sources));
  const html = ui.renderRevisionNote(lesson);
  assert.doesNotMatch(html, /<x>|<a>|<img>|<value>|figcaption|undefined/);
  assert.match(html, /&lt;x&gt;.*&lt;a&gt;.*b &amp; c.*&lt;img&gt;.*x &lt; y THEN\n    OUTPUT &lt;value&gt;/s);
});

test("broken generic blocks reject the asset even when legacy points are available", async () => {
  const ui = revisionNoteUI();
  const data = require("../public/assets/notes-2026.json");
  const lesson = data.sections[methodsKey];
  const [, pair, code, table] = lesson.blocks;
  const [item] = pair.items;
  const { blocks, ...legacy } = lesson;
  assert.ok(ui.validRevisionNote(legacy, data.sources));
  for (const invalid of [
    { ...pair, items: [item] }, { ...pair, items: [item, { ...item, example: " " }] },
    { ...pair, text: null }, { ...code, code: " " }, { ...code, result: "" },
    { ...table, columns: ["One"], rows: [["One"]] },
    { ...table, columns: Array(5).fill("Col"), rows: [Array(5).fill("Cell")] },
    { ...table, rows: [["A", "B", "C"]] }, { ...table, weights: null }, { ...table, rows: [["A", " "]] },
    { type: "flow", title: "Flow", text: "Example", stages: [{ name: "A" }, { name: "B", detail: "" }] }
  ]) {
    assert.equal(ui.validRevisionNote({ ...lesson, blocks: [invalid] }, data.sources), false, JSON.stringify(invalid));
  }
  const sections = { ...data.sections, [methodsKey]: { ...lesson, blocks: [...blocks, { ...code, code: null }] } };
  ui.syllabusChecklistIndex = { sections: new Set(Object.keys(sections)) };
  ui.notesAsset = "/assets/notes-2026.json";
  ui.revisionNotesRequest = undefined;
  ui.fetch = async () => ({ ok: true, json: async () => ({ ...data, sections }) });
  await assert.rejects(ui.loadRevisionNotes(), /Notes do not match this checklist/);
  assert.equal(ui.revisionNotes, undefined);
});

test("migrated 0478 and 9618 lessons share blocks, with specialised calculations only in 1.1", () => {
  const ui = revisionNoteUI();
  const { sections, sources } = require("../public/assets/notes-2026.json");
  const types = new Set(["flow", "comparison", "steps", "pair", "code", "limits", "mistakes"]);
  assert.equal(paper1Keys.length, 18);
  assert.equal(paper2Keys.length, 8);
  for (const key of blockLessonKeys) {
    if (key === numberSystemsKey) continue; // The worked binary calculations are checked above.
    const lesson = sections[key];
    assert.ok(ui.validRevisionNote(lesson, sources), key);
    const { blocks } = lesson;
    const html = ui.renderRevisionNote(lesson);
    const signed = key === course + ":paper1:9618-1.1";
    assert.ok(blocks.every(b => types.has(b.type) || (signed && b.type === "complement")), key);
    assert.deepEqual([...html.matchAll(/<h4>(.*?)<\/h4>/g)].map(m => m[1]),
      blocks.map(b => ui.escapeHtml(b.title)), key);
    assert.doesNotMatch(html, /notes-key-points|Exam focus table|undefined/, key);
    assert.equal(html.includes("note-weights"), signed, key);
    blocks.forEach((b, i) => {
      if (b.type === "comparison") assert.notEqual(blocks[i - 1]?.type, "comparison", key);
      if (b.type === "mistakes") {
        assert.equal(i, blocks.length - 1);
        assert.ok(b.items.length === 2 || b.items.length === 3);
      }
    });
  }
});

test("0478 chapters 4–6 keep the key distinctions and worked sequences visible in the notes", () => {
  const ui = revisionNoteUI();
  const { sections } = require("../public/assets/notes-2026.json");
  const examples = {
    "4.1": /higher priority.*stack.*interrupt service routine.*restore/i,
    "4.2": /whole program.*line by line.*error report.*first error.*executable file/i,
    "5.1": /DNS server.*IP address.*HTTPS.*web server.*HTML.*CSS.*session cookie.*persistent cookie/i,
    "5.2": /validate.*distributed ledger.*hash of the previous block.*30 coins/i,
    "5.3": /Phishing.*Pharming.*Virus.*Worm.*Trojan horse.*Spyware.*Adware.*Ransomware/i,
    "6.1": /Sensor.*Microprocessor.*Actuator.*below 30%.*24%.*28%.*exactly 30%/i,
    "6.2": /mechanical structure.*electrical components.*programmable/i,
    "6.3": /user interface.*knowledge base.*inference engine.*rule base.*prediction/i
  };
  const lessons = paper1Sections.filter(section => Object.hasOwn(examples, section.code));
  assert.equal(lessons.length, 8);
  assert.equal(lessons.flatMap(section => section.items).length, 55);
  for (const { code } of lessons) {
    const html = ui.renderRevisionNote(sections["caie-igcse-0478:paper1:" + code]);
    assert.match(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), examples[code], code);
  }
});

function paper2Blocks(code) {
  return require("../public/assets/notes-2026.json").sections["caie-igcse-0478:paper2:" + code].blocks;
}

test("0478 paper 2 keeps algorithms, code and file transfers in the visible blocks", () => {
  const ui = revisionNoteUI();
  const development = paper2Blocks("7.1");
  assert.deepEqual(development[0].stages.map(s => s.name), ["Analysis", "Design", "Coding", "Testing"]);
  const trace = paper2Blocks("7.3").find(b => b.columns?.includes("Position"));
  assert.deepEqual(trace.rows.at(-1).slice(1), ["4", "3", "3"]); // Last match, not the advanced index.
  const programming = paper2Blocks("8.1").map(b => ui.renderRevisionBlock(b)).join("").replace(/<[^>]+>/g, "").replaceAll("&quot;", '"');
  assert.match(programming, /three levels.*three parameters.*decimal places.*0 to 1 inclusive/s);
  assert.match(programming, /SUBSTRING\("Quiz", 2, 2\) = "ui"/);
  const [write, read] = paper2Blocks("8.3").filter(b => b.type === "code");
  assert.match(write.code, /OPENFILE "Quiz.txt" FOR WRITE\s+WRITEFILE "Quiz.txt", Line\s+CLOSEFILE "Quiz.txt"/);
  assert.match(read.code, /OPENFILE "Quiz.txt" FOR READ\s+READFILE "Quiz.txt", Entry\s+CLOSEFILE "Quiz.txt"/);
});

test("0478 array totals and SQL results agree with the sample records", () => {
  const arrays = paper2Blocks("8.2");
  const scores = arrays.find(b => b.columns?.includes("Game 1")).rows.map(r => r.slice(1).map(Number));
  const totals = scores.map(row => row.reduce((sum, x) => sum + x, 0));
  assert.ok(arrays.find(b => b.code?.includes("Result[p]")).result.includes(totals.join(" and ")));
  const database = paper2Blocks("9");
  const blue = database[0].rows.filter(row => row[2] === "Blue");
  const [list, aggregate] = database.filter(b => b.type === "code");
  const passed = blue.filter(row => Number(row[3]) >= 5).sort((a, b) => b[3] - a[3]);
  assert.match(list.code, /WHERE House = 'Blue'\s+AND Mark >= 5\s+ORDER BY Mark DESC;/);
  assert.ok(list.result.includes(passed.map(r => r[1] + " " + r[3]).join(" followed by ")));
  assert.match(aggregate.code, /COUNT\(\*\), SUM\(Mark\)/);
  assert.ok(aggregate.result.includes(blue.length + " and " + blue.reduce((sum, r) => sum + Number(r[3]), 0)));
});

test("0478 truth tables enumerate every input and compute each intermediate signal", () => {
  const logic = paper2Blocks("10");
  const pairs = logic.find(b => b.code?.includes("NAND")).code.split("\n").slice(1);
  const circuit = logic.find(b => b.columns?.includes("A B C")).rows;
  assert.equal(pairs.length, 4);
  assert.equal(circuit.length, 8);
  pairs.forEach((row, i) => {
    const a = i >> 1, b = i & 1;
    assert.deepEqual(row.trim().split(/\s+/).map(Number), [a, b, a & b, a | b, 1 - (a & b), 1 - (a | b), a ^ b]);
  });
  circuit.forEach((row, i) => {
    const [a, b, c] = i.toString(2).padStart(3, "0").split("").map(Number);
    const d = a ^ b, e = 1 - c;
    assert.deepEqual(row, [[a, b, c].join(" "), String(d), String(e), String(d & e)]);
  });
});

test("file sizes, run lengths and parity in the worked examples agree with their inputs", () => {
  const { sections } = require("../public/assets/notes-2026.json");
  const blocks = code => sections["caie-igcse-0478:paper1:" + code].blocks;
  const examples = code => blocks(code).flatMap(b => b.steps || b.items || [])
    .map(item => item.example || "").join("\n").replaceAll(" ", "");
  const media = examples("1.2");
  assert.ok(media.includes(`${48000 * 3}×16÷8=${48000 * 3 * 16 / 8}bytes`));
  assert.ok(media.includes(`${320 * 200}×4÷8=${320 * 200 * 4 / 8}bytes`));
  const files = examples("1.3");
  assert.ok(files.includes(`Image→${640 * 480 * 8 / 8 / 1024}KiB`));
  assert.ok(files.includes(`sound→${32000 * 16 * 4 * 2 / 8 / 1024}KiB`));
  const rle = blocks("1.3").find(b => b.title.includes("RLE"));
  const [pixels, pairs, decoded] = rle.code.split("\n");
  const runs = [...pairs.matchAll(/\(([A-Z]),(\d+)\)/g)];
  const restored = runs.map(([, value, n]) => value.repeat(Number(n))).join("");
  assert.equal(restored, pixels.replace(/^Pixels|\s/g, ""));
  assert.equal(restored, decoded.split(/\s+/).at(-1));
  assert.equal(restored.length, 10);
  assert.equal(2 * runs.length, 6);

  const parity = blocks("2.2").find(b => b.type === "code");
  const bytes = parity.code.split("\n").slice(1).map(line => line.match(/([01]{7})\s+([01])$/).slice(1).join(""));
  assert.equal(bytes.length, 3);
  const failures = rows => rows.flatMap((bits, i) => [...bits].filter(bit => bit === "1").length % 2 ? [i + 1] : []);
  const columns = () => Array.from(bytes[0], (_, i) => bytes.map(r => r[i]).join(""));
  assert.deepEqual(failures(bytes), []);
  assert.deepEqual(failures(columns()), []);
  bytes[0] = parity.result.match(/[01]{7}/)[0] + bytes[0].at(-1);
  assert.deepEqual(failures(bytes), [1]);
  assert.deepEqual(failures(columns()), [3]);
});

test("block keywords match whole terms in prose once, with literal punctuation and escaped HTML", () => {
  const ui = revisionNoteUI();
  const block = {
    type: "steps", title: "RAM bank", keywords: ["RAM", "RAM bank", "I/O", "volatile", "C++", "a < b", "amp", "8 bits"],
    steps: [
      { label: "RAM", text: "SRAM RAM2 éRAM RAM_name non-volatile. RAM bank, ram and I/O.", example: "RAM < I/O" },
      { label: "I/O", text: "Use RAM for I/O and C++. Volatile." },
      { label: "Code", text: "a < b & <script>." },
      { label: "Size", text: "A byte holds 8 bits." }
    ]
  };
  const html = ui.renderRevisionBlock(block);
  assert.match(html, /<h4>RAM bank<\/h4>.*<span>RAM<\/span>/s);
  assert.ok(html.includes("SRAM RAM2 éRAM RAM_name non-volatile. <mark>RAM bank</mark>, <mark>ram</mark> and I/O."));
  assert.ok(html.includes("<code>RAM &lt; I/O</code>"));
  assert.ok(html.includes("Use RAM for <mark>I/O</mark> and <mark>C++</mark>. Volatile."));
  assert.ok(html.includes("<mark>a &lt; b</mark> &amp; &lt;script&gt;"));
  assert.ok(html.includes('A byte holds <mark class="note-quantity">8 bits</mark>.'));
  assert.equal(ui.renderRevisionBlock(block), html);
  const table = ui.renderRevisionBlock({
    type: "comparison", title: "Memory", columns: ["RAM", "ROM"], keywords: ["RAM", "ROM"],
    rows: [["RAM", "RAM and ROM"], ["ROM", "rom"]]
  });
  assert.ok(table.includes('<th scope="col">RAM</th><th scope="col">ROM</th>'));
  assert.ok(table.includes('<th scope="row">RAM</th><td><mark>RAM</mark> and <mark>ROM</mark></td>'));
  assert.ok(table.includes('<th scope="row">ROM</th><td>rom</td>'));
});

test("Block lessons only highlight selected terms and preserve the complete original markup", () => {
  const ui = revisionNoteUI();
  const { sections, sources } = require("../public/assets/notes-2026.json");
  for (const key of blockLessonKeys) {
    const lesson = sections[key];
    assert.ok(ui.validRevisionNote(lesson, sources), key);
    assert.ok(lesson.blocks.some(b => b.keywords?.length), key);
    for (const block of lesson.blocks) {
      const { keywords = [], ...plain } = block;
      const html = ui.renderRevisionBlock(block).replaceAll('<mark class="note-quantity">', "<mark>");
      assert.equal(html.replace(/<\/?mark>/g, ""), ui.renderRevisionBlock(plain), block.title);
      assert.doesNotMatch(html, /<(?:h4|h5|th|code|span|small)\b[^>]*>[^<]*<mark>/, block.title);
      const actual = [...html.matchAll(/<mark>(.*?)<\/mark>/g)].map(m => m[1].toLowerCase());
      assert.deepEqual(actual.sort(), keywords.map(term => ui.escapeHtml(term).toLowerCase()).sort(), block.title);
      assert.equal(new Set(actual).size, actual.length, block.title);
      for (const [entry] of html.matchAll(/<(p|li|td|figcaption)>(.*?)<\/\1>/gs)) {
        assert.ok((entry.match(/<mark>/g) || []).length <= 2, block.title);
      }
    }
  }
  const lesson = sections[storageKey];
  for (const keywords of [null, "RAM", [""], [" "], ["RAM", false], [" RAM"]]) {
    assert.equal(ui.validRevisionNote({ ...lesson, blocks: [{ ...lesson.blocks[0], keywords }] }, sources), false);
  }
});

test("9618 Paper 1 renders personal exam detail in the lesson itself, alongside the original sources", () => {
  const ui = revisionNoteUI();
  const { sections } = require("../public/assets/notes-2026.json");
  const lessons = personalKeys.map(key => sections[key]);
  assert.deepEqual(Object.keys(sections).filter(key => sections[key].coverage === "PERSONAL").sort(), personalKeys);
  assert.deepEqual(["points", "comparison", "examples", "pitfalls"].map(field =>
    lessons.reduce((count, lesson) => count + lesson[field].length, 0)), [90, 45, 14, 29]);
  const details = [
    /CSMA\/CD.*jam signal.*random backoff.*192\.0\.2\.128.*0\.0\.0\.19.*2001:db8::12:0:7/s,
    /floating gate.*control gate.*Reading &lt; 18.*Reading &gt; 20.*on, on, on, off and off/s,
    /MAR ← \[PC\].*PC\s+← \[PC\] \+ 1.*MDR ← \[\[MAR\]\].*CIR ← \[MDR\].*256 KiB.*512 KiB/s,
    /JMP Done.*Done = 122.*00101010.*LDX 40.*CMI.*JPE 207.*INC IX\s+skipped/s,
    /sign extension.*overflow.*AND B00000001.*Write back\s+00001101.*OR B10000000/s,
    /ready queue.*memory protection.*defragmentation.*Mean\(Total, Count\).*DLL/is,
    /lexical analysis.*Example\.java.*Example\.class.*breakpoint.*watch.*single step.*two marks per stage/is
  ];
  lessons.forEach((lesson, i) => {
    const html = ui.renderRevisionNote(lesson);
    assert.ok(html.includes("Cambridge syllabus · " + ui.escapeHtml(lesson.official)));
    assert.match(html.replace(/<\/?mark[^>]*>/g, ""), details[i], personalKeys[i]);
    assert.ok(lesson.sources.some(ref => /^9618-ch0[2-5]$/.test(ref.id)), personalKeys[i]);
    assert.ok(lesson.sources.some(ref => ref.id === "9618-ms"), personalKeys[i]);
  });
});

test("9618 visible bit operations distinguish arithmetic shift, rotation and masked write-back", () => {
  const { blocks } = require("../public/assets/notes-2026.json").sections[course + ":paper1:9618-4.3"];
  const bytes = text => text.match(/\b[01]{8}\b/g).map(bits => parseInt(bits, 2));
  const [shifts, clear, update] = blocks.filter(block => block.type === "code").map(block => bytes(block.code));
  const [x, right, signed, rotate, left, rotateLeft] = shifts;
  assert.equal(right, x >> 1);
  assert.equal(signed, (x >> 1) | (x & 128));
  assert.equal(rotate, (x >> 1) | ((x & 1) << 7));
  assert.equal(left, (x << 1) & 255);
  assert.equal(rotateLeft, left | (x >> 7));
  const [input, mask, cleared] = clear;
  assert.equal(cleared, input & mask);
  assert.equal(cleared ^ input, 1 << 4);
  const [value, keep, low, set, next, sent] = update;
  assert.equal(low, value & keep);
  assert.equal(next, low | set);
  assert.equal(sent, (value & 15) | 8);
});

test("9618 paper 1 covers all 17 sections, with ten reference lessons and seven personal lessons", () => {
  const { sections } = require("../public/assets/notes-2026.json");
  const { papers } = require("../public/assets/9618").current({ syllabusChecklists }).syllabusChecklists[course];
  const keys = papers.paper1.flatMap(ch => ch.sections.map(s => course + ":paper1:" + s.code));
  assert.deepEqual(keys.sort(), [...referenceKeys, ...personalKeys].sort());
  for (const key of referenceKeys) {
    const record = sections[key];
    assert.equal(record.coverage, "REFERENCE", key);
    assert.ok(record.sources.some(ref => ref.id === "9618-syllabus"), key);
    assert.ok(record.blocks.every(b => b.type !== "comparison" || b.columns.length <= 4), key);
  }
});

test("9618 worked examples keep their bit patterns, storage units and truth table rows", () => {
  const { sections } = require("../public/assets/notes-2026.json");
  const lesson = code => sections[course + ":paper1:9618-" + code].blocks;
  const signed = lesson("1.1").find(b => b.type === "complement");
  assert.deepEqual(signed.steps.map(s => parseInt(s.bits, 2)), [5, 255 - 5, 256 - 5]);
  const [subtract, overflow] = lesson("1.1").filter(b => b.type === "code");
  for (const b of [subtract, overflow]) {
    const [a, b2, sum] = b.code.match(/[01]{8}/g).map(bits => parseInt(bits, 2));
    assert.equal((a + b2) & 255, sum);
  }
  const [bitmap, audio] = lesson("1.2").filter(b => b.type === "code");
  assert.ok(bitmap.code.replaceAll(",", "").includes((300 * 200 * 16 / 8) + " bytes"));
  assert.ok(audio.code.replaceAll(",", "").includes((8000 * 16 * 2 * 2 / 8) + " bytes"));
  const [basic, inverse, circuit] = lesson("3.2").filter(b => b.type === "comparison");
  const rows = n => Array.from({ length: 2 ** n }, (_, i) => i.toString(2).padStart(n, "0"));
  assert.deepEqual(basic.rows.map(row => row[0]), rows(2));
  assert.deepEqual(inverse.rows.map(row => row[0]), rows(2));
  for (const [i, pair] of rows(2).entries()) {
    const [a, b] = [...pair].map(Number);
    assert.deepEqual(basic.rows[i], [pair, String(a & b), String(a | b), String(a ^ b)]);
    assert.deepEqual(inverse.rows[i], [pair, String(1 - (a & b)), String(1 - (a | b))]);
  }
  assert.deepEqual(circuit.rows.map(row => row[0]), rows(3));
  for (const [abc, ...values] of circuit.rows) {
    const [a, b, c] = [...abc].map(Number);
    const p = a & (1 - b);
    assert.deepEqual(values, [p, p | c, p ^ c].map(String));
  }
});

test("9618 SQL blocks run in order in a fresh in-memory database and keep namesakes separate", () => {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const { blocks } = require("../public/assets/notes-2026.json").sections[course + ":paper1:9618-8.3"];
  const selects = [];
  try {
    for (const { code, result } of blocks.filter(b => b.type === "code")) {
      assert.ok(result);
      if (code.startsWith("SELECT")) selects.push(db.prepare(code).all().map(row => Object.values(row)));
      else db.exec(code);
    }
    assert.deepEqual(selects, [
      [[14, 18], [12, 14]],
      [[3, 42, 14, 10, 18]],
      [[1, "Ana", 24], [2, "Ana", 18]]
    ]);
    assert.deepEqual(db.prepare("SELECT BillID FROM Bill WHERE Paid = FALSE").all().map(row => row.BillID), [12]);
    assert.throws(() => db.exec("INSERT INTO Bill (BillID, CustomerID, Cost) VALUES (15, 99, 5)"), /FOREIGN KEY/);
  } finally {
    db.close();
  }
});

test("9618 Paper 2 uses reference blocks with results for every worked example", () => {
  const { sections } = require("../public/assets/notes-2026.json");
  assert.equal(asPaper2Keys.length, 12);
  for (const key of asPaper2Keys) {
    const lesson = sections[key];
    assert.equal(lesson.coverage, "REFERENCE", key);
    assert.ok(lesson.sources.some(source => source.id === "9618-ms"), key);
    for (const b of lesson.blocks) {
      if (b.type === "code") assert.ok(b.result?.trim(), b.title);
      if (b.type === "comparison") assert.ok(b.columns.length >= 2 && b.columns.length <= 4, b.title);
    }
  }
});

test("9618 Paper 2 traces record inclusive counts, queue order and the first invalid input", () => {
  const { sections } = require("../public/assets/notes-2026.json");
  const blocks = code => sections[course + ":paper2:9618-" + code].blocks;
  const range = blocks("9.2").find(b => b.columns?.includes("Count"));
  let count = 0, total = 0;
  assert.deepEqual(range.rows, [2, 3, 5, 6].map(value => {
    const inside = value >= 3 && value <= 5;
    if (inside) { count++; total += value; }
    return [String(value), inside ? "Yes" : "No", String(count), String(total)];
  }));

  const queue = blocks("10.4").find(b => b.code?.includes("Rear"));
  const order = queue.code.split("\n").slice(1).map(line => {
    const [, slots, front, rear, size] = line.match(/^\[(.+)\]\s+(\d+)\s+(\d+)\s+(\d+)$/);
    const data = slots.split(" ");
    assert.equal((Number(front) - 1 + Number(size)) % data.length + 1, Number(rear));
    return Array.from({ length: Number(size) }, (_, i) => data[(Number(front) - 1 + i) % data.length]).join("");
  });
  assert.deepEqual(order, ["AB", "ABC", "BC", "BCD"]);

  const trace = blocks("12.3").find(b => b.columns?.includes("Bad"));
  const values = [5, 0, 8];
  const rows = [["Start", "1", "FALSE", "–"]];
  let i = 0, bad = false;
  while (i < values.length && !bad) {
    const value = values[i++];
    bad = value < 1 || value > 10;
    rows.push(["Read " + value, String(i + 1), String(bad).toUpperCase(), "–"]);
  }
  assert.deepEqual(trace.rows, [...rows, ["Exit", "3", "TRUE", "TRUE"]]);
});

test("9618 advanced theory and practical lessons cover the current Paper 3 and 4 sections separately", () => {
  const { sections } = require("../public/assets/notes-2026.json");
  assert.equal(paper3Keys.length, 15);
  assert.equal(paper4Keys.length, 4);
  const topics = papers.paper3.flatMap(chapter => chapter.sections).slice(0, 8);
  assert.deepEqual(topics.map(section => section.code),
    ["13.1", "13.2", "13.3", "14.1", "14.2", "15.1", "15.2", "16.1"].map(code => "9618-" + code));
  assert.equal(topics.flatMap(section => section.items).length, 15);
  for (const key of [...paper3Keys, ...paper4Keys]) {
    const lesson = sections[key];
    assert.equal(lesson.coverage, "REFERENCE", key);
    assert.ok(lesson.sources.some(source => source.id === "9618-ms"), key);
    for (const block of lesson.blocks) {
      if (block.type === "code") assert.ok(block.result?.trim(), block.title);
      if (block.type === "comparison") assert.ok(block.columns.length >= 2 && block.columns.length <= 4, block.title);
    }
  }
  for (const key of paper4Keys) {
    assert.ok(sections[key].blocks.some(b => b.type === "code"), key);
    assert.doesNotMatch(JSON.stringify(sections[key].blocks), /declarative|low-level programming/i, key);
  }
});

test("9618 16.2 shows each RPN stack, including the correct order for division and subtraction", () => {
  const { sections } = require("../public/assets/notes-2026.json");
  const { code, result } = sections[course + ":paper3:9618-16.2"].blocks.find(b => b.code?.startsWith("RPN"));
  const [expression, , ...rows] = code.split("\n");
  const stack = [];
  const tokens = expression.trim().split(/\s+/).slice(1);
  assert.deepEqual(tokens, ["8", "6", "2", "/", "-"]);
  assert.equal(rows.length, tokens.length);
  tokens.forEach((token, i) => {
    if (token === "/" || token === "-") {
      const right = stack.pop(), left = stack.pop();
      stack.push(token === "/" ? left / right : left - right);
    } else stack.push(Number(token));
    assert.equal(rows[i][0], token);
    assert.deepEqual(JSON.parse(rows[i].match(/\[[^\]]*\]/)[0]), stack);
  });
  assert.deepEqual(stack, [5]);
  assert.match(result, /evaluates to 5/);
});

test("9618 15.2 adder tables give the low bit and the carry for every input", () => {
  const { blocks } = require("../public/assets/notes-2026.json").sections[course + ":paper3:9618-15.2"];
  const adders = blocks.filter(block => block.columns?.[0] === "A B");
  assert.equal(adders.length, 2);
  for (const [index, table] of adders.entries()) {
    const width = index + 2;
    const expected = Array.from({ length: 2 ** width }, (_, n) => {
      const [a, b, cin] = n.toString(2).padStart(width, "0");
      const total = Number(a) + Number(b) + Number(cin ?? 0);
      return [a + " " + b, ...(cin === undefined ? [] : [cin]), String(total % 2), String(Math.floor(total / 2))];
    });
    assert.deepEqual(table.rows, expected, table.title);
  }
});

test("all 74 lessons use blocks and the 30 exam practice cards retain the original rendering path", () => {
  const ui = revisionNoteUI();
  const notes = require("../public/assets/notes-2026.json");
  assert.equal(blockLessonKeys.length, 74);
  assert.deepEqual([...blockLessonKeys].sort(), Object.keys(notes.sections).sort());
  assert.equal(entries.length, 30);
  for (const [id, card] of entries) {
    assert.ok(!Object.hasOwn(card, "blocks") && ui.validRevisionNote(card, practice.sources), id);
    const html = ui.renderRevisionNote(card);
    assert.equal((html.match(/class="note-point-label"/g) || []).length, card.points.length, id);
    assert.equal(html.includes("Exam focus table"), card.comparison.length > 0, id);
    assert.equal(html.includes("note-formula"), card.examples.some(e => e.kind === "formula"), id);
    assert.equal(html.includes("<pre "), card.examples.some(e => e.kind === "pseudocode"), id);
    assert.match(html, /<strong>/, id);
    assert.doesNotMatch(html, /class="note-blocks"|<mark>/, id);
  }
});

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
      if (key === numberSystemsKey && field === "points") {
        // The original explanations now sit inside longer, reordered checklist topics.
        for (const { text } of retained) {
          assert.equal(live.points.filter(point => point.text.includes(text)).length, 1, text);
        }
        continue;
      }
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
      lesson.points.map(point => point.topic || point.keywords[0]),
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

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const vm = require("node:vm");
const { once } = require("node:events");
const { test } = require("node:test");

const publicDir = path.resolve(__dirname, "../public");
const { syllabusChecklists } = require("../public/assets/paperlens-data");
const app = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
const handleRequest = require("../server");

function loadMarkupFunctions(names, bindings = {}) {
  const context = vm.createContext(bindings);
  for (const name of names) {
    const source = app.match(new RegExp(`^function ${name}\\(.*?[\\n]}`, "ms"))?.[0];
    assert.ok(source, name);
    vm.runInContext(source, context);
  }
  return context;
}

test("only chapter one’s first syllabus section starts open for each unlocked course", () => {
  const sectionId = (code, syllabusId, paperKey) => [syllabusId, paperKey, code].join("-");
  const { chapterSectionList } = loadMarkupFunctions(["chapterSectionList"], {
    advancedSyllabusId: "caie-as-a-level-9618",
    supplementalLogicKey: "9618-logic",
    sectionId,
    sectionDisplayTitle: section => section.title,
    sectionCoursePaper: (_, paper) => paper,
    syllabusKey: (...parts) => parts.join(":"),
    revisionNotesMarkup: () => "",
    sectionExamQuestions: () => "",
    syllabusProgressMarkup: () => "",
    sectionChecklist: () => ""
  });
  for (const [syllabusId, syllabus] of Object.entries(syllabusChecklists)) {
    const open = [];
    for (const [paperKey, chapters] of Object.entries(syllabus.papers)) {
      for (const chapter of chapters) {
        const html = chapterSectionList(chapter, syllabusId, paperKey, false);
        const sections = [...html.matchAll(/<details class="syllabus-section" id="([^"]+)"( open)?>/g)];
        assert.equal(sections.length, chapter.sections.length);
        open.push(...sections.filter(([, , expanded]) => expanded).map(([, id]) => id));
        const locked = chapterSectionList(chapter, syllabusId, paperKey, true);
        assert.match(locked, /<div class="syllabus-section-list" inert>/);
        assert.doesNotMatch(locked, /<details class="syllabus-section"[^>]* open>/);
      }
    }
    const first = syllabus.papers.paper1[0].sections[0];
    assert.deepEqual(open, [sectionId(first.code, syllabusId, "paper1")]);
  }
});

test("a Notes card opens its exact subpart from the clickable copy, with separate PDF buttons", () => {
  const progress = new Map();
  const { sectionPracticeCard } = loadMarkupFunctions([
    "sectionPracticeCard", "safeOfficialPdfUrl", "rootFinderQuestionId",
    "questionCardTitle", "escapeHtml", "cleanQuestionText", "progressBadge"
  ], { questionProgress: id => progress.get(id) || { completed: false, label: "" } });
  for (const variantId of ["0478-S25-QP-11-Q1-A-I", "0478-S25-QP-13-Q1-A-I"]) {
    const match = {
      scopeId: variantId,
      printedReference: "1(a)(i)",
      excerpt: "1 Compare <two> binary values.",
      marks: 1,
      sourceReferences: {
        questionPaper: { url: "/textbook_syllabus/pastpaper/question.pdf", pages: [3] },
        markScheme: { url: "/textbook_syllabus/pastpaper/answers.pdf", pages: [7] }
      }
    };
    const card = sectionPracticeCard(match, "Data representation");
    const buttons = [...card.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)];
    assert.equal(buttons.length, 4);
    assert.equal(buttons[0][1].match(/data-section-question-scope="([^"]+)"/)[1], variantId);
    assert.equal(buttons[0][1].match(/data-question-practice-id="([^"]+)"/)[1], variantId);
    assert.match(buttons[0][1], /class="question-card-open section-practice-open" type="button"/);
    assert.match(buttons[0][2], /Q1\(a\)\(i\)[\s\S]* · 1 mark[\s\S]*Compare &lt;two&gt; binary values\./);
    assert.doesNotMatch(buttons[0][2], /<button\b/);
    assert.match(buttons[1][1], /data-question-preview-pdf-url="[^"]+question\.pdf#page=3"/);
    assert.equal(buttons[1][2], "Question paper");
    assert.match(buttons[2][1], /data-question-preview-pdf-url="[^"]+answers\.pdf#page=7"/);
    assert.equal(buttons[2][2], "Mark scheme");
    assert.equal(buttons[3][1].match(/data-question-practice-id="([^"]+)"/)[1], variantId);
    assert.equal(buttons[3][2], "Open question");
    assert.equal([...card.matchAll(/data-section-question-scope=/g)].length, 1);
    const rootId = variantId.replace(/-A-I$/, "");
    progress.set(rootId, { completed: true, needsRevision: true, label: "Completed · Needs revision" });
    const reviewed = sectionPracticeCard(match, "Data representation");
    assert.match(reviewed, /data-progress-tone="needs-review">Completed · Needs revision</);
    assert.match(reviewed, />Review<\/button>/);
    assert.ok(reviewed.includes(`data-question-practice-id="${variantId}"`));
  }
});

test("landing focus stays on the viewer heading and leaves button focus indicators intact", () => {
  const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
  const css = fs.readFileSync(path.join(publicDir, "styles.css"), "utf8");
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="practiceTitle"/);
  assert.match(html, /<h2 id="practiceTitle" tabindex="-1">/);
  assert.match(app, /showModalLayer\("practiceModal", "practice-modal-open", \$\("practiceTitle"\), trigger\)/);
  assert.match(css, /#practiceTitle:focus\s*{\s*outline:\s*none;\s*}/);
  assert.match(css, /\.practice-dialog :is\(button, input, textarea, summary, a, \[tabindex\]\):focus-visible\s*{\s*outline: 2px solid var\(--blue\)/);
});

test("homepage and auth pages reference the public ICO and serve the same bytes", async t => {
  const server = http.createServer(handleRequest);
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const url of ["/index.html", "/login.html", "/signup.html"]) {
    const response = await fetch(origin + url);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<link rel="icon" href="\/favicon\.ico" sizes="16x16 32x32 48x48"\s*\/>/);
  }
  const icon = await fetch(origin + "/favicon.ico");
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get("content-type"), "image/vnd.microsoft.icon");
  const bytes = Buffer.from(await icon.arrayBuffer());
  assert.deepEqual(bytes, fs.readFileSync(path.join(publicDir, "favicon.ico")));
  assert.equal(bytes.readUInt16LE(2), 1);
  assert.equal(bytes.readUInt16LE(4), 3);
  assert.ok(bytes.length < 6000);
  assert.equal((await fetch(origin + "/unlisted.ico")).status, 403);
});

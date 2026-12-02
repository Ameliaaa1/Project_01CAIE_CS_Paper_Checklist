const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { extractPdfGeometry, footerItemsForPage } = require("../src/ingestion/pdfGeometry");

function textItem(text, x, yTop, { width = 14, size = 11 } = {}) {
  const pageHeight = 840;
  const height = 14;
  return {
    text,
    x,
    y: pageHeight - yTop - height,
    width,
    height,
    size,
    bboxTopLeft: [x, yTop, x + width, yTop + height],
  };
}

test("repeated lower-page glyphs remain body text when printed beside content", () => {
  const task = textItem("TASK", 58, 695, { width: 26 });
  const taskNumber = textItem("3", 88, 695, { width: 7 });
  const body = textItem("Find", 103, 696, { width: 23 });
  const name = textItem("TheBoard", 220, 749, { width: 54 });
  const belongsToName = textItem("in", 277, 748);
  const centeredBodyNumber = textItem("3", 300, 754, { width: 7, size: 8 });
  const differentColumn = textItem("Candidate", 92, 753, { width: 55 });
  const footer = footerItemsForPage([task, taskNumber, body, name, belongsToName, centeredBodyNumber, differentColumn], 600, 840);
  assert.equal(footer.size, 0);
});

test("footer detection accepts complete printed signatures and isolated lower-page numbering", () => {
  const copyright = textItem("©", 45, 795, { size: 8 });
  const owner = textItem("UCLES", 63, 794, { width: 29, size: 8 });
  const year = textItem("2025", 98, 794, { width: 25, size: 8 });
  const pageNumber = textItem("12", 296, 795, { width: 9, size: 8 });
  const turn = textItem("[Turn", 492, 794, { width: 26 });
  const over = textItem("over", 523, 794, { width: 24 });
  const unrotated = footerItemsForPage([copyright, owner, year, pageNumber, turn, over], 600, 840);
  assert.equal(unrotated.size, 6);
});

test("legacy symbolic glyph decoding is bound to PDF resource and raw glyph box", async () => {
  const root = path.resolve(__dirname, "../public/textbook_syllabus/pastpaper/caie-igcse-0478");
  // The two real PDFs exercise different native font resource subtypes,
  // Identity-H and an older embedded Type 1 subset without ToUnicode.
  const cases = [
    ["2019-March/0478_m19_qp_12.pdf", "IDENTITY_FONT_LEGACY_SYMBOL"],
    ["2024-May-June/0478_s24_qp_12.pdf", "SIMPLE_FONT_LEGACY_SYMBOL"],
  ];
  for (const [file, mapping] of cases) {
    const geometry = await extractPdfGeometry(path.join(root, file));
    const verifiedTick = geometry.pages.flatMap((page) => page.items)
      .find((item) => item.text === "✓" && item.verifiedGlyphs?.some((proof) => proof.sourceText === "3"
        && proof.fontMappings.some((font) => font.mapping === mapping)));
    assert.ok(verifiedTick, mapping);
    assert.equal(verifiedTick.regionType, "content");
    assert.deepEqual(verifiedTick.sourceCharRange, { start: 0, end: 1 });
    assert.ok(verifiedTick.sourceGeometryVerified);
  }
});

test("rotating a PDF visual path retains ordered native curve and quadrilateral points", () => {
  const toolDir = path.resolve(__dirname, "../tools/pdf_inspector");
  const fixture = JSON.stringify({
    rect: [10, 10, 80, 36],
    items: [
      { kind: "curve", itemIndex: 2, points: [[10, 12], [27, 13], [54, 36], [80, 15]] },
      { kind: "quad", itemIndex: 3, points: [[20, 10], [80, 18], [13, 29], [79, 36]] },
    ],
  });
  const result = spawnSync("python3", ["-c", [
    "import json, sys",
    "sys.path.insert(0, sys.argv[1])",
    "from extract_text_blocks import rotated_drawing",
    "print(json.dumps(rotated_drawing(json.loads(sys.argv[2]), 100, 200, 90)))",
  ].join("\n"), toolDir, fixture], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const drawing = JSON.parse(result.stdout);
  assert.deepEqual(drawing.rawRect, [10, 10, 80, 36]);
  assert.deepEqual(drawing.rect, [164, 10, 190, 80]);
  assert.deepEqual(drawing.items[0].points, [[188, 10], [187, 27], [164, 54], [185, 80]]);
  assert.deepEqual(drawing.items[1].points, [[190, 20], [182, 80], [171, 13], [164, 79]]);
  assert.deepEqual(drawing.items[1].rawPoints, [[20, 10], [80, 18], [13, 29], [79, 36]]);
  assert.deepEqual(drawing.items.map((item) => item.itemIndex), [2, 3]);
});

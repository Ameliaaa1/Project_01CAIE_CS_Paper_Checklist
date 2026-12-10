"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { realpath } = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");

const projectRoot = path.resolve(__dirname, "../..");
const pdfTool = path.join(projectRoot, "tools/pdf_inspector/inspect_sitewide_batch2_arithmetic_scheme.py");
const corpus = path.join(projectRoot, "public/textbook_syllabus/pastpaper") + path.sep;
const exec = promisify(execFile);

async function observeBatch2Pdf(source, page, box) {
  assert.ok(source?.url.startsWith("/textbook_syllabus/pastpaper/") && source.pages.includes(page) &&
    /^[a-f0-9]{64}$/.test(source.fileHash), "Batch 2 source page is not bound");
  const filename = path.resolve(projectRoot, "public", "." + decodeURIComponent(source.url));
  assert.ok(filename.startsWith(corpus) && filename === await realpath(filename), "Expected a direct native corpus source");
  const { stdout } = await exec("python3", ["-B", pdfTool, filename, source.fileHash, String(page), JSON.stringify(box)],
    { maxBuffer: 4 * 1024 * 1024 });
  return JSON.parse(stdout);
}

module.exports = { observeBatch2Pdf };

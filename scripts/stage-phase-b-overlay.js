#!/usr/bin/env node
"use strict";

const fs = require("node:fs/promises");
const { COPYFILE_EXCL } = require("node:fs").constants;
const path = require("node:path");
const { parseArgs } = require("node:util");
const { loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const {
  loadPhaseBRelease, PHASE_B_RELEASE_DIRECTORY, PHASE_B_RELEASE_FILES, PHASE_B_RELEASE_SHA256,
} = require("../src/retrieval/phaseBCandidate");

async function main() {
  const { values } = parseArgs({ options: { source: { type: "string" } } });
  if (!values.source) throw new Error("Supply the signed Phase B candidate directory with --source");
  const root = await fs.realpath(path.join(__dirname, ".."));
  const source = path.resolve(values.source);
  const directory = path.join(root, PHASE_B_RELEASE_DIRECTORY);
  const index = await loadProductionRagIndex();
  await loadPhaseBRelease({ root, directory: source, index });

  const temporary = await fs.mkdtemp(path.join(path.dirname(directory), ".phase-b-overlay-stage-"));
  let reused = false;
  try {
    for (const file of PHASE_B_RELEASE_FILES) {
      const destination = path.join(temporary, file);
      await fs.copyFile(path.join(source, file), destination, COPYFILE_EXCL);
      await fs.chmod(destination, 0o644);
    }
    await loadPhaseBRelease({ root, directory: temporary, index });
    await fs.chmod(temporary, 0o755);
    try {
      await fs.rename(temporary, directory);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      await loadPhaseBRelease({ root, directory, index });
      reused = true;
    }
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
  console.log(JSON.stringify({
    status: "PASS_PHASE_B_OVERLAY_STAGED",
    directory: PHASE_B_RELEASE_DIRECTORY,
    manifestSha256: PHASE_B_RELEASE_SHA256,
    files: PHASE_B_RELEASE_FILES,
    reused,
  }, null, 2));
}

if (require.main === module) main().catch(error => {
  console.error("Phase B staging failed: " + error.message);
  process.exitCode = 1;
});

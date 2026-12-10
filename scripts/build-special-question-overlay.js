"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs, promisify } = require("node:util");
const { loadProductionRagIndex } = require("../src/retrieval/productionRagIndex");
const { loadPhaseBRelease } = require("../src/retrieval/phaseBCandidate");
const { FORMAT, PATCH_FILE, CELL_CODE_FILE, SPECIAL_OVERLAY_DIRECTORY, applyPatches, digest, flowDigest,
  loadSpecialQuestionOverlay, overlaySources } = require("../src/retrieval/specialQuestionOverlay");
const { compileChoicePatches } = require("../src/ingestion/specialQuestionChoices");
const { compileGridPatches } = require("../src/ingestion/specialQuestionGrids");
const { compileDiagramPatches } = require("../src/ingestion/specialQuestionDiagrams");
const { linedGridRequests, compileLinedGridPatches } = require("../src/ingestion/specialQuestionLinedGrids");
const { compileMatchingPatches } = require("../src/ingestion/specialQuestionMatching");
const { compileDrawingPatches } = require("../src/ingestion/specialQuestionDrawing");
const { compileParallelTablePatches } = require("../src/ingestion/specialQuestionParallelTables");
const { compileCellCodeFormats } = require("../src/ingestion/specialQuestionCellCode");
const { PRACTICE_FILE, applyPracticePatches } = require("../src/retrieval/specialQuestionPractice");

const root = path.resolve(__dirname, "..");
const exec = promisify(execFile);
const kinds = ["choices", "grids", "diagrams"];
const sha256 = /^[a-f0-9]{64}$/;
const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");

async function readEvidence(kind, filename) {
  const bytes = await fs.readFile(filename);
  const audit = JSON.parse(bytes);
  const gridCategories = ["BConfirmed", "BContinuations", "CConfirmed"];
  const rows = kind === "grids" ? gridCategories.flatMap(category =>
    (audit.results[category] || []).map(row => ({ ...row, gridCategory: category })))
    : audit.rows.filter(row => kind === "choices"
      ? row.status.startsWith("CONFIRMED_") || row.status === "TABLE_TICK_CONTROL_IS_TEXT_INPUT"
      : kind === "matching" ? row.status === "CONFIRMED_SOURCE_OPTIONS"
        : kind === "drawing" || row.decision.startsWith("CONFIRMED_"));
  const byQuestion = new Map();
  for (const row of rows) {
    const items = byQuestion.get(row.questionId) || [];
    items.push(row);
    byQuestion.set(row.questionId, items);
  }
  return { byQuestion, sha256: digest(bytes) };
}

async function verifySource(record, observations, checkedPdfs) {
  const source = record.sourceReferences.questionPaper;
  if (!source.url?.startsWith("/textbook_syllabus/pastpaper/") || !sha256.test(source.fileHash)) {
    throw new Error("Invalid original question PDF reference");
  }
  const filename = path.resolve(root, "public", "." + source.url);
  const pdfRoot = path.join(root, "public", "textbook_syllabus", "pastpaper") + path.sep;
  if (!filename.startsWith(pdfRoot) || await fs.realpath(filename) !== filename) {
    throw new Error("Original question PDF is outside the direct corpus path");
  }
  if (!checkedPdfs.has(filename)) checkedPdfs.set(filename, digest(await fs.readFile(filename)));
  if (checkedPdfs.get(filename) !== source.fileHash || observations.some(row =>
    (row.pdfSha256 || row.expectedPdfSha256 || row.sourcePdfSha256) !== source.fileHash)) {
    throw new Error("Audit evidence does not match its original question PDF");
  }
}

async function observeLinedGrids(index, renderedFlowFor, stage) {
  const requests = [];
  const questions = index.listQuestions({}, { includeWithdrawn: true });
  for (const { questionId, withdrawn } of questions) {
    if (withdrawn) continue;
    const { record } = index.getQuestion(questionId);
    requests.push(...linedGridRequests(record, renderedFlowFor(record)));
  }
  const filename = path.join(stage, ".lined-grid-scan.json");
  await fs.writeFile(filename, jsonBytes(requests), { flag: "wx" });
  const helper = path.join(root, "tools/pdf_inspector/verify_lined_table_answers.py");
  const { stdout } = await exec("python3", [helper, root, filename], { maxBuffer: 12 * 1024 * 1024 });
  await fs.unlink(filename);

  const proofs = JSON.parse(stdout);
  if (Object.keys(proofs).length !== requests.length) throw new Error("Incomplete native lined-table verification");
  const byQuestion = new Map();
  for (const request of requests) {
    const list = byQuestion.get(request.questionId) || [];
    list.push(request);
    byQuestion.set(request.questionId, list);
  }
  return { requests, proofs, byQuestion, scannedQuestions: questions.length,
    evidenceSha256: digest(jsonBytes({ requests, proofs })) };
}

function linedGridReceipt({ requests, proofs, scannedQuestions, byQuestion, evidenceSha256 }) {
  const rows = requests.map(({ questionId, scopeId, nodeId, page, url, pdfSha256, cells }) => {
    const observed = proofs[nodeId].cells;
    const mixedCells = observed.filter(cell => cell.printedAnswerRows);
    const mixedSlots = mixedCells.flatMap(cell => cell.printedAnswerRows.flatMap(row => row.parts))
      .filter(part => part.slotId).length;
    return { questionId, scopeId, nodeId, page, url, pdfSha256, cells: cells.length, mixedCells: mixedCells.length,
      mixedSlots, lineCount: observed.reduce((sum, cell) => sum + cell.lineCount, 0) };
  });
  return { scannedQuestions, questions: byQuestion.size, tables: rows.length, evidenceSha256, rows };
}

async function extendOverlay(values) {
  const tableExtension = Boolean(values.parallel || values["cell-code"]);
  const practiceExtension = Boolean(values.kmaps || values.formulas);
  if (!sha256.test(values["from-sha256"] || "") || !values.output || tableExtension === practiceExtension) {
    throw new Error("Specify --from-sha256, a fresh --output, and evidence for one overlay layer");
  }
  const index = await loadProductionRagIndex();
  const presentation = await loadPhaseBRelease({ index });
  const renderedFlowFor = record => presentation.renderedFlowFor(record);
  const from = path.resolve(values.from);
  const destination = path.resolve(values.output);
  if (from === destination) throw new Error("The verified overlay must remain unchanged");
  const prior = await loadSpecialQuestionOverlay({ directory: from, manifestSha256: values["from-sha256"], index, renderedFlowFor });
  if (tableExtension && prior.manifest.files[CELL_CODE_FILE]) throw new Error("Cell-code extension already exists");
  if (prior.manifest.files[PRACTICE_FILE]) throw new Error("Practice extension already exists");
  const work = new Map();
  for (const kind of ["parallel", "cell-code", "kmaps", "formulas"]) {
    if (!values[kind]) continue;
    const evidence = await fs.readFile(values[kind]);
    const audit = JSON.parse(evidence);
    if (!Array.isArray(audit.rows)) throw new Error("Invalid source audit rows: " + kind);
    if (kind === "cell-code" && audit.specialManifestHash !== values["from-sha256"]) {
      throw new Error("Code audit is not bound to the selected overlay");
    }
    work.set(kind, { evidence, audit });
  }
  try {
    await fs.lstat(destination);
    throw new Error("An existing overlay is present. Pass a fresh --output path.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const stage = await fs.mkdtemp(path.join(path.dirname(destination), ".special-question-overlay-stage-"));
  try {
    await fs.chmod(stage, 0o755);
    await fs.mkdir(path.join(stage, "crops"));
    const manifest = { ...prior.manifest, files: { ...prior.manifest.files },
      evidenceSha256: { ...prior.manifest.evidenceSha256, priorSpecialOverlay: values["from-sha256"] } };
    for (const [kind, { evidence }] of work) manifest.evidenceSha256[kind] = digest(evidence);
    const patchBytes = await fs.readFile(path.join(from, PATCH_FILE));
    if (digest(patchBytes) !== manifest.files[PATCH_FILE].sha256) throw new Error("Prior patch bytes changed");
    const rows = new Map(JSON.parse(patchBytes).map(row => [row.questionId, row]));
    for (const [name, binding] of Object.entries(manifest.files)) {
      if (name === PATCH_FILE) continue;
      const bytes = await fs.readFile(path.join(from, name));
      if (digest(bytes) !== binding.sha256) throw new Error("Prior crop changed: " + name);
      await fs.writeFile(path.join(stage, name), bytes, { flag: "wx" });
    }
    const put = async (name, bytes) => {
      await fs.writeFile(path.join(stage, name), bytes, { flag: "wx" });
      manifest.files[name] = { bytes: bytes.length, sha256: digest(bytes) };
    };
    const checkedPdfs = new Map();
    const applied = [];
    const held = [];
    const formats = [];
    const byQuestion = evidence => Map.groupBy(evidence, row => row.questionId);
    for (const [questionId, proofs] of byQuestion(work.get("parallel")?.audit.rows || [])) {
      const found = index.getQuestion(questionId);
      if (!found || found.questionId !== questionId || found.withdrawn) throw new Error("Invalid source question " + questionId);
      const record = found.record;
      await verifySource(record, proofs, checkedPdfs);
      const flow = renderedFlowFor(record);
      const row = rows.get(questionId) || { questionId, pdfSha256: record.sourceReferences.questionPaper.fileHash,
        baseFlowSha256: flowDigest(flow), patches: [] };
      const renderedCrops = new Map();
      const writeCrop = async proof => {
        const source = record.sourceReferences.questionPaper;
        if (proof.url !== source.url || proof.sourcePdfSha256 !== source.fileHash) throw new Error("Wrong paper crop");
        const helper = path.join(root, "tools/pdf_inspector/render_special_question_crop.py");
        const { stdout } = await exec("python3", [helper, path.join(root, "public", source.url),
          source.fileHash, String(proof.page), JSON.stringify(proof.geometry.bbox)],
        { encoding: "buffer", maxBuffer: 12 * 1024 * 1024 });
        const assetSha256 = digest(stdout);
        const visualAsset = `crops/${assetSha256}.png`;
        renderedCrops.set(visualAsset, stdout);
        return { visualAsset, assetSha256 };
      };
      const newPatches = await compileParallelTablePatches(proofs, flow, record, { writeCrop });
      for (const patch of newPatches) {
        if (row.patches.some(old => old.at === patch.at || old.remove.some(index => patch.remove.includes(index)))) {
          held.push({ questionId, scopeId: patch.scopeId, page: patch.page, reason: "PRIOR_PATCH_PRESERVATION" });
          continue;
        }
        row.patches.push(patch);
        for (const node of patch.structures) {
          if (node.visualAsset && !manifest.files[node.visualAsset]) {
            await put(node.visualAsset, renderedCrops.get(node.visualAsset));
          }
        }
        applied.push({ questionId, scopeId: patch.scopeId, page: patch.page, at: patch.at });
      }
      if (row.patches.length) {
        applyPatches(record, flow, row);
        rows.set(questionId, row);
      }
    }
    const compiledCode = (work.get("cell-code")?.audit.rows || [])
      .filter(row => row.cells.some(cell => cell.status === "VERIFIED_LOST_INDENT"));
    for (const [questionId, proofs] of byQuestion(compiledCode)) {
      const record = index.getQuestion(questionId)?.record;
      if (!record) throw new Error("Unknown source question " + questionId);
      await verifySource(record, proofs.map(proof => ({ pdfSha256: proof.source.fileHash })), checkedPdfs);
      const flow = renderedFlowFor(record);
      const patch = rows.get(questionId);
      const projection = patch ? applyPatches(record, flow, patch) : undefined;
      const formatted = compileCellCodeFormats(proofs, flow, record, projection);
      if (formatted) formats.push(formatted);
    }
    const practiceRows = [];
    if (practiceExtension) {
      const geometry = byQuestion(work.get("kmaps")?.audit.rows || []);
      const formulae = byQuestion(work.get("formulas")?.audit.rows || []);
      const ids = [...new Set([...geometry.keys(), ...formulae.keys()])].sort();
      for (const questionId of ids) {
        const found = index.getQuestion(questionId);
        if (!found || found.questionId !== questionId || found.withdrawn) throw new Error("Invalid practice source " + questionId);
        const { record } = found;
        const base = prior.presentationFor(questionId) || {
          renderedFlow: renderedFlowFor(record), structures: record.content.subQuestionStructure[0].semanticNodes,
          changedStructures: [],
        };
        const mapProofs = geometry.get(questionId) || [];
        const formulaProofs = formulae.get(questionId) || [];
        await verifySource(record, [...mapProofs, ...formulaProofs], checkedPdfs);
        const renderedCrops = new Map();
        const writeCrop = async proof => {
          const source = record.sourceReferences.questionPaper;
          const helper = path.join(root, "tools/pdf_inspector/render_special_question_crop.py");
          const { stdout } = await exec("python3", [helper, path.join(root, "public", source.url),
            source.fileHash, String(proof.page), JSON.stringify(proof.geometry.bbox)],
          { encoding: "buffer", maxBuffer: 12 * 1024 * 1024 });
          const assetSha256 = digest(stdout);
          const visualAsset = `crops/${assetSha256}.png`;
          renderedCrops.set(visualAsset, stdout);
          return { visualAsset, assetSha256 };
        };
        const patches = [];
        if (mapProofs.length) {
          const { compileKmapPatches } = require("../src/ingestion/specialQuestionKmaps");
          patches.push(...await compileKmapPatches(mapProofs, base.renderedFlow, record, { structures: base.structures }));
        }
        if (formulaProofs.length) {
          const { compileFormulaPatches } = require("../src/ingestion/specialQuestionFormulae");
          patches.push(...await compileFormulaPatches(formulaProofs, base.renderedFlow, record, { structures: base.structures, writeCrop }));
        }
        if (!patches.length) throw new Error("No verified practice patch produced for " + questionId);
        for (const patch of patches) {
          patch.removeBindings = patch.remove.map(index => ({
            index, sha256: flowDigest(base.renderedFlow.question[index]),
          }));
        }
        const row = { questionId, pdfSha256: record.sourceReferences.questionPaper.fileHash,
          baseFlowSha256: flowDigest(base.renderedFlow), patches };
        applyPracticePatches(record, base, row);
        for (const patch of patches) {
          for (const node of patch.structures) {
            if (node.visualAsset && !manifest.files[node.visualAsset]) await put(node.visualAsset, renderedCrops.get(node.visualAsset));
          }
          applied.push({ questionId, scopeId: patch.scopeId, page: patch.page, item: patch.items[0].type });
        }
        practiceRows.push(row);
      }
    }
    const sorted = [...rows.values()].sort((a, b) => a.questionId.localeCompare(b.questionId));
    await put(PATCH_FILE, practiceExtension ? patchBytes : jsonBytes(sorted));
    if (practiceRows.length) {
      await put(PRACTICE_FILE, jsonBytes(practiceRows));
      manifest.practiceQuestionCount = practiceRows.length;
      manifest.practicePatchCount = practiceRows.reduce((sum, row) => sum + row.patches.length, 0);
    }
    manifest.questionCount = sorted.length;
    manifest.patchCount = sorted.reduce((sum, row) => sum + row.patches.length, 0);
    if (formats.length) {
      await put(CELL_CODE_FILE, jsonBytes(formats));
      manifest.cellCodeQuestionCount = formats.length;
      manifest.cellCodeCount = formats.reduce((sum, row) => sum + row.formats.length, 0);
    }
    const bytes = jsonBytes(manifest);
    const manifestSha256 = digest(bytes);
    await fs.writeFile(path.join(stage, "manifest.json"), bytes, { flag: "wx" });
    await loadSpecialQuestionOverlay({ directory: stage, manifestSha256, index, renderedFlowFor });
    await fs.rename(stage, destination);
    console.log(JSON.stringify({ status: "PASS", manifestSha256, directory: destination,
      priorPatches: prior.manifest.patchCount, patchCount: manifest.patchCount, questionCount: manifest.questionCount,
      codeCells: manifest.cellCodeCount, codeQuestions: manifest.cellCodeQuestionCount,
      practicePatches: manifest.practicePatchCount, practiceQuestions: manifest.practiceQuestionCount, applied, held }, null, 2));
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    choices: { type: "string" }, grids: { type: "string" }, diagrams: { type: "string" },
    matching: { type: "string" }, drawing: { type: "string" },
    output: { type: "string" },
    from: { type: "string" }, "from-sha256": { type: "string" },
    parallel: { type: "string" }, "cell-code": { type: "string" },
    kmaps: { type: "string" }, formulas: { type: "string" },
    "without-phase-b": { type: "boolean" },
  } });
  if (values.from) return extendOverlay(values);
  if (kinds.some(kind => !values[kind])) throw new Error("Specify --choices, --grids and --diagrams audit JSON");
  const selectedKinds = [...kinds, ...["matching", "drawing"].filter(kind => values[kind])];
  const results = await Promise.all(selectedKinds.map(kind => readEvidence(kind, values[kind])));
  const evidence = Object.fromEntries(selectedKinds.map((kind, index) => [kind, results[index]]));
  const index = await loadProductionRagIndex();
  const presentation = values["without-phase-b"] ? null : await loadPhaseBRelease({ index });
  const renderedFlowFor = record => presentation?.renderedFlowFor(record) || record.content.subQuestionStructure[0].renderedFlow;
  const requested = path.resolve(values.output || path.join(root, SPECIAL_OVERLAY_DIRECTORY));
  try {
    await fs.lstat(requested);
    throw new Error("An existing overlay is present. Pass a fresh --output path.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await fs.mkdir(path.dirname(requested), { recursive: true });
  const stage = await fs.mkdtemp(path.join(path.dirname(requested), ".special-question-overlay-stage-"));
  try {
    await fs.chmod(stage, 0o755);
    await fs.mkdir(path.join(stage, "crops"), { mode: 0o755 });
    const files = {};
    const rows = [];
    const checkedPdfs = new Map();
    const applied = [];
    const held = [];
    const compilers = { choices: compileChoicePatches, grids: compileGridPatches, diagrams: compileDiagramPatches,
      matching: compileMatchingPatches, drawing: compileDrawingPatches };
    const lined = await observeLinedGrids(index, renderedFlowFor, stage);
    const ids = new Set([...results.flatMap(result => [...result.byQuestion.keys()]), ...lined.byQuestion.keys()]);
    for (const questionId of [...ids].sort()) {
      const found = index.getQuestion(questionId);
      if (!found || found.questionId !== questionId || found.withdrawn) continue;
      const record = found.record;
      const source = record.sourceReferences.questionPaper;
      const visualCrop = async row => {
        if (row.url !== source.url || row.sourcePdfSha256 !== source.fileHash) {
          throw new Error("Crop request does not match its question PDF");
        }
        const helper = path.join(root, "tools/pdf_inspector/render_special_question_crop.py");
        const { stdout } = await exec("python3", [helper, path.join(root, "public", source.url), source.fileHash,
          String(row.page), JSON.stringify(row.geometry.bbox)], { encoding: "buffer", maxBuffer: 12 * 1024 * 1024 });
        const assetSha256 = digest(stdout);
        const visualAsset = `crops/${assetSha256}.png`;
        if (!files[visualAsset]) {
          await fs.writeFile(path.join(stage, visualAsset), stdout, { flag: "wx" });
          files[visualAsset] = { bytes: stdout.length, sha256: assetSha256 };
        }
        return { visualAsset, assetSha256 };
      };
      const flow = renderedFlowFor(record);
      const row = { questionId, pdfSha256: source.fileHash, baseFlowSha256: flowDigest(flow), patches: [] };
      for (const kind of kinds) {
        const observations = evidence[kind].byQuestion.get(questionId);
        if (!observations?.length) continue;
        await verifySource(record, observations, checkedPdfs);
        const compilerInput = kind === "grids"
          ? observations.reduce((group, item) => {
            (group[item.gridCategory] ||= []).push(item);
            return group;
          }, {})
          : observations;
        const patches = await compilers[kind](compilerInput, flow, record, { root, writeCrop: visualCrop });
        if (patches.length) {
          row.patches.push(...patches);
          applied.push({ kind, questionId, scopeIds: [...new Set(patches.map(patch => patch.scopeId))],
            patches: patches.length });
        }
        const heldRows = observations.filter(item => !patches.some(patch => {
          if (kind === "diagrams") return patch.evidenceOrdinal === item.candidateOrdinal;
          const page = item.pdfPage || item.page || item.sourceBoxGroups?.[0]?.page || item.sourceChoiceTables?.[0]?.page;
          return patch.scopeId === item.scopeId && patch.page === page;
        })).map(item => ({ scopeId: item.scopeId, category: item.category || item.status || item.issues?.join(", "),
          ...(item.decision && { decision: item.decision, evidenceOrdinal: item.candidateOrdinal }) }));
        if (heldRows.length) held.push({ kind, questionId, observations: heldRows });
      }
      const linedRequests = lined.byQuestion.get(questionId);
      if (linedRequests) {
        const patches = compileLinedGridPatches(linedRequests, lined.proofs, flow, record);
        row.patches.push(...patches);
        applied.push({ kind: "linedGrids", questionId, scopeIds: [...new Set(patches.map(patch => patch.scopeId))],
          patches: patches.length });
      }

      const matchingScopes = new Set();
      for (const kind of ["matching", "drawing"]) {
        const candidates = evidence[kind]?.byQuestion.get(questionId) || [];
        const observations = kind === "drawing" ? candidates.filter(item => !matchingScopes.has(item.scopeId)) : candidates;
        if (!observations.length) continue;
        await verifySource(record, observations, checkedPdfs);
        const patches = await compilers[kind](observations, flow, record, { root, writeCrop: visualCrop });
        for (const patch of patches) {
          if (kind === "matching") matchingScopes.add(patch.scopeId);
          const old = row.patches.find(old => old.at === patch.at || old.remove.some(index => patch.remove.includes(index)));
          if (old) {
            held.push({kind, questionId, observations: [{scopeId:patch.scopeId, category:"PRIOR_PRESENTATION_OWNS_SOURCE"}]});
            continue;
          }
          row.patches.push(patch);
          applied.push({kind, questionId, scopeIds:[patch.scopeId], patches:1});
        }
      }

      if (!row.patches.length) continue;
      applyPatches(record, flow, row);
      rows.push(row);
    }
    const used = new Set(rows.flatMap(row => row.patches.flatMap(patch =>
      patch.structures.map(node => node.visualAsset).filter(Boolean))));
    for (const name of Object.keys(files)) {
      if (!used.has(name)) {
        await fs.unlink(path.join(stage, name));
        delete files[name];
      }
    }
    const patchBytes = jsonBytes(rows);
    files[PATCH_FILE] = { bytes: patchBytes.length, sha256: digest(patchBytes) };
    await fs.writeFile(path.join(stage, PATCH_FILE), patchBytes, { flag: "wx" });
    const patchCount = rows.reduce((total, row) => total + row.patches.length, 0);
    const manifest = { format: FORMAT, source: overlaySources(index),
      evidenceSha256: { ...Object.fromEntries(kinds.map(kind => [kind, evidence[kind].sha256])),
        linedGrids: lined.evidenceSha256,
        ...Object.fromEntries(selectedKinds.filter(kind => !kinds.includes(kind)).map(kind => [kind, evidence[kind].sha256])) },
      questionCount: rows.length, patchCount, files };
    const manifestBytes = jsonBytes(manifest);
    await fs.writeFile(path.join(stage, "manifest.json"), manifestBytes, { flag: "wx" });
    const manifestSha256 = digest(manifestBytes);
    await loadSpecialQuestionOverlay({ directory: stage, manifestSha256, index, renderedFlowFor });
    await fs.rename(stage, requested);
    console.log(JSON.stringify({ status: "PASS", directory: requested, manifestSha256, questionCount: rows.length,
      patchCount, crops: used.size, verifiedSourcePdfs: new Set([...checkedPdfs.keys(),
        ...lined.requests.map(request => path.join(root, "public", request.url))]).size,
      applied, held, linedGrids: linedGridReceipt(lined) }, null, 2));
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });


"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const [repository, anchorPath, outfile] = process.argv.slice(2);
if (!repository || !anchorPath || !outfile) {
  throw new Error("Usage: node scripts/gate1-r2-audit/anchors.js <repo-root> <anchor-json> <new-report-json>");
}
const root = path.resolve(repository);
const { extractPdfGeometry, sliceQuestionPaper, linearizeSourceLayout,
  buildFormalSemanticIR, validateSourceOwnership, validateMarkSourceProvenance,
  validateSourceBoundSemanticEvidence } = require(path.join(root, "src/ingestion"));
const { inventory } = require(path.join(root, "scripts/validate-paper-corpus"));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const canonical = v => JSON.stringify(v);
(async () => {
  const input = fs.readFileSync(anchorPath);
  const anchors = JSON.parse(input);
  const sourceRoot = path.join(root, "public/textbook_syllabus/pastpaper");
  const { documents } = await inventory(sourceRoot);
  const qps = new Map(documents.filter(row => row.role === "QP").map(row => [row.fileHash, row]));
  const records = [];
  for (const anchor of anchors) {
    const paper = qps.get(anchor.pdfSha256);
    if (!paper) throw new Error(`MISSING_ANCHOR_SOURCE ${anchor.caseId}`);
    const filename = path.join(sourceRoot, paper.sourcePath);
    const sourcePdfSha256 = digest(fs.readFileSync(filename));
    const geometry = await extractPdfGeometry(filename);
    const question = sliceQuestionPaper(geometry, { paperId: path.basename(filename, ".pdf") })
      .find(entry => entry.id === anchor.questionId);
    if (!question) throw new Error(`MISSING_ANCHOR_QUESTION ${anchor.caseId}`);
    const ir = buildFormalSemanticIR({ question, geometry, linearizeSourceLayout,
      sourcePdfSha256, privateMarkSourceFile: filename });
    const ownership = validateSourceOwnership(ir);
    const evidence = validateSourceBoundSemanticEvidence(ir);
    const markProof = validateMarkSourceProvenance(ir);
    const expectedLeaves = anchor.leaves.map(([id,,, marks]) => [id, marks]);
    const observedLeaves = question.leafQuestions.map(leaf => [leaf.id, leaf.marks]);
    const expectedAllocations = anchor.marks;
    const observedAllocations = ir.nodes.filter(node => node.nodeType === "MARK_VALUE_SOURCE")
      .map(node => [node.ownerQuestionId, node.sourceText, node.sourceSpanIds]);
    const expectedSlots = anchor.ast.map(([leaf,,, slots]) => [leaf, slots]);
    const observedSlots = ir.nodes.filter(node => node.nodeType === "PSEUDOCODE_AST")
      .map(node => [node.ownerQuestionId, (node.responseSlots || []).map(slot => [slot.slotId, slot.sourceSpanIds || []])]);
    const sourceIdentityConserved = sourcePdfSha256 === anchor.pdfSha256;
    const leafOrderAndScoresConserved = canonical(expectedLeaves) === canonical(observedLeaves);
    const scoreTextAndSpansConserved = expectedAllocations.every(mark =>
      observedAllocations.some(actual => canonical(actual) === canonical(mark)));
    const physicalSlotsConserved = canonical(expectedSlots) === canonical(observedSlots);
    const scoreTotalConserved = question.marks === anchor.topLevel.at(-1);
    const userConfirmedControl = ["HR-05", "HR-08"].includes(anchor.caseId);
    const existingPrintedCodeLinesConserved = anchor.ast.every(([leaf,, lines]) => {
      if (!userConfirmedControl) return true;
      const ast = ir.nodes.find(node => node.nodeType === "PSEUDOCODE_AST" && node.ownerQuestionId === leaf);
      return canonical(lines.map(line => [line.text, line.slotIds]))
        === canonical((ast?.orderedLines || []).map(line => [line.text, line.slotIds]));
    });
    const checks = { sourceIdentityConserved, leafOrderAndScoresConserved,
      scoreTextAndSpansConserved, physicalSlotsConserved, scoreTotalConserved, existingPrintedCodeLinesConserved,
      ownershipPass: ownership.status === "PASS", boundSemanticEvidencePass: evidence.status === "PASS" };
    records.push({
      caseId: anchor.caseId, questionId: anchor.questionId, relativePdf: paper.sourcePath, sourcePdfSha256,
      formalSemanticIrHash: ir.formalSemanticIrHash, checks,
      existingMarkProvenance: { status: markProof.status, failures: markProof.failures },
      relevantChanges: Object.fromEntries(Object.entries({expectedLeaves, observedLeaves, expectedAllocations, observedAllocations, expectedSlots, observedSlots})
        .filter(([k]) => (k.includes("Leaves") && !leafOrderAndScoresConserved)
          || (k.includes("Allocations") && !scoreTextAndSpansConserved)
          || (k.includes("Slots") && !physicalSlotsConserved))),
      failures: [...ownership.failures, ...evidence.failures], status: Object.values(checks).every(Boolean) ? "PASS" : "BLOCKED",
    });
  }
  fs.writeFileSync(outfile, JSON.stringify({ anchorEvidenceSha256: digest(input), records }, null, 2) + "\n", { flag: "wx" });
  for (const r of records) console.log(r.caseId, r.status, Object.keys(r.checks).filter(k => !r.checks[k]), r.existingMarkProvenance.status);
  process.exitCode = records.every(row => row.status === "PASS") ? 0 : 1;
})().catch(error => { console.error(error); process.exitCode = 1; });

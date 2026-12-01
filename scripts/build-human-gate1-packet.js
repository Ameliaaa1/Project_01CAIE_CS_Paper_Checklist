#!/usr/bin/env node
"use strict";

const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const { createInterface } = require("node:readline");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { parseArgs } = require("node:util");
const { sha256File } = require("../src/ingestion/hash");

const ROOT = path.resolve(__dirname, "..");
const PREVIEW = path.join(ROOT, "output", "candidate-v2");
const json = value => JSON.stringify(value, null, 2) + "\n";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const ANCHOR_CASES = ["HR-01", "HR-04", "HR-05", "HR-08", "HC-01", "HC-02"];
const REPRESENTATIVES = [
  ["Wave 3 list and completion", "9618-W22-QP-32-Q11"],
  ["Wave 3 source ownership", "9618-S25-QP-33-Q11"],
  ["Wave 4 printed FOR boundary", "0478-W22-QP-23-Q2"],
  ["Wave 4 fixed tokens and writable slots", "0478-M22-QP-22-Q2"],
  ["Wave 4 native introduction", "0478-W19-QP-21-Q1"],
  ["Wave 5 self-contained context", "0478-M19-QP-12-Q1"],
  ["Wave 5 original pre-release material", "0478-M19-QP-22-Q1"],
  ["Wave 6 character conservation", "0478-S24-QP-23-Q8"],
];

function structureCounts(entry) {
  const nodes = entry.structures || [];
  return {
    tables: nodes.filter(node => node.nodeType === "TABLE").length,
    bulletLists: nodes.filter(node => node.nodeType === "LIST").length,
    pseudocodeCompletions: nodes.filter(node => node.nodeType === "PSEUDOCODE_AST").length,
    printedCodeLines: nodes.filter(node => node.nodeType === "PSEUDOCODE_FIXED_LINE" && node.fixedText).length,
    editableCodeSlots: nodes.filter(node => node.nodeType === "PSEUDOCODE_AST").reduce((sum, node) => sum + (node.responseSlots || []).length, 0),
    visualRegions: nodes.filter(node => node.nodeType === "VISUAL_SEMANTIC_REGION").length,
  };
}

function areaCounts(areas) {
  return (areas || []).reduce((counts, area) => {
    const type = area.type || "UNSPECIFIED";
    counts[type] = (counts[type] || 0) + 1;
    return counts;
  }, {});
}

function hasBoundEarlierLeaf(entry) {
  return entry.children.some((child, index) => {
    const dependency = child.contextDependency;
    if (dependency?.kind !== "EARLIER_LEAF" || !dependency.sources?.length) return false;
    return dependency.sources.every(source => {
      const earlier = entry.children.slice(0, index).find(item => item.id === source.leafQuestionId);
      const ids = new Set((earlier?.questionSourceTrace || []).map(item =>
        [item.page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":")));
      return source.sourceSpanIds.length > 0 && source.sourceSpanIds.every(id => ids.has(id));
    });
  });
}

function buildPacket(index, integrity, anchors, linkedContextQuestion) {
  const entries = new Map(index.entries.map(entry => [entry.questionId, entry]));
  if (entries.size !== 1690) throw new Error("Validated candidate question IDs are not unique.");
  const selections = new Map();
  const include = (reason, questionId) => {
    const entry = entries.get(questionId);
    if (!entry) throw new Error(`Required Human Gate #1 question missing: ${questionId}`);
    const reasons = selections.get(questionId) || [];
    reasons.push(reason);
    selections.set(questionId, reasons);
    return entry;
  };
  for (const caseId of ANCHOR_CASES) {
    const anchor = anchors.find(row => row.caseId === caseId);
    if (!anchor) throw new Error(`Required accepted human-review anchor missing: ${caseId}`);
    const entry = include(caseId, anchor.questionId);
    if (entry.sourceTrace.questionPaper.fileHash !== anchor.pdfSha256) {
      throw new Error(`Human anchor PDF identity changed: ${caseId}`);
    }
  }
  for (const [reason, questionId] of REPRESENTATIVES) include(reason, questionId);
  const linked = include("Wave 5 cross-leaf source binding", linkedContextQuestion);
  if (!hasBoundEarlierLeaf(linked)) {
    throw new Error("The linked-context representative must bind exact earlier-leaf source spans.");
  }

  const byScope = (syllabus, paperNumber) => index.entries.filter(entry => entry.paper.syllabus === syllabus
    && String(entry.paper.paperNumber) === paperNumber);
  const withTableOrVisual = entry => {
    const structures = structureCounts(entry);
    return structures.tables > 0 || structures.visualRegions > 0 || (entry.children || []).some(child =>
      (child.responseAreas || []).some(area => /(?:visual|table|diagram)/i.test(String(area.type || ""))));
  };
  const withCode = entry => {
    const structures = structureCounts(entry);
    return structures.printedCodeLines > 0 || [entry.parent, ...entry.children].some(node => node.layoutBlocks.some(block => block.type === "code"));
  };
  const take = (reason, candidates, count) => {
    const unused = candidates.filter(entry => !selections.has(entry.questionId));
    if (unused.length < count) throw new Error(`Too few validated questions for packet coverage: ${reason}`);
    for (const entry of unused.slice(0, count)) include(reason, entry.questionId);
  };
  const pageCount = entry => entry.sourceTrace.questionPaper.sourcePages.length;
  const richestFirst = (first, second) => pageCount(second) - pageCount(first) || first.questionId.localeCompare(second.questionId);
  take("9618 Paper 3 cross-modal coverage", byScope("9618", "3").filter(withTableOrVisual).sort(richestFirst), 2);
  take("9618 Paper 4 programming coverage", byScope("9618", "4").filter(withCode).sort(richestFirst), 2);
  const printedParent = entry => entry.parent?.status === "PRESENT"
    && Boolean(entry.parent.text) && entry.parent.sourceSpanIds.length > 0;
  const diagram = index.entries.filter(entry => entry.paper.syllabus === "0478" && withTableOrVisual(entry)
    && [entry.parent, ...entry.children].some(node => /\b(?:trace table|flowchart|truth table|logic gate)\b/i.test(node.text || "")));
  take("0478 trace table or diagram coverage", diagram.sort((a, b) =>
    Number(printedParent(b)) - Number(printedParent(a)) || richestFirst(a, b)), 1);
  const preservedParent = [...selections.keys()].map(id => entries.get(id)).find(printedParent);
  if (preservedParent) include("Retained source-bound printed parent control", preservedParent.questionId);
  if (selections.size < 15 || selections.size > 20) throw new Error("Human Gate #1 sample count is outside 15–20.");

  const questions = [...selections].map(([questionId, reviewCoverage]) => {
    const entry = entries.get(questionId);
    return {
      questionId, reviewCoverage, paperId: entry.paperId,
      syllabus: entry.paper.syllabus, year: entry.paper.year, session: entry.paper.session, component: entry.paper.component,
      originalPdf: path.posix.join("..", "public", "textbook_syllabus", entry.paper.storageKey),
      sourcePages: entry.sourceTrace.questionPaper.sourcePages,
      sourcePdfSha256: entry.sourceTrace.questionPaper.fileHash,
      sourceFormalSemanticIrHash: entry.sourceFormalSemanticIrHash,
      parent: entry.parent,
      preReleaseContext: entry.preReleaseContext,
      responseAreas: areaCounts(entry.responseAreas),
      children: entry.children.map(child => ({
        id: child.id, label: child.normalizedLabel, questionText: child.questionText,
        contextText: child.contextText, contextDependency: child.contextDependency,
        marks: child.marks, responseAreas: areaCounts(child.responseAreas), sourcePages: child.sourcePages,
        markSchemeStatus: child.markScheme.status,
      })),
      marks: entry.marks,
      markSchemeStatus: entry.markScheme.status,
      markSchemeEntryCount: entry.markScheme.entries.length,
      structures: structureCounts(entry),
      renderingQuality: entry.renderingQuality,
      canonicalPublishable: entry.canonicalPublishable,
    };
  });
  return {
    status: "AWAITING_HUMAN_GATE_1_REVIEW",
    validationReportSha256: integrity.validationReportSha256,
    candidateIndexSha256: integrity.hashes.indexSha256,
    contextCoverage: {
      earlierLeafContextQuestionId: linked.questionId,
      printedParentControlQuestionId: preservedParent?.questionId || null,
    },
    questionCount: questions.length,
    questions,
  };
}

function quote(value) {
  return String(value).split("\n").map(line => `> ${line}`).join("\n");
}

function markdown(packet) {
  const out = [
    "# Human Gate #1 人工抽检包", "",
    `共 ${packet.questionCount} 道候选题。请按 PDF 的物理页码核对题干、上下文、分值、作答区域和结构，再决定是否批准。`,
    "", `候选索引 SHA-256 \`${packet.candidateIndexSha256}\``, "",
  ];
  for (const item of packet.questions) {
    const areas = Object.entries(item.responseAreas).map(([type, count]) => `${type} × ${count}`).join("、");
    out.push(
      `## ${item.questionId}`, "",
      item.reviewCoverage.join(" · "), "",
      `[原卷 PDF](${encodeURI(item.originalPdf)}) · PDF 页 ${item.sourcePages.join("、")}`, "",
      `总分 ${item.marks.declared} · 子题合计 ${item.marks.leafSum ?? "不适用"} · 分值校验 ${item.marks.valid ? "PASS" : "BLOCKED"}`, "",
      `父题干状态 \`${item.parent.status}\` · 评分方案 \`${item.markSchemeStatus}\`（${item.markSchemeEntryCount} 项）`, "",
      item.parent.text ? quote(item.parent.text) : "父题名下无独立题干。", "",
      `渲染质量 \`${item.renderingQuality.status}\` · 候选发布校验 \`${item.canonicalPublishable ? "PASS" : "BLOCKED"}\``, "",
      `表格 ${item.structures.tables} · 列表 ${item.structures.bulletLists} · 固定代码行 ${item.structures.printedCodeLines} · 代码槽 ${item.structures.editableCodeSlots} · 图形区 ${item.structures.visualRegions}`, "",
    );
    if (item.preReleaseContext?.text) out.push(
      `原卷 Section A 材料 · PDF 页 ${item.preReleaseContext.sourcePages.join("、")}`, "",
      quote(item.preReleaseContext.text), "",
    );
    if (areas) out.push(`题级作答区 ${areas}`, "");
    for (const child of item.children) {
      const parts = Object.entries(child.responseAreas).map(([type, count]) => `${type} × ${count}`);
      const earlier = child.contextDependency?.kind === "EARLIER_LEAF"
        ? child.contextDependency.sources.map(source => `${source.leafQuestionId}（${source.sourceSpanIds.length} 个来源片段）`).join("、") : "";
      out.push(`### ${child.label} · ${child.marks ?? "未分配"} 分 · PDF 页 ${child.sourcePages.join("、")}`, "",
        quote(child.questionText), "",
        earlier ? `引用前序小题 ${earlier}\n`
          : child.contextText ? `继承的上下文\n\n${quote(child.contextText)}\n` : "",
        `作答区 ${parts.join("、") || "无"} · 评分方案 \`${child.markSchemeStatus}\``, "");
    }
  }
  return out.join("\n") + "\n";
}

async function readCandidateIndex(file) {
  const metadata = [];
  const entries = [];
  let phase = "METADATA";
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    if (phase === "METADATA" && line === '"entries":[') {
      phase = "ENTRIES";
    } else if (phase === "METADATA") {
      metadata.push(line);
    } else if (phase === "ENTRIES" && line === "]") {
      phase = "END";
    } else if (phase === "ENTRIES") {
      entries.push(JSON.parse(line.replace(/,$/, "")));
    } else if (phase === "END" && line === "}") {
      phase = "COMPLETE";
    } else {
      throw new Error("Unexpected candidate index record framing.");
    }
  }
  if (phase !== "COMPLETE") throw new Error("Incomplete candidate index.");
  return { ...JSON.parse(metadata.join("\n").replace(/,\s*$/, "") + "}"), entries };
}

async function main() {
  const { values } = parseArgs({ options: {
    "linked-context-question": { type: "string" },
  } });
  if (!values["linked-context-question"]) {
    throw new Error("Usage: node scripts/build-human-gate1-packet.js --linked-context-question <verified Wave 5 earlier-leaf QID>");
  }
  const indexPath = path.join(PREVIEW, "candidate-question-index.json");
  const storePath = path.join(PREVIEW, "candidate-question-store.json");
  const [integrityBytes, indexSha256, storeSha256, anchorBytes] = await Promise.all([
    fs.readFile(path.join(PREVIEW, "candidate-rendering-integrity.json")),
    sha256File(indexPath),
    sha256File(storePath),
    fs.readFile(path.join(ROOT, "data", "phase1-wave3-human-anchors-final.json")),
  ]);
  const integrity = JSON.parse(integrityBytes);
  const index = await readCandidateIndex(indexPath);
  const anchors = JSON.parse(anchorBytes);
  if (integrity.status !== "PASS" || integrity.stats?.questionPaperCount !== 216
    || integrity.stats?.questionCount !== 1690 || integrity.stats?.canonicalPublishable !== 1690
    || integrity.stats?.blockedQuestionCount !== 0 || index.sourceLabel !== "PAPERLENS_CANDIDATE_V2_PREVIEW"
    || integrity.validationReportSha256 !== index.validationReportSha256
    || indexSha256 !== integrity.hashes?.indexSha256 || storeSha256 !== integrity.hashes?.storeSha256) {
    throw new Error("Human Gate #1 packet requires the exact passing 216-paper Candidate v2 bundle.");
  }
  const packet = buildPacket(index, integrity, anchors, values["linked-context-question"]);
  packet.acceptedAnchorFileSha256 = sha256(anchorBytes);
  const output = path.join(ROOT, "data", "human-gate1-spotcheck-packet");
  const markdownPath = output + ".md";
  await fs.writeFile(markdownPath, markdown(packet), { flag: "wx" });
  try {
    await fs.writeFile(output + ".json", json(packet), { flag: "wx" });
  } catch (error) {
    await fs.rm(markdownPath);
    throw error;
  }
  process.stdout.write(json({ status: packet.status, questionCount: packet.questionCount, packet: markdownPath }));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { buildPacket, markdown };

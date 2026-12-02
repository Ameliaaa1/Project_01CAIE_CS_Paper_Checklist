#!/usr/bin/env node
"use strict";

const { createReadStream, readFileSync, writeFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const data = path.join(root, "data");
const preview = path.join(root, "output", "candidate-v2");
const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const html = input => String(input ?? "").replace(/[&<>"']/g, character => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
const title = "PaperLens · Human Gate #1 R2";

function evidenceRows(audit) {
  const branches = audit.evidence;
  return [
    ["符号字体", branches.geometry.report.symbolicAsciiEmissionCases],
    ["页脚误删正文", branches.geometry.report.falseFooterCases],
    ["后续章节标题", branches.boundary.report.audits.sectionTrailers.cases],
    ["矢量赋值箭头", branches.pseudocode.report.findings.missingVectorArrow],
    ["二维表格", branches.figures.report.findings.nativeRuledTableMissingStructuredCoverage],
    ["正文方括号索引", branches.boundary.report.audits.nonRightBracketRemovals.cases],
    ["画图作答区", branches.figures.report.findings.responseBoxOverlapsPromptOrOtherLeaf
      .filter(row => row.areaType === "visual_response_area")],
  ];
}

const rowQuestion = row => row.questionId || row.binding?.questionId;
const rowPage = row => row.page || row.pageNumber || row.source?.[0]?.page;

function priorReviewByQuestion(report) {
  return new Map(report.split("\n").filter(line => /^\| \*\*\d{2}\*\*/.test(line)).map(line => {
    const [identity, status, , discrepancy, pending] = line.split(" | ");
    const id = identity.match(/`([^`]+)`/)?.[1];
    if (!id || !status || !discrepancy || !pending) throw new Error("Original human review record cannot be located");
    return [id, { status, discrepancy, pending: pending.replace(/ \|$/, "") }];
  }));
}

function candidateContainsRepair(reason, evidence, entry) {
  if (!entry) return false;
  const page = rowPage(evidence);
  const child = entry.children.find(item => item.id === (evidence.leafId || evidence.ownerQuestionId));
  if (reason === "画图作答区") {
    return (child?.responseAreas || entry.responseAreas || []).some(area => area.pageNumber === page
      && area.source?.detection === "native_prompt_to_score_gap" && area.bbox
      && area.bbox.yMin > area.source.promptBottomY && area.bbox.yMax < area.source.scoreTopY);
  }
  if (reason === "二维表格") {
    return entry.structures.some(node => node.projectionRole === "SOURCE_GRID" && node.sourcePageNumbers.includes(page)
      && node.rowCount === evidence.rowCount && node.columnCount === evidence.columnCount
      && toArrayBounds(node.sourceBbox).every((value, axis) => Math.abs(value - evidence.bboxTopLeft[axis]) < 1));
  }
  if (reason === "矢量赋值箭头") {
    return entry.structures.some(node => node.nodeType === "PSEUDOCODE_AST"
      && node.orderedLines?.some(line => line.text.includes("←") && line.drawingOperator?.drawingId === evidence.drawingId));
  }
  if (reason === "正文方括号索引") return (child?.questionText || entry.parent.text || "").includes(evidence.value);
  if (reason === "页脚误删正文") {
    const normalize = text => String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
    const source = normalize(evidence.item?.sourceSpanText);
    return source.length > 2 && [entry.parent.text, entry.preReleaseContext?.text, ...entry.children.map(item => item.questionText)]
      .some(text => normalize(text).includes(source));
  }
  if (reason === "符号字体") {
    return /[✓✔✗✘☐☑☒○•]/.test([child?.questionText || "", entry.parent.text, ...entry.children.map(item => item.questionText)].join(" "));
  }
  return reason === "后续章节标题" && child && !/(?:^|\s)Section [A-Z]\s*$/i.test(child.questionText);
}

function pickSamples(packet, before, after, entries) {
  const chosen = new Map(packet.questions.map(item => [item.questionId, { reasons: item.reviewCoverage, focusPages: [] }]));
  const nativeAfter = new Map(evidenceRows(after).map(([reason, rows]) => [reason, new Set(rows.map(rowQuestion))]));
  const pick = [];
  const paperOf = id => id.replace(/-Q\d+$/, "");
  const usedPapers = new Set([...chosen.keys()].map(paperOf));
  for (const [reason, rows] of evidenceRows(before)) {
    const next = rows.find(row => rowQuestion(row) && !chosen.has(rowQuestion(row))
      && !usedPapers.has(paperOf(rowQuestion(row))) && !nativeAfter.get(reason).has(rowQuestion(row))
      && candidateContainsRepair(reason, row, entries.get(rowQuestion(row))));
    if (!next) throw new Error(`No independently resolved out-of-sample case for ${reason}`);
    const id = rowQuestion(next);
    const page = rowPage(next);
    chosen.set(id, { reasons: [reason], focusPages: page ? [page] : [] });
    usedPapers.add(paperOf(id));
    pick.push({ id, reason, page: page || null });
  }
  if (chosen.size !== 27 || pick.length !== 7) throw new Error("Unexpected R2 review sample population");
  return { chosen, pick };
}

function pdfAssetPaths(entry, selection, qpHash) {
  const questionRef = entry.sourceTrace.questionPaper;
  if (questionRef.fileHash !== qpHash) throw new Error(`R2 source identity drift: ${entry.questionId}`);
  const pages = [...new Set([
    ...questionRef.sourcePages, ...(entry.preReleaseContext?.sourcePages || []), ...selection.focusPages,
  ])].sort((a, b) => a - b);
  return pages.map(page => ({
    ...selection,
    filename: `${entry.questionId}-P${page}.png`,
    page,
    sourceFile: path.join(root, "public", "textbook_syllabus", questionRef.storageKey),
    sourcePdfSha256: qpHash,
  }));
}

function toArrayBounds(box) {
  if (Array.isArray(box)) return box;
  if (!box || !["xMin", "yMin", "xMax", "yMax"].every(key => Number.isFinite(box[key]))) return null;
  return [box.xMin, box.yMin, box.xMax, box.yMax];
}

function overlays(entry, page) {
  const areas = (entry.children.length ? entry.children.flatMap(child => child.responseAreas) : entry.responseAreas || [])
    .filter(area => area.pageNumber === page && area.source?.geometryOrigin === "TOP_LEFT")
    .map(area => ({ box: toArrayBounds(area.bbox), type: "response", label: area.type }));
  const regions = entry.structures.filter(node => node.sourcePageNumber === page && node.visualAsset)
    .map(node => ({ box: toArrayBounds(node.sourceBbox), type: "region", label: node.semanticKind }));
  return [...areas, ...regions].filter(element => element.box);
}

function sourcePageBounds(entry, page, overlaysForPage) {
  if (entry.preReleaseContext?.sourcePages?.includes(page)) return null;
  const rectangles = [
    ...entry.questionSourceTrace.filter(trace => trace.page === page).map(trace => toArrayBounds(trace.bbox)),
    ...entry.structures.filter(node => node.sourcePageNumbers?.includes(page)
      && ["SOURCE_GRID", "NATIVE_PRINTED_FIGURE"].includes(node.projectionRole)).map(node => toArrayBounds(node.sourceBbox)),
    ...overlaysForPage.map(node => node.box),
  ].filter(Boolean);
  if (!rectangles.length) return null;
  return [
    Math.min(...rectangles.map(box => box[0])) - 26,
    Math.min(...rectangles.map(box => box[1])) - 22,
    Math.max(...rectangles.map(box => box[2])) + 18,
    Math.max(...rectangles.map(box => box[3])) + 20,
  ];
}

function renderPaperEvidence(reviewCases) {
  const requests = reviewCases.flatMap(item => item.pages.map(source => ({
    ...source, box: sourcePageBounds(item.entry, source.page, overlays(item.entry, source.page)),
  })));
  const result = spawnSync("python3", [path.join(root, "tools", "pdf_inspector", "render_gate1_review_pages.py"),
    path.join(preview, "review-pages")], {
    input: JSON.stringify(requests), encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(result.stderr || result.error || "Original page rendering failed");
  const crops = JSON.parse(result.stdout);
  if (crops.length !== requests.length) throw new Error("Missing original page screenshots");
  return new Map(crops.map(item => [item.filename, item]));
}

function leafMarks(entry) {
  return entry.children.map(child => `${child.normalizedLabel || child.label} [${child.marks}]`).join(" · ");
}

function codeLine(text, slotIds = []) {
  const fragments = String(text ?? "").split(/(\[BLANK_\d+\])/);
  const names = new Set(slotIds.map(slotId => slotId.replace("PSEUDOCODE_SLOT_", "[BLANK_") + "]"));
  return fragments.map(fragment => names.has(fragment) && fragments.filter(piece => piece === fragment).length === 1
    ? `<input class="slot" placeholder="${html(fragment)}" aria-label="作答槽 ${html(fragment)}" size="11">` : html(fragment)).join("");
}

function codeEditor(ast) {
  const lines = ast.orderedLines || [];
  return lines.length ? `<div class="code-grid" aria-label="候选伪代码">${lines.map(line => (
    `<div class="code-row${line.slotIds?.length === 1 && /^\[BLANK_\d+\]$/.test(String(line.text).trim()) ? " whole-row" : ""}">${codeLine(line.text, line.slotIds)}</div>`
  )).join("")}</div>` : "";
}

function nativeTable(node) {
  const fields = (node.supplementalFields || []).map(field => `<label class="grid-field">${html(field.label)}
    <input aria-label="${html(field.label)}"></label>`).join("");
  return `${fields}<div class="scroll"><table aria-label="候选表格，PDF 第 ${node.sourcePageNumbers[0]} 页"><tbody>${node.rows.map(row =>
    `<tr>${row.cells.map(cell => {
      const tag = row.rowIndex === 0 ? "th" : "td";
      const rgb = cell.fill?.length === 3 ? cell.fill.map(color => Math.round(255 * color)).join(",") : null;
      const style = rgb ? ` style="background:rgb(${rgb})"` : "";
      const classes = cell.crossed ? ' class="crossed"' : "";
      const control = cell.editable ? `<input aria-label="第 ${cell.rowIndex + 1} 行第 ${cell.columnIndex + 1} 列作答">` : "";
      return `<${tag} rowspan="${cell.rowSpan}" colspan="${cell.colSpan}"${classes}${style}>${html(cell.text)}${control}</${tag}>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function renderedFigure(node) {
  return `<figure class="candidate-figure"><img loading="lazy" src="${html(node.visualAsset)}" alt="候选原卷裁图，第 ${node.sourcePageNumber} 页"><figcaption>原卷裁图 · PDF 第 ${node.sourcePageNumber} 页</figcaption></figure>`;
}

function showCandidateBlocks(blocks, skipCode, hiddenSpans = new Set()) {
  return (blocks || []).map(block => {
    if (block.sourceGridId || block.type === "table_reference" || (skipCode && block.type === "code")) return "";
    if (block.type === "code") return `<pre>${codeLine(block.text)}</pre>`;
    if (block.type === "list" && block.items?.length) return `<ul>${block.items.map(item => `<li>${html(typeof item === "string" ? item : item.text)}</li>`).join("")}</ul>`;
    const trace = block.sourceTrace || [];
    const displayed = trace.filter(item => !hiddenSpans.has([item.page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(":")));
    const text = displayed.length === trace.length ? block.text : displayed.map(item => item.text).join(" ").replace(/ +([,.;)])/g, "$1");
    return text ? `<p>${html(text)}</p>` : "";
  }).join("");
}

function binaryWorkingBlock(entry, page) {
  return entry.structures.filter(node => node.semanticBlockType === "BINARY_ARITHMETIC" && node.nodeType === "SEMANTIC_BLOCK"
    && node.sourcePageNumbers?.includes(page) && node.projectionRole === "NATIVE_VERTICAL_ARITHMETIC").map(node => {
    const operandA = node.operandA ?? node.leftOperand;
    const operandB = node.operandB ?? node.rightOperand;
    const printedOperator = node.operator;
    if (!operandA || !operandB || !printedOperator) return "";
    return `<div class="vertical-calculation"><div>${html(operandA)}</div><div>${html(printedOperator)} ${html(operandB)}</div>
      <div><input aria-label="竖式结果"></div></div>`;
  }).join("");
}

function renderCandidate(entry) {
  const leaves = entry.children.length ? entry.children : [{
    id: entry.questionId, marks: entry.marks.declared, normalizedLabel: "", layoutBlocks: [],
    responseAreas: entry.responseAreas || [], questionText: entry.parent.text,
  }];
  const isStandalone = !entry.children.length;
  const ast = entry.structures.filter(node => node.nodeType === "PSEUDOCODE_AST");
  const native = entry.structures.filter(node => node.projectionRole === "SOURCE_GRID");
  const figures = entry.structures.filter(node => node.visualAsset);
  const renderNodes = owner => native.filter(node => node.ownerQuestionId === owner).map(nativeTable).join("");
  const preRelease = entry.preReleaseContext?.text
    ? `<details><summary>原卷预发材料 · 候选记录</summary><p>${html(entry.preReleaseContext.text)}</p></details>` : "";
  const parentBlocks = showCandidateBlocks(entry.parent.layoutBlocks, isStandalone && ast.length > 0);
  const stem = `<div class="stem">${preRelease}${parentBlocks || (isStandalone && ast.length ? "" : `<p>${html(entry.parent.text)}</p>`)}
    ${!isStandalone ? renderNodes(entry.questionId) : ""}${figures.map(renderedFigure).join("")}</div>`;
  const subquestions = leaves.map(leaf => {
    const code = ast.filter(node => node.ownerQuestionId === leaf.id || (isStandalone && ast.length === 1));
    const arithmeticSpans = entry.structures.filter(node => node.ownerQuestionId === leaf.id && node.projectionRole === "NATIVE_VERTICAL_ARITHMETIC")
      .flatMap(node => node.sourceSpanIds || []);
    const blocks = showCandidateBlocks(leaf.layoutBlocks, code.length > 0, new Set(arithmeticSpans));
    const areas = leaf.responseAreas || [];
    const gridSourceIds = new Set(native.filter(node => node.ownerQuestionId === leaf.id || node.ownerQuestionId === entry.questionId)
      .flatMap(node => node.sourceSpanIds));
    const writingLines = areas.filter(area => area.type === "answer_line"
      && !(area.source?.sourceSpanIds || []).some(id => gridSourceIds.has(id)));
    const isolatedLines = code.length ? "" : `<div class="answer-lines">${writingLines.map((line, i) =>
      `<label><span>${html(line.leadingLabel)}</span><input aria-label="作答行 ${i + 1}"></label>`).join("")}</div>`;
    const drawingAreas = areas.filter(area => area.type === "visual_response_area"
      && area.source?.detection === "native_prompt_to_score_gap");
    const operator = [...new Set(areas.map(area => area.pageNumber))].map(page => binaryWorkingBlock({
      ...entry, structures: entry.structures.filter(node => node.ownerQuestionId === leaf.id),
    }, page)).join("");
    return `<section class="leaf"><h4>${html(leaf.normalizedLabel || "作答")} <span>[${leaf.marks}]</span></h4>
      ${isStandalone ? "" : blocks || `<p>${html(leaf.questionText)}</p>`}
      ${code.map(codeEditor).join("")}${renderNodes(leaf.id)}${operator}${isolatedLines}
      ${drawingAreas.map(() => '<div class="drawing-answer" aria-label="候选画图作答区域"></div>').join("")}
      ${leaf.contextText && leaf.contextText !== entry.parent.text
        ? `<details><summary>此小问的共享情景</summary><p>${html(leaf.contextText)}</p></details>` : ""}</section>`;
  }).join("");
  const msEntries = entry.markScheme.entries || [];
  const scheme = `<details><summary>评分方案（${msEntries.length} 项）</summary>${msEntries.map(row =>
    `<section><h4>${html(row.printedRef)}${row.marks == null ? "" : ` [${row.marks}]`}</h4><p>${html(row.answerText?.join("\n"))}</p></section>`).join("")}</details>`;
  return stem + subquestions + scheme;
}

function originalPage(entry, source, screenshot) {
  const [xMin, yMin, xMax, yMax] = screenshot.pdfClipTopLeft;
  const shapes = overlays(entry, source.page).map(({ box, type, label }) =>
    `<rect class="${type}" x="${box[0]}" y="${box[1]}" width="${box[2]-box[0]}" height="${box[3]-box[1]}"><title>${html(label)}</title></rect>`).join("");
  return `<figure><div class="page-image"><img loading="lazy" src="review-pages/${html(source.filename)}" alt="原卷第 ${source.page} 页">
    <svg viewBox="${xMin} ${yMin} ${xMax - xMin} ${yMax - yMin}" preserveAspectRatio="none" aria-hidden="true">${shapes}</svg></div>
    <figcaption>PDF 第 ${source.page} 页 · <a href="review-pages/${html(source.filename)}">放大原卷</a></figcaption></figure>`;
}

const style = `*{box-sizing:border-box}body{margin:0;background:#f2f4f5;color:#182833;font:15px/1.55 system-ui,sans-serif}
header,main{max-width:1580px;margin:auto;padding:26px}header{padding-bottom:0}h1,h2,h3,h4{line-height:1.18;margin:0 0 12px}
h1{font-size:2rem}h2{font-size:1.35rem}h3{font-size:1rem;margin-bottom:16px}p{white-space:pre-wrap}a{color:#1b527b}
nav{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}nav>a{border:1px solid #b7c6cc;border-radius:4px;padding:3px 9px;text-decoration:none}
.review-case{background:white;border:1px solid #cfdbde;border-radius:8px;padding:19px;margin:0 0 24px}
.meta{color:#4c606b;font-size:.86rem;margin-bottom:18px}.sides{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px}
.sides>div{min-width:0}.pane{background:#f8fafb;padding:15px;border-radius:6px}
figure{margin:0 0 12px}img{display:block;width:100%;height:auto;background:white}figcaption{margin-top:5px;color:#49606b;font-size:.85em}
.page-image{position:relative;background:white}.page-image svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
svg .response{stroke:#bf2d35;fill:#bf2d351a;stroke-width:1.5;vector-effect:non-scaling-stroke}
svg .region{stroke:#226bb5;fill:none;stroke-width:1.5;vector-effect:non-scaling-stroke}
.scroll{overflow:auto;margin:12px 0}table{border-collapse:collapse;width:100%;background:white}td,th{border:1px solid #8496a1;padding:5px 7px;vertical-align:top;white-space:pre-line}
th{background:#e5edf2}td.crossed{background-image:linear-gradient(149deg,transparent 48%,#9e5260 49%,#9e5260 51%,transparent 52%);text-decoration:line-through}
td input{width:100%;min-width:1.6em}input,select,textarea,button{font:inherit;border:1px solid #718893;border-radius:4px;padding:4px 7px}
.code-grid,pre{overflow:auto;background:white;border:1px solid #adbcc2;border-radius:5px;padding:9px;font:14px/1.55 ui-monospace,monospace}
.code-row{white-space:pre;min-width:max-content;min-height:1.55em}.slot{font:inherit;background:#fef9de;color:#28231d}
.whole-row .slot{width:min(620px,90%)}.answer-lines label{display:flex;align-items:baseline;gap:8px;margin-top:10px}.answer-lines input{border:0;border-bottom:1px dotted #647781;flex:1;min-width:0}
.vertical-calculation{font:18px/1.45 ui-monospace,monospace;max-width:15em;text-align:right}
.vertical-calculation div:last-child{border-top:1px solid}.drawing-answer{height:120px;background:white;border:1px dashed #7a8d98}
.grid-field{display:flex;align-items:center;gap:9px;margin:12px 0}.grid-field input{width:5em}.leaf{border-top:1px solid #c8d4d9;margin-top:16px;padding:12px 0}details{margin:10px 0}summary{cursor:pointer;color:#1a5678}
.review-entry{display:grid;grid-template-columns:150px 1fr;gap:12px;margin-top:18px}textarea{width:100%;min-height:3.4em}
@media(max-width:900px){.sides{grid-template-columns:1fr}header,main{padding:15px}.review-entry{grid-template-columns:1fr}}`;

const controls = candidateSha => `const candidateIndexSha256=${JSON.stringify(candidateSha)};const storage="paperlens-gate1-r2-"+candidateIndexSha256+"-";const fields=[...document.querySelectorAll(".review-entry")];
function persist(field){try{localStorage.setItem(storage+field.dataset.case,JSON.stringify([field.querySelector("select").value,field.querySelector("textarea").value]));}catch{}}
for(const field of fields){try{const result=JSON.parse(localStorage.getItem(storage+field.dataset.case));if(result){field.querySelector("select").value=result[0];field.querySelector("textarea").value=result[1];}}catch{}field.addEventListener("input",()=>persist(field));}
document.querySelector("#export").onclick=()=>{const rows=fields.map(field=>({questionId:field.dataset.case,verdict:field.querySelector("select").value,note:field.querySelector("textarea").value}));const url=URL.createObjectURL(new Blob([JSON.stringify({candidateIndexSha256,records:rows},null,2)],{type:"application/json"}));const link=document.createElement("a");link.href=url;link.download="human-gate1-r2-local-review.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);};`;

function caseHtml(item, screenshots, number) {
  const entry = item.entry;
  const prior = item.prior;
  const priorNote = prior ? `<details><summary>上一轮人工审核 · ${html(prior.status)}</summary>
    ${prior.discrepancy !== "—" ? `<p>${html(prior.discrepancy.replaceAll("`", ""))}</p>` : ""}
    ${prior.pending !== "—" ? `<p>${html(prior.pending.replaceAll("`", ""))}</p>` : ""}</details>` : "";
  return `<article class="review-case" id="q-${number}"><h2>${String(number).padStart(2, "0")} · ${html(entry.questionId)}</h2>
    <div class="meta">${item.selection.reasons.map(html).join(" · ")} · 总分 ${entry.marks.declared} · ${html(leafMarks(entry))}</div>${priorNote}
    <div class="sides"><div class="pane"><h3>原卷</h3>${item.pages.map(page => originalPage(entry, page, screenshots.get(page.filename))).join("")}</div>
      <div class="pane"><h3>候选内容</h3>${renderCandidate(entry)}</div></div>
    <div class="review-entry" data-case="${html(entry.questionId)}"><label>裁决
      <select><option value="PENDING">待核</option><option value="PASS">通过</option><option value="FAIL">不通过</option></select></label>
      <label>差异记录<textarea placeholder="PDF 页码、小问、原卷与候选差异"></textarea></label></div></article>`;
}

async function main() {
  const packet = readJson(path.join(data, "human-gate1-spotcheck-packet.json"));
  const before = readJson(path.join(data, "gate1-r2-corpus-audit-before.json"));
  const after = readJson(path.join(data, "gate1-r2-corpus-audit-after.json"));
  const integrity = readJson(path.join(preview, "candidate-rendering-integrity.json"));
  if (after.inputs.candidateIndexSha256 !== integrity.hashes.indexSha256 || integrity.status !== "PASS" || integrity.stats.contractPassed !== 1690) {
    throw new Error("R2 audit and candidate integrity do not bind the same passing candidate");
  }
  if (JSON.stringify(before.inputs.sourcePdfIdentities) !== JSON.stringify(after.inputs.sourcePdfIdentities)) {
    throw new Error("R2 source population changed");
  }
  const originalReviewBytes = readFileSync(path.join(data, "human-gate1-review-results.md"));
  if (createHash("sha256").update(originalReviewBytes).digest("hex") !== before.inputs.firstHumanReviewSha256) {
    throw new Error("Original human review record changed");
  }
  const prior = priorReviewByQuestion(originalReviewBytes.toString("utf8"));
  if (prior.size !== 20) throw new Error("Original human review record is incomplete");
  const pool = new Set([...packet.questions.map(item => item.questionId),
    ...evidenceRows(before).flatMap(([, items]) => items.map(rowQuestion).filter(Boolean))]);
  const indexFile = path.join(preview, "candidate-question-index.json");
  const digest = createHash("sha256");
  const stream = createReadStream(indexFile);
  stream.on("data", bytes => digest.update(bytes));
  const rows = new Map();
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    if (!line.startsWith('{"contractName"')) continue;
    const entry = JSON.parse(line.replace(/,$/, ""));
    if (pool.has(entry.questionId)) rows.set(entry.questionId, entry);
  }
  if (digest.digest("hex") !== after.inputs.candidateIndexSha256) throw new Error("R2 candidate changed");
  const { chosen, pick } = pickSamples(packet, before, after, rows);
  if ([...chosen.keys()].some(id => !rows.has(id))) throw new Error("R2 review scope missing from validated candidate");
  const sourceHashes = new Set(Object.values(after.inputs.sourcePdfIdentities));
  const cases = [...chosen.entries()].map(([id, selection]) => {
    const entry = rows.get(id);
    const sourceHash = entry.sourceTrace.questionPaper.fileHash;
    if (!sourceHashes.has(sourceHash)) throw new Error(`Unverified R2 PDF for ${id}`);
    return { entry, selection, prior: prior.get(id), pages: pdfAssetPaths(entry, selection, sourceHash) };
  });
  const screenshots = renderPaperEvidence(cases);
  const navigation = cases.map((item, i) => `<a href="#q-${i+1}" title="${html(item.entry.questionId)}">${String(i+1).padStart(2, "0")}</a>`).join("");
  const document = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title}</title><style>${style}</style><header><h1>${title}</h1>
    <p>27 道题 · 对照原卷与新候选。原卷红框标作答区，蓝框标候选裁图范围。裁决填写后可下载记录。</p>
    <nav aria-label="抽检题跳转">${navigation}</nav><button id="export" type="button">保存复核记录</button></header>
    <main>${cases.map((item, i) => caseHtml(item, screenshots, i+1)).join("")}</main><script>${controls(integrity.hashes.indexSha256)}</script></html>`;
  writeFileSync(path.join(preview, "gate1-r2-review.html"), document, { flag: "wx" });
  const reviewEvidence = {
    status: "AWAITING_HUMAN_GATE_1_R2_REVIEW",
    candidateIndexSha256: integrity.hashes.indexSha256,
    validationReportSha256: integrity.validationReportSha256,
    corpusBeforeSha256: createHash("sha256").update(readFileSync(path.join(data, "gate1-r2-corpus-audit-before.json"))).digest("hex"),
    corpusAfterSha256: createHash("sha256").update(readFileSync(path.join(data, "gate1-r2-corpus-audit-after.json"))).digest("hex"),
    reviewHtmlSha256: createHash("sha256").update(document).digest("hex"),
    records: cases.map(item => ({
      questionId: item.entry.questionId, reviewCoverage: item.selection.reasons,
      originalPages: item.pages.map(source => screenshots.get(source.filename)),
      candidateFigures: item.entry.structures.filter(node => node.visualAsset).map(node => ({
        page: node.sourcePageNumber, sourcePdfSha256: node.sourcePdfSha256,
        bbox: node.sourceBbox, path: node.visualAsset, sha256: node.assetSha256,
      })),
    })),
  };
  writeFileSync(path.join(preview, "gate1-r2-review-evidence.json"), JSON.stringify(reviewEvidence, null, 2) + "\n", { flag: "wx" });
  const nav = cases.map((item, i) => {
    const entry = item.entry;
    return `| ${i+1} | ${entry.questionId} | ${item.pages.map(page => page.page).join("、")} | ${item.selection.reasons.join("、")} | ${entry.marks.declared} |`;
  }).join("\n");
  writeFileSync(path.join(data, "human-gate1-r2-spotcheck-packet.md"), `# Human Gate #1 R2 人工抽检包

[打开离线图文对照](../output/candidate-v2/gate1-r2-review.html)

审核状态为待人工签核。原抽检包 20 道题保留原序，后 7 道为 Before 与 R2 After 同方法对照的案外样本。页码从原 PDF 封面计起。

候选索引 SHA-256 \`${integrity.hashes.indexSha256}\`

| 顺序 | questionId | PDF 物理页 | 抽检重点 | 分值 |
| --- | --- | --- | --- | --- |
${nav}

## 案外样本

${pick.map(row => `- \`${row.id}\`，${row.reason}${row.page ? `，PDF 第 ${row.page} 页` : ""}。`).join("\n")}
`, { flag: "wx" });
  writeFileSync(path.join(data, "human-gate1-r2-checklist.md"), `# Human Gate #1 R2 空白复核表

按[离线图文对照](../output/candidate-v2/gate1-r2-review.html) 的 27 题原序检查。红框定位作答区域，蓝框定位原卷裁图，两边均需核对图表、固定代码和槽位。记录差异时写明 PDF 页码和小问。人工核验完成后由项目负责人决定是否批准。

| 顺序 | questionId | 裁决 | 页码、小问与差异 |
| --- | --- | --- | --- |
${cases.map((item, i) => `| ${i+1} | ${item.entry.questionId} |  |  |`).join("\n")}
`, { flag: "wx" });
  console.log(JSON.stringify({ questionCount: cases.length, outsideCaseCount: pick.length, outsideCases: pick }));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { pickSamples };

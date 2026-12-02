#!/usr/bin/env node
"use strict";

const { createReadStream, readFileSync, writeFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const data = path.join(root, "data");
const flag = process.argv[2];
const version = flag === "--r5" ? "r5" : flag === "--r4" ? "r4" : "r3";
const priorVersion = version === "r5" ? "r4" : version === "r4" ? "r3" : "r2";
const priorCount = { r2: 27, r3: 32, r4: 35 }[priorVersion];
const release = version.toUpperCase();
const preview = path.join(root, "output", `candidate-v2-${version}`);
const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const html = input => String(input ?? "").replace(/[&<>"']/g, character => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
const title = `PaperLens · Human Gate #1 ${release}`;

function pdfAssetPaths(entry, selection, qpHash) {
  const questionRef = entry.sourceTrace.questionPaper;
  if (questionRef.fileHash !== qpHash) throw new Error(`Review PDF source identity drift: ${entry.questionId}`);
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
  const marker = entry.sourceQuestionMarker?.page === page ? toArrayBounds(entry.sourceQuestionMarker.bbox) : null;
  return [
    Math.min(marker?.[0] ?? Infinity, ...rectangles.map(box => box[0])) - 26,
    marker ? marker[1] - 2 : Math.min(...rectangles.map(box => box[1])) - 22,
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

function nativeTable(node, isChoiceGrid = false) {
  const source = toArrayBounds(node.sourceBbox);
  const contentWidth = node.sourcePageWidth * .8;
  const width = source && contentWidth ? Math.min(100, (source[2] - source[0]) / contentWidth * 100) : 100;
  const columnWidths = new Map();
  for (const row of node.rows) for (const cell of row.cells) {
    const bbox = toArrayBounds(cell.bbox);
    if (cell.colSpan === 1 && bbox && bbox[2] > bbox[0] && !columnWidths.has(cell.columnIndex)) {
      columnWidths.set(cell.columnIndex, bbox[2] - bbox[0]);
    }
  }
  const total = [...columnWidths.values()].reduce((sum, n) => sum + n, 0);
  const colgroup = columnWidths.size === node.columnCount && total > 0
    ? `<colgroup>${Array.from({ length: node.columnCount }, (_, index) =>
      `<col style="width:${(columnWidths.get(index) / total * 100).toFixed(3)}%">`).join("")}</colgroup>` : "";
  return `<div class="scroll" id="${html(node.nodeId)}"><table style="width:${width.toFixed(3)}%"${isChoiceGrid ? ' class="choice-grid"' : ""} aria-label="候选表格，PDF 第 ${node.sourcePageNumbers[0]} 页">${colgroup}<tbody>${node.rows.map(row =>
    `<tr>${row.cells.map(cell => {
      const tag = (row.isHeader ?? row.rowIndex === 0) || cell.rowHeader ? "th" : "td";
      const scope = cell.rowHeader ? ' scope="row"' : "";
      const rgb = cell.fill?.length === 3 ? cell.fill.map(color => Math.round(255 * color)).join(",") : null;
      const rules = [
        rgb && `background:rgb(${rgb})`,
        ["center", "right"].includes(cell.textAlign) && `text-align:${cell.textAlign}`,
        cell.verticalAlign === "middle" && "vertical-align:middle",
      ].filter(Boolean);
      const style = rules.length ? ` style="${rules.join(";")}"` : "";
      const classNames = [cell.crossed && "crossed", cell.borderless && "borderless"].filter(Boolean);
      const classes = classNames.length ? ` class="${classNames.join(" ")}"` : "";
      const label = `第 ${cell.rowIndex + 1} 行第 ${cell.columnIndex + 1} 列作答`;
      const nativeCheckbox = cell.controlType === "checkbox" && (!cell.text?.trim() || cell.text.trim() === "✓");
      const control = nativeCheckbox ? `<input type="checkbox" aria-label="${label}"${cell.text?.trim() === "✓" ? " checked" : ""}${cell.editable ? "" : " disabled"}>`
        : !cell.editable ? "" : isChoiceGrid ? `<input type="checkbox" aria-label="${label}">`
          : Array.from({ length: Math.max(1, cell.answerLines?.length ?? 0) }, (_, index) =>
            `<input class="table-answer-line" aria-label="${label} ${index + 1}">`).join("");
      const text = isChoiceGrid ? String(cell.text ?? "").replace(/\s+/g, " ").trim() : cell.text;
      return `<${tag}${scope} rowspan="${cell.rowSpan}" colspan="${cell.colSpan}"${classes}${style}>${nativeCheckbox ? "" : richText(text, cell.runs)}${control}</${tag}>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function originalPage(entry, source, screenshot) {
  const embedded = embeddedPng(`review-pages/${source.filename}`, screenshot.assetSha256);
  const [xMin, yMin, xMax, yMax] = screenshot.pdfClipTopLeft;
  const shapes = overlays(entry, source.page).map(({ box, type, label }) =>
    `<rect class="${type}" x="${box[0]}" y="${box[1]}" width="${box[2]-box[0]}" height="${box[3]-box[1]}"><title>${html(label)}</title></rect>`).join("");
  return `<figure><div class="page-image"><img loading="lazy" src="${embedded}" alt="原卷第 ${source.page} 页">
    <svg viewBox="${xMin} ${yMin} ${xMax - xMin} ${yMax - yMin}" preserveAspectRatio="none" aria-hidden="true">${shapes}</svg></div>
    <figcaption>PDF 第 ${source.page} 页</figcaption></figure>`;
}

const style = `*{box-sizing:border-box}body{margin:0;background:#f2f4f5;color:#182833;font:15px/1.55 system-ui,sans-serif}
header,main{max-width:1580px;margin:auto;padding:26px}header{padding-bottom:0}h1,h2,h3,h4{line-height:1.18;margin:0 0 12px}
h1{font-size:2rem}h2{font-size:1.35rem}h3{font-size:1rem;margin-bottom:16px}p{white-space:pre-wrap}a{color:#1b527b}
nav{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}nav>a{border:1px solid #b7c6cc;border-radius:4px;padding:3px 9px;text-decoration:none}
.review-case{background:white;border:1px solid #cfdbde;border-radius:8px;padding:19px;margin:0 0 24px}
.meta{color:#4c606b;font-size:.86rem;margin-bottom:18px}.sides{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px}
.sides>div{min-width:0}.pane{background:#f8fafb;padding:15px;border-radius:6px}
.candidate-figure img{width:min(100%,var(--pdf-width-px,100%))}.scalar-group{display:flex;flex-wrap:wrap;align-items:baseline;gap:.5em 1.4em;margin:0 0 .6em}.boxed-scalar{display:inline-block;border:1px solid currentColor;padding:.12em .65em;margin-left:.35em}figure{margin:0 0 12px}img{display:block;width:100%;height:auto;background:white}figcaption{margin-top:5px;color:#49606b;font-size:.85em}
.page-image{position:relative;background:white}.page-image svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
svg .response{stroke:#bf2d35;fill:#bf2d351a;stroke-width:1.5;vector-effect:non-scaling-stroke}
svg .region{stroke:#226bb5;fill:none;stroke-width:1.5;vector-effect:non-scaling-stroke}
.scroll{overflow:auto;margin:12px 0}table{border-collapse:collapse;width:100%;background:white}td,th{border:1px solid #8496a1;padding:5px 7px;vertical-align:top;white-space:pre-wrap}
th{background:#e5edf2}td.borderless,th.borderless{border:0;background:white}td.crossed{background-image:linear-gradient(149deg,transparent 48%,#9e5260 49%,#9e5260 51%,transparent 52%);text-decoration:line-through}
.choice-grid th,.choice-grid td{white-space:nowrap}.choice-grid td:not(:first-child),.choice-grid th:not(:first-child){text-align:center}
.choice-grid td input[type=checkbox]{width:1.15em;min-width:0;height:1.15em;vertical-align:middle}
td input{width:100%;min-width:1.6em}td .table-answer-line{display:block;border:0;border-bottom:1px dotted #647781}input,select,textarea,button{font:inherit;border:1px solid #718893;border-radius:4px;padding:4px 7px}
code,pre,.code-grid{font-family:"Courier New","Courier Prime",Courier,monospace}.code-grid,pre{overflow:auto;background:white;border:1px solid #adbcc2;border-radius:5px;padding:9px;font-size:14px;line-height:1.55}
.code-row{display:flex;white-space:pre;min-width:max-content;min-height:1.55em;align-items:baseline}
.code-row-no{width:3.2ch;flex-shrink:0;color:#4c606b}.code-row-body{padding-left:calc(var(--indent)*2ch);min-width:0}
.inline-response{display:flex;align-items:baseline;gap:.35em;flex-wrap:wrap;margin:7px 0}.inline-response .answer-line{flex:1 0 5em;margin:0}
.answer-line{display:flex;align-items:baseline;gap:8px;margin:7px 0}.answer-line input{border:0;border-bottom:1px dotted #647781;flex:1;min-width:0}
.candidate-flow h4{border-top:1px solid #c8d4d9;margin-top:16px;padding:8px 0}.candidate-flow h4 span{float:right}.slot{font:inherit;background:#fef9de;color:#28231d}
.whole-row .code-row-body{flex:1}.whole-row .slot{width:min(620px,90%)}.answer-lines label{display:flex;align-items:baseline;gap:8px;margin-top:10px}.answer-lines input{border:0;border-bottom:1px dotted #647781;flex:1;min-width:0}
.vertical-calculation{font:18px/1.45 ui-monospace,monospace;max-width:15em;text-align:right}
.vertical-calculation div:last-child{border-top:1px solid}.drawing-answer{min-height:70px;background:white;border:1px dashed #7a8d98}.drawing-answer img{border:0}.page-references ul{margin:.2em 0}
 .structured-field{max-width:20em}.structured-field input{max-width:7em}details{margin:10px 0}summary{cursor:pointer;color:#1a5678}
.review-entry{display:grid;grid-template-columns:150px 1fr;gap:12px;margin-top:18px}textarea{width:100%;min-height:3.4em}
@media(max-width:900px){.sides{grid-template-columns:1fr}header,main{padding:15px}.review-entry{grid-template-columns:1fr}}`;

const controls = candidateSha => `const candidateIndexSha256=${JSON.stringify(candidateSha)};const storage="paperlens-gate1-${version}-"+candidateIndexSha256+"-";const fields=[...document.querySelectorAll(".review-entry")];
function persist(field){try{localStorage.setItem(storage+field.dataset.case,JSON.stringify([field.querySelector("select").value,field.querySelector("textarea").value]));}catch{}}
for(const field of fields){try{const result=JSON.parse(localStorage.getItem(storage+field.dataset.case));if(result){field.querySelector("select").value=result[0];field.querySelector("textarea").value=result[1];}}catch{}field.addEventListener("input",()=>persist(field));}
document.querySelector("#export").onclick=()=>{const rows=fields.map(field=>({questionId:field.dataset.case,verdict:field.querySelector("select").value,note:field.querySelector("textarea").value}));const url=URL.createObjectURL(new Blob([JSON.stringify({candidateIndexSha256,records:rows},null,2)],{type:"application/json"}));const link=document.createElement("a");link.href=url;link.download="human-gate1-${version}-local-review.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);};`;

function caseHtml(item, screenshots, number) {
  const entry = item.entry;
  const prior = item.prior;
  const priorNote = prior ? `<details><summary>上一轮人工审核 · ${html(prior.status)}</summary>
    ${prior.discrepancy !== "—" ? `<p>${html(prior.discrepancy.replaceAll("`", ""))}</p>` : ""}
    </details>` : "";
  return `<article class="review-case" id="q-${number}"><h2>${String(number).padStart(2, "0")} · ${html(entry.questionId)}</h2>
    <div class="meta">${item.selection.reasons.map(html).join(" · ")} · 总分 ${entry.marks.declared} · ${html(leafMarks(entry))}</div>${priorNote}
    <div class="sides"><div class="pane"><h3>原卷</h3>${item.pages.map(page => originalPage(entry, page, screenshots.get(page.filename))).join("")}</div>
      <div class="pane"><h3>候选内容</h3>${renderCandidate(entry)}</div></div>
    <div class="review-entry" data-case="${html(entry.questionId)}"><label>裁决
      <select><option value="PENDING">待核</option><option value="PASS">通过</option><option value="FAIL">不通过</option></select></label>
      <label>差异记录<textarea placeholder="PDF 页码、小问、原卷与候选差异"></textarea></label></div></article>`;
}

function embeddedPng(relative, sha256) {
  const file = path.resolve(preview, relative);
  if (!file.startsWith(preview + path.sep) || path.extname(file) !== ".png") throw new Error("Invalid candidate PNG path");
  const bytes = readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`PNG source identity changed: ${relative}`);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

function richText(text, runs) {
  if (!Array.isArray(runs) || !runs.length) return html(text);
  return runs.map(run => {
    let content = html(run.text);
    if (run.code) content = `<code>${content}</code>`;
    if (run.italic) content = `<em>${content}</em>`;
    if (run.bold) content = `<strong>${content}</strong>`;
    return content;
  }).join("");
}

function codeEditor(lines, { editable = false, plainText = "" } = {}) {
  if (!lines?.length) return plainText ? `<pre>${html(plainText)}</pre>` : "";
  const printNumber = /^\s*((?:\d|O)\d)\s(.*)$/;
  const hasLabels = lines.some(line => Number.isInteger(line.printedLineNumber) || printNumber.test(line.text));
  return `<div class="code-grid" aria-label="候选伪代码">${lines.map(line => {
    const text = String(line.text ?? "");
    const labelled = hasLabels && text.match(printNumber);
    const body = labelled ? labelled[2].trimStart() : text.trimStart();
    const indent = Math.min(Number.isInteger(line.indentLevel) ? Math.max(line.indentLevel, 0) : 0, 30);
    const wholeRow = editable && line.slotIds?.length === 1 && /^\[BLANK_\d+\]$/.test(body);
    return `<div class="code-row${wholeRow ? " whole-row" : ""}">${hasLabels
      ? `<span class="code-row-no">${html(labelled?.[1] || "")}</span>` : ""}
      <span class="code-row-body" style="--indent:${indent}">${editable ? codeLine(body, line.slotIds) : html(body)}</span></div>`;
  }).join("")}</div>`;
}

function figureAsset(node) {
  if (!node?.visualAsset) throw new Error(`Missing candidate visual asset: ${node?.nodeId || "unbound"}`);
  return `<img loading="lazy" src="${embeddedPng(node.visualAsset, node.assetSha256)}" alt="原卷裁图，第 ${node.sourcePageNumber} 页">`;
}

function renderCandidate(entry) {
  if (!entry.renderedFlow?.question) throw new Error(`Missing candidate flow: ${entry.questionId}`);
  const structures = new Map(entry.structures.map(node => [node.nodeId, node]));
  const children = new Map(entry.children.map(child => [child.id, child]));
  const areas = entry.children.length ? entry.children.flatMap(child => child.responseAreas || []) : entry.responseAreas || [];
  const byArea = new Map(areas.map(area => [area.id, area]));
  const visual = node => {
    const box = toArrayBounds(node.sourceBbox);
    const pixels = box ? (box[2] - box[0]) * 4 / 3 : 0;
    return `<figure class="candidate-figure" id="${html(node.nodeId)}"${pixels > 0 ? ` style="--pdf-width-px:${pixels.toFixed(1)}px"` : ""}>${figureAsset(node)}
      <figcaption>原卷裁图 · PDF 第 ${node.sourcePageNumber} 页</figcaption></figure>`;
  };
  const submission = owner => {
    const values = Array.isArray(owner?.submissionBox) ? owner.submissionBox : [owner?.submissionBox].filter(Boolean);
    return values.length ? `<details><summary>原卷提交要求</summary>${values.map(box =>
      `<p>${html(box.text || [box.programName, box.targetPart, box.requiresScreenshot ? "需要截图" : ""].filter(Boolean).join(" · "))}</p>`
    ).join("")}</details>` : "";
  };
  const codeAnchors = new Set(entry.renderedFlow.question.map(item => item.anchorId).filter(Boolean));
  const pageReferences = owner => {
    const refs = owner?.pageReferences || [];
    const active = refs.filter(ref => structures.has(ref.nodeId) || codeAnchors.has(ref.nodeId));
    return active.length ? `<details class="page-references"><summary>题干引用的卷面资料</summary><ul>${active.map(ref =>
      `<li>PDF 第 ${html(ref.pageNumber || ref.page)} 页 <a href="#${html(ref.nodeId)}">查看卷面资料</a></li>`
    ).join("")}</ul></details>` : "";
  };
  const renderResponse = item => {
    const area = byArea.get(item.areaId);
    if (!area) throw new Error(`Candidate response has no source record: ${item.areaId}`);
    const label = item.label || item.areaId;
    if (item.responseType === "visual_response_area") {
      const visualNode = structures.get(item.nodeId);
      const ratio = item.bbox && (item.bbox.xMax - item.bbox.xMin) / (item.bbox.yMax - item.bbox.yMin);
      return `<div class="drawing-answer" aria-label="候选画图作答区域"${ratio > 0 ? ` style="aspect-ratio:${ratio}"` : ""}>
        ${visualNode ? figureAsset(visualNode) : ""}</div>`;
    }
    if (item.responseType === "inferred_text_response_area") {
      return `<textarea aria-label="推定作答区"></textarea>`;
    }
    const extra = item.responseType === "structured_response_field" ? " structured-field" : "";
    return `<label class="answer-line${extra}">${item.label ? `<span>${html(item.label)}</span>` : ""}<input aria-label="${html(label)}"></label>`;
  };
  const render = (item, inline = false) => {
    const node = structures.get(item.nodeId);
    switch (item.type) {
      case "heading": {
        const owner = children.get(item.leafId);
        return `<h4>${html(item.label)}${item.marks == null ? "" : ` <span>[${html(item.marks)}]</span>`}</h4>${pageReferences(owner)}${submission(owner)}`;
      }
      case "groupHeading": return `<h4>${html(item.label)}</h4>`;
      case "text": {
        const content = item.boxedValue
          ? `${html(item.boxedValue.label)}<span class="boxed-scalar">${html(item.boxedValue.value)}</span>`
          : richText(item.text, item.runs);
        if (inline) return `<span>${content}</span>`;
        const rules = item.textAlign === "center" ? "text-align:center"
          : Number.isFinite(item.indentRatio) && item.indentRatio > 0 ? `padding-inline-start:${Math.min(50, item.indentRatio * 100).toFixed(1)}%` : "";
        return `<p${rules ? ` style="${rules}"` : ""}>${content}</p>`;
      }
      case "scalarGroup": return `<div class="scalar-group">${item.parts.map(part => render(part, true)).join("")}</div>`;
      case "list": return `<ul>${item.items.map(row => `<li>${richText(row.text, row.runs)}</li>`).join("")}</ul>`;
      case "code": return `<div${item.anchorId ? ` id="${html(item.anchorId)}"` : ""}>${codeEditor(item.lines, { plainText: item.text })}</div>`;
      case "codeEditor": return `<div id="${html(item.nodeId)}">${codeEditor(node?.orderedLines, { editable: true })}</div>`;
      case "table": return nativeTable(node, areas.some(area => area.type === "choice_area"
        && (area.id === node.responseAreaId || area.id === node.ownerQuestionId + "::" + node.responseAreaId)));
      case "figure": return visual(node);
      case "arithmetic": return `<div class="vertical-calculation"><div>${html(node.operandA ?? node.leftOperand)}</div>
        <div>${html(node.operator)} ${html(node.operandB ?? node.rightOperand)}</div><div><input aria-label="竖式结果"></div></div>`;
      case "response": return renderResponse(item);
      case "inlineResponse": return `<div class="inline-response">${item.parts.map(part => render(part, true)).join("")}</div>`;
      default: throw new Error(`Unknown candidate flow component: ${item.type}`);
    }
  };
  const renderFlow = items => {
    const blocks = [];
    for (const item of items) {
      if (item.purpose !== "working_space") { blocks.push({ draft: false, html: render(item) }); continue; }
      const last = blocks.at(-1);
      if (last?.draft) last.html += render(item);
      else blocks.push({ draft: true, html: render(item) });
    }
    return blocks.map(block => block.draft ? `<details><summary>草稿区 · 不计分</summary>${block.html}</details>` : block.html).join("");
  };
  const pre = entry.renderedFlow.preRelease.length ? `<details><summary>原卷预发材料 · 候选记录</summary>
    ${renderFlow(entry.renderedFlow.preRelease)}</details>` : "";
  const msEntries = entry.markScheme.entries || [];
  const scheme = `<details><summary>评分方案（${msEntries.length} 项）</summary>${msEntries.map(row =>
    `<section><h4>${html(row.printedRef)}${row.marks == null ? "" : ` [${row.marks}]`}</h4><p>${html(row.answerText?.join("\n"))}</p></section>`).join("")}</details>`;
  return `${pre}<div class="candidate-flow">${pageReferences(entry.parent)}${submission(entry.parent)}${renderFlow(entry.renderedFlow.question)}</div>${scheme}`;
}

function archivedExportScope(afterAudit) {
  const selected = new Map();
  const packet = readFileSync(path.join(data, `human-gate1-${priorVersion}-spotcheck-packet.md`), "utf8");
  const raw = readFileSync(path.join(data, `human-gate1-${priorVersion}-local-review.json`));
  const archived = JSON.parse(raw);
  const evidence = readJson(path.join(root, "output", `candidate-v2-${priorVersion}`, `gate1-${priorVersion}-review-evidence.json`));
  for (const row of packet.split("\n").filter(line => /^\| \d+ \| (0478|9618)-/.test(line))) {
    const [, questionId, pages, reasons] = row.split(" | ").map(part => part.replace(/^\|\s*/, ""));
    selected.set(questionId, { reasons: [reasons], focusPages: pages.split("、").map(Number) });
  }
  const prior = new Map(archived.records.map(record => [record.questionId, { status: record.verdict, discrepancy: record.note || "—" }]));
  const ids = [...selected.keys()];
  if (selected.size !== priorCount || prior.size !== priorCount || ids.some((id, index) => id !== archived.records[index]?.questionId
      || id !== evidence.records[index]?.questionId) || archived.candidateIndexSha256 !== evidence.candidateIndexSha256) {
    throw new Error(`${priorVersion} human review and candidate evidence do not bind to the same ${priorCount} questions`);
  }
  for (const focus of afterAudit.reviewFocus || []) {
    const item = selected.get(focus.questionId);
    if (!item) throw new Error(`Review focus not in archived selection: ${focus.questionId}`);
    item.reasons.unshift(focus.reason);
    item.focusPages = [...new Set([...item.focusPages, ...(focus.pages || [])])];
  }
  for (const edge of afterAudit.reviewCases || []) {
    if (!selected.has(edge.questionId)) selected.set(edge.questionId, { reasons: [edge.reason], focusPages: edge.pages || [] });
  }
  return { selected, prior, priorSha256: createHash("sha256").update(raw).digest("hex") };
}

function archivedScope() {
  const packet = readFileSync(path.join(data, "human-gate1-r2-spotcheck-packet.md"), "utf8");
  const priorFile = readFileSync(path.join(data, "human-gate1-r2-review-results.md"));
  const selected = new Map();
  const prior = new Map();
  for (const row of packet.split("\n").filter(line => /^\| \d+ \| (0478|9618)-/.test(line))) {
    const [, questionId, pages, reasons] = row.split(" | ").map(part => part.replace(/^\|\s*/, ""));
    selected.set(questionId, { reasons: [reasons], focusPages: pages.split("、").map(Number) });
  }
  for (const row of priorFile.toString("utf8").split("\n").filter(line => /^\| \d+ \| (0478|9618)-/.test(line))) {
    const fields = row.slice(2).split(" | ");
    const questionId = fields[1].match(/^[A-Z0-9-]+/)?.[0];
    if (!questionId) throw new Error("R2 review row without question identity");
    prior.set(questionId, { status: fields[2], discrepancy: fields[3] });
  }
  if (selected.size !== 27 || prior.size !== 27 || [...selected.keys()].some(id => !prior.has(id))) {
    throw new Error("R2 review population is incomplete");
  }
  return { selected, prior, priorSha256: createHash("sha256").update(priorFile).digest("hex") };
}

function outsideSelectors() {
  const flow = entry => entry.renderedFlow.question;
  const fields = owner => Array.isArray(owner.submissionBox) ? owner.submissionBox.length : owner.submissionBox;
  return [
    ["草稿区与独立作答区", entry => flow(entry).some(item => item.purpose === "working_space")],
    ["行内等宽及加粗", entry => flow(entry).some(item => item.runs?.some(run => run.code) && item.runs.some(run => run.bold))],
    ["带行号伪代码缩进", entry => entry.structures.some(node => node.orderedLines?.some(line => line.indentLevel > 0 && /^(?:\d|O)\d\s/.test(line.text)))
      || flow(entry).some(item => item.type === "code" && item.lines.some(line => Number.isInteger(line.printedLineNumber) && line.indentLevel > 0))],
    ["跨页资料", entry => [entry.parent, ...entry.children].some(owner => owner.pageReferences?.some(ref => ref.nodeId))],
    ["A2 Paper 4 提交要求与表格", entry => String(entry.paper.paperNumber) === "4"
      && flow(entry).some(item => item.type === "table") && [entry.parent, ...entry.children].some(fields)],
  ];
}

const paperOf = questionId => questionId.replace(/-Q\d+$/, "");

async function main() {
  if (process.argv.length > 3 || flag && !["--r4", "--r5"].includes(flag)) {
    throw new Error("Usage: node scripts/build-human-gate1-r2.js [--r4 | --r5]");
  }
  const beforeFile = readFileSync(path.join(data, version === "r3" ? "gate1-r3-corpus-audit-before.json" : `gate1-${priorVersion}-corpus-audit-after.json`));
  const afterFile = readFileSync(path.join(data, `gate1-${version}-corpus-audit-after.json`));
  const afterAudit = JSON.parse(afterFile);
  const integrity = readJson(path.join(preview, "candidate-rendering-integrity.json"));
  if (integrity.status !== "PASS" || integrity.stats.contractPassed !== 1690) throw new Error(`${release} candidate contract is incomplete`);
  const { selected, prior, priorSha256 } = version === "r3" ? archivedScope() : archivedExportScope(afterAudit);
  const index = path.join(preview, "candidate-question-index.json");
  const digest = createHash("sha256");
  const stream = createReadStream(index);
  stream.on("data", bytes => digest.update(bytes));
  const seenPapers = new Set([...selected.keys()].map(paperOf));
  const cohorts = (version === "r3" ? outsideSelectors() : []).map(([reason, matches]) => ({ reason, matches, samples: new Map() }));
  const byId = new Map();
  let questionCount = 0;
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    if (!line.startsWith('{"contractName"')) continue;
    const entry = JSON.parse(line.replace(/,$/, ""));
    if (!entry.renderedFlow?.question) throw new Error(`Missing candidate flow at ${entry.questionId}`);
    questionCount++;
    if (selected.has(entry.questionId)) { byId.set(entry.questionId, entry); continue; }
    const paper = paperOf(entry.questionId);
    if (seenPapers.has(paper)) continue;
    for (const cohort of cohorts) {
      if (cohort.samples.size < cohorts.length && !cohort.samples.has(paper) && cohort.matches(entry)) cohort.samples.set(paper, entry);
    }
  }
  const indexSha = digest.digest("hex");
  if (indexSha !== integrity.hashes.indexSha256 || questionCount !== integrity.stats.questionCount
    || afterAudit.candidateSha256 !== indexSha || afterAudit.validationSha256 !== integrity.validationReportSha256) {
    throw new Error(`${release} audit and candidate integrity fail exact binding`);
  }
  for (const cohort of cohorts) {
    const found = [...cohort.samples.entries()].find(([paper]) => !seenPapers.has(paper));
    if (!found) continue;
    const [paper, entry] = found;
    seenPapers.add(paper);
    selected.set(entry.questionId, { reasons: [cohort.reason], focusPages: [] });
    byId.set(entry.questionId, entry);
  }
  if (version === "r3" && (selected.size < 30 || selected.size > 32)) throw new Error("Insufficient distinct R3 out-of-sample review coverage");
  const cases = [...selected.entries()].map(([id, selection]) => {
    const entry = byId.get(id);
    if (!entry) throw new Error(`Missing review case: ${id}`);
    return { entry, selection, prior: prior.get(id), pages: pdfAssetPaths(entry, selection, entry.sourceTrace.questionPaper.fileHash) };
  });
  const screenshots = renderPaperEvidence(cases);
  const navigation = cases.map((item, index) => `<a href="#q-${index + 1}" title="${html(item.entry.questionId)}">${String(index + 1).padStart(2, "0")}</a>`).join("");
  const document = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title}</title><style>${style}</style><header><h1>${title}</h1>
    <p>${cases.length} 道题 · 原卷与候选图文对照。红框为作答区，蓝框为原卷裁图。</p>
    <nav aria-label="抽检题跳转">${navigation}</nav><button id="export" type="button">保存复核记录</button></header>
    <main>${cases.map((item, index) => caseHtml(item, screenshots, index + 1)).join("")}</main><script>${controls(indexSha)}</script></html>`;
  const htmlName = `gate1-${version}-review.html`;
  writeFileSync(path.join(preview, htmlName), document, { flag: "wx" });
  const reviewEvidence = {
    status: `AWAITING_HUMAN_GATE_1_${release}_REVIEW`,
    candidateIndexSha256: indexSha,
    validationReportSha256: integrity.validationReportSha256,
    [version === "r3" ? "r2HumanReviewSha256" : `${priorVersion}HumanReviewExportSha256`]: priorSha256,
    corpusBeforeSha256: createHash("sha256").update(beforeFile).digest("hex"),
    corpusAfterSha256: createHash("sha256").update(afterFile).digest("hex"),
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
  writeFileSync(path.join(preview, `gate1-${version}-review-evidence.json`), JSON.stringify(reviewEvidence, null, 2) + "\n", { flag: "wx" });
  const link = `[打开离线图文对照](../output/candidate-v2-${version}/${htmlName})`;
  const nav = cases.map((item, i) =>
    `| ${i + 1} | ${item.entry.questionId} | ${item.pages.map(page => page.page).join("、")} | ${item.selection.reasons.join("、")} | ${item.entry.marks.declared} |`).join("\n");
  writeFileSync(path.join(data, `human-gate1-${version}-spotcheck-packet.md`), `# Human Gate #1 ${release} 人工抽检包

${link}

前 ${priorCount} 道保留 ${priorVersion.toUpperCase()} 顺序。${cases.length > priorCount ? "随后是同类问题的案外样本。" : ""}页码从 PDF 封面计起。

候选索引 SHA-256 \`${indexSha}\`

| 顺序 | questionId | PDF 物理页 | 抽检重点 | 分值 |
| --- | --- | --- | --- | --- |
${nav}
`, { flag: "wx" });
  writeFileSync(path.join(data, `human-gate1-${version}-checklist.md`), `# Human Gate #1 ${release} 人工复核表

按 ${link} 的顺序复核。在对应题目记录页码、小问、原卷与候选差异。
${version === "r5" ? "\n先核对 #12、#13 的 R4 待确认状态，再看标注的 R5 修复点。通过须与原卷一致，来源或展示无法确认时保留待核。\n" : ""}
| 顺序 | questionId | 裁决 | 页码、小问与差异 |
| --- | --- | --- | --- |
${cases.map((item, i) => `| ${i + 1} | ${item.entry.questionId} |  |  |`).join("\n")}
`, { flag: "wx" });
  console.log(JSON.stringify({ questionCount: cases.length, outsideCaseCount: cases.length - priorCount, htmlName }));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { renderCandidate };

"use strict";

const { execFile } = require("node:child_process");
const path = require("node:path");
const { isDeepStrictEqual, promisify } = require("node:util");
const { createHash } = require("node:crypto");
const evidence = require("./sitewideBatch1FigureEvidence.json");

const exec = promisify(execFile);
const root = path.resolve(__dirname, "../..");
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const byQuestion = Map.groupBy(evidence, row => row.questionId);

function bbox([xMin, yMin, xMax, yMax]) {
  return { xMin, yMin, xMax, yMax };
}

function sourceMetadata(row) {
  return { scope: "leaf", leafId: row.scopeId, page: row.page };
}

function printedText(row, text, box, replaced) {
  return {
    ...replaced,
    ...sourceMetadata(row),
    type: "text",
    text,
    runs: [{ text }],
    bbox: box,
  };
}

function makePlacement(row, type, nodeId, extra) {
  return { ...sourceMetadata(row), type, nodeId, bbox: bbox(row.bounds), ...extra };
}

function within(inner, outer) {
  return Array.isArray(inner) && inner.length === 4 && inner.every(Number.isFinite) &&
    inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] &&
    inner[3] <= outer[3] && inner[0] < inner[2] && inner[1] < inner[3];
}

async function attestNativeSource(qp, rows) {
  const sourcePath = path.resolve(root, "public", "." + decodeURI(qp.url));
  if (!sourcePath.startsWith(path.join(root, "public", "textbook_syllabus", "pastpaper") + path.sep)) {
    throw new Error("Native Batch 1 figure path is outside the bound archive");
  }
  const inspector = path.join(root, "tools", "pdf_inspector", "inspect_sitewide_batch1_figures.py");
  const regions = rows.map(({ page, bounds }) => ({ page, bounds }));
  const { stdout } = await exec("python3", [inspector, sourcePath, qp.fileHash, JSON.stringify(regions)],
    { maxBuffer: 2 * 1024 * 1024 });
  return JSON.parse(stdout);
}

function validateNative(row, native) {
  if (!native || !isDeepStrictEqual(native.lines, row.nativeLines) ||
      !isDeepStrictEqual(native.drawings.map(drawing => drawing.index), row.nativeDrawingIndexes) ||
      digest(native.drawings) !== row.nativeDrawingsSha256 ||
      native.drawings.length < (row.minimumDrawings ?? 0)) {
    throw new Error("Native Batch 1 figure or text evidence changed for " + row.scopeId);
  }
}

function diagramFields(row, picked) {
  const ids = new Set();
  return (row.fields || []).map(field => {
    const source = picked.get(field.sourceIndex);
    const areaId = source?.areaId || row.scopeId + "::sitewide-batch1:" + field.suffix;
    if (!within(field.bounds, row.bounds) || ids.has(areaId) ||
        (field.sourceIndex !== undefined && source?.responseType !== "answer_line") ||
        (field.sourceIndex === undefined && !/^description-[1-4]$/.test(field.suffix))) {
      throw new Error("Invalid figure response field for " + row.scopeId);
    }
    ids.add(areaId);
    return { areaId, label: field.label, bbox: bbox(field.bounds), draftKind: field.draftKind,
      ...(field.multiline && { multiline: true }) };
  });
}

function rebuildChoices(row, source, native) {
  const texts = native.lines.map(line => line.text);
  if (source.type !== "choiceGroup" || source.selectionLimit !== 1 || source.options.length !== 4 ||
      texts.length !== 8 || native.drawings.length !== 4 ||
      row.choices.some((text, i) => text !== texts[i * 2] + " " + texts[i * 2 + 1])) {
    throw new Error("Printed options disagree with the single-choice evidence for " + row.scopeId);
  }
  const options = source.options.map((option, i) => {
    const caption = texts[i * 2];
    const text = row.choices[i];
    if (!("ABCD"[i] === caption && text.startsWith(option.text))) {
      throw new Error("Printed option identity changed for " + row.scopeId);
    }
    return { ...option, text, runs: [{ text: caption, bold: true }, { text: text.slice(caption.length) }] };
  });
  return { ...source, options };
}

function textWithAnswer(row, field, words, labelBox, sourceText) {
  return [printedText(row, words, labelBox, sourceText), { ...field, label: words.replace(/:$/, "") }];
}

function rebuildUrlAnswers(row, source, native) {
  const answers = source.parts?.filter(part => part.responseType === "answer_line");
  if (source.type !== "inlineResponse" || answers?.length !== 3 ||
      !isDeepStrictEqual(row.labels, ["a", "b", "c"])) {
    throw new Error("Three original URL answer identities are required for " + row.scopeId);
  }
  const parts = answers.flatMap((answer, index) => {
    const label = row.labels[index];
    const line = native.lines.find(value => value.text.startsWith(label + " "));
    if (!line || !/^\.+$/.test(line.text.slice(2)) ||
        !answer.areaId.startsWith(row.scopeId + "::answer-line-")) {
      throw new Error("Native URL answer row disagree for " + row.scopeId);
    }
    const labelBox = bbox([line.bbox[0], line.bbox[1], answer.bbox.xMin, line.bbox[3]]);
    return textWithAnswer(row, answer, label, labelBox, source.parts.find(part => part.text === label));
  });
  return { ...source, parts };
}

function restoreGateName(row, source, native) {
  const line = native.lines[0];
  if (source.type !== "text" || native.lines.length !== 1 ||
      !/^Logic gate: [.…]+$/.test(line.text) || source.text !== line.text) {
    throw new Error("Printed logic gate name space changed for " + row.scopeId);
  }
  const [left, top, right, bottom] = line.bbox;
  const fieldStart = left + 61;
  const answer = { ...sourceMetadata(row), type: "response", responseType: "answer_line",
    areaId: row.scopeId + "::sitewide-batch1:gate-name", bbox: bbox([fieldStart, top, right, bottom]) };
  const parts = textWithAnswer(row, answer, "Logic gate:", bbox([left, top, fieldStart, bottom]), source);
  return { ...sourceMetadata(row), type: "inlineResponse", bbox: source.bbox, parts };
}

function splitCaptions(row, source, drawing) {
  if (source.type !== "text" || source.text !== "NAND logic gate symbol: Truth table:") {
    throw new Error("Printed drawing captions changed for " + row.scopeId);
  }
  const captionSpans = source.sourceSpanIds?.filter(id => id.startsWith(row.page + ":24:2:")) || [];
  const tableSpans = source.sourceSpanIds?.filter(id => id.startsWith(row.page + ":24:3:")) || [];
  if (!captionSpans.length || !tableSpans.length || captionSpans.length + tableSpans.length !== source.sourceSpanIds.length) {
    throw new Error("Printed caption span ownership changed for " + row.scopeId);
  }
  const before = printedText(row, "NAND logic gate symbol:", bbox([95.01, 628.71, 220.3, 639.71]), { sourceSpanIds: captionSpans });
  const after = printedText(row, "Truth table:", bbox([320.4, 628.71, 375.6, 639.71]), { sourceSpanIds: tableSpans });
  return [before, drawing, after];
}

function nameAndDrawing(row, source, drawing) {
  const [answer, caption] = source.parts || [];
  if (source.type !== "inlineResponse" || answer?.label !== "Name of logic gate" ||
      caption?.text !== "Logic gate symbol:" || source.parts.length !== 2) {
    throw new Error("Printed name and symbol response changed for " + row.scopeId);
  }
  const { yMin, yMax, xMin, xMax } = answer.bbox;
  const name = { ...source, bbox: bbox([94.96, yMin, xMax, yMax]),
    parts: textWithAnswer(row, answer, "Name of logic gate", bbox([94.96, yMin, xMin, yMax])) };
  return [name, caption, drawing];
}

async function compileBatch1FigurePatches(record, prior, { writeCrop, inspectSource = attestNativeSource }) {
  const questionId = record.identity.questionId;
  const rows = byQuestion.get(questionId);
  if (!rows) return [];
  const qp = record.sourceReferences.questionPaper;
  const flow = prior.renderedFlow.question;
  const scopes = new Map(record.content.subQuestionStructure.map(scope => [scope.questionId, scope]));
  const nativeRows = await inspectSource(qp, rows);
  if (!Array.isArray(nativeRows) || nativeRows.length !== rows.length) {
    throw new Error("Missing verified native Batch 1 figure evidence for " + questionId);
  }
  return Promise.all(rows.map(async (row, ordinal) => {
    if (!qp.pages.includes(row.page) || qp.fileHash !== row.pdfSha256 ||
        !scopes.get(row.scopeId)?.physicalPages.includes(row.page)) {
      throw new Error("Batch 1 figure has no verified original scope " + row.scopeId);
    }
    const picked = new Map(row.bindings.map(({ index, sha256 }) => {
      const item = flow[index];
      if (!item || item.page !== row.page ||
          (item.leafId || item.canonicalOwnerId || questionId) !== row.scopeId || digest(item) !== sha256) {
        throw new Error("Batch 1 prior figure placement changed for " + row.scopeId);
      }
      return [index, item];
    }));
    const source = picked.values().next().value;
    const native = nativeRows[ordinal];
    validateNative(row, native);
    const remove = [...picked.keys()];
    const base = { scopeId: row.scopeId, page: row.page, at: remove[0], remove, structures: [] };

    if (row.role === "choices") {
      return { ...base, kind: "source-choices", items: [rebuildChoices(row, source, native)] };
    }
    if (row.role === "url-answers" || row.role === "gate-name") {
      const answer = row.role === "url-answers" ? rebuildUrlAnswers(row, source, native) : restoreGateName(row, source, native);
      return { ...base, kind: "source-url-labels", items: [answer] };
    }

    const readOnly = row.role === "figure";
    const nodeId = row.scopeId + "::sitewide-batch1:figure:" + row.page + ":" + base.at;
    const node = {
      nodeId,
      nodeType: readOnly ? "VISUAL_SEMANTIC_REGION" : "VISUAL_PRACTICE_PDF",
      ownerQuestionId: row.scopeId,
      sourceOwning: false,
      sourcePdfSha256: qp.fileHash,
      sourceBbox: bbox(row.bounds),
      sourcePageNumbers: [row.page],
      sourcePageNumber: row.page,
      nativePdfDrawingIndexes: row.nativeDrawingIndexes,
      nativeSourceText: row.nativeLines.map(line => line.text),
      nativeSourceDrawingSha256: row.nativeDrawingsSha256,
    };
    if (native.drawings.length || native.lines.length) {
      Object.assign(node, await writeCrop({ url: qp.url, sourcePdfSha256: qp.fileHash,
        page: row.page, geometry: { bbox: row.bounds } }));
    }

    if (readOnly) {
      const originalFigure = [...picked.values()].find(item => item.type === "figure");
      const figure = makePlacement(row, "figure", nodeId, { alt: row.alt,
        ...(originalFigure && { scope: originalFigure.scope || "leaf" }) });
      return { ...base, kind: "source-figure", items: [figure], structures: [node] };
    }

    const priorResponse = [...picked.values()].find(item => item.responseType === "visual_response_area" ||
      item.responseType === "inferred_text_response_area");
    const areaId = priorResponse?.areaId || row.scopeId + "::sitewide-batch1:drawing";
    const responseFields = diagramFields(row, picked);
    const drawing = makePlacement(row, "drawingResponse", nodeId, {
      areaId, label: row.label, ...(row.alt && { alt: row.alt }),
      ...(responseFields.length && { responseFields }),
      ...(priorResponse?.responseType === "inferred_text_response_area" && {
        retainTextAnswer: true,
        retainedTextAreaId: priorResponse.areaId,
      }),
    });
    const arrange = {
      "replace-drawing": () => [drawing],
      "append-drawing": () => [source, drawing],
      "split-captions": () => splitCaptions(row, source, drawing),
      "name-and-drawing": () => nameAndDrawing(row, source, drawing),
    }[row.role];
    if (!arrange || (row.role === "append-drawing" && source.type !== "text")) {
      throw new Error("Unsupported Batch 1 drawing layout for " + row.scopeId);
    }
    return { ...base, kind: "source-drawing", items: arrange(), structures: [node] };
  }));
}

module.exports = { compileBatch1FigurePatches };

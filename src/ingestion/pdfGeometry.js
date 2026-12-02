const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { PDFParse } = require("pdf-parse");

async function extractPdfGeometry(filePath, options = {}) {
  const pymupdfGeometry = extractPyMuPdfGeometry(filePath, options);
  if (pymupdfGeometry) return pymupdfGeometry;
  return extractPdfParseGeometry(filePath);
}

function extractPyMuPdfGeometry(filePath, options) {
  const scriptPath = path.resolve(__dirname, "..", "..", "tools", "pdf_inspector", "extract_text_blocks.py");
  if (!fs.existsSync(scriptPath)) return null;
  const extractorArgs = [scriptPath, "--pdf", filePath];
  if (options.presentationRegions === false) extractorArgs.push("--without-presentation-regions");
  const result = spawnSync("python3", extractorArgs, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 32
  });
  if (result.status !== 0) return null;

  const document = JSON.parse(result.stdout);
  const pages = document.pages.map((page) => canonicalPageFromSpans(page, document.pageCount));
  return {
    pageCount: document.pageCount,
    pages
  };
}

async function extractPdfParseGeometry(filePath) {
  const parser = new PDFParse({ data: fs.readFileSync(filePath) });
  try {
    const document = await parser.load();
    const pages = [];

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const sourceItems = content.items
        .filter((item) => "str" in item && item.str.trim());
      const sourceLineText = pdfParseSourceLineText(sourceItems);
      const items = sourceItems
        .flatMap((item, sourceItemIndex) =>
          pdfParseItemTokens(
            item,
            viewport,
            pageNumber,
            sourceItemIndex,
            sourceLineText.get(item),
          ))
        .filter((item) => item.text);
      const ordered = readingOrderItemsWithDiagnostics(items, viewport.width, viewport.height, pageNumber);
      const footer = footerItemsForPage(ordered.items, viewport.width, viewport.height);
      const answerLineLabels = classifyAnswerLineLabels(ordered.items.map((item, readingOrder) => ({
        ...item,
        readingOrder,
        globalOrder: (pageNumber - 1) * 10000 + readingOrder,
        regionType: classifyRegion(item, viewport.width, viewport.height, footer)
      })), viewport.width, pageNumber);
      const sortedItems = answerLineLabels.items;
      const rawText = sortedItems.map((item) => item.text).join(" ");
      const canonicalItems = sortedItems.filter((item) => isCanonicalTextRegion(item.regionType));
      const normalizedText = normalisePageText(canonicalItems.map((item) => item.text).join(" "));
      const displayText = displayPageText(normalizedText);
      const containsBackMatter = sortedItems.some((item) => item.regionType === "back_matter");
      const pageType = classifyPage(pageNumber, document.numPages, sortedItems);

      pages.push({
        pageNumber,
        width: viewport.width,
        height: viewport.height,
        rotation: 0,
        rawText,
        normalizedText,
        displayText,
        pageType,
        requiresOcr: shouldRequireOcr(sortedItems),
        hasVisualContent: hasVisualSignals(sortedItems),
        containsBackMatter,
        contentRegions: contentRegions(sortedItems, viewport.height, pageType),
        textQuality: textQuality(rawText, normalizedText, displayText),
        sourceBlocks: sourceBlocks(canonicalItems, pageNumber),
        drawings: page.drawings || [],
        readingOrderDiagnostics: ordered.diagnostics.filter((entry) => entry.marker),
        sourceLineOrderDiagnostics: ordered.diagnostics.filter((entry) => entry.decision === "SOURCE_LINE_X_ORDER_NORMALIZED"),
        answerLineLabelDiagnostics: answerLineLabels.diagnostics,
        responseAreaExclusionDiagnostics: answerLineLabels.responseAreaDiagnostics,
        keptSpanCount: canonicalItems.length,
        excludedSpanCount: sortedItems.length - canonicalItems.length,
        excludedSpans: sortedItems
          .filter((item) => !isCanonicalTextRegion(item.regionType))
          .map(publicSourceItem),
        items: sortedItems
      });
      page.cleanup();
    }

    return {
      pageCount: document.numPages,
      pages
    };
  } finally {
    await parser.destroy();
  }
}

function publicSourceItem(item) {
  return {
    text: item.text,
    sourceSpanText: item.sourceSpanText,
    pageNumber: item.pageNumber,
    bboxTopLeft: item.bboxTopLeft,
    blockIndex: item.blockIndex,
    lineIndex: item.lineIndex,
    spanIndex: item.spanIndex,
    tokenIndex: item.tokenIndex,
    readingOrder: item.readingOrder,
    globalOrder: item.globalOrder,
    regionType: item.regionType
  };
}

function pdfParseSourceLineText(items) {
  const groups = new Map();
  for (const item of items) {
    const baseline = Number(item.transform?.[5]);
    const key = Number.isFinite(baseline) ? baseline.toFixed(1) : "unknown";
    groups.set(key, [...(groups.get(key) || []), item]);
  }
  const result = new Map();
  for (const lineItems of groups.values()) {
    const ordered = lineItems
      .slice()
      .sort((left, right) =>
        Number(left.transform?.[4]) - Number(right.transform?.[4]));
    const clusters = [];
    for (const item of ordered) {
      const previous = clusters.at(-1)?.at(-1);
      const previousRight = previous
        ? Number(previous.transform?.[4]) + Number(previous.width || 0)
        : null;
      const gap = previousRight === null
        ? 0 : Number(item.transform?.[4]) - previousRight;
      if (!clusters.length || gap > 60) clusters.push([]);
      clusters.at(-1).push(item);
    }
    for (const cluster of clusters) {
      const text = cluster
        .map((item) => normaliseInlineText(item.str))
        .filter(Boolean)
        .join(" ");
      cluster.forEach((item) => result.set(item, text));
    }
  }
  return result;
}

function pdfParseItemTokens(
  item,
  viewport,
  pageNumber,
  sourceItemIndex,
  sourceLineText,
) {
  const text = normaliseInlineText(item.str);
  if (!text) return [];
  const x = Number(item.transform[4]);
  const y = Number(item.transform[5]);
  const width = Number(item.width || 0);
  const height = Math.max(
    8, Math.abs(Number(item.height || item.transform[3] || 10)),
  );
  const tokens = textTokens(text);
  const charWidth = text.length ? width / text.length : 0;
  return tokens.map((token, tokenIndex) => {
    const tokenX = x + token.start * charWidth;
    const tokenWidth = Math.max(1, (token.end - token.start) * charWidth);
    return {
      text: token.text,
      sourceSpanText: sourceLineText || text,
      geometrySource: "PDF_PARSE",
      pageNumber,
      x: tokenX,
      y,
      width: tokenWidth,
      height,
      bboxTopLeft: [
        tokenX,
        Number(viewport.height) - y - height,
        tokenX + tokenWidth,
        Number(viewport.height) - y,
      ],
      blockIndex: sourceItemIndex,
      lineIndex: 0,
      spanIndex: 0,
      tokenIndex,
    };
  });
}

function canonicalPageFromSpans(page, pageCount) {
  const width = Number(page.width);
  const height = Number(page.height);
  const rawItems = (page.spans || []).flatMap((span) => spanToItems(span, height, page.pageNumber)).filter((item) => item.text);
  const ordered = readingOrderItemsWithDiagnostics(rawItems, width, height, page.pageNumber);
  const footer = footerItemsForPage(ordered.items, width, height);
  const answerLineLabels = classifyAnswerLineLabels(ordered.items.map((item, readingOrder) => ({
    ...item,
    readingOrder,
    globalOrder: (page.pageNumber - 1) * 10000 + readingOrder,
    regionType: classifyRegion(item, width, height, footer)
  })), width, page.pageNumber);
  const sortedItems = answerLineLabels.items;
  const rawText = sortedItems.map((item) => item.text).join(" ");
  const canonicalItems = sortedItems.filter((item) => isCanonicalTextRegion(item.regionType));
  const normalizedText = normalisePageText(canonicalItems.map((item) => item.text).join(" "));
  const displayText = displayPageText(normalizedText);
  const containsBackMatter = sortedItems.some((item) => item.regionType === "back_matter");
  const pageType = classifyPage(page.pageNumber, pageCount, sortedItems);

  return {
    pageNumber: page.pageNumber,
    width,
    height,
    rotation: Number(page.rotation || 0),
    rawText,
    normalizedText,
    displayText,
    pageType,
    requiresOcr: shouldRequireOcr(canonicalItems),
    hasVisualContent: hasVisualSignals(canonicalItems),
    containsBackMatter,
    contentRegions: contentRegions(pageType === "cover" ? sortedItems : canonicalItems, height, pageType),
    textQuality: textQuality(rawText, normalizedText, displayText),
    sourceBlocks: sourceBlocks(canonicalItems, page.pageNumber),
    drawings: page.drawings || [],
    nativeTables: page.nativeTables || [],
    nativeVectorRegions: page.nativeVectorRegions || [],
    nativeImageRegions: page.nativeImageRegions || [],
    readingOrderDiagnostics: ordered.diagnostics.filter((entry) => entry.marker),
    sourceLineOrderDiagnostics: ordered.diagnostics.filter((entry) => entry.decision === "SOURCE_LINE_X_ORDER_NORMALIZED"),
    answerLineLabelDiagnostics: answerLineLabels.diagnostics,
    responseAreaExclusionDiagnostics: answerLineLabels.responseAreaDiagnostics,
    keptSpanCount: canonicalItems.length,
    excludedSpanCount: sortedItems.length - canonicalItems.length,
    excludedSpans: sortedItems
      .filter((item) => !isCanonicalTextRegion(item.regionType))
      .map((item) => ({
        text: item.text,
        font: item.font,
        size: item.size,
        bbox: item.bboxTopLeft,
        blockIndex: item.blockIndex,
        regionType: item.regionType
      })),
    items: sortedItems
  };
}

function spanToItems(span, pageHeight, pageNumber = null) {
  const [x0, y0, x1, y1] = span.bbox || [0, 0, 0, 0];
  const sourceText = String(span.text || "");
  const preserveLegacyControl = /^[\u007f-\u009f]+$/.test(sourceText)
    && /Wingdings|Symbol|ZapfDingbats/i.test(String(span.font || ""));
  const text = preserveLegacyControl ? sourceText : normaliseInlineText(sourceText);
  if (!text) return [];
  const tokens = textTokens(text);
  const spanWidth = Math.max(0, Number(x1) - Number(x0));
  const charWidth = text.length ? spanWidth / text.length : 0;
  const chars = Array.isArray(span.chars) ? span.chars : [];
  const decodedChars = chars.map((character) => character?.text || "").join("");
  let rawCursor = 0;
  return tokens.map((token, tokenIndex) => {
    // Prefer the PDF's rawdict character boxes.  A single span often mixes a
    // label and a dotted answer line; proportional slicing of the span bbox
    // makes the label too narrow and starts the answer line too early.  The
    // Search the untrimmed glyph records. Their decoded text may differ
    // from the source byte, but their index and geometry are unchanged.
    const rawIndex = decodedChars.indexOf(token.text, rawCursor);
    const charEnd = rawIndex >= 0 ? rawIndex + token.text.length : -1;
    const sourceChars = rawIndex >= 0
      ? chars.slice(rawIndex, charEnd).filter((entry) => entry && Array.isArray(entry.bbox) && entry.bbox.length === 4)
      : [];
    const sourceBbox = sourceChars.length
      ? sourceChars.reduce((bbox, entry) => {
        const box = entry.bbox.map(Number);
        const current = { xMin: box[0], yMin: box[1], xMax: box[2], yMax: box[3] };
        if (!bbox) return current;
        return {
          xMin: Math.min(bbox.xMin, current.xMin),
          yMin: Math.min(bbox.yMin, current.yMin),
          xMax: Math.max(bbox.xMax, current.xMax),
          yMax: Math.max(bbox.yMax, current.yMax),
        };
      }, null)
      : null;
    const tokenX0 = sourceBbox ? sourceBbox.xMin : Number(x0) + token.start * charWidth;
    const tokenY0 = sourceBbox ? sourceBbox.yMin : Number(y0);
    const tokenX1 = sourceBbox ? sourceBbox.xMax : Number(x0) + token.end * charWidth;
    const tokenY1 = sourceBbox ? sourceBbox.yMax : Number(y1);
    if (rawIndex >= 0) rawCursor = charEnd;
    const exactSourceText = sourceChars.map((char) => char.text).join("") === token.text;
    const visibleLetters = sourceChars.filter((entry) => /[\p{L}\p{N}]/u.test(entry.text));
    const outlineBold = exactSourceText && visibleLetters.length > 0
      && visibleLetters.every((entry) => entry.glyphWeightEvidence?.method === "EMBEDDED_CFF_OUTLINE_WEIGHT");
    const visibleChars = sourceChars.filter((entry) => /\S/u.test(entry.text));
    const outlineMonospace = exactSourceText && visibleChars.length > 0
      && visibleChars.every((entry) => entry.glyphMonospaceEvidence?.method === "EMBEDDED_CFF_MONOSPACE_OUTLINE");
    const verifiedGlyphs = sourceChars.filter((entry) => entry.fontGlyphEvidence).map((entry) => ({
      index: sourceChars.indexOf(entry),
      text: entry.text,
      ...entry.fontGlyphEvidence,
    }));
    return {
      text: token.text,
      ...(verifiedGlyphs.length && exactSourceText ? { verifiedGlyphs } : {}),
      sourceSpanText: text,
      pageNumber,
      x: tokenX0,
      y: Number(pageHeight - tokenY1),
      width: Math.max(1, tokenX1 - tokenX0),
      height: Math.max(1, tokenY1 - tokenY0),
      font: span.font || null,
      ...spanTypography(span),
      ...(outlineBold ? {
        bold: true,
        boldSource: "EMBEDDED_CFF_OUTLINE_WEIGHT",
        boldGlyphIds: [...new Set(visibleLetters.map((entry) => entry.glyphWeightEvidence.glyphId))],
      } : {}),
      ...(outlineMonospace ? {
        monospace: true,
        monospaceSource: "EMBEDDED_CFF_MONOSPACE_OUTLINE",
        monospaceGlyphIds: [...new Set(visibleChars.map((entry) => entry.glyphMonospaceEvidence.glyphId))],
      } : {}),
      size: Number(span.size || 0),
      bboxTopLeft: [tokenX0, tokenY0, tokenX1, tokenY1],
      geometrySource: sourceBbox ? "PYMUPDF_RAWDICT_CHAR_BBOX" : "SPAN_PROPORTIONAL_FALLBACK",
      sourceGeometryVerified: Boolean(sourceBbox),
      sourceCharRange: sourceBbox ? { start: rawIndex, end: charEnd } : null,
      blockIndex: span.blockIndex,
      lineIndex: span.lineIndex,
      spanIndex: span.spanIndex,
      tokenIndex
    };
  });
}

function textTokens(text) {
  const tokens = [];
  const pattern = /\*\s*(?:\d\s*){8,16}\*|\.{6,}|\[[0-9]{1,2}\]|\([a-h]\)|\([ivx]+\)|[^\s]+/gi;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const value = match[0].trim();
    if (!value) continue;
    if (/^\d+\s+/.test(value)) {
      const leading = value.match(/^\d+/)[0];
      tokens.push({ text: leading, start: match.index, end: match.index + leading.length });
      const rest = value.slice(leading.length).trim();
      if (rest) tokens.push({ text: rest, start: match.index + leading.length + 1, end: match.index + value.length });
      continue;
    }
    tokens.push({
      text: value,
      start: match.index,
      end: match.index + match[0].length
    });
  }
  return tokens.length ? tokens : [{ text, start: 0, end: text.length }];
}

function spanToItem(span, pageHeight) {
  const [x0, y0, x1, y1] = span.bbox || [0, 0, 0, 0];
  return {
    text: normaliseInlineText(span.text),
    pageNumber: span.pageNumber,
    x: Number(x0),
    y: Number(pageHeight - y1),
    width: Math.max(0, Number(x1) - Number(x0)),
    height: Math.max(1, Number(y1) - Number(y0)),
    font: span.font || null,
    ...spanTypography(span),
    size: Number(span.size || 0),
    bboxTopLeft: [Number(x0), Number(y0), Number(x1), Number(y1)],
    blockIndex: span.blockIndex,
    lineIndex: span.lineIndex,
    spanIndex: span.spanIndex
  };
}

function spanTypography(span) {
  const face = String(span.font || "");
  const flags = Number(span.fontFlags) || 0;
  return {
    ...(flags & 16 || /bold/i.test(face) ? { bold: true } : {}),
    ...(flags & 2 || /italic|oblique/i.test(face) ? { italic: true } : {}),
    ...(flags & 8 || /courier|mono|code/i.test(face) ? { monospace: true } : {}),
    ...(Array.isArray(span.origin) && Number.isFinite(span.origin[1]) ? { baselineY: span.origin[1] } : {}),
  };
}

function publicPageSummary(page) {
  return {
    pageNumber: page.pageNumber,
    width: Math.round(page.width),
    height: Math.round(page.height),
    rotation: Number(page.rotation || 0),
    textItems: page.items.length,
    rawText: page.rawText,
    normalizedText: page.normalizedText,
    displayText: page.displayText,
    pageType: page.pageType,
    requiresOcr: page.requiresOcr,
    hasVisualContent: page.hasVisualContent,
    containsBackMatter: page.containsBackMatter,
    contentRegions: page.contentRegions,
    textQuality: page.textQuality,
    sourceBlocks: page.sourceBlocks,
    drawings: page.drawings || [],
    readingOrderDiagnostics: page.readingOrderDiagnostics || [],
    sourceLineOrderDiagnostics: page.sourceLineOrderDiagnostics || [],
    answerLineLabelDiagnostics: page.answerLineLabelDiagnostics || [],
    responseAreaExclusionDiagnostics: page.responseAreaExclusionDiagnostics || [],
    keptSpanCount: page.keptSpanCount,
    excludedSpanCount: page.excludedSpanCount,
    excludedSpans: page.excludedSpans,
    textPreview: page.displayText.slice(0, 260)
  };
}

function shouldRequireOcr(items) {
  if (!items.length) return true;
  const text = displayPageText(items.map((item) => item.text).join(" "));
  const alphaNumeric = (text.match(/[A-Za-z0-9]/g) || []).length;
  const ratio = text.length ? alphaNumeric / text.length : 0;
  return text.length < 80 || alphaNumeric < 60 || ratio < 0.35;
}

function textQuality(rawText, normalizedText, displayText) {
  const alphaNumeric = (displayText.match(/[A-Za-z0-9]/g) || []).length;
  return {
    rawCharacterCount: rawText.length,
    normalizedCharacterCount: normalizedText.length,
    displayCharacterCount: displayText.length,
    alphaNumericRatio: displayText.length ? Number((alphaNumeric / displayText.length).toFixed(3)) : 0,
    rawSuspiciousGlyphCount: suspiciousCharacterCount(rawText),
    normalizedSuspiciousGlyphCount: suspiciousCharacterCount(normalizedText),
    displaySuspiciousGlyphCount: suspiciousCharacterCount(displayText)
  };
}

function classifyPage(pageNumber, pageCount, items) {
  const text = normalisePageText(items.map((item) => item.text).join(" "));
  const containsBackMatter = items.some((item) => item.regionType === "back_matter");
  const containsQuestion = /\[\d{1,2}\]|\([a-h]\)|\([ivx]+\)/i.test(text);
  if (!text) return "blank";
  if (pageNumber === 1 && /Cambridge IGCSE|Instructions|Information|Paper \d/i.test(text)) return "cover";
  if (containsBackMatter && containsQuestion) return "mixed";
  if (containsQuestion) return "question_content";
  if (containsBackMatter) {
    return "back_matter";
  }
  if (/\bBLANK PAGE\b/i.test(text)) return "blank";
  if (/\[\d{1,2}\]/.test(text) || /^\d+\s/.test(text)) return "question_content";
  return "unknown";
}

function hasVisualSignals(items) {
  const text = normalisePageText(items.map((item) => item.text).join(" "));
  const keywordSignal = /\b(diagram|flowchart|table|graph|image|picture|complete the table|draw|tick|line from each|truth table)\b/i.test(text);
  const shortItems = items.filter((item) => item.text.length <= 4).length;
  const layoutSignal = items.length >= 35 && shortItems / items.length > 0.28;
  return keywordSignal || layoutSignal;
}

function readingOrderItems(items, pageWidth, pageHeight) {
  return readingOrderItemsWithDiagnostics(items, pageWidth, pageHeight).items;
}

function readingOrderItemsWithDiagnostics(items, pageWidth, pageHeight, pageNumber = null) {
  const landscape = pageWidth > pageHeight;
  const ordered = [...items].sort((a, b) => {
    if (landscape) return a.x - b.x || b.y - a.y;
    return b.y - a.y || a.x - b.x;
  });
  if (landscape) return { items: ordered, diagnostics: [] };

  const diagnostics = normalizeSourceLineOrder(ordered, pageNumber);
  const markers = items
    .filter((item) => isLeftEdgeMarkerCandidate(item, pageWidth, pageHeight))
    .sort((a, b) => b.y - a.y || a.x - b.x);

  markers.forEach((marker) => {
    const body = associatedSameLineBody(marker, items, pageWidth);
    if (!body) return;
    const markerIndex = ordered.indexOf(marker);
    const bodyIndex = ordered.indexOf(body);
    if (markerIndex < 0 || bodyIndex < 0) return;

    const decision = markerIndex > bodyIndex ? "PLACE_MARKER_BEFORE_BODY" : "MARKER_ALREADY_BEFORE_BODY";
    const lineItems = items
      .filter((candidate) => sameReadingLine(marker, candidate))
      .sort((a, b) => a.x - b.x || a.y - b.y);
    const lineSet = new Set(lineItems);
    const insertionIndex = Math.min(...lineItems.map((item) => ordered.indexOf(item)).filter((index) => index >= 0));
    if (Number.isFinite(insertionIndex)) {
      const withoutLine = ordered.filter((item) => !lineSet.has(item));
      withoutLine.splice(insertionIndex, 0, ...lineItems);
      ordered.splice(0, ordered.length, ...withoutLine);
    }
    const finalLineItems = [...lineItems].sort((a, b) => ordered.indexOf(a) - ordered.indexOf(b));
    diagnostics.push({
      page: pageNumber || marker.pageNumber || null,
      marker: marker.text,
      markerCoordinates: marker.bboxTopLeft || null,
      markerX0: roundCoordinate(marker.x),
      bodyX0: roundCoordinate(body.x),
      verticalOverlap: true,
      associatedLineText: lineItems.map((item) => item.text).join(" "),
      associationReason: "accepted_marker_near_left_boundary_with_overlapping_body_to_the_right",
      decision,
      finalLineOrder: finalLineItems.map((item) => item.text).join(" ")
    });
  });

  return { items: ordered, diagnostics };
}

function normalizeSourceLineOrder(ordered, pageNumber = null) {
  const diagnostics = [];
  const groups = new Map();
  ordered.forEach((item) => {
    if (!Number.isInteger(item.blockIndex) || !Number.isInteger(item.lineIndex)) return;
    const key = `${item.blockIndex}:${item.lineIndex}`;
    groups.set(key, [...(groups.get(key) || []), item]);
  });
  groups.forEach((lineItems) => {
    if (lineItems.length < 2) return;
    const before = [...lineItems].sort((first, second) => ordered.indexOf(first) - ordered.indexOf(second));
    const after = [...lineItems].sort((first, second) => Number(first.x) - Number(second.x)
      || Number(first.spanIndex ?? 0) - Number(second.spanIndex ?? 0)
      || Number(first.tokenIndex ?? 0) - Number(second.tokenIndex ?? 0));
    if (before.every((item, index) => item === after[index])) return;
    const lineSet = new Set(lineItems);
    const insertionIndex = Math.min(...lineItems.map((item) => ordered.indexOf(item)).filter((index) => index >= 0));
    const withoutLine = ordered.filter((item) => !lineSet.has(item));
    withoutLine.splice(insertionIndex, 0, ...after);
    ordered.splice(0, ordered.length, ...withoutLine);
    diagnostics.push({
      page: pageNumber || lineItems[0].pageNumber || null,
      blockIndex: lineItems[0].blockIndex,
      lineIndex: lineItems[0].lineIndex,
      associationReason: "source_line_tokens_ordered_by_horizontal_geometry",
      decision: "SOURCE_LINE_X_ORDER_NORMALIZED",
      originalLineOrder: before.map((item) => item.text).join(" "),
      finalLineOrder: after.map((item) => item.text).join(" ")
    });
  });
  return diagnostics;
}

function isLeftEdgeMarkerCandidate(item, pageWidth, pageHeight) {
  const text = String(item.text || "").trim();
  const numeric = /^\d{1,2}$/.test(text);
  const alphabetic = /^\([a-h]\)$/i.test(text);
  const roman = /^\((?:i|ii|iii|iv|v|vi|vii|viii|ix|x)\)$/i.test(text);
  if (!numeric && !alphabetic && !roman) return false;
  if (/Courier|Mono|Code/i.test(String(item.font || ""))) return false;
  const leftBoundary = numeric ? pageWidth * 0.11 : pageWidth * 0.24;
  if (!Number.isFinite(Number(item.x)) || Number(item.x) > leftBoundary) return false;
  const bbox = Array.isArray(item.bboxTopLeft) ? item.bboxTopLeft : null;
  const y0 = bbox ? Number(bbox[1]) : pageHeight - Number(item.y) - Number(item.height || 0);
  const y1 = bbox ? Number(bbox[3]) : pageHeight - Number(item.y);
  return Number.isFinite(y0) && Number.isFinite(y1) && y0 >= pageHeight * 0.045 && y1 <= pageHeight * 0.9;
}

function associatedSameLineBody(marker, items, pageWidth) {
  const markerRight = Number(marker.x) + Number(marker.width || 0);
  return items
    .filter((candidate) => candidate !== marker)
    .filter((candidate) => Number(candidate.x) >= markerRight - 1)
    .filter((candidate) => Number(candidate.x) - markerRight <= pageWidth * 0.14)
    .filter((candidate) => sameReadingLine(marker, candidate))
    .filter((candidate) => !isMarkerOrResponseArtifact(candidate))
    .sort((a, b) => a.x - b.x || b.y - a.y)[0] || null;
}

function sameReadingLine(first, second) {
  const hasSourceBlock = first.blockIndex !== undefined && first.blockIndex !== null
    && second.blockIndex !== undefined && second.blockIndex !== null;
  const pdfParseFallback = first.geometrySource === "PDF_PARSE"
    && second.geometrySource === "PDF_PARSE";
  if (hasSourceBlock && !pdfParseFallback) {
    return first.blockIndex === second.blockIndex && sameVisualLine(first, second);
  }
  return sameVisualLine(first, second);
}

function sameVisualLine(first, second) {
  const firstBox = itemTopLeftBox(first);
  const secondBox = itemTopLeftBox(second);
  const overlap = Math.min(firstBox.bottom, secondBox.bottom) - Math.max(firstBox.top, secondBox.top);
  const minimumHeight = Math.max(1, Math.min(firstBox.bottom - firstBox.top, secondBox.bottom - secondBox.top));
  return overlap / minimumHeight >= 0.55;
}

function itemTopLeftBox(item) {
  if (Array.isArray(item.bboxTopLeft)) {
    return { top: Number(item.bboxTopLeft[1]), bottom: Number(item.bboxTopLeft[3]) };
  }
  return { top: -Number(item.y) - Number(item.height || 0), bottom: -Number(item.y) };
}

function isMarkerOrResponseArtifact(item) {
  const text = String(item.text || "").trim();
  return /^\d{1,2}$/.test(text)
    || /^\([a-h]\)$/i.test(text)
    || /^\([ivx]+\)$/i.test(text)
    || /^\[\d{1,2}\]$/.test(text)
    || isAnswerLine(text);
}

function roundCoordinate(value) {
  return Number(Number(value).toFixed(2));
}

function classifyRegion(item, pageWidth, pageHeight, footer = new Set()) {
  const text = String(item.text || "").trim();
  const sourceSpanText = String(item.sourceSpanText || "");
  if (/^\[\d{1,2}\]$/.test(text)) return "content";
  if (/^\*\s*(?:\d\s*){8,16}\*$/.test(text)) return "barcode";
  if (isMachineReadableBarcode(item, pageWidth, pageHeight)) return "barcode";
  if (isLegacyControlBarcodeGlyph(item)) return "barcode";
  if (item.font === "AllAndNone" && item.sourceGeometryVerified === true
    && item.bboxTopLeft?.[3] <= pageHeight * 0.06 && /^[A-Z]{2,4}$/.test(text)) return "header";
  if (item.sourceGeometryVerified === true && item.width >= pageWidth * 0.25
    && /^…{4,}\.?$/.test(sourceSpanText.trim()) && text === sourceSpanText.trim()) return "answer_line";
  if (isAnswerLine(text)) return "answer_line";
  if (isInlineAnswerLineLabelArtifact(item, pageWidth, pageHeight)) return "answer_line_label";
  if ((item.x < 20 || item.x > pageWidth - 20) && item.height > pageHeight * 0.5) return "margin";
  if (/DO NOT WRITE IN THIS MARGIN/i.test(text)) return "margin";
  if (/DO NOT WRITE IN THIS MARGIN/i.test(sourceSpanText)) return "margin";
  if (/^,?$/.test(text) && item.y > pageHeight - 70) return "header";
  if (/^\d{1,2}$/.test(text) && item.y > pageHeight - 70 && item.x > pageWidth * 0.4 && item.x < pageWidth * 0.6) return "header";
  if (footer.has(item)) return "footer";
  if (/Permission to reproduce|Copyright Acknowledgements|Cambridge Assessment|publisher \(UCLES\)/i.test(text)) return "back_matter";
  if (item.size > 0 && item.size <= 7 && Array.isArray(item.bboxTopLeft) && item.bboxTopLeft[1] > pageHeight * 0.72) return "back_matter";
  if (item.y < 150 && /publisher will be pleased|cambridgeinternational\.org|live examination series/i.test(text)) return "back_matter";
  if (/^[, ]+$/.test(text)) return "glyph_noise";
  return "content";
}

function footerSignature(value) {
  const text = normaliseInlineText(value);
  return /^(?:©\s+(?:UCLES|Cambridge University Press & Assessment)\s+20\d{2}|Page\s+\d{1,3}\s+of\s+\d{1,3}|\d{4}\/\d{2}\/[A-Z]\/[A-Z]\/\d{2}|\[?\s*Turn\s+over\s*\]?)$/i.test(text);
}

function footerItemsForPage(items, pageWidth, pageHeight) {
  const footer = new Set();
  const rows = [];
  const centerY = (item) => pageHeight - Number(item.y) - Number(item.height || 0) / 2;
  const byY = [...items].sort((a, b) => centerY(a) - centerY(b));
  for (const item of byY) {
    if (item.x >= pageWidth * 0.85 && item.height > item.width * 1.5 && footerSignature(item.sourceSpanText)) {
      footer.add(item);
      continue;
    }
    if (!isNearFooter(item, pageHeight)) continue;
    const midY = centerY(item);
    const row = rows.at(-1);
    if (row && midY - row.midY <= 4.5) row.items.push(item);
    else rows.push({ midY, items: [item] });
  }

  // Footer columns on the same physical line are separated by visibly large
  // gaps. Test each complete run, never tokens or a document-level repetition
  // key. A lone page number also requires a row free of body text.
  for (const row of rows) {
    const runs = [];
    for (const item of row.items.sort((a, b) => Number(a.x) - Number(b.x))) {
      const last = runs.at(-1);
      const right = Number(item.x) + Number(item.width || 0);
      if (last && Number(item.x) - last.right <= 18) {
        last.items.push(item);
        last.right = Math.max(last.right, right);
      } else {
        runs.push({ items: [item], right });
      }
    }
    const typedRuns = runs.map((run) => {
      const text = run.items.map((item) => item.text).join(" ");
      const [first] = run.items;
      const centerX = (Number(first.x) + run.right) / 2;
      const isolatedPageNumber = run.items.length === 1 && /^\d{1,3}$/.test(text)
        && first.size > 0 && first.size <= 8.5 && centerX >= pageWidth * 0.44 && centerX <= pageWidth * 0.56;
      return { ...run, signature: footerSignature(text), isolatedPageNumber };
    });
    const footerOnly = typedRuns.every((run) => run.signature || run.isolatedPageNumber);
    for (const run of typedRuns) {
      if (run.signature || (footerOnly && run.isolatedPageNumber)) run.items.forEach((item) => footer.add(item));
    }
  }
  return footer;
}

function isLegacyControlBarcodeGlyph(item) {
  const text = String(item.text || "");
  if (!text) return false;
  const controlOnly = /^[\u0000-\u001f\u007f-\u009f]+$/.test(text);
  if (!controlOnly) return false;
  const font = String(item.font || "");
  const legacySymbolFont = /^(?:Wingdings|Symbol|ZapfDingbats)/i.test(font);
  if (!legacySymbolFont) return false;
  const compact = item.width <= 24 && item.height <= 24;
  const visibleSize = item.size >= 8 && item.size <= 24;
  return compact && visibleSize;
}

function isAnswerLine(text) {
  return /^\.{4,}$/.test(text) || /^[1-9]?\s*\.{12,}$/.test(text) || /^Role\s+\.{8,}/i.test(text) || /^Function\s+\d\s+\.{8,}/i.test(text);
}

function isInlineAnswerLineLabelArtifact(item, pageWidth, pageHeight) {
  const text = String(item.text || "").trim();
  const sourceSpanText = String(item.sourceSpanText || "").trim();
  if (!isAnswerLineLabelCandidateText(text)) return false;
  if (!isResponseAreaLabelPosition(item, pageWidth, pageHeight)) return false;
  // A response-row label owns a line that finishes with the writable dotted
  // area.  Inline fill-in-the-blank sentences also contain dots, but continue
  // with question text after them and must remain canonical content.
  const match = sourceSpanText.match(/^(.{1,24}?)\s+\.{12,}\s*$/);
  return Boolean(match && normaliseInlineText(match[1]) === text);
}

function classifyAnswerLineLabels(items, pageWidth, pageNumber = null) {
  const diagnostics = [];
  const classifications = new Map();
  const sourceLines = sourceLineGroups(items);

  sourceLines.forEach((lineItems) => {
    const answerLine = lineItems.find((item) => item.regionType === "answer_line");
    if (!answerLine) return;
    const trailingContent = lineItems
      .filter((item) => Number(item.x) > Number(answerLine.x))
      .filter((item) => item.regionType === "content")
      .filter((item) => String(item.text || "").trim());
    if (trailingContent.length) return;
    const captionItems = lineItems
      .filter((item) => Number(item.x) < Number(answerLine.x))
      .filter((item) => ["content", "answer_line_label"].includes(item.regionType))
      .filter((item) => !/^\[\d{1,2}\]$/.test(String(item.text || "")))
      .sort((a, b) => Number(a.x) - Number(b.x));
    const caption = normaliseInlineText(captionItems.map((item) => item.text).join(" "));
    if (isPrintedPseudocodeSlotPrefix(captionItems, answerLine)) {
      captionItems.filter(item => item.regionType === "answer_line_label")
        .forEach(item => classifications.set(item, "content"));
      return;
    }
    if (!captionItems.length || !isResponseAreaCaption(caption, captionItems, pageWidth)) return;
    const regionType = captionItems.length === 1 && isAnswerLineLabelCandidateText(caption)
      ? "answer_line_label"
      : "response_area_label";
    captionItems.forEach((item) => classifications.set(item, regionType));
    diagnostics.push(responseAreaLabelDiagnostic({
      pageNumber,
      text: caption,
      items: captionItems,
      answerLine,
      regionType,
      reason: regionType === "answer_line_label"
        ? "label_precedes_answer_line_in_same_response_row"
        : "caption_precedes_answer_line_in_same_response_row"
    }));
  });

  sourceLines.forEach((lineItems) => {
    const caption = normaliseInlineText(lineItems.map((item) => item.text).join(" "));
    if (!/^Working space$/i.test(caption)) return;
    const first = lineItems[0];
    const structuredBlockAnchor = structuredResponseBlockAnchor(items, first);
    if (!isResponseAreaLabelPosition(first, pageWidth, null) && !structuredBlockAnchor) return;
    const nextAnswerLine = items
      .filter((item) => item.regionType === "answer_line" && item.pageNumber === first.pageNumber)
      .filter((item) => itemTopLeftBox(item).top > itemTopLeftBox(first).top)
      .filter((item) => itemTopLeftBox(item).top - itemTopLeftBox(first).bottom <= 42)
      .sort((a, b) => itemTopLeftBox(a).top - itemTopLeftBox(b).top)[0];
    const structuredResponseAnchor = nextAnswerLine || structuredBlockAnchor;
    if (!structuredResponseAnchor) return;
    lineItems.forEach((item) => classifications.set(item, "response_area_label"));
    diagnostics.push(responseAreaLabelDiagnostic({
      pageNumber,
      text: caption,
      items: lineItems,
      answerLine: structuredResponseAnchor,
      regionType: "response_area_label",
      reason: nextAnswerLine
        ? "working_space_caption_immediately_precedes_response_lines"
        : "working_space_caption_owned_by_structured_response_block"
    }));
  });

  return {
    items: items.map((item) => classifications.has(item) ? { ...item, regionType: classifications.get(item) } : item),
    diagnostics: diagnostics.filter((entry) => entry.regionType === "answer_line_label"),
    responseAreaDiagnostics: diagnostics.filter((entry) => entry.regionType === "response_area_label")
  };
}

function isPrintedPseudocodeSlotPrefix(items, answerLine) {
  if (!items.length || answerLine.sourceGeometryVerified !== true
    || !items.every(item => item.sourceGeometryVerified === true
      && item.blockIndex === answerLine.blockIndex && item.lineIndex === answerLine.lineIndex)) return false;
  const prefix = normaliseInlineText(items.map(item => item.text).join(" "));
  const statement = prefix.replace(/^\d{1,2}\s+(?=[A-Z]{2,}\b)/, "");
  return /^(?:FUNCTION|PROCEDURE)\s+[A-Za-z_]\w*\s*\([^)]*\)(?:\s+RETURNS)?$/.test(statement)
    || /^DECLARE\s+[A-Za-z_]\w*\s*:$/.test(statement)
    || /^(?:GETRECORD|PUTRECORD|READFILE|WRITEFILE|SEEK)\s+(?:"[^"]+"|[A-Za-z_]\w*)\s*,$/.test(statement)
    || /^(?:IF|WHILE|UNTIL)\s+\S+(?:\s+\S+)*\s*(?:<>|<=|>=|[=<>])\s*\S+(?:\s+(?:AND|OR))?$/.test(statement)
    || /^[+-]?\d+\s+(?:TO|STEP)$/.test(prefix)
    || (/^(?:INPUT|OUTPUT|OPENFILE|CLOSEFILE|READFILE|WRITEFILE|GETRECORD|PUTRECORD|SEEK|CALL|RETURN)$/.test(statement)
      && items.every(item => /(?:AllAndNone|Courier|Mono)/i.test(item.font || "")));
}

function structuredResponseBlockAnchor(items, captionItem) {
  const sameBlock = items
    .filter((item) => item.pageNumber === captionItem.pageNumber)
    .filter((item) => item.blockIndex === captionItem.blockIndex)
    .filter((item) => item !== captionItem)
    .filter((item) => item.regionType === "content")
    .filter((item) => /^[A-Z0-9]$/.test(String(item.text || "").trim()));
  if (sameBlock.length >= 3 && distinctColumnCount(sameBlock) >= 3) return nearestItem(sameBlock, captionItem);

  const captionTop = itemTopLeftBox(captionItem).top;
  const nearbyTableHeaders = items
    .filter((item) => item.pageNumber === captionItem.pageNumber)
    .filter((item) => item.regionType === "content")
    .filter((item) => /^[A-Z0-9]$/.test(String(item.text || "").trim()))
    .filter((item) => {
      const top = itemTopLeftBox(item).top;
      return top >= captionTop && top - captionTop <= 36;
    });
  if (nearbyTableHeaders.length < 4 || distinctColumnCount(nearbyTableHeaders) < 4) return null;
  return nearestItem(nearbyTableHeaders, captionItem);
}

function distinctColumnCount(items) {
  return new Set(items.map((item) => Math.round(Number(item.x) / 12))).size;
}

function nearestItem(items, anchor) {
  return [...items].sort((a, b) => Math.abs(Number(a.x) - Number(anchor.x)) - Math.abs(Number(b.x) - Number(anchor.x)))[0] || null;
}

function sourceLineGroups(items) {
  const groups = new Map();
  items.forEach((item) => {
    const key = [item.pageNumber ?? "", item.blockIndex ?? "", item.lineIndex ?? "", item.sourceSpanText ?? ""].join(":");
    const group = groups.get(key) || [];
    group.push(item);
    groups.set(key, group);
  });
  return [...groups.values()].map((group) => group.sort((a, b) => Number(a.x) - Number(b.x)));
}

function isResponseAreaCaption(text, items, pageWidth) {
  const value = String(text || "").trim();
  if (!value || value.length > 60 || value.split(/\s+/).length > 6) return false;
  if (/^\([a-h]\)$/i.test(value) || /^\([ivx]+\)$/i.test(value) || /^\[\d{1,2}\]$/.test(value)) return false;
  if (/[?!]$/.test(value) || /\b(?:explain|describe|state|give|identify|calculate|convert|complete|show why)\b/i.test(value)) return false;
  return items.every((item) => isResponseAreaLabelPosition(item, pageWidth, null));
}

function responseAreaLabelDiagnostic({ pageNumber, text, items, answerLine, regionType, reason }) {
  const boxes = items.map((item) => item.bboxTopLeft).filter(Array.isArray);
  const bbox = boxes.length ? [
    Math.min(...boxes.map((box) => Number(box[0]))),
    Math.min(...boxes.map((box) => Number(box[1]))),
    Math.max(...boxes.map((box) => Number(box[2]))),
    Math.max(...boxes.map((box) => Number(box[3])))
  ] : null;
  return {
    page: pageNumber || items[0]?.pageNumber || null,
    text,
    bbox,
    regionType,
    associatedResponseArea: {
      page: pageNumber || answerLine.pageNumber || null,
      blockIndex: answerLine.blockIndex ?? null,
      lineIndex: answerLine.lineIndex ?? null,
      spanIndex: answerLine.spanIndex ?? null,
      bbox: answerLine.bboxTopLeft || null
    },
    sameLineAnswerGeometry: reason.includes("same_response_row"),
    associatedAnswerLine: true,
    associationReason: reason,
    classification: regionType,
    includeInCanonicalText: false,
    preserveGeometry: true
  };
}

function isAnswerLineLabelCandidateText(text) {
  const value = String(text || "").trim();
  if (!value || value.length > 24 || value.split(/\s+/).length > 3) return false;
  if (/^\([a-h]\)$/i.test(value) || /^\([ivx]+\)$/i.test(value) || /^\[\d{1,2}\]$/.test(value)) return false;
  if (/^\d{1,2}\.$/.test(value) || /^\.{4,}$/.test(value)) return false;
  return /^[A-Za-z0-9][A-Za-z0-9+\-–—−/(),. ]*$/.test(value);
}

function isResponseAreaLabelPosition(item, pageWidth, pageHeight) {
  const x = Number(item.x);
  if (!Number.isFinite(x) || x <= pageWidth * 0.11 || x >= pageWidth * 0.46) return false;
  if (pageHeight === null || pageHeight === undefined || !Number.isFinite(Number(pageHeight))) return true;
  const box = itemTopLeftBox(item);
  return box.top >= pageHeight * 0.045 && box.bottom <= pageHeight * 0.92;
}

function isCanonicalTextRegion(regionType) {
  return regionType === "content";
}

function isMachineReadableBarcode(item, pageWidth, pageHeight) {
  const text = String(item.text || "");
  const bbox = Array.isArray(item.bboxTopLeft) ? item.bboxTopLeft : null;
  const y0 = bbox ? Number(bbox[1]) : pageHeight - item.y - item.height;
  const y1 = bbox ? Number(bbox[3]) : pageHeight - item.y;
  const inBarcodeBand = y0 <= pageHeight * 0.08 || y0 >= pageHeight * 0.90;
  const inSideBarcodeBand = item.x <= pageWidth * 0.1 && y0 <= pageHeight * 0.25;
  const narrow = item.width <= Math.max(18, pageWidth * 0.04);
  const compact = item.height <= 18;
  const machineFont = item.font === "AllAndNone2" || (item.size > 0 && item.size <= 5.5);
  const abnormal = suspiciousCharacterCount(text) > 0 || /[\u0000-\u001f\u007f-\u009f]/.test(text);
  return Boolean(machineFont && (inBarcodeBand || inSideBarcodeBand) && compact && (narrow || abnormal || y1 >= pageHeight * 0.94));
}

function sourceBlocks(items, pageNumber) {
  const seen = new Set();
  return items
    .filter((item) => item.blockIndex !== undefined && item.blockIndex !== null)
    .map((item) => ({
      page: pageNumber,
      blockIndex: item.blockIndex,
      lineIndex: item.lineIndex,
      spanIndex: item.spanIndex,
      text: item.text
    }))
    .filter((record) => {
      const key = `${record.page}:${record.blockIndex}:${record.lineIndex}:${record.spanIndex}:${record.text}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function contentRegions(items, pageHeight, pageType = "unknown") {
  if (!items.length) return [];
  if (pageType === "cover") return coverContentRegions(items, pageHeight);
  const questionItems = items.filter((item) => ["content", "answer_line", "answer_line_label", "response_area_label"].includes(item.regionType));
  const backMatterItems = items.filter((item) => item.regionType === "back_matter");
  const regions = [];
  if (questionItems.length) {
    const yMin = pageHeight - Math.max(...questionItems.map((item) => item.y + item.height));
    const yMax = pageHeight - Math.min(...questionItems.map((item) => item.y));
    regions.push({
      type: "question_content",
      yMin: Math.round(yMin),
      yMax: Math.round(yMax)
    });
  }
  if (backMatterItems.length) {
    const yMin = pageHeight - Math.max(...backMatterItems.map((item) => item.y + item.height));
    const yMax = pageHeight - Math.min(...backMatterItems.map((item) => item.y));
    regions.push({
      type: "back_matter",
      yMin: Math.round(yMin),
      yMax: Math.round(yMax)
    });
  }
  return regions.length ? regions : [{ type: "unknown", yMin: 0, yMax: Math.round(pageHeight) }];
}

function coverContentRegions(items, pageHeight) {
  const barcodeItems = items.filter((item) => item.regionType === "barcode");
  const metadataItems = items.filter((item) => {
    const text = String(item.text || "");
    return /Cambridge IGCSE|COMPUTER SCIENCE|Paper \d|May\/June|READ THESE INSTRUCTIONS|INFORMATION/i.test(text);
  });
  const instructionItems = items.filter((item) => {
    const text = String(item.text || "");
    return /INSTRUCTIONS|Answer all questions|Use a black or dark blue pen|You may use an HB pencil|Do not use/i.test(text);
  });
  const regions = [];
  addRegion(regions, "cover_metadata", metadataItems, pageHeight);
  addRegion(regions, "instructions", instructionItems, pageHeight);
  addRegion(regions, "barcode", barcodeItems, pageHeight);
  return regions.length ? regions : [{ type: "cover_metadata", yMin: 0, yMax: Math.round(pageHeight) }];
}

function addRegion(regions, type, items, pageHeight) {
  if (!items.length) return;
  const yMin = pageHeight - Math.max(...items.map((item) => item.y + item.height));
  const yMax = pageHeight - Math.min(...items.map((item) => item.y));
  regions.push({
    type,
    yMin: Math.round(yMin),
    yMax: Math.round(yMax)
  });
}

function normaliseInlineText(value) {
  return String(value || "").replace(/[\u0000-\u001f\u008f]+/g, " ").replace(/\s+/g, " ").trim();
}

function normalisePageText(value) {
  let text = normaliseInlineText(value);
  if (/\brotated through 360\b/i.test(text) && text.includes("Å")) {
    text = text.replace(/Å/g, "°");
  }
  return text
    .replace(/[\u007f-\u009f]+/g, " ")
    .replace(/^\*\s*\d{10,16}\s*\*$/gm, " ")
    .replace(/\*\s*(?:\d\s*){8,16}\*/g, " ")
    .replace(/\bPage\s+©\s+UCLES\s+\d{1,3}\s+of\s+\d{1,3}\b/gi, " ")
    .replace(/© UCLES \d{4}/g, " ")
    .replace(/\b\d{4}\/\d{2}\/[A-Z]\/[A-Z]\/\d{2}\b/g, " ")
    .replace(/\[?Turn over\b\]?/gi, " ")
    .replace(/\bDO NOT WRITE IN THIS MARGIN\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function displayPageText(value) {
  return normalisePageText(value)
    .replace(/\bThis document has \d+ pages\.\b/gi, " ")
    .replace(/^\s*\d{1,2}\s+(?:,\s*){1,4}/, " ")
    .replace(/\b\d{4}\/\d{2}\/[A-Z]\/[A-Z]\/\d{2}\b/g, " ")
    .replace(/\[?Turn over\b[^A-Za-z0-9]*(?=(?:\d+\s|$))/gi, " ")
    .replace(/\bPermission to reproduce[\s\S]*$/gi, " ")
    .replace(/\.{4,}/g, " ")
    .replace(/\bWorking space\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function suspiciousGlyphPattern() {
  return /[\u00c0-\u00d6\u00d8-\u024f]/g;
}

function suspiciousCharacterCount(text) {
  const value = String(text || "");
  return [...value.matchAll(suspiciousGlyphPattern())]
    .filter((match) => !isLegalTextGlyph(value, match[0], match.index))
    .length;
}

function isLegalTextGlyph(text, symbol, index) {
  if (symbol === "÷") return true;
  if (symbol === "ü" && isCharacterEncodingTableContext(text, index)) return true;
  if (symbol === "ü" && isTickBoxContext(text, index)) return true;
  if (["é", "è"].includes(symbol) && isNaturalLanguageWordContext(text, index)) return true;
  return isLegalNullPointerGlyph(text, symbol, index);
}

function isTickBoxContext(text, index) {
  const nearby = text.slice(Math.max(0, index - 40), Math.min(text.length, index + 41));
  return /Tick\s*\(\s*ü(?:\s*\)|\s+value\b)/i.test(nearby);
}

function isNaturalLanguageWordContext(text, index) {
  const before = text[index - 1] || "";
  const after = text[index + 1] || "";
  return /[A-Za-z]/.test(before) || /[A-Za-z]/.test(after);
}

function isCharacterEncodingTableContext(text, index) {
  const nearby = text.slice(Math.max(0, index - 600), Math.min(text.length, index + 601));
  const tableHeaders = /\bCharacter\b[\s\S]*\bDenary\b[\s\S]*\b(?:Binary|8[–-]?bit)\b[\s\S]*\bHexadecimal\b/i;
  const encodedValue = /(?:ü\s+252\b|\b252\s+1111\s*1100\b|ü\s+FC\b)/i;
  return tableHeaders.test(nearby) && encodedValue.test(nearby);
}

function isLegalNullPointerGlyph(text, symbol, index) {
  if (symbol !== "Ø" || !/\blink(?:ed)?[-\s]+list\b/i.test(text)) return false;
  const supportingSignals = [
    /\bfree[-\s]+list\b/i,
    /\bnull[-\s]+(?:pointer|link)\b/i,
    /\bpointer\b/i,
    /\bnode\b/i,
    /\b(?:abstract data type|ADT)\b/i
  ];
  if (!supportingSignals.some((pattern) => pattern.test(text))) return false;
  const nearby = text.slice(Math.max(0, index - 180), Math.min(text.length, index + 181));
  return /\b(?:link(?:ed)?[-\s]+list|free[-\s]+list|null[-\s]+(?:pointer|link)|pointer|node|ADT)\b/i.test(nearby);
}

function isBackMatterText(value) {
  const text = normaliseInlineText(value);
  if (!text) return false;
  if (/Permission to reproduce|publisher will be pleased to make amends/i.test(text)) return true;

  const signals = [
    /copyright acknowledgements/i,
    /Cambridge Assessment International Education/i,
    /Cambridge Local Examinations Syndicate/i,
    /third-party owned material/i,
    /live examination series/i,
    /publisher \(UCLES\)/i
  ];
  return signals.filter((pattern) => pattern.test(text)).length >= 2;
}

function isNearFooter(item, pageHeight) {
  const top = item.bboxTopLeft?.[1] ?? (pageHeight - Number(item.y) - Number(item.height || 0));
  return Number(top) >= pageHeight * 0.88;
}

module.exports = {
  extractPdfGeometry,
  publicPageSummary,
  normalisePageText,
  displayPageText,
  classifyPage,
  hasVisualSignals,
  shouldRequireOcr,
  readingOrderItems,
  readingOrderItemsWithDiagnostics,
  classifyRegion,
  footerItemsForPage,
  isPrintedPseudocodeSlotPrefix,
  isBackMatterText,
  suspiciousCharacterCount
};

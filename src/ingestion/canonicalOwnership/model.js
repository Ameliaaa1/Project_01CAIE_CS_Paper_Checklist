const crypto = require("node:crypto");

const CLASSIFICATIONS = Object.freeze([
  "QUESTION_SEMANTIC_TEXT", "STRUCTURAL_ANCHOR", "MARK_ALLOCATION", "RESPONSE_AREA",
  "ANSWER_LINE", "BARCODE", "HEADER", "FOOTER", "BACK_MATTER",
  "HORIZONTAL_MARGIN_ARTIFACT", "VERTICAL_MARGIN_TEXT", "TABLE_CELL",
  "CODE_BLOCK", "DECORATIVE", "UNRESOLVED"
]);
const OWNER_TYPES = Object.freeze([
  "PARENT_PREAMBLE", "CHILD_QUESTION", "NESTED_CHILD_QUESTION",
  "MARK_ALLOCATION", "RESPONSE_AREA", "NEXT_TOP_LEVEL_QUESTION",
  "EXCLUDED_PAGE_MATERIAL", "TABLE_STRUCTURE", "CODE_STRUCTURE", "UNRESOLVED"
]);
const COORDINATE_SYSTEM = Object.freeze({
  origin: "BOTTOM_LEFT",
  xDirection: "RIGHT",
  yDirection: "UP",
  readingOrder: "TOP_TO_BOTTOM"
});

function stableHash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function finiteBBox(bbox) {
  return Boolean(
    bbox
    && [bbox.x0, bbox.y0, bbox.x1, bbox.y1].every(Number.isFinite)
    && bbox.x1 >= bbox.x0
    && bbox.y1 >= bbox.y0
  );
}

function itemBBox(item) {
  if (finiteBBox(item?.bbox)) return { ...item.bbox };
  if (Number.isFinite(item?.x) && Number.isFinite(item?.y)) {
    const width = Number(item.width || 0);
    const height = Number(item.height || 0);
    return { x0: item.x, y0: item.y, x1: item.x + width, y1: item.y + height };
  }
  return null;
}

function buildSourceSpans(geometry, paperId) {
  const spans = (geometry.pages || []).flatMap((page) => (page.items || [])
    .filter((item) => String(item.text || "").trim())
    .map((item, index) => {
      const bbox = itemBBox(item);
      const normalizedText = String(item.text).replace(/\s+/g, " ").trim();
      const spanId = `SPAN-${stableHash([
        paperId, page.pageNumber, item.blockIndex, item.lineIndex,
        item.spanIndex, normalizedText, bbox
      ]).slice(0, 20)}`;
      const pageHeight = Number(page.height);
      const width = bbox ? bbox.x1 - bbox.x0 : null;
      const height = bbox ? bbox.y1 - bbox.y0 : null;
      const verticalMargin = item.regionType === "margin"
        || Boolean(
          finiteBBox(bbox)
          && Number.isFinite(pageHeight)
          && height > pageHeight * 0.45
          && width < 5
          && (bbox.x0 < Number(page.width) * 0.08 || bbox.x1 > Number(page.width) * 0.92)
        );
      const rawRegionType = item.regionType || "content";
      const regionClassification = {
        barcode: "BARCODE",
        header: "HEADER",
        footer: "FOOTER",
        back_matter: "BACK_MATTER",
        response_area_label: "RESPONSE_AREA",
        answer_line: "ANSWER_LINE",
        answer_line_label: "ANSWER_LINE",
        glyph_noise: "DECORATIVE",
        margin: "VERTICAL_MARGIN_TEXT"
      }[rawRegionType] || "QUESTION_SEMANTIC_TEXT";
      const semanticClassification = regionClassification === "QUESTION_SEMANTIC_TEXT"
        && /^\[\d{1,2}\]$/.test(normalizedText)
        ? "MARK_ALLOCATION"
        : regionClassification;
      return {
        spanId,
        paperId,
        page: page.pageNumber,
        pageWidth: Number(page.width),
        pageHeight,
        blockIndex: item.blockIndex ?? 0,
        lineIndex: item.lineIndex ?? 0,
        spanIndex: item.spanIndex ?? index,
        tokenIndex: item.tokenIndex ?? null,
        text: String(item.text),
        normalizedText,
        bbox,
        rawOrder: index,
        globalOrder: item.globalOrder ?? index,
        geometryStatus: finiteBBox(bbox) ? "AVAILABLE" : "MISSING",
        orientation: verticalMargin ? "VERTICAL" : "HORIZONTAL",
        sourceRegionType: rawRegionType,
        regionType: verticalMargin ? "VERTICAL_MARGIN_TEXT" : rawRegionType,
        classification: verticalMargin ? "VERTICAL_MARGIN_TEXT" : semanticClassification,
        visualLineId: null
      };
    }));
  classifyHorizontalEdgeArtifacts(spans);
  return spans;
}

function classifyHorizontalEdgeArtifacts(sourceSpans) {
  const pages = new Map();
  for (const span of sourceSpans) {
    const list = pages.get(span.page) || [];
    list.push(span);
    pages.set(span.page, list);
  }
  for (const spans of pages.values()) {
    const pageWidth = spans.find((span) => Number.isFinite(span.pageWidth))?.pageWidth;
    if (!Number.isFinite(pageWidth)) continue;
    const heights = spans.filter((span) => finiteBBox(span.bbox) && span.orientation === "HORIZONTAL")
      .map((span) => span.bbox.y1 - span.bbox.y0);
    const typicalHeight = median(heights);
    const candidates = spans.filter((span) => {
      if (!finiteBBox(span.bbox) || span.orientation !== "HORIZONTAL") return false;
      const nearEdge = span.bbox.x0 < pageWidth * 0.05 || span.bbox.x1 > pageWidth * 0.95;
      return nearEdge && span.normalizedText.length <= 2 && span.bbox.x1 - span.bbox.x0 <= typicalHeight * 1.25;
    });
    const clusters = [];
    for (const span of candidates.sort((a, b) => a.bbox.x0 - b.bbox.x0)) {
      const cluster = clusters.find((entry) => Math.abs(entry.x - span.bbox.x0) <= typicalHeight * 0.5);
      if (cluster) {
        cluster.spans.push(span);
        cluster.x = median(cluster.spans.map((item) => item.bbox.x0));
      } else {
        clusters.push({ x: span.bbox.x0, spans: [span] });
      }
    }
    for (const cluster of clusters) {
      if (cluster.spans.length < 5) continue;
      const ordered = [...cluster.spans].sort((a, b) => b.bbox.y0 - a.bbox.y0);
      const gaps = ordered.slice(1).map((span, index) => ordered[index].bbox.y0 - span.bbox.y0);
      const typicalGap = median(gaps);
      const regular = typicalGap > 0 && gaps.filter((gap) => Math.abs(gap - typicalGap) <= typicalGap * 0.35).length >= gaps.length * 0.7;
      if (!regular) continue;
      for (const span of cluster.spans) {
        span.regionType = "HORIZONTAL_MARGIN_ARTIFACT";
        span.classification = "HORIZONTAL_MARGIN_ARTIFACT";
      }
    }
  }
}

function aggregateLineBBox(spans) {
  const valid = spans.filter((span) => finiteBBox(span.bbox));
  if (!valid.length) return null;
  return {
    x0: Math.min(...valid.map((span) => span.bbox.x0)),
    y0: Math.min(...valid.map((span) => span.bbox.y0)),
    x1: Math.max(...valid.map((span) => span.bbox.x1)),
    y1: Math.max(...valid.map((span) => span.bbox.y1))
  };
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 10;
}

function buildVisualLines(sourceSpans, paperId) {
  const horizontal = sourceSpans.filter((span) => span.orientation === "HORIZONTAL"
    && !["BARCODE", "HORIZONTAL_MARGIN_ARTIFACT", "DECORATIVE"].includes(span.classification)
    && finiteBBox(span.bbox));
  const typicalHeight = median(horizontal.map((span) => span.bbox.y1 - span.bbox.y0));
  const pages = new Map();
  for (const span of horizontal) {
    const list = pages.get(span.page) || [];
    list.push(span);
    pages.set(span.page, list);
  }
  const lines = [];
  for (const [page, spans] of [...pages.entries()].sort(([a], [b]) => a - b)) {
    const ordered = [...spans].sort((a, b) => {
      const ay = (a.bbox.y0 + a.bbox.y1) / 2;
      const by = (b.bbox.y0 + b.bbox.y1) / 2;
      return by - ay || a.bbox.x0 - b.bbox.x0 || a.globalOrder - b.globalOrder || a.spanId.localeCompare(b.spanId);
    });
    const pageLines = [];
    for (const span of ordered) {
      const center = (span.bbox.y0 + span.bbox.y1) / 2;
      const compatible = pageLines.find((line) => {
        if (Math.abs(line.center - center) > typicalHeight * 0.35) return false;
        const regions = new Set([...line.spans.map(canonicalRegionType), canonicalRegionType(span)]);
        return compatibleRegions(regions);
      });
      if (compatible) {
        compatible.spans.push(span);
        compatible.center = median(compatible.spans.map((item) => (item.bbox.y0 + item.bbox.y1) / 2));
      } else {
        pageLines.push({ center, spans: [span] });
      }
    }
    for (const group of pageLines) {
      group.spans.sort((a, b) => a.bbox.x0 - b.bbox.x0 || a.bbox.x1 - b.bbox.x1 || a.globalOrder - b.globalOrder || a.spanId.localeCompare(b.spanId));
      const splitGroups = splitOnHorizontalEdgeGap(group.spans, typicalHeight);
      for (const splitSpans of splitGroups) {
        const bbox = aggregateLineBBox(splitSpans);
        const spanIds = splitSpans.map((span) => span.spanId);
        const visualLineId = `LINE-${stableHash([paperId, page, spanIds]).slice(0, 20)}`;
        for (const span of splitSpans) span.visualLineId = visualLineId;
        const regionType = deriveVisualLineRegionType(splitSpans);
        lines.push({
          visualLineId,
          paperId,
          page,
          visualOrder: 0,
          spanIds,
          text: splitSpans.map((span) => span.text).join(" "),
          bbox,
          orientation: "HORIZONTAL",
          regionType,
          spans: splitSpans
        });
      }
    }
  }
  lines.sort((a, b) => a.page - b.page || b.bbox.y1 - a.bbox.y1 || a.bbox.x0 - b.bbox.x0 || Math.min(...a.spans.map((s) => s.globalOrder)) - Math.min(...b.spans.map((s) => s.globalOrder)) || a.visualLineId.localeCompare(b.visualLineId));
  lines.forEach((line, index) => { line.visualOrder = index; });
  return lines;
}

function canonicalRegionType(span) {
  return {
    content: "QUESTION_BODY",
    barcode: "BARCODE",
    header: "HEADER",
    footer: "FOOTER",
    back_matter: "BACK_MATTER",
    response_area_label: "RESPONSE_AREA",
    answer_line: "ANSWER_LINE",
    answer_line_label: "ANSWER_LINE",
    VERTICAL_MARGIN_TEXT: "VERTICAL_MARGIN_TEXT",
    HORIZONTAL_MARGIN_ARTIFACT: "HORIZONTAL_MARGIN_ARTIFACT"
  }[span.regionType] || (span.classification === "QUESTION_SEMANTIC_TEXT" ? "QUESTION_BODY" : span.regionType);
}

function compatibleRegions(regions) {
  if (regions.size <= 1) return true;
  return [...regions].every((region) => ["QUESTION_BODY", "MARK_ALLOCATION"].includes(region));
}

function deriveVisualLineRegionType(spans) {
  const regions = [...new Set(spans.map(canonicalRegionType))];
  if (regions.length === 1) return regions[0];
  return compatibleRegions(new Set(regions)) ? "QUESTION_BODY" : "MIXED_REGION";
}

function splitOnHorizontalEdgeGap(spans, typicalHeight) {
  if (spans.length < 2) return [spans];
  const pageWidth = spans[0].pageWidth;
  const groups = [[spans[0]]];
  for (const span of spans.slice(1)) {
    const current = groups.at(-1);
    const previous = current.at(-1);
    const gap = span.bbox.x0 - previous.bbox.x1;
    const priorAtEdge = previous.bbox.x0 < pageWidth * 0.08 || previous.bbox.x1 > pageWidth * 0.92;
    const nextAtEdge = span.bbox.x0 < pageWidth * 0.08 || span.bbox.x1 > pageWidth * 0.92;
    const incompatible = !compatibleRegions(new Set([canonicalRegionType(previous), canonicalRegionType(span)]));
    if ((priorAtEdge || nextAtEdge) && gap > typicalHeight * 4 && incompatible) groups.push([span]);
    else current.push(span);
  }
  return groups;
}

function classifyAnchorCandidate(span, line, state) {
  const token = span.normalizedText;
  const lineText = line.text || "";
  const roman = /^\(([ivxlcdm]+)\)$/i.test(token);
  const alpha = /^\([a-z]\)$/i.test(token);
  const orderedLineSpans = line.spans || [];
  const spanPosition = orderedLineSpans.findIndex((item) => item.spanId === span.spanId);
  const precedingText = spanPosition >= 0
    ? orderedLineSpans.slice(0, spanPosition).map((item) => item.text).join(" ").trim()
    : "";
  const followingText = spanPosition >= 0
    ? orderedLineSpans.slice(spanPosition + 1).map((item) => item.text).join(" ").trim()
    : "";
  const structuralPosition = !precedingText
    || /^\d+$/.test(precedingText)
    || /^\([a-z]\)$/i.test(precedingText);
  const inline = !structuralPosition;
  const candidateTypes = [...(alpha ? ["ALPHA_CHILD"] : []), ...(roman ? ["ROMAN_CHILD"] : [])];
  const id = `ANCHOR-${stableHash([span.paperId, span.page, line.visualLineId, span.spanId, token, candidateTypes]).slice(0, 20)}`;
  const nested = Boolean(state.currentAlphaChild)
    && structuralPosition
    && (span.bbox?.x0 ?? 0) > (state.currentAlphaChild.context?.x0 ?? -1);
  const previousAlphaLabel = state.currentAlphaChild?.normalizedLabel || null;
  const currentLabel = token.replace(/[()]/g, "").toLowerCase();
  const diagramOrTableInterior = structuralPosition
    && (span.bbox?.x0 ?? 0) > (span.pageWidth || 600) * 0.25;
  const alphaSibling = alpha && previousAlphaLabel
    && currentLabel.length === 1
    && previousAlphaLabel.length === 1
    && currentLabel.charCodeAt(0) === previousAlphaLabel.charCodeAt(0) + 1
    && Math.abs((span.bbox?.x0 ?? 0) - (state.currentAlphaChild.context?.x0 ?? 0)) <= 8;
  let finalClassification = "UNRESOLVED";
  let reason = "Insufficient hierarchy and geometry evidence.";
  let parentAnchorId = null;
  if (/^\([A-Z]+\)$/.test(token)) {
    finalClassification = "NON_STRUCTURAL_TOKEN";
    reason = "Uppercase parenthesized token is table/code content, not a lowercase question anchor.";
  } else if (inline) {
    finalClassification = "NON_STRUCTURAL_TOKEN";
    reason = "Parenthesized token occurs after semantic text on the same visual line.";
  } else if (diagramOrTableInterior) {
    finalClassification = "NON_STRUCTURAL_TOKEN";
    reason = "Parenthesized token is positioned inside a diagram or table rather than at a question hierarchy indent.";
  } else if (candidateTypes.includes("ALPHA_CHILD") && alphaSibling) {
    finalClassification = "ALPHA_CHILD";
    parentAnchorId = state.currentTopLevelQuestion?.anchorId || null;
    reason = "Sequential alphabetic label at sibling indentation supports alpha child.";
  } else if (candidateTypes.includes("ROMAN_CHILD") && state.currentAlphaChild && nested) {
    finalClassification = "ROMAN_CHILD";
    parentAnchorId = state.currentAlphaChild.anchorId;
    reason = "Active alpha parent and deeper indentation support Roman child.";
  } else if (
    candidateTypes.includes("ALPHA_CHILD")
    && state.currentAlphaChild
    && nested
    && previousAlphaLabel
    && currentLabel.charCodeAt(0) <= previousAlphaLabel.charCodeAt(0)
  ) {
    finalClassification = "NON_STRUCTURAL_TOKEN";
    reason = "Backward parenthesized alpha reference occurs inside the active child content.";
  } else if (candidateTypes.includes("ALPHA_CHILD") && structuralPosition && (!state.currentAlphaChild || !nested)) {
    finalClassification = "ALPHA_CHILD";
    parentAnchorId = state.currentTopLevelQuestion?.anchorId || null;
    reason = "Alpha sibling-level position supports alphabetic child.";
  } else if (!candidateTypes.length) {
    finalClassification = "NON_STRUCTURAL_TOKEN";
    reason = "Not an anchor candidate.";
  }
  return {
    anchorCandidateId: id,
    anchorId: id,
    paperId: span.paperId,
    page: span.page,
    visualLineId: line.visualLineId,
    spanIds: [span.spanId],
    matchedText: token,
    normalizedLabel: token.replace(/[()]/g, "").toLowerCase(),
    candidateTypes,
    lexicallyAmbiguous: candidateTypes.length > 1,
    context: {
      lineText,
      precedingText,
      followingText,
      isLineStart: !inline,
      x0: span.bbox?.x0 ?? null,
      indent: span.bbox?.x0 ?? null
    },
    finalClassification,
    classificationConfidence: finalClassification === "UNRESOLVED" ? 0 : 0.99,
    classificationReason: reason,
    resolutionReason: reason,
    hasParent: finalClassification === "ROMAN_CHILD"
      ? Boolean(state.currentAlphaChild)
      : Boolean(state.currentTopLevelQuestion),
    parentAnchorId,
    wouldCreateChild: ["ALPHA_CHILD", "ROMAN_CHILD"].includes(finalClassification)
  };
}

function classifyAnchorSequence(lines) {
  const state = {
    currentTopLevelQuestion: null,
    currentAlphaChild: null,
    currentRomanChild: null,
    previousStructuralAnchor: null,
    topLevelMarginX: null
  };
  const candidates = [];
  for (const line of lines) {
    const firstSpan = (line.spans || []).find((span) => span.classification === "QUESTION_SEMANTIC_TEXT");
    const numericLabel = Number(firstSpan?.normalizedText);
    const expectedTopLevelLabel = state.currentTopLevelQuestion
      ? Number(state.currentTopLevelQuestion.normalizedLabel) + 1
      : 1;
    if (
      firstSpan
      && line.regionType === "QUESTION_BODY"
      && /^[1-9]\d?$/.test(firstSpan.normalizedText)
      && numericLabel === expectedTopLevelLabel
      && line.text.trimStart().startsWith(firstSpan.normalizedText)
      && (
        state.topLevelMarginX === null
          ? (firstSpan.bbox?.x0 ?? Infinity) <= (firstSpan.pageWidth || 600) * 0.12
          : Math.abs((firstSpan.bbox?.x0 ?? Infinity) - state.topLevelMarginX) <= 8
      )
      && line.text.trim().split(/\s+/).length >= 4
    ) {
      const anchorId = `ANCHOR-${stableHash([
        firstSpan.paperId, firstSpan.page, line.visualLineId, firstSpan.spanId,
        firstSpan.normalizedText, "TOP_LEVEL_QUESTION"
      ]).slice(0, 20)}`;
      const topLevel = {
        anchorCandidateId: anchorId,
        anchorId,
        paperId: firstSpan.paperId,
        page: firstSpan.page,
        visualLineId: line.visualLineId,
        spanIds: [firstSpan.spanId],
        matchedText: firstSpan.normalizedText,
        normalizedLabel: firstSpan.normalizedText,
        candidateTypes: ["TOP_LEVEL_QUESTION"],
        lexicallyAmbiguous: false,
        context: {
          lineText: line.text,
          precedingText: "",
          followingText: line.text.slice(line.text.indexOf(firstSpan.normalizedText) + firstSpan.normalizedText.length).trim(),
          isLineStart: true,
          x0: firstSpan.bbox?.x0 ?? null,
          indent: firstSpan.bbox?.x0 ?? null
        },
        finalClassification: "TOP_LEVEL_QUESTION",
        classificationConfidence: 0.99,
        classificationReason: "Numeric token begins a question-body line at the question margin.",
        resolutionReason: "Numeric token begins a question-body line at the question margin.",
        hasParent: false,
        parentAnchorId: null,
        wouldCreateChild: false
      };
      candidates.push(topLevel);
      state.currentTopLevelQuestion = topLevel;
      if (state.topLevelMarginX === null) state.topLevelMarginX = firstSpan.bbox?.x0 ?? null;
      state.currentAlphaChild = null;
      state.currentRomanChild = null;
      state.previousStructuralAnchor = topLevel;
    }
    for (const span of line.spans || []) {
      if (span.orientation === "VERTICAL" || !/^\([a-z]+\)$/i.test(span.normalizedText)) continue;
      const candidate = classifyAnchorCandidate(span, line, state);
      candidates.push(candidate);
      if (candidate.finalClassification === "ALPHA_CHILD") {
        state.currentAlphaChild = candidate;
        state.currentRomanChild = null;
        state.previousStructuralAnchor = candidate;
      } else if (candidate.finalClassification === "ROMAN_CHILD") {
        state.currentRomanChild = candidate;
        state.previousStructuralAnchor = candidate;
      }
    }
  }
  return candidates;
}

function buildOwnershipModel(geometry, paperId) {
  const sourceSpans = buildSourceSpans(geometry, paperId);
  const visualLines = buildVisualLines(sourceSpans, paperId);
  const anchorCandidates = classifyAnchorSequence(visualLines);
  const structuralAnchors = anchorCandidates.filter((anchor) => ["ALPHA_CHILD", "ROMAN_CHILD", "TOP_LEVEL_QUESTION"].includes(anchor.finalClassification));
  const anchorBySpanId = new Map(anchorCandidates.flatMap((anchor) => anchor.spanIds.map((spanId) => [spanId, anchor])));
  const assignmentsBySpanId = new Map();
  const ownershipState = { topLevel: null, alpha: null, roman: null };
  const excludedClasses = new Set([
    "BARCODE", "HEADER", "FOOTER", "BACK_MATTER",
    "HORIZONTAL_MARGIN_ARTIFACT", "VERTICAL_MARGIN_TEXT", "DECORATIVE"
  ]);
  const assign = (span, ownerType, ownerId, ownerPath, assignmentReason) => {
    assignmentsBySpanId.set(span.spanId, {
      assignmentId: `OWN-${stableHash([span.spanId, ownerType, ownerId]).slice(0, 20)}`,
      spanId: span.spanId,
      ownerType,
      ownerId,
      childId: ["CHILD_QUESTION", "NESTED_CHILD_QUESTION"].includes(ownerType) ? ownerId : null,
      ownerPath,
      assignmentReason,
      confidence: 1
    });
  };
  for (const line of visualLines) {
    for (const span of line.spans) {
      const anchor = anchorBySpanId.get(span.spanId);
      if (anchor?.finalClassification === "TOP_LEVEL_QUESTION") {
        ownershipState.topLevel = anchor;
        ownershipState.alpha = null;
        ownershipState.roman = null;
      } else if (anchor?.finalClassification === "ALPHA_CHILD") {
        ownershipState.alpha = anchor;
        ownershipState.roman = null;
      } else if (anchor?.finalClassification === "ROMAN_CHILD") {
        ownershipState.roman = anchor;
      }
      const activeAnchor = ownershipState.roman || ownershipState.alpha || ownershipState.topLevel;
      const activePath = [ownershipState.topLevel, ownershipState.alpha, ownershipState.roman]
        .filter(Boolean)
        .map((item) => item.anchorId);
      if (excludedClasses.has(span.classification)) {
        assign(span, "EXCLUDED_PAGE_MATERIAL", `${paperId}:${span.classification}`, [], "Non-question page material is explicitly excluded from semantic ownership.");
      } else if (span.classification === "MARK_ALLOCATION") {
        assign(span, "MARK_ALLOCATION", activeAnchor?.anchorId || `${paperId}:UNSCOPED_MARK`, activePath, "Bracketed numeric mark follows the active question hierarchy.");
      } else if (["RESPONSE_AREA", "ANSWER_LINE"].includes(span.classification)) {
        assign(span, "RESPONSE_AREA", activeAnchor?.anchorId || `${paperId}:UNSCOPED_RESPONSE`, activePath, "Response material follows the active question hierarchy.");
      } else if (ownershipState.roman) {
        assign(span, "NESTED_CHILD_QUESTION", ownershipState.roman.anchorId, activePath, "Span falls within the active Roman child boundary.");
      } else if (ownershipState.alpha) {
        assign(span, "CHILD_QUESTION", ownershipState.alpha.anchorId, activePath, "Span falls within the active alpha child boundary.");
      } else if (ownershipState.topLevel) {
        assign(span, "PARENT_PREAMBLE", ownershipState.topLevel.anchorId, activePath, "Span falls within the active top-level question boundary.");
      } else {
        assign(span, "EXCLUDED_PAGE_MATERIAL", `${paperId}:PRE_QUESTION_MATERIAL`, [], "Span precedes the first top-level question anchor.");
      }
    }
  }
  for (const span of sourceSpans) {
    if (assignmentsBySpanId.has(span.spanId)) continue;
    const excluded = span.orientation === "VERTICAL" || excludedClasses.has(span.classification);
    assign(
      span,
      "EXCLUDED_PAGE_MATERIAL",
      `${paperId}:${excluded ? span.classification : "UNASSIGNED_NON_SEMANTIC"}`,
      [],
      excluded
        ? "Non-question page material is explicitly excluded from semantic ownership."
        : "Span is not admitted to a semantic visual line."
    );
  }
  const ownershipAssignments = sourceSpans.map((span) => assignmentsBySpanId.get(span.spanId));
  return {
    sourceSpans,
    visualLines,
    anchorCandidates,
    structuralAnchors,
    anchors: structuralAnchors,
    ownershipAssignments,
    coordinateSystem: COORDINATE_SYSTEM,
    registries: { classifications: CLASSIFICATIONS, ownerTypes: OWNER_TYPES },
    classificationSummary: {
      candidateCount: anchorCandidates.length,
      structuralAnchorCount: structuralAnchors.length,
      nonStructuralTokenCount: anchorCandidates.filter((anchor) => anchor.finalClassification === "NON_STRUCTURAL_TOKEN").length,
      unresolvedCount: anchorCandidates.filter((anchor) => anchor.finalClassification === "UNRESOLVED").length
    }
  };
}

module.exports = {
  CLASSIFICATIONS,
  OWNER_TYPES,
  COORDINATE_SYSTEM,
  finiteBBox,
  aggregateLineBBox,
  classifyHorizontalEdgeArtifacts,
  buildSourceSpans,
  buildVisualLines,
  classifyAnchorCandidate,
  classifyAnchorSequence,
  buildOwnershipModel
};

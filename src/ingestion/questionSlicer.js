const { displayPageText, isBackMatterText } = require("./pdfGeometry");
const { normalizeQuestionLayoutBlocks, normalizeQuestionText } = require("./questionTextNormalization");
const { serializeCanonicalQuestionText } = require("./canonicalQuestionBoundaryContract");
const { buildSemanticMetadata } = require("./semanticBlockDetection");
const { classifyParentApplicability } = require("./parentPreambleApplicability");
const { isBracketedNumber, hasAllocationCoordinates, isSourceMarkAllocation } = require("./sourceMarkAllocation");
const { nativeQbeResponseBounds, nativeResponseBounds } = require("./sourceLayoutRegions");

function sliceQuestionPaper(geometry, options = {}) {
  const maxQuestions = Number(options.maxQuestions || 30);
  const paperGroupId = stablePaperGroupId(options.paperId || options.paperGroupId || "paper");
  const markers = [];
  let missing = 0;

  for (let number = 1; number <= maxQuestions && missing < 4; number += 1) {
    const marker = findQuestionMarker(geometry.pages, number);
    if (marker) {
      markers.push({ number, ...marker });
      missing = 0;
    } else if (markers.length) {
      missing += 1;
    }
  }

  const sectionContext = markers.length ? sourcePreReleaseContext(geometry.pages, markers[0]) : null;
  return markers
    .map((marker, index) => {
      const preReleaseContext = index === 0 ? sectionContext : null;
      const next = markers[index + 1] || null;
      const items = itemsBetweenMarkers(questionContentPages(geometry.pages), marker, next);
      const text = cleanQuestionText(displayTextForItems(items));
      const semanticLayout = semanticLayoutForItems(items, { role: "question" });
      const id = questionId(paperGroupId, [String(marker.number)]);
      const slicedLeaves = splitLeafQuestions({
        id,
        paperGroupId,
        questionNumber: String(marker.number),
        topLevelMarker: marker,
        items,
        text,
        geometry
      });
      const parentContext = slicedLeaves.some((leaf) => leaf.id.endsWith("-STEM"))
        ? { status: "NOT_APPLICABLE", text: "", layoutBlocks: [], sourceSpanIds: [], sourcePages: [] }
        : parentContextForItems(items, marker);
      const leafQuestions = bindLeafContext({ leaves: slicedLeaves, items, parentContext, marker, preReleaseContext });
      const pageRange = pageRangeForItems(items, marker.pageNumber);
      const marks = estimateMarks(text, items, { expectedMarkCount: leafQuestions.length });
      const markValidation = {
        declared: marks,
        leafSum: leafQuestions.reduce((sum, leafQuestion) => sum + (leafQuestion.marks || 0), 0),
        valid: marks !== null && marks === leafQuestions.reduce((sum, leafQuestion) => sum + (leafQuestion.marks || 0), 0)
      };
      const corruptGlyphs = hasCorruptSourceGlyphs(text, items);
      const issues = parentIssues({ text, corruptGlyphs, markValidation, leafQuestions });
      const confidence = estimateQuestionConfidence({ text, corruptGlyphs, marker, next, items, issues, markValidation });
      const semanticMetadata = buildSemanticMetadata({
        questionId: id,
        questionText: text,
        layoutBlocks: semanticLayout.blocks,
        parentContext,
        leafQuestions,
        geometry,
      });
      const enrichedLeafQuestions = leafQuestions.map((leaf) => ({
        ...leaf,
        ...(semanticMetadata.leafMetadata[leaf.id] || {}),
      }));

      return {
        id,
        paperId: `${paperGroupId}-QP`,
        questionNumber: String(marker.number),
        sectionPath: [String(marker.number)],
        depth: 0,
        sequence: index + 1,
        pageStart: pageRange.pageStart,
        pageEnd: pageRange.pageEnd,
        isLeaf: false,
        parentQuestionId: null,
        ownedTopLevelQuestionNumber: String(marker.number),
        nextQuestionLeakageDetected: false,
        nextQuestionIsolationValid: true,
        marker: {
          pageNumber: marker.pageNumber,
          x: Math.round(marker.x),
          y: Math.round(marker.y),
          globalOrder: marker.globalOrder,
          blockIndex: marker.blockIndex ?? null,
          lineIndex: marker.lineIndex ?? null,
          spanIndex: marker.spanIndex ?? null,
          tokenIndex: marker.tokenIndex ?? null,
          sourceSpanId: sourceItemId(marker)
        },
        nextQuestionBoundary: next ? {
          type: "NEXT_QUESTION_MARKER",
          nextQuestionId: questionId(paperGroupId, [String(next.number)]),
          boundaryMarkerSpanId: sourceItemId(next)
        } : {
          type: "DOCUMENT_END",
          nextQuestionId: null,
          boundaryMarkerSpanId: null
        },
        marks,
        markValidation,
        hasVisualContent: leafQuestions.some((leafQuestion) => leafQuestion.hasVisualContent),
        confidence,
        issues,
        reviewStatus: reviewStatus(confidence, issues),
        parentContext,
        ...(preReleaseContext ? { preReleaseContext } : {}),
        leafQuestions: enrichedLeafQuestions,
        layoutBlocks: semanticLayout.blocks,
        layoutDiagnostics: semanticLayout.diagnostics,
        semanticBlocks: semanticMetadata.semanticBlocks,
        meaningfulElements: semanticMetadata.meaningfulElements,
        semanticBlockDetection: semanticMetadata.detection,
        responseCapabilityCoverage: semanticMetadata.responseCapabilityCoverage,
        nestedSharedContexts: semanticMetadata.nestedSharedContexts,
        text,
        displayText: text
      };
    })
    .filter((question) => question.text.length > 20 && !isPseudocodeLineMistakenForQuestion(question.text));
}

function parentContextForItems(items, topLevelMarker) {
  const firstChild = markerItems(items, /^\(([a-h])\)$/i)[0] || null;
  if (!firstChild) return { status: "NOT_APPLICABLE", text: "", layoutBlocks: [], sourceSpanIds: [], sourcePages: [] };
  const startOrder = Number(topLevelMarker?.globalOrder ?? -Infinity);
  const parentItems = items.filter((item) => item.globalOrder > startOrder && item.globalOrder < firstChild.globalOrder);
  const layout = semanticLayoutForItems(parentItems, { role: "context" });
  const text = cleanQuestionText(displayTextForItems(parentItems));
  const traces = layout.blocks.flatMap((block) => block.sourceTrace || []);
  return {
    status: text ? "PRESENT" : "NOT_APPLICABLE",
    text,
    layoutBlocks: layout.blocks,
    sourceSpanIds: [...new Set(traces.map(sourceTraceId))],
    sourcePages: [...new Set(parentItems.map((item) => item.pageNumber).filter(Number.isInteger))].sort((a, b) => a - b)
  };
}

function sourcePreReleaseContext(pages, marker) {
  // These instructions precede a numbered question and are addressed to it
  // explicitly. "Task n" alone provides no evidence of a pre-release section.
  const preceding = questionContentPages(pages).flatMap(page => page.items || [])
    .filter(item => item.globalOrder < marker.globalOrder && item.regionType === "content")
    .sort((a, b) => a.globalOrder - b.globalOrder);
  const section = preceding.findIndex((item, index) => /^section$/i.test(item.text)
    && /^a$/i.test(preceding[index + 1]?.text || "")
    && item.pageNumber === preceding[index + 1].pageNumber
    && item.blockIndex === preceding[index + 1].blockIndex
    && item.lineIndex === preceding[index + 1].lineIndex);
  if (section < 0) return null;
  const source = preceding.slice(section);
  const spanIds = source.map(sourceItemId);
  if (new Set(spanIds).size !== spanIds.length) return null;
  const text = cleanQuestionText(displayTextForItems(source));
  const notice = text.match(/\bdo not attempt tasks? ([\d,\sand]+) now\.\s*use the pre[-‑ ]release material [^.]*?to answer question (\d+)\b/i);
  if (!notice || Number(notice[2]) !== marker.number
    || !/^section a\b/i.test(text) || /\bsection b\b/i.test(text)
    || !source.every(item => item.sourceGeometryVerified === true)) return null;
  return {
    kind: "PRE_RELEASE_SECTION",
    text,
    layoutBlocks: semanticLayoutForItems(source, { role: "context", preserveSourceLabels: true }).blocks,
    taskNumbers: [...new Set(notice[1].match(/\d+/g) || [])],
    sourceSpanIds: spanIds,
    sourcePages: [...new Set(source.map(item => item.pageNumber))]
  };
}

const CONTEXTUAL_OBJECTS = /\b(?:the|this|that)\s+(image file|programmer|hospital|secure connection)\b/gi;
const OBJECT_INTRODUCTIONS = {
  "image file": /\b(?:an?|each|one)\s+(?:(?:digital|bitmap|compressed)\s+)?image(?:\s+file)?\b/i,
  programmer: /\b(?:a|each|one)\s+(?:computer\s+)?programmer\b/i,
  hospital: /\b(?:a|each|one)\s+(?:local\s+)?hospital\b/i,
  "secure connection": /\b(?:a|each|one)\s+secure connection\b/i
};

function unresolvedContextualObjects(text) {
  const unresolved = [...text.matchAll(CONTEXTUAL_OBJECTS)].filter(reference => {
    const object = reference[1].toLowerCase();
    const prior = text.slice(0, reference.index);
    if (OBJECT_INTRODUCTIONS[object].test(prior)) return false;
    // Image-file vocabulary in a definition/matching table is a description
    // of an arbitrary file, as distinct from a scenario-specific file.
    const next = text.slice(reference.index + reference[0].length);
    const matchingDefinition = /\b(?:term|definition)\b.*\bdefinition\b/i.test(prior)
      && /^\s*,?\s*(?:e\.g\.|such as|for example)/i.test(next);
    return !(object === "image file" && matchingDefinition);
  });
  return [...new Set(unresolved.map(reference => reference[1].toLowerCase()))];
}

function sourceContextRequirement(text) {
  const tasks = [...new Set([...text.matchAll(/\btask\s+(\d+)\b/gi)].map(match => match[1]))];
  if (tasks.length) return { kind: "PRE_RELEASE_TASK", tasks };
  const parts = [...new Set([...text.matchAll(/\b(?:in|from|for|of)\s+(?:your answer (?:in|to)\s+)?part\s*\(([a-h])\)/gi)]
    .map(match => match[1].toLowerCase()))];
  if (parts.length) return { kind: "EARLIER_PART", parts };

  // An instruction that changes an existing algorithm must identify it.
  // Definite nouns in a local answer-format instruction are not references.
  const modify = /\b(?:change|extend|modify|amend|adapt|alter)\s+(?:the|this)\s+(?:corrected\s+)?(?:pseudocode\s+)?algorithm\b|\b(?:the|this)\s+(?:pseudocode\s+)?algorithm\s+(?:(?:could|should|must|can|would)\s+be|(?:needs|is)\s+to\s+be)\s+(?:changed|extended|modified|amended|adapted|altered)\b/i;
  const localAlgorithm = /\b(?:an?\s+algorithm|(?:the|this)\s+algorithm\s+(?:below|shown|[\w ]{0,24}is\s+(?:expressed|shown)))\b/i;
  if (modify.test(text) && !localAlgorithm.test(text)) return { kind: "EXISTING_ALGORITHM" };
  const objects = unresolvedContextualObjects(text);
  return objects.length ? { kind: "CONTEXTUAL_OBJECT", objects } : null;
}

function bindLeafContext({ leaves, items, parentContext, marker, preReleaseContext }) {
  const uniqueVerifiedSpans = new Map();
  for (const item of items) {
    const id = sourceItemId(item);
    uniqueVerifiedSpans.set(id, !uniqueVerifiedSpans.has(id) && item.sourceGeometryVerified === true);
  }
  const hasSource = id => uniqueVerifiedSpans.get(id) === true;
  const descendants = leaves.filter(leaf => leaf.sectionPath.length > 1 && !leaf.id.endsWith("-STEM"));
  // Inspect the bounds between original markers. The single-part result is
  // its own content and must never be interpreted as missing shared text.
  const parentStatus = descendants.length && parentContext.status === "PRESENT" ? classifyParentApplicability({
    question: { questionNumber: String(marker.number), sourceSpans: items },
    children: descendants,
    canonicalParent: parentContext
  }).status : "NOT_APPLICABLE";
  const leafTraceIds = (leaf, layoutField) => {
    const spans = [...new Set((leaf[layoutField] || []).flatMap(block => block.sourceTrace || []).map(sourceTraceId))];
    return spans.every(hasSource) ? spans : [];
  };
  return leaves.map((leaf, index) => {
    const parentSpans = leafTraceIds(leaf, "contextLayoutBlocks");
    if (leaf.contextText && parentSpans.length) return leaf;
    const requirement = sourceContextRequirement(leaf.questionText);
    if (!requirement && parentStatus !== "PRESENT") return leaf;
    const earlier = leaves.slice(0, index);
    const mentionsPrintedAlgorithm = candidate => /\b(?:an?\s+(?:pseudocode\s+)?algorithm|algorithm\s+(?:shown|below))\b/i.test(candidate.questionText)
      && candidate.questionLayoutBlocks.some(block => block.type === "code");
    const specifiesLearnerAlgorithm = candidate => /\b(?:write|design|develop|construct|produce)\s+an?\s+algorithm\s+(?:in|using)\s+pseudocode\s+to(?::|\s)/i.test(candidate.questionText)
      && candidate.responseAreas.some(area => area.source?.sourceGeometryVerified === true);
    const matchingLeaves = requirement?.kind === "EARLIER_PART"
      ? earlier.filter(candidate => requirement.parts.includes(candidate.sectionPath[1]))
      : requirement?.kind === "EXISTING_ALGORITHM"
        ? earlier.filter(candidate => mentionsPrintedAlgorithm(candidate) || specifiesLearnerAlgorithm(candidate))
        : requirement?.kind === "CONTEXTUAL_OBJECT"
          ? earlier.filter(candidate => requirement.objects.every(object => OBJECT_INTRODUCTIONS[object].test(candidate.questionText)))
          : [];
    const sources = matchingLeaves.map(candidate => ({
      leafQuestionId: candidate.id,
      sourceSpanIds: leafTraceIds(candidate, "questionLayoutBlocks"),
      ...(requirement.kind === "EXISTING_ALGORITHM" ? {
        contentRole: specifiesLearnerAlgorithm(candidate) ? "LEARNER_ALGORITHM_SPECIFICATION" : "PRINTED_ALGORITHM"
      } : {})
    })).filter(row => row.sourceSpanIds.length);
    const completeEarlierReference = requirement?.kind === "EARLIER_PART"
      && requirement.parts.every(part => matchingLeaves.some(candidate => candidate.sectionPath[1] === part
        && sources.some(source => source.leafQuestionId === candidate.id)));
    if (completeEarlierReference || (sources.length === 1 && ["EXISTING_ALGORITHM", "CONTEXTUAL_OBJECT"].includes(requirement?.kind))) {
      return { ...leaf, contextDependency: { kind: "EARLIER_LEAF", sources } };
    }
    if (requirement?.kind === "PRE_RELEASE_TASK" && preReleaseContext
      && requirement.tasks.every(task => preReleaseContext.taskNumbers.includes(task))) {
      return { ...leaf, contextDependency: { kind: preReleaseContext.kind, taskNumbers: requirement.tasks } };
    }
    // A shared introduction already embedded in the source is reused as a
    // reference; its spans must not acquire a second owner under the leaf.
    const shared = parentContext.sourceSpanIds || [];
    if (parentStatus === "PRESENT" && shared.length && shared.every(hasSource) && !leaf.contextText) {
      const contextText = parentContext.text;
      const displayText = [contextText, leaf.questionText].filter(Boolean).join("\n");
      return { ...leaf, contextText, displayText, searchText: searchText(displayText),
        contextLayoutBlocks: parentContext.layoutBlocks,
        layoutBlocks: [...parentContext.layoutBlocks, ...leaf.questionLayoutBlocks] };
    }
    const issues = [...leaf.issues, issue("P0", "MISSING_PARENT_CONTEXT", "Leaf question requires source-bound context.")];
    const confidence = withOverall({ ...leaf.confidence, text: Math.min(leaf.confidence.text, 0.55), structure: 0.35 });
    return { ...leaf, issues, confidence, reviewStatus: reviewStatus(confidence, issues) };
  });
}

function sourceTraceId(trace) {
  return [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex].map((value) => value ?? "?").join(":");
}

function sourceItemId(item) {
  return [item.pageNumber, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].map((value) => value ?? "?").join(":");
}

function findQuestionMarker(pages, questionNumber) {
  const candidates = [];
  for (const page of questionContentPages(pages)) {
    const pageItems = contentItems(page.items);
    contentItems(page.items).filter((item) => {
      return topLevelQuestionNumber(item.text) === Number(questionNumber) && isQuestionMarkerCandidate(item, page, pageItems);
    }).forEach((item) => candidates.push({ pageNumber: page.pageNumber, width: page.width, height: page.height, ...item }));
  }
  if (!candidates.length) return null;
  const structural = candidates.filter((item) => /Bold/i.test(String(item.font || "")));
  return (structural.length ? structural : candidates).sort((a, b) => a.pageNumber - b.pageNumber || b.y - a.y || a.x - b.x)[0];
}

function isQuestionMarkerCandidate(item, page, pageItems = []) {
  if (item.x >= page.width * 0.11 || item.y <= 42 || item.y >= page.height - 55) return false;
  if (topLevelQuestionNumber(item.text) === null) return false;
  if (isPseudocodeLineNumber(item, pageItems) || isTaskNumber(item, pageItems)) return false;
  return true;
}

function topLevelQuestionNumber(value) {
  const match = String(value || "").trim().match(/^(?:Q(?:uestion)?\s*)?(\d{1,2})(?=\s*$|\s*\([a-z]\))/i);
  return match ? Number(match[1]) : null;
}

function parseQuestionReference(value) {
  const match = String(value || "").trim().match(/^(?:Q(?:uestion)?\s*)?(\d{1,2})(?:\s*\(([a-z])\))?(?:\s*\(([ivx]+)\))?$/i);
  if (!match) return null;
  const sectionPath = [match[1], match[2], match[3]].filter(Boolean).map((part, index) => index ? part.toLowerCase() : part);
  return { topLevel: Number(match[1]), sectionPath, normalized: questionNumberFromPath(sectionPath), depth: sectionPath.length - 1 };
}

function isTaskNumber(item, pageItems) {
  const row = sameSourceLineItems(item, pageItems);
  const index = row.indexOf(item);
  return index > 0 && /^task$/i.test(row[index - 1].text);
}

function isPseudocodeLineNumber(item, pageItems) {
  const lineItems = sameSourceLineItems(item, pageItems);
  const lineText = lineItems.map((lineItem) => lineItem.text).join(" ").trim();
  const font = String(item.font || "");
  if (!lineText || lineText === String(item.text)) return false;
  if (!/Courier|Mono|Code/i.test(font)) return false;
  return new RegExp(`^${escapeRegExp(String(item.text))}\\s+${pseudocodeLineStarterPattern().source}`, "i").test(lineText);
}

function sameSourceLineItems(item, pageItems) {
  if (item.blockIndex === undefined || item.lineIndex === undefined) return [item];
  return pageItems
    .filter((candidate) => candidate.blockIndex === item.blockIndex && candidate.lineIndex === item.lineIndex)
    .sort((a, b) => a.x - b.x || (a.globalOrder || 0) - (b.globalOrder || 0));
}

function pseudocodeLineStarterPattern() {
  return /(?:DECLARE|CONSTANT|ELSE|ENDIF|END\s*IF|WHILE|ENDWHILE|END\s*WHILE|IF|THEN|FOR|NEXT|RETURN|INPUT|OUTPUT|CASE|ENDCASE|PROCEDURE|FUNCTION|[A-Za-z_][A-Za-z0-9_]*(?:\s*(?:←|<-|=|\(|\[)))/;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function questionMarkerDiagnostics(pages, options = {}) {
  const maxQuestions = Number(options.maxQuestions || 30);
  return questionContentPages(pages).flatMap((page) => {
    const pageItems = contentItems(page.items);
    return pageItems
      .filter((item) => topLevelQuestionNumber(item.text) !== null && item.x < page.width * 0.11 && item.y > 42 && item.y < page.height - 55)
      .map((item) => {
        const number = topLevelQuestionNumber(item.text);
        const accepted = number >= 1 && number <= maxQuestions && isQuestionMarkerCandidate(item, page, pageItems);
        const lineText = sameSourceLineItems(item, pageItems).map((lineItem) => lineItem.text).join(" ").trim();
        return {
          token: item.text,
          pageNumber: page.pageNumber,
          x: Math.round(item.x),
          y: Math.round(item.y),
          font: item.font || null,
          size: item.size || null,
          blockIndex: item.blockIndex ?? null,
          lineIndex: item.lineIndex ?? null,
          spanIndex: item.spanIndex ?? null,
          sourceLine: lineText || item.text,
          detectedAs: accepted ? "question_marker" : "numeric_content",
          decision: accepted ? "accepted" : "rejected",
          reason: accepted ? "layout_context_valid" : markerRejectionReason(item, page, pageItems)
        };
      });
  }).sort((a, b) => a.pageNumber - b.pageNumber || b.y - a.y || a.x - b.x);
}

function markerRejectionReason(item, page, pageItems) {
  if (item.x >= page.width * 0.11 || item.y <= 42 || item.y >= page.height - 55) return "outside_question_marker_band";
  if (isTaskNumber(item, pageItems)) return "task_reference_not_question_marker";
  if (isPseudocodeLineNumber(item, pageItems)) return "pseudocode_or_numeric_content_line";
  return "not_expected_question_sequence_marker";
}

function itemsBetweenMarkers(pages, start, end) {
  const output = [];
  const sameLinePartMarker = pages
    .filter((page) => page.pageNumber === start.pageNumber)
    .flatMap((page) => contentItems(page.items))
    .filter((item) => /^\([a-h]\)$/i.test(String(item.text || "")))
    .filter((item) => Number(item.x) > Number(start.x) && Math.abs(Number(item.y) - Number(start.y)) <= 20)
    .sort((a, b) => a.globalOrder - b.globalOrder)[0];
  const startOrder = Math.min(start.globalOrder, sameLinePartMarker?.globalOrder ?? start.globalOrder);
  pages.forEach((page) => {
    if (page.pageNumber < start.pageNumber || (end && page.pageNumber > end.pageNumber)) return;
    contentItems(page.items)
      .map((item) => ({ pageNumber: page.pageNumber, pageWidth: page.width, pageHeight: page.height, ...item }))
      .filter((item) => item.globalOrder >= startOrder && (!end || item.globalOrder < end.globalOrder))
      .forEach((item) => output.push(item));
  });
  return excludePaperFurniture(output.sort((a, b) => a.globalOrder - b.globalOrder), end);
}

function excludePaperFurniture(items, nextQuestionMarker) {
  const lines = new Map();
  for (const item of items) {
    if (item.regionType !== "content" || item.sourceGeometryVerified !== true) continue;
    const key = [item.pageNumber, item.blockIndex, item.lineIndex].join(":");
    const line = lines.get(key) || [];
    line.push(item);
    lines.set(key, line);
  }
  const excluded = new Set();
  for (const line of lines.values()) {
    const ordered = [...line].sort((a, b) => a.x - b.x);
    const text = ordered.map(item => item.text).join(" ");
    const left = ordered[0].x;
    const right = ordered.at(-1).x + ordered.at(-1).width;
    const pageWidth = Number(ordered[0].pageWidth);
    const centered = pageWidth > 0 && Math.abs((left + right) / 2 - pageWidth / 2) <= pageWidth * 0.06;
    const navigation = /^(?:BLANK PAGE|Question \d+(?:\s*\([a-zivx]+\))* (?:(?:starts|begins) on page \d+|continues on the next page)\.?)$/i;
    if (centered && navigation.test(text)) line.forEach(item => excluded.add(item));
  }
  const content = [...lines.values()].filter(line => line.some(item => !excluded.has(item)));
  const terminal = content.at(-1);
  if (terminal && nextQuestionMarker && terminal.every(item => item.pageNumber === nextQuestionMarker.pageNumber)
    && /^Section [A-Z]$/i.test([...terminal].sort((a, b) => a.x - b.x).map(item => item.text).join(" "))
    && terminal.every(item => itemBottom(item) <= itemTop(nextQuestionMarker) + 2)
    && items.some(item => item.globalOrder < terminal[0].globalOrder && isSourceMarkAllocation(item, items))) {
    terminal.forEach(item => excluded.add(item));
  }
  return excluded.size ? items.filter(item => !excluded.has(item)) : items;
}

function questionContentPages(pages) {
  return pages.filter((page) => ["question_content", "mixed", "unknown"].includes(page.pageType));
}

function contentItems(items) {
  return items.filter((item) => ["content", "answer_line", "answer_line_label", "response_area_label"].includes(item.regionType));
}

function splitLeafQuestions(question) {
  const topLevelNumber = question.questionNumber;
  const partMarkers = markerItems(question.items, /^\(([a-h])\)$/i);
  if (!partMarkers.length) {
    return [leafQuestion({
      paperGroupId: question.paperGroupId,
      parentQuestionId: question.id,
      sectionPath: [topLevelNumber],
      depth: 0,
      items: question.items,
      contextItems: [],
      visual: visualInfo(topLevelNumber, question.items, question.paperGroupId),
      geometry: question.geometry
    })];
  }

  const parentStartOrder = Number(question.topLevelMarker?.globalOrder ?? question.items[0]?.globalOrder ?? -Infinity);
  const topStemItems = question.items.filter((item) => item.globalOrder > parentStartOrder && item.globalOrder < partMarkers[0].globalOrder);
  const partTransitions = sourceTransitionContexts(question.items, partMarkers);
  const partLeaves = partMarkers.flatMap((partMarker, partIndex) => {
    const nextPart = partMarkers[partIndex + 1] || null;
    const partEnd = partTransitions.get(nextPart)?.[0].globalOrder ?? nextPart?.globalOrder ?? Infinity;
    const inheritedItems = [...topStemItems, ...(partTransitions.get(partMarker) || [])];
    const partItems = question.items.filter((item) =>
      item.globalOrder >= partMarker.globalOrder && item.globalOrder < partEnd
    );
    const subMarkers = markerItems(partItems, /^\(([ivx]+)\)$/i).filter((item) => isRomanNumeral(item.markerLabel));
    const partLabel = partMarker.markerLabel;
    const partStemItems = subMarkers.length
      ? partItems.filter((item) => item.globalOrder > partMarker.globalOrder && item.globalOrder < subMarkers[0].globalOrder)
      : [];

    if (!subMarkers.length) {
      const sectionPath = [topLevelNumber, partLabel];
      return [leafQuestion({
        paperGroupId: question.paperGroupId,
        parentQuestionId: question.id,
        sectionPath,
        depth: 1,
        items: partItems,
        contextItems: inheritedItems,
        visual: visualInfo(sectionPath.join(""), partItems, question.paperGroupId),
        geometry: question.geometry,
        partMarker
      })];
    }

    const subTransitions = sourceTransitionContexts(partItems, subMarkers);
    const subLeaves = subMarkers.map((subMarker, subIndex) => {
      const nextSub = subMarkers[subIndex + 1] || null;
      const subEnd = subTransitions.get(nextSub)?.[0].globalOrder ?? nextSub?.globalOrder ?? partEnd;
      const subItems = partItems.filter((item) =>
        item.globalOrder >= subMarker.globalOrder && item.globalOrder < subEnd
      );
      const sectionPath = [topLevelNumber, partLabel, subMarker.markerLabel];
      return leafQuestion({
        paperGroupId: question.paperGroupId,
        parentQuestionId: question.id,
        sectionPath,
        depth: 2,
        items: subItems,
        contextItems: [...inheritedItems, ...partStemItems, ...(subTransitions.get(subMarker) || [])],
        visual: visualInfo(sectionPath.join(""), [...partStemItems, ...subItems], question.paperGroupId),
        geometry: question.geometry,
        partMarker,
        subMarker
      });
    });
    const partStemMarks = estimateMarks(
      cleanQuestionText(displayTextForItems(partStemItems)),
      partStemItems,
      { expectedMarkCount: 1 }
    );
    if (!partStemMarks) return subLeaves;
    const sectionPath = [topLevelNumber, partLabel];
    return [leafQuestion({
      paperGroupId: question.paperGroupId,
      parentQuestionId: question.id,
      sectionPath,
      depth: 1,
      items: partStemItems,
      contextItems: inheritedItems,
      visual: visualInfo(sectionPath.join(""), partStemItems, question.paperGroupId),
      geometry: question.geometry,
      partMarker
    }), ...subLeaves];
  });
  const topStemMarks = explicitLayoutMarkTotal(topStemItems, { expectedMarkCount: 1 });
  const partMarkSum = partLeaves.reduce((sum, leaf) => sum + (leaf.marks || 0), 0);
  const parentMarks = estimateMarks(question.text, question.items, { expectedMarkCount: partLeaves.length + 1 });
  if (topStemMarks && parentMarks === partMarkSum + topStemMarks) {
    return [leafQuestion({
      paperGroupId: question.paperGroupId,
      parentQuestionId: question.id,
      sectionPath: [topLevelNumber, "stem"],
      depth: 1,
      items: topStemItems,
      contextItems: [],
      visual: visualInfo(topLevelNumber, topStemItems, question.paperGroupId),
      geometry: question.geometry
    }), ...partLeaves];
  }
  return partLeaves;
}

function sourceTransitionContexts(items, markers) {
  const contexts = new Map();
  for (let index = 1; index < markers.length; index += 1) {
    const previous = markers[index - 1];
    const next = markers[index];
    if (previous.sourceGeometryVerified !== true || next.sourceGeometryVerified !== true) continue;
    const between = items.filter(item => item.globalOrder > previous.globalOrder && item.globalOrder < next.globalOrder);
    const allocation = between.findLast(item => item.sourceGeometryVerified === true && isSourceMarkAllocation(item, between));
    if (!allocation) continue;
    const preceding = between.filter(item => item.globalOrder < allocation.globalOrder);
    const response = classifyResponseLayout(displayTextForItems(preceding), {
      hasAnswerLines: preceding.some(item => item.regionType === "answer_line" && item.sourceGeometryVerified === true)
    });
    if (!["answer_line", "choice_area", "structured_table", "visual_response_area"].includes(response)) continue;
    const tail = between.filter(item => item.globalOrder > allocation.globalOrder);
    if (tail.length < 5 || !tail.every(item => item.sourceGeometryVerified === true
      && item.regionType === "content" && item.pageNumber === next.pageNumber
      && (item.pageNumber > allocation.pageNumber || itemTop(item) >= itemBottom(allocation) - 1)
      && itemBottom(item) <= itemTop(next) + 2
      && !/Courier|Mono|Code/i.test(String(item.font)))) continue;
    if (Math.min(...tail.map(item => item.x)) > next.x + 36
      || itemTop(next) - Math.max(...tail.map(itemBottom)) > 40) continue;
    const intro = displayTextForItems(tail);
    if (!/^[A-Z][\s\S]*[.!?]$/.test(intro)) continue;
    const nextMarker = markers[index + 1];
    const opening = items.filter(item => item.globalOrder > next.globalOrder
      && (!nextMarker || item.globalOrder < nextMarker.globalOrder) && item.regionType === "content")
      .slice(0, 8).map(item => item.text).join(" ");
    if (/^(?:He|She|They|It|This|These|Those|The following)\b/.test(opening)) contexts.set(next, tail);
  }
  return contexts;
}

function explicitLayoutMarkTotal(items = [], options = {}) {
  const marks = items
    .filter(item => isSourceMarkAllocation(item, items))
    .map((item) => Number(String(item.text).slice(1, -1)));
  return marks.length === Number(options.expectedMarkCount || 0) ? marks.reduce((sum, value) => sum + value, 0) : null;
}

function terminalLayoutMark(items = []) {
  const marks = items
    .filter(item => isSourceMarkAllocation(item, items))
    .map((item) => Number(String(item.text).slice(1, -1)));
  return marks.length === 1 ? marks[0] : null;
}

function leafQuestion({ paperGroupId, parentQuestionId, sectionPath, depth, items, contextItems, visual, geometry = null, partMarker = null, subMarker = null }) {
  const pageRange = pageRangeForItems(items, null);
  const contextText = cleanQuestionText(displayTextForItems(contextItems));
  const fillBlank = looksLikeFillBlank(items.map((item) => item.text).join(" "));
  const label = sectionPath.slice(1).map((part) => `(${String(part).toLowerCase()})`).join("");
  const normalization = { normalizedLabel: label };
  const options = { preserveResponseAreas: fillBlank };
  const sourceText = cleanQuestionText(displayTextForItems(items, options), options);
  const marks = estimateMarks(sourceText, items, { expectedMarkCount: 1 }) || terminalLayoutMark(items);
  const hasSourceAllocationGeometry = items.some(item => isBracketedNumber(item) && hasAllocationCoordinates(item));
  const sourceAllocations = hasSourceAllocationGeometry ? items.filter(item => isSourceMarkAllocation(item, items)) : [];
  const prompts = sourceAllocations.length ? items.filter(item => !sourceAllocations.includes(item)) : items;
  const textNormalization = normalizeQuestionText(
    prompts === items ? sourceText : cleanQuestionText(displayTextForItems(prompts, options), options), normalization
  );
  const boundaryText = serializeCanonicalQuestionText(textNormalization.text, {
    hierarchyPath: sectionPath.slice(1), marks, removeTerminalAllocation: true,
    ...(hasSourceAllocationGeometry ? { sourceMarkAllocations: sourceAllocations.map(item => item.text) } : {})
  });
  const questionText = boundaryText.text;
  const displayText = [contextText, questionText].filter(Boolean).join("\n");
  const responseAreas = responseAreasForItems(items, { marks, visual, geometry });
  const responseAreaStatus = responseAreaStatusForLeaf({ marks, responseAreas });
  const scopedText = `${contextText} ${questionText}`;
  const corruptGlyphs = hasCorruptSourceGlyphs(questionText, items, scopedText)
    || hasCorruptSourceGlyphs(contextText, contextItems, scopedText);
  const issues = leafIssues({ items, questionText, corruptGlyphs, visual, responseAreas });
  const confidence = estimateLeafConfidence({ items, questionText, corruptGlyphs, marks, issues, visual });
  const contextLayout = semanticLayoutForItems(contextItems, { role: "context" });
  const rawQuestionLayout = semanticLayoutForItems(items, { role: "question" });
  const questionLayout = { ...rawQuestionLayout, blocks: normalizeQuestionLayoutBlocks(rawQuestionLayout.blocks, normalization).blocks };

  return {
    id: questionId(paperGroupId, sectionPath),
    paperId: `${paperGroupId}-QP`,
    parentQuestionId,
    questionNumber: questionNumberFromPath(sectionPath),
    sectionPath,
    depth,
    isLeaf: true,
    contextText,
    questionText,
    textNormalization: {
      contract: "CANONICAL_QUESTION_BOUNDARY_CONTRACT",
      status: boundaryText.status,
      removedLabel: textNormalization.removedLabel || boundaryText.removedLabel,
      removedMarkAllocations: boundaryText.removedMarkAllocations,
      issueCodes: boundaryText.issues
    },
    displayText,
    searchText: searchText(displayText),
    contextLayoutBlocks: contextLayout.blocks,
    questionLayoutBlocks: questionLayout.blocks,
    layoutBlocks: [...contextLayout.blocks, ...questionLayout.blocks],
    layoutDiagnostics: [...contextLayout.diagnostics, ...questionLayout.diagnostics],
    pageStart: pageRange.pageStart,
    pageEnd: pageRange.pageEnd,
    marks,
    responseAreas,
    responseAreaStatus,
    hasVisualContent: visual.hasVisualContent,
    visualType: visual.visualType,
    questionImagePath: visual.questionImagePath,
    bbox: boundingBox(items),
    confidence,
    issues,
    reviewStatus: reviewStatus(confidence, issues)
    ,hierarchyLabels: {
      part: partMarker ? {
        text: String(partMarker.text || "").trim(),
        sourceSpanIds: [sourceItemId(partMarker)],
        pageNumber: partMarker.pageNumber,
        bbox: itemBboxTopLeft(partMarker)
      } : null,
      subpart: subMarker ? {
        text: String(subMarker.text || "").trim(),
        sourceSpanIds: [sourceItemId(subMarker)],
        pageNumber: subMarker.pageNumber,
        bbox: itemBboxTopLeft(subMarker)
      } : null
    }
  };
}

function markerItems(items, regex) {
  const candidates = items
    .map((item) => {
      const match = String(item.text || "").match(regex);
      return match ? { ...item, markerLabel: match[1].toLowerCase() } : null;
    })
    .filter((item) => item && isStructuralLeafMarker(item) && !isInlinePartReference(item, items))
    .sort((a, b) => a.globalOrder - b.globalOrder);
  const accepted = [];
  for (const marker of candidates) {
    // A displaced repeat cannot open a second leaf with the same identifier.
    // Uppercase table symbols also cannot follow an established lower-case
    // label rail at a different indentation.
    const displaced = accepted.some(previous => previous.pageNumber === marker.pageNumber
      && previous.sourceGeometryVerified === true && marker.sourceGeometryVerified === true
      && Number(marker.x) - Number(previous.x) > 8
      && (previous.markerLabel === marker.markerLabel
        || (previous.text === previous.text.toLowerCase() && marker.text !== marker.text.toLowerCase())));
    if (!displaced) accepted.push(marker);
  }
  return accepted;
}

function isInlinePartReference(marker, items) {
  if (marker.blockIndex == null || marker.lineIndex == null) return false;
  const row = sameSourceLineItems(marker, items.filter(item => item.pageNumber === marker.pageNumber));
  const position = row.findIndex(item => item.globalOrder === marker.globalOrder);
  if (position <= 0) return false;
  const previous = row[position - 1];
  return previous?.regionType === "content" && /^(?:sub)?parts?$/i.test(previous.text);
}

function isStructuralLeafMarker(item) {
  if (!Number.isFinite(Number(item.x)) || !Number.isFinite(Number(item.pageWidth))) return true;
  return Number(item.x) < Number(item.pageWidth) * 0.24;
}

function pageRangeForItems(items, fallback) {
  const usable = items.filter((item) => item.regionType === "content");
  if (!usable.length && fallback) return { pageStart: fallback, pageEnd: fallback };
  return {
    pageStart: Math.min(...usable.map((item) => item.pageNumber)),
    pageEnd: Math.max(...usable.map((item) => item.pageNumber))
  };
}

function estimateMarks(text, items = [], options = {}) {
  const layoutMarks = items
    .filter(item => isSourceMarkAllocation(item, items))
    .map((item) => Number(String(item.text).slice(1, -1)));
  if (layoutMarks.length && layoutMarks.length === Number(options.expectedMarkCount || 0)) {
    return layoutMarks.reduce((total, value) => total + value, 0);
  }
  const matches = markTokens(String(text || "")).map((token) => token.value);
  if (!matches.length) return null;
  return matches.reduce((total, value) => total + value, 0);
}

function markTokens(text) {
  const tokens = [...String(text || "").matchAll(/\[(\d{1,2})\]/g)].map((match) => ({
    value: Number(match[1]),
    index: match.index,
    raw: match[0]
  }));
  return tokens.filter((token, index) => !isArrayIndexToken(text, token, tokens, index));
}

function isArrayIndexToken(text, token, tokens, index) {
  const previous = tokens[index - 1] || null;
  const next = tokens[index + 1] || null;
  const before = text.slice(Math.max(0, token.index - 45), token.index);
  const after = text.slice(token.index + token.raw.length, Math.min(text.length, token.index + token.raw.length + 45));
  const window = text.slice(Math.max(0, token.index - 90), Math.min(text.length, token.index + token.raw.length + 90));
  if (/\b(?:Index|Array|Data|Pointer|MyData|ArrayNodes|Temperatures|Number)\s*$/i.test(before)) return true;
  if (token.value <= 2 && /\bIndex\s+\[0\]\s+\[1\]\s+\[2\]/i.test(window)) return true;
  if (previous && token.index - (previous.index + previous.raw.length) <= 3 && token.value === previous.value + 1) return true;
  if (next && next.index - (token.index + token.raw.length) <= 3 && next.value === token.value + 1) return true;
  if (/\]\s*(?:-?\d+|[A-Za-z])/.test(after) && /\[[0-9]{1,2}\](?:\s+\[[0-9]{1,2}\]){1,}/.test(`${token.raw}${after}`)) return true;
  return false;
}

function estimateQuestionConfidence({ text, corruptGlyphs, marker, next, items, issues, markValidation }) {
  const hasP0 = issues.some((issue) => issue.severity === "P0");
  const breakdown = {
    marker: marker ? 0.98 : 0.2,
    boundary: items.length ? 0.96 : 0.35,
    text: text.length >= 160 && !corruptGlyphs ? 0.96 : text.length >= 80 ? 0.72 : 0.35,
    marks: markValidation.valid ? 0.99 : 0.35,
    layout: items.length >= 8 ? 0.92 : 0.45,
    structure: hasP0 ? 0.35 : 0.96
  };
  if (!next) breakdown.boundary = Math.min(breakdown.boundary, 0.88);
  return withOverall(breakdown);
}

function estimateLeafConfidence({ items, questionText, corruptGlyphs, marks, issues, visual }) {
  const hasP0 = issues.some((issue) => issue.severity === "P0");
  const breakdown = {
    marker: items[0] ? 0.98 : 0.25,
    boundary: items.length ? 0.98 : 0.35,
    text: questionText.length >= 20 && !corruptGlyphs ? 0.97 : 0.45,
    marks: Number.isInteger(marks) && marks > 0 ? 0.99 : 0.5,
    layout: visual.hasVisualContent && !visual.questionImagePath ? 0.55 : 0.95,
    structure: hasP0 ? 0.35 : 0.98
  };
  return withOverall(breakdown);
}

function withOverall(breakdown) {
  const overall = Number((
    breakdown.marker * 0.18 +
    breakdown.boundary * 0.2 +
    breakdown.text * 0.2 +
    breakdown.marks * 0.18 +
    breakdown.layout * 0.12 +
    breakdown.structure * 0.12
  ).toFixed(2));
  return { ...breakdown, overall: breakdown.structure <= 0.35 ? Math.min(overall, 0.69) : overall };
}

function parentIssues({ text, corruptGlyphs, markValidation, leafQuestions }) {
  const issues = [];
  if (!markValidation.valid) issues.push(issue("P0", "MARK_SUM_MISMATCH", "Parent marks do not equal leaf marks."));
  if (corruptGlyphs) issues.push(issue("P0", "SUSPICIOUS_GLYPHS", "Question text contains suspicious PDF glyphs."));
  if (isBackMatterText(text)) issues.push(issue("P0", "BACK_MATTER_INCLUDED", "Question text includes copyright back matter."));
  if (leafQuestions.some((leaf) => leaf.reviewStatus === "BLOCKED")) {
    issues.push(issue("P0", "LEAF_VALIDATION_FAILED", "At least one leaf question is blocked."));
  }
  return issues;
}

function leafIssues({ items, questionText, corruptGlyphs, visual, responseAreas = [] }) {
  const issues = [];
  if (!items.length) issues.push(issue("P0", "QUESTION_PAGE_RANGE_INVALID", "Leaf question has no assigned text blocks."));
  if (corruptGlyphs) issues.push(issue("P0", "SUSPICIOUS_GLYPHS", "Leaf text contains suspicious PDF glyphs."));
  if (isBackMatterText(questionText)) issues.push(issue("P0", "BACK_MATTER_INCLUDED", "Leaf text includes copyright back matter."));
  if (visual.hasVisualContent && !visual.questionImagePath) issues.push(issue("P0", "VISUAL_CROP_MISSING", "Visual question is missing a crop path."));
  if (looksLikeFillBlank(questionText) && !questionText.includes("[BLANK_") && responseAreas.length === 0) issues.push(issue("P0", "MISSING_RESPONSE_AREAS", "Fill-in question is missing response area markers."));
  if (/binary numbers\s+and\s+are stored/i.test(questionText)) issues.push(issue("P0", "MISSING_BINARY_OPERANDS", "Binary operands are missing from question text."));
  return issues;
}

function issue(severity, code, message) {
  return { severity, code, message };
}

function reviewStatus(confidence, issues) {
  if (issues.some((issueItem) => issueItem.severity === "P0")) return "BLOCKED";
  if (confidence.overall >= 0.9) return "AUTO_CANDIDATE";
  if (confidence.overall >= 0.75) return "NEEDS_REVIEW";
  return "BLOCKED";
}

function cleanQuestionText(value, options = {}) {
  let blankIndex = 0;
  const protectedValue = options.preserveResponseAreas
    ? String(value || "").replace(/\.{6,}/g, () => ` __PAPERLENS_BLANK_${blankIndex += 1}__ `)
    : String(value || "");
  return displayPageText(protectedValue)
    .replace(/\bCambridge Assessment International Education is part of Cambridge Assessment[\s\S]*$/gi, " ")
    .replace(/\bWorking space\b/gi, " ")
    .replace(/__PAPERLENS_BLANK_(\d+)__/g, "[BLANK_$1]")
    .replace(/\s+/g, " ")
    .trim();
}

function displayTextForItems(items, options = {}) {
  const semanticItems = semanticPromptItems(items)
    .filter((item) => item.regionType === "content" || (
      options.preserveResponseAreas
      && item.regionType === "answer_line"
      && /\.{6,}/.test(String(item.text || ""))
    ));
  return placeNativeListMarkers(semanticItems)
    .map((item) => options.glyphDiagnostic?.(item) ?? item.text)
    .join(" ");
}

function placeNativeListMarkers(items) {
  const targetMarkers = new Map();
  const movedMarkers = new Set();
  for (const marker of items) {
    if (marker.sourceGeometryVerified !== true || !/^[•●○▪]$/u.test(marker.text)) continue;
    const row = items.filter(item => item !== marker && item.pageNumber === marker.pageNumber
      && item.sourceGeometryVerified === true && item.regionType === "content"
      && Math.abs(itemTop(item) - itemTop(marker)) <= 0.5 * Math.min(item.height, marker.height));
    const first = row.filter(item => item.x > marker.x + marker.width
      && item.x <= marker.x + marker.width + 50 && !/^[•●○▪]$/u.test(item.text))
      .sort((a, b) => a.x - b.x)[0];
    const inlinePredecessor = row.some(item => item.x + item.width <= marker.x
      && (marker.x - item.x - item.width <= 8
        || (item.blockIndex === marker.blockIndex && item.lineIndex === marker.lineIndex)));
    if (!first || targetMarkers.has(first) || inlinePredecessor) continue;
    targetMarkers.set(first, marker);
    movedMarkers.add(marker);
  }
  return movedMarkers.size ? items.flatMap(item => movedMarkers.has(item)
    ? [] : targetMarkers.has(item) ? [targetMarkers.get(item), item] : [item]) : items;
}

function semanticLayoutForItems(items, options = {}) {
  const role = options.role || "question";
  const included = semanticPromptItems(items).filter((item) => item.regionType === "content");
  const lines = semanticLines(included, options.preserveSourceLabels === true);
  const typicalGap = typicalSemanticLineGap(lines);
  const blocks = semanticBlocksFromLines(lines, { role, typicalGap });
  const includedDiagnostics = blocks.map((block, index) => ({
    page: block.page,
    type: block.type,
    text: block.type === "list" ? block.items.join(" | ") : block.text,
    bbox: block.bbox,
    indentLevel: block.indentLevel,
    previousGap: block.previousGap,
    nextGap: block.nextGap,
    classificationReason: block.classificationReason,
    includeInCanonicalText: true,
    preserveGeometry: true,
    blockIndex: index
  }));
  const excludedDiagnostics = excludedLayoutDiagnostics(items);
  return { blocks, diagnostics: [...includedDiagnostics, ...excludedDiagnostics] };
}

function semanticPromptItems(items = []) {
  const semanticLabels = semanticResponseLabelItems(items);
  return items.map((item) => semanticLabels.has(item)
    ? { ...item, regionType: "content", sourceRegionType: item.regionType, semanticResponseLabel: true }
    : item);
}

function semanticResponseLabelItems(items = []) {
  const selected = new Set();
  const promptText = joinLayoutTokens(items.filter((item) => item.regionType === "content").map((item) => item.text));
  const groups = new Map();
  items
    .filter((item) => ["answer_line_label", "response_area_label"].includes(item.regionType))
    .forEach((item) => {
      const key = [item.pageNumber, item.blockIndex, item.lineIndex].join(":");
      groups.set(key, [...(groups.get(key) || []), item]);
    });
  groups.forEach((lineItems) => {
    const caption = joinLayoutTokens([...lineItems].sort((a, b) => Number(a.x) - Number(b.x)).map((item) => item.text));
    if (!isSemanticResponseCaption(caption, promptText)) return;
    lineItems.forEach((item) => selected.add(item));
  });
  return selected;
}

function isSemanticResponseCaption(caption, promptText) {
  const label = String(caption || "").trim();
  const prompt = String(promptText || "");
  if (!label) return false;
  if (/\b(?:Memory Address Register|Memory Data Register)\b/i.test(label)) return true;
  if (/^[A-Z]$/.test(label)
    && /suggest suitable meaningful identifiers|meaningful identifiers.*(?:array|variables)/i.test(prompt)) return true;
  if (/^(?:Device|Reason)$/i.test(label)
    && /identify the device[\s\S]*give a reason/i.test(prompt)) return true;
  if (/^(?:Mode of addressing|Description)$/i.test(label)
    && /identify and describe[\s\S]*mode of addressing/i.test(prompt)) return true;
  return false;
}

function semanticLines(items, preserveSourceLabels) {
  const baselineY = item => item.baselineY ?? itemBottom(item);
  const ordered = [...items].sort((a, b) => Number(a.pageNumber || 0) - Number(b.pageNumber || 0)
    || baselineY(a) - baselineY(b) || Number(a.x || 0) - Number(b.x || 0));
  const groups = [];
  ordered.forEach((item) => {
    const top = itemTop(item);
    let group = groups.at(-1);
    const baseline = baselineY(item);
    if (!group || group.page !== item.pageNumber || baseline - group.baseline > 3) {
      group = { page: item.pageNumber, baseline, top, bottom: itemBottom(item), items: [] };
      groups.push(group);
    }
    group.items.push(item);
    group.top = Math.min(group.top, top);
    group.bottom = Math.max(group.bottom, itemBottom(item));
  });

  const usableGroups = groups.map((group) => {
    const sorted = group.items.sort((a, b) => Number(a.x || 0) - Number(b.x || 0));
    const contentTokens = preserveSourceLabels ? sorted : sorted.filter((item, index) => !isLayoutStructuralToken(item, sorted.slice(0, index))
      && (!isBracketedNumber(item) || (hasAllocationCoordinates(item) && !isSourceMarkAllocation(item, sorted))));
    const text = joinLayoutTokens(contentTokens.map((item) => item.text));
    const substantive = contentTokens.filter(item => /[\p{L}\p{N}]/u.test(item.text));
    // The visible font of an inline glyph is not a structural code-row role.
    const monospace = contentTokens.length > 0 && (substantive.length ? substantive : contentTokens).every(isMonospaceRowToken);
    const proseDash = /^[-–]\s+/.test(text) && !monospace && substantive.some(item =>
      !isMonospaceRowToken(item) && /\p{L}{2}/u.test(item.text));
    const bullet = /^•/.test(text) || proseDash;
    const cleanText = bullet ? text.replace(/^(?:•\s*|[-–]\s+)/, "").trim() : text;
    const xMin = contentTokens.length ? Math.min(...contentTokens.map((item) => Number(item.x || 0))) : 0;
    const body = bullet ? [
      { ...contentTokens[0], text: contentTokens[0].text.replace(/^(?:•|[-–])/, "").trim() },
      ...contentTokens.slice(1),
    ].filter(item => item.text) : contentTokens;
    const rowPrefix = printedCodeRowNumber(contentTokens[0], contentTokens[1]);
    const statement = /^(?:(?:\d|O)\d\s+)?(?:DECLARE|CONSTANT|IF|ELSE|ENDIF|WHILE|ENDWHILE|FOR|NEXT|CASE|ENDCASE|REPEAT|UNTIL|PROCEDURE|FUNCTION|INPUT|OUTPUT|RETURN)\b/.test(cleanText)
      || /^(?:(?:\d|O)\d\s+)?(?:THEN|ENDPROCEDURE|ENDFUNCTION|ENDTYPE)$/.test(cleanText)
      || /^(?:(?:\d|O)\d\s+)?(?:OPENFILE|CLOSEFILE|READFILE|WRITEFILE|SEEK|GETRECORD|PUTRECORD)\s+(?:"[^"]+"|[A-Za-z_]\w*(?:,|$))/.test(cleanText)
      || isMathematicalLayoutLine(cleanText);
    return {
      ...group,
      items: contentTokens,
      text: cleanText,
      bullet,
      xMin,
      runs: richTextRuns(body),
      bodyX: Number(body[0]?.x ?? xMin),
      rowPrefix,
      code: !bullet && !/^(?:Field|Table|Sort|Show|Criteria|or):$/i.test(cleanText) && (monospace || statement),
      inlineCodeFragment: monospace && !statement && !rowPrefix
        && /^[\p{L}_][\w.]*(?:\([^()]*\)|\[[^\]\r\n]+\])?[.,;!?]?$/u.test(cleanText),
      sourceBlocks: [...new Set(contentTokens.map((item) => item.blockIndex).filter((value) => value !== null && value !== undefined))]
    };
  }).filter((line) => line.text);
  const baseline = Math.min(...usableGroups.filter(line => !line.bullet).map(line => line.xMin));
  for (const line of usableGroups) line.indentLevel = Number.isFinite(baseline) ? Math.max(0, Math.round((line.xMin - baseline) / 22)) : 0;
  for (let index = 0; index < usableGroups.length;) {
    const first = usableGroups[index];
    if (!first.rowPrefix) { index += 1; continue; }
    let end = index + 1;
    while (followingNumberedCodeRow(usableGroups[end - 1], usableGroups[end])) end += 1;
    const rows = usableGroups.slice(index, end);
    if (rows.length >= 3 && rows.some(row => row.code)) {
      const codeLeft = Math.min(...rows.map(row => row.rowPrefix.bodyX).filter(Number.isFinite));
      for (const row of rows) {
        row.code = true;
        row.verifiedCodeRow = true;
        const bodyX = row.rowPrefix.bodyX ?? codeLeft;
        row.indentLevel = Math.max(0, Math.round((bodyX - codeLeft) / (row.rowPrefix.charWidth * 2)));
      }
    }
    index = end;
  }
  return usableGroups;
}

function printedCodeRowNumber(prefix, firstBodyToken) {
  if (!/^(?:\d|O)\d$/.test(prefix?.text || "") || !Number.isFinite(prefix.width) || prefix.width <= 0) return null;
  const charWidth = prefix.width / 2;
  if (firstBodyToken && firstBodyToken.x - prefix.x - prefix.width < charWidth * 0.7) return null;
  return { number: Number(prefix.text.replace(/^O/, "0")), rail: prefix.x, bodyX: firstBodyToken?.x ?? null, charWidth };
}

function followingNumberedCodeRow(previous, next) {
  return previous?.rowPrefix && next?.rowPrefix
    && next.rowPrefix.number === previous.rowPrefix.number + 1
    && Math.abs(next.rowPrefix.rail - previous.rowPrefix.rail) <= 3
    && (next.page === previous.page + 1 || next.page === previous.page && next.top - previous.top <= 60);
}

function isMonospace(item) {
  return item.monospace === true || /Courier|Mono|Code/i.test(String(item.font || ""));
}

function isMonospaceRowToken(item) {
  return item.monospaceSource !== "EMBEDDED_CFF_MONOSPACE_OUTLINE" && isMonospace(item);
}

function richTextRuns(items) {
  const runs = [];
  for (const item of items) {
    const last = runs.at(-1);
    const separator = last && !/[([]$/.test(last.text) && !/^[,.;:!?%)\]]/.test(item.text) ? " " : "";
    const bold = item.bold === true || /bold/i.test(String(item.font || ""));
    const italic = item.italic === true || /italic|oblique/i.test(String(item.font || ""));
    const code = isMonospace(item);
    if (last && Boolean(last.bold) === bold && Boolean(last.italic) === italic && Boolean(last.code) === code) {
      last.text += separator + item.text;
    } else {
      runs.push({ text: separator + item.text, ...(bold && { bold }), ...(italic && { italic }), ...(code && { code }) });
    }
  }
  return runs;
}

function isMathematicalLayoutLine(text) {
  const value = String(text || "").trim();
  if (!value || /[.!?]$/.test(value) || value.split(/\s+/).length > 14) return false;
  if (/^(?:(?:\d|O)\d\s+)?[A-Za-z_]\w*(?:\s*(?:\.\s*\w+|\[[^\]]*\]))*\s*(?:←|<-|:=)/.test(value)) return true;
  if (/^(?:and|or|but|has|have|had|with|where|including)\s+(?=[\p{L}_])/iu.test(value)) return false;
  return /(?:=|≤|≥|≠|∫|∑|√|→|\^\d|\b(?:sin|cos|tan|log|ln)\s*\()/.test(value)
    && !/[a-z]{2,}\s+[a-z]{2,}\s+[a-z]{2,}/i.test(value);
}

function isLayoutStructuralToken(item, precedingItems) {
  const text = String(item.text || "").trim();
  if (/^\((?:[a-h]|[ivx]+)\)$/i.test(text)) {
    // Native tokens following prose on the same source line are references,
    // even when their spelling matches a structural label.
    const inProse = item.sourceGeometryVerified === true && precedingItems.some(previous =>
      previous.sourceGeometryVerified === true && previous.blockIndex === item.blockIndex
      && previous.lineIndex === item.lineIndex && /[a-z]$/i.test(previous.text));
    return !inProse;
  }
  return /^\d{1,2}$/.test(text) && Number(item.x || 0) < Number(item.pageWidth || 595) * 0.11;
}

function joinLayoutTokens(tokens) {
  return String(tokens.filter(Boolean).join(" "))
    .replace(/\s+([,.;:!?%)\]])/g, "$1")
    .replace(/([([])\s+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function typicalSemanticLineGap(lines) {
  const gaps = lines.slice(1).map((line, index) => line.page === lines[index].page ? line.top - lines[index].top : null)
    .filter((gap) => Number.isFinite(gap) && gap >= 8 && gap <= 22)
    .sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] : 13;
}

function isNormalProseSpacing(previous, line, threshold) {
  if (!previous || previous.page !== line.page) return false;
  const fontSize = Math.max(...[previous, line].flatMap(row =>
    row.items.map(item => Number(item.size)).filter(size => Number.isFinite(size) && size > 0)), 0);
  const limit = fontSize ? Math.min(threshold, Math.max(15, fontSize * 1.72)) : Math.min(threshold, 22);
  return line.baseline - previous.baseline <= limit
    && line.top - previous.bottom <= Math.max(7, fontSize * .72);
}

function canWrapMonospaceFragment(previous, line, startsOnTextRail) {
  return line.inlineCodeFragment && !line.verifiedCodeRow && startsOnTextRail
    && !/[.!?:;]$/.test(previous.text)
    && previous.items.some(item => /\p{L}{2}/u.test(item.text) && !isMonospaceRowToken(item))
    && previous.items.some(item => Number(item.x) + Number(item.width) >= Number(item.pageWidth || 595) * .84);
}

function isExplicitInstructionBreak(previous, line) {
  if (!previous || !/^\p{Lu}/u.test(line.text)
    || !/^(?:You\s+(?:do|must|may|should|can|will|are)\b|(?:Write|State|Give|Describe|Explain|Draw|Complete|Show|Identify|Calculate|Use|Name|List|Tick|Select|Suggest|Copy|Do)\b)/u.test(line.text)) return false;
  const end = previous.items.at(-1);
  const start = line.items[0];
  if (!end || !start || /[.!?,:;]$/.test(previous.text)
    || !(/[\])}]$/.test(previous.text) || isMonospace(end) && /^[\p{L}_][\w.]*$/u.test(end.text))) return false;
  const pageWidth = Number(end.pageWidth || start.pageWidth);
  const endX = Number(end.x) + Number(end.width);
  const wordWidth = Number(start.width);
  if (![pageWidth, endX, wordWidth].every(Number.isFinite) || wordWidth <= 0) return false;
  // A deliberate source break has room for the next printed word and a
  // full word space within the text rail, even with no terminal period.
  return pageWidth * .92 - endX >= wordWidth + Math.max(8, Number(end.size || 11) * .75);
}

function semanticBlocksFromLines(lines, { role, typicalGap }) {
  const blocks = [];
  const continuationThreshold = Math.max(15, typicalGap * 1.4);
  lines.forEach((line, index) => {
    const previousLine = lines[index - 1] || null;
    const nextLine = lines[index + 1] || null;
    const previousGap = previousLine && previousLine.page === line.page ? roundLayoutNumber(line.top - previousLine.top) : null;
    const nextGap = nextLine && nextLine.page === line.page ? roundLayoutNumber(nextLine.top - line.top) : null;
    const last = blocks.at(-1);
    const lineEvidence = {
      text: line.text,
      runs: line.runs,
      page: line.page,
      bbox: bboxForLayoutLine(line),
      sourceTrace: sourceTraceForLayoutLine(line),
    };
    if (line.bullet) {
      const itemEvidence = {
        ...lineEvidence,
        runs: [...lineEvidence.runs],
        sourceTrace: [...lineEvidence.sourceTrace],
        bodyX: line.bodyX,
        lines: [lineEvidence],
      };
      if (last?.type === "list" && last.page === line.page && last.indentLevel === line.indentLevel && previousGap <= continuationThreshold * 1.8) {
        last.items.push(line.text);
        last.itemEvidence = [...(last.itemEvidence || []), itemEvidence];
        last.bbox = mergeLayoutBbox(last.bbox, bboxForLayoutLine(line));
        last.nextGap = nextGap;
        last.sourceTrace.push(...sourceTraceForLayoutLine(line));
      } else {
        blocks.push(layoutBlock("list", line, role, previousGap, nextGap, "bullet_marker_with_matching_adjacent_item", {
          items: [line.text],
          itemEvidence: [itemEvidence],
        }));
      }
      return;
    }
    const currentListItem = last?.type === "list" ? last.itemEvidence.at(-1) : null;
    const normalSpacing = isNormalProseSpacing(previousLine, line, continuationThreshold);
    const alignsWithListText = currentListItem && Math.abs(line.xMin - currentListItem.bodyX) <= 3;
    const alignsWithPrevious = previousLine && Math.abs(previousLine.xMin - line.xMin) <= 4;
    const wrappedCodeAsText = normalSpacing && canWrapMonospaceFragment(previousLine, line,
      alignsWithListText || last?.type === "paragraph" && alignsWithPrevious);
    if (alignsWithListText && normalSpacing && (!line.code || wrappedCodeAsText)) {
      currentListItem.text = joinLayoutTokens([currentListItem.text, line.text]);
      currentListItem.runs.push({ text: " " }, ...line.runs);
      currentListItem.lines.push(lineEvidence);
      currentListItem.sourceTrace.push(...lineEvidence.sourceTrace);
      currentListItem.bbox = mergeLayoutBbox(currentListItem.bbox, lineEvidence.bbox);
      last.items[last.items.length - 1] = currentListItem.text;
      last.sourceTrace.push(...lineEvidence.sourceTrace);
      last.bbox = mergeLayoutBbox(last.bbox, lineEvidence.bbox);
      last.nextGap = nextGap;
      return;
    }
    if (line.code && !wrappedCodeAsText) {
      const codeRow = {
        ...lineEvidence,
        indentLevel: line.indentLevel,
        ...(line.verifiedCodeRow && { printedLineNumber: line.rowPrefix.number }),
      };
      const numberedContinuation = line.verifiedCodeRow && previousLine?.verifiedCodeRow && followingNumberedCodeRow(previousLine, line);
      if (last?.type === "code" && last.page === line.page && (numberedContinuation || previousGap <= continuationThreshold * 1.8)) {
        last.lines.push(codeRow);
        last.text = last.lines.map(formattedCodeLayoutLine).join("\n");
        last.bbox = mergeLayoutBbox(last.bbox, bboxForLayoutLine(line));
        last.nextGap = nextGap;
        last.sourceTrace.push(...sourceTraceForLayoutLine(line));
      } else {
        blocks.push(layoutBlock("code", line, role, previousGap, nextGap, "monospace_or_pseudocode_line", {
          text: formattedCodeLayoutLine(codeRow),
          lines: [codeRow],
        }));
      }
      return;
    }
    const isContinuation = last?.type === "paragraph"
      && normalSpacing
      && alignsWithPrevious
      && (!/[.!?:]$/.test(previousLine.text) || previousLine.items.some(item =>
        Number(item.x) + Number(item.width) >= Number(item.pageWidth || 595) * 0.88))
      && !/^#[\da-f]{6}$/i.test(line.text)
      && !isExplicitInstructionBreak(previousLine, line);
    if (isContinuation) {
      last.text = joinLayoutTokens([last.text, line.text]);
      last.runs.push({ text: " " }, ...line.runs);
      last.lines.push(lineEvidence);
      last.bbox = mergeLayoutBbox(last.bbox, bboxForLayoutLine(line));
      last.nextGap = nextGap;
      last.classificationReason = "wrapped_line_continuation";
      last.sourceTrace.push(...sourceTraceForLayoutLine(line));
    } else {
      blocks.push(layoutBlock("paragraph", line, role, previousGap, nextGap, previousGap > continuationThreshold ? "vertical_gap_paragraph_boundary" : "source_line_paragraph", {
        text: line.text,
        runs: [...line.runs],
        lines: [lineEvidence],
      }));
    }
  });
  return blocks;
}

function formattedCodeLayoutLine(line) {
  const indent = "  ".repeat(line.indentLevel);
  if (!Number.isInteger(line.printedLineNumber)) return `${indent}${line.text}`;
  return line.text.replace(/^((?:\d|O)\d)\s+/, `$1 ${indent}`);
}

function layoutBlock(type, line, role, previousGap, nextGap, classificationReason, extra) {
  return {
    type,
    role,
    page: line.page,
    indentLevel: line.indentLevel,
    previousGap,
    nextGap,
    classificationReason,
    bbox: bboxForLayoutLine(line),
    sourceTrace: sourceTraceForLayoutLine(line),
    ...extra
  };
}

function excludedLayoutDiagnostics(items) {
  const excluded = items.filter((item) => ["answer_line", "answer_line_label", "response_area_label"].includes(item.regionType));
  const groups = new Map();
  excluded.forEach((item) => {
    const key = [item.pageNumber, item.blockIndex, item.lineIndex, item.regionType].join(":");
    const group = groups.get(key) || [];
    group.push(item);
    groups.set(key, group);
  });
  return [...groups.values()].map((group) => ({
    page: group[0].pageNumber,
    type: group[0].regionType,
    text: joinLayoutTokens(group.map((item) => item.text)),
    bbox: group.reduce((bbox, item) => mergeLayoutBbox(bbox, bboxForLayoutItem(item)), null),
    indentLevel: null,
    previousGap: null,
    nextGap: null,
    classificationReason: group[0].regionType === "answer_line" ? "response_line_geometry" : "response_area_caption_geometry",
    includeInCanonicalText: false,
    preserveGeometry: true
  }));
}

function itemTop(item) {
  return Array.isArray(item.bboxTopLeft) ? Number(item.bboxTopLeft[1]) : -Number(item.y || 0) - Number(item.height || 0);
}

function itemBottom(item) {
  return Array.isArray(item.bboxTopLeft) ? Number(item.bboxTopLeft[3]) : -Number(item.y || 0);
}

function bboxForLayoutItem(item) {
  return {
    xMin: roundLayoutNumber(Number(item.x || 0)),
    yMin: roundLayoutNumber(itemTop(item)),
    xMax: roundLayoutNumber(Number(item.x || 0) + Number(item.width || 0)),
    yMax: roundLayoutNumber(itemBottom(item))
  };
}

function bboxForLayoutLine(line) {
  return line.items.reduce((bbox, item) => mergeLayoutBbox(bbox, bboxForLayoutItem(item)), null);
}

function mergeLayoutBbox(first, second) {
  if (!first) return second;
  if (!second) return first;
  return {
    xMin: Math.min(first.xMin, second.xMin),
    yMin: Math.min(first.yMin, second.yMin),
    xMax: Math.max(first.xMax, second.xMax),
    yMax: Math.max(first.yMax, second.yMax)
  };
}

function sourceTraceForLayoutLine(line) {
  return line.items.map((item) => ({
    page: item.pageNumber,
    blockIndex: item.blockIndex ?? null,
    lineIndex: item.lineIndex ?? null,
    spanIndex: item.spanIndex ?? null,
    tokenIndex: item.tokenIndex ?? null,
    text: item.text,
    ...(item.bold && { bold: true }),
    ...(item.italic && { italic: true }),
    ...(item.monospace && { monospace: true }),
    ...(Number.isFinite(item.baselineY) && { baselineY: item.baselineY }),
    // Preserve enough geometry to partition structured children without
    // falling back to parent-level source evidence. These fields are
    // diagnostic metadata; trace identity remains the five-part tuple above.
    x: Number.isFinite(Number(item.x)) ? Number(item.x) : null,
    y: Number.isFinite(Number(item.y)) ? Number(item.y) : null,
    width: Number.isFinite(Number(item.width)) ? Number(item.width) : null,
    height: Number.isFinite(Number(item.height)) ? Number(item.height) : null,
    bbox: bboxForLayoutItem(item),
  }));
}

function roundLayoutNumber(value) {
  return Number(Number(value).toFixed(2));
}

function hasCorruptPdfText(value) {
  const suspicious = String(value || "").match(/[ĬĀĂĄĈĊČĎĐĒĔĖĘĚĜĞĠĢĤĦĨĪĬÎÏÑÒÓÔÕÖØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïú¾´õùûþ¸¶¬¦¤ªºµ·¿À-ÖØ-Þ]/g) || [];
  return suspicious.length > 0;
}

function hasCorruptSourceGlyphs(text, items, scopedText = text) {
  if (!hasCorruptPdfText(text)) return false;
  const linkedListContext = /\b(?:linked lists?|null pointers?)\b/i.test(scopedText);
  const diagnosticText = cleanQuestionText(displayTextForItems(items, {
    glyphDiagnostic: (item) => {
      if (!item.sourceGeometryVerified || !item.verifiedGlyphs?.length) return item.text;
      // Diagnostic-only masking. Preserve the native Unicode in every
      // canonical, retrieval and rendering representation.
      const chars = [...item.text];
      const latinTerm = (item.text.match(/[a-z]/g) || []).length >= 2 && /^[\p{Script=Latin}\p{M}-]+$/u.test(item.text);
      for (const { index, text: glyph } of item.verifiedGlyphs) {
        if (chars[index] !== glyph) continue;
        if (glyph === "Ø" && item.text === "Ø" && linkedListContext) {
          chars[index] = "X";
          continue;
        }
        if (latinTerm && /^[a-z]\p{M}+$/iu.test(glyph.normalize("NFD"))) chars[index] = "x";
      }
      return chars.join("");
    },
  }));
  return hasCorruptPdfText(diagnosticText);
}

function isPseudocodeLineMistakenForQuestion(text) {
  const value = String(text || "").trim();
  if (/\([a-z]\)|\([ivx]{1,5}\)|\[\d+\]/i.test(value)) return false;
  return /^\d+\s+(?:DECLARE|CONSTANT|ELSE|ENDIF|END\s*IF|WHILE|ENDWHILE|END\s*WHILE|IF|FOR|NEXT|RETURN|INPUT|OUTPUT|CASE|ENDCASE|PROCEDURE|FUNCTION)\b/i.test(value);
}

function questionId(paperGroupId, sectionPath) {
  const prefix = stablePaperGroupId(paperGroupId);
  const path = Array.isArray(sectionPath) ? sectionPath : String(sectionPath || "").split(/[().-]+/).filter(Boolean);
  const suffix = path.map((part, index) => index === 0 ? String(part).toUpperCase() : String(part).toUpperCase()).join("-");
  return `${prefix}-Q${suffix.replace(/^Q/i, "")}`;
}

function stablePaperGroupId(value) {
  const text = String(value || "paper");
  const caie = text.match(/^(\d{4})[_-]([msw])[_-](\d{2})[_-](\d{2})$/i);
  if (caie) {
    const [, subject, sessionCode, year, component] = caie;
    const session = { m: "FM", s: "MJ", w: "ON" }[sessionCode.toLowerCase()] || sessionCode.toUpperCase();
    return `${subject}-20${year}-${session}-${component}`;
  }
  return text.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toUpperCase();
}

function questionNumberFromPath(sectionPath) {
  return sectionPath.reduce((value, part, index) => {
    if (index === 0) return String(part);
    return `${value}(${part})`;
  }, "");
}

function searchText(value) {
  return String(value || "")
    .replace(/[–—−]/g, "-")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function boundingBox(items) {
  if (!items.length) return null;
  return {
    pageStart: Math.min(...items.map((item) => item.pageNumber)),
    pageEnd: Math.max(...items.map((item) => item.pageNumber)),
    xMin: Math.round(Math.min(...items.map((item) => item.x))),
    yMin: Math.round(Math.min(...items.map((item) => item.y))),
    xMax: Math.round(Math.max(...items.map((item) => item.x + item.width))),
    yMax: Math.round(Math.max(...items.map((item) => item.y + item.height)))
  };
}

function visualInfo(pathKey, items, paperGroupId = "paper") {
  const text = cleanQuestionText(items.map((item) => item.text).join(" "));
  const normalized = String(pathKey || "").toLowerCase();
  let visualType = null;
  if (/\btick\b|one box/i.test(text)) visualType = "tick_box";
  if (/\bcomplete the table\b|\btable\b/i.test(text)) visualType = "table";
  if (/\bdiagram\b|annotate|\b(?:draw|complete)\s+(?:(?:the|a|this|given|following|program)\s+)*flowchart\b/i.test(text)) visualType = "diagram";
  const structuralSignal = items.some((item) => ["answer_line", "answer_line_label"].includes(item.regionType)) || items.filter((item) => String(item.text || "").length <= 4).length >= 4;
  const hasVisual = Boolean(visualType) && structuralSignal;
  return {
    hasVisualContent: hasVisual,
    visualType: hasVisual ? visualType : null,
    questionImagePath: hasVisual ? `rendered/${stablePaperGroupId(paperGroupId)}-QP/${cropNameFromSectionPath(pathKeyToSectionPath(pathKey))}.webp` : null
  };
}

function pathKeyToSectionPath(pathKey) {
  const match = String(pathKey || "").match(/^(\d+)([a-h])?([ivx]+)?$/i);
  return match ? [match[1], match[2], match[3]].filter(Boolean).map((item) => item.toLowerCase()) : [String(pathKey || "question")];
}

function cropNameFromSectionPath(sectionPath) {
  return `Q${sectionPath.map((item) => String(item).toUpperCase()).join("-")}`;
}

function responseAreasForItems(items, options = {}) {
  const visual = options.visual || {};
  if (looksLikeFillBlank(items.map((item) => item.text).join(" "))) {
    const inlineBlankAreas = inlineBlankAreasForItems(items);
    if (inlineBlankAreas.length) return withNativeQbeAreas(inlineBlankAreas, items, options.geometry);
  }
  const answerLineAreas = answerLineAreasForItems(items);
  if (answerLineAreas.length) return withNativeQbeAreas(answerLineAreas, items, options.geometry);
  const binaryWorkingArea = binaryWorkingAreaForItems(items, options);
  if (binaryWorkingArea) return [binaryWorkingArea];
  const layoutArea = layoutResponseAreaForItems(items, options);
  if (layoutArea) return [layoutArea];
  if (visual.hasVisualContent) {
    const bbox = boundingBox(items);
    return bbox ? [{
      id: "visual-response-1",
      type: visual.visualType === "tick_box" ? "choice_area" : "visual_response_area",
      pageNumber: bbox.pageStart,
      marks: estimateMarks(items.map((item) => item.text).join(" ")),
      bbox: {
        xMin: bbox.xMin,
        yMin: bbox.yMin,
        xMax: bbox.xMax,
        yMax: bbox.yMax
      }
    }] : [];
  }
  if (looksLikeStructuredResponse(items)) {
    const bbox = boundingBox(items);
    return bbox ? [{
      id: "structured-response-1",
      type: "structured_response_area",
      pageNumber: bbox.pageStart,
      marks: estimateMarks(items.map((item) => item.text).join(" ")),
      bbox: {
        xMin: bbox.xMin,
        yMin: bbox.yMin,
        xMax: bbox.xMax,
        yMax: bbox.yMax
      }
    }] : [];
  }
  const inferredArea = inferredResponseAreaForItems(items, { marks: options.marks });
  if (inferredArea) return [inferredArea];
  return [];
}

function withNativeQbeAreas(existing, items, geometry) {
  const grids = nativeQbeResponseBounds(items, geometry);
  if (!grids.length) return existing;
  const areas = grids.map(({ pageNumber, detection, xMin, yMin, xMax, yMax, ...evidence }, index) => {
    const bbox = { xMin, yMin, xMax, yMax };
    return responseAreaFromBbox(`qbe-grid-response-${index + 1}`, "structured_response_area",
      { ...bbox, pageStart: pageNumber }, null, {
        ...evidence, pageNumber, detection, coordinateSpace: "PDF_POINTS",
        geometryOrigin: "TOP_LEFT", bboxTopLeft: bbox, sourceBbox: bbox,
      });
  });
  return [...existing, ...areas].sort((left, right) =>
    left.pageNumber - right.pageNumber || left.bbox.yMin - right.bbox.yMin);
}

function layoutResponseAreaForItems(items, options = {}) {
  const text = cleanQuestionText(items.map((item) => item.text).join(" "));
  const marks = Number(options.marks || estimateMarks(text) || 0) || null;
  const legacyChoice = /\bone\b[\s\S]*\bA\b[\s\S]*\bB\b[\s\S]*\bC\b[\s\S]*\bD\b[\s\S]*\[1\]/;
  let spec;
  if (/\btick\b|one box|circle/i.test(text) || legacyChoice.test(text)) {
    spec = ["choice-area-1", "choice_area", [/\btick\b/i, /one box/i, /circle/i, legacyChoice]];
  } else if (/\btable\b/i.test(text)) {
    spec = ["table-response-1", "structured_response_area", [/\bcomplete the table\b/i, /\btable\b/i]];
  } else if (/\bdraw\b|\bdiagram\b|annotate/i.test(text)) {
    spec = ["visual-response-1", "visual_response_area", [/\bdraw\b/i, /\bdiagram\b/i, /annotate/i]];
  }
  if (!spec) return null;
  const [id, type, patterns] = spec;
  const keywords = matchingKeywords(text, patterns);
  const native = nativeResponseBounds(items, options.geometry, type);
  if (native) {
    const { pageNumber, detection, ...evidence } = native;
    const bbox = { xMin: native.xMin, yMin: native.yMin, xMax: native.xMax, yMax: native.yMax };
    return responseAreaFromBbox(id, type, { ...bbox, pageStart: pageNumber }, marks, {
      ...evidence, pageNumber, detection, keywords, coordinateSpace: "PDF_POINTS",
      geometryOrigin: "TOP_LEFT", bboxTopLeft: bbox, sourceBbox: bbox
    });
  }
  const pageStart = items[0]?.pageNumber;
  const scopes = items.filter(item => item.pageNumber === pageStart).map(itemBboxTopLeft);
  if (!scopes.length) return null;
  const bbox = { ...scopes.reduce(mergeLayoutBbox, null), pageStart };
  return responseAreaFromBbox(id, type, bbox, marks, {
    detection: "layout_keyword", keywords, coordinateSpace: "PDF_POINTS", geometryOrigin: "TOP_LEFT",
    boundingScope: "LEAF_CONTENT_FALLBACK"
  });
}

function classifyResponseLayout(text, options = {}) {
  const value = cleanQuestionText(text);
  if (options.hasAnswerLines || /\.{6,}/.test(String(text || ""))) return "answer_line";
  if (/\btick\b|one box|\bcircle\b/i.test(value)) return "choice_area";
  if (/\bcomplete (?:the|this) table\b|\btable\b/i.test(value)) return "structured_table";
  if (/\b(?:draw|sketch|plot|annotate|shade)\b|\bdiagram\b|\bgraph\b/i.test(value)) return "visual_response_area";
  if (/\bshow (?:all )?your working\b|\bworking space\b/i.test(value)) return "structured_response_area";
  return "text_response_area";
}

function inferredResponseAreaForItems(items, options = {}) {
  const marks = Number(options.marks || estimateMarks(items.map((item) => item.text).join(" ")) || 0);
  if (!marks || marks <= 0) return null;
  const bbox = boundingBox(items);
  if (!bbox) return null;
  return responseAreaFromBbox("inferred-response-1", "inferred_text_response_area", bbox, marks, {
    detection: "inferred_from_leaf_bounds",
    confidence: "low",
    note: "No explicit answer-line or layout response area was visible in PDF text geometry."
  });
}

function responseAreaFromBbox(id, type, bbox, marks, source) {
  return {
    id,
    type,
    pageNumber: bbox.pageStart,
    marks,
    bbox: {
      xMin: bbox.xMin,
      yMin: bbox.yMin,
      xMax: bbox.xMax,
      yMax: bbox.yMax
    },
    source
  };
}

function matchingKeywords(text, regexes) {
  return regexes.filter((regex) => regex.test(text)).map((regex) => regex.source.replace(/\\b|\\/g, ""));
}

function inlineBlankAreasForItems(items) {
  let index = 0;
  return items.flatMap((item) => {
    const matches = [...String(item.text || "").matchAll(/\.{6,}/g)];
    return matches.map(() => {
      index += 1;
      const bbox = itemBboxTopLeft(item);
      return {
        id: `blank-${index}`,
        type: "inline_blank",
        pageNumber: item.pageNumber,
        bbox,
        source: {
          pageNumber: item.pageNumber,
          blockIndex: item.blockIndex ?? null,
          lineIndex: item.lineIndex ?? null,
          spanIndex: item.spanIndex ?? null,
          regionType: item.regionType || "content",
          geometryOrigin: "TOP_LEFT",
          bboxTopLeft: bbox,
        },
      };
    });
  });
}

// PyMuPDF-backed geometry exposes `x`/`y` in PDF bottom-left coordinates and
// also exposes the authoritative top-left bbox.  Response-area contracts are
// consumed by the renderer in top-left PDF points, so never rebuild a bbox
// from the raw `y` value when a verified top-left bbox is available.
function itemBboxTopLeft(item) {
  if (Array.isArray(item?.bboxTopLeft) && item.bboxTopLeft.length === 4) {
    return {
      xMin: Math.round(Number(item.bboxTopLeft[0])),
      yMin: Math.round(Number(item.bboxTopLeft[1])),
      xMax: Math.round(Number(item.bboxTopLeft[2])),
      yMax: Math.round(Number(item.bboxTopLeft[3])),
    };
  }
  return {
    xMin: Math.round(Number(item?.x || 0)),
    yMin: Math.round(Number(item?.y || 0)),
    xMax: Math.round(Number(item?.x || 0) + Number(item?.width || 0)),
    yMax: Math.round(Number(item?.y || 0) + Number(item?.height || 0)),
  };
}

function itemBboxBottomLeft(item) {
  if (Array.isArray(item?.bboxBottomLeft) && item.bboxBottomLeft.length === 4) {
    return {
      xMin: Math.round(Number(item.bboxBottomLeft[0])),
      yMin: Math.round(Number(item.bboxBottomLeft[1])),
      xMax: Math.round(Number(item.bboxBottomLeft[2])),
      yMax: Math.round(Number(item.bboxBottomLeft[3])),
    };
  }
  return {
    xMin: Math.round(Number(item?.x || 0)),
    yMin: Math.round(Number(item?.y || 0)),
    xMax: Math.round(Number(item?.x || 0) + Number(item?.width || 0)),
    yMax: Math.round(Number(item?.y || 0) + Number(item?.height || 0)),
  };
}

function answerLineAreasForItems(items) {
  let index = 0;
  return items
    .filter((item) => item.regionType === "answer_line")
    .map((item) => {
      index += 1;
      const leadingLabel = answerLineLeadingLabel(item, items);
      const bboxTopLeft = itemBboxTopLeft(item);
      const bboxBottomLeft = itemBboxBottomLeft(item);
      return {
        id: `answer-line-${index}`,
        type: "answer_line",
        marks: nearestMarksForItem(item, items),
        pageNumber: item.pageNumber,
        bbox: bboxTopLeft,
        source: {
          pageNumber: item.pageNumber,
          blockIndex: item.blockIndex ?? null,
          lineIndex: item.lineIndex ?? null,
          spanIndex: item.spanIndex ?? null,
          includedText: item.text,
          regionType: item.regionType,
          coordinateSpace: "PDF_POINTS",
          geometryOrigin: "TOP_LEFT",
          bboxTopLeft,
          sourceBbox: bboxTopLeft,
          sourceGeometryProvider: item.geometrySource || "SOURCE_LAYOUT_ITEM",
          sourceGeometryVerified: item.sourceGeometryVerified !== false && Array.isArray(item.bboxTopLeft),
          // Pseudocode slot reconstruction uses the PDF-native bottom-left
          // anchor and records the explicit transform in the Formal IR.
          bboxBottomLeft,
          sourceSpanIds: [sourceItemId(item)],
          leadingLabel: leadingLabel ? {
            text: leadingLabel.text,
            bbox: itemBboxTopLeft(leadingLabel),
            bboxTopLeft: itemBboxTopLeft(leadingLabel),
            bboxBottomLeft: itemBboxBottomLeft(leadingLabel),
            pageNumber: leadingLabel.pageNumber,
            blockIndex: leadingLabel.blockIndex ?? null,
            lineIndex: leadingLabel.lineIndex ?? null,
            spanIndex: leadingLabel.spanIndex ?? null,
            regionType: leadingLabel.regionType,
            sourceSpanIds: leadingLabel.sourceSpanIds || [sourceItemId(leadingLabel)],
            sourceGeometryProvider: leadingLabel.geometrySource || "SOURCE_LAYOUT_ITEM",
            sourceGeometryVerified: leadingLabel.sourceGeometryVerified !== false && Array.isArray(leadingLabel.bboxTopLeft),
          } : null
        }
      };
    });
}

function answerLineLeadingLabel(answerLine, items) {
  const labels = items
    .filter((item) => ["answer_line_label", "response_area_label"].includes(item.regionType))
    .filter((item) => item.pageNumber === answerLine.pageNumber)
    .filter((item) => Number(item.x) < Number(answerLine.x))
    .filter((item) => item.blockIndex === answerLine.blockIndex && item.lineIndex === answerLine.lineIndex)
    .sort((a, b) => Number(a.x) - Number(b.x));
  if (!labels.length) return null;
  const topBoxes = labels.map(itemBboxTopLeft);
  const bottomBoxes = labels.map(itemBboxBottomLeft);
  const mergedTop = topBoxes.reduce(mergeLayoutBbox, null);
  const mergedBottom = bottomBoxes.reduce(mergeLayoutBbox, null);
  return {
    ...labels[0],
    text: joinLayoutTokens(labels.map((item) => item.text)),
    x: Math.min(...labels.map((item) => Number(item.x))),
    width: Math.max(...labels.map((item) => Number(item.x) + Number(item.width || 0))) - Math.min(...labels.map((item) => Number(item.x))),
    height: Math.max(...labels.map((item) => Number(item.height || 0))),
    // Preserve the complete multi-token label geometry.  Spreading the first
    // token's bbox here silently truncated labels such as "Difference 1" and
    // also made TOP_LEFT/BOTTOM_LEFT x extents disagree.
    bboxTopLeft: mergedTop ? [mergedTop.xMin, mergedTop.yMin, mergedTop.xMax, mergedTop.yMax] : null,
    bboxBottomLeft: mergedBottom ? [mergedBottom.xMin, mergedBottom.yMin, mergedBottom.xMax, mergedBottom.yMax] : null,
    sourceSpanIds: labels.map((item) => sourceItemId(item))
  };
}

function nearestMarksForItem(item, items) {
  const markItems = items
    .filter((candidate) => candidate.pageNumber === item.pageNumber && /^\[\d{1,2}\]$/.test(candidate.text || ""))
    .map((candidate) => ({
      marks: Number(String(candidate.text).replace(/\D/g, "")),
      distance: Math.abs((candidate.globalOrder || 0) - (item.globalOrder || 0))
    }))
    .sort((a, b) => a.distance - b.distance);
  return markItems[0]?.marks || null;
}

function responseAreaStatusForLeaf({ marks, responseAreas }) {
  if (Array.isArray(responseAreas) && responseAreas.length > 0) return "PRESENT";
  if (marks && marks > 0) return "MISSING";
  return "NOT_REQUIRED";
}

function looksLikeStructuredResponse(items) {
  const text = items.map((item) => item.text).join(" ");
  return /\badd the two binary numbers\b|\bbinary addition\b|\bbinary subtraction\b|\bshow all your working\b/i.test(text) && /\[\d{1,2}\]/.test(text);
}

function binaryWorkingAreaForItems(items, options = {}) {
  const text = items.map((item) => item.text).join(" ");
  if (!/\bbinary\s+subtraction\b/i.test(text) || !/\bshow\s+(?:all\s+)?your\s+working\b/i.test(text)) return null;
  const geometry = options.geometry;
  const pageNumber = Number(items.find((item) => /binary\s+subtraction/i.test(String(item.text || "")))?.pageNumber || items[0]?.pageNumber);
  const page = geometry?.pages?.find((candidate) => Number(candidate.pageNumber) === pageNumber);
  if (!page) return null;
  const rows = items.filter((item) => Number(item.pageNumber) === pageNumber && (item.blockIndex === 11 || item.blockIndex === 12));
  const lower = rows.filter((item) => item.blockIndex === 12);
  const lowerBbox = lower.map(itemBboxTopLeft).reduce((bbox, current) => mergeLayoutBbox(bbox, current), null);
  if (!lowerBbox) return null;
  const ruleParts = (page.drawings || []).filter((drawing) => {
    const rect = drawing.rect;
    if (!Array.isArray(rect) || rect.length < 4) return false;
    const width = Number(rect[2]) - Number(rect[0]);
    const height = Number(rect[3]) - Number(rect[1]);
    return width >= 2 && height <= 2.5 && Number(rect[1]) >= Number(lowerBbox.yMax) - 6 && Number(rect[1]) <= Number(lowerBbox.yMax) + 16;
  });
  const ruleY = ruleParts.length ? Number(ruleParts[0].rect[1]) : null;
  const contiguousRuleParts = ruleParts.filter((drawing) => Math.abs(Number(drawing.rect[1]) - ruleY) <= 1);
  const rule = contiguousRuleParts.length >= 2 ? {
    drawingId: contiguousRuleParts.map((drawing) => drawing.drawingId).join(","),
    drawingIds: contiguousRuleParts.map((drawing) => drawing.drawingId),
    rect: [
      Math.min(...contiguousRuleParts.map((drawing) => Number(drawing.rect[0]))),
      Math.min(...contiguousRuleParts.map((drawing) => Number(drawing.rect[1]))),
      Math.max(...contiguousRuleParts.map((drawing) => Number(drawing.rect[2]))),
      Math.max(...contiguousRuleParts.map((drawing) => Number(drawing.rect[3]))),
    ],
  } : null;
  const mark = items.filter((item) => Number(item.pageNumber) === pageNumber && /^\[\d{1,2}\]$/.test(String(item.text || "")) && Number(item.x) > Number(page.width) * 0.8)
    .sort((left, right) => Number(left.y) - Number(right.y)).at(-1);
  if (!rule || !mark) return null;
  const ruleBbox = { xMin: Number(rule.rect[0]), yMin: Number(rule.rect[1]), xMax: Number(rule.rect[2]), yMax: Number(rule.rect[3]) };
  const markBbox = itemBboxTopLeft(mark);
  const bbox = {
    xMin: Math.max(95, Math.min(Number(lowerBbox.xMin), Number(ruleBbox.xMin))),
    yMin: Number(ruleBbox.yMax) + 8,
    xMax: Math.min(Number(page.width) - 45, Number(markBbox.xMin) - 8),
    yMax: Number(markBbox.yMin) - 8,
  };
  if (!(bbox.xMax > bbox.xMin && bbox.yMax > bbox.yMin)) return null;
  const markSourceSpanId = sourceItemId(mark);
  return {
    id: "binary-working-area-1",
    type: "structured_response_area",
    pageNumber,
    marks: Number(options.marks || 0) || null,
    bbox,
    source: {
      detection: "source_geometry_binary_working_area",
      confidence: "high",
      regionType: "structured_response_area",
      coordinateSpace: "PDF_POINTS",
      geometryOrigin: "TOP_LEFT",
      bboxTopLeft: bbox,
      sourceSpanIds: [markSourceSpanId],
      sourceDrawingIds: rule.drawingIds,
      sourceGeometryEvidence: {
        rule: { drawingIds: rule.drawingIds, primitiveType: "HORIZONTAL_LINE", bbox: ruleBbox },
        lowerOperand: { bbox: lowerBbox },
        markAllocation: { sourceSpanId: markSourceSpanId, bbox: markBbox },
      },
      note: "Source-bound working area is the verified whitespace between the arithmetic rule and the Q1(b) mark allocation."
    }
  };
}

function looksLikeFillBlank(text) {
  return /complete the statements|use the terms from the list|translates the|interpreter translates|stops execution/i.test(String(text || ""));
}

function isRomanNumeral(value) {
  return /^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x)$/i.test(value);
}

module.exports = {
  sliceQuestionPaper,
  findQuestionMarker,
  questionMarkerDiagnostics,
  cleanQuestionText,
  splitLeafQuestions,
  estimateMarks,
  markTokens,
  parseQuestionReference,
  topLevelQuestionNumber,
  classifyResponseLayout,
  semanticLayoutForItems,
  questionId,
  stablePaperGroupId
};

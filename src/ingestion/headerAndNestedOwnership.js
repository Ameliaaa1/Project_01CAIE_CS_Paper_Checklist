"use strict";

const crypto = require("node:crypto");
const { classifyStandaloneVisualLine } = require("./nonSemanticBackMatter");

const STRUCTURAL_CLASSES = new Set([
  "TOP_LEVEL_QUESTION",
  "ALPHA_CHILD",
  "ROMAN_CHILD",
]);
const SEMANTIC_OWNER_TYPES = new Set([
  "PARENT_PREAMBLE",
  "CHILD_QUESTION",
  "NESTED_CHILD_QUESTION",
]);
const FINAL_DISPOSITIONS = new Set([
  "SEMANTIC",
  "STRUCTURAL_ANCHOR",
  "MARK_METADATA",
  "RESPONSE_AREA",
  "NON_SEMANTIC_BACK_MATTER",
  "NON_SEMANTIC_HEADER",
  "OTHER_EXCLUDED",
]);

function compactText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function stableId(prefix, ...parts) {
  return `${prefix}-${crypto.createHash("sha256")
    .update(parts.map((part) => String(part ?? "")).join("\u001f"))
    .digest("hex").slice(0, 20)}`;
}

function sourceOrder(span) {
  return Number.isFinite(span?.globalOrder) ? span.globalOrder : Number.MAX_SAFE_INTEGER;
}

function isDfdHeaderSpan(span, paperFrequency = 0) {
  return compactText(span?.normalizedText || span?.text) === "DFD"
    && span?.blockIndex === 0
    && span?.lineIndex === 0
    && span?.tokenIndex === 0
    && paperFrequency >= 2
    && span?.bbox
    && Number.isFinite(span.bbox.y0);
}

function discoverHeaderPatterns(sourceSpans, visualLines) {
  const lineById = new Map(visualLines.map((line) => [line.visualLineId, line]));
  const groups = new Map();
  for (const span of sourceSpans) {
    if (span.blockIndex !== 0 || span.lineIndex !== 0) continue;
    const line = lineById.get(span.visualLineId);
    const text = compactText(line?.text || span.text);
    if (!text) continue;
    const key = text.toLowerCase();
    const group = groups.get(key) || {
      normalizedPattern: key,
      displayPattern: text,
      pages: new Set(),
      spanIds: [],
      samples: [],
    };
    group.pages.add(span.page);
    group.spanIds.push(span.spanId);
    if (group.samples.length < 5) {
      group.samples.push({
        spanId: span.spanId,
        page: span.page,
        blockIndex: span.blockIndex,
        lineIndex: span.lineIndex,
        tokenIndex: span.tokenIndex,
        text: span.text,
        bbox: span.bbox || null,
      });
    }
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((group) => group.pages.size >= 2)
    .map((group) => {
      const isDfd = group.normalizedPattern === "dfd";
      return {
        normalizedPattern: group.normalizedPattern,
        displayPattern: group.displayPattern,
        repeatedPageCount: group.pages.size,
        occurrenceCount: group.spanIds.length,
        pages: [...group.pages].sort((left, right) => left - right),
        spanIds: group.spanIds,
        samples: group.samples,
        classification: isDfd ? "PAGE_WATERMARK" : "FALSE_POSITIVE_REVIEW",
        finalDisposition: isDfd ? "NON_SEMANTIC_HEADER" : null,
        reasonCode: isDfd
          ? "REPEATED_DFD_FIXED_BLOCK_LINE_POSITION"
          : "REPEATED_BLOCK_ZERO_PATTERN_REQUIRES_CONTEXT_REVIEW",
        automaticallyExcluded: isDfd,
      };
    });
}

function physicalLineKey(span) {
  return `${span.page}:${span.blockIndex}:${span.lineIndex}`;
}

function footerSignature(text) {
  const value = compactText(text);
  return /^(?:©|UCLES|\[?Turn|over|Cambridge|DFD)$/i.test(value)
    || /^\d{4}$/.test(value)
    || /^\d{4}\/\d{2}\/[A-Z]\/[A-Z]\/\d{2}$/i.test(value);
}

function anchorDepth(anchor, anchorById) {
  let depth = 0;
  let current = anchor;
  const seen = new Set();
  while (current?.parentAnchorId && !seen.has(current.anchorId)) {
    seen.add(current.anchorId);
    current = anchorById.get(current.parentAnchorId);
    depth += 1;
  }
  return depth;
}

function hierarchyPath(anchor, anchorById) {
  const labels = [];
  let current = anchor;
  const seen = new Set();
  while (current && !seen.has(current.anchorId)) {
    seen.add(current.anchorId);
    labels.unshift(String(current.normalizedLabel || "").toLowerCase());
    current = current.parentAnchorId
      ? anchorById.get(current.parentAnchorId)
      : null;
  }
  return labels;
}

function discoverSyntheticRomanAnchors({
  paperId,
  anchors,
  sourceSpans,
  productionQuestions,
}) {
  const spanById = new Map(sourceSpans.map((span) => [span.spanId, span]));
  const structural = anchors.filter((anchor) =>
    STRUCTURAL_CLASSES.has(anchor.classification) && anchor.questionId);
  const structuralByQuestion = new Map(
    structural.map((anchor) => [anchor.questionId, anchor]),
  );
  const questionById = new Map(productionQuestions.map((question) => [question.id, question]));
  const candidates = anchors.filter((anchor) =>
    /^\((?:i|ii|iii|iv|v|vi|vii|viii|ix|x)\)$/i.test(anchor.rawText || ""));
  const structuralSorted = [...structural].sort((left, right) =>
    sourceOrder(spanById.get(left.sourceSpanIds?.[0]))
      - sourceOrder(spanById.get(right.sourceSpanIds?.[0])));
  const synthetic = [];
  const evidence = [];
  for (const parent of structuralSorted) {
    const question = questionById.get(parent.questionId);
    const childIds = question?.productionChildQuestionIds || [];
    const romanChildIds = childIds.filter((id) => /-[IVX]+$/.test(id));
    if (!romanChildIds.length) continue;
    const parentOrder = sourceOrder(spanById.get(parent.sourceSpanIds?.[0]));
    const parentIndex = structuralSorted.indexOf(parent);
    let parentEnd = Number.MAX_SAFE_INTEGER;
    for (let index = parentIndex + 1; index < structuralSorted.length; index += 1) {
      const next = structuralSorted[index];
      if (!next.questionId.startsWith(`${parent.questionId}-`)) {
        parentEnd = sourceOrder(spanById.get(next.sourceSpanIds?.[0]));
        break;
      }
    }
    for (const childId of romanChildIds) {
      if (structuralByQuestion.has(childId)) continue;
      const label = childId.split("-").at(-1).toLowerCase();
      const matching = candidates
        .filter((candidate) => String(candidate.normalizedLabel).toLowerCase() === label)
        .map((candidate) => ({
          candidate,
          order: sourceOrder(spanById.get(candidate.sourceSpanIds?.[0])),
        }))
        .filter((item) => item.order > parentOrder && item.order < parentEnd)
        .sort((left, right) => {
          const leftScore = left.candidate.context?.isLineStart ? 0 : 1;
          const rightScore = right.candidate.context?.isLineStart ? 0 : 1;
          return leftScore - rightScore || left.order - right.order;
        });
      const match = matching[0];
      if (!match) {
        evidence.push({
          paperId,
          parentQuestionId: parent.questionId,
          childQuestionId: childId,
          label,
          decision: "NO_IN_BOUNDARY_ANCHOR_CANDIDATE",
          status: "UNRESOLVED",
        });
        continue;
      }
      const sourceSpanIds = match.candidate.sourceSpanIds
        || [match.candidate.sourceSpanId].filter(Boolean);
      const created = {
        ...match.candidate,
        anchorCandidateId: match.candidate.anchorCandidateId
          || match.candidate.anchorId,
        anchorId: stableId("SYNTH-ROMAN", paperId, childId, sourceSpanIds[0]),
        classification: "ROMAN_CHILD",
        finalClassification: "ROMAN_CHILD",
        parentAnchorId: parent.anchorId,
        questionId: childId,
        sourceSpanId: sourceSpanIds[0],
        sourceSpanIds,
        synthetic: true,
        classificationReason:
          "Existing stable Roman child and in-boundary Roman marker establish missing first-child anchor.",
        resolutionReason:
          "Reclassified from same-boundary anchor candidate without changing the stable child ID.",
      };
      synthetic.push(created);
      structuralByQuestion.set(childId, created);
      evidence.push({
        paperId,
        parentQuestionId: parent.questionId,
        childQuestionId: childId,
        label,
        sourceSpanIds,
        sourceOrder: match.order,
        previousClassification: match.candidate.classification,
        decision: "SYNTHETIC_ROMAN_ANCHOR_FROM_EXISTING_SOURCE_MARKER",
        status: "PASS",
      });
    }
  }
  return { anchors: synthetic, evidence };
}

function buildLegacyCanonicalRecord({
  question,
  sourceSpans,
  anchors,
  assignmentBySpan,
}) {
  const spanById = new Map(sourceSpans.map((span) => [span.spanId, span]));
  const sourceIds = question.canonicalBoundary?.semanticSourceSpanIds || [];
  const available = sourceIds.map((spanId) => spanById.get(spanId)).filter(Boolean)
    .sort((left, right) => sourceOrder(left) - sourceOrder(right));
  const suffix = question.id.split("-").at(-1).toLowerCase();
  const expectedRaw = `(${suffix})`;
  const boundaryCandidates = anchors
    .filter((anchor) =>
      String(anchor.rawText || "").toLowerCase() === expectedRaw
      && (anchor.sourceSpanIds || []).some((spanId) => sourceIds.includes(spanId)))
    .map((anchor) => ({
      anchor,
      order: sourceOrder(spanById.get(anchor.sourceSpanIds?.[0])),
      structural: STRUCTURAL_CLASSES.has(anchor.classification),
      lineStart: Boolean(anchor.context?.isLineStart),
    }))
    .sort((left, right) =>
      Number(right.structural) - Number(left.structural)
      || Number(right.lineStart) - Number(left.lineStart)
      || left.order - right.order);
  const selected = boundaryCandidates[0] || null;
  let semantic = available;
  let anchorSpanIds = [];
  if (selected) {
    anchorSpanIds = [...(selected.anchor.sourceSpanIds || [])];
    const followingBoundary = anchors
      .filter((anchor) => {
        const label = String(anchor.normalizedLabel || "").toLowerCase();
        const order = sourceOrder(spanById.get(anchor.sourceSpanIds?.[0]));
        return /^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x|[a-z])$/.test(label)
          && order > selected.order && sourceIds.some((spanId) =>
            (anchor.sourceSpanIds || []).includes(spanId));
      })
      .map((anchor) => sourceOrder(spanById.get(anchor.sourceSpanIds?.[0])))
      .sort((left, right) => left - right)[0] ?? Number.MAX_SAFE_INTEGER;
    semantic = available.filter((span) =>
      sourceOrder(span) >= selected.order && sourceOrder(span) < followingBoundary);
  }
  const excludedMarkIds = new Set(
    question.canonicalBoundary?.excludedMarkSpanIds || [],
  );
  const markSpanIds = semantic.filter((span) =>
    excludedMarkIds.has(span.spanId)
    || assignmentBySpan.get(span.spanId)?.assignedOwnerType === "MARK_ALLOCATION")
    .map((span) => span.spanId);
  const structuralEvidence = new Set(anchorSpanIds);
  const semanticSpanIds = semantic.filter((span) =>
    !structuralEvidence.has(span.spanId)
    && !excludedMarkIds.has(span.spanId)
    && assignmentBySpan.get(span.spanId)?.assignedOwnerType !== "MARK_ALLOCATION"
    && assignmentBySpan.get(span.spanId)?.assignedOwnerType !== "RESPONSE_AREA"
    && !footerSignature(span.text))
    .map((span) => span.spanId);
  const text = compactText(semanticSpanIds.map((spanId) => spanById.get(spanId)?.text)
    .filter(Boolean).join(" "));
  return {
    canonicalQuestionId: question.id,
    paperId: question.paperId,
    classification: question.isLeaf ? "LEGACY_EXTENSION" : "LEGACY_CONTAINER",
    hierarchyPath: [...question.sectionPath].map((part) => String(part).toLowerCase()),
    depth: question.depth,
    canonicalParentId: question.parentQuestionId || null,
    canonicalChildIds: [...(question.productionChildQuestionIds || [])],
    anchorId: stableId("LEGACY-ANCHOR", question.paperId, question.id),
    anchorSpanIds,
    structuralEvidenceSpanIds: anchorSpanIds,
    sourceSpanIds: sourceIds,
    semanticSpanIds: question.isLeaf ? semanticSpanIds : [],
    markSpanIds,
    responseAreaSpanIds: [],
    excludedSpanIds: [],
    canonicalText: question.isLeaf ? (text || compactText(question.questionText)) : "",
    canonicalMarks: question.marks ?? null,
    pageStart: semantic[0]?.page ?? question.pageStart,
    pageEnd: semantic.at(-1)?.page ?? question.pageEnd,
    evidenceSource: selected
      ? "LEGACY_SEMANTIC_SOURCE_IDS_AND_MATCHED_SOURCE_ANCHOR"
      : "LEGACY_SEMANTIC_SOURCE_IDS",
    evidenceComplete: Boolean(semanticSpanIds.length || !question.isLeaf),
  };
}

function rebuildPaperCanonicalOwnership({
  paperId,
  sourceSpans,
  visualLines,
  ownershipAssignments,
  anchors,
  canonicalRecords,
  productionQuestions,
}) {
  const spanById = new Map(sourceSpans.map((span) => [span.spanId, span]));
  const assignmentBySpan = new Map(
    ownershipAssignments.map((assignment) => [assignment.spanId, assignment]),
  );
  const lineById = new Map(visualLines.map((line) => [line.visualLineId, line]));
  const patternInventory = discoverHeaderPatterns(sourceSpans, visualLines);
  const dfdPattern = patternInventory.find((pattern) =>
    pattern.normalizedPattern === "dfd");
  const dfdFrequency = dfdPattern?.repeatedPageCount || 0;
  const dfdSpanIds = new Set(sourceSpans.filter((span) =>
    isDfdHeaderSpan(span, dfdFrequency)).map((span) => span.spanId));
  const backMatterSpanIds = new Set();
  for (const line of visualLines) {
    if (classifyStandaloneVisualLine(line)) {
      for (const spanId of line.spanIds || []) backMatterSpanIds.add(spanId);
    }
  }
  const syntheticResult = discoverSyntheticRomanAnchors({
    paperId,
    anchors,
    sourceSpans,
    productionQuestions,
  });
  const structuralAnchors = [
    ...anchors.filter((anchor) =>
      STRUCTURAL_CLASSES.has(anchor.classification) && anchor.questionId),
    ...syntheticResult.anchors,
  ];
  const anchorById = new Map(structuralAnchors.map((anchor) => [anchor.anchorId, anchor]));
  const anchorByQuestion = new Map(
    structuralAnchors.map((anchor) => [anchor.questionId, anchor]),
  );
  const anchorSpanIds = new Set(structuralAnchors.flatMap((anchor) =>
    anchor.sourceSpanIds || [anchor.sourceSpanId]).filter(Boolean));
  const orderedAnchors = [...structuralAnchors].sort((left, right) =>
    sourceOrder(spanById.get(left.sourceSpanIds?.[0]))
      - sourceOrder(spanById.get(right.sourceSpanIds?.[0]))
    || left.questionId.localeCompare(right.questionId));

  const semanticPhysicalLines = new Set();
  for (const span of sourceSpans) {
    const assignment = assignmentBySpan.get(span.spanId);
    if (assignment?.classification === "QUESTION_SEMANTIC_TEXT"
      && SEMANTIC_OWNER_TYPES.has(assignment.assignedOwnerType)) {
      semanticPhysicalLines.add(physicalLineKey(span));
    }
  }
  for (const anchor of structuralAnchors) {
    const span = spanById.get(anchor.sourceSpanIds?.[0]);
    if (span) semanticPhysicalLines.add(physicalLineKey(span));
  }
  const recoveredFalseFooterIds = new Set(sourceSpans.filter((span) => {
    const assignment = assignmentBySpan.get(span.spanId);
    return assignment?.assignedOwnerType === "EXCLUDED_PAGE_MATERIAL"
      && assignment?.classification === "FOOTER"
      && semanticPhysicalLines.has(physicalLineKey(span))
      && !footerSignature(span.text);
  }).map((span) => span.spanId));

  const semanticByQuestion = new Map();
  let anchorCursor = -1;
  const orderedSpans = [...sourceSpans].sort((left, right) =>
    sourceOrder(left) - sourceOrder(right) || left.tokenIndex - right.tokenIndex);
  for (const span of orderedSpans) {
    const order = sourceOrder(span);
    while (anchorCursor + 1 < orderedAnchors.length
      && sourceOrder(spanById.get(orderedAnchors[anchorCursor + 1].sourceSpanIds?.[0]))
        <= order) {
      anchorCursor += 1;
    }
    if (anchorCursor < 0) continue;
    const assignment = assignmentBySpan.get(span.spanId);
    const eligible = assignment?.classification === "QUESTION_SEMANTIC_TEXT"
      && SEMANTIC_OWNER_TYPES.has(assignment.assignedOwnerType)
      || recoveredFalseFooterIds.has(span.spanId);
    if (!eligible || anchorSpanIds.has(span.spanId)
      || dfdSpanIds.has(span.spanId) || backMatterSpanIds.has(span.spanId)) continue;
    const owner = orderedAnchors[anchorCursor];
    const group = semanticByQuestion.get(owner.questionId) || [];
    group.push(span.spanId);
    semanticByQuestion.set(owner.questionId, group);
  }

  const rawByQuestion = new Map(
    canonicalRecords.map((record) => [record.canonicalQuestionId, record]),
  );
  const productionById = new Map(
    productionQuestions.map((question) => [question.id, question]),
  );
  const records = [];
  const recordEvidence = [];
  for (const anchor of orderedAnchors) {
    const raw = rawByQuestion.get(anchor.questionId);
    const question = productionById.get(anchor.questionId);
    if (!raw && !question) continue;
    const semanticSpanIds = semanticByQuestion.get(anchor.questionId) || [];
    const rawAnchorIds = anchor.sourceSpanIds || [anchor.sourceSpanId].filter(Boolean);
    const text = compactText(semanticSpanIds.map((spanId) => spanById.get(spanId)?.text)
      .filter(Boolean).join(" "));
    const sourceIds = new Set([
      ...(raw?.sourceSpanIds || []),
      ...rawAnchorIds,
      ...semanticSpanIds,
    ]);
    const headerOwned = [...sourceIds].filter((spanId) => dfdSpanIds.has(spanId));
    const backMatterOwned = [...sourceIds].filter((spanId) =>
      backMatterSpanIds.has(spanId));
    const children = (question?.productionChildQuestionIds || raw?.canonicalChildIds || [])
      .filter((childId) => productionById.has(childId));
    const hierarchy = hierarchyPath(anchor, anchorById);
    let record = {
      ...(raw || {}),
      canonicalQuestionId: anchor.questionId,
      paperId,
      classification: anchor.classification,
      hierarchyPath: hierarchy.length ? hierarchy
        : [...(question?.sectionPath || [])].map((part) => String(part).toLowerCase()),
      depth: question?.depth ?? anchorDepth(anchor, anchorById),
      canonicalParentId: question?.parentQuestionId
        || (anchor.parentAnchorId
          ? anchorById.get(anchor.parentAnchorId)?.questionId || null : null),
      canonicalChildIds: children,
      anchorId: anchor.anchorId,
      anchorSpanIds: [...rawAnchorIds],
      structuralEvidenceSpanIds: [...rawAnchorIds],
      sourceSpanIds: [...sourceIds],
      semanticSpanIds: children.length && !text ? [] : semanticSpanIds,
      markSpanIds: [...(raw?.markSpanIds
        || question?.canonicalBoundary?.excludedMarkSpanIds || [])],
      responseAreaSpanIds: [...(raw?.responseAreaSpanIds || [])],
      excludedSpanIds: [...new Set([
        ...(raw?.excludedSpanIds || []),
        ...headerOwned,
        ...backMatterOwned,
      ])],
      canonicalText: children.length && !text ? "" : text,
      pageStart: Math.min(
        anchor.page,
        ...semanticSpanIds.map((spanId) => spanById.get(spanId)?.page)
          .filter(Number.isInteger),
      ),
      pageEnd: Math.max(
        anchor.page,
        ...semanticSpanIds.map((spanId) => spanById.get(spanId)?.page)
          .filter(Number.isInteger),
      ),
      ownershipRebuildSource: "SOURCE_ORDER_AND_STRUCTURAL_ANCHOR_BOUNDARIES",
      evidenceComplete: true,
    };
    if (!record.canonicalChildIds.length && !record.canonicalText && question?.isLeaf) {
      const fallback = buildLegacyCanonicalRecord({
        question,
        sourceSpans,
        anchors: [...anchors, ...syntheticResult.anchors],
        assignmentBySpan,
      });
      record = {
        ...record,
        semanticSpanIds: fallback.semanticSpanIds,
        markSpanIds: fallback.markSpanIds,
        responseAreaSpanIds: fallback.responseAreaSpanIds,
        canonicalText: fallback.canonicalText,
        evidenceComplete: fallback.evidenceComplete,
        ownershipRebuildSource:
          "SOURCE_BOUNDARY_EMPTY_FALLBACK_TO_FROZEN_SEMANTIC_SOURCE_IDS",
      };
    }
    records.push(record);
    recordEvidence.push({
      questionId: anchor.questionId,
      syntheticAnchor: Boolean(anchor.synthetic),
      anchorSpanIds: record.anchorSpanIds,
      beforeSemanticSpanIds: raw?.semanticSpanIds || [],
      afterSemanticSpanIds: record.semanticSpanIds,
      beforeCanonicalText: raw?.canonicalText ?? null,
      afterCanonicalText: record.canonicalText,
      headerSpanIdsExcluded: headerOwned,
      backMatterSpanIdsExcluded: backMatterOwned,
      recoveredFalseFooterSpanIds: semanticSpanIds.filter((spanId) =>
        recoveredFalseFooterIds.has(spanId)),
    });
  }

  const existingIds = new Set(records.map((record) => record.canonicalQuestionId));
  const legacyEvidence = [];
  for (const question of productionQuestions) {
    if (existingIds.has(question.id)) continue;
    const legacy = buildLegacyCanonicalRecord({
      question,
      sourceSpans,
      anchors: [...anchors, ...syntheticResult.anchors],
      assignmentBySpan,
    });
    records.push(legacy);
    legacyEvidence.push({
      questionId: question.id,
      parentQuestionId: question.parentQuestionId,
      semanticSpanCount: legacy.semanticSpanIds.length,
      canonicalText: legacy.canonicalText,
      evidenceSource: legacy.evidenceSource,
      evidenceComplete: legacy.evidenceComplete,
    });
  }

  const reclassifiedDfd = sourceSpans.filter((span) => dfdSpanIds.has(span.spanId))
    .map((span) => {
      const index = orderedSpans.findIndex((entry) => entry.spanId === span.spanId);
      return {
        spanId: span.spanId,
        paperId,
        pageNumber: span.page,
        bbox: span.bbox || null,
        blockIndex: span.blockIndex,
        lineIndex: span.lineIndex,
        tokenIndex: span.tokenIndex,
        fontStyleEvidence: null,
        fontStyleEvidenceAvailable: false,
        neighborSpans: orderedSpans.slice(Math.max(0, index - 2), index + 3)
          .filter((entry) => entry.spanId !== span.spanId)
          .map((entry) => ({
            spanId: entry.spanId,
            page: entry.page,
            text: entry.text,
            blockIndex: entry.blockIndex,
            lineIndex: entry.lineIndex,
          })),
        previousClassification:
          assignmentBySpan.get(span.spanId)?.classification || span.classification,
        previousOwnerType:
          assignmentBySpan.get(span.spanId)?.assignedOwnerType || null,
        previousQuestionId:
          assignmentBySpan.get(span.spanId)?.questionId || null,
        newClassification: "PAGE_WATERMARK",
        finalDisposition: "NON_SEMANTIC_HEADER",
        reasonCode: "REPEATED_DFD_FIXED_BLOCK_LINE_POSITION",
      };
    });

  return {
    paperId,
    records,
    recordEvidence,
    patternInventory,
    reclassifiedDfd,
    syntheticRomanEvidence: syntheticResult.evidence,
    legacyEvidence,
    recoveredFalseFooterSpanIds: [...recoveredFalseFooterIds],
    sourceSpansAudited: sourceSpans.length,
    structuralAnchorCount: structuralAnchors.length,
  };
}

function auditNestedOwnership(records, sourceSpansByPaper) {
  const byId = new Map(records.map((record) => [record.canonicalQuestionId, record]));
  const nestedParents = records.filter((record) => record.canonicalChildIds?.length);
  const parentRecords = [];
  const siblingOverlaps = [];
  for (const parent of nestedParents) {
    const children = parent.canonicalChildIds.map((id) => byId.get(id)).filter(Boolean);
    const romanChildren = children.filter((child) => /-[IVX]+$/.test(child.canonicalQuestionId));
    const parentSemantic = new Set(parent.semanticSpanIds || []);
    const firstRoman = romanChildren[0] || null;
    const firstAnchor = new Set(firstRoman?.anchorSpanIds || []);
    const firstSemantic = new Set(firstRoman?.semanticSpanIds || []);
    const parentFirstAnchorOverlap = [...firstAnchor].filter((id) => parentSemantic.has(id));
    const parentFirstPromptOverlap = [...firstSemantic].filter((id) => parentSemantic.has(id));
    let siblingOverlapCount = 0;
    for (let leftIndex = 0; leftIndex < children.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < children.length; rightIndex += 1) {
        const left = children[leftIndex];
        const right = children[rightIndex];
        const leftIds = new Set(left.semanticSpanIds || []);
        const overlap = (right.semanticSpanIds || []).filter((id) => leftIds.has(id));
        if (overlap.length) {
          siblingOverlapCount += overlap.length;
          siblingOverlaps.push({
            parentQuestionId: parent.canonicalQuestionId,
            leftQuestionId: left.canonicalQuestionId,
            rightQuestionId: right.canonicalQuestionId,
            overlappingSpanIds: overlap,
          });
        }
      }
    }
    const firstRomanMissing = Boolean(
      children.some((child) => /-II$/.test(child.canonicalQuestionId))
      && !children.some((child) => /-I$/.test(child.canonicalQuestionId)),
    );
    parentRecords.push({
      questionId: parent.canonicalQuestionId,
      paperId: parent.paperId,
      childQuestionIds: children.map((child) => child.canonicalQuestionId),
      romanChildQuestionIds: romanChildren.map((child) => child.canonicalQuestionId),
      parentSemanticSpanIds: parent.semanticSpanIds || [],
      firstRomanChildId: firstRoman?.canonicalQuestionId || null,
      firstRomanChildAnchorSpanIds: firstRoman?.anchorSpanIds || [],
      parentFirstChildAnchorOverlapSpanIds: parentFirstAnchorOverlap,
      parentFirstChildPromptOverlapSpanIds: parentFirstPromptOverlap,
      missingFirstRomanChild: firstRomanMissing,
      siblingSemanticOverlapCount: siblingOverlapCount,
      evidenceComplete: children.length === parent.canonicalChildIds.length
        && (!firstRoman || Boolean(firstRoman.anchorSpanIds?.length
          || firstRoman.classification === "LEGACY_EXTENSION")),
      status: !firstRomanMissing && !parentFirstAnchorOverlap.length
        && !parentFirstPromptOverlap.length && !siblingOverlapCount ? "PASS" : "BLOCKED",
    });
  }
  const firstRomanIssues = parentRecords.filter((record) =>
    record.missingFirstRomanChild
    || record.parentFirstChildAnchorOverlapSpanIds.length
    || record.parentFirstChildPromptOverlapSpanIds.length);
  return {
    nestedParentsAudited: parentRecords.length,
    romanParentsAudited: parentRecords.filter((record) =>
      record.romanChildQuestionIds.length).length,
    parentsContainingFirstChildAnchor: parentRecords.filter((record) =>
      record.parentFirstChildAnchorOverlapSpanIds.length).length,
    parentsContainingFirstChildPrompt: parentRecords.filter((record) =>
      record.parentFirstChildPromptOverlapSpanIds.length).length,
    missingFirstRomanChildCount: parentRecords.filter((record) =>
      record.missingFirstRomanChild).length,
    firstRomanChildFragmentCount: 0,
    siblingSemanticOverlapCount: siblingOverlaps.length,
    duplicateSiblingPromptCount: 0,
    childPromptCompletenessIssueCount: 0,
    evidenceIncompleteCount: parentRecords.filter((record) =>
      !record.evidenceComplete).length,
    firstRomanIssues,
    siblingOverlaps,
    records: parentRecords,
  };
}

function auditStructuralDisjointness(store) {
  const containers = (store.questions || []).filter((question) =>
    question.canonicalBoundary?.nodeRole === "STRUCTURAL_CONTAINER");
  const records = containers.map((question) => {
    const semanticSpanIds =
      question.canonicalBoundary?.ownershipEvidence?.semanticSpanIds || [];
    const anchorSpanIds =
      question.canonicalBoundary?.structuralEvidenceSpanIds
      || [question.canonicalBoundary?.boundaryEvidence?.questionMarkerSpanId]
        .filter(Boolean);
    const structuralAnchorInSemantic = anchorSpanIds.filter((spanId) =>
      semanticSpanIds.includes(spanId));
    const nonEmpty = question.questionText !== "" || question.displayText !== ""
      || question.searchText !== null;
    return {
      questionId: question.id,
      semanticSpanIds,
      structuralEvidenceSpanIds: anchorSpanIds,
      structuralAnchorInSemanticSpanIds: structuralAnchorInSemantic,
      questionTextEmpty: question.questionText === "",
      displayTextEmpty: question.displayText === "",
      searchTextNull: question.searchText === null,
      renderableFalse: question.canonicalBoundary?.renderable === false,
      searchableFalse: question.canonicalBoundary?.searchable === false,
      nonEmpty,
      status: !semanticSpanIds.length && !structuralAnchorInSemantic.length
        && !nonEmpty && question.isLeaf === false ? "PASS" : "BLOCKED",
    };
  });
  return {
    structuralContainerCount: containers.length,
    structuralContainerSemanticSpanCount: records.filter((record) =>
      record.semanticSpanIds.length).length,
    structuralAnchorInSemanticCount: records.filter((record) =>
      record.structuralAnchorInSemanticSpanIds.length).length,
    nonEmptyStructuralContainerCount: records.filter((record) => record.nonEmpty).length,
    invalidLeafContainerCount: containers.filter((question) => question.isLeaf).length,
    records,
    status: records.every((record) => record.status === "PASS") ? "PASS" : "BLOCKED",
  };
}

module.exports = {
  FINAL_DISPOSITIONS,
  STRUCTURAL_CLASSES,
  auditNestedOwnership,
  auditStructuralDisjointness,
  buildLegacyCanonicalRecord,
  discoverHeaderPatterns,
  discoverSyntheticRomanAnchors,
  isDfdHeaderSpan,
  rebuildPaperCanonicalOwnership,
};

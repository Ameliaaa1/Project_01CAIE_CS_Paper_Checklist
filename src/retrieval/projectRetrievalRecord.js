"use strict";

const SESSION = { "F/M": "FM", "M/J": "MJ", "O/N": "ON" };
const SHA256 = /^[0-9a-f]{64}$/;
const PRESERVE_NODES = new Set(["TABLE", "TABLE_CELL", "LIST", "PSEUDOCODE_AST", "VISUAL_SEMANTIC_REGION", "PSEUDOCODE_FIXED_LINE"]);

function uniquePages(pages) {
  if (!Array.isArray(pages) || pages.some(page => !Number.isInteger(page) || page < 1)) {
    throw new Error("Invalid physical PDF page references");
  }
  return [...new Set(pages)].sort((left, right) => left - right);
}

function sourceReference(reference, physicalPages) {
  const pages = uniquePages(physicalPages);
  return {
    paperId: reference.paperId,
    storageKey: reference.storageKey,
    url: reference.originalPdfUrl ?? reference.url,
    pages,
    pageStart: pages[0] ?? null,
    pageEnd: pages.at(-1) ?? null,
    fileHash: reference.fileHash,
  };
}

function flowText(items, byNode) {
  return (items || []).flatMap(item => {
    if (item.parts) return [flowText(item.parts, byNode)];
    if (item.type === "response") return [];
    if (item.type === "table") {
      return (byNode.get(item.nodeId)?.rows || []).map(row => row.cells.map(cell => cell.text).join(" | "));
    }
    if (item.type === "codeEditor") return (byNode.get(item.nodeId)?.orderedLines || []).map(line => line.text);
    if (item.type === "arithmetic") {
      const node = byNode.get(item.nodeId);
      return [node?.operandA ?? node?.leftOperand, node && [node.operator, node.operandB ?? node.rightOperand].filter(Boolean).join(" ")];
    }
    if (item.type === "heading" || item.type === "groupHeading") return [item.label];
    if (item.type === "list") return item.items.map(row => `• ${row.text}`);
    return item.text ? [item.text] : [];
  }).filter(Boolean).join("\n");
}

function bboxList(value) {
  return Array.isArray(value) ? value : value && [value.xMin, value.yMin, value.xMax, value.yMax];
}

function assetGroups(nodes, qpReference) {
  const groups = { imageReferences: [], tableReferences: [], diagramReferences: [] };
  for (const node of nodes) {
    const table = node.projectionRole === "SOURCE_GRID";
    const figure = node.projectionRole === "NATIVE_PRINTED_FIGURE";
    if (!table && !figure) continue;
    const bbox = bboxList(node.sourceBbox);
    const page = node.sourcePageNumbers?.[0];
    if (!Number.isInteger(page) || page < 1 || bbox?.length !== 4 ||
        !bbox.every(Number.isFinite) || bbox[2] <= bbox[0] || bbox[3] <= bbox[1] ||
        node.sourcePdfSha256 !== qpReference.fileHash) {
      throw new Error(`Unverified native question asset: ${node.nodeId}`);
    }
    const asset = { assetId: node.nodeId, sourcePage: page, bbox, sourceHash: node.sourcePdfSha256 };
    if (table) groups.tableReferences.push(asset);
    else if (/image|photograph|illustration/i.test(node.semanticKind || "")) groups.imageReferences.push(asset);
    else groups.diagramReferences.push(asset);
  }
  return { ...groups, ocrTextRelationship: "SUPPLEMENTAL_NEVER_REPLACES_CANONICAL_TEXT" };
}

function structureClosure(nodes, flow) {
  const byId = new Map(nodes.map(node => [node.nodeId, node]));
  const included = new Set();
  const visitNode = id => {
    const node = byId.get(id);
    if (!node || included.has(id)) return;
    included.add(id);
    for (const child of node.childNodeIds || []) visitNode(child);
  };
  const visitFlow = items => {
    for (const item of items || []) {
      visitNode(item.nodeId);
      visitFlow(item.parts);
    }
  };
  for (const node of nodes) {
    if (PRESERVE_NODES.has(node.nodeType)) visitNode(node.nodeId);
  }
  visitFlow(flow.preRelease);
  visitFlow(flow.question);
  return nodes.filter(node => included.has(node.nodeId));
}

function bindContextSources(question, leaf) {
  const dependency = leaf.contextDependency;
  if (!dependency) return [];
  if (dependency.kind === "PRE_RELEASE_SECTION") {
    const pre = question.preReleaseContext;
    if (!pre?.text || !pre.sourcePages.length || !pre.sourceSpanIds.length || !dependency.taskNumbers.length ||
        !dependency.taskNumbers.every(number => pre.taskNumbers.includes(number))) return null;
    return [{
      id: "PRE_RELEASE", scopeId: question.questionId, text: pre.text,
      pages: uniquePages(pre.sourcePages), sourceSpanIds: pre.sourceSpanIds,
    }];
  }
  if (dependency.kind !== "EARLIER_LEAF" || !dependency.sources.length) return null;
  const current = question.children.indexOf(leaf);
  const bound = [];
  for (const source of dependency.sources) {
    const earlier = question.children.slice(0, current).find(item => item.id === source.leafQuestionId);
    if (!earlier?.questionText || !source.sourceSpanIds.length || !earlier.sourcePages.length) return null;
    const ids = new Set(earlier.questionSourceTrace.map(trace =>
      [trace.page, trace.blockIndex, trace.lineIndex, trace.spanIndex, trace.tokenIndex].join(":")));
    if (!source.sourceSpanIds.every(id => ids.has(id))) return null;
    bound.push({
      id: earlier.id, scopeId: earlier.id, text: earlier.questionText,
      pages: uniquePages(earlier.sourcePages), sourceSpanIds: source.sourceSpanIds,
    });
  }
  return bound;
}

function projectRetrievalRecord(question, alignment, canonical) {
  const qp = question.sourceTrace.questionPaper;
  const expectedMs = question.sourceTrace.markScheme;
  if (question.questionId !== alignment.questionId ||
      expectedMs.fileHash !== alignment.source.fileHash ||
      expectedMs.paperId !== alignment.source.paperId ||
      expectedMs.storageKey !== alignment.source.storageKey ||
      expectedMs.originalPdfUrl !== alignment.source.url ||
      !SHA256.test(question.sourceFormalSemanticIrHash)) {
    throw new Error(`R5 question/MS source identity mismatch: ${question.questionId}`);
  }
  const paper = question.paper;
  const structures = structureClosure(question.structures, question.renderedFlow);
  const byNode = new Map(question.structures.map(node => [node.nodeId, node]));
  const scopes = new Map(alignment.scopes.map(scope => [scope.questionId, scope]));
  const assessed = question.children.length ? question.children : [{ id: question.questionId, marks: question.marks.declared }];
  if (scopes.size !== assessed.length || assessed.some(leaf => scopes.get(leaf.id)?.marks !== leaf.marks)) {
    throw new Error(`MS overlay does not cover the frozen assessed scopes: ${question.questionId}`);
  }
  const schemeEntries = new Map();
  for (const scope of alignment.scopes) {
    for (const entry of scope.entries || []) {
      if (!entry.id || !Array.isArray(entry.answerText) || !entry.answerText.length || !entry.sourcePages.length) {
        throw new Error(`Invalid native Mark Scheme entry: ${question.questionId}`);
      }
      schemeEntries.set(entry.id, entry);
    }
  }
  const pages = uniquePages([...schemeEntries.values()].flatMap(entry => entry.sourcePages));
  const expectedPages = uniquePages(alignment.source.pages);
  if (pages.length !== expectedPages.length || pages.some((page, index) => page !== expectedPages[index])) {
    throw new Error(`MS projected citations differ from aligned entry pages: ${question.questionId}`);
  }
  const sourceReferences = {
    questionPaper: sourceReference(qp, [...qp.sourcePages, ...(question.preReleaseContext?.sourcePages || [])]),
    markScheme: sourceReference(alignment.source, pages),
  };
  const questionText = [
    flowText(question.renderedFlow.preRelease, byNode),
    flowText(question.renderedFlow.question, byNode),
  ].filter(Boolean).join("\n\n") || question.parent.text;
  const markSchemeText = [...schemeEntries.values()].map(entry =>
    [entry.printedReference, ...entry.answerText].filter(Boolean).join("\n")).join("\n\n") || null;
  return {
    contractVersion: "RAG-RETRIEVAL-RECORD-1.0",
    identity: {
      questionId: question.questionId, paperId: paper.id, syllabusId: paper.syllabusId,
      syllabusCode: paper.syllabus, year: paper.year, session: SESSION[paper.session],
      component: paper.component, questionReference: String(question.questionNumber),
    },
    content: {
      questionText,
      subQuestionStructure: [{
        kind: "QUESTION", questionId: question.questionId, printedReference: String(question.questionNumber),
        marks: question.marks.declared, physicalPages: sourceReferences.questionPaper.pages,
        formalIrSha256: question.sourceFormalSemanticIrHash, prompt: question.parent.text,
        parentTextPages: uniquePages(question.parent.sourcePages || []),
        semanticNodes: structures, renderedFlow: question.renderedFlow, msStatus: alignment.status,
        markScheme: question.children.length ? null : scopes.get(question.questionId),
      }, ...question.children.map(leaf => ({
        kind: "LEAF", questionId: leaf.id, printedReference: leaf.label, hierarchyPath: leaf.hierarchyPath,
        marks: leaf.marks, physicalPages: uniquePages(leaf.sourcePages), prompt: leaf.questionText,
        context: leaf.contextText, contextDependency: leaf.contextDependency || null,
        contextSources: bindContextSources(question, leaf), markScheme: scopes.get(leaf.id),
      }))],
      markSchemeText,
      language: "en",
    },
    metadata: {
      topic: null, knowledgePoints: [], difficulty: null, questionType: null,
      enrichmentStatus: "NOT_AVAILABLE_IN_CANONICAL_SOURCE",
    },
    sourceReferences,
    multimodal: assetGroups(structures, qp),
    provenance: {
      canonicalSourcePath: canonical.path, canonicalSourceSha256: canonical.sha256,
      canonicalRecordId: question.questionId, derivationMode: "READ_ONLY_DETERMINISTIC_PROJECTION",
    },
  };
}

module.exports = { projectRetrievalRecord };

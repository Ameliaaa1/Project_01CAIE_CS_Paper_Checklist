#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');

const [repository, index, output, leafCount = "4827"] = process.argv.slice(2);
if (!repository || !index || !output) {
  throw new Error('Usage: node scripts/gate1-r2-audit/boundaries.js <repo-root> <candidate-index> <new-audit-json> [expected-child-leaf-count]');
}
const root = path.resolve(repository);
const expectedChildLeafCount = Number(leafCount);
if (!(Number.isInteger(expectedChildLeafCount) && expectedChildLeafCount > 0)) throw new Error('Invalid expected child-leaf count');
const { extractPdfGeometry } = require(path.join(root, 'src/ingestion/pdfGeometry'));
const { sliceQuestionPaper } = require(path.join(root, 'src/ingestion/questionSlicer'));
const sourceId = item => [item.pageNumber ?? item.page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].join(':');
const pageOf = item => item.pageNumber ?? item.page;
const bbox = item => item.bboxTopLeft || [item.bbox.xMin, item.bbox.yMin, item.bbox.xMax, item.bbox.yMax];
const xOf = item => bbox(item)[0];
const yOf = item => (bbox(item)[1] + bbox(item)[3]) / 2;
const loc = item => ({ page: pageOf(item), sourceId: sourceId(item), text: item.text, bbox: bbox(item) });
const reBracket = /^\[\d{1,2}\]$/;
const reAllocations = /\[\d{1,2}\]/g;
const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
const visualCompare = (a, b) => pageOf(a) - pageOf(b) || yOf(a) - yOf(b) || xOf(a) - xOf(b);
const sourceCompare = (a, b) => a.globalOrder - b.globalOrder;
const countValue = (arr, value) => arr.filter(x => x === value).length;
const traceFor = blocks => (blocks || []).flatMap(block => block.sourceTrace || []);
const sectionSuffix = /(?:^|\s)(Section [A-Z])$/i;
const markerAt = (leaf, question) => leaf.hierarchyLabels?.subpart?.sourceSpanIds?.[0]
  || leaf.hierarchyLabels?.part?.sourceSpanIds?.[0] || question.marker.sourceSpanId;
const immediatePartBoundary = (leaf, next) => {
  if (!next) return null;
  return leaf.hierarchyLabels?.part?.sourceSpanIds?.[0] !== next.hierarchyLabels?.part?.sourceSpanIds?.[0]
    ? next.hierarchyLabels?.part?.sourceSpanIds?.[0] ?? markerAt(next)
    : markerAt(next);
};

function linesFrom(items) {
  const rows = new Map();
  for (const item of items) {
    const lineId = [pageOf(item), item.blockIndex, item.lineIndex].join(':');
    const row = rows.get(lineId) || [];
    row.push(item);
    rows.set(lineId, row);
  }
  return [...rows.values()].map(row => row.sort((a, b) => xOf(a) - xOf(b)))
    .sort((a, b) => visualCompare(a[0], b[0]));
}

function itemGeometryFrom(g) {
  return g.pages.flatMap(page => page.items.map(item => ({
    ...item, pageWidth: page.width,
    markTrack: xOf(item) >= 0.82 * page.width,
  })));
}

function bulletsForBlocks(text, blocks, owner, nativeById) {
  const normalized = normalize(text);
  const records = [];
  for (const block of blocks || []) {
    if (block.type !== 'list' || !block.itemEvidence?.length) continue;
    const first = block.itemEvidence[0];
    const marker = (first.sourceTrace || []).map(item => nativeById.get(sourceId(item)))
      .find(item => item && /^[•●○▪]$/.test(item.text));
    if (!marker) continue;
    const entry = normalize(first.text);
    if (!entry) continue;
    const offset = normalized.indexOf(entry);
    if (offset < 0) continue;
    const preceding = normalized.slice(0, offset).trimEnd();
    if (preceding.endsWith(marker.text)) continue;
    records.push({ owner, marker: loc(marker), listItem: entry, renderedPreceding: preceding.slice(-100), evidenceKind: 'NATIVE_LIST_MARKER_ABSENT_IMMEDIATELY_BEFORE_MATCHING_FIRST_ITEM_IN_FLAT_TEXT' });
  }
  return records;
}

function checkQuestion(candidate, question, geometry, nativeById, widths, nextQuestion) {
  const { questionId, paperId } = candidate;
  const questionIdentity = { paperId, questionId };
  const events = { sectionTrailers: [], nonRightBracketRemovals: [], omittedLayoutBracketTokens: [],
    postMarkIntro: [], additionalPostMarkText: [], missingFirstListBullet: [] };
  const nativeLeaves = question.leafQuestions;
  const children = candidate.children.length ? candidate.children : [null];
  events.missingFirstListBullet.push(...bulletsForBlocks(candidate.parent.text, candidate.parent.layoutBlocks, questionId, nativeById));
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const leaf = nativeLeaves.find(item => item.id === child?.id) || nativeLeaves[i];
    if (!leaf) continue;
    const leafId = child?.id ?? leaf.id;
    const text = child?.questionText ?? candidate.parent.text;
    const scope = { ...questionIdentity, leafId };
    const leafStart = nativeById.get(markerAt(leaf, question));
    const leafEnd = nativeById.get(immediatePartBoundary(leaf, nativeLeaves[i + 1])
      || nextQuestion?.marker.sourceSpanId);
    if (!leafStart) continue;
    const leafItems = geometry.filter(t => t.globalOrder >= leafStart.globalOrder
      && (leafEnd ? t.globalOrder < leafEnd.globalOrder : pageOf(t) <= leaf.pageEnd)
      && t.sourceGeometryVerified && ['content', 'answer_line'].includes(t.regionType));
    const leafContent = leafItems.filter(item => item.regionType === 'content');
    const layout = child?.layoutBlocks ?? candidate.parent.layoutBlocks;
    if (child) events.missingFirstListBullet.push(
      ...bulletsForBlocks(text, layout, leafId, nativeById));
    const traceIds = new Set((child?.questionSourceTrace || traceFor(layout)).map(sourceId));
    const heading = text.match(sectionSuffix)?.[1];
    if (heading) {
      const lines = linesFrom(leafContent);
      const sourceLine = lines.at(-1);
      const sourceText = normalize(sourceLine?.map(t => t.text).join(' '));
      const nextMarker = nativeById.get(nextQuestion?.marker.sourceSpanId);
      const sourceHeading = sourceText.toLowerCase() === heading.toLowerCase();
      events.sectionTrailers.push({ ...scope, heading,
        source: sourceHeading ? sourceLine.map(loc) : null,
        sourcePages: child?.sourcePages ?? candidate.parent.sourcePages,
        nextQuestionId: nextQuestion?.id ?? null,
        nextQuestionMarker: nextMarker ? loc(nextMarker) : null,
        geometryConfirmsIsolatedHeading: Boolean(sourceHeading),
        sourceImmediatelyPrecedesNextQuestion: Boolean(sourceHeading && nextMarker && pageOf(sourceLine[0]) === pageOf(nextMarker)
          && visualizeSeparation(sourceLine, nextMarker)) });
    }

    const nativeBrackets = leafContent.filter(t => reBracket.test(t.text));
    const displayed = text.match(reAllocations) || [];
    const removed = (child?.textNormalization ?? leaf.textNormalization)?.removedMarkAllocations || [];
    const nativeNonRight = nativeBrackets.filter(t => !t.markTrack);
    const rightTrack = nativeBrackets.filter(t => t.markTrack);
    const byValue = new Map();
    for (const token of nativeNonRight) byValue.set(token.text, [...(byValue.get(token.text) || []), token]);
    for (const [value, tokens] of byValue) {
      const loss = tokens.length - countValue(displayed, value);
      if (loss <= 0) continue;
      const rightCount = rightTrack.filter(t => t.text === value).length;
      const removedCount = countValue(removed, value);
      const blockEvidence = tokens.some(token => leafContent.some(other => other !== token
        && pageOf(other) === pageOf(token) && Math.abs(yOf(other) - yOf(token)) < 3
        && (other.blockIndex === token.blockIndex || reBracket.test(other.text))
        && !other.markTrack));
      if (removedCount > rightCount && blockEvidence) {
        events.nonRightBracketRemovals.push({ ...scope, value, count: Math.min(loss, removedCount - rightCount),
          source: tokens.map(loc), rightTrack: rightTrack.filter(t => t.text === value).map(loc),
          leafOwnedMarks: leaf.marks, removedCount, displayedCount: countValue(displayed, value),
          evidenceKind: 'NATIVE_INLINE_OR_TABLE_TOKEN_LOST_FROM_SERIALIZED_TEXT_WHEN_REMOVED_COUNT_EXCEEDS_RIGHT_TRACK' });
      }
    }
    for (const token of nativeNonRight) {
      if (traceIds.has(sourceId(token))) continue;
      const row = leafContent.filter(other => other !== token && pageOf(other) === pageOf(token)
        && Math.abs(yOf(other) - yOf(token)) < 3 && !other.markTrack);
      if (!row.some(other => traceIds.has(sourceId(other)))) continue;
      const inlineOrTable = row.some(other => reBracket.test(other.text)
        || (other.blockIndex === token.blockIndex && Math.abs(xOf(other) - xOf(token)) <= 45));
      if (!inlineOrTable) continue;
      events.omittedLayoutBracketTokens.push({ ...scope, source: loc(token), sourcePageWidth: widths.get(pageOf(token)),
        evidenceKind: 'NATIVE_NON_RIGHT_BRACKET_ABSENT_FROM_LAYOUT_TRACE_WITH_SAME_ROW_CONTENT_RETAINED' });
    }
    const nextChild = candidate.children[i + 1];
    if (nextChild && rightTrack.length === 1 && Number(rightTrack[0].text.slice(1, -1)) === leaf.marks) {
      const mark = rightTrack[0];
      const responseBefore = leafItems.some(t => t.regionType === 'answer_line' && (pageOf(t) < pageOf(mark)
        || (pageOf(t) === pageOf(mark) && yOf(t) <= yOf(mark) + 3)))
        || child.responseAreas?.some(area => ["choice_area", "structured_response_area"].includes(area.type) && area.pageNumber === pageOf(mark));
      if (!responseBefore) continue;
      const nativeTrailing = leafContent.filter(t => t !== mark && traceIds.has(sourceId(t))
        && (pageOf(t) > pageOf(mark) || (pageOf(t) === pageOf(mark) && bbox(t)[1] >= bbox(mark)[3] - 1)));
      if (nativeTrailing.length < 5) continue;
      const trailingText = normalize(linesFrom(nativeTrailing).map(line => line.map(t => t.text).join(' ')).join(' '));
      if (sectionSuffix.test(trailingText) || !/[.!?]$/.test(trailingText)) continue;
      const referringOpening = /^(?:He|She|They|It|This|These|Those|The following)\b/.test(nextChild.questionText);
      const record = { ...scope, nextLeafId: nextChild.id, mark: loc(mark),
        source: nativeTrailing.map(loc), trailingText, nextOpening: nextChild.questionText.slice(0, 130) };
      events[referringOpening ? 'postMarkIntro' : 'additionalPostMarkText'].push(record);
    }
  }
  for (const [key, cases] of Object.entries(events)) if (key === 'missingFirstListBullet') {
    events[key] = cases.map(record => ({ ...questionIdentity, ...record }));
  }
  return events;
}

function visualizeSeparation(line, marker) {
  return bbox(line[0])[3] <= bbox(marker)[1] + 2;
}

async function main() {
  const records = new Map();
  const indexHash = createHash('sha256');
  const indexStream = fs.createReadStream(index);
  indexStream.on('data', chunk => indexHash.update(chunk));
  for await (const line of createInterface({ input: indexStream, crlfDelay: Infinity })) {
    if (!line.trim().startsWith('{"contractName"')) continue;
    const question = JSON.parse(line.trim().replace(/,$/, ''));
    const key = question.paper.storageKey;
    records.set(key, [...(records.get(key) || []), question]);
  }
  const all = {};
  const coverage = { questionPapers: records.size, questions: 0, childLeaves: 0, standaloneQuestions: 0, scoredScopes: 0, nativeVerifiedPapers: 0, unreadable: [], questionBindings: [] };
  for (const [source, candidates] of records) {
    coverage.questions += candidates.length;
    coverage.childLeaves += candidates.reduce((count, candidate) => count + candidate.children.length, 0);
    coverage.standaloneQuestions += candidates.filter(candidate => !candidate.children.length).length;
    coverage.scoredScopes = coverage.childLeaves + coverage.standaloneQuestions;
    try {
      const file = path.join(root, 'public/textbook_syllabus', source);
      const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      if (!candidates.every(q => q.paper.fileHash === digest)) throw new Error('SOURCE_PDF_SHA_MISMATCH');
      const geometry = await extractPdfGeometry(file);
      if (!geometry.pages.some(page => page.items.some(item => item.sourceGeometryVerified))) {
        throw new Error('MISSING_NATIVE_GEOMETRY');
      }
      coverage.nativeVerifiedPapers += 1;
      const widths = new Map(geometry.pages.map(p => [p.pageNumber, p.width]));
      const items = itemGeometryFrom(geometry).sort(sourceCompare);
      const nativeById = new Map(items.map(item => [sourceId(item), item]));
      const name = path.basename(file, path.extname(file));
      const questions = sliceQuestionPaper(geometry, { paperId: name });
      const byId = new Map(questions.map((q, i) => [q.id, i]));
      for (const candidate of candidates) {
        const found = byId.get(candidate.questionId);
        const native = questions[found];
        if (!native) {
          coverage.questionBindings.push({ source, questionId: candidate.questionId, reason: 'NO_MATCHING_NATIVE_QUESTION' });
          continue;
        }
        if (candidate.children.length && !candidate.children.every((c, i) => c.id === native.leafQuestions[i]?.id)) {
          coverage.questionBindings.push({ source, questionId: candidate.questionId, reason: 'CHILD_ID_OR_ORDER_DIFFERS' });
        }
        const reports = checkQuestion(candidate, native, items, nativeById, widths, questions[found + 1]);
        for (const [key, cases] of Object.entries(reports)) all[key] = (all[key] || []).concat(cases);
      }
    } catch (error) {
      coverage.unreadable.push({ source, error: error.message });
    }
    if ((coverage.nativeVerifiedPapers + coverage.unreadable.length) % 25 === 0) {
      console.error('Boundary audit progress', coverage.nativeVerifiedPapers, '/', records.size);
    }
  }
  const audits = Object.fromEntries(Object.entries(all).map(([key, cases]) => [key, {
    recordCount: cases.length,
    questionPaperCount: new Set(cases.map(c => c.paperId)).size,
    questionCount: new Set(cases.map(c => c.questionId)).size,
    leafCount: new Set(cases.map(c => c.leafId).filter(Boolean)).size,
    cases,
  }]));
  audits.verifiedSectionTrailers = {
    recordCount: all.sectionTrailers.filter(c => c.sourceImmediatelyPrecedesNextQuestion).length,
    cases: all.sectionTrailers.filter(c => c.sourceImmediatelyPrecedesNextQuestion),
  };
  const complete = coverage.questionPapers === 216 && coverage.questions === 1690
    && coverage.childLeaves === expectedChildLeafCount && coverage.nativeVerifiedPapers === 216
    && coverage.unreadable.length === 0 && coverage.questionBindings.length === 0;
  const result = {
    artifact: 'PAPERLENS_GATE1_R2_BOUNDARY_AUDIT',
    scopeStatus: complete ? 'COMPLETE' : 'CHECK_COVERAGE',
    candidateIndexSha256: indexHash.digest('hex'),
    expectedChildLeafCount,
    proofLimits: ['Section trailers reported separately from isolated source headings confirmed before next question.',
      'Verified right-of-0.82 score track used to distinguish non-right bracket tokens; only obstructions evidenced by native same-row geometry are counted as confirmed text deletion.',
      'Post-mark runs require a unique matching right-rail score, prior response areas, native tail still in previous leaf, and immediate successor; prose that requires human interpretation is listed separately.',
      'List marker results identify marker displacement from the first source-bound list item in flat text.'],
    coverage,
    audits,
  };
  fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ coverage, counts: Object.fromEntries(Object.entries(audits).map(([key, audit]) => [key, audit.recordCount])) }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });

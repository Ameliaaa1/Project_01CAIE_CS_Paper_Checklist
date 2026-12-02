#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');

const [root, candidate, baseline, output] = process.argv.slice(2);
if (![root, candidate, baseline, output].every(Boolean)) {
  throw new Error('Usage: node audit-pseudocode.js repo candidate-index.json corpus-validation.json output.json');
}

const { extractPdfGeometry } = require(path.resolve(root, 'src/ingestion/pdfGeometry'));
const corpus = JSON.parse(fs.readFileSync(baseline, 'utf8'));
const hashes = new Map(corpus.records.map(paper => [
  'pastpaper/' + paper.sourcePath,
  paper.sourcePdfSha256,
]));
const idOf = (item, page) => [page ?? item.page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex ?? 0].join(':');
const lineIdOf = item => [item.blockIndex, item.lineIndex].join(':');
const yCenter = item => (item.bboxTopLeft[1] + item.bboxTopLeft[3]) / 2;
const spanX = item => item.bboxTopLeft[0];
const spanRight = item => item.bboxTopLeft[2];
const isHorizontal = item => !Array.isArray(item.direction) || Math.abs(item.direction[1]) < 0.2;
const signedCode = /^(?:\d{1,2}\s+)?(?:FOR\b|IF\b|WHILE\b|UNTIL\b|DECLARE\b|OUTPUT\b|INPUT\b|CALL\b|GETRECORD\b|PUTRECORD\b|WRITEFILE\b|READFILE\b|OPENFILE\b|CLOSEFILE\b|FUNCTION\b|PROCEDURE\b|RETURN\b|[+-]?\d+\s+(?:TO|STEP)\b)/i;
const leftSide = /^(?:\d{1,2}\s+)?(?:FOR\s+)?[A-Za-z_]\w*(?:\s*(?:\.\s*[A-Za-z_]\w*|\[[^\]]+\]))*$/i;

function leftAssignmentDrawing(drawing) {
  const [left, top, right, bottom] = drawing.rect || [];
  const width = right - left;
  const height = bottom - top;
  if (drawing.type !== 'f' || !drawing.drawingId || width < 6 || width > 20 || height < 3 || height > 10) return false;
  const near = (a, b) => Math.abs(a - b) <= 0.15;
  const center = (top + bottom) / 2;
  const lines = (drawing.items || []).filter(item => item.kind === 'line');
  const shaft = lines.filter(({ start, end }) => near(start[1], end[1])
    && Math.abs(start[0] - end[0]) >= width * 0.65 && near(Math.max(start[0], end[0]), right)
    && Math.abs(start[1] - center) < height * 0.2);
  return shaft.length === 2 && !near(shaft[0].start[1], shaft[1].start[1])
    && lines.some(({ start, end }) => near(start[0], right) && near(end[0], right)
      && shaft.every(edge => near(start[1], edge.start[1]) || near(end[1], edge.start[1])))
    && lines.some(({ start, end }) => near(start[0], left) && near(end[0], left)
      && Math.abs(start[1] - center) < height * 0.2 && Math.abs(end[1] - center) < height * 0.2)
    && [top, bottom].every(y => lines.some(({ start, end }) => near(start[1], y) && near(end[1], y)
      && Math.max(start[0], end[0]) < left + width * 0.5));
}

function groupBy(records, keyFor) {
  const groups = new Map();
  for (const record of records) {
    const key = keyFor(record);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  return groups;
}

function nativePages(geometry) {
  return new Map(geometry.pages.map(page => {
    const items = new Map();
    for (const item of page.items) {
      if (item.sourceGeometryVerified !== true || !isHorizontal(item)
        || item.bboxTopLeft?.length !== 4 || !item.bboxTopLeft.every(Number.isFinite)) continue;
      items.set(idOf(item, page.pageNumber), item);
    }
    const lines = groupBy(items.values(), lineIdOf);
    return [page.pageNumber, { items, lines, drawings: (page.drawings || []).filter(leftAssignmentDrawing) }];
  }));
}

function refsForRow(line, pages) {
  return (line.sourceTrace || []).flatMap(trace => {
    const item = pages.get(trace.page)?.items.get(idOf(trace));
    return item ? [{ item, id: idOf(trace), line, page: trace.page }] : [];
  });
}

function separatedRows(refs) {
  const byPage = groupBy(refs.filter(ref => ref.item.text !== '←'
    && ['content', 'answer_line'].includes(ref.item.regionType)), ref => ref.page);
  const output = [];
  for (const [page, cells] of byPage) {
    const rows = [];
    cells.sort((a, b) => yCenter(a.item) - yCenter(b.item) || spanX(a.item) - spanX(b.item));
    for (const ref of cells) {
      const center = yCenter(ref.item);
      if (!rows.length || center > rows.at(-1).y + 2.5) rows.push({ y: center, cells: [] });
      rows.at(-1).cells.push(ref);
    }
    for (const row of rows) {
      row.cells.sort((a, b) => spanX(a.item) - spanX(b.item));
      const distinctNative = new Set(row.cells.map(ref => lineIdOf(ref.item)));
      const projected = [...new Set(row.cells.map(ref => ref.line))];
      const separated = row.cells.some((ref, index) => {
        const following = row.cells[index + 1];
        return following && ref.line !== following.line && lineIdOf(ref.item) !== lineIdOf(following.item)
          && spanX(following.item) - spanRight(ref.item) >= -0.5
          && spanX(following.item) - spanRight(ref.item) <= 32;
      });
      if (distinctNative.size < 2 || projected.length < 2 || !separated) continue;
      output.push({ page, physicalRowY: Number(row.y.toFixed(2)),
        sourceSpanIds: row.cells.map(ref => ref.id),
        projectedRows: projected.map(line => ({ number: line.lineNumber, text: line.text })) });
    }
  }
  return output;
}

function arrowEvidence(refs, pages) {
  const affected = [];
  const observed = [];
  const ambiguous = [];
  for (const [page, pageRefs] of groupBy(refs, ref => ref.page)) {
    const proofRefs = pageRefs.filter(ref => ref.item.text !== '←'
      && ['content', 'answer_line'].includes(ref.item.regionType));
    for (const drawing of pages.get(page)?.drawings || []) {
      const [left, top, right, bottom] = drawing.rect;
      const y = (top + bottom) / 2;
      const row = proofRefs.filter(({ item }) => {
        const [, start, , end] = item.bboxTopLeft;
        return y >= start + 1 && y <= end - 1 && Math.abs(yCenter(item) - y) <= 4;
      }).sort((a, b) => spanX(a.item) - spanX(b.item));
      if (row.some(({ item }) => spanX(item) < right - 1 && spanRight(item) > left + 1)) continue;
      const lhs = row.filter(({ item }) => spanRight(item) <= left + 1);
      const rhs = row.filter(({ item }) => spanX(item) >= right - 1);
      if (!lhs.length || !rhs.length || left - spanRight(lhs.at(-1).item) > 24 || spanX(rhs[0].item) - right > 24) continue;
      const lhsText = lhs.map(({ item }) => item.regionType === 'answer_line' ? '_' : item.text).join(' ');
      if (!leftSide.test(lhsText)) {
        ambiguous.push({ page, drawingId: drawing.drawingId, lhsText });
        continue;
      }
      const rows = [...new Set([lhs.at(-1).line, rhs[0].line])];
      const entry = {
        page, drawingId: drawing.drawingId, drawingRect: drawing.rect,
        leftSourceSpanId: lhs.at(-1).id, rightSourceSpanId: rhs[0].id,
        projectedRows: rows.map(line => ({ number: line.lineNumber, text: line.text })),
      };
      observed.push(entry);
      if (rows.length !== 1 || !rows[0].text.includes('←')) affected.push(entry);
    }
  }
  return { observed, affected, ambiguous };
}

function lostSlotPrefixes(refs, pages) {
  const rows = new Map();
  for (const slot of refs.filter(ref => ref.item.regionType === 'answer_line')) {
    const native = pages.get(slot.page)?.lines.get(lineIdOf(slot.item)) || [];
    const fullPrefix = native.filter(item => spanRight(item) <= spanX(slot.item) + 0.5
      && ['content', 'response_area_label', 'answer_line_label'].includes(item.regionType)
      && (item.text === '←' || Math.abs(yCenter(item) - yCenter(slot.item)) <= 4))
      .sort((a, b) => spanX(a) - spanX(b));
    const excluded = fullPrefix.filter(item => !refs.some(ref => ref.id === idOf(item, slot.page)));
    if (!excluded.length) continue;
    const text = excluded.map(item => item.text).join(' ');
    const complete = fullPrefix.map(item => item.text).join(' ');
    if (!signedCode.test(complete.trim()) && !signedCode.test(text.trim())) continue;
    if (spanX(slot.item) - Math.max(...excluded.map(spanRight)) > 20) continue;
    rows.set(slot.id, {
      page: slot.page, slotSourceSpanId: slot.id, slotProjectionLine: slot.line.lineNumber,
      prefixText: text, fullPrefixText: complete,
      lostSourceSpanIds: excluded.map(item => idOf(item, slot.page)),
    });
  }
  return [...rows.values()];
}

function layoutRows(blocks) {
  return (blocks || []).filter(block => ['code', 'paragraph'].includes(block.type)).flatMap((block, index) => {
    const lines = block.lines?.length ? block.lines : [block];
    return lines.map((line, lineIndex) => ({
      ...line, lineNumber: `layout:${index + 1}:${lineIndex + 1}`,
    }));
  });
}

function distinct(list, field) {
  return new Set(list.map(entry => entry[field])).size;
}

async function main() {
  const seenPaper = new Set();
  const seenQuestion = new Set();
  const coverage = {
    totalPapers: 0, totalQuestions: 0, totalLeafQuestions: 0, candidateChildCount: 0, standaloneCount: 0, astCount: 0, astQuestions: new Set(),
    astPapers: new Set(), astProjectedLines: 0, candidateLayoutScopes: 0, vectorBindings: 0,
    ambiguousVectorBindings: 0, missingGeometryTraceCount: 0,
  };
  const findings = { splitPhysicalAstLines: [], missingVectorArrow: [], lostInlineSlotPrefix: [], missingPreviewBlockArrow: [] };
  let current = null;

  async function geometryFor(paper) {
    const relative = paper.storageKey;
    if (!relative.startsWith('pastpaper/') || seenPaper.has(relative)
      || !hashes.has(relative) || hashes.get(relative) !== paper.fileHash) {
      throw new Error(`Unbound, repeated or invalid QP ${relative}`);
    }
    const file = path.resolve(root, 'public/textbook_syllabus', relative);
    const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if (actual !== paper.fileHash) throw new Error(`Source SHA drift: ${file}`);
    const geometry = await extractPdfGeometry(file);
    seenPaper.add(relative);
    coverage.totalPapers++;
    return { relative, pages: nativePages(geometry) };
  }

  const stream = readline.createInterface({ input: fs.createReadStream(candidate), crlfDelay: Infinity });
  for await (const raw of stream) {
    if (!raw.startsWith('{"contractName"')) continue;
    const entry = JSON.parse(raw.replace(/,\s*$/, ''));
    if (seenQuestion.has(entry.questionId)) throw new Error(`Duplicate question ${entry.questionId}`);
    seenQuestion.add(entry.questionId);
    coverage.totalQuestions++;
    coverage.totalLeafQuestions += entry.children.length || 1;
    coverage.candidateChildCount += entry.children.length;
    if (!entry.children.length) coverage.standaloneCount++;
    if (current?.relative !== entry.paper.storageKey) current = await geometryFor(entry.paper);
    const { pages } = current;
    const identity = { paperId: entry.paperId, questionId: entry.questionId };
    const pseudoNodes = entry.structures.filter(node => node.nodeType === 'PSEUDOCODE_AST');
    for (const ast of pseudoNodes) {
      coverage.astCount++;
      coverage.astPapers.add(entry.paperId);
      coverage.astQuestions.add(entry.questionId);
      const lines = ast.orderedLines || [];
      const refs = lines.flatMap(line => refsForRow(line, pages));
      coverage.astProjectedLines += lines.length;
      coverage.missingGeometryTraceCount += lines.reduce((count, line) => count + (line.sourceTrace || []).length, 0) - refs.length;
      const key = { ...identity, ownerQuestionId: ast.ownerQuestionId };
      findings.splitPhysicalAstLines.push(...separatedRows(refs).map(row => ({ ...key, ...row })));
      findings.lostInlineSlotPrefix.push(...lostSlotPrefixes(refs, pages).map(row => ({ ...key, ...row })));
      const arrows = arrowEvidence(refs, pages);
      coverage.vectorBindings += arrows.observed.length;
      coverage.ambiguousVectorBindings += arrows.ambiguous.length;
      findings.missingVectorArrow.push(...arrows.affected.map(row => ({ ...key, ...row })));
    }

    const astOwners = new Set(pseudoNodes.map(node => node.ownerQuestionId));
    const scopes = [[entry.questionId, entry.parent?.layoutBlocks], ...entry.children.map(child => [child.id, child.layoutBlocks])];
    for (const [owner, blocks] of scopes) {
      if (astOwners.has(owner) || !blocks?.some(block => block.type === 'code')) continue;
      coverage.candidateLayoutScopes++;
      const refs = layoutRows(blocks).flatMap(line => refsForRow(line, pages));
      const arrows = arrowEvidence(refs, pages);
      findings.missingPreviewBlockArrow.push(...arrows.affected.map(row => ({ ...identity, ownerQuestionId: owner, ...row })));
    }
  }
  if (coverage.totalPapers !== hashes.size || coverage.totalQuestions !== corpus.summary.questionCount) {
    throw new Error(`Corpus mismatch: ${JSON.stringify(coverage)}, baseline ${JSON.stringify(corpus.summary)}`);
  }
  const all = Object.values(findings).flat();
  const report = {
    schemaVersion: 1,
    source: { candidateIndex: path.basename(candidate), validationReport: path.basename(baseline) },
    audit: 'PSEUDOCODE_PHYSICAL_LINE_AND_SOURCE_BOUND_SLOT',
    coverage: { ...coverage, astQuestions: coverage.astQuestions.size, astPapers: coverage.astPapers.size },
    summary: {
      affectedPaperCount: distinct(all, 'paperId'), affectedQuestionCount: distinct(all, 'questionId'),
      affectedOwnerCount: distinct(all, 'ownerQuestionId'),
      categories: Object.fromEntries(Object.entries(findings).map(([name, values]) => [name, {
        evidenceCount: values.length, affectedPapers: distinct(values, 'paperId'), affectedQuestions: distinct(values, 'questionId'),
      }])),
    },
    rules: {
      splitPhysicalAstLines: 'Horizontal native spans on same physical Y within 2.5 pt, X gap ≤32 pt, consecutive source fragments project to separate AST lines. Native IDs remain distinct.',
      missingVectorArrow: 'A filled left-facing arrow outline with distinct shaft edges, left tip and narrow tail, between verified adjacent fixed/slot operands, not represented on their single projected line.',
      lostInlineSlotPrefix: 'Verified code prefix on the same native line within 20 pt left of a projected writable slot, absent from projected source traces. The source classifier label is not sufficient to remove a witness.',
      missingPreviewBlockArrow: 'Filled native arrow evidence within a non-AST code-containing candidate layout scope. Includes printed algorithm examples such as a parent stem.',
    },
    limitations: [
      'Counts cover verified native source-bound candidate scopes. Curved arrow outlines or unconnected arrow objects are outside the vector signature.',
      'Potential ambiguous vector contexts are counted separately; same-Y geometry alone does not prove ownership across an unrelated code scope.',
      'No candidate field is accepted as evidence that a missing native glyph was absent from the PDF. Native files are re-extracted and SHA-256 verified.',
    ],
    findings,
  };
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ coverage: report.coverage, summary: report.summary }));
}
main().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});

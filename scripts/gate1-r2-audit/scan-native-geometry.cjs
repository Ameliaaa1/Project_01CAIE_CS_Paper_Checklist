const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const [rootArg, outputPath] = process.argv.slice(2);
if (!rootArg || !outputPath) throw new Error("Usage: node scan-native-geometry.cjs <checkout-root> <new-output.json>");
const root = path.resolve(rootArg);
const { extractPdfGeometry } = require(path.join(root, 'src/ingestion/pdfGeometry.js'));
const { sliceQuestionPaper } = require(path.join(root, 'src/ingestion/questionSlicer.js'));
const inventoryFile = path.join(root, 'data/phase1-final-verify.json');
const inventoryBytes = fs.readFileSync(inventoryFile);
const inventory = JSON.parse(inventoryBytes);
const sourceRoot = path.join(root, 'public/textbook_syllabus/pastpaper');
const legacyFont = /^(?:zapfdingbats|wingdings|webdings|symbol)/i;
const protectedFooter = /©|\bUCLES\b|\[?Turn\s+over\]?|\bPage\s+\d+\s+of\s+\d+\b|\b\d{4}\/\d{2}\/[A-Z]\/[A-Z]\/\d{2}\b|\bBLANK PAGE\b|write in this margin/i;
const normRepeated = text => String(text || '').replace(/\d+/g, '<N>').replace(/\s+/g, ' ').trim().toLowerCase();
const identity = item => [item.pageNumber ?? item.page, item.blockIndex, item.lineIndex, item.spanIndex, item.tokenIndex].map(v=>v??'?').join(':');
const atomic = item => /^[-+]?\d+$|[a-z0-9]/i.test(item.text);
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
function sameLine(a,b) {
  const first = a.bboxTopLeft, second = b.bboxTopLeft;
  if (!first || !second) return false;
  if (a.blockIndex === b.blockIndex && a.lineIndex === b.lineIndex) return true;
  const overlap = Math.min(first[3], second[3]) - Math.max(first[1], second[1]);
  const minHeight = Math.min(first[3] - first[1], second[3] - second[1]);
  const xGap = Math.max(first[0], second[0]) - Math.min(first[2], second[2]);
  return minHeight > 0 && overlap >= 0.70 * minHeight && xGap <= 28 && xGap >= -3;
}
function evidence(item) {
  return { sourceSpanId: identity(item), text: item.text, sourceSpanText: item.sourceSpanText, font: item.font,
    size: item.size, bbox: item.bboxTopLeft, regionType: item.regionType, ...(item.verifiedGlyphs?.length ? { verifiedGlyphs: item.verifiedGlyphs } : {}) };
}
function binding(item, questions) {
  const exact = [];
  for (const question of questions) for (const leaf of question.leafQuestions) {
    if (leaf.questionLayoutBlocks.some(block => block.sourceTrace?.some(trace=>identity(trace)===identity(item)))) exact.push({questionId:question.id,leafId:leaf.id});
  }
  if (exact.length === 1) return {...exact[0], binding: 'LEAF_SOURCE_TRACE'};
  if (exact.length > 1) return {questionId: exact[0].questionId, leafCandidates: exact.map(a=>a.leafId),binding:'MULTIPLE_LEAF_TRACES'};
  const preceding = questions.filter(question=>Number(question.marker.globalOrder)<=Number(item.globalOrder)).at(-1);
  if (preceding && item.pageNumber>=preceding.pageStart && item.pageNumber<=preceding.pageEnd) return {questionId:preceding.id, binding:'QUESTION_MARKER_INTERVAL'};
  const preRelease = questions.find(question=>question.preReleaseContext?.sourcePages?.includes(item.pageNumber));
  if (preRelease) return {questionId:preRelease.id, binding:'QUESTION_PRE_RELEASE_PAGE'};
  return {binding:'UNBOUND'};
}
const counts = cases => ({
  occurrenceCount: cases.length, paperCount: new Set(cases.map(a=>a.paperId)).size,
  questionCount: new Set(cases.map(a=>a.questionId).filter(Boolean)).size,
  leafCount: new Set(cases.map(a=>a.leafId).filter(Boolean)).size,
  unboundQuestionOccurrenceCount: cases.filter(a=>!a.questionId).length,
  unboundLeafOccurrenceCount: cases.filter(a=>!a.leafId).length,
});
(async()=>{
  const scanned=[], unresolved=[], footerCases=[], symbolicCases=[], rawFonts = {}, nativeDrawingPrimitiveCounts={};
  for (const record of inventory.records) {
    const source = path.join(sourceRoot, record.sourcePath);
    const sourcePdfSha256 = sha(fs.readFileSync(source));
    if (sourcePdfSha256 !== record.sourcePdfSha256) throw new Error(`Source hash drift: ${source}`);
    const geometry=await extractPdfGeometry(source);
    const repeatedCounts = new Map();
    for (const page of geometry.pages) {
      const seen = new Set()
      for (const item of page.items) {
        const key = identity(item).split(':').slice(0,4).join(':');
        if (seen.has(key) || !item.bboxTopLeft || item.bboxTopLeft[1] < page.height*0.8) continue;
        seen.add(key);
        const normalized = normRepeated(item.sourceSpanText);
        repeatedCounts.set(normalized, (repeatedCounts.get(normalized)||0)+1)
      }
    }
    const cases=[];
    for(const page of geometry.pages){
      const content=page.items.filter(a=>a.regionType==='content'&&atomic(a)&&!protectedFooter.test(a.sourceSpanText)&&a.x>=page.width*.06&&a.x<=page.width*.93);
      for (const drawing of page.drawings) for (const primitive of drawing.items) {
        nativeDrawingPrimitiveCounts[primitive.kind] = (nativeDrawingPrimitiveCounts[primitive.kind] || 0) + 1;
      }
      for(const item of page.items) {
        if (item.regionType==='footer'&&item.bboxTopLeft?.[1]>=page.height*.80 && item.size >= 9 &&
            !protectedFooter.test(item.sourceSpanText) && !protectedFooter.test(item.text) && atomic(item)) {
          const neighbors=content.filter(other=>other.size>=9&&sameLine(item,other));
          if (neighbors.length) cases.push({type:'footer',item,neighbors,repeatSpanKeyCount:repeatedCounts.get(normRepeated(item.text))||0});
        }
        if(legacyFont.test(item.font||'')) {
          const stats=rawFonts[item.font] ||= {paperIds:new Set(), tokens: {}, originalSpans: {}};
          stats.paperIds.add(record.paperId);
          stats.tokens[item.text]=(stats.tokens[item.text]||0)+1;
          stats.originalSpans[item.sourceSpanText]=(stats.originalSpans[item.sourceSpanText]||0)+1;
          if (item.regionType==='content' && /^[\x21-\x7E]+$/.test(item.text)) cases.push({type:'symbol',item});
        }
      }
    }
    const id={paperId:record.paperId,sourcePath:record.sourcePath,sourcePdfSha256};
    const hasNative = geometry.pages.some(page=>page.items.some(item=>item.geometrySource==='PYMUPDF_RAWDICT_CHAR_BBOX'));
    scanned.push({...id,pageCount:geometry.pageCount,questionCount:record.questions.length,nativeGeometry:hasNative});
    if(!hasNative) unresolved.push({...id,reason:'NO_NATIVE_CHAR_GEOMETRY'});
    const questions = cases.length ? sliceQuestionPaper(geometry,{paperId:record.paperId}) : [];
    for(const {type,item,neighbors,repeatSpanKeyCount} of cases){
      const common={...id,pageNumber:item.pageNumber,...binding(item,questions),item:evidence(item)};
      if(type==='footer') footerCases.push({...common,repeatSpanKeyCount,neighbors:neighbors.map(evidence)});
      else symbolicCases.push(common);
    }
    if((scanned.length % 24)===0) console.error(`geometry audit ${scanned.length}/${inventory.records.length}`);
  }
  const result={
    schemaVersion:1,sourceInventorySha256:sha(inventoryBytes),scanned,
    methodology:{
      footer:'Count bottom-band visible body-sized tokens classified footer, with geometrically aligned retained body-sized prose/code near the token; known explicit footer signatures excluded. Exact question range/leaf trace or pre-release source page recorded. This conservative observable cohort misses loss where all tokens in a visual row were excluded and records a repeat span key count where recoverable from classified token groups.',
      symbolic:'Count printable ASCII emissions from recognized symbolic font resources that the current geometry exposes as content. A potential failure signal; glyph semantics established independently at native font/glyph level. Source leaf binding uses exact leaf source trace; shared expressions without unique leaf binding reported separately.',
      coverage:'A native rawdict geometry item must be evidenced per PDF; original PDF SHA checked independently per PDF. All sources verified against the pre-release full verification inventory.',
    },
    counts:{papers:scanned.length,questions:scanned.reduce((n,a)=>n+a.questionCount,0),nativeGeometryPapers:scanned.filter(a=>a.nativeGeometry).length,
      falseFooter:counts(footerCases),symbolicAsciiEmission:counts(symbolicCases)},
    totalNativeDrawingPrimitiveCounts:nativeDrawingPrimitiveCounts,
    symbolicFontDistribution:Object.fromEntries(Object.entries(rawFonts).sort().map(([font,{paperIds,...stats}])=>[font,{paperCount:paperIds.size,...stats}])),
    falseFooterCases:footerCases,symbolicAsciiEmissionCases:symbolicCases,unresolved,
  };
  fs.writeFileSync(outputPath,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(result.counts,null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});

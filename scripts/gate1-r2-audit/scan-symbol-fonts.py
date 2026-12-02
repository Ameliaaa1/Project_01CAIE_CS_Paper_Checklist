import json
import re
import sys
from collections import Counter
from pathlib import Path
import pymupdf
if len(sys.argv) != 3:
    raise SystemExit("Usage: python3 scan-symbol-fonts.py <checkout-root> <new-output.json>")
root, path = map(Path, sys.argv[1:3])
data = json.loads((root / 'data/phase1-final-verify.json').read_text())
fonts = {}
type_counts = Counter()
native_cases = []
for record in data['records']:
    with pymupdf.open(root / 'public/textbook_syllabus/pastpaper' / record['sourcePath']) as pdf:
        for page in pdf:
            page_fonts = {}
            for xref, ext, subtype, name, local, encoding, *_ in page.get_fonts(full=True):
                face = name.split('+')[-1]
                if not re.match(r'^(?:zapfdingbats|wingdings|webdings|symbol)', face, re.I):
                    continue
                page_fonts.setdefault(face, []).append(dict(xref=xref, encoding=encoding, subtype=subtype, localName=local, resourceName=name))
                stat = fonts.setdefault(face, {'encodings': set(), 'papers': set(), 'mapped': Counter(), 'glyphs': Counter()})
                stat['encodings'].add(encoding)
                stat['papers'].add(record['paperId'])
            if page_fonts:
                for span in page.get_texttrace():
                    face = span["font"]
                    if not re.match(r'^(?:zapfdingbats|wingdings|webdings|symbol)', face, re.I):
                        continue
                    stat = fonts.setdefault(face, {'encodings': set(), 'papers': set(), 'mapped': Counter(), 'glyphs': Counter()})
                    stat['papers'].add(record['paperId'])
                    for uv, gid, origin, bbox in span['chars']:
                        stat['mapped'][f'U+{uv:04X}'] += 1
                        stat['glyphs'][f'U+{uv:04X}:gid{gid}'] += 1
                        if span['type']==0 and span['opacity']>0 and len(native_cases)<5000:
                            native_cases.append({'paperId':record['paperId'],'sourcePath':record['sourcePath'],'sourcePdfSha256':record['sourcePdfSha256'],
                                'sourcePageNumber':page.number+1,'resourceFace':face,'fontResources':page_fonts.get(face,[]),'decodedCodepoint':uv,
                                'glyphId':gid,'origin':origin,'bbox':bbox,'pageHeight':page.rect.height,'pageWidth':page.rect.width})
            for drawing in page.get_drawings():
                for part in drawing['items']:
                    type_counts[part[0]] += 1
result = { 'scannedPaperCount':len(data['records']), 'fontInventory':{name:{'encodings':sorted(stat['encodings']),'paperCount':len(stat['papers']),
    'decodedCodepointCounts':dict(stat['mapped']), 'unicodeGlyphPairCounts':dict(stat['glyphs'])} for name,stat in sorted(fonts.items())},
    'nativeDrawingPrimitiveCounts': dict(type_counts), 'nativeGlyphCasesFirst5000':native_cases}
with path.open('x') as target:
    json.dump(result,target,ensure_ascii=False,indent=2)
print(json.dumps({k:v for k,v in result.items() if k!='nativeGlyphCasesFirst5000'},ensure_ascii=False,indent=2))

#!/usr/bin/env python3
"""Read native QP geometry and compare the chosen candidate's display projections."""
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
import argparse
import json
import re
import pymupdf

parser = argparse.ArgumentParser()
parser.add_argument("--root", type=Path, required=True)
parser.add_argument("--candidate", type=Path, required=True)
parser.add_argument("--validation", type=Path, required=True)
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()

def file_sha(path):
    digest = sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()

def rectangle(box):
    if isinstance(box, dict):
        box = [box.get(key) for key in ("xMin", "yMin", "xMax", "yMax")]
    if not box or len(box) != 4 or any(value is None for value in box):
        return pymupdf.Rect()
    return pymupdf.Rect(box)

def rounded(box):
    return [round(value, 2) for value in box]

def overlap(left, right):
    return (left & right).get_area()

def word_on_page(word, box):
    return box.contains(pymupdf.Point((word[0] + word[2]) / 2, (word[1] + word[3]) / 2))

def source_band(question, following, page):
    pn = page.number + 1
    published_pages = question["sourceTrace"]["questionPaper"]["sourcePages"]
    if pn not in published_pages:
        return None
    traces = [t for t in question.get("questionSourceTrace", []) if t.get("page") == pn and t.get("bbox")]
    if not traces:
        return None
    start = max(0, min(t["bbox"]["yMin"] for t in traces) - 2) if pn == min(published_pages) else 0
    next_spans = [t["bbox"]["yMin"] for t in (following or {}).get("questionSourceTrace", [])
                  if t.get("page") == pn and t.get("bbox")]
    end = min(next_spans) - 2 if next_spans else page.rect.height - 25
    return pymupdf.Rect(0, start, page.rect.width, end)

def node_box(node):
    reported = node.get("sourceBbox") or node.get("bbox") or (node.get("geometry") or {}).get("bbox")
    return rectangle(reported)

def structure_matches_table(nodes, box, page, rows, columns):
    for node in nodes:
        if node.get("nodeType") != "TABLE" or page not in node.get("sourcePageNumbers", []):
            continue
        if node.get("projectionRole") == "SOURCE_GRID" and overlap(node_box(node), box) >= box.get_area() * 0.8:
            return True
        node_geometry = node_box(node)
        if (node.get("rowCount") or 0) >= rows - 1 and (node.get("columnCount") or 0) == columns:
            if not node_geometry.is_empty and overlap(node_geometry, box) >= box.get_area() * 0.65:
                return True
            cells = [n for n in nodes if n.get("nodeType") == "TABLE_CELL"
                     and n.get("sourcePageNumbers") == [page]
                     and set(n.get("sourceSpanIds", [])) & set(node.get("sourceSpanIds", []))]
            if any(overlap(node_box(n), box) > 0 for n in cells):
                return True
    return False

def printed_diagrams(page, drawings, words, band, texts, tables):
    direct_signals = re.compile(r"(?:flowchart|syntax diagram|logic circuit|logic gate diagram|state transition diagram|diagram shows|figure shows)", re.I)
    result = []
    for image in page.get_image_info():
        box = rectangle(image.get("bbox"))
        if box.width >= 75 and box.height >= 45 and overlap(band, box) >= box.get_area() * 0.88:
            result.append((box, "NATIVE_RASTER"))
    if not direct_signals.search(texts):
        return result
    boxes = []
    for draw in drawings:
        box = rectangle(draw.get("rect"))
        if box.is_empty:
            box = pymupdf.Rect(box.x0 - .5, box.y0 - .5, box.x1 + .5, box.y1 + .5)
        if not band.contains(box) or box.width > page.rect.width * .95 or box.height > page.rect.height * .75:
            continue
        if any(table.contains(box) for table in tables):
            continue
        items = draw.get("items", [])
        if items and (len(items) >= 3 or box.width < 140 or box.height >= 20):
            boxes.append(box)
    while boxes:
        group = boxes.pop()
        count = 1
        while True:
            enlarged = pymupdf.Rect(group.x0 - 12, group.y0 - 12, group.x1 + 12, group.y1 + 12)
            linked = [box for box in boxes if enlarged.intersects(box)]
            if not linked:
                break
            for box in linked:
                group |= box
                boxes.remove(box)
                count += 1
        if count >= 6 and group.width >= 80 and group.height >= 40 and any(word_on_page(w, group) for w in words):
            result.append((group, "NATIVE_DRAWING_COMPONENT_WITH_PRINTED_DIAGRAM_PROMPT"))
    return result

by_source = defaultdict(list)
question_ids = set()
leaves = 0
with args.candidate.open(encoding="utf8") as stream:
    for line in stream:
        if not line.startswith('{"contractName"'):
            continue
        row = json.loads(line.rstrip(",\n"))
        ident = row["questionId"]
        if ident in question_ids:
            raise ValueError(f"Duplicate question {ident}")
        question_ids.add(ident)
        leaves += len(row.get("children", [])) or 1
        by_source[row["paper"]["storageKey"]].append(row)

verified_inputs = {}
findings = defaultdict(list)
total_tables = 0
total_diagrams = 0
total_areas = 0
page_count = 0
validation = json.loads(args.validation.read_text())
for record in validation["records"]:
    paper = record["paperId"]
    source = "pastpaper/" + record["sourcePath"]
    source_pdf = args.root / "public/textbook_syllabus" / source
    candidate_questions = by_source.pop(source)
    expected_hash = record["sourcePdfSha256"]
    if file_sha(source_pdf) != expected_hash or any(q["paper"]["fileHash"] != expected_hash for q in candidate_questions):
        raise ValueError(f"Unmatched QP source bytes {paper}")
    if {q["questionId"] for q in candidate_questions} != {q["questionId"] for q in record["questions"]}:
        raise ValueError(f"Unmatched QP question population {paper}")
    verified_inputs[paper] = expected_hash
    with pymupdf.open(source_pdf) as doc:
        page_count += len(doc)
        if len(doc) != record["pageCount"]:
            raise ValueError(f"Unmatched QP page population {paper}")
        page_cache = {}
        for position, q in enumerate(candidate_questions):
            qid = q["questionId"]
            nodes = q["structures"]
            next_question = candidate_questions[position + 1] if position + 1 < len(candidate_questions) else None
            all_layout = q["parent"].get("layoutBlocks", []) + [b for c in q["children"] for b in c.get("layoutBlocks", [])]
            q_text = " ".join([q["parent"].get("text", "") or "", *[child.get("questionText", "") or "" for child in q["children"]]])
            q_pages = q["sourceTrace"]["questionPaper"]["sourcePages"]
            for pn in q_pages:
                page = doc[pn - 1]
                band = source_band(q, next_question, page)
                if band is None:
                    continue
                if pn not in page_cache:
                    drawings = page.get_drawings()
                    ruled = page.find_tables(strategy="lines_strict", paths=drawings).tables
                    page_cache[pn] = drawings, ruled, page.get_text("words")
                drawings, ruled, words = page_cache[pn]
                trusted_tables = []
                for table in ruled:
                    box = rectangle(table.bbox)
                    if table.row_count < 2 or table.col_count < 2 or not band.contains(box) or box.width < 65:
                        continue
                    rows_with_text = sum(any(any(word_on_page(word, rectangle(cell)) for word in words)
                                             for cell in row.cells if cell) for row in table.rows)
                    if rows_with_text < 2:
                        continue
                    trusted_tables.append(box)
                    total_tables += 1
                    if not structure_matches_table(nodes, box, pn, table.row_count, table.col_count):
                        containing_plate = next((node for node in nodes if node.get("semanticKind") == "SYNTAX_DIAGRAMS"
                            and node.get("sourcePageNumber") == pn and node.get("assetSha256")
                            and overlap(node_box(node), box) >= box.get_area() * .98), None)
                        key = "ruledOutlineCoveredBySyntaxDiagram" if containing_plate else "nativeRuledTableMissingStructuredCoverage"
                        findings[key].append({
                            "paperId": paper, "questionId": qid, "page": pn, "bboxTopLeft": rounded(box),
                            "rowCount": table.row_count, "columnCount": table.col_count,
                            "codeLayoutOverlap": any(block.get("type") == "code" and block.get("page") == pn
                                                     and overlap(rectangle(block.get("bbox")), box) > 0
                                                     for block in all_layout),
                            **({"sourceCoverId": containing_plate["nodeId"]} if containing_plate else {}),
                        })
                for box, basis in printed_diagrams(page, drawings, words, band, q_text, trusted_tables):
                    total_diagrams += 1
                    assets = [node for node in nodes if node.get("nodeType") == "VISUAL_SEMANTIC_REGION"
                              and node.get("sourcePageNumber") == pn and node.get("assetSha256")]
                    if not any(overlap(node_box(node), box) >= box.get_area() * .9 for node in assets):
                        covering_grid = next((node for node in nodes if node.get("projectionRole") == "SOURCE_GRID"
                            and node.get("sourcePageNumbers") == [pn]
                            and overlap(node_box(node), box) >= box.get_area() * .85), None)
                        key = "figureDetectionCoveredByRuledGrid" if covering_grid else "nativePrintedFigureMissingFullCrop"
                        findings[key].append({
                            "paperId": paper, "questionId": qid, "page": pn, "bboxTopLeft": rounded(box), "basis": basis,
                            **({"sourceCoverId": covering_grid["nodeId"]} if covering_grid else {}),
                        })
            for child in q["children"] or [q]:
                child_id = child.get("id", qid)
                # Top-left is the page display space. A legacy geometry field with
                # no origin is recorded separately, even if a consumer flips it.
                for area in child.get("responseAreas", []):
                    if area.get("type") not in ("choice_area", "structured_response_area", "visual_response_area"):
                        continue
                    total_areas += 1
                    source_info = area.get("source") or {}
                    pn = area.get("pageNumber") or area.get("page")
                    box = rectangle(source_info.get("bboxTopLeft") or area.get("bbox"))
                    if source_info.get("physicalGeometryStatus") == "UNRESOLVED":
                        findings["physicalResponseGeometryUnresolved"].append({
                            "paperId": paper, "questionId": qid, "leafId": child_id, "page": pn,
                            "areaType": area["type"], "detection": source_info.get("detection"),
                        })
                    if box.is_empty or not pn:
                        continue
                    traces = [t for t in child.get("questionSourceTrace", []) if t.get("page") == pn and t.get("bbox")]
                    detection = source_info.get("detection")
                    if source_info.get("geometryOrigin") is None and detection == "layout_keyword":
                        findings["responseBoxOriginUnspecified"].append({
                            "paperId": paper, "questionId": qid, "leafId": child_id, "page": pn,
                            "areaType": area["type"], "reportedBbox": rounded(box),
                        })
                    own = [t for t in traces if t.get("text", "").strip() and not re.match(r"^\[\d+\]$", t["text"])]
                    first_line = [t for t in own if t["bbox"]["yMin"] <= min((r["bbox"]["yMin"] for r in own), default=0) + 6]
                    earlier = [t for sibling in q["children"] if sibling.get("id") != child_id
                               for t in sibling.get("questionSourceTrace", []) if t.get("page") == pn and t.get("bbox")]
                    intrusions = [t for t in first_line or earlier if overlap(rectangle(t["bbox"]), box) > 0.7 * rectangle(t["bbox"]).get_area()]
                    foreign = [t for t in earlier if overlap(rectangle(t["bbox"]), box) > 0.7 * rectangle(t["bbox"]).get_area()]
                    if len(intrusions) >= 2 or len(foreign) >= 2:
                        findings["responseBoxOverlapsPromptOrOtherLeaf"].append({
                            "paperId": paper, "questionId": qid, "leafId": child_id, "page": pn,
                            "areaType": area["type"], "reportedBbox": rounded(box),
                            "observedOverlapTokens": [t.get("text") for t in (intrusions + foreign)[:18]],
                            "declaredOrigin": source_info.get("geometryOrigin"),
                        })
if by_source:
    raise ValueError("Unexpected additional candidate paper identities")
counts = {kind: {"occurrences": len(rows), "questionCount": len({row["questionId"] for row in rows}),
                 "paperCount": len({row["paperId"] for row in rows})} for kind, rows in findings.items()}
for kind in ("nativeRuledTableMissingStructuredCoverage", "nativePrintedFigureMissingFullCrop",
             "responseBoxOriginUnspecified", "responseBoxOverlapsPromptOrOtherLeaf"):
    findings.setdefault(kind, [])
    counts.setdefault(kind, {"occurrences": 0, "questionCount": 0, "paperCount": 0})
report = {
    "label": "QP_NATIVE_DRAWINGS_AND_CANDIDATE_DISPLAY_AUDIT",
    "scope": {"sourceCount": len(verified_inputs), "questionCount": len(question_ids), "leafCount": leaves,
              "sourcePagesScanned": page_count, "nativeRuledTablesObserved": total_tables,
              "nativePrintedFigureObservations": total_diagrams, "candidateStructuredResponseAreasInspected": total_areas,
              "sourcePdfIdentities": verified_inputs, "validationSha256": file_sha(args.validation),
              "candidateIndexSha256": file_sha(args.candidate)},
    "methodLimits": [
        "Only ruled grids with two populated rows are confirmed by the native grid detector. Aligned but unruled regions and wholly blank grids are outside that count.",
        "The graphics scan requires a native raster of minimum size or a connected vector component and printed diagram context. Cases outside these signals are unclassified.",
        "Where the exact native region is covered by a structured grid or a source-bound syntax diagram, the overlapping detector result is kept with its alternate representation.",
        "For legacy response boxes without declared origin, prompt overlap is assessed in PDF display space and the separate unspecified-origin count is retained.",
    ],
    "counts": counts,
    "findings": findings,
}
with args.output.open("x") as handle:
    json.dump(report, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
print(json.dumps({"scope": {k: v for k, v in report["scope"].items() if k != "sourcePdfIdentities"}, "counts": counts}, ensure_ascii=False))

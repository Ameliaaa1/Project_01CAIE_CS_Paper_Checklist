#!/usr/bin/env python3
"""Build the source-bound offline review package for PaperLens Phase 2 R6."""

import argparse
import base64
import hashlib
import html
import json
import math
import os
import re
from collections import Counter
from contextlib import ExitStack
from pathlib import Path
from urllib.parse import quote

import pymupdf


PDF_ROOT = Path("public/textbook_syllabus/pastpaper")
URL_PREFIX = "/textbook_syllabus/pastpaper/"
HTML_NAME = "private-glyph-and-excerpt-review-r6.html"
JSON_NAME = "private-glyph-and-excerpt-review-r6.json"
VISUAL_NAME = "short-excerpt-visual-evidence.pdf"
R4_HTML_NAME = "private-glyph-and-excerpt-review-r4.html"
R4_JSON_NAME = "private-glyph-and-excerpt-review-r4.json"
R5_HTML_NAME = "private-glyph-and-excerpt-review-r5.html"
R5_JSON_NAME = "private-glyph-and-excerpt-review-r5.json"
REPORT_NAME = "human-gate2-review.json"
ARTIFACTS = {
    "native": "mark-scheme-native-r5.jsonl",
    "nativeConservation": "ms-character-conservation-r5.json",
    "alignment": "mark-scheme-alignment.jsonl",
    "ms": "mark-scheme-audit.json",
    "dataset": "retrieval-records.jsonl",
    "datasetManifest": "retrieval-dataset-manifest.json",
    "evaluation": "retrieval-evaluation.json",
    "grounding": "grounded-review.json",
}
VISUAL_REQUIRED = "VISUAL_REVIEW_REQUIRED"
VISUAL_GRADE_BLOCKED = "VISUAL_MARK_SCHEME_REQUIRED"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def binding(path, relative_to):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return {"path": os.path.relpath(path, relative_to), "sha256": digest.hexdigest()}


def read_json(path):
    return json.loads(path.read_bytes())


def jsonl(path):
    with path.open(encoding="utf-8") as file:
        for line in file:
            yield json.loads(line)


def index_unique(items, key, context):
    result = {}
    for item in items:
        identifier = key(item)
        require(identifier not in result, f"Duplicate {context}: {identifier}")
        result[identifier] = item
    return result


def e(value):
    return html.escape(str(value), quote=True)


def relative_link(path, target, fragment=""):
    return quote(os.path.relpath(path, target), safe="/") + fragment


def check_ledger(root, prior, filename, total):
    path = root / "data" / filename
    ledger = read_json(path)
    for key, bound in ledger["bindings"].items():
        actual = binding(root / bound["path"], root)
        require(actual == bound, f"Changed review ledger input: {filename}/{key}")
    require(root / ledger["bindings"]["reviewPacket"]["path"] == prior / REPORT_NAME
            and root / ledger["bindings"]["reviewEvidence"]["path"] == prior / R4_JSON_NAME,
            f"Ledger does not reference the selected R4 review: {filename}")
    rows = ledger["records"]
    counts = Counter(row["verdict"] for row in rows)
    require(ledger["humanGate2Approved"] is False and ledger["totalRecordCount"] == total
            and ledger["reviewedRecordCount"] == total and ledger["pendingRecordCount"] == 0
            and [row["sequence"] for row in rows] == list(range(1, total + 1))
            and ledger["passedRecordCount"] == counts["PASS"] and ledger["failedRecordCount"] == counts["FAIL"]
            and counts["PASS"] + counts["FAIL"] == total, f"Incomplete R4 review ledger: {filename}")
    addendum = ledger.get("r5RemediationAddendum")
    if addendum:
        historical = addendum["historicalLedger"]
        previous_path = root / historical["path"]
        previous = read_json(previous_path)
        require(binding(previous_path, root) == historical and previous["bindings"] == ledger["bindings"]
                and [(r["sequence"], r["verdict"]) for r in previous["records"]]
                == [(r["sequence"], r["verdict"]) for r in rows],
                "R4 remediation addendum must preserve every original human verdict")
    return binding(path, root), rows


def load_side(directory):
    artifacts = {key: binding(directory / name, directory) for key, name in ARTIFACTS.items()}
    manifest = read_json(directory / ARTIFACTS["datasetManifest"])
    grounding = read_json(directory / ARTIFACTS["grounding"])
    evaluation = read_json(directory / ARTIFACTS["evaluation"])
    audit = read_json(directory / ARTIFACTS["ms"])
    conservation = read_json(directory / ARTIFACTS["nativeConservation"])
    checks = ((manifest, "alignmentSha256", "alignment"), (manifest, "alignmentAuditSha256", "ms"),
              (manifest, "recordsSha256", "dataset"), (grounding, "datasetSha256", "dataset"),
              (grounding, "evaluationSha256", "evaluation"), (evaluation, "datasetSha256", "dataset"),
              (audit, "nativeSourceSha256", "native"), (audit, "alignmentSha256", "alignment"))
    require(manifest["productionPublished"] is False
            and all(doc[field] == artifacts[key]["sha256"] for doc, field, key in checks),
            f"Inconsistent offline Phase 2 artifact bindings: {directory}")
    require(conservation["sourceChars"] == conservation["projectedChars"]
            and conservation["duplicateChars"] == 0, f"Failed character conservation: {directory}")
    return artifacts, manifest, grounding, audit, conservation


def read_scopes(directory, scope_ids):
    projected = {}
    for record in jsonl(directory / ARTIFACTS["dataset"]):
        for item in record["content"]["subQuestionStructure"]:
            scope_id = item["questionId"]
            if scope_id not in scope_ids:
                continue
            require(scope_id not in projected, f"Duplicate retrieval scope: {scope_id}")
            projected[scope_id] = item["markScheme"], record["sourceReferences"]["markScheme"]
    aligned = set()
    for record in jsonl(directory / ARTIFACTS["alignment"]):
        for scope in record["scopes"]:
            scope_id = scope["questionId"]
            if scope_id not in scope_ids:
                continue
            resolved, ref = projected[scope_id]
            # An extended retrieval scope may carry a runtime-only guard. The
            # entry payload and the source PDF must exactly match alignment.
            unchanged = ("entryIds", "entries", "marks", "status", "questionId")
            require(all(scope[key] == resolved[key] for key in unchanged)
                    and all(record["source"][key] == ref[key] for key in ("fileHash", "storageKey")),
                    f"Retrieval scope diverges from aligned source: {scope_id}")
            require(scope_id not in aligned, f"Duplicate aligned scope: {scope_id}")
            aligned.add(scope_id)
    require(aligned == set(projected) == scope_ids, f"Unbound review scope: {directory}")
    return projected


def replay_index(grounding):
    return index_unique(grounding["shortExcerptReplays"], lambda row: row["queryId"], "excerpt replay")


def grade_status(replay):
    return replay["grading"]["status"]


def source_citations(replay, scope, source):
    grade = grade_status(replay)
    require(grade in ("VERIFIED_SOURCE_REFERENCES", VISUAL_GRADE_BLOCKED),
            f"Unexpected grading replay: {replay['queryId']} / {grade}")
    excerpt = replay.get("sourceExcerpt", replay["grading"])
    cited = [citation for citation in excerpt["citations"] if citation["id"].startswith("MS:")]
    entries = scope["entries"]
    expected = {f"MS:{entry['id']}": entry for entry in entries}
    by_id = index_unique(cited, lambda row: row["id"], "citation")
    require(by_id.keys() == {key for key, entry in expected.items() if "\n".join(entry["answerText"]).strip()},
            f"Incomplete exact excerpt: {replay['queryId']}")
    for citation in cited:
        entry = expected[citation["id"]]
        exact = "\n".join(entry["answerText"])
        require(citation["quote"] == exact and citation["fileHash"] == source["fileHash"]
                and citation["url"] == source["url"] and citation["pages"] == entry["sourcePages"]
                and citation["scopeId"] == scope["questionId"], f"Excerpt not bound to source entry: {replay['queryId']}")
    if grade == VISUAL_GRADE_BLOCKED:
        require("score" not in replay["grading"] and replay["grading"].get("visualEvidence"),
                f"Visual replay lacks safe review evidence: {replay['queryId']}")
    return cited


class SourceImages:
    """Provide SHA-bound, rotation-aware crops from the original PDF."""

    def __init__(self, root, target, stack):
        self.root = root
        self.target = target
        self.stack = stack
        self.opened = {}
        self.crops = {}

    def get_pdf(self, ref):
        require(ref["url"].startswith(URL_PREFIX), f"Unexpected Mark Scheme URL: {ref['url']}")
        pdf_root = (self.root / PDF_ROOT).resolve()
        path = (pdf_root / ref["url"].removeprefix(URL_PREFIX)).resolve()
        require(path.is_relative_to(pdf_root), f"PDF link escapes the source corpus: {path}")
        key = path, ref["fileHash"]
        if key not in self.opened:
            data = path.read_bytes()
            require(sha(data) == ref["fileHash"], f"Original PDF SHA mismatch: {path}")
            self.opened[key] = self.stack.enter_context(pymupdf.open(stream=data, filetype="pdf"))
        return path, self.opened[key]

    def page_link(self, ref, number):
        path, doc = self.get_pdf(ref)
        require(1 <= number <= len(doc), f"Invalid physical MS page {number}: {path}")
        return relative_link(path, self.target, f"#page={number}")

    def crop(self, ref, number, bounds, pad=2):
        path, doc = self.get_pdf(ref)
        require(1 <= number <= len(doc), f"Invalid image source page {number}: {path}")
        page = doc[number - 1]
        region = (pymupdf.Rect(bounds) + (-pad, -pad, pad, pad)) & page.rect
        require(not region.is_empty and all(math.isfinite(x) for x in region), f"Invalid source crop: {path} p{number}")
        cached = path, number, tuple(region)
        if cached not in self.crops:
            png = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), clip=region, alpha=False).tobytes("png")
            self.crops[cached] = ({"pdfPage": number, "previewBounds": list(region), "pngSha256": sha(png),
                                   "sourcePdfSha256": ref["fileHash"], "scale": 2,
                                   "sourcePath": str(path.relative_to(self.root)),
                                   "sourceUrl": self.page_link(ref, number)}, png)
        return self.crops[cached]

    def figure(self, ref, part, blocks):
        path, doc = self.get_pdf(ref)
        page = doc[part["page"] - 1]
        images = [(pymupdf.Rect(info["bbox"]) * page.rotation_matrix, info["digest"].hex())
                  for info in page.get_image_info(hashes=True)]
        region = pymupdf.Rect()
        for block in blocks:
            bounds = pymupdf.Rect(block["bbox"])
            digest = block["sourceImageDigest"]
            require(any(digest == source_digest and all(abs(a - b) <= .1 for a, b in zip(bounds, source_box))
                        for source_box, source_digest in images),
                    f"Missing source-bound raster for: {path} p{part['page']} at {block['bbox']}")
            region |= bounds
        proof, png = self.crop(ref, part["page"], region)
        return {**proof, "sourceFigures": [{"bbox": block["bbox"], "sourceImageDigest": block["sourceImageDigest"]}
                                          for block in blocks]}, png


def style_flags(span):
    flags = span.get("flags", 0)
    font = span.get("font", "").casefold()
    return (bool(flags & 16 or "bold" in font), bool(flags & 2 or "italic" in font or "oblique" in font),
            bool(flags & 8 or any(match in font for match in ("courier", "consolas", "mono"))),
            span.get("underline") is True)


def is_code_line(line):
    if line.get("code"):
        return True
    source = line.get("sourceSpans", [])
    # Letter-bearing runs determine the code font. Symbol-only arrows do
    # not override the native font of the surrounding code line.
    words = [span for span in source if any(char.isalpha() for char in span["text"])]
    return bool(words) and all(style_flags(span)[2] for span in words)


def underline_markup(run, span):
    origin = span["charStart"] + len(span["text"]) - len(span["text"].lstrip())
    pieces = []
    cursor = 0
    for interval in span["underlineRanges"]:
        start = max(0, interval["charStart"] - origin)
        end = min(len(run), interval["charEnd"] - origin)
        if start < end:
            require(start >= cursor, "Overlapping source underline ranges")
            pieces.extend((e(run[cursor:start]), f"<u>{e(run[start:end])}</u>"))
            cursor = end
    return "".join([*pieces, e(run[cursor:])])


def inline_text(line, whole_code=False, trim_indent=False):
    text = line.get("displayText", line["text"])
    if trim_indent:
        text = text.lstrip()
    excluded = {item["spanIndex"] for item in line.get("displayExclusions", [])}
    result = []
    last = 0
    tail = None
    for span in line.get("sourceSpans", []):
        if span.get("spanIndex") in excluded:
            continue
        run = span["text"].strip()
        if not run:
            continue
        found = text.find(run, last)
        if found < 0:
            continue
        between = text[last:found]
        result.append(e(between))
        if tail and between.isspace() and not whole_code:
            gap = span["bbox"][0] - tail["bbox"][2]
            if gap >= 14:
                result.append(f'<span aria-hidden="true" style="margin-inline-start:{min(144, gap):.2f}pt"></span>')
        bold, italic, mono, underline = style_flags(span)
        if not any(char.isalnum() for char in run):
            bold = mono = False
        segment = underline_markup(run, span) if span.get("underlineRanges") else e(run)
        if mono and not whole_code:
            segment = f"<code>{segment}</code>"
        if italic:
            segment = f"<em>{segment}</em>"
        if bold:
            segment = f"<strong>{segment}</strong>"
        if underline:
            segment = f"<u>{segment}</u>"
        result.append(segment)
        last = found + len(run)
        tail = span
    result.append(e(text[last:]))
    return "".join(result)


PARAGRAPH_ITEM = re.compile(r"^(?:[•●▪◦]\s*|(?:\(?[a-z0-9]+[.)]|(?:MP|R)\d+\b)\s+)", re.I)
SENTENCE_END = re.compile(r"""[.!?:;]["'”’)\]]*$""")
CONTINUATION_WORD = re.compile(r"\b(?:or|and|of|in|to|with|for|the|by|such as)\s*$", re.I)


def first_word_width(line):
    word, *_ = line["text"].lstrip().split()
    first_source = next((span for span in line["sourceSpans"] if span["text"].strip()), None)
    if first_source:
        sample = first_source["text"]
        width = first_source["bbox"][2] - first_source["bbox"][0]
        return max(1, width * len(word) / max(len(word), len(sample)))
    width = line["bbox"][2] - line["bbox"][0]
    return max(1, width * len(word) / len(line["text"]))


def is_prose_wrap(previous, line, paragraph, answer):
    left, right = previous["text"].strip(), line["text"].strip()
    if (not left or not right or previous.get("displayExclusions") or line.get("displayExclusions")
            or PARAGRAPH_ITEM.match(left) or PARAGRAPH_ITEM.match(right)
            or SENTENCE_END.search(left) or is_code_line(previous) or is_code_line(line)):
        return False
    previous_box, current_box = previous["bbox"], line["bbox"]
    gap = line.get("gapBeforePdfPoints", current_box[1] - previous_box[3])
    if (not -2.5 <= gap < 8
            or abs(previous_box[0] - current_box[0]) > 4
            or current_box[1] <= previous_box[1]):
        return False
    practical_right = min(paragraph[2], answer[2])
    previous_width = previous_box[2] - previous_box[0]
    practical_width = practical_right - previous_box[0]
    if (previous_width < max(110, .75 * (answer[2] - answer[0]), .80 * practical_width)
            or previous_box[2] + 2 + first_word_width(line) < practical_right):
        return False
    # A new heading with the same geometry can start with a capital. Admit
    # a capitalised continuation only when syntax spans the physical lines.
    return (right[0].islower() or right[0] in "),]"
            or left.count("(") > left.count(")") or CONTINUATION_WORD.search(left) is not None)


def line_markup(lines, *, force_code=False, grouped=(), paragraph_bounds=None, answer_bounds=None):
    pieces = []
    last_line = None
    displayed = [line for line in lines if line.get("horizontalCaptionFor") not in grouped]
    paragraphs = []
    for line in displayed:
        if (paragraphs and paragraph_bounds and answer_bounds and not force_code
                and is_prose_wrap(paragraphs[-1][-1], line, paragraph_bounds, answer_bounds)):
            paragraphs[-1].append(line)
        else:
            paragraphs.append([line])
    for physical in paragraphs:
        line = physical[0]
        indent = max(0, float(line.get("indentPdfPoints", 0)))
        gap = line.get("gapBeforePdfPoints", 0)
        if not gap and last_line and "bbox" in line and "bbox" in last_line:
            gap = max(0, line["bbox"][1] - last_line["bbox"][3])
        code = force_code or is_code_line(line)
        tag = "code" if code else "span"
        gap_style = f"margin-block-start:{min(gap, 30):.2f}pt;" if gap >= 8 else ""
        paragraph = f'<div class="line{" code-line" if code else ""}" style="{gap_style}padding-inline-start:{indent:.2f}pt">'
        text = " ".join(inline_text(item, code, bool(indent)).strip() if len(physical) > 1
                        else inline_text(item, code, bool(indent)) for item in physical)
        pieces.append(paragraph + f"<{tag}>{text}</{tag}></div>")
        if line.get("displayExclusions"):
            notes = "、".join(e(item["sourceText"].strip()) for item in line["displayExclusions"])
            pieces.append(f'<p class="source-note">保留于原始引文与守恒审计的孤立字串：<code>{notes}</code>。</p>')
        last_line = physical[-1]
    return "".join(pieces)


def background_style(fill):
    if isinstance(fill, list) and len(fill) == 3 and all(isinstance(x, (int, float)) and 0 <= x <= 1 for x in fill):
        return "background-color:rgb(" + ",".join(str(round(x * 255)) for x in fill) + ");"
    return ""


def inferred_alignment(cell):
    claimed = cell.get("align")
    if claimed in ("left", "center", "right"):
        return claimed
    if not cell["lines"]:
        return "left"
    x0, _, x1, _ = cell["bbox"]
    widths = [line["bbox"] for line in cell["lines"]]
    left = min(box[0] for box in widths) - x0
    right = x1 - max(box[2] for box in widths)
    if min(left, right) >= 0 and abs(left - right) <= max(3, (x1 - x0) * .08):
        return "center"
    if right <= 8 and left >= 10:
        return "right"
    return "left"


def table_markup(block, axes=None):
    markup = []
    occupied = {}
    bounds = block.get("gridBbox", block["bbox"])
    caption = f"<caption>{e(block['caption'])}</caption>" if block.get("caption") else ""
    all_cells = [cell for row in block["rows"] for cell in row]
    external = {"ROW_LABEL", "ROW_SCORE", "COLUMN_HEADER"}
    label = any(cell.get("role") == "ROW_LABEL" for cell in all_cells)
    score = any(cell.get("role") == "ROW_SCORE" for cell in all_cells)
    if axes:
        top = "".join(f'<th scope="col" class="out-grid column-header">{e(label)}</th>'
                      for label in axes["columns"])
        markup.append(f'<tr class="header-outside"><th class="out-grid map-axes">'
                      f'<span>{e(axes["columnAxis"])}</span><span>{e(axes["rowAxis"])}</span></th>{top}</tr>')
    for row_index, row in enumerate(block["rows"]):
        external_headers = row and all(cell.get("role") == "COLUMN_HEADER" for cell in row)
        cells = []
        if axes:
            cells.append(f'<th scope="row" class="out-grid row-label">{e(axes["rows"][row_index])}</th>')
        if label and not any(cell.get("role") == "ROW_LABEL" for cell in row):
            cells.append('<td class="out-grid row-label blank-rail" aria-hidden="true"></td>')
        occupied_until = occupied.get(row_index, set())
        for cell in row:
            column = cell["columnIndex"]
            require(column not in occupied_until, "Source table cell overlaps existing rowspan")
            for destination_row in range(row_index + 1, row_index + cell["rowSpan"]):
                occupied.setdefault(destination_row, set()).update(range(column, column + cell["colSpan"]))
            role = cell.get("role", "")
            lines = cell["lines"]
            table_is_code = any(is_code_line(line) for line in lines)
            logical = cell.get("logicalText") if role == "ROW_LABEL" else None
            body = e(logical) if logical is not None else (
                line_markup(lines) if lines else e(cell["text"])
            )
            if not body:
                body = '<span class="empty-cell" aria-hidden="true"></span>'
            if role == "ROW_LABEL":
                tag, scope, classes = "th", ' scope="row"', "out-grid row-label"
            elif role == "ROW_SCORE":
                tag, scope, classes = "td", "", "out-grid row-score"
            elif role == "COLUMN_HEADER":
                tag, scope, classes = "th", ' scope="col"', "out-grid column-header"
            else:
                tag, scope, classes = "td", "", "data-cell"
            if table_is_code:
                classes += " code-cell"
            css = background_style(cell.get("backgroundFill")) if role not in external else ""
            css += "text-align:" + inferred_alignment(cell) + ";"
            cells.append(f'<{tag}{scope} class="{classes}" rowspan="{cell["rowSpan"]}" colspan="{cell["colSpan"]}"'
                         f' style="{css}" data-column="{column}">{body}</{tag}>')
        if score and not any(cell.get("role") == "ROW_SCORE" for cell in row):
            cells.append('<td class="out-grid row-score blank-rail" aria-hidden="true"></td>')
        data_cells = [c for c in row if c.get("role") not in external]
        floor = min(22, min((c["bbox"][3] - c["bbox"][1] for c in data_cells), default=16))
        markup.append(f'<tr data-source-row="{row_index}" class="{"header-outside" if external_headers else ""}"'
                      f' style="height:{max(15, floor):.2f}pt">' + "".join(cells) + '</tr>')
    grid_width = max(50, bounds[2] - bounds[0])
    return f'<table class="source-table" style="min-inline-size:{grid_width:.2f}pt">{caption}<tbody>' + "".join(markup) + "</tbody></table>"


def rendered_image(proof, png, label):
    return (f'<figure class="source-figure"><figcaption><a href="{e(proof["sourceUrl"])}">{e(label)}</a></figcaption>'
            f'<img alt="{e(label)}" loading="lazy" src="data:image/png;base64,{base64.b64encode(png).decode("ascii")}"></figure>')


def neighboring_figures(first, second):
    a, b = first["bbox"], second["bbox"]
    return abs(a[0] - b[0]) <= 2 and abs(a[2] - b[2]) <= 2 and abs(a[3] - b[1]) <= 1.2


def map_axes(blocks, index):
    """Bind a printed binary map's external axes by cell centers and native spans."""
    table = blocks[index]
    rows = table["rows"]
    if (index == 0 or index + 1 == len(blocks) or
            len(rows) != 4 or any(len(row) != 4 or any(cell["text"] not in ("0", "1") for cell in row) for row in rows)):
        return None
    above = blocks[index - 1].get("lines", [])
    left = blocks[index + 1].get("lines", [])
    rect = table.get("gridBbox", table["bbox"])

    def center(bounds, axis):
        return (bounds[axis] + bounds[axis + 2]) / 2

    def located(bound, cell, axis):
        return cell["bbox"][axis] <= center(bound, axis) < cell["bbox"][axis + 2]

    gray = {"00", "01", "11", "10"}
    row_labels = [line["text"].strip() for line in left]
    if (len(left) != 4 or set(row_labels) != gray or not all(located(line["bbox"], row[0], 1)
            and 0 <= rect[0] - line["bbox"][2] <= 45 for line, row in zip(left, rows))):
        return None
    column_lines = [line for line in above
                    if 0 <= rect[1] - line["bbox"][3] <= 20 and len(line.get("sourceSpans", [])) == 4
                    and {span["text"].strip() for span in line["sourceSpans"]} == gray
                    and all(located(span["bbox"], cell, 0) for span, cell in zip(line["sourceSpans"], rows[0]))]
    axis_lines = [line for line in above if re.fullmatch(r"[A-Z]{2}", line["text"].strip())
                  and 0 <= rect[0] - line["bbox"][2] <= 50 and 0 <= rect[1] - line["bbox"][3] <= 30]
    if len(column_lines) != 1 or len(axis_lines) != 2:
        return None
    upper, lower = sorted(axis_lines, key=lambda line: center(line["bbox"], 1))
    if center(upper["bbox"], 0) <= center(lower["bbox"], 0):
        return None
    return {"columns": [span["text"].strip() for span in column_lines[0]["sourceSpans"]],
            "rows": row_labels, "columnAxis": upper["text"].strip(), "rowAxis": lower["text"].strip(),
            "sourceLines": {id(line) for line in [*left, *axis_lines, *column_lines]}}


def figure_overlay_lines(entries):
    """Keep text inside a bound scoring figure in the image presentation."""
    covered = {}
    for entry in entries:
        for part in entry["parts"]:
            figures = [block for block in part["blocks"] if block["type"] == "FIGURE"]
            for block in part["blocks"]:
                if block["type"] != "PARAGRAPH":
                    continue
                for line in block["lines"]:
                    spans = line["sourceSpans"]
                    if not spans:
                        continue
                    bounds = [pymupdf.Rect(line["bbox"]), *(pymupdf.Rect(span["bbox"]) for span in spans)]
                    matches = [figure for figure in figures
                               if all(pymupdf.Rect(figure["bbox"]).contains(box) for box in bounds)]
                    if len(matches) != 1:
                        continue
                    figure = matches[0]
                    covered[id(line)] = {
                        "reason": "TEXT_PRESENT_IN_BOUND_SCORING_FIGURE",
                        "entryId": entry["id"], "page": part["page"], "regionId": part["regionId"],
                        "bbox": line["bbox"], "sourceText": line["text"],
                        "sourceSpans": [{key: span[key] for key in (
                            "blockIndex", "lineIndex", "spanIndex", "charStart", "charEnd", "sourceText")}
                            for span in spans],
                        "figureBbox": figure["bbox"], "sourceImageDigest": figure["sourceImageDigest"],
                    }
    return covered


def overlay_display_citations(entries, citations, covered):
    by_id = {f"MS:{entry['id']}": entry for entry in entries}
    display = []
    for citation in citations:
        entry = by_id[citation["id"]]
        lines = [line for part in entry["parts"] for block in part["blocks"] for line in (
            [line for row in block["rows"] for cell in row for line in cell["lines"]]
            if block["type"] == "TABLE" else block.get("lines", []))]
        if not any(id(line) in covered for line in lines):
            display.append(citation)
            continue
        require("\n".join(line["text"] for line in lines) == citation["quote"],
                "Figure-covered lines must bind to the complete original citation")
        display.append({**citation, "quote": "\n".join(line["text"] for line in lines if id(line) not in covered)})
    return display


def part_markup(part, ref, sources, proofs, covered=()):
    blocks = part["blocks"]
    groups = {block["horizontalGroup"] for block in blocks if block.get("horizontalGroup") is not None}
    axis_bindings = {index: axes for index, block in enumerate(blocks)
                     if block["type"] == "TABLE" and (axes := map_axes(blocks, index))}
    axis_lines = {identifier for axes in axis_bindings.values() for identifier in axes["sourceLines"]}
    output = []
    index = 0
    while index < len(blocks):
        block = blocks[index]
        kind = block["type"]
        if kind == "TABLE":
            tables = [block]
            horizontal_group = block.get("horizontalGroup")
            while horizontal_group and index + 1 < len(blocks) and blocks[index + 1].get("horizontalGroup") == horizontal_group:
                index += 1
                tables.append(blocks[index])
            start = index - len(tables) + 1
            rendered = "".join(table_markup(table, axis_bindings.get(start + offset))
                               for offset, table in enumerate(tables))
            output.append('<div class="table-scroll">' +
                          (f'<div class="horizontal-tables">{rendered}</div>' if len(tables) > 1 else rendered)
                          + "</div>")
        elif kind == "FIGURE":
            figures = [block]
            while (index + 1 < len(blocks) and blocks[index + 1]["type"] == "FIGURE"
                   and neighboring_figures(figures[-1], blocks[index + 1])):
                index += 1
                figures.append(blocks[index])
            source, png = sources.figure(ref, part, figures)
            proofs.append(source)
            output.append(rendered_image(source, png, f"原评分图 · PDF 第 {part['page']} 页"))
        elif block.get("lines"):
            lines = [line for line in block["lines"] if id(line) not in axis_lines and id(line) not in covered]
            content = line_markup(lines, force_code=(kind == "PSEUDOCODE"), grouped=groups,
                                  paragraph_bounds=block["bbox"] if kind == "PARAGRAPH" else None,
                                  answer_bounds=part["answerBbox"])
            if content:
                output.append(f'<div class="native-block {e(kind.lower())}">{content}</div>')
        elif block.get("text"):
            output.append(f'<p>{e(block["text"])}</p>')
        index += 1
    return "".join(output)


def entries_markup(entries, ref, sources, proofs, covered=()):
    return "".join(
        f'<section class="native-part"><p class="meta"><a href="{e(sources.page_link(ref, part["page"]))}">'
        f'PDF 第 {part["page"]} 页</a></p>{part_markup(part, ref, sources, proofs, covered)}</section>'
        for entry in entries for part in entry["parts"]
    )


def review_feedback(row):
    notes = [row.get("reviewerFeedback")]
    for field in ("r5ReviewNote", "remediationNote", "reviewNote", "repairNotes", "remediationNotes"):
        value = row.get(field)
        if value:
            notes.extend(value if isinstance(value, list) else [value])
    notes = [str(note) for note in notes if note]
    if row.get("remediationStatus"):
        notes.append(str(row["remediationStatus"]))
    return "<br>".join(map(e, notes))


def review_class(row):
    return "needs-review" if row["verdict"] == "FAIL" or row.get("remediationStatus") else ""


def glyph_card(row, evidence, before, after, ref, sources, prior_link, r5_link):
    sequence = row["sequence"]
    require(row["sourcePdfSha256"] == ref["fileHash"] and evidence["sourcePath"] == ref["url"].removeprefix(URL_PREFIX)
            and row["marks"] == before["marks"] == after["marks"]
            and row["sourcePages"] == before["sourcePages"] == after["sourcePages"],
            f"Changed source identity for glyph case {sequence}")
    previews = []
    source_markup = []
    for part in after["parts"]:
        proof, png = sources.crop(ref, part["page"], part["bbox"], pad=6)
        previews.append(proof)
        source_markup.append(rendered_image(proof, png, f"原评分区域 · PDF 第 {part['page']} 页"))
    figures = []
    new_markup = entries_markup([after], ref, sources, figures)
    card = f"""
<details class="review {review_class(row)}" id="glyph-{sequence}">
  <summary><span class="number">{sequence:02d}</span> <strong>{e(row['questionId'])}</strong>
    <span class="meta">R4 {e(row['verdict'])} · {e(row['marks'])} 分</span></summary>
  <div class="review-body"><p class="review-note"><strong>R4 人工意见</strong><br>{review_feedback(row)}</p>
    <p><a href="{e(r5_link)}#glyph-{sequence}">查看 R5 显示</a> · <a href="{e(prior_link)}#glyph-{sequence}">查看 R4 显示</a></p>
    <div class="evidence-grid"><section><h3>原评分表</h3>{''.join(source_markup)}</section>
      <section class="rendered-glyph"><h3>R6 候选</h3>{new_markup}</section></div>
  </div>
</details>"""
    return card, {"review": row, "priorEvidence": {"sequence": evidence["sequence"], "nativeEntryId": before["id"]},
                  "humanReviewStatus": "PENDING", "before": before, "after": after,
                  "sourcePreviews": previews, "figurePreviews": figures}


def excerpt_case(row, before, after, old_scope, old_ref, scope, ref, sources, prior_link, r5_link):
    query = row["queryId"]
    require((before["questionId"], before["scopeId"]) == (after["questionId"], after["scopeId"])
            == (row["questionId"], row["scopeId"]) and scope["marks"] == old_scope["marks"] == row["marks"],
            f"Excerpt target changed: {query}")
    old_citations = source_citations(before, old_scope, old_ref)
    citations = source_citations(after, scope, ref)
    keys = ("id", "fileHash", "url", "pages", "scopeId")
    require([[c[key] for key in keys] for c in old_citations] == [[c[key] for key in keys] for c in citations],
            f"Excerpt source identity changed: {query}")
    require([{"id": c["id"], "sourcePath": str(Path("public") / c["url"].lstrip("/")), "sourcePages": c["pages"],
              "sourcePdfSha256": c["fileHash"], "excerptSha256": sha(c["quote"].encode())}
             for c in old_citations] == row["citations"], f"Excerpt review cannot bind its frozen R4 quotes: {query}")
    previews = []
    entries = scope["entries"]
    guard = grade_status(after)
    covered = figure_overlay_lines(entries) if guard == VISUAL_GRADE_BLOCKED else {}
    rendered = entries_markup(entries, ref, sources, previews, covered)
    source_links = " · ".join(f'<a href="{e(sources.page_link(ref, page))}">原评分表第 {page} 页</a>'
                              for page in sorted({page for entry in entries for page in entry["sourcePages"]}))
    old_text = "\n\n".join(citation["quote"] for citation in old_citations)
    new_text = "\n\n".join(citation["quote"] for citation in citations)
    figure_presentation = {}
    if covered:
        display_citations = overlay_display_citations(entries, citations, covered)
        new_text = "\n\n".join(citation["quote"] for citation in display_citations)
        figure_presentation = {"displayCitations": display_citations,
                               "figureTextExclusions": list(covered.values())}
    comparison_title = ("对照初次摘录和图外评分文字" if covered else "对照原始摘录及 R4、R6 的精确引用文字")
    r4_transcript = ("" if covered else f"<section><h4>R4 引文</h4><pre>{e(old_text)}</pre></section>")
    new_title = "R6 图外评分文字" if covered else "R6 守恒引文"
    safe = ('<p class="review-note">此题评分依赖原图，纯文本自动批改已拦截。</p>'
            if guard == VISUAL_GRADE_BLOCKED else "")
    result = {"review": row, "queryId": query, "scopeId": row["scopeId"], "humanReviewStatus": "PENDING",
              "originalExcerpt": before["previousExcerpt"], "before": {"status": before["excerptStatus"],
                "citations": old_citations}, "after": {"status": after["excerptStatus"], "citations": citations,
                "structuredEntries": entries, "marks": scope["marks"], "gradingStatus": guard,
                "displayExclusions": after.get("displayExcerpt", {}).get("displayExclusions", []),
                **figure_presentation},
              "figurePreviews": previews,
              "sourceRegions": after["markSchemeSourceRegions"]}
    card = f"""
<details class="review {review_class(row)}" id="excerpt-{e(query)}">
  <summary><span class="number">{row['sequence']:02d}</span> <strong>{e(query)} · {e(row['scopeId'])}</strong>
    <span class="meta">R4 {e(row['verdict'])} · {scope['marks']} 分</span></summary>
  <div class="review-body"><p class="review-note"><strong>R4 人工意见</strong><br>{review_feedback(row)}</p>
    <p>{source_links} · <a href="{e(r5_link)}#excerpt-{e(query)}">查看 R5 摘录</a> · <a href="{e(prior_link)}#excerpt-{e(query)}">查看 R4 摘录</a></p>{safe}
    <section class="rendered-excerpt"><h3>R6 图文评分摘录</h3>{rendered}</section>
    <details class="raw-compare"><summary>{comparison_title}</summary>
      <div class="evidence-grid transcripts"><section><h4>初次摘录</h4><pre>{e(before['previousExcerpt'])}</pre></section>
      {r4_transcript}<section><h4>{new_title}</h4><pre>{e(new_text)}</pre></section></div>
    </details>
  </div>
</details>"""
    return card, result


STYLE = """
:root{color-scheme:light;--ink:#182632;--subtle:#465968;--border:#cbd5de;--paper:#fff;--accent:#126257;--bg:#f3f6f8}
*{box-sizing:border-box}body{margin:0;font:16px/1.55 system-ui,sans-serif;color:var(--ink);background:var(--bg)}
header,nav,main{padding-inline:clamp(1rem,4vw,3.75rem)}header{padding-block:2rem;background:#172b38;color:white}
h1,h2,h3,h4{line-height:1.25}h1{margin:0}header p{margin:.4rem 0 0;color:#dee7ee}
nav{padding-block:.85rem;display:flex;gap:1.25rem;flex-wrap:wrap;background:var(--paper);border-bottom:1px solid var(--border)}
main{max-width:98rem;margin:auto;padding-bottom:3rem}
a{color:var(--accent);text-underline-offset:.17em}p{margin:.45rem 0 .8rem}
details.review{margin:.5rem 0;border:1px solid var(--border);background:var(--paper);border-radius:8px;overflow:hidden}
details.needs-review{border-inline-start:4px solid #a16b19}
summary{padding:.75rem 1rem;cursor:pointer}summary:hover,.review[open]>summary{background:#ebf4f4}
.number{display:inline-block;min-width:2.25rem;color:var(--accent);font-weight:700}.meta{color:var(--subtle);font-size:.9rem}
summary .meta{margin-inline-start:1rem}.review-body{padding:.85rem 1rem 1rem;border-top:1px solid var(--border)}
.review-note{background:#fff6e8;border-inline-start:3px solid #bd8a40;padding:.6rem .8rem}
.source-note{color:var(--subtle);font-size:.85rem;border-inline-start:2px solid var(--border);padding-inline-start:.6rem}
.evidence-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem;align-items:start}
.transcripts{grid-template-columns:repeat(3,minmax(0,1fr));margin-block:.5rem}
.evidence-grid>section,.rendered-excerpt{min-width:0;padding:.7rem;border:1px solid var(--border);border-radius:6px}
h3,h4{margin:.15rem 0 .6rem}.line{white-space:pre-wrap;overflow-wrap:break-word}
.native-part+.native-part{margin-block-start:1rem;border-top:1px solid var(--border);padding-block-start:.5rem}
.native-block{margin-block:.55rem}.raw-compare{margin-block-start:.6rem}
pre{white-space:pre-wrap;overflow-wrap:break-word;margin:0;font: .88rem/1.45 ui-monospace,SFMono-Regular,Consolas,monospace}
code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.line:not(.code-line) code{background:#edf1f3;padding:.06em .23em;border-radius:.23em;font-size:.91em}
.code-cell .line code,.pseudocode .line code{background:transparent;padding:0;font-size:inherit}
u{text-underline-offset:.13em}
.pseudocode{background:#edf1f3;border-inline-start:4px solid #648491;padding:.55rem .7rem;overflow-x:auto}
.pseudocode .line,.code-cell .line{white-space:pre;overflow-wrap:normal}
.code-cell{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.table-scroll{overflow-x:auto;margin-block:.6rem;padding-bottom:.25rem}
.source-table{border-collapse:collapse;width:max-content;table-layout:auto;font-size:.9rem}
.source-table .line{overflow-wrap:normal;white-space:pre}
.source-table .data-cell{border:1px solid #90a6b5;padding:.24rem .45rem;vertical-align:top}
.source-table .out-grid{border:0;background:transparent;white-space:nowrap;padding:.26rem .5rem;vertical-align:middle}
.source-table .row-label{text-align:right!important;font-weight:400}
.source-table .row-score{text-align:left!important}
.source-table .column-header{text-align:center!important}
.source-table .map-axes span{display:block}.source-table .map-axes span:first-child{text-align:right}
.source-table caption{text-align:start;font-weight:700;padding-block:.1rem .25rem}
.source-table .empty-cell{display:inline-block;min-inline-size:1.05rem;min-block-size:1.15em}
.horizontal-tables{display:flex;flex-wrap:nowrap;align-items:end;gap:1.25rem;width:max-content}
.source-figure{margin:.3rem 0 .85rem}.source-figure img{display:block;width:auto;max-width:100%;height:auto;border:1px solid var(--border)}
.source-figure figcaption{font-size:.84rem;margin-bottom:.3rem}
@media(max-width:790px){.evidence-grid{grid-template-columns:minmax(0,1fr)}summary .meta{display:block;margin-inline-start:2.25rem}}
"""


def make_page(glyph_cards, excerpt_cards):
    return f"""<!doctype html>
<html lang="zh-Hans"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PaperLens · Human Gate #2 R6 复查</title><style>{STYLE}</style></head>
<body><header><h1>Human Gate #2 · R6 复查</h1><p>33 条符号与版式 · 41 条图文评分摘录 · 待人工签收</p></header>
<nav aria-label="复查项目"><a href="#glyphs">符号与版式</a><a href="#excerpts">图文评分摘录</a>
<a href="{VISUAL_NAME}">原卷视觉评分证据</a></nav>
<main><section id="glyphs"><h2>符号与版式 · 33 条</h2>
<p>选一条展开，用原评分表核对 R6 候选。</p>{''.join(glyph_cards)}</section>
<section id="excerpts"><h2>图文评分摘录 · 41 条</h2>
<p>核对得分条件、分档归属、原卷图像和题目范围。精确文本引文保留在各条的展开区。</p>
{''.join(excerpt_cards)}</section></main></body></html>
"""


def make_visual_pdf(excerpts, scopes, sources, grounding_sha):
    proofs = []
    with pymupdf.open() as result:
        for case in excerpts:
            if VISUAL_REQUIRED not in case["after"]["status"] and case["after"]["gradingStatus"] != VISUAL_GRADE_BLOCKED:
                continue
            scope, ref = scopes[case["scopeId"]]
            for entry in scope["entries"]:
                for part in entry["parts"]:
                    number = part["page"]
                    rect = pymupdf.Rect(part["answerBbox"])
                    for block in part["blocks"]:
                        if block["type"] == "FIGURE":
                            rect |= pymupdf.Rect(block["bbox"])
                    proof, png = sources.crop(ref, number, rect, pad=6)
                    crop = pymupdf.Rect(proof["previewBounds"])
                    width, height = (842, 595) if crop.width > crop.height * 1.27 else (595, 842)
                    page = result.new_page(width=width, height=height)
                    page.draw_rect(pymupdf.Rect(0, 0, width, 77), color=None, fill=(.09, .15, .21))
                    page.insert_text((24, 29), f"{case['queryId']}   {case['scopeId']}", fontname="hebo", fontsize=17, color=(1, 1, 1))
                    page.insert_text((24, 52), f"Original Mark Scheme page {number} | {scope['marks']} marks",
                                     fontsize=11, color=(.9, .94, .98))
                    page.insert_link({"kind": pymupdf.LINK_GOTOR, "from": pymupdf.Rect(23, 36, 306, 58),
                                      "file": os.path.relpath(sources.root / proof["sourcePath"], sources.target),
                                      "page": number - 1})
                    page.insert_image(pymupdf.Rect(22, 88, width - 22, height - 28), stream=png)
                    page.insert_text((23, height - 12), f"{entry['id']} | PDF SHA-256 {proof['sourcePdfSha256']}",
                                     fontsize=7.5, color=(.27, .36, .42))
                    proofs.append({**proof, "queryId": case["queryId"], "scopeId": case["scopeId"], "nativeEntryId": entry["id"]})
        require(proofs, "No source-bound visual grading proof")
        keywords = f"grounded-review.json sha256={grounding_sha}"
        result.set_metadata({"title": "PaperLens Human Gate #2 R6 - Original visual scoring evidence", "keywords": keywords})
        raw = result.tobytes(garbage=4, deflate=True, no_new_id=True)
    with pymupdf.open(stream=raw, filetype="pdf") as reopened:
        require(len(reopened) == len(proofs) and reopened.metadata["keywords"] == keywords,
                "Generated R6 visual PDF binding failed")
    return {"path": VISUAL_NAME, "sha256": sha(raw), "sourceGroundingSha256": grounding_sha,
            "pageCount": len(proofs), "pages": proofs}, raw


def write_new(path, bytes_):
    with path.open("xb") as output:
        output.write(bytes_)


def json_bytes(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()


def verify_r6_history(root, r5):
    paths = {
        "r5GlyphReviewLedger": root / "data/human-gate2-r5-private-glyph-review-progress.json",
        "r5ExcerptReviewLedger": root / "data/human-gate2-r5-excerpt-review-progress-r2.json",
        "supplementLedger": root / "data/human-gate2-r6-remediation-addendum.json",
        "r5DisplayPacket": r5 / REPORT_NAME,
        "r5DisplayGallery": r5 / R5_HTML_NAME,
        "r5DisplayEvidence": r5 / R5_JSON_NAME,
    }
    bindings = {key: binding(path, root) for key, path in paths.items()}
    glyph, excerpt, supplement, packet = (read_json(paths[key]) for key in
                                         ("r5GlyphReviewLedger", "r5ExcerptReviewLedger",
                                          "supplementLedger", "r5DisplayPacket"))
    require(packet["humanApproval"] is False
            and packet["artifacts"]["glyphAndExcerptGallery"] == binding(paths["r5DisplayGallery"], r5)
            and packet["artifacts"]["glyphAndExcerptReview"] == binding(paths["r5DisplayEvidence"], r5),
            "Invalid R5 display-corrected review packet")
    for ledger, name, count, failed in ((glyph, "glyph", 33, 0), (excerpt, "excerpt", 41, 1)):
        rows = ledger["records"]
        counts = Counter(row["verdict"] for row in rows)
        basis = ledger["bulkDecisionBasis"]
        require(ledger["humanGate2Approved"] is False and len(rows) == ledger["reviewedRecordCount"] == count
                and [row["sequence"] for row in rows] == list(range(1, count + 1))
                and counts["PASS"] == ledger["passedRecordCount"] == count - failed
                and counts["FAIL"] == ledger["failedRecordCount"] == failed
                and basis["correctedReviewPacket"] == bindings["r5DisplayPacket"]
                and basis["correctedReviewEvidence"] == bindings["r5DisplayEvidence"],
                f"The R5 {name} reviewer dispositions do not bind to the R5 display correction")
        references = [*ledger["bindings"].values(), basis["unchangedCardsVerification"]]
        require(all(binding(root / ref["path"], root) == ref for ref in references),
                f"Changed R5 {name} review provenance")
    require([row["queryId"] for row in excerpt["records"] if row["verdict"] == "FAIL"] == ["RAGQ-048"]
            and [(row["queryId"], row["status"]) for row in excerpt["pendingCorrectedCases"]]
            == [("RAGQ-048", "PENDING")], "The R5 excerpt correction still requires explicit acceptance")
    require(supplement["artifactId"] == "PAPERLENS_PHASE2_R6_REMEDIATION_ADDENDUM"
            and supplement["status"] == "PENDING_R6_HUMAN_REVIEW" and supplement["humanGate2Approved"] is False
            and len(supplement["records"]) == 3,
            "R6 review requires three unsigned supplement entries")
    require(all(binding(root / ref["path"], root) == ref for ref in supplement["bindings"].values())
            and all(bindings[key] in supplement["bindings"].values() for key in
                    ("r5GlyphReviewLedger", "r5ExcerptReviewLedger", "r5DisplayPacket")),
            "The R6 supplement does not bind the exact R5 decisions and display correction")
    return bindings


def path_bindings(root, prior, r5, current):
    pairs = ((root / "data/human-gate2-r4-private-glyph-review-progress.json", 33),
             (root / "data/human-gate2-r4-excerpt-review-progress.json", 41))
    ledgers = [check_ledger(root, prior, path.name, count) for path, count in pairs]
    old = load_side(prior)
    display_baseline = load_side(r5)
    new = load_side(current)
    packet = read_json(prior / REPORT_NAME)
    require(packet["humanApproval"] is False and all(packet["artifacts"][k] == item for k, item in old[0].items()),
            "Selected R4 packet does not bind all its generated artifacts")
    require(all(packet["artifacts"][key] == binding(prior / name, prior) for key, name in
                (("glyphAndExcerptGallery", R4_HTML_NAME), ("glyphAndExcerptReview", R4_JSON_NAME))),
            "Selected R4 gallery does not bind to the prior review packet")
    require(old[1]["canonicalSourceSha256"] == new[1]["canonicalSourceSha256"]
            and old[1]["baselineManifestSha256"] == new[1]["baselineManifestSha256"]
            and old[3]["officialMsTypoExceptionsSha256"] == new[3]["officialMsTypoExceptionsSha256"],
            "Frozen question index, manifest or confirmed exceptions changed")
    require(display_baseline[1]["canonicalSourceSha256"] == new[1]["canonicalSourceSha256"]
            and display_baseline[1]["baselineManifestSha256"] == new[1]["baselineManifestSha256"]
            and display_baseline[3]["officialMsTypoExceptionsSha256"] == new[3]["officialMsTypoExceptionsSha256"],
            "R6 candidate does not inherit the frozen R5 corpus authority")
    return ledgers, old, new, packet, display_baseline, verify_r6_history(root, r5)


def build_gallery(root, prior, r5, current):
    names = (HTML_NAME, JSON_NAME, VISUAL_NAME)
    require(not any((current / name).exists() for name in names), "R6 gallery artifacts already exist")
    (glyph, excerpts), old, new, _, r5_side, history = path_bindings(root, prior, r5, current)
    glyph_binding, glyph_rows = glyph
    excerpt_binding, excerpt_rows = excerpts
    prior_cases = read_json(prior / R4_JSON_NAME)
    old_replays, new_replays = map(replay_index, (old[2], new[2]))
    require(old_replays.keys() == new_replays.keys() == {r["queryId"] for r in excerpt_rows},
            "Missing R4 or R6 short excerpt replay")
    glyph_scope_ids = {row["questionId"] for row in glyph_rows}
    scope_ids = glyph_scope_ids | {row["scopeId"] for row in excerpt_rows}
    old_scopes, new_scopes = (read_scopes(directory, scope_ids) for directory in (prior, current))
    prior_link = relative_link(prior / R4_HTML_NAME, current)
    r5_link = relative_link(r5 / R5_HTML_NAME, current)
    glyph_cases = []
    glyph_cards = []
    excerpt_cases = []
    excerpt_cards = []
    with ExitStack() as stack:
        sources = SourceImages(root, current, stack)
        for row, original in zip(glyph_rows, prior_cases["glyphCases"], strict=True):
            keys = ("sequence", "questionId", "nativeEntryId", "sourcePdfSha256", "sourcePages")
            require(all(row[key] == original[key] for key in keys), f"Glyph decision does not bind R4: {row['sequence']}")
            scope = row["questionId"]
            entry_id = row["nativeEntryId"]
            old_scope, old_ref = old_scopes[scope]
            new_scope, new_ref = new_scopes[scope]
            require(old_ref["fileHash"] == new_ref["fileHash"], f"Glyph source hash changed: {entry_id}")
            before = next(entry for entry in old_scope["entries"] if entry["id"] == entry_id)
            after = next(entry for entry in new_scope["entries"] if entry["id"] == entry_id)
            card, proof = glyph_card(row, original, before, after, new_ref, sources, prior_link, r5_link)
            glyph_cards.append(card)
            glyph_cases.append(proof)
        for row in excerpt_rows:
            query, scope_id = row["queryId"], row["scopeId"]
            old_scope, old_ref = old_scopes[scope_id]
            scope, ref = new_scopes[scope_id]
            card, proof = excerpt_case(row, old_replays[query], new_replays[query],
                                       old_scope, old_ref, scope, ref, sources, prior_link, r5_link)
            excerpt_cards.append(card)
            excerpt_cases.append(proof)
        visual_pdf, pdf_bytes = make_visual_pdf(excerpt_cases, new_scopes, sources, new[0]["grounding"]["sha256"])
    gallery = make_page(glyph_cards, excerpt_cards).encode()
    review = {
        "schemaVersion": 1, "status": "PENDING_HUMAN_REVIEW", "humanGate2Approved": False,
        "counts": {"glyphCases": len(glyph_cases), "shortExcerptCases": len(excerpt_cases),
                   "r4FailedGlyphCases": sum(r["verdict"] == "FAIL" for r in glyph_rows),
                   "r4FailedExcerptCases": sum(r["verdict"] == "FAIL" for r in excerpt_rows)},
        "bindings": {"glyphReviewLedger": glyph_binding, "excerptReviewLedger": excerpt_binding,
                     "priorPacket": binding(prior / REPORT_NAME, root), "before": old[0], "after": new[0],
                     "r5Baseline": r5_side[0], **history},
        "gallery": {"path": HTML_NAME, "sha256": sha(gallery)}, "visualExcerptPdf": visual_pdf,
        "glyphCases": glyph_cases, "shortExcerptCases": excerpt_cases,
    }
    write_new(current / HTML_NAME, gallery)
    write_new(current / JSON_NAME, json_bytes(review))
    write_new(current / VISUAL_NAME, pdf_bytes)
    print(json.dumps({"R6Gallery": str(current / HTML_NAME), "counts": review["counts"],
                      "visualEvidencePages": visual_pdf["pageCount"]}, ensure_ascii=False))


def finalize(root, prior, r5, current, comparison):
    report_md = current / "human-gate2-review.md"
    require(not report_md.exists() and not (current / REPORT_NAME).exists(), "R6 review report already exists")
    _, _, new, packet, r5_side, history = path_bindings(root, prior, r5, current)
    audit = read_json(comparison)
    require(audit["artifactId"] == "PAPERLENS_PHASE2_R6_INDEPENDENT_COMPARISON"
            and audit["status"] == "PASS" and audit["r6ReviewHtmlAudited"] is True,
            "R6 comparison and independent gallery verification must pass")
    gallery = read_json(current / JSON_NAME)
    require(gallery["humanGate2Approved"] is False and gallery["bindings"]["after"] == new[0],
            "R6 review gallery is not bound to the current build")
    require(gallery["gallery"] == binding(current / HTML_NAME, current)
            and gallery["visualExcerptPdf"]["sha256"] == binding(current / VISUAL_NAME, current)["sha256"],
            "R6 visual evidence changed")
    require(gallery["bindings"]["r5Baseline"] == r5_side[0]
            and all(gallery["bindings"][key] == ref for key, ref in history.items()),
            "R6 gallery does not bind the frozen R5 evidence and supplement")
    for key in ("glyphReviewLedger", "excerptReviewLedger", "priorPacket"):
        ref = gallery["bindings"][key]
        require(ref == binding(root / ref["path"], root), f"Changed sign-off evidence: {key}")
    actual_bindings = audit["artifactBindings"]
    for kind, side, directory in (("prior", r5_side, r5), ("current", new, current)):
        published = actual_bindings[kind]
        expected = {item["path"]: item["sha256"] for item in side[0].values()}
        require({"grounded-review.json", "retrieval-records.jsonl", "retrieval-evaluation.json"} <= published.keys(),
                f"Independent comparison is missing {kind} grounding, retrieval or evaluation evidence")
        for name, digest in expected.items():
            if name in published:
                require(Path(published[name]["path"]).resolve() == directory / name
                        and published[name]["sha256"] == digest,
                        f"Independent comparison binds a different {kind} artifact: {name}")
    for key, file in (
            ("reviewHtml", current / HTML_NAME), ("reviewJson", current / JSON_NAME),
            *((key, root / history[key]["path"]) for key in
              ("r5GlyphReviewLedger", "r5ExcerptReviewLedger", "supplementLedger"))):
        proof = actual_bindings[key]
        require(Path(proof["path"]).resolve() == file and proof["sha256"] == binding(file, root)["sha256"],
                f"Independent comparison binds a different artifact: {key}")
    for relative, digest in packet["productionIndexSha256"].items():
        require(binding(root / relative, root)["sha256"] == digest, f"Production index changed: {relative}")
    counted = gallery["counts"]
    report = {
        "status": "AWAITING_HUMAN_GATE_2_OFFLINE_REVIEW", "humanApproval": False,
        "productionVectorIndexBuilt": False, "productionIndexPublished": False,
        "canonicalSourceSha256": new[1]["canonicalSourceSha256"],
        "baselineManifestSha256": new[1]["baselineManifestSha256"],
        "productionIndexSha256": packet["productionIndexSha256"],
        "artifacts": {**new[0], "glyphAndExcerptReview": binding(current / JSON_NAME, current),
                      "glyphAndExcerptGallery": gallery["gallery"],
                      "visualExcerptEvidence": binding(current / VISUAL_NAME, current),
                      "retrievalComparison": binding(comparison, current)},
        "reviewBindings": {key: value for key, value in gallery["bindings"].items()
                           if key not in ("before", "after", "r5Baseline")},
        "reviewCounts": counted, "conservation": new[4], "grounding": new[2]["summary"],
        "markScheme": new[3]["counts"], "legacyRecoveryCount": len(new[3]["legacyDisposition"]),
        "confirmedOfficialTypoCount": len(new[3]["officialMsTypoExceptions"]),
    }
    markdown = f"""# Human Gate #2 · Phase 2 R6

状态为 **等待人工复查**。

- 原卷符号与版式共 {counted['glyphCases']} 条，评分摘录共 {counted['shortExcerptCases']} 条。
- R4 台账包含 {counted['r4FailedGlyphCases']} 条符号或版式不通过、{counted['r4FailedExcerptCases']} 条摘录不通过。
- R6 复查重点是 RAGQ-032 的伪代码连续性，以及 RAGQ-016 的原卷下划线、行内代码与自然折行。RAGQ-048 继续使用 R5 修正版的图文策略。
- 独立回归对比已通过。原评分卷全量核验覆盖 {new[4]['papers']} 份试卷，源字符与投影字符均为 {new[4]['sourceChars']:,}，重复计入为 {new[4]['duplicateChars']}。
- 生产索引 SHA-256 已与冻结值复核一致。

[打开 R6 逐条复查页]({HTML_NAME}) · [原卷视觉评分证据]({VISUAL_NAME}) · [独立对比报告]({e(os.path.relpath(comparison, current))})
"""
    write_new(current / REPORT_NAME, json_bytes(report))
    write_new(report_md, markdown.encode())
    print(json.dumps({"status": report["status"], "report": str(current / REPORT_NAME)}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--r4", type=Path)
    parser.add_argument("--r5", type=Path)
    parser.add_argument("--r6", type=Path, required=True)
    parser.add_argument("--comparison", type=Path)
    parser.add_argument("--finalize-only", action="store_true")
    args = parser.parse_args()
    root = args.root.resolve()
    prior = (args.r4 or root / "output/phase2-v1-r4").resolve()
    r5 = (args.r5 or root / "output/phase2-v1-r5-display-r1").resolve()
    current = args.r6.resolve()
    require(prior.is_dir() and r5.is_dir() and current.is_dir() and len({prior, r5, current}) == 3,
            "Select an isolated existing R6 output directory")
    if not args.finalize_only:
        build_gallery(root, prior, r5, current)
    if args.comparison or args.finalize_only:
        comparison = (args.comparison or current / "retrieval-comparison.json").resolve()
        require(comparison.parent == current, "Comparison must belong to the selected R6 output directory")
        finalize(root, prior, r5, current, comparison)


if __name__ == "__main__":
    main()

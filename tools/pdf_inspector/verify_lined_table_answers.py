"""Verify lined table cells against native glyph boxes on their exact question PDF."""
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

import fitz


def point_box(box):
    return fitz.Rect(box["xMin"], box["yMin"], box["xMax"], box["yMax"])


def char_lines(page):
    flags = fitz.TEXTFLAGS_RAWDICT & ~fitz.TEXT_PRESERVE_IMAGES
    return [
        [(glyph["c"], fitz.Rect(glyph["bbox"]), span["font"])
         for span in line["spans"] for glyph in span["chars"]]
        for block in page.get_text("rawdict", flags=flags)["blocks"]
        for line in block.get("lines", [])
    ]


def same_box(a, b):
    return all(abs(x - y) < 0.01 for x, y in zip(a, b))


def in_quotes(text, position):
    quote = None
    for char in text[:position]:
        if char == quote:
            quote = None
        elif quote is None and char in {"'", '"'}:
            quote = char
    return quote is not None


def normalized_printed(text):
    # Spaces vary by PDF content stream. The prior table projection also
    # omitted separators that adjoin a removed run of dots.
    return re.sub(r"[\s,]+", "", text)


def verify_cell(indexed_lines, cell, page):
    cell_box = point_box(cell["bbox"])
    lines = ([(char, bbox, font) for char, bbox, font in line
              if cell_box.contains(fitz.Point((bbox.x0 + bbox.x1) / 2, (bbox.y0 + bbox.y1) / 2))]
             for line in indexed_lines)
    lines = sorted(filter(None, lines), key=lambda line: (round(line[0][1].y0, 1), line[0][1].x0))
    expected = {line["sourceSpanId"]: point_box(line["bbox"]) for line in cell["answerLines"]}
    seen = set()
    rows = []
    frozen_text = []
    mixed = bool(cell["text"].strip())
    for chars in lines:
        text = "".join(char for char, _bbox, _font in chars)
        parts = []
        cursor = 0
        printed_cursor = 0
        printed_parts = []
        for dot in re.finditer(r"[.\u2024\u2026]{6,}", text):
            if in_quotes(text, dot.start()):
                continue
            run = fitz.Rect(chars[dot.start()][1])
            for _char, bbox, _font in chars[dot.start() + 1:dot.end()]:
                run |= bbox
            matches = [span for span, bbox in expected.items() if same_box(bbox, run)]
            if len(matches) > 1 or any(span in seen for span in matches) or not cell_box.contains(run):
                raise ValueError("Ambiguous native answer line")
            if not matches and not mixed:
                raise ValueError("Undeclared native dots in a blank answer cell")
            if matches:
                span = matches[0]
                seen.add(span)
                printed_parts.append(text[printed_cursor:dot.start()])
                printed_cursor = dot.end()
                slot_id = span
            else:
                slot_id = f"{page}:native-dots:{run.x0:.3f}:{run.y0:.3f}"
            if dot.start() > cursor:
                parts.append({"text": text[cursor:dot.start()]})
            parts.append({"slotId": slot_id, "widthPoints": round(run.width, 3),
                          **({"sourceSpanId": matches[0]} if matches else {}),
                          "bbox": list(run)})
            cursor = dot.end()
        if cursor < len(text):
            parts.append({"text": text[cursor:]})
        printed_parts.append(text[printed_cursor:])
        frozen_text.append("".join(printed_parts))
        code = any(re.search(r"courier|consolas|mono", font, re.I) for _char, _bbox, font in chars)
        numbered = (len(parts) >= 2 and re.fullmatch(r"\s*\d+[.)]?\s*", parts[0].get("text", ""))
                    and "slotId" in parts[1] and all(not part.get("text", "").strip() for part in parts[2:])
                    and len(parts) < 4)
        rows.append({"code": code, "numbered": bool(numbered), "parts": parts})

    if seen != expected.keys() or normalized_printed("".join(frozen_text)) != normalized_printed(cell["text"]):
        raise ValueError("Native glyphs do not reproduce the bound printed cell")
    # Standalone printed lines are one logical answer field. Mixed cells keep
    # each physical blank independently amongst their fixed printed fragments.
    return {"rowIndex": cell["rowIndex"], "columnIndex": cell["columnIndex"],
            "lineCount": len(seen), **({"printedAnswerRows": rows} if mixed else {})}


def verify(root, requests):
    by_source = defaultdict(list)
    for request in requests:
        by_source[(request["url"], request["pdfSha256"])].append(request)
    results = {}
    corpus = (root / "public" / "textbook_syllabus" / "pastpaper").resolve()
    for (url, expected_sha), tables in by_source.items():
        source = root / "public" / url.lstrip("/")
        if not source.resolve().is_relative_to(corpus) or source.resolve() != source:
            raise ValueError("Lined table source is outside the direct paper archive")
        source_bytes = source.read_bytes()
        if sha256(source_bytes).hexdigest() != expected_sha:
            raise ValueError("Lined table PDF changed")
        with fitz.open(stream=source_bytes, filetype="pdf") as document:
            pages = {number: char_lines(document[number - 1]) for number in {table["page"] for table in tables}}
            for table in tables:
                cells = []
                for cell in table["cells"]:
                    try:
                        cells.append(verify_cell(pages[table["page"]], cell, table["page"]))
                    except ValueError as error:
                        raise ValueError(f"{table['nodeId']} row {cell['rowIndex']} column {cell['columnIndex']}: {error}") from error
                results[table["nodeId"]] = {"pdfSha256": expected_sha, "page": table["page"], "cells": cells}
    return results


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    requests = json.loads(Path(sys.argv[2]).read_text())
    print(json.dumps(verify(root, requests), ensure_ascii=False))


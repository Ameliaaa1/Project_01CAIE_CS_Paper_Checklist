"""Project native Cambridge marking tables to a local source-cited dataset."""
from __future__ import annotations

import argparse
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from contextlib import redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

import pymupdf

from extract_text_blocks import legacy_symbol_text


REFERENCE = re.compile(r"^[1-9]\d?(?:\([a-z0-9ivx]+\))*$")
SECTION = re.compile(r"^section [A-Z]$", re.I)
BULLET = re.compile(r"^(?:[•●▪◦○\uf0b7]|[-−–]\s|MP\s*\d+\b)")
PROGRAM = re.compile(
    r"^(?:(?:DECLARE|CONSTANT|PROCEDURE|ENDPROCEDURE|FUNCTION|ENDFUNCTION|IF|THEN|ELSE|ENDIF|"
    r"FOR|NEXT|ENDFOR|WHILE|ENDWHILE|REPEAT|UNTIL|CASE|ENDCASE|INPUT|OUTPUT|RETURN)\b"
    r"|CALL\s+[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\s*\(|\s*$)"
    r"|def\s+\w+\(|Sub\s+\w+\(|//"
    r"|(?:\d+\s*:\s*|\d+\s+)?(?:FOR\s+)?[A-Za-z_]\w*(?:\s*\[[^\]]+\]|\.[A-Za-z_]\w*)*"
    r"\s*(?:←|\uf0ac|<-))"
)
CALL_EXPRESSION = re.compile(r"[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*\([^()]*\)")
SQL_DECLARATION = re.compile(
    r"(?:[A-Za-z_]\w*\s+(?:INTEGER|REAL|CURRENCY|REAL/CURRENCY|BOOLEAN|VARCHAR\s*\(\d+\))\s+NOT NULL,"
    r"|PRIMARY KEY\s*\([A-Za-z_]\w*\))"
)
ADOBE_SYMBOL_SLOTS = {0x20: " ", 0x2b: "+", 0x2d: "−", 0x3c: "<", 0x3e: ">",
                      0xa5: "∞", 0xac: "←", 0xb1: "±", 0xb4: "×", 0xb7: "•"}
MARK_SCHEME_WINGDINGS_SLOTS = {
    "wingdings": {0xdf: "←", 0xf0: "⇨", 0xfe: "☑"},
    "wingdings2": {0x20: " ", 0x50: "✓"},
    "wingdings3": {0x21: "←"},
}
WITHDRAWN = re.compile(r"\bquestion has been removed from the question paper\b", re.I)
EXPLICIT_MARKS = re.compile(r"^(\d{1,2}) marks? for(?::|\s)", re.I)
LANGUAGES = re.compile(r"^(?:Python(?:\s*3)?|VB(?:\.NET)?|Java(?:\s*\d+)?|Pseudocode)$", re.I)
QUERY_GRID_LABELS = ("field:", "table:", "sort:", "show:", "criteria:", "or:")


def normalize_reference(value):
    ref = re.sub(r"\s+", "", value.casefold())
    if REFERENCE.fullmatch(ref):
        return ref
    before = ref
    ref = re.sub(r"^([1-9]\d?)([a-z])(?=\(|$)", r"\1(\2)", ref)
    ref = re.sub(r"^([1-9]\d?\([a-z])(?=\([ivx]+\)$)", r"\1)", ref)
    return ref if ref != before and REFERENCE.fullmatch(ref) else None


def box_values(box):
    return [round(coord, 3) for coord in box]


def union_box(boxes):
    bbox = pymupdf.Rect()
    for box in boxes:
        bbox |= pymupdf.Rect(box)
    return bbox


def glyph_position(face, code, origin):
    return face, code, tuple(round(axis, 4) for axis in origin)


def source_symbol(face, char):
    value = ord(char)
    if 0xf000 <= value <= 0xf0ff:
        slot = value - 0xf000
        if re.fullmatch(r"Symbol(?:MT)?", face, re.I):
            return ADOBE_SYMBOL_SLOTS.get(slot)
        replacement = MARK_SCHEME_WINGDINGS_SLOTS.get(face.casefold().removesuffix("-regular"), {}).get(slot)
        if replacement is not None:
            return replacement
    return legacy_symbol_text(face, char)


def proved_symbol_slots(page, source, fonts):
    candidates = {
        glyph_position(span["font"], ord(char["c"]), char["origin"]): replacement
        for block in source["blocks"] for line in block.get("lines", []) for span in line["spans"]
        for char in span["chars"] if (replacement := source_symbol(span["font"], char["c"]))
    }
    if not candidates:
        return {}
    resources = defaultdict(set)
    for xref, _, _, face, *_ in page.get_fonts(full=True):
        resources[face.split("+")[-1]].add(xref)
    proof = {}
    for run in page.get_texttrace():
        if run["type"] != 0 or run["opacity"] <= 0:
            continue
        face = run["font"]
        for code, glyph, origin, _ in run["chars"]:
            key = glyph_position(face, code, origin)
            display = candidates.get(key)
            if not display or glyph <= 0:
                continue
            xrefs = resources[face]
            if len(xrefs) != 1:
                continue
            [xref] = xrefs
            if xref not in fonts:
                # Public PyMuPDF APIs keep native reference ownership safe.
                # The observed face and positioned glyph must bind a single
                # embedded symbol font, or the exact printed raw slot stays.
                try:
                    fonts[xref] = bool(page.parent.extract_font(xref)[3])
                except (RuntimeError, ValueError):
                    fonts[xref] = False
            if fonts[xref]:
                proof[key] = {"glyphId": glyph, "fontXrefs": [xref], "sourceText": chr(code),
                              "displayText": display, "kind": "VISIBLE_EMBEDDED_SYMBOL_FONT_SLOT"}
    return proof


def native_spans(page, fonts):
    # rawdict content follows the internal glyph positions. Physical cell
    # selection uses rotated top-left coordinates throughout.
    source = page.get_text("rawdict", flags=pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
    proof = proved_symbol_slots(page, source, fonts)
    result = []
    for b, block in enumerate(source["blocks"]):
        for l, line in enumerate(block.get("lines", [])):
            for s, span in enumerate(line["spans"]):
                chars = [char for char in span["chars"] if len(char["bbox"]) == 4]
                if not any(char["c"].strip() for char in chars):
                    continue
                positions = [(pymupdf.Rect(char["bbox"]) * page.rotation_matrix) for char in chars]
                result.append({
                    "blockIndex": b,
                    "lineIndex": l,
                    "spanIndex": s,
                    "font": span["font"],
                    "flags": span["flags"],
                    "bbox": union_box(positions),
                    "chars": [char["c"] for char in chars],
                    "glyphDecodings": [proof.get(glyph_position(span["font"], ord(char["c"]), char["origin"]))
                                       for char in chars],
                    "charBoxes": positions,
                })
    return result


def center_in(inner, outer):
    return outer.x0 <= (inner.x0 + inner.x1) / 2 < outer.x1 and outer.y0 <= (inner.y0 + inner.y1) / 2 < outer.y1


def clip_source(spans, box):
    pieces = []
    for span in spans:
        if not span["bbox"].intersects(box):
            continue
        indices = [i for i, bbox in enumerate(span["charBoxes"]) if center_in(bbox, box)]
        if not indices:
            continue
        for group in groups_of_consecutive_indices(indices):
            texts = [span["chars"][i] for i in group]
            raw_text = "".join(texts)
            if not raw_text.strip():
                continue
            glyphs = {index: span["glyphDecodings"][index] for index in group if span["glyphDecodings"][index]}
            text = "".join(glyphs[index]["displayText"] if index in glyphs else span["chars"][index]
                           for index in group)
            pieces.append({
                "blockIndex": span["blockIndex"], "lineIndex": span["lineIndex"],
                "spanIndex": span["spanIndex"], "charStart": group[0], "charEnd": group[-1] + 1,
                "text": text, "sourceText": raw_text,
                "bbox": box_values(union_box(span["charBoxes"][i] for i in group)),
                "visibleStartX": round(min((span["charBoxes"][i].x0 for i, char in zip(group, text)
                                            if not char.isspace()), default=span["charBoxes"][group[0]].x0), 3),
                "font": span["font"], "flags": span["flags"],
                **({"glyphDecodings": [{"charIndex": index, **evidence} for index, evidence in glyphs.items()]} if glyphs else {}),
                **underline_style(span, group),
            })
    return pieces


def groups_of_consecutive_indices(indices):
    group = []
    for index in indices:
        if group and index != group[-1] + 1:
            yield group
            group = []
        group.append(index)
    if group:
        yield group


def underline_style(span, indices):
    """Project a native underline only within the selected character range."""
    covered = span.get("underlinedChars")
    if not covered:
        return {}
    ink = [index for index in indices if not span["chars"][index].isspace()]
    if not ink or not any(index in covered for index in ink):
        return {}
    if all(index in covered for index in ink):
        return {"underline": True}
    return {"underlineRanges": [{"charStart": group[0], "charEnd": group[-1] + 1}
                                for group in groups_of_consecutive_indices(index for index in indices if index in covered)]}


def native_underline_strokes(drawings, rotation, table_cells):
    rectangles = []
    for drawing in drawings:
        fill = drawing.get("fill")
        stroke = drawing.get("color")
        for item in drawing["items"]:
            if item[0] == "re" and fill and max(fill) <= .28 and drawing.get("fill_opacity", 1) >= .9:
                box = pymupdf.Rect(item[1]) * rotation
            elif (item[0] == "l" and stroke and max(stroke) <= .28
                  and drawing.get("stroke_opacity", 1) >= .9 and (drawing.get("width") or 0) <= 1.8):
                start, end = (point * rotation for point in item[1:3])
                if abs(start.y - end.y) > .25:
                    continue
                box = pymupdf.Rect(min(start.x, end.x), min(start.y, end.y), max(start.x, end.x), max(start.y, end.y))
            else:
                continue
            if not (0 <= box.height <= 1.8 and box.width >= 2 and box.width >= 4 * box.height):
                continue
            y = (box.y0 + box.y1) / 2
            # Rows and partial horizontal cell rules are not text styling.
            if any(min(abs(y - cell.y0), abs(y - cell.y1)) <= .9
                   and min(cell.x1, box.x1) - max(cell.x0, box.x0) >= .90 * cell.width
                   for cell in table_cells):
                continue
            rectangles.append(box)
    return rectangles


def attach_native_underlines(spans, strokes):
    for stroke in strokes:
        y = (stroke.y0 + stroke.y1) / 2
        by_line = defaultdict(list)
        for span in spans:
            bounds = span["bbox"]
            if (y < bounds.y1 - 1.5 or y > bounds.y1 + 3.5
                    or bounds.x1 <= stroke.x0 or bounds.x0 >= stroke.x1):
                continue
            for index, (char, box) in enumerate(zip(span["chars"], span["charBoxes"])):
                if not char.isspace() and stroke.x0 - .25 <= (box.x0 + box.x1) / 2 <= stroke.x1 + .25:
                    by_line[(span["blockIndex"], span["lineIndex"])].append((span, index, char, box))
        matches = []
        for chars in by_line.values():
            ink = union_box(box for _, _, _, box in chars)
            if (any(char.isalnum() for _, _, char, _ in chars)
                    and abs(ink.x0 - stroke.x0) <= 2 and abs(ink.x1 - stroke.x1) <= 2
                    and min(ink.x1, stroke.x1) - max(ink.x0, stroke.x0) >= .85 * stroke.width):
                matches.append(chars)
        # Ambiguous vertical neighbors are left without a style claim.
        if len(matches) != 1:
            continue
        span_ranges = {}
        for span, index, _, _ in matches[0]:
            if id(span) not in span_ranges:
                span_ranges[id(span)] = (span, [])
            span_ranges[id(span)][1].append(index)
        for span, indices in span_ranges.values():
            span.setdefault("underlinedChars", set()).update(range(min(indices), max(indices) + 1))


def is_mono(span):
    return span["flags"] & 8 or bool(re.search(r"courier|consolas|mono", span["font"], re.I))


def has_monospace_text(spans):
    # PDF punctuation can use a different embedded font from the code itself.
    text_spans = [span for span in spans if any(char.isalnum() for char in span["text"])]
    return bool(text_spans) and all(is_mono(span) for span in text_spans)


def span_y(span):
    return (span["bbox"][1] + span["bbox"][3]) / 2


def physical_lines(pieces):
    # Glyph metrics differ slightly on the same physical line, for example a
    # bullet glyph can be raised two points relative to its following text.
    rows = []
    for piece in sorted(pieces, key=lambda p: (span_y(p), p["bbox"][0])):
        if not rows or span_y(piece) - span_y(rows[-1][0]) > 3.2:
            rows.append([])
        rows[-1].append(piece)
    for row in rows:
        ordered = sorted(row, key=lambda p: p["bbox"][0])
        display_parts = []
        for piece in ordered:
            if (display_parts and not display_parts[-1][-1:].isspace() and not piece["text"][:1].isspace()
                and piece["bbox"][0] - previous["bbox"][2] >= .8):
                display_parts.append(" ")
            display_parts.append(piece["text"])
            previous = piece
        box = union_box(piece["bbox"] for piece in row)
        yield {"text": "".join(display_parts).rstrip(), "bbox": box_values(box),
               "visibleStartX": min((piece["visibleStartX"] for piece in row if piece["text"].strip()),
                                    default=box.x0),
               "sourceSpans": ordered}


def clipped_lines(spans, box):
    return list(physical_lines(clip_source(spans, box)))


def cell_evidence(box, spans):
    lines = clipped_lines(spans, box)
    return {"bbox": box_values(box), "text": "\n".join(line["text"] for line in lines), "lines": lines}


def header_profile(values, row, table_box):
    labels = {str(value or "").strip().casefold(): i for i, value in enumerate(values)}
    q, a, m = labels.get("question"), labels.get("answer"), labels.get("marks", labels.get("mark"))
    if q is None or a is None or m is None or not q < a < m:
        return None
    qbox, abox, mbox = (pymupdf.Rect(row.cells[i]) for i in (q, a, m))
    if abox.width < table_box.width * .3 or qbox.width >= abox.width or mbox.x0 < abox.x1 - .2:
        return None
    return [qbox.x0, abox.x0, mbox.x0, mbox.x1, table_box.x1]


def comparable_rails(a, b):
    return bool(a and b) and all(abs(x-y) <= 16 for x, y in zip(a, b))


def rank_normalize(text):
    return re.sub(r"\s+", " ", text.strip()).casefold()


def table_grid_cells(table):
    return [pymupdf.Rect(cell) for row in table.rows for cell in row.cells if cell]


def cell_layout(cell, evidence, fills, native_boxes):
    lines = evidence["lines"]
    for line in lines:
        if has_monospace_text(line["sourceSpans"]):
            line["code"] = True
    if lines:
        left = [line["visibleStartX"] - cell.x0 for line in lines]
        # PDF text spans often end in a positioning space. Excluding blank
        # glyphs avoids turning precisely centred numbers into left alignments.
        right = [cell.x1 - max((native_boxes[(span["blockIndex"], span["lineIndex"], span["spanIndex"])][index].x1
                               for span in line["sourceSpans"]
                               for index, char in enumerate(span["text"], span["charStart"])
                               if not char.isspace()), default=line["bbox"][2]) for line in lines]
        center_tolerance = max(2, min(4, cell.width * .025))
        if all(abs(l - r) <= center_tolerance for l, r in zip(left, right)):
            evidence["align"] = "center"
        elif min(right) >= -.5 and max(right) <= max(7, cell.width * .09) and min(left) > max(right) + 3:
            evidence["align"] = "right"
        else:
            evidence["align"] = "left"
    # Prefer the last qualifying painted rectangle, as in the PDF paint order.
    # Glyph-sized fills and borders cannot establish a whole-cell background.
    for rect, color in reversed(fills):
        if (cell & rect).get_area() >= .75 * cell.get_area():
            evidence["backgroundFill"] = color
            break


def table_structure(bbox, cells, spans, cell_roles=None, fills=()):
    cell_roles = cell_roles or {}
    grid = [cell for cell in cells if tuple(cell) not in cell_roles]
    grid_bbox = union_box(grid)
    row_y = sorted({round(cell.y0, 2) for cell in cells})
    col_x = sorted({round(cell.x0, 2) for cell in cells})
    native_boxes = {(span["blockIndex"], span["lineIndex"], span["spanIndex"]): span["charBoxes"] for span in spans}
    rows = []
    for y in row_y:
        row = []
        for cell in sorted((cell for cell in cells if round(cell.y0, 2) == y), key=lambda cell: cell.x0):
            c = cell_evidence(cell, spans)
            cell_layout(cell, c, fills, native_boxes)
            role = cell_roles.get(tuple(cell))
            if role:
                c["role"] = role
                if role == "ROW_LABEL":
                    c["logicalText"] = "".join(c["text"].splitlines())
            row.append({
                "rowIndex": row_y.index(y),
                "columnIndex": col_x.index(round(cell.x0, 2)),
                "rowSpan": sum(cell.y0 - .05 <= r < cell.y1 - .05 for r in row_y),
                "colSpan": sum(cell.x0 - .05 <= c2 < cell.x1 - .05 for c2 in col_x),
                **c,
            })
        rows.append(row)
    return {"type": "TABLE", "bbox": box_values(bbox), "rows": rows,
            **({"gridBbox": box_values(grid_bbox)} if cell_roles else {})}


def rectangular_fills(drawings, rotation):
    fills = []
    for drawing in drawings:
        color = drawing.get("fill")
        if not color or len(color) not in (1, 3) or drawing.get("fill_opacity", 1) < .98:
            continue
        rgb = tuple(round(value, 4) for value in (color * 3 if len(color) == 1 else color))
        if max(rgb) <= .01 or min(rgb) >= .99:
            continue
        fills.extend((pymupdf.Rect(item[1]) * rotation, rgb)
                     for item in drawing["items"] if item[0] == "re")
    return fills


def has_standalone_code_cue(text, spans):
    return bool(text) and bool(LANGUAGES.fullmatch(text) or PROGRAM.match(text)
                               or (spans and all(is_mono(span) for span in spans)))


def has_code_typography(text, spans):
    return has_monospace_text(spans) or bool(
        len(spans) > 1 and spans[0]["text"].strip().isdigit() and text
        and PROGRAM.match(text.split(maxsplit=1)[-1]) and has_monospace_text(spans[1:])
    )


def is_mixed_font_code_continuation(line, previous):
    # Require an adjacent physical code row before treating markup in a
    # proportional font as part of code. An inline identifier alone is not code.
    if line["bbox"][1] - previous["bbox"][3] >= 8:
        return False
    spans = [span for span in line["sourceSpans"] if any(char.isalnum() for char in span["text"])]
    if not any(is_mono(span) for span in spans):
        return False
    text = line["text"].strip()
    prior = previous["text"].strip()
    if SQL_DECLARATION.fullmatch(text):
        return bool(re.search(r"\bNOT NULL,$", prior))
    if not is_mono(spans[0]):
        return False
    leading = spans[0]["text"].strip()
    if len(spans) == 2 and not is_mono(spans[1]) and spans[1]["text"].strip().isalpha():
        return bool((leading.startswith("PRINT ") or CALL_EXPRESSION.fullmatch(leading))
                    and abs(line["visibleStartX"] - previous["visibleStartX"]) < 3)
    if len(spans) == 3 and is_mono(spans[-1]):
        trailing = spans[-1]["text"].strip()
        if trailing in ("THEN", "DO") and re.match(r"(?:IF|ELSEIF|WHILE)\b", prior):
            return not re.search(r"\b(?:THEN|DO)\b", prior)
        return (prior.startswith(("FROM ", "WHERE ")) and leading.startswith("WHERE ")
                and spans[1]["text"].strip() == "or" and trailing.startswith("WHERE "))
    return False


def split_content_blocks(lines):
    blocks = []
    for line in lines:
        t = line["text"].strip()
        spans = line["sourceSpans"]
        previous = blocks[-1] if blocks else None
        standalone_code = has_standalone_code_cue(t, spans)
        # Monospaced arithmetic can wrap to a row starting with a minus.
        if BULLET.match(t) and not (t[0] in "-−–" and has_monospace_text(spans)):
            kind = "LIST"
        elif standalone_code or has_code_typography(t, spans) or (
            previous and previous["type"] == "PSEUDOCODE" and is_mixed_font_code_continuation(line, previous["lines"][-1])
        ):
            kind = "PSEUDOCODE"
        else:
            kind = "PARAGRAPH"
        # A printed bullet can wrap into an indented line with code typography.
        if previous and kind != "LIST" and previous["type"] == "LIST" and not standalone_code:
            bullet = next((r for r in reversed(previous["lines"]) if r.get("startsItem")), None)
            if (bullet and line["bbox"][0] > bullet["bbox"][0] + 5
                and line["bbox"][1] - previous["lines"][-1]["bbox"][3] < 8):
                kind = "LIST"
        entry = {**line, **({"startsItem": True} if kind == "LIST" and BULLET.match(t) else {})}
        if previous and previous["type"] == kind:
            previous_line = previous["lines"][-1]
            gap = entry["bbox"][1] - previous_line["bbox"][3]
            # A physical blank line is a display boundary. Preserve the raw
            # line sequence so search text and character ownership stay stable.
            if gap > max(8, .8 * (entry["bbox"][3] - entry["bbox"][1])):
                entry["gapBeforePdfPoints"] = round(gap, 3)
            previous["lines"].append(entry)
        else:
            blocks.append({"type": kind, "lines": [entry]})
    for block in blocks:
        lines = block["lines"]
        block["bbox"] = box_values(union_box(line["bbox"] for line in lines))
        if block["type"] == "PSEUDOCODE":
            first_x = min(line["visibleStartX"] for line in lines)
            for line in lines:
                line["indentPdfPoints"] = round(line["visibleStartX"] - first_x, 3)
    return blocks


def query_grid_label_cells(area, bbox, cells, spans):
    # Establish the entire QBE label rail from six ordered native rows. A
    # wrapped word such as Criteri / a: is still one label in one row.
    row_heights = sorted({(round(c.y0, 2), round(c.y1, 2)) for c in cells})
    if len(row_heights) not in (6, 7) or any(top != prior_bottom
            for (_, prior_bottom), (top, _) in zip(row_heights, row_heights[1:])):
        return []
    for top, bottom in row_heights:
        if not any(round(c.y0, 2) == top and round(c.y1, 2) == bottom
                   and abs(c.x0 - bbox.x0) < .05 for c in cells):
            return []
    label_rail = max(area.x0, bbox.x0 - 64)
    labels = [pymupdf.Rect(label_rail, top, bbox.x0, bottom)
              for top, bottom in row_heights[:len(QUERY_GRID_LABELS)]]
    ink = []
    for expected, cell in zip(QUERY_GRID_LABELS, labels):
        lines = clipped_lines(spans, cell)
        label = re.sub(r"\s+", "", "".join(line["text"] for line in lines)).casefold()
        if label != expected or any(line["bbox"][0] < cell.x0 - 1 or line["bbox"][2] > cell.x1 + 1
                                    for line in lines):
            return []
        ink.append(union_box(line["bbox"] for line in lines))
    lefts = [box.x0 for box in ink]
    if not (all(bbox.x0 - box.x1 <= 12 for box in ink) or max(lefts) - min(lefts) <= 2):
        return []
    left = max(area.x0, min(lefts) - .5)
    return [pymupdf.Rect(left, cell.y0, cell.x1, cell.y1) for cell in labels]


def query_grid_row_scores(area, bbox, labels, spans):
    scores = []
    for row in labels:
        rail = pymupdf.Rect(bbox.x1, row.y0, min(area.x1, bbox.x1 + 30), row.y1)
        lines = clipped_lines(spans, rail)
        if len(lines) != 1 or not re.fullmatch(r"\([1-9]\d?\)", lines[0]["text"].strip()):
            continue
        ink = lines[0]["bbox"]
        if 0 <= ink[0] - bbox.x1 <= 10 and ink[2] <= rail.x1 and row.y0 <= ink[1] < ink[3] <= row.y1:
            scores.append((row, ink[2]))
    if not scores:
        return []
    # One narrow external rail, sharing the native data row boundaries.
    right = min(area.x1, max(edge for _, edge in scores) + .5)
    return [pymupdf.Rect(bbox.x1, row.y0, right, row.y1) for row, _ in scores]


def isolated_query_grids(area, cells, occupied, spans):
    # The table finder exposes the strict ruled cells even when its native
    # table grouping omits a one-column grid. Adjacent enclosed cells alone
    # are insufficient: all six QBE labels must independently bind to them.
    rails = defaultdict(list)
    for cell in cells:
        if area.contains(cell) and not any(cell.intersects(box) for box in occupied):
            rails[(round(cell.x0, 2), round(cell.x1, 2))].append(cell)
    for column in rails.values():
        runs = []
        for cell in sorted(column, key=lambda box: box.y0):
            if not runs or abs(runs[-1][-1].y1 - cell.y0) > .05:
                runs.append([])
            runs[-1].append(cell)
        for grid in runs:
            if len(grid) not in (6, 7):
                continue
            bbox = union_box(grid)
            labels = query_grid_label_cells(area, bbox, grid, spans)
            if labels:
                yield bbox, grid, labels


def external_column_heading_cells(area, bbox, cells, spans):
    # A single bold heading per column, in a common physical row directly
    # above an enclosed two-column grid, belongs to that grid even when no
    # rule surrounds the headings. The real grid rails supply column bounds.
    first_row = sorted((cell for cell in cells if abs(cell.y0 - bbox.y0) < .05),
                       key=lambda cell: cell.x0)
    if len(first_row) != 2 or len(cells) < 4 or abs(first_row[0].x1 - first_row[1].x0) > .05:
        return []
    band_top = max(area.y0, bbox.y0 - 18)
    zones = [pymupdf.Rect(cell.x0, band_top, cell.x1, bbox.y0) for cell in first_row]
    lines = [clipped_lines(spans, zone) for zone in zones]
    if not all(len(group) == 1 for group in lines):
        return []
    headings = [group[0] for group in lines]
    if abs(span_y(headings[0]) - span_y(headings[1])) > 1.5:
        return []
    for label, zone in zip(headings, zones):
        left, _, right, bottom = label["bbox"]
        if (not re.fullmatch(r"[A-Za-z][A-Za-z /()-]*", label["text"])
            or not all(piece["flags"] & 16 for piece in label["sourceSpans"])
            or not 0 <= bbox.y0 - bottom <= 8
            or not zone.x0 + 2 <= left < right <= zone.x1 - 2):
            return []
    # Reject a title or fragment crossing the native central rail.
    all_sources = char_keys(clip_source(spans, pymupdf.Rect(bbox.x0, band_top, bbox.x1, bbox.y0)))
    joined_sources = [piece for label in headings for piece in label["sourceSpans"]]
    if all_sources != char_keys(joined_sources):
        return []
    top = max(area.y0, min(label["bbox"][1] for label in headings) - .5)
    return [pymupdf.Rect(zone.x0, top, zone.x1, zone.y1) for zone in zones]


def nested_for_answer(area, table, all_tables, strict_cells, spans, fills):
    boxes = []
    for other in all_tables:
        bbox = pymupdf.Rect(other.bbox)
        if table is not other and area.contains(bbox) and bbox != area:
            boxes.append((bbox, table_grid_cells(other)))
    # A native subgrid can be recognized as rows of the outer grid where
    # Question and Marks span the entire answer region.
    internal = [cell for cell in table_grid_cells(table) if area.contains(cell)]
    row_rails = defaultdict(list)
    for cell in internal:
        row_rails[(round(cell.y0, 2), round(cell.y1, 2))].append(cell)
    grouped = []
    for _, row in sorted(row_rails.items()):
        if len(row) > 1:
            frame = union_box(row)
            if grouped and abs(frame.y0 - grouped[-1][0].y1) < 1:
                grouped[-1][0] |= frame
                grouped[-1][1].extend(row)
            else:
                grouped.append([frame, row])
    boxes.extend((bbox, cells) for bbox, cells in grouped if len(cells) >= 4)
    chosen = []
    for bbox, cells in sorted(boxes, key=lambda x: -x[0].get_area()):
        if chosen and any(bbox.intersects(prior) for prior, _ in chosen):
            continue
        chosen.append((bbox, cells))
    result = []
    recovered = list(isolated_query_grids(area, strict_cells, [bbox for bbox, _ in chosen], spans))
    for bbox, cells, labels in [*((box, cells, []) for box, cells in chosen), *recovered]:
        additions = labels or query_grid_label_cells(area, bbox, cells, spans)
        if additions:
            roles = {tuple(cell): "ROW_LABEL" for cell in additions}
            scores = query_grid_row_scores(area, bbox, additions, spans)
            additions = [*additions, *scores]
            roles.update({tuple(cell): "ROW_SCORE" for cell in scores})
        else:
            additions = external_column_heading_cells(area, bbox, cells, spans)
            roles = {tuple(cell): "COLUMN_HEADER" for cell in additions}
        expanded = union_box([bbox, *additions])
        result.append(table_structure(expanded, [*cells, *additions], spans, roles, fills))
    return result


def bind_horizontal_tables(tables, lines):
    """Associate source-proven floating-point bit grids and their printed captions."""
    grids = sorted((table for table in tables if len(table["rows"]) == 1
                    and all(re.fullmatch(r"[01]", cell["text"]) for cell in table["rows"][0])),
                   key=lambda table: (table["bbox"][1], table["bbox"][0]))
    for left, right in zip(grids, grids[1:]):
        lb, rb = left["bbox"], right["bbox"]
        if abs(lb[1] - rb[1]) > 1 or abs(lb[3] - rb[3]) > 1 or not 3 <= rb[0] - lb[2] <= 60:
            continue
        headings = [line for line in lines if " ".join(line["text"].split()).casefold() == "mantissa exponent"
                    and 0 <= lb[1] - line["bbox"][3] <= 12 and abs(line["bbox"][0] - lb[0]) <= 10]
        if len(headings) != 1:
            continue
        heading = headings[0]
        group = f"bit-grids:{lb[0]}:{lb[1]}"
        heading["horizontalCaptionFor"] = group
        for index, (table, caption) in enumerate(zip((left, right), heading["text"].split())):
            table.update({"horizontalGroup": group, "horizontalOrder": index, "caption": caption})


def isolate_detached_rubric_fragment(line):
    # A distant standalone word on a projected baseline is not part of this
    # allocation heading. Keep its complete native range as audit evidence.
    spans = line["sourceSpans"]
    if len(spans) != 2 or spans[0]["text"].strip().casefold() != "marks are available for:":
        return
    gap = spans[1]["bbox"][0] - spans[0]["bbox"][2]
    if spans[1]["text"].strip().casefold() == "to" and gap >= 100:
        line["displayText"] = spans[0]["text"].rstrip()
        line["displayExclusions"] = [{"spanIndex": 1, "sourceText": spans[1]["sourceText"],
                                      "bbox": spans[1]["bbox"], "gapPdfPoints": round(gap, 3),
                                      "reason": "DETACHED_FRAGMENT_AFTER_RUBRIC_HEADING"}]


def char_keys(spans):
    return {(span["blockIndex"], span["lineIndex"], span["spanIndex"], index)
            for span in spans for index in range(span["charStart"], span["charEnd"])
            if not span["sourceText"][index - span["charStart"]].isspace()}


def block_lines(block):
    if block["type"] == "TABLE":
        return [line for row in block["rows"] for cell in row for line in cell["lines"]]
    return block.get("lines", [])


def answer_figures(answer, tables, figure_boxes):
    for box, digest in figure_boxes:
        contained = answer.contains(box)
        fraction = (answer & box).get_area() / box.get_area()
        if not contained and (not center_in(box, answer) or fraction < .70):
            continue
        block = {"type": "FIGURE", "bbox": box_values(box), "sourceImageDigest": digest}
        nested_table = next((table for table in tables if pymupdf.Rect(
            table.get("gridBbox", table["bbox"])).contains(box)), None)
        if not contained or nested_table:
            block["ownership"] = {
                "method": "CONTAINED_IN_TABLE" if nested_table else "CENTER_AND_OVERLAP",
                "answerOverlap": round(fraction, 6),
                **({"tableBbox": nested_table.get("gridBbox", nested_table["bbox"])} if nested_table else {}),
            }
        yield block


def deduplicate_page_figures(parts):
    owners = defaultdict(list)
    for part in parts:
        for block in part["blocks"]:
            if block["type"] == "FIGURE":
                owners[(block["sourceImageDigest"], tuple(block["bbox"]))].append((part, block))
    for placements in owners.values():
        if len(placements) < 2:
            continue
        def affinity(placement):
            part, block = placement
            area = pymupdf.Rect(part["answerBbox"])
            return (area & pymupdf.Rect(block["bbox"])).get_area(), -area.get_area()
        best = max(map(affinity, placements))
        eligible = [entry for entry in placements if affinity(entry) == best]
        winner = eligible[0] if len(eligible) == 1 else None
        for placement in placements:
            if placement is not winner:
                part, block = placement
                part["blocks"].remove(block)


def add_blocks(answer, table, all_tables, strict_cells, spans, figure_boxes, fills):
    nested = nested_for_answer(answer, table, all_tables, strict_cells, spans, fills)
    pieces = clip_source(spans, answer)
    claimed = char_keys(p for block in nested for line in block_lines(block) for p in line["sourceSpans"])
    # Independently project non-table spans. A span that crossed a rail is
    # retained as its original partial glyph ranges.
    outside = []
    for span in pieces:
        indices = [i for i, c in enumerate(span["sourceText"], span["charStart"])
                   if (span["blockIndex"], span["lineIndex"], span["spanIndex"], i) not in claimed]
        if len(indices) == span["charEnd"] - span["charStart"]:
            outside.append(span)
        else:
            for group in groups_of_consecutive_indices(indices):
                # Preserve each original character interval rather than
                # re-creating an apparent colspan from a flattened string.
                original = next(raw for raw in spans if all(span[key] == raw[key]
                                for key in ("blockIndex", "lineIndex", "spanIndex")))
                start, end = group[0] - span["charStart"], group[-1] - span["charStart"] + 1
                if span["sourceText"][start:end].strip():
                    trimmed = {**span, "charStart": group[0], "charEnd": group[-1] + 1,
                               "bbox": box_values(union_box(original["charBoxes"][i] for i in group)),
                               "text": span["text"][start:end], "sourceText": span["sourceText"][start:end]}
                    trimmed["visibleStartX"] = round(min((original["charBoxes"][i].x0 for i, char
                                                          in zip(group, trimmed["text"]) if not char.isspace()),
                                                         default=trimmed["bbox"][0]), 3)
                    if "glyphDecodings" in trimmed:
                        trimmed["glyphDecodings"] = [glyph for glyph in trimmed["glyphDecodings"]
                                                     if group[0] <= glyph["charIndex"] <= group[-1]]
                    trimmed.pop("underline", None)
                    trimmed.pop("underlineRanges", None)
                    trimmed.update(underline_style(original, group))
                    outside.append(trimmed)
    outside_lines = list(physical_lines(outside))
    for line in outside_lines:
        isolate_detached_rubric_fragment(line)
    bind_horizontal_tables(nested, outside_lines)
    snippets = sorted([*outside_lines, *nested], key=lambda obj: (obj["bbox"][1], obj["bbox"][0]))
    pending, projected = [], []
    for snippet in snippets:
        if snippet.get("type") == "TABLE":
            projected.extend(split_content_blocks(pending))
            pending = []
            projected.append(snippet)
        else:
            pending.append(snippet)
    projected.extend(split_content_blocks(pending))
    projected.extend(answer_figures(answer, nested, figure_boxes))
    projected.sort(key=lambda obj: (obj["bbox"][1], obj["bbox"][0]))
    original = char_keys(pieces)
    emitted = [p for block in projected for line in block_lines(block) for p in line["sourceSpans"]]
    keys = char_keys(emitted)
    duplicate_chars = sum(len(char_keys([p])) for p in emitted) - len(keys)
    return projected, len(original), len(keys), len(original - keys), duplicate_chars


def row_records(table, table_id, header_excluded, rails, page_number, spans, all_tables, strict_cells, figure_boxes, fills):
    qx, ax, mx, mark_end, right = rails
    tablebox = pymupdf.Rect(table.bbox)
    cells = table_grid_cells(table)
    records = []
    for row in table.rows[header_excluded:]:
        first = row.cells[0]
        if not first:
            continue
        ref_rect = pymupdf.Rect(first)
        if abs(ref_rect.x0 - qx) > 2:
            continue
        section = False
        marks_cell = None
        is_open = ref_rect.x1 >= ax + 2
        source_bbox = pymupdf.Rect(qx, ref_rect.y0, right, ref_rect.y1)
        if is_open:
            ref = {"bbox": box_values(ref_rect), "text": "", "lines": []}
            answer = source_bbox
        else:
            ref = cell_evidence(ref_rect, spans)
            answer = pymupdf.Rect(ax, ref_rect.y0, mx, ref_rect.y1)
            mark_boxes = [c for c in cells if abs(c.x0 - mx) <= 2
                          and abs(c.y0 - ref_rect.y0) <= 2 and c.x1 >= mark_end - 2]
            mark_box = max(mark_boxes, key=lambda c: c.get_area(), default=None)
            marks_cell = cell_evidence(mark_box, spans) if mark_box is not None else None
        blocks, total, projected, missing, duplicate = add_blocks(answer, table, all_tables, strict_cells, spans, figure_boxes, fills)
        guidance = cell_evidence(pymupdf.Rect(mark_end, ref_rect.y0, right, ref_rect.y1), spans) if right - mark_end > 1 and not is_open else None
        text = "\n".join(line["text"] for block in blocks for line in block_lines(block))
        ref_text = ref["text"].strip()
        if SECTION.fullmatch(ref_text) or not ref_text and SECTION.fullmatch(text.strip()):
            section = True
        marks_text = (marks_cell or {}).get("text", "").strip()
        marks = int(marks_text) if re.fullmatch(r"\d{1,2}", marks_text) else None
        records.append({"page": page_number, "regionId": table_id, "bbox": box_values(source_bbox),
                        "kind": "SECTION" if section else "PRINTED_QUESTION_ROW",
                        "referenceCell": ref, "marksCell": marks_cell,
                        "answerBbox": box_values(answer), "blocks": blocks, "guidance": guidance,
                        "_open": is_open, "_marks": marks, "_text": text,
                        "_conservation": [total, projected, missing, duplicate]})
    return records


def rubric_support(entry):
    if not entry or not entry["marks"]:
        return False
    text = " ".join(entry["answerText"])
    if all(re.search(rf"\bA[O0]{objective}\b", text, re.I) for objective in (2, 3)):
        return True
    # Some papers print the general allocation outside the question table.
    # Bind the rubric only after a uniquely preceding, marked programming
    # response and an independently printed example heading for that total.
    return bool(re.search(rf"\bExample\s+{entry['marks']}\s*[- ]mark\b", text, re.I))


def marks_in_answer(blocks):
    # The mark cell is authoritative when populated. Otherwise accept an
    # unambiguous explicit allocation printed on the very first answer line.
    lines = [line for block in blocks if block["type"] != "TABLE" for line in block_lines(block)]
    if not lines:
        return None
    candidates = [(int(m[1]), line) for line in lines if (m := EXPLICIT_MARKS.match(line["text"].strip()))]
    if len(candidates) != 1 or candidates[0][1] is not lines[0]:
        return None
    return candidates[0]


def source_ms(data):
    root, manifest = data
    pdf_file = root / manifest["sourcePath"]
    previous = None
    last_rails = None
    doc_hash = hashlib.sha256(pdf_file.read_bytes()).hexdigest()
    if doc_hash != manifest["fileHash"]:
        raise ValueError(f"MS source identity changed: {manifest['sourcePath']}")
    output = {"paperGroupId": manifest["paperGroupId"], "sourcePath": manifest["sourcePath"],
              "sourcePdfSha256": doc_hash, "pageCount": 0, "entries": [], "pages": [],
              "sections": [], "issues": []}
    with pymupdf.open(pdf_file) as pdf:
        output["pageCount"] = len(pdf)
        fonts = {}
        for page in pdf:
            spans = native_spans(page, fonts)
            display = page.rect
            landscape = display.width > display.height
            page_report = {"page": page.number + 1, "width": display.width, "height": display.height,
                           "nativeRegionCount": 0, "answerSourceCharCount": 0, "projectedAnswerCharCount": 0,
                           "issues": []}
            output["pages"].append(page_report)
            if page.number == 0:
                continue
            with redirect_stdout(io.StringIO()):
                table_finder = page.find_tables(strategy="lines_strict")
            strict_cells = [pymupdf.Rect(cell) for cell in table_finder.cells]
            drawings = page.get_drawings()
            attach_native_underlines(spans, native_underline_strokes(drawings, page.rotation_matrix, strict_cells))
            tables = sorted(table_finder.tables, key=lambda t:(t.bbox[1], t.bbox[0], -pymupdf.Rect(t.bbox).get_area()))
            figures = [(pymupdf.Rect(im["bbox"]) * page.rotation_matrix, im["digest"].hex()) for im in page.get_image_info(hashes=True)
                       if pymupdf.Rect(im["bbox"]).get_area() > 120]
            figures = list({(tuple(rect), digest): (rect, digest) for rect, digest in figures}.values())
            fills = rectangular_fills(drawings, page.rotation_matrix)
            recognized = []
            page_parts = []
            for index, table in enumerate(tables):
                tb = pymupdf.Rect(table.bbox)
                if any(parent.contains(tb) for parent in recognized):
                    continue
                rows = table.extract()
                if not rows:
                    continue
                region_id = f"{page.number + 1}:MS_GRID:{index + 1}"
                rails = header_profile(rows[0], table.rows[0], tb)
                header = 1
                if not rails:
                    first = rows[0]
                    number = normalize_reference(str(first[0] or ""))
                    mark = str(first[2] or "").strip() if len(first) >= 3 else ""
                    if number and re.fullmatch(r"\d{1,2}", mark) and all(table.rows[0].cells[:3]):
                        qr, ar, mr = (pymupdf.Rect(cell) for cell in table.rows[0].cells[:3])
                        candidate = [qr.x0, ar.x0, mr.x0, mr.x1, tb.x1]
                        if comparable_rails(last_rails, candidate):
                            rails, header = candidate, 0
                    elif ("marking instructions" in rank_normalize(str(first[0]))
                          and re.match(r"^A[O0][23]\b", str(rows[1][0] or "").strip(), re.I)
                          if len(rows) > 1 else False):
                        if not rubric_support(previous):
                            page_report["issues"].append({"code": "UNBOUND_RUBRIC", "regionId": region_id})
                            continue
                        cells = table_grid_cells(table)
                        block = table_structure(tb, cells, spans, fills=fills)
                        part = {"page": page.number + 1, "regionId": region_id, "bbox": box_values(tb), "kind": "RUBRIC",
                                "referenceCell": None, "marksCell": None, "answerBbox": box_values(tb), "blocks": [block]}
                        previous["parts"].append(part)
                        page_parts.append(part)
                        previous["sourcePages"] = sorted(set([*previous["sourcePages"], page.number + 1]))
                        previous["answerText"].extend(line["text"] for line in block_lines(block))
                        keys = char_keys(s for line in block_lines(block) for s in line["sourceSpans"])
                        whole = char_keys(clip_source(spans, tb))
                        page_report["answerSourceCharCount"] += len(whole)
                        page_report["projectedAnswerCharCount"] += len(keys)
                        if keys != whole:
                            page_report["issues"].append({"code": "RUBRIC_CONTENT_NOT_CONSERVED", "regionId": region_id})
                        recognized.append(tb)
                        continue
                if not rails:
                    continue
                last_rails = rails
                recognized.append(tb)
                records = row_records(table, region_id, header, rails, page.number + 1, spans, tables, strict_cells, figures, fills)
                for record in records:
                    counts = record.pop("_conservation")
                    is_open = record.pop("_open")
                    marks = record.pop("_marks")
                    answer_text = record.pop("_text")
                    page_report["answerSourceCharCount"] += counts[0]
                    page_report["projectedAnswerCharCount"] += counts[1]
                    if counts[2] or counts[3]:
                        page_report["issues"].append({"code": "ANSWER_CONTENT_NOT_CONSERVED",
                                                      "regionId": region_id, "counts": counts})
                    printed_ref = record["referenceCell"]["text"].strip()
                    if record["kind"] == "SECTION":
                        output["sections"].append(record)
                        page_parts.append(record)
                        previous = None
                        continue
                    normalized = normalize_reference(printed_ref)
                    can_continue = bool(previous and previous["sourcePages"][-1] in (page.number, page.number + 1))
                    if not normalized and not printed_ref and not marks and (is_open or answer_text):
                        if can_continue:
                            record["kind"] = "CONTINUATION"
                            previous["parts"].append(record)
                            page_parts.append(record)
                            previous["sourcePages"] = sorted(set([*previous["sourcePages"], page.number + 1]))
                            previous["answerText"].extend(line["text"] for block in record["blocks"] for line in block_lines(block))
                            continue
                    if (normalized and can_continue and previous["normalizedReference"] == normalized
                        and previous["sourcePages"][-1] == page.number and marks is None):
                        record["kind"] = "REPEATED_REFERENCE"
                        previous["parts"].append(record)
                        page_parts.append(record)
                        previous["sourcePages"].append(page.number + 1)
                        previous["answerText"].extend(line["text"] for block in record["blocks"] for line in block_lines(block))
                        continue
                    if not normalized and not printed_ref and not answer_text and not marks and not record["blocks"]:
                        continue
                    if not normalized:
                        page_report["issues"].append({"code": "UNIDENTIFIED_MARKING_ROW", "regionId": region_id,
                                                      "printedReference": printed_ref, "bbox": record["bbox"]})
                    withdrawn = marks is None and bool(WITHDRAWN.search(answer_text))
                    if withdrawn:
                        record["kind"] = "WITHDRAWAL"
                    elif marks is None and normalized:
                        answer_mark = marks_in_answer(record["blocks"])
                        if answer_mark:
                            marks, line = answer_mark
                            record["markEvidence"] = {"kind": "EXPLICIT_ALLOCATION_IN_ANSWER_CELL", **line}
                        else:
                            page_report["issues"].append({"code": "MARKS_CELL_UNRESOLVED", "regionId": region_id,
                                                          "printedReference": printed_ref})
                    previous = {"id": f"{manifest['paperGroupId']}:{region_id}:{record['bbox'][1]:.3f}",
                                "printedReference": printed_ref, "normalizedReference": normalized,
                                "marks": marks,
                                "assessmentStatus": "WITHDRAWN_BY_SCHEME" if withdrawn else "ASSESSED",
                                "sourcePages": [page.number + 1],
                                "answerText": [line["text"] for block in record["blocks"] for line in block_lines(block)],
                                "parts": [record]}
                    output["entries"].append(previous)
                    page_parts.append(record)
            deduplicate_page_figures(page_parts)
            page_report["nativeRegionCount"] = len(recognized)
            if not recognized and last_rails:
                exposed = [line for line in physical_lines(clip_source(spans, pymupdf.Rect(
                    10, 48 if landscape else 60, display.width - 10, display.height - 39))) if line["text"].strip()]
                if len(exposed) > 1:
                    page_report["issues"].append({"code": "UNCLASSIFIED_POST_ANSWER_PAGE", "lineCount": len(exposed),
                                                  "sample": exposed[0]["text"]})
            for item in page_report["issues"]:
                output["issues"].append({"page": page.number + 1, **item})
    if hashlib.sha256(pdf_file.read_bytes()).hexdigest() != doc_hash:
        raise ValueError(f"MS source changed during extraction: {manifest['sourcePath']}")
    return output


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--manifest", required=True, type=Path)
    cli.add_argument("--root", required=True, type=Path)
    cli.add_argument("--output", required=True, type=Path)
    cli.add_argument("--workers", type=int, default=4)
    cli.add_argument("--papers", nargs="*")
    args = cli.parse_args()
    validation = json.loads(args.manifest.read_text())
    documents = validation["manifest"]["documents"]
    question_papers = {doc["normalizedName"].removesuffix(".pdf"): doc["paperGroupId"]
                       for doc in documents if doc["role"] == "QP"}
    source_schemes = {doc["paperGroupId"]: doc for doc in documents if doc["role"] == "MS"}
    ordered_groups = [question_papers[row["paperId"]] for row in validation["records"]]
    schemes = [source_schemes[group] for group in ordered_groups if not args.papers or group in args.papers]
    if len(schemes) != (len(set(args.papers)) if args.papers else 216):
        raise ValueError("Requested MS population does not match the frozen QP inventory")
    if args.workers < 1:
        cli.error("--workers must be positive")
    if args.output.exists():
        raise FileExistsError(args.output)
    # Keep the native table library's heap lifetime bounded. A fresh pool
    # per small batch avoids accumulating closed-document state in workers.
    batch_size = 16
    with TemporaryDirectory(prefix=".mark-scheme-", dir=args.output.parent) as tmp:
        staged = Path(tmp) / "projection.jsonl"
        with staged.open("x", encoding="utf-8") as out:
            for start in range(0, len(schemes), batch_size):
                batch = schemes[start:start + batch_size]
                with ProcessPoolExecutor(max_workers=min(args.workers, len(batch))) as workers:
                    for paper in workers.map(source_ms, ((args.root, doc) for doc in batch)):
                        out.write(json.dumps(paper, ensure_ascii=False, separators=(",", ":")) + "\n")
        # Publish only a complete artifact and never replace an existing one.
        os.link(staged, args.output)


if __name__ == "__main__":
    main()

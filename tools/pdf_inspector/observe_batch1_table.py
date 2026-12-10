"""Read the printed grid, cell geometry and text for one bound Batch 1 table case."""
import contextlib
import hashlib
import json
from pathlib import Path
import re
import sys

import fitz


def point_box(rect):
    return [round(value, 3) for value in rect]


def spans_in_cell(page, cell):
    lines = []
    for block in page.get_text("dict", clip=fitz.Rect(cell))["blocks"]:
        for line in block.get("lines", []):
            line_runs = []
            for span in line["spans"]:
                text = span["text"]
                if not text.strip():
                    continue
                flags = span["flags"]
                line_runs.append({
                    "text": text, "bbox": point_box(span["bbox"]),
                    **({"bold": True} if flags & 16 else {}),
                    **({"italic": True} if flags & 2 else {}),
                    **({"code": True} if flags & 8 or re.search(r"courier|mono", span["font"], re.I) else {}),
                })
            if line_runs:
                lines.append(line_runs)
    return lines


def grid_slots(rows, x_edges, y_edges):
    def rail_index(rails, coordinate):
        index = min(range(len(rails)), key=lambda i: abs(rails[i] - coordinate))
        if abs(rails[index] - coordinate) > 0.6:
            raise ValueError("Cell edge does not coincide with a native grid rail")
        return index

    placements = []
    for cells in rows:
        for cell in cells:
            if cell is None:
                continue
            x0, y0, x1, y1 = cell
            left, right = rail_index(x_edges, x0), rail_index(x_edges, x1)
            top, bottom = rail_index(y_edges, y0), rail_index(y_edges, y1)
            if right <= left or bottom <= top:
                raise ValueError("Cell has no owned native interior")
            placements.append((top, left, bottom - top, right - left, cell))
    coverage = {(row + dr, column + dc) for row, column, height, width, _ in placements
                for dr in range(height) for dc in range(width)}
    if len(coverage) != (len(x_edges) - 1) * (len(y_edges) - 1):
        raise ValueError("Native table rails have an incomplete covering")
    size = sum(height * width for _, _, height, width, _ in placements)
    if size != len(coverage):
        raise ValueError("Native table has overlapping cells")
    return placements


def native_tables(page, clip):
    with contextlib.redirect_stdout(sys.stderr):
        tables = page.find_tables(clip=clip, strategy="lines_strict").tables
    return [{
        "bbox": table.bbox,
        "grid": [row.cells for row in table.rows],
        "expectedRows": table.row_count,
        "expectedColumns": table.col_count,
        "thickSeparators": [],
    } for table in sorted(tables, key=lambda table: (table.bbox[1], table.bbox[0]))]


def merged_runs(spans):
    # get_text lines preserve the printed hierarchy within each cell. The
    # viewer's rich-text parser requires the exact joined string.
    runs = []
    for line in spans:
        if runs:
            runs.append({"text": "\n"})
        last = None
        for span in line:
            if last and span["bbox"][0] - last["bbox"][2] > 0.9 and \
                    not last["text"].endswith(" ") and not span["text"].startswith(" "):
                runs.append({"text": " "})
            runs.append({key: value for key, value in span.items() if key != "bbox"})
            last = span
    raw = "".join(run["text"] for run in runs)
    if raw.strip() != raw:
        return raw.strip(), []
    return raw, runs


def cluster(values, tolerance=0.6):
    rails = []
    for value in sorted(values):
        if not rails or abs(rails[-1] - value) > tolerance:
            rails.append(value)
    return rails


def register_table(page, clip):
    # PyMuPDF's generic table finder skips single physical rows. This one
    # has complete vertical rules and two segmented horizontal runs.
    rules = [(index, item, path["width"] or 0) for index, path in enumerate(page.get_drawings())
             if clip.contains(path["rect"]) for item in path["items"] if item[0] == "l"]
    vertical, horizontal = [], []
    for index, (_, a, b), width in rules:
        if abs(a.x - b.x) < 0.25 and abs(a.y - b.y) > 20:
            vertical.append((a.x, min(a.y, b.y), max(a.y, b.y), width, index))
        if abs(a.y - b.y) < 0.25 and abs(a.x - b.x) > 20:
            horizontal.append((a.y, min(a.x, b.x), max(a.x, b.x)))
    xs = cluster(x for x, _, _, _, _ in vertical)
    ys = cluster(y for y, _, _ in horizontal)
    if len(xs) != 13 or len(ys) != 2 or any(abs(y0 - ys[0]) > 0.7 or abs(y1 - ys[1]) > 0.7
                                          for _, y0, y1, _, _ in vertical):
        raise ValueError("Cannot establish the full 12-bit ruled register")
    for y in ys:
        actual = sorted((a, b) for y_edge, a, b in horizontal if abs(y - y_edge) <= 0.6)
        if not actual or actual[0][0] > xs[0] + 0.7 or actual[-1][1] < xs[-1] - 0.7 or any(
                nxt[0] > previous[1] + 0.7 for previous, nxt in zip(actual, actual[1:])):
            raise ValueError("Cannot establish continuous top and bottom register rails")
    thick = [i - 1 for i, x in enumerate(xs) if 0 < i < 12 and
             any(abs(edge - x) <= 0.6 and width > 0.6 for edge, _, _, width, _ in vertical)]
    if len(thick) != 2:
        raise ValueError("Cannot establish the two printed group boundaries")
    return [{"bbox": (xs[0], ys[0], xs[-1], ys[-1]), "grid": [[
        (a, ys[0], b, ys[1]) for a, b in zip(xs, xs[1:])]],
        "expectedRows": 1, "expectedColumns": 12, "thickSeparators": thick}]


def observe_table(page, table):
    cells = [cell for row in table["grid"] for cell in row if cell]
    xs = cluster(value for cell in cells for value in (cell[0], cell[2]))
    ys = cluster(value for cell in cells for value in (cell[1], cell[3]))
    if len(xs) != table["expectedColumns"] + 1 or len(ys) != table["expectedRows"] + 1:
        raise ValueError("Native table data and ruled dimensions disagree")
    bbox = table["bbox"]
    drawings = [i for i, path in enumerate(page.get_drawings()) if
                path["rect"].x0 >= bbox[0] - 0.8 and path["rect"].y0 >= bbox[1] - 0.8 and
                path["rect"].x1 <= bbox[2] + 0.8 and path["rect"].y1 <= bbox[3] + 0.8 and
                path["type"] in ("s", "fs")]
    if len(drawings) < 4:
        raise ValueError("Missing native PDF rule geometry")
    rows = [[] for _ in range(len(ys) - 1)]
    for row, column, row_span, col_span, cell_box in grid_slots(table["grid"], xs, ys):
        text, runs = merged_runs(spans_in_cell(page, cell_box))
        rows[row].append({"columnIndex": column, "rowSpan": row_span, "colSpan": col_span,
                          "bbox": point_box(cell_box), "text": text, **({"runs": runs} if runs else {})})
    return {"bbox": point_box(bbox), "cols": len(xs)-1, "widths": [round(b-a, 3) for a, b in zip(xs, xs[1:])],
            "drawings": drawings, "rows": rows, "thickSeparators": table["thickSeparators"]}


def main():
    pdf, bound_hash, raw_page, clip_json, kind = sys.argv[1:]
    data = Path(pdf).read_bytes()
    pdf_hash = hashlib.sha256(data).hexdigest()
    if pdf_hash != bound_hash:
        raise ValueError("QP SHA-256 changed")
    with fitz.open(stream=data) as document:
        page = document[int(raw_page) - 1]
        clip = fitz.Rect(json.loads(clip_json))
        tables = register_table(page, clip) if kind == "register" else native_tables(page, clip)
        result = [observe_table(page, table) for table in tables]
    print(json.dumps({"page": int(raw_page), "pdfSha256": pdf_hash, "tables": result},
                     ensure_ascii=False, sort_keys=True, separators=(",", ":")))


if __name__ == "__main__":
    main()

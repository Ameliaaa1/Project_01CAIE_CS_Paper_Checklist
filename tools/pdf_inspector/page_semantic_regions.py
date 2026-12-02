"""Read ruled grids and non-text regions from the PDF display frame."""
import contextlib
import io
import pymupdf


def box(rect, page):
    return [float(value) for value in pymupdf.Rect(rect) * page.rotation_matrix]


def drawing_rectangles(drawings):
    for index, drawing in enumerate(drawings):
        rect = drawing.get("rect")
        if rect is None:
            continue
        rect = pymupdf.Rect(rect)
        if rect.is_empty:
            rect = pymupdf.Rect(rect.x0 - .5, rect.y0 - .5, rect.x1 + .5, rect.y1 + .5)
        yield index, drawing, rect


def native_grids(page, drawings):
    if not drawings:
        return []
    # PyMuPDF emits an advisory about its optional layout package on stdout.
    # The extractor writes a JSON stream, so isolate that advisory.
    with contextlib.redirect_stdout(io.StringIO()):
        grids = page.find_tables(strategy="lines_strict", paths=drawings).tables
    result = []
    words = page.get_text("words")
    for index, grid in enumerate(grids):
        if grid.row_count < 2 or grid.col_count < 2 or grid.bbox[2] - grid.bbox[0] < 65:
            continue
        bounds = pymupdf.Rect(grid.bbox)
        rows = [[pymupdf.Rect(cell) if cell is not None else None for cell in row.cells] for row in grid.rows]
        word_centers = [pymupdf.Point((word[0] + word[2]) / 2, (word[1] + word[3]) / 2) for word in words]
        populated_rows = sum(any(cell is not None and any(cell.contains(point) for point in word_centers)
                                 for cell in row) for row in rows)
        grid_drawings = [(drawing_index, drawing, rect) for drawing_index, drawing, rect in drawing_rectangles(drawings)
                         if bounds.intersects(rect)]
        # For an otherwise empty answer grid, require multiple enclosed cells.
        if populated_rows < 2 and (grid.row_count < 3 or grid.col_count < 3):
            continue
        rows_top = sorted({float(cell.y0) for row in rows for cell in row if cell is not None})
        column_starts = sorted({float(cell.x0) for row in rows for cell in row if cell is not None})
        if len(rows_top) != grid.row_count or len(column_starts) != grid.col_count:
            continue
        cells = []
        for row in rows:
            for cell in row:
                if cell is None:
                    continue
                row_index = rows_top.index(cell.y0)
                column_index = column_starts.index(cell.x0)
                center = (cell.tl + cell.br) * .5
                fill = None
                crossed = False
                for _, drawing, rect in grid_drawings:
                    if drawing.get("fill"):
                        filled = [pymupdf.Rect(item[1]) for item in drawing.get("items", ()) if item[0] == "re"] or [rect]
                        if any(part.contains(center) and .60 <= part.get_area() / cell.get_area() <= 1.25 for part in filled):
                            fill = list(drawing["fill"])
                    if drawing.get("color") is None or not rect.intersects(cell):
                        continue
                    for item in drawing.get("items", ()):
                        if item[0] != "l":
                            continue
                        start, end = item[1:3]
                        if (abs(start.x - end.x) >= cell.width * .45 and abs(start.y - end.y) >= cell.height * .35
                                and (cell.contains(start) or cell.contains(end) or rect.contains(center))):
                            crossed = True
                        elif (abs(start.y - end.y) < 1 and cell.y0 + 2 < start.y < cell.y1 - 2
                              and cell.x0 + .5 < min(start.x, end.x) < max(start.x, end.x) < cell.x1 - .5):
                            left, right = sorted((start.x, end.x))
                            for word in words:
                                if not cell.contains(pymupdf.Point((word[0] + word[2]) / 2, (word[1] + word[3]) / 2)):
                                    continue
                                glyph_mid = (word[1] + word[3]) / 2
                                if (abs(start.y - glyph_mid) < (word[3] - word[1]) * .25
                                        and max(0, min(right, word[2]) - max(left, word[0])) >= (word[2] - word[0]) * .8):
                                    crossed = True
                cells.append({
                    "rowIndex": row_index, "columnIndex": column_index,
                    "rowSpan": sum(cell.y0 - .1 <= coord < cell.y1 - 1 for coord in rows_top),
                    "colSpan": sum(cell.x0 - .1 <= coord < cell.x1 - 1 for coord in column_starts),
                    "bbox": box(cell, page),
                    **({"fill": fill} if fill is not None else {}),
                    **({"crossed": True} if crossed else {}),
                })
        result.append({
            "regionId": f"{page.number + 1}:grid:{index}", "bbox": box(bounds, page),
            "rowCount": grid.row_count, "columnCount": grid.col_count,
            "drawingIds": [f"{page.number + 1}:drawing:{i}" for i, _, _ in grid_drawings],
            "cells": cells,
        })
    return result


def native_vector_components(page, drawings):
    # Keep the score rail, barcode gutters, and isolated writing rules out
    # of connected-object detection. Text and question scope are applied in JS.
    height, width = page.mediabox.height, page.mediabox.width
    candidates = [(rect, [index]) for index, drawing, rect in drawing_rectangles(drawings)
                  if 35 <= rect.y0 < rect.y1 <= height - 30 and rect.x0 >= 22 and rect.x1 <= width - 22
                  and rect.width < width * .96 and rect.height < height * .74
                  and (len(drawing.get("items", ())) >= 3 or rect.width < 140 or rect.height >= 20)]
    components = []
    while candidates:
        region, indices = candidates.pop()
        while True:
            expanded = pymupdf.Rect(region.x0 - 12, region.y0 - 12, region.x1 + 12, region.y1 + 12)
            connected = [(rect, ids) for rect, ids in candidates if expanded.intersects(rect)]
            if not connected:
                break
            for rect, ids in connected:
                candidates.remove((rect, ids))
                region |= rect
                indices.extend(ids)
        if len(indices) >= 6 and region.width >= 80 and region.height >= 40:
            components.append({
                "bbox": box(region, page),
                "drawingIds": [f"{page.number + 1}:drawing:{i}" for i in sorted(indices)],
            })
    return components


def page_semantic_regions(page, drawings):
    tables = native_grids(page, drawings)
    return {
        "nativeTables": tables,
        "nativeVectorRegions": native_vector_components(page, drawings),
        "nativeImageRegions": [
            {"bbox": box(image["bbox"], page)}
            for image in page.get_image_info()
            if pymupdf.Rect(image["bbox"]).width >= 75 and pymupdf.Rect(image["bbox"]).height >= 45
        ],
    }

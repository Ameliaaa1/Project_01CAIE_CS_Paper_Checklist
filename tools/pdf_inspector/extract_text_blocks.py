from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import pymupdf


def span_text(span: dict[str, Any]) -> str:
    if "text" in span:
        return str(span["text"])
    return "".join(str(char.get("c", "")) for char in span.get("chars", []))


def span_chars(span: dict[str, Any]) -> list[dict[str, Any]]:
    """Return raw character geometry for independent source binding.

    PyMuPDF's span bbox covers the whole source span.  For mixed text/answer
    line spans (for example ``Similarity  ........``), deriving token bboxes by
    proportionally slicing that span silently compresses the label.  Keeping
    the raw character boxes lets the JS ingestion layer build token geometry
    from the PDF's own glyph positions instead.
    """
    records: list[dict[str, Any]] = []
    for char in span.get("chars", []):
        value = str(char.get("c", ""))
        bbox = char.get("bbox")
        if not value or not bbox or len(bbox) != 4:
            continue
        records.append({
            "text": value,
            "bbox": [float(value) for value in bbox],
        })
    return records


def rotate_point(x: float, y: float, width: float, height: float, rotation: int) -> tuple[float, float]:
    """Map an unrotated PDF top-left point into the displayed page frame.

    PyMuPDF's rawdict/text and drawing coordinates use the page's unrotated
    mediabox, while ``page.rect`` reflects the page rotation.  Mark schemes
    commonly store their answer table on a 90-degree rotated mediabox.  The
    ingestion contract is display-frame geometry, so normalize both text and
    drawings before handing them to JavaScript.
    """
    normalized = rotation % 360
    if normalized == 90:
        return (height - y, x)
    if normalized == 180:
        return (width - x, height - y)
    if normalized == 270:
        return (y, width - x)
    return (x, y)


def rotate_bbox(bbox: list[float] | tuple[float, ...] | None, width: float, height: float, rotation: int) -> list[float] | None:
    if not bbox or len(bbox) != 4:
        return None
    x0, y0, x1, y1 = (float(value) for value in bbox)
    points = [
        rotate_point(x0, y0, width, height, rotation),
        rotate_point(x1, y0, width, height, rotation),
        rotate_point(x0, y1, width, height, rotation),
        rotate_point(x1, y1, width, height, rotation),
    ]
    return [
        min(point[0] for point in points),
        min(point[1] for point in points),
        max(point[0] for point in points),
        max(point[1] for point in points),
    ]


def rotated_span(span: dict[str, Any], width: float, height: float, rotation: int) -> dict[str, Any]:
    transformed = dict(span)
    raw_bbox = span.get("bbox")
    transformed["rawBbox"] = raw_bbox
    transformed["bbox"] = rotate_bbox(raw_bbox, width, height, rotation)
    transformed["chars"] = [
        {**char, "rawBbox": char.get("bbox"), "bbox": rotate_bbox(char.get("bbox"), width, height, rotation)}
        for char in span.get("chars", [])
    ]
    transformed["rotation"] = rotation % 360
    return transformed


def rotated_drawing(drawing: dict[str, Any], width: float, height: float, rotation: int) -> dict[str, Any]:
    transformed = dict(drawing)
    transformed["rawRect"] = drawing.get("rect")
    transformed["rect"] = rotate_bbox(drawing.get("rect"), width, height, rotation)
    transformed["items"] = []
    for item in drawing.get("items", []):
        entry = dict(item)
        if item.get("kind") == "line":
            start = item.get("start") or []
            end = item.get("end") or []
            if len(start) == 2 and len(end) == 2:
                entry["rawStart"] = start
                entry["rawEnd"] = end
                entry["start"] = list(rotate_point(float(start[0]), float(start[1]), width, height, rotation))
                entry["end"] = list(rotate_point(float(end[0]), float(end[1]), width, height, rotation))
        elif item.get("kind") == "rect":
            entry["rawRect"] = item.get("rect")
            entry["rect"] = rotate_bbox(item.get("rect"), width, height, rotation)
        transformed["items"].append(entry)
    transformed["rotation"] = rotation % 360
    return transformed


def extract_text_blocks(pdf_path: Path) -> dict[str, Any]:
    if not pdf_path.exists():
        raise FileNotFoundError(f"PDF not found: {pdf_path}")

    pages: list[dict[str, Any]] = []
    with pymupdf.open(pdf_path) as document:
        for page_index, page in enumerate(document, start=1):
            rotation = int(page.rotation or 0) % 360
            raw_width = float(page.mediabox.width)
            raw_height = float(page.mediabox.height)
            raw = page.get_text("rawdict", sort=True)
            spans: list[dict[str, Any]] = []
            for block_index, block in enumerate(raw.get("blocks", [])):
                if block.get("type") != 0:
                    continue
                for line_index, line in enumerate(block.get("lines", [])):
                    for span_index, span in enumerate(line.get("spans", [])):
                        raw_text = span_text(span)
                        text = raw_text.strip()
                        if not text:
                            continue
                        spans.append(rotated_span({
                            "text": text,
                            "rawText": raw_text,
                            "chars": span_chars(span),
                            "font": span.get("font"),
                            "size": span.get("size"),
                            "bbox": span.get("bbox"),
                            "blockIndex": block_index,
                            "lineIndex": line_index,
                            "spanIndex": span_index,
                        }, raw_width, raw_height, rotation))
            # Keep non-text drawing primitives as first-class source evidence.
            # Some CAIE arithmetic separators are rendered as vector lines and
            # therefore do not have a text span that can prove their geometry.
            # PyMuPDF's page coordinates are already PDF top-left coordinates
            # for the page rect/drawing API, so preserve the exact rectangle
            # and line endpoints without inventing a text span id.
            drawings: list[dict[str, Any]] = []
            for drawing_index, drawing in enumerate(page.get_drawings()):
                rect = drawing.get("rect")
                rect_values = [float(value) for value in rect] if rect is not None else None
                items: list[dict[str, Any]] = []
                for item_index, item in enumerate(drawing.get("items", [])):
                    if not item:
                        continue
                    kind = str(item[0])
                    if kind == "l" and len(item) >= 3:
                        start, end = item[1], item[2]
                        items.append({
                            "kind": "line",
                            "itemIndex": item_index,
                            "start": [float(start.x), float(start.y)],
                            "end": [float(end.x), float(end.y)],
                        })
                    elif kind == "re" and len(item) >= 2:
                        item_rect = item[1]
                        items.append({
                            "kind": "rect",
                            "itemIndex": item_index,
                            "rect": [float(value) for value in item_rect],
                        })
                drawings.append(rotated_drawing({
                    "drawingId": f"{page_index}:drawing:{drawing_index}",
                    "drawingIndex": drawing_index,
                    "type": drawing.get("type"),
                    "rect": rect_values,
                    "items": items,
                    "color": drawing.get("color"),
                    "fill": drawing.get("fill"),
                    "width": float(drawing.get("width") or 0),
                }, raw_width, raw_height, rotation))
            pages.append({
                "pageNumber": page_index,
                "width": page.rect.width,
                "height": page.rect.height,
                "rotation": rotation,
                "spans": spans,
                "drawings": drawings,
            })
    return {"pageCount": len(pages), "pages": pages}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pdf", required=True)
    args = parser.parse_args()
    print(json.dumps(extract_text_blocks(Path(args.pdf)), ensure_ascii=False))


if __name__ == "__main__":
    main()

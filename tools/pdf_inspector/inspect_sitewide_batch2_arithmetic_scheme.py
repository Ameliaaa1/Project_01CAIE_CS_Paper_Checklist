"""Observe source glyphs, divider and legend geometry on an exact PDF page."""
from hashlib import sha256
import json
from pathlib import Path
import sys

import fitz

from verify_batch1_formula_code import physical_lines


def observe(filename, expected_hash, page_number, bounds):
    source = Path(filename).read_bytes()
    if sha256(source).hexdigest() != expected_hash:
        raise ValueError("Original Batch 2 PDF SHA-256 does not match")
    with fitz.open(stream=source, filetype="pdf") as document:
        if not 1 <= page_number <= len(document):
            raise ValueError("Batch 2 PDF page is unavailable")
        page = document[page_number - 1]
        clip = fitz.Rect(bounds)
        if clip.is_empty or not page.rect.contains(clip):
            raise ValueError("Batch 2 observation is outside the source page")
        horizontal_segments = []
        for drawing_index, drawing in enumerate(page.get_drawings()):
            if drawing["type"] not in ("s", "fs") or not drawing["color"] or max(drawing["color"]) > .25:
                continue
            for segment in drawing["items"]:
                if segment[0] != "l":
                    continue
                left, right = sorted(segment[1:], key=lambda point: point.x)
                if abs(left.y - right.y) > .1 or not clip.contains(left) or not clip.contains(right):
                    continue
                horizontal_segments.append({
                    "drawingIndex": drawing_index, "left": list(left), "right": list(right),
                })
        return {
            "physicalLines": list(physical_lines(page, clip)),
            "horizontalSegments": horizontal_segments,
            "images": [
                {"index": index, "bbox": list(image["bbox"])}
                for index, image in enumerate(page.get_image_info())
                if clip.contains(fitz.Rect(image["bbox"]))
            ],
        }


if __name__ == "__main__":
    filename, expected_hash, page, bounds_json = sys.argv[1:]
    result = observe(filename, expected_hash, int(page), json.loads(bounds_json))
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))

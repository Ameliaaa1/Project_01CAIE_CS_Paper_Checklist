"""Read matchable physical glyphs and filled paths from one hash-bound source page."""
from hashlib import sha256
import json
from pathlib import Path
import sys

import fitz


def rectangle_paths(page, clip):
    """Only retain individual thin dark filled PDF rectangle marks."""
    for index, path in enumerate(page.get_drawings()):
        fill = path.get("fill")
        rect = path["rect"]
        if (path["type"] not in ("f", "fs") or not fill or max(fill) > .22
                or len(path["items"]) != 1 or path["items"][0][0] != "re"
                or not 0.25 <= rect.height <= 2.2 or rect.width < 3
                or not clip.contains(rect)):
            continue
        yield {"pathIndex": index, "bbox": list(rect), "fill": list(fill)}


def physical_lines(page, clip):
    raw = page.get_text("rawdict", flags=fitz.TEXTFLAGS_RAWDICT & ~fitz.TEXT_PRESERVE_IMAGES)
    for block_index, block in enumerate(raw["blocks"]):
        for line_index, line in enumerate(block.get("lines", [])):
            rect = fitz.Rect(line["bbox"])
            if not (clip & rect).get_area() or abs(line["dir"][1]) > .001:
                continue
            glyphs = []
            for span_index, span in enumerate(line["spans"]):
                for glyph_index, glyph in enumerate(span["chars"]):
                    glyphs.append({
                        "id": [block_index, line_index, span_index, glyph_index],
                        "text": glyph["c"], "origin": list(glyph["origin"]),
                        "bbox": list(glyph["bbox"]), "size": span["size"],
                    })
            if glyphs:
                yield {"physicalLine": [block_index, line_index], "bbox": list(rect), "glyphs": glyphs}


def observe(filename, digest, page_number, bounds):
    source = Path(filename).read_bytes()
    if sha256(source).hexdigest() != digest:
        raise ValueError("Original PDF does not match frozen reference")
    with fitz.open(stream=source, filetype="pdf") as document:
        if not 1 <= page_number <= len(document):
            raise ValueError("Source page is not available")
        page = document[page_number - 1]
        clip = fitz.Rect(bounds) if bounds else page.rect
        if clip.is_empty or clip.is_infinite or not page.rect.contains(clip):
            raise ValueError("Requested physical observation lies outside the PDF")
        return {
            "pageSize": [page.rect.width, page.rect.height],
            "physicalLines": list(physical_lines(page, clip)),
            "filledRectangles": list(rectangle_paths(page, clip)),
        }


if __name__ == "__main__":
    filename, digest, page, bounds_json = sys.argv[1:]
    print(json.dumps(observe(filename, digest, int(page), json.loads(bounds_json)),
                     ensure_ascii=False, separators=(",", ":")))

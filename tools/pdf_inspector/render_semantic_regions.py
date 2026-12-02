"""Render the source-bound printed figures from one QP into candidate PNGs."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import pymupdf


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pdf", type=Path, required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    data = args.pdf.read_bytes()
    if hashlib.sha256(data).hexdigest() != args.sha256:
        raise ValueError("Original PDF hash changed before rendering")
    args.output.mkdir(parents=True, exist_ok=True)
    scale = 2.5
    artifacts = []
    with pymupdf.open(stream=data, filetype="pdf") as document:
        for region in json.load(sys.stdin):
            filename = region["filename"]
            if not re.fullmatch(r"[A-Z0-9_-]+\.png", filename, re.I):
                raise ValueError("Invalid crop filename")
            page_number = region["pageNumber"]
            if not 1 <= page_number <= len(document):
                raise ValueError("Crop source page is out of bounds")
            page = document[page_number - 1]
            declared = pymupdf.Rect(region["bbox"])
            clip = page.rect & pymupdf.Rect(declared.x0 - 1.5, declared.y0 - 1.5,
                                            declared.x1 + 1.5, declared.y1 + 1.5)
            if clip.is_empty or not clip.contains(declared):
                raise ValueError("Crop source region is out of bounds")
            pixmap = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=clip, alpha=False)
            png = pixmap.tobytes("png")
            with (args.output / filename).open("xb") as handle:
                handle.write(png)
            artifacts.append({
                "filename": filename, "pageNumber": page_number, "assetSha256": hashlib.sha256(png).hexdigest(),
                "pixelBbox": [0, 0, pixmap.width, pixmap.height],
                "pdfToPixelTransform": [scale, 0, 0, scale, -pixmap.x, -pixmap.y],
                "pdfClipTopLeft": list(clip),
            })
    print(json.dumps(artifacts))


if __name__ == "__main__":
    main()

"""Render unmodified, byte-identified source page clips for the offline reviewer."""
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
import json
import re
import sys
import pymupdf


def main():
    output = Path(sys.argv[1])
    output.mkdir()
    requests = defaultdict(list)
    for request in json.load(sys.stdin):
        requests[request["sourceFile"]].append(request)
    results = []
    scale = 2.5
    for file, entries in requests.items():
        raw = Path(file).read_bytes()
        digest = sha256(raw).hexdigest()
        if any(entry["sourcePdfSha256"] != digest for entry in entries):
            raise ValueError("Source PDF identity mismatch in review screenshot request")
        with pymupdf.open(stream=raw, filetype="pdf") as pdf:
            for entry in entries:
                filename = entry["filename"]
                if not re.fullmatch(r"[A-Z0-9-]+\.png", filename):
                    raise ValueError(f"Invalid screenshot filename {filename}")
                if not 1 <= entry["page"] <= len(pdf):
                    raise ValueError(f"Review page is out of bounds for {filename}")
                page = pdf[entry["page"] - 1]
                clip = page.rect & pymupdf.Rect(entry["box"]) if entry.get("box") else page.rect
                if clip.is_empty:
                    raise ValueError(f"Empty screenshot region for {filename}")
                matrix = pymupdf.Matrix(scale, scale)
                pixmap = page.get_pixmap(matrix=matrix, clip=clip, alpha=False)
                png = pixmap.tobytes("png")
                with (output / filename).open("xb") as handle:
                    handle.write(png)
                results.append({
                    "filename": filename, "page": entry["page"], "sourcePdfSha256": digest,
                    "assetSha256": sha256(png).hexdigest(),
                    "pdfClipTopLeft": [pixmap.x / scale, pixmap.y / scale,
                                       (pixmap.x + pixmap.width) / scale, (pixmap.y + pixmap.height) / scale],
                })
    print(json.dumps(results))


if __name__ == "__main__":
    main()

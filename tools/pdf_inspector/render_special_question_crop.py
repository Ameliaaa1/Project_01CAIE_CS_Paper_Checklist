"""Render a source-bound top-left crop to stdout without modifying the original."""
from hashlib import sha256
import json
from pathlib import Path
import sys

import fitz


def main(source, expected_hash, page_number, box):
    source_bytes = Path(source).read_bytes()
    if sha256(source_bytes).hexdigest() != expected_hash:
        raise ValueError("Original PDF changed")
    with fitz.open(stream=source_bytes, filetype="pdf") as document:
        if not 1 <= page_number <= len(document):
            raise ValueError("Crop page is outside the PDF")
        page = document[page_number - 1]
        rect = fitz.Rect(box)
        if rect.is_empty or rect.is_infinite or not page.rect.contains(rect):
            raise ValueError("Crop bounds are outside the original page")
        sys.stdout.buffer.write(page.get_pixmap(matrix=fitz.Matrix(2.8, 2.8), clip=rect,
                                                alpha=False, annots=False).tobytes("png"))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]), json.loads(sys.argv[4]))


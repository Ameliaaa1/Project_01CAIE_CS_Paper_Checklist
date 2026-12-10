"""Read source-bound printed lines and graphic paths from Batch 1 QP regions."""
from hashlib import sha256
import json
from pathlib import Path
import sys

import fitz


def box_tuple(value):
    return [round(value[i], 3) for i in range(4)]


def contains(outer, inner):
    return (outer[0] <= inner[0] and outer[1] <= inner[1]
            and outer[2] >= inner[2] and outer[3] >= inner[3])


def native_region(page, bounds):
    rect = fitz.Rect(bounds)
    if rect.is_empty or rect.is_infinite or not page.rect.contains(rect):
        raise ValueError("Native figure frame crosses the original PDF page")
    text = [
        {"text": " ".join("".join(span["text"] for span in line["spans"]).split()),
         "bbox": box_tuple(line["bbox"])}
        for block in page.get_text("dict", clip=rect)["blocks"] if block["type"] == 0
        for line in block["lines"]
    ]
    drawings = [
        {"index": index, "type": drawing["type"], "bbox": box_tuple(drawing["rect"])}
        for index, drawing in enumerate(page.get_drawings())
        if contains(bounds, drawing["rect"])
    ]
    return {"lines": [line for line in text if line["text"]], "drawings": drawings}


def read_evidence(source, expected_hash, regions):
    source_bytes = Path(source).read_bytes()
    if sha256(source_bytes).hexdigest() != expected_hash:
        raise ValueError("Original Batch 1 paper changed")
    with fitz.open(stream=source_bytes, filetype="pdf") as document:
        results = []
        for region in regions:
            number = region["page"]
            if not isinstance(number, int) or not 1 <= number <= len(document):
                raise ValueError("Native figure page is outside the PDF")
            results.append(native_region(document[number - 1], region["bounds"]))
        return results


if __name__ == "__main__":
    result = read_evidence(sys.argv[1], sys.argv[2], json.loads(sys.argv[3]))
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))

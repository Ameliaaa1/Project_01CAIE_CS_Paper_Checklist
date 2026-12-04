"""Independently check PDF character conservation in the MS source dataset."""
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
import argparse
from itertools import islice
import json
from pathlib import Path

import pymupdf


def in_box(box, point):
    return box.x0 <= point.x < box.x1 and box.y0 <= point.y < box.y1


def part_lines(part):
    for field in ("marksCell", "referenceCell", "guidance"):
        if part.get(field):
            yield from part[field]["lines"]
    for block in part["blocks"]:
        if block["type"] == "TABLE":
            yield from (line for row in block["rows"] for cell in row for line in cell["lines"])
        else:
            yield from block.get("lines", [])


def span_cursor(span, index):
    return span["blockIndex"], span["lineIndex"], span["spanIndex"], index


def verify_display_exclusion(line, page, region_id):
    """Check that a display-only exclusion retains the complete raw claim."""
    spans = line["sourceSpans"]
    exclusions = line.get("displayExclusions", [])
    if len(exclusions) != 1 or len(spans) != 2:
        raise ValueError("Display exclusion must bind one isolated source fragment")
    kept, omitted = spans
    proof = exclusions[0]
    gap = round(omitted["bbox"][0] - kept["bbox"][2], 3)
    if (proof != {"spanIndex": 1, "sourceText": omitted["sourceText"], "bbox": omitted["bbox"],
                  "gapPdfPoints": gap, "reason": "DETACHED_FRAGMENT_AFTER_RUBRIC_HEADING"}
            or gap < 100 or kept["text"].strip().casefold() != "marks are available for:"
            or omitted["sourceText"].strip().casefold() != "to"
            or line.get("displayText") != kept["text"].rstrip()
            or line["text"] != (kept["text"] + omitted["text"]).rstrip()):
        raise ValueError("Display exclusion does not match the retained text or detached native span")
    return {"page": page, "regionId": region_id, **proof,
            "retainedNativeSpan": [omitted["blockIndex"], omitted["lineIndex"], omitted["spanIndex"],
                                   omitted["charStart"], omitted["charEnd"]],
            "rawLine": line["text"], "displayLine": line["displayText"]}


def source_answers(args):
    root, record, manifest = args
    file = root / manifest["sourcePath"]
    digest = sha256(file.read_bytes()).hexdigest()
    if digest != manifest["fileHash"] or digest != record["sourcePdfSha256"] or record["sourcePath"] != manifest["sourcePath"]:
        raise ValueError(f"MS PDF identity inconsistent: {manifest['paperGroupId']}")
    claims = {}
    sightings = Counter()
    regions = {}
    decoded = {}
    display_exclusions = []
    rows = [*(part for entry in record["entries"] for part in entry["parts"]), *record["sections"]]
    for part in rows:
        page = part["page"]
        regions.setdefault(page, []).append(pymupdf.Rect(part["bbox"]))
        for line in part_lines(part):
            if "displayExclusions" in line or "displayText" in line:
                display_exclusions.append(verify_display_exclusion(line, page, part["regionId"]))
            for span in line["sourceSpans"]:
                before, after = span["sourceText"], span["text"]
                if len(before) != len(after) or len(before) != span["charEnd"] - span["charStart"]:
                    raise ValueError("Non-bijective native character representation")
                for glyph in span.get("glyphDecodings", []):
                    key = (page, *span_cursor(span, glyph["charIndex"]))
                    decoded[key] = glyph, span["font"]
                for index, (raw, display) in enumerate(zip(before, after), span["charStart"]):
                    if raw.isspace():
                        continue
                    key = (page, *span_cursor(span, index))
                    claims[key] = raw
                    sightings[key] += 1
                    if raw != display:
                        glyph, _ = decoded[key]
                        if glyph["sourceText"] != raw or glyph["displayText"] != display:
                            raise ValueError("Symbol substitution does not match native proof")

    errors = []
    count = 0
    duplicates = sum(n > 1 for n in sightings.values())
    with pymupdf.open(file) as pdf:
        if len(pdf) != record["pageCount"]:
            raise ValueError("MS projected page count differs from PDF")
        for number, boxes in sorted(regions.items()):
            page = pdf[number - 1]
            display_frame = page.rotation_matrix
            source = page.get_text("rawdict", flags=pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
            expected = {}
            page_decodings = {key: proof for key, proof in decoded.items() if key[0] == number}
            observations = set()
            resources = set()
            if page_decodings:
                observations = {
                    (run["font"], code, glyph, tuple(round(axis, 4) for axis in origin))
                    for run in page.get_texttrace() if run["type"] == 0 and run["opacity"] > 0
                    for code, glyph, origin, _ in run["chars"]
                }
                resources = {(face.split("+")[-1], xref) for xref, _, _, face, *_ in page.get_fonts(full=True)}
            for bi, block in enumerate(source["blocks"]):
                for li, line in enumerate(block.get("lines", [])):
                    for si, span in enumerate(line["spans"]):
                        for ci, char in enumerate(span["chars"]):
                            if char["c"].isspace():
                                continue
                            bbox = pymupdf.Rect(char["bbox"]) * display_frame
                            center = (bbox.tl + bbox.br) * .5
                            if any(in_box(box, center) for box in boxes):
                                key = (number, bi, li, si, ci)
                                expected[key] = char["c"]
                                if key in page_decodings:
                                    proof, face = page_decodings[key]
                                    origin = tuple(round(axis, 4) for axis in char["origin"])
                                    if (face, ord(char["c"]), proof["glyphId"], origin) not in observations:
                                        raise ValueError("Decoded symbol's visible glyph is not in the source trace")
                                    if any((face, xref) not in resources for xref in proof["fontXrefs"]):
                                        raise ValueError("Decoded symbol's PDF font resource is missing")
            actual = {key: text for key, text in claims.items() if key[0] == number}
            missing = expected.keys() - actual.keys()
            extra = actual.keys() - expected.keys()
            changed = sum(expected[key] != actual[key] for key in expected.keys() & actual.keys())
            if missing or extra or changed:
                errors.append({"page": number, "missing": len(missing), "extra": len(extra), "changed": changed})
            count += len(expected)
    return {"paperGroupId": record["paperGroupId"], "pageCount": record["pageCount"],
            "sourceChars": count, "projectedChars": len(claims), "duplicates": duplicates, "issues": errors,
            **({"displayExclusions": display_exclusions} if display_exclusions else {})}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    validation = json.loads(args.manifest.read_text())
    docs = validation["manifest"]["documents"]
    qp_groups = {doc["normalizedName"].removesuffix(".pdf"): doc["paperGroupId"] for doc in docs if doc["role"] == "QP"}
    ms_groups = {doc["paperGroupId"]: doc for doc in docs if doc["role"] == "MS"}
    expected = [qp_groups[row["paperId"]] for row in validation["records"]]
    if args.output.exists():
        raise FileExistsError(args.output)
    results = []
    with args.source.open(encoding="utf-8") as handle:
        inputs = (json.loads(line) for line in handle)
        while batch := list(islice(inputs, 16)):
            # Give the native library the same finite document lifetime as
            # extraction, while re-reading raw source data independently.
            with ProcessPoolExecutor(max_workers=4) as workers:
                results.extend(workers.map(
                    source_answers, ((args.root, record, ms_groups[record["paperGroupId"]]) for record in batch)))

    if expected != [paper["paperGroupId"] for paper in results]:
        raise ValueError("MS dataset does not cover the frozen QP population in order")
    passed = all(not paper["issues"] and not paper["duplicates"] and paper["sourceChars"] == paper["projectedChars"] for paper in results)
    summary = {"status": "PASS" if passed else "BLOCKED", "papers": len(results),
               "pages": sum(paper["pageCount"] for paper in results),
               "sourceChars": sum(paper["sourceChars"] for paper in results),
               "projectedChars": sum(paper["projectedChars"] for paper in results),
               "duplicateChars": sum(paper["duplicates"] for paper in results),
               "displayExcludedFragments": [{"paperGroupId": paper["paperGroupId"], **proof}
                                            for paper in results for proof in paper.get("displayExclusions", [])],
               "validationManifestSha256": sha256(args.manifest.read_bytes()).hexdigest(),
               "nativeProjectionSha256": sha256(args.source.read_bytes()).hexdigest(),
               "paperResults": results}
    with args.output.open("x", encoding="utf-8") as report:
        json.dump(summary, report, ensure_ascii=False, indent=2)
        report.write("\n")
    print(json.dumps({key: value for key, value in summary.items() if key != "paperResults"}))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())

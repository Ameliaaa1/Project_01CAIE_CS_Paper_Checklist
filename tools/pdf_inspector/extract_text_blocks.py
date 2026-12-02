from __future__ import annotations

import argparse
import json
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Any

import pymupdf

from page_semantic_regions import page_semantic_regions


def span_text(span: dict[str, Any]) -> str:
    if "text" in span:
        return str(span["text"])
    return "".join(str(char.get("c", "")) for char in span.get("chars", []))


def span_chars(span: dict[str, Any], glyph_proofs: dict, typography_proofs: dict) -> list[dict[str, Any]]:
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
        key = (span.get("font"), value, tuple(char.get("origin") or ()))
        proof = glyph_proofs.get(key)
        typography = typography_proofs.get(key, {})
        replacement = proof.get("displayText") if proof else None
        records.append({
            "text": replacement or value,
            **({"sourceText": value} if replacement else {}),
            "bbox": [float(value) for value in bbox],
            **({"fontGlyphEvidence": proof} if proof else {}),
            **typography,
        })
    return records


def could_be_legitimate_non_ascii(text: str) -> bool:
    if text == "Ø":
        return True
    if text.isascii():
        return False
    decomposed = unicodedata.normalize("NFD", text)
    return len(decomposed) > 1 and decomposed[0].isascii() and decomposed[0].isalpha() and all(
        unicodedata.combining(mark) for mark in decomposed[1:]
    )


def identity_glyph_map(document: pymupdf.Document, font_xref: int) -> dict[int, str]:
    """Resolve ToUnicode destinations through the loaded font's actual CID-to-GID mapping."""
    if document.xref_get_key(font_xref, "Encoding") != ("name", "/Identity-H"):
        return {}
    kind, key = document.xref_get_key(font_xref, "ToUnicode")
    if kind != "xref":
        return {}
    cmap = document.xref_stream(int(key.split()[0])).decode("ascii")
    cmap = re.sub(r"%[^\r\n]*", "", cmap)
    blocks = re.findall(r"(\d+)\s+begin(bfchar|bfrange)(.*?)end\2", cmap, re.S)
    if "usecmap" in cmap or len(blocks) != len(re.findall(r"\bbegin(?:bfchar|bfrange)\b", cmap)):
        return {}
    cid_destinations: dict[int, str] = {}
    hex_token = r"<([a-fA-F0-9]+)>"
    for count, block_type, body in blocks:
        pattern = f"{hex_token}\\s*{hex_token}" if block_type == "bfchar" else (
            f"{hex_token}\\s*{hex_token}\\s*(?:{hex_token}|\\[([^]]*)\\])"
        )
        if re.sub(pattern, "", body).strip():
            return {}
        entries = re.findall(pattern, body)
        if len(entries) != int(count):
            return {}
        for entry in entries:
            first = int(entry[0], 16)
            if block_type == "bfchar":
                targets = [entry[1]]
            else:
                last, initial, destinations = int(entry[1], 16), entry[2], entry[3]
                if first > last or last > 0xFFFF:
                    return {}
                if destinations:
                    targets = re.findall(hex_token, destinations)
                    if re.sub(hex_token, "", destinations).strip():
                        return {}
                else:
                    byte_count = len(initial) // 2
                    start = int(initial, 16)
                    targets = [(start + offset).to_bytes(byte_count, "big").hex() for offset in range(last - first + 1)]
                if len(targets) != last - first + 1:
                    return {}
            for offset, target in enumerate(targets):
                cid = first + offset
                if cid in cid_destinations or cid > 0xFFFF:
                    return {}
                cid_destinations[cid] = bytes.fromhex(target).decode("utf-16-be")
    if not cid_destinations:
        return {}

    # Identity-H establishes the CID, whereas the loaded PDF font resolves
    # the actual GID. In particular, CID-keyed CFF fonts need not be identity
    # indexed by glyph, even when their PDF encoding is Identity-H.
    pdf = pymupdf._as_pdf_document(document)
    font_object = pymupdf.mupdf.pdf_load_object(pdf, font_xref)
    desc = pymupdf.mupdf.ll_pdf_load_font(pdf.m_internal, None, font_object.m_internal)
    if desc is None:
        return {}
    destinations: dict[int, set[str]] = {}
    try:
        for cid, text in cid_destinations.items():
            gid = pymupdf.mupdf.ll_pdf_font_cid_to_gid(desc, cid)
            if gid > 0:
                destinations.setdefault(gid, set()).add(text)
    finally:
        pymupdf.mupdf.ll_pdf_drop_font(desc)
    return {gid: next(iter(values)) for gid, values in destinations.items() if len(values) == 1}


def font_resource_proofs(document: pymupdf.Document, xref: int) -> tuple[Any, dict[int, str]]:
    try:
        _, _, _, content = document.extract_font(xref)
        if not content:
            return None, {}
        font = pymupdf.Font(fontbuffer=content)
    except (ValueError, RuntimeError):
        return None, {}
    try:
        return font, identity_glyph_map(document, xref)
    except (AttributeError, OverflowError, TypeError, ValueError, RuntimeError):
        return font, {}


# The supported legacy byte slots are from Adobe ZapfDingbats and
# Microsoft Wingdings. Treat a byte as a symbol only with a visible glyph
# and matching PDF font resource. Modern symbolic fonts already emit Unicode.
ZAPF_SYMBOL_BYTES = {0x33: "✓", 0x34: "✔", 0x37: "✗", 0x38: "✘"}
WINGDINGS_SYMBOL_BYTES = {0x6F: "☐", 0x9F: "•", 0xA1: "○", 0xFC: "✓"}


def legacy_symbol_text(face: str, value: str) -> str | None:
    if len(value) != 1:
        return None
    code = ord(value)
    if re.fullmatch(r"ZapfDingbats(?:ITC)?", face, re.I):
        return ZAPF_SYMBOL_BYTES.get(code)
    if re.fullmatch(r"Wingdings(?:-Regular)?", face, re.I):
        byte = code - 0xF000 if 0xF000 <= code <= 0xF0FF else code
        return WINGDINGS_SYMBOL_BYTES.get(byte)
    return None


def embedded_simple_font_code(document: pymupdf.Document, xref: int, glyph_id: int, font: pymupdf.Font, value: str) -> bool:
    # Some embedded Type 1 Zapf subsets expose their legacy code with no
    # ToUnicode CMap. The native glyph and the declared code interval still
    # bind the byte to this font resource.
    if document.xref_get_key(xref, "Subtype") != ("name", "/Type1") or not 0 < glyph_id < font.glyph_count:
        return False
    first_type, first = document.xref_get_key(xref, "FirstChar")
    last_type, last = document.xref_get_key(xref, "LastChar")
    return first_type == last_type == "int" and int(first) <= ord(value) <= int(last)


def visible_font_glyph_proofs(page: pymupdf.Page, raw: dict, font_cache: dict) -> dict:
    candidates = set()
    for block in raw.get("blocks", []):
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                for char in span.get("chars", []):
                    value = char.get("c", "")
                    face = span.get("font") or ""
                    if could_be_legitimate_non_ascii(value) or legacy_symbol_text(face, value):
                        candidates.add((face, value, tuple(char.get("origin") or ())))
    if not candidates:
        return {}
    face_xrefs: dict[str, set[int]] = {}
    for xref, _, _, face, *_ in page.get_fonts(full=True):
        face_xrefs.setdefault(face.split("+")[-1], set()).add(xref)
    proofs: dict = {}
    conflicts: set = set()
    for span in page.get_texttrace():
        if span["type"] != 0 or span["opacity"] <= 0:
            continue
        face = span["font"]
        for unicode_value, glyph_id, origin, _ in span["chars"]:
            if glyph_id <= 0 or not 0 <= unicode_value <= 0x10FFFF:
                continue
            value = chr(unicode_value)
            key = (face, value, tuple(origin))
            if key not in candidates:
                continue
            evidence = []
            display = legacy_symbol_text(face, value)
            matching_xrefs = face_xrefs.get(face, set())
            for xref in sorted(matching_xrefs):
                if xref not in font_cache:
                    font_cache[xref] = font_resource_proofs(page.parent, xref)
                font, identity_map = font_cache[xref]
                embedded_gid = font.has_glyph(unicode_value, fallback=False) if font is not None else 0
                if display:
                    if font is None or not 0 < glyph_id < font.glyph_count:
                        continue
                    if identity_map.get(glyph_id) == value:
                        method = "IDENTITY_FONT_LEGACY_SYMBOL"
                    elif embedded_simple_font_code(page.parent, xref, glyph_id, font, value):
                        method = "SIMPLE_FONT_LEGACY_SYMBOL"
                    else:
                        continue
                elif embedded_gid == glyph_id and identity_map.get(glyph_id, value) == value:
                    method = "EMBEDDED_FONT_CMAP"
                elif not embedded_gid and identity_map.get(glyph_id) == value:
                    method = "IDENTITY_FONT_TO_UNICODE"
                else:
                    continue
                evidence.append({"fontXref": xref, "mapping": method})
            if not evidence or len(evidence) != len(matching_xrefs):
                conflicts.add(key)
                continue
            proof = {
                "glyphId": glyph_id,
                "fontMappings": evidence,
                **({"sourceText": value, "displayText": display} if display else {}),
            }
            if key in proofs and proofs[key] != proof:
                conflicts.add(key)
            proofs[key] = proof
    return {key: proof for key, proof in proofs.items() if key not in conflicts}


# Some CID-keyed CFF fonts combine outlines from more than one weight under
# a neutral font name. Rasterize the embedded glyph in isolation so the
# measurement cannot absorb neighbouring text or marks from the PDF page.
def glyph_outline(font: pymupdf.Font, glyph_id: int) -> tuple[dict[int, int], float]:
    mu = pymupdf.mupdf
    transform = mu.FzMatrix(64, 0, 0, 64, 0, 0)
    pixmap = mu.fz_render_glyph_pixmap(font.this, glyph_id, transform, mu.FzIrect(-128, -128, 128, 128), 8)
    if pixmap.m_internal is None:
        return {}, 0
    samples = pixmap.fz_pixmap_samples_memoryview()
    x, y, stride = pixmap.x(), pixmap.y(), pixmap.stride()
    ink = {
        (row + y) * 256 + column + x: opacity
        for row in range(pixmap.h())
        for column in range(pixmap.w())
        if (opacity := samples[row * stride + column]) > 12
    }
    return ink, font.this.fz_advance_glyph(glyph_id, 0)


@lru_cache(maxsize=8)
def reference_font(name: str) -> pymupdf.Font:
    return pymupdf.Font(name)


@lru_cache(maxsize=1024)
def reference_outline(name: str, character: str) -> tuple[dict[int, int], float]:
    font = reference_font(name)
    glyph_id = font.has_glyph(ord(character), fallback=False)
    return glyph_outline(font, glyph_id) if glyph_id else ({}, 0)


def measure_glyph_typography(font: pymupdf.Font, glyph_id: int, character: str) -> dict:
    # Compare isolated outlines in the same em and preserve the separate
    # precision thresholds for weight and font-family evidence.
    try:
        ink, advance = glyph_outline(font, glyph_id)
        ink_mass = sum(ink.values())
        if not ink_mass:
            return {}
        scores = []
        for name in ("helv", "hebo", "heit", "hebi", "cour", "cobo", "coit", "cobi"):
            reference, reference_advance = reference_outline(name, character)
            if not reference:
                continue
            overlap = sum(min(value, reference.get(position, 0)) for position, value in ink.items())
            score = 2 * overlap / (ink_mass + sum(reference.values())) - abs(advance - reference_advance) / 2
            scores.append((score, name))
        if len(scores) < 2:
            return {}
        scores.sort(reverse=True)
        (score, name), (runner_up, _) = scores[:2]
        proofs = {}
        regular = {"hebo": "helv", "hebi": "heit", "cobo": "cour", "cobi": "coit"}.get(name)
        if character.isalnum() and regular and score >= .80 and score - runner_up >= .055:
            regular_ink = sum(reference_outline(regular, character)[0].values())
            if regular_ink and ink_mass >= regular_ink * 1.12:
                proofs["glyphWeightEvidence"] = {
                    "method": "EMBEDDED_CFF_OUTLINE_WEIGHT",
                    "outlineScore": round(score, 4),
                    "regularInkRatio": round(ink_mass / regular_ink, 4),
                }
        # CID fonts may merge Helvetica and Courier under one resource name.
        # Require a native 600-unit advance and a clear shape win over the
        # proportional family. Narrow glyphs can have lower pixel overlap.
        if name.startswith("co") and abs(advance - .600) <= .001 and score >= .60:
            proportional_score = next((value for value, reference in scores if reference.startswith("he")), None)
            if proportional_score is not None and score - proportional_score >= .10:
                proofs["glyphMonospaceEvidence"] = {
                    "method": "EMBEDDED_CFF_MONOSPACE_OUTLINE",
                    "advanceEm": round(advance, 4),
                    "outlineScore": round(score, 4),
                    "bestProportionalScore": round(proportional_score, 4),
                }
        return proofs
    except (AttributeError, RuntimeError, TypeError, ValueError):
        return {}


def visible_glyph_typography(page: pymupdf.Page, raw: dict, font_cache: dict, glyph_typography: dict) -> dict:
    candidates = {
        (span["font"], char["c"], tuple(char.get("origin") or ()))
        for block in raw.get("blocks", [])
        for line in block.get("lines", [])
        for span in line.get("spans", [])
        if re.fullmatch(r"AllAndNone\d*", span.get("font") or "", re.I)
        for char in span.get("chars", [])
        if len(char.get("c", "")) == 1 and char["c"].isprintable() and not char["c"].isspace()
    }
    if not candidates:
        return {}
    face_xrefs: dict[str, set[int]] = {}
    for xref, format_name, subtype, face, *_ in page.get_fonts(full=True):
        face = face.split("+")[-1]
        if format_name != "cid" or subtype != "Type0" or not re.fullmatch(r"AllAndNone\d*", face, re.I):
            continue
        kind, descendants = page.parent.xref_get_key(xref, "DescendantFonts")
        descendant = re.fullmatch(r"\[\s*(\d+)\s+\d+\s+R\s*\]", descendants) if kind == "array" else None
        if descendant and page.parent.xref_get_key(int(descendant[1]), "Subtype") == ("name", "/CIDFontType0"):
            face_xrefs.setdefault(face, set()).add(xref)
    proofs = {}
    seen = set()
    conflicting = set()
    for span in page.get_texttrace():
        face = span["font"]
        xrefs = face_xrefs.get(face, set())
        if len(xrefs) != 1 or span["type"] != 0 or span["opacity"] <= 0:
            continue
        xref = next(iter(xrefs))
        for unicode_value, glyph_id, origin, _ in span["chars"]:
            if glyph_id <= 0 or not 0 <= unicode_value <= 0x10FFFF:
                continue
            character = chr(unicode_value)
            key = (face, character, tuple(origin))
            if key not in candidates:
                continue
            # An observed native GID is authoritative only if the loaded
            # resource resolves its PDF ToUnicode mapping to that character.
            if xref not in font_cache:
                font_cache[xref] = font_resource_proofs(page.parent, xref)
            font, gid_to_text = font_cache[xref]
            if font is None or gid_to_text.get(glyph_id) != character:
                conflicting.add(key)
                continue
            proof_key = (xref, glyph_id)
            if proof_key not in glyph_typography:
                glyph_typography[proof_key] = measure_glyph_typography(font, glyph_id, character)
            proof = {
                field: {**evidence, "fontXref": xref, "glyphId": glyph_id}
                for field, evidence in glyph_typography[proof_key].items()
            }
            if key in seen and proofs.get(key, {}) != proof:
                conflicting.add(key)
            seen.add(key)
            if proof:
                proofs[key] = proof
    return {key: proof for key, proof in proofs.items() if key not in conflicting}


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
    if span.get("origin") is not None:
        transformed["origin"] = rotate_point(*span["origin"], width, height, rotation)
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
        elif item.get("kind") in ("curve", "quad"):
            entry["rawPoints"] = item["points"]
            entry["points"] = [list(rotate_point(x, y, width, height, rotation)) for x, y in item["points"]]
        transformed["items"].append(entry)
    transformed["rotation"] = rotation % 360
    return transformed


def extract_text_blocks(pdf_path: Path, presentation_regions: bool = True) -> dict[str, Any]:
    if not pdf_path.exists():
        raise FileNotFoundError(f"PDF not found: {pdf_path}")

    pages: list[dict[str, Any]] = []
    with pymupdf.open(pdf_path) as document:
        font_cache: dict = {}
        font_typography: dict = {}
        for page_index, page in enumerate(document, start=1):
            rotation = int(page.rotation or 0) % 360
            raw_width = float(page.cropbox.width)
            raw_height = float(page.cropbox.height)
            raw = page.get_text("rawdict", sort=True)
            glyph_proofs = visible_font_glyph_proofs(page, raw, font_cache)
            typography_proofs = visible_glyph_typography(page, raw, font_cache, font_typography)
            spans: list[dict[str, Any]] = []
            for block_index, block in enumerate(raw.get("blocks", [])):
                if block.get("type") != 0:
                    continue
                for line_index, line in enumerate(block.get("lines", [])):
                    for span_index, span in enumerate(line.get("spans", [])):
                        raw_text = span_text(span)
                        chars = span_chars(span, glyph_proofs, typography_proofs)
                        text = ("".join(char["text"] for char in chars) or raw_text).strip()
                        if not text:
                            continue
                        spans.append(rotated_span({
                            "text": text,
                            "rawText": raw_text,
                            "chars": chars,
                            "font": span.get("font"),
                            "fontFlags": span.get("flags"),
                            "origin": span.get("origin"),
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
            native_drawings = page.get_drawings()
            for drawing_index, drawing in enumerate(native_drawings):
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
                            **({"orientation": int(item[2])} if len(item) >= 3 else {}),
                        })
                    elif kind in ("c", "qu"):
                        points = item[1:5] if kind == "c" else item[1]
                        items.append({
                            "kind": "curve" if kind == "c" else "quad",
                            "itemIndex": item_index,
                            "points": [[float(point.x), float(point.y)] for point in points],
                        })
                drawings.append(rotated_drawing({
                    "drawingId": f"{page_index}:drawing:{drawing_index}",
                    "drawingIndex": drawing_index,
                    "type": drawing.get("type"),
                    "rect": rect_values,
                    "items": items,
                    "color": drawing.get("color"),
                    "fill": drawing.get("fill"),
                    "strokeOpacity": drawing.get("stroke_opacity"),
                    "fillOpacity": drawing.get("fill_opacity"),
                    "closePath": bool(drawing.get("closePath")),
                    "width": float(drawing.get("width") or 0),
                }, raw_width, raw_height, rotation))
            pages.append({
                "pageNumber": page_index,
                "width": page.rect.width,
                "height": page.rect.height,
                "rotation": rotation,
                "spans": spans,
                "drawings": drawings,
                **(page_semantic_regions(page, native_drawings) if presentation_regions else {}),
            })
    return {"pageCount": len(pages), "pages": pages}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pdf", required=True)
    parser.add_argument("--without-presentation-regions", action="store_true")
    args = parser.parse_args()
    print(json.dumps(extract_text_blocks(Path(args.pdf), not args.without_presentation_regions), ensure_ascii=False))


if __name__ == "__main__":
    main()

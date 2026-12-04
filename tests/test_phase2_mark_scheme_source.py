"""Integration tests for source-bound marking-table extraction."""
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
import multiprocessing
from pathlib import Path
import sys
import unittest

import pymupdf

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools/pdf_inspector"))
from extract_mark_scheme import (attach_native_underlines, block_lines, native_underline_strokes, source_ms,
                                 split_content_blocks, underline_style)
from verify_mark_scheme import source_answers

PDF_ROOT = ROOT / "public/textbook_syllabus/pastpaper"


def project(relative):
    path = PDF_ROOT / relative
    subject, session, year, component = path.stem.split("_")[0], path.stem[5], path.stem[6:8], path.stem[-2:]
    manifest = {"sourcePath": relative, "fileHash": sha256(path.read_bytes()).hexdigest(),
                "paperGroupId": f"{subject}_{session}_{year}_{component}"}
    # Match the corpus extractor's finite worker lifetime. PyMuPDF's native
    # table/drawing callbacks otherwise accumulate state across PDF fixtures.
    with ProcessPoolExecutor(max_workers=1, mp_context=multiprocessing.get_context("spawn")) as worker:
        return worker.submit(source_ms, (PDF_ROOT, manifest)).result(), manifest


class MarkSchemeProjectionTest(unittest.TestCase):
    def source_entry(self, relative, reference, page):
        record, manifest = project(relative)
        self.assertFalse(record["issues"])
        conservation = source_answers((PDF_ROOT, record, manifest))
        self.assertEqual(conservation["sourceChars"], conservation["projectedChars"])
        self.assertEqual(conservation["duplicates"], 0)
        self.assertFalse(conservation["issues"])
        entry, = [item for item in record["entries"]
                  if item["printedReference"] == reference and page in item["sourcePages"]]
        self.assertFalse(any(0xe000 <= ord(char) <= 0xf8ff for line in entry["answerText"] for char in line))
        return entry

    def assert_proved_glyphs(self, entry, expected):
        decoded = Counter()
        for part in entry["parts"]:
            for block in part["blocks"]:
                for line in block_lines(block):
                    for span in line["sourceSpans"]:
                        for proof in span.get("glyphDecodings", []):
                            raw = proof["sourceText"]
                            if raw not in expected:
                                continue
                            display, _ = expected[raw]
                            index = proof["charIndex"] - span["charStart"]
                            self.assertEqual(span["sourceText"][index], raw)
                            self.assertEqual(span["text"][index], display)
                            self.assertEqual(proof["displayText"], display)
                            self.assertGreater(proof["glyphId"], 0)
                            self.assertEqual(len(proof["fontXrefs"]), 1)
                            self.assertEqual(proof["kind"], "VISIBLE_EMBEDDED_SYMBOL_FONT_SLOT")
                            decoded[raw] += 1
        self.assertEqual(decoded, Counter({raw: count for raw, (_, count) in expected.items()}))

    def test_rubric_data_structure_names_keep_native_underlines(self):
        entry = self.source_entry("caie-igcse-0478/2023-March/0478_m23_ms_22.pdf", "11", 12)
        part = next(part for part in entry["parts"] if part["page"] == 12)
        spans = [span for block in part["blocks"] for line in block_lines(block) for span in line["sourceSpans"]]
        underlined = [span["text"].strip() for span in spans if span.get("underline")]
        self.assertEqual(underlined, ["TeamName", "TeamPoints", "LeagueSize", "MatchNo"])
        self.assertTrue(all("underline" not in span and "underlineRanges" not in span for span in spans
                            if span["text"].strip() == ","))

    def test_partial_rotated_vector_underline_excludes_table_rule(self):
        # A quarter turn converts a vertical PDF stroke into a horizontal
        # display stroke. The nearby full-width cell rule must be excluded.
        transform = pymupdf.Matrix(0, 1, -1, 0, 15, 0)

        def line(x1, x2, y):
            return {"color": (0, 0, 0), "width": .5, "stroke_opacity": 1,
                    "items": [("l", pymupdf.Point(y, 15-x1), pymupdf.Point(y, 15-x2))]}

        cell = pymupdf.Rect(0, 0, 18, 10)
        strokes = native_underline_strokes([line(6, 12, 9), line(0, 18, 10)], transform, [cell])
        self.assertEqual(len(strokes), 1)
        span = {"blockIndex": 1, "lineIndex": 0, "spanIndex": 0,
                "chars": list("abcdef"), "bbox": pymupdf.Rect(0, 1, 18, 8.5),
                "charBoxes": [pymupdf.Rect(x, 1, x + 3, 8.5) for x in range(0, 18, 3)]}
        attach_native_underlines([span], strokes)
        self.assertEqual(underline_style(span, list(range(6))), {"underlineRanges": [{"charStart": 2, "charEnd": 4}]})
        self.assertEqual(underline_style(span, [2, 3]), {"underline": True})

    def test_embedded_symbol_slots_keep_distinct_checkmark_and_space_meanings(self):
        entry = self.source_entry("caie-igcse-0478/2020-March/0478_m20_ms_12.pdf", "4", 10)
        self.assert_proved_glyphs(entry, {"\uf020": (" ", 5), "\uf050": ("✓", 8)})
        self.assertIn("NOTE: tick shown in brackets (✓) is optional", entry["answerText"])
        table = next(block for part in entry["parts"] for block in part["blocks"] if block["type"] == "TABLE")
        self.assertTrue(any(cell["text"] == "" for row in table["rows"][1:] for cell in row[1:]))

    def test_embedded_right_arrows_stay_in_both_path_locations(self):
        entry = self.source_entry("caie-as-a-level-9618/2021 Oct Nov/9618_w21_ms_31.pdf", "9(b)", 9)
        self.assert_proved_glyphs(entry, {"\uf0f0": ("⇨", 8)})
        path = "Home ⇨ A ⇨ E ⇨ F ⇨ School"
        self.assertEqual([line for line in entry["answerText"] if path in line], ["• " + path, path])

    def test_case_assignment_lines_stay_in_one_pseudocode_block(self):
        entry = self.source_entry("caie-igcse-0478/2020-Oct-Nov/0478_w20_ms_23.pdf", "1(b)(i)", 4)
        self.assert_proved_glyphs(entry, {"\uf021": ("←", 6)})
        code, = [block for part in entry["parts"] for block in part["blocks"] if block["type"] == "PSEUDOCODE"]
        lines = code["lines"]
        self.assertEqual((lines[0]["text"], lines[-1]["text"]), ("REPEAT", "ENDWHILE"))
        branches = [line for line in lines if "NumSalad ← NumSalad" in line["text"]]
        self.assertEqual([line["text"].strip() for line in branches],
                         [f"{index}: NumSalad ← NumSalad – 1" for index in range(1, 6)])
        self.assertTrue(all(line["indentPdfPoints"] > 0 for line in branches))
        self.assertEqual(lines[-2]["text"].strip(), "Salad[NumSalad] ← SaladType")

    def test_bubble_sort_keeps_symbol_font_assignments_within_the_code_block(self):
        entry = self.source_entry("caie-as-a-level-9618/2021 May June/9618_s21_ms_21.pdf", "5", 11)
        self.assertEqual(entry["id"], "9618_s_21_21:11:MS_GRID:1:87.060")
        code, = [block for part in entry["parts"] for block in part["blocks"] if block["type"] == "PSEUDOCODE"]
        lines = code["lines"]
        self.assertEqual((lines[0]["text"], lines[-1]["text"], len(lines)), ("PROCEDURE Sort()", "ENDPROCEDURE", 20))
        assignments = lines[10:13]
        self.assertEqual([line["text"].strip() for line in assignments], [
            "Temp ← Result [Row, Col]", "Result [Row, Col] ← Result [Row + 1, Col]", "Result [Row + 1, Col] ← Temp",
        ])
        self.assertTrue(all(abs(line["indentPdfPoints"] - assignments[0]["indentPdfPoints"]) < .01
                            for line in assignments))
        self.assertEqual(entry["answerText"][:20], [line["text"] for line in lines])

    def test_mixed_font_classification_preserves_assessment_prose_and_bullets(self):
        def line(y, *runs, x=40):
            return {"text": "".join(text for text, _ in runs), "bbox": [x, y, 250, y + 10], "visibleStartX": x,
                    "sourceSpans": [{"text": text, "flags": 0, "font": font} for text, font in runs]}

        lines = [
            line(20, ("IF Check THEN", "Courier")),
            line(33, ("PRINT Number", "Courier"), (" output", "Arial")),
            line(46, ("Item [Index].Value ← 1", "Arial")),
            line(59, ("3   FOR Count ← 1 TO 3", "Arial")),
            line(72, ("CALL Save()", "Arial")),
            line(85, ("One mark for using ", "Arial"), ("Value", "Courier"), (" correctly.", "Arial")),
            line(98, ("7 OUTPUT the values in order following a reasonable attempt", "Arial")),
            line(111, ("• ", "Symbol"), ("Total ← 1", "Courier")),
            line(124, ("(", "Symbol"), ("PassCount)", "Courier"), x=52),
            line(137, ("Count ← Count", "Courier")),
            line(150, ("– Number ENDIF", "Courier")),
            line(163, ("ENDPROCEDURE", "Courier")),
        ]
        blocks = split_content_blocks(lines)
        self.assertEqual([(block["type"], len(block["lines"])) for block in blocks],
                         [("PSEUDOCODE", 5), ("PARAGRAPH", 2), ("LIST", 2), ("PSEUDOCODE", 3)])
        self.assertEqual([projected["text"] for block in blocks for projected in block["lines"]],
                         [source["text"] for source in lines])
        self.assertTrue(blocks[2]["lines"][0]["startsItem"])

    def test_register_transfer_table_owns_each_source_column_heading(self):
        entry = self.source_entry("caie-as-a-level-9618/2022 Oct Nov/9618_w22_ms_12.pdf", "7(c)", 9)
        self.assert_proved_glyphs(entry, {"\uf0df": ("←", 3)})
        table, = [block for part in entry["parts"] for block in part["blocks"] if block["type"] == "TABLE"]
        self.assertEqual([(c["columnIndex"], c["text"]) for c in table["rows"][0]],
                         [(0, "Description"), (1, "Register transfer notation")])
        self.assertEqual([row[1]["text"] for row in table["rows"][1:]],
                         ["MAR ← [PC]", "PC ← [PC] + 1", "CIR ← [MDR]"])

    def test_query_grid_retains_checked_values_and_source_labels(self):
        cases = [
            ("caie-igcse-0478/2020-March/0478_m20_ms_22.pdf", "5(b)(ii)", 9,
             ["☑"], ["=’walnut’ OR ‘beech’"], "Criteria:", 1),
            ("caie-igcse-0478/2021-Oct-Nov/0478_w21_ms_21.pdf", "5(b)", 11,
             ["☑", "☑", "☑", "☐"], ["", "", "", '="A"'], "Criteri\na:", 3),
        ]
        for relative, reference, page, show, criteria, printed_label, checks in cases:
            with self.subTest(relative=relative, reference=reference):
                entry = self.source_entry(relative, reference, page)
                self.assert_proved_glyphs(entry, {"\uf0fe": ("☑", checks)})
                table, = [block for part in entry["parts"] for block in part["blocks"] if block["type"] == "TABLE"]
                self.assertEqual([r[0].get("logicalText", r[0]["text"]) for r in table["rows"]],
                                 ["Field:", "Table:", "Sort:", "Show:", "Criteria:", "or:"])
                self.assertEqual(table["rows"][4][0]["text"], printed_label)
                self.assertEqual([c["text"] for c in table["rows"][3] if not c.get("role")], show)
                self.assertEqual([c["text"] for c in table["rows"][4] if not c.get("role")], criteria)

    def test_qbe_layout_keeps_exterior_labels_scores_and_native_blank_row(self):
        entry = self.source_entry("caie-igcse-0478/2020-March/0478_m20_ms_22.pdf", "5(b)(ii)", 9)
        table, = [b for part in entry["parts"] for b in part["blocks"] if b["type"] == "TABLE"]
        scores = [(row[0]["text"], cell) for row in table["rows"] for cell in row if cell.get("role") == "ROW_SCORE"]
        self.assertEqual([(label, cell["text"]) for label, cell in scores], [("Show:", "(1)"), ("Criteria:", "(1)")])
        self.assertTrue(all(cell["bbox"][0] == table["gridBbox"][2] for _, cell in scores))
        self.assertFalse(any(line["text"] == "(1)" for part in entry["parts"] for block in part["blocks"]
                             if block["type"] != "TABLE" for line in block_lines(block)))
        alternative = self.source_entry("caie-igcse-0478/2021-May-June/0478_s21_ms_22.pdf", "6", 13)
        tables = [b for part in alternative["parts"] for b in part["blocks"] if b["type"] == "TABLE"]
        self.assertEqual(len(tables), 2)
        for block, width in zip(tables, (5, 6)):
            self.assertEqual([row[0]["role"] for row in block["rows"]], ["ROW_LABEL"] * 6)
            self.assertEqual([row[0]["text"] for row in block["rows"]],
                             ["Field:", "Table:", "Sort:", "Show:", "Criteria:", "or:"])
            self.assertTrue(all(len(row) == width + 1 for row in block["rows"]))
            self.assertTrue(all(row[0]["bbox"][2] == block["gridBbox"][0] for row in block["rows"]))
        self.assertEqual(alternative["answerText"].count("OR"), 1)

        for relative, reference, page in (
            ("caie-igcse-0478/2020-March/0478_m20_ms_22.pdf", "5(b)(i)", 9),
            ("caie-igcse-0478/2020-May-June /0478_s20_ms_22.pdf", "6(b)", 8),
        ):
            entry = self.source_entry(relative, reference, page)
            block, = [b for part in entry["parts"] for b in part["blocks"] if b["type"] == "TABLE"]
            self.assertEqual(block["rows"][-2][0]["text"], "or:")
            self.assertEqual([(c.get("role"), c["text"]) for c in block["rows"][-1]], [(None, "")] * 4)
            self.assertEqual([c["columnIndex"] for c in block["rows"][-1]],
                             [c["columnIndex"] for c in block["rows"][0] if not c.get("role")])

    def test_path_rubric_restores_gray_cells_and_source_alignment(self):
        for component in (31, 32):
            with self.subTest(component=component):
                entry = self.source_entry(f"caie-as-a-level-9618/2021 Oct Nov/9618_w21_ms_{component}.pdf", "9(b)", 9)
                grid = next(block for part in entry["parts"] for block in part["blocks"]
                            if block["type"] == "TABLE")
                self.assertEqual([i for i, row in enumerate(grid["rows"]) if any("backgroundFill" in c for c in row)],
                                 [0, 1, 2])
                for row in grid["rows"][:3]:
                    self.assertTrue(all(all(.84 <= value <= .86 for value in c.get("backgroundFill", (0,))) for c in row))
                    self.assertTrue(all(c.get("align") == "center" for c in row if c["text"]))
                italic = [span for row in grid["rows"][1:3] for cell in row[1:]
                          for line in cell["lines"] for span in line["sourceSpans"]]
                self.assertTrue(italic and all(span["flags"] & 2 for span in italic))

    def test_table_program_code_retains_mixed_font_assignment_and_indent(self):
        for relative, page in (("2024 May June/9618_s24_ms_22.pdf", 4),
                               ("2024 Oct Nov/9618_w24_ms_23.pdf", 4),
                               ("2025 Oct Nov/9618_w25_ms_22.pdf", 5)):
            with self.subTest(relative=relative):
                entry = self.source_entry(f"caie-as-a-level-9618/{relative}", "1(a)", page)
                arrows = [line for part in entry["parts"] for block in part["blocks"] if block["type"] == "TABLE"
                          for line in block_lines(block) if "←" in line["text"]]
                self.assertTrue(arrows and all(line.get("code") for line in arrows))

    def test_bits_keep_distinct_native_grids_on_the_same_row(self):
        for component in (31, 33):
            entry = self.source_entry(f"caie-as-a-level-9618/2024 May June/9618_s24_ms_{component}.pdf", "1(b)", 4)
            tables = [block for part in entry["parts"] for block in part["blocks"] if block.get("horizontalGroup")]
            self.assertEqual([(b["caption"], len(b["rows"][0]), b["horizontalOrder"]) for b in tables],
                             [("Mantissa", 10, 0), ("Exponent", 6, 1)])
            self.assertEqual(tables[0]["horizontalGroup"], tables[1]["horizontalGroup"])
            self.assertEqual(tables[0]["bbox"][1], tables[1]["bbox"][1])
            self.assertLess(tables[0]["bbox"][2], tables[1]["bbox"][0])

    def test_validation_examples_keep_paragraph_and_column_geometry(self):
        entry = self.source_entry("caie-igcse-0478/2020-May-June /0478_s20_ms_22.pdf", "1(b)", 4)
        lines = [line for part in entry["parts"] for block in part["blocks"] for line in block_lines(block)]
        starts = [line for line in lines if line["text"] in {"Day", "Hour"}]
        self.assertEqual([line["text"] for line in starts], ["Day", "Hour"])
        self.assertTrue(all(line["gapBeforePdfPoints"] > 12 for line in starts))
        check = next(line for line in lines if line["text"] == "Check presence check")
        left, right = check["sourceSpans"]
        self.assertGreater(right["bbox"][0] - left["bbox"][2], 30)

    def test_raster_answers_bind_overflow_and_nested_images(self):
        entry = self.source_entry("caie-as-a-level-9618/2024 May June/9618_s24_ms_21.pdf", "5(a)", 8)
        part, = entry["parts"]
        figures = [block for block in part["blocks"] if block["type"] == "FIGURE"]
        self.assertEqual(len(figures), 3)
        for figure in figures:
            self.assertEqual(figure["ownership"]["method"], "CENTER_AND_OVERLAP")
            self.assertGreater(figure["ownership"]["answerOverlap"], .99)
            self.assertAlmostEqual(figure["bbox"][2] - part["answerBbox"][2], .84)
        self.assertEqual(entry["answerText"], ["One mark per zone."])
        record, _ = project("caie-as-a-level-9618/2024 Oct Nov/9618_w24_ms_31.pdf")
        nested = [block for item in record["entries"] for part in item["parts"] for block in part["blocks"]
                  if block.get("ownership", {}).get("method") == "CONTAINED_IN_TABLE"]
        self.assertGreaterEqual(len(nested), 17)
        self.assertEqual(len({(tuple(block["bbox"]), block["sourceImageDigest"]) for block in nested}), len(nested))

    def test_detached_fragment_retains_native_character_claim(self):
        entry = self.source_entry("caie-igcse-0478/2023-March/0478_m23_ms_22.pdf", "11", 12)
        line, = [line for part in entry["parts"] for block in part["blocks"] for line in block_lines(block)
                 if line.get("displayExclusions")]
        self.assertEqual(line["displayText"], "Marks are available for:")
        self.assertEqual(line["text"], "Marks are available for:  to")
        self.assertIn(line["text"], entry["answerText"])
        self.assertEqual(line["sourceSpans"][1]["sourceText"], "to ")

    def test_rotated_grid_keeps_printed_reference_and_checkmark_cells(self):
        record, manifest = project("caie-igcse-0478/2022-May-June/0478_s22_ms_11.pdf")
        self.assertFalse(record["issues"])
        ninth = next(entry for entry in record["entries"] if entry["printedReference"] == "9(a)")
        table = next(block for part in ninth["parts"] for block in part["blocks"] if block["type"] == "TABLE")
        self.assertEqual(ninth["marks"], 5)
        self.assertEqual(len(table["rows"]), 6)
        self.assertEqual([cell["text"] for cell in table["rows"][1]][-1], "✓")
        first = next(entry for entry in record["entries"] if entry["printedReference"] == "1(a)(i)")
        bullet = next(line for part in first["parts"] for block in part["blocks"]
                      if block["type"] == "LIST" for line in block["lines"])
        self.assertEqual(bullet["text"], "• Sound")
        self.assertTrue(bullet["startsItem"])
        source = next(decoding for span in bullet["sourceSpans"] for decoding in span.get("glyphDecodings", []))
        self.assertEqual((source["sourceText"], source["displayText"]), ("\uf0b7", "•"))
        audit = source_answers((PDF_ROOT, record, manifest))
        self.assertEqual(audit["sourceChars"], audit["projectedChars"])
        self.assertEqual(audit["duplicates"], 0)
        self.assertFalse(audit["issues"])

    def test_example_code_preserves_native_symbol_and_indentation(self):
        record, _ = project("caie-igcse-0478/2025-Oct-Nov/0478_w25_ms_21.pdf")
        self.assertFalse(record["issues"])
        example = next(entry for entry in record["entries"] if entry["printedReference"] == "11")
        page = next(part for part in example["parts"] if part["page"] == 19)
        code = [block for block in page["blocks"] if block["type"] == "PSEUDOCODE"]
        self.assertEqual(len(code), 1)
        self.assertEqual(len(code[0]["lines"]), 30)
        symbol = next(glyph for line in code[0]["lines"] for span in line["sourceSpans"]
                      for glyph in span.get("glyphDecodings", []) if glyph["displayText"] == "←")
        self.assertEqual(symbol["sourceText"], "\uf0ac")
        self.assertGreater(symbol["glyphId"], 0)
        self.assertTrue(symbol["fontXrefs"])
        self.assertTrue(any(line["indentPdfPoints"] > 1 for line in code[0]["lines"]))
        self.assertEqual(
            [part["page"] for part in example["parts"]
             if any(block["type"] == "TABLE" for block in part["blocks"])], [21, 22])
        rubric_source, _ = project("caie-igcse-0478/2023-May-June/0478_s23_ms_21.pdf")
        rubrics = [(entry["printedReference"], part["page"])
                   for entry in rubric_source["entries"] for part in entry["parts"] if part["kind"] == "RUBRIC"]
        self.assertEqual(rubrics, [("11", 17), ("11", 18)])

    def test_original_withdrawal_and_explicit_inline_mark_are_source_bound(self):
        record, _ = project("caie-igcse-0478/2023-May-June/0478_s23_ms_22.pdf")
        removed = next(entry for entry in record["entries"] if entry["printedReference"] == "5")
        self.assertEqual(removed["assessmentStatus"], "WITHDRAWN_BY_SCHEME")
        self.assertIsNone(removed["marks"])
        other, _ = project("caie-as-a-level-9618/2025 May June/9618_s25_ms_12.pdf")
        answer = next(entry for entry in other["entries"] if entry["printedReference"] == "7(b)(ii)")
        self.assertEqual(answer["marks"], 1)
        self.assertEqual(answer["parts"][0]["markEvidence"]["text"], "1 mark for:")


if __name__ == "__main__":
    unittest.main()
